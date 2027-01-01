import { computed, effect, reduceMotion, signal, untracked } from "nsh";
import { currentWindow } from "nsh/desktop";
import type { Action, Input, Screen } from "../../templates/theme/sdk";
import type { Instance } from "./pool";
import type { ThemeSlot } from "./catalog";
import type { Toneply } from "../store";
import { clamp, trackSource, type Track } from "../media";
import { linux, singleWindow, windows, mainCaptionHeight } from "../desktopPlatform";
import { c, isDark, width, height } from "../ui/kit";
import { captionWidth } from "../ui/stageCaption";
import { desktopSize } from "../placement";
import { choicesFor, supplier } from "./mix";
import { observeAudio } from "./visualizer";
import { sourceScreen } from "./sources";

// Bounded projections, not references to the engine or desktop resources.
// Long text, invalid controls and virtual rows cannot inflate every message.
const sanitize = (raw: string, max: number) =>
  raw
    .slice(0, max)
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ud800-\udfff]/gu, " ");
const clean = (raw: string, max = 128) => sanitize(raw, max).trim();
const trackInfo = (t: Track) => ({
  title: clean(t.title),
  artist: clean(t.artist),
  album: clean(t.album),
  duration: t.duration,
});
const rows = 16;
export function observeMeters(app: Toneply) {
  const t = app.themes;
  const enabled = computed(
    () => !!t.audioConsumers() && !reduceMotion() && app.showing() && (app.mainVisible() || app.mini())
  );
  effect(() => {
    if (!enabled()) return;
    return untracked(() => observeAudio(app.player, app.files, (frame) => t.audio.set(frame)));
  });
}
export function listen(app: Toneply, active: () => boolean, data: "audio" | "lyrics") {
  const count = data === "audio" ? app.themes.audioConsumers : app.themes.lyricConsumers;
  effect(() => {
    if (!active()) return;
    untracked(() => count.update((n) => n + 1));
    return () => untracked(() => count.update((n) => n - 1));
  });
}
export function visible(app: Toneply, slot: ThemeSlot) {
  if (!app.showing()) return false;
  if (slot === "desktopLyrics") return app.desktop();
  if (app.sources.visible()) return false;
  if (slot === "mini") return app.mini();
  if (slot === "settings") return app.mainVisible() && app.themes.panel();
  return app.mainVisible() && !app.themes.panel() && !(singleWindow && app.settings());
}

