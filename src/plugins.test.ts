import { expect, test } from "nsh/test";
import type { ExtensionActivation, ExtensionInfo, ExtensionsModule } from "nsh/extensions";
import { notices, SourceError, type Issue } from "./audioSource";
import { Browse } from "./browse";
import { collectionKey, decodeState, encodeState, initialState, toggleTrack } from "./library";
import { LyricDocument } from "./lyrics";
import { cloudID, openID, type CollectionRef, type Track } from "./media";
import { Plugins } from "./plugins";
import type { Catalog, Link, MusicSource, SourceAccount, SourceHost } from "./source";
import { SourceFiles, type SourcePackage } from "./sourceFiles";

const hostID = "io.github.kiritoxdone.toneply";
const packageID = (key: string) => hostID + "." + key;
const info = (key: string, state: ExtensionInfo["state"] = "running", build = 2): ExtensionInfo =>
  ({ id: packageID(key), state, build, version: "0.1." + Math.max(0, build - 2), api: "1.0" });
// Exercise the host's NSHP v2 preflight with a manifest and one inert payload
// byte. The fake NSH registry controls the outcome of native verification.
async function pick(key = "alpha", build = 2, host = hostID, api = "1.0") {
  const header = new TextEncoder().encode(JSON.stringify({
    app: { id: packageID(key), name: key.toUpperCase(), build, version: info(key, "trial", build).version },
    extension: { host, api },
  }));
  const bytes = new Uint8Array(12 + header.length + 1), view = new DataView(bytes.buffer);
  view.setUint32(0, 0x4e534850);
  view.setUint16(4, 2, true);
  view.setUint32(8, header.length, true);
  bytes.set(header, 12);
  return bytes;
}
const signal = () => new AbortController().signal;
const turn = () => new Promise<void>(done => setTimeout(done, 0));
function pending<T>() {
  let finish!: (value: T) => void;
  const promise = new Promise<T>(resolve => { finish = resolve; });
  return { promise, finish };
}

// Model the NSH boundary only. Verification and bytecode loading belong to
// the separate signed-package smoke test. No provider or real URL is opened.
class FakeExtensions implements ExtensionsModule {
  host!: SourceHost;
  readonly packages = new Map<string, ExtensionInfo>();
  readonly cleanup = new Map<string, () => void>();
  readonly removed: string[] = [];
  activations = 0;
  installs = 0;
  next: () => Promise<ExtensionActivation> = async () => { throw Error("private signature error"); };

  constructor(private readonly initial: MusicSource[]) {
    for (const item of initial) this.put(info(item.key));
  }

  put(row: ExtensionInfo) { this.packages.set(row.id, row); }
  list() { return Array.from(this.packages.values()); }
  async activate(api: unknown) {
    this.activations++;
    this.host = api as SourceHost;
    return this.initial.map(item => {
      const id = packageID(item.key);
      this.cleanup.set(id, this.host.register(item));
      return { id, ok: true };
    });
  }
  replace(item: MusicSource, build = 2): ExtensionActivation {
    const row = info(item.key, "trial", build);
    this.cleanup.get(row.id)?.();
    this.cleanup.set(row.id, this.host.register(item));
    this.put(row);
    return { id: row.id, ok: true };
  }
  async install(bytes: Uint8Array | ArrayBuffer | string) {
    this.installs++;
    if (!(bytes instanceof Uint8Array)) throw Error("Expected selected bytes");
    return this.next();
  }
  async uninstall(id: string) {
    this.removed.push(id);
    this.cleanup.get(id)?.();
    this.cleanup.delete(id);
    this.packages.delete(id);
  }
}

// Both sources intentionally use the same catalog numbers and opaque IDs.
function provider(key: string) {
  const calls: string[] = [];
  const track: Track = { id: key + ":7", title: key, artist: key, album: "", duration: 30 };
  const opaque = { ...track, id: key + "-open:7" };
  const list: CollectionRef = { id: 7, kind: "playlist", title: key, subtitle: "", count: 1 };
  const state = { connected: false, disconnected: 0, deactivated: 0 };
  const catalog: Catalog = {
    async charts() { calls.push("charts"); return [list]; },
    async recommendations() { calls.push("picks"); return [list]; },
    async searchCollections() { calls.push("collections"); return [list]; },
    async songs(row, _, details) { calls.push("songs"); details?.(row); return [track]; },
    async searchSongs() { calls.push("search"); return [track]; },
    async resolveShare(text) {
      calls.push("share");
      if (text === "https://" + key + ".invalid/list") return { kind: "playlist", id: list.id };
      if (text === "https://" + key + ".invalid/song") return { kind: "song", id: 7 };
    },
    async song() { calls.push("song"); return track; },
  };
  const account: SourceAccount = {
    status: () => state.connected ? "member" : "disconnected",
    connected: () => state.connected,
    disconnect() { state.disconnected++; state.connected = false; },
    async search() { calls.push("account"); return [opaque]; },
  };
  const source = {
    runtime: "sources", key, name: key.toUpperCase(), categories: [key], account, catalog,
    shareHosts: [key + ".invalid"],
    async resolve(_track: Track, _signal: AbortSignal) { calls.push("resolve"); return { url: "https://" + key + ".invalid/audio" }; },
    async lyrics() { calls.push("lyrics"); return new LyricDocument("[00:01]" + key); },
    deactivate() { state.deactivated++; },
    url: (kind, id) => "https://" + key + ".invalid/" + kind + "/" + id,
  } satisfies MusicSource;
  return { source, calls, account, catalog, track, opaque, list: { ...list, source: key }, state };
}

