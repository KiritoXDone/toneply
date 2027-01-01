import { expect, open, test, type App } from "nsh/test";
import { decodeState, encodeState, initialState } from "../src/library";
import { firstPlay, type Track } from "../src/media";
import { replace } from "../src/queue";

const spring: Track = { id: "spring:1", title: "春日曲库样本1", artist: "测试作者", album: "测试专辑", duration: 120 };
const autumn = { ...spring, id: "autumn:1", title: "秋日曲库样本1" };
const songURL = "https://spring.invalid/song/1";
const listURL = "https://spring.invalid/playlist/7";

function desktop(state = initialState(), enabled = ["spring"]) {
  Object.assign(state.preferences, { source: "spring", online: true, muted: true, volume: 0 });
  state.preferences.sources = { enabled, isolated: [], access: {} };
  return open("./CatalogOnly.tsx", {
    platform: "macos", clock: {}, reducedMotion: true, network: {},
    storage: { "toneply.v1": encodeState(state) },
  });
}

function absent(app: App, ...ids: string[]) {
  for (const id of ids) expect(app.accessibility("id:" + id)).toBe(null);
}

test("browsing, organizing and explicitly opening songs leave muted local playback alone", async () => {
  const state = initialState();
  state.library.playlists = [{ id: "sample", name: "测试列表", tracks: [] }];
  const app = await desktop(state);
  await app.press("id:hero-play");
  await app.press("id:collapse");
  const playing = app.audio();
  expect(playing.filter(call => call.command === "open").map(call => call.volume)).toEqual([0]);
  expect(playing.some(call => call.command === "resume")).toBe(true);
  await app.type("id:search", "样本");
  await app.submit("id:search");
  expect(app.texts()).toContain("仅浏览公开曲库 · 播放请前往 春日曲库");
  absent(app, "play-all", "enqueue-all", "open-track-1");
  await app.hover("id:song-0");
  expect(app.accessibility("id:song-0")?.role).toBe("text");
  expect(app.accessibility("id:song-0")?.label).not.toMatch(/播放/);
  await app.press("id:song-0");
  await app.press("id:song-1");
  await app.press("id:like-0");
  await app.press("id:row-more-0");
  const options = app.menu()!.map(item => item.label);
  expect(options).not.toContain("下一首播放");
  expect(options).not.toContain("加入播放队列");
  await app.chooseMenuItem("添加到歌单 > 测试列表");
  expect(app.openedUrls()).toEqual([]);
  await app.press("id:open-track-0");
  expect(app.openedUrls()).toEqual([songURL]);
  expect(app.audio()).toEqual(playing);
  expect(app.requests()).toEqual([]);
  // NSH headless emits no periodic samples. The final advancing tick
  // confirms the original player was still playing throughout this visit.
  await app.endAudio();
  await app.quitRequest();
  const saved = decodeState(app.storage()["toneply.v1"]);
  expect(saved.library.playlists[0].tracks).toEqual([spring]);
  expect(saved.library.likes).toEqual([spring]);
  expect(saved.library.history).toEqual([firstPlay]);
  expect(saved.queue.entries.map(row => row.track)).toEqual([firstPlay]);
});

test("home and collection links belong to the active source and only open on explicit press", async () => {
  const app = await desktop(initialState(), ["spring", "autumn"]);
  await app.press("id:hero-page-1");
  await app.hover("id:chart-0");
  absent(app, "hero-play", "chart-play-0", "open-new-1");
  expect(app.accessibility("id:open-chart-0")?.label).toBe("打开 ↗");
  expect(app.accessibility("id:open-new-0")?.label).toBe("打开 ↗");
  await app.press("id:new-0");
  await app.hover("id:card-0");
  absent(app, "card-play-0");
  expect(app.accessibility("id:open-card-0")?.label).toBe("打开 ↗");
  expect(app.openedUrls()).toEqual([]);
  await app.press("id:open-hero");
  expect(app.openedUrls()).toEqual([listURL]);
  await app.press("id:card-0");
  expect(app.texts()).toContain("仅浏览公开曲库 · 播放请前往 春日曲库");
  absent(app, "play-all", "enqueue-all");
  await app.press("id:save-collection");
  expect(app.openedUrls()).toEqual([listURL]);
  await app.press("id:open-collection");
  expect(app.openedUrls()).toEqual([listURL, listURL]);
  await app.press("id:source-menu");
  await app.chooseMenuItem("秋日曲库");
  await app.press("id:chart-0");
  expect(app.texts()).toContain("仅浏览公开曲库 · 播放请前往 秋日曲库");
  expect(app.texts()).toContain("秋日曲库样本1");
  absent(app, "play-all", "enqueue-all", "open-track-0", "open-collection");
  await app.press("id:song-0");
  expect(app.openedUrls()).toEqual([listURL, listURL]);
  expect(app.audio()).toEqual([]);
  expect(app.requests()).toEqual([]);
});

test("a disabled catalog offers management in recent items and stays out of the discovery picker", async () => {
  const state = initialState();
  state.library.history = [firstPlay, spring, autumn];
  const app = await desktop(state);
  expect(app.accessibility("id:manage-recent-2")?.label).toBe("管理来源");
  absent(app, "open-recent-2");
  await app.press("id:source-menu");
  const choices = app.menu()!.map(item => item.label);
  expect(choices).toContain("春日曲库");
  expect(choices).not.toContain("秋日曲库");
  expect(app.requests()).toEqual([]);
});

