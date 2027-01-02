// Node 22.18+, after scripts/build-themes.mjs. Run on the matching desktop:
// node scripts/theme-smoke.mjs --target macos [--screenshot mixed.png]
// node scripts/theme-smoke.mjs --target windows
// Add --online to exercise the public catalog in a separate, opt-in test.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants, copyFileSync, cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const { values: { target, screenshot, online } } = parseArgs({
  options: { target: { type: "string" }, screenshot: { type: "string" }, online: { type: "boolean" } },
});
if (!["macos", "windows"].includes(target) || (screenshot !== undefined && !/\.png$/i.test(screenshot)))
  throw Error("Usage: node scripts/theme-smoke.mjs --target macos|windows [--online] [--screenshot path.png]");
if (process.platform !== (target === "macos" ? "darwin" : "win32"))
  throw Error("Run this native smoke test on " + target + ".");
if (screenshot && existsSync(screenshot)) throw Error("The screenshot destination must be a new file.");

const root = fileURLToPath(new URL("../", import.meta.url));
const tool = join(root, ".tools/nsh/bin", target === "windows" ? "nsh.exe" : "nsh");
const bin = process.env.NSH || (existsSync(tool) ? tool : "nsh");
const cli = /[\\/]/.test(bin) ? resolve(bin) : bin;
const packs = ["waterline", "afterglow"].map(id => {
  const file = join(root, "dist/themes", id + ".toneplytheme");
  const st = lstatSync(file);
  if (!st.isFile() || st.size < 1 || st.size > 384 * 1024) throw Error("Invalid theme file: " + id);
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(file));
  const { manifest } = JSON.parse(raw);
  if (manifest.id !== id || manifest.slots.includes("shell") !== (id === "waterline"))
    throw Error("Unexpected theme manifest: " + id);
  return { id, file, raw, version: manifest.version, name: manifest.name };
});

// The entry owns the same Toneply, Shell, manager, file store and VM as App.tsx.
// There is no save-dialog responder in NSH 0.12. Use the production serializer
// and a fixed path inside the test's dataDir, then reopen the actual file.
function entry(work) {
  return String.raw`
import { effect, host, mount, Storage } from "nsh";
import { readFile, writeFile } from "fs/promises";
import { ThemeVm } from "toneply-native";
import { Shell } from "./src/Desktop";
import { Toneply } from "./src/store";
import { share } from "./src/themes/mix";

mount(() => {
  const dir = process.dataDir;
  if (!dir || !dir.replace(/\\/g, "/").includes("/${basename(work)}/"))
    throw Error("NSH did not provide an isolated data directory");
  const app = new Toneply(), t = app.themes;
  const path = dir + "/mixed.toneplymix";
  // NSH's audio() recorder is unavailable on native targets. Observe the
  // actual host signals for the whole run, including previews and recovery.
  let silent = true;
  effect(() => {
    if (app.ready() && ((${!online} && app.prefs().online) || !app.prefs().muted || app.player.intended() || app.player.playing()))
      silent = false;
  });
  host.on("audit", () => { void Storage.setItem("silent", String(app.ready() && silent)); });
  host.on("export", async () => {
    await t.flush();
    await writeFile(path, share(t.current(), t.installed()));
    const raw = await readFile(path, "utf8");
    await Storage.setItem("exported", JSON.stringify({ path, raw }));
  });
  // Native Windows has no dropFiles driver. Feed the original file contents
  // through the normal on-disk importer, retaining its confirmation dialog.
  host.on("import", async data => {
    t.show();
    if (data === "mix") return t.importMix(path);
    if (typeof data !== "string") throw Error("Missing theme package");
    const file = dir + "/selected.toneplytheme";
    await writeFile(file, data);
    await t.importPackage(file);
  });
  host.on("stop-guest", () => {
    const theme = t.installed().find(m => m.id === "afterglow")!;
    const { instance, release } = t.pool.acquire(theme);
    try {
      // Fault injection only: retire the active native VM behind the pool.
      // The next real render must detect the lost handle and recover itself.
      const handle = (instance as unknown as { handle?: string }).handle;
      if (!handle || instance.users < 2) throw Error("No mounted lyrics VM");
      ThemeVm.close(handle);
      instance.state.set({});
    } finally { release(); }
  });
  return <Shell app={app} />;
});
`;
}

