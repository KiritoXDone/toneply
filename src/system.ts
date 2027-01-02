import { ArtworkCache } from "toneply-native";
import { cleanup, computed, effect, keymap, MediaSession, platform, untracked, wakeCount } from "nsh";
import { Application, Menu, Tray, Window, type MenuItem } from "nsh/desktop";
import trayIcon from "../assets/toneply-template.svg";
import type { Toneply } from "./store";
import type { KeyEvent } from "nsh";
import { resetDesktopPosition } from "./placement";
import { linux, singleWindow } from "./desktopPlatform";
import {
  allowsAlwaysWhen, defaultShortcut, menuShortcut, normalizeShortcut, resolveShortcuts,
  shortcutFor, shortcutList, type ShortcutId,
} from "./shortcuts";

export function applicationServices(app: Toneply) {
  const p = app.player;
  // Avoid thrashing textures on a quick close/reopen. A hidden or minimized
  // main window first sheds its heavy view tree after thirty seconds.
  let trim: number | undefined, idle: number | undefined;
  const compact = computed(() => !app.main() || app.suspended());
  effect(() => {
    clearTimeout(trim);
    if (!compact()) ArtworkCache.setBrowsing(true);
    else trim = setTimeout(() => ArtworkCache.setBrowsing(false), 3750);
  });
  effect(() => {
    clearTimeout(idle);
    if (!app.mainVisible() && !(app.showing() && app.mini()) && !p.intended()) {
      idle = setTimeout(() => {
        app.trimLocalCovers();
        ArtworkCache.releaseUnused();
      }, 61500);
    }
  });
  cleanup(() => { clearTimeout(trim); clearTimeout(idle); });
  let quitting = false;
  // The main window and mini player trade places. Auxiliary windows
  // such as the lyric overlay must not decide when to exit.
  if (singleWindow) Application.setQuitMode("explicit");
  const quit = async () => {
    if (quitting) return;
    quitting = true;
    await Promise.all([app.flush(), app.themes.flush()]);
    Application.quit();
  };
  cleanup(Application.on("quitRequest", quit));
  // GTK reserves Ctrl+Q and forwards the native quit request above.
  cleanup(Application.on("reopen", () => app.openMain()));
  cleanup(Application.on("secondInstance", () => app.openMain()));
  cleanup(Application.on("openFiles", ({ paths }) => app.openSelection(paths, [], "system")));
  cleanup(Application.on("openText", ({ text }) => app.openSelection([], [text], "system")));
  let wakes = wakeCount();
  effect(() => {
    const current = wakeCount();
    if (wakes !== current) { wakes = current; untracked(() => p.wake()); }
  });

  const track = computed(() => p.track());
  const active = computed(() => p.playing() || (p.intended() && p.phase() === "waiting"));
  let claimed = false;
  const state = computed(() => {
    if (active()) { claimed = true; return "playing"; }
    if (!track() || p.phase() === "idle") claimed = false;
    return claimed ? "paused" : "none";
  });
  effect(() => {
    const t = track();
    MediaSession.metadata = t && state() !== "none" ? { title: t.title, artist: t.artist, album: t.album } : null;
    MediaSession.playbackState = state();
  });
  MediaSession.setActionHandler("play", () => p.play());
  MediaSession.setActionHandler("pause", () => p.pause());
  MediaSession.setActionHandler("stop", () => { p.pause(); p.seek(0); });

  const settings = () => app.go({ page: "settings" });
  const open = () => app.openMain();
  const shuffle = computed(() => p.queue().shuffle);
  const transport = (): MenuItem[] => [
    { label: p.intended() ? "暂停" : "播放", disabled: !track(), onSelect: () => p.toggle() },
    { label: "上一首", disabled: !track(), onSelect: () => p.previous() },
    { label: "下一首", disabled: !track(), onSelect: () => p.next() },
  ];
  const lyrics = (): (MenuItem | false)[] => [
    { label: app.desktop() ? "关闭桌面歌词" : "显示桌面歌词", onSelect: () => app.toggleDesktop() },
    app.desktop() && { label: app.locked() ? "解锁桌面歌词" : "锁定桌面歌词", onSelect: () => app.locked.update(v => !v) },
    !linux && app.desktop() && { label: "重置歌词位置", onSelect: resetDesktopPosition },
  ];
  const sep: MenuItem = { type: "separator" };
  effect(() => {
    const t = track();
    const title = t ? t.title + " · " + t.artist : "Toneply";
    const secondary: (MenuItem | false)[] = [
      { label: "显示主窗口", onSelect: open },
      { label: app.mini() ? (singleWindow ? "返回主窗口" : "关闭迷你播放器") : "切换到迷你播放器",
        onSelect: () => app.mini() ? (singleWindow ? open() : app.mini.set(false)) : app.openMini() },
      sep, ...lyrics(), sep,
      { label: "音乐来源…", onSelect: () => app.sources.open() },
      { label: "主题与搭配…", onSelect: () => app.themes.show() },
      { label: "恢复默认外观", onSelect: () => app.themes.reset() },
    ];
    if (platform.os === "macos" || singleWindow) {
      Tray.set({ icon: trayIcon, tooltip: title, onClick: singleWindow ? open : undefined, menu: [
        { label: title.slice(0, 76), onSelect: () => { open(); if (p.track()) app.toggleStage(true); } },
        sep, ...transport(), sep, ...secondary, sep,
        { label: singleWindow ? "设置" : "偏好设置…", onSelect: settings }, { label: "退出 Toneply", onSelect: () => void quit() },
      ] });
      if (!singleWindow) Menu.setDockMenu([...transport(), sep, ...secondary]);
    }
    // A Win32 application menu leaks a second command bar into auxiliary
    // windows. Single-window shells use window-scoped accelerators below.
    if (singleWindow) return;
    const shortcuts = app.prefs().shortcuts;
    const macMenuKey = (id: ShortcutId) => {
      const stroke = menuShortcut(shortcuts, id);
      return stroke && allowsAlwaysWhen(stroke) ? stroke : undefined;
    };
    Menu.setApplicationMenu([
      { label: "Toneply", submenu: [
        { role: "about" }, sep, { label: "偏好设置…", shortcut: macMenuKey("settings"), onSelect: settings }, sep,
        { role: "hide" }, { role: "hideOthers" }, { role: "showAll" }, sep, { role: "quit" },
      ] },
      { label: "文件", submenu: [
        { label: "打开本机音乐…", shortcut: macMenuKey("openLocal"), onSelect: () => void app.importFiles() },
        { label: "导入歌词…", disabled: !t, onSelect: () => void app.importLyrics() },
        { label: "新建歌单…", shortcut: macMenuKey("newPlaylist"), onSelect: () => { open(); void app.playlist(); } },
        sep, { role: "close" },
      ] },
      { label: "编辑", submenu: [
        { role: "undo" }, { role: "redo" }, sep, { role: "cut" }, { role: "copy" }, { role: "paste" },
        { role: "selectAll" }, sep, { label: "搜索音乐", shortcut: macMenuKey("search"), onSelect: () => app.focusSearch() },
      ] },
      { label: "播放", submenu: [
        ...transport(), sep, { label: "随机播放", checked: shuffle(), onSelect: () => app.shuffle() },
        { label: "切换循环模式", onSelect: () => app.cycle() },
        { label: "播放队列", shortcut: macMenuKey("queue"), onSelect: () => { open(); app.queueOpen.update(v => !v); } },
      ] },
      { label: "窗口", submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "toggleFullScreen" }, sep, ...secondary] },
    ]);
  });
  cleanup(() => {
    if (platform.os === "macos" || singleWindow) Tray.set(null);
    if (platform.os === "macos") Menu.setDockMenu(null);
    if (!singleWindow) Menu.setApplicationMenu(null);
    for (const action of ["play", "pause", "stop"] as const) MediaSession.setActionHandler(action, null);
    MediaSession.metadata = null;
    MediaSession.playbackState = "none";
  });
  return quit;
}

