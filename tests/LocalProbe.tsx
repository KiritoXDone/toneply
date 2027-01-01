import { cleanup, Image, signal, Text, View, type AudioPlayer } from "nsh";
import { Application, Window } from "nsh/desktop";
import { LocalSession } from "../src/local";
import { Playback } from "../src/playback";
import { blankQueue } from "../src/queue";

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}

async function revoked(url: string) {
  check(url.startsWith("blob:"), "non-blob attachment");
  check(await fetch(url).then(() => false, () => true), "live URL after release");
}

// The isolated NSH app in scripts/local-smoke.sh runs with real AppKit
// windows, file grants, image decoding and native AudioPlayer events.
export function LocalProbe() {
  const session = new LocalSession();
  const visible = signal(true);
  const stage = signal("DROP");
  const report = signal("");
  const audio: string[] = [];
  const started: string[] = [];
  let coverWidth = 0;
  let imageError = "";
  let closedAt: number | undefined;
  const player = new Playback({
    async open(track) {
      const source = await session.open(track);
      audio.push(source.url);
      return source;
    },
    lyrics: track => session.lyrics(track),
    online: () => false, volume: () => 0, offset: () => 0,
    started: track => started.push(track.album), checkpoint() {},
    async resolve() { throw Error("Unexpected online player"); },
  });
  const dispose = () => { player.dispose(); session.dispose(); };
  cleanup(dispose);
  cleanup(Application.on("lastWindowClosed", () => {
    closedAt = player.position();
    player.visibility(false, false);
  }));

  async function until(ready: () => boolean, reason: string) {
    const deadline = performance.now() + 5000;
    while (!ready()) {
      check(!imageError && !player.problem(), imageError || player.problem());
      check(performance.now() < deadline, reason + " (" + player.phase() + ", " + player.position() + ")");
      await wait(40);
    }
  }
  function cue(index: number) {
    const line = player.doc()?.lines[player.line()];
    const ext = player.track()!.album.toLowerCase();
    check(line?.text === ext + " " + "ABCD"[index] &&
      line.translation === ext + " " + "甲乙丙丁"[index], "wrong bilingual cue for " + ext);
  }

  async function exercise(uris: string[]) {
    stage.set("IMPORT");
    const { tracks, warnings } = await session.add(uris);
    check(!warnings.length, warnings.join(" "));
    check(tracks.map(t => t.album).join() === "WAV,FLAC,MP3,M4A,AAC,CAF,AIF,AIFF", "missing or reordered formats");
    session.retain(tracks);
    player.start(tracks);
    player.visibility(true, true);
    async function playing(i: number) {
      const track = tracks[i];
      await until(() => player.track()?.id === track.id && player.playing() && player.position() > 0.2 &&
        player.lyricState() === "ready" && coverWidth === 40 + 2 * i, "loading " + track.album);
      check(Math.abs(player.duration() - 10) < 0.25, "wrong duration for " + track.album);
      check(track.title === "静音 #" + track.album.toLowerCase(), "damaged file URI");
      check(started[i] === track.album && audio.length === i + 1, "duplicate or missing start");
      cue(0);
      await revoked(audio[i]);
    }
    await playing(0);

    // Simulate a transport interruption below the app's controls. The NSH
    // player changes its state independently and does not post a pause event.
    stage.set("INTERRUPT");
    const engine = (player as unknown as { player: AudioPlayer }).player;
    player.setSoft(true);
    const beforePause = performance.now();
    engine.pause();
    await until(() => engine.state === "paused", "native pause not acknowledged");
    await until(() => player.phase() === "paused" && !player.intended(), "missed native pause");
    const pauseMS = Math.round(performance.now() - beforePause);
    check(!player.soft() && Math.abs(engine.currentTime - player.position()) < 0.02, "stale pause state");
    const stopped = player.position();
    // An unsolicited platform restart must not override a user pause.
    await engine.play();
    await until(() => engine.state === "paused", "unexpected restart was not stopped");
    check(!player.playing() && !player.intended() && player.position() === stopped, "unexpected position change");
    player.play();
    await until(() => player.playing() && player.position() > stopped + 0.05, "explicit resume failed");
    check(audio.length === 1 && started.length === 1, "interruption reopened or double counted the track");

    stage.set("SEEK");
    player.pause();
    player.seek(1.75);
    await wait(450);
    check(player.phase() === "paused" && Math.abs(player.position() - 1.75) < 0.03, "paused seek drift");
    cue(1);
    player.toggleLoop();
    check(player.loop()?.start === 1.5 && player.loop()?.end === 2.5, "wrong loop boundaries");
    player.play();
    let last = player.position(), wraps = 0;
    await until(() => {
      const at = player.position();
      check(at >= 1.5 && at < 2.5, "loop escaped");
      cue(1);
      if (last - at > 0.4) wraps++;
      last = at;
      return wraps >= 2;
    }, "single-line loop did not repeat");
    player.toggleLoop();
    player.seek(3.2);
    await until(() => player.position() > 3.3, "no progress after loop");
    cue(2);

    // The runner presses the AppKit close button. Only the test's own
    // controlled Window reopens, after a full interval with zero windows.
    stage.set("CLOSE");
    await until(() => closedAt !== undefined && !visible() && !Window.get("main"), "window did not close");
    await wait(1500);
    const background = player.position() - closedAt!;
    check(!Window.get("main") && player.playing() && background > 0.9, "stalled without windows");
    stage.set("REOPEN");
    visible.set(true);
    player.visibility(true, true);
    await until(() => !!Window.get("main"), "window did not reopen");
    cue(3);
    check(audio.length === 1 && started.length === 1, "reopening restarted audio");

    player.seek(player.duration() - 0.6); // Native end must advance exactly once.
    await playing(1);
    for (let i = 1; i < tracks.length; i++) {
      if (i > 1) {
        player.next();
        await playing(i);
      }
      const ext = tracks[i].album;
      player.pause();
      player.seek(6);
      await wait(80);
      player.seek(1.75);
      await wait(350);
      check(player.phase() === "paused" && player.position() === 1.75, "paused seek drift for " + ext);
      cue(1);
      player.play();
      await until(() => player.playing() && player.position() > 1.85, "seek resume for " + ext);
      check(player.position() < 2.5, "stale progress after a second seek for " + ext);
      cue(1);
    }
    player.seek(player.duration() - 0.6);
    await until(() => player.phase() === "ended", "queue did not stop");
    check(!player.intended() && started.length === tracks.length, "unexpected playback after queue end");

    stage.set("RELEASE");
    const final = tracks[tracks.length - 1];
    session.retain([final]);
    for (const track of tracks.slice(0, -1)) await revoked(track.artwork!);
    check(final.artwork && final.artwork.startsWith("blob:") && (await fetch(final.artwork)).ok, "last cover lost");
    player.setQueue(blankQueue());
    dispose();
    await revoked(final.artwork);
    check(await session.open(final).then(() => false, () => true), "file still available after disposal");
    check(!player.track() && !player.doc() && !player.loop() && !player.playing(), "retained playback state");
    report.set(started.join(", ") + " • interrupted in " + pauseMS + "ms, 8 covers, bilingual cues, paused seek, " + wraps +
      " loops, " + background.toFixed(2) + "s windowless playback, reopen, auto-advance, skip, release");
    stage.set("PASS");
  }
  return <Window id="main" open={visible()} onOpenChange={e => visible.set(e.open)}
    defaultSize={{ width: 820, height: 260 }}>
    <View testID="drop" class="flex-1" onFileDrop={e => {
      void exercise(e.uris).catch(error => {
        visible.set(true);
        stage.set("FAIL " + stage() + " " + String(error));
      });
    }}>
      <Text>{stage()}</Text>
      <Text>{report()}</Text>
      <Image src={player.track()?.artwork} style={{ width: 54, height: 40 }}
        onLoad={e => { coverWidth = e.size.width; }}
        onError={e => { imageError = e.message; }} />
    </View>
  </Window>;
}
