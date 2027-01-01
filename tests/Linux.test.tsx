import { expect, open, test, type App } from "nsh/test";
import type { TitleBarArea } from "nsh/desktop";
import { gtkStage, gtkToolbar } from "../src/ui/linuxHeader";
import { encodeState, initialState } from "../src/library";

function desktop(bar?: TitleBarArea) {
  const state = initialState();
  Object.assign(state.preferences, { online: false, muted: true, volume: 0 });
  return open("../App.tsx", {
    platform: "linux", clock: {}, reducedMotion: true, width: 760, height: 540,
    modules: bar ? { "nsh/desktop": { titleBar: bar } } : undefined,
    network: {}, storage: { "toneply.v1": encodeState(state) },
  });
}

function noCustomCaption(app: App) {
  for (const id of ["stage-minimize", "stage-maximize", "stage-close", "stage-caption-wake",
    "theme-window-minimize", "theme-window-maximize", "theme-window-close"]) {
    expect(app.layout("id:" + id)).toBe(null);
  }
}

test("GTK reserves only the occupied corners across desktop layouts and fullscreen", () => {
  const right = { height: 48, left: 0, right: 116 };
  const left = { height: 48, left: 116, right: 0 };
  const split = { height: 48, left: 81, right: 47 };
  const full = { height: 0, left: 0, right: 0 };
  expect(gtkToolbar(right, 203, 36)).toEqual({ left: 36, right: 132 });
  expect(gtkToolbar(left, 203, 36)).toEqual({ left: 36, right: 36 });
  expect(gtkToolbar(full, 56, 20)).toEqual({ left: 20, right: 20 });
  for (const area of [left, right, split]) {
    const nav = gtkToolbar(area, 56, 20);
    expect(56 + nav.left - 8 >= area.left + 12).toBe(true);
    expect(nav.right >= area.right + 16).toBe(true);
  }
  expect(gtkStage(split)).toEqual({ left: 93, right: 63 });
  expect(gtkStage(left)).toEqual({ left: 128, right: 16 });
  expect(gtkStage(right)).toEqual({ left: 8, right: 132 });
  expect(gtkStage(full)).toEqual({ left: 8, right: 16 });
});

test("Linux shares the toolbar with GTK and uses both edges when no buttons are reported", async () => {
  const app = await desktop();
  for (const [width, height] of [[760, 540], [900, 620], [1230, 798]]) {
    await app.setViewport(width, height);
    noCustomCaption(app);
    expect(app.layout("id:win-nav")?.width).toBe(width < 1008 ? 56 : 203);
    const title = app.layout("id:win-title")!, mini = app.layout("id:mini")!;
    expect(title.y).toBe(0);
    expect(title.height).toBe(56);
    const margin = title.x + title.width - mini.x - mini.width;
    expect(margin >= 16 && margin <= 46).toBe(true);
    const footer = app.layout("id:footer")!, play = app.layout("id:play")!;
    expect(Math.abs(play.x + play.width / 2 - width / 2) <= 2).toBe(true);
    expect(footer.y + footer.height <= height + 1).toBe(true);
    for (const id of ["home-import", "home-stage", "home-mini", "home-desktop", "settings", "pane-toggle"]) {
      const item = app.layout("id:" + id)!;
      expect(item.clipped || item.hidden || item.y + item.height > footer.y).toBe(false);
    }
    expect(app.texts()).toContain("按 Ctrl+K 筛选本机音乐");
    const font = app.spanStyle("text:按 Ctrl+K 筛选本机音乐").fontFamily;
    expect(font).toContain("system-ui");
    expect(font).toContain("Noto Sans CJK SC");
    expect(font).not.toContain("Segoe");
    expect(app.accessibility("id:mini")?.label).toContain("Ctrl+Shift+M");
    expect(app.texts().join(" ")).not.toMatch(/⌘|偏好设置|这台 Mac|程序坞/);
  }
  await app.press("id:pane-toggle");
  expect(app.layout("id:win-nav")?.width).toBe(56);
  await app.keyboard.press("mod+k");
  await app.type("id:local-filter", "本机筛选");
  expect(app.value("id:local-filter")).toBe("本机筛选");
  expect(app.requests()).toEqual([]);
  expect(app.audio()).toEqual([]);
});

test("Linux keeps navigation and player actions clear of GTK buttons in either theme", async () => {
  // Supply the measurements GTK would report to the headless NSH window.
  for (const [left, right] of [[116, 0], [0, 116], [81, 47]]) {
    const app = await desktop({ left, right, height: 48 });
    for (const [width, height] of [[760, 540], [1230, 798]]) {
      await app.setViewport(width, height);
      const checkToolbar = () => {
        const pane = app.layout("id:pane-toggle")!, mini = app.layout("id:mini")!;
        expect(pane.x >= left + 12).toBe(true);
        expect(width - mini.x - mini.width >= right + 16).toBe(true);
        expect(app.layout("id:sidebar-icon")!.y >= 48).toBe(left > 0);
        for (const id of ["pane-toggle", "back", "forward", "theme", "mini"]) {
          const box = app.layout("id:" + id)!;
          expect(!box.clipped && box.y + box.height / 2 === 24).toBe(true);
        }
      };
      checkToolbar();
      const old = app.accessibility("id:theme")?.label;
      await app.press("id:theme");
      expect(app.accessibility("id:theme")?.label === old).toBe(false);
      await app.press("id:settings");
      checkToolbar();
      await app.keyboard.press("escape");
      await app.press("id:open-stage");
      await app.waitFor("id:lines");
      const collapse = app.layout("id:collapse")!, options = app.layout("id:options")!;
      expect(collapse.x).toBe(left ? left + 12 : 8);
      expect(width - options.x - options.width).toBe(right + 16);
      await app.press("id:collapse");
      expect(app.layout("id:stage")).toBe(null);
    }
    expect(app.requests()).toEqual([]);
    expect(app.audio()).toEqual([]);
  }
});

