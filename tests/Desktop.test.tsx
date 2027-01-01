import { expect, open, test } from "nsh/test";
import { decodeState, encodeState, initialState } from "../src/library";
import { firstPlay } from "../src/media";
import { replace } from "../src/queue";
import { list, fixtureBase as origin, track } from "./sampleCatalog";

function options() {
  const state = initialState();
  state.preferences.online = false;
  state.preferences.muted = true;
  return { platform: "macos" as const, reducedMotion: true, storage: { "toneply.v1": encodeState(state) } };
}

test("Windows centers the plugin card after resizing and dismisses only the prompt on an outside click", async () => {
  const app = await open("./Installed.tsx", { ...options(), width: 1230, height: 798, platform: "windows" });
  await app.press("id:settings");
  await app.press("id:uninstall-plugin");
  for (const [width, height] of [[1230, 798], [760, 540]]) {
    await app.setViewport(width, height);
    const card = app.layout("id:plugin-confirmation-card")!;
    expect(card.width).toBe(448);
    expect(Math.abs(card.x + card.width / 2 - width / 2) <= 1).toBe(true);
    expect(Math.abs(card.y + card.height / 2 - height / 2) <= 1).toBe(true);
    for (const id of ["confirm", "cancel"]) {
      const box = app.layout("id:" + id + "-plugin-operation")!;
      expect(box.x >= card.x && box.x + box.width <= card.x + card.width).toBe(true);
      expect(box.y >= card.y && box.y + box.height <= card.y + card.height).toBe(true);
    }
  }
  await app.press("id:plugin-confirmation-backdrop", { position: { x: 18, y: 100 } });
  expect(app.layout("id:plugin-confirmation-card")).toBe(null);
  expect(app.accessibility("id:uninstall-plugin")?.label).toBe("卸载");
  expect(app.requests()).toEqual([]);
  await app.quitRequest();
});

test("Windows confirmation blocks commands and cancels without leaving settings", async () => {
  const app = await open("./Installed.tsx", { ...options(), platform: "windows" });
  await app.press("id:settings");
  await app.press("id:uninstall-plugin");
  expect(app.dialogs()).toEqual([]);
  expect(app.accessibility("id:confirm-plugin-operation")?.label).toBe("卸载");
  for (const key of ["mod+k", "mod+j", "mod+shift+m", "alt+left", "space"]) {
    await app.keyboard.press(key);
    expect(app.accessibility("id:confirm-plugin-operation")?.label).toBe("卸载");
    expect(app.layout("id:queue-drawer")).toBe(null);
    expect(app.audio()).toEqual([]);
  }
  await app.keyboard.press("escape");
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.accessibility("id:confirm-plugin-operation")).toBe(null);
  expect(app.accessibility("id:uninstall-plugin")?.label).toBe("卸载");
  await app.press("id:uninstall-plugin");
  await app.press("id:cancel-plugin-operation");
  await app.keyboard.press("alt+left");
  expect(app.accessibility("id:uninstall-plugin")).toBe(null);
  await app.press("id:settings");
  expect(app.accessibility("id:confirm-plugin-operation")).toBe(null);
  await app.press("id:uninstall-plugin");
  await app.press("id:confirm-plugin-operation");
  expect(app.texts()).toContain("未安装");
  expect(app.accessibility("id:uninstall-plugin")).toBe(null);
  expect(app.requests()).toEqual([]);
  expect(app.openedUrls()).toEqual([]);
  await app.quitRequest();
});

test("Windows distinguishes source switching from local music in the collapsed pane", async () => {
  const app = await open("./Installed.tsx", { ...options(), platform: "windows", width: 780, height: 560 });
  expect(app.layout("id:win-nav")?.width).toBe(56);
  expect(app.accessibility("id:source-menu")?.label).toMatch(/^切换音乐来源，.*离线$/);
  expect(app.accessibility("id:nav-local")?.label).toBe("本机音乐");
  expect(app.texts().join("")).not.toMatch(/[\uE000-\uF8FF]/);
  expect(app.layout("id:source-menu")!.y > app.layout("id:nav-local")!.y).toBe(true);
  expect(app.requests()).toEqual([]);
  await app.quitRequest();
});

test("Windows close exits while the settings page and floating lyrics are open", async () => {
  const app = await open("./Installed.tsx", { ...options(), platform: "windows" });
  expect(app.value("id:search")).toBe("");
  await app.press("id:desktop");
  await app.press("id:settings");
  await app.press("id:scheme-dark");
  expect(app.windowIds().sort()).toEqual(["lyrics", "main"]);
  expect(app.texts()).toContain("侧栏图标");
  expect(app.texts()).not.toContain("应用图标");
  expect(app.texts().join(" ")).not.toMatch(/⌘|这台 Mac/);
  expect(app.texts().join(" ")).toContain("Ctrl+Shift+M");
  await app.window("main").pressClose();
  expect(app.quit()).toBe(true);
  expect(decodeState(app.storage()["toneply.v1"]).preferences.theme).toBe("dark");
});