function fixture(...items: MusicSource[]) {
  const runtime = new FakeExtensions(items);
  const files = new SourceFiles(), installed = new Map<string, SourcePackage>();
  files.list = async () => [...installed.values()];
  files.install = async pack => { installed.set(pack.key, pack); };
  files.remove = async key => {
    installed.delete(key);
    files.failed = files.failed.filter(item => item !== key);
  };
  const events = { enabled: true, settings: false, selected: [] as string[],
    changed: [] as { key: string; expired: boolean }[], switches: 0 };
  const messages: string[] = [];
  const plugins = new Plugins({
    enabled: () => events.enabled, settings: () => events.settings,
    selected: key => events.selected.push(key),
    changed: (expired, key) => {
      events.changed.push({ key, expired });
      browse.sourcesChanged(key);
    },
    switched: () => { events.switches++; browse.switchSource(plugins.categories()[0]); },
  }, runtime, files);
  const browse = new Browse(() => events.enabled && plugins.installed(), message => messages.push(message),
    plugins.catalog, plugins.music, () => plugins.active()?.key,
    { sources: () => plugins.searchSources(), shareSource: text => plugins.shareSource(text) });
  return { runtime, plugins, events, browse, messages, installed, files };
}

async function pair() {
  const a = provider("alpha"), b = provider("beta");
  const f = fixture(a.source, b.source);
  await f.plugins.start("alpha");
  return { ...f, a, b };
}

async function issue(request: Promise<unknown>, reason: Issue) {
  const error = await request.then(() => undefined, (e: unknown) => e);
  expect(error instanceof SourceError).toBe(true);
  expect((error as SourceError).reason).toBe(reason);
  expect((error as Error).message).toBe(notices[reason]);
}

test("empty or unsupported extension hosts avoid activation and all online work", async () => {
  const { runtime, plugins, events } = fixture();
  expect(plugins.start()).toBeUndefined();
  runtime.list = () => { throw Error("unavailable"); };
  expect(plugins.start()).toBeUndefined();
  expect(runtime.activations).toBe(0);
  expect(events.switches).toBe(0);
  expect(plugins.installed()).toBe(false);
  await issue(plugins.catalog.charts(signal()), "missing");
  await issue(plugins.music.resolve(provider("alpha").track, signal()), "missing");
});

test("a single signed source starts automatically unless the saved selection explicitly disables it", async () => {
  const a = provider("alpha");
  const automatic = fixture(a.source);
  await automatic.plugins.start();
  expect(automatic.plugins.active()).toBe(a.source);
  expect(automatic.runtime.host.online("alpha")).toBe(true);
  automatic.plugins.dispose();
  const disabled = fixture(a.source);
  await disabled.plugins.start("alpha", { enabled: [], isolated: [], access: {} });
  expect(disabled.plugins.active()).toBeUndefined();
  expect(disabled.plugins.enabled()).toEqual([]);
  expect(disabled.runtime.host.online("alpha")).toBe(false);
  expect(disabled.plugins.list()).toEqual([a.source]);
});

test("restored sources stay independent across disable, re-enable and removal of the discovery provider", async () => {
  const a = provider("alpha"), b = provider("beta");
  const { plugins, runtime } = fixture(a.source, b.source);
  await plugins.start("beta", { enabled: ["alpha", "beta", "missing"], isolated: [], access: {} });
  expect(plugins.active()).toBe(b.source);
  expect(plugins.searchSources().map(source => source.key)).toEqual(["alpha", "beta"]);
  expect(plugins.snapshot()?.enabled).toEqual(["alpha", "beta"]);
  plugins.setEnabled("beta", false);
  expect(plugins.active()).toBe(a.source);
  expect(runtime.host.online("alpha")).toBe(true);
  expect(runtime.host.online("beta")).toBe(false);
  plugins.setEnabled("beta", true);
  expect(plugins.active()).toBe(a.source);
  await plugins.uninstall(packageID("alpha"));
  expect(plugins.active()).toBe(b.source);
  expect(plugins.snapshot()?.enabled).toEqual(["beta"]);
  expect(a.state.disconnected).toBe(1);
  expect(b.state.disconnected).toBe(1);
  expect((await plugins.music.resolve(b.track, signal())).url).toBe("https://beta.invalid/audio");
});

test("an absent preference never hands the previous account to the remaining source", async () => {
  const b = provider("beta");
  const { plugins, events, runtime } = fixture(b.source);
  await plugins.start("alpha");
  expect(plugins.list()).toEqual([b.source]);
  expect(plugins.active()).toBeUndefined();
  expect(plugins.notice()).toBeTruthy();
  expect(runtime.host.online("beta")).toBe(false);
  expect(events.selected).toEqual([]);
  plugins.choose("missing");
  plugins.choose("beta");
  expect(plugins.active()).toBe(b.source);
  expect(events.selected).toEqual(["beta"]);
  expect(b.calls).toEqual([]);
});

test("a failed preferred activation does not opt into the healthy fallback on startup", async () => {
  const a = provider("alpha"), b = provider("beta");
  const { plugins, runtime, events } = fixture(a.source, b.source);
  const activate = runtime.activate.bind(runtime);
  runtime.activate = async api => {
    const results = await activate(api);
    runtime.put(info("alpha", "failed"));
    results[0].ok = false;
    return results;
  };
  await plugins.start("alpha");
  expect(plugins.active()).toBeUndefined();
  expect(plugins.list()).toEqual([b.source]);
  expect(plugins.unavailable()).toEqual([info("alpha", "failed")]);
  expect(events.selected).toEqual([]);
  expect(a.state.disconnected).toBe(1);
  expect(b.calls).toEqual([]);
});

