import { expect, test } from "nsh/test";
import { themeLimit, type ThemePackage } from "./catalog";
import { readMixFile, readThemeFile, ThemeFiles } from "./files";

const parent = "${dataDir}/toneply";
const directory = parent + "/themes-v1";
const encode = (text: string) => new TextEncoder().encode(text);
function fixture(id = "cloud", version = "1.0.0"): ThemePackage {
  return {
    format: "toneply.theme.v1", source: "(() => ({}))",
    manifest: { id, name: "云", version, author: "Demo", summary: "示例", api: "1.0", slots: ["home"] },
  };
}

function missing(): never { throw Object.assign(Error("missing"), { code: "ENOENT" }); }

// Headless NSH does not resolve the application's dataDir. Keep tests
// independent of any real application state and inject precise I/O faults.
class MemoryFiles {
  directories = new Set<string>();
  links = new Set<string>();
  data = new Map<string, Uint8Array>();
  reads: string[] = [];
  failRename?: string;
  changing?: string;
  async mkdir(path: string) { this.directories.add(path); }
  async readdir(path: string) {
    return [...this.data.keys()].filter(name => name.startsWith(path + "/"))
      .map(name => name.slice(path.length + 1)).sort();
  }
  async lstat(path: string) {
    const directory = this.directories.has(path);
    const bytes = this.data.get(path);
    if (!directory && !bytes) missing();
    return {
      isFile: () => !directory, isDirectory: () => directory, isSymbolicLink: () => this.links.has(path),
      size: bytes?.length ?? 0, mtimeMs: this.changing === path ? this.reads.length : 0, birthtimeMs: 0,
    };
  }
  async readFile(path: string) {
    this.reads.push(path);
    return this.data.get(path)?.slice() ?? missing();
  }
  async writeFile(path: string, data: Uint8Array) { this.data.set(path, data.slice()); }
  async unlink(path: string) { if (!this.data.delete(path)) missing(); }
  async rename(from: string, to: string) {
    if (to === this.failRename) throw Error("rename failed");
    this.data.set(to, this.data.get(from) ?? missing());
    this.data.delete(from);
  }
}

test("no directory on cold start, no source reads while listing, explicit uninstall removes the package", async () => {
  if (!process.dataDir) expect(await new ThemeFiles().listManifests()).toEqual([]);
  const disk = new MemoryFiles(), files = new ThemeFiles(disk);
  expect(await files.listManifests()).toEqual([]);
  expect(disk.directories.size).toBe(0);
  await files.install(fixture());
  disk.reads = [];
  const reopened = new ThemeFiles(disk);
  expect(await reopened.listManifests()).toEqual([fixture().manifest]);
  expect(disk.reads).toEqual([directory + "/theme-cloud.json"]);
  expect(await reopened.read("cloud")).toEqual(fixture());
  await reopened.remove("cloud");
  await reopened.remove("cloud");
  expect(disk.data.size).toBe(0);
  expect(await files.listManifests()).toEqual([]);
});

test("a failed commit preserves the installed version and queued upgrades reject rollbacks", async () => {
  const disk = new MemoryFiles(), files = new ThemeFiles(disk);
  const next = fixture("cloud", "1.10.0");
  await files.install(fixture());
  disk.failRename = directory + "/theme-cloud.json";
  await expect(files.install(next)).rejects.toThrow("rename failed");
  expect(await files.read("cloud")).toEqual(fixture());
  expect(disk.data.size).toBe(2);
  disk.failRename = undefined;
  const updated = files.install(next);
  const older = new ThemeFiles(disk).install(fixture("cloud", "1.9.99"));
  await updated;
  await expect(older).rejects.toThrow("相同或更新");
  await expect(files.install(next)).rejects.toThrow("相同或更新");
  expect(await files.read("cloud")).toEqual(next);
  expect(disk.data.size).toBe(2);
});

test("corrupt records and missing packages leave other themes available, same-size tampering fails on use", async () => {
  const disk = new MemoryFiles(), files = new ThemeFiles(disk);
  for (const id of ["cloud", "sea", "sun", "wind"]) await files.install(fixture(id));
  disk.data.set(directory + "/theme-cloud.json", encode("{"));
  disk.data.delete(directory + "/theme-sea.0.toneplytheme");
  disk.data.set(directory + "/theme-wind.json", disk.data.get(directory + "/theme-sun.json")!);
  expect(await files.listManifests()).toEqual([fixture("sun").manifest]);
  expect(files.failed).toEqual(["cloud", "sea", "wind"]);
  expect(await files.read("sun")).toEqual(fixture("sun"));
  const body = disk.data.get(directory + "/theme-sun.0.toneplytheme")!;
  body[body.length - 4] ^= 1;
  await expect(files.read("sun")).rejects.toThrow();
  expect(files.failed).toContain("sun");
  for (const id of [...files.failed]) await files.remove(id);
  expect(files.failed).toEqual([]);
  expect(disk.data.size).toBe(0);
});

