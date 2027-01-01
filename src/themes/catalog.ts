import { catalogKey } from "./catalogKey.ts";

const slots = ["shell", "home", "library", "player", "playerBar", "queue", "lyrics", "mini",
  "desktopLyrics", "settings"] as const;
const topics = ["clock", "lyrics", "audio", "queue", "library", "motion", "sources"] as const;
const mountable = ["home", "library", "player", "playerBar", "queue", "lyrics"] as const;
export type ThemeSlot = typeof slots[number];
export type ThemeSubscription = typeof topics[number];
type Choice = { value: string; label: string };
type ThemeOption = { key: string; label: string; choices: Choice[]; default: string };
export interface ThemeManifest {
  id: string;
  name: string;
  author: string;
  version: string;
  api: "1.0";
  summary: string;
  slots: ThemeSlot[];
  mounts?: ThemeSlot[];
  subscriptions?: Partial<Record<ThemeSlot, ThemeSubscription[]>>;
  options?: ThemeOption[];
  shortcuts?: { key: string; label: string }[];
}
export type ThemePackage = { format: "toneply.theme.v1"; manifest: ThemeManifest; source: string };
export type ThemeListing = {
  manifest: ThemeManifest;
  size: number;
  download(signal?: AbortSignal): Promise<ThemePackage>;
};

export const themeLimit = 384 * 1024;
const sourceLimit = 256 * 1024;
export const themeCatalog = {
  format: "toneply.theme-catalog.v1", maxSize: 256 * 1024, maxEntries: 64,
} as const;

class InvalidTheme extends Error {}
function ensure(value: unknown): asserts value {
  if (!value) throw new InvalidTheme("无法验证主题包或主题目录。");
}

function readJSON(bytes: Uint8Array): unknown {
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new InvalidTheme("无法读取主题数据。"); }
}

function fields(value: unknown, names: readonly string[]): Record<string, unknown> {
  ensure(value && typeof value === "object" && !Array.isArray(value));
  ensure(Object.keys(value).every(name => names.includes(name)));
  return value as Record<string, unknown>;
}

function text(value: unknown, max: number): string {
  ensure(typeof value === "string" && value.length <= max && value.trim().length &&
    !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069\ud800-\udfff]/u.test(value));
  return value;
}

function list(value: unknown, max: number, min = 0): unknown[] {
  ensure(Array.isArray(value) && value.length >= min && value.length <= max);
  return value;
}

function unique<T>(items: T[], key: (item: T) => string) {
  ensure(new Set(items.map(key)).size === items.length);
  return items;
}

function selection<T extends string>(value: unknown, allowed: readonly T[], min = 0): T[] {
  const items = list(value, allowed.length, min);
  ensure(items.every((item): item is T => typeof item === "string" && allowed.includes(item as T)));
  return unique(items, item => item);
}

function option(value: unknown): ThemeOption {
  const item = fields(value, ["key", "label", "choices", "default"]);
  const key = text(item.key, 32);
  ensure(/^[a-z][a-zA-Z0-9]*$/.test(key) && !Object.hasOwn(Object.prototype, key));
  const choices = unique(list(item.choices, 16, 1).map(raw => {
    const choice = fields(raw, ["value", "label"]);
    return { value: text(choice.value, 64), label: text(choice.label, 48) };
  }), choice => choice.value);
  const initial = text(item.default, 64);
  ensure(choices.some(choice => choice.value === initial));
  return { key, label: text(item.label, 48), choices, default: initial };
}

export function validThemeId(id: unknown): id is string {
  return typeof id === "string" && /^[a-z][a-z0-9-]{0,47}$/.test(id) &&
    id !== "needle" && id !== "tape" && !Object.hasOwn(Object.prototype, id);
}

