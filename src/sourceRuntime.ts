import { Storage, type StorageModule } from "nsh";
import { validSourceKey } from "./media";
import type { SourcePermissions, SourceRule } from "./source";

export type { SourceRule };
type Method = SourceRule["methods"][number];
export type SourceGrants = SourcePermissions;
export type SourceRequest = {
  url: string;
  method?: Method;
  body?: string;
  responseType?: "json" | "text" | "base64";
};
export type SourceOptions = { allowPost?: boolean };
type Services = {
  storage?: Pick<StorageModule, "getItem" | "setItem" | "removeItem">;
  fetch?: typeof fetch;
};
const storageLimit = 64 * 1024;
const responseLimit = 64 * 1024;
const imageLimit = 8 * 1024 * 1024;
const audioLimit = 64 * 1024 * 1024;
const imageTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]);
const audioTypes = new Set([
  "audio/mpeg", "audio/mp3", "audio/mp4", "audio/x-m4a", "audio/aac",
  "audio/flac", "audio/x-flac", "audio/wav", "audio/x-wav", "audio/wave",
  "audio/ogg", "audio/opus", "audio/webm", "audio/aiff", "audio/x-aiff",
  "audio/caf", "audio/x-caf", "application/octet-stream",
]);
const invalid = () => Error("音源请求无效或未获授权。");

function check(value: unknown): asserts value {
  if (!value) throw invalid();
}

export function sourceObject(value: unknown, fields?: string[]) {
  check(value && typeof value === "object" && !Array.isArray(value));
  const proto = Object.getPrototypeOf(value);
  check(proto === null || proto === Object.prototype);
  if (fields) check(Object.keys(value).every(key => fields.includes(key)));
  return value as Record<string, unknown>;
}

function fits(text: string, bytes: number) {
  return text.length <= bytes && new TextEncoder().encode(text).length <= bytes;
}

// Count before stringify, including repeated references, to bound expansion of
// host inputs. No class instances, accessors, functions or cycles cross the VM.
export function sourceJSON(value: unknown, bytes: number) {
  let nodes = 8192, left = bytes;
  function visit(item: unknown, depth: number) {
    check(--nodes >= 0 && depth <= 24);
    if (typeof item === "string") check((left -= item.length) >= 0);
    else if (item !== null && typeof item === "object") {
      const array = Array.isArray(item);
      const custom = Object.getOwnPropertyDescriptor(item, "toJSON");
      check(!custom || ("value" in custom && typeof custom.value !== "function"));
      if (array) check(Object.getPrototypeOf(item) === Array.prototype && item.length <= nodes);
      else sourceObject(item);
      const keys = Object.keys(item);
      if (array) check(keys.length === item.length);
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (array) check(key === String(i));
        const field = Object.getOwnPropertyDescriptor(item, key)!;
        check("value" in field && (left -= key.length) >= 0);
        if (array || field.value !== undefined) visit(field.value, depth + 1);
      }
    } else check(item === null || typeof item === "boolean" || Number.isFinite(item));
  }
  visit(value, 0);
  const text = JSON.stringify(value);
  check(typeof text === "string" && fits(text, bytes));
  return text;
}

function pathAllowed(path: string) {
  return /^\/[A-Za-z0-9._~/-]*$/.test(path) && !path.includes("//") &&
    !path.split("/").some(part => part === "." || part === "..");
}

export function validSourceHost(host: unknown): host is string {
  return typeof host === "string" && host.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) &&
    !/\.(?:localhost|local|internal)$/.test(host);
}

