import { platform, signal, type AudioPlayer, type AudioPlayerState, type AudioBuffering,
  type AudioErrorInfo, type AudioLoad, type AudioProgress } from "nsh";
import { expect, test } from "nsh/test";
import { SourceError, notices, type Excerpt, type Stream } from "./audioSource";
import { LyricDocument } from "./lyrics";
import { firstPlay, type Track } from "./media";
import { Playback } from "./playback";
import { blankQueue, move, replace } from "./queue";

const track = (n: number): Track => ({ ...firstPlay, title: "样本 " + n, duration: 70, id: "netease:" + n });
const opaque = { ...track(1), id: "netease-open:abc/3+=" };
const local = { ...track(2), id: "local:fixture" };
const lines = () => new LyricDocument("[00:01.00]一\n[00:03.30]二\n[00:07.12]三");
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

function pending<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

type Listeners = {
  load(info: AudioLoad): void;
  progress(info: AudioProgress): void;
  error(info: AudioErrorInfo): void;
  buffer(info: AudioBuffering): void;
  end(): void;
};

// NSH posts events asynchronously. Keep old callbacks callable after disposal
// so each test can deliver an already queued event from a superseded player.
class FakeAudioPlayer implements AudioPlayer {
  state: AudioPlayerState = "idle";
  duration = NaN;
  currentTime = 0;
  rate = 1;
  loop = false;
  preloads = 0;
  plays = 0;
  pauses = 0;
  disposals = 0;
  readonly seeks: number[] = [];
  readonly listeners: Partial<Listeners> = {};
  waitForPlay?: Promise<void>;
  constructor(readonly url: string, public volume: number) {}
  on<K extends keyof Listeners>(event: K, callback: Listeners[K]) {
    this.listeners[event] = callback;
    return () => { delete this.listeners[event]; };
  }
  preload() { this.preloads++; this.state = "loading"; }
  play() { this.plays++; this.state = "playing"; return this.waitForPlay ?? Promise.resolve(); }
  pause() { this.pauses++; this.state = "paused"; }
  seek(to: number) { this.seeks.push(to); this.currentTime = to; }
  dispose() { this.disposals++; }
  [Symbol.dispose]() { this.dispose(); }

  load(duration = 70) { this.duration = duration; this.listeners.load!({ duration }); }
  tick(currentTime: number) {
    this.currentTime = currentTime;
    this.listeners.progress!({ currentTime, duration: this.duration });
  }
  buffer(buffering: boolean) {
    this.state = buffering ? "loading" : "playing";
    this.listeners.buffer!({ buffering });
  }
  error(code = "network") {
    this.state = "idle";
    this.listeners.error!({ code, message: "private diagnostic" });
  }
  end() { this.state = "ended"; this.listeners.end!(); }
}

// Scoped to one sequential nsh/test case. Both the seek guard and scheduled
// work use this clock, so no test depends on OS scheduling or wall time.
function manualClock() {
  const saved = { performance, setTimeout, clearTimeout };
  let now = 0, serial = 0;
  const timers = new Map<number, { due: number; fire(): void }>();
  globalThis.performance = { now: () => now };
  globalThis.setTimeout = (fn, delay = 0, ...args) => {
    timers.set(++serial, { due: now + delay, fire: () => fn(...args) });
    return serial;
  };
  globalThis.clearTimeout = id => { if (id !== undefined) timers.delete(id); };
  return {
    advance(ms: number) {
      const target = now + ms;
      for (let count = 0; count < 1000; count++) {
        const first = [...timers].sort((a, b) => a[1].due - b[1].due)[0];
        if (!first || first[1].due > target) { now = target; return; }
        timers.delete(first[0]);
        now = first[1].due;
        first[1].fire();
      }
      throw Error("runaway playback timer");
    },
    restore() { Object.assign(globalThis, saved); },
  };
}

type Request<T> = ReturnType<typeof pending<T>> & { track: Track; signal: AbortSignal };
type Attachment = { url: string; release(): void };
function session(advance: (ms: number) => void) {
  const streams: Request<Stream>[] = [], lyrics: Request<LyricDocument | undefined>[] = [];
  const opens: ReturnType<typeof pending<Attachment>>[] = [], heard: string[] = [];
  const players: FakeAudioPlayer[] = [], offset = signal(0);
  const controls = { online: true, gain: 0.4, commands: 0, cancelled: 0, commits: 0, outside: 0 };
  function ask<T>(requests: Request<T>[], track: Track, signal: AbortSignal) {
    const request = { ...pending<T>(), track, signal };
    requests.push(request);
    return request.promise;
  }
  const p = new Playback({
    open: () => { const call = pending<Attachment>(); opens.push(call); return call.promise; },
    cancelOpen: () => { controls.cancelled++; },
    lyrics: async () => undefined,
    loadCloudLyrics: (t, s) => ask(lyrics, t, s),
    resolve: (t, s) => ask(streams, t, s),
    makePlayer: (url, volume) => {
      const player = new FakeAudioPlayer(url, volume);
      players.push(player);
      return player;
    },
    volume: () => controls.gain, offset, online: () => controls.online,
    started: t => heard.push(t.id), checkpoint: () => { controls.commits++; },
    outsideExcerpt: () => { controls.outside++; },
    userCommand: () => { controls.commands++; },
  });
  // Opening the lyric view before choosing a fixture must never load the demo.
  p.restore(blankQueue(), 0);
  async function resolve(preview?: Excerpt) {
    const index = streams.length - 1;
    streams[index].resolve({ url: "fixture:" + index, preview });
    await flush();
    return players.at(-1)!;
  }
  async function start(tracks = [track(1)], preview?: Excerpt) {
    p.start(tracks);
    const player = await resolve(preview);
    player.load(preview ? preview.end - preview.start : 70);
    await flush();
    return player;
  }
  return { p, players, streams, lyrics, opens, controls, heard, offset, advance, start, resolve };
}

