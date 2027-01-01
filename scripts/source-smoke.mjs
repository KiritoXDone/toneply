// Run on the matching desktop with the offline NSH 0.12.0 and Cargo caches:
// node scripts/source-smoke.mjs --target macos
// node scripts/source-smoke.mjs --target windows
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: { target } } = parseArgs({ options: { target: { type: "string" } } });
if (!["macos", "windows", "linux"].includes(target))
  throw Error("Usage: node scripts/source-smoke.mjs --target macos|windows|linux");
const windows = target === "windows";
if (target !== ({ darwin: "macos", win32: "windows", linux: "linux" })[process.platform])
  throw Error("Run this native smoke test on " + target + ".");

const root = fileURLToPath(new URL("../", import.meta.url));
const tool = join(root, ".tools/nsh/bin", windows ? "nsh.exe" : "nsh");
const bin = process.env.NSH || (existsSync(tool) ? tool : "nsh");
const cli = /[\\/]/.test(bin) ? resolve(bin) : bin;
const work = mkdtempSync(join(tmpdir(), "toneply-source-"));
const project = join(work, "project");
const home = join(work, "home");
const temp = join(work, "tmp");
const template = join(work, "template");

try {
  for (const dir of [project, home, temp, template]) mkdirSync(dir, { mode: 0o700 });
  // Inherit compiler paths, not the caller's account environment. Only the
  // offline Rust toolchain and build cache are shared with the main project.
  const env = {};
  for (const key of ["PATH", "SystemRoot", "ComSpec", "PATHEXT", "ProgramFiles", "ProgramFiles(x86)",
    "ProgramData", "ProgramW6432", "windir", "INCLUDE", "LIB", "LIBPATH", "WindowsSdkDir", "VCToolsInstallDir",
    "RUSTUP_TOOLCHAIN", "SDKROOT", "MACOSX_DEPLOYMENT_TARGET"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const cache = join(root, ".nsh/cargo");
  const cargo = resolve(process.env.CARGO_HOME || (existsSync(join(cache, "registry")) ? cache : join(homedir(), ".cargo")));
  // If only the system Cargo cache is available, expose its downloaded
  // registry alone. Keep Cargo's account files outside the probe's home.
  const cargoHome = cargo === cache ? cache : join(work, "cargo");
  if (cargoHome !== cache) {
    mkdirSync(cargoHome);
    symlinkSync(join(cargo, "registry"), join(cargoHome, "registry"), windows ? "junction" : "dir");
  }
  Object.assign(env, {
    LANG: "en_US.UTF-8", HOME: home, CFFIXED_USER_HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home, TMPDIR: temp, TMP: temp, TEMP: temp,
    RUSTUP_HOME: process.env.RUSTUP_HOME || join(homedir(), ".rustup"),
    CARGO_HOME: cargoHome,
    CARGO_TARGET_DIR: resolve(process.env.CARGO_TARGET_DIR || join(root, "target")), CARGO_NET_OFFLINE: "true",
  });
  if (windows) env.NSH_FAST_LINKER = process.env.NSH_FAST_LINKER || "0";
  const tsc = process.env.NSH_TSC || join(root, ".tools/typescript/lib", windows ? "tsc.exe" : "tsc");
  if (existsSync(tsc)) env.NSH_TSC = resolve(tsc);
  const sdk = spawnSync(cli, ["--offline", "--version"], { cwd: project, env, encoding: "utf8", windowsHide: true });
  if (sdk.error) throw sdk.error;
  if (sdk.status !== 0 || !/^nsh 0\.12\.0(\s|$)/.test(sdk.stdout)) throw Error("Expected NSH 0.12.0.");
  function run(command, args, cwd = project) {
    const result = spawnSync(command, args, {
      cwd, env, stdio: ["ignore", "inherit", "inherit"], windowsHide: true, timeout: 15 * 60_000,
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error(basename(command) + " " + args.join(" ") + " failed.");
  }

  // Always build from the two trusted examples in a new directory. Never
  // install a preexisting dist/ file or run a package script from a user path.
  for (const file of ["build.js", "index.js", "manifest.json", "words/index.js", "words/manifest.json"])
    cpSync(join(root, "templates/source", file), join(template, file));
  run(process.execPath, ["build.js"], template);
  const fixtures = ["island", "islandwords"].map(key =>
    readFileSync(join(template, "dist", key + ".toneplysource"), "utf8"));

  // Keep the production parser, adapter, policy checks and native module.
  // No application store, network routes, audio capability or player entry.
  for (const name of ["source", "sourceAdapter", "sourceSession", "sourceRuntime", "sourceGuest", "sourceFiles",
    "sourceLimits", "sourceData", "sourcePrefs", "audioSource", "library", "lyrics", "media", "queue"])
    cpSync(join(root, "src", name + ".ts"), join(project, "src", name + ".ts"));
  for (const path of ["nsh.lock", "tsconfig.json", "tests/SourceProbe.tsx", "ext/toneply-native/src",
    "ext/toneply-native/icons", "ext/toneply-native/Cargo.toml", "ext/toneply-native/Cargo.lock"])
    cpSync(join(root, path), join(project, path), { recursive: true, preserveTimestamps: true });
  const { id, version, build, dependencies } = JSON.parse(readFileSync(join(root, "nsh.json"), "utf8"));
  const write = (name, data) => writeFileSync(join(project, name), data, { flag: "wx", mode: 0o600 });
  write("nsh.json", JSON.stringify({
    id: id + ".source-" + randomUUID(), name: "Toneply Source Smoke", version, build, dependencies,
    capabilities: { fs: { read: ["${dataDir}"], write: ["${dataDir}"] } },
  }));
  write("App.tsx", 'import { mount } from "nsh";\nimport { SourceProbe } from "./tests/SourceProbe";\n' +
    "mount(SourceProbe, " + JSON.stringify({ sandbox: basename(work), fixtures }) + ");\n");
  write("source.test.ts", `
import { expect, open, test } from "nsh/test";
test("native source packages, permissions, operations and teardown", async () => {
  const app = await open("./App.tsx", { network: {}, storage: {}, reducedMotion: true });
  await app.waitUntil(() => !!app.storage().report, { timeout: 30000 });
  expect(app.requests()).toEqual([]);
  const report = app.storage().report;
  if (!report.startsWith("PASS ")) throw Error(report);
  console.log(report);
}, 35000);
`);
  run(cli, ["--offline", "check"]);
  run(cli, ["--offline", "test", "source.test.ts", "--target", target, "--headless", "--release"]);
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}