export function parseThemeManifest(value: unknown): ThemeManifest {
  const data = fields(value, ["id", "name", "author", "version", "api", "summary", "slots",
    "mounts", "subscriptions", "options", "shortcuts"]);
  const id = data.id, version = text(data.version, 20);
  ensure(validThemeId(id));
  ensure(/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(version) && data.api === "1.0");
  const result: ThemeManifest = {
    id, name: text(data.name, 48), author: text(data.author, 64), version, api: data.api,
    summary: text(data.summary, 160), slots: selection(data.slots, slots, 1),
  };
  ensure(result.slots.some(slot => slot !== "settings"));
  if (data.mounts !== undefined) {
    ensure(result.slots.includes("shell"));
    result.mounts = selection(data.mounts, mountable);
  }
  if (data.subscriptions !== undefined) {
    const declarations = fields(data.subscriptions, result.slots);
    result.subscriptions = {};
    for (const slot of result.slots) {
      if (!Object.hasOwn(declarations, slot)) continue;
      const requested = selection(declarations[slot], topics);
      if (slot === "desktopLyrics") ensure(requested.every(topic => topic === "lyrics"));
      result.subscriptions[slot] = requested;
    }
  }
  if (data.options !== undefined) result.options = unique(list(data.options, 16).map(option), item => item.key);
  if (data.shortcuts !== undefined) {
    result.shortcuts = unique(list(data.shortcuts, 26).map(raw => {
      const shortcut = fields(raw, ["key", "label"]);
      const key = text(shortcut.key, 1);
      ensure(/^[a-zA-Z]$/.test(key));
      return { key, label: text(shortcut.label, 48) };
    }), item => item.key.toLowerCase());
  }
  return result;
}

// Local packages and catalog downloads use the same parser. Only the theme VM
// may interpret source, which stays opaque throughout validation and signing.
export function parseTheme(bytes: Uint8Array): ThemePackage {
  ensure(bytes.length > 0 && bytes.length <= themeLimit);
  const data = fields(readJSON(bytes), ["format", "manifest", "source"]);
  const source = data.source;
  ensure(data.format === "toneply.theme.v1" && typeof source === "string" && source.trim().length &&
    !/[\u0000\ud800-\udfff]/u.test(source) && new TextEncoder().encode(source).length <= sourceLimit);
  return { format: data.format, manifest: parseThemeManifest(data.manifest), source };
}

export async function themeDigest(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

export function themeUpdate(candidate: ThemeManifest, installed?: ThemeManifest): "install" | "update" | "current" | "newer" {
  if (!installed || candidate.id !== installed.id) return "install";
  const current = installed.version.split(".").map(Number);
  const next = candidate.version.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (next[i] !== current[i]) return next[i] > current[i] ? "update" : "newer";
  }
  return "current";
}

const contents = "https://api.github.com/repos/Kindness-Net/toneply-themes/contents/v1/";
const raw = "https://raw.githubusercontent.com/Kindness-Net/toneply-themes/main/v1/";
type Connection = { endpoint: "contents" | "raw" };
type FileRef = { sha256: string; size: number };

class NetworkError extends Error {
  readonly retry: boolean;
  constructor(retry: boolean) {
    super("无法连接主题仓库，请检查网络后重试。");
    this.retry = retry;
  }
}

function active(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("下载已取消。", "AbortError");
}

// TPT1 | uint32 LE byte length | 64-byte Ed25519 signature | UTF-8 index.
const headerSize = 72;
function indexSize(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = view.getUint32(4, true);
  ensure(view.getUint32(0) === 0x54505431 && length > 0 && length <= themeCatalog.maxSize);
  return headerSize + length;
}

