// The release benchmark replaces only the demo asset with its 270 s FLAC.
// measure.m owns the full sampling window and requests normal termination.
import { cleanup, effect, lifecycle, mount, type AudioPlayer } from "nsh";
import { Application, windows } from "nsh/desktop";
import { mkdir, writeFile } from "fs/promises";
import { Shell } from "../src/Desktop";
import { initialState, Repository } from "../src/library";
import { firstPlay } from "../src/media";
import { Toneply } from "../src/store";

const [scenario = "", tag = ""] = Application.launch().args;
const resume = scenario === "resume-latency";
const origin = performance.now();
const now = () => performance.now() - origin;
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

type Snapshot = {
  name: string; ms: number; at: number; phase: string; intended: boolean;
  generation: number; engine: number; native: string; playerPresent: boolean; attached: boolean;
  lifecycle: string; visible: boolean; windows: string[]; rendered: string[];
};
type Tick = { ms: number; at: number; phase: string; native: string; engine: number };
type Attempt = {
  index: number; target: number; issued: number; opened: Snapshot;
  samples: Tick[]; firstMs?: number; done?: Snapshot;
  paused?: Snapshot; released?: Snapshot;
};

function LatencyBenchmark() {
  if ((!resume && scenario !== "start-latency") || !/^[a-zA-Z0-9_-]{1,55}$/.test(tag)) {
    throw Error("invalid latency trial");
  }
  const state = initialState();
  state.preferences.online = false;
  state.preferences.muted = true;
  state.preferences.volume = 0;
  const repo = new Repository();
  repo.read = async () => state;
  repo.save = async () => {};
  const app = new Toneply(repo), p = app.player;
  const engine = p as unknown as { player?: AudioPlayer; attachment?: unknown; generation: number };
  const seen = new WeakSet<AudioPlayer>();
  const events: Snapshot[] = [], attempts: Attempt[] = [];
  let prime: Attempt | undefined, off: (() => void) | undefined;
  let foreground = false, background = false, held = 0, step = "startup", failureAt = "";
  let guard: "paused" | "playing" | undefined;
  const root = process.dataDir!;

  function snapshot(name: string): Snapshot {
    const views = windows();
    return {
      name, ms: now(), at: p.position(), phase: p.phase(), intended: p.intended(),
      generation: p.serial(), engine: engine.generation, native: engine.player?.state ?? "none",
      playerPresent: !!engine.player, attached: !!engine.attachment, lifecycle: lifecycle(), visible: app.mainVisible(),
      windows: views.map(w => w.id), rendered: views.filter(w => w.state()?.visible).map(w => w.id),
    };
  }
  function save() {
    return writeFile(root + "/" + tag + ".json", JSON.stringify({
      scenario, muted: app.prefs().muted, volume: app.prefs().volume, offline: !app.online(),
      duration: p.duration(), problem: p.problem(), diskError: app.diskError(),
      failures: failureAt ? 1 : 0, failureAt, events, prime, attempts,
    }));
  }
  cleanup(Application.on("quit", () => { events.push(snapshot("quit")); return save(); }));
  cleanup(() => off?.());

  // Retain evidence of even a transient reopen, interruption or lost cursor.
  // These signals remain observed while the external sampler finishes.
  effect(() => {
    const views = windows(), main = app.main(), visible = app.mainVisible();
    const phase = p.phase(), intended = p.intended(), at = p.position(), prefs = app.prefs();
    if (foreground && (!visible || views.length !== 1 || views[0].id !== "main")) failureAt ||= "lost main window";
    if (background && (views.length || main || visible)) failureAt ||= "unexpected window";
    if (guard && (phase !== guard || intended !== (guard === "playing"))) failureAt ||= "interrupted playback";
    if (held && (at < held - .015 || (guard === "paused" && at !== held))) failureAt ||= "lost cursor";
    if (app.ready() && (!prefs.muted || prefs.volume !== 0 || prefs.online || p.track()?.id !== firstPlay.id ||
        p.isCloud() || phase === "error" || app.diskError())) failureAt ||= "invalid playback state";
  });
  function check(ok: unknown) {
    if (!ok || failureAt) throw Error(step);
  }
  async function until(ok: () => boolean) {
    const deadline = now() + 5000;
    while (!ok()) { check(now() < deadline); await wait(20); }
  }

  // Never return the native player, or keep a listener alive across a 64 s
  // pause. The WeakSet detects reuse without owning any previous instance.
  function launch(index: number, paused?: Snapshot, released?: Snapshot) {
    guard = undefined;
    const target = released?.at ?? 0;
    const issued = now();
    if (resume) p.play();
    else p.start([firstPlay]);
    // The bundled track creates its native player synchronously, before any
    // load, seek or progress callback can be delivered on the next JS turn.
    const player = engine.player;
    if (!player || seen.has(player) || player.volume !== 0) throw Error("missing fresh muted player");
    seen.add(player);
    const run: Attempt = { index, target, issued, opened: snapshot("opened"), paused, released, samples: [] };
    if (index < 0) prime = run;
    else attempts.push(run);

    return new Promise<void>((resolve, reject) => {
      let advances = 0, high = 0, lastMs = 0, firstAt = 0;
      let closed = false;
      function finish(error?: unknown) {
        if (closed) return;
        closed = true;
        clearTimeout(deadline);
        off?.();
        off = undefined;
        if (error) reject(error);
        else resolve();
      }
      const deadline = setTimeout(() => finish(Error("no sustained progress")), 8000);
      off = player.on("progress", ({ currentTime: at }) => {
        if (closed) return;
        const ms = now();
        try {
          check(engine.player === player && engine.generation === run.opened.engine && p.intended());
          const sample = { ms, at, phase: p.phase(), native: player.state, engine: engine.generation };
          run.samples.push(sample);
          const elapsed = ms - issued, advance = at - target;
          if (run.firstMs === undefined) {
            // Seeking echoes its target immediately. Require an advancing
            // tick beyond seek rounding. A fresh start has no seek target.
            if (sample.phase !== "playing" || sample.native !== "playing" ||
                !(elapsed > 0 && advance > 0) || (released && (elapsed < 12 || advance <= .015))) return;
            check(advance <= elapsed / 1000 + .1);
            run.firstMs = lastMs = ms;
            firstAt = high = at;
            guard = "playing";
            return;
          }
          check(sample.phase === "playing" && sample.native === "playing" && at >= high - .015);
          if (at <= high || ms <= lastMs) return;
          high = at;
          lastMs = ms;
          advances++;
          if (advances >= 3 && ms - run.firstMs >= 950 && at - firstAt >= .8) {
            run.done = snapshot("done");
            finish();
          }
        } catch (error) { finish(error); }
      });
    });
  }

  async function cycle(index: number) {
    let paused: Snapshot | undefined, released: Snapshot | undefined;
    if (resume) {
      step = "pause-" + index;
      guard = undefined;
      p.pause();
      held = p.position();
      await until(() => engine.player?.state === "paused");
      paused = snapshot("paused");
      check(held > 0 && held === paused.at && paused.phase === "paused");
      guard = "paused";
      await wait(64000);
      released = snapshot("released");
      check(!engine.player && !engine.attachment && released.at === held && released.phase === "paused");
    }
    step = "launch-" + index;
    await launch(index, paused, released);
    await save();
  }

  async function run() {
    await mkdir(root, { recursive: true });
    await until(() => app.ready() && app.mainVisible() && windows().some(w => w.id === "main" && w.state()?.visible));
    foreground = true;
    events.push(snapshot("main"));
    if (resume) {
      step = "initial play";
      await launch(-1);
    }
    foreground = false;
    app.closeMain();
    await until(() => !app.mainVisible() && !windows().length);
    background = true;
    events.push(snapshot("settled"));
    await save();
    for (let index = 0; index < 30; index++) await cycle(index);
    step = "tail";
    events.push(snapshot("complete"));
    await save();
  }
  queueMicrotask(() => void run().catch(async () => {
    failureAt ||= step;
    events.push(snapshot("failed"));
    await save();
  }));
  return <Shell app={app} />;
}

mount(LatencyBenchmark);
