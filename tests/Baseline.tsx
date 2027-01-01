// Decompose the NSH host without importing the application or its views.
// build-bench replaces the sole source with a generated calibration signal.
import { AudioPlayer, cleanup, MediaSession, mount, signal, Text, View } from "nsh";
import { Application, Tray, Window, windows } from "nsh/desktop";
import { ArtworkCache } from "toneply-native";
import { mkdir, writeFile } from "fs/promises";
import waveform from "../assets/FirstPlay/tide.mp3";
import trayIcon from "../assets/toneply-template.svg";

const [trial = "host", tag = "trial", fixture = ""] = Application.launch().args;
const streaming = trial.startsWith("stream-");
const scenario = streaming ? trial.slice(7) : trial;
if (streaming ? (!["audio", "tray-window", "tray-window-paused"].includes(scenario) ||
    !/^http:\/\/127\.0\.0\.1:51872\/toneply\/[a-f0-9]{32}\/fixture\.flac$/.test(fixture)) : fixture !== "") {
  throw Error("unexpected calibration source");
}
const started = performance.now();

function Baseline() {
  const idle = scenario === "tray-window-paused";
  const surface = signal(idle || scenario.endsWith("-window"));
  const muted = true;
  const session = scenario.startsWith("session") || scenario.startsWith("tray");
  const tray = scenario.startsWith("tray");
  const play = !scenario.startsWith("host");
  let player = play ? new AudioPlayer(streaming ? fixture : waveform, { volume: 0 }) : undefined;
  let duration = 0, posMs = 0, lastTick = 0;
  let failures = 0, starts = 0, samples = 0, previous = 0, longestGap = 0, discontinuities = 0;
  const report = process.dataDir! + "/" + (/^[a-zA-Z0-9_-]{1,55}$/.test(tag) ? tag : "trial") + ".json";
  const events: { ms: number; name: string; phase: string; at: number; windows: string[]; rendered: string[] }[] = [];
  function snapshot(name: string) {
    const elapsed = Math.round(performance.now() - started);
    const views = windows();
    events.push({ name, ms: elapsed, phase: player?.state ?? "none", at: player?.currentTime ?? 0,
      windows: views.map(w => w.id), rendered: views.filter(w => w.state()?.visible).map(w => w.id) });
    return elapsed;
  }
  async function record(name: string) {
    const elapsed = snapshot(name);
    await mkdir(process.dataDir!, { recursive: true });
    await writeFile(report, JSON.stringify({ scenario: trial, elapsed, starts, samples, longestGap, discontinuities,
      failures, events, duration: player?.duration || duration, posMs: play ? posMs : undefined, muted }));
  }
  cleanup(Application.on("quit", () => record("quit")));
  if (tray) Tray.set({ icon: trayIcon, tooltip: "ToneplyBench", menu: [
    { label: "暂停", onSelect: () => player?.pause() },
    { label: "退出", onSelect: () => Application.quit() },
  ] });
  if (session) {
    MediaSession.metadata = { title: "样本", artist: "Toneply", album: "基准" };
    MediaSession.setActionHandler("play", () => { void player?.play(); });
    MediaSession.setActionHandler("pause", () => player?.pause());
    MediaSession.setActionHandler("stop", () => player?.pause());
  }
  // Match every local and loopback pair at one second of confirmed play.
  // Never pause an HTTP player solely because load() or play() completed.
  let close: number | undefined, settled: number | undefined, trim: number | undefined;
  let release: number | undefined, reclaim: number | undefined;
  function settle() {
    if (surface()) snapshot("window");
    surface.set(false);
    if (idle) {
      player?.pause();
      if (session) MediaSession.playbackState = "paused";
      release = setTimeout(() => {
        if (!player || player.state !== "paused") { failures++; return; }
        snapshot("idle");
        duration = player.duration;
        player.dispose();
        player = undefined;
        void record("released");
      }, 60000);
      reclaim = setTimeout(() => ArtworkCache.releaseUnused(), 61500);
    }
    settled = setTimeout(() => { void record("settled"); }, 320);
    trim = setTimeout(() => ArtworkCache.setBrowsing(false), 3750);
  }
  if (player) {
    player.on("progress", ({ currentTime }) => {
      if (currentTime === previous || player?.state !== "playing") return;
      const tick = Math.round(performance.now() - started);
      if (!posMs && currentTime > 0) {
        posMs = tick;
        close = setTimeout(settle, 1000);
      }
      if (samples++) {
        if (currentTime < previous || currentTime - previous > 1) discontinuities++;
        longestGap = Math.max(longestGap, tick - lastTick);
      }
      previous = currentTime;
      lastTick = tick;
    });
    player.on("error", () => { failures++; });
    player.on("load", () => {
      void player?.play().then(() => {
        starts++;
        if (session) MediaSession.playbackState = "playing";
      }, () => { failures++; });
    });
    player.preload();
  } else close = setTimeout(settle, 1300);
  cleanup(() => {
    clearTimeout(close); clearTimeout(settled); clearTimeout(trim);
    clearTimeout(release); clearTimeout(reclaim);
    if (tray) Tray.set(null);
    player?.dispose();
  });
  return <Window id="main" open={surface()} onOpenChange={e => surface.set(e.open)}
    defaultSize={{width: 1230, height: 798}} title="Toneply · 基准">
    <View style={{ flex: 1 }}><Text>Toneply</Text></View>
  </Window>;
}
mount(Baseline);
