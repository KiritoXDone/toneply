import { AudioPlayer, batch, computed, platform, signal } from "nsh";
import demoAudio from "../assets/FirstPlay/tide.mp3";
import demoText from "../assets/FirstPlay/tide.lrc?url";
import { LyricDocument, type LyricLine } from "./lyrics";
import { clamp, firstPlay, isCloudTrack, type Track } from "./media";
import * as order from "./queue";
import { SourceError, notices, type StreamResolver, type Issue, type Excerpt } from "./audioSource";

type Engine = "idle" | "loading" | "playing" | "waiting" | "paused" | "ended" | "error";
type Attachment = { url: string; release: () => void };
type Loop = { start: number; end: number };
type Dependencies = {
  open: (track: Track) => Promise<Attachment>;
  cancelOpen?: () => void;
  lyrics: (track: Track) => Promise<LyricDocument | undefined>;
  loadCloudLyrics?: (track: Track, signal: AbortSignal) => Promise<LyricDocument | undefined>;
  resolve?: StreamResolver;
  makePlayer?: (url: string, volume: number) => AudioPlayer;
  online: () => boolean;
  hasSource?: (track: Track) => boolean;
  browseOnly?: (track: Track) => boolean;
  volume: () => number;
  offset: (id: string) => number;
  started: (track: Track) => void;
  checkpoint: () => void;
  outsideExcerpt?: () => void;
  userCommand?: () => void;
};

// This coordinator is owned by the application, never by a particular window.
// UI events change intent. Only an event from the active generation can move
// the media clock, finish a track, or mark it as heard.
export class Playback {
  readonly queue = signal(order.replace(order.blankQueue(), [firstPlay]));
  readonly track = computed(() => order.activeTrack(this.queue()));
  readonly phase = signal<Engine>("idle");
  readonly intended = signal(false);
  readonly playing = computed(() => this.phase() === "playing");
  readonly position = signal(0);
  readonly duration = signal(firstPlay.duration);
  readonly problem = signal("");
  readonly failureSerial = signal(0);
  readonly issue = signal<Issue | undefined>();
  readonly excerpt = signal<Excerpt | undefined>();
  readonly synced = signal(false);
  readonly isCloud = computed(() => !!(this.track() && isCloudTrack(this.track()!)));
  readonly seekable = computed(() => this.duration() > 0 && (!this.isCloud() || this.synced()));
  readonly doc = signal<LyricDocument | undefined>();
  readonly lyricState = signal<"empty" | "loading" | "ready" | "error">("empty");
  readonly offset: () => number;
  readonly adjustment: () => number;
  readonly line = signal(-1);
  readonly word = signal(-1);
  readonly loop = signal<Loop | undefined>();
  readonly soft = signal(false);
  readonly serial = signal(0);

  private player?: AudioPlayer;
  private playerReady = false;
  private attachment?: Attachment;
  private streamRequest?: AbortController;
  private streamTimer?: number;
  private refreshed = false;
  private requestedCloud = false;
  private generation = 0;
  private playAttempt = 0;
  private registered = false;
  private timeAnchor = 0;
  private lastSave = 0;
  private lineTimer?: number;
  private releaseTimer?: number;
  private loadTimer?: number;
  private nativeTimer?: number;
  private lyricRequest?: AbortController;
  private lyricRevision = 0;
  private cloudDocument = false;
  private showText = false;
  private showWords = false;
  private visible = true;
  private endRetry = false;
  private requested: number | undefined;
  private requestStart = 0;
  private disposed = false;

  constructor(private readonly dep: Dependencies) {
    this.adjustment = computed(() => dep.offset(this.track()?.id ?? ""));
    this.offset = computed(() => this.adjustment() + (this.excerpt()?.start ?? 0));
  }

