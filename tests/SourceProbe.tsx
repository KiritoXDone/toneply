// Mounted only by scripts/source-smoke.mjs in a disposable native NSH app.
import { Storage, View } from "nsh";
import { writeFile } from "fs/promises";
import { SourceError, type Issue } from "../src/audioSource";
import { firstPlay, type Track } from "../src/media";
import type { SearchRows, SourceIO, SourceOperation } from "../src/source";
import { isolatedSource } from "../src/sourceAdapter";
import { operations, requested, translated } from "../src/sourceData";
import { readSourceFile, SourceFiles, sourcePackageDigest, type SourcePackage } from "../src/sourceFiles";
import { SourceRuntime } from "../src/sourceRuntime";
import { SourceSession } from "../src/sourceSession";

function check(ok: unknown, label: string): asserts ok {
  if (!ok) throw Error(label);
}

async function rejected(promise: Promise<unknown>, reason: Issue) {
  try { await promise; } catch (error) {
    if (error instanceof SourceError && error.reason === reason) return;
    throw error;
  }
  throw Error("Expected rejection: " + reason);
}

const signal = new AbortController().signal;
const start = { offset: 0 };
const rows = <T,>(result: SearchRows<T>) => Array.isArray(result) ? result : result.rows;

async function activate(pkg: SourcePackage) {
  const runtime = new SourceRuntime(pkg.key, {});
  const session = new SourceSession(isolatedSource(pkg, runtime), runtime, await sourcePackageDigest(pkg));
  session.restore(pkg.build);
  check(!session.policy().grants.length && !session.connected(), "unexpected initial access");
  session.grant("network", true);
  session.grant("storage", true);
  check(!session.allows("network") && !session.allows("storage"), "undeclared access");
  session.enabled.set(true);
  session.resume();
  return session;
}

function actions(session: SourceSession) {
  const seen = new Set<SourceOperation>();
  async function call<K extends SourceOperation>(op: K, input: SourceIO[K][0], userAction = false) {
    const value = await session.run(op, input, signal, userAction);
    seen.add(op);
    return value;
  }
  return { call, seen };
}
type Call = ReturnType<typeof actions>["call"];

async function catalog(session: SourceSession, call: Call) {
  const source = session.source, c = source.catalog!;
  const read = <T,>(job: (task: AbortSignal) => Promise<T>) => session.invoke(signal, job);
  check(requested(source).join() === "cloud,devices" && !session.policy().grants.length, "default permissions");
  check(!await call("profile", {}) && !session.connected(), "initial profile");
  await rejected(call("playlists", start), "signIn");
  await rejected(call("signIn", {}), "denied");
  check((await call("settings", {})).mood === "dawn", "initial settings");
  const home = await call("home", {});
  check(home.sections[0].tracks?.[0].id === "island:1" && home.sections[1].lists?.length === 2, "home");
  check(translated(source, home.title, home.title, "en") === "Pier picks", "page translation");
  const change = { key: "mood", value: "dusk" };
  await rejected(call("setSetting", change), "denied");
  await call("setSetting", change, true);
  check((await call("settings", {})).mood === "dusk" &&
    (await call("home", { page: "pier" })).sections[0].tracks?.[0].id === "island:4", "setting effect");
  check((await call("home", { page: "shelf" })).sections[0].lists?.[0].kind === "album", "second page");

  const [chart] = await read(task => c.charts!(task));
  const [pick] = await read(task => c.recommendations!(1, "暮色", task));
  check(chart.source === source.key && chart.count === 4 && pick.id === 102, "charts and recommendations");
  check((await read(task => c.songs!(chart, task))).length === chart.count, "chart tracks");
  check((await read(task => c.suggest!("渡轮", task))).some(name => name.includes("渡轮")), "suggestions");
  const tracks = rows(await read(task => c.searchSongs!("浮标", 1, 1, task)));
  check(tracks.length === 1 && tracks[0].id === "island:2", "search page");
  const track = await read(task => c.song!(1, task));
  check(track.id === "island:1" && track.duration === 66.5, "individual track");
  for (const kind of ["artist", "album", "playlist"] as const) {
    const lists = rows(await read(task => c.searchCollections!("示例", kind, 0, 1, task)));
    check(lists.length === 1 && lists[0].kind === kind && lists[0].source === source.key, "search " + kind);
  }

  // Resolve metadata only. The test host has no audio capability or player.
  check(source.qualities?.length === 2, "demo qualities");
  for (const { id, label, lossless } of source.qualities) {
    session.quality(id);
    const stream = await session.resolve(track, signal, session.policy().quality);
    check(stream.url === "toneply:sample" && stream.format === "mp3" && stream.quality === id &&
      label.includes("演示") && !lossless && !stream.bitrate && !stream.bitDepth, "sample metadata " + id);
  }
  await rejected(session.resolve(track, signal, "unknown"), "unavailable");
  const lyrics = await read(task => source.lyrics!(track, task));
  check(lyrics && lyrics.lines[1].words.length === 5 && lyrics.lines.every(line => line.translation) &&
    lyrics.index(6.5) === 1 && lyrics.nextBoundary(6.5) === 7, "word timing and translations");
  check((await call("fm", {}))[0].id !== (await call("fm", {}))[0].id, "FM rotation");
  const [station] = (await call("stations", start)).rows;
  check((await call("stationNext", { id: station.id }))[0].id === track.id, "station cursor");
  return { track, pick };
}