test("Windows can trade the main window for the mini player and exit from its close button", async () => {
  const app = await open("../App.tsx", { ...options(), platform: "windows" });
  await app.press("id:mini");
  expect(app.windowIds()).toEqual(["mini"]);
  expect(app.quit()).toBe(false);
  await app.press("id:expand");
  expect(app.windowIds()).toEqual(["main"]);
  await app.press("id:desktop");
  await app.press("id:mini");
  expect(app.windowIds().sort()).toEqual(["lyrics", "mini"]);
  await app.press("id:close-mini");
  expect(app.quit()).toBe(true);
});

test("desktop preferences remain independent and persist through quitting from a closed main window", async () => {
  const app = await open("./Installed.tsx", options());
  expect(app.texts()).toContain("离线模式");
  await app.press("id:settings");
  expect(app.windowIds().sort()).toEqual(["main", "settings"]);
  expect(app.texts().some(t => t.includes("更改不会保存"))).toBe(false);
  await app.press("id:scheme-dark");
  await app.press("id:size-plus");
  await app.press("id:offset-minus");
  await app.press("id:translation");
  await app.press("id:auto-hide");
  expect(app.texts()).toContain("29 pt");
  await app.window("main").pressClose();
  expect(app.windowIds()).toEqual(["settings"]);
  await app.window("settings").pressClose();
  await app.quitRequest();
  const restored = decodeState(app.storage()["toneply.v1"]);
  expect(restored.preferences).toMatchObject({ translation: false, autoHide: false, fontSize: 29, theme: "dark" });
  expect(restored.library.offsets[firstPlay.id]).toBe(-0.1);
});

test("an offline favorite, queue edit, overlay and mini window share one application state", async () => {
  const app = await open("../App.tsx", options());
  await app.press("id:heart");
  await app.press("id:hero-add");
  await app.press("id:queue");
  expect(app.texts()).toContain("播放队列");
  await app.press("id:remove-1");
  await app.press("id:queue-repeat");
  await app.press("id:close-queue");
  await app.press("id:nav-likes");
  expect(app.texts().some(text => text.endsWith("1 首"))).toBe(true);
  await app.press("id:desktop");
  await app.press("id:mini");
  expect(app.windowIds().sort()).toEqual(["lyrics", "mini"]);
  await app.press("id:expand");
  expect(app.windowIds().sort()).toEqual(["lyrics", "main"]);
  await app.press("id:desktop");
  await app.quitRequest();
  const result = decodeState(app.storage()["toneply.v1"]);
  expect(result.library.likes.map(t => t.id)).toEqual([firstPlay.id]);
  expect(result.queue.entries.length).toBe(1);
  expect(result.queue.repeat).toBe("all");
  expect(app.audio()).toEqual([]);
});

test("queue removal among duplicate titles never plays or changes the current item", async () => {
  const state = initialState();
  state.preferences.online = false;
  state.queue = replace(state.queue, [firstPlay, { ...firstPlay, id: "sample:2" }, { ...firstPlay, id: "sample:3" }], 1);
  const app = await open("../App.tsx", { ...options(), storage: { "toneply.v1": encodeState(state) } });
  await app.press("id:queue");
  await app.press("id:remove-0");
  await app.press("id:remove-1");
  await app.press("id:close-queue");
  await app.quitRequest();
  const restored = decodeState(app.storage()["toneply.v1"]);
  expect(restored.queue.entries.map(e => e.track.id)).toEqual(["sample:2"]);
  expect(app.audio()).toEqual([]);
});

test("discovery keeps one local entry point and one retry when both requests fail", async () => {
  let reachable = false;
  const unavailable = { status: 503 };
  const app = await open("./Installed.tsx", { ...options(),
    storage: { "toneply.v1": encodeState(initialState()) }, network: {
      [origin + "/charts"]: () => reachable ? { body: [list(7, "playlist", "测试榜单")] } : unavailable,
      [origin + "/picks"]: () => reachable ? { body: [list(13, "playlist", "编辑的歌单")] } : unavailable,
      [origin + "/playlist/7"]: unavailable,
    },
  });
  expect(app.texts().filter(t => t === "重试").length).toBe(1);
  expect(app.texts().filter(t => t.includes("示例曲库繁忙")).length).toBe(1);
  expect(app.texts().filter(t => t === "打开本机音乐").length).toBe(1);
  expect(app.texts()).toContain("立即播放");
  reachable = true;
  await app.press("id:load-home");
  expect(app.texts()).toContain("测试榜单");
  expect(app.texts()).toContain("编辑的歌单");
  expect(app.texts()).not.toContain("重试");
  await app.press("id:hero-page-1");
  expect(app.texts()).toContain("播放歌单");
});

