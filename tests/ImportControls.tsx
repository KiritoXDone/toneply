// Mounted only by scripts/measure-import-controls.py in an isolated release
// test host. Keep the player's buttons, queue, media clock and backend intact.
import { cleanup, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { Shell } from "../src/Desktop";
import { initialState, Repository } from "../src/library";
import { LocalSession } from "../src/local";
import { Toneply } from "../src/store";
import { Files, selectedPaths } from "./LibraryBenchmark";

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const rounded = (ms: number) => Math.round(ms * 1000) / 1000;

class MutedRepository extends Repository {
  override async read() {
    const state = initialState();
    Object.assign(state.preferences, { online: false, muted: true, volume: 0 });
    return state;
  }
  override async save() {}
}

export function ImportControls() {
  const app = new Toneply(new MutedRepository());
  const player = app.player;
  const paths = selectedPaths(50_000), files = new Files();
  const mode = signal("idle"), ack = signal("waiting");
  let active = false, scanning = false, stop = false, live = true;
  let sequence = 0, batches = 0;

  // Run one batch at a time on the same JS event loop as playback. An
  // acknowledgement must observe an active add() and a later stat call.
  async function load() {
    stop = false;
    active = true;
    mode.set("starting");
    const started = performance.now();
    try {
      while (!stop && live) {
        if (performance.now() - started > 60_000) throw Error("load timeout");
        const session = new LocalSession(files);
        try {
          scanning = true;
          const batch = await session.add(paths);
          if (batch.tracks.length !== 50_000 || batch.warnings.length !== 0 || files.reads !== 0)
            throw Error("unexpected import");
          batches++;
          if (mode() === "starting") mode.set("scanning");
        } finally {
          scanning = false;
          session.dispose();
        }
      }
      mode.set("idle");
    } catch { mode.set("failed"); }
    finally { active = false; }
  }

  // Space starts on key-down and pauses on key-up. Record the command
  // actually dispatched by each path, including any duplicate invocation.
  const down = app.pressSpace.bind(app), up = app.releaseSpace.bind(app);
  const toggle = player.toggle.bind(player), pause = player.pause.bind(player);
  let key = false;
  function keyboard(action: () => void) {
    key = true;
    try { action(); } finally { key = false; }
  }
  app.pressSpace = () => keyboard(down);
  app.releaseSpace = () => keyboard(up);
  player.toggle = () => measure(toggle);
  player.pause = () => key ? measure(pause) : pause();
  function measure(command: () => void) {
    const input = key ? "space" : "button";
    const previous = player.intended(), during = scanning;
    const serial = ++sequence;
    const initial = files.stats, startPosition = player.position();
    const received = Date.now();
    const at = performance.now();
    command();
    const elapsed = performance.now() - at;
    if (previous === player.intended() || !app.prefs().muted || active !== during) {
      ack.set("invalid toggle");
      return;
    }
    // Record a subsequent application frame separately from the driver's
    // button observation. Never use an accessibility label as proof of audio.
    requestAnimationFrame(async () => {
      const frame = performance.now() - at;
      let state = -1, progress = 0;
      while (live) {
        const elapsed = performance.now() - at;
        if (elapsed > 4000 || serial !== sequence || player.phase() === "error") {
          ack.set("invalid progress");
          return;
        }
        const advance = (player.position() - startPosition) * 1000;
        if (state < 0 && (previous ? player.phase() === "paused" : player.playing() && advance > 15)) {
          state = elapsed;
          progress = previous ? 0 : advance;
        }
        // Early in an import the app is grouping filenames. Wait for a
        // later stat as proof of load, without adding this to state_ms.
        if (state >= 0 && (!during || files.stats > initial)) break;
        await wait(10);
      }
      if (!live) return;
      const confirmed = performance.now() - at;
      if (Math.abs(Date.now() - received - confirmed) > 3 || (previous && player.phase() !== "paused")) {
        ack.set("invalid clock or pause");
        return;
      }
      if (active !== during || scanning !== during || previous === player.intended() || player.playing() === previous ||
          (during && files.stats <= initial) || (!during && files.stats !== initial)) {
        ack.set("invalid interval");
        return;
      }
      ack.set("sample-" + serial + " " + JSON.stringify({
        action: previous ? "pause" : "play", loaded: during, before: initial, after: files.stats,
        input, received, batches, handler_ms: rounded(elapsed), frame_ms: rounded(frame),
        state_ms: rounded(state), confirmed_ms: rounded(confirmed), advance_ms: rounded(progress),
      }));
    });
  }
  cleanup(() => { live = false; stop = true; });
  return <>
    <Shell app={app} />
    <Window id="probe" title="Measurement" activate={false} focusable={false} taskbar={false}
      defaultPosition={{ x: -12000, y: -12000 }} defaultSize={{ width: 480, height: 120 }}>
      <View>
        <Text testID="load" onPress={() => {
          if (active) { stop = true; mode.set("stopping"); }
          else void load();
        }}>{"mode-" + mode()}</Text>
        <Text>{ack()}</Text>
      </View>
    </Window>
  </>;
}