  restore(queue: order.Queue, position: number) {
    this.stopEngine();
    batch(() => {
      this.queue.set(queue);
      this.requestedCloud = this.registered = false;
      this.excerpt.set(undefined);
      this.issue.set(undefined);
      this.problem.set("");
      this.soft.set(false);
      this.phase.set("paused");
      this.intended.set(false);
      this.duration.set(order.activeTrack(queue)?.duration ?? 0);
      this.anchor(position);
      this.resetText();
    });
    this.ensureLyrics();
  }

  /** Replace the list on an explicit play, or make a non-playing queue edit. */
  setQueue(queue: order.Queue, play = false) {
    this.dep.userCommand?.();
    this.applyQueue(queue, play);
  }

  private applyQueue(queue: order.Queue, play: boolean) {
    const changed = queue.current !== this.queue().current;
    if (changed || play) {
      const track = order.activeTrack(queue);
      batch(() => {
        this.stopEngine();
        this.queue.set(queue);
        this.duration.set(track?.duration ?? 0);
        this.problem.set("");
        this.issue.set(undefined);
        this.excerpt.set(undefined);
        this.requestedCloud = false;
        this.phase.set(track ? "paused" : "idle");
        this.intended.set(false);
        this.soft.set(false);
        this.serial.update(value => value + 1);
        this.anchor(0);
        this.resetText();
        this.registered = false;
        if (play && track) this.resume();
        else this.ensureLyrics();
      });
    } else this.queue.set(queue);
    this.dep.checkpoint();
  }

  start(tracks: Track[], index = 0) {
    if (!tracks.length) return;
    this.setQueue(order.replace(this.queue(), tracks, index), true);
  }
  enqueue(tracks: Track[], next = false) {
    this.setQueue(order.enqueue(this.queue(), tracks, next));
  }
  choose(key: number) {
    const queue = this.queue();
    if (queue.current === key) return this.toggle();
    const next = order.select(queue, key);
    if (next !== queue) this.setQueue(next, true);
  }
  remove(key: number) {
    this.setQueue(order.remove(this.queue(), key), this.intended() && key === this.queue().current);
  }
  next() {
    const target = order.advance(this.queue());
    if (target) this.setQueue(target, true);
  }
  previous() {
    if (this.track()) this.setQueue(order.previous(this.queue()), true);
  }
  toggle() {
    if (this.intended() || this.playing()) this.pause();
    else this.play();
  }

  play() {
    this.dep.userCommand?.();
    this.resume();
  }

  private resume() {
    const track = this.track();
    if (!track || this.disposed) return;
    clearTimeout(this.releaseTimer);
    this.problem.set("");
    this.issue.set(undefined);
    if (!this.intended()) this.refreshed = false;
    this.intended.set(true);
    if (this.phase() === "ended" || (this.duration() && this.position() >= this.duration())) this.anchor(0);
    if (this.phase() === "playing") return;
    if (this.player) {
      if (this.playerReady) {
        if (this.player.state === "ended") this.seekEngine(this.position());
        this.playNative(this.generation);
      } else this.phase.set("loading");
      return;
    }
    if (this.phase() === "loading") return;
    const generation = ++this.generation;
    this.phase.set("loading");
    if (isCloudTrack(track)) {
      if (this.dep.hasSource && !this.dep.hasSource(track)) return this.failSource("missing");
      if (!this.dep.online()) return this.failSource("offline");
      if (this.dep.browseOnly?.(track)) return this.failSource("catalog");
      this.requestedCloud = true;
    }
    void this.prepareNative(track, generation);
    this.ensureLyrics();
  }

  pause() {
    if (this.disposed) return;
    this.dep.userCommand?.();
    this.hold(this.estimatedTime());
  }

  private hold(at: number) {
    ++this.playAttempt;
    clearTimeout(this.nativeTimer);
    clearTimeout(this.streamTimer);
    this.streamTimer = undefined;
    this.intended.set(false);
    this.setSoft(false);
    if (!this.player || (this.isCloud() && !this.playerReady)) this.stopEngine();
    else this.player.pause();
    this.freeze(at);
    this.dep.checkpoint();
  }

