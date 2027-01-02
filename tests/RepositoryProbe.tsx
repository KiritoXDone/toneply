// Registered only by the isolated QuickJS fixtures in repository-smoke.mjs.
// No package is installed, activated or evaluated.
import { expect, test } from "nsh/test";
import type { ExtensionInfo } from "nsh/extensions";
import { openRepository, repositoryAction, RepositoryCompatibilityError, type Listing } from "../src/pluginRepository";
import { packageLimit, repositoryLimit, sourceHostID } from "../src/sourceLimits";

type Cases = Record<string, string>;
type Fixtures = {
  valid: string; future: string; framing: Cases; incompatible: Cases; oldPackage: string; entries: Cases; packages: Cases;
  boundary: string; largeItem: string; largeFile: string;
};
type PublishedEntry = Pick<Listing, "key" | "name" | "version" | "build" | "api" | "playback" | "summary" | "size"> & {
  capabilities: { network: { hosts: string[]; http: { host: string }[] }; picker?: boolean; openUrl?: object };
};

function decode(encoded: string, offset = 0) {
  const raw = atob(encoded);
  const data = new Uint8Array(offset + raw.length + (offset ? 19 : 0)).fill(0xff);
  for (let i = 0; i < raw.length; i++) data[offset + i] = raw.charCodeAt(i);
  return data.subarray(offset, offset + raw.length);
}

async function packageHeader(row: Listing) {
  const bytes = await row.packageBytes();
  expect(Array.from(bytes.subarray(0, 6))).toEqual([78, 83, 72, 80, 2, 0]); // NSHP v2
  expect(bytes.length <= packageLimit).toBe(true);
  return bytes;
}

async function mustReject(label: string, result: Promise<unknown>) {
  try { await result; } catch { return; }
  throw Error("Unexpected acceptance of " + label);
}

export function repositoryTests(fixtures: Fixtures) {
  test("signed listings and bounded byte views", async () => {
    for (const offset of [0, 1, 37]) {
      const rows = await openRepository(decode(fixtures.valid, offset));
      expect(rows.map(row => row.key)).toEqual(["demo", "second", "third"]);
      expect(rows[0]).toMatchObject({
        name: "示例目录", version: "1.10.0", build: 7, playback: "native", api: "1.0",
        hosts: ["covers.example.invalid", "api.example.invalid"],
        grants: "2 个网络域名 · 选择文件 · 打开网页",
      });
      expect(rows[1]).toMatchObject({
        version: "0.1.0", build: 2, api: "1.0", playback: "catalog", grants: "无需额外权限", hosts: [],
      });
      expect(rows[2]).toMatchObject({
        key: "third", grants: "可访问任意 HTTPS 域名", hosts: [],
      });
      for (const row of rows) await packageHeader(row);
    }
  });

  test("selection rechecks raw bytes and returns a detached copy", async () => {
    const view = decode(fixtures.valid, 17);
    const rows = await openRepository(view);
    const copy = await packageHeader(rows[2]);
    copy.fill(0);
    await packageHeader(rows[2]);
    view[view.length - 1] ^= 1;
    await mustReject("post-verification mutation", rows[2].packageBytes());
    await packageHeader(rows[0]);
  });

  test("API compatibility, build ordering, downgrade protection and repair", async () => {
    const [row] = await openRepository(decode(fixtures.valid));
    const installed: ExtensionInfo = {
      id: sourceHostID + ".demo", version: row.version, build: row.build, state: "running", api: "1.0",
    };
    expect(repositoryAction(row)).toBe("install");
    expect(repositoryAction({ ...row, build: 1 })).toBe("incompatible");
    expect(repositoryAction(row, installed)).toBe("current");
    expect(repositoryAction(row, { ...installed, state: "trial" })).toBe("current");
    for (const state of ["failed", "incompatible"] as const)
      expect(repositoryAction(row, { ...installed, state })).toBe("repair");
    expect(repositoryAction(row, { ...installed, build: 6, version: "1.9.9" })).toBe("update");
    expect(repositoryAction(row, { ...installed, build: 6 })).toBe("update");
    expect(repositoryAction(row, { ...installed, build: 8 })).toBe("newer");
    expect(repositoryAction(row, { ...installed, version: "2.0.0", build: 6 })).toBe("newer");
    expect(repositoryAction(row, { ...installed, version: "1.9.9" })).toBe("incompatible");
    expect(repositoryAction(row, { ...installed, version: "broken" })).toBe("incompatible");
    const [future] = await openRepository(decode(fixtures.future));
    expect(repositoryAction(future)).toBe("incompatible");
    expect(repositoryAction(future, installed)).toBe("incompatible");
  });

  test("incompatible signed repositories and old package manifests give a specific error", async () => {
    async function incompatible(kind: string, value: Promise<unknown>) {
      try { await value; } catch (error) {
        expect(error instanceof RepositoryCompatibilityError).toBe(true);
        expect((error as Error).message).toContain(kind + "与当前版本不兼容");
        return;
      }
      throw Error("Unexpected acceptance of incompatible source");
    }
    for (const data of Object.values(fixtures.incompatible)) await incompatible("插件仓库", openRepository(decode(data)));
    const [row] = await openRepository(decode(fixtures.oldPackage));
    await incompatible("插件包", row.packageBytes());
  });

  for (const group of ["framing", "entries"] as const) {
    test("reject invalid repository " + group, async () => {
      for (const [label, data] of Object.entries(fixtures[group])) {
        await mustReject(label, openRepository(decode(data, 11)));
      }
    });
  }

  test("limit repository and individual package sizes", async () => {
    function sized(prefix: string, payload: number) {
      const index = decode(prefix);
      const bytes = new Uint8Array(index.length + payload);
      bytes.set(index);
      return openRepository(bytes);
    }
    // No trailing or missing bytes. Eight individually valid 2 MiB slots
    // exceed the whole-file limit once the signed index is included.
    expect(await sized(fixtures.boundary, packageLimit)).toHaveLength(1);
    await mustReject("package over limit", sized(fixtures.largeItem, packageLimit + 1));
    await mustReject("repository over limit", sized(fixtures.largeFile, repositoryLimit));
  });

  test("selecting a package requires a matching digest and NSHP manifest", async () => {
    for (const [label, data] of Object.entries(fixtures.packages)) {
      // These indexes have valid signatures. Only the package check should fail.
      const rows = await openRepository(decode(data, 5));
      expect(rows).toHaveLength(1);
      await mustReject(label, rows[0].packageBytes());
    }
  });
}

