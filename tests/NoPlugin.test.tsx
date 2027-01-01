import { expect, open, test, type App } from "nsh/test";
import { decodeState, encodeState, initialState } from "../src/library";
import { firstPlay } from "../src/media";
import { replace } from "../src/queue";
import { fixtureBase as origin } from "./sampleCatalog";

const officialIndex = "https://api.github.com/repos/Kindness-Net/toneply-plugins/contents/sources/index.tpr?ref=main";

function stateForTest() {
  const state = initialState();
  state.preferences.online = true; // A preference alone must never activate a source.
  state.preferences.muted = true;
  state.preferences.volume = 0;
  return state;
}

function options(state = stateForTest()) {
  return { platform: "macos" as const, clock: {}, reducedMotion: true, network: { [officialIndex]: { status: 503 } },
    storage: { "toneply.v1": encodeState(state) } };
}

function absent(app: App, ...ids: string[]) {
  for (const id of ids) expect(app.accessibility("id:" + id)).toBe(null);
}

function indexOnly(app: App, count: number) {
  expect(app.requests().map(r => [r.method, r.url])).toEqual(Array.from({ length: count }, () => ["GET", officialIndex]));
  expect(app.dialogs()).toEqual([]);
  expect(app.openedUrls()).toEqual([]);
  expect(app.audio()).toEqual([]);
}

function repositoryControls(app: App) {
  expect(app.layout("id:plugin-repository")).not.toBe(null);
  expect(app.accessibility("id:open-repository")?.label).toBe("打开本地仓库…");
  expect(app.accessibility("id:local-plugin")?.label).toBe("从本机安装插件…");
  expect(app.accessibility("id:contribute-plugin")?.label).toBe("提交插件");
  absent(app, "install-plugin", "confirm-plugin-operation");
}

async function failedIndex(app: App, count: number) {
  await app.waitUntil(() => app.accessibility("id:retry-repository")?.disabled === false);
  expect(app.accessibility("id:refresh-repository")?.disabled).toBe(false);
  absent(app, "repository-online");
  indexOnly(app, count);
}

function localHome(app: App) {
  absent(app, "search", "source", "nav-saved", "see-charts", "hero-page-1", "refresh", "load-home", "all-picks");
  expect(app.texts().filter(text => text === "打开本机音乐")).toEqual(["打开本机音乐"]);
  expect(app.texts()).toContain("从本机播放");
  expect(app.texts().join(" ")).not.toMatch(/\.toneplyrepo|\.nshpkg|\.toneplysource/);
  expect(app.layout("id:home-sources")!.y > app.layout("id:home-stage")!.y).toBe(true);
  for (const [id, label] of [["home-import", "打开本机音乐"], ["install-source", "插件仓库"],
    ["home-stage", "双语播放页"], ["home-desktop", "桌面歌词"], ["home-mini", "迷你播放器"]]) {
    expect(app.accessibility("id:" + id)).toMatchObject({ role: "button", label, disabled: false });
  }
  expect(app.accessibility("id:hero-art")?.label).toBe(firstPlay.title);
  expect(app.texts().join(" ")).not.toMatch(/示例曲库|官方榜单|精选歌单|新歌速递|离线模式|开启联网/);
}

test("a fresh desktop reads only the official index on opening the repository and waits for manual retries", async () => {
  const app = await open("../App.tsx", options());
  localHome(app);
  indexOnly(app, 0);
  await app.press("id:settings");
  expect(app.accessibility("id:online")?.checked).toBe("true");
  await app.clock!.fastForward(3000);
  indexOnly(app, 0);
  await app.window("settings").pressClose();
  await app.press("id:install-source");
  expect(app.windowIds().sort()).toEqual(["main", "settings"]);
  await failedIndex(app, 1);
  repositoryControls(app);
  await app.clock!.fastForward(60000);
  indexOnly(app, 1);
  await app.press("id:retry-repository");
  await failedIndex(app, 2);
  await app.press("id:refresh-repository");
  await failedIndex(app, 3);
  await app.press("id:back-settings");
  expect(app.accessibility("id:install-plugin")).not.toBe(null);
  expect(app.accessibility("id:online")?.checked).toBe("true");
  absent(app, "uninstall-plugin", "sample-guest", "retry-repository");
  await app.window("settings").pressClose();
  indexOnly(app, 3);
});

