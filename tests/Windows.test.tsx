import { expect, open, test, type App } from "nsh/test";
import { encodeState, initialState } from "../src/library";
import { firstPlay } from "../src/media";

const officialIndex = "https://api.github.com/repos/Kindness-Net/toneply-plugins/contents/sources/index.tpr?ref=main";

function windowsApp(online = false) {
  const state = initialState();
  state.preferences.online = online;
  state.preferences.muted = true;
  return open("../App.tsx", { width: 1230, height: 798, platform: "windows", clock: {},
    network: { [officialIndex]: { status: 503 } }, reducedMotion: true, storage: { "toneply.v1": encodeState(state) } });
}

test("Windows gives local playback priority and lets users open extensions explicitly", async () => {
  const app = await windowsApp(true);
  for (const [width, height] of [[760, 540], [900, 620], [1008, 660], [1230, 798]]) {
    await app.setViewport(width, height);
    expect(app.accessibility("id:home-import")?.label).toBe("打开本机音乐");
    const hero = app.layout("id:hero")!, drop = app.layout("id:home-drop")!;
    expect(hero.width > drop.width && hero.y === drop.y && hero.height === drop.height).toBe(true);
    expect(app.layout("id:hero-art")!.width >= 390).toBe(true);
    for (const id of ["hero-play", "hero-add", "home-stage", "home-desktop", "home-mini", "home-import"]) {
      const item = app.layout("id:" + id)!;
      expect(item.clipped || item.hidden || item.y + item.height > app.layout("id:footer")!.y).toBe(false);
    }
    expect(app.texts()).toContain("按 Ctrl+K 筛选本机音乐");
    expect(app.texts().filter(value => value === "插件仓库")).toHaveLength(1);
    expect(app.layout("id:install-source")!.y > app.layout("id:home-stage")!.y).toBe(true);
    expect(app.requests()).toEqual([]);
  }
  await app.press("id:install-source");
  expect(app.layout("id:plugin-repository")).not.toBe(null);
  expect(app.requests().map(request => request.url)).toEqual([officialIndex]);
  await app.quitRequest();
});

test("a single recent row leaves the home actions above the Windows player at minimum height", async () => {
  const state = initialState();
  state.library.history = [firstPlay];
  const app = await open("../App.tsx", { width: 760, height: 540, platform: "windows", clock: {},
    reducedMotion: true, storage: { "toneply.v1": encodeState(state) } });
  for (const [width, height] of [[760, 540], [1008, 540], [900, 619], [900, 620], [1230, 798], [760, 540]]) {
    await app.setViewport(width, height);
    const recent = app.layout("id:recent-0")!, actions = app.layout("id:home-sources")!;
    const button = app.layout("id:install-source")!, bar = app.layout("id:footer")!;
    expect(recent.height >= 44 && recent.y + recent.height <= actions.y).toBe(true);
    expect(button.hidden || button.clipped).toBe(false);
    expect(actions.y + actions.height <= bar.y - 6).toBe(true);
  }
  expect(app.requests()).toEqual([]);
});

test("Windows playlist controls name the action without decorative Fluent icon codepoints", async () => {
  for (const saved of [false, true]) {
    const state = initialState();
    state.preferences.online = false;
    if (saved) state.library.playlists.push({ id: "one", name: "上班路上", tracks: [] });
    const app = await open("../App.tsx", { width: 1000, height: 720, platform: "windows", network: {},
      reducedMotion: true, storage: { "toneply.v1": encodeState(state) } });
    await app.press("id:nav-library");
    const id = saved ? "id:library-list-one" : "id:first-playlist";
    const label = app.accessibility(id)?.label;
    expect(label).toBe(saved ? "上班路上，0 首" : "创建第一张歌单");
    expect(label).not.toMatch(/[\uE000-\uF8FF]/);
    expect(app.requests()).toEqual([]);
    await app.quitRequest();
  }
});

