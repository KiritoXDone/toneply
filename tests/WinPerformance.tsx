// Entry for scripts/windows/measure-native.ps1. Use the production Shell,
// Playback and NSH player. Only the bundle assets and repository are private.
import { cleanup, effect, lifecycle, mount, platform, signal, type AudioPlayer } from "nsh";
import { Application, Window, windows } from "nsh/desktop";
import { rename, writeFile } from "fs/promises";
import { Shell } from "../src/Desktop";
import { initialState, Repository } from "../src/library";
import { firstPlay } from "../src/media";
import { Toneply } from "../src/store";

type Stage = "main" | "mini" | "paused" | "minimized" | "suspended" | "idle" | "released" | "restored";
type Native = {
  player?: AudioPlayer; attachment?: unknown; generation: number;
  playerReady: boolean; visible: boolean; showText: boolean;
};
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const paused = (stage: Stage) => stage === "paused" || stage === "idle" || stage === "released";
const foreground = (stage: Stage) => stage === "main" || stage === "restored";
const compact = (stage: Stage) => stage === "mini" || stage === "paused";

function WinPerformance(props: { extended: boolean }) {
  const extended = props.extended, duration = extended ? 180 : 96;
  const state = initialState();
  state.preferences.online = false;
  state.preferences.muted = true;
  state.preferences.volume = 0;
  state.preferences.translation = true;
  state.immersive = true;
  const repo = new Repository();
  repo.read = async () => state;
  repo.save = async () => {};
  const app = new Toneply(repo), p = app.player;
  const native = p as unknown as Native;
  const root = process.dataDir;
  const epoch = performance.now(), now = () => performance.now() - epoch;
  const observing = signal<Stage>();
  let reason = "startup", interruption = "", serial = -1;
  let held = 0, minimizeMs = -1, suspendMs = -1, resuming = false;
  const events: ReturnType<typeof snapshot>[] = [];
  const ticks: { ms: number; position: number; nativeTime: number; playing: boolean }[] = [];
  let issuedMs = -1, firstMs = -1;
  let unsubscribe: (() => void) | undefined;
  cleanup(() => unsubscribe?.());

  // Never retain an AudioPlayer or a listener across the 80 s pause.
  const seen = new WeakMap<AudioPlayer, number>();
  let engines = 0;
  function engineID() {
    const player = native.player;
    if (!player) return 0;
    if (!seen.has(player)) seen.set(player, ++engines);
    return seen.get(player)!;
  }

  function windowOK(name: Stage) {
    const main = Window.get("main")?.state(), mini = Window.get("mini")?.state();
    if (windows().length !== 1 || !app.immersive() || app.desktop() || app.settings()) return false;
    if (compact(name)) return !app.main() && !main && app.mini() && !!mini?.visible &&
      !mini.minimized && app.showing() && !app.suspended();
    if (!app.main() || !main || app.mini() || mini) return false;
    if (foreground(name)) return app.mainVisible() && main.visible && !main.minimized && !app.suspended();
    return app.minimized() && main.minimized && !main.visible && !app.mainVisible() &&
      (name === "minimized" || app.suspended());
  }

  // Catch even transient interruptions without tracking each playback tick.
  effect(() => {
    const phase = p.phase(), intended = p.intended(), pref = app.prefs();
    if (app.suspended() && minimizeMs >= 0 && suspendMs < 0) suspendMs = now();
    if (app.ready() && (!pref.muted || pref.online || pref.volume !== 0 || !pref.translation ||
        app.online() || p.isCloud() || p.track()?.id !== firstPlay.id || p.problem() || app.diskError())) {
      interruption ||= "unexpected source, preferences or error";
    }
    const cursor = phase === "paused" || resuming ? p.position() : 0;
    if (resuming && cursor < held - .015) interruption ||= "resume lost position";
    const stage = observing();
    if (!stage) return;
    if (!windowOK(stage)) interruption ||= "window changed during " + stage;
    if (phase !== (paused(stage) ? "paused" : "playing") || intended === paused(stage) ||
        (paused(stage) && cursor !== held) || p.serial() !== serial) interruption ||= "interrupted " + stage;
  });

  function check(ok: unknown) {
    if (!ok || interruption) throw Error(reason);
  }
  async function until(ok: () => boolean, budget = 4500) {
    const deadline = now() + budget;
    while (!ok()) { check(!p.problem() && now() < deadline); await wait(35); }
  }
  function snapshot(name: string) {
    const main = Window.get("main")?.state(), mini = Window.get("mini")?.state();
    return {
      name, ms: now(), position: p.position(), estimated: p.estimatedTime(), duration: p.duration(),
      phase: p.phase(), intended: p.intended(), serial: p.serial(), line: p.line(), word: p.word(),
      translated: !!p.doc()?.lines[p.line()]?.translation, engine: engineID(), generation: native.generation,
      player: !!native.player, attachment: !!native.attachment, native: native.player?.state ?? "none",
      nativeTime: native.player?.currentTime ?? null, playerVisible: native.visible, lyricsVisible: native.showText,
      main: !!main?.visible, minimized: !!main?.minimized, mini: !!mini?.visible, windows: windows().length,
      lifecycle: lifecycle(), mainOpen: !!main, miniOpen: !!mini, suspended: app.suspended(),
      muted: app.prefs().muted, volume: app.prefs().volume, online: app.online(),
    };
  }
  async function save(name: string, value: unknown) {
    const path = root + "/" + name + ".json";
    await writeFile(path + ".tmp", JSON.stringify(value));
    await rename(path + ".tmp", path);
  }

  function sample(name: string, expected: Stage, engine: number) {
    const row = snapshot(name);
    events.push(row);
    const playing = !paused(expected);
    check(windowOK(expected) && row.serial === serial && row.engine === engine &&
      row.phase === (playing ? "playing" : "paused") && row.intended === playing &&
      row.playerVisible === (foreground(expected) || compact(expected)) &&
      row.lyricsVisible === foreground(expected) && Math.abs(row.duration - duration) < .1 &&
      row.muted && !row.online && !p.problem() && !app.diskError() && !row.attachment);
    if (engine) {
      check(native.playerReady && native.player?.volume === 0 && row.native === row.phase &&
        row.nativeTime !== null && Math.abs(row.nativeTime - row.position) < 1);
    } else check(!native.playerReady && !row.player);
    if (!playing) check(row.position === held);
    if (foreground(expected)) {
      // Each cue lasts four seconds; every word occupies half a second.
      const from = row.line * 4 + row.word / 2;
      check(row.translated && row.line >= 0 && row.word >= 0 && row.word < 8 &&
        row.estimated >= from - .08 && row.estimated <= from + .58);
    }
    return row;
  }

  async function observe(name: Stage, seconds: number) {
    reason = name + " window or playback state";
    const phase = paused(name) ? "paused" : "playing";
    const engine = name === "restored" ? 2 : name === "released" ? 0 : 1;
    await until(() => windowOK(name) && p.phase() === phase && (!engine || native.player?.state === phase));
    if (name === "minimized") check(!app.suspended());
    if (paused(name)) check(held > 0);
    const start = sample(name, name, engine);
    observing.set(name);
    await save(name, start);
    // The sampler stays outside this process. Sparse media checkpoints detect
    // a stall, changed player or drifting paused cursor within a long span.
    let pausedAt: number | undefined;
    const points: number[] = [];
    // Do not race the 60 s release timer. Require retention through 55 s
    // and verify that the engine is gone at both 64 s and 80 s.
    if (extended) for (let t = 5; t < seconds && t < 60; t += 5) points.push(t);
    for (const second of [...points, seconds]) {
      await wait(Math.max(0, start.ms + second * 1000 - now()));
      const end = second === seconds;
      reason = name + " at " + second + "s";
      const id = name === "idle" && end ? 0 : engine;
      const row = sample(name + (end ? "-end" : "-" + second), name, id);
      const elapsed = (row.ms - start.ms) / 1000;
      check(Math.abs(elapsed - second) < 1.2);
      if (!paused(name)) check(Math.abs(row.position - start.position - elapsed) < 1);
      else if (row.nativeTime !== null) {
        pausedAt ??= row.nativeTime;
        check(Math.abs(row.nativeTime - pausedAt) < .015);
      }
      if (end && foreground(name)) check(row.line > start.line);
    }
    observing.set(undefined);
  }

  // The only latency clock is the fresh player's real progress event. A seek
  // target echo does not qualify. Keep subsequent ticks to prove continuity.
  function resume() {
    reason = "new engine resume";
    resuming = true;
    issuedMs = now();
    p.play();
    const player = native.player;
    if (!player || player.volume !== 0 || engineID() !== 2) throw Error(reason);
    return new Promise<void>((resolve, reject) => {
      let firstAt = 0, previous = held, advances = 0, closed = false;
      function finish(error?: unknown) {
        if (closed) return;
        closed = true;
        clearTimeout(deadline);
        unsubscribe?.();
        unsubscribe = undefined;
        resuming = false;
        if (error) reject(error);
        else resolve();
      }
      const deadline = setTimeout(() => finish(Error("no sustained progress")), 8000);
      unsubscribe = player.on("progress", ({ currentTime: at }) => {
        if (closed) return;
        const ms = now(), playing = p.playing() && player.state === "playing";
        try {
          check(native.player === player && p.intended() && p.position() >= held - .015 &&
            Number.isFinite(at) && windowOK("restored") && p.serial() === serial);
          ticks.push({ ms, nativeTime: at, position: p.position(), playing });
          const elapsed = ms - issuedMs, delta = at - held;
          if (firstMs < 0) {
            if (!playing || elapsed < 12 || delta <= .015 || p.position() <= held + .015) return;
            check(delta <= elapsed / 1000 + .1);
            firstMs = ms;
            firstAt = previous = at;
            return;
          }
          check(playing && at >= previous - .015);
          if (at <= previous) return;
          previous = at;
          if (++advances >= 3 && ms - firstMs >= 950 && at - firstAt >= .8) finish();
        } catch (error) { finish(error); }
      });
    });
  }

  async function run() {
    await until(() => app.ready() && windowOK("main"));
    reason = "silent WAV and bilingual lyrics";
    p.play();
    await until(() => p.playing() && p.position() > 0 && p.line() >= 0);
    serial = p.serial();
    const lines = p.doc()?.lines;
    check(lines?.length === duration / 4 && lines.every((l, i) => l.start === i * 4 &&
      !!l.translation && l.words.length === 8 && l.words.every((word, j) => word.start === i * 4 + j / 2)));
    await observe("main", extended ? 20 : 16);
    app.openMini();
    await observe("mini", extended ? 18 : 15);
    p.pause();
    held = p.position();
    await observe("paused", extended ? 8 : 15);

    if (extended) {
      reason = "short pause must reuse the player";
      p.play();
      await until(() => p.playing() && p.position() > held + .2);
      sample("mini-resumed", "mini", 1);
      app.openMain();
      reason = "restore main before minimizing";
      await until(() => windowOK("main") && native.showText);
      sample("main-return", "main", 1);
      minimizeMs = now();
      Window.get("main")!.minimize();
      await observe("minimized", 32);
      reason = "main view not suspended after 30s";
      check(app.suspended() && suspendMs - minimizeMs >= 29500 && suspendMs - minimizeMs <= 33500);
      await observe("suspended", 15);
      p.pause();
      held = p.position();
      await observe("idle", 64);
      await observe("released", 16);
      reason = "restore paused window without automatically restarting";
      Window.get("main")!.restore();
      await until(() => windowOK("main") && native.showText);
      // Restoring only reattaches the view and realigns the lyric timeline.
      const restored = snapshot("restore-paused");
      check(!restored.player && !restored.attachment && !restored.intended && restored.position === held &&
        restored.phase === "paused" && restored.line === p.doc()?.index(held) && restored.translated &&
        restored.word === Math.floor((held - restored.line * 4) * 2));
      events.push(restored);
      await resume();
      await observe("restored", 15);
    }
    await app.flush();
    check(!interruption);
    await save("complete", {
      ...snapshot("complete"), extended, events, minimizeMs, suspendMs,
      resume: extended ? { held, issuedMs, firstMs, latencyMs: firstMs - issuedMs, ticks } : undefined,
    });
  }

  queueMicrotask(() => {
    if (platform.os !== "windows" || !root || !/[\\/]tp-perf-[0-9a-f]{32}[\\/]data$/i.test(root)) {
      Application.quit();
      return;
    }
    void run().catch(() => save("failed", { reason: interruption || reason, ms: now() }))
      .finally(() => Application.quit());
  });
  return <Shell app={app} />;
}

export function mountPerformance(extended: boolean) {
  mount(() => <WinPerformance extended={extended} />);
}
