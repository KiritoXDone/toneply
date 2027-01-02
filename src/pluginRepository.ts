import type { ExtensionInfo } from "nsh/extensions";
import { validSourceKey } from "./media";
import { repositoryKey } from "./repositoryKey";
import { minSourceBuild, packageLimit, repositoryLimit, sourceHostID } from "./sourceLimits";

type ObjectData = Record<string, unknown>;
class InvalidRepository extends Error {}
const invalid = () => new InvalidRepository("无法验证插件仓库。");
const contents = "https://api.github.com/repos/Kindness-Net/toneply-plugins/contents/sources/";
const raw = "https://raw.githubusercontent.com/Kindness-Net/toneply-plugins/main/sources/";
type Connection = { endpoint: "contents" | "raw" };
type PackageRef = { sha256: string; size: number };
const headerSize = 72;
const maxIndex = 256 * 1024;

export class RepositoryCompatibilityError extends InvalidRepository {
  constructor(kind: "插件仓库" | "插件包") {
    super("此" + kind + "与当前版本不兼容。请从官方仓库获取新版音乐来源。");
    this.name = "RepositoryCompatibilityError";
  }
}

export class RepositoryNetworkError extends Error {
  constructor(readonly mayRetry = false) {
    super("无法连接官方插件仓库，请检查网络后重试。");
    this.name = "RepositoryNetworkError";
  }
}

function active(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("下载已取消。", "AbortError");
}
function ensure(value: unknown): asserts value {
  if (!value) throw invalid();
}
function object(value: unknown): ObjectData {
  ensure(value && typeof value === "object" && !Array.isArray(value));
  return value as ObjectData;
}
function uint(value: unknown, max = 0xffffffff): number {
  ensure(typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= max);
  return value;
}
function sourceBuild(value: unknown, kind: "插件仓库" | "插件包") {
  const build = uint(value);
  if (build < minSourceBuild) throw new RepositoryCompatibilityError(kind);
  return build;
}
function field(value: unknown, max: number) {
  ensure(typeof value === "string" && value.trim().length && value.length <= max &&
    !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value));
  return value;
}
function readJSON(bytes: Uint8Array) {
  try { return object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))); }
  catch { throw invalid(); }
}
function version(text: unknown) {
  ensure(typeof text === "string" && /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(text));
  return text;
}

function wildcardHTTPSRule(rule: ObjectData) {
  if (rule.host !== "*") return false;
  if (rule.scheme !== undefined && rule.schemes !== undefined) return false;
  if (rule.pathPrefix !== undefined || rule.pathPrefixes !== undefined) return false;
  const keys = Object.keys(rule);
  if (!keys.every(k => k === "host" || k === "methods" || k === "scheme" || k === "schemes" || k === "port")) return false;
  // NSH 0.12 Capabilities::within() requires an exact normalized HTTP rule match
  // with the host manifest, including method order.
  const methods = rule.methods;
  if (!Array.isArray(methods) || methods.length !== 3 ||
      methods[0] !== "GET" || methods[1] !== "HEAD" || methods[2] !== "POST") return false;
  const schemes = rule.schemes !== undefined ? rule.schemes : rule.scheme !== undefined ? [rule.scheme] : [];
  if (!Array.isArray(schemes) || schemes.length !== 1 || schemes[0] !== "https") return false;
  if (rule.port !== 443) return false;
  return true;
}

function permissions(value: unknown) {
  const caps = object(value);
  const network = object(caps.network);
  ensure(Array.isArray(network.hosts) && Array.isArray(network.http));
  const hosts = new Set<string>();
  let anyHTTPS = false;
  for (const item of network.hosts) {
    const name = field(item, 253);
    ensure(/^(?:\*\.)?[a-z0-9.-]+$/.test(name));
    hosts.add(name);
  }
  for (const rawRule of network.http) {
    const rule = object(rawRule);
    if (rule.host === "*") {
      ensure(wildcardHTTPSRule(rule));
      anyHTTPS = true;
      continue;
    }
    const name = field(rule.host, 253);
    ensure(/^(?:\*\.)?[a-z0-9.-]+$/.test(name));
    hosts.add(name);
  }
  // Display the signed declarations and check them against the NSHP manifest before installation.
  const grants = anyHTTPS ? ["可访问任意 HTTPS 域名"] : hosts.size ? [hosts.size + " 个网络域名"] : [];
  if (caps.picker) grants.push("选择文件");
  if (caps.openUrl) grants.push("打开网页");
  return { hosts: anyHTTPS ? [] : [...hosts], label: grants.join(" · ") || "无需额外权限" };
}