function scenario(name: string, body: (h: ReturnType<typeof session>) => Promise<void>) {
  test(name, async () => {
    const clock = manualClock();
    try {
      const h = session(clock.advance);
      try { await body(h); }
      finally { h.p.dispose(); }
    } finally { clock.restore(); }
  });
}

scenario("remote history requires advancing media time, once per play through stalls and resume", async h => {
  const { p, streams, heard } = h;
  p.start([opaque]);
  expect(streams[0].track.id).toBe(opaque.id);
  expect(p.seekable()).toBe(false);
  const a = await h.resolve();
  expect([a.preloads, a.plays]).toEqual([1, 0]);
  a.tick(4);
  expect(p.position()).toBe(0);
  a.load(68);
  await flush();
  expect([p.synced(), p.seekable(), p.duration(), a.plays]).toEqual([true, true, 68, 1]);
  a.tick(0);
  a.tick(NaN);
  a.buffer(true);
  expect(p.phase()).toBe("waiting");
  a.buffer(false);
  expect(p.phase()).toBe("playing");
  p.seek(8);
  a.tick(8);
  h.advance(100);
  a.tick(0.25);
  expect(heard).toEqual([]);
  a.tick(8.1);
  expect(heard).toEqual([opaque.id]);
  p.pause();
  p.play();
  await flush();
  a.buffer(true);
  a.buffer(false);
  a.tick(8.2);
  expect(heard).toEqual([opaque.id]);
  expect(streams.length).toBe(1);
});

scenario("restoring a queue is silent until play and waits for the native duration before seeking", async h => {
  const { p, streams, lyrics, heard } = h;
  p.visibility(true, true);
  p.restore(replace(blankQueue(), [track(9)]), 12);
  expect([streams.length, lyrics.length, p.position(), p.phase()]).toEqual([0, 0, 12, "paused"]);
  p.seek(23);
  expect(p.position()).toBe(12);
  p.play();
  expect(lyrics.length).toBe(1);
  const a = await h.resolve();
  expect(a.seeks).toEqual([]);
  a.load();
  await flush();
  expect(a.seeks).toEqual([12]);
  a.tick(12);
  expect(heard).toEqual([]);
  h.advance(250);
  a.tick(12.25);
  expect(heard).toEqual(["netease:9"]);
});

scenario("going offline aborts both requests and enabling access never starts playback", async h => {
  const { p, streams, lyrics, controls, players, heard } = h;
  p.visibility(true, true);
  p.start([track(4)]);
  controls.online = false;
  p.connectionChanged();
  expect([streams[0].signal.aborted, lyrics[0].signal.aborted]).toEqual([true, true]);
  streams[0].resolve({ url: "fixture:late" });
  lyrics[0].resolve(lines());
  await flush();
  expect([players.length, p.intended(), p.lyricState()]).toEqual([0, false, "empty"]);
  p.play();
  expect(p.issue()).toBe("offline");
  expect(p.problem()).toBe(notices.offline);
  controls.online = true;
  p.connectionChanged();
  expect([p.phase(), p.issue(), p.problem()]).toEqual(["paused", undefined, ""]);
  expect([streams.length, lyrics.length]).toEqual([1, 1]);
  p.play();
  const a = await h.resolve();
  a.load();
  lyrics[1].resolve(lines());
  await flush();
  a.tick(3.4);
  expect(p.line()).toBe(1);
  controls.online = false;
  p.connectionChanged();
  expect([p.phase(), p.position(), a.disposals, p.synced(), p.doc()]).toEqual(["paused", 3.4, 1, false, undefined]);
  a.error();
  a.end();
  controls.online = true;
  p.connectionChanged();
  expect(streams.length).toBe(2);
  expect(heard).toEqual(["netease:4"]);
});