test("choosing a second discovery source keeps both accounts connected and accepts events from both", async () => {
  const a = provider("alpha"), b = provider("beta");
  const { plugins, events, runtime } = fixture(a.source, b.source);
  await plugins.start();
  expect(plugins.active()).toBeUndefined();
  expect(plugins.list().length).toBe(2);
  const host = runtime.host;
  expect(Object.isFrozen(host)).toBe(true);
  plugins.choose("alpha");
  expect(host.online("alpha")).toBe(true);
  expect(host.online("beta")).toBe(false);
  expect(host.settingsOpen("alpha")).toBe(false);
  events.settings = true;
  expect(host.settingsOpen("alpha")).toBe(true);
  expect(host.settingsOpen("beta")).toBe(false);
  a.state.connected = true;
  a.account.disconnect = () => {
    a.state.disconnected++;
    a.state.connected = false;
    host.changed("alpha", true);
  };
  host.changed("alpha");
  host.changed("beta", true);
  plugins.choose("alpha");
  expect(plugins.music.connected()).toBe(true);
  expect(a.state.deactivated).toBe(0);
  plugins.choose("beta");
  host.changed("alpha");
  host.changed("beta", true);
  expect(events.selected).toEqual(["alpha", "beta"]);
  expect(events.changed).toEqual([
    { key: "alpha", expired: false }, { key: "alpha", expired: false }, { key: "beta", expired: true },
  ]);
  expect(events.switches).toBe(2);
  expect(a.state.connected).toBe(true);
  expect(a.state.disconnected).toBe(0);
  expect(a.state.deactivated).toBe(0);
  expect(host.online("alpha")).toBe(true);
  expect(host.online("beta")).toBe(true);
  plugins.setEnabled("alpha", false);
  expect(a.state.connected).toBe(false);
  expect(a.state.disconnected).toBe(1);
  expect(a.state.deactivated).toBe(1);
  expect(b.state.deactivated).toBe(0);
  expect(host.online("alpha")).toBe(false);
  expect(host.online("beta")).toBe(true);
  expect(events.changed.at(-1)).toEqual({ key: "alpha", expired: false });
  expect(plugins.name()).toBe(b.source.name);
  expect(plugins.categories()).toEqual(["beta"]);
  expect([...a.calls, ...b.calls]).toEqual([]);
});

test("invalid registrations cannot shadow existing sources or claim file and transport namespaces", async () => {
  const { a, plugins, runtime } = await pair();
  for (const key of ["alpha", "local", "toneply", "file", "blob", "data", "http", "https", "nsh",
    "alpha-open", "Alpha", "0mix", "a/b", "x".repeat(33), ""]) {
    expect(() => runtime.host.register(provider(key).source)).toThrow();
  }
  expect(() => runtime.host.register({ ...provider("empty").source, name: "  " })).toThrow();
  expect(() => runtime.host.register({ runtime: "sources", key: "empty", name: "empty" })).toThrow();
  const malformed: unknown = { ...provider("old").source, runtime: undefined };
  expect(() => runtime.host.register(malformed as MusicSource)).toThrow();
  expect(plugins.active()).toBe(a.source);
  expect(plugins.list().length).toBe(2);
});

const independent: SourcePackage = {
  format: "toneply.source", key: "island", name: "岛屿", api: "1.0", version: "0.1.0", build: 2,
  operations: ["profile"], permissions: { storage: true },
  code: "() => ({result:{value:{name:'示例'}}})",
};

test("independent sources restore only saved installations whose content still matches their approvals", async () => {
  const first = fixture();
  let listings = 0;
  first.files.list = async () => { listings++; return []; };
  await first.plugins.start();
  expect(listings).toBe(0);
  await first.plugins.install(async () => independent);
  expect(first.runtime.activations).toBe(0);
  expect(first.plugins.active()?.key).toBe("island");
  expect(first.plugins.session()?.allows("storage")).toBe(false);
  first.plugins.grant("island", "storage", true);
  const prefs = first.plugins.snapshot()!;
  expect(prefs.isolated).toEqual(["island"]);
  expect(prefs.access.island.grants).toEqual(["storage"]);
  expect(prefs.access.island.digest).toBeTruthy();
  first.plugins.dispose();
  for (const changed of [false, true]) {
    const { plugins, installed, runtime } = fixture();
    installed.set("island", changed ? { ...independent, code: "() => ({result:{value:null}})" } : independent);
    installed.set("other", { ...independent, key: "other" });
    await plugins.start("island", prefs);
    expect(plugins.list().map(item => item.key)).toEqual(["island"]);
    expect(plugins.isEnabled("island")).toBe(!changed);
    expect(plugins.session("island")?.allows("storage")).toBe(!changed);
    if (changed) expect(plugins.notice()).toBeTruthy();
    await plugins.uninstall(plugins.packageID("island"));
    expect(plugins.list()).toEqual([]);
    expect([...installed.keys()]).toEqual(["other"]);
    expect(runtime.activations).toBe(0);
    expect(runtime.removed).toEqual([]);
    plugins.dispose();
  }
});

test("signed and independent sources cannot claim an occupied key or obtain each other's storage", async () => {
  const a = provider("alpha");
  const { plugins, runtime, installed } = fixture(a.source);
  await plugins.start();
  await plugins.install(async () => ({ ...independent, key: "alpha" }));
  expect(installed.size).toBe(0);
  expect(plugins.active()).toBe(a.source);
  await plugins.install(async () => independent);
  expect(plugins.isEnabled("island")).toBe(false);
  plugins.choose("island");
  expect(() => runtime.host.services("island")).toThrow();
  expect(() => runtime.host.services("missing")).toThrow();
  expect(Object.isFrozen(runtime.host.services("alpha"))).toBe(true);
  await plugins.install(() => pick("island"));
  expect(runtime.installs).toBe(0);
  expect(plugins.active()?.key).toBe("island");
  expect(plugins.session("island")?.portable).toBe(true);
  await plugins.uninstall(plugins.packageID("island"));
  expect(plugins.active()).toBe(a.source);
  expect(a.state.disconnected).toBe(0);
  expect(installed.size).toBe(0);
  plugins.dispose();
});

test("a damaged independent package remains removable without touching an enabled signed account", async () => {
  const a = provider("alpha");
  const { plugins, runtime, files } = fixture(a.source);
  files.failed = ["island"];
  await plugins.start("alpha", { enabled: ["alpha", "island"], isolated: ["island"], access: {} });
  expect(plugins.damaged()).toEqual(["island"]);
  expect(plugins.snapshot()?.isolated).toEqual(["island"]);
  expect(plugins.active()).toBe(a.source);
  await plugins.install(() => pick("island"));
  expect(runtime.installs).toBe(0);
  const remove = files.remove;
  files.remove = async () => { throw Error("PRIVATE"); };
  await plugins.uninstall(packageID("island"));
  expect(plugins.notice()).not.toContain("PRIVATE");
  expect(plugins.damaged()).toEqual(["island"]);
  files.remove = remove;
  await plugins.uninstall(packageID("island"));
  expect(plugins.damaged()).toEqual([]);
  expect(plugins.snapshot()?.isolated).toEqual([]);
  expect(plugins.active()).toBe(a.source);
  expect(a.state.disconnected).toBe(0);
  expect(runtime.removed).toEqual([]);
});