export type Listing = {
  key: string; name: string; version: string; build: number; api: string;
  summary: string; playback: "native" | "catalog"; grants: string; hosts: string[]; size: number;
  packageBytes(signal?: AbortSignal): Promise<Uint8Array>;
};
type Action = "install" | "update" | "current" | "newer" | "incompatible" | "repair";

export function repositoryAction(candidate: Pick<Listing, "version" | "build" | "api">,
                                 installed?: ExtensionInfo): Action {
  if (candidate.api !== "1.0" || candidate.build < minSourceBuild) return "incompatible";
  if (!installed) return "install";
  const current = installed.version.split(".").map(Number);
  const next = candidate.version.split(".").map(Number);
  if (current.length !== 3 || !current.every(Number.isSafeInteger)) return "incompatible";
  const diff = next.map((part, i) => part - current[i]).find(value => value !== 0) ?? 0;
  if (candidate.build < installed.build || diff < 0) return "newer";
  if (candidate.build > installed.build) return "update";
  if (diff > 0) return "incompatible"; // NSH upgrades require a fresh build number.
  return installed.state === "failed" || installed.state === "incompatible" ? "repair" : "current";
}

// Parse the NSHP v2 manifest only to cross-check the already authenticated
// index. This is not an installer. NSH verifies its signature, certificate,
// host, API, grants and rollback protection before any plugin code runs.
async function checkPackage(bytes: Uint8Array, item: ObjectData) {
  ensure(bytes.length === item.size && bytes.length >= 12);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  ensure(hex === item.sha256);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  ensure(view.getUint32(0) === 0x4e534850 && view.getUint16(4, true) === 2);
  const end = 12 + uint(view.getUint32(8, true), maxIndex);
  ensure(end < bytes.length);
  const header = readJSON(bytes.subarray(12, end));
  const app = object(header.app), extension = object(header.extension);
  ensure(app.id === sourceHostID + "." + item.key && extension.host === sourceHostID &&
    extension.api === item.api && app.name === item.name && app.version === item.version &&
    sourceBuild(app.build, "插件包") === item.build && JSON.stringify(header.capabilities) === JSON.stringify(item.capabilities));
  return bytes;
}

// TPR1 | uint32 LE index length | 64-byte Ed25519 signature | UTF-8 index.
// The local file appends the packages. The official index ends here.
function indexEnd(bytes: Uint8Array) {
  ensure(bytes.length >= 8);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  ensure(view.getUint32(0) === 0x54505231);
  return headerSize + uint(view.getUint32(4, true), maxIndex);
}

