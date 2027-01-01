const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { runInNewContext } = require("node:vm");

const read = file => readFileSync(join(__dirname, file), "utf8");
function build() {
  execFileSync(process.execPath, ["build.js"], { cwd: __dirname });
  return ["island", "islandwords"].map(key => read("dist/" + key + ".toneplysource"));
}
const files = build();
const [island, words] = files.map(file => JSON.parse(file));

// 只测试本地可信的两份源码。仿照宿主每次跨 VM 只传 JSON，以免测试误用共享对象。
function open(pkg = island) {
  const run = runInNewContext(`
    delete globalThis.Date;
    delete Math.random;
    ((run) => text => JSON.stringify(run(JSON.parse(text))))((
      ${pkg.code}
    ))
  `, {}, { contextCodeGeneration: { strings: false, wasm: false } });
  return (operation, input = {}) => {
    assert.ok(pkg.operations.includes(operation), operation);
    const step = JSON.parse(run(JSON.stringify({ operation, input })));
    assert.deepEqual(Object.keys(step), ["result"], operation);
    assert.deepEqual(Object.keys(step.result), ["value"], operation);
    return step.result.value;
  };
}

const start = { offset: 0 };
const ids = rows => rows.map(row => row.id);

test("重复打包逐字节一致，只含声明和可读的原始表达式", () => {
  assert.deepEqual(build(), files);
  for (const [pkg, dir] of [[island, ""], [words, "words/"]]) {
    const { code, ...manifest } = pkg;
    assert.deepEqual(manifest, JSON.parse(read(dir + "manifest.json")));
    assert.equal(code, read(dir + "index.js").replace(/\r\n?/g, "\n"));
    assert.deepEqual([pkg.format, pkg.api, pkg.version, pkg.build], ["toneply.source", "1.0", "0.1.0", 2]);
    assert.deepEqual(pkg.permissions, {});
    assert.equal(new Set(pkg.operations).size, pkg.operations.length);
  }
  assert.equal(island.operations.length, 49);
  assert.deepEqual(words.operations, ["findLyrics"]);
});

test("未登录即可浏览两页、切换首页氛围、按目录分类和关键字分页", () => {
  const call = open();
  const first = call("home");
  for (const { id, title } of island.pages) {
    const home = call("home", { page: id });
    assert.equal(home.title, title);
    for (const row of [home, ...home.sections]) assert.ok(island.locales.en[row.title]);
  }
  const [{ id: key, initial, choices }] = island.options;
  assert.deepEqual(call("settings"), { [key]: initial });
  assert.equal(call("setSetting", { key, value: choices[1].id }), null);
  call("setSetting", { key, value: "unknown" });
  assert.equal(call("settings")[key], choices[1].id);
  assert.notDeepEqual(call("home").sections[0].tracks, first.sections[0].tracks);
  assert.equal(open()("settings")[key], initial);

  const [list] = call("charts");
  assert.equal(list.source, "island");
  assert.equal(typeof list.id, "number");
  assert.equal(call("songs", { list }).length, list.count);
  assert.deepEqual(call("songs", { list: { ...list, source: "other" } }), []);
  const picks = call("recommendations", { limit: 1, category: "暮色" });
  assert.equal(picks.length, 1);
  assert.match(picks[0].title, /暮色/);
  assert.ok(call("suggest", { keyword: "渡轮" }).some(title => title.includes("渡轮")));
  const args = { keyword: "浮标", offset: 1, limit: 1 };
  assert.deepEqual(ids(call("searchSongs", args)), ["island:2"]);
  for (const kind of ["artist", "album", "playlist"]) {
    const query = { keyword: "示例", kind, offset: 0, limit: 1 };
    const [row] = call("searchCollections", query);
    assert.equal(row.kind, kind);
    assert.notEqual(call("searchCollections", { ...query, offset: 1 })[0].id, row.id);
    assert.equal(call("songs", { list: row }).length, row.count);
  }
});

