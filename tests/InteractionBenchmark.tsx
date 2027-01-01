// A separate, foreground-only executable. No sampler runs in the product.
import { cleanup, effect, lifecycle, mount, perfStats, reduceMotion, setFpsEnabled, setFpsMode, type AudioPlayer } from "nsh";
import { Application, windows } from "nsh/desktop";
import { mkdir, writeFile } from "fs/promises";
import { Shell } from "../src/Desktop";
import { initialState, Repository } from "../src/library";
import { Toneply } from "../src/store";

const [scenario = "", tag = ""] = Application.launch().args;
const epoch = performance.now();
const time = () => performance.now() - epoch;
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
type Sample = { ms: number; at: number };
type Seek = {
  index: number; target: number; issued: number; ui: number; aligned: number;
  previous?: { issued: number; target: number; line: number };
  line: number; word: number; translated: boolean; samples: Sample[];
};
type Span = { kind: "auto" | "return"; ms: number; line: number; intervals: number[] };

function InteractionBenchmark() {
  if (scenario !== "interaction" || !/^[a-zA-Z0-9_-]{1,55}$/.test(tag)) throw Error("unknown benchmark");
  const state = initialState();
  state.preferences.online = false;
  state.preferences.muted = true;
  state.preferences.translation = true;
  state.immersive = true;
  const repo = new Repository();
  repo.read = async () => state;
  repo.save = async () => {};
  const app = new Toneply(repo), p = app.player;
  const root = process.dataDir!;
  const seeks: Seek[] = [];
  const calibration: number[] = [];
  const frames: Span[] = [];
  const monitor: { ms: number; hz: number | null; dropped: number }[] = [];
  const events: {
    name: string; ms: number; phase: string; lifecycle: string; visible: boolean;
    windows: string[]; rendered: string[]; at: number; generation: number;
  }[] = [];
  let failures = 0, failureAt = "", stage = "startup", recording = false;
  let off: (() => void) | undefined;
  let current: Seek | undefined, confirmed = 0, latest = 0, advances = 0;
  function visible() {
    return !!(app.mainVisible() && lifecycle() !== "background" && p.playing() && !p.problem());
  }
  effect(() => {
    const stats = perfStats();
    if (stats && recording) monitor.push({ ms: time(), hz: stats.refreshRate, dropped: stats.dropped });
  });
  effect(() => {
    const active = visible();
    if (!active && recording && !failureAt) failureAt = stage;
  });
  async function record(name: string) {
    const views = windows();
    events.push({
      name, ms: time(), phase: p.phase(), lifecycle: lifecycle(), visible: app.mainVisible(),
      windows: views.map(w => w.id), rendered: views.filter(w => w.state()?.visible).map(w => w.id),
      at: p.position(), generation: p.serial(),
    });
    const lines = p.doc()?.lines ?? [];
    await mkdir(root, { recursive: true });
    await writeFile(root + "/" + tag + ".json", JSON.stringify({
      scenario, muted: app.prefs().muted, offline: !app.online(), duration: p.duration(),
      lyrics: lines.length, translations: lines.filter(l => l.translation).length,
      reducedMotion: reduceMotion(), problem: p.problem(), diskError: app.diskError(),
      failures, failureAt, events, calibration, frames, seeks, monitor,
    }));
  }
  cleanup(Application.on("quit", () => record("quit")));
  cleanup(() => { off?.(); setFpsEnabled(false); });
  const check = (condition: boolean) => {
    if (!condition || failureAt || !visible()) throw Error("invalid benchmark state");
  };
  async function until(ready: () => boolean, budget: number) {
    const deadline = time() + budget;
    while (!ready()) {
      if (failureAt || p.problem() || time() > deadline) throw Error("benchmark timed out");
      await wait(10);
    }
  }
  const frame = () => new Promise<number>(resolve => requestAnimationFrame(() => resolve(time())));
  async function observe(kind: Span["kind"]) {
    const span = { kind, line: p.line(), ms: time(), intervals: [] as number[] };
    frames.push(span);
    const first = await frame();
    let last = first;
    while (last - first < 700) {
      const now = await frame();
      check(now > last);
      span.intervals.push(now - last);
      last = now;
    }
  }

  async function run() {
    await until(() => app.ready() && app.mainVisible(), 5000);
    if (!app.prefs().muted || app.online() || !app.immersive()) throw Error("invalid setup");
    // Collect the NSH refresh-rate estimate without an on-screen meter.
    setFpsMode("hidden");
    setFpsEnabled(true);
    p.play();
    await until(() => visible() && p.line() === 0 && p.position() > 0, 4000);
    const lines = p.doc()!.lines;
    check(lines.length === 60 && lines.every(row => row.words.length === 8 && !!row.translation));
    const native = (p as unknown as { player: AudioPlayer }).player;
    off = native.on("progress", ({ currentTime }) => {
      const seek = current;
      if (!seek) return;
      const ms = time(), elapsed = ms - seek.issued, advance = currentTime - seek.target;
      seek.samples.push({ ms, at: currentTime });
      if (confirmed && currentTime > latest) {
        advances++;
        latest = currentTime;
      }
      // NSH sets currentTime and posts the target on seek. Neither proves
      // playback restarted. Wait for a subsequent advancing platform tick.
      if (!confirmed && elapsed >= 12 && advance > 0.015 && advance <= elapsed / 1000 + 0.1) {
        confirmed = ms;
        latest = currentTime;
        requestAnimationFrame(() => {
          if (current !== seek || !visible()) return;
          seek.aligned = time();
          seek.line = p.line();
          seek.word = p.word();
          seek.translated = app.prefs().translation && !!lines[seek.line]?.translation;
        });
      }
    });
    recording = true;
    await record("settled");

    stage = "calibration";
    let prev = await frame();
    for (let i = 0; i < 60; i++) {
      const now = await frame();
      check(now > prev);
      calibration.push(now - prev);
      prev = now;
    }
    for (let i = 1; i <= 12; i++) {
      stage = "auto-" + i;
      await until(() => p.line() >= i, 5600);
      check(p.line() === i);
      await observe("auto");
    }
    for (let i = 0; i < 12; i++) {
      stage = "return-" + i;
      // Exercise the production seek-preview and return-to-current-cue
      // paths without synthesizing keyboard or mouse input for the user.
      const index = p.line() + 8;
      app.preview.set(lines[index].start);
      await wait(280);
      app.scrolling.set(true);
      app.preview.set(undefined);
      check(!!app.returnToLine);
      app.returnToLine!();
      await observe("return");
      check(!app.scrolling());
    }
    for (let index = 0; index < 40; index++) {
      stage = "seek-" + index;
      const line = 2 + index * 23 % 51;
      const row = lines[line];
      const target = row.start + [0, 1.5, 0.04, 2.5][index % 4];
      let previous: Seek["previous"];
      if (index % 4 === 3) {
        const first = lines[(line + 17) % 55];
        const issued = time();
        p.seekLine(first);
        previous = { issued, target: first.start, line: p.line() };
        await wait(80);
      }
      const seek: Seek = {
        index, target, previous, issued: time(), ui: 0, aligned: 0,
        line: -1, word: -1, translated: false, samples: [],
      };
      current = seek;
      confirmed = advances = 0;
      p.seekLine(row, target);
      seek.ui = await frame();
      check(p.line() === line && native.state === "playing");
      await until(() => seek.aligned > 0 && advances >= 3 && seek.samples.at(-1)!.ms - confirmed >= 900, 2800);
      check(p.serial() === 0 && native === (p as unknown as { player: AudioPlayer }).player);
      current = undefined;
      seeks.push(seek);
    }
    recording = false;
    off();
    off = undefined;
    setFpsEnabled(false);
    await record("complete");
  }
  queueMicrotask(() => { void run().catch(async () => {
    failures++;
    failureAt ||= stage;
    recording = false;
    setFpsEnabled(false);
    await record("failed");
  }); });
  return <Shell app={app} />;
}

mount(InteractionBenchmark);