test("Windows navigation adapts without losing a manual collapse or the current page", async () => {
  const app = await windowsApp();
  expect(app.layout("id:win-title")?.height).toBe(56);
  expect(app.layout("id:win-nav")?.width).toBe(203);
  await app.press("id:nav-local");
  await app.press("id:pane-toggle");
  expect(app.layout("id:win-nav")?.width).toBe(56);
  await app.setViewport(760, 540);
  await app.setViewport(1300, 800);
  expect(app.layout("id:win-nav")?.width).toBe(56);
  expect(app.accessibility("id:nav-local")?.selected).toBe(true);
  await app.press("id:pane-toggle");
  expect(app.layout("id:win-nav")?.width).toBe(215);
  await app.setViewport(760, 540);
  expect(app.layout("id:win-nav")?.width).toBe(56);
  await app.setViewport(1230, 798);
  expect(app.layout("id:win-nav")?.width).toBe(203);
  expect(app.requests()).toEqual([]);
});

test("Windows keeps settings, repository and queue in the main window with layered back actions", async () => {
  const app = await windowsApp();
  await app.press("id:nav-library");
  await app.keyboard.press("mod+,");
  expect(app.accessibility("id:settings")?.selected).toBe(true);
  await app.press("id:browse-plugins");
  expect(app.layout("id:plugin-repository") !== null).toBe(true);
  expect(app.windowIds()).toEqual(["main"]);
  await app.keyboard.press("mod+j");
  expect(app.layout("id:queue-drawer")!.y >= 48).toBe(true);
  await app.keyboard.press("escape");
  expect(app.layout("id:queue-drawer")).toBe(null);
  expect(app.layout("id:plugin-repository") !== null).toBe(true);
  await app.keyboard.press("alt+left");
  expect(app.layout("id:plugin-repository")).toBe(null);
  expect(app.accessibility("id:settings")?.selected).toBe(true);
  await app.keyboard.press("escape");
  expect(app.accessibility("id:nav-library")?.selected).toBe(true);
  await app.keyboard.press("escape");
  expect(app.accessibility("id:nav-library")?.selected).toBe(true);
  await app.keyboard.press("alt+left");
  expect(app.accessibility("id:nav-home")?.selected).toBe(true);
  expect(app.audio()).toEqual([]);
  expect(app.requests()).toEqual([]);
});

for (const online of [true, false]) {
  test("Windows fetches only the plugin index after opening the repository with online=" + online, async () => {
    const app = await windowsApp(online);
    const requests = () => app.requests().map(r => [r.method, r.url]);
    expect(requests()).toEqual([]);
    await app.press("id:settings");
    expect(app.accessibility("id:online")?.checked).toBe(online ? "true" : "false");
    await app.clock!.fastForward(3000);
    expect(requests()).toEqual([]);
    await app.press("id:browse-plugins");
    expect(app.windowIds()).toEqual(["main"]);
    expect(app.layout("id:plugin-repository")).not.toBe(null);
    expect(app.accessibility("id:open-repository")?.label).toBe("打开本地仓库…");
    expect(app.accessibility("id:local-plugin")?.label).toBe("从本机安装插件…");
    expect(app.accessibility("id:contribute-plugin")?.label).toBe("提交插件");
    if (!online) {
      expect(app.texts().some(text => text.includes("当前处于离线模式"))).toBe(true);
      expect(app.texts().some(text => text.includes(".toneplysource"))).toBe(true);
      expect(app.accessibility("id:refresh-repository")?.disabled).toBe(true);
      expect(app.accessibility("id:repository-online")?.label).toBe("开启在线并刷新");
      await app.clock!.fastForward(30000);
      expect(requests()).toEqual([]);
      await app.press("id:repository-online");
    }
    await app.waitUntil(() => app.accessibility("id:retry-repository")?.disabled === false);
    expect(app.accessibility("id:repository-online")).toBe(null);
    expect(app.accessibility("id:refresh-repository")?.disabled).toBe(false);
    expect(requests()).toEqual([["GET", officialIndex]]);
    await app.setViewport(760, 540);
    await app.clock!.fastForward(60000);
    expect(requests()).toEqual([["GET", officialIndex]]);
    await app.press("id:refresh-repository");
    await app.waitUntil(() => app.accessibility("id:retry-repository")?.disabled === false);
    await app.press("id:back-settings");
    expect(app.layout("id:plugin-repository")).toBe(null);
    expect(app.accessibility("id:settings")?.selected).toBe(true);
    expect(app.accessibility("id:online")?.checked).toBe("true");
    expect(app.windowIds()).toEqual(["main"]);
    expect(requests()).toEqual([["GET", officialIndex], ["GET", officialIndex]]);
    expect(app.dialogs()).toEqual([]);
    expect(app.openedUrls()).toEqual([]);
    expect(app.audio()).toEqual([]);
  });
}

