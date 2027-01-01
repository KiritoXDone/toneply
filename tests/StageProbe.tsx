import { AudioPlayer, Text, View, signal } from "nsh";
import { exists, readdir, stat, unlink, writeFile } from "fs/promises";
import process from "process";
import { fileURLToPath } from "url";
import { StagedAudio } from "toneply-native";

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const code = (error: unknown) => String((error as { code?: string }).code);

function check(condition: boolean, message: string) {
  if (!condition) throw Error(message);
}

async function verifyLimits(source: string, oversize: string) {
  const privateFile = process.dataDir + "/unselected-" + Date.now() + ".wav";
  await writeFile(privateFile, new Uint8Array([0]));
  try {
    for (const path of [privateFile, "relative.wav", "/a/../data.wav", "file://" + source]) {
      const result = await StagedAudio.prepare(path).then(() => "accepted", code);
      check(result === "ERR_ACCESS_DENIED", "unselected path " + result);
      const tags = await StagedAudio.details(path, 128).then(() => "accepted", code);
      check(tags === "ERR_ACCESS_DENIED", "unselected tag read " + tags);
    }
  } finally {
    await unlink(privateFile);
  }
  const result = await StagedAudio.prepare(oversize).then(() => "accepted", code);
  check(result === "ERR_AUDIO_TOO_LARGE", "1 GiB limit " + result);

  const leases = await Promise.all(Array.from({ length: 32 }, () =>
    StagedAudio.prepare(source).catch(e => {
      check(code(e) === "ERR_AUDIO_CANCELLED", "unexpected rejection " + String(e));
      return undefined;
    }),
  ));
  const last = leases.pop();
  if (!last) throw Error("latest request was cancelled");
  const copy = fileURLToPath(last.url);
  const dir = copy.slice(0, copy.lastIndexOf("/"));
  try {
    for (const old of leases) if (old) StagedAudio.release(old.token);
    StagedAudio.cancelPending();
    check((await stat(copy)).size === (await stat(source)).size, "wrong lease retained");
    check((await readdir(dir)).length === 1, "concurrent requests retained multiple copies");
  } finally {
    StagedAudio.release(last.token);
  }
  check((await readdir(dir)).length === 0, "release left a private copy");
}

async function exercise(source: string, seconds: number, early: boolean) {
  const size = (await stat(source)).size;
  if (seconds === 400) check(size > 64 * 1024 * 1024, "WAV fixture is too small");
  const started = performance.now();
  const lease = await StagedAudio.prepare(source);
  const elapsed = performance.now() - started;
  const copy = fileURLToPath(lease.url);
  let time = 0, duration = 0, error = "", ended = false;
  const player = new AudioPlayer(lease.url, { volume: 0 });
  player.on("load", event => {
    duration = event.duration;
    if (early) StagedAudio.release(lease.token);
  });
  player.on("progress", event => { time = event.currentTime; });
  player.on("error", event => { error = event.code + " " + event.message; });
  player.on("end", () => { ended = true; });
  async function until(predicate: () => boolean, label: string) {
    const deadline = performance.now() + 6500;
    while (!predicate()) {
      check(!error, error);
      check(performance.now() < deadline, label + " timed out at " + time + "s " + player.state);
      await sleep(25);
    }
    check(!error, error);
  }
  try {
    check(copy !== source && copy.includes("/toneply-audio-v1/clip-"), "unexpected destination");
    StagedAudio.release("stale");
    check((await stat(copy)).size === size, "stale token or truncated copy");
    player.preload();
    await until(() => duration > 0, "load");
    check(Math.abs(seconds - duration) < 1, "duration " + duration);
    check((await exists(copy)) === !early, "release timing");
    await player.play();
    await until(() => time >= 0.25, "play");
    player.pause();
    await sleep(80);
    const position = seconds === 400 ? 340.75 : 71;
    player.seek(position);
    await until(() => Math.abs(time - position) < 0.2, "paused seek");
    await sleep(200);
    check(player.state === "paused" && Math.abs(time - position) < 0.2, "pause drift");
    await player.play();
    await until(() => time > position + 0.4 && time < position + 4, "resume");
    player.seek(15.5);
    await until(() => time > 15.8 && time < 18, "backward seek");
    player.seek(duration - 0.75);
    await until(() => ended, "end");
  } finally {
    player.dispose();
    StagedAudio.release(lease.token);
    StagedAudio.release(lease.token);
  }
  check(!await exists(copy), "released file leaked");
  check((await stat(source)).size === size, "source size changed");
  console.log(source.split(".").pop(), size, early ? "load" : "dispose", elapsed.toFixed(2) + "ms");
}

export function StageProbe() {
  const result = signal("drop");
  async function run(uris: string[]) {
    const files = uris.map(uri => fileURLToPath(uri));
    if (files[0]?.endsWith("/tagged.flac")) {
      check(files.length === 3, "missing metadata fixtures");
      const lease = await StagedAudio.prepare(files[0]);
      try {
        for (const file of files) {
          for (const size of [0, 128, 512]) {
            const { title, artist, album, jpeg } = await StagedAudio.details(file, size);
            const format = file.slice(file.lastIndexOf("."));
            check(title === "听一阵风" && artist === "叠音" && album === "相册", "tag mismatch " + format);
            check(jpeg instanceof Uint8Array, "expected binary thumbnail");
            check(size === 0 ? !jpeg.length : jpeg[0] === 255 && jpeg[1] === 216 && jpeg.length <= 384 * 1024,
              "cover mismatch " + format + " " + size);
          }
        }
        check(await exists(fileURLToPath(lease.url)), "tag read interrupted active playback");
        check(await StagedAudio.details(files[0], 1024).then(() => false, () => true), "size limit");
      } finally { StagedAudio.release(lease.token); }
      result.set("PASS selected tags and bounded embedded thumbnails");
    } else if (files[0]?.endsWith("/large.wav")) {
      check(files.length === 2 && files[1].endsWith("/oversize.wav"), "missing size fixture");
      await verifyLimits(files[0], files[1]);
      for (const early of [true, false]) await exercise(files[0], 400, early);
      result.set("PASS staging limits, cancellation, large WAV");
    } else {
      check(files.length === 4, "incomplete format drop");
      for (const path of files) await exercise(path, 90, true);
      result.set("PASS early release, pause, seek and completion");
    }
  }
  return <View class="flex-1" testID="drop"
    onFileDrop={event => void run(event.uris).catch(e => result.set("FAIL " + String(e)))}>
    <Text>{result()}</Text>
  </View>;
}