test("invalid or obsolete NSHP headers are refused before activation or native installation", async () => {
  const { plugins, runtime } = fixture();
  const truncated = (await pick()).subarray(0, -1);
  const wrongFormat = await pick();
  wrongFormat[4] = 1;
  for (const bytes of [new Uint8Array([1, 2, 3]), truncated, wrongFormat, await pick("local"),
    await pick("alpha", 2, "wrong.host"), await pick("alpha", 2, hostID, "0.9"), await pick("alpha", 1)]) {
    await plugins.install(async () => bytes);
    expect(plugins.notice()).toBeTruthy();
    expect(plugins.busy()).toBe(false);
  }
  expect(runtime.activations).toBe(0);
  expect(runtime.installs).toBe(0);
  expect(plugins.list()).toEqual([]);
});

test("picker cancellation, empty or oversized payloads and signature failures preserve the active session", async () => {
  const { plugins, runtime, a, events } = await pair();
  a.state.connected = true;
  await plugins.install(async () => undefined);
  expect(plugins.notice()).toBe("");
  for (const size of [0, 2 * 1024 * 1024 + 1]) {
    await plugins.install(async () => new Uint8Array(size));
    expect(plugins.notice()).toBeTruthy();
    expect(plugins.busy()).toBe(false);
  }
  expect(runtime.installs).toBe(0);
  await plugins.install(pick);
  expect(runtime.installs).toBe(1);
  expect(plugins.notice()).toBeTruthy();
  expect(plugins.notice()).not.toContain("private");
  expect(plugins.active()).toBe(a.source);
  expect(plugins.music.connected()).toBe(true);
  expect(events.switches).toBe(1);
});

test("first install initializes once, additional installs wait and removing the selected plugin leaves no active source", async () => {
  const a = provider("alpha"), b = provider("beta");
  const { plugins, runtime, events } = fixture();
  runtime.next = async () => runtime.replace(a.source);
  await plugins.install(pick);
  expect(plugins.active()).toBe(a.source);
  expect(plugins.version("alpha")).toBe(info("alpha", "trial", 2).version);
  runtime.next = async () => runtime.replace(b.source);
  await plugins.install(() => pick("beta"));
  expect(runtime.activations).toBe(1);
  expect(plugins.active()).toBe(a.source);
  expect(runtime.host.online("beta")).toBe(false);
  expect(events.selected).toEqual(["alpha"]);
  await plugins.uninstall(plugins.packageID("alpha"));
  expect(runtime.removed).toEqual([packageID("alpha")]);
  expect(plugins.list()).toEqual([b.source]);
  expect(plugins.installed()).toBe(false);
  expect(plugins.version("alpha")).toBe("");
  expect(a.state.disconnected).toBe(1);
  expect(a.state.deactivated).toBe(1);
  expect(runtime.host.online("beta")).toBe(false);
  await issue(plugins.music.resolve(a.track, signal()), "missing");
  expect(b.calls).toEqual([]);
});

test("a failed trial restores the previous key with the rollback instance and ignores delayed old cleanup", async () => {
  const { runtime, plugins, a } = await pair();
  const cleanup = runtime.cleanup.get(packageID("alpha"))!;
  const rollback = provider("alpha");
  runtime.next = async () => {
    const { id } = runtime.replace(rollback.source, 2);
    return { id, ok: false, error: "private trial details" };
  };
  await plugins.install(() => pick("alpha", 3));
  expect(plugins.notice()).toBeTruthy();
  expect(plugins.notice()).not.toContain("private");
  expect(plugins.active()).toBe(rollback.source);
  expect(a.state.disconnected).toBe(1);
  cleanup();
  expect(plugins.active()).toBe(rollback.source);
  await plugins.music.resolve(rollback.track, signal());
  expect(a.calls).toEqual([]);
  expect(rollback.calls).toEqual(["resolve"]);
  const upgrade = provider("alpha");
  runtime.next = async () => runtime.replace(upgrade.source, 3);
  await plugins.install(() => pick("alpha", 3));
  expect(plugins.active()).toBe(upgrade.source);
  expect(rollback.state.disconnected).toBe(1);
  expect(plugins.list().filter(item => item.key === "alpha")).toEqual([upgrade.source]);
});

test("upgrading an enabled background source retires its previous session and preserves the discovery account", async () => {
  const { plugins, runtime, a, b } = await pair();
  plugins.choose("beta");
  b.state.connected = true;
  const previous = plugins.session("alpha")!;
  const upgraded = provider("alpha");
  runtime.next = async () => runtime.replace(upgraded.source, 3);
  await plugins.install(() => pick("alpha", 3));
  expect(previous.runtime.signal.aborted).toBe(true);
  expect(previous.enabled()).toBe(false);
  expect(a.state.deactivated).toBe(1);
  expect(plugins.active()).toBe(b.source);
  expect(b.state.connected).toBe(true);
  expect(b.state.disconnected).toBe(0);
  expect(plugins.session("alpha")?.policy().build).toBe(3);
  expect(runtime.host.online("alpha")).toBe(true);
  await plugins.music.resolve(a.track, signal());
  expect(a.calls).toEqual([]);
  expect(upgraded.calls).toEqual(["resolve"]);
  expect(b.calls).toEqual([]);
});