test("数字 song ID 对应完整曲目标识，两档共用随包 MP3，逐字配文附翻译", () => {
  const call = open();
  const track = call("song", { id: 1 });
  assert.equal(track.id, "island:1");
  assert.equal(track.duration, 66.5);
  assert.equal(call("song", { id: "1" }), null);
  assert.equal(island.qualities.length, 2);
  for (const { id: quality, label, lossless } of island.qualities) {
    assert.match(label, /演示/);
    assert.ok(!lossless);
    assert.deepEqual(call("stream", { track, quality }), { url: "toneply:sample", format: "mp3", quality });
  }
  const { lrc, translation } = call("lyrics", { track });
  assert.match(lrc, /<00:06.00>船<00:07.00>票/);
  assert.match(translation, /\[00:06\.00\]/);
  for (const operation of ["stream", "lyrics"]) {
    assert.equal(call(operation, { track: { ...track, id: "other:1" } }), null);
  }
});

test("模拟账户隔离，未登录不能写入，退出后隐藏个人数据", () => {
  const call = open();
  assert.equal(call("profile"), null);
  for (const operation of island.requiresAccount) assert.equal(call(operation), null);
  const member = call("signIn");
  assert.ok(member.membership.includes("模拟"));
  assert.deepEqual(call("profile"), member);
  call("like", { id: "island:1", on: true });
  const other = open();
  assert.equal(other("profile"), null);
  other("signIn");
  assert.deepEqual(other("liked", start).rows, []);
  assert.equal(call("signOut"), null);
  assert.equal(call("profile"), null);
  assert.equal(call("playlists", start), null);
  call("like", { id: "island:1", on: false });
  call("signIn");
  assert.deepEqual(ids(call("liked", start).rows), ["island:1"]);
});

test("云歌单支持创建、重命名、跨页移位和删除，忽略外源或已失效的操作", () => {
  const call = open();
  call("signIn");
  const list = call("createPlaylist", { title: "新歌单" });
  const { id } = list;
  assert.equal(typeof id, "string");
  assert.deepEqual(list, { id, title: "新歌单", count: 0, owned: true });
  assert.equal(call("renamePlaylist", { id, title: "港湾" }), null);
  call("renamePlaylist", { id, title: "  " });
  for (const trackId of ["island:1", "island:2", "island:3", "island:4", "island:1", "other:1"]) {
    assert.equal(call("addToPlaylist", { id, trackId }), null);
  }
  const entry = () => call("playlists", start).rows.find(row => row.id === id);
  assert.deepEqual(entry(), { ...list, title: "港湾", count: 4 });
  const rows = (offset = 0) => call("playlist", { id, offset });
  assert.equal(rows().more, true);
  assert.deepEqual(ids(rows(3).rows), ["island:4"]);
  call("movePlaylistTrack", { id, trackId: "island:4", from: 3, to: 0 });
  call("removeFromPlaylist", { id, trackId: "island:1", index: 0 });
  assert.deepEqual(ids(rows().rows), ["island:4", "island:1", "island:2"]);
  call("removeFromPlaylist", { id, trackId: "island:4", index: 0 });
  assert.equal(rows().more, false);
  assert.deepEqual(ids(rows().rows), ["island:1", "island:2", "island:3"]);
  assert.equal(call("deletePlaylist", { id }), null);
  assert.equal(entry(), undefined);
});

test("设置喜欢、收藏和关注可重复执行，历史按最近播放去重", () => {
  const call = open();
  call("signIn");
  const track = call("song", { id: 1 });
  const [pick] = call("recommendations", { limit: 1 });
  const shelf = () => call("home", { page: "shelf" }).sections;
  const saved = () => call("playlists", start).rows.filter(row => !row.owned);
  for (const on of [true, true, false]) {
    call("like", { id: "other:1", on });
    call("like", { id: track.id, on });
    call("saveAlbum", { id: String(track.albumID), on });
    call("followArtist", { id: String(track.artistID), on });
    call("savePlaylist", { id: String(pick.id), on });
    assert.deepEqual(call("liked", start).rows, on ? [track] : []);
    assert.deepEqual(ids(call("savedAlbums", start).rows), on ? [track.albumID] : []);
    assert.equal(shelf().some(row => row.lists?.some(item => item.id === track.artistID)), on);
    assert.deepEqual(ids(saved()), on ? [String(pick.id)] : []);
    if (on) {
      const id = saved()[0].id;
      call("removeFromPlaylist", { id, trackId: track.id, index: 0 });
      assert.deepEqual(call("playlist", { id, offset: 0 }).rows, call("songs", { list: pick }));
    }
  }
  for (const trackId of ["island:1", "island:2", "island:1", "other:1"]) call("played", { trackId });
  assert.deepEqual(ids(call("recent", start).rows), ["island:1", "island:2"]);
});

