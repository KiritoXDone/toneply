import { expect, open, test, type App } from "nsh/test";
import { encodeState, initialState } from "../src/library";

function desktop(platform: "macos" | "windows" = "macos", expanded = false, enabled = ["alpha", "beta"]) {
  const state = initialState();
  state.preferences.source = enabled[0];
  state.preferences.sources = { enabled, isolated: [], access: {} };
  return open("./AggregateSearch.tsx", {
    platform, clock: {}, network: {}, reducedMotion: true,
    width: expanded ? 1230 : platform === "macos" ? 920 : 760,
    height: expanded ? 900 : platform === "macos" ? 620 : 540,
    storage: { "toneply.v1": encodeState(state) },
  });
}

async function search(app: App, query: string) {
  await app.type("id:search", query);
  await app.submit("id:search");
}

for (const platform of ["macos", "windows"] as const) {
  test(platform + " suggestion keyboard selection, Escape and pointer input work at the minimum window size", async () => {
    const app = await desktop(platform);
    await app.type("id:search", "撤销");
    await app.keyboard.press("escape");
    await app.clock!.fastForward(240);
    expect(app.storage()["suggest-alpha"]).toBe(undefined);
    await app.press("id:clear-search");
    await app.type("id:search", "春");
    await app.clock!.fastForward(239);
    expect(app.storage()["suggest-alpha"]).toBe(undefined);
    await app.clock!.fastForward(1);
    expect(app.storage()["suggest-alpha"]).toBe("春");
    expect(app.storage()["suggest-beta"]).toBe("春");
    expect(app.accessibility("id:suggestion-0")?.label).toBe("春风");
    expect(app.texts()).not.toContain("第四条");
    expect(app.layout("id:search-suggestions")!.y > app.layout("id:search")!.y).toBe(true);
    await app.keyboard.press("up");
    expect(app.accessibility("id:suggestion-3")?.selected).toBe(true);
    await app.keyboard.press("down");
    expect(app.accessibility("id:suggestion-0")?.selected).toBe(true);
    await app.keyboard.press("escape");
    expect(app.layout("id:search-suggestions")).toBe(null);
    expect(app.value("id:search")).toBe("春");
    expect(app.storage()["query-alpha"]).toBe(undefined);
    await app.type("id:search", "夏");
    await app.clock!.fastForward(240);
    await app.keyboard.press("down");
    await app.keyboard.press("enter");
    expect(app.value("id:search")).toBe("春夏风");
    expect(app.storage()["query-alpha"]).toBe("春夏风/0");
    expect(app.layout("id:search-suggestions")).toBe(null);
    await app.press("id:clear-search");
    await app.type("id:search", "秋");
    await app.clock!.fastForward(240);
    await app.press("id:suggestion-1");
    expect(app.value("id:search")).toBe("秋甲曲库");
    expect(app.storage()["query-beta"]).toBe("秋甲曲库/0");
    expect(app.requests()).toEqual([]);
    expect(app.audio()).toEqual([]);
  });
}

test("source filters and retries retain other results and direct external actions to the owner", async () => {
  const app = await desktop();
  await search(app, "重试");
  expect(app.texts().join(" ")).not.toContain("private failure");
  expect(app.accessibility("id:song-0")?.label).toContain("甲曲库");
  expect(app.accessibility("id:song-1")).toBe(null);
  await app.press("id:retry-source-beta");
  expect(app.accessibility("id:song-1")?.label).toContain("乙曲库");
  expect(app.accessibility("id:open-track-0")).toBe(null);
  await app.press("id:open-track-1");
  expect(app.openedUrls()).toEqual(["https://beta.invalid/song/7"]);
  await app.press("id:more-source-alpha");
  expect(app.storage()["query-alpha"]).toBe("重试/20");
  expect(app.storage()["query-beta"]).toBe("重试/0");
  expect(app.accessibility("id:song-2")?.label).toContain("甲曲库");
  await app.press("id:search-source-alpha");
  expect(app.accessibility("id:song-1")?.label).toContain("甲曲库");
  expect(app.accessibility("id:tab-album")).toBe(null);
  await app.press("id:search-all-sources");
  await app.press("id:tab-album");
  expect(app.accessibility("id:card-0")?.label).toContain("乙曲库");
  await app.press("id:card-0");
  expect(app.texts()).toContain("林间");
  expect(app.accessibility("id:song-0")?.label).toContain("乙曲库");
  await app.press("id:open-collection");
  expect(app.openedUrls()).toEqual(["https://beta.invalid/song/7", "https://beta.invalid/album/7"]);
  expect(app.requests()).toEqual([]);
  expect(app.audio()).toEqual([]);
});

test("opening the local filter cancels remote suggestions and never forwards subsequent input", async () => {
  const app = await desktop();
  await app.type("id:search", "草稿");
  await app.press("id:nav-local");
  await app.type("id:local-filter", "private local title");
  await app.submit("id:local-filter");
  await app.clock!.fastForward(1_000);
  expect(app.value("id:local-filter")).toBe("private local title");
  expect(app.storage()["suggest-alpha"]).toBe(undefined);
  expect(app.storage()["suggest-beta"]).toBe(undefined);
  expect(app.storage()["query-alpha"]).toBe(undefined);
  expect(app.storage()["query-beta"]).toBe(undefined);
  expect(app.requests()).toEqual([]);
});