test("local navigation never probes the repository or a music catalog", async () => {
  const app = await open("../App.tsx", options());
  await app.press("id:nav-library");
  absent(app, "library-saved", "search");
  expect(app.texts()).not.toContain("前往搜索");
  expect(app.accessibility("id:open-files")?.label).toBe("打开本机音乐");
  await app.press("id:library-local");
  expect(app.texts()).toContain("选择文件");
  await app.press("id:nav-likes");
  expect(app.texts()).toContain("还没有喜欢的音乐");
  expect(app.texts().join(" ")).toContain("暂时不能收藏");
  absent(app, "empty-import");
  await app.press("id:nav-history");
  expect(app.texts()).toContain("还没有播放记录");
  expect(app.accessibility("id:empty-import")?.label).toBe("打开本机音乐");
  absent(app, "empty-collection");
  await app.press("id:nav-home");
  await app.clock!.fastForward(3000);
  localHome(app);
  indexOnly(app, 0);
});

test("empty likes and playlists can save the bundled track without importing files or starting playback", async () => {
  for (const platform of ["macos", "windows"] as const) {
    const state = stateForTest();
    state.queue = replace(state.queue, []);
    state.library.playlists = [{ id: "sample", name: "周末", tracks: [] }];
    const app = await open("../App.tsx", { ...options(state), platform });
    await app.press("id:nav-likes");
    expect(app.accessibility("id:empty-collection")?.label).toBe("喜欢《潮汐来信》");
    await app.press("id:empty-collection");
    expect(app.accessibility("id:song-0")?.label).toContain(firstPlay.title);
    absent(app, "empty-collection");
    await app.press("id:list-sample");
    expect(app.texts()).toContain("这张歌单还是空的");
    expect(app.texts().join(" ")).toContain("暂时不能加入歌单");
    expect(app.accessibility("id:empty-collection")?.label).toBe("加入《潮汐来信》");
    await app.press("id:empty-collection");
    expect(app.accessibility("id:song-0")?.label).toContain(firstPlay.title);
    absent(app, "empty-collection");
    expect(app.audio()).toEqual([]);
    indexOnly(app, 0);
    await app.quitRequest();
    const saved = decodeState(app.storage()["toneply.v1"]);
    expect(saved.library.likes.map(t => t.id)).toEqual([firstPlay.id]);
    expect(saved.library.playlists[0].tracks.map(t => t.id)).toEqual([firstPlay.id]);
    expect(saved.library.history).toEqual([]);
    expect(saved.queue.entries).toEqual([]);
  }
});

test("empty likes only offer search while the selected source is online", async () => {
  const state = stateForTest();
  state.preferences.online = false;
  const app = await open("./Installed.tsx", options(state));
  await app.press("id:nav-likes");
  expect(app.accessibility("id:empty-collection")?.label).toBe("喜欢《潮汐来信》");
  await app.press("id:settings");
  await app.press("id:online");
  await app.window("settings").pressClose();
  expect(app.accessibility("id:empty-collection")?.label).toBe("搜索音乐");
  await app.press("id:empty-collection");
  expect(app.audio()).toEqual([]);
});

test("an offline repository retains local actions and waits for explicit consent before fetching the index", async () => {
  const state = stateForTest();
  state.preferences.online = false;
  const app = await open("../App.tsx", options(state));
  await app.press("id:settings");
  expect(app.accessibility("id:online")?.checked).toBe("false");
  await app.press("id:browse-plugins");
  repositoryControls(app);
  expect(app.texts().some(text => text.includes("当前处于离线模式"))).toBe(true);
  expect(app.texts().some(text => text.includes(".toneplysource"))).toBe(true);
  expect(app.accessibility("id:refresh-repository")?.disabled).toBe(true);
  expect(app.accessibility("id:repository-online")?.label).toBe("开启在线并刷新");
  absent(app, "retry-repository");
  await app.clock!.fastForward(60000);
  indexOnly(app, 0);
  await app.press("id:repository-online");
  await failedIndex(app, 1);
  await app.press("id:back-settings");
  expect(app.accessibility("id:online")?.checked).toBe("true");
  await app.press("id:online");
  expect(app.accessibility("id:online")?.checked).toBe("false");
  await app.press("id:browse-plugins");
  expect(app.accessibility("id:refresh-repository")?.disabled).toBe(true);
  absent(app, "retry-repository");
  indexOnly(app, 1);
});

