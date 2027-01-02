import { validSourceKey, type Track } from "./media";

export type Excerpt = { start: number; end: number };
/** Facts supplied by the source for this rendition, never inferred from a URL. */
export type StreamInfo = {
  quality?: string;
  format?: string;
  /** Bits per second. */
  bitrate?: number;
  /** Samples per second. */
  sampleRate?: number;
  bitDepth?: number;
  /** Expiry of this media URL in Unix milliseconds, independent of account expiry. */
  expiresAt?: number;
  /** An unseekable live stream. Cannot be combined with a preview. */
  live?: boolean;
  /** Host-assigned key of the fallback source ("local" or another source key) when substituted. */
  source?: string;
};
export type Stream = StreamInfo & {
  url: string;
  /** The source must deliver an already clipped excerpt, in absolute song seconds. */
  preview?: Excerpt;
};
export type StreamResolver = (track: Track, signal: AbortSignal, quality?: string) => Promise<Stream>;

// Only these states can reach playback UI. Never propagate a URL, server
// response, device profile, request body or account token through an error.
export const notices = {
  catalog: "这个来源只提供曲库浏览，请在官方页面播放。",
  missing: "需要对应的音乐来源插件才能播放。",
  setup: "请在设置中连接音乐来源。",
  signIn: "请登录有播放权限的账号。",
  expired: "登录已过期，请重新登录。",
  denied: "当前授权无法播放这首歌。",
  unmatched: "未能确认这首歌的版本，请在连接后重新搜索。",
  unavailable: "这个音乐来源暂时无法播放这首歌。",
  network: "暂时无法连接音乐来源，请稍后重试。",
  interrupted: "播放连接已中断，请重试。",
  limit: "请求已达限制，请稍后重试。",
  format: "音乐来源未返回可用的音频信息。",
  offline: "已启用离线模式，播放在线歌曲需要联网。",
} as const;
export type Issue = keyof typeof notices;
export class SourceError extends Error {
  readonly reason: Issue;
  constructor(reason: Issue) {
    super(notices[reason]);
    this.reason = reason;
  }
}

export function validQuality(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,32}$/.test(value);
}

function positive(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= max;
}

// Copy only scalar display fields. A plugin can return extra properties or
// change its original object after resolution. Keep neither in player state.
export function readStream(stream: Stream) {
  try { return projectStream(stream); }
  catch { throw new SourceError("format"); } // A getter can throw private diagnostics.
}

function projectStream(stream: Stream) {
  if (!stream || typeof stream !== "object") throw new SourceError("format");
  const { url, preview, quality, format, bitrate, sampleRate, bitDepth, expiresAt, live, source } = stream;
  if (typeof url !== "string" || !url) throw new SourceError("format");
  let excerpt: Excerpt | undefined;
  if (preview !== undefined) {
    const { start, end } = preview ?? {};
    if (live === true || !Number.isFinite(start) || !Number.isFinite(end) ||
        start < 0 || end <= start || end > 86400) throw new SourceError("format");
    excerpt = Object.freeze({ start, end });
  }
  const info: StreamInfo = {};
  if (validQuality(quality)) info.quality = quality;
  if (typeof format === "string" && /^[a-zA-Z0-9.+_-]{1,24}$/.test(format)) info.format = format;
  if (positive(bitrate, 1_000_000_000)) info.bitrate = bitrate;
  if (positive(sampleRate, 3_072_000)) info.sampleRate = sampleRate;
  if (positive(bitDepth, 64)) info.bitDepth = bitDepth;
  if (typeof live === "boolean") info.live = live;
  if (expiresAt !== undefined) {
    if (!Number.isSafeInteger(expiresAt)) throw new SourceError("format");
    info.expiresAt = expiresAt;
  }
  if (source !== undefined) {
    if (source !== "local" && !validSourceKey(source)) throw new SourceError("format");
    info.source = source;
  }
  return { url, excerpt, info: Object.keys(info).length ? Object.freeze(info) : undefined };
}
