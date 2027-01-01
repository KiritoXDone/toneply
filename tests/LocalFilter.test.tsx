import { expect, open, test, type App } from "nsh/test";
import { decodeState, encodeState, initialState } from "../src/library";

function library(withSource = false, fixture?: "large" | "metadata") {
  const state = initialState();
  state.preferences.source = "fixture";
  state.preferences.online = false;
  state.preferences.muted = true;
  state.preferences.volume = 0;
  const storage: Record<string, string> = {};
  if (withSource) storage["toneply.v1"] = encodeState(state);
  if (fixture) storage["local-fixture"] = fixture;
  return open("./LocalFilter.tsx", {
    platform: "macos", width: 1230, height: 860, clock: {}, reducedMotion: true, network: {},
    storage,
  });
}

function localOnly(app: App) {
  expect(app.accessibility("id:nav-local")?.selected).toBe(true);
  expect(app.value("id:search")).toBe(null);
  expect(app.storage()["unexpected-catalog-call"]).toBe(undefined);
  expect(app.requests()).toEqual([]);
  expect(app.openedUrls()).toEqual([]);
  expect(app.audio()).toEqual([]);
}

for (const shortcut of ["mod+k", "mod+f"]) {
  test(shortcut + " opens and focuses local filtering without a source", async () => {
    const app = await library();
    expect(app.value("id:local-filter")).toBe(null);
    await app.keyboard.press(shortcut);
    // Targeted app.type() would focus the input even if the shortcut failed.
    await app.keyboard.press("x");
    expect(app.value("id:local-filter")).toBe("x");
    localOnly(app);
  });
}

test("local filtering immediately intersects title, artist and album and clears without deleting files", async () => {
  const app = await library();
  await app.press("id:nav-local");
  await app.type("id:local-filter", "rIvER   夜航 AtLaS");
  expect(app.texts().some(text => text.includes("匹配 1 / 4 首"))).toBe(true);
  expect(app.accessibility("id:song-0")?.label).toContain("北岸 Atlas · River Duo");
  expect(app.accessibility("id:song-1")).toBe(null);
  expect(app.texts()).toContain("夜航");
  expect(app.texts()).not.toContain("晨光");
  await app.press("id:clear-local-filter");
  expect(app.value("id:local-filter")).toBe("");
  expect(app.accessibility("id:song-3")).not.toBe(null);

  await app.type("id:local-filter", "Drift 晨光");
  await app.submit("id:local-filter");
  expect(app.texts()).toContain("没有匹配的音乐");
  expect(app.texts()).toContain("清空筛选");
  expect(app.accessibility("id:song-0")).toBe(null);
  localOnly(app);
  await app.press("id:reset-local-filter");
  expect(app.value("id:local-filter")).toBe("");
  expect(app.accessibility("id:song-3")).not.toBe(null);
  // Quit with a live, unsubmitted query that cannot also be track metadata.
  await app.type("id:local-filter", "PrivateFilter783");
  await app.quitRequest();
  expect(app.quit()).toBe(true);
  const saved = app.storage();
  expect(decodeState(saved["toneply.v1"]).library.history).toEqual([]);
  expect(JSON.stringify(saved)).not.toMatch(/PrivateFilter783|local:[1-4]|北岸/i);
});

test("an installed offline source keeps its search input separate from the local filter", async () => {
  const app = await library(true);
  await app.type("id:search", "在线草稿");
  await app.press("id:nav-local");
  expect(app.value("id:local-filter")).toBe("");
  await app.type("id:local-filter", "dRiFt");
  await app.submit("id:local-filter");
  expect(app.accessibility("id:song-0")?.label).toContain("北岸 Drift");
  expect(app.accessibility("id:song-1")).toBe(null);
  localOnly(app);
  await app.press("id:nav-home");
  expect(app.value("id:local-filter")).toBe(null);
  expect(app.value("id:search")).toBe("");
  await app.type("id:search", "单独检索");
  await app.submit("id:search");
  expect(app.value("id:search")).toBe("单独检索");
  expect(app.texts()).toContain("测试曲库已关闭");
  expect(app.storage()["unexpected-catalog-call"]).toBe(undefined);
  expect(app.requests()).toEqual([]);
  expect(app.audio()).toEqual([]);
  await app.quitRequest();
  expect(JSON.stringify(app.storage())).not.toMatch(/drift/i);
});

