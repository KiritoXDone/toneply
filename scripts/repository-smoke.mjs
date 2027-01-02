// node scripts/repository-smoke.mjs [--release dist/sources/Toneply-Plugins-0.1.0.toneplyrepo]
// Node creates disposable signed fixtures. All acceptance decisions run in NSH QuickJS.
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const host = "io.github.kiritoxdone.toneply";
const api = "1.0";
const base64 = bytes => bytes.toString("base64");
const json = value => Buffer.from(JSON.stringify(value));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

// Only the manifest is modeled. The final byte is inert padding, never executable code.
function fixture(key = "demo", changes = {}, edit = () => {}) {
  const item = {
    key, name: "示例目录", version: "1.10.0", build: 7, api,
    summary: "离线测试", playback: "catalog", capabilities: { network: { hosts: [], http: [] } },
    ...changes,
  };
  const app = { id: host + "." + key, name: item.name, version: item.version, build: item.build };
  const manifest = { app, extension: { host, api: item.api }, capabilities: structuredClone(item.capabilities) };
  edit(manifest);
  const bytes = json(manifest);
  const header = Buffer.alloc(12);
  header.write("NSHP");
  header.writeUInt16LE(2, 4);
  header.writeUInt32LE(bytes.length, 8);
  return { item, body: Buffer.concat([header, bytes, Buffer.of(0)]) };
}