async function readBody(response: Response, signal: AbortSignal, size?: number) {
  const limit = size ?? headerSize + themeCatalog.maxSize;
  const declared = response.headers.get("content-length");
  ensure(declared === null || (/^\d+$/.test(declared) && Number(declared) <= limit));
  // Compressed Content-Length describes the wire bytes. Check the actual
  // decoded length against the frame or signed package size in all cases.
  const plain = !response.headers.has("content-encoding") && declared !== null;
  if (plain && size !== undefined) ensure(Number(declared) === size);
  ensure(response.body);
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  const bytes = new Uint8Array(limit);
  let used = 0, expected = size;
  try {
    for (;;) {
      const part = await reader.read();
      active(signal);
      if (part.done) break;
      ensure(part.value.length && used + part.value.length <= (expected ?? limit));
      bytes.set(part.value, used);
      used += part.value.length;
      if (expected === undefined && used >= 8) {
        expected = indexSize(bytes);
        ensure(used <= expected && (!plain || Number(declared) === expected));
      }
    }
    ensure(used === expected);
    return bytes.subarray(0, used);
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

async function request(endpoint: Connection["endpoint"], signal?: AbortSignal, file?: FileRef) {
  active(signal);
  const path = file ? "packages/" + file.sha256 + ".toneplytheme" : "index.tpt";
  const api = endpoint === "contents";
  const url = api ? contents + path + "?ref=main" : raw + path;
  const controller = new AbortController();
  let cancel!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => { controller.abort(); reject(new NetworkError(true)); };
  });
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 8_000);
  async function load() {
    const response = await fetch(url, {
      method: "GET", signal: controller.signal, credentials: "omit", cache: "no-store",
      redirect: "manual", headers: api ? { Accept: "application/vnd.github.raw+json" } : undefined,
    });
    try {
      active(controller.signal);
      ensure(!response.redirected && (!response.url || response.url === url));
      if (response.status !== 200)
        throw new NetworkError(api && (response.status === 403 || response.status === 429));
      return await readBody(response, controller.signal, file?.size);
    } finally {
      if (response.body && !response.body.locked) void response.body.cancel().catch(() => {});
    }
  }
  try { return await Promise.race([load(), stopped]); }
  catch (error) {
    active(signal);
    if (error instanceof InvalidTheme || error instanceof NetworkError) throw error;
    throw new NetworkError(true);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

// Retry connection failures and API quotas only. A redirect or validation
// failure on either channel is final, including during a package download.
async function download(connection: Connection, signal?: AbortSignal, file?: FileRef) {
  const first = connection.endpoint;
  try { return await request(first, signal, file); }
  catch (error) {
    active(signal);
    if (!(error instanceof NetworkError) || !error.retry) throw error;
    const other = first === "contents" ? "raw" : "contents";
    const bytes = await request(other, signal, file);
    active(signal);
    connection.endpoint = other;
    return bytes;
  }
}

export async function fetchThemes(signal?: AbortSignal): Promise<ThemeListing[]> {
  const connection: Connection = { endpoint: "contents" };
  const bytes = await download(connection, signal);
  active(signal);
  const index = bytes.subarray(headerSize);
  const key = await crypto.subtle.importKey("spki", catalogKey, { name: "Ed25519" }, false, ["verify"]);
  ensure(await crypto.subtle.verify({ name: "Ed25519" }, key, bytes.subarray(8, headerSize), index));
  active(signal);
  const data = fields(readJSON(index), ["format", "entries"]);
  ensure(data.format === themeCatalog.format);
  const ids = new Set<string>();
  return list(data.entries, themeCatalog.maxEntries, 1).map(raw => {
    const entry = fields(raw, ["manifest", "size", "sha256"]);
    const { sha256, size } = entry;
    ensure(typeof sha256 === "string" && /^[a-f0-9]{64}$/.test(sha256));
    ensure(typeof size === "number" && Number.isSafeInteger(size) && size > 0 && size <= themeLimit);
    const info = parseThemeManifest(entry.manifest);
    ensure(!ids.has(info.id));
    ids.add(info.id);
    // Keep the signed snapshot separate from the manifest exposed to the UI.
    const expected = JSON.stringify(info);
    return {
      manifest: info, size,
      async download(signal?: AbortSignal) {
        const body = await download(connection, signal, { sha256, size });
        active(signal);
        const digest = await themeDigest(body);
        active(signal);
        ensure(digest === sha256);
        const parsed = parseTheme(body);
        ensure(JSON.stringify(parsed.manifest) === expected);
        return parsed;
      },
    };
  });
}