test("Linux settings, repository and queue share the main window and return in order", async () => {
  const app = await desktop();
  await app.press("id:nav-library");
  await app.keyboard.press("mod+,");
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.accessibility("id:settings")?.selected).toBe(true);
  expect(app.texts()).toContain("侧栏徽标");
  expect(app.texts().join(" ")).not.toMatch(/⌘|偏好设置|这台 Mac|程序坞/);
  await app.press("id:browse-plugins");
  expect(app.layout("id:plugin-repository")).not.toBe(null);
  await app.keyboard.press("mod+j");
  expect(app.layout("id:queue-drawer")!.y >= 48).toBe(true);
  await app.keyboard.press("escape");
  expect(app.layout("id:queue-drawer")).toBe(null);
  expect(app.layout("id:plugin-repository")).not.toBe(null);
  await app.keyboard.press("alt+left");
  expect(app.layout("id:plugin-repository")).toBe(null);
  await app.keyboard.press("escape");
  expect(app.accessibility("id:nav-library")?.selected).toBe(true);
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.requests()).toEqual([]);
});

test("Linux stage keeps its menu at the right edge without Windows caption controls", async () => {
  const app = await desktop();
  await app.press("id:open-stage");
  await app.waitFor("id:lines");
  for (const [width, height] of [[760, 540], [1230, 798]]) {
    await app.setViewport(width, height);
    const options = app.layout("id:options")!;
    expect(width - options.x - options.width).toBe(16);
    for (const id of ["lines", "play", "seek", "queue"]) {
      const box = app.layout("id:" + id)!;
      expect(!box.clipped && box.y >= 48 && box.y + box.height <= height && box.x + box.width <= width).toBe(true);
    }
    noCustomCaption(app);
  }
  // F11 belongs to the native desktop. Exercise both app-controlled paths
  // in the headless driver, which does not dispatch native accelerators.
  await app.press("id:options");
  await app.chooseMenuItem("切换全屏");
  expect(app.window("main").state()?.mode).toBe("fullScreen");
  noCustomCaption(app);
  await app.keyboard.press("f");
  expect(app.window("main").state()?.mode).toBe("normal");
  await app.press("id:collapse");
  expect(app.audio()).toEqual([]);
});

test("Linux desktop lyrics can be unlocked from the player without a tray", async () => {
  const app = await desktop();
  await app.press("id:desktop");
  expect(app.windowIds()).toContain("lyrics");
  await app.rightClick("id:desktop");
  await app.chooseMenuItem("锁定桌面歌词");
  expect(app.accessibility("id:desktop")?.label).toBe("解锁桌面歌词");
  await app.rightClick("id:desktop");
  await app.chooseMenuItem("解锁桌面歌词");
  expect(app.accessibility("id:desktop")?.label).toBe("关闭桌面歌词");
  await app.rightClick("id:desktop");
  await app.chooseMenuItem("锁定桌面歌词");
  await app.press("id:desktop");
  expect(app.windowIds()).toContain("lyrics");
  await app.press("id:desktop");
  expect(app.windowIds()).toEqual(["main"]);
  await app.keyboard.press("mod+shift+m");
  expect(app.windowIds()).toEqual(["mini"]);
  expect(app.accessibility("id:close-mini")?.label).toBe("退出 Toneply");
  await app.press("id:expand");
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.requests()).toEqual([]);
  expect(app.audio()).toEqual([]);
  // NSH owns Ctrl+Q and delivers it as an application quit request.
  await app.quitRequest();
  expect(app.quit()).toBe(true);
});

test("Linux source menus and the main-window source panel stay usable at minimum width", async () => {
  const state = initialState();
  state.preferences.source = "alpha";
  state.preferences.sources = { enabled: ["alpha", "beta"], isolated: [], access: {} };
  const app = await open("./AggregateSearch.tsx", {
    platform: "linux", clock: {}, reducedMotion: true, width: 760, height: 540,
    network: {}, storage: { "toneply.v1": encodeState(state) },
  });
  await app.type("id:search", "春");
  await app.clock!.fastForward(240);
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  expect(app.value("id:search")).toBe("春风");
  await app.press("id:source-menu");
  await app.chooseMenuItem("来源…");
  const panel = app.layout("id:sources-panel")!;
  expect(panel.clipped || panel.x < 0 || panel.y < 0 || panel.x + panel.width > 760 || panel.y + panel.height > 540).toBe(false);
  expect(panel.y >= 48).toBe(true);
  expect(app.windowIds()).toEqual(["main"]);
  await app.press("id:source-close");
  expect(app.layout("id:sources-panel")).toBe(null);
  expect(app.value("id:search")).toBe("春风");
  expect(app.accessibility("id:song-1")?.label).toContain("乙曲库");
  expect(app.requests()).toEqual([]);
  expect(app.audio()).toEqual([]);
});
