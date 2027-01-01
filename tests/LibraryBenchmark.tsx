// Only scripts/measure-library.sh mounts this component. No picker, audio,
// native extensions or filesystem-backed media are involved.
import { List, signal, Text, View } from "nsh";
import { Application, Window } from "nsh/desktop";
import { writeFile } from "fs/promises";
import process from "process";
import { LocalSession } from "../src/local";
import { LocalSearch } from "../src/localSearch";
import type { Track } from "../src/media";

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const ms = (elapsed: number) => Math.round(elapsed * 1000) / 1000;
const pad = (i: number, digits = 2) => String(i).padStart(digits, "0");
const stem = (i: number) => "星图 Ｓｙｎｔｈ " + pad(i % 5000, 4);
// Identical stems in different folders catch a matcher keyed only by title.
const base = (i: number) => "/fixture/" + Math.floor(i / 5000) + "/" + stem(i);

class ProbeFailure extends Error {}
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new ProbeFailure(reason);
}

export class Files {
  stats = 0;
  reads = 0;
  async openFiles(): Promise<string[]> { throw Error("unexpected picker"); }
  async stat() {
    this.stats++;
    return { size: 128, isFile: () => true };
  }
  async readFile(path: string) {
    check(path.endsWith(".lrc"), "unexpected audio read");
    this.reads++;
    return new TextEncoder().encode("[00:01.00]" + path);
  }
}

export function selectedPaths(size: number) {
  const paths: string[] = [];
  for (let i = 0; i < size; i++) paths.push(base(i) + ".wav");
  for (const suffix of [".zh.lrc", ".lrc"])
    for (let i = size - 1; i >= 0; i--) paths.push(base(i) + suffix);
  return paths;
}

async function load(size: number, session: LocalSession, files: Files) {
  const paths = selectedPaths(size);
  await wait(25);

  // Include both edges of the interval. A fully blocked import has zero
  // callbacks and a max gap equal to its duration, never zero delay.
  const period = 16, ticks: number[] = [];
  const timer = setInterval(() => ticks.push(performance.now() - start), period);
  const start = performance.now();
  const batch = await session.add(paths).finally(() => clearInterval(timer));
  const elapsed = performance.now() - start;
  const gaps = [...ticks, elapsed].map((at, i) => ms(at - (ticks[i - 1] ?? 0)));
  const { tracks, warnings } = batch;
  const { stats, reads } = files;
  check(!warnings.length && tracks.length === size && !reads, "import count or eager read");
  const paired = [0, Math.floor(size / 2), size - 1];
  for (const i of paired) {
    const line = (await session.lyrics(tracks[i]))?.lines[0];
    check(tracks[i].title === stem(i) && line?.text === base(i) + ".lrc" &&
      line.translation === base(i) + ".zh.lrc", "wrong folder or lyric pairing");
  }
  check(files.reads === 6, "unexpected lyric reads");
  // Synthetic tag enrichment and verification stay outside both timings.
  for (let i = 0; i < size; i++) {
    tracks[i].artist = "风向 Air-" + pad(i % 100);
    tracks[i].album = "群岛 Vol-" + pad(Math.floor(i / 100) % 10);
  }
  return { tracks, imported: { paths: paths.length, ms: ms(elapsed), stats, paired,
    timer: { period_ms: period, callbacks: ticks.length, max_gap_ms: Math.max(...gaps), gaps_ms: gaps } } };
}

function summary(samples: { ms: number }[]) {
  const sorted = samples.map(item => item.ms).sort((a, b) => a - b);
  return { count: sorted.length, p95_ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
    max_ms: sorted[sorted.length - 1] };
}