// An installation receives only the subset selected by the user. The native
// NSH manifest is still an independent upper bound on every real request.
export function parseGrants(raw: unknown): SourceGrants {
  const { network, storage } = sourceObject(raw, ["network", "storage"]);
  check(storage === undefined || typeof storage === "boolean");
  const result: SourceGrants = {};
  if (storage !== undefined) result.storage = storage;
  if (network !== undefined) {
    check(Array.isArray(network) && network.length <= 16);
    const seen = new Set<string>();
    result.network = network.map(rule => {
      const { host, pathPrefix, methods } = sourceObject(rule, ["host", "pathPrefix", "methods"]);
      check(validSourceHost(host));
      check(typeof pathPrefix === "string" && pathPrefix.length <= 256 && pathAllowed(pathPrefix));
      check(Array.isArray(methods) && methods.length >= 1 && methods.length <= 2);
      return { host, pathPrefix, methods: methods.map(method => {
        check(method === "GET" || method === "POST");
        const key = method + " " + host + pathPrefix;
        check(!seen.has(key));
        seen.add(key);
        return method;
      }) };
    });
  }
  return result;
}

export function sourceActive(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException("音源操作已取消。", "AbortError");
}

// Race the cancellation even when a fetch, reader or storage backend ignores
// its signal. The underlying task must recheck before committing any effects.
export async function sourceTask<T>(signals: (AbortSignal | undefined)[], timeout: number,
                                   run: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  for (const signal of signals) if (signal) sourceActive(signal);
  let cancel!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => { controller.abort(); reject(invalid()); };
  });
  for (const signal of signals) signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, timeout);
  try {
    const result = await Promise.race([run(controller.signal), stopped]);
    sourceActive(controller.signal);
    return result;
  } catch {
    // Neither remote errors nor caller-supplied abort reasons are public.
    for (const signal of signals) if (signal) sourceActive(signal);
    throw invalid();
  } finally {
    clearTimeout(timer);
    for (const signal of signals) signal?.removeEventListener("abort", cancel);
  }
}

async function readBytes(response: Response, limit: number, signal: AbortSignal) {
  const size = response.headers.get("content-length");
  check(size === null || (/^\d+$/.test(size) && Number(size) <= limit));
  const chunks: Uint8Array[] = [];
  let used = 0;
  if (response.body) {
    const reader = response.body.getReader();
    const cancel = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      for (;;) {
        const part = await reader.read();
        sourceActive(signal);
        if (part.done) break;
        check(part.value.length > 0 && used + part.value.length <= limit);
        chunks.push(part.value);
        used += part.value.length;
      }
    } finally {
      signal.removeEventListener("abort", cancel);
      reader.releaseLock();
    }
  }
  const out = new Uint8Array(used);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}

function asciiAt(bytes: Uint8Array, offset: number, text: string) {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i++) if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  return true;
}

function validMediaBytes(bytes: Uint8Array, kind: "image" | "audio") {
  if (bytes.length < 4) return false;
  if (kind === "image") {
    return (bytes.length >= 8 && bytes[0] === 0x89 && asciiAt(bytes, 1, "PNG\r\n\x1a\n")) ||
      (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ||
      (bytes.length >= 6 && (asciiAt(bytes, 0, "GIF87a") || asciiAt(bytes, 0, "GIF89a"))) ||
      (bytes.length >= 12 && asciiAt(bytes, 0, "RIFF") && asciiAt(bytes, 8, "WEBP")) ||
      (bytes.length >= 12 && asciiAt(bytes, 4, "ftyp"));
  }
  return asciiAt(bytes, 0, "ID3") || asciiAt(bytes, 0, "fLaC") || asciiAt(bytes, 0, "OggS") ||
    asciiAt(bytes, 0, "caff") ||
    (bytes.length >= 12 && asciiAt(bytes, 0, "RIFF") && asciiAt(bytes, 8, "WAVE")) ||
    (bytes.length >= 12 && asciiAt(bytes, 0, "FORM") && (asciiAt(bytes, 8, "AIFF") || asciiAt(bytes, 8, "AIFC"))) ||
    (bytes.length >= 12 && asciiAt(bytes, 4, "ftyp")) ||
    (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) ||
    (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x18) !== 0x08 && bytes[1] !== 0xff);
}

function mediaType(response: Response, kind: "image" | "audio") {
  const raw = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (kind === "image") {
    check(imageTypes.has(raw));
    return raw;
  }
  check(audioTypes.has(raw));
  return raw;
}