  private async prepareNative(track: Track, generation: number) {
    const remote = isCloudTrack(track);
    try {
      let url: string;
      if (remote) {
        if (!this.dep.resolve) throw new SourceError("setup");
        const request = this.streamRequest = new AbortController();
        const result = await this.dep.resolve(track, request.signal);
        if (generation !== this.generation || this.disposed || request.signal.aborted) return;
        this.streamRequest = undefined;
        const segment = result.preview;
        if (segment && (!Number.isFinite(segment.start) || !Number.isFinite(segment.end) ||
            segment.start < 0 || segment.end <= segment.start || segment.end > 86400))
          throw new SourceError("format");
        const before = this.excerpt();
        if (result.preview?.start !== before?.start || result.preview?.end !== before?.end) {
          this.loop.set(undefined);
          this.duration.set(segment ? segment.end - segment.start : track.duration);
          this.anchor(0);
        }
        this.excerpt.set(result.preview);
        url = result.url;
      } else if (track.id === firstPlay.id) url = demoAudio;
      else {
        const source = await this.dep.open(track);
        if (generation !== this.generation || this.disposed) { source.release(); return; }
        this.attachment = source;
        url = source.url;
      }
      const volume = this.gain();
      const player = this.player = this.dep.makePlayer?.(url, volume) ?? new AudioPlayer(url, { volume });
      const live = () => generation === this.generation && this.player === player && !this.disposed;
      player.on("load", ({ duration }) => {
        if (!live()) return;
        clearTimeout(this.loadTimer);
        if (!Number.isFinite(duration) || duration <= 0)
          return remote ? this.failSource("format") : this.fail("音频时长无效，请尝试其他文件。");
        // A preview is already clipped by the provider. Do not play a full
        // response when the provider authorized only an excerpt.
        const clip = this.excerpt();
        if (clip && duration > clip.end - clip.start + 0.5) return this.failSource("denied");
        if (remote) this.synced.set(true);
        this.duration.set(duration);
        this.playerReady = true;
        // Media Foundation and GtkMediaFile may reopen a file on seek or replay.
        // Keep that lease until stopEngine has disposed the native player.
        if (platform.os === "macos") {
          this.attachment?.release();
          this.attachment = undefined;
        }
        const start = this.position() < duration ? this.position() : 0;
        if (start > 0) this.seekEngine(start);
        else this.anchor(start);
        if (this.intended()) this.playNative(generation);
        else this.freeze();
      });
      player.on("progress", ({ currentTime }) => {
        if (!live() || !this.playerReady) return;
        if (player.state === "playing") {
          // A platform restart or late play acknowledgement must not undo
          // a pause. A seek can still report its new position while paused.
          if (!this.intended()) { player.pause(); return; }
          if (!remote && this.registered) this.markPlaying();
        }
        // A paused native scrub already committed its exact position in
        // seekEngine. A delayed engine sample must not move that cursor.
        if (!this.intended()) return;
        const previous = this.position();
        if (remote && currentTime <= previous && this.requested === undefined) return;
        this.progress(currentTime);
        // A successful play request may precede the device's initial wait.
        // Only movement accepted by the seek guard can start the lyric clock
        // and history. A zero tick or a target echo is not progress.
        if ((remote || !this.registered) && this.position() > previous && player.state === "playing") {
          this.markPlaying();
          if (remote) {
            clearTimeout(this.streamTimer);
            this.streamTimer = undefined;
            this.confirmStart();
          }
        }
      });
      player.on("buffer", ({ buffering }) => {
        if (!live() || !this.intended() || !this.playerReady) return;
        if (buffering) this.buffering(player);
        else if (player.state === "playing" && (remote || this.registered)) this.markPlaying();
        else if (player.state === "paused") this.interrupted(player);
      });
      player.on("error", ({ code }) => {
        if (!live()) return;
        if (remote) {
          if (code === "decode" || code === "not-supported") this.failSource("format");
          else this.reconnect();
        } else this.fail(code === "not-allowed" ? "无法读取文件，请重新选择。" : "此音频无法解码，请检查文件或格式。");
      });
      player.on("end", () => {
        if (!live() || !this.intended()) return;
        // The platform may have queued end before a backward seek arrived.
        const at = this.requested;
        if (at !== undefined && at < this.duration() - 0.65 && performance.now() - this.requestStart < 800) {
          if (player.state !== "playing" && !this.endRetry) {
            this.endRetry = true;
            player.seek(at);
            this.playNative(generation);
          }
          return;
        }
        // Very short files can finish before the first periodic sample.
        if (!remote && !this.registered && this.requested === undefined) this.confirmStart();
        this.ended();
      });
      this.loadTimer = setTimeout(() => {
        if (live() && !this.playerReady) remote ? this.reconnect() : this.fail("音频加载超时，请重试。");
      }, 15000);
      player.preload();
    } catch (e) {
      if (generation !== this.generation) return;
      if (remote) this.failSource(e instanceof SourceError ? e.reason : "network");
      else this.fail("无法打开这首歌，请检查文件后重试。");
    }
  }

