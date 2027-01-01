import { AudioPlayer, cleanup, platform, signal, Text, View } from "nsh";
import { Playback } from "../src/playback";
import type { Track } from "../src/media";

type Mode = "direct" | "retry" | "errors" | "switch" | "offline";
type Props = { base: string; mode: Mode; seconds: number };
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const track = (name: string): Track => ({
  id: "sample-open:" + name, title: "Silent " + name, artist: "", album: "", duration: 0,
});

class ProbeFailure extends Error {}
function check(ok: unknown, label: string): asserts ok {
  if (!ok) throw new ProbeFailure(label);
}

// NSH frees the Rust value on dispose(). The wrapper then rejects reads.
function released(engine: AudioPlayer) {
  try { void engine.state; return false; } catch { return true; }
}

// Only the resolver and the surrounding application are test doubles. Keep
// production playback, including its cancellation, retry and history policy.
export function StreamProbe({ base, mode, seconds }: Props) {
  const label = signal("START " + mode);
  const selected = track("current"), slow = track("retired");
  const engines: AudioPlayer[] = [], history: string[] = [], errors: string[] = [];
  const expected = mode === "retry" || mode === "errors" || mode === "switch" ? 2 : 1;
  const target = seconds - 3;
  let stale: { signal: AbortSignal; finish: () => void } | undefined;
  let attempts = 0, loads = 0, ends = 0, advances = 0, unexpected = "";
  let online = true, closed = false, seeking = false, resumed = false, echo = false, last = 0;
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);

  function reject(reason: string): never { unexpected = reason; throw new ProbeFailure(reason); }
  const p = new Playback({
    online: () => online, volume: () => 0, offset: () => 0, checkpoint() {},
    async open() { return reject("local file"); },
    async lyrics() { return reject("local lyrics"); },
    async loadCloudLyrics() { return reject("remote lyrics"); },
    started(t) {
      if (t.id !== selected.id || !(p.position() > 0) || !p.playing()) unexpected = "premature history";
      history.push(t.id);
    },
    async resolve(t, signal) {
      if (++attempts > expected || !online || signal.aborted) return reject("excess resolution");
      if (mode === "switch" && attempts === 1 && t.id === slow.id) {
        // Deliberately resolve after cancellation. The stale URL must never
        // reach a native engine, let alone the HTTP listener.
        return new Promise<{ url: string }>(resolve => {
          stale = { signal, finish: () => resolve({ url: base + "/stale.wav" }) };
        });
      }
      if (t.id !== selected.id) return reject("wrong track");
      const missing = mode === "errors" || (mode === "retry" && attempts === 1);
      return { url: base + (missing ? "/missing-" + attempts : "/ready") + ".wav" };
    },
    makePlayer(url, volume) {
      if (volume !== 0 || !url.startsWith(base + "/") || url.endsWith("/stale.wav"))
        return reject("invalid player source or gain");
      // Observe the real events before completion retires the native handle.
      const player = new AudioPlayer(url, { volume });
      engines.push(player);
      player.on("load", () => { loads++; });
      player.on("end", () => { ends++; });
      player.on("error", e => { errors.push(e.code); });
      player.on("progress", ({ currentTime }) => {
        if (seeking && Math.abs(currentTime - target) < .16) echo = true;
        if (resumed && currentTime > target + .2 && currentTime < seconds - .05 && currentTime > last + .04) {
          advances++;
          last = currentTime;
        }
      });
      return player;
    },
  });
  const state = p as unknown as { player?: AudioPlayer; streamRequest?: AbortController };

  async function until(ready: () => boolean, what: string) {
    while (!ready()) {
      check(!closed && !unexpected && p.phase() !== "error" && elapsed() < 34000, unexpected || what);
      await wait(25);
    }
  }
  function retained() {
    return !!state.player || !!state.streamRequest || engines.some(engine => !released(engine));
  }
  async function run() {
    check(/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{32}$/.test(base) && seconds === 64, "fixture origin");
    if (mode === "switch") {
      p.start([slow, selected]);
      await until(() => !!stale, "missing resolution");
      p.next();
      check(stale?.signal.aborted, "old request not canceled");
    } else p.start([selected]);

    if (mode === "errors") {
      await until(() => p.phase() === "error", "missing failure");
      await wait(450);
      check(p.issue() === "interrupted" && !p.intended() && !p.synced() && !p.position(), "retry limit");
      check(!loads && !history.length && errors.length === 2 && !retained(), "error cleanup");
    } else {
      await until(() => p.playing() && p.position() >= .55 && !!history.length, "no initial progress");
      const player = state.player;
      check(player && player.state === "playing" && player.volume === 0 && player.currentTime > 0, "engine");
      check(loads === 1 && p.synced() && p.seekable() && Math.abs(p.duration() - seconds) <= .25, "metadata");
      check(errors.length === (mode === "retry" ? 1 : 0), "unexpected native error");
      if (mode === "retry") check(released(engines[0]), "failed player retained");
      if (mode === "direct") {
        p.pause();
        await until(() => p.phase() === "paused" && player.state === "paused", "pause");
        await wait(100);
        const at = player.currentTime, cursor = p.position();
        await wait(350);
        check(!p.intended() && p.position() === cursor && Math.abs(player.currentTime - at) < .12, "pause drift");
        seeking = true;
        p.seek(target);
        await until(() => echo && Math.abs(p.position() - target) < .16, "seek");
        check(!p.intended() && state.player?.state === "paused", "seek resumed unexpectedly");
        const began = elapsed();
        resumed = true;
        p.play();
        await until(() => p.phase() === "ended", "natural end");
        // Both native backends can echo a seek without decoding another frame.
        check(advances >= 2 && elapsed() - began > 1800, "seek echo without advancing clock");
        check(ends === 1 && Math.abs(p.position() - seconds) < .25 && !p.intended() && !retained(), "end cleanup");
      } else if (mode === "switch") {
        const before = p.position();
        stale!.finish();
        await until(() => p.position() > before + .3, "new clock stopped");
        check(state.player === player && p.track()?.id === selected.id && p.playing(), "old track returned");
      } else if (mode === "offline") {
        online = false;
        p.connectionChanged();
        const at = p.position();
        check(p.phase() === "paused" && !p.intended() && !p.synced() && !retained(), "offline release");
        await wait(450);
        check(p.position() === at, "late offline progress");
        p.play();
        check(p.issue() === "offline" && !p.intended() && !retained(), "offline restart");
        online = true;
        p.connectionChanged();
        await wait(200);
        check(!p.problem() && p.phase() === "paused" && !p.intended() && p.position() === at, "auto-resume");
      }
      check(history.length === 1 && history[0] === selected.id, "history");
    }
    check(!unexpected && attempts === expected && engines.length === (mode === "switch" ? 1 : expected),
      unexpected || "attempts");
    p.dispose();
    check(!retained(), "retained engine");
    return "resolve=" + attempts + " load=" + loads + " history=" + history.length +
      " seekTicks=" + advances + " end=" + ends + " errors=" + (errors.join(",") || "none") + " ms=" + elapsed();
  }

  const timer = setTimeout(() => {
    void run().then(result => {
      if (!closed) label.set("PASS " + platform.os + " " + mode + " " + result);
    }, error => {
      if (closed) return;
      p.dispose();
      label.set("FAIL " + mode + " " + (error instanceof ProbeFailure ? error.message : "unexpected error") +
        " phase=" + p.phase() + " issue=" + (p.issue() ?? "none") + " resolve=" + attempts + " ms=" + elapsed());
    });
  }, 50);
  cleanup(() => { closed = true; clearTimeout(timer); p.dispose(); });
  return <View class="flex-1"><Text>{label()}</Text></View>;
}