test("failed, incompatible, unregistered and foreign packages are removable without disturbing the live source", async () => {
  const a = provider("alpha");
  const { runtime, plugins } = fixture(a.source);
  const invalid = [info("broken", "failed"), info("old", "incompatible"), info("empty"),
    { ...info("alpha"), id: "org.example.alpha" }];
  for (const row of invalid) runtime.put(row);
  await plugins.start("alpha");
  expect(plugins.list()).toEqual([a.source]);
  expect(plugins.unavailable()).toEqual(invalid);
  expect(plugins.notice()).toBeTruthy();
  await plugins.uninstall("untrusted");
  for (const row of invalid) await plugins.uninstall(row.id);
  expect(runtime.removed).toEqual(invalid.map(row => row.id));
  expect(plugins.unavailable()).toEqual([]);
  expect(plugins.active()).toBe(a.source);
  expect(a.state.disconnected).toBe(0);
});

test("a failed plugin that threw after registration cannot block a clean reinstall", async () => {
  const { plugins, runtime } = fixture();
  const broken = provider("alpha"), retry = provider("alpha");
  runtime.next = async () => {
    // NSH never receives the disposer when an activation throws here.
    runtime.host.register(broken.source);
    const row = info("alpha", "failed");
    runtime.put(row);
    return { id: row.id, ok: false, error: Error("private activation details") };
  };
  await plugins.install(pick);
  expect(plugins.unavailable().map(row => row.id)).toEqual([packageID("alpha")]);
  expect(plugins.active()).toBeUndefined();
  await plugins.uninstall(packageID("alpha"));
  expect(plugins.unavailable()).toEqual([]);
  expect(broken.state.disconnected).toBe(1);
  runtime.next = async () => runtime.replace(retry.source);
  await plugins.install(pick);
  expect(plugins.active()).toBe(retry.source);
});

test("a failed disk removal after runtime cleanup leaves a retryable package, never an active account", async () => {
  const { plugins, runtime, a } = await pair();
  const uninstall = runtime.uninstall.bind(runtime);
  runtime.uninstall = async id => {
    // NSH invokes the disposer before asking the host to delete the files.
    runtime.cleanup.get(id)?.();
    runtime.cleanup.delete(id);
    throw Error("private disk failure");
  };
  await plugins.uninstall(packageID("alpha"));
  expect(plugins.notice()).not.toContain("private");
  expect(plugins.active()).toBeUndefined();
  expect(plugins.unavailable().map(row => row.id)).toEqual([packageID("alpha")]);
  expect(plugins.busy()).toBe(false);
  runtime.uninstall = uninstall;
  await plugins.uninstall(packageID("alpha"));
  expect(plugins.unavailable()).toEqual([]);
  expect(a.state.disconnected).toBe(1);
});

test("a busy picker rejects nested mutations, and disposal before it resolves cancels installation", async () => {
  const { plugins, runtime, a, events } = await pair();
  const choice = pending<Uint8Array>();
  const operation = plugins.install(() => choice.promise);
  expect(plugins.busy()).toBe(true);
  plugins.choose("beta");
  let nested = 0;
  await plugins.install(async () => { nested++; return pick(); });
  await plugins.uninstall(packageID("alpha"));
  expect(nested).toBe(0);
  expect(runtime.removed).toEqual([]);
  expect(plugins.active()).toBe(a.source);
  plugins.dispose();
  choice.finish(await pick());
  await operation;
  expect(runtime.installs).toBe(0);
  expect(plugins.busy()).toBe(false);
  expect(plugins.active()).toBeUndefined();
  expect(events.selected).toEqual(["alpha"]);
});

test("leaving the originating page before or during activation invalidates installation", async () => {
  for (const duringActivation of [false, true]) {
    const { plugins, runtime, events } = fixture();
    let valid = duringActivation;
    const gate = pending<void>();
    const activate = runtime.activate.bind(runtime);
    runtime.activate = async host => {
      const result = await activate(host);
      await gate.promise;
      return result;
    };
    const operation = plugins.install(pick, () => valid);
    await turn();
    expect(runtime.activations).toBe(duringActivation ? 1 : 0);
    valid = false;
    gate.finish();
    await operation;
    expect(runtime.installs).toBe(0);
    expect(plugins.busy()).toBe(false);
    expect(plugins.notice()).toBe("");
    expect(events.selected).toEqual([]);
  }
});

test("native installation finishing after disposal cannot publish a late registration", async () => {
  const { runtime, plugins, events } = fixture();
  const a = provider("alpha"), installed = pending<ExtensionActivation>();
  runtime.next = () => {
    runtime.replace(a.source);
    return installed.promise;
  };
  const operation = plugins.install(pick);
  await turn();
  expect(runtime.installs).toBe(1);
  plugins.dispose();
  installed.finish({ id: packageID("alpha"), ok: true });
  await operation;
  expect(events.selected).toEqual([]);
  expect(plugins.busy()).toBe(false);
  expect(plugins.list()).toEqual([]);
  expect(plugins.active()).toBeUndefined();
  expect(a.state.disconnected).toBe(1);
});

test("a disposed registry never attempts to activate a cold host", async () => {
  const { runtime, plugins } = fixture(provider("alpha").source);
  plugins.dispose();
  await plugins.start("alpha");
  expect(runtime.activations).toBe(0);
});

test("a reentrant disposal during disconnect cannot revive the registry", async () => {
  const { plugins, events, a } = await pair();
  let closed = false;
  a.account.disconnect = () => {
    if (!closed) { closed = true; plugins.dispose(); }
  };
  plugins.setEnabled("alpha", false);
  expect(closed).toBe(true);
  expect(plugins.active()).toBeUndefined();
  expect(events.selected).toEqual(["alpha"]);
});

test("one throwing account cannot block switching or disposal, and cleanup is idempotent", async () => {
  const { plugins, runtime, a, b } = await pair();
  a.account.disconnect = () => { throw Error("disconnect failed"); };
  plugins.choose("beta");
  plugins.setEnabled("alpha", false);
  expect(plugins.active()).toBe(b.source);
  expect(a.state.deactivated).toBe(1);
  plugins.dispose();
  plugins.dispose();
  for (const cleanup of runtime.cleanup.values()) cleanup();
  expect(plugins.active()).toBeUndefined();
  expect(plugins.list()).toEqual([]);
  expect(plugins.unavailable()).toEqual([]);
  expect(plugins.version("alpha")).toBe("");
  expect(b.state.disconnected).toBe(1);
  expect(b.state.deactivated).toBe(1);
  expect(runtime.host.online("alpha")).toBe(false);
  expect(() => runtime.host.register(provider("gamma").source)).toThrow();
});