async function largeLibrary(fixture: "large" | "metadata" = "large") {
  const app = await library(true, fixture);
  await app.press("id:nav-local");
  expect(app.accessibility("id:song-0")?.label).toContain("开场 Vista");
  return app;
}

// Drain successive slices, including any stale callback that might overwrite
// the final result. Fast hosts can finish before the progress hint appears.
async function matches(app: App, ...titles: string[]) {
  expect(app.texts()).not.toContain("没有匹配的音乐");
  await app.clock!.runFor(1200);
  expect(app.texts().some(text => text.includes("匹配 " + titles.length + " / 12004 首"))).toBe(true);
  titles.forEach((title, i) => expect(app.accessibility("id:song-" + i)?.label).toContain(title));
  expect(app.accessibility("id:song-" + titles.length)).toBe(null);
  expect(app.texts()).not.toContain("没有匹配的音乐");
  localOnly(app);
}

test("rapid local edits keep only the last query and reach the final row", async () => {
  const app = await largeLibrary();
  await app.type("id:local-filter", "v");
  await app.keyboard.press("i");
  await app.keyboard.press("d");
  expect(app.value("id:local-filter")).toBe("vid");
  await app.submit("id:local-filter");
  await matches(app, "尾声 Video");
});

test("clearing a changed large-library query immediately restores the full list and keeps it", async () => {
  const app = await largeLibrary();
  await app.type("id:local-filter", "vi");
  await matches(app, "开场 Vista", "中场 Viola", "尾声 Video");
  await app.keyboard.press("d");
  expect(app.value("id:local-filter")).toBe("vid");
  await app.press("id:clear-local-filter");
  const cleared = () => {
    expect(app.value("id:local-filter")).toBe("");
    expect(app.texts().some(text => text.includes("匹配 "))).toBe(false);
    expect(app.accessibility("id:song-1")?.label).toContain("合成曲目 2");
    localOnly(app);
  };
  cleared();
  await app.clock!.runFor(1200);
  cleared();
});

test("leaving the local page interrupts filtering and returning uses the current draft", async () => {
  const app = await largeLibrary();
  await app.type("id:local-filter", "vid");
  await app.press("id:nav-home");
  await app.clock!.runFor(1200);
  expect(app.value("id:local-filter")).toBe(null);
  expect(app.value("id:search")).toBe("");
  expect(app.texts().some(text => text.includes("匹配 "))).toBe(false);
  await app.press("id:nav-local");
  expect(app.value("id:local-filter")).toBe("vid");
  await matches(app, "尾声 Video");
  await app.quitRequest();
  const saved = decodeState(app.storage()["toneply.v1"]);
  expect(saved.library.history).toEqual([]);
  expect(saved.queue.entries.map(row => row.track.id)).toEqual(initialState().queue.entries.map(row => row.track.id));
  expect(app.storage()["toneply.v1"]).not.toMatch(/"vid"|local:12004|尾声 Video/);
});

test("metadata replacing a hit during filtering invalidates the old result without a new query", async () => {
  const app = await largeLibrary("metadata");
  await app.type("id:local-filter", "vi");
  await matches(app, "中场 Viola", "尾声 Video");
  expect(app.value("id:local-filter")).toBe("vi");
  await app.press("id:clear-local-filter");
  expect(app.accessibility("id:song-0")?.label).toContain("开场 Prelude");
  await app.type("id:local-filter", "prelude");
  await matches(app, "开场 Prelude");
});