function testSource(work) {
  const local = target === "macos";
  const inputs = packs.map(({ id, raw, name, version }) => ({
    name, id, version, input: local ? pathToFileURL(join(work, id + ".toneplytheme")).href : raw,
  }));
  return String.raw`
import { expect, open, test } from "nsh/test";
import { encodeState, initialState } from "./src/library";
import { readCollection } from "./src/themes/mix";

test("two local themes, mixed lyrics, share round trip and VM recovery", async () => {
  const state = initialState();
  Object.assign(state.preferences, { muted:true, volume:0, online:false });
  state.position = 15.5;
  const app = await open("./App.tsx", {
    width:1230, height:798, network:{}, host:{ params:{} },
    storage:{"toneply.v1":encodeState(state)},
  });
  const key = "toneply.themes.v1";
  const current = () => readCollection(app.storage()[key]).current;
  const press = (id:string) => app.press("id:" + id);
  const visible = (id:string) => app.waitFor("id:" + id);
  const packs = ${JSON.stringify(inputs)};
  await visible("hero");
  expect(app.storage()[key]).toBe(undefined);
  for (const pack of packs) {
    if (${local}) await app.dropFiles("id:main-content", [pack.input]);
    else await app.host.send("import", pack.input);
    await visible("theme-accept");
    expect(app.texts().some(text => text.includes(pack.name))).toBe(true);
    await press("theme-accept");
    await app.waitUntil(() => app.texts().some(s => s.includes("已安装「" + pack.name + "」")));
    if (pack.id === "waterline") {
      await press("theme-accent-18858C");
      await press("theme-preview");
      await press("theme-look-player");
      await visible("skin-waterline-meter");
      await visible("skin-waterline-ruler");
      expect(app.storage()[key]).toBe(undefined);
    } else {
      await press("theme-preview");
      await visible("skin-afterglow-poem");
    }
    await press("theme-apply");
    await app.waitUntil(() => !!app.storage()[key] && current().base === "waterline" &&
      (pack.id === "waterline" || current().regions.lyrics === "afterglow"));
    console.log("PASS native install and apply", pack.id, pack.version);
  }
  const mixed = current();
  expect(mixed.accent).toBe("#18858C");
  expect(mixed.regions.desktopLyrics).toBe("afterglow");
  await app.host.send("export");
  await app.waitUntil(() => !!app.storage().exported);
  const { path, raw } = JSON.parse(app.storage().exported);
  expect(JSON.parse(raw)).toEqual({ format:"toneply.mix.v1",
    versions:{waterline:packs[0].version,afterglow:packs[1].version}, mix:mixed });
  await app.keyboard.press("mod+shift+t");
  await press("theme-select-tape");
  await press("theme-apply");
  await app.waitFor("TP-01 DECK");
  await app.waitUntil(() => current().base === "tape");
  if (${local}) await app.dropFiles("id:main-content", ["file://" + path.split("/").map(encodeURIComponent).join("/")]);
  else await app.host.send("import", "mix");
  await app.waitUntil(() => app.texts().some(s => s.includes("搭配已载入")));
  await press("theme-apply");
  await visible("skin-afterglow-poem");
  await visible("skin-waterline-meter");
  await app.waitUntil(() => current().regions.lyrics === "afterglow");
  expect(current()).toEqual(mixed);
  console.log("PASS native theme switch and .toneplymix round trip");
  ${screenshot ? 'await app.waitUntil(() => !app.shows("id:notice"), {timeout:6500});\n  await app.screenshot(' +
    JSON.stringify(join(work, "mixed.png")) + ');' : ""}
  await app.host.send("stop-guest");
  await app.waitUntil(() => current().regions.lyrics === "needle");
  expect(current().base).toBe("waterline");
  await visible("skin-waterline-meter");
  expect(app.layout("id:skin-afterglow-poem")).toBe(null);
  await app.keyboard.press("mod+shift+0");
  await app.waitUntil(() => current().base === "needle");
  await app.keyboard.press("escape");
  await visible("footer");
  expect(app.requests()).toEqual([]);
  await app.host.send("audit");
  await app.waitUntil(() => !!app.storage().silent);
  expect(app.storage().silent).toBe("true");
  console.log("PASS lost native VM recovery, emergency reset and offline playback guard");
});
`;
}