export function releaseTest(encoded: string) {
  test("release index and every published package", async () => {
    const data = decode(encoded, 23);
    const rows = await openRepository(data);
    // Read expected values from the authenticated TPR1 bytes, independently
    // of the projection returned by the repository parser.
    const indexSize = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(4, true);
    const index = JSON.parse(new TextDecoder().decode(data.subarray(72, 72 + indexSize)));
    expect(index).toMatchObject({ format: "toneply.repository.v1", runtime: "sources", host: sourceHostID });
    const entries: PublishedEntry[] = index.entries;
    expect(entries.length > 0).toBe(true);
    expect(rows.map(row => row.key)).toEqual(entries.map(item => item.key));
    expect(new Set(rows.map(row => row.key)).size).toBe(entries.length);
    for (const [i, row] of rows.entries()) {
      const { capabilities, ...fields } = entries[i];
      expect(fields.build >= 2).toBe(true);
      expect(fields.api).toBe("1.0");
      const { network } = capabilities;
      const anyHTTPS = network.http.some(rule => rule.host === "*");
      const hosts = anyHTTPS ? [] : [...new Set([...network.hosts, ...network.http.map(rule => rule.host)])];
      const labels = [anyHTTPS ? "可访问任意 HTTPS 域名" : hosts.length ? hosts.length + " 个网络域名" : "",
        capabilities.picker ? "选择文件" : "", capabilities.openUrl ? "打开网页" : ""];
      expect(row).toMatchObject({
        key: fields.key, name: fields.name, version: fields.version, build: fields.build, api: fields.api,
        summary: fields.summary, size: fields.size, playback: fields.playback,
        hosts, grants: labels.filter(Boolean).join(" · ") || "无需额外权限",
      });
      expect(repositoryAction(row)).toBe("install");
      const bytes = await packageHeader(row);
      expect(bytes.length).toBe(fields.size);
      const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8, true);
      const manifest = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + length)));
      expect(manifest.app).toMatchObject({
        id: sourceHostID + "." + fields.key, name: fields.name, version: fields.version, build: fields.build,
      });
      expect(manifest.extension).toEqual({ host: sourceHostID, api: fields.api });
      expect(manifest.capabilities).toEqual(capabilities);
    }
  });
}