async function readResponse(response: Response, type: SourceRequest["responseType"], signal: AbortSignal) {
  const bytes = await readBytes(response, responseLimit, signal);
  const used = bytes.length;
  if (type === "base64") {
    let binary = "";
    for (let i = 0; i < used; i += 1024)
      binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 1024, used)));
    return btoa(binary);
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (type === "text") return text;
  if (!used && (response.status === 204 || response.status === 205)) return null;
  const data: unknown = JSON.parse(text);
  sourceJSON(data, responseLimit);
  return data;
}

function validName(name: unknown): name is string {
  return typeof name === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(name) &&
    !Object.hasOwn(Object.prototype, name) && name !== "prototype";
}

// The installation key and permission snapshot come from the host. Guest
// messages cannot choose a namespace, modify grants or authorize a POST.
export class SourceRuntime {
  private grants: SourceGrants;
  private epoch = new AbortController();
  private readonly resets = new Set<() => void>();
  private readonly invalidations = new Set<() => void>();
  private readonly imageSlotListeners = new Set<() => void>();
  private disposed = false;
  private requests = 0;
  private imageRequests = 0;
  private audioRequests = 0;
  private pending = Promise.resolve();
  private queued = 0;
  private removal?: Promise<void>;
  private readonly storageKey: string;
  private readonly storage: NonNullable<Services["storage"]>;

  constructor(readonly key: string, grants: SourceGrants, private readonly services: Services = {}) {
    check(validSourceKey(key));
    this.grants = parseGrants(grants);
    this.storageKey = "toneply.source.v1." + key;
    this.storage = services.storage ?? Storage;
  }

  get signal() { return this.epoch.signal; }

  onReset(listener: () => void) {
    if (!this.disposed) this.resets.add(listener);
    return () => { this.resets.delete(listener); };
  }

  onInvalidate(listener: () => void) {
    if (!this.disposed) this.invalidations.add(listener);
    return () => { this.invalidations.delete(listener); };
  }

  onImageSlotFree(listener: () => void) {
    if (!this.disposed) this.imageSlotListeners.add(listener);
    return () => { this.imageSlotListeners.delete(listener); };
  }

  private invalidate() {
    for (const listener of [...this.invalidations]) {
      try { listener(); } catch { /* Cleanup must survive a failed observer. */ }
    }
  }

  // Called by SourceGuest only when it actually loses retained closure state.
  guestReset() {
    for (const listener of [...this.resets]) {
      try { listener(); } catch { /* Cleanup must survive a failed observer. */ }
    }
  }

