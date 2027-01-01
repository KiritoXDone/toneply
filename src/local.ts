import { readFile, stat } from "fs/promises";
import { platform } from "nsh";
import { FileDialog } from "nsh/desktop";
import { LyricDocument } from "./lyrics";
import type { Track } from "./media";

const MiB = 1_048_576;
const coverLimit = 16 * MiB;
const audio = new Map([
  ["mp3", "audio/mpeg"], ["m4a", "audio/mp4"], ["aac", "audio/aac"],
  ["wav", "audio/wav"], ["flac", "audio/flac"], ["aif", "audio/aiff"],
  ["aiff", "audio/aiff"], ["caf", "audio/x-caf"],
]);
const images = new Map([
  ["png", "image/png"], ["webp", "image/webp"], ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"],
]);
const lyricTypes = ["lrc", "yrc"];
const translationSuffix = /[. _-](?:zh(?:[-_](?:cn|tw|hans|hant))?|cn|trans(?:lation)?|译文|翻译)$/i;

// FileDialog grants access to the specific paths for this run. Test callers
// provide the same narrow interface without opening a panel or reading a disk.
type Files = {
  windows?: boolean;
  openFiles: typeof FileDialog.openFiles;
  stat(path: string): Promise<{ size: number; isFile(): boolean }>;
  readFile(path: string): Promise<Uint8Array>;
};
const nativeFiles: Files = { windows: platform.os === "windows", stat, readFile, openFiles: options => FileDialog.openFiles(options) };
type Selected = { path: string; title: string; stem: string; folder: string; ext: string };
type Attachments = { original?: Selected; translation?: Selected };
type Sidecars = Attachments & { picture?: Selected };
type Source = {
  audio: Selected; lyrics: Attachments; cover?: string; inspected?: number;
  // JPEG sizes that did not fit. Never retain the rejected image itself.
  deferred?: Map<number, number>;
};
type TagUpdate = Partial<Pick<Track, "title" | "artist" | "album" | "artwork">>;
type ClearArtworks = (ids: ReadonlySet<string>) => void;
type Interest = {
  current?: string; next?: string; recent: string[];
  publish(id: string, patch: TagUpdate): void;
  clearArtworks?: ClearArtworks;
};
type Cover = { url: string; size: number; owners: number };
type Lease = { url: string; release(): void };
type AudioStage = {
  prepare(path: string): Promise<{ url: string; token: string }>;
  cancelPending?(): void;
  release(token: string): void;
  details?(path: string, side: number): Promise<{ title: string; artist: string; album: string; jpeg: Uint8Array }>;
};

class FileError extends Error {}
const expired = () => new FileError("本次试听已结束，请重新选择文件。");
const unreadable = () => new FileError("无法读取文件，请检查文件是否移动或重新选择。");

export async function chooseFiles(files: Pick<Files, "openFiles"> = nativeFiles): Promise<string[]> {
  return files.openFiles({
    title: "选择本机音频，可同时选择同名歌词和封面",
    buttonLabel: "加入播放",
    filters: [{ name: "音频、歌词与封面", extensions: [...audio.keys(), ...lyricTypes, ...images.keys()] }],
  });
}

