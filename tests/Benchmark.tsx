// Isolated benchmark entry. The shipping bundle never imports this file.
import { cleanup, effect, Image, lifecycle, mount, untracked } from "nsh";
import { Application, Menu, Window, windows } from "nsh/desktop";
import { mkdir, writeFile } from "fs/promises";
import { Shell } from "../src/Desktop";
import { encodeState, initialState, Repository } from "../src/library";
import { Toneply } from "../src/store";
import { installed } from "./runtime";
import { LyricDocument } from "../src/lyrics";
import { firstPlay } from "../src/media";
import { replace } from "../src/queue";
import sheet from "../assets/FirstPlay/tide.lrc?url";
import cover from "../assets/FirstPlay/tide.png?url";

const [trial = "background", tag = "trial", fixture = ""] = Application.launch().args;
const streaming = trial.startsWith("stream-");
const scenario = streaming ? trial.slice(7) : trial;
const sourceId = "fixture-open:benchmark";
let resolutions = 0, historyWrites = 0, posMs = 0;
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const started = performance.now();
const elapsed = () => Math.round(performance.now() - started);
const events: {
  ms: number; name: string; at: number; phase: string; line: number; windows: string[];
  lifecycle: string; visible: boolean; suspended: boolean; minimized: boolean;
  rendered: string[]; generation: number; frame?: boolean;
}[] = [];
// Keep the startup timeline and a bounded sample of any later restarts.
// The strict count of every transition into playing stays independent.
type Phase = {
  ms: number; phase: string; fromPhase: string; native: string; at: number;
  generation: number; engine: number; intended: boolean;
};
const phaseTrace: Phase[] = [];
const metrics: number[] = [];
const handoffs: { generation: number; ms: number; from: number; to: number; gap: number }[] = [];
let previous: { generation: number; at: number; ms: number } | undefined;
let lastPosition = -1, lastClock = 0, longestGap = 0, discontinuities = 0;
let starts = 0, transitions = 0, samples = 0, failures = 0;
const state = initialState();
state.preferences.online = streaming;
if (streaming) {
  if (!["background", "paused", "lyrics", "foreground"].includes(scenario) ||
      !/^http:\/\/127\.0\.0\.1:51872\/toneply\/[a-f0-9]{32}\/fixture\.flac$/.test(fixture))
    throw Error("expected one isolated stream benchmark");
}
state.preferences.volume = 0;
state.preferences.muted = true;
state.immersive = true;
state.queue.repeat = "all";
const repo = new Repository();
let artwork = "", coverReady = false;
repo.read = async () => {
  if (streaming) {
    // The production adapter rejects asset: URLs supplied by a plug-in.
    // Route the same PNG through the supported local-image path instead.
    const bytes = await (await fetch(cover)).arrayBuffer();
    artwork = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
    state.queue = replace(state.queue, [{ ...firstPlay, id: sourceId, duration: 270, artwork }]);
    if (encodeState(state).includes("blob:")) throw Error("temporary cover persisted");
  }
  return state;
};

