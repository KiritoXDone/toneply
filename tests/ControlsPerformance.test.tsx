import { expect, open, test } from "nsh/test";
import { encodeState, initialState } from "../src/library";
import { firstPlay } from "../src/media";
import { replace } from "../src/queue";

function stage(position: number, reducedMotion: boolean, entry = "../App.tsx") {
  const state = initialState();
  state.immersive = true;
  state.position = position;
  state.preferences.online = false;
  state.preferences.muted = true;
  state.preferences.volume = 0;
  state.queue = replace(state.queue, [firstPlay, firstPlay]);
  return open(entry, { platform: "macos", network: {}, clock: {}, reducedMotion,
    storage: { "toneply.v1": encodeState(state) } });
}

test("waking the controls restores the countdown and keeps full seek precision", async () => {
  const app = await stage(50.5, true, "./PlaybackTick.tsx");
  const countdown = () => app.texts().find(text => text.startsWith("下一首  ·  "));
  expect(countdown()).toBe(undefined);
  await app.press("id:play");
  expect(countdown()).toBe(undefined); // Resume and the initial seek echo do not start the clock.
  await app.clock!.runFor(300);
  expect(app.audio().filter(call => call.command === "seek").map(call => call.position)).toEqual([50.5, 50.75]);
  expect(countdown()).toContain("0:09");
  await app.clock!.fastForward(5000);
  expect(countdown()).toBe(undefined);
  await app.keyboard.press("right");
  expect(app.audio().filter(call => call.command === "seek").at(-1)?.position).toBe(55.75);
  expect(app.accessibility("id:seek")?.value).toBe("0:55");
  expect(countdown()).toContain("0:04");
  await app.press("id:play");
  expect(countdown()).toBe(undefined);
  expect(app.requests()).toEqual([]);
});

for (const reduced of [true, false]) {
  test("lyrics wait four seconds after the last wheel input, reduced motion " + reduced, async () => {
    const app = await stage(16.5, reduced);
    await app.waitFor("id:lines");
    const detached = () => app.texts().some(text => text.includes("回到当前句"));
    await app.wheel("id:lines", { y: 110 });
    await app.clock!.runFor(3000);
    expect(detached()).toBe(true);
    await app.wheel("id:lines", { y: 60 });
    await app.clock!.runFor(3850);
    expect(detached()).toBe(true);
    await app.clock!.runFor(650);
    expect(detached()).toBe(false);
    expect(app.audio()).toEqual([]);
  });
}

test("returning to the lyric early cancels the pending timeout without moving playback", async () => {
  const app = await stage(16.5, false);
  await app.waitFor("id:lines");
  const manual = () => app.texts().some(text => text.includes("回到当前句"));
  await app.wheel("id:lines", { y: 130 });
  await app.clock!.runFor(2900);
  expect(manual()).toBe(true);
  expect(app.accessibility("id:line-badge")?.label).toBe("回到当前句");
  await app.press("id:line-badge");
  expect(manual()).toBe(false);
  await app.clock!.runFor(500);
  await app.wheel("id:lines", { y: -65 });
  await app.clock!.runFor(1300);
  expect(manual()).toBe(true);
  await app.keyboard.press("escape");
  expect(manual()).toBe(false);
  expect(app.layout("id:stage") !== null).toBe(true);
  expect(app.audio()).toEqual([]);
});
