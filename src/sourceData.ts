import { locale } from "nsh";
import { cleanArt } from "./library";
import { trackSource, type CollectionRef, type Track } from "./media";
import type {
  CloudList, MusicSource, SourceComment, SourceIO, SourceOperation, SourcePageRows, SourceProfile, Show,
} from "./source";

// The names a package may implement. They are not permissions.
export const operations = [
  "home", "profile", "signIn", "signOut", "settings", "setSetting",
  "playlists", "playlist", "createPlaylist", "renamePlaylist", "deletePlaylist", "addToPlaylist",
  "removeFromPlaylist", "movePlaylistTrack", "liked", "recent", "played", "like", "saveAlbum", "followArtist",
  "savePlaylist", "savedAlbums", "fm", "stations", "stationNext", "shows", "show", "subscribeShow", "likeEpisode",
  "comments", "postComment", "likeComment", "devices", "remoteState", "remoteUse", "remotePlay", "remotePause",
  "remoteResume", "remoteSeek", "remoteVolume",
] as const satisfies readonly SourceOperation[];
export const sourceOperations: readonly string[] = [
  ...operations, "charts", "recommendations", "songs", "searchSongs", "searchCollections", "suggest",
  "song", "resolveShare", "stream", "findStream", "lyrics", "findLyrics", "findCover",
];

export const writes = new Set<SourceOperation>([
  "createPlaylist", "renamePlaylist", "deletePlaylist", "addToPlaylist", "removeFromPlaylist",
  "movePlaylistTrack", "like", "saveAlbum", "followArtist", "savePlaylist", "played", "subscribeShow",
  "likeEpisode", "postComment", "likeComment",
]);
export const remoteWrites = new Set<SourceOperation>([
  "remoteUse", "remotePlay", "remotePause", "remoteResume", "remoteSeek", "remoteVolume",
]);
export type Grant = "network" | "storage" | "cloud" | "devices" | "enrich";
export const grantNames: Record<Grant, string> = {
  network: "访问声明的网络地址", storage: "保存插件数据", cloud: "更改云端资料", devices: "控制远程设备",
  enrich: "按需匹配歌词与封面",
};
export type SourcePolicy = { build: number; digest?: string; grants: Grant[]; quality?: string };
export const permissionFor = (op: SourceOperation) =>
  writes.has(op) ? "cloud" : remoteWrites.has(op) ? "devices" : undefined;
export function requested(source: MusicSource): Grant[] {
  const has = (ops: Set<SourceOperation>) => Array.from(ops).some(op => typeof source.actions?.[op] === "function");
  const keys: Grant[] = [];
  if (source.permissions?.network?.length) keys.push("network");
  if (source.permissions?.storage) keys.push("storage");
  if (has(writes)) keys.push("cloud");
  if (has(remoteWrites)) keys.push("devices");
  if (source.findCover || source.findLyrics) keys.push("enrich");
  return keys;
}

export function translated(source: MusicSource, text: string, key = text, language = locale()) {
  const choices = source.locales?.[language] ?? source.locales?.[language.split("-")[0]];
  const label = choices?.[key] ?? choices?.[text];
  return typeof label === "string" && label.length && label.length <= 160 ? label : text;
}

