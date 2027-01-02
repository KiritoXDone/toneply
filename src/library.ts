import { sourcePrefs, type SourcePrefs } from "./sourcePrefs";
import { sanitizeShortcuts, type ShortcutOverrides } from "./shortcuts";
import { sanitizeFallbackSources } from "./streamFallback";
import { validSourceHost } from "./sourceRuntime";
import { Storage } from "nsh";
import { mkdir, readFile, rename, writeFile } from "fs/promises";
import {
  clamp, collectionSource, firstPlay, isCloudTrack, legacySource, trackSource, validSourceKey,
  type CollectionRef, type Track,
} from "./media";
import { activeTrack, blankQueue, historyKeys, replace, type Queue } from "./queue";

export type Playlist = { id: string; name: string; tracks: Track[] };
export type Library = {
  likes: Track[];
  history: Track[];
  playlists: Playlist[];
  collections: CollectionRef[];
  offsets: Record<string, number>;
};
export type AppIcon = "ink" | "ivory" | "vermilion";
export type Preferences = {
  source?: string;
  sources?: SourcePrefs;
  shortcuts?: ShortcutOverrides;
  streamFallback?: boolean;
  fallbackSources?: string[];
  appIcon: AppIcon;
  theme: "system" | "light" | "dark";
  translation: boolean;
  fontSize: number;
  volume: number;
  muted: boolean;
  online: boolean;
  autoHide: boolean;
};
export type Snapshot = {
  library: Library;
  queue: Queue;
  preferences: Preferences;
  position: number;
  immersive: boolean;
};
export function initialState(): Snapshot {
  return {
    library: { likes: [], history: [], playlists: [], collections: [], offsets: {} },
    queue: replace(blankQueue(), [firstPlay]),
    preferences: {
      appIcon: "ink", theme: "system", translation: true, fontSize: 28,
      volume: 0.65, muted: false, online: true, autoHide: true,
    },
    position: 0, immersive: false,
  };
}

export const persistent = (track: Track) => track.id === firstPlay.id || isCloudTrack(track);
export function collectionKey(list: CollectionRef) {
  const source = collectionSource(list);
  return (source === legacySource ? "" : source + ":") + list.kind + ":" + list.id;
}

/** New playlists accept each saved song once, in first-play order. */
export function playlistTracks(tracks: Track[]) {
  const seen = new Set<string>();
  let skipped = 0;
  const songs = tracks.filter(track => {
    if (!persistent(track)) { skipped++; return false; }
    if (seen.has(track.id)) return false;
    seen.add(track.id);
    return true;
  });
  return { songs, skipped, duplicates: tracks.length - skipped - songs.length };
}

export function toggleTrack(tracks: Track[], track: Track) {
  return tracks.some(row => row.id === track.id)
    ? tracks.filter(row => row.id !== track.id)
    : [track, ...tracks];
}

export function addHistory(current: Track[], track: Track) {
  if (current[0]?.id === track.id) return current;
  return [track, ...current.filter(row => row.id !== track.id).slice(0, 199)];
}

// A search row, album and older playlist can know different parts of the
// same song. Prefer the playing copy, filling only its gaps from other rows.
function completeTrack(song: Track, other: Track) {
  const artist = song.artist && song.artist !== "未知歌手" ? song.artist : other.artist || song.artist;
  return {
    id: song.id, title: song.title || other.title, artist,
    album: song.album || other.album,
    artwork: song.artwork || other.artwork,
    duration: song.duration > 0 ? song.duration : other.duration,
    artistID: song.artistID ?? other.artistID, albumID: song.albumID ?? other.albumID,
  };
}

// Pick durable fields explicitly. A provider response, new temporary field
// or signed media URL must never become part of a saved track.
function savedTrack(t: Track): Track {
  return {
    id: t.id, title: label(t.title), album: label(t.album), artist: label(t.artist),
    duration: clamp(t.duration, 0, 86400), artwork: cleanArt(t.artwork, trackSource(t)),
    artistID: safeID(t.artistID) ? t.artistID : undefined, albumID: safeID(t.albumID) ? t.albumID : undefined,
  };
}