  allows(url: string, method: Method = "GET") {
    if (this.signal.aborted || typeof url !== "string" || url.length > 4096 ||
        !url.startsWith("https://") || /[^\x21-\x7e]|[#\\]/.test(url)) return false;
    try {
      const parsed = new URL(url);
      // Reject any normalization, including dot segments and encoded hosts.
      if (parsed.href !== url || parsed.username || parsed.password || parsed.port ||
          !pathAllowed(parsed.pathname)) return false;
      return !!this.grants.network?.some(rule => rule.host === parsed.hostname &&
        rule.methods.includes(method) && (parsed.pathname === rule.pathPrefix ||
          parsed.pathname.startsWith(rule.pathPrefix.endsWith("/") ? rule.pathPrefix : rule.pathPrefix + "/")));
    } catch { return false; }
  }

  async request(input: SourceRequest, signal?: AbortSignal, options?: SourceOptions) {
    const { url, method = "GET", body, responseType = "json" } =
      sourceObject(input, ["url", "method", "body", "responseType"]);
    check(typeof url === "string" && (method === "GET" || (method === "POST" && options?.allowPost === true)));
    check(this.allows(url, method) && this.requests < 4);
    check(responseType === "json" || responseType === "text" || responseType === "base64");
    check(body === undefined || (typeof body === "string" && method === "POST" && fits(body, 32 * 1024)));
    return sourceTask([this.signal, signal], 8_000, async task => {
      this.requests++;
      let response: Response | undefined;
      try {
        response = await (this.services.fetch ?? fetch)(url, {
          method, body, signal: task, redirect: "manual", credentials: "omit", cache: "no-store",
          headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        });
        sourceActive(task);
        check(!response.redirected && (!response.url || response.url === url) &&
          response.status >= 200 && response.status <= 599 && Math.floor(response.status / 100) !== 3);
        const data = await readResponse(response, responseType, task);
        return { status: response.status, data };
      } finally {
        this.requests--;
        if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
      }
    });
  }

  async fetchMedia(url: string, kind: "image" | "audio", signal?: AbortSignal) {
    check(typeof url === "string" && this.allows(url, "GET"));
    const busy = kind === "image" ? this.imageRequests >= 4 : this.audioRequests >= 2;
    if (busy) throw Object.assign(invalid(), { code: "BUSY" });
    const limit = kind === "image" ? imageLimit : audioLimit;
    const timeout = kind === "image" ? 12_000 : 30_000;
    return sourceTask([this.signal, signal], timeout, async task => {
      if (kind === "image") this.imageRequests++;
      else this.audioRequests++;
      let response: Response | undefined;
      try {
        response = await (this.services.fetch ?? fetch)(url, {
          method: "GET", signal: task, redirect: "manual", credentials: "omit", cache: "no-store",
        });
        sourceActive(task);
        check(!response.redirected && (!response.url || response.url === url) && response.status === 200);
        const type = mediaType(response, kind);
        const bytes = await readBytes(response, limit, task);
        check(validMediaBytes(bytes, kind));
        return { bytes, type };
      } finally {
        if (kind === "image") {
          this.imageRequests--;
          for (const listener of [...this.imageSlotListeners]) {
            try { listener(); } catch {}
          }
        } else this.audioRequests--;
        if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
      }
    });
  }

  get(name: string, signal?: AbortSignal) {
    return this.access(name, signal);
  }
  async set(name: string, value: unknown, signal?: AbortSignal) {
    await this.access(name, signal, sourceJSON(value, storageLimit));
  }
  async remove(name: string, signal?: AbortSignal) {
    await this.access(name, signal, null);
  }

  // A single ordered record bounds the entire namespace, including names.
  // Snapshot values before enqueueing and recheck revocation after each read.
  private async access(name: string, signal?: AbortSignal, change?: string | null) {
    check(this.grants.storage === true && validName(name) && this.queued < 8);
    return sourceTask([this.signal, signal], 8_000, task => {
      this.queued++;
      const result = this.pending.then(async () => {
        sourceActive(task);
        const raw = await this.storage.getItem(this.storageKey);
        sourceActive(task);
        check(raw === null || fits(raw, storageLimit));
        const record = sourceObject(raw === null ? {} : JSON.parse(raw));
        check(Object.keys(record).every(validName));
        if (change === undefined) {
          const value: unknown = Object.hasOwn(record, name) ? record[name] : null;
          sourceJSON(value, storageLimit);
          return value;
        }
        if (change === null) delete record[name];
        else record[name] = JSON.parse(change);
        await this.storage.setItem(this.storageKey, sourceJSON(record, storageLimit));
      });
      const done = () => { this.queued--; };
      this.pending = result.then(done, done);
      return result;
    });
  }

  update(grants: SourceGrants) {
    check(!this.disposed);
    this.grants = parseGrants(grants);
    if (!this.signal.aborted) {
      const previous = this.epoch;
      this.epoch = new AbortController();
      previous.abort();
    }
    this.invalidate();
  }
  pause() {
    this.epoch.abort();
    this.invalidate();
  }
  resume() {
    if (!this.disposed && this.signal.aborted) this.epoch = new AbortController();
  }
  dispose() {
    this.disposed = true;
    this.pause();
    this.resets.clear();
    this.invalidations.clear();
    this.imageSlotListeners.clear();
  }
  uninstall() {
    this.dispose();
    // NSH orders this after any already submitted write. A queued read that
    // has yet to finish cannot submit another write after dispose().
    return this.removal ??= this.storage.removeItem(this.storageKey).catch(() => {
      this.removal = undefined;
      throw Error("无法移除音源数据。");
    });
  }
}