scenario("disconnect invalidates pending audio and lyrics but keeps an explicitly attached document", async h => {
  const { p, lyrics, streams } = h;
  p.visibility(true, true);
  p.start([opaque]);
  p.disconnect();
  expect([streams[0].signal.aborted, lyrics[0].signal.aborted]).toEqual([true, true]);
  p.ensureLyrics();
  expect(lyrics.length).toBe(1);
  p.play();
  const own = lines();
  p.useLyrics(own);
  expect(lyrics[1].signal.aborted).toBe(true);
  const a = await h.resolve();
  a.load();
  a.tick(4);
  p.disconnect();
  lyrics[1].resolve(new LyricDocument("[00:01]late"));
  await flush();
  expect(p.doc()).toBe(own);
  expect([p.line(), p.word()]).toEqual([-1, -1]);
  expect([a.disposals, p.intended(), p.phase(), p.synced()]).toEqual([1, false, "paused", false]);
});

scenario("replaced, paused and disposed requests ignore out-of-order successes and failures", async h => {
  const { p, streams, players, heard } = h;
  p.start([track(1), track(2)]);
  p.next();
  p.pause();
  p.play();
  expect(streams.map(s => s.signal.aborted)).toEqual([true, true, false]);
  const a = await h.resolve();
  streams[0].reject(new SourceError("unavailable"));
  streams[1].resolve({ url: "fixture:old" });
  await flush();
  expect([players.length, a.url, p.phase(), p.problem()]).toEqual([1, "fixture:2", "loading", ""]);
  p.pause();
  a.load();
  a.error();
  a.end();
  expect([a.disposals, a.plays, p.phase(), p.synced()]).toEqual([1, 0, "paused", false]);
  p.play();
  p.dispose();
  expect(streams[3].signal.aborted).toBe(true);
  streams[3].resolve({ url: "fixture:disposed" });
  await flush();
  expect([players.length, heard.length]).toEqual([1, 0]);
});

scenario("old play acknowledgements, progress, errors and ends cannot reclaim a new track", async h => {
  const { p, streams, heard } = h;
  p.start([track(8), track(9)]);
  const a = await h.resolve(), wait = pending<void>();
  a.waitForPlay = wait.promise;
  a.load();
  p.next();
  const b = await h.resolve();
  b.load(72);
  b.tick(7);
  wait.resolve();
  await flush();
  a.load(2);
  a.tick(69);
  a.buffer(true);
  a.error();
  a.end();
  expect([p.track()?.id, p.position(), p.duration(), p.phase()]).toEqual(["netease:9", 7, 72, "playing"]);
  expect([a.disposals, b.disposals, streams.length, p.problem()]).toEqual([1, 0, 2, ""]);
  expect(heard).toEqual(["netease:9"]);
});

scenario("a late play acknowledgement cannot undo a pause or write history", async h => {
  const { p, heard } = h;
  p.start([track(1)]);
  const a = await h.resolve(), wait = pending<void>();
  a.waitForPlay = wait.promise;
  a.load();
  p.pause();
  a.state = "playing";
  wait.resolve();
  await flush();
  expect([p.phase(), p.intended(), a.state, a.pauses]).toEqual(["paused", false, "paused", 2]);
  a.tick(4);
  expect([p.position(), heard.length]).toEqual([0, 0]);
});

scenario("a failed stream is refreshed once at its confirmed clock and only manual retry resets the budget", async h => {
  const { p, streams, heard } = h;
  const a = await h.start();
  a.tick(19);
  a.error();
  a.error();
  expect([a.disposals, p.position(), p.synced(), streams.length]).toEqual([1, 19, false, 2]);
  const b = await h.resolve();
  b.load();
  await flush();
  expect(b.seeks).toEqual([19]);
  h.advance(250);
  b.tick(19.25);
  b.error();
  expect([b.disposals, p.issue(), p.intended(), streams.length]).toEqual([1, "interrupted", false, 2]);
  expect(p.problem()).toBe(notices.interrupted);
  expect(heard).toEqual(["netease:1"]);
  p.retry();
  const c = await h.resolve();
  c.load();
  expect(c.seeks).toEqual([19.25]);
  c.error();
  expect([streams.length, p.issue(), p.problem()]).toEqual([4, undefined, ""]);
});

scenario("preload and repeated buffering expire on bounded deadlines without a retry loop", async h => {
  const { p, streams, heard, advance } = h;
  p.start([opaque]);
  const a = await h.resolve();
  advance(14999);
  expect(streams.length).toBe(1);
  advance(1);
  expect([streams.length, a.disposals]).toEqual([2, 1]);
  const b = await h.resolve();
  b.load();
  await flush();
  b.tick(1);
  b.buffer(true);
  advance(14000);
  b.buffer(true);
  advance(999);
  expect([p.position(), p.phase()]).toEqual([1, "waiting"]);
  advance(1);
  expect([p.phase(), p.issue(), b.disposals, streams.length]).toEqual(["error", "interrupted", 1, 2]);
  advance(60000);
  expect(streams.length).toBe(2);
  expect(heard).toEqual([opaque.id]);
});

scenario("a resolved play without samples times out, resumed data disarms the stall and pause cancels it", async h => {
  const { p, advance, streams, heard } = h;
  const a = await h.start();
  advance(900);
  expect([p.phase(), heard.length]).toEqual(["waiting", 0]);
  advance(14100);
  expect([streams.length, a.disposals]).toEqual([2, 1]);
  const b = await h.resolve();
  b.load();
  await flush();
  b.buffer(true);
  advance(14500);
  b.buffer(false);
  b.tick(2);
  advance(600);
  expect([p.phase(), p.issue()]).toEqual(["playing", undefined]);
  b.buffer(true);
  p.pause();
  advance(60000);
  expect([p.phase(), streams.length, b.disposals]).toEqual(["paused", 2, 0]);
});