async function playlists(call: Call, trackId: string) {
  const { id, count, owned } = await call("createPlaylist", { title: "示例新歌单" }, true);
  check(id && owned && count === 0, "create playlist");
  await call("renamePlaylist", { id, title: "示例港湾" }, true);
  const lookup = async () => (await call("playlists", start)).rows.find(list => list.id === id);
  for (const key of [trackId, "island:2", "island:3", "island:4", trackId])
    await call("addToPlaylist", { id, trackId: key }, true);
  const list = await lookup();
  check(list?.title === "示例港湾" && list.count === 4, "rename and deduplicate");
  const read = (offset = 0) => call("playlist", { id, offset });
  check((await read()).more && (await read(3)).rows[0].id === "island:4", "playlist paging");
  await call("movePlaylistTrack", { id, trackId: "island:4", from: 3, to: 0 }, true);
  await call("removeFromPlaylist", { id, trackId, index: 0 }, true);
  check((await read()).rows[0].id === "island:4", "move and stale index guard");
  await call("removeFromPlaylist", { id, trackId: "island:4", index: 0 }, true);
  const remaining = await read();
  check(!remaining.more && remaining.rows.length === 3 && remaining.rows[0].id === trackId, "remove track");
  await call("deletePlaylist", { id }, true);
  check(!await lookup(), "delete playlist");
}

async function collection(call: Call, track: Track, playlistID: number) {
  const trackId = track.id;
  for (const on of [true, true, false]) {
    await call("like", { id: trackId, on }, true);
    await call("saveAlbum", { id: String(track.albumID), on }, true);
    await call("followArtist", { id: String(track.artistID), on }, true);
    await call("savePlaylist", { id: String(playlistID), on }, true);
    const saved = (await call("playlists", start)).rows.filter(row => !row.owned);
    check(saved.length === Number(on) && (!on || saved[0].id === String(playlistID)), "save playlist");
    check(((await call("liked", start)).rows[0]?.id === trackId) === on, "like");
    check(((await call("savedAlbums", start)).rows[0]?.id === track.albumID) === on, "save album");
    const shelf = await call("home", { page: "shelf" });
    check(shelf.sections.some(row => row.lists?.some(item => item.id === track.artistID)) === on, "follow artist");
  }
  for (const key of [trackId, "island:2", trackId]) await call("played", { trackId: key }, true);
  const history = (await call("recent", start)).rows;
  check(history.length === 2 && history[0].id === trackId, "recent plays");

  const shows = async () => (await call("shows", { ...start, query: "岛民" })).rows;
  const [{ id }] = await shows();
  await call("subscribeShow", { id, on: true }, true);
  check((await shows())[0].subscribed, "subscribe to show");
  const [episode] = (await call("show", { ...start, id })).rows;
  await call("likeEpisode", { id: episode.id, on: true }, true);
  check((await call("liked", start)).rows[0].id === episode.id, "like episode");
  const text = "离线示例留言";
  const note = await call("postComment", { trackId, text }, true);
  for (const on of [true, true, false]) {
    await call("likeComment", { trackId, id: note.id, on }, true);
    const [top] = (await call("comments", { ...start, trackId })).rows;
    check(top.id === note.id && top.text === text && top.liked === on && top.likes === Number(on), "comments");
  }
}

async function devices(session: SourceSession, call: Call, track: Track) {
  const [first, second] = await call("devices", {});
  const select = { deviceId: second.id };
  await rejected(call("remoteUse", select, true), "denied");
  session.grant("devices", true);
  await rejected(call("remoteUse", select), "denied");
  await call("remoteUse", select, true);
  check((await call("devices", {})).find(d => d.active)?.id === second.id, "device selection");
  await call("remotePlay", { trackId: track.id, position: 3 }, true);
  await call("remotePause", {}, true);
  const state = () => call("remoteState", {});
  const paused = await state();
  check(paused && !paused.playing && paused.title === track.title && paused.position === 3, "remote pause");
  await call("remoteSeek", { position: 15.5 }, true);
  await call("remoteVolume", { volume: 27 }, true);
  await call("remoteResume", {}, true);
  const playing = await state();
  check(playing?.playing && playing.position === 15.5 && playing.volume === 27, "remote transport");
  await call("remoteUse", { deviceId: first.id }, true);
  check((await state())?.position === 0, "independent device state");
  session.grant("devices", false);
  await rejected(call("remoteResume", {}, true), "denied");
}