export function project(app: Toneply, instance: Instance, slot: ThemeSlot, full: () => boolean) {
  const manifest = instance.manifest,
    p = app.player,
    t = app.themes;
  const gtkWindow = linux && slot !== "mini" && slot !== "desktopLyrics" ? currentWindow() : undefined;
  const topics = slot === "settings" ? [] : (manifest.subscriptions?.[slot] ?? []);
  const active = computed(() => visible(app, slot));
  const moving = computed(() => active() && p.playing() && !reduceMotion());
  // Cache the opt-in source snapshot independently of the motion/clock rate.
  const sources = topics.includes("sources")
    ? computed(() => sourceScreen(app.plugins, p.track(), p.streamInfo(), !!p.excerpt()))
    : undefined;
  const tick = signal(0);
  if (topics.includes("lyrics")) listen(app, active, "lyrics");
  if (topics.includes("audio")) listen(app, moving, "audio");
  if (topics.includes("motion"))
    effect(() => {
      if (!moving()) return;
      const start = performance.now();
      const timer = setInterval(() => tick.set(Math.round(performance.now() - start)), 1000 / 12);
      return () => {
        clearInterval(timer);
        tick.set(0);
      };
    });
  const current = computed(() => {
    const viewport =
      slot === "mini"
        ? { width: 420, height: 90 }
        : slot === "desktopLyrics"
          ? desktopSize
          : { width: width() || 1230, height: height() || 798 };
    const track = p.track(),
      prefs = app.prefs(),
      queue = p.queue();
    const ownsShell = supplier(t.active(), "shell", t.installed()).id === manifest.id;
    const bar = gtkWindow?.titleBar();
    const safeArea =
      slot === "mini" || slot === "desktopLyrics"
        ? { top: 0, left: 0, right: 0 }
        : bar
          ? { top: bar.height, left: bar.left, right: bar.right }
          : { top: mainCaptionHeight, left: singleWindow ? 0 : 78, right: windows ? captionWidth : 0 };
    const screen: Screen = {
      slot,
      full: full(),
      viewport: { ...viewport, compact: viewport.width < 950, short: viewport.height < 660, windows },
      safeArea,
      colors: c(),
      dark: isDark(),
      reducedMotion: reduceMotion(),
      options: choicesFor(slot === "settings" ? t.draft() : t.active(), manifest),
      state: instance.state(),
      page: app.browse.route().page,
      immersive: app.immersive(),
      queueOpen: app.queueOpen(),
      ownsShell,
      customPage: ownsShell ? t.page() : undefined,
      track: track && trackInfo(track),
      playing: p.playing(),
      intended: p.intended(),
      loading: p.phase() === "loading" || p.phase() === "waiting",
      duration: p.duration(),
      volume: prefs.volume,
      muted: prefs.muted,
      shuffle: queue.shuffle,
      repeat: queue.repeat,
      total: queue.entries.length,
    };
    if (topics.includes("clock") && active()) {
      screen.position = app.preview() ?? p.position();
      screen.fraction = p.duration() > 0 ? clamp(screen.position / p.duration(), 0, 1) : 0;
    }
    if (sources && active()) Object.assign(screen, sources());
    if (topics.includes("lyrics") && active()) {
      const index = p.line(),
        doc = p.doc(),
        first = Math.max(0, index - 4);
      const words = doc?.lines[index]?.words;
      // A single line is enough for per-word styling. Never reconstruct
      // timing from untimed text, and preserve spaces between tokens.
      const precise = words && words.length && words.length <= 128 && !screen.reducedMotion;
      screen.lyrics = {
        index,
        word: precise ? p.word() : -1,
        fontSize: prefs.fontSize,
        full: full(),
        words: precise
          ? words.map((w) => ({ text: sanitize(w.text, 450), start: w.start, end: w.end }))
          : undefined,
        lines:
          doc?.lines.slice(first, first + 9).map((line, i) => ({
            index: first + i,
            start: line.start,
            text: clean(line.text, 450),
            translation: prefs.translation && line.translation ? clean(line.translation, 450) : undefined,
          })) ?? [],
      };
    }
    if (topics.includes("queue")) {
      const from = Math.min(instance.queueOffset(), Math.max(0, queue.entries.length - 1));
      screen.queue = queue.entries
        .slice(from, from + rows)
        .map((item) => ({ ...trackInfo(item.track), key: item.key, current: item.key === queue.current }));
    }
    if (topics.includes("library")) {
      const files = app.local(),
        library = app.library(),
        from = Math.min(instance.libraryOffset(), Math.max(0, files.length - 1));
      screen.library = {
        total: files.length,
        liked: library.likes.length,
        recent: library.history.length,
        local: files
          .slice(from, from + rows)
          .map((track, index) => ({ ...trackInfo(track), index: from + index })),
      };
    }
    if (topics.includes("audio") && moving()) screen.audio = t.audio();
    if (topics.includes("motion") && moving()) screen.motion = tick();
    return screen;
  });
  return { active, current };
}

