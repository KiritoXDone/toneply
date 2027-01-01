// Run on the matching native desktop with NSH 0.12.0 and cached Rust dependencies.
// node scripts/source-ui-smoke.mjs --target macos --screenshots .nsh/work/source-ui
// node scripts/source-ui-smoke.mjs --target windows
// node scripts/source-ui-smoke.mjs --target linux
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: { target, screenshots } } = parseArgs({
  options: { target: { type: "string" }, screenshots: { type: "string" } },
});
if (!["macos", "windows", "linux"].includes(target) || screenshots === "")
  throw Error("Usage: node scripts/source-ui-smoke.mjs --target macos|windows|linux [--screenshots new-directory]");
if (target !== ({ darwin: "macos", win32: "windows", linux: "linux" })[process.platform])
  throw Error("Run this smoke test on the matching desktop.");
const windows = target === "windows";
const root = fileURLToPath(new URL("../", import.meta.url));
const stock = join(root, ".tools/nsh/bin", windows ? "nsh.exe" : "nsh");
const binary = process.env.NSH || (existsSync(stock) ? stock : "nsh");
const cli = /[\\/]/.test(binary) ? resolve(binary) : binary;
const names = ["settings", "overview", "permissions", "discovery", "track", "cloud", "cloud-compact", "confirmation"];
if (target === "macos") names.push("settings-560");
const destination = screenshots && resolve(screenshots);
if (destination && existsSync(destination)) {
  if (!lstatSync(destination).isDirectory()) throw Error("Expected a screenshot directory.");
  for (const name of names) if (existsSync(join(destination, name + ".png")))
    throw Error("Refusing to overwrite " + name + ".png");
}

