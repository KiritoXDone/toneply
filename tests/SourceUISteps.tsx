// Driver used by the disposable project in scripts/source-ui-smoke.mjs.
import { expect, open } from "nsh/test";
import { decodeState, encodeState, initialState } from "../src/library";

export async function verify(options: { target: string; images?: string }) {
  const state = initialState();
  // The online switch enables the local VM. The application manifest has no
  // network permission, and no endpoint is registered in the test runtime.
  Object.assign(state.preferences, { muted: true, volume: 0, online: true, theme: "light" });
  const launch = (raw: string, files?: string) => open("../App.tsx", {
    width: 1230, height: 798, locale: "zh-CN", network: {}, host: { params: {} },
    reducedMotion: true, storage: { "toneply.v1": raw, ...(files ? { "saved-packages": files } : {}) },
  });
  let app = await launch(encodeState(state));
  const visible = (id: string) => app.waitFor("id:" + id);
  const press = async (id: string) => { await visible(id); await app.press("id:" + id); };
  const label = (id: string) => app.accessibility("id:" + id)?.label;
  const text = (value: string) => app.texts().some(item => item.includes(value));
  async function shot(name: string) {
    if (options.images) await app.screenshot(options.images + "/" + name + ".png");
  }
  async function checkpoint(name: string) {
    expect(app.requests()).toEqual([]);
    expect(app.openedUrls()).toEqual([]);
    expect(app.storage()["audit-error"]).toBe(undefined);
    await app.host.send("checkpoint", name);
    await app.waitUntil(() => !!app.storage()["checkpoint-" + name]);
    const data = JSON.parse(app.storage()["checkpoint-" + name]);
    expect(data.fault).toBe("");
    expect(data.diskError).toBe("");
    expect(data.local).toBe(0);
    return data;
  }
  await visible("hero");
  if (options.target === "macos") {
    app.onDialog(dialog => dialog.title === "安装独立音源？" && dialog.buttons.includes("安装") ? "安装" : null);
  }
  for (const key of ["island", "islandwords"]) {
    await app.host.send("install", key);
    if (options.target !== "macos") await press("confirm-plugin-operation");
    await app.waitUntil(() => !!app.storage()["install-" + key]);
    expect(app.storage()["install-" + key]).toBe("ok");
  }
  const initial = await checkpoint("installed");
  expect(initial.prefs.enabled).toEqual(["island"]);
  expect(initial.prefs.isolated.sort()).toEqual(["island", "islandwords"]);
  expect(initial.prefs.access.island.grants).toEqual([]);
  expect(initial.prefs.access.islandwords.grants).toEqual([]);
  expect(initial.connected).toBe(false);
  if (options.target === "macos") {
    const settings = app.window("settings");
    if (options.images) {
      await settings.screenshot(options.images + "/settings.png");
      await app.host.send("resize-settings", null);
      await app.waitUntil(() => settings.state()?.contentBounds.size.width === 560);
      await settings.screenshot(options.images + "/settings-560.png");
    }
    await settings.pressClose();
    await press("nav-sources");
  } else {
    await shot("settings");
    await press("manage-sources");
  }
  console.log("PASS two independent source installs, no implicit grants");

  await press("source-picker");
  await app.chooseMenuItem("岛屿配文 · 示例 · 未启用");
  await app.waitUntil(() => label("source-toggle") === "启用" && text("islandwords"));
  await press("source-toggle");
  await app.waitUntil(() => label("source-toggle") === "停用");
  await press("source-manage");
  await press("source-grant-enrich");
  await press("source-confirm");
  await press("source-tab-match");
  await press("source-find-lyrics");
  await press("source-confirm");
  await app.waitUntil(() => text("已应用"));
  expect((await checkpoint("matched")).lyrics).toBe("islandwords");
  await press("source-picker");
  await app.chooseMenuItem("岛屿电台 · 示例");
  await press("source-login");
  await visible("source-logout");
  await app.waitUntil(() => text("海风听众"));
  await shot("overview");
  await press("source-manage");
  await press("source-grant-cloud");
  await press("source-cancel");
  expect(label("source-grant-cloud")).toBe("允许");
  await press("source-grant-cloud");
  await press("source-confirm");
  await app.waitUntil(() => label("source-grant-cloud") === "撤销");
  expect(label("source-grant-devices")).toBe("允许");
  await shot("permissions");
  console.log("PASS isolated lyric match, local account and explicit cloud permission");

  await press("source-tab-home");
  await press("source-home-shelf");
  await app.waitUntil(() => text("浅滩邮局"));
  await press("source-home-pier");
  await visible("source-play-0");
  expect(label("source-play-0")).toContain("第一班渡轮");
  await shot("discovery");
  await press("source-play-0");
  await app.waitUntil(() => !!(app.storage().sample || app.storage()["playback-error"]));
  expect(app.storage()["playback-error"]).toBe(undefined);
  expect(app.storage().sample).toBe("island:1");
  await press("source-panel-play");
  await app.waitUntil(() => label("source-panel-play") === "播放");
  await press("source-more-0");
  await visible("source-like");
  await app.waitUntil(() => label("source-track-play") === "播放");
  const paused = await checkpoint("paused");
  expect(paused.queue.length).toBe(3);
  expect(paused.playing).toBe(false);
  await press("source-track-play");
  await app.waitUntil(() => label("source-track-play") === "暂停");
  await press("source-track-play");
  await app.waitUntil(() => label("source-track-play") === "播放");
  const toggled = await checkpoint("toggled");
  expect(toggled.current).toBe(paused.current);
  expect(toggled.queue).toEqual(paused.queue);
  expect(toggled.playing).toBe(false);
  await shot("track");
  console.log("PASS discovery tabs, muted bundled sample and queue-preserving play / pause");

  await press("source-tab-playlists");
  await visible("source-cloud-0");
  await app.type("id:source-text", "夜航备忘");
  await press("source-submit");
  await visible("source-delete");
  await press("source-add-current");
  await visible("source-play-0");
  expect(label("source-play-0")).toContain("第一班渡轮");
  await press("source-tab-playlists");
  await visible("source-cloud-1");
  expect(text("夜航备忘")).toBe(true);
  await shot("cloud");
  if (options.images) {
    if (options.target === "macos") await app.setViewport(920, 620);
    else await app.setViewport(760, 540);
    await visible("source-section-playlists");
    await shot("cloud-compact");
    await app.setViewport(1230, 798);
  }
  await press("source-cloud-1");
  await visible("source-play-0");
  await press("source-delete");
  await visible("source-cancel");
  const confirmation = app.texts("id:sources-panel").join("");
  expect(confirmation).toContain("删除云端歌单「夜航备忘」");
  expect(confirmation).toContain("岛屿电台 · 示例");
  expect(confirmation).toContain("海风听众");
  await shot("confirmation");
  await press("source-cancel");
  await visible("source-play-0");
  expect(label("source-play-0")).toContain("第一班渡轮");
  expect(app.texts("id:sources-panel").join("")).toContain("夜航备忘");
  await press("source-delete");
  await press("source-confirm");
  await visible("source-cloud-0");
  expect(app.shows("id:source-cloud-1")).toBe(false);
  expect(text("夜航备忘")).toBe(false);
  const saved = await checkpoint("saved");
  expect(saved.connected && saved.sample && !saved.playing).toBe(true);
  expect(saved.active).toBe("island");
  expect(saved.prefs.enabled.sort()).toEqual(["island", "islandwords"]);
  expect(saved.prefs.access.island.grants).toEqual(["cloud"]);
  expect(saved.prefs.access.islandwords.grants).toEqual(["enrich"]);
  const raw = app.storage()["toneply.v1"];
  expect(decodeState(raw).preferences.sources).toEqual(saved.prefs);
  console.log("PASS create and edit cloud playlist, cancel deletion, confirm deletion");

  // Start a second native app with only the previously saved files and
  // preferences. The original VM and in-memory login are gone.
  const files = app.storage()["saved-packages"];
  expect(Object.keys(JSON.parse(files)).sort()).toEqual(["island", "islandwords"]);
  app.dispose();
  app = await launch(raw, files);
  await visible("hero");
  await press("nav-sources");
  await visible("source-login");
  const after = await checkpoint("restarted");
  expect(after.connected).toBe(false);
  expect(after.sample || after.playing).toBe(false);
  expect(after.prefs.enabled.sort()).toEqual(saved.prefs.enabled);
  expect(after.prefs.access).toEqual(saved.prefs.access);
  expect(after.active).toBe(saved.active);
  await press("source-manage");
  expect(label("source-grant-cloud")).toBe("撤销");
  expect(label("source-grant-devices")).toBe("允许");
  expect(app.requests()).toEqual([]);
  console.log("PASS source files and individual permissions restored without restoring a login");
}