test("local shortcuts fit the minimum desktop and preserve paused playback while changing views", async () => {
  const app = await open("../App.tsx", { ...options(), width: 920, height: 620 });
  for (const [width, height] of [[920, 620], [1230, 798]]) {
    await app.setViewport(width, height);
    const hero = app.layout("id:hero")!, drop = app.layout("id:home-drop")!;
    expect(drop.y).toBe(hero.y);
    expect(drop.height).toBe(hero.height);
    expect(drop.height >= (width === 920 ? 220 : 260) && drop.height <= 276).toBe(true);
    const stage = app.layout("id:home-stage")!;
    for (const id of ["home-stage", "home-desktop", "home-mini"]) {
      const box = app.layout("id:" + id)!;
      expect(box.clipped || box.hidden || Math.abs(box.width - stage.width) > 1).toBe(false);
    }
  }
  await app.press("id:home-stage");
  expect(app.accessibility("id:collapse")).not.toBe(null);
  expect(app.accessibility("id:play")?.label).toContain("播放");
  await app.press("id:collapse");
  await app.press("id:home-desktop");
  expect(app.windowIds()).toContain("lyrics");
  expect(app.accessibility("id:home-desktop")?.selected).toBe(true);
  await app.press("id:home-desktop");
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.accessibility("id:home-desktop")?.selected).toBe(false);
  await app.press("id:home-mini");
  expect(app.windowIds()).toEqual(["mini"]);
  await app.press("id:expand");
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.audio()).toEqual([]);
  expect(app.requests()).toEqual([]);
  expect(app.openedUrls()).toEqual([]);
});

test("the bundled demo uses the muted headless player without a source plugin", async () => {
  const app = await open("../App.tsx", options());
  await app.press("id:hero-play");
  expect(app.audio().filter(call => call.command === "open").map(call => call.volume)).toEqual([0]);
  expect(app.audio().some(call => call.command === "resume")).toBe(true);
  absent(app, "source-options", "connect-source");
  await app.press("id:play");
  expect(app.audio().some(call => call.command === "pause")).toBe(true);
  await app.press("id:collapse");
  // Acknowledging play and pausing with no progress must not add history.
  absent(app, "recent-0");
  expect(app.accessibility("id:home-stage")?.label).toBe("双语播放页");
  await app.press("id:play");
  await app.endAudio(); // The headless backend delivers its first advancing sample here.
  expect(app.audio().filter(call => call.command === "open")).toHaveLength(1);
  absent(app, "home-stage", "home-desktop", "home-mini");
  expect(app.accessibility("id:recent-0")?.label).toContain(firstPlay.title);
  await app.press("id:all-recent");
  expect(app.accessibility("id:song-0")?.label).toContain(firstPlay.title);
  expect(app.requests()).toEqual([]);
  expect(app.openedUrls()).toEqual([]);
});

test("unselected installed plugins lead to source management and leave the local history in place", async () => {
  const state = stateForTest();
  state.library.history = [firstPlay];
  const app = await open("./CatalogOnly.tsx", options(state));
  expect(app.accessibility("id:install-source")?.label).toBe("管理来源");
  expect(app.accessibility("id:recent-0")?.label).toContain(firstPlay.title);
  absent(app, "search", "home-stage", "home-desktop", "home-mini");
  await app.press("id:install-source");
  expect(app.accessibility("id:choose-source-spring")).not.toBe(null);
  expect(app.accessibility("id:choose-source-autumn")).not.toBe(null);
  absent(app, "open-repository");
  expect(app.requests()).toEqual([]);
  expect(app.openedUrls()).toEqual([]);
  expect(app.audio()).toEqual([]);
});