function Benchmark() {
  const empty = async () => [];
  const runtime = streaming ? installed("fixture", api => api.register({
    key: "fixture", name: "合成音频",
    catalog: {
      charts: empty, recommendations: empty, songs: empty, searchSongs: empty, searchCollections: empty,
      resolveShare: async () => undefined, song: async () => { throw Error("unexpected song request"); },
    },
    account: {
      status: () => "guest", connected: () => true, disconnect() {},
      async resolve(track, signal) {
        signal.throwIfAborted();
        if (track.id !== sourceId || ++resolutions !== 1) throw Error("unexpected source");
        return { url: fixture };
      },
      async lyrics(_track, signal) {
        const text = await (await fetch(sheet, { signal })).text();
        return new LyricDocument(text);
      },
    },
  })) : undefined;
  const app = new Toneply(repo, runtime), p = app.player;
  let viewport: { width: number; height: number; scale: number; hz: number } | undefined;
  if (streaming) {
    effect(() => {
      if (app.library().history[0]?.id === sourceId) historyWrites++;
    });
  }
  const root = process.dataDir!;
  const report = root + "/" + (tag.match(/^[a-zA-Z0-9_-]{1,55}$/) ? tag : "trial") + ".json";
  const snapshot = (name: string, frame?: boolean) => {
    const current = windows();
    events.push({ ms: elapsed(), name, frame, at: p.position(), phase: p.phase(), line: p.line(),
      lifecycle: lifecycle(), visible: app.mainVisible(), suspended: app.suspended(), minimized: app.minimized(),
      windows: current.map(w => w.id), rendered: current.filter(w => w.state()?.visible).map(w => w.id), generation: p.serial() });
  };
  async function record(name: string) {
    snapshot(name);
    await mkdir(root, { recursive: true });
    await writeFile(report, JSON.stringify({ scenario: trial, viewport, elapsed: elapsed(), starts, transitions, samples, longestGap,
      discontinuities, failures, metrics, phaseTrace, events, handoffs: scenario === "soak" ? handoffs : undefined,
      stream: streaming ? { resolutions, historyWrites, posMs, coverReady, synced: p.synced(), cloud: p.isCloud() } : undefined,
      duration: p.duration(), lyrics: p.doc()?.lines.length ?? 0, muted: app.prefs().muted,
      problem: p.problem(), diskError: app.diskError(), controls: app.hasControls() }));
  }
  cleanup(Application.on("quit", () => record("quit")));
  function releaseCover() {
    if (artwork) URL.revokeObjectURL(artwork);
    artwork = "";
  }
  cleanup(releaseCover);
  effect(() => {
    lifecycle();
    windows();
    app.main();
    app.minimized();
    app.suspended();
    untracked(() => snapshot("visibility"));
  });
  const backend = p as unknown as { generation: number; player?: { state: string } };
  let previousPhase: Phase | undefined, lastPlay: Phase | undefined;
  effect(() => {
    const phase = p.phase();
    untracked(() => {
      const point: Phase = { ms: elapsed(), phase, fromPhase: previousPhase?.phase ?? "none",
        native: backend.player?.state ?? "none", at: p.position(), generation: p.serial(),
        engine: backend.generation, intended: p.intended() };
      if (phaseTrace.length < 8) phaseTrace.push(point);
      else if (phase === "playing" && point.generation === lastPlay?.generation && phaseTrace.length < 23) {
        if (previousPhase && phaseTrace.at(-1) !== previousPhase) phaseTrace.push(previousPhase);
        phaseTrace.push(point);
      }
      if (phase === "playing") lastPlay = point;
      previousPhase = point;
    });
    if (phase === "playing") starts++;
    if (phase === "error") failures++;
    if (phase === "loading") { lastPosition = -1; transitions++; }
  });
  effect(() => {
    const at = p.position();
    untracked(() => {
      if (!p.playing()) return;
      const t = elapsed();
      if (!posMs && at > 0) posMs = t;
      if (scenario === "soak" && at > 0) {
        const generation = p.serial();
        if (previous && previous.generation !== generation) {
          handoffs.push({ generation, ms: t, from: previous.at, to: at, gap: t - previous.ms });
        }
        previous = { generation, at, ms: t };
      }
      if (lastPosition >= 0 && at !== lastPosition) {
        longestGap = Math.max(longestGap, t - lastClock);
        if (at < lastPosition - 0.15 || at - lastPosition > 1) discontinuities++;
      }
      if (at !== lastPosition) { lastPosition = at; lastClock = t; samples++; }
    });
  });
  async function ready(test: () => boolean, timeout = 5000) {
    const start = elapsed();
    while (!test()) {
      if (elapsed() - start > timeout || p.problem()) throw Error("benchmark precondition failed");
      await wait(15);
    }
  }
  async function run() {
    await ready(() => app.ready());
    if (!app.prefs().muted || app.prefs().online !== streaming) throw Error("unexpected source or volume");
    if (streaming) {
      const image = app.plugins.artwork(p.track()?.artwork, 390);
      if (!image.startsWith("blob:") || image !== artwork || app.plugins.artwork(image, 32) !== image)
        throw Error("missing playback artwork");
      const { width, height } = await Image.getSize(image);
      if (width < 390 || height < 390) throw Error("undersized playback artwork");
      coverReady = true;
    }
    const at = elapsed();
    // Warm the actual cue sheet explicitly as a seek preview would. With
    // the screen locked macOS stops the display link and hides all windows.
    // Do not force visibility or count such a run as a visible UI test.
    if (!streaming) p.ensureLyrics(false, true);
    p.play();
    if (streaming) p.ensureLyrics(false, true);
    await ready(() => p.playing() && p.position() > 0 && !!p.doc()?.lines.length);
    metrics.push(elapsed() - at);
    await wait(700);
    const display = Window.get("main")?.state();
    if (!display) throw Error("missing benchmark window");
    viewport = { width: display.contentBounds.size.width, height: display.contentBounds.size.height,
      scale: display.scaleFactor, hz: display.display?.refreshRate ?? 0 };
    snapshot("playing");
    if (scenario === "lyrics") { app.desktop.set(true); app.locked.set(true); }
    if (scenario === "mini") app.openMini();
    else if (scenario === "minimized") Window.get("main")?.minimize();
    else if (scenario === "hidden") Menu.perform("hide");
    else if (scenario !== "foreground") app.closeMain();
    if (scenario === "paused" || scenario === "long-pause") p.pause();
    await wait(180);
    if (streaming && !app.main()) releaseCover();
    await record("settled");
    if (scenario === "long-pause" || scenario === "paused") {
      await wait(64000);
      // Inspect only the test instance. Being paused does not prove disposal.
      const engine = p as unknown as { player?: unknown; attachment?: unknown };
      if (engine.player || engine.attachment || p.synced()) throw Error("audio retained during long pause");
      await record("released");
    } else if (scenario === "reopen") {
      await wait(2200);
      for (let i = 1; i <= 30; i++) {
        const original = p.serial();
        const then = performance.now();
        app.openMain();
        await ready(() => !!Window.get("main")?.state()?.visible && app.mainVisible() && p.line() >= 0);
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => reject(Error("no visible frame")), 3500);
          requestAnimationFrame(() => { clearTimeout(timeout); resolve(); });
        });
        if (p.serial() !== original || !p.playing()) throw Error("audio reset on reopen");
        metrics.push(performance.now() - then);
        const current = Window.get("main")?.state();
        if (!current || current.contentBounds.size.width !== viewport.width ||
            current.contentBounds.size.height !== viewport.height || current.scaleFactor !== viewport.scale)
          throw Error("benchmark viewport changed on reopen");
        snapshot("open-" + i);
        await wait(350);
        app.closeMain();
        snapshot("close-" + i);
        // Browsing textures are trimmed 3.75 s after closing the main window.
        await wait(7500);
      }
      await record("complete");
    } else if (scenario === "switch") {
      for (let i = 1; i <= 500; i++) {
        const original = p.serial();
        const before = performance.now();
        p.next();
        await ready(() => p.serial() !== original && p.playing());
        const latency = performance.now() - before;
        metrics.push(latency);
        // Keep at least 110 ms of playback per handoff. On a fast host,
        // pace the clicks so the 270 s fixture cannot end again before quit.
        await wait(Math.max(110, 200 - latency));
        if (i === 100 || i === 500) { await record("switch-" + i); await wait(13000); }
      }
      await record("complete");
    } else if (scenario === "soak") {
      const epoch = events.find(event => event.name === "settled")!.ms;
      const until = (deadline: number) => wait(Math.max(0, deadline - elapsed()));
      for (let i = 1; i <= 24; i++) {
        const closeAt = epoch + i * 300000;
        await until(closeAt - 15000);
        // Never call openMain() here. That path deliberately requests focus.
        if (i % 2) {
          app.locked.set(true);
          app.desktop.set(true);
        } else app.main.set(true);
        const expected = i % 2 ? "lyrics" : "main";
        await ready(() => !!Window.get(expected), 2000);
        const frame = await new Promise<boolean>(resolve => {
          const request = requestAnimationFrame(() => { clearTimeout(timer); resolve(true); });
          const timer = setTimeout(() => { cancelAnimationFrame(request); resolve(false); }, 1500);
        });
        await until(closeAt - 14000);
        // A normal track boundary can coincide with this visit.
        await ready(() => p.playing() && p.position() > 0, 2000);
        snapshot("show-" + i, frame);
        await until(closeAt);
        app.desktop.set(false);
        app.closeMain();
        await wait(200);
        await ready(() => !windows().length && p.playing() && p.position() > 0, 2000);
        await record("interval-" + i);
      }
    }
  }
  queueMicrotask(() => { void run().catch(async () => { failures++; await record("failed"); }); });
  return <Shell app={app} />;
}
mount(Benchmark);