test("FM 与电台独立轮播，节目可按名称查找、订阅并喜欢单集", () => {
  const call = open();
  const [station] = call("stations", start).rows;
  const tune = () => call("stationNext", { id: station.id })[0];
  assert.equal(tune().id, "island:1");
  assert.equal(call("fm")[0].id, "island:1");
  assert.equal(tune().id, "island:2");
  assert.equal(call("fm")[0].id, "island:4");
  assert.deepEqual(call("shows", { offset: 0, query: "不存在" }).rows, []);
  const show = () => call("shows", { offset: 0, query: "岛民" }).rows[0];
  const { id } = show();
  assert.equal(typeof id, "string");
  const [episode] = call("show", { id, offset: 0 }).rows;
  assert.match(episode.id, /^island:\d+$/);
  call("signIn");
  for (const on of [true, false]) {
    call("subscribeShow", { id, on });
    assert.equal(show().subscribed, on);
    call("likeEpisode", { id: episode.id, on });
    assert.deepEqual(call("liked", start).rows, on ? [episode] : []);
  }
});

test("留言和点赞仅影响指定曲目，重复点赞不累加", () => {
  const call = open();
  const trackId = "island:1", text = "离线示例留言";
  const thread = () => call("comments", { trackId, offset: 0 }).rows;
  assert.ok(thread().length);
  call("signIn");
  const note = call("postComment", { trackId, text });
  assert.equal(note.text, text);
  assert.deepEqual(thread()[0], note);
  assert.equal(call("postComment", { trackId: "other:1", text }), null);
  assert.equal(call("postComment", { trackId, text: "字".repeat(2001) }), null);
  call("likeComment", { id: note.id, trackId: "island:2", on: true });
  assert.equal(thread()[0].likes, 0);
  for (const on of [true, true, false]) {
    call("likeComment", { id: note.id, trackId, on });
    assert.deepEqual(thread()[0], { ...note, liked: on, likes: Number(on) });
  }
});

test("切换模拟设备保留各自的音量、播放状态和进度", () => {
  const call = open();
  call("signIn");
  const [desk, cabin] = call("devices");
  const state = () => call("remoteState");
  const track = call("song", { id: 2 });
  call("remotePlay", { trackId: track.id, position: 13.5 });
  call("remoteVolume", { volume: 25 });
  call("remotePause");
  const paused = { title: track.title, playing: false, position: 13.5, duration: 66.5, volume: 25 };
  assert.deepEqual(state(), paused);
  call("remoteUse", { deviceId: cabin.id });
  assert.deepEqual(ids(call("devices").filter(row => row.active)), [cabin.id]);
  assert.equal(state().position, 0);
  call("remoteUse", { deviceId: desk.id });
  call("remotePlay", { trackId: "other:1", position: 0 });
  assert.deepEqual(state(), paused);
  call("remoteResume");
  call("remoteSeek", { position: 100 });
  assert.deepEqual(state(), { ...paused, playing: true, position: 66.5 });
});

test("独立补词直接接收 MediaQuery，只有随附试听曲能命中", () => {
  const call = open(words);
  const query = { title: "潮汐来信", artist: "Toneply", album: "叠音 · 原创试听", duration: 66.5 };
  const lookup = patch => call("findLyrics", { ...query, ...patch });
  const captions = lookup({ id: "toneply:tide" });
  assert.match(captions.lrc, /示例/);
  assert.match(captions.translation, /Demo/);
  assert.deepEqual(lookup({}), captions);
  for (const patch of [{ id: "other:1" }, { artist: "其他" }, { title: "其他" }, { duration: 60 }]) {
    assert.equal(lookup(patch), null);
  }
  assert.equal(call("findLyrics", { track: query }), null);
});
