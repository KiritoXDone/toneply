import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile, type Stats } from "fs/promises";
import {
  parseTheme, parseThemeManifest, themeDigest, themeLimit, themeUpdate, validThemeId,
  type ThemeManifest, type ThemePackage,
} from "./catalog";

const parent = "${dataDir}/toneply";
const directory = parent + "/themes-v1";
const maxInstalled = 24;
const mixLimit = 64 * 1024;
const recordLimit = 128 * 1024;
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const decode = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);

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

function check(value: unknown): asserts value {
  if (!value) throw Error("无法读取主题文件。");
}
function missing(error: unknown) {
  return (error as { code?: string } | null)?.code === "ENOENT";
}

async function regular(files: Input, path: string, limit: number) {
  const info = await files.lstat(path);
  check(info.isFile() && !info.isSymbolicLink() && Number.isSafeInteger(info.size) &&
    info.size > 0 && info.size <= limit);
  return info;
}

async function readBytes(files: Input, path: string, limit: number) {
  const before = await regular(files, path, limit);
  const bytes = await files.readFile(path);
  const after = await regular(files, path, limit);
  check(bytes.length === before.size && after.size === before.size && after.mtimeMs === before.mtimeMs &&
    after.birthtimeMs === before.birthtimeMs);
  return bytes;
}

// The picker grants access to this one file. Never open a sibling path taken
// from an imported manifest or mix.
export async function readThemeFile(path: string, files: Input = disk): Promise<ThemePackage> {
  check(path.toLowerCase().endsWith(".toneplytheme") && !/[\x00-\x1f\x7f]/.test(path));
  return parseTheme(await readBytes(files, path, themeLimit));
}

export async function readMixFile(path: string, files: Input = disk): Promise<string> {
  check(path.toLowerCase().endsWith(".toneplymix") && !/[\x00-\x1f\x7f]/.test(path));
  const text = decode(await readBytes(files, path, mixLimit));
  const mix = JSON.parse(text);
  check(mix && typeof mix === "object" && !Array.isArray(mix));
  return text;
}

// Prefix every basename to avoid reserved device names on Windows. Only a
// validated theme ID and one of the two fixed slots can enter these paths.
function base(id: string) {
  check(validThemeId(id));
  return directory + "/theme-" + id;
}
const recordPath = (id: string) => base(id) + ".json";
const packagePath = (id: string, slot: 0 | 1) => base(id) + "." + slot + ".toneplytheme";

async function folder(files: Files, create = false) {
  // Headless NSH can have no application data directory at all.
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

async function installedIds(files: Files) {
  const names = await files.readdir(directory);
  return names.filter(name => name.startsWith("theme-") && name.endsWith(".json"))
    .map(name => name.slice(6, -5)).filter(validThemeId);
}

async function record(files: Files, id: string) {
  const raw: Record<string, unknown> = JSON.parse(decode(await readBytes(files, recordPath(id), recordLimit)));
  check(raw && typeof raw === "object" && !Array.isArray(raw) && Object.keys(raw).length === 4);
  const manifest = parseThemeManifest(raw.manifest);
  const { slot, size, sha256 } = raw;
  check(manifest.id === id && (slot === 0 || slot === 1));
  check(typeof size === "number" && Number.isSafeInteger(size) && size > 0 && size <= themeLimit &&
    typeof sha256 === "string" && /^[a-f0-9]{64}$/.test(sha256));
  return { manifest, slot, size, sha256 } as const;
}

async function discard(files: Files, path: string) {
  try { await files.unlink(path); } // NSH unlinks an entry itself, never its target.
  catch (error) { if (!missing(error)) throw error; }
}

async function replace(files: Files, path: string, bytes: Uint8Array) {
  const temp = directory + "/." + crypto.randomUUID() + ".new";
  try {
    await files.writeFile(temp, bytes);
    await files.rename(temp, path);
  } catch (error) {
    await discard(files, temp).catch(() => {});
    throw error;
  }
}

// A package becomes visible only when its small record is atomically renamed.
// Serialize operations so a reader can finish before an old slot is reclaimed.
let pending = Promise.resolve();
function ordered<T>(operation: () => Promise<T>) {
  const result = pending.then(operation);
  pending = result.then(() => {}, () => {});
  return result;
}

export class ThemeFiles {
  failed: string[] = [];
  private readonly files: Files;
  constructor(files: Files = disk) { this.files = files; }

  listManifests(): Promise<ThemeManifest[]> {
    return ordered(async () => {
      const files = this.files;
      const ids = await folder(files) ? await installedIds(files) : [];
      const manifests = await Promise.all(ids.slice(0, maxInstalled).map(async id => {
        try {
          const { manifest, slot, size } = await record(files, id);
          check((await regular(files, packagePath(id, slot), themeLimit)).size === size);
          return manifest;
        } catch { return undefined; }
      }));
      this.failed = ids.filter((_, index) => !manifests[index]);
      return manifests.filter((item): item is ThemeManifest => !!item);
    });
  }

  read(id: string): Promise<ThemePackage> {
    return ordered(async () => {
      const files = this.files;
      check(validThemeId(id) && await folder(files));
      try {
        const { slot, size, sha256, manifest } = await record(files, id);
        const bytes = await readBytes(files, packagePath(id, slot), themeLimit);
        check(bytes.length === size && await themeDigest(bytes) === sha256);
        const pack = parseTheme(bytes);
        check(JSON.stringify(pack.manifest) === JSON.stringify(manifest));
        return pack;
      } catch (error) {
        if (!this.failed.includes(id)) this.failed.push(id);
        throw error;
      }
    });
  }

  async install(pack: ThemePackage): Promise<void> {
    // Snapshot and validate before yielding to the write queue.
    const bytes = encode(pack);
    const { manifest } = parseTheme(bytes);
    const { id } = manifest;
    return ordered(async () => {
      const files = this.files;
      await folder(files, true);
      const ids = await installedIds(files);
      const previous = ids.includes(id) ? await record(files, id) : undefined;
      if (!previous && ids.length >= maxInstalled) throw Error("最多可安装 24 个外部主题。");
      if (previous && themeUpdate(manifest, previous.manifest) !== "update")
        throw Error("已安装相同或更新版本的主题。");
      const slot = previous?.slot === 0 ? 1 : 0;
      const path = packagePath(id, slot);
      const sha256 = await themeDigest(bytes);
      const metadata = encode({ manifest, slot, size: bytes.length, sha256 });
      check(metadata.length <= recordLimit);
      await replace(files, path, bytes);
      try {
        check(await themeDigest(await readBytes(files, path, themeLimit)) === sha256);
        await replace(files, recordPath(id), metadata);
      } catch (error) {
        await discard(files, path).catch(() => {});
        throw error;
      }
      if (previous) await discard(files, packagePath(id, previous.slot)).catch(() => {});
      this.failed = this.failed.filter(item => item !== id);
    });
  }

  remove(id: string): Promise<void> {
    return ordered(async () => {
      check(validThemeId(id));
      if (!await folder(this.files)) return;
      await discard(this.files, recordPath(id));
      for (const slot of [0, 1] as const) await discard(this.files, packagePath(id, slot));
      this.failed = this.failed.filter(item => item !== id);
    });
  }
}
