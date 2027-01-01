import { cleanup, platform, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { exists, readdir, stat } from "fs/promises";
import process from "process";
import { fileURLToPath } from "url";
import { StagedAudio } from "toneply-native";
import { LocalSession } from "../src/local";
import { firstPlay } from "../src/media";
import { Playback } from "../src/playback";
import { blankQueue } from "../src/queue";

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const normalized = (path: string) => path.replaceAll("\\", "/").toLowerCase();
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}

// The Windows driver supplies the precise temporary file URLs it will drop.
// No picker, user library, production settings, or online service is involved.
export function WinLocalProbe(files: string[], unselected: string) {
  const stage = signal("DROP");
  const main = signal(true);
  const mini = signal(false);
  const session = new LocalSession(undefined, StagedAudio);
  const started: string[] = [];
  const copies: { path: string; releases: number }[] = [];
  const player = new Playback({
    async open(track) {
      const source = await session.open(track);
      // Media Foundation receives a native path. Unlike the drop URIs, it
      // must not go through another round of URL or percent decoding.
      const copy = { path: source.url, releases: 0 };
      copies.push(copy);
      return { url: source.url, release() { copy.releases++; source.release(); } };
    },
    lyrics: track => session.lyrics(track),
    // Playback sets this gain in the native player's constructor, before preload.
    volume: () => 0, online: () => false, offset: () => 0,
    started: track => started.push(track.id), checkpoint() {},
    async resolve() { throw Error("network playback requested"); },
  });
  const dispose = () => { player.dispose(); session.dispose(); };
  cleanup(dispose);

  async function until(predicate: () => boolean, reason: string) {
    const limit = performance.now() + 5500;
    while (!predicate()) {
      check(!player.problem(), player.problem());
      check(performance.now() < limit, reason + " at " + player.phase() + " " + player.position());
      await wait(35);
    }
  }
  function cue(text: string, translation: string) {
    const line = player.doc()?.lines[player.line()];
    check(line?.text === text && line.translation === translation, "incorrect cue for " + text);
  }
  async function exercise(uris: string[]) {
    stage.set("GRANTS");
    check(platform.os === "windows", "native Windows host required");
    check(uris.length === 6 && uris.every((url, i) =>
      normalized(fileURLToPath(url)) === normalized(fileURLToPath(files[i]))), "unexpected drop");
    const denied = fileURLToPath(unselected);
    check(await stat(denied).then(() => false, () => true), "sibling readable without a drop");
    const rejection = await StagedAudio.prepare(denied).then(lease => {
      StagedAudio.release(lease.token);
      return "accepted";
    }, e => e.code);
    check(rejection === "ERR_ACCESS_DENIED", "unselected staging: " + rejection);
    const { tracks, warnings } = await session.add(uris);
    check(!warnings.length, warnings.join(" "));
    check(tracks.length === 2 && tracks[0].title === "静音 #1" && tracks[1].title === "静音 #2",
      "Windows path or drop order mismatch");
    session.retain(tracks);
    check(!!process.dataDir, "native host did not provide a private data directory");
    const dir = process.dataDir + "/toneply-audio-v1";
    async function held(index: number) {
      const copy = copies[index];
      check(copy && !copy.releases && /^[a-z]:\\/i.test(copy.path) &&
        normalized(copy.path).startsWith(normalized(dir + "/clip-")),
        "missing or prematurely released lease");
      const source = fileURLToPath(uris[3 * index]);
      check((await stat(copy.path)).size === (await stat(source)).size, "staged size mismatch");
    }
    async function playing(index: number, seconds: number) {
      await until(() => player.track()?.id === tracks[index].id && player.playing() &&
        player.position() > 0.2 && player.lyricState() === "ready", "WAV playback");
      check(Math.abs(player.duration() - seconds) < 0.1, "wrong WAV duration");
      await held(index);
      cue((index + 1) + " A", (index + 1) + " 甲");
    }

    stage.set("PLAY");
    player.start([tracks[0], firstPlay, tracks[1]]);
    player.visibility(true, true);
    await playing(0, 10);
    const at = player.position(), clock = performance.now();
    await until(() => player.position() > at + 0.85, "native progress");
    const elapsed = (performance.now() - clock) / 1000, delta = player.position() - at;
    check(elapsed > 0.5 && Math.abs(delta - elapsed) < 0.65, "media clock never advanced in real time");
    player.pause();
    player.seek(3.25);
    await wait(400);
    check(player.phase() === "paused" && Math.abs(player.position() - 3.25) < 0.05, "paused seek drift");
    cue("1 B", "1 乙");
    await held(0);

    // Windows quits on closing the last window. Keep the compact player alive
    // as in the desktop app and let the native test agent close the main one.
    mini.set(true);
    await until(() => !!Window.get("mini"), "mini window");
    stage.set("CLOSE");
    await until(() => !main() && !Window.get("main"), "native close");
    player.visibility(false, false);
    await wait(500);
    check(!!Window.get("mini") && !Window.get("main") && player.phase() === "paused" &&
      Math.abs(player.position() - 3.25) < 0.05, "pause or compact window lost during close");
    stage.set("REOPEN");
    main.set(true);
    await until(() => !!Window.get("main"), "window reopen");
    mini.set(false);
    player.visibility(true, true);
    player.play();
    await until(() => player.playing() && player.position() > 3.65, "resume after reopen");
    check(player.position() < 5 && started.length === 1 && copies.length === 1, "reopen restarted playback");
    await held(0);
    player.seek(5.5);
    await until(() => player.position() > 5.75, "playing seek");
    cue("1 C", "1 丙");

    stage.set("ADVANCE");
    player.seek(player.duration() - 0.8);
    await until(() => player.track()?.id === firstPlay.id && player.playing() &&
      player.position() > 0.75 && player.lyricState() === "ready" && player.line() === 0, "demo handoff");
    check(copies[0].releases === 1 && Math.abs(player.duration() - firstPlay.duration) < 1,
      "first lease or bundled demo duration");
    check(!!player.doc()?.lines[0].translation, "missing bundled demo translation");
    const deferredFirst = await exists(copies[0].path);
    player.next();
    await playing(1, 8);
    check(!await exists(copies[0].path), "previous staged file survived the next prepare");
    check(copies[0].path !== copies[1].path, "reused staging path");
    player.seek(player.duration() - 0.8);
    await until(() => player.phase() === "ended", "natural completion");
    check(!player.intended() && started.join() === [tracks[0].id, firstPlay.id, tracks[1].id].join(),
      "unexpected play count or order");
    check(copies.map(copy => copy.releases).join() === "1,1", "missing or duplicate release at end");

    stage.set("RELEASE");
    player.setQueue(blankQueue());
    dispose();
    check(!player.track() && !player.doc() && !player.playing(), "player survived disposal");
    check(await session.open(tracks[1]).then(() => false, () => true), "session survived disposal");
    await wait(350);
    // Media Foundation can close its file asynchronously. A subsequent
    // prepare sweeps such a file. Count that path explicitly in the report.
    const deferredLast = await exists(copies[1].path);
    if (deferredLast) {
      const sweep = await StagedAudio.prepare(fileURLToPath(uris[3]));
      StagedAudio.release(sweep.token);
    }
    check((await readdir(dir)).length === 0, "staged copies left after release and sweep");
    const deferred = Number(deferredFirst) + Number(deferredLast);
    stage.set("PASS MF WAV/demo/WAV, " + elapsed.toFixed(2) + "s wall, " + delta.toFixed(2) +
      "s media, pause/seek/reopen, cues, 2 leases released, " + deferred + " deferred, 0 files left");
  }

  return <>
    <Window id="main" title="Toneply Windows audio probe" open={main()}
      onOpenChange={e => main.set(e.open)} defaultSize={{ width: 650, height: 180 }}>
      <View testID="drop" class="flex-1" onFileDrop={e => {
        if (stage() !== "DROP") return;
        void exercise(e.uris).catch(error => {
          dispose();
          main.set(true);
          stage.set("FAIL " + stage() + " " + String(error));
        });
      }}>
        <Text>{stage()}</Text>
        <Text>{player.track()?.title}</Text>
        <Text>{player.doc()?.lines[player.line()]?.text}</Text>
      </View>
    </Window>
    <Window id="mini" title="Paused" open={mini()} defaultSize={{ width: 300, height: 90 }}>
      <Text>Paused</Text>
    </Window>
  </>;
}
