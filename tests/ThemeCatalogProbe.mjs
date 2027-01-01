// node tests/ThemeCatalogProbe.mjs
// Exercise the real signing CLI and the NSH client with an isolated temporary
// key pair. The probe has no network grants, installed themes or native code.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "toneply-themes-"));
const local = join(root, ".tools/nsh/bin", process.platform === "win32" ? "nsh.exe" : "nsh");
const cli = process.env.NSH || (existsSync(local) ? local : "nsh");
const tsc = process.env.NSH_TSC || join(root, ".tools/typescript/lib/tsc");
const env = {
  PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, HOME: work, USERPROFILE: work,
  CFFIXED_USER_HOME: work, APPDATA: work, LOCALAPPDATA: work, TMPDIR: work, TEMP: work, TMP: work,
  CARGO_NET_OFFLINE: "true", ...(existsSync(tsc) ? { NSH_TSC: resolve(tsc) } : {}),
};
const options = { cwd: work, env, timeout: 15_000, windowsHide: true };
const write = (path, bytes) => writeFileSync(join(work, path), bytes, { mode: 0o600, flag: "wx" });
const read = path => readFileSync(join(work, path));
const base64 = data => data.toString("base64");

try {
  for (const dir of ["src/themes", "scripts"]) mkdirSync(join(work, dir), { recursive: true });
  for (const file of ["src/themes/catalog.ts", "scripts/theme-catalog.mjs"])
    copyFileSync(join(root, file), join(work, file));
  write("nsh.json", JSON.stringify({
    name: "Theme Catalog Probe", id: "io.github.kiritoxdone.toneply.themeprobe", version: "0.1.0", capabilities: {},
  }));
  write("tsconfig.json", JSON.stringify({ extends: "./.nsh/tsconfig.json", include: ["**/*.ts", "**/*.tsx"] }));
  write("App.tsx", 'import { mount, View } from "nsh"; mount(() => <View />);');

  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" });
  write("src/themes/catalogKey.ts", "export const catalogKey = new Uint8Array(" + JSON.stringify([...spki]) + ");");
  for (const format of ["pem", "der"]) write("key." + format, privateKey.export({ type: "pkcs8", format }));
  write("other.pem", generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }));
  const files = ["sea", "sun"].map(id => {
    const path = id + ".toneplytheme";
    const manifest = {
      id, version: "1.0.0", api: "1.0", name: id, author: "Demo", summary: "示例", slots: ["home"],
      subscriptions: { home: ["clock", "sources"] },
    };
    write(path, JSON.stringify({ format: "toneply.theme.v1", manifest, source: "(() => ({}))" }, null, 2));
    return path;
  });
  const publish = (key, paths = files) => execFileSync(process.execPath,
    ["scripts/theme-catalog.mjs", key, "v1", ...paths], { ...options, stdio: "pipe" });
  publish("key.pem");
  const index = read("v1/index.tpt");
  publish("key.der");
  assert.throws(() => publish("other.pem"), /Signing key does not match/);
  assert.throws(() => publish("key.pem", [files[0], files[0]]), /Duplicate theme ID/);
  assert.deepEqual(read("v1/index.tpt"), index);
  const body = read(files[1]);
  const path = "packages/" + createHash("sha256").update(body).digest("hex") + ".toneplytheme";
  assert.deepEqual(read("v1/" + path), body);

  const reseal = change => {
    const record = JSON.parse(index.subarray(72).toString());
    change(record.entries[1], record);
    const bytes = Buffer.from(JSON.stringify(record));
    const header = Buffer.from(index.subarray(0, 8));
    header.writeUInt32LE(bytes.length, 4);
    return base64(Buffer.concat([header, sign(null, bytes, privateKey), bytes]));
  };
  const corrupt = Buffer.from(index);
  corrupt[8] ^= 1;
  const fixtures = {
    index: base64(index), body: base64(body), path,
    invalid: [
      base64(corrupt), base64(index.subarray(0, -1)), base64(Buffer.concat([index, Buffer.of(0)])),
      reseal((_, record) => { record.format = "unknown"; }),
      reseal(row => { row.manifest.id = "sea"; }), reseal(row => { row.manifest.id = "needle"; }),
      reseal(row => { row.sha256 = "a".repeat(61) + "../"; }), reseal(row => { row.size = 384 * 1024 + 1; }),
      reseal(row => { row.url = "https://example.invalid/"; }),
    ],
    mismatch: [
      reseal(row => { row.manifest.version = "1.0.1"; }), reseal(row => { row.manifest.author = "changed"; }),
      reseal(row => { row.manifest.subscriptions.home = ["audio"]; }),
    ],
  };
  const tests = readFileSync(join(root, "src/themes/catalog.test.ts"), "utf8");
  write("src/themes/catalog.test.ts", tests + "\nsignedThemeTests(" + JSON.stringify(fixtures) + ");");
  for (const args of [["check"], ["test", "src/themes/catalog.test.ts"]])
    execFileSync(/[\\/]/.test(cli) ? resolve(cli) : cli, ["--offline", ...args], { ...options, stdio: "inherit" });
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 3 });
}