async function readBody(response: Response, signal: AbortSignal, size?: number) {
  const limit = size ?? headerSize + maxIndex;
  const declared = response.headers.get("content-length");
  ensure(declared === null || (/^\d+$/.test(declared) && Number(declared) <= limit));
  // Content-Length may describe compressed wire bytes. Always enforce the
  // signed or framed length on the actual, decoded stream.
  const plain = !response.headers.has("content-encoding");
  if (plain && size !== undefined && declared !== null) ensure(Number(declared) === size);
  ensure(response.body);
  const buffer = new Uint8Array(limit);
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  let used = 0, expected = size;
  try {
    for (;;) {
      const part = await reader.read();
      active(signal);
      if (part.done) break;
      ensure(part.value.byteLength > 0 && used + part.value.byteLength <= (expected ?? limit));
      buffer.set(part.value, used);
      used += part.value.byteLength;
      if (expected === undefined && used >= 8) {
        expected = indexEnd(buffer);
        ensure(used <= expected && (!plain || declared === null || Number(declared) === expected));
      }
    }
    ensure(used === expected);
    return used === limit ? buffer : buffer.slice(0, used);
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

async function requestFile(endpoint: Connection["endpoint"], signal?: AbortSignal, file?: PackageRef) {
  active(signal);
  // Only a validated, signed lowercase digest can enter a download path.
  const path = file ? "packages/" + file.sha256 + ".nshpkg" : "index.tpr";
  const api = endpoint === "contents";
  const url = api ? contents + path + "?ref=main" : raw + path;
  const controller = new AbortController();
  let cancel!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => { controller.abort(); reject(new RepositoryNetworkError(true)); };
  });
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 8_000);
  async function request() {
    const response = await fetch(url, {
      method: "GET", signal: controller.signal, credentials: "omit", cache: "no-store",
      // Surface 3xx as a terminal status instead of treating a rejected
      // redirect as an indistinguishable connection failure.
      redirect: "manual", headers: api ? { Accept: "application/vnd.github.raw+json" } : undefined,
    });
    try {
      active(controller.signal);
      ensure(!response.redirected && (!response.url || response.url === url));
      if (response.status !== 200)
        throw new RepositoryNetworkError(api && (response.status === 403 || response.status === 429));
      return await readBody(response, controller.signal, file?.size);
    } finally {
      // Also cancel a response that arrived after the caller stopped waiting.
      if (response.body && !response.body.locked) void response.body.cancel().catch(() => {});
    }
  }
  try {
    return await Promise.race([request(), stopped]);
  } catch (error) {
    active(signal);
    if (error instanceof InvalidRepository || error instanceof RepositoryNetworkError) throw error;
    throw new RepositoryNetworkError(true);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

// Keep the working channel for this page only. Both channels serve the same
// signed bytes and neither can add a URL or change the trust root.
async function download(connection: Connection, signal?: AbortSignal, file?: PackageRef) {
  const first = connection.endpoint;
  try { return await requestFile(first, signal, file); }
  catch (error) {
    active(signal);
    if (!(error instanceof RepositoryNetworkError) || !error.mayRetry) throw error;
    const other = first === "contents" ? "raw" : "contents";
    const body = await requestFile(other, signal, file);
    active(signal);
    connection.endpoint = other;
    return body;
  }
}

async function parseRepository(bytes: Uint8Array, remote?: Connection): Promise<Listing[]> {
  ensure(bytes.length <= repositoryLimit);
  const start = indexEnd(bytes);
  ensure(remote ? start === bytes.length : start < bytes.length);
  const index = bytes.slice(headerSize, start);
  const key = await crypto.subtle.importKey("spki", repositoryKey, { name: "Ed25519" }, false, ["verify"]);
  ensure(await crypto.subtle.verify({ name: "Ed25519" }, key, bytes.slice(8, headerSize), index));
  const data = readJSON(index);
  ensure(data.format === "toneply.repository.v1" && data.host === sourceHostID);
  // The original distribution also used TPR1 and API 1.0. Check the signed runtime first.
  if (data.runtime !== "sources") throw new RepositoryCompatibilityError("插件仓库");
  ensure(Array.isArray(data.entries) && data.entries.length && data.entries.length <= 64);
  const keys = new Set<string>(), listings: Listing[] = [];
  let offset = start;
  for (const raw of data.entries) {
    const item = object(raw);
    ensure(validSourceKey(item.key) && !keys.has(item.key));
    keys.add(item.key);
    ensure(item.playback === "catalog" || item.playback === "native");
    const sha256 = item.sha256;
    ensure(typeof sha256 === "string" && sha256.length === 64 && /^[a-f0-9]{64}$/.test(sha256));
    const size = uint(item.size, packageLimit), from = offset, to = from + size;
    ensure(to <= repositoryLimit && (remote || to <= bytes.length));
    const grants = permissions(item.capabilities);
    listings.push({
      key: item.key, name: field(item.name, 32), summary: field(item.summary, 100),
      version: version(item.version), build: sourceBuild(item.build, "插件仓库"), api: field(item.api, 12),
      playback: item.playback, grants: grants.label, hosts: grants.hosts, size,
      async packageBytes(signal) {
        active(signal);
        const body = remote ? await download(remote, signal, { sha256, size }) : bytes.slice(from, to);
        active(signal);
        const verified = await checkPackage(body, item);
        active(signal);
        return verified;
      },
    });
    offset = to;
  }
  ensure(remote || offset === bytes.length);
  return listings;
}

export function openRepository(bytes: Uint8Array): Promise<Listing[]> {
  return parseRepository(bytes);
}

export async function fetchOfficialRepository(signal: AbortSignal): Promise<Listing[]> {
  const connection: Connection = { endpoint: "contents" };
  const bytes = await download(connection, signal);
  active(signal);
  const listings = await parseRepository(bytes, connection);
  active(signal);
  return listings;
}