function synthetic() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const foreign = generateKeyPairSync("ed25519");
  const single = fixture();
  const sealed = (rows, change = () => {}, options = {}) => {
    const index = {
      format: "toneply.repository.v1", runtime: "sources", host,
      entries: rows.map(({ item, body }) => ({ ...item, size: body.length, sha256: digest(body) })),
    };
    change(index);
    const data = Buffer.concat([json(index), options.suffix ?? Buffer.alloc(0)]);
    const header = Buffer.alloc(8);
    header.write("TPR1");
    header.writeUInt32LE(data.length, 4);
    const signature = sign(null, data, options.foreign ? foreign.privateKey : privateKey);
    return Buffer.concat([header, signature, data, ...rows.map(row => row.body)]);
  };
  const first = fixture("demo", {
    playback: "native",
    capabilities: {
      network: { hosts: ["covers.example.invalid", "api.example.invalid"],
        http: [{ host: "api.example.invalid", methods: ["GET"], schemes: ["https"], port: 443 }] },
      picker: true, openUrl: { schemes: ["https"] },
    },
  });
  const wildcard = fixture("third", {
    capabilities: {
      network: { hosts: [], http: [{ host: "*", methods: ["GET", "HEAD", "POST"], schemes: ["https"], port: 443 }] },
    },
  });
  const valid = sealed([first, fixture("second", { version: "0.1.0", build: 2 }), wildcard]);
  const incompatible = {
    missingRuntime: base64(sealed([single], index => { delete index.runtime; })),
    wrongRuntime: base64(sealed([single], index => { index.runtime = "other"; })),
    oldBuild: base64(sealed([single, fixture("old", { build: 1 })])),
  };
  const oldPackage = base64(sealed([fixture("demo", {}, header => { header.app.build = 1; })]));
  const corrupt = at => {
    const bytes = Buffer.from(valid);
    bytes[at] ^= 1;
    return base64(bytes);
  };
  const framing = {
    magic: corrupt(0), signature: corrupt(8), index: corrupt(90),
    foreign: base64(sealed([single], undefined, { foreign: true })),
    short: base64(valid.subarray(0, 71)), truncated: base64(valid.subarray(0, -1)),
    tail: base64(Buffer.concat([valid, Buffer.of(0)])),
    prefix: base64(Buffer.concat([Buffer.of(0), valid])),
    indexTail: base64(sealed([single], undefined, { suffix: Buffer.from("{}") })),
    indexLimit: base64(sealed([single], undefined, { suffix: Buffer.alloc(256 * 1024, 32) })),
    wrongHost: base64(sealed([single], index => { index.host += ".other"; })),
    oldFormat: base64(sealed([single], index => { index.format = "toneply.repository.v0"; })),
    empty: base64(sealed([single], index => { index.entries = []; })),
    tooMany: base64(sealed(Array.from({ length: 65 }, (_, i) => fixture("source" + i)))),
    duplicate: base64(sealed([single, single])),
  };
  const entries = {};
  for (const [label, change] of Object.entries({
    badKey: { key: "Not-Valid" }, reserved: { key: "local" }, prefix: { key: "demo.other" },
    constructor: { key: "constructor" }, prototype: { key: "prototype" },
    emptyName: { name: " " }, controls: { summary: "bad\u202evalue" },
    version: { version: "01.0.0" }, oldVersion: { version: "1.0" },
    build: { build: 0 }, buildOverflow: { build: 2 ** 32 }, playback: { playback: "browser" },
    zero: { size: 0 }, fractional: { size: 1.5 }, length: { size: single.body.length - 1 },
    hash: { sha256: "g".repeat(64) }, upperCaseHash: { sha256: "A".repeat(64) },
    hashPath: { sha256: "a".repeat(61) + "../" }, noNetwork: { capabilities: {} },
    hostURL: { capabilities: { network: { hosts: ["https://example.invalid"], http: [] } } },
    wildcardHostList: { capabilities: { network: { hosts: ["*"], http: [] } } },
    wildcardHTTP: { capabilities: { network: { hosts: [], http: [{ host: "*", methods: ["GET", "HEAD", "POST"], schemes: ["http"], port: 443 }] } } },
    wildcardPort: { capabilities: { network: { hosts: [], http: [{ host: "*", methods: ["GET", "HEAD", "POST"], schemes: ["https"], port: 80 }] } } },
    wildcardSubset: { capabilities: { network: { hosts: [], http: [{ host: "*", methods: ["GET"], schemes: ["https"], port: 443 }] } } },
    wildcardOrder: { capabilities: { network: { hosts: [], http: [{ host: "*", methods: ["POST", "GET", "HEAD"], schemes: ["https"], port: 443 }] } } },
    wildcardDelete: { capabilities: { network: { hosts: [], http: [{ host: "*", methods: ["DELETE"], schemes: ["https"], port: 443 }] } } },
    badGrant: { capabilities: { network: { hosts: [], http: [null] } } },
  })) entries[label] = base64(sealed([single], index => Object.assign(index.entries[0], change)));

  // Recompute both index signature and digest after each manifest edit.
  // These must reach the second-stage comparison, not fail at the first hash.
  const packages = {};
  for (const [label, change] of Object.entries({
    wrongID: h => { h.app.id += ".other"; }, wrongHost: h => { h.extension.host += ".other"; },
    prefix: h => { h.app.id = host + ".spoof.demo"; }, api: h => { h.extension.api = "1.1"; },
    name: h => { h.app.name += "!"; }, version: h => { h.app.version = "1.9.0"; },
    build: h => { h.app.build--; }, permission: h => { h.capabilities.picker = true; },
  })) packages[label] = base64(sealed([fixture("demo", {}, change)]));
  for (const [label, change] of Object.entries({
    magic: b => b.write("NSHX"), version: b => b.writeUInt16LE(1, 4),
    length: b => b.writeUInt32LE(0xffffffff, 8), empty: b => b.writeUInt32LE(0, 8),
    notJSON: b => { b[12] = 0; }, noPayload: b => b.writeUInt32LE(b.length - 12, 8),
  })) {
    const row = fixture();
    change(row.body);
    packages["header-" + label] = base64(sealed([row]));
  }
  const changed = sealed([single]);
  changed[changed.length - 1] ^= 1;
  packages.digest = base64(changed);
  // Only send signed indexes. The test VM creates the exact declared body sizes.
  const sizes = (count, size) => {
    const rows = Array.from({ length: count }, (_, i) => ({ item: fixture("cap" + i).item, body: Buffer.alloc(0) }));
    return base64(sealed(rows, index => { for (const entry of index.entries) entry.size = size; }));
  };
  const max = 2 * 1024 * 1024;
  return {
    key: [...publicKey.export({ format: "der", type: "spki" })],
    data: { valid: base64(valid), future: base64(sealed([fixture("demo", { api: "2.0" })])),
      framing, incompatible, oldPackage, entries, packages, boundary: sizes(1, max),
      largeItem: sizes(1, max + 1), largeFile: sizes(8, max) },
  };
}