async function search(tracks: Track[]) {
  const engine = new LocalSearch();
  check(engine.filter(tracks, " \u3000 ") === tracks, "empty query copied the list");
  // Expected positions are arithmetic properties of the fixture, independent
  // of LocalSearch's normalization, cache and term-matching implementation.
  function query(text: string, hits: number, position: (j: number) => number) {
    const start = performance.now();
    const rows = engine.filter(tracks, text);
    const elapsed = ms(performance.now() - start);
    check(rows.length === hits && rows.every((row, j) => row === tracks[position(j)]), "search order or count");
    return { query: text, hits: rows.length, ms: elapsed };
  }
  const n = tracks.length;
  const cold = query("sYnTh", n, j => j);
  const samples: ReturnType<typeof query>[] = [];
  for (let k = 0; k < 10; k++) {
    const title = 17 + k * 449, artist = 4 + k * 7;
    samples.push(query("Synth " + pad(title, 4), n / 5000, j => j * 5000 + title));
    samples.push(query("aIR-" + pad(artist), n / 100, j => j * 100 + artist));
    samples.push(query("ＶＯＬ-" + pad(k), n / 10, j => Math.floor(j / 100) * 1000 + k * 100 + j % 100));
    samples.push(query("  星图   Ａｉｒ-" + pad(artist) + "　vol-" + pad(k), n / 1000,
      j => j * 1000 + k * 100 + artist));
    samples.push(query("星图 未命中" + k, 0, j => j));
    await wait(0);
  }
  return { cold, warm: { ...summary(samples), samples } };
}

// Follow TrackTable's actual scheduling: begin on a zero-delay timer and
// leave the event loop after each incomplete slice. Record wall time as
// well as work inside the callbacks, including the first timer delay.
function scan(engine: LocalSearch, tracks: Track[], query: string) {
  const begin = performance.now();
  const next = engine.start(tracks, query);
  const slices: number[] = [];
  return new Promise<{ rows: Track[]; ms: number; slices_ms: number[] }>((resolve, reject) => {
    function step() {
      try {
        const before = performance.now();
        const rows = next();
        const end = performance.now();
        slices.push(ms(end - before));
        if (rows === null) throw new ProbeFailure("scan unexpectedly superseded");
        if (!rows) setTimeout(step, 0);
        else resolve({ rows, ms: ms(end - begin), slices_ms: slices });
      } catch (error) { reject(error); }
    }
    setTimeout(step, 0);
  });
}

async function slicedSearch(tracks: Track[], reference: Awaited<ReturnType<typeof search>>) {
  const engine = new LocalSearch();
  async function measure(expected: { query: string; hits: number }) {
    const { rows, ...timing } = await scan(engine, tracks, expected.query);
    check(rows.length === expected.hits, "sliced search mismatch");
    return { query: expected.query, hits: rows.length, ...timing };
  }
  const cold = await measure(reference.cold);
  const samples = [];
  for (const expected of reference.warm.samples) samples.push(await measure(expected));
  const cancelled = engine.start(tracks, "air-34");
  check(cancelled() === undefined, "unbounded first slice");
  const replacement = await scan(engine, tracks, "air-33 vol-09");
  check(cancelled() === null && replacement.rows.length === tracks.length / 1000 &&
    replacement.rows.every((row, j) => row === tracks[933 + j * 1000]), "superseded query changed rows");
  return { engine, sliced: { cold, warm: { ...summary(samples), samples }, superseded: true } };
}

// A separate process keeps the source records alive throughout. This avoids
// folding the first import, discarded path strings or the main list trials
// into the measured lifetime of the on-demand search cache.
async function profileIndex(dir: string, tracks: Track[]) {
  const engine = new LocalSearch();
  async function checkpoint(name: string, settleMs: number) {
    await writeFile(dir + "/mark-" + name, "1");
    await wait(settleMs);
  }
  await wait(6_000);
  await checkpoint("before", 1_500);
  await checkpoint("building", 0);
  const query = "星图 synth";
  check((await scan(engine, tracks, query)).rows.length === tracks.length, "incomplete index");
  await checkpoint("indexed", 1_500);
  engine.reset();
  await checkpoint("released", 6_000);
  await checkpoint("after", 1_500);
  // A lost cache must not lose any source records, including the final row.
  check(engine.filter(tracks, "") === tracks && tracks.at(-1)?.title === stem(tracks.length - 1), "lost tracks");
  return { tracks: tracks.length, released: true };
}