function savedCollection(row: CollectionRef): CollectionRef {
  if (!safeID(row?.id) || !["album", "playlist", "artist"].includes(row.kind)) throw Error("收藏内容不完整");
  const source = collectionSource(row);
  if (!validSourceKey(source)) throw Error("收藏来源无效");
  return {
    source, id: row.id, kind: row.kind, title: label(row.title), subtitle: label(row.subtitle),
    leader: label(row.leader) || undefined, count: safeID(row.count) ? row.count : 0,
    artwork: cleanArt(row.artwork, source),
  };
}

function savedPreferences(p: Preferences): Preferences {
  const shortcuts = sanitizeShortcuts(p.shortcuts);
  const fallbackSources = sanitizeFallbackSources(p.fallbackSources, validSourceKey);
  return {
    source: validSourceKey(p.source) ? p.source : undefined,
    sources: sourcePrefs(p.sources),
    ...(shortcuts ? { shortcuts } : {}),
    ...(p.streamFallback === true ? { streamFallback: true } : {}),
    ...(fallbackSources !== undefined ? { fallbackSources } : {}),
    appIcon: p.appIcon === "ivory" || p.appIcon === "vermilion" ? p.appIcon : "ink",
    theme: p.theme === "light" || p.theme === "dark" ? p.theme : "system",
    translation: p.translation !== false, autoHide: p.autoHide !== false,
    volume: Number.isFinite(p.volume) ? clamp(p.volume, 0, 1) : 0.65,
    muted: p.muted === true, online: p.online !== false, fontSize: clamp(p.fontSize ?? 28, 20, 40),
  };
}

// Compact track table with separate occurrence keys. A session-only file can
// never become a dead entry, a stored path, or a revived blob on next launch.
export function encodeState(state: Snapshot): string {
  const tracks = new Map<string, Track>();
  const ref = (track: Track) => {
    const known = tracks.get(track.id);
    if (!known) tracks.set(track.id, track.id === firstPlay.id ? firstPlay : track);
    else if (known !== track && known !== firstPlay) tracks.set(track.id, completeTrack(known, track));
    return track.id;
  };
  const refs = (rows: Track[]) => rows.filter(persistent).map(ref);
  const { library, queue } = state;
  const current = activeTrack(queue);
  if (current && persistent(current)) ref(current);
  const entries: { key: number; id: string }[] = [];
  for (const { key, track } of queue.entries) {
    if (typeof track.id === "string" && !track.id.startsWith("local:") && persistent(track)) {
      entries.push({ key, id: ref(track) });
    }
  }
  // Temporary tracks cannot survive a restart. Avoid persisting thousands
  // of dangling shuffle keys or promoting a small library to file storage.
  const mixed = entries.length && entries.length !== queue.entries.length;
  const kept = mixed ? new Set(entries.map(e => e.key)) : undefined;
  const savedKeys = (keys?: number[]) => {
    if (!keys || !entries.length) return [];
    return kept ? keys.filter(key => kept.has(key)) : keys;
  };
  const libraryData = {
    history: refs(library.history),
    likes: refs(library.likes),
    playlists: library.playlists.map(list => ({ id: label(list.id), name: label(list.name), tracks: refs(list.tracks) })),
    collections: library.collections.map(savedCollection),
    offsets: Object.fromEntries(Object.entries(library.offsets).filter(([id, n]) => tracks.has(id) && Number.isFinite(n))),
  };
  const canResume = entries.some(e => e.key === queue.current);
  return JSON.stringify({
    version: 1, library: libraryData, preferences: savedPreferences(state.preferences),
    queue: { entries, current: queue.current, repeat: queue.repeat, shuffle: queue.shuffle, serial: queue.serial,
      pending: savedKeys(queue.pending), past: savedKeys(queue.past),
      forward: savedKeys(queue.forward), priority: savedKeys(queue.priority) },
    position: canResume ? state.position : 0,
    immersive: canResume && state.immersive, tracks: Array.from(tracks.values(), savedTrack),
  });
}