// Called only for a live, host-observed press, key or pointer gesture. A
// render response has no command field. A continuous gesture cannot open a
// dialog or cause navigation, including after a delayed asynchronous draw.
export function dispatch(
  app: Toneply,
  instance: Instance,
  screen: Screen,
  action: Action,
  kind: Input["kind"]
) {
  if (screen.slot === "desktopLyrics" || screen.slot === "settings" ||
    app.themes.panel() || app.pluginPrompt() || !visible(app, screen.slot)) return;
  const p = app.player;
  const continuous = kind === "start" || kind === "move" || kind === "cancel";
  if (continuous && (typeof action === "string" || !["seek", "volume", "set"].includes(action.type))) return;
  if (typeof action === "string") {
    switch (action) {
      case "toggle":
        return p.toggle();
      case "play":
        return p.play();
      case "pause":
        return p.pause();
      case "previous":
        return p.previous();
      case "next":
        return p.next();
      case "repeat":
        return app.cycle();
      case "shuffle":
        return app.shuffle();
      case "mute":
        return app.mute();
      case "queue":
        return app.queueOpen.update((value) => !value);
      case "stage":
        return app.toggleStage(app.themes.page() ? true : !app.immersive());
      case "desktop":
        return app.toggleDesktop();
      case "mini":
        return app.openMini();
      case "expand":
        return app.openMain();
      case "settings":
        return app.go({ page: "settings" });
      case "themes":
        return app.themes.show();
      case "search":
        return app.focusSearch();
      case "open":
        return void app.importFiles();
      case "openSources":
        return app.sources.open();
      case "openDevices": {
        const current = app.plugins.active();
        if (!current || (screen.sources && !screen.sources.some(source => source.active && source.key === current.key))) return;
        if (typeof current.actions?.devices === "function" || typeof current.actions?.remoteState === "function")
          app.sources.open(current.key, "devices");
        return;
      }
      case "openQuality":
      case "openComments": {
        const track = p.track();
        const key = track && trackSource(track);
        if (!key || (screen.sources && screen.stream?.source !== key)) return;
        const item = app.plugins.forKey(key);
        if (action === "openComments") {
          if (typeof item?.actions?.comments === "function") app.sources.open(key, "comments");
        } else if (typeof item?.resolve === "function" && item.qualities?.length) app.sources.open(key, "quality");
        return;
      }
      case "demo":
        return app.demo();
      case "back":
        return app.back();
      case "translation":
        return app.change({ translation: !app.prefs().translation });
      case "loopLine":
        return p.toggleLoop();
      case "replayLine": {
        const line = p.doc()?.lines[p.line()];
        if (line) p.seekLine(line);
        return;
      }
    }
  }
  switch (action.type) {
    case "source":
      if (screen.sources?.some(source => source.key === action.key) &&
          app.plugins.list().some(source => source.key === action.key))
        app.sources.open(action.key);
      return;
    case "page":
      if (!screen.ownsShell || screen.slot === "mini") return;
      app.cancelDrag?.();
      app.queueOpen.set(false);
      app.themes.page.set(action.name);
      return;
    case "go":
      return app.go({ page: action.page });
    case "seek":
      if (p.seekable()) p.seek(clamp(action.value, 0, p.duration()));
      return;
    case "volume":
      return app.volume(action.value);
    case "choose":
      if (
        screen.queue?.some((row) => row.key === action.value) &&
        p.queue().entries.some((row) => row.key === action.value && !app.plugins.browseOnly(row.track))
      )
        p.choose(action.value);
      return;
    case "line": {
      const line = p.doc()?.lines[action.value];
      if (line && screen.lyrics?.lines.some((row) => row.index === action.value)) p.seekLine(line);
      return;
    }
    case "playLocal":
      if (app.local()[action.value] && screen.library?.local.some((row) => row.index === action.value))
        p.start(app.local(), action.value);
      return;
    case "libraryOffset":
      return instance.libraryOffset.set(Math.min(action.value, Math.max(0, app.local().length - 1)));
    case "queueOffset":
      return instance.queueOffset.set(Math.min(action.value, Math.max(0, p.queue().entries.length - 1)));
    case "set": {
      const state = instance.state();
      if (Object.hasOwn(state, action.key) || Object.keys(state).length < 24)
        instance.state.set({ ...state, [action.key]: action.value });
      return;
    }
    case "option":
      return app.themes.option(instance.manifest.id, action.key, action.value, true);
  }
}