test("offline discovery does not repeat the demo or offer a duplicate import action", async () => {
  const app = await open("./Installed.tsx", options());
  expect(app.texts().filter(t => t === "打开本机音乐").length).toBe(1);
  expect(app.texts()).not.toContain("打开音频文件");
  expect(app.texts()).toContain("开启示例曲库");
  expect(app.texts()).toContain("立即播放");
  expect(app.texts()).not.toContain("新歌速递");
  expect(app.texts()).not.toContain("精选歌单");
});

test("offline search retains the request and only connects when the user enables the source", async () => {
  let requests = 0;
  const app = await open("./Installed.tsx", { ...options(), network: {
    [origin + "/search/song/0*"]: () => {
      requests++;
      return { body: [track(304, "回声校准")] };
    },
  } });
  await app.type("id:search", "回声");
  await app.submit("id:search");
  expect(app.texts()).toContain("示例曲库已关闭");
  expect(requests).toBe(0);
  await app.press("id:source-settings");
  await app.window("settings").pressClose();
  expect(requests).toBe(0);
  await app.press("id:resume-results");
  expect(requests).toBe(1);
  expect(app.texts()).toContain("回声校准");
  await app.press("id:source");
  expect(app.windowIds().sort()).toEqual(["main", "settings"]);
});

test("a real NSH search changes scope, restores the previous result and saves its metadata", async () => {
  const state = initialState();
  const app = await open("./Installed.tsx", { ...options(), storage: { "toneply.v1": encodeState(state) }, network: {
    [origin + "/charts"]: { body: [] },
    [origin + "/picks"]: { body: [] },
    [origin + "/search/song/0*"]: { body: [
      { ...track(554, "海边样本"), duration: 54.5, artistID: 14, artist: "样本歌手" },
    ] },
    [origin + "/search/album/0*"]: { body: [list(13, "album", "山谷样本")] },
  } });
  await app.type("id:search", "测试");
  await app.submit("id:search");
  expect(app.texts()).toContain("海边样本");
  await app.press("id:like-0");
  await app.press("id:tab-album");
  expect(app.texts()).toContain("山谷样本");
  await app.press("id:back");
  expect(app.texts()).toContain("海边样本");
  await app.press("id:nav-likes");
  expect(app.texts()).toContain("海边样本");
  await app.quitRequest();
  const library = decodeState(app.storage()["toneply.v1"]).library;
  expect(library.likes[0]).toMatchObject({
    id: "sample:554", title: "海边样本", duration: 54.5, artistID: 14, artist: "样本歌手",
  });
  expect(library.history.length).toBe(0);
});

test("unreadable and newer libraries stay untouched and do not start any catalog request", async () => {
  const missing = { ...JSON.parse(encodeState(initialState())), tracks: [] };
  for (const raw of ["{bad data", "", '{"version":2}', JSON.stringify(missing)]) {
    let requests = 0;
    const app = await open("./Installed.tsx", { ...options(), storage: { "toneply.v1": raw }, network: {
      [origin + "/*"]: () => { requests++; return { status: 503 }; },
    } });
    expect(app.texts().some(t => t.includes("原存档无法读取"))).toBe(true);
    expect(app.texts()).toContain("开启示例曲库");
    await app.press("id:heart");
    if (raw === "{bad data") {
      await app.press("id:settings");
      await app.window("main").pressClose();
      expect(app.windowIds()).toEqual(["settings"]);
      expect(app.texts().some(t => t.includes("更改不会保存"))).toBe(true);
      await app.press("id:scheme-dark");
      expect(app.texts().some(t => t.includes("更改不会保存"))).toBe(true);
      expect(app.texts().some(t => t.includes("喜欢、歌单和播放记录保存在"))).toBe(false);
    }
    await app.quitRequest();
    expect(app.storage()["toneply.v1"]).toBe(raw);
    expect(requests).toBe(0);
  }
});