  private buffering(player: AudioPlayer) {
    // Initial local buffering must not cancel or extend its startup deadline.
    if (this.isCloud() || this.registered) clearTimeout(this.nativeTimer);
    if (this.phase() !== "waiting") {
      this.phase.set("waiting");
      this.updateText();
    }
    if (this.isCloud()) this.watchStream(player);
  }

  private watchStream(player: AudioPlayer) {
    if (this.streamTimer !== undefined) return;
    this.streamTimer = setTimeout(() => {
      this.streamTimer = undefined;
      if (this.player === player && this.intended()) this.reconnect();
    }, 15000);
  }

  private reconnect() {
    if (!this.intended()) {
      this.stopEngine();
      return;
    }
    if (this.refreshed || !this.dep.online()) return this.failSource(this.dep.online() ? "interrupted" : "offline");
    this.refreshed = true;
    this.stopEngine();
    this.phase.set("waiting");
    this.resume();
  }

  private playNative(generation: number) {
    const player = this.player!;
    const attempt = ++this.playAttempt;
    const preroll = !this.isCloud() && !this.registered;
    this.phase.set(preroll ? "waiting" : "loading");
    if (preroll) this.expectProgress(player, 900, performance.now() + 15000);
    else if (this.isCloud()) this.watchStream(player);
    void player.play().then(() => {
      if (generation !== this.generation || this.player !== player) return;
      if (!this.intended()) { player.pause(); return; }
      if (attempt !== this.playAttempt) return;
      if (player.state === "playing" && !preroll) this.markPlaying();
      else if (player.state === "paused") this.interrupted(player);
    }, () => {
      if (generation !== this.generation || attempt !== this.playAttempt || !this.intended()) return;
      if (this.isCloud()) this.reconnect();
      else this.fail("播放失败，请重试或重新选择文件。");
    });
  }

  private interrupted(player: AudioPlayer) {
    const at = player.currentTime;
    const seeking = this.requested !== undefined && performance.now() - this.requestStart < 800;
    this.hold(!seeking && Number.isFinite(at) ? at : this.position());
  }

  // NSH reports a system pause via state, without a JS pause event.
  // Normal progress keeps pushing this deadline back without polling.
  private expectProgress(player: AudioPlayer, delay = 900, prerollUntil?: number) {
    clearTimeout(this.nativeTimer);
    this.nativeTimer = setTimeout(() => {
      if (this.player !== player || !this.playerReady || !this.intended()) return;
      if (prerollUntil !== undefined) {
        // Only the end event owns a natural transition. Keep the deadline
        // armed if an ended state arrives without that event.
        if (this.registered || this.phase() !== "waiting") return;
        if (player.state === "paused") return this.interrupted(player);
        const left = prerollUntil - performance.now();
        if (left <= 0) return this.fail("播放未能开始，请重试或重新选择文件。");
        this.expectProgress(player, Math.min(1800, Math.ceil(left)), prerollUntil);
        return;
      }
      if (!this.playing()) return;
      switch (player.state) {
        case "paused": this.interrupted(player); break;
        case "playing":
          if (this.isCloud()) this.buffering(player);
          else this.expectProgress(player, 1800);
          break;
        case "loading": this.buffering(player); break;
        // The player's end event alone owns the queue transition.
      }
    }, delay);
  }