test("catalog, account and partial results admit only tracks belonging to their provider", async () => {
  const { a, b, plugins: { catalog, music } } = await pair();
  const valid = [a.track, a.opaque];
  const mixed = [a.track, b.track, a.opaque, b.opaque, { ...a.track, id: "local:7" }, { ...a.track, id: "alpha:07" }];
  a.catalog.searchSongs = async (_, __, ___, ____, partial) => { partial?.(mixed); return mixed; };
  a.account.search = async () => mixed;
  a.catalog.songs = async (list, _, details) => { details?.({ ...list, source: "beta" }); return mixed; };
  let partial: Track[] = [], details: CollectionRef | undefined;
  expect(await catalog.searchSongs("a", 0, 10, signal(), rows => { partial = rows; })).toEqual(valid);
  expect(partial).toEqual(valid);
  expect(await music.search("a", 0, 10, signal())).toEqual(valid);
  expect(await catalog.songs(a.list, signal(), row => { details = row; })).toEqual(valid);
  expect(details).toEqual(a.list);
  expect(await catalog.charts(signal())).toEqual([a.list]);
  expect(await catalog.recommendations(1, undefined, signal())).toEqual([a.list]);
  expect(await catalog.searchCollections("a", "playlist", 0, 1, signal())).toEqual([a.list]);
  a.catalog.song = async () => b.track;
  await expect(catalog.song(7, signal())).rejects.toThrow();
  expect(b.calls).toEqual([]);
});

test("equal numeric, opaque and collection IDs remain separate in saved data and when replayed", async () => {
  const { a, b, plugins } = await pair();
  const state = initialState();
  state.preferences.source = "beta";
  state.library.collections = [a.list, b.list];
  for (const row of [a.track, b.track, a.opaque, b.opaque]) {
    state.library.likes = toggleTrack(state.library.likes, row);
    state.library.offsets[row.id] = state.library.likes.length;
  }
  const restored = decodeState(encodeState(state));
  expect(restored.preferences.source).toBe("beta");
  const { collections, likes, offsets } = restored.library;
  expect(collections.map(collectionKey)).toEqual(["alpha:playlist:7", "beta:playlist:7"]);
  expect(likes.map(row => row.id)).toEqual(["beta-open:7", "alpha-open:7", "beta:7", "alpha:7"]);
  expect(offsets).toEqual(state.library.offsets);
  expect(cloudID(a.opaque)).toBeUndefined();
  expect(openID(a.track)).toBeUndefined();
  expect(openID(a.opaque)).toBe("7");
  expect(plugins.label(b.track)).toBe(b.source.name);
  expect(likes.filter(row => plugins.accepts(row)).map(row => row.id)).toEqual([a.opaque.id, a.track.id]);
  await issue(plugins.catalog.songs(collections[1], signal()), "missing");
  await issue(plugins.catalog.songs({ ...a.list, source: undefined }, signal()), "missing");
  for (const row of [b.track, b.opaque, { ...a.track, id: "file:7" }]) {
    await issue(plugins.music.resolve(row, signal()), "missing");
    await issue(plugins.music.lyrics(row, signal()), "missing");
  }
  expect([...a.calls, ...b.calls]).toEqual([]);
  plugins.choose("beta");
  expect(likes.every(row => plugins.accepts(row))).toBe(true);
  expect((await plugins.music.resolve(a.track, signal())).url).toBe("https://alpha.invalid/audio");
  expect((await plugins.music.lyrics(a.opaque, signal()))?.lines[0].text).toBe("alpha");
  expect(await plugins.catalog.songs(collections[0], signal())).toEqual([a.track]);
  expect(await plugins.catalog.songs(collections[1], signal())).toEqual([b.track]);
  expect((await plugins.music.resolve(b.opaque, signal())).url).toBe("https://beta.invalid/audio");
  expect((await plugins.music.lyrics(b.track, signal()))?.lines[0].text).toBe("beta");
  expect(b.calls).toEqual(["songs", "resolve", "lyrics"]);
  expect(a.calls).toEqual(["resolve", "lyrics", "songs"]);
  plugins.setEnabled("alpha", false);
  await issue(plugins.music.resolve(a.track, signal()), "missing");
  await issue(plugins.music.lyrics(a.opaque, signal()), "missing");
  expect(plugins.accepts(b.track)).toBe(true);
});

test("browsing another source preserves a pending stream while disabling its owner cancels only that stream", async () => {
  const { plugins, a, b } = await pair();
  const requests: AbortSignal[] = [];
  const first = pending<{ url: string }>(), second = pending<{ url: string }>(), third = pending<{ url: string }>();
  a.source.resolve = async (_, task) => {
    requests.push(task);
    return requests.length === 1 ? first.promise : second.promise;
  };
  b.source.resolve = async (_, task) => { requests.push(task); return third.promise; };
  const opening = plugins.music.resolve(a.track, signal());
  plugins.choose("beta");
  expect(requests[0].aborted).toBe(false);
  first.finish({ url: "https://alpha.invalid/audio" });
  expect((await opening).url).toBe("https://alpha.invalid/audio");
  const cancelled = plugins.music.resolve(a.opaque, signal());
  const kept = plugins.music.resolve(b.track, signal());
  plugins.setEnabled("alpha", false);
  await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
  expect(requests.slice(1).map(task => task.aborted)).toEqual([true, false]);
  second.finish({ url: "https://alpha.invalid/stale" });
  third.finish({ url: "https://beta.invalid/audio" });
  expect((await kept).url).toBe("https://beta.invalid/audio");
  expect(plugins.active()).toBe(b.source);
});