test("manual continuation remains available on a fully filtered page", async () => {
  const app = await desktop();
  await search(app, "空页");
  await app.clock!.fastForward(2_000);
  expect(app.storage()["query-alpha"]).toBe("空页/0");
  expect(app.accessibility("id:song-0")).toBe(null);
  await app.press("id:more-results");
  expect(app.storage()["query-alpha"]).toBe("空页/42");
  expect(app.storage()["query-beta"]).toBe("空页/42");
  expect(app.accessibility("id:song-0")?.label).toContain("甲曲库");
});

test("only implemented discovery links appear, with extra sections in the source menu", async () => {
  const app = await desktop("macos", true);
  expect(app.accessibility("id:nav-sources")?.label).toBe("来源");
  expect(app.accessibility("id:nav-source-page2")?.label).toBe("晚安");
  expect(app.accessibility("id:nav-source-page3")).toBe(null);
  expect(app.accessibility("id:nav-charts")).toBe(null);
  expect(app.accessibility("id:nav-featured")).toBe(null);
  expect(app.accessibility("id:home-nav-source-page0")?.label).toBe("早晨");
  expect(app.accessibility("id:home-nav-source-page3")).toBe(null);
  expect(app.texts().join(" ")).not.toMatch(/为你推荐|没有可用的推荐|官方榜单|精选歌单/);
  await search(app, "浏览");
  await app.press("id:source-menu");
  expect(app.menu()!.map(item => item.label)).toContain("深夜");
  await app.chooseMenuItem("乙曲库");
  expect(app.accessibility("id:source-menu")?.label).toBe("浏览 · 乙曲库");
  expect(app.value("id:search")).toBe("浏览");
  expect(app.accessibility("id:song-0")?.label).toContain("甲曲库");
  expect(app.accessibility("id:song-1")?.label).toContain("乙曲库");
});

test("the compact Windows rail keeps source pages and enabled discovery choices in one menu", async () => {
  const app = await desktop("windows");
  const button = app.layout("id:source-menu")!, settings = app.layout("id:settings")!;
  expect(button.y + button.height <= settings.y).toBe(true);
  expect(settings.y + settings.height <= app.layout("id:footer")!.y).toBe(true);
  await app.press("id:source-menu");
  const labels = app.menu()!.map(item => item.label);
  expect(labels).toContain("来源…");
  expect(labels).toContain("晚安");
  expect(labels).toContain("深夜");
  expect(labels).not.toContain("官方榜单");
  expect(labels).not.toContain("丙曲库");
  await app.chooseMenuItem("乙曲库");
  expect(app.accessibility("id:source-menu")?.label).toBe("切换音乐来源，浏览 · 乙曲库");
  expect(app.accessibility("id:home-nav-source-page0")).toBe(null);
  await app.press("id:pane-toggle");
  expect(app.menu()!.map(item => item.label)).toContain("来源");
  expect(app.requests()).toEqual([]);
});

test("a native search picker scales beyond three sources and limits subsequent input to the chosen source", async () => {
  const app = await desktop("windows", false, ["alpha", "beta", "gamma", "delta"]);
  await search(app, "首次");
  await app.press("id:search-source-menu");
  await app.chooseMenuItem("丙曲库 · 1");
  expect(app.accessibility("id:song-0")?.label).toContain("丙曲库");
  expect(app.accessibility("id:song-1")).toBe(null);
  await app.press("id:clear-search");
  await app.type("id:search", "聚焦");
  await app.clock!.fastForward(240);
  expect(app.storage()["suggest-gamma"]).toBe("聚焦");
  expect(app.storage()["suggest-alpha"]).toBe(undefined);
  await app.submit("id:search");
  expect(app.storage()["query-gamma"]).toBe("聚焦/0");
  expect(app.storage()["query-beta"]).toBe("首次/0");
  expect(app.requests()).toEqual([]);
});

test("lyrics-only sources retain local shortcuts without fake discovery or search", async () => {
  const app = await desktop("macos", false, ["poetry"]);
  expect(app.accessibility("id:home-import")?.label).toBe("打开本机音乐");
  expect(app.accessibility("id:home-stage")?.label).toBe("双语播放页");
  expect(app.accessibility("id:search")).toBe(null);
  expect(app.accessibility("id:load-home")).toBe(null);
  expect(app.texts().join(" ")).not.toMatch(/为你推荐|没有可用的推荐|官方榜单|精选歌单/);
  expect(app.requests()).toEqual([]);
});

test("a discovery source can supply just charts or just recommendations", async () => {
  const app = await desktop("macos", true, ["ranks", "picks"]);
  expect(app.accessibility("id:chart-0")?.label).toBe("独立栏目样本");
  expect(app.accessibility("id:chart-0")?.role).toBe("text");
  expect(app.accessibility("id:nav-charts")?.label).toBe("官方榜单");
  expect(app.accessibility("id:nav-featured")).toBe(null);
  expect(app.accessibility("id:all-picks")).toBe(null);
  expect(app.texts().join(" ")).not.toMatch(/为你推荐|精选歌单|重试/);
  await app.press("id:source-menu");
  await app.chooseMenuItem("推荐工具");
  expect(app.accessibility("id:card-0")?.label).toBe("独立栏目样本");
  expect(app.accessibility("id:card-0")?.role).toBe("text");
  await app.press("id:hero-page-1");
  expect(app.accessibility("id:hero-play")).toBe(null);
  expect(app.accessibility("id:hero-add")).toBe(null);
  expect(app.accessibility("id:nav-charts")).toBe(null);
  expect(app.accessibility("id:nav-featured")?.label).toBe("精选歌单");
  expect(app.accessibility("id:see-charts")).toBe(null);
  expect(app.texts().join(" ")).not.toMatch(/官方榜单|重试/);
  expect(app.requests()).toEqual([]);
});
