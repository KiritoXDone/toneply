// Isolated release probe for scripts/measure-plugins.py. The small reactive
// bar gives each registry state a distinct width to observe in native layout.
import { Text, View } from "nsh";
import { Application, Window } from "nsh/desktop";
import { Extensions, type ExtensionsModule } from "nsh/extensions";
import { writeFile } from "fs/promises";
import process from "process";
import { Plugins, readPackage } from "../src/plugins";
import { validSourceKey } from "../src/media";
import type { SourceHost } from "../src/source";
import { minSourceBuild } from "../src/sourceLimits";

type Bench = {
  roots: string[]; keys: string[]; builds: Record<string, number>;
  cycles: number; startupMs: number; restMs: number; tailMs: number;
};
type Op = "install" | "switch" | "uninstall" | "rollback";
type Timing = {
  round: number; action: Op; key: string; registry_ms: number; layout_ms?: number; frame_ms?: number;
};
const now = () => performance.now();
const timer = setTimeout, frame = requestAnimationFrame;
const wait = (ms: number) => new Promise<void>(done => timer(done, ms));
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

export function PluginBench(fixture: Bench) {
  const { keys } = fixture;
  check(keys.length === 3 && keys.every(validSourceKey) && new Set(keys).size === 3,
    "expected three distinct plugin fixtures");
  check(keys.every(key => fixture.builds[key] >= minSourceBuild), "obsolete plugin fixture");
  const dir = process.dataDir;
  const [mode] = Application.launch().args;
  check(dir && fixture.roots.includes(dir), "unexpected fixture directory");
  const anchor = keys.find(key => mode === "single-" + key);
  const cycling = !!anchor || mode === "cycles" || mode === "switches";
  check(cycling || ["empty", "seed", "offline", "active"].includes(mode), "unexpected fixture mode");
  const allowed = mode === "active" || cycling;
  const observed = { fetch: 0, timeouts: 0, intervals: 0, frame_requests: 0 };
  // The benchmark uses the captured primitives above. Count even short-lived
  // timers and rejected requests from the entire shared JS context.
  const interval = setInterval;
  globalThis.fetch = async () => { observed.fetch++; throw Error("network disabled by probe"); };
  globalThis.setTimeout = (...args) => { observed.timeouts++; return timer(...args); };
  globalThis.setInterval = (...args) => { observed.intervals++; return interval(...args); };
  globalThis.requestAnimationFrame = cb => { observed.frame_requests++; return frame(cb); };

  let host: SourceHost | undefined, activations = 0, lastInstall = "";
  const runtime: ExtensionsModule = {
    list: () => Extensions.list(),
    activate(api) {
      activations++;
      host = api as SourceHost;
      return Extensions.activate(api);
    },
    async install(bytes) {
      const result = await Extensions.install(bytes);
      lastInstall = (result.ok ? "ok " : "failed ") + result.id;
      return result;
    },
    uninstall: id => Extensions.uninstall(id),
  };
  const plugins = new Plugins({
    enabled: () => allowed, settings: () => false, selected() {}, switched() {}, changed() {},
  }, runtime);
  const timings: Timing[] = [];
  // Weak observations distinguish retired objects from functions owned by
  // the VM's module table. Never trigger collection or retain an instance.
  const weak = typeof WeakRef === "function";
  const refs: Record<string, WeakRef<object>[]> = {
    source: [], catalog: [], account: [], prototype_method: [], control: [], cycle_control: [],
  };
  const retired: Record<string, Record<string, { seen: number; live: number; distinct: number }>> = {};
  function watch(key: string) {
    if (!weak) return;
    const item = plugins.list().find(source => source.key === key)!;
    refs.source.push(new WeakRef(item));
    if (item.catalog) refs.catalog.push(new WeakRef(item.catalog));
    if (item.account) refs.account.push(new WeakRef(item.account));
    const method = item.catalog && Object.getPrototypeOf(item.catalog)?.charts;
    if (typeof method === "function") refs.prototype_method.push(new WeakRef(method));
    refs.control.push(new WeakRef({}));
    const cycle: { self?: object } = {};
    cycle.self = cycle;
    refs.cycle_control.push(new WeakRef(cycle));
  }
  function inspect(name: string) {
    if (!weak) return;
    retired[name] = {};
    for (const [kind, rows] of Object.entries(refs)) {
      const live = rows.map(ref => ref.deref()).filter(Boolean);
      retired[name][kind] = { seen: rows.length, live: live.length, distinct: new Set(live).size };
    }
  }
  let rollbacks = 0, verified = 0, switches = 0;
  // Browsing enables a source without disabling any previously browsed source.
  // Track expected membership separately from the registry and its selection.
  const expectedEnabled = new Set<string>();
  function verify(installed: string[], selected?: string) {
    const rows = Extensions.list();
    const actual = plugins.list().map(item => item.key);
    check(rows.length === installed.length && actual.length === installed.length &&
      !plugins.busy() && !plugins.unavailable().length, "registry state");
    check(plugins.active()?.key === selected, "wrong browsing source");
    if (installed.length) check(host?.runtime === "sources", "wrong source runtime");
    for (const key of keys) {
      const row = rows.find(item => item.id === plugins.packageID(key));
      check(actual.includes(key) === installed.includes(key) && !!row === installed.includes(key), "package mismatch");
      if (row) {
        check(row.state === "running" || row.state === "trial", "inactive package");
        check(row.api === "1.0" && row.build === fixture.builds[key], "wrong package API or build");
      }
      check(plugins.isEnabled(key) === expectedEnabled.has(key), "wrong enabled sources");
      check(!!host?.online(key) === (allowed && expectedEnabled.has(key)), "online source isolation");
    }
    check(!observed.fetch, "unexpected network attempt");
    verified++;
  }

  const width = () => 24 + 48 * plugins.list().length + 8 * (1 + keys.indexOf(plugins.active()?.key ?? ""));
  let laidOut = 0, onWidth: (() => void) | undefined;
  let firstLayout = 0, firstFrame = 0;
  let rendered!: () => void;
  const ready = new Promise<void>((resolve, reject) => {
    const guard = timer(() => reject(Error(firstLayout ? "frame not delivered" : "layout not delivered")), 2600);
    rendered = () => { clearTimeout(guard); resolve(); };
  });
  function layout(value: number) {
    if (!value) return;
    laidOut = value;
    if (!firstLayout) {
      firstLayout = now();
      frame(() => {
        firstFrame = now();
        rendered();
      });
    }
    onWidth?.();
  }
  function settled() {
    const target = width();
    if (laidOut === target) return Promise.resolve();
    return new Promise<void>((done, fail) => {
      const guard = timer(() => { onWidth = undefined; fail(Error("missing registry layout")); }, 2000);
      onWidth = () => {
        if (laidOut !== target) return;
        onWidth = undefined;
        clearTimeout(guard);
        done();
      };
    });
  }

  const startAt = now();
  const activation = Promise.resolve(plugins.start(keys[0])).then(() => now());
  async function action(round: number, op: Op, key: string) {
    if (op === "uninstall" || op === "rollback") watch(key);
    const id = plugins.packageID(key);
    const previous = plugins.active();
    const version = plugins.version(key);
    const start = now();
    if (op === "switch") plugins.choose(key);
    else if (op === "uninstall") await plugins.uninstall(id);
    else {
      lastInstall = "";
      await plugins.install(() => readPackage(dir + "/" + (op === "rollback" ? "rollback-test" : key) + ".nshpkg"));
    }
    const registry_ms = now() - start;
    if (op === "rollback") {
      // A correctly signed, newer build throws *inside* its activation.
      // A verifier rejection or an untouched previous instance cannot count.
      check(lastInstall === "failed " + id && plugins.active() !== previous && plugins.version(key) === version,
        "missing rollback");
      rollbacks++;
    } else if (op === "install") check(lastInstall === "ok " + id, "install failed");
    else if (op === "switch") { check(previous?.key !== key, "redundant switch"); switches++; }
    await settled();
    const row: Timing = { round, action: op, key, registry_ms };
    if (op !== "rollback") {
      // onLayout can be synchronous. Preserve the first subsequent frame
      // callback separately, without calling it a presentation timestamp.
      row.layout_ms = now() - start;
      row.frame_ms = await new Promise<number>((done, fail) => {
        const guard = timer(() => fail(Error("no action frame")), 2000);
        frame(() => { clearTimeout(guard); done(now() - start); });
      });
    }
    timings.push(row);
    if (op === "switch" || (op === "install" && !previous)) expectedEnabled.add(key);
    if (op === "uninstall") expectedEnabled.delete(key);
  }
  async function checkpoint(name: string, ms: number) {
    await writeFile(dir + "/mark-" + name, "ready");
    await wait(ms);
    if (cycling) inspect(name);
  }
  async function addAll(round: number) {
    for (const [index, key] of keys.entries()) {
      await action(round, "install", key);
      verify(keys.slice(0, index + 1), keys[0]);
    }
  }
  async function removeAll(round: number) {
    for (const [index, key] of keys.entries()) {
      const selected = plugins.active()?.key;
      const next = selected === key
        ? plugins.list().find(item => item.key !== key && expectedEnabled.has(item.key))?.key
        : selected;
      await action(round, "uninstall", key);
      verify(keys.slice(index + 1), next);
    }
  }
  async function cycle(round: number) {
    if (anchor) {
      // Repeat with every anchor to include large and small plugins equally.
      const key = keys.filter(item => item !== anchor)[(round - 1) % 2];
      await action(round, "install", key);
      verify([anchor, key], anchor);
      await action(round, "switch", key);
      verify([anchor, key], key);
      await action(round, "switch", anchor);
      verify([anchor, key], anchor);
      await action(round, "uninstall", key);
      verify([anchor], anchor);
      return;
    }
    if (mode === "cycles") await addAll(round);
    for (const key of [...keys.slice(1), keys[0]]) {
      await action(round, "switch", key);
      verify(keys, key);
    }
    if (mode === "cycles") {
      await action(round, "rollback", keys[0]);
      verify(keys, keys[0]);
      await removeAll(round);
    }
  }
  async function run() {
    await ready;
    await writeFile(dir + "/mark-frame", "ready");
    const activated = await activation;
    await settled();
    const startup = {
      start_context_ms: startAt, activation_ms: activated - startAt,
      layout_context_ms: firstLayout, frame_context_ms: firstFrame, ready_context_ms: now(),
      startup_activations: activations,
    };
    const populated = mode === "offline" || mode === "active";
    if (populated) expectedEnabled.add(keys[0]);
    verify(populated ? keys : [], populated ? keys[0] : undefined);
    check(activations === (populated ? 1 : 0), "unexpected activation count");
    if (populated) check(Extensions.list().every(row => row.state === "running"), "trial not accepted");
    if (mode === "seed") await addAll(0);
    else if (cycling) {
      if (anchor) {
        await action(0, "install", anchor);
        verify([anchor], anchor);
      } else if (mode === "switches") await addAll(0);
      await checkpoint("round-0", fixture.restMs);
      for (let round = 1; round <= fixture.cycles + 1; round++) {
        await cycle(round);
        await checkpoint("round-" + round, fixture.restMs);
      }
      if (mode === "cycles") {
        await wait(fixture.tailMs);
        await checkpoint("tail", fixture.restMs);
      } else if (anchor) await action(0, "uninstall", anchor);
      else await removeAll(0);
    } else await checkpoint("ready", fixture.startupMs);
    verify(populated || mode === "seed" ? keys : [], populated || mode === "seed" ? keys[0] : undefined);
    plugins.dispose();
    check(!plugins.list().length && !plugins.active(), "registry disposal");
    check(!observed.fetch && !observed.intervals && !observed.timeouts && !observed.frame_requests,
      "unexpected background work");
    return { mode, startup, observed, activations, verified, switches, rollbacks, timings,
      weak_refs: weak ? retired : null };
  }

  void run().then(
    results => writeFile(dir + "/result", JSON.stringify(results)),
    error => writeFile(dir + "/result", JSON.stringify({ problem: String(error), observed })),
  ).finally(() => Application.quit());

  return <Window id="plugin-bench" title="Plugin bench" activate={false} focusable={false} taskbar={false}
    transparent frame="none" shadow={false} pointerEvents="none" defaultPosition="center"
    defaultSize={{ width: 360, height: 120 }}>
    <View style={{ flex: 1, opacity: 0 }}>
      <Text>Plugins</Text>
      <View style={{ width: width(), height: 14 }}
        onLayout={({ bounds }) => layout(bounds.size.width)}>
        <Text>+</Text>
      </View>
    </View>
  </Window>;
}