export function cleanArt(value: unknown, _source?: string): string | undefined {
  if (typeof value !== "string" || value.length > 1024) return;
  const match = /^https:\/\/([^/]+)\/([A-Za-z0-9._~%/=-]+)$/.exec(value);
  if (!match) return;
  const [, host, path] = match;
  // Escaped separators or dot segments must not escape a provider's path.
  if (path.startsWith("/") || /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(path) ||
      /%(?![0-9a-f]{2})|%(?:[01][0-9a-f]|23|25|2f|3f|5c|7f)/i.test(path)) return;
  if (!validSourceHost(host)) return;
  return value;
}
function safeID(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value < Number.MAX_SAFE_INTEGER;
}
function label(value: unknown) {
  return typeof value === "string" ? value.slice(0, 512) : "";
}
function isRecord(value: unknown) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function listOf<T>(value: T[] | undefined): T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw Error("存档中的列表格式不正确");
  return value;
}

type Saved = {
  version: number;
  library: { likes: string[]; history: string[]; playlists: { id: string; name: string; tracks: string[] }[];
    collections: CollectionRef[]; offsets: Record<string, number> };
  preferences: Preferences;
  queue: Omit<Queue, "entries"> & { entries: { key: number; id: string }[] };
  position: number;
  immersive: boolean;
  tracks: Track[];
};

class UnsupportedVersion extends Error {}

export function decodeState(raw: string): Snapshot {
  const d: Saved = JSON.parse(raw);
  if (d?.version !== undefined && d.version !== 1) throw new UnsupportedVersion("存档版本无法识别");
  if (d?.version !== 1 || !isRecord(d.library) || !isRecord(d.queue) || !isRecord(d.preferences) ||
      !Array.isArray(d.tracks) || !Array.isArray(d.queue.entries) ||
      (d.library.offsets !== undefined && !isRecord(d.library.offsets)) ||
      (d.preferences.online !== undefined && typeof d.preferences.online !== "boolean")) {
    throw Error("存档内容不完整");
  }
  const tracks = new Map<string, Track>();
  for (const t of d.tracks) {
    if (!t || typeof t.id !== "string" || !persistent(t) || !label(t.title)) continue;
    tracks.set(t.id, t.id === firstPlay.id ? firstPlay : savedTrack(t));
  }
  // A missing track table is data loss, even in otherwise valid JSON. Do
  // not let a later autosave convert broken references into explicit deletes.
  const resolve = (id: string) => {
    const track = tracks.get(id);
    if (!track) throw Error("存档中的歌曲引用不完整");
    return track;
  };
  const deref = (ids: string[]) => listOf(ids).map(resolve);
  const state = initialState();
  const l = d.library;
  state.library = {
    likes: deref(l.likes), history: deref(l.history).slice(0, 200),
    playlists: listOf(l.playlists).map(row => {
      if (!label(row?.name) || !label(row?.id) || !Array.isArray(row.tracks)) throw Error("歌单内容不完整");
      return { name: label(row.name), id: label(row.id), tracks: deref(row.tracks) };
    }),
    collections: listOf(l.collections).map(savedCollection),
    offsets: Object.fromEntries(Object.entries(l.offsets ?? {}).filter(([id]) => tracks.has(id))
      .map(([id, n]) => [id, clamp(n, -10, 10)])),
  };

  const q = d.queue;
  const entries = [];
  const keys = new Map<number, string>();
  let serial = 0;
  for (const row of listOf(q.entries)) {
    const track = resolve(row?.id);
    if (!safeID(row.key)) throw Error("队列编号无效");
    if (keys.get(row.key) === row.id) continue;
    if (keys.has(row.key)) throw Error("队列编号冲突");
    keys.set(row.key, row.id);
    entries.push({ key: row.key, track });
    serial = Math.max(serial, row.key);
  }
  const current = keys.has(q.current) ? q.current : entries[0]?.key ?? 0;
  const live = (key: number) => keys.has(key) && key !== current;
  state.queue = { entries, current, serial, shuffle: q.shuffle === true,
    repeat: q.repeat === "all" || q.repeat === "one" ? q.repeat : "off",
    priority: listOf(q.priority).filter(live), pending: listOf(q.pending).filter(live),
    past: listOf(q.past).filter(key => keys.has(key)).slice(-1000),
    forward: q.shuffle === true ? historyKeys(listOf(q.forward), current, key => keys.has(key), entries.length) : [] };
  // The previous session contained only transient files.
  if (!current && q.current !== 0) state.queue = replace(state.queue, [firstPlay]);
  if (current && current === q.current) {
    state.position = clamp(d.position, 0, activeTrack(state.queue)?.duration || 86400);
    state.immersive = d.immersive === true;
  }
  state.preferences = savedPreferences(d.preferences);
  return state;
}