  connectionChanged() {
    if (!this.isCloud()) return;
    if (!this.dep.online()) return this.disconnect();
    if (this.phase() === "error") this.phase.set("paused");
    this.problem.set("");
    this.issue.set(undefined);
  }

  disconnect(expired = false) {
    if (!this.isCloud()) return;
    const active = this.intended() || !!this.problem();
    this.hold(this.estimatedTime());
    this.stopEngine();
    this.problem.set("");
    this.issue.set(undefined);
    if (this.cloudDocument || this.lyricRequest) this.resetText();
    this.requestedCloud = false;
    if (expired && active) this.failSource("expired");
  }

  retry() {
    this.stopEngine();
    this.phase.set("paused");
    this.play();
  }

  private markPlaying() {
    if (!this.intended()) return;
    if (this.player) this.expectProgress(this.player);
    if (this.playing()) return;
    clearTimeout(this.releaseTimer);
    this.phase.set("playing");
    this.timeAnchor = performance.now();
    // A remote play promise can resolve while the network is buffering.
    if (!this.isCloud()) this.confirmStart();
    this.updateText();
  }

  private confirmStart() {
    if (!this.registered && this.track()) {
      this.registered = true;
      this.dep.started(this.track()!);
    }
  }

  private ended() {
    if (this.loop()) {
      const start = this.loop()!.start;
      this.phase.set("paused");
      this.seekEngine(start);
      this.resume();
      return;
    }
    const next = order.advance(this.queue(), false);
    if (next) this.applyQueue(next, true);
    else {
      this.stopEngine();
      this.intended.set(false);
      this.phase.set("ended");
      this.anchor(this.duration());
      this.dep.checkpoint();
    }
  }

  private failSource(reason: Issue) {
    this.issue.set(reason);
    this.fail(notices[reason]);
  }

  private fail(message: string) {
    this.stopEngine();
    this.intended.set(false);
    this.phase.set("error");
    this.setSoft(false);
    this.failureSerial.update(value => value + 1);
    this.problem.set(message);
    this.dep.checkpoint();
  }

  private freeze(at = this.estimatedTime()) {
    if (this.phase() !== "ended") this.phase.set(this.track() ? "paused" : "idle");
    this.anchor(at);
    this.checkIdle();
  }

  private progress(seconds: number) {
    if (!Number.isFinite(seconds)) return;
    if (this.requested !== undefined) {
      const elapsed = performance.now() - this.requestStart;
      if (elapsed >= 800) this.requested = undefined;
      else {
        // NSH echoes the exact target before the platform has completed its
        // asynchronous seek. Old ticks can arrive even after that echo.
        // Keep the guard through the short transition, then trust the clock
        // again even if the underlying engine could not honor the request.
        const advance = seconds - this.requested;
        if (!this.intended() || elapsed < 12 || advance <= 0.015 ||
            advance > elapsed / 1000 + 0.1 || seconds <= this.position()) return;
      }
    }
    if (this.playing() && this.loop() && seconds >= this.loop()!.end) {
      this.seekEngine(this.loop()!.start);
      return;
    }
    this.anchor(seconds);
    if (performance.now() - this.lastSave >= 30000) {
      this.lastSave = performance.now();
      this.dep.checkpoint();
    }
  }

  private anchor(seconds: number) {
    this.timeAnchor = performance.now();
    this.position.set(clamp(seconds, 0, this.duration() || 86400));
    if (this.showText || this.loop()) this.updateText();
  }