test("Windows: search, transport, settings, and caption targets fit a snapped window", async () => {
  const app = await windowsApp();
  for (const [w, h] of [[760, 540], [860, 620], [1008, 640], [1230, 798]]) {
    await app.setViewport(w, h);
    const pane = app.layout("id:win-nav")!;
    expect(pane.width).toBe(w < 1008 ? 56 : Math.max(180, Math.round(w * 0.165)));
    const bar = app.layout("id:footer")!;
    for (const id of ["settings", "pane-toggle", "mini", "play", "desktop", "queue", "expand-stage"]) {
      const box = app.layout("id:" + id)!;
      expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= w + 1 && box.y + box.height <= h + 1).toBe(true);
    }
    const play = app.layout("id:play")!;
    expect(Math.abs(play.x + play.width / 2 - w / 2) <= 2).toBe(true);
    expect(bar.y + bar.height <= h + 1).toBe(true);
  }
  await app.keyboard.press("mod+k");
  await app.keyboard.press("x");
  expect(app.value("id:local-filter")).toBe("x");
  await app.keyboard.press("mod+f");
  await app.keyboard.press("q");
  expect(app.value("id:local-filter")).toBe("q");
  expect(app.requests()).toEqual([]);
});

test("the Windows toolbar shares the system caption center in both themes and in settings", async () => {
  const app = await windowsApp();
  const check = (height: number) => {
    const title = app.layout("id:win-title")!;
    expect(title.height).toBe(height);
    for (const id of ["pane-toggle", "back", "forward", "theme", "mini"]) {
      const button = app.layout("id:" + id)!;
      expect(button.y + button.height / 2 - title.y).toBe(24);
      expect(button.height >= 32 && button.width >= 32 && !button.clipped).toBe(true);
    }
    const theme = app.layout("id:theme")!, mini = app.layout("id:mini")!;
    expect(mini.x - (theme.x + theme.width)).toBe(4);
    expect(title.x + title.width - (mini.x + mini.width) >= 16).toBe(true);
  };
  for (const [width, height] of [[1230, 798], [760, 540]]) {
    await app.setViewport(width, height);
    check(56);
    const label = app.accessibility("id:theme")?.label;
    await app.press("id:theme");
    expect(app.accessibility("id:theme")?.label === label).toBe(false);
    check(56);
    await app.press("id:settings");
    check(48);
    await app.keyboard.press("escape");
  }
  expect(app.audio()).toEqual([]);
});

test("Windows returns from settings to the stage without starting playback", async () => {
  const app = await windowsApp();
  await app.setViewport(760, 540);
  await app.press("id:open-stage");
  expect(app.layout("id:stage") !== null).toBe(true);
  await app.keyboard.press("mod+,");
  expect(app.accessibility("id:settings")?.selected).toBe(true);
  await app.keyboard.press("alt+left");
  expect(app.layout("id:stage") !== null).toBe(true);
  await app.keyboard.press("escape");
  expect(app.accessibility("id:nav-home")?.selected).toBe(true);
  expect(app.audio()).toEqual([]);
});

const captionButtons = ["id:stage-minimize", "id:stage-maximize", "id:stage-close"];
const captionWake = "id:stage-caption-wake";

