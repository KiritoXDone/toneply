#!/bin/sh
# Exercise the production UI and signature checks in NSH's macOS headless VM.
# The offline transport replays the release bytes and installation stops at a
# simulated NSH boundary. No provider code runs and no network grant is issued.
set -eu
umask 077
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P)
cd "$root"
nsh=${NSH:-.tools/nsh/bin/nsh}
if ! [ -x "$nsh" ]; then nsh=$(command -v "$nsh" || command -v nsh); fi
case "$nsh" in /*) ;; *) nsh="$root/$nsh" ;; esac
if [ -x .tools/typescript/lib/tsc ]; then export NSH_TSC="$root/.tools/typescript/lib/tsc"; fi
if [ -d .nsh/cargo/registry ]; then export CARGO_HOME="$root/.nsh/cargo"; fi
export CARGO_NET_OFFLINE=true CARGO_TARGET_DIR="$root/.nsh/check-target"
mkdir -p .nsh/work
dir=$(mktemp -d "$root/.nsh/work/repository-ui.XXXXXXXX")
trap 'rm -rf -- "$dir"' EXIT
trap 'exit 1' HUP INT TERM
mkdir -p "$dir/app/templates/theme"
cp -R src assets ext tsconfig.json nsh.json nsh.lock "$dir/app/"
cp templates/theme/sdk.ts "$dir/app/templates/theme/"
mkdir "$dir/app/tests"
cp tests/RepositoryTransport.tsx tests/OfficialRepositoryProbe.tsx "$dir/app/tests/"
# Keep the actual files outside the app, so access comes from the file drop.
python3 -B - "$dir" <<'PY'
from pathlib import Path
import base64, json, sys
run = Path(sys.argv[1])
app = run / "app"
manifest = app / "nsh.json"
cfg = json.loads(manifest.read_text())
repo = Path("dist") / "sources" / ("Toneply-Plugins-" + cfg["version"] + ".toneplyrepo")
if repo.is_symlink() or not repo.is_file() or not 72 < repo.stat().st_size <= 16 * 1024 * 1024:
    sys.exit("Missing or invalid release repository: " + str(repo))
cfg.update(name="Repository Probe", id="io.github.kiritoxdone.toneply.repositoryprobe")
cfg["capabilities"].pop("network", None)
manifest.write_text(json.dumps(cfg))
# A muted headless VM should never issue even an audio open.
for name in ("tide.mp3", "tide.lrc"):
    (app / "assets/FirstPlay" / name).write_bytes(b"")
data = repo.read_bytes()
body = 72 + int.from_bytes(data[4:8], "little")
if data[:4] != b"TPR1" or not 72 < body < len(data):
    sys.exit("Expected a packaged TPR1 release.")
files = {}
def fixture(key, name, content):
    path = run / name
    path.write_bytes(content)
    files[key] = path.as_uri()
fixture("valid", "测试仓库 #1.toneplyrepo", data)
fixture("wrong", "wrong.txt", data)
fixture("short", "short.toneplyrepo", data[:72])
signature = bytearray(data)
signature[8] ^= 1
fixture("signature", "untrusted.toneplyrepo", signature)
package = bytearray(data)
# Leave the first package's NSHP header and manifest intact, so this
# mutation specifically exercises the signed content digest.
payload = body + 12 + int.from_bytes(data[body+8:body+12], "little")
if data[body:body+4] != b"NSHP" or payload >= len(data):
    sys.exit("Expected an embedded NSH package.")
# Build independent display expectations from the exact TPR1 input. The app
# verifies the signature before presenting rows or handing off a package.
entries = []
for item in json.loads(data[72:body])["entries"]:
    caps = item["capabilities"]
    network = caps["network"]
    any_https = any(rule["host"] == "*" for rule in network["http"])
    hosts = [] if any_https else list(dict.fromkeys(network["hosts"] + [rule["host"] for rule in network["http"]]))
    labels = ["可访问任意 HTTPS 域名"] if any_https else ([f"{len(hosts)} 个网络域名"] if hosts else [])
    if caps.get("picker"):
        labels.append("选择文件")
    if caps.get("openUrl"):
        labels.append("打开网页")
    expected = {key: item[key] for key in ("key", "name", "version", "playback", "size", "summary")}
    entries.append(dict(expected, hosts=hosts, grants=" · ".join(labels) or "无需额外权限"))
if not entries or len({item["key"] for item in entries}) != len(entries):
    sys.exit("Expected distinct entries in the release inventory.")
first_size = entries[0]["size"]
if not payload < body + first_size <= len(data):
    sys.exit("Expected payload bytes in the first NSH package.")
fixture("single", "来源单包.nshpkg", data[body:body+first_size])
package[payload] ^= 1
fixture("package", "damaged.toneplyrepo", package)
(app / "release.ts").write_text("export const release = '" + base64.b64encode(data).decode() + "';\n")
(app / "fixtures.ts").write_text("export const files = " + json.dumps(files) + ";\n"
                                 "export const entries = " + json.dumps(entries) + ";\n")
PY
cd "$dir/app"
cat > App.tsx <<'TSX'
import { mount, Storage } from "nsh";
import type { ExtensionInfo, ExtensionsModule } from "nsh/extensions";
import { Shell } from "./src/Desktop";
import type { SourceHost } from "./src/source";
import { Toneply } from "./src/store";
import { sourceHostID } from "./src/plugins";
import { openRepository } from "./src/pluginRepository";
import { installTransport } from "./tests/RepositoryTransport";
import { release } from "./release";

installTransport(release);

function Probe() {
  let host: SourceHost, attempts = 0, installed: ExtensionInfo | undefined;
  const runtime: ExtensionsModule = {
    list: () => installed ? [installed] : [],
    async activate(api) { host = api as SourceHost; return []; },
    async install(bytes) {
      await Storage.setItem("probe.attempts", String(++attempts));
      const [entry] = await openRepository(Uint8Array.from(atob(release), c => c.charCodeAt(0)));
      const expected = await entry.packageBytes();
      if (!(bytes instanceof Uint8Array) || bytes.length !== expected.length ||
          !bytes.every((byte, i) => byte === expected[i])) throw Error("Unexpected package bytes");
      const { key, name, version, build, api, playback } = entry;
      const id = sourceHostID + "." + key;
      host.register({
        runtime: "sources", key, name,
        catalog: {
          charts: async () => [], recommendations: async () => [], songs: async () => [],
          searchSongs: async () => [], searchCollections: async () => [],
          resolveShare: async () => undefined, song: async () => { throw Error("unexpected song"); },
        },
      });
      installed = { id, version, api, build, state: "running" };
      return { id, ok: true };
    },
    async uninstall() { throw Error("unexpected uninstall"); },
  };
  return <Shell app={new Toneply(undefined, runtime)} />;
}
mount(Probe);
TSX
cat > repository.test.ts <<'TS'
import { expect, open, test, type App } from "nsh/test";
import { initialState, encodeState } from "./src/library";
import { files, entries } from "./fixtures";
import { officialUITests, expectedConsent, expectedSize } from "./tests/OfficialRepositoryProbe";

officialUITests(files, entries);

const first = entries[0].key;
const state = initialState();
Object.assign(state.preferences, { online: false, muted: true, volume: 0 });
const button = (app: App, key: string) => app.accessibility("id:repository-" + key);
const drop = (app: App, ...uris: string[]) => app.dropFiles("id:plugin-repository", uris);
function quiet(app: App, installed = false) {
  expect(app.requests()).toEqual([]);
  expect(app.openedUrls()).toEqual([]);
  expect(app.audio()).toEqual([]);
  expect(app.storage()["probe.attempts"]).toBe(installed ? "1" : undefined);
  expect(app.storage()["probe.http"]).toBeUndefined();
}
function empty(app: App) {
  expect(app.accessibility("id:open-repository")?.label).toBe("打开本地仓库…");
  expect(app.accessibility("id:local-plugin")?.label).toBe("从本机安装插件…");
  expect(app.texts()).not.toContain("目录签名已验证");
  for (const { key, name } of entries) {
    expect(button(app, key)).toBe(null);
    expect(app.texts()).not.toContain(name);
  }
}
async function start(storage: Record<string, string> = { "toneply.v1": encodeState(state) }) {
  const app = await open("./App.tsx", { platform: "macos", network: {}, reducedMotion: true, storage });
  await app.press("id:settings");
  expect(app.texts()).toContain("未安装");
  await app.press("id:browse-plugins");
  empty(app);
  quiet(app);
  return app;
}
async function load(app: App, file = files.valid) {
  await drop(app, file);
  await app.waitUntil(() => button(app, first)?.disabled === false, { timeout: 5000 });
  const texts = app.texts();
  expect(texts).toContain("目录签名已验证");
  expect(texts).toContain(entries.length + " 个音乐来源");
  const labels = entries.flatMap(item => [item.version, item.name, item.grants, item.summary,
    expectedSize(item.size), item.playback === "native" ? "原生播放" : "仅浏览"]);
  for (const label of new Set([...labels, "原生播放", "仅浏览"]))
    expect(texts.filter(text => text === label)).toHaveLength(labels.filter(text => text === label).length);
  for (const { key } of entries) {
    expect(button(app, key)?.label).toBe("安装");
    expect(button(app, key)?.disabled).toBe(false);
  }
  quiet(app);
}

test("a drop at the main window can only browse an index or offer a single installation", async () => {
  const app = await start();
  await app.window("settings").pressClose();
  const mainDrop = (...uris: string[]) => app.dropFiles("id:main-content", uris);
  const link = "https://share.example.invalid/song?id=123";
  await mainDrop(link);
  expect(app.texts()).toContain("打开分享链接需要音乐来源插件。");
  await app.press("id:manage-drop-source");
  expect(app.texts()).toContain("未安装");
  await app.window("settings").pressClose();
  await mainDrop(files.valid, files.single);
  expect(app.texts()).toContain("请单独拖入一个插件仓库或插件包。");
  expect(app.windowIds()).toEqual(["main"]);
  await mainDrop(files.valid, link);
  expect(app.windowIds()).toEqual(["main"]);
  await mainDrop(files.valid);
  await app.waitUntil(() => !!button(app, first));
  await mainDrop(files.signature);
  await app.waitUntil(() => app.texts().some(t => t.includes("无法验证仓库")));
  empty(app);
  await mainDrop(files.valid);
  await app.waitUntil(() => !!button(app, first));
  expect(app.dialogs()).toEqual([]);
  quiet(app);
  // A settings action from the main window must leave the repository page.
  await app.press("id:settings");
  expect(app.texts()).toContain("未安装");
  expect(button(app, first)).toBe(null);
  await app.window("settings").pressClose();
  app.onDialog(() => "取消");
  await mainDrop(files.single);
  await app.waitUntil(() => app.dialogs().length === 1);
  expect(app.dialogs()[0].title).toBe("安装拖入的音乐来源插件？");
  expect(app.dialogs()[0].message).toContain("当前为离线模式");
  expect(app.texts()).toContain("未安装");
  quiet(app);
  app.onDialog(() => "安装");
  await mainDrop(files.single);
  await app.waitUntil(() => app.accessibility("id:uninstall-plugin")?.label === "卸载");
  expect(app.dialogs()).toHaveLength(2);
  expect(app.accessibility("id:online")?.checked).toBe("false");
  quiet(app, true);
  await app.quitRequest();
});

test("signed local index, per-source permissions, cancellation and no restoration", async () => {
  const app = await start();
  await load(app);
  expect(app.dialogs()).toEqual([]);
  app.onDialog(() => "取消");
  for (const item of entries) {
    const { key } = item;
    await app.press("id:repository-" + key);
    await app.waitUntil(() => button(app, key)?.disabled === false);
    const dialog = app.dialogs().at(-1)!;
    const expected = expectedConsent(item, false);
    expect(dialog.title).toBe(expected.title);
    expect(dialog.message).toBe(expected.message);
    expect(dialog.buttons).toContain("安装");
    expect(dialog.buttons).toContain("取消");
    expect(button(app, key)?.label).toBe("安装");
    quiet(app);
  }
  expect(app.dialogs()).toHaveLength(entries.length);
  await app.press("id:back-settings");
  expect(app.texts()).toContain("未安装");
  await app.press("id:browse-plugins");
  empty(app);
  await load(app);
  await app.window("settings").pressClose();
  await app.press("id:settings");
  expect(app.texts()).toContain("未安装");
  await app.press("id:browse-plugins");
  empty(app);
  await load(app);
  await app.quitRequest();
  const reopened = await start(app.storage());
  await reopened.quitRequest();
});

test("damaged inputs clear stale entries, a damaged package never reaches consent, and a new drop recovers", async () => {
  const app = await start();
  for (const inputs of [[files.signature], [files.wrong], [files.short], [files.valid, files.short]]) {
    await load(app);
    await drop(app, ...inputs);
    await app.waitUntil(() => app.texts().some(t => t.includes("无法验证仓库")));
    empty(app);
    quiet(app);
  }
  await load(app, files.package);
  await app.press("id:repository-" + first);
  await app.waitUntil(() => app.texts().some(t => t.includes("无法安装插件")));
  expect(app.dialogs()).toEqual([]);
  quiet(app);
  await app.press("id:back-settings");
  await app.press("id:browse-plugins");
  await load(app);
  app.onDialog(() => "安装");
  await app.press("id:repository-" + first);
  await app.waitUntil(() => button(app, first)?.label === "浏览中");
  expect(app.dialogs()).toHaveLength(1);
  expect(button(app, first)?.disabled).toBe(true);
  for (const { key } of entries.slice(1)) expect(button(app, key)?.label).toBe("安装");
  await app.press("id:back-settings");
  expect(app.accessibility("id:uninstall-plugin")?.label).toBe("卸载");
  expect(app.accessibility("id:online")?.checked).toBe("false");
  quiet(app, true);
  await app.quitRequest();
});
TS
"$nsh" --offline test repository.test.ts -j 1