function storeTest(work) {
  const old = JSON.parse(packs.find(pack => pack.id === "waterline").raw);
  old.manifest.version = "0.0.1";
  return String.raw`
import { expect, open, test } from "nsh/test";
import { encodeState, initialState } from "./src/library";
import { readCollection } from "./src/themes/mix";

test("upgrade a live shell and install a lyrics theme from the signed store", async () => {
  const state = initialState();
  Object.assign(state.preferences, { muted: true, volume: 0, online: false });
  const app = await open("./App.tsx", {
    width: 1230, height: 798, network: "live", reducedMotion: true, host: { params:{} },
    storage: { "toneply.v1": encodeState(state) },
  });
  const current = () => readCollection(app.storage()["toneply.themes.v1"]).current;
  const press = (id:string) => app.press("id:" + id);
  const visible = (id:string) => app.waitFor("id:" + id, { timeout: 18000 });
  const key = (shortcut:string) => app.keyboard.press(shortcut);
  const message = (text:string) => app.waitUntil(() =>
    app.texts().some(s => s.includes(text)), { timeout: 18000 });

  await visible("hero");
  // Install and activate the same example with an earlier test-only version.
  await app.host.send("import", ${JSON.stringify(JSON.stringify(old))});
  await visible("theme-accept");
  await press("theme-accept");
  await message("已安装「水线」");
  await press("theme-accent-18858C");
  await press("theme-apply");
  await visible("skin-waterline-sound");
  await app.waitUntil(() => current().base === "waterline");
  const before = current();
  await key("mod+shift+t");
  await press("theme-tab-store");
  await visible("theme-online");
  expect(app.requests()).toEqual([]);
  await press("theme-online");
  await visible("theme-store-waterline");
  expect(app.texts().includes("目录签名已验证")).toBe(true);
  expect(app.texts().some(s => s.includes("0.0.1 → "))).toBe(true);
  const directory = app.requests().length;
  expect(directory > 0).toBe(true);
  await press("theme-store-waterline");
  await visible("theme-accept");
  expect(app.texts().some(s => s.includes("已验证官方目录"))).toBe(true);
  expect(app.requests().length).toBe(directory);
  await press("theme-accept");
  await message("已更新「水线」");
  await key("escape");
  await visible("skin-waterline-sound");
  expect(current()).toEqual(before);
  await press("skin-waterline-sound");
  await message("SPECTRUM");
  await key("w");
  await message("WAVEFORM");
  await key("escape");
  await visible("hero");
  console.log("PASS verified catalog, consent, in-place update, shortcuts and return to home");

  await press("skin-waterline-sound");
  await message("WAVEFORM");
  await press("skin-waterline-sound");
  await visible("skin-waterline-meter");
  await key("mod+shift+t");
  await press("theme-tab-store");
  await visible("theme-store-afterglow");
  await press("theme-store-afterglow");
  await visible("theme-accept");
  await press("theme-accept");
  await message("已安装「余晖」");
  await press("theme-preview");
  await visible("skin-afterglow-poem");
  await press("theme-apply");
  await app.waitUntil(() => current().regions.lyrics === "afterglow");
  expect(current().base).toBe(before.base);
  expect(current().accent).toBe(before.accent);
  ${screenshot ? 'await app.waitUntil(() => !app.shows("id:notice"), {timeout:6500});\n  await app.screenshot(' +
    JSON.stringify(join(work, "mixed.png")) + ');' : ""}
  await key("mod+shift+0");
  await app.waitUntil(() => current().base === "needle");
  expect(app.requests().every(r => r.method === "GET" && r.url.includes("Kindness-Net/toneply-themes/"))).toBe(true);
  await app.host.send("audit");
  await app.waitUntil(() => !!app.storage().silent);
  expect(app.storage().silent).toBe("true");
  console.log("PASS signed partial theme, active shell preserved and emergency reset");
}, 75000);
`;
}