test("switching discovery preserves recent items' own source actions and local playback", async () => {
  const state = initialState();
  state.library.history = [firstPlay, spring, autumn];
  const app = await desktop(state, ["spring", "autumn"]);
  await app.press("id:recent-0");
  const playing = app.audio();
  expect(playing.some(call => call.command === "resume")).toBe(true);
  await app.press("id:recent-1");
  await app.press("id:recent-2");
  expect(app.accessibility("id:open-recent-1")?.label).toBe("打开 ↗");
  absent(app, "manage-recent-1", "open-recent-2", "manage-recent-2");
  await app.press("id:source-menu");
  await app.chooseMenuItem("秋日曲库");
  expect(app.accessibility("id:source-menu")?.label).toBe("浏览 · 秋日曲库");
  expect(app.accessibility("id:open-recent-1")?.label).toBe("打开 ↗");
  absent(app, "manage-recent-1", "open-recent-2", "manage-recent-2");
  expect(app.openedUrls()).toEqual([]);
  await app.press("id:open-recent-1");
  expect(app.openedUrls()).toEqual([songURL]);
  expect(app.audio()).toEqual(playing);
  expect(app.requests()).toEqual([]);
  await app.quitRequest();
  const saved = decodeState(app.storage()["toneply.v1"]);
  expect(saved.queue.entries.map(row => row.track)).toEqual([firstPlay]);
  expect(saved.preferences.source).toBe("autumn");
  expect(saved.preferences.sources?.enabled).toEqual(["spring", "autumn"]);
});

test("mixed lists retain source identity and duplicate positions while new queues skip catalog rows", async () => {
  const state = initialState();
  const tracks = [spring, firstPlay, autumn, firstPlay];
  state.library.playlists = [{ id: "mix", name: "混合", tracks }];
  const app = await desktop(state);
  await app.press("id:list-mix");
  expect(app.accessibility("id:manage-track-2")?.label).toBe("管理来源");
  absent(app, "open-track-2");
  await app.press("id:manage-track-2");
  expect(app.windowIds()).toContain("settings");
  await app.window("settings").pressClose();
  await app.press("id:song-3");
  await app.press("id:enqueue-all");
  expect(app.openedUrls()).toEqual([]);
  expect(app.requests()).toEqual([]);
  await app.quitRequest();
  const saved = decodeState(app.storage()["toneply.v1"]);
  expect(saved.library.playlists[0].tracks).toEqual(tracks);
  expect(saved.queue.entries.map(row => row.track)).toEqual([firstPlay, firstPlay, firstPlay, firstPlay]);
  expect(saved.queue.current).toBe(saved.queue.entries[1].key);
});

test("catalog rows in a restored queue never select or interrupt the current track", async () => {
  const state = initialState();
  const tracks = [firstPlay, spring, autumn, { ...spring, id: "spring:2" }];
  state.queue = replace(state.queue, tracks);
  const app = await desktop(state);
  await app.press("id:play");
  const playing = app.audio();
  expect(playing.some(call => call.command === "resume")).toBe(true);
  await app.press("id:queue");
  await app.hover("id:entry-1");
  expect(app.accessibility("id:entry-1")?.role).toBe("text");
  expect(app.accessibility("id:raise-1")?.label).toBe("上移");
  expect(app.accessibility("id:manage-entry-2")?.label).toBe("管理来源");
  absent(app, "open-entry-2", "open-entry-3");
  for (const i of [1, 2, 3]) await app.press("id:entry-" + i);
  expect(app.openedUrls()).toEqual([]);
  await app.press("id:open-entry-1");
  expect(app.openedUrls()).toEqual([songURL]);
  expect(app.audio()).toEqual(playing);
  expect(app.requests()).toEqual([]);
  await app.quitRequest();
  const saved = decodeState(app.storage()["toneply.v1"]);
  expect(saved.queue.entries.map(row => row.track)).toEqual(tracks);
  expect(saved.queue.current).toBe(saved.queue.entries[0].key);
});

test("an old queue stops on catalog entries and offers an explicit link or a skip without a login", async () => {
  const state = initialState();
  state.queue = replace(state.queue, [firstPlay, spring, firstPlay]);
  const app = await desktop(state);
  await app.press("id:play");
  await app.endAudio();
  expect(app.accessibility("id:play")?.label).toBe("查看歌曲来源说明");
  absent(app, "connect-source", "retry-play");
  expect(app.texts().join(" ")).not.toMatch(/扫码|登录|重试/);
  await app.press("id:hide-notice");
  absent(app, "open-failed-track");
  await app.press("id:play");
  expect(app.openedUrls()).toEqual([]);
  await app.press("id:open-failed-track");
  expect(app.openedUrls()).toEqual([songURL]);
  expect(app.audio().filter(call => call.command === "open")).toHaveLength(1);
  await app.press("id:skip-failed");
  expect(app.audio().filter(call => call.command === "open").map(call => call.volume)).toEqual([0, 0]);
  expect(app.requests()).toEqual([]);
  await app.quitRequest();
  const saved = decodeState(app.storage()["toneply.v1"]);
  expect(saved.queue.entries.map(row => row.track)).toEqual([firstPlay, spring, firstPlay]);
  expect(saved.queue.current).toBe(saved.queue.entries[2].key);
  expect(saved.library.history).toEqual([firstPlay]);
});
