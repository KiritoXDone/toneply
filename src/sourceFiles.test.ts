import { expect, test } from "nsh/test";
import islandManifest from "../templates/source/manifest.json?url";
import islandCode from "../templates/source/index.js?url";
import wordsManifest from "../templates/source/words/manifest.json?url";
import wordsCode from "../templates/source/words/index.js?url";
import { parseSourcePackage, readSourceFile, SourceFiles, sourcePackageDigest, sourcePackageLimit,
  type SourcePackage } from "./sourceFiles";

const parent = "${dataDir}/toneply";
const directory = parent + "/sources-v1";
const pathname = (key: string) => directory + "/source-" + key + ".toneplysource";
const encode = (raw: unknown) => new TextEncoder().encode(JSON.stringify(raw));
const parse = (patch: object) => parseSourcePackage(encode({ ...fixture(), ...patch }));
function fixture(key = "beach", build = 2): SourcePackage {
  return {
    format: "toneply.source", api: "1.0", version: "0.1.0", build, key, name: "沙滩",
    operations: ["findLyrics"], code: "({input}) => ({result:{value:input.title}})",
  };
}

function missing(): never { throw Object.assign(Error("missing"), { code: "ENOENT" }); }

// No writes to real application storage. Simulate a failed commit or a
// same-size damaged write at the last stage before the atomic replacement.
class MemoryFiles {
  directories = new Set<string>();
  links = new Set<string>();
  data = new Map<string, Uint8Array>();
  reads: string[] = [];
  failRename = false;
  corrupt = false;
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
  async writeFile(path: string, data: Uint8Array) {
    const bytes = data.slice();
    if (this.corrupt) bytes[5] ^= 1;
    this.data.set(path, bytes);
  }
  async unlink(path: string) { if (!this.data.delete(path)) missing(); }
  async rename(from: string, to: string) {
    if (this.failRename) throw Error("commit failed");
    this.data.set(to, this.data.get(from) ?? missing());
    this.data.delete(from);
  }
}

test("both offline templates install without evaluating code or granting declared permissions", async () => {
  const disk = new MemoryFiles(), files = new SourceFiles(disk);
  expect(await files.list()).toEqual([]);
  expect(disk.directories.size).toBe(0);
  for (const [manifest, source] of [[islandManifest, islandCode], [wordsManifest, wordsCode]]) {
    expect(manifest.startsWith("asset:")).toBe(true);
    expect(source.startsWith("asset:")).toBe(true);
    const raw = { ...await (await fetch(manifest)).json(), code: await (await fetch(source)).text() };
    const parsed = parseSourcePackage(encode(raw));
    expect(parsed).toEqual(raw);
    await files.install(parsed);
  }
  const packages = await new SourceFiles(disk).list();
  expect(packages.map(pkg => pkg.key)).toEqual(["island", "islandwords"]);
  expect(packages[1].operations).toEqual(["findLyrics"]);
  expect(packages[0].permissions).toEqual({});
  expect(packages[0].options?.[0].initial).toBe("dawn");
});

test("source manifests validate every field, including operation lists, localization and option choices", () => {
  const page = { id: "shelf", title: "搁板" };
  const option = { ...page, initial: "shelf", choices: [page] };
  const quality = { id: "demo", label: "演示", lossless: false };
  const network = [{ host: "api.demo.test", methods: ["GET"], pathPrefix: "/v1/" }];
  const full = {
    operations: ["home", "stream", "resolveShare", "findLyrics", "findCover", "signIn", "profile"],
    requiresAccount: ["lyrics", "cover", "stream"], categories: ["民谣"], pages: [page], options: [option],
    qualities: [quality], shareHosts: ["share.demo.test"], locales: { "zh-CN": { shelf: "搁板" } },
    permissions: { network, storage: true },
  };
  expect(parse(full)).toEqual({ ...fixture(), ...full });
  for (const patch of [
    { format: "toneply.theme.v1" }, { api: "2.0" }, { version: "0.1" }, { build: 1 }, { build: 2.1 },
    { build: 0x100000000 }, { code: "" }, { code: "字".repeat(82_000) }, { name: "a\u202eb" },
    { description: "\n" }, { unknown: true }, { categories: ["x", "x"] }, { operations: [] },
    { operations: ["fs"] }, { operations: ["lyrics", "lyrics"] }, { requiresAccount: ["stream"] },
    { requiresAccount: ["findLyrics"] }, { pages: [page] }, { operations: ["home"], pages: [page, page] },
    { options: [{ ...option, id: "../path" }] }, { options: [{ ...option, initial: "invalid" }] },
    { options: [{ ...option, choices: [page, page] }] }, { qualities: [quality] },
    { operations: ["stream"], qualities: [{ ...quality, lossless: 1 }] }, { shareHosts: ["api.demo.test"] },
    { operations: ["resolveShare"], shareHosts: ["*.demo.test"] }, { locales: { en: { constructor: "x" } } },
    { locales: { "en/US": {} } }, { permissions: { files: true } }, { permissions: { network: [{ ...network[0], methods: ["PUT"] }] } },
  ]) expect(() => parse(patch)).toThrow();
  for (const bytes of [new Uint8Array(), new Uint8Array([0xff]), encode(null), encode([]), encode("{")])
    expect(() => parseSourcePackage(bytes)).toThrow();
});