test("offline mode gates settings, callbacks, links, browsing, playback and lyrics even if an account is connected", async () => {
  const { plugins, runtime, events, browse, a, b } = await pair();
  a.state.connected = true;
  events.enabled = false;
  events.settings = true;
  runtime.host.changed("alpha", true);
  expect(events.changed).toEqual([]);
  expect(runtime.host.online("alpha")).toBe(false);
  expect(runtime.host.settingsOpen("alpha")).toBe(false);
  expect(plugins.url("song", 7)).toBeUndefined();
  await issue(plugins.catalog.charts(signal()), "offline");
  await issue(plugins.music.search("q", 0, 1, signal()), "offline");
  await issue(plugins.music.resolve(a.track, signal()), "offline");
  await issue(plugins.music.lyrics(a.track, signal()), "offline");
  browse.search("https://alpha.invalid/song");
  browse.activate(true);
  await turn();
  expect([...a.calls, ...b.calls]).toEqual([]);
  events.enabled = true;
  browse.clearOnline();
  await turn();
  expect(browse.data().tracks).toEqual([a.track]);
  expect(a.calls).toEqual(["share", "song"]);
  expect(b.calls).toEqual([]);
});

test("catalog-only plugins use public search and never borrow an inactive account", async () => {
  const a = provider("alpha"), b = provider("beta");
  const { plugins } = fixture({ ...a.source, account: undefined, resolve: undefined, lyrics: undefined, url: undefined }, b.source);
  await plugins.start("alpha");
  expect(plugins.catalogOnly()).toBe(true);
  expect(plugins.browseOnly(a.track)).toBe(true);
  expect(plugins.browseOnly(b.track)).toBe(false);
  expect(plugins.canOpenTrack(a.track)).toBe(false);
  expect(plugins.music.connected()).toBe(false);
  expect(await plugins.music.search("q", 0, 1, signal())).toEqual([a.track]);
  await issue(plugins.music.resolve(a.track, signal()), "catalog");
  expect(await plugins.music.lyrics(a.track, signal())).toBeUndefined();
  expect(a.calls).toEqual(["search"]);
  plugins.choose("beta");
  expect(plugins.catalogOnly()).toBe(false);
  expect(plugins.browseOnly(a.track)).toBe(true);
  expect(a.state.deactivated).toBe(0);
  expect(b.calls).toEqual([]);
});