async function captions(words: SourceSession, other: Track) {
  const source = words.source;
  check(requested(source).join() === "enrich" && !words.allows("enrich") && !words.connected() &&
    !source.resolve && !source.lyrics && !source.findCover && source.findLyrics &&
    !Object.keys(source.catalog ?? {}).length && !Object.keys(source.actions ?? {}).length, "lyrics-only surface");
  await rejected(words.resolve(other, signal), "catalog");
  await rejected(words.run("home", {}, signal, false), "unavailable");
  words.grant("enrich", true);
  check(words.allows("enrich") && !words.needs("lyrics"), "explicit lyric access");
  const find = (track: Track) => words.invoke(signal, task => source.findLyrics!(track, task), true);
  const doc = await find(firstPlay);
  check(doc && doc.lines.length === 3 && doc.lines.every(line => line.translation), "independent captions");
  check(!await find(other) && !await find({ ...firstPlay, id: "other:1" }), "unrelated captions");
  words.grant("enrich", false);
  check(!words.allows("enrich"), "revoke lyric access");
}

async function verify(session: SourceSession, words: SourceSession) {
  const { call, seen } = actions(session);
  const { track, pick } = await catalog(session, call);
  const profile = await call("signIn", {}, true);
  check(session.connected() && profile.membership?.includes("模拟") &&
    (await call("profile", {}))?.name === profile.name, "simulated account");
  const like = { id: track.id, on: true };
  await rejected(call("like", like, true), "denied");
  session.grant("cloud", true);
  await rejected(call("like", like), "denied");
  await rejected(call("like", { ...like, id: "other:1" }, true), "unmatched");
  await playlists(call, track.id);
  await collection(call, track, pick.id);
  await devices(session, call, track);
  await captions(words, track);
  check(session.connected() && !words.connected(), "independent accounts");
  session.grant("cloud", false);
  await rejected(call("like", like, true), "denied");
  await call("signOut", {}, true);
  check(!session.connected() && !await call("profile", {}), "sign out");
  const missing = operations.filter(op => !seen.has(op));
  check(!missing.length, "missing SourceIO operations " + missing.join());

  // Exceed the native quota cumulatively. A leaked handle or a reused closure
  // would either exhaust the pool or preserve a previous simulated login.
  for (let i = 0; i < 8; i++) {
    await call("signIn", {}, true);
    if (i) check(!(await call("recent", start)).rows.length, "history leaked into a new guest");
    session.pause();
    check(!session.connected() && session.runtime.signal.aborted, "pause");
    await rejected(call("home", {}), "offline");
    session.resume();
    check(!await call("profile", {}) && (await call("settings", {})).mood === "dawn", "fresh guest");
  }
  session.enabled.set(false);
  await rejected(call("home", {}), "missing");
  return "PASS native QuickJS · " + seen.size + " SourceIO operations, catalog, sample metadata, captions, grants and VM teardown";
}

async function run(dir: string, fixtures: string[]) {
  const files = new SourceFiles();
  check((await files.list()).length === 0 && !files.failed.length, "nonempty test directory");
  const keys = ["island", "islandwords"];
  for (const [i, key] of keys.entries()) {
    const path = dir + "/" + key + ".toneplysource";
    await writeFile(path, fixtures[i]);
    const pkg = await readSourceFile(path);
    check(pkg.key === key && Object.keys(pkg.permissions ?? {}).length === 0, "unexpected package " + key);
    await files.install(pkg);
  }
  const installed = await files.list();
  check(!files.failed.length && installed.map(pkg => pkg.key).sort().join() === keys.join(), "installed inventory");
  const sessions: SourceSession[] = [];
  try {
    for (const key of keys) sessions.push(await activate(installed.find(pkg => pkg.key === key)!));
    return await verify(sessions[0], sessions[1]);
  } finally {
    for (const session of sessions) session.dispose();
    for (const key of keys) await files.remove(key);
    check(!(await files.list()).length && !files.failed.length, "installed file leak");
  }
}

export function SourceProbe(props: { sandbox: string; fixtures: string[] }) {
  const dir = process.dataDir;
  check(dir && dir.replace(/\\/g, "/").toLowerCase().split("/").includes(props.sandbox.toLowerCase()),
    "unexpected data directory");
  void run(dir, props.fixtures).catch(error => "FAIL " + String(error))
    .then(report => Storage.setItem("report", report));
  return <View />;
}
