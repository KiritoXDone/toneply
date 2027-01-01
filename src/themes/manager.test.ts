import { expect, test } from "nsh/test";
import type { Toneply } from "../store";
import type { ThemeListing, ThemeManifest, ThemePackage } from "./catalog";
import { ThemeFiles } from "./files";
import { ThemeManager } from "./manager";
import { freshMix, readCollection } from "./mix";

const poem: ThemeManifest = {
  id: "poem", name: "诗页", author: "Demo", summary: "歌词", version: "1.0.0", api: "1.0",
  slots: ["lyrics", "desktopLyrics"],
};
const turn = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function pending<T>() {
  let finish!: (value: T) => void;
  const promise = new Promise<T>(resolve => { finish = resolve; });
  return { promise, finish };
}

// Only the host notifications, local files and wardrobe storage are in memory.
// The store test supplies its own listings before opening the online tab.
function fixture() {
  const notices: string[] = [];
  let sourcePanel = false;
  const host = {
    prefs: () => ({ online: true }),
    settings: () => false,
    immersive: () => true,
    sources: { visible: () => sourcePanel },
    pluginPrompt: () => undefined,
    prepareThemeStudio() {},
    notify(message: string) { notices.push(message); },
  };
  const storage = {
    value: null as string | null,
    async getItem() { return this.value; },
    async setItem(_key: string, value: string) { this.value = value; },
  };
  const files = new ThemeFiles();
  const packages = new Map([[poem.id, poem]]);
  files.listManifests = async () => [...packages.values()];
  files.install = async pack => { packages.set(pack.manifest.id, pack.manifest); };
  files.remove = async id => { packages.delete(id); };
  const manager = new ThemeManager(host as Toneply, files, storage);
  return { manager, files, packages, storage, notices, setSourcePanel: (open: boolean) => { sourcePanel = open; } };
}

test("the source panel restores system window controls and blocks the theme studio", () => {
  const { manager, setSourcePanel } = fixture();
  manager.headers.shell.set(() => "dark");
  expect(manager.captionOverride(false)).toBe("dark");
  setSourcePanel(true);
  expect(manager.captionOverride(false)).toBeUndefined();
  manager.headers.shell.set(() => "player");
  manager.headers.player.set(() => "stage");
  expect(manager.customCaption()).toBe(false);
  manager.show();
  expect(manager.panel()).toBe(false);
  setSourcePanel(false);
  expect(manager.customCaption()).toBe(true);
  manager.dispose();
});

test("a partial theme preserves the base, unrelated overrides and validated options", async () => {
  const { manager: t } = fixture();
  t.show();
  await turn();
  t.select("tape");
  t.region("playerBar", "needle");
  t.option("tape", "caseColor", "carbon");
  t.option("tape", "caseColor", "unknown");
  t.option("tape", "bad", "carbon");
  t.patch({ accent: "#123456" });
  t.patch({ accent: "#xyz" });
  t.select("poem");
  t.region("playerBar", "poem");
  expect(t.draft().regions).toEqual({ playerBar: "needle", lyrics: "poem", desktopLyrics: "poem" });
  expect(t.draft().base).toBe("tape");
  expect(t.draft().options.tape).toEqual({ caseColor: "carbon", insert: "sun" });
  expect(t.draft().accent).toBe("#123456");
  t.region("lyrics", "tape");
  t.unfollow("poem");
  expect(t.draft().regions).toEqual({ playerBar: "needle", lyrics: "tape" });
  t.select("needle");
  expect(t.draft().regions).toEqual({});
  expect(t.draft().options.tape.caseColor).toBe("carbon");
  t.close();
  expect(t.draft()).toEqual(freshMix());
  t.dispose();
});

test("eight slots still allow confirmed replacement and deletion, with stale approvals ignored", async () => {
  const { manager: t, storage } = fixture();
  t.show("mixes");
  for (let i = 0; i < 8; i++) t.save("搭配" + i);
  const before = t.saved();
  t.save("第九套");
  t.rename(0, "搭配0");
  expect(t.saved()).toBe(before);
  expect(t.saved()).toHaveLength(8);
  t.select("tape");
  t.save(" 搭配0 ");
  const old = t.prompt()!;
  t.dismiss();
  t.save("搭配0");
  old.approve();
  expect(t.saved()).toBe(before);
  t.prompt()!.approve();
  expect(t.saved()).toHaveLength(8);
  expect(t.saved()[0]).toEqual({ name: "搭配0", mix: freshMix("tape") });
  expect(t.saved().filter(entry => entry.name === "搭配0")).toHaveLength(1);
  t.forget(0);
  t.close();
  expect(t.panel()).toBe(true);
  expect(t.saved()).toHaveLength(8);
  t.forget(0);
  t.prompt()!.approve();
  await t.flush();
  expect(t.saved()).toHaveLength(7);
  expect(readCollection(storage.value!)).toEqual({ current: freshMix(), saved: t.saved(), starting: false });
  t.dispose();
});