scenario("play rejection and duplicate player errors share the same one-refresh budget", async h => {
  const { p, streams, heard } = h;
  p.start([opaque]);
  const a = await h.resolve(), wait = pending<void>();
  a.waitForPlay = wait.promise;
  a.load();
  a.error();
  wait.reject(Error("private diagnostic"));
  await flush();
  expect(streams.length).toBe(2);
  const b = await h.resolve();
  b.waitForPlay = Promise.reject(Error("another private diagnostic"));
  b.load();
  await flush();
  expect([streams.length, p.issue(), p.problem(), heard.length]).toEqual([2, "interrupted", notices.interrupted, 0]);
});

scenario("resolver errors are safe, actionable and never automatically retried", async h => {
  const { p, streams, players } = h;
  for (const reason of ["setup", "signIn", "expired", "denied", "unmatched", "unavailable", "limit", "network"] as const) {
    p.start([track(7)]);
    const request = streams.at(-1)!;
    request.reject(reason === "network" ? Error("private response body") : new SourceError(reason));
    await flush();
    expect([p.phase(), p.issue(), p.problem(), p.intended()]).toEqual(["error", reason, notices[reason], false]);
    expect(streams.at(-1)).toBe(request);
  }
  expect(players.length).toBe(0);
});

scenario("invalid previews never open a player or authorize a substitute full track", async h => {
  const { p, players, streams, heard } = h;
  for (const clip of [
    { start: -1, end: 4 }, { start: 4, end: 4 }, { start: 5, end: 4 },
    { start: NaN, end: 6 }, { start: 2, end: Infinity }, { start: 1, end: 86401 },
  ]) {
    p.start([opaque]);
    streams.at(-1)!.resolve({ url: "fixture:invalid", preview: clip });
    await flush();
    expect([p.issue(), players.length]).toEqual(["format", 0]);
  }
  p.start([opaque]);
  const a = await h.resolve({ start: 12, end: 22 });
  expect([p.duration(), p.seekable()]).toEqual([10, false]);
  a.load(70);
  expect([p.issue(), a.plays, a.disposals, heard.length]).toEqual(["denied", 0, 1, 0]);
  expect(p.synced()).toBe(false);
});

scenario("invalid media duration and decoder rejection stop without asking for another URL", async h => {
  for (const value of [NaN, Infinity, 0, -1, "decode", "not-supported"]) {
    h.p.start([opaque]);
    const a = await h.resolve();
    const count = h.streams.length;
    if (typeof value === "number") a.load(value);
    else a.error(value);
    expect([h.p.issue(), h.p.problem(), h.streams.length]).toEqual(["format", notices.format, count]);
    expect([a.plays, a.disposals, h.heard.length]).toEqual([0, 1, 0]);
  }
});

scenario("preview clock is relative, lyric timing is absolute and line loops are clipped at both ends", async h => {
  const { p, lyrics, controls, offset } = h;
  const doc = new LyricDocument("[00:29]A\n[00:31]B<00:32>C\n[00:34]D\n[00:38]E");
  const clip = { start: 30, end: 35 };
  offset.set(0.5);
  p.visibility(true, true);
  p.start([opaque]);
  lyrics[0].resolve(doc);
  const a = await h.resolve(clip);
  expect([p.doc(), p.line(), p.word()]).toEqual([doc, -1, -1]);
  a.load(5);
  await flush();
  p.pause();
  expect([p.line(), p.duration(), p.adjustment(), p.offset()]).toEqual([0, 5, 0.5, 30.5]);
  p.toggleLoop();
  expect(p.loop()).toEqual({ start: 0, end: 0.5 });
  p.seekLine(doc.lines[0]);
  p.seekLine(doc.lines[3]);
  p.seekLine(doc.lines[2], 35.5);
  expect([controls.outside, p.intended(), a.seeks.length]).toEqual([3, false, 0]);
  p.jumpLine(1);
  expect([p.position(), p.line(), p.word(), p.loop()]).toEqual([0.5, 1, 0, undefined]);
  p.seekLine(doc.lines[1], doc.lines[1].words[1].start, false);
  expect([p.position(), p.word()]).toEqual([1.5, 1]);
  p.jumpLine(1);
  p.toggleLoop();
  expect(p.loop()).toEqual({ start: 3.5, end: 5 });
  expect(a.seeks).toEqual([0.5, 1.5, 3.5]);
  offset.set(-0.5);
  p.realign();
  expect([p.offset(), p.adjustment(), p.line(), p.loop()]).toEqual([29.5, -0.5, 1, undefined]);
});