const storageKey = "toneply.v1";
const directory = "${dataDir}/toneply";
const pathFor = (slot: number) => directory + "/library-" + slot + ".json";
// When the very first save already needs a file there is no known backup.
// Do not mistake a stray file from an earlier installation for that backup.
const firstFile = "@1:single";

async function writeSlot(slot: number, raw: string) {
  const path = pathFor(slot);
  await writeFile(path + ".new", raw);
  await rename(path + ".new", path);
}

// Small snapshots use NSH's ordered on-device storage. Larger libraries are
// written to alternating files, and the pointer moves only after a rename.
export class Repository {
  private slot?: number;
  private pending: Promise<void> = Promise.resolve();
  private disabled = false;
  get readOnly() { return this.disabled; }

  async read(): Promise<Snapshot> {
    try {
      const raw = await Storage.getItem(storageKey);
      if (raw === null) return initialState();
      if (raw === "@1" || raw === "@0" || raw === firstFile) {
        this.slot = Number(raw[1]);
        // A transient read failure says nothing about the active file's
        // contents. Never promote a backup over a potentially valid file.
        const active = await readFile(pathFor(this.slot), "utf8");
        try { return decodeState(active); }
        catch (error) {
          if (error instanceof UnsupportedVersion || raw === firstFile) throw error;
          const backup = decodeState(await readFile(pathFor(1 - this.slot), "utf8"));
          this.disabled = true;
          backup.preferences.online = false;
          return backup;
        }
      }
      return decodeState(raw);
    } catch (error) {
      this.disabled = true; // Never overwrite unknown or damaged data on quit.
      throw error;
    }
  }

  save(state: Snapshot): Promise<void> {
    if (this.disabled) return Promise.reject(Error("原存档保留，未写入"));
    const perform = async () => {
      const raw = encodeState(state);
      if (raw.length <= 128 * 1024) {
        await Storage.setItem(storageKey, raw);
        this.slot = undefined;
        return;
      }
      const slot = this.slot === undefined ? 1 : 1 - this.slot;
      await mkdir(directory, { recursive: true, mode: 0o700 });
      let pointer = "@" + slot;
      if (this.slot === undefined) {
        // Crossing from inline storage back to files must also replace the
        // stale backup. Keep the previous snapshot only during this write.
        const previous = await Storage.getItem(storageKey);
        if (previous === null) pointer = firstFile;
        else {
          decodeState(previous);
          await writeSlot(1 - slot, previous);
        }
      }
      await writeSlot(slot, raw);
      await Storage.setItem(storageKey, pointer);
      this.slot = slot;
    };
    this.pending = this.pending.then(perform, perform);
    return this.pending;
  }
}
