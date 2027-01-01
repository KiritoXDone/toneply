import type { SourceCapability, SourceSummary, StreamSummary } from "../../templates/theme/sdk";
import { validQuality, type StreamInfo } from "../audioSource";
import { trackSource, validSourceKey, type Track } from "../media";
import type { MusicSource } from "../source";

type Directory = {
  active(): MusicSource | undefined;
  list(): readonly MusicSource[];
  isEnabled(key: string): boolean;
};

// Project function presence only. Do not call a provider or inspect its
// accounts, permissions, settings, network rules or operation results.
function capabilities(source: MusicSource): SourceCapability[] {
  const { catalog, actions } = source;
  const result: SourceCapability[] = [];
  const implemented = (...methods: unknown[]) => methods.some(fn => typeof fn === "function");
  if (implemented(actions?.home)) result.push("home");
  if (implemented(catalog?.charts, catalog?.recommendations, catalog?.songs, catalog?.song)) result.push("catalog");
  if (implemented(catalog?.searchSongs, catalog?.searchCollections, catalog?.suggest)) result.push("search");
  if (implemented(source.resolve)) {
    result.push("playback");
    if (source.qualities?.length) result.push("quality");
  }
  if (implemented(source.lyrics, source.findLyrics)) result.push("lyrics");
  if (implemented(source.findCover)) result.push("cover");
  if (implemented(actions?.playlists, actions?.playlist)) result.push("playlists");
  if (implemented(actions?.fm, actions?.stations, actions?.stationNext)) result.push("radio");
  if (implemented(actions?.shows, actions?.show)) result.push("shows");
  if (implemented(actions?.comments)) result.push("comments");
  if (implemented(actions?.devices, actions?.remoteState)) result.push("devices");
  return result;
}

function label(raw: string, key: string) {
  if (typeof raw !== "string" || /[\\/:@?#=%\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(raw))
    return key;
  return raw.slice(0, 48).replace(/[\ud800-\udfff]/gu, "").trim() || key;
}

/** A fixed-size, detached snapshot for the opt-in sources subscription. */
export function sourceScreen(directory: Directory, track: Track | undefined, info: Readonly<StreamInfo> | undefined,
  preview: boolean): { sources: readonly SourceSummary[]; stream?: StreamSummary } {
  const list = directory.list();
  const playing = track && trackSource(track);
  const active = directory.active()?.key;
  const rows: SourceSummary[] = [];
  function append(item?: MusicSource) {
    if (!item) return;
    const key = item.key;
    if (!validSourceKey(key) || rows.some(row => row.key === key)) return;
    rows.push(Object.freeze({
      key, name: label(item.name, key), enabled: directory.isEnabled(key), active: key === active,
      capabilities: Object.freeze(capabilities(item)),
    }));
  }
  // Keep the two relevant sources addressable even in a large installation.
  if (playing) append(list.find(item => item.key === playing));
  if (active) append(list.find(item => item.key === active));
  for (const item of list) {
    if (rows.length === 16) break;
    append(item);
  }
  const sources = Object.freeze(rows);
  if (!playing || !rows.some(row => row.key === playing && row.enabled)) return { sources };
  // A URL, expiry timestamp, raw excerpt, quality labels and provider fields
  // never cross the theme boundary, even when more stream fields are added.
  const rate = (value: number | undefined, max: number) =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= max ? value : undefined;
  const stream = Object.freeze({
    source: playing, preview, live: info?.live === true,
    quality: validQuality(info?.quality) ? info.quality : undefined,
    format: typeof info?.format === "string" && /^[a-zA-Z0-9.+_-]{1,24}$/.test(info.format) ? info.format : undefined,
    bitrate: rate(info?.bitrate, 1_000_000_000), sampleRate: rate(info?.sampleRate, 3_072_000),
    bitDepth: rate(info?.bitDepth, 64),
  });
  return { sources, stream };
}
