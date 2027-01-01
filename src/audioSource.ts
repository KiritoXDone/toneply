import type { Track } from "./media";

export type Excerpt = { start: number; end: number };
export type Stream = { url: string; preview?: Excerpt };
export type StreamResolver = (track: Track, signal: AbortSignal) => Promise<Stream>;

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