test("a selected source must be one stable, bounded, regular file", async () => {
  const disk = new MemoryFiles(), path = "/selected/offline.toneplysource";
  disk.data.set(path, encode(fixture()));
  expect(await readSourceFile(path, disk)).toEqual(fixture());
  disk.reads = [];
  for (const bad of [path + ".zip", "\x00" + path, "/dir/../demo.toneplysource"])
    await expect(readSourceFile(bad, disk)).rejects.toThrow();
  disk.links.add(path);
  await expect(readSourceFile(path, disk)).rejects.toThrow();
  disk.links.clear();
  disk.data.set(path, new Uint8Array(sourcePackageLimit + 1));
  await expect(readSourceFile(path, disk)).rejects.toThrow();
  expect(disk.reads).toHaveLength(0);
  disk.changing = path;
  disk.data.set(path, encode(fixture()));
  await expect(readSourceFile(path, disk)).rejects.toThrow();
});

test("a failed upgrade keeps the last good file and a queued downgrade or same-build replacement is refused", async () => {
  const disk = new MemoryFiles(), files = new SourceFiles(disk);
  await files.install(fixture());
  disk.failRename = true;
  await expect(files.install(fixture("beach", 3))).rejects.toThrow();
  disk.failRename = false;
  disk.corrupt = true;
  await expect(files.install(fixture("beach", 3))).rejects.toThrow();
  disk.corrupt = false;
  expect(await files.list()).toEqual([fixture()]);
  expect(disk.data.size).toBe(1);
  const next = fixture("beach", 4);
  const upgrade = files.install(next);
  next.name = "changed";
  const downgrade = new SourceFiles(disk).install(fixture("beach", 3));
  await upgrade;
  await expect(downgrade).rejects.toThrow();
  await expect(files.install(next)).rejects.toThrow();
  expect(await files.list()).toEqual([fixture("beach", 4)]);
});

test("the approval digest changes with code and permissions even at the same build number", async () => {
  const files = new SourceFiles(new MemoryFiles());
  const pack = fixture();
  const digest = await sourcePackageDigest(pack);
  expect(/^[0-9a-f]{64}$/.test(digest)).toBe(true);
  await files.install(pack);
  const stored = (await files.list())[0];
  expect(await sourcePackageDigest(stored)).toBe(digest);
  expect(await sourcePackageDigest({ ...stored, code: "() => ({result:{}})" })).not.toBe(digest);
  expect(await sourcePackageDigest({ ...stored, permissions: { storage: true } })).not.toBe(digest);
});

test("reserved keys, traversal, linked folders and substituted packages cannot take over another source", async () => {
  const disk = new MemoryFiles(), files = new SourceFiles(disk);
  for (const key of ["netease", "qqmusic", "kugou", "constructor", "local", "toneply", "../x", "A", "a.b", "x\\y"]) {
    await expect(files.install(fixture(key))).rejects.toThrow();
    await expect(files.remove(key)).rejects.toThrow();
  }
  expect(disk.directories.size).toBe(0);
  for (const key of ["a", "b", "c", "d"]) await files.install(fixture(key));
  for (const linked of [parent, directory]) {
    disk.links.add(linked);
    await expect(files.list()).rejects.toThrow();
    await expect(files.install(fixture())).rejects.toThrow();
    await expect(files.remove("a")).rejects.toThrow();
    disk.links.clear();
  }
  disk.data.set(pathname("a"), encode(fixture("b")));
  disk.links.add(pathname("c"));
  disk.data.set(pathname("d"), new Uint8Array([0xff]));
  disk.data.set(directory + "/.interrupted.new", encode(fixture("e")));
  expect(await files.list()).toEqual([fixture("b")]);
  expect(files.failed).toEqual(["a", "c", "d"]);
  await expect(files.install(fixture("a", 4))).rejects.toThrow();
  for (const key of [...files.failed]) await files.remove(key);
  expect(files.failed).toEqual([]);
  await files.remove("d");
  expect(await files.list()).toEqual([fixture("b")]);
});

test("source installation count is bounded without blocking updates or removals", async () => {
  const files = new SourceFiles(new MemoryFiles());
  await Promise.all(Array.from({ length: 16 }, (_, i) => files.install(fixture("radio" + i))));
  await expect(files.install(fixture())).rejects.toThrow("16");
  await files.install(fixture("radio1", 3));
  await files.remove("radio0");
  await files.install(fixture());
  expect(await files.list()).toHaveLength(16);
});
