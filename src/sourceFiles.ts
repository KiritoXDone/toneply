import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile, type Stats } from "fs/promises";
import { legacySource, validSourceKey } from "./media";
import type { MusicSource, Quality, SourceLocales, SourceOption, SourcePage, SourcePermissions } from "./source";
import { operations, sourceOperations } from "./sourceData";
import { validSourceCode } from "./sourceGuest";
import { minSourceBuild } from "./sourceLimits";
import { parseGrants, sourceJSON, sourceObject, validSourceHost } from "./sourceRuntime";

export type SourcePackage = {
  format: "toneply.source";
  api: "1.0";
  version: string;
  build: number;
  key: string;
  name: string;
  description?: string;
  operations: string[];
  pages?: SourcePage[];
  options?: SourceOption[];
  qualities?: Quality[];
  locales?: SourceLocales;
  requiresAccount?: MusicSource["requiresAccount"];
  permissions?: SourcePermissions;
  categories?: string[];
  shareHosts?: string[];
  code: string;
};

export const sourcePackageLimit = 384 * 1024;
const maxInstalled = 16;
const reserved = new Set([legacySource, "qqmusic", "kugou"]);
const protectedOperations = new Set<string>([...operations, "stream", "lyrics", "cover"]);
const parent = "${dataDir}/toneply";
const directory = parent + "/sources-v1";
const extension = ".toneplysource";
const decode = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const invalid = () => Error("无法读取音源包。请检查文件格式和版本。");

function check(value: unknown): asserts value {
  if (!value) throw invalid();
}
function validKey(key: unknown): key is string {
  return validSourceKey(key) && !reserved.has(key);
}
function label(text: unknown, length: number) {
  check(typeof text === "string" && text.length <= length && text.trim() &&
    !/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069\ud800-\udfff]/u.test(text));
  return text;
}
function list(raw: unknown, max: number, min = 0): unknown[] {
  check(Array.isArray(raw) && raw.length >= min && raw.length <= max);
  return raw;
}
function unique<T>(items: T[], key: (item: T) => string) {
  check(new Set(items.map(key)).size === items.length);
  return items;
}
function names(raw: unknown, max: number, length: number) {
  return unique(list(raw, max).map(text => label(text, length)), text => text);
}
function id(value: unknown) {
  const name = label(value, 32);
  check(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name) && !Object.hasOwn(Object.prototype, name) && name !== "prototype");
  return name;
}
function page(raw: unknown) {
  const data = sourceObject(raw, ["id", "title"]);
  return { id: id(data.id), title: label(data.title, 64) };
}
function option(raw: unknown): SourceOption {
  const data = sourceObject(raw, ["id", "title", "choices", "initial"]);
  const choices = unique(list(data.choices, 16, 1).map(page), choice => choice.id);
  const initial = id(data.initial);
  check(choices.some(choice => choice.id === initial));
  return { id: id(data.id), title: label(data.title, 64), choices, initial };
}
function quality(raw: unknown): Quality {
  const data = sourceObject(raw, ["id", "label", "lossless"]);
  const result: Quality = { id: id(data.id), label: label(data.label, 64) };
  if (data.lossless !== undefined) {
    check(typeof data.lossless === "boolean");
    result.lossless = data.lossless;
  }
  return result;
}
function locales(raw: unknown): SourceLocales {
  const languages = Object.entries(sourceObject(raw));
  check(languages.length <= 12);
  return Object.fromEntries(languages.map(([language, dictionary]) => {
    check(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/.test(language));
    const entries = Object.entries(sourceObject(dictionary));
    check(entries.length <= 128);
    return [language, Object.fromEntries(entries.map(([key, value]) => {
      check(!Object.hasOwn(Object.prototype, key) && key !== "prototype");
      return [label(key, 160), label(value, 160)];
    }))];
  }));
}

// Code remains opaque here. Neither file selection nor listing an installation
// evaluates it, touches the network or grants any of its requested permissions.
export function parseSourcePackage(bytes: Uint8Array): SourcePackage {
  try {
    check(bytes.length > 0 && bytes.length <= sourcePackageLimit);
    const raw = sourceObject(JSON.parse(decode(bytes)), ["format", "api", "version", "build", "key",
      "name", "description", "operations", "pages", "options", "qualities", "locales", "requiresAccount",
      "permissions", "categories", "shareHosts", "code"]);
    const { format, api, build, key, code } = raw;
    const version = label(raw.version, 20);
    check(format === "toneply.source" && api === "1.0" && validKey(key) && validSourceCode(code));
    check(/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(version));
    check(typeof build === "number" && Number.isInteger(build) && build >= minSourceBuild && build <= 0xffffffff);
    const features = names(raw.operations, sourceOperations.length, 48);
    check(features.length && features.every(name => sourceOperations.includes(name)));
    const pack: SourcePackage = { format, api, version, build, key, code, name: label(raw.name, 32), operations: features };
    if (raw.description !== undefined) pack.description = label(raw.description, 160);
    if (raw.categories !== undefined) pack.categories = names(raw.categories, 32, 48);
    if (raw.permissions !== undefined) pack.permissions = parseGrants(raw.permissions);
    if (raw.locales !== undefined) pack.locales = locales(raw.locales);
    if (raw.options !== undefined) pack.options = unique(list(raw.options, 16).map(option), item => item.id);
    if (raw.pages !== undefined) {
      pack.pages = unique(list(raw.pages, 16).map(page), item => item.id);
      check(!pack.pages.length || features.includes("home"));
    }
    if (raw.qualities !== undefined) {
      pack.qualities = unique(list(raw.qualities, 16).map(quality), item => item.id);
      check(!pack.qualities.length || features.includes("stream"));
    }
    if (raw.shareHosts !== undefined) {
      pack.shareHosts = names(raw.shareHosts, 16, 253);
      check(!pack.shareHosts.length || (features.includes("resolveShare") && pack.shareHosts.every(validSourceHost)));
    }
    if (raw.requiresAccount !== undefined) {
      const required = names(raw.requiresAccount, protectedOperations.size, 48);
      check(required.every(name => protectedOperations.has(name) &&
        (features.includes(name) || (name === "lyrics" && features.includes("findLyrics")) ||
          (name === "cover" && features.includes("findCover")))));
      pack.requiresAccount = required as MusicSource["requiresAccount"];
    }
    return pack;
  } catch { throw invalid(); }
}