const parent = join(root, ".nsh/work");
mkdirSync(parent, { recursive: true });
const work = mkdtempSync(join(parent, "source-ui-"));
const project = join(work, "app"), home = join(work, "home"), temp = join(work, "tmp");
const template = join(work, "template"), images = join(work, "screenshots"), cargo = join(work, "cargo");
try {
  for (const dir of [project, home, temp, template, images, cargo]) mkdirSync(dir, { mode: 0o700 });
  // Only build tools and the desktop session are inherited. The app has an
  // ephemeral identity and data root. No network capabilities or account files.
  const env = {};
  for (const key of ["PATH", "SystemRoot", "ComSpec", "PATHEXT", "ProgramFiles", "ProgramFiles(x86)",
    "ProgramData", "ProgramW6432", "windir", "INCLUDE", "LIB", "LIBPATH", "WindowsSdkDir", "VCToolsInstallDir",
    "RUSTUP_TOOLCHAIN", "SDKROOT", "MACOSX_DEPLOYMENT_TARGET", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR",
    "XAUTHORITY", "PKG_CONFIG_PATH", "LD_LIBRARY_PATH"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const localRegistry = join(root, ".nsh/cargo/registry");
  const registry = process.env.CARGO_HOME ? resolve(process.env.CARGO_HOME, "registry") :
    existsSync(localRegistry) ? localRegistry : join(homedir(), ".cargo/registry");
  // Keep workspace cache paths stable so Cargo can reuse the compiled host.
  // For a system Cargo home, expose its registry alone to the smoke test.
  const cargoHome = registry === localRegistry ? join(root, ".nsh/cargo") : cargo;
  if (cargoHome === cargo) symlinkSync(registry, join(cargo, "registry"), windows ? "junction" : "dir");
  Object.assign(env, {
    LANG: "en_US.UTF-8", HOME: home, USERPROFILE: home, CFFIXED_USER_HOME: home, APPDATA: home, LOCALAPPDATA: home,
    XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, XDG_DATA_HOME: home, TMPDIR: temp, TEMP: temp, TMP: temp,
    RUSTUP_HOME: process.env.RUSTUP_HOME || join(homedir(), ".rustup"), CARGO_HOME: cargoHome,
    CARGO_TARGET_DIR: resolve(process.env.CARGO_TARGET_DIR || join(root, "target")), CARGO_NET_OFFLINE: "true",
  });
  if (windows) env.NSH_FAST_LINKER = process.env.NSH_FAST_LINKER || "0";
  const tsc = process.env.NSH_TSC || join(root, ".tools/typescript/lib", windows ? "tsc.exe" : "tsc");
  if (existsSync(tsc)) env.NSH_TSC = resolve(tsc);
  function run(command, args, cwd = project) {
    const result = spawnSync(command, args, { cwd, env, stdio: ["ignore", "inherit", "inherit"],
      windowsHide: true, timeout: command === cli ? 480_000 : 20_000 });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error(basename(command) + " " + args.join(" ") + " failed.");
  }
  const sdk = spawnSync(cli, ["--offline", "--version"], { cwd: project, env, encoding: "utf8", windowsHide: true });
  if (sdk.error) throw sdk.error;
  if (sdk.status !== 0 || !/^nsh 0\.12\.0(\s|$)/.test(sdk.stdout)) throw Error("Expected NSH 0.12.0.");

  // Build both fixtures from source, without reading any existing dist file.
  for (const path of ["build.js", "manifest.json", "index.js", "words/manifest.json", "words/index.js"])
    cpSync(join(root, "templates/source", path), join(template, path));
  run(process.execPath, ["build.js"], template);
  const fixtures = {};
  for (const key of ["island", "islandwords"]) {
    const pack = readFileSync(join(template, "dist", key + ".toneplysource"), "utf8");
    const data = JSON.parse(pack);
    if (data.key !== key || data.format !== "toneply.source" || Object.keys(data.permissions).length)
      throw Error("Expected the offline source template for " + key);
    fixtures[key] = pack;
  }
  for (const path of ["src", "assets", "ext/toneply-native/src", "ext/toneply-native/icons",
    "ext/toneply-native/Cargo.toml", "ext/toneply-native/Cargo.lock", "templates/theme/sdk.ts", "nsh.lock",
    "tsconfig.json", "tests/SourceUI.tsx", "tests/SourceUISteps.tsx"])
    cpSync(join(root, path), join(project, path), { recursive: true, preserveTimestamps: true });
  const manifest = JSON.parse(readFileSync(join(root, "nsh.json"), "utf8"));
  manifest.id += ".source-ui-" + randomUUID();
  manifest.name = "Toneply Source UI Smoke";
  delete manifest.capabilities.network;
  delete manifest.capabilities.openUrl;
  manifest.capabilities.fs = { read: ["${dataDir}"], write: ["${dataDir}"] };
  const write = (path, text) => writeFileSync(join(project, path), text, { flag: "wx", mode: 0o600 });
  write("nsh.json", JSON.stringify(manifest));
  write("App.tsx", 'import { mount } from "nsh";\nimport { SourceUI } from "./tests/SourceUI";\n' +
    "mount(SourceUI, " + JSON.stringify({ sandbox: basename(work), fixtures }) + ");\n");
  write("tests/source-ui.test.ts", 'import { test } from "nsh/test";\nimport { verify } from "./SourceUISteps";\n' +
    'test("offline native source UI and persisted grants", () => verify(' +
    JSON.stringify({ target, images: destination ? images : undefined }) + "), 75000);\n");
  run(cli, ["--offline", "test", "tests/source-ui.test.ts", "--target", target, "--headless", "--release"]);
  if (destination) {
    for (const name of names) {
      const png = readFileSync(join(images, name + ".png"));
      if (png.length < 8192 || png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a")
        throw Error("Invalid native screenshot: " + name);
    }
    mkdirSync(destination, { recursive: true });
    for (const name of names) copyFileSync(join(images, name + ".png"),
      join(destination, name + ".png"), constants.COPYFILE_EXCL);
    console.log("Saved " + names.length + " native screenshots in " + destination);
  }
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}