const work = mkdtempSync(join(tmpdir(), "toneply-theme-"));
try {
  for (const path of ["src", "assets", "ext/toneply-native/src", "ext/toneply-native/icons",
    "ext/toneply-native/Cargo.toml", "ext/toneply-native/Cargo.lock", "templates/theme/sdk.ts", "nsh.lock", "tsconfig.json"])
    cpSync(join(root, path), join(work, path), { recursive: true, preserveTimestamps: true });
  for (const pack of packs) copyFileSync(pack.file, join(work, pack.id + ".toneplytheme"));
  const manifest = JSON.parse(readFileSync(join(root, "nsh.json"), "utf8"));
  manifest.id += ".smoke-" + randomUUID();
  manifest.name = "Toneply Theme Smoke";
  if (online) {
    manifest.capabilities.network = {
      http: [
        { host: "api.github.com", methods: ["GET"], scheme: "https", port: 443, pathPrefix: "/repos/Kindness-Net/toneply-themes/contents/v1/" },
        { host: "raw.githubusercontent.com", methods: ["GET"], scheme: "https", port: 443, pathPrefix: "/Kindness-Net/toneply-themes/main/v1/" },
      ],
    };
  } else delete manifest.capabilities.network;
  writeFileSync(join(work, "nsh.json"), JSON.stringify(manifest));
  writeFileSync(join(work, "App.tsx"), entry(work));
  writeFileSync(join(work, "theme.test.ts"), online ? storeTest(work) : testSource(work));
  const cargo = join(root, ".nsh/cargo");
  const env = {
    ...process.env, HOME: work, CFFIXED_USER_HOME: work, USERPROFILE: work, APPDATA: work, LOCALAPPDATA: work,
    TMPDIR: work, TMP: work, TEMP: work, XDG_DATA_HOME: work, XDG_CONFIG_HOME: work, XDG_CACHE_HOME: work,
    RUSTUP_HOME: process.env.RUSTUP_HOME || join(homedir(), ".rustup"),
    CARGO_HOME: process.env.CARGO_HOME || (existsSync(join(cargo, "registry")) ? cargo : join(homedir(), ".cargo")),
    CARGO_NET_OFFLINE: "true", CARGO_TARGET_DIR: resolve(process.env.CARGO_TARGET_DIR || join(root, "target")),
  };
  const tsc = join(root, ".tools/typescript/lib", target === "windows" ? "tsc.exe" : "tsc");
  if (!env.NSH_TSC && existsSync(tsc)) env.NSH_TSC = tsc;
  const version = spawnSync(cli, ["--offline", "--version"], { cwd:work, env, encoding:"utf8", windowsHide:true });
  if (version.error) throw version.error;
  if (version.status !== 0 || !/^nsh 0\.12\.0(\s|$)/.test(version.stdout)) throw Error("Expected NSH 0.12.0.");
  // A cold Windows target may spend several minutes compiling the native
  // release runner before NSH starts its separate per-test timeout.
  const result = spawnSync(cli,
    ["--offline", "test", "theme.test.ts", "--target", target, "--headless", "--release"], {
      cwd: work, env, timeout: 15 * 60_000, stdio:"inherit", windowsHide:true,
    });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error("Native theme smoke failed.");
  if (screenshot) copyFileSync(join(work, "mixed.png"), screenshot, constants.COPYFILE_EXCL);
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}
