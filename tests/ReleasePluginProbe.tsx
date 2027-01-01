// Only scripts/release-plugin-smoke.py mounts this component. Real publisher
// signatures are bound to the player ID, so check the disposable home before
// touching the extension store. Do not contact any provider.
import { View } from "nsh";
import { Application, Window } from "nsh/desktop";
import { Extensions } from "nsh/extensions";
import { readFile, writeFile } from "fs/promises";
import process from "process";
import { Plugins } from "../src/plugins";
import { openRepository, repositoryAction } from "../src/pluginRepository";

function check(ok: unknown, label: string): asserts ok {
  if (!ok) throw new Error(label);
}

async function run(dir: string) {
  const phase = await readFile(dir + "/phase", "utf8");
  check(["install", "restart", "empty"].includes(phase), "unexpected phase");
  let requests = 0, switches = 0;
  globalThis.fetch = async () => { requests++; throw Error("offline probe"); };
  const entries = await openRepository(await readFile(dir + "/release.toneplyrepo"));
  const keys = entries.map(entry => entry.key);
  check(keys.length && new Set(keys).size === keys.length, "invalid release inventory");
  const plugins = new Plugins({ enabled: () => false, settings: () => false,
    selected() {}, switched() { switches++; }, changed() {} });
  const count = phase === "restart" ? keys.length : 0;
  check(Extensions.list().length === count, "unexpected startup package count");
  await plugins.start(keys[0]);
  check(plugins.list().length === count && !plugins.unavailable().length, "activation failed");

  if (phase === "install") {
    for (const entry of entries) {
      check(repositoryAction(entry, plugins.installedPackage(entry.key)) === "install", "not installable");
      await plugins.install(() => entry.packageBytes());
      check(plugins.version(entry.key) === entry.version && !plugins.unavailable().length, "install " + entry.key);
    }
  }
  if (phase !== "empty") {
    check(plugins.list().length === keys.length && plugins.active()?.key === keys[0], "wrong default");
    const installed = Extensions.list().map(item => item.id).sort();
    check(installed.join() === keys.map(key => plugins.packageID(key)).sort().join(), "wrong installed inventory");
    for (const entry of entries) {
      const info = plugins.installedPackage(entry.key);
      check(info && info.version === entry.version && info.build === entry.build && info.api === entry.api &&
        repositoryAction(entry, info) === "current", "mismatched package " + entry.key);
      if (phase === "restart") check(info.state === "running", "trial not accepted");
      const expected = switches + (plugins.active()?.key === entry.key ? 0 : 1);
      plugins.choose(entry.key);
      const source = plugins.active();
      check(switches === expected && source?.key === entry.key && source.name === entry.name, "switch " + entry.key);
      check((source.playback ?? "native") === entry.playback, "capability " + entry.key);
      check(typeof source.catalog.searchSongs === "function", "missing catalog");
      if (entry.playback === "native")
        check(source.account?.status() === "disconnected" && source.settings, "unexpected account state");
    }
  }
  if (phase === "restart") {
    for (const key of keys) {
      await plugins.uninstall(plugins.packageID(key));
      check(!plugins.installedPackage(key), "remove " + key);
    }
  }
  if (phase !== "install") {
    check(!plugins.list().length && !plugins.active() && !Extensions.list().length, "stale registration");
  }
  plugins.dispose();
  check(!requests, "unexpected provider network request");
  return "PASS " + phase;
}

export function ReleasePluginProbe(props: { home: string }) {
  const dir = process.dataDir;
  check(dir && dir === props.home, "unverified data directory");
  setTimeout(() => {
    void run(dir).catch(e => "FAIL " + String(e))
      .then(report => writeFile(dir + "/report", report))
      .finally(() => Application.quit());
  }, 120);
  return <Window id="release-check" title="Plugin check" activate={false} focusable={false} taskbar={false}
    transparent pointerEvents="none" frame="none" shadow={false} defaultSize={{ width: 120, height: 80 }}>
    <View style={{ flex: 1, opacity: 0 }} />
  </Window>;
}