  estimatedTime() {
    const dt = this.playing() ? clamp((performance.now() - this.timeAnchor) / 1000, 0, 0.55) : 0;
    return Math.min(this.duration() || 86400, this.position() + dt);
  }

  seek(seconds: number) {
    this.dep.userCommand?.();
    this.seekEngine(seconds);
  }

  private seekEngine(seconds: number) {
    if (!this.seekable()) return;
    const target = clamp(seconds, 0, this.duration());
    const loop = this.loop();
    if (loop && (target < loop.start || target >= loop.end)) this.loop.set(undefined);
    this.requested = target;
    this.requestStart = performance.now();
    this.endRetry = false;
    if (this.playerReady) this.player!.seek(target);
    if (this.phase() === "ended") this.phase.set("paused");
    this.anchor(target);
    if (!this.intended()) this.dep.checkpoint();
  }

  seekLine(line: LyricLine, start = line.start, resume = true) {
    if (!this.seekable()) return;
    const target = start - this.offset();
    if (this.excerpt() && (target < 0 || target >= this.duration())) {
      this.dep.outsideExcerpt?.();
      return;
    }
    this.seek(target);
    if (resume && !this.intended()) this.play();
  }

  jumpLine(direction: -1 | 1) {
    const lines = this.doc()?.lines;
    if (!lines?.length) return;
    const time = this.estimatedTime() + this.offset();
    const index = this.line() >= 0 ? this.line() + direction :
      direction > 0 ? lines.findIndex(row => row.start > time) : lines.findLastIndex(row => row.start < time);
    if (lines[index]) this.seekLine(lines[index], lines[index].start, false);
  }

  toggleLoop() {
    if (this.loop()) { this.loop.set(undefined); this.updateText(); return; }
    const row = this.doc()?.lines[this.line()];
    if (!row || !this.seekable()) return;
    const start = Math.max(0, row.start - this.offset());
    const end = Math.min(this.duration(), row.end === undefined ? this.duration() : row.end - this.offset());
    if (end - start < 0.25) return;
    this.loop.set({ start, end });
    this.updateText();
  }

  private gain() { return clamp(this.dep.volume() * (this.soft() ? 0.15 : 1), 0, 1); }
  setSoft(enabled: boolean) {
    this.soft.set(enabled && this.playing() && this.seekable());
    this.updateVolume();
  }

  updateVolume() {
    const gain = this.gain();
    if (this.player) this.player.volume = gain;
  }

  private resetText() {
    ++this.lyricRevision;
    this.lyricRequest?.abort();
    this.lyricRequest = undefined;
    this.cloudDocument = false;
    this.doc.set(undefined);
    this.loop.set(undefined);
    this.line.set(-1);
    this.word.set(-1);
    this.lyricState.set(this.doc()?.lines.length ? "ready" : "empty");
    clearTimeout(this.lineTimer);
  }

  useLyrics(doc: LyricDocument) {
    this.resetText();
    this.doc.set(doc);
    this.lyricState.set(doc.lines.length ? "ready" : "empty");
    this.updateText();
  }

  ensureLyrics(retry = false, preview = false) {
    const track = this.track();
    if (!track || (!this.showText && !preview) || (!retry && (this.doc() || this.lyricState() === "loading"))) return;
    const remote = isCloudTrack(track);
    // A saved queue never contacts an audio source merely by being restored.
    if (remote && (!this.dep.online() || (this.dep.hasSource && !this.dep.hasSource(track)) || (!this.requestedCloud && !retry))) return;
    const revision = ++this.lyricRevision;
    this.lyricRequest?.abort();
    const request = this.lyricRequest = new AbortController();
    this.lyricState.set("loading");
    const result = remote
      ? this.dep.loadCloudLyrics?.(track, request.signal) ?? Promise.resolve(undefined)
      : track.id === firstPlay.id
        ? fetch(demoText).then(r => r.text()).then(text => new LyricDocument(text))
        : this.dep.lyrics(track);
    void result.then(doc => {
      if (revision !== this.lyricRevision || this.disposed) return;
      this.lyricRequest = undefined;
      this.cloudDocument = remote && !!doc;
      this.doc.set(doc);
      this.lyricState.set(doc?.lines.length ? "ready" : "empty");
      this.updateText();
    }, () => {
      if (revision === this.lyricRevision && !this.disposed) {
        this.lyricRequest = undefined;
        this.lyricState.set("error");
      }
    });
  }