const rowHeight = 61;
const warmup = [
  ["", 0], ["vol-01", 100], ["air-18", 18], ["air-39 vol-05", 539], ["Synth 2262", 2262], ["vol-06", 600],
] as const;
// Keep all original diagnostics. Time a further 50 nonempty queries,
// alternating 2–10 title matches with much larger result sets. A new
// marker is reserved for every change, including the single-album cases.
function updates(): (readonly [string, number])[] {
  const rows: (readonly [string, number])[] = [...warmup];
  const albums = [2, 3, 4, 5, 7, 8, 9];
  const taken = new Set([...warmup.map(([, first]) => first % 64), ...albums.map(n => n * 100 % 64)]);
  let slot = 1;
  for (let i = 0; i < 50; i++) {
    if (i % 7 === 3) {
      const album = albums[Math.floor(i / 7)];
      rows.push(["vol-" + pad(album), album * 100]);
      continue;
    }
    while (taken.has(slot)) slot++;
    const n = slot++;
    switch (i % 7) {
      case 0: case 4: rows.push(["air-" + pad(n), n]); break;
      case 1: case 6: {
        const title = 64 * (i + 2) + n;
        rows.push(["Synth " + pad(title, 4), title]);
        break;
      }
      default: {
        const album = (i + 1) % 10;
        const artist = (n + 6400 - album * 100) % 64;
        rows.push(["air-" + pad(artist) + " vol-" + pad(album), album * 100 + artist]);
      }
    }
  }
  return rows;
}
// NSH recycles a cell even when its content changes. Give its text block
// a width derived from the bound track, so a recycled first row emits a
// fresh layout event. The fixed-height List and its cells stay mounted.
const marker = (track: Track) => 640 + Number(track.title.slice(-4)) % 64;
type Layout = { ms: number; row_width: number; row_height: number };
type Sample = Layout & { frame_ms: number; viewable: number };
type Change = {
  head: Track; start: number; layout?: Layout; frame?: number;
  observed?: { width: number; height: number; matched: boolean };
  finish: (result?: Sample) => void;
};

