// Stable references only. The queue never stores credentials or playback URLs.
export type Track = {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  artwork?: string;
  artistID?: number;
  albumID?: number;
};

export type CollectionKind = "playlist" | "album" | "artist";

export type CollectionRef = {
  id: number;
  source?: string;
  kind: CollectionKind;
  title: string;
  subtitle: string;
  leader?: string;
  artwork?: string;
  count: number;
};

// Only collections saved by the original single-source client omit a key.
export const legacySource = "netease";
const reservedSources = new Set(["local", "toneply", "file", "blob", "data", "http", "https", "nsh"]);

export function validSourceKey(key: unknown): key is string {
  return typeof key === "string" && /^[a-z][a-z0-9]{0,31}$/.test(key) && !reservedSources.has(key) &&
    !Object.hasOwn(Object.prototype, key) && key !== "prototype";
}

export function collectionSource(list: CollectionRef): string {
  return list.source === undefined ? legacySource : list.source;
}

export const firstPlay: Track = {
  id: "toneply:tide",
  title: "潮汐来信",
  artist: "Toneply",
  album: "叠音 · 原创试听",
  duration: 66.5,
};

// A numeric catalog ID and an opaque provider ID are separate namespaces,
// even when the opaque identifier consists entirely of digits.
function parseTrack(track: Track) {
  if (typeof track.id !== "string") return;
  const match = /^([^:-]{1,32})(?::([1-9]\d{0,15})|-open:([A-Za-z0-9_+=/-]{1,256}))$/.exec(track.id);
  if (!match || !validSourceKey(match[1])) return;
  if (match[3] !== undefined) return { source: match[1], id: match[3] };
  const id = Number(match[2]);
  if (Number.isSafeInteger(id)) return { source: match[1], id };
}

export function trackSource(track: Track): string | undefined {
  return parseTrack(track)?.source;
}

export function cloudID(track: Track): number | undefined {
  const id = parseTrack(track)?.id;
  return typeof id === "number" ? id : undefined;
}

// OpenAPI song identifiers are opaque. They are not the decimal identifiers
// used by public share links and must never be converted into a number.
export function openID(track: Track): string | undefined {
  const id = parseTrack(track)?.id;
  return typeof id === "string" ? id : undefined;
}

export function isCloudTrack(track: Track): boolean {
  return trackSource(track) !== undefined;
}

export function sourceLabel(track: Track, name = "在线音乐") {
  if (isCloudTrack(track)) return name;
  return track.id === firstPlay.id ? "原创试听" : "本机文件";
}

export function clock(seconds: number) {
  const value = Number.isFinite(seconds) ? Math.floor(Math.max(seconds, 0)) : 0;
  const pad = (n: number) => String(n).padStart(2, "0");
  const minutes = Math.floor(value / 60);
  return (minutes >= 60 ? Math.floor(minutes / 60) + ":" + pad(minutes % 60) : minutes)
    + ":" + pad(value % 60);
}

export function clamp(n: number, low: number, high: number) {
  return Math.max(low, Math.min(high, Number.isFinite(n) ? n : low));
}
