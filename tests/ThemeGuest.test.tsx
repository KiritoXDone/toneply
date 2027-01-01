import { expect, open, test, type App } from "nsh/test";
import { decodeState, encodeState, initialState } from "../src/library";
import { firstPlay } from "../src/media";
import { replace } from "../src/queue";
import { freshMix, readCollection, type Mix } from "../src/themes/mix";

const key = "toneply.themes.v1";
const state = initialState();
state.preferences.online = false;
state.preferences.muted = true;
state.queue = replace(state.queue, [firstPlay, firstPlay], 1);
state.position = 15.5;
const snapshot = encodeState(state);

async function load(current: Mix, platform: "macos" | "windows", gate = false) {
  const app = await open("./ThemeGuest.tsx", {
    platform, width: 1230, height: 798, clock: {}, reducedMotion: true, network: {},
    host: { params: { gate } },
    storage: {
      "toneply.v1": snapshot,
      [key]: JSON.stringify({ format: "toneply.wardrobe.v1", current, saved: [], starting: false }),
    },
  });
  await app.waitFor("id:skin-guest-queue");
  expect(readCollection(app.storage()[key]).starting).toBe(true);
  expect(app.texts()).toContain(firstPlay.title + " · 2 · 15.5");
  expect(app.layout("id:hero")).toBe(null);
  return app;
}

async function checkSaved(app: App, mix: Mix, initial = snapshot) {
  await app.quitRequest();
  const wardrobe = readCollection(app.storage()[key]);
  expect(wardrobe.starting).toBe(false);
  expect(wardrobe.current).toEqual(mix);
  const saved = decodeState(app.storage()["toneply.v1"]);
  expect(saved.queue).toEqual(decodeState(initial).queue);
  expect(saved.position).toBe(state.position);
  expect(saved.preferences.muted).toBe(true);
  expect(saved.preferences.volume).toBe(state.preferences.volume);
  expect(app.audio()).toEqual([]);
  expect(app.openedUrls()).toEqual([]);
  expect(app.requests()).toEqual([]);
}

test("a busy clock shows completed frames and coalesces pending seek previews", async () => {
  const mix = freshMix("guest");
  const app = await load(mix, "macos", true);
  const frame = (value: number) => firstPlay.title + " · 2 · " + value;
  await app.host.send("move", 16);
  await app.waitUntil(() => app.storage()["pending-frame"] === "16");
  await app.host.send("move", 17);
  await app.host.send("move", 18);
  await app.host.send("resume");
  await app.waitUntil(() => app.storage()["pending-frame"] === "18");
  expect(app.texts()).toContain(frame(16));
  await app.host.send("resume");
  await app.waitUntil(() => app.texts().includes(frame(18)));
  // A frame from the previous route, unlike one from the same drag, must
  // never replace what is displayed while the following result is pending.
  await app.host.send("move", 19);
  await app.waitUntil(() => app.storage()["pending-frame"] === "19");
  await app.keyboard.press("mod+l");
  await app.host.send("move", 20);
  await app.host.send("resume");
  await app.waitUntil(() => app.storage()["pending-frame"] === "20");
  expect(app.texts()).toContain(frame(18));
  await app.host.send("resume");
  await app.waitUntil(() => app.texts().includes(frame(20)));
  await app.host.send("move", null);
  await app.waitUntil(() => app.texts().includes(frame(15.5)));
  await app.keyboard.press("mod+l");
  await checkSaved(app, mix);
});

test("a guest shell mounts the default player bar and opens the host queue via a VM event", async () => {
  const mix = freshMix("guest");
  mix.regions.playerBar = "needle";
  const app = await load(mix, "macos");
  expect(app.layout("id:footer")?.clipped).toBe(false);
  expect(app.layout("id:skin-guest-bar")).toBe(null);
  expect(app.accessibility("id:skin-guest-queue")?.label).toBe("来客队列");
  await app.press("id:skin-guest-queue");
  await app.waitFor("id:queue-drawer");
  await app.press("id:close-queue");
  expect(app.layout("id:queue-drawer")).toBe(null);
  await app.clock!.fastForward(2100);
  expect(readCollection(app.storage()[key]).starting).toBe(false);
  await checkSaved(app, mix);
});

test("an opt-in shell can open host settings without installed sources or network access", async () => {
  const mix = freshMix("guest");
  const app = await load(mix, "windows");
  await app.waitFor("id:skin-guest-bar");
  await app.press("id:skin-guest-sources");
  await app.waitFor("id:online");
  expect(app.windowIds()).toEqual(["main"]);
  await app.keyboard.press("escape");
  await app.waitFor("id:skin-guest-queue");
  await checkSaved(app, mix);
});

test("the VM receives an installed source summary and can only open the matching host panel", async () => {
  const mix = freshMix("guest");
  const track = { ...firstPlay, id: "origin-open:PRIVATE" };
  const initial = encodeState({ ...state, queue: replace(state.queue, [firstPlay, track], 1) });
  const app = await open("./ThemeGuest.tsx", {
    platform: "windows", width: 760, height: 540, clock: {}, reducedMotion: true, network: {},
    host: { params: { origin: true } },
    storage: {
      "toneply.v1": initial,
      [key]: JSON.stringify({ format: "toneply.wardrobe.v1", current: mix, saved: [], starting: false }),
    },
  });
  await app.waitFor("id:skin-guest-bar");
  expect(app.accessibility("id:skin-guest-sources")?.label).toBe("虚拟来源");
  await app.press("id:skin-guest-sources");
  await app.waitUntil(() => app.storage()["opened-panel"] === "origin/overview");
  await app.keyboard.press("escape");
  await app.waitFor("id:skin-guest-queue");
  await checkSaved(app, mix, initial);
});

for (const fault of ["tree", "timeout", "action"]) {
  test("a guest " + fault + " failure restores the default shell and preserves the queue", async () => {
    const app = await load(freshMix("guest"), "windows");
    await app.waitFor("id:skin-guest-bar");
    expect(app.layout("id:footer")).toBe(null);
    await app.press("id:skin-guest-" + fault);
    await app.waitFor("id:hero");
    expect(app.layout("id:skin-guest-shell")).toBe(null);
    expect(app.layout("id:skin-guest-bar")).toBe(null);
    expect(app.layout("id:footer")?.clipped).toBe(false);
    expect(readCollection(app.storage()[key]).current).toEqual(freshMix());
    await app.press("id:queue");
    await app.waitFor("id:queue-drawer");
    await checkSaved(app, freshMix());
  });
}
