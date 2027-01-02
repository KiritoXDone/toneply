import { expect, open, test } from "nsh/test";
import { decodeState, encodeState, initialState } from "../src/library";

test("custom shortcuts record, rebind live across windows and hints, resolve conflicts, and persist", async () => {
  const state = initialState();
  Object.assign(state.preferences, { online: false, muted: false, volume: 0.6 });
  const app = await open("../App.tsx", {
    platform: "windows", width: 1230, height: 798, clock: {}, reducedMotion: true,
    network: {}, storage: { "toneply.v1": encodeState(state) },
  });

  // Open settings and rebind Mute from "m" to "ctrl+shift+u".
  await app.press("id:settings");
  await app.press("id:shortcut-input-mute");
  await app.keyboard.press("ctrl+shift+u");
  await app.keyboard.press("escape");
  expect(app.accessibility("id:settings")?.selected).toBe(true);

  // Old "m" should no longer mute; new "ctrl+shift+u" toggles mute immediately.
  await app.keyboard.press("m");
  expect(app.accessibility("id:mute")?.label).toBe("静音");
  await app.keyboard.press("ctrl+shift+u");
  expect(app.accessibility("id:mute")?.label).toBe("取消静音");
  await app.keyboard.press("ctrl+shift+u");
  expect(app.accessibility("id:mute")?.label).toBe("静音");

  // Recording a reserved key shows an inline error and keeps the previous binding.
  await app.press("id:shortcut-input-queue");
  await app.keyboard.press("ctrl+c");
  expect(app.texts("id:shortcut-notice").join("")).toContain("文本编辑");
  await app.keyboard.press("escape");

  // Recording a conflicting key shows the conflict banner and lets the user replace.
  await app.press("id:shortcut-input-miniPlayer");
  await app.keyboard.press("ctrl+j");
  expect(app.texts("id:shortcut-conflict").join("")).toContain("播放队列");
  await app.press("id:shortcut-conflict-replace");
  expect(app.layout("id:shortcut-conflict")).toBe(null);

  // UI hints sync immediately: Mini button now advertises Ctrl+J, Queue button has no shortcut suffix.
  expect(app.accessibility("id:mini")?.label).toBe("迷你播放器  Ctrl+J");
  expect(app.accessibility("id:queue")?.label).toBe("播放队列  1");

  // Leaving settings and pressing Ctrl+J now opens the mini player instead of queue,
  // and the custom Mute shortcut works inside the mini window too.
  await app.press("id:nav-home");
  await app.keyboard.press("ctrl+j");
  expect(app.windowIds()).toEqual(["mini"]);
  await app.press("id:prev");
  await app.keyboard.press("ctrl+shift+u");
  await app.keyboard.press("escape");
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.accessibility("id:mute")?.label).toBe("取消静音");

  // Persists across restart via toneply.v1 storage.
  await app.clock!.fastForward(400);
  const saved = app.storage()["toneply.v1"];
  expect(decodeState(saved).preferences.shortcuts).toEqual({
    mute: "ctrl+shift+u",
    queue: "",
    miniPlayer: "ctrl+j",
  });
  app.dispose();

  const relaunched = await open("../App.tsx", {
    platform: "windows", width: 1230, height: 798, clock: {}, reducedMotion: true,
    network: {}, storage: { "toneply.v1": saved },
  });
  expect(relaunched.accessibility("id:mini")?.label).toBe("迷你播放器  Ctrl+J");
  expect(relaunched.accessibility("id:queue")?.label).toBe("播放队列  1");

  // Single-item clear, single-item reset, and reset-all work cleanly.
  await relaunched.press("id:settings");
  await relaunched.press("id:shortcut-clear-mute");
  await relaunched.keyboard.press("ctrl+shift+u");
  expect(relaunched.accessibility("id:mute")?.label).toBe("取消静音");
  await relaunched.press("id:shortcut-reset-mute");
  await relaunched.keyboard.press("m");
  expect(relaunched.accessibility("id:mute")?.label).toBe("静音");
  await relaunched.press("id:shortcuts-reset-all");
  expect(relaunched.accessibility("id:mini")?.label).toBe("迷你播放器  Ctrl+Shift+M");
  expect(relaunched.accessibility("id:queue")?.label).toBe("播放队列  1   Ctrl+J");
  expect(relaunched.layout("id:shortcuts-reset-all")).toBe(null);
  relaunched.dispose();
});

test("bare custom shortcuts avoid firing while typing in inputs and play/pause can be rebound", async () => {
  const state = initialState();
  Object.assign(state.preferences, {
    online: false,
    muted: true,
    shortcuts: { search: "x", playPause: "p" },
  });
  const app = await open("../App.tsx", {
    platform: "windows", width: 1230, height: 798, clock: {}, reducedMotion: true,
    network: {}, storage: { "toneply.v1": encodeState(state) },
  });
  expect(app.texts()).toContain("按 X 筛选本机音乐");
  // Pressing "x" outside an input focuses the local filter.
  await app.keyboard.press("x");
  // Typing "xp" inside the focused local filter must stay text and never trigger play/pause or re-focus.
  await app.type("id:local-filter", "xp");
  expect(app.value("id:local-filter")).toBe("xp");
  expect(app.accessibility("id:play")?.label).toBe("播放  P");
  app.dispose();
});