export function windowKeys(app: Toneply, mini = false) {
  const p = app.player, b = app.browse;
  const wrap = (fn: () => void) => () => {
    if ((singleWindow && app.pluginPrompt()) || app.themes.panel() || app.sources.prompt()) return;
    app.wake();
    fn();
  };
  const fullScreen = () => {
    const w = Window.get("main");
    w?.setMode(w.state()?.mode === "fullScreen" ? "normal" : "fullScreen");
  };
  const macMenuIds = new Set<ShortcutId>(["settings", "openLocal", "newPlaylist", "search", "queue"]);
  const actions: Record<ShortcutId, () => void> = {
    playPause: () => {
      if (app.themes.panel() || app.sources.prompt() || (singleWindow && app.pluginPrompt())) return;
      if (shortcutFor(app.prefs().shortcuts, "playPause") === "space") app.pressSpace();
      else { app.wake(); p.toggle(); }
    },
    seekBack: wrap(() => p.seek(p.position() - 5)),
    seekForward: wrap(() => p.seek(p.position() + 5)),
    previous: wrap(() => p.previous()),
    next: wrap(() => p.next()),
    volumeUp: wrap(() => app.volume(app.prefs().volume + 0.05)),
    volumeDown: wrap(() => app.volume(app.prefs().volume - 0.05)),
    mute: wrap(() => app.mute()),
    search: wrap(() => app.focusSearch()),
    queue: wrap(() => app.queueOpen.update(visible => !visible)),
    toggleStage: wrap(() => app.toggleStage(app.themes.page() || app.sources.visible() ? true : !app.immersive())),
    miniPlayer: wrap(() => app.openMini()),
    openLocal: wrap(() => void app.importFiles()),
    newPlaylist: wrap(() => void app.playlist()),
    settings: wrap(() => app.go({ page: "settings" })),
    back: wrap(() => {
      if (singleWindow || app.themes.page() || app.sources.visible()) app.back();
      else if (app.immersive()) app.toggleStage(false);
      else b.back();
    }),
    forward: wrap(() => {
      if (!app.sources.visible() && (!singleWindow || !app.settings()) && (!singleWindow || !app.immersive())) b.forward();
    }),
    fullScreen: wrap(fullScreen),
    openSources: () => { if (!app.sources.visible()) app.sources.open(); },
    openThemes: () => { if (!app.sources.prompt()) app.themes.show(); },
    resetTheme: () => { if (!app.sources.prompt()) app.themes.reset(); },
    desktopLyrics: wrap(() => app.toggleDesktop()),
    translation: wrap(() => app.change({ translation: !app.prefs().translation })),
    nextLine: wrap(() => { if (!app.sources.visible() && app.immersive()) p.jumpLine(1); }),
    prevLine: wrap(() => { if (!app.sources.visible() && app.immersive()) p.jumpLine(-1); }),
    replayLine: wrap(() => {
      if (app.sources.visible() || !app.immersive()) return;
      const line = p.doc()?.lines[p.line()];
      if (line) p.seekLine(line);
    }),
    loopLine: wrap(() => { if (!app.sources.visible() && app.immersive()) p.toggleLoop(); }),
  };

  effect(() => {
    const resolved = resolveShortcuts(app.prefs().shortcuts);
    const notEditing: Record<string, () => void> = {
      escape: () => { app.wake(); if (mini && !app.themes.preview()) app.openMain(); else app.escape(); },
    };
    const always: Record<string, () => void> = {};
    const bound = new Set<string>(["escape"]);

    for (const def of shortcutList) {
      if (mini && !def.mini) continue;
      const stroke = resolved[def.id];
      if (!stroke) continue;
      // On macOS, ApplicationMenu owns standard modified menu shortcuts so they
      // flash in the menu bar and work consistently across windows.
      if (!singleWindow && !mini && macMenuIds.has(def.id) && allowsAlwaysWhen(stroke)) {
        bound.add(stroke);
        continue;
      }
      if (def.alwaysWhenMod && allowsAlwaysWhen(stroke)) {
        always[stroke] = actions[def.id];
      } else {
        notEditing[stroke] = actions[def.id];
      }
      bound.add(stroke);
    }

    // Preserve secondary convenience aliases unless claimed by another command.
    if (!mini) {
      const modF = normalizeShortcut("mod+f")!;
      if (resolved.search === defaultShortcut("search") && !bound.has(modF)) {
        if (singleWindow) always[modF] = actions.search;
        else notEditing[modF] = actions.search;
        bound.add(modF);
      }
      if (singleWindow) {
        const modLeftBracket = normalizeShortcut("mod+[")!;
        if (resolved.back === defaultShortcut("back") && !bound.has(modLeftBracket)) {
          notEditing[modLeftBracket] = actions.back;
          bound.add(modLeftBracket);
        }
        const modRightBracket = normalizeShortcut("mod+]")!;
        if (resolved.forward === defaultShortcut("forward") && !bound.has(modRightBracket)) {
          notEditing[modRightBracket] = actions.forward;
          bound.add(modRightBracket);
        }
      }
    }

    const stops: (() => void)[] = [];
    if (Object.keys(always).length) stops.push(keymap.bind(always, { scope: "window", when: "always" }));
    if (Object.keys(notEditing).length) stops.push(keymap.bind(notEditing, { scope: "window", when: "notEditing", overFocused: "pointer" }));
    return () => { for (const stop of stops) stop(); };
  });

  if (!mini) {
    effect(() => {
      const resolved = resolveShortcuts(app.prefs().shortcuts);
      const occupied = new Set<string>(Object.values(resolved).filter(Boolean));
      occupied.add("escape");
      const mix = app.themes.active();
      const external: Record<string, () => void> = {};
      const ids = new Set([mix.base, ...Object.values(mix.regions)]);
      for (const id of ids) {
        const manifest = app.themes.installed().find(m => m.id === id);
        for (const item of manifest?.shortcuts ?? []) {
          const key = item.key.toLowerCase();
          if (occupied.has(key) || external[key]) continue;
          external[key] = wrap(() => {
            if (app.sources.visible()) return;
            app.themes.shortcuts.get(id)?.values().next().value?.({
              kind: "shortcut", name: key, x: 0, y: 0, dx: 0, dy: 0,
            });
          });
        }
      }
      if (Object.keys(external).length) return keymap.bind(external, { scope: "window", when: "notEditing" });
    });
  }
  cleanup(() => app.cancelSpace());
  return (event: KeyEvent) => {
    if (shortcutFor(app.prefs().shortcuts, "playPause") !== "space") return;
    if (event.code === "Space" || event.key === " ") {
      if (event.cancelled) app.cancelSpace();
      else app.releaseSpace();
    }
  };
}