function snapshot(input: SourcePackage) {
  const encoder = new TextEncoder();
  const pack = parseSourcePackage(encoder.encode(sourceJSON(input, sourcePackageLimit)));
  const text = JSON.stringify(pack);
  return { pack, text, bytes: encoder.encode(text) };
}

// Bind remembered approvals to this installation's normalized content.
// This compares revisions only and does not authenticate a publisher.
export async function sourcePackageDigest(pack: SourcePackage): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", snapshot(pack).bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

type FileInfo = Pick<Stats, "size" | "mtimeMs" | "birthtimeMs" | "isDirectory" | "isFile" | "isSymbolicLink">;
type Input = {
  lstat(path: string): Promise<FileInfo>;
  readFile(path: string): Promise<Uint8Array>;
};
type Files = Input & {
  mkdir: typeof mkdir;
  readdir(path: string): Promise<string[]>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  rename: typeof rename;
  unlink: typeof unlink;
};
const disk: Files = { lstat, mkdir, readFile, readdir, rename, unlink, writeFile };

function missing(error: unknown) {
  return (error as { code?: string } | null)?.code === "ENOENT";
}
async function regular(files: Input, path: string) {
  const info = await files.lstat(path);
  check(info.isFile() && !info.isSymbolicLink() && Number.isSafeInteger(info.size) &&
    info.size > 0 && info.size <= sourcePackageLimit);
  return info;
}
async function readBytes(files: Input, path: string) {
  const before = await regular(files, path);
  const bytes = await files.readFile(path);
  const after = await regular(files, path);
  check(bytes.length === before.size && after.size === before.size &&
    before.mtimeMs === after.mtimeMs && before.birthtimeMs === after.birthtimeMs);
  return bytes;
}

export async function readSourceFile(path: string, files: Input = disk) {
  check(path.toLowerCase().endsWith(extension) && !/[\x00-\x1f\x7f]/.test(path) &&
    !path.split(/[\\/]/).some(part => part === "." || part === ".."));
  return parseSourcePackage(await readBytes(files, path));
}

function packagePath(key: string) {
  check(validKey(key));
  return directory + "/source-" + key + extension;
}
async function folder(files: Files, create = false) {
  if (!create && files === disk && !process.dataDir) return false;
  for (const path of [parent, directory]) {
    let info: FileInfo;
    try { info = await files.lstat(path); }
    catch (error) {
      if (!missing(error)) throw error;
      if (!create) return false;
      await files.mkdir(path, { recursive: true, mode: 0o700 });
      info = await files.lstat(path);
    }
    check(info.isDirectory() && !info.isSymbolicLink());
  }
  return true;
}
async function keys(files: Files) {
  return (await files.readdir(directory))
    .filter(name => name.startsWith("source-") && name.endsWith(extension))
    .map(name => name.slice(7, -extension.length)).filter(validKey);
}
async function installed(files: Files, key: string) {
  const pack = parseSourcePackage(await readBytes(files, packagePath(key)));
  check(pack.key === key);
  return pack;
}
async function discard(files: Files, path: string) {
  try { await files.unlink(path); }
  catch (error) { if (!missing(error)) throw error; }
}

// Serialize the build check and rename across all SourceFiles instances.
let pending = Promise.resolve();
function ordered<T>(operation: () => Promise<T>) {
  const result = pending.then(operation);
  pending = result.then(() => {}, () => {});
  return result;
}

export class SourceFiles {
  failed: string[] = [];
  constructor(private readonly files: Files = disk) {}

  list(): Promise<SourcePackage[]> {
    return ordered(async () => {
      const ids = await folder(this.files) ? await keys(this.files) : [];
      const packages: SourcePackage[] = [], failed: string[] = [];
      for (const [index, key] of ids.entries()) {
        if (index >= maxInstalled) { failed.push(key); continue; }
        try { packages.push(await installed(this.files, key)); }
        catch { failed.push(key); }
      }
      this.failed = failed;
      return packages;
    });
  }

  async install(pack: SourcePackage) {
    const { text, bytes, pack: { key, build } } = snapshot(pack);
    return ordered(async () => {
      const files = this.files;
      await folder(files, true);
      const ids = await keys(files);
      if (ids.includes(key)) {
        if ((await installed(files, key)).build >= build) throw Error("已安装相同或更新的音源版本。");
      } else if (ids.length >= maxInstalled) throw Error("最多可安装 16 个独立音源。");
      // Keep the last good package visible until the staged copy has been
      // read back in full. A failed write or rename never removes that copy.
      const temp = directory + "/." + crypto.randomUUID() + ".new";
      try {
        await files.writeFile(temp, bytes);
        const saved = await readBytes(files, temp);
        check(saved.length === bytes.length && decode(saved) === text);
        await files.rename(temp, packagePath(key));
      } catch (error) {
        await discard(files, temp).catch(() => {});
        throw error;
      }
      this.failed = this.failed.filter(item => item !== key);
    });
  }

  remove(key: string) {
    return ordered(async () => {
      const path = packagePath(key);
      if (await folder(this.files)) await discard(this.files, path);
      this.failed = this.failed.filter(item => item !== key);
    });
  }
}