test("keep theme settings intact through a failed import, explicit repair and removal of a bad manifest", async () => {
  const disk = new MemoryFiles(), files = new ThemeFiles(disk);
  const preferences = parent + "/settings.fixture";
  const selection = encode(JSON.stringify({ cloud: { accentColor: "blue" } }));
  disk.data.set(preferences, selection.slice());
  const theme = fixture();
  const option = {
    key: "accentColor", label: "强调色", default: "red",
    choices: [{ value: "red", label: "红" }, { value: "blue", label: "蓝" }],
  };
  theme.manifest.options = [option];
  await files.install(theme);
  const path = directory + "/theme-cloud.json";
  const original = disk.data.get(path)!.slice();
  const stored = JSON.parse(new TextDecoder().decode(original));
  expect(Object.keys(stored).sort()).toEqual(["manifest", "sha256", "size", "slot"]);
  expect(stored.manifest.options).toEqual([option]);
  const upgrade = { ...theme, manifest: { ...theme.manifest, version: "1.1.0" } };
  for (const key of ["__proto__", "constructor", "unsafe.path"]) {
    const manifest = { ...upgrade.manifest, options: [{ ...option, key }] };
    await expect(files.install({ ...upgrade, manifest })).rejects.toThrow();
  }
  disk.data.set(directory + "/theme-cloud.0.toneplytheme", encode("{"));
  expect(await files.listManifests()).toEqual([]);
  expect(files.failed).toEqual(["cloud"]);
  expect(disk.data.get(path)).toEqual(original);
  expect(disk.data.get(preferences)).toEqual(selection);
  await files.install(upgrade);
  expect(await files.read("cloud")).toEqual(upgrade);
  expect(files.failed).toEqual([]);

  const damaged = JSON.parse(new TextDecoder().decode(disk.data.get(path)!));
  damaged.manifest.options[0].key = "constructor";
  const corrupt = encode(JSON.stringify(damaged));
  disk.data.set(path, corrupt.slice());
  expect(await files.listManifests()).toEqual([]);
  expect(files.failed).toEqual(["cloud"]);
  await expect(files.install(theme)).rejects.toThrow();
  expect(disk.data.get(path)).toEqual(corrupt);
  await files.remove("cloud");
  expect(files.failed).toEqual([]);
  expect(disk.data.size).toBe(1);
  expect(disk.data.get(preferences)).toEqual(selection);
});

test("limits imported packages to 24 and permits updates or replacement at capacity", async () => {
  const disk = new MemoryFiles(), files = new ThemeFiles(disk);
  await Promise.all(Array.from({ length: 24 }, (_, i) => files.install(fixture("demo-" + i))));
  await expect(files.install(fixture())).rejects.toThrow("24");
  await files.install(fixture("demo-0", "2.0.0"));
  await files.remove("demo-1");
  await files.install(fixture());
  expect(await files.listManifests()).toHaveLength(24);
});

test("rejects reserved or invalid IDs, untrusted package fields and linked directories", async () => {
  const disk = new MemoryFiles(), files = new ThemeFiles(disk);
  for (const id of ["needle", "tape", "a.b", "../secret", "x\\escape", "X"]) {
    await expect(files.install(fixture(id))).rejects.toThrow();
    await expect(files.remove(id)).rejects.toThrow();
    await expect(files.read(id)).rejects.toThrow();
  }
  await expect(files.install(fixture("cloud", "1"))).rejects.toThrow();
  await expect(files.install({ ...fixture(), source: "" })).rejects.toThrow();
  expect(disk.directories.size).toBe(0);
  await files.install(fixture());
  for (const linked of [parent, directory]) {
    disk.links.add(linked);
    await expect(files.listManifests()).rejects.toThrow();
    await expect(files.read("cloud")).rejects.toThrow();
    await expect(files.remove("cloud")).rejects.toThrow();
    await expect(files.install(fixture("other"))).rejects.toThrow();
    disk.links.clear();
  }
  disk.links.add(directory + "/theme-cloud.0.toneplytheme");
  expect(await files.listManifests()).toEqual([]);
  expect(files.failed).toEqual(["cloud"]);
  await expect(files.read("cloud")).rejects.toThrow();
});

test("selected theme and mix files require stable, bounded regular files and valid UTF-8 JSON", async () => {
  const disk = new MemoryFiles();
  const theme = "/picked/demo.toneplytheme", mix = "/picked/layout.toneplymix";
  disk.data.set(theme, encode(JSON.stringify(fixture())));
  const json = '{"layout":"示例"}';
  disk.data.set(mix, encode(json));
  expect(await readThemeFile(theme, disk)).toEqual(fixture());
  expect(await readMixFile(mix, disk)).toBe(json);
  disk.reads = [];
  for (const path of [mix, theme + ".zip", "\0" + theme]) await expect(readThemeFile(path, disk)).rejects.toThrow();
  await expect(readMixFile(theme, disk)).rejects.toThrow();
  disk.links.add(theme);
  await expect(readThemeFile(theme, disk)).rejects.toThrow();
  disk.links.clear();
  disk.data.set(theme, new Uint8Array(themeLimit + 1));
  await expect(readThemeFile(theme, disk)).rejects.toThrow();
  const full = new Uint8Array(64 * 1024 + 1).fill(32);
  full.set(encode(json));
  disk.data.set(mix, full);
  await expect(readMixFile(mix, disk)).rejects.toThrow();
  expect(disk.reads).toEqual([]);
  disk.data.set(mix, full.subarray(0, -1));
  expect((await readMixFile(mix, disk)).trim()).toBe(json);
  for (const bytes of [encode("not json"), encode("[]"), new Uint8Array([0xff])]) {
    disk.data.set(mix, bytes);
    await expect(readMixFile(mix, disk)).rejects.toThrow();
  }
  disk.changing = mix;
  disk.data.set(mix, encode(json));
  await expect(readMixFile(mix, disk)).rejects.toThrow();
});