export function ensureSource(value: unknown): asserts value {
  if (!value) throw Error("音乐来源返回的内容不符合要求。");
}
type Data = Record<string, unknown>;
function record(value: unknown): Data {
  ensureSource(value && typeof value === "object" && !Array.isArray(value));
  return value as Data;
}
export function displayText(value: unknown, length = 240, optional = false) {
  if (optional && value == null) return "";
  ensureSource(typeof value === "string" && value.length <= length &&
    !/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value));
  const label = value.trim();
  ensureSource(optional || !!label);
  return label;
}
function number(raw: unknown, max = Number.MAX_SAFE_INTEGER) {
  ensureSource(typeof raw === "number" && raw >= 0 && raw <= max && Number.isFinite(raw));
  return raw;
}
function index(raw: unknown) {
  const value = number(raw);
  ensureSource(Number.isSafeInteger(value));
  return value;
}
function positive(raw: unknown) {
  const value = index(raw);
  ensureSource(value > 0);
  return value;
}
function identifier(value: unknown) {
  const id = displayText(value, 256);
  ensureSource(id === value && !/[\s?#]/.test(id) && !/^[a-z]+:\/\//i.test(id));
  return id;
}
function array<T>(value: unknown, f: (raw: unknown) => T, max = 500) {
  ensureSource(Array.isArray(value) && value.length <= max);
  return value.map(f);
}
function profile(raw: unknown): SourceProfile {
  const p = record(raw);
  return { name: displayText(p.name, 80), bio: displayText(p.bio, 300, true),
    membership: displayText(p.membership, 60, true) };
}
function cloudList(raw: unknown): CloudList {
  const p = record(raw);
  return { id: identifier(p.id), title: displayText(p.title), count: index(p.count),
    owned: p.owned === true, fixed: p.fixed !== undefined && p.fixed !== false };
}
function show(raw: unknown): Show {
  const p = record(raw);
  return { id: identifier(p.id), title: displayText(p.title), subtitle: displayText(p.subtitle, 240, true),
    subscribed: p.subscribed === true };
}
function comment(raw: unknown): SourceComment {
  const p = record(raw);
  return { id: identifier(p.id), text: displayText(p.text, 2000), author: displayText(p.author, 80),
    liked: p.liked === true, likes: index(p.likes) };
}
export function sourceTrack(key: string, raw: unknown, allowArt?: (url: string) => boolean): Track {
  const t = record(raw);
  ensureSource(typeof t.id === "string" && trackSource(t as Track) === key);
  const art = cleanArt(t.artwork, key);
  return { id: t.id, title: displayText(t.title, 500), artist: displayText(t.artist, 500, true),
    album: displayText(t.album, 500, true), duration: number(t.duration, 31_536_000),
    artwork: art && (!allowArt || allowArt(art)) ? art : undefined,
    artistID: t.artistID == null ? undefined : positive(t.artistID),
    albumID: t.albumID == null ? undefined : positive(t.albumID) };
}
export function sourceList(key: string, raw: unknown, allowArt?: (url: string) => boolean): CollectionRef {
  const p = record(raw);
  ensureSource(p.source === undefined || p.source === key);
  ensureSource(p.kind === "album" || p.kind === "artist" || p.kind === "playlist");
  const art = cleanArt(p.artwork, key);
  return { id: positive(p.id), kind: p.kind, source: key, title: displayText(p.title, 500),
    count: index(p.count), subtitle: displayText(p.subtitle, 500, true), leader: displayText(p.leader, 240, true) || undefined,
    artwork: art && (!allowArt || allowArt(art)) ? art : undefined };
}
export function pageRows<T>(raw: unknown, f: (value: unknown) => T): SourcePageRows<T> {
  const p = record(raw);
  return { rows: array(p.rows, f), more: p.more === undefined ? undefined : p.more === true,
    nextOffset: p.nextOffset === undefined ? undefined : index(p.nextOffset) };
}

function result(key: string, op: SourceOperation, raw: unknown, allowArt?: (url: string) => boolean) {
  const song = (t: unknown) => sourceTrack(key, t, allowArt), list = (p: unknown) => sourceList(key, p, allowArt);
  switch (op) {
    case "signIn": return profile(raw);
    case "profile": return raw == null ? null : profile(raw);
    case "home": {
      const p = record(raw);
      return { title: displayText(p.title), sections: array(p.sections, section => {
        const s = record(section);
        return { title: displayText(s.title), tracks: s.tracks ? array(s.tracks, song, 100) : [],
          lists: s.lists ? array(s.lists, list, 100) : [] };
      }, 16) };
    }
    case "settings": {
      const data = record(raw);
      ensureSource(Object.keys(data).length <= 32);
      return Object.fromEntries(Object.entries(data).map(([k, v]) => [identifier(k), displayText(v, 160)]));
    }
    case "playlists": return pageRows(raw, cloudList);
    case "createPlaylist": return cloudList(raw);
    case "liked": case "recent": case "playlist": case "show": return pageRows(raw, song);
    case "savedAlbums": return pageRows(raw, list);
    case "shows": case "stations": return pageRows(raw, show);
    case "fm": case "stationNext": return array(raw, song, 100);
    case "comments": return pageRows(raw, comment);
    case "postComment": return comment(raw);
    case "devices": return array(raw, device => {
      const d = record(device);
      return { id: identifier(d.id), name: displayText(d.name, 80), active: d.active === true };
    }, 64);
    case "remoteState": {
      if (raw == null) return null;
      const d = record(raw);
      return { title: displayText(d.title, 240, true), playing: d.playing === true,
        position: number(d.position), duration: number(d.duration), volume: number(d.volume, 100) };
    }
    default: return undefined;
  }
}
export function sourceResult<K extends SourceOperation>(key: string, op: K, raw: unknown, allowArt?: (url: string) => boolean) {
  return result(key, op, raw, allowArt) as SourceIO[K][1];
}