  realign() {
    this.loop.set(undefined);
    this.updateText();
  }

  private updateText() {
    clearTimeout(this.lineTimer);
    if (!this.showText && !this.loop()) return;
    const at = this.estimatedTime();
    const loop = this.loop();
    if (loop && this.playing() && at >= loop.end - 0.002 && at > loop.start) {
      this.seekEngine(loop.start);
      return;
    }
    const time = at + this.offset();
    let next: number | undefined;
    if (this.showText) {
      const doc = this.isCloud() && !this.synced() ? undefined : this.doc();
      const idx = doc?.index(time) ?? -1;
      const line = doc?.lines[idx];
      const words = this.showWords ? line?.words : undefined;
      this.line.set(idx);
      this.word.set(words?.findLastIndex(w => w.start <= time && (w.end === undefined || w.end > time)) ?? -1);
      // The floating window displays whole lines. Respect explicit rests,
      // including times before the first line and gaps between two lines.
      if (this.playing()) next = line && !this.showWords
        ? line.end ?? doc?.lines[idx + 1]?.start
        : doc?.nextBoundary(time);
    }
    if (!this.playing()) return;
    // Schedule at most one boundary before the next expected sample.
    // When updates stall, stop advancing until a real sample arrives.
    const delta = Math.min((next ?? Infinity) - time, (loop?.end ?? Infinity) - at);
    const horizon = 0.55;
    const age = (performance.now() - this.timeAnchor) / 1000;
    if (delta > 0 && delta <= 0.30 && age + delta <= horizon) {
      this.lineTimer = setTimeout(() => this.updateText(), Math.ceil(delta * 1000) + 2);
    }
  }

  visibility(visible: boolean, showText: boolean, showWords = showText) {
    this.visible = visible;
    this.showText = showText;
    this.showWords = showWords;
    if (showText) this.ensureLyrics();
    this.updateText();
    this.checkIdle();
  }

  private checkIdle() {
    clearTimeout(this.releaseTimer);
    const idle = () => !this.intended() && !!this.player && !this.visible;
    if (!idle()) return;
    const generation = this.generation;
    this.releaseTimer = setTimeout(() => {
      if (generation === this.generation && idle()) this.stopEngine();
    }, 60000);
  }

  wake() {
    const player = this.player;
    if (!player || !this.playerReady) return;
    if (this.intended() && player.state === "paused") {
      this.interrupted(player);
    } else if (!this.intended() && player.state === "playing") player.pause();
    else if (this.intended() && Number.isFinite(player.currentTime) && player.currentTime > this.position())
      this.progress(player.currentTime);
  }

  private invalidateOpen() {
    ++this.generation;
    this.streamRequest?.abort();
    this.streamRequest = undefined;
    if (!this.player && !this.isCloud() && this.phase() === "loading") this.dep.cancelOpen?.();
  }

  private stopEngine() {
    this.invalidateOpen();
    this.synced.set(false);
    if (this.isCloud()) { this.line.set(-1); this.word.set(-1); }
    clearTimeout(this.streamTimer);
    this.streamTimer = undefined;
    clearTimeout(this.releaseTimer);
    clearTimeout(this.lineTimer);
    clearTimeout(this.loadTimer);
    clearTimeout(this.nativeTimer);
    this.playerReady = false;
    const old = this.player;
    this.player = undefined;
    old?.dispose();
    this.attachment?.release();
    this.attachment = undefined;
    this.requested = undefined;
  }

  dispose() {
    this.disposed = true;
    this.stopEngine();
    this.resetText();
  }
}
