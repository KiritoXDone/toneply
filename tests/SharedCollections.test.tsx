import { expect, open, test, type App } from "nsh/test";
import { decodeState, encodeState, initialState } from "../src/library";
import { list, fixtureBase as origin, track } from "./sampleCatalog";

// Reuse a numeric ID across all three kinds. A favorite belongs to a specific
// collection, even when another kind has the same ID.
const playlist = { ...list(42, "playlist", "晚霞歌单"), count: 37, subtitle: "测试作者" };
const album = { ...list(42, "album", "林间专辑"), count: 9, subtitle: "测试制作人" };
const artist = { ...list(42, "artist", "纸鸢歌手"), count: 18 };
const playlistSong = track(201, "歌单样本曲");
const shortLink = origin + "/short/samples";
const delayedLink = origin + "/short/slow";
const playlistURL = origin + "/playlist/42";
const albumShare = origin + "/album/42";
const artistShare = origin + "/artist/42";

function desktop(storage: Record<string, string> = { "toneply.v1": encodeState(initialState()) }) {
  return open("./Installed.tsx", {
    platform: "macos", reducedMotion: true, clock: {}, storage,
    network: {
      [origin + "/charts"]: { body: [] },
      [origin + "/picks"]: { body: [] },
      [shortLink]: { body: { kind: "playlist", id: 42 } },
      [delayedLink]: { delay: 400, body: { kind: "album", id: 42 } },
      [playlistURL]: { delay: 600, body: { collection: playlist, tracks: [playlistSong] } },
      [albumShare]: { delay: 200, body: { collection: album, tracks: [track(202, "专辑样本曲")] } },
      [artistShare]: { delay: 200, body: { collection: artist, tracks: [track(203, "歌手样本曲")] } },
      [origin + "/song/204"]: { body: track(204, "单曲样本") },
      [origin + "/album/99"]: { status: 403 },
    },
  });
}

async function submit(app: App, value: string) {
  await app.type("id:search", value);
  await app.submit("id:search");
}

async function quit(app: App) {
  expect(app.audio()).toEqual([]);
  expect(app.openedUrls()).toEqual([]);
  await app.quitRequest();
  return app.storage();
}

test("a short link resolves once and saves the real playlist title, author and total", async () => {
  const app = await desktop();
  const before = app.requests().length;
  await submit(app, "分享 " + shortLink + "?note=987654 (示例分享)");
  expect(app.texts()).toContain("正在读取示例曲库…");
  expect(app.accessibility("id:save-collection")).toBe(null);
  await app.clock!.fastForward(650);
  expect(app.texts()).toContain(playlist.title);
  expect(app.texts()).toContain(playlistSong.title);
  expect(app.texts().some(t => t.includes("测试作者") && t.includes("可见 1 / 37 首"))).toBe(true);
  await app.press("id:save-collection");
  expect(app.texts()).toContain("已收藏");
  await app.press("id:nav-saved");
  expect(app.texts()).toContain(playlist.title);
  await app.press("id:back");
  expect(app.texts()).toContain(playlist.title);
  expect(app.texts()).toContain("已收藏");
  expect(app.requests().slice(before).map(r => [r.method, r.url])).toEqual([["GET", shortLink], ["GET", playlistURL]]);
  const storage = await quit(app);
  expect(storage["toneply.v1"]).not.toContain("987654");
  expect(decodeState(storage["toneply.v1"]).library.collections)
    .toMatchObject([{ source: "sample", id: 42, kind: "playlist", title: playlist.title, subtitle: "测试作者", count: 37 }]);
});