function probe(work, release) {
  const project = join(work, release ? "release" : "synthetic");
  const local = join(root, ".tools/nsh/bin", process.platform === "win32" ? "nsh.exe" : "nsh");
  const cli = process.env.NSH || (existsSync(local) ? local : "nsh");
  const compiler = process.env.NSH_TSC || join(root, ".tools/typescript/lib/tsc");
  const env = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, NSH_TSC: resolve(compiler),
    HOME: work, CFFIXED_USER_HOME: work, USERPROFILE: work, APPDATA: work, LOCALAPPDATA: work,
    TMPDIR: work, TMP: work, TEMP: work, CARGO_NET_OFFLINE: "true", CARGO_TARGET_DIR: join(work, "target") };
  const write = (name, content) => writeFileSync(join(project, name), content, { flag: "wx", mode: 0o600 });
  const copy = name => copyFileSync(join(root, name), join(project, name));
  for (const dir of ["src", "tests"]) mkdirSync(join(project, dir), { recursive: true, mode: 0o700 });
  for (const name of ["pluginRepository", "sourceLimits", "media"])
    copy("src/" + name + ".ts");
  copy("tests/RepositoryProbe.tsx");
  write("nsh.json", JSON.stringify({ id: host + ".repositoryprobe", name: "Repository Probe", version: "0.1.0", capabilities: {} }));
  write("tsconfig.json", JSON.stringify({ extends: "./.nsh/tsconfig.json", include: ["**/*.ts", "**/*.tsx"] }));
  write("App.tsx", 'import { mount, View } from "nsh"; mount(() => <View />);');
  if (release) {
    const st = lstatSync(release);
    if (!release.endsWith(".toneplyrepo") || !st.isFile() || st.size < 73 || st.size > 16 * 1024 * 1024)
      throw Error("Expected a regular .toneplyrepo file within the host size limit.");
    copy("src/repositoryKey.ts");
    write("probe.test.ts", 'import { releaseTest } from "./tests/RepositoryProbe";\nreleaseTest("' +
      base64(readFileSync(release)) + '");');
  } else {
    const { key, data } = synthetic();
    write("src/repositoryKey.ts", "export const repositoryKey = new Uint8Array(" + JSON.stringify(key) + ");");
    copy("src/officialRepository.test.ts");
    write("probe.test.ts", 'import { repositoryTests } from "./tests/RepositoryProbe";\n' +
      'import { signedOfficialTests } from "./src/officialRepository.test";\n' +
      'const fixtures = ' + JSON.stringify(data) + ";\nrepositoryTests(fixtures);\nsignedOfficialTests(fixtures);");
  }

  function run(...args) {
    const child = spawnSync(/[\\/]/.test(cli) ? resolve(cli) : cli, ["--offline", ...args], {
      cwd: project, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30000, windowsHide: true,
    });
    if (child.error) throw child.error;
    if (args[0] === "check") {
      if (child.status !== 0) throw Error("Repository type check failed: " + child.stderr.slice(0, 500));
      return;
    }
    const report = JSON.parse(child.stdout);
    const tests = report.files.flatMap(file => file.tests);
    const failed = tests.filter(t => t.status !== "passed" || t.attempts !== 1);
    const count = release ? 1 : 19;
    if (child.status !== 0 || !report.ok || tests.length !== count || report.summary.passed !== count || failed.length) {
      const label = JSON.stringify(failed).match(/Unexpected acceptance of [a-zA-Z0-9 -]+/)?.[0];
      throw Error("Repository probe failed: " + (label || failed.map(t => t.name).join(", ") || "missing test records"));
    }
    console.log(release ? "PASS QuickJS release index and all published NSHP manifests" :
      "PASS QuickJS repository: offline and online listings, fixed channels, cancellation, verification and upgrades");
  }
  run("check");
  run("test", "probe.test.ts", "--reporter", "json");
}

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== "--release" || !args[1]))
  throw Error("Usage: node scripts/repository-smoke.mjs [--release path.toneplyrepo]");
const base = join(root, ".nsh/work/repository-unit");
mkdirSync(base, { recursive: true, mode: 0o700 });
const work = mkdtempSync(join(base, "run-"));
const clean = () => rmSync(work, { recursive: true, force: true, maxRetries: 3 });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => { clean(); process.exit(1); });
try {
  probe(work);
  if (args.length) probe(work, resolve(args[1]));
} finally {
  clean();
}
