// A separate release host, no UI tree for the queue, playback or disk writes.
// Use the real session, store effects and queue transition on every selection.
import { cleanup, signal, Text } from "nsh";
import { Window } from "nsh/desktop";
import { decodeState, encodeState, initialState, Repository } from "../src/library";
import { LocalSession } from "../src/local";
import { firstPlay } from "../src/media";
import { activeTrack, replace, select, toggleShuffle } from "../src/queue";
import { Toneply } from "../src/store";
import { Files } from "./LibraryBenchmark";

const ms = (x: number) => Math.round(x * 1000) / 1000;
const step = () => new Promise<void>(resolve => setTimeout(resolve, 0));

export function QueueBenchmark() {
  const status = signal("waiting");
  const state = initialState(), repo = new Repository();
  Object.assign(state.preferences, { online: false, muted: true, volume: 0 });
  repo.read = async () => state;
  repo.save = async () => {};
  const app = new Toneply(repo), p = app.player;
  const input = new Files(), files = new LocalSession(input);
  Object.assign(app, { files });
  const retain = files.retain.bind(files);
  let visits = 0;
  files.retain = rows => { visits++; retain(rows); };
  // Preserve import ordering without asking the media backend to decode
  // simulated files. Selection below uses the real paused transition.
  p.start = rows => p.queue.set(replace(p.queue(), rows));
  cleanup(() => app.dispose());

  async function run() {
    const tracks = 50_000;
    await app.importFiles(Array.from({ length: tracks }, (_, i) => "/queue/file-" + i + ".wav"));
    await step();
    if (app.local().length !== tracks || p.queue().entries.length !== tracks || input.stats !== tracks)
      throw Error("import");
    const prepare_calls = visits;
    const samples = [];
    for (let i = -2; i < 50; i++) {
      const q = p.queue(), index = tracks - 1 - (i + 2) * 41;
      const target = q.entries[index];
      const start = performance.now();
      p.setQueue(select(q, target.key));
      const handler_ms = ms(performance.now() - start);
      await step();
      const settled_ms = ms(performance.now() - start);
      if (p.track() !== target.track || p.phase() !== "paused" || p.intended()) throw Error("selection");
      if (i >= 0) samples.push({ index, handler_ms, settled_ms });
    }
    const snapshot = app.snapshot();
    snapshot.queue = toggleShuffle(snapshot.queue);
    const encoding = [];
    let raw = "";
    for (let i = -1; i < 20; i++) {
      await step();
      const start = performance.now();
      raw = encodeState(snapshot);
      if (i >= 0) encoding.push(ms(performance.now() - start));
    }
    const restored = decodeState(raw);
    if (activeTrack(restored.queue)?.id !== firstPlay.id || !restored.queue.shuffle ||
        restored.position !== 0 || restored.immersive || input.reads || raw.includes("local:"))
      throw Error("restoration");
    return { tracks, prepare_calls, selection_calls: visits - prepare_calls, samples, encoding,
      shuffled: snapshot.queue.pending.length, serialized_keys: JSON.parse(raw).queue.pending.length,
      bytes: new TextEncoder().encode(raw).length };
  }

  queueMicrotask(() => {
    void run().then(result => status.set("queue-data " + JSON.stringify(result)),
      e => status.set("queue-failed " + String(e)));
  });
  return <Window id="queue-bench" title="Queue measurement" activate={false} focusable={false} taskbar={false}
    defaultPosition={{ x: -12000, y: -12000 }} defaultSize={{ width: 480, height: 120 }}>
    <Text style={{ width: 450, numberOfLines: 1 }}>{status()}</Text>
  </Window>;
}
