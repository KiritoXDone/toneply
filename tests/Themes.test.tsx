import { expect, open, test, type App } from "nsh/test";
import { decodeState, encodeState, initialState } from "../src/library";
import { firstPlay } from "../src/media";
import { replace } from "../src/queue";
import { freshMix, readCollection } from "../src/themes/mix";

const key = "toneply.themes.v1";
async function load(os: "macos" | "windows", extra: Record<string, string> = {}) {
  const state = initialState();
  state.preferences.online = false;
  state.preferences.muted = true;
  state.queue = replace(state.queue, [firstPlay, firstPlay]);
  state.position = 15.5;
  return open("./PlaybackTick.tsx", {
    width: os === "macos" ? 1230 : 760,
    height: os === "macos" ? 798 : 540,
    clock: {},
    platform: os,
    network: {},
    reducedMotion: true,
    storage: { "toneply.v1": encodeState(state), ...extra },
  });
}
async function press(app: App, ...ids: string[]) {
  for (const id of ids) await app.press("id:" + id);
}

for (const os of ["macos", "windows"] as const) {
  test("theme preview, cancel, region mixing and recovery preserve a live " + os + " player", async () => {
    const app = await load(os);
    await app.press("id:play");
    await app.clock!.runFor(300);
    expect(
      app
        .audio()
        .filter((c) => c.command === "seek")
        .at(-1)?.position
    ).toBe(15.75);
    const before = app.audio();
    await app.keyboard.press("mod+shift+t");
    await press(app, "theme-select-tape", "theme-preview");
    expect(app.layout("id:skin-tape-spool")?.clipped).toBe(false);
    expect(app.layout("id:skin-tape-key-pause")?.clipped).toBe(false);
    expect(app.layout("id:footer")).toBe(null);
    expect(app.storage()[key]).toBe(undefined);
    await app.keyboard.press("b");
    expect(app.layout("id:skin-tape-spool")).toBe(null);
    expect(app.texts()).toContain("TP-01 DECK");
    await app.keyboard.press("escape");
    expect(app.layout("id:theme-rail")).toBe(null);
    expect(app.layout("id:hero") === null).toBe(false);
    expect(app.storage()[key]).toBe(undefined);
    await app.keyboard.press("mod+shift+t");
    await press(app, "theme-select-tape", "theme-tab-regions", "theme-region-playerBar-needle", "theme-apply");
    expect(app.layout("id:footer")?.clipped).toBe(false);
    expect(app.layout("id:skin-tape-spool")?.clipped).toBe(false);
    expect(app.layout("id:skin-tape-key-pause")).toBe(null);
    expect(readCollection(app.storage()[key]).current.regions.playerBar).toBe("needle");
    await app.keyboard.press("mod+j");
    expect(app.layout("id:queue-drawer") === null).toBe(false);
    await app.keyboard.press("escape");
    await app.keyboard.press("mod+shift+0");
    expect(readCollection(app.storage()[key]).current).toEqual(freshMix());
    expect(app.layout("id:hero") === null).toBe(false);
    expect(app.audio()).toEqual(before);
    expect(app.requests()).toEqual([]);
    await app.quitRequest();
    const saved = decodeState(app.storage()["toneply.v1"]);
    expect(saved.queue.entries.length).toBe(2);
    expect(saved.position >= 15.75).toBe(true);
  });
}

test("partial tape controls, mini and desktop lyrics coexist with the default shell", async () => {
  const mix = freshMix();
  mix.regions = { playerBar: "tape", mini: "tape", desktopLyrics: "tape" };
  const app = await load("windows", {
    [key]: JSON.stringify({ format: "toneply.wardrobe.v1", current: mix, saved: [], starting: false }),
  });
  expect(app.layout("id:hero") !== null).toBe(true);
  expect(app.layout("id:skin-tape-key-play")?.hidden).toBe(false);
  await app.keyboard.press("d");
  expect(app.windowIds()).toContain("lyrics");
  await app.keyboard.press("mod+shift+m");
  expect(app.windowIds()).toContain("mini");
  expect(app.texts().some((t) => t.includes("TP-01"))).toBe(true);
  await app.press("id:expand");
  expect(app.layout("id:hero") !== null).toBe(true);
  expect(app.audio()).toEqual([]);
  await app.quitRequest();
});

test("an interrupted third-party startup recovers without reopening the theme", async () => {
  const mix = freshMix("unavailable");
  const app = await load("macos", {
    [key]: JSON.stringify({
      format: "toneply.wardrobe.v1",
      current: mix,
      saved: [{ name: "备用", mix }],
      starting: true,
    }),
  });
  expect(app.layout("id:hero") !== null).toBe(true);
  expect(readCollection(app.storage()[key]).current).toEqual(freshMix());
  expect(readCollection(app.storage()[key]).saved[0].name).toBe("备用");
  expect(app.requests()).toEqual([]);
  await app.quitRequest();
});
