import { expect, open, test, type App } from "nsh/test";
import { decodeState, encodeState, initialState } from "../src/library";
import { list, fixtureBase as origin, track } from "./sampleCatalog";

const pendingURL = origin + "/playlist/42";
const recommended = { ...list(42, "playlist", "晚霞歌单"), count: 2 };
const slowTracks = [track(201, "晚霞样本甲"), track(202, "晚霞样本乙")];
const selected = track(204, "新歌样本");

// Keep the two choices on the same page. Navigation already cancels requests.
async function requestPlaylist() {
  const state = initialState();
  state.preferences.muted = true;
  const app = await open("./Installed.tsx", {
    platform: "macos", reducedMotion: true, clock: {}, storage: { "toneply.v1": encodeState(state) },
    network: {
      [origin + "/charts"]: { body: [list(7, "playlist", "样本榜")] },
      [origin + "/playlist/7"]: { body: { tracks: [selected] } },
      [origin + "/picks"]: { body: [recommended] },
      [pendingURL]: { delay: 900, body: { tracks: slowTracks } },
    },
  });
  await app.press("id:hero-page-1");
  expect(app.accessibility("id:hero-art")?.label).toBe(recommended.title);
  await app.press("id:hero-play");
  expect(app.requests().filter(r => r.url === pendingURL).length).toBe(1);
  expect(app.windowIds()).toEqual(["main"]);
  return app;
}

async function savedQueue(app: App) {
  expect(app.audio()).toEqual([]);
  expect(app.openedUrls()).toEqual([]);
  await app.quitRequest();
  return decodeState(app.storage()["toneply.v1"]).queue.entries.map(row => row.track.id);
}

test("discovery starts a delayed playlist when the user has not changed their selection", async () => {
  const app = await requestPlaylist();
  await app.clock!.fastForward(1000);
  expect(app.accessibility("id:open-stage")?.label).toBe("展开播放页 " + slowTracks[0].title);
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.texts()).toContain("连接示例曲库");
  const requests = app.requests().length;
  await app.press("id:connect-source");
  expect(app.windowIds().sort()).toEqual(["main", "settings"]);
  expect(app.accessibility("id:sample-guest")?.label).toBe("访客连接");
  expect(app.requests().length).toBe(requests);
  await app.press("id:sample-guest");
  expect(app.accessibility("id:sample-guest")?.label).toBe("退出访客");
  await app.press("id:online");
  expect(app.accessibility("id:sample-guest")).toBe(null);
  expect(await savedQueue(app)).toEqual(["sample:201", "sample:202"]);
});

test("a song picked on discovery supersedes a playlist still loading on the same page", async () => {
  const app = await requestPlaylist();
  await app.press("id:new-0");
  expect(app.accessibility("id:open-stage")?.label).toBe("展开播放页 " + selected.title);
  await app.clock!.fastForward(1000);
  expect(app.accessibility("id:open-stage")?.label).toBe("展开播放页 " + selected.title);
  expect(await savedQueue(app)).toEqual(["sample:204"]);
});

test("clearing the queue on discovery prevents a late playlist from restarting playback", async () => {
  const app = await requestPlaylist();
  await app.press("id:queue");
  await app.press("id:queue-more");
  app.onDialog(() => "清空");
  await app.chooseMenuItem("清空播放队列");
  expect(app.texts()).toContain("队列为空");
  await app.press("id:close-queue");
  await app.clock!.fastForward(1000);
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.texts()).toContain("还没有选择歌曲");
  expect(await savedQueue(app)).toEqual([]);
});