scenario("refreshing a different excerpt clears the old cursor, loop and original-song offset", async h => {
  const { p } = h;
  const a = await h.start([opaque], { start: 30, end: 40 });
  p.visibility(true, true);
  p.useLyrics(new LyricDocument("[00:31]A\n[00:36]B"));
  a.tick(2);
  p.toggleLoop();
  expect(p.loop()).toEqual({ start: 1, end: 6 });
  a.error();
  expect(p.line()).toBe(-1);
  const b = await h.resolve({ start: 42, end: 48 });
  expect([p.loop(), p.position(), p.duration(), p.offset()]).toEqual([undefined, 0, 6, 42]);
  b.load(6);
  await flush();
  expect(b.seeks).toEqual([]);
  p.retry();
  const c = await h.resolve();
  c.load(70);
  expect([p.excerpt(), p.offset(), p.duration(), p.position()]).toEqual([undefined, 0, 70, 0]);
});

scenario("a live loop resumes at the clipped line start without advancing the queue", async h => {
  const { p, streams, advance } = h;
  const a = await h.start([opaque, track(2)], { start: 30, end: 35 });
  p.visibility(true, true);
  p.useLyrics(new LyricDocument("[00:29]A\n[00:31]B\n[00:33]C\n[00:38]D"));
  a.tick(0.8);
  p.toggleLoop();
  expect(p.loop()).toEqual({ start: 0, end: 1 });
  p.visibility(false, false);
  advance(205);
  expect([p.position(), a.seeks]).toEqual([0, [0]]);
  p.toggleLoop();
  p.visibility(true, true);
  p.seek(3.5);
  p.toggleLoop();
  expect(p.loop()).toEqual({ start: 3, end: 5 });
  advance(810);
  a.end();
  await flush();
  expect([p.position(), p.track()?.id, p.phase(), streams.length]).toEqual([3, opaque.id, "playing", 1]);
  expect(a.seeks.at(-1)).toBe(3);
});

scenario("visible lyrics follow fresh ticks, freeze during buffering and drop stale responses", async h => {
  const { p, lyrics, advance } = h;
  const a = await h.start([opaque, track(2)]);
  expect(lyrics.length).toBe(0);
  p.visibility(true, true);
  p.ensureLyrics();
  expect(lyrics.length).toBe(1);
  p.next();
  expect(lyrics[0].signal.aborted).toBe(true);
  const b = await h.resolve();
  lyrics[0].resolve(lines());
  lyrics[1].reject(Error("unavailable"));
  await flush();
  expect([a.disposals, p.doc(), p.lyricState()]).toEqual([1, undefined, "error"]);
  p.ensureLyrics(true);
  lyrics[2].resolve(new LyricDocument("[00:01]A<00:01.20>B\n[00:02]C\n[00:03]"));
  await flush();
  expect([p.lyricState(), p.line()]).toEqual(["ready", -1]);
  b.load();
  b.tick(1);
  expect([p.line(), p.word()]).toEqual([0, 0]);
  advance(205);
  expect(p.word()).toBe(1);
  b.tick(1.95);
  b.buffer(true);
  advance(250);
  expect([p.line(), p.word()]).toEqual([0, 1]);
  b.buffer(false);
  b.tick(2.25);
  expect([p.line(), p.word()]).toEqual([1, -1]);
  b.tick(3);
  expect(p.line()).toBe(-1);
});

scenario("floating lyrics skip word boundaries, honor gaps and restore the active word immediately", async h => {
  const { p, advance, offset } = h;
  const a = await h.start();
  const doc = new LyricDocument("[1000,500](1000,200,0)甲(1200,300,0)乙\n[1700,400](1700,400,0)丙");
  let lookups = 0;
  const next = doc.nextBoundary.bind(doc);
  doc.nextBoundary = time => { lookups++; return next(time); };
  offset.set(.1);
  p.visibility(true, true, false);
  p.useLyrics(doc);
  lookups = 0;
  a.tick(.95);
  advance(200);
  expect([p.line(), p.word(), lookups]).toEqual([0, -1, 0]);
  p.visibility(true, true, true);
  expect([p.line(), p.word()]).toEqual([0, 1]);
  p.visibility(true, true, false);
  a.tick(1.25);
  advance(160);
  expect([p.line(), p.word()]).toEqual([-1, -1]);
  advance(200);
  expect([p.line(), p.word()]).toEqual([1, -1]);
  a.tick(1.85);
  p.toggleLoop();
  advance(160);
  expect([p.line(), p.word()]).toEqual([1, -1]);
  expect(p.position()).toBeCloseTo(1.6);
});

scenario("a stalled stream reporting the same position still reaches the retry deadline", async h => {
  const a = await h.start();
  a.tick(1);
  for (let i = 0; i < 65; i++) {
    h.advance(250);
    a.tick(1);
  }
  expect([a.disposals, h.streams.length, h.p.position()]).toEqual([1, 2, 1]);
  expect(h.heard).toEqual(["netease:1"]);
});