test("removing a sorted playlist row deletes just that occurrence in its original position", async () => {
  const state = initialState();
  state.preferences.online = false;
  const short = { ...firstPlay, id: "sample:72", title: "短歌", duration: 10 };
  state.library.playlists = [{ id: "demo", name: "周末", tracks: [firstPlay, short, firstPlay] }];
  state.queue = replace(state.queue, state.library.playlists[0].tracks, 2);
  const app = await open("../App.tsx", { ...options(), storage: { "toneply.v1": encodeState(state) } });
  await app.press("id:list-demo");
  await app.press("id:sort");
  await app.chooseMenuItem("按时长");
  expect(app.accessibility("id:song-0")?.label).toContain("短歌");
  await app.press("id:row-more-1");
  await app.chooseMenuItem("从歌单移除");
  await app.quitRequest();
  const saved = decodeState(app.storage()["toneply.v1"]);
  expect(saved.library.playlists[0].tracks.map(t => t.id)).toEqual([short.id, firstPlay.id]);
  expect(saved.queue.entries.map(t => t.track.id)).toEqual([firstPlay.id, short.id, firstPlay.id]);
  expect(saved.queue.current).toBe(state.queue.current);
});

test("destructive playlist actions require the affirmative button and keep the current queue", async () => {
  const state = initialState();
  state.preferences.online = false;
  state.library.playlists = [{ id: "demo", name: "周末", tracks: [firstPlay] }];
  const app = await open("../App.tsx", { ...options(), storage: { "toneply.v1": encodeState(state) } });
  await app.press("id:list-demo");
  app.onDialog(() => "取消");
  await app.press("id:delete-list");
  expect(app.texts()).toContain("周末");
  expect(app.dialogs()[0].buttons).toContain("删除");
  app.onDialog(() => "删除");
  await app.press("id:delete-list");
  await app.press("id:back");
  expect(app.texts()).toContain("这张歌单已删除");
  await app.press("id:empty-library");
  expect(app.layout("id:library")).not.toBe(null);
  await app.quitRequest();
  const result = decodeState(app.storage()["toneply.v1"]);
  expect(result.library.playlists).toEqual([]);
  expect(result.queue.entries[0].track.id).toBe(firstPlay.id);
});

test("an offline selection explains why playback stopped without leaving the main window", async () => {
  const state = initialState();
  state.preferences.online = false;
  state.queue = replace(state.queue, [{ ...firstPlay, title: "离线条目", id: "sample:43" }]);
  const app = await open("./Installed.tsx", { ...options(), storage: { "toneply.v1": encodeState(state) } });
  await app.press("id:play");
  expect(app.texts().some(t => t.includes("已启用离线模式"))).toBe(true);
  expect(app.texts()).toContain("开启联网");
  expect(app.texts()).not.toContain("在示例曲库打开");
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.audio()).toEqual([]);
  await app.press("id:hide-notice");
  expect(app.texts().some(t => t.includes("已启用离线模式"))).toBe(false);
});

test("an unavailable cloud entry can be skipped without enabling the online source", async () => {
  const state = initialState();
  state.preferences.online = false;
  state.preferences.muted = true;
  state.queue = replace(state.queue, [{ ...firstPlay, title: "离线条目", id: "sample:43" }, firstPlay]);
  const app = await open("./Installed.tsx", { ...options(), storage: { "toneply.v1": encodeState(state) } });
  await app.press("id:play");
  await app.press("id:skip-failed");
  expect(app.texts().some(t => t.includes("已启用离线模式"))).toBe(false);
  expect(app.windowIds()).toEqual(["main"]);
  await app.quitRequest();
  const reopened = decodeState(app.storage()["toneply.v1"]);
  expect(reopened.preferences.online).toBe(false);
  expect(reopened.queue.current).toBe(reopened.queue.entries[1].key);
});

test("the icon group is independent of the color scheme and the last selection reopens checked", async () => {
  const app = await open("../App.tsx", options());
  await app.press("id:settings");
  expect(app.accessibility("id:icon-ink")?.checked).toBe("true");
  await app.press("id:scheme-dark");
  for (const key of ["ivory", "ink", "vermilion"]) {
    await app.press("id:icon-" + key);
    expect(app.accessibility("id:icon-" + key)?.checked).toBe("true");
  }
  await app.keyboard.press("right");
  expect(app.accessibility("id:icon-ink")?.checked).toBe("true");
  await app.keyboard.press("left");
  expect(app.accessibility("id:icon-ivory")?.checked).toBe("false");
  expect(app.accessibility("id:scheme-dark")?.checked).toBe("true");
  await app.quitRequest();
  const storage = app.storage();
  expect(decodeState(storage["toneply.v1"]).preferences.appIcon).toBe("vermilion");
  const restored = await open("../App.tsx", { ...options(), storage });
  await restored.press("id:settings");
  expect(restored.accessibility("id:icon-vermilion")?.checked).toBe("true");
});