export function selectedPath(value: string, windows = platform.os === "windows"): string | undefined {
  let path = value;
  if (/^file:/i.test(path)) {
    // Check the raw URI before any URL parser can normalise away a parent
    // segment. Picker paths are already decoded and must not be decoded again.
    const uri = /^file:(?:\/\/(?:localhost)?)?(\/[^/?#\\][^?#\\]*)$/i.exec(value);
    if (!uri || /%2f|%5c/i.test(uri[1])) return;
    try { path = decodeURIComponent(uri[1]); }
    catch { return; }
    if (windows && /^\/[a-z]:\//i.test(path)) path = path.slice(1);
  }
  // Accept only a path on this host. Never turn a drop into a network share,
  // device name, alternate data stream or a lookup outside the selection.
  if (/[\0\r\n]/.test(path)) return;
  if (windows) {
    if (!/^[a-z]:[\\/]/i.test(path)) return;
    path = path.replaceAll("/", "\\");
    const parts = path.slice(3).split("\\");
    if (parts.some(name => !name || /[. ]$|[<>:"|?*\x00-\x1f]/.test(name) ||
        /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$|clock\$)[\s\u0085]*(?:\.|$)/i.test(name))) return;
  } else if (!path.startsWith("/") || path.startsWith("//") || /\/\.{1,2}(?:\/|$)/.test(path)) return;
  return path;
}

function selected(value: string, windows: boolean): Selected | undefined {
  const path = selectedPath(value, windows);
  if (!path) return;
  const slash = path.lastIndexOf(windows ? "\\" : "/"), dot = path.lastIndexOf(".");
  if (dot <= slash + 1) return;
  const title = path.slice(slash + 1, dot).trim().normalize("NFC");
  if (!title) return;
  const folder = path.slice(0, slash).normalize("NFC");
  return {
    path, title, stem: title.toLowerCase(), folder: windows ? folder.toLowerCase() : folder,
    ext: path.slice(dot + 1).toLowerCase(),
  };
}

// A fulfilled stat promise only yields to microtasks. A timer lets NSH
// dispatch input, repaint and cancel a large import between chunks.
const nextTurn = () => new Promise<void>(resume => setTimeout(resume, 0));
const pathChunk = 512, songChunk = 128;

function unique(path: string, seen: Set<string>, windows = false) {
  const file = selected(path, windows);
  if (!file) return;
  const key = windows ? file.path.toLowerCase() : file.path;
  if (seen.has(key)) return;
  seen.add(key);
  return file;
}

function prefer(first: Selected | undefined, file: Selected) {
  return !first || (first.ext !== "yrc" && file.ext === "yrc") ? file : first;
}

// Both parts were NFC-normalized by selected(). selectedPath() rejects NUL.
const sidecarKey = (file: Selected, stem = file.stem) => file.folder + "\0" + stem;

function sidecarGroup(index: Map<string, Sidecars>, key: string, existingOnly: boolean) {
  const group = index.get(key);
  if (group || existingOnly) return group;
  const entry: Sidecars = {};
  index.set(key, entry);
  return entry;
}

function indexSidecar(index: Map<string, Sidecars>, file: Selected, existingOnly: boolean) {
  const match = sidecarGroup(index, sidecarKey(file), existingOnly);
  if (images.has(file.ext)) {
    if (match) match.picture ??= file;
    return;
  }
  // "A.zh.lrc" can be an exact match for "A.zh.mp3" as well as a translation of A.
  if (match) match.original = prefer(match.original, file);
  const base = file.stem.replace(translationSuffix, "");
  if (base === file.stem) return;
  const pair = sidecarGroup(index, sidecarKey(file, base), existingOnly);
  if (pair) pair.translation ??= file;
}

// The manual picker and a single selected song also accept unrelated names.
function matchLyrics(files: Selected[], song?: Selected, single = true): Attachments {
  let primary: Selected | undefined, other: Selected | undefined;
  for (const file of files) {
    if (song && file.folder === song.folder && file.stem === song.stem) primary = prefer(primary, file);
    if (single && !translationSuffix.test(file.stem)) other = prefer(other, file);
  }
  const original = primary ?? (single ? other ?? files[0] : undefined);
  if (!original) return {};
  let candidate: Selected | undefined, count = 0;
  for (const file of files) {
    if (file === original || !translationSuffix.test(file.stem)) continue;
    if (file.folder === original.folder && file.stem.replace(translationSuffix, "") === original.stem)
      return { original, translation: file };
    candidate = file;
    count++;
  }
  return { original, translation: single && count === 1 ? candidate : undefined };
}

function checkSize(size: number, file: Selected, nativeAudio = false) {
  if (!Number.isSafeInteger(size) || size <= 0) throw unreadable();
  if (nativeAudio && audio.has(file.ext)) {
    if (size > 1024 * MiB) throw new FileError("单首音频不能超过 1 GiB。");
    return;
  }
  const [label, limit] = audio.has(file.ext) ? ["音频", 64] as const :
    images.has(file.ext) ? ["封面", 15] as const : ["歌词", 1] as const;
  if (size > limit * MiB) throw new FileError(label + "文件不能超过 " + limit + " MiB。");
}

async function sizeOf(files: Files, file: Selected, nativeAudio = false): Promise<number> {
  const info = await files.stat(file.path).catch(() => undefined);
  if (!info?.isFile()) throw unreadable();
  checkSize(info.size, file, nativeAudio);
  return info.size;
}

async function bytesOf(files: Files, file: Selected, reserve?: (size: number) => void): Promise<Uint8Array> {
  const size = await sizeOf(files, file);
  reserve?.(size);
  const data = await files.readFile(file.path).catch(() => undefined);
  if (!data) throw unreadable();
  checkSize(data.byteLength, file); // The file may change between stat and read.
  reserve?.(data.byteLength);
  return data;
}

async function loadLyrics(files: Files, pair: Attachments): Promise<LyricDocument | undefined> {
  if (!pair.original) return;
  async function decode(file: Selected) {
    const data = await bytesOf(files, file);
    try { return new TextDecoder("utf-8", { fatal: true }).decode(data); }
    catch { throw new FileError("歌词编码无法识别，请选择 UTF-8 格式的歌词。"); }
  }
  const original = await decode(pair.original);
  // Missing or damaged translations must not take the original down with them.
  const translation = pair.translation ? await decode(pair.translation).catch(() => undefined) : undefined;
  const document = new LyricDocument(original, translation);
  if (!document.lines.length) throw new FileError("没有找到带时间标记的歌词，请选择 LRC 或 YRC 文件。");
  return document;
}

export async function pickLyrics(files: Files = nativeFiles): Promise<LyricDocument | undefined> {
  const paths = await files.openFiles({
    title: "选择歌词，可同时选择同名 .zh.lrc 译文",
    buttonLabel: "使用歌词",
    filters: [{ name: "同步歌词", extensions: lyricTypes.slice() }],
  });
  if (!paths.length) return;
  const rows: Selected[] = [], seen = new Set<string>();
  for (let i = 0; i < paths.length; i++) {
    if (i && i % pathChunk === 0) await nextTurn();
    const file = unique(paths[i], seen, files.windows);
    if (file && lyricTypes.includes(file.ext)) rows.push(file);
  }
  if (!rows.length) throw new FileError("请选择 LRC 或 YRC 歌词文件。");
  return loadLyrics(files, matchLyrics(rows));
}

function imageMatches(bytes: Uint8Array, type: string): boolean {
  if (bytes.length < 12) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (type === "image/png") return view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a;
  if (type === "image/webp") return view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250;
  return view.getUint16(0) === 0xffd8 && bytes[2] === 0xff;
}

/** Session-only references. Absolute paths stay private and are never written to the library. */
export class LocalSession {
  private readonly files: Files;
  private sources = new Map<string, Source>();
  private readonly covers = new Map<string, Cover>();
  private readonly leases = new Map<string, { id: string; close(): void }>();
  private coverBytes = 0;
  private reservedCoverBytes = 0;
  private waitingForCover = false;
  private interest?: Interest;
  private scanning?: Promise<void>;
  private readonly rows = new Map<string, number>();
  private disposed = false;
  private pending = Promise.resolve();
  private generation = 0;
  private preparing?: string;

  constructor(files: Files = nativeFiles, private readonly stage?: AudioStage) {
    this.files = files;
  }

  private check() {
    if (this.disposed) throw expired();
  }

  // NSH caps total concurrent file data at 64 MiB. Serialise audio, art and
  // lyric reads and discard superseded audio requests before allocating blobs.
  private serial<T>(read: () => Promise<T>): Promise<T> {
    const next = this.pending.then(() => {
      this.check();
      return read();
    });
    this.pending = next.then(() => {}, () => {});
    return next;
  }

  private async cover(file: Selected): Promise<string> {
    const previous = this.covers.get(file.path);
    if (previous) {
      previous.owners++;
      return previous.url;
    }
    // One sidecar read runs at a time. The independent tag reader must
    // leave room for it. Recheck if its size changed between stat and read.
    try {
      const bytes = await bytesOf(this.files, file, size => {
        this.check();
        if (size > coverLimit - this.coverBytes)
          throw new FileError("本次试听的封面已达 16 MiB，其他歌曲将使用默认封面。");
        this.reservedCoverBytes = size;
      });
      this.check();
      const type = images.get(file.ext)!;
      if (!imageMatches(bytes, type)) throw new FileError("无法识别封面，已使用默认封面。");
      const url = URL.createObjectURL(new Blob([bytes], { type }));
      this.covers.set(file.path, { url, size: bytes.length, owners: 1 });
      this.coverBytes += bytes.length;
      return url;
    } finally {
      if (this.reservedCoverBytes) {
        this.reservedCoverBytes = 0;
        this.retryDeferred();
      }
    }
  }

  async add(paths: string[]): Promise<{ tracks: Track[]; warnings: string[] }> {
    this.check();
    const seen = new Set<string>();
    const songs: Selected[] = [], pictures: Selected[] = [], lyrics: Selected[] = [];
    let unsupported = false;
    for (let i = 0; i < paths.length; i++) {
      if (i && i % pathChunk === 0) { await nextTurn(); this.check(); }
      const file = unique(paths[i], seen, this.files.windows);
      if (!file) continue;
      if (audio.has(file.ext)) songs.push(file);
      else if (images.has(file.ext)) pictures.push(file);
      else if (lyricTypes.includes(file.ext)) lyrics.push(file);
      else unsupported = true;
    }
    seen.clear();
    const single = songs.length === 1, attachments = lyrics.length + pictures.length;
    // Skip the lookup table for small drops and batches without attachments.
    let index: Map<string, Sidecars> | undefined;
    if (!single && songs.length * attachments > 128) {
      index = new Map();
      // Index the smaller side. In a fully paired library this also avoids
      // allocating a second group for every translation-only filename.
      const bySong = songs.length <= attachments;
      if (bySong) {
        for (let i = 0; i < songs.length; i++) {
          if (i && i % pathChunk === 0) { await nextTurn(); this.check(); }
          index.set(sidecarKey(songs[i]), {});
        }
      }
      for (const group of [lyrics, pictures]) {
        for (let i = 0; i < group.length; i++) {
          if (i && i % pathChunk === 0) { await nextTurn(); this.check(); }
          indexSidecar(index, group[i], bySong);
        }
        group.length = 0;
      }
    }
    const tracks: Track[] = [];
    const imported = new Map<string, Source>();
    const warnings = new Set<string>();
    const warn = (e: unknown) => warnings.add(e instanceof FileError ? e.message : unreadable().message);
    if (paths.length && !songs.length) warnings.add("请选择支持的音频文件，可同时选择同名歌词和封面。");
    if (songs.length && unsupported) warnings.add("已跳过不支持的文件格式。");

    for (let i = 0; i < songs.length; i++) {
      if (i && i % songChunk === 0) await nextTurn();
      this.check();
      const song = songs[i];
      try { await sizeOf(this.files, song, !!this.stage); }
      catch (error) { warn(error); continue; }
      const match = index?.get(sidecarKey(song));
      // Per-track validation must never mutate a shared entry (e.g. A.wav + A.flac).
      const pair: Attachments = !index ? matchLyrics(lyrics, song, single) :
        match?.original ? { original: match.original, translation: match.translation } : {};
      for (const key of ["original", "translation"] as const) {
        const file = pair[key];
        if (!file) continue;
        this.check();
        try { await sizeOf(this.files, file); }
        catch (error) { warn(error); delete pair[key]; }
      }
      const image = index ? match?.picture :
        pictures.find(file => file.stem === song.stem && file.folder === song.folder)
          ?? (single && pictures.length === 1 ? pictures[0] : undefined);
      const track: Track = {
        id: "local:" + crypto.randomUUID(),
        title: song.title.length <= 130 ? song.title : Array.from(song.title).slice(0, 130).join(""),
        artist: "本地试听", album: song.ext.toUpperCase(), duration: 0,
      };
      if (image) {
        try { track.artwork = await this.serial(() => this.cover(image)); }
        catch (error) { warn(error); }
      }
      this.check();
      imported.set(track.id, { audio: song, lyrics: pair, cover: track.artwork ? image?.path : undefined });
      tracks.push(track);
    }
    // Publish the batch atomically. A retain() during import must not remove
    // tracks whose IDs the caller has yet to receive.
    this.check();
    if (imported.size > this.sources.size) {
      for (const [id, source] of this.sources) imported.set(id, source);
      this.sources = imported;
    } else {
      for (const [id, source] of imported) this.sources.set(id, source);
    }
    return { tracks, warnings: [...warnings] };
  }

  // A single reader, independent of audio preparation. Re-evaluate priorities
  // after each read. Nothing is queued for hidden windows or released files.
  inspect(interest?: Interest) {
    this.interest = interest;
    if (!interest || this.disposed || !this.stage?.details) return;
    return this.scan();
  }

  watchCover(id: string) {
    this.rows.set(id, (this.rows.get(id) ?? 0) + 1);
    if (this.interest && this.stage?.details) void this.scan();
    return () => {
      const count = this.rows.get(id) ?? 0;
      if (count < 2) {
        if (this.rows.delete(id)) this.retryDeferred();
      } else this.rows.set(id, count - 1);
    };
  }

  private wanted(id?: string) {
    if (!this.interest || !id || !this.sources.has(id)) return -1;
    if (id === this.interest.current) return 512;
    if (this.rows.has(id)) return 128;
    if (id === this.interest.next || this.interest.recent.includes(id)) return 0;
    return -1;
  }

  // Plan first. A large shared sidecar or protected rows can make a request
  // impossible even if we empty the rest of the cache.
  private roomFor(id: string, size: number, evict: boolean): boolean {
    let need = this.coverBytes + this.reservedCoverBytes + size - (this.covers.get(id)?.size ?? 0) - coverLimit;
    if (need <= 0) return true;
    const interest = this.interest;
    // A pending sidecar can shrink or fail. Wait for the final size before evicting.
    if (!interest?.clearArtworks || this.reservedCoverBytes || size > coverLimit) return false;
    const ids = evict ? new Set<string>() : undefined;
    for (const recent of [false, true]) {
      for (const [key, cover] of this.covers) {
        if (key === id || key === interest.current || key === interest.next || this.rows.has(key) ||
            this.sources.get(key)?.cover !== key || interest.recent.includes(key) !== recent) continue;
        ids?.add(key);
        need -= cover.size;
        if (need <= 0) {
          if (ids) this.dropCovers(ids, interest.clearArtworks);
          return true;
        }
      }
    }
    return false;
  }

  private dropCovers(ids: ReadonlySet<string>, clear: ClearArtworks) {
    if (!ids.size) return;
    clear(ids);
    for (const id of ids) {
      const source = this.sources.get(id), cover = this.covers.get(id);
      if (!cover || source?.cover !== id) continue; // retain/dispose can run synchronously in clear.
      source.cover = undefined;
      source.inspected = 0; // Keep text tags. Reload artwork only on a new visible request.
      this.covers.delete(id);
      this.coverBytes -= cover.size;
      URL.revokeObjectURL(cover.url);
    }
  }

  /** One pass on long pause, independent of audio leases and user-selected files. */
  trimCovers(current: string | undefined, clearArtworks: ClearArtworks): void {
    const ids = new Set<string>();
    for (const id of this.covers.keys()) {
      if (id !== current && !this.rows.has(id) && this.sources.get(id)?.cover === id) ids.add(id);
    }
    this.dropCovers(ids, clearArtworks);
    if (ids.size) this.retryDeferred();
  }

  private needsRead(id?: string) {
    if (!id) return false;
    const source = this.sources.get(id), side = this.wanted(id);
    if (!source || side <= (source.inspected ?? -1)) return false;
    const size = source.deferred?.get(side);
    if (!size || this.roomFor(id, size, false)) return true;
    this.waitingForCover = true;
    return false;
  }

  private retryDeferred() {
    if (this.waitingForCover && this.interest) void this.scan();
  }

  private scan() {
    return this.scanning ??= this.inspectNext();
  }

  private async inspectNext() {
    await Promise.resolve();
    try {
      while (!this.disposed && this.interest && this.stage?.details) {
        const { current, next, recent } = this.interest;
        this.waitingForCover = false;
        const id = [current, next, ...this.rows.keys(), ...recent].find(id => this.needsRead(id));
        if (!id) break;
        const source = this.sources.get(id)!;
        // Sidecars always win. Only a current track gets a full-size sleeve.
        const companion = source.cover && source.cover !== id;
        const side = companion ? 0 : this.wanted(id);
        try {
          const { title, artist, album, jpeg } = await this.stage.details(source.audio.path, side);
          if (this.disposed || this.sources.get(id) !== source || this.wanted(id) < 0) continue;
          const patch: TagUpdate = {};
          if (source.inspected === undefined) {
            if (title) patch.title = title;
            if (artist) patch.artist = artist;
            if (album) patch.album = album;
          }
          let previous: Cover | undefined;
          if (companion || (side && !imageMatches(jpeg, "image/jpeg"))) {
            source.inspected = 512;
            source.deferred = undefined;
          } else if (side && this.wanted(id) >= side) {
            if (!this.roomFor(id, jpeg.length, true)) {
              (source.deferred ??= new Map()).set(side, jpeg.length);
            } else if (this.wanted(id) >= side && this.sources.get(id) === source) {
              const url = URL.createObjectURL(new Blob([jpeg], { type: "image/jpeg" }));
              previous = this.covers.get(id);
              this.covers.delete(id); // A replacement goes to the back of the eviction order.
              this.covers.set(id, { url, size: jpeg.length, owners: 1 });
              source.cover = id;
              source.inspected = side;
              source.deferred?.delete(side);
              if (side === 512 || !source.deferred?.size) source.deferred = undefined;
              this.coverBytes += jpeg.length - (previous?.size ?? 0);
              patch.artwork = url;
            }
          }
          if (this.sources.get(id) !== source || this.wanted(id) < 0) continue;
          source.inspected ??= 0;
          try {
            if (Object.keys(patch).length) this.interest.publish(id, patch);
          } finally {
            if (previous) URL.revokeObjectURL(previous.url);
          }
        } catch {
          // Tag damage, unsupported tag formats or a moved file must never
          // prevent playback or turn into an endless retry loop.
          if (this.wanted(id) >= 0) source.inspected = 512;
        }
      }
    } finally {
      this.scanning = undefined;
    }
  }

  cancelOpen() {
    if (!this.preparing) return;
    this.preparing = undefined;
    this.generation++;
    this.stage?.cancelPending?.();
  }

  /** Host only. The visualizer returns levels to the theme, never this path. */
  visualizerPath(id: string) { return this.sources.get(id)?.audio.path; }

  /** Materialise only the requested audio. Release on load or failed/cancelled preparation. */
  async open(track: Track): Promise<Lease> {
    const source = this.sources.get(track.id);
    if (!source) throw expired();
    const request = ++this.generation;
    if (this.stage) {
      // The native worker cancels superseded cross-volume copies. Keep this
      // path independent of the serialized cover and text reads in the VM.
      const stage = this.stage;
      this.preparing = track.id;
      try {
        const { url, token } = await stage.prepare(source.audio.path);
        if (this.disposed || request !== this.generation || !this.sources.has(track.id)) {
          stage.release(token);
          throw expired();
        }
        // The Windows media backend does not decode non-ASCII UTF-8 percent
        // escapes in file URLs reliably. Use an absolute path to our staged
        // copy, including when the Windows profile directory contains Unicode.
        const input = this.files.windows ? selected(url, true)?.path : url;
        if (!input) { stage.release(token); throw unreadable(); }
        return this.lease(track.id, input, () => stage.release(token));
      } finally {
        if (request === this.generation) this.preparing = undefined;
      }
    }
    return this.serial(async () => {
      if (request !== this.generation || !this.sources.has(track.id)) throw expired();
      const data = await bytesOf(this.files, source.audio);
      if (request !== this.generation || !this.sources.has(track.id)) throw expired();
      const url = URL.createObjectURL(new Blob([data], { type: audio.get(source.audio.ext) }));
      return this.lease(track.id, url, () => URL.revokeObjectURL(url));
    });
  }

  private lease(id: string, url: string, close: () => void): Lease {
    const owned = { id, close };
    this.leases.set(url, owned);
    return { url, release: () => {
      if (this.leases.get(url) === owned && this.leases.delete(url)) close();
    } };
  }

  async lyrics(track: Track): Promise<LyricDocument | undefined> {
    const pair = this.sources.get(track.id)?.lyrics;
    if (!pair?.original) return;
    return this.serial(async () => {
      if (!this.sources.has(track.id)) return;
      const document = await loadLyrics(this.files, pair);
      return this.sources.has(track.id) ? document : undefined;
    });
  }

  get sourceCount() { return this.sources.size; }

  /** Keep any occurrence in the library, queue or history. A shared cover is
   * valid until its final track leaves all of them, including concurrent imports. */
  retain(tracks: readonly Track[]): void {
    const keep = new Set(tracks.map(track => track.id));
    const before = this.coverBytes;
    if (this.preparing && !keep.has(this.preparing)) this.cancelOpen();
    for (const [id, source] of this.sources) {
      if (keep.has(id)) continue;
      this.sources.delete(id);
      if (!source.cover) continue;
      const cover = this.covers.get(source.cover);
      if (cover && --cover.owners === 0) {
        this.covers.delete(source.cover);
        this.coverBytes -= cover.size;
        URL.revokeObjectURL(cover.url);
      }
    }
    for (const [url, lease] of this.leases) {
      if (!keep.has(lease.id)) {
        this.leases.delete(url);
        lease.close();
      }
    }
    if (this.coverBytes < before) this.retryDeferred();
  }

  dispose(): void {
    this.disposed = true;
    this.cancelOpen();
    this.interest = undefined;
    this.rows.clear();
    for (const lease of this.leases.values()) lease.close();
    for (const cover of this.covers.values()) URL.revokeObjectURL(cover.url);
    this.sources.clear();
    this.leases.clear();
    this.covers.clear();
    this.coverBytes = 0;
  }
}