test("enabled sources can form explicit links only with HTTPS and positive numeric IDs", async () => {
  const a = provider("alpha"), b = provider("beta");
  let url = "https://alpha.invalid/song/7";
  const { plugins } = fixture({ ...a.source, url: () => url }, b.source);
  await plugins.start("alpha");
  expect(plugins.url("song", 7)).toBe(url);
  expect(plugins.canOpenTrack(a.track)).toBe(true);
  expect(plugins.canOpenTrack(a.opaque)).toBe(false);
  expect(plugins.canOpenTrack(b.track)).toBe(false);
  for (const id of [0, -1, 1.2, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(plugins.openable("song", id)).toBe(false);
  }
  for (url of ["file:///test", "http://alpha.invalid/song", "https://user@alpha.invalid/",
    "https://alpha.invalid:445/", "invalid"]) {
    expect(plugins.url("song", 7)).toBeUndefined();
  }
  url = "https://alpha.invalid/song/7";
  plugins.choose("beta");
  expect(plugins.canOpenTrack(a.track)).toBe(true);
  expect(plugins.canOpenTrack(b.track)).toBe(true);
  expect(plugins.url("song", 7)).toBe("https://beta.invalid/song/7");
  expect(plugins.url("song", 7, "alpha")).toBe(url);
  plugins.setEnabled("alpha", false);
  expect(plugins.url("song", 7, "alpha")).toBeUndefined();
  expect(plugins.canOpenTrack(a.track)).toBe(false);
});

test("foreign error objects retain only allowlisted reasons, never messages or inherited object keys", async () => {
  const { plugins: { music }, a } = await pair();
  const foreign = { reason: "expired", message: "private provider response", token: "private" };
  a.source.resolve = async () => { throw foreign; };
  a.state.connected = true;
  a.account.search = async () => { throw foreign; };
  a.source.lyrics = async () => { throw foreign; };
  await issue(music.resolve(a.track, signal()), "expired");
  await issue(music.search("q", 0, 1, signal()), "expired");
  await issue(music.lyrics(a.track, signal()), "expired");
  for (const reason of ["__proto__", "constructor", "toString", "private", null, 7, ["expired"]]) {
    a.source.resolve = async () => { throw { ...foreign, reason }; };
    await issue(music.resolve(a.track, signal()), "network");
  }
  a.source.resolve = async () => { throw { get reason() { throw Error("private response"); } }; };
  await issue(music.resolve(a.track, signal()), "network");
});

test("a shared collection receives its source and unmatched links stay out of search", async () => {
  const { browse, a, b } = await pair();
  browse.search("https://alpha.invalid/list");
  browse.activate(true);
  await turn();
  expect(browse.route().list?.source).toBe("alpha");
  expect(browse.data().tracks).toEqual([a.track]);
  browse.search("https://beta.invalid/song");
  await turn();
  expect(browse.error()).toBeTruthy();
  expect(browse.data().tracks).toEqual([]);
  expect(a.calls).toEqual(["share", "songs"]);
  expect(b.calls).toEqual([]);
});

test("share links are routed locally by exact unambiguous enabled host before a provider receives any text", async () => {
  const a = provider("alpha"), b = provider("beta");
  const { plugins, browse } = fixture(
    { ...a.source, shareHosts: ["alpha.invalid", "shared.invalid"] },
    { ...b.source, shareHosts: ["beta.invalid", "shared.invalid"] },
  );
  await plugins.start("alpha", { enabled: ["alpha", "beta"], isolated: [], access: {} });
  for (const text of ["https://shared.invalid/song", "https://unknown.invalid/song",
    "https://sub.alpha.invalid/song", "https://alpha.invalid.evil/song", "https://alpha.invalid:8443/song",
    "https://user@alpha.invalid/song", "https://beta.invalid/song https://alpha.invalid/list"]) {
    expect(plugins.shareSource(text)).toBeUndefined();
    browse.search(text);
    browse.activate(true);
    await turn();
    expect(browse.error()).toBeTruthy();
  }
  expect([...a.calls, ...b.calls]).toEqual([]);
  expect(plugins.shareSource("分享 https://beta.invalid/song。")).toBe("beta");
  browse.search("https://beta.invalid/song");
  await turn();
  expect(browse.data().tracks).toEqual([b.track]);
  expect(b.calls).toEqual(["share", "song"]);
  expect(a.calls).toEqual([]);
  expect(plugins.active()?.key).toBe("alpha");
  plugins.setEnabled("beta", false);
  expect(plugins.shareSource("https://shared.invalid/song")).toBe("alpha");
  expect(plugins.shareSource("https://beta.invalid/song")).toBeUndefined();
});

test("a late short-link expansion cannot hand a numeric song ID to the next source", async () => {
  const { plugins, browse, a, b } = await pair();
  const link = pending<Link>();
  let old: AbortSignal | undefined;
  a.catalog.resolveShare = async (_, request) => { old = request; return link.promise; };
  browse.search("https://alpha.invalid/song");
  browse.activate(true);
  expect(browse.loading()).toBe(true);
  plugins.choose("beta");
  plugins.setEnabled("alpha", false);
  expect(old?.aborted).toBe(true);
  link.finish({ kind: "song", id: 7 });
  await turn();
  expect(browse.route().page).toBe("search");
  expect(browse.data().tracks).toEqual([]);
  expect(browse.error()).toBeTruthy();
  browse.go({ page: "home" });
  await turn();
  expect(browse.route().page).toBe("home");
  expect(browse.loading()).toBe(false);
  expect(browse.data().tracks).toEqual([]);
  expect(browse.highlights()).toEqual([b.track]);
  expect(browse.charts()).toEqual([b.list]);
  expect(browse.picks()).toEqual([b.list]);
  expect(browse.selectedGenre()).toBe("beta");
  expect(a.calls).toEqual([]);
  expect(b.calls).not.toContain("song");
});

test("switching discovery keeps aggregate search and local scroll while dropping source-specific history", async () => {
  const { plugins, browse, a, b } = await pair();
  browse.go({ page: "library" });
  browse.view().y = 148;
  browse.search("alpha");
  browse.go({ page: "saved" });
  browse.go({ page: "local" });
  browse.open(a.list);
  browse.go({ page: "history" });
  browse.back();
  browse.back();
  expect(browse.route().page).toBe("local");
  plugins.choose("beta");
  expect(browse.route().page).toBe("local");
  expect(browse.searchText()).toBe("");
  browse.forward();
  expect(browse.route().page).toBe("history");
  expect(browse.canForward()).toBe(false);
  browse.back();
  browse.back();
  expect(browse.route().page).toBe("search");
  expect(browse.searchText()).toBe("alpha");
  browse.back();
  expect(browse.route().page).toBe("library");
  expect(browse.view().y).toBe(148);
  expect([...a.calls, ...b.calls]).toEqual([]);
});

test("disabling one source discards its late search and instant play while keeping the other source available", async () => {
  const { plugins, browse, a, b, messages } = await pair();
  const rows = pending<Track[]>(), played: Track[] = [], requests: AbortSignal[] = [];
  a.catalog.songs = async (_, request) => { requests.push(request); return rows.promise; };
  a.catalog.searchSongs = async (_, __, ___, request, partial) => {
    requests.push(request);
    partial?.([a.track]);
    await rows.promise;
    partial?.([a.opaque]);
    return rows.promise;
  };
  browse.search("alpha");
  browse.activate(true);
  expect(browse.data().tracks).toEqual([a.track]);
  const audition = browse.instantPlay(a.list, songs => played.push(...songs));
  expect(browse.audition()).toBe(collectionKey(a.list));
  plugins.choose("beta");
  plugins.setEnabled("alpha", false);
  expect(requests.map(s => s.aborted)).toEqual([true, true]);
  expect(browse.audition()).toBe("");
  expect(browse.searchText()).toBe("alpha");
  expect(browse.canBack()).toBe(true);
  b.state.connected = true;
  browse.search("beta");
  rows.finish([a.track]);
  await audition;
  await turn();
  expect(played).toEqual([]);
  expect(messages).toEqual([]);
  expect(browse.data().tracks).toEqual([b.opaque]);
  expect(browse.error()).toBe("");
  expect(b.calls).toContain("account");
});

test("account changes clear the previous profile and prevent late reads from restoring it", async () => {
  const a = provider("alpha");
  const b = provider("beta");
  let finish!: (value: { name: string }) => void;
  const next = new Promise<{ name: string }>(done => { finish = done; });
  let reads = 0;
  const { plugins, runtime } = fixture({ ...a.source, actions: {
    async profile() { return ++reads === 1 ? { name: "first" } : next; },
  } }, b.source);
  await plugins.start("alpha");
  const session = plugins.session("alpha")!;
  const other = plugins.session("beta")!;
  other.profile.set({ name: "other" });
  const read = () => session.run("profile", {}, new AbortController().signal, false);
  await read();
  expect(session.profile()?.name).toBe("first");
  const pending = read();
  runtime.host.changed("alpha", true);
  const after = session.profile();
  finish({ name: "old" });
  await issue(pending, "interrupted");
  expect(after).toBeUndefined();
  expect(session.profile()).toBeUndefined();
  expect(other.profile()?.name).toBe("other");
  plugins.dispose();
});

test("plugins artwork blocks plugin blob URLs and enforces portable network grants for third-party covers", async () => {
  const a = provider("alpha");
  const { plugins } = fixture(a.source);
  await plugins.start("alpha");
  expect(plugins.artwork("blob:local-only", 64)).toBe("blob:local-only");
  expect(plugins.artwork("blob:forged", 64, "alpha")).toBe("");
  expect(plugins.artwork("https://cdn.third-party.example/art/1.jpg", 64, "alpha"))
    .toBe("https://cdn.third-party.example/art/1.jpg");
  expect(plugins.artwork("https://127.0.0.1/art/1.jpg", 64, "alpha")).toBe("");
  plugins.dispose();
});