function expectNoCaptionButtons(app: App) {
  for (const id of captionButtons) expect(app.layout(id)).toBe(null);
}

function expectStageCaption(app: App, width: number) {
  expect(app.layout(captionWake)).toBe(null);
  const zoom = app.window("main").state()?.mode === "maximized" ? "还原" : "最大化";
  expect(captionButtons.map(id => app.accessibility(id)?.label)).toEqual(["最小化", zoom, "关闭"]);
  captionButtons.forEach((id, i) => {
    expect(app.layout(id)).toMatchObject({
      x: width - 138 + i * 46, y: 0, width: 46, height: 48, clipped: false, hidden: false,
    });
    expect(app.viewStyle(id)?.effectiveOpacity).toBe(1);
  });
  const options = app.layout("id:options")!;
  expect(!options.clipped && options.x + options.width <= width - 138).toBe(true);
}

test("Windows overlays the stage caption without moving playback or covering the menu", async () => {
  const app = await windowsApp();
  for (const [width, height] of [[760, 540], [1230, 798]]) {
    await app.setViewport(width, height);
    expectNoCaptionButtons(app);
    expect(app.layout(captionWake)).toBe(null);
    await app.press("id:open-stage");
    await app.waitFor("id:lines");
    await app.clock!.fastForward(5000);
    expectStageCaption(app, width);
    for (const id of ["id:lines", "id:play", "id:seek", "id:queue"]) {
      const box = app.layout(id)!;
      expect(!box.clipped && box.y >= 48 && box.y + box.height <= height && box.x + box.width <= width).toBe(true);
    }
    await app.press("id:collapse");
    expect(app.layout("id:win-title")?.height).toBe(56);
    expectNoCaptionButtons(app);
    expect(app.layout(captionWake)).toBe(null);
  }
  expect(app.audio()).toEqual([]);
});

test("full screen and the macOS stage leave no Windows caption or wake target", async () => {
  const app = await windowsApp();
  await app.press("id:open-stage");
  await app.keyboard.press("f");
  expect(app.window("main").state()?.mode).toBe("fullScreen");
  expectNoCaptionButtons(app);
  expect(app.layout(captionWake)).toBe(null);
  await app.keyboard.press("f");
  expect(app.window("main").state()?.mode).toBe("normal");
  expectStageCaption(app, 1230);
  const mac = await open("../App.tsx", { platform: "macos", width: 1230, height: 798, clock: {}, network: {} });
  await mac.press("id:open-stage");
  expectNoCaptionButtons(mac);
  expect(mac.layout(captionWake)).toBe(null);
  expect(mac.audio()).toEqual([]);
});

async function playingWindowsStage(autoHide = true, reducedMotion = true) {
  const state = initialState();
  state.immersive = true;
  state.preferences.autoHide = autoHide;
  state.preferences.online = false;
  state.preferences.muted = true;
  // Headless playback needs one advancing sample to start the idle timer.
  const app = await open("./PlaybackTick.tsx", { platform: "windows", width: 760, height: 540, clock: {},
    reducedMotion, network: {}, storage: { "toneply.v1": encodeState(state) } });
  await app.press("id:play");
  await app.clock!.runFor(300);
  expect(app.audio().filter(call => call.command === "open").map(call => call.volume)).toEqual([0]);
  expect(app.audio().some(call => call.command === "seek" && call.position === 0.25)).toBe(true);
  return app;
}

test("a click over the hidden Windows close button only wakes controls and guards against a second hit", async () => {
  const app = await playingWindowsStage();
  await app.clock!.fastForward(5000);
  for (const id of ["id:collapse", "id:options", "id:play"]) expect(app.viewStyle(id)?.effectiveOpacity).toBe(0);
  expectNoCaptionButtons(app);
  expect(app.layout(captionWake)).toMatchObject({ x: 622, y: 0, width: 138, height: 48, clipped: false });
  app.clock!.pause();
  await app.press(captionWake, { position: { x: 115, y: 24 } });
  expect(app.viewStyle("id:play")?.effectiveOpacity).toBe(1);
  expect(app.viewStyle("id:collapse")?.effectiveOpacity).toBe(1);
  await app.clock!.runFor(150);
  expectNoCaptionButtons(app);
  expect(app.layout(captionWake)).not.toBe(null);
  await app.clock!.runFor(50);
  expectStageCaption(app, 760);
  expect(app.quit()).toBe(false);
  expect(app.window("main").state()).toMatchObject({ mode: "normal", minimized: false });
  expect(app.audio().some(call => call.command === "pause")).toBe(false);
});