test("retained source tracks can be managed or skipped without enabling the network", async () => {
  const state = stateForTest();
  const retained = { ...firstPlay, id: "sample:208", title: "保留的样本" };
  state.queue = replace(state.queue, [retained, firstPlay]);
  state.library.likes = [retained];
  state.library.playlists = [{ id: "sample", name: "示例歌单", tracks: [retained] }];
  const app = await open("../App.tsx", options(state));
  await app.press("id:play");
  expect(app.accessibility("id:connect-source")?.label).toBe("管理来源");
  expect(app.accessibility("id:skip-failed")?.label).toBe("下一首");
  expect(app.texts().join(" ")).not.toMatch(/示例曲库|开启联网|扫码登录/);
  absent(app, "retry-play");
  expect(app.audio()).toEqual([]);
  await app.press("id:connect-source");
  expect(app.accessibility("id:install-plugin")).not.toBe(null);
  await app.window("settings").pressClose();
  await app.press("id:list-sample");
  expect(app.accessibility("id:song-0")?.label).toContain(retained.title);
  await app.press("id:nav-likes");
  expect(app.accessibility("id:song-0")?.label).toContain(retained.title);
  await app.press("id:nav-home");
  await app.press("id:play");
  await app.press("id:skip-failed");
  expect(app.accessibility("id:open-stage")?.label).toContain(firstPlay.title);
  await app.endAudio();
  expect(app.requests()).toEqual([]);
  expect(app.openedUrls()).toEqual([]);
  await app.quitRequest();
  const saved = decodeState(app.storage()["toneply.v1"]);
  expect(saved.library.likes.map(t => t.id)).toEqual([retained.id]);
  expect(saved.library.playlists[0].tracks.map(t => t.id)).toEqual([retained.id]);
  expect(saved.library.history.map(t => t.id)).toEqual([firstPlay.id]);
});

test("the network switch, canceled removal and confirmed removal have distinct effects", async () => {
  const state = stateForTest();
  state.preferences.online = false;
  state.library.collections = [{ source: "sample", id: 5, kind: "playlist", title: "样本收藏", subtitle: "", count: 2 }];
  const app = await open("./Installed.tsx", { ...options(state), network: {
    [origin + "/charts"]: { body: [] },
    [origin + "/picks"]: { body: [] },
  } });
  expect(app.requests()).toEqual([]);
  expect(app.texts()).toContain("离线模式");
  await app.press("id:settings");
  expect(app.accessibility("id:online")?.checked).toBe("false");
  await app.press("id:online");
  expect(app.accessibility("id:online")?.checked).toBe("true");
  expect(app.accessibility("id:sample-guest")?.label).toBe("访客连接");
  expect(app.requests().length).toBe(2);
  await app.press("id:online");
  expect(app.accessibility("id:online")?.checked).toBe("false");
  absent(app, "sample-guest");
  app.onDialog(() => "取消");
  await app.press("id:uninstall-plugin");
  expect(app.dialogs()[0].buttons).toContain("卸载");
  expect(app.accessibility("id:uninstall-plugin")).not.toBe(null);
  app.onDialog(() => "卸载");
  await app.press("id:uninstall-plugin");
  expect(app.accessibility("id:install-plugin")).not.toBe(null);
  expect(app.accessibility("id:online")?.checked).toBe("false");
  absent(app, "sample-guest", "uninstall-plugin");
  await app.window("settings").pressClose();
  await app.clock!.fastForward(4000);
  localHome(app);
  expect(app.requests().length).toBe(2);
  expect(app.audio()).toEqual([]);
  expect(app.openedUrls()).toEqual([]);
  await app.quitRequest();
  expect(decodeState(app.storage()["toneply.v1"]).library.collections).toMatchObject(state.library.collections);
});

test("settings keeps browsing, activation, global network and removal independent", async () => {
  const state = stateForTest();
  state.preferences.online = false;
  const app = await open("./CatalogOnly.tsx", options(state));
  await app.press("id:install-source");
  const enabled = (key: string) => app.accessibility("id:enable-source-" + key)?.checked;
  expect(enabled("spring")).toBe("false");
  expect(enabled("autumn")).toBe("false");
  await app.press("id:choose-source-spring");
  await app.press("id:enable-source-autumn");
  expect(enabled("spring")).toBe("true");
  expect(enabled("autumn")).toBe("true");
  expect(app.accessibility("id:choose-source-autumn")?.label).toBe("浏览");
  await app.press("id:choose-source-autumn");
  expect(enabled("spring")).toBe("true");
  expect(app.accessibility("id:choose-source-spring")?.label).toBe("浏览");
  await app.press("id:enable-source-spring");
  expect(enabled("spring")).toBe("false");
  expect(app.accessibility("id:choose-source-spring")?.label).toBe("启用并浏览");
  app.onDialog(() => "卸载");
  await app.press("id:uninstall-plugin-spring");
  expect(enabled("spring")).toBe(undefined);
  expect(enabled("autumn")).toBe("true");
  expect(app.accessibility("id:online")?.checked).toBe("false");
  await app.press("id:manage-sources");
  expect(app.layout("id:sources-panel")).not.toBe(null);
  await app.press("id:source-close");
  expect(app.requests()).toEqual([]);
  expect(app.audio()).toEqual([]);
});