export function LibraryBenchmark({ roots }: { roots: Record<string, string> }) {
  const [arg] = Application.launch().args;
  const dir = process.dataDir;
  check((arg === "10000" || arg === "50000" || arg === "index") && dir && dir === roots[arg], "isolated host required");
  const items = signal<Track[]>([]);
  let width = 0, height = 0, viewable = 0, pending: Change | undefined;

  // onViewableItemsChange reports index ranges, not row replacements. Use
  // its last range only to confirm the list remains at the top. A range
  // update on its own is never evidence that the new content was laid out.
  function awaitFrame() {
    const change = pending, layout = change?.layout;
    if (!change || !layout || change.frame !== undefined || !viewable || !height ||
        viewable !== Math.min(items().length, Math.ceil(height / rowHeight))) return;
    change.frame = requestAnimationFrame(() => {
      if (change !== pending || items()[0]?.id !== change.head.id || !viewable) return;
      change.finish({ ...layout, frame_ms: ms(performance.now() - change.start), viewable });
    });
  }

  function rowLayout(track: Track, index: number, w: number, h: number) {
    const at = performance.now(), change = pending;
    if (!change || change.layout || index !== 0) return;
    change.observed = { width: w, height: h, matched: track.id === change.head.id };
    if (!change.observed.matched || w !== marker(change.head) || h !== rowHeight) return;
    change.layout = { ms: ms(at - change.start), row_width: w, row_height: h };
    awaitFrame();
  }

  async function listCallbacks(engine: LocalSearch, tracks: Track[]) {
    const samples: (Sample & { query: string; hits: number; first: number; query_frame_ms: number })[] = [];
    const widths = new Set<number>();
    for (const [query, first] of updates()) {
      const beforeQuery = performance.now();
      const rows = query ? (await scan(engine, tracks, query)).rows : tracks;
      const head = rows[0];
      check(head === tracks[first] && !widths.has(marker(head)), "ambiguous list update");
      widths.add(marker(head));
      let missing = "";
      let observed: Change["observed"];
      const result = await new Promise<Sample | undefined>(resolve => {
        const timeout = setTimeout(() => finish(), 3000);
        function finish(value?: Sample) {
          clearTimeout(timeout);
          if (!value) {
            observed = pending?.observed;
            missing = !pending?.layout ? "row-layout" : pending.frame === undefined ? "viewport" : "frame";
            if (pending?.frame !== undefined) cancelAnimationFrame(pending.frame);
          }
          pending = undefined;
          resolve(value);
        }
        // Filtering and fixture checks are outside the measured interval.
        pending = { head, finish, start: performance.now() };
        items.set(rows);
      });
      if (!result) return { status: "callback-timeout", width, height, samples, missing: query,
        waiting_for: missing, viewable, expected_width: marker(head), observed };
      samples.push({ query, hits: rows.length, first, ...result, query_frame_ms: ms(performance.now() - beforeQuery) });
    }
    const frames = summary(samples.map(sample => ({ ms: sample.frame_ms })));
    const queries = summary(samples.slice(warmup.length).map(sample => ({ ms: sample.query_frame_ms })));
    return { status: "ok", width, height, ...summary(samples), queries,
      frame_p95_ms: frames.p95_ms, frame_max_ms: frames.max_ms, samples };
  }

  async function run() {
    const size = arg === "index" ? 50_000 : Number(arg), files = new Files(), session = new LocalSession(files);
    try {
      const { tracks, imported } = await load(size, session, files);
      if (arg === "index") return await profileIndex(dir!, tracks);
      const reference = await search(tracks);
      const { engine, sliced } = await slicedSearch(tracks, reference);
      const list = await listCallbacks(engine, tracks);
      return { tracks: size, imported, ...reference, sliced, list };
    } finally {
      session.dispose();
    }
  }
  queueMicrotask(() => void run().then(
    result => writeFile(dir + "/result.json", JSON.stringify(result)),
    error => writeFile(dir + "/result.json", JSON.stringify({
      error: error instanceof ProbeFailure ? error.message : "library probe runtime failure",
    })),
  ).finally(() => Application.quit()));

  return <Window id="library-bench" title="Library benchmark" activate={false} focusable={false}
    transparent taskbar={false} pointerEvents="none" shadow={false} frame="none" defaultSize={{ width: 720, height: 680 }}>
    <View style={{ flex: 1, opacity: 0 }}>
      <List each={items()} keyExtractor={(item, i) => item.id + "/" + i} estimatedItemSize={rowHeight} style={{ flex: 1 }}
        onLayout={({ bounds }) => { width = bounds.size.width; height = bounds.size.height; awaitFrame(); }}
        onViewableItemsChange={({ viewableItems }) => {
          viewable = viewableItems.some(t => t.isViewable && t.index === 0) ? viewableItems.length : 0;
          awaitFrame();
        }}>
        {(track, index) => <View style={{ height: rowHeight, alignItems: "flex-start" }}>
          <View testID={index() === 0 ? "first-" + track().id : undefined}
            style={{ width: index() === 0 ? marker(track()) : 712, height: rowHeight }}
            onLayout={({ bounds }) => rowLayout(track(), index(), bounds.size.width, bounds.size.height)}>
            <Text>{track().title}</Text>
            <Text>{track().artist + " · " + track().album}</Text>
          </View>
        </View>}
      </List>
    </View>
  </Window>;
}