scenario("a failed play attempt cannot interrupt a successful resume on the same player", async h => {
  const { p, streams } = h;
  p.start([opaque]);
  const a = await h.resolve(), late = pending<void>();
  a.waitForPlay = late.promise;
  a.load();
  p.pause();
  a.waitForPlay = undefined;
  p.play();
  await flush();
  a.tick(1);
  late.reject(Error("stale"));
  await flush();
  expect([streams.length, a.disposals, p.phase(), p.position()]).toEqual([1, 0, "playing", 1]);
});

scenario("delayed ticks and wake cannot move a paused cursor before or after a seek", async h => {
  const { p, advance } = h;
  const a = await h.start();
  a.tick(3);
  advance(150);
  p.pause();
  const held = p.position();
  a.tick(2.95);
  p.wake();
  expect(p.position()).toBe(held);
  p.seek(12);
  a.tick(12);
  advance(250);
  a.tick(12.2);
  p.wake();
  a.tick(3.2);
  p.wake();
  expect([p.position(), p.intended(), a.plays]).toEqual([12, false, 1]);
  a.state = "playing";
  p.wake();
  expect([a.state, p.phase(), p.position()]).toEqual(["paused", "paused", 12]);
});

scenario("a system pause holds the last native time, without a restart or another history entry", async h => {
  const { p, advance, heard, controls } = h;
  const a = await h.start();
  a.tick(2);
  a.currentTime = 2.2;
  a.state = "paused";
  advance(900);
  expect([p.position(), p.phase(), p.intended(), controls.commands]).toEqual([2.2, "paused", false, 1]);
  p.wake();
  expect(a.plays).toBe(1);
  p.play();
  await flush();
  a.tick(3);
  a.state = "paused";
  a.currentTime = 3.1;
  p.wake();
  expect([p.phase(), p.position(), a.plays, heard.length]).toEqual(["paused", 3.1, 2, 1]);
});

scenario("a queued end cannot overtake a backward seek, but seeking to the end advances once", async h => {
  const { p, controls, streams, heard } = h;
  const a = await h.start([track(1), track(2)]);
  a.tick(68);
  p.seek(4);
  a.tick(4);
  a.tick(70);
  a.end();
  a.end();
  await flush();
  expect([a.seeks, a.plays, p.position(), streams.length]).toEqual([[4, 4], 2, 4, 1]);
  p.seek(70);
  const commands = controls.commands;
  a.end();
  a.end();
  const b = await h.resolve();
  b.load();
  b.tick(6);
  b.end();
  expect([p.track()?.id, controls.commands, streams.length]).toEqual(["netease:2", commands, 2]);
  expect([p.phase(), p.position(), p.intended(), b.disposals]).toEqual(["ended", 70, false, 1]);
  expect(heard).toEqual(["netease:1", "netease:2"]);
  p.play();
  expect([p.position(), streams.length]).toEqual([0, 3]);
  streams[2].reject(new SourceError("unavailable"));
  await flush();
  controls.online = false;
  p.retry();
  expect([p.track()?.id, p.issue(), streams.length]).toEqual(["netease:2", "offline", 3]);
});

scenario("reordering duplicate entries preserves the playing instance and removing it honors intent", async h => {
  const { p, streams, heard } = h;
  const a = await h.start([track(1), track(1), track(3)]);
  a.tick(21);
  const serial = p.serial();
  p.setQueue(move(p.queue(), 0, 1));
  expect([p.position(), p.serial(), a.disposals, streams.length]).toEqual([21, serial, 0, 1]);
  p.remove(p.queue().current);
  expect([p.position(), p.track()?.id, a.disposals, streams.length]).toEqual([0, "netease:3", 1, 2]);
  p.pause();
  p.remove(p.queue().current);
  expect([p.track()?.id, p.intended(), streams[1].signal.aborted]).toEqual(["netease:1", false, true]);
  p.remove(p.queue().current);
  expect([p.track(), p.phase(), streams.length]).toEqual([undefined, "idle", 2]);
  expect(heard).toEqual(["netease:1"]);
});

scenario("cancelled local reads release a late attachment without constructing a player", async h => {
  const { p, opens, controls, players, heard } = h;
  let releases = 0;
  p.start([local]);
  p.pause();
  opens[0].resolve({ url: "fixture:late", release() { releases++; } });
  await flush();
  expect([releases, controls.cancelled, players.length, heard.length]).toEqual([1, 1, 0, 0]);
  expect([p.phase(), p.problem()]).toEqual(["paused", ""]);
});

for (const action of ["pause", "switch", "clear", "dispose"]) {
  scenario("cancelling the native copy ignores late rejection on " + action, async h => {
    const { p, controls, opens, streams, players, heard } = h;
    p.start([local]);
    expect(controls.cancelled).toBe(0);
    if (action === "pause") p.pause();
    if (action === "switch") p.start([track(1)]);
    if (action === "clear") p.setQueue(blankQueue());
    if (action === "dispose") p.dispose();
    expect(controls.cancelled).toBe(1);
    opens[0].reject(Error("cancelled"));
    await flush();
    expect([p.problem(), players.length, heard.length]).toEqual(["", 0, 0]);
    if (action === "switch") expect([streams[0].track.id, p.intended()]).toEqual(["netease:1", true]);
  });
}

