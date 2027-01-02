import { expect, open, test } from "nsh/test";
import { encodeState, initialState } from "../src/library";
import { pageWindow } from "../src/ui/sourceKit";

test("mixed discovery sections paginate independently and retain absolute track offsets", () => {
  const tracks = Array.from({ length: 26 }, (_, i) => "track-" + i);
  const lists = Array.from({ length: 24 }, (_, i) => "list-" + i);
  const page = pageWindow(() => tracks.length + lists.length);
  const other = pageWindow(() => tracks.length);
  const visible = () => [...page.rows(tracks), ...page.rows(lists, tracks.length)];
  expect(page.total()).toBe(3);
  expect(visible()).toEqual(tracks.slice(0, 24));
  page.next();
  expect(page.offset()).toBe(24);
  expect(visible()).toEqual([...tracks.slice(24), ...lists.slice(0, 22)]);
  expect(other.offset()).toBe(0);
  page.next();
  expect(visible()).toEqual(lists.slice(22));
  page.previous();
  expect(visible()[0]).toBe("track-24");
});

test("a page clamps to the remaining rows after removal and never skips empty or exact boundaries", () => {
  const rows = Array.from({ length: 25 }, (_, i) => i);
  const page = pageWindow(() => rows.length);
  page.next();
  expect(page.rows(rows)).toEqual([24]);
  rows.pop();
  expect(page.offset()).toBe(0);
  expect(page.total()).toBe(1);
  expect(page.rows(rows)).toEqual(rows);
  rows.length = 0;
  page.previous();
  expect(page.offset()).toBe(0);
  expect(page.rows(rows)).toEqual([]);
});

test("minimum Linux window can reach the last collection and select the right same-name version", async () => {
  const state = initialState();
  Object.assign(state.preferences, { source: "shelf", online: true, muted: true, volume: 0 });
  state.preferences.sources = { enabled: ["shelf"], isolated: [], access: {} };
  const app = await open("./SourceUISection.tsx", {
    platform: "linux", network: {}, clock: {}, reducedMotion: true, storage: { "toneply.v1": encodeState(state) },
  });
  await app.press("id:nav-sources");
  await app.press("id:source-tab-home");
  await app.press("id:source-home-page");
  await app.setViewport(760, 540);
  const panel = () => app.texts("id:sources-panel").join("");
  expect(panel().split("本周推荐").length).toBe(2);
  expect(panel()).toContain("版本 1");
  await app.press("text:下一页");
  expect(panel()).toContain("版本 25");
  expect(panel()).toContain("合集 1");
  await app.press("text:下一页");
  expect(panel()).toContain("合集 25");
  await app.press("text:上一页");
  await app.press("id:source-more-0");
  expect(panel()).toContain("版本 25");
  await app.press("id:source-tab-liked");
  expect(panel()).not.toContain("版本 25");
  await app.press("id:source-next");
  expect(panel()).toContain("版本 25");
  expect(app.shows("id:source-next")).toBe(false);
  expect(app.requests()).toEqual([]);
  expect(app.audio()).toEqual([]);
});

test("sidebar source discovery tabs render editorial DiscoverPage without plugin options", async () => {
  const state = initialState();
  Object.assign(state.preferences, { source: "shelf", online: true, muted: true, volume: 0 });
  state.preferences.sources = { enabled: ["shelf"], isolated: [], access: {} };
  const app = await open("./SourceUISection.tsx", {
    platform: "windows", width: 1230, height: 798, network: {}, clock: {}, reducedMotion: true,
    storage: { "toneply.v1": encodeState(state) },
  });
  await app.press("id:nav-source-page");
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.layout("id:sources-dialog")).toBe(null);
  expect(app.layout("id:sources-panel")).toBe(null);
  expect(app.layout("id:source-picker")).toBe(null);
  expect(app.layout("id:discover")).not.toBe(null);
  expect(app.layout("id:discover-hero")).not.toBe(null);
  expect(app.accessibility("id:nav-source-page")?.selected).toBe(true);
  expect(app.accessibility("id:nav-sources")?.selected).toBe(false);
  expect(app.texts("id:discover").join("")).toContain("版本 1");

  await app.press("id:nav-sources");
  expect(app.layout("id:sources-dialog")).toBe(null);
  const nav = app.layout("id:win-nav")!, panel = app.layout("id:sources-panel")!, footer = app.layout("id:footer")!;
  expect(panel.x >= nav.x + nav.width && panel.y + panel.height <= footer.y).toBe(true);
  expect(app.accessibility("id:nav-sources")?.selected).toBe(true);
  expect(app.accessibility("id:nav-source-page")?.selected).toBe(false);

  await app.press("id:nav-library");
  expect(app.layout("id:sources-panel")).toBe(null);
  expect(app.accessibility("id:nav-library")?.selected).toBe(true);
  await app.press("id:back");
  expect(app.layout("id:discover")).not.toBe(null);
  expect(app.accessibility("id:nav-source-page")?.selected).toBe(true);
  expect(app.requests()).toEqual([]);
  expect(app.audio()).toEqual([]);
});