test("shared album and artist with the same ID persist independently and can be removed after relaunch", async () => {
  const app = await desktop();
  for (const [link, title, song] of [[albumShare, album.title, "专辑样本曲"], [artistShare, artist.title, "歌手样本曲"]]) {
    await submit(app, link);
    expect(app.accessibility("id:save-collection")).toBe(null);
    await app.clock!.fastForward(250);
    expect(app.texts()).toContain(title);
    expect(app.texts()).toContain(song);
    expect(app.texts()).toContain("收藏");
    await app.press("id:save-collection");
    expect(app.texts()).toContain("已收藏");
  }
  const storage = await quit(app);
  expect(decodeState(storage["toneply.v1"]).library.collections).toMatchObject([
    { kind: "artist", id: 42, title: artist.title, count: 18 },
    { kind: "album", id: 42, title: album.title, subtitle: "测试制作人", count: 9 },
  ]);

  const restored = await desktop(storage);
  await restored.press("id:nav-saved");
  expect(restored.accessibility("id:card-0")?.label).toBe(artist.title);
  expect(restored.accessibility("id:card-1")?.label).toBe(album.title);
  await restored.press("id:card-0");
  await restored.clock!.fastForward(250);
  expect(restored.texts()).toContain("歌手样本曲");
  expect(restored.texts()).toContain("已收藏");
  await restored.press("id:save-collection");
  expect(restored.texts()).toContain("收藏");
  await restored.press("id:back");
  expect(restored.texts()).not.toContain(artist.title);
  expect(restored.accessibility("id:card-0")?.label).toBe(album.title);
  const updated = await quit(restored);
  expect(decodeState(updated["toneply.v1"]).library.collections)
    .toMatchObject([{ kind: "album", id: 42, title: album.title }]);
});

test("a slow playlist cannot replace a newer album or change which collection gets saved", async () => {
  const app = await desktop();
  await submit(app, playlistURL);
  expect(app.requests().some(r => r.url === playlistURL)).toBe(true);
  expect(app.texts()).toContain("正在读取示例曲库…");
  await submit(app, albumShare);
  await app.clock!.fastForward(250);
  expect(app.texts()).toContain(album.title);
  await app.clock!.fastForward(800);
  expect(app.texts()).toContain(album.title);
  expect(app.texts()).toContain("专辑样本曲");
  expect(app.texts()).not.toContain(playlist.title);
  expect(app.texts()).not.toContain(playlistSong.title);
  await app.press("id:save-collection");
  const storage = await quit(app);
  expect(decodeState(storage["toneply.v1"]).library.collections)
    .toMatchObject([{ kind: "album", id: 42, title: album.title }]);
});

test("restricted and foreign shares cannot save placeholders and a following song share can be liked", async () => {
  const app = await desktop();
  const before = app.requests().length;
  await submit(app, "https://foreign.invalid/song/204");
  expect(app.texts().some(t => t.includes("分享链接"))).toBe(true);
  expect(app.requests().length).toBe(before);
  await app.clear("id:search");
  await submit(app, origin + "/album/99");
  expect(app.texts().some(t => t.includes("暂时无法公开查看"))).toBe(true);
  expect(app.accessibility("id:save-collection")).toBe(null);
  await submit(app, origin + "/song/204");
  expect(app.texts()).toContain("单曲样本");
  expect(app.texts()).not.toContain("暂时无法显示");
  expect(app.accessibility("id:save-collection")).toBe(null);
  await app.press("id:like-0");
  const storage = await quit(app);
  const library = decodeState(storage["toneply.v1"]).library;
  expect(library.collections).toEqual([]);
  expect(library.likes.map(t => t.id)).toEqual(["sample:204"]);
  expect(library.history).toEqual([]);
});

test("an offline short link waits for opt-in and a late resolution cannot take over saved items", async () => {
  const state = initialState();
  state.preferences.online = false;
  const app = await desktop({ "toneply.v1": encodeState(state) });
  await submit(app, delayedLink);
  expect(app.texts()).toContain("示例曲库已关闭");
  expect(app.requests()).toEqual([]);
  await app.press("id:resume-results");
  expect(app.requests().map(r => r.url)).toEqual([delayedLink]);
  await app.press("id:nav-saved");
  await app.clock!.fastForward(800);
  expect(app.texts()).toContain("还没有收藏");
  expect(app.requests().map(r => r.url)).toEqual([delayedLink]);
  await app.press("id:back");
  await app.clock!.fastForward(450);
  await app.clock!.fastForward(250);
  expect(app.texts()).toContain(album.title);
  expect(app.texts()).toContain("专辑样本曲");
  expect(app.requests().map(r => r.url)).toEqual([delayedLink, delayedLink, albumShare]);
  await quit(app);
});