async function openLocal(h: ReturnType<typeof session>, release = () => {}) {
  h.opens.at(-1)!.resolve({ url: "fixture:local", release });
  await flush();
  const player = h.players.at(-1)!;
  player.load();
  await flush();
  return player;
}

scenario("local preroll accepts progress once, ignoring a play acknowledgement, buffer changes and seek echoes", async h => {
  const { p, advance, heard } = h;
  p.start([local]);
  const a = await openLocal(h);
  expect([p.phase(), p.intended(), p.playing()]).toEqual(["waiting", true, false]);
  a.tick(0);
  advance(70);
  a.buffer(true);
  a.buffer(false);
  expect([p.estimatedTime(), p.phase(), heard]).toEqual([0, "waiting", []]);
  p.seek(9);
  advance(3);
  a.tick(9);
  a.tick(6.2);
  advance(120);
  expect([p.estimatedTime(), p.phase(), heard]).toEqual([9, "waiting", []]);
  a.tick(9.12);
  expect([p.position(), p.phase(), heard]).toEqual([9.12, "playing", [local.id]]);
  advance(20000);
  a.tick(29.12);
  expect([a.plays, p.problem(), p.playing(), heard]).toEqual([1, "", true, [local.id]]);
});

scenario("a stalled local preroll has a fixed deadline even across repeated buffer events", async h => {
  const { p, advance, heard } = h;
  p.start([local]);
  const a = await openLocal(h);
  advance(12000);
  a.buffer(true);
  advance(2999);
  a.buffer(false);
  a.tick(0);
  expect(p.phase()).toBe("waiting");
  advance(1);
  expect([p.phase(), p.intended(), a.disposals, heard]).toEqual(["error", false, 1, []]);
  a.tick(1);
  expect(p.phase()).toBe("error");
});

scenario("an ended state with no event cannot strand local preroll", async h => {
  const { p, advance, heard } = h;
  p.start([local, firstPlay]);
  const a = await openLocal(h);
  a.state = "ended";
  advance(14999);
  expect([p.phase(), p.track()?.id, heard]).toEqual(["waiting", local.id, []]);
  advance(1);
  expect([p.phase(), p.track()?.id, heard]).toEqual(["error", local.id, []]);
  a.end();
  expect(p.phase()).toBe("error");
});

scenario("system pause during local preroll cancels the startup timer without writing history", async h => {
  const { p, advance, heard } = h;
  p.start([local]);
  const a = await openLocal(h);
  a.buffer(true);
  a.state = "paused";
  advance(900);
  expect([p.phase(), p.position(), p.intended()]).toEqual(["paused", 0, false]);
  advance(20000);
  expect([a.plays, p.problem(), heard]).toEqual([1, "", []]);
  p.play();
  await flush();
  expect(p.phase()).toBe("waiting");
  a.tick(.2);
  expect([a.plays, p.phase(), heard]).toEqual([2, "playing", [local.id]]);
});

scenario("local clips ending before a progress tick finish without leaving a startup timer", async h => {
  const { p, advance, heard } = h;
  p.start([local]);
  h.opens[0].resolve({ url: "fixture:clip", release() {} });
  await flush();
  const player = h.players[0];
  player.load(.08);
  await flush();
  player.end();
  advance(20000);
  expect([p.phase(), p.intended(), p.position(), p.problem(), heard]).toEqual(["ended", false, .08, "", [local.id]]);
});

scenario("local soft gain resets on pause and a hidden player drops its lease after one minute", async h => {
  const { p, controls, heard, streams, opens, players, advance } = h;
  const releasedAt: number[] = [];
  p.start([local]);
  const a = await openLocal(h, () => { releasedAt.push(players[0].disposals); });
  expect(releasedAt).toEqual(platform.os === "windows" ? [] : [0]);
  a.tick(.2);
  expect([a.volume, p.phase(), heard]).toEqual([0.4, "playing", [local.id]]);
  controls.online = false;
  p.connectionChanged();
  p.setSoft(true);
  expect(a.volume).toBeCloseTo(0.06);
  controls.gain = 0.6;
  p.updateVolume();
  expect(a.volume).toBeCloseTo(0.09);
  a.tick(23);
  p.pause();
  p.setSoft(true);
  expect([p.soft(), a.volume]).toEqual([false, 0.6]);
  p.visibility(false, false);
  advance(59999);
  expect(a.disposals).toBe(0);
  advance(1);
  expect([a.disposals, p.position(), p.phase()]).toEqual([1, 23, "paused"]);
  expect(releasedAt).toEqual(platform.os === "windows" ? [1] : [0]);
  p.play();
  const b = await openLocal(h);
  expect([opens.length, streams.length, b.seeks, b.volume, heard.length]).toEqual([2, 0, [23], 0.6, 1]);
});

