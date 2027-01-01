// Only for the isolated macOS storage-test identity in scripts/storage-smoke.sh.
import { signal, Storage, Text, View } from "nsh";
import { readFile, rename, unlink, writeFile } from "fs/promises";
import { initialState, Repository } from "../src/library";
import { replace } from "../src/queue";

const key = "toneply.v1";
const path = (slot: number) => process.dataDir + "/toneply/library-" + slot + ".json";
function check(condition: boolean, message: string) {
  if (!condition) throw Error(message);
}

async function exercise() {
  if ((await Storage.getItem(key)) !== null) throw Error("storage fixture must be isolated");
  const repo = new Repository(), state = initialState();
  state.preferences.online = false;
  await repo.save(state);
  check(!(await new Repository().read()).preferences.online, "lost small snapshot");
  const songs = Array.from({ length: 5000 }, (_, i) => ({
    id: "sample:" + (10000 + i), title: "合成目录样本 " + i, artist: "测试", album: "叠音", duration: 123,
  }));
  state.queue = replace(state.queue, songs, 4111);
  state.library.likes = songs.slice(0, 500);
  state.library.playlists = [{ id: "example", name: "本机恢复", tracks: songs }];
  state.position = 45.75;
  const started = performance.now();
  await repo.save(state);
  const written = performance.now();
  const pointer = await Storage.getItem(key);
  check(pointer === "@1" && (await readFile(path(1),"utf8")).length > 131072, "wrong large slot");
  const loaded = await new Repository().read();
  const restored = performance.now();
  check(loaded.queue.entries.length === 5000 && loaded.library.likes.length === 500, "lost entries");
  check(loaded.queue.current === state.queue.current && loaded.position === 45.75, "lost cursor");
  // Backups may predate the user's decision to turn networking off.
  state.preferences.online = true;
  await Promise.all([repo.save({ ...state, position: 10 }), repo.save({ ...state, position: 20 })]);
  check((await new Repository().read()).position === 20, "out-of-order writes");
  await rename(path(1), path(1) + ".offline");
  const unavailable = new Repository();
  check(await unavailable.read().then(() => false, () => true), "I/O failure restored stale data");
  check(await unavailable.save(state).then(() => false, () => true), "I/O failure allowed writes");
  await rename(path(1) + ".offline", path(1));
  check((await new Repository().read()).position === 20, "transient error damaged current slot");
  const newer = '{"version":2,"future":"retain me"}';
  await writeFile(path(1), newer);
  const olderBuild = new Repository();
  check(await olderBuild.read().then(() => false, () => true), "reverted newer archive to older generation");
  check(await olderBuild.save(state).then(() => false, () => true), "allowed a downgrade write");
  check(await readFile(path(1), "utf8") === newer, "overwrote newer generation");
  await writeFile(path(1), "{");
  const fallback = new Repository();
  const backup = await fallback.read();
  check(backup.position === 10 && !backup.preferences.online && fallback.readOnly, "unsafe backup recovery");
  check(await fallback.save(state).then(() => false, () => true), "writable backup");
  check(await readFile(path(1), "utf8") === "{", "overwrote active slot while recovering");
  await writeFile(path(0), "broken");
  const damaged = new Repository();
  check(await damaged.read().then(() => false, () => true), "failed to detect unreadable generations");
  check(await damaged.save(initialState()).then(() => false, () => true), "overwrote corrupt library");
  check(await readFile(path(0), "utf8") === "broken", "file changed during recovery");
  // Recreate both file slots, then shrink, restart and expand again.
  await Storage.removeItem(key);
  const cold = new Repository();
  await cold.save(state);
  const large = await readFile(path(1), "utf8");
  check((await new Repository().read()).library.playlists.length === 1, "missing first large snapshot");
  await writeFile(path(0), large);
  await writeFile(path(1), "{");
  check(await new Repository().read().then(() => false, () => true), "treated stray file as backup");
  await writeFile(path(1), large);
  await cold.save(state);
  const small = initialState();
  small.preferences.online = false;
  small.preferences.fontSize = 36;
  await cold.save(small);
  const expanded = new Repository();
  check((await expanded.read()).preferences.fontSize === 36, "lost most recent inline preferences");
  await expanded.save(state);
  await writeFile(path(1), "{");
  const recent = await new Repository().read();
  check(recent.preferences.fontSize === 36 && !recent.library.likes.length &&
    !recent.library.playlists.length, "resurrected deleted records across inline storage");
  await Storage.removeItem(key);
  await unlink(path(1));
  await unlink(path(0));
  return "PASS 5000 rows saved " + (written - started).toFixed(1) + "ms restored " +
    (restored - written).toFixed(1) + "ms, ordered writes, fallback and corruption";
}

export function StorageProbe() {
  const status = signal("checking");
  queueMicrotask(() => void exercise().then(value => status.set(value), error => status.set("FAIL " + String(error))));
  return <View style={{ flex: 1 }}><Text>{status()}</Text></View>;
}