test("rapid saves serialize snapshots and flush the latest edit after a failed write", async () => {
  const { manager: t, storage, notices } = fixture();
  const first = pending<void>();
  const writes: string[][] = [];
  storage.setItem = async (_key, value) => {
    writes.push(readCollection(value).saved.map(entry => entry.name));
    if (writes.length === 1) {
      await first.promise;
      throw Error("disk full");
    }
    storage.value = value;
  };
  t.show("mixes");
  t.save("原名");
  t.rename(0, "新名");
  t.save("第二套");
  t.close();
  const flushed = t.flush();
  await turn();
  expect(writes).toEqual([["原名"]]);
  first.finish();
  await flushed;
  expect(notices).toHaveLength(1);
  expect(writes).toEqual([["原名"], ["新名"], ["第二套", "新名"]]);
  expect(readCollection(storage.value!).saved).toEqual(t.saved());
  t.dispose();
});

test("interrupted startup skips external files, clears the guard and keeps saved mixes", async () => {
  const { manager: t, storage, files } = fixture();
  const current = freshMix("tape");
  current.regions.lyrics = poem.id;
  const saved = [{ name: "留存", mix: current }];
  storage.value = JSON.stringify({ format: "toneply.wardrobe.v1", current, saved, starting: true });
  let reads = 0;
  files.listManifests = async () => { reads++; return [poem]; };
  await t.start();
  expect(reads).toBe(0);
  expect(t.current()).toEqual(freshMix());
  expect(t.saved()).toEqual(saved);
  expect(readCollection(storage.value)).toEqual({ current: freshMix(), saved, starting: false });
  t.dispose();
});

test("a failed local scan leaves bundled themes usable and the next open retries", async () => {
  const { manager: t, files } = fixture();
  const list = files.listManifests;
  let scans = 0;
  files.listManifests = async () => {
    if (++scans === 1) throw Error("read failed");
    return list();
  };
  t.show();
  t.show("regions");
  await turn();
  expect(scans).toBe(1);
  expect(t.status()).toContain("内置主题");
  t.select("tape");
  expect(t.draft().base).toBe("tape");
  t.close();
  t.show();
  await turn();
  expect(scans).toBe(2);
  expect(t.installed()).toContain(poem);
  t.dispose();
});

test("removal repairs active regions but keeps saved mixes and asks before substituting on recall", async () => {
  const { manager: t, storage, packages } = fixture();
  const current = freshMix("tape");
  current.regions = { lyrics: poem.id, playerBar: "needle" };
  const saved = [{ name: "旧搭配", mix: current }];
  storage.value = JSON.stringify({ format: "toneply.wardrobe.v1", current, saved, starting: false });
  await t.start();
  t.show();
  t.remove(poem.id);
  expect(packages.has(poem.id)).toBe(true);
  t.prompt()!.approve();
  await turn();
  await t.flush();
  expect(packages.has(poem.id)).toBe(false);
  const restored = { ...current, regions: { ...current.regions, lyrics: "needle" } };
  expect(t.current()).toEqual(restored);
  expect(readCollection(storage.value)).toEqual({ current: restored, saved, starting: false });
  t.select("needle");
  t.recall(0);
  expect(t.draft()).toEqual(freshMix());
  t.prompt()!.approve();
  expect(t.draft()).toEqual(restored);
  expect(t.saved()).toEqual(saved);
  t.dispose();
});

test("the install prompt discloses optional source metadata before downloading a theme", async () => {
  const { manager: t } = fixture();
  const listing: ThemeListing = {
    manifest: { ...poem, version: "1.1.0", subscriptions: { lyrics: ["sources"] } }, size: 256,
    async download() { throw Error("Do not download before approval"); },
  };
  t.listings.set([listing]);
  t.show("store");
  await turn();
  t.install(listing);
  expect(t.prompt()?.detail).toContain("来源名称");
  expect(t.prompt()?.detail).toContain("无法读取账号或播放地址");
  t.dispose();
});

test("a canceled update cannot finish a second download or overwrite its newer version", async () => {
  const { manager: t, packages } = fixture();
  const calls: AbortSignal[] = [];
  function update(version: string) {
    const manifest = { ...poem, version };
    const gate = pending<ThemePackage>();
    const listing: ThemeListing = {
      manifest, size: 256,
      download(signal) { calls.push(signal!); return gate.promise; },
    };
    return { listing, finish: () => gate.finish({ format: "toneply.theme.v1", manifest, source: "text => text" }) };
  }
  const first = update("1.1.0"), next = update("1.2.0");
  t.listings.set([first.listing]);
  t.show("store");
  await turn();
  t.install(first.listing);
  expect(calls).toHaveLength(0);
  expect(t.prompt()?.detail).not.toContain("来源名称");
  t.prompt()!.approve();
  t.show("regions");
  expect(calls[0].aborted).toBe(true);
  expect(t.busy()).toBe(false);
  t.listings.set([next.listing]);
  t.show("store");
  t.install(first.listing);
  expect(t.prompt()).toBe(undefined);
  t.install(next.listing);
  t.prompt()!.approve();
  first.finish();
  await turn();
  expect(t.busy()).toBe(true);
  expect(calls[1].aborted).toBe(false);
  expect(packages.get(poem.id)).toBe(poem);
  next.finish();
  await turn();
  expect(t.busy()).toBe(false);
  expect(t.installed()).toContain(next.listing.manifest);
  expect(t.draft()).toEqual(freshMix());
  t.dispose();
});
