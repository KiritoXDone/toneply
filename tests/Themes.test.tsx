import { expect, open, test, type App } from "nsh/test";
import { decodeState, encodeState, initialState } from "../src/library";
import { firstPlay } from "../src/media";
import { replace } from "../src/queue";
import { freshMix, readCollection } from "../src/themes/mix";
import { headerTone } from "../src/themes/caption";
import type { Element } from "../templates/theme/sdk";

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

test("caption contrast follows the first header, slot or opaque shell backing", () => {
  const header = (backgroundColor: string): Element => ({
    kind: "view",
    props: { dragWindow: true, style: { backgroundColor } },
    children: [],
  });
  const tone = (fill: string) =>
    headerTone({
      kind: "view",
      props: { style: { backgroundColor: "#fcfcfa" } },
      children: [header(fill)],
    });
  expect(tone("#0C2024")).toBe("dark");
  expect(tone("#333f")).toBe("dark");
  expect(tone("#EEE")).toBe("light");
  expect(tone("transparent")).toBe("light");
  expect(tone("#00000040")).toBe("unknown");
  expect(headerTone({ kind: "slot", props: { name: "player" }, children: [] })).toBe("player");
});

test("Windows themed caption stays visible across playback and yields to trusted surfaces", async () => {
  const mix = freshMix("tape");
  mix.options.tape = { caseColor: "carbon" };
  const app = await load("windows", {
    [key]: JSON.stringify({ format: "toneply.wardrobe.v1", current: mix, saved: [], starting: false }),
  });
  const buttons = ["id:theme-window-minimize", "id:theme-window-maximize", "id:theme-window-close"];
  const visible = () => {
    expect(app.layout("id:theme-caption-dark")?.clipped).toBe(false);
    expect(buttons.map((id) => app.accessibility(id)?.label)).toEqual(["最小化", "最大化", "关闭"]);
    buttons.forEach((id, i) =>
      expect(app.layout(id)).toMatchObject({
        x: 760 - 138 + 46 * i,
        y: 0,
        width: 46,
        height: 48,
        hidden: false,
        clipped: false,
      })
    );
  };
  const system = () => buttons.forEach((id) => expect(app.layout(id)).toBe(null));
  visible();
  await app.setColorScheme("dark");
  system();
  await app.setColorScheme("light");
  visible();
  await app.keyboard.press("mod+,");
  system();
  await app.keyboard.press("alt+left");
  visible();
  await app.keyboard.press("mod+l");
  await app.clock!.fastForward(5000);
  visible();
  await app.keyboard.press("f");
  system();
  await app.keyboard.press("f");
  visible();
  await app.keyboard.press("mod+shift+t");
  expect(app.layout("id:theme-close")?.clipped).toBe(false);
  system();
  await app.keyboard.press("mod+shift+0");
  system();
  await app.quitRequest();
});

test("Windows dark mode uses dark controls on a light deck and leaves macOS unchanged", async () => {
  for (const os of ["windows", "macos"] as const) {
    const app = await load(os, {
      [key]: JSON.stringify({
        format: "toneply.wardrobe.v1",
        current: freshMix("tape"),
        saved: [],
        starting: false,
      }),
    });
    expect(app.layout("id:theme-window-close")).toBe(null);
    await app.setColorScheme("dark");
    expect(app.layout("id:theme-caption-light") !== null).toBe(os === "windows");
    await app.keyboard.press("mod+shift+0");
    expect(app.layout("id:theme-window-close")).toBe(null);
    await app.quitRequest();
  }
});

test("a deck forwarding to the native stage reserves one set of window controls", async () => {
  const mix = freshMix("tape");
  mix.regions.player = "needle";
  const app = await load("windows", {
    [key]: JSON.stringify({ format: "toneply.wardrobe.v1", current: mix, saved: [], starting: false }),
  });
  await app.keyboard.press("mod+l");
  expect(app.layout("id:stage-close")?.clipped).toBe(false);
  expect(app.layout("id:theme-window-close")).toBe(null);
  const options = app.layout("id:options")!;
  expect(options.x + options.width <= 760 - 138).toBe(true);
  await app.keyboard.press("escape");
  expect(app.layout("id:stage-close")).toBe(null);
  await app.quitRequest();
});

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