test("keyboard and mouse wake Windows stage controls and pausing keeps them visible", async () => {
  const app = await playingWindowsStage();
  for (const input of ["keyboard", "mouse"]) {
    await app.clock!.fastForward(5000);
    expectNoCaptionButtons(app);
    expect(app.layout(captionWake)).not.toBe(null);
    if (input === "keyboard") await app.keyboard.press("t");
    else await app.hover(captionWake);
    await app.clock!.runFor(200);
    expectStageCaption(app, 760);
    expect(app.viewStyle("id:play")?.effectiveOpacity).toBe(1);
  }
  await app.press("id:play");
  expect(app.audio().some(call => call.command === "pause")).toBe(true);
  await app.clock!.fastForward(5000);
  expectStageCaption(app, 760);
});

test("disabling auto-hide preserves the Windows caption while music plays", async () => {
  const app = await playingWindowsStage(false);
  await app.clock!.fastForward(10000);
  expect(app.viewStyle("id:play")?.effectiveOpacity).toBe(1);
  expectStageCaption(app, 760);
});

test("touching the hidden caption keeps lyrics and transport fixed throughout the fade", async () => {
  const app = await playingWindowsStage(true, false);
  const clock = app.clock!;
  const positions = () => ["lines", "play", "seek", "options"].map(id => {
    const { x, y, width, height } = app.layout("id:" + id)!;
    return [x, y, width, height];
  });
  const initial = positions();
  for (const action of ["up", "cancel"] as const) {
    await clock.fastForward(4900);
    await clock.runFor(300);
    expectNoCaptionButtons(app);
    expect(app.viewStyle("id:play")?.effectiveOpacity).toBe(0);
    expect(positions()).toEqual(initial);
    await app.touch([{ id: 3, actions: [
      { type: "down", target: captionWake, position: { x: 115, y: 24 } },
      { type: "pause", duration: 60 }, { type: action },
    ] }]);
    expectNoCaptionButtons(app);
    expect(positions()).toEqual(initial);
    await clock.runFor(250);
    expect(app.windowIds()).toEqual(["main"]);
    expectStageCaption(app, 760);
    expect(positions()).toEqual(initial);
  }
  await clock.fastForward(5200);
  await app.keyboard.press("mod+j");
  await clock.runFor(290);
  expectStageCaption(app, 760);
  expect(app.layout("id:queue-drawer")?.y).toBe(48);
  await app.keyboard.press("escape");
  expect(app.layout("id:queue-drawer")).toBe(null);
  await clock.fastForward(5200);
  await app.keyboard.press("escape");
  expect(app.layout("id:win-title")?.height).toBe(56);
  expect(app.requests()).toEqual([]);
});

test("Windows inherits hinted Segoe UI and YaHei UI across views with lifted small text", async () => {
  const app = await windowsApp();
  for (const label of ["我的音乐", "从本机播放", "按 Ctrl+K 筛选本机音乐"]) {
    const style = app.spanStyle("text:" + label);
    expect(style.fontFamily).toBe("Segoe UI, Microsoft YaHei UI, system-ui");
    expect(style.fontFamily).not.toContain("Variable");
  }
  expect(app.spanStyle("text:我的音乐").fontSize).toBe(13);
  expect(app.spanStyle("text:按 Ctrl+K 筛选本机音乐").fontSize).toBe(14);
  expect(app.spanStyle("text:首页 >> nth=1").letterSpacing).toBe(0);
  await app.quitRequest();
});