scenario("native seek echoes cannot disarm a jump before an old engine tick arrives", async h => {
  const { p, advance } = h;
  p.start([local]);
  const a = await openLocal(h);
  p.useLyrics(new LyricDocument("[00:06.00]一\n[00:09.00]二\n[00:12.00]三"));
  p.visibility(true, true);
  for (const stale of [6.202, 65.9, 8.8, 9.4]) {
    p.seek(9);
    advance(3); a.tick(9);
    advance(2); a.tick(stale);
    advance(43); a.tick(stale);
    expect([p.position(), p.line()]).toEqual([9, 1]);
    advance(203); a.tick(9.25);
    advance(12); a.tick(stale);
    expect(p.position()).toBe(9.25);
  }
  p.seek(18);
  p.seek(9);
  advance(36); a.tick(18.1);
  expect(p.position()).toBe(9);
  p.toggleLoop();
  advance(16); a.tick(12.1);
  expect(p.position()).toBe(9);
  advance(200); a.tick(9.25);
  expect(p.position()).toBe(9.25);
  p.toggleLoop();
  advance(568); a.tick(6.5);
  expect([p.position(), p.line()]).toEqual([6.5, 0]);
});

scenario("line navigation, looping and hidden lyric clocks agree while paused", async h => {
  const { p } = h;
  p.start([local]);
  const a = await openLocal(h);
  p.useLyrics(lines());
  p.visibility(true, true);
  p.pause();
  p.seek(3.35);
  expect(p.line()).toBe(1);
  p.toggleLoop();
  expect(p.loop()?.start).toBe(3.3);
  p.jumpLine(1);
  expect([p.position(), p.line(), p.loop(), p.intended()]).toEqual([7.12, 2, undefined, false]);
  p.visibility(false, false);
  p.seek(-10);
  expect([p.position(), p.line()]).toEqual([0, 2]);
  p.visibility(true, true);
  expect([p.line(), a.plays]).toEqual([-1, 1]);
});

scenario("expiry drops a live cloud stream and its lyrics but keeps a silent queue on reconnect", async h => {
  const { p, streams, lyrics, heard } = h;
  p.visibility(true, true);
  const a = await h.start([opaque]);
  lyrics[0].resolve(lines());
  await flush();
  a.tick(3.4);
  p.setSoft(true);
  p.disconnect(true);
  expect([a.disposals, p.problem(), p.issue(), p.phase()]).toEqual([1, notices.expired, "expired", "error"]);
  expect([p.doc(), p.line(), p.soft(), p.intended()]).toEqual([undefined, -1, false, false]);
  p.connectionChanged();
  p.ensureLyrics();
  expect([streams.length, lyrics.length, p.phase(), p.track()?.id]).toEqual([1, 1, "paused", opaque.id]);
  expect(heard).toEqual([opaque.id]);
});

scenario("a tiny clipped line cannot create a seek loop and an in-range selection resumes", async h => {
  const { p, controls, heard, advance } = h;
  const a = await h.start([opaque], { start: 20, end: 25 });
  const doc = new LyricDocument("[00:19]A\n[00:20.20]B\n[00:22]C");
  p.visibility(true, true);
  p.useLyrics(doc);
  p.pause();
  p.toggleLoop();
  expect(p.loop()).toBe(undefined);
  const saves = controls.commits;
  p.seekLine(doc.lines[2]);
  await flush();
  expect([p.intended(), a.plays, a.seeks, controls.commits]).toEqual([true, 2, [2], saves + 1]);
  a.tick(2);
  expect(heard).toEqual([]);
  advance(250);
  a.tick(2.25);
  expect([p.line(), p.position(), heard]).toEqual([2, 2.25, [opaque.id]]);
});

scenario("a local preload failure releases the attachment once and never enters remote retry", async h => {
  const { p, opens, players, streams, heard, advance } = h;
  let releases = 0;
  p.start([local]);
  opens[0].resolve({ url: "fixture:local", release() { releases++; } });
  await flush();
  const a = players[0];
  a.error("not-allowed");
  a.load();
  a.error("decode");
  advance(15000);
  expect([p.phase(), p.intended(), p.issue(), a.plays]).toEqual(["error", false, undefined, 0]);
  expect([a.disposals, releases, streams.length, heard.length]).toEqual([1, 1, 0, 0]);
  p.retry();
  opens[1].reject(Error("fixture:private"));
  await flush();
  expect(p.phase()).toBe("error");
  expect(p.problem().includes("private")).toBe(false);
  expect(players.length).toBe(1);
});

scenario("a system pause during seek keeps the user's target instead of an old sample", async h => {
  const { p } = h;
  const a = await h.start();
  a.tick(4);
  p.seek(21);
  a.tick(4.2);
  a.state = "paused";
  p.wake();
  expect([p.phase(), p.intended(), p.position()]).toEqual(["paused", false, 21]);
});

scenario("a failed forward seek lets the native stream clock take over after the guard expires", async h => {
  const { p, advance } = h;
  const a = await h.start();
  a.tick(4);
  p.seek(21);
  a.tick(21);
  advance(250);
  a.tick(4.2);
  expect(p.position()).toBe(21);
  advance(570);
  a.tick(5);
  expect(p.position()).toBe(5);
  a.tick(5.25);
  expect([p.position(), p.phase(), h.streams.length]).toEqual([5.25, "playing", 1]);
});
