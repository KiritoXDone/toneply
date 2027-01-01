import { expect, test } from "nsh/test";
import { addHistory, collectionKey, decodeState, encodeState, initialState, playlistTracks, toggleTrack } from "./library";
import { activeTrack, replace, toggleShuffle, select } from "./queue";
import { cloudID, firstPlay, isCloudTrack, openID, sourceLabel, type CollectionRef, type Track } from "./media";

const song: Track = { ...firstPlay, title: "记忆", id: "netease:5123564421", artwork: "https://p1.music.126.net/CoverHash==/12.jpg" };
const local = { ...firstPlay, title: "Private", id: "local:private", artwork: "blob:not-persistent" };
const list: CollectionRef = { id: 1, kind: "playlist", title: "收藏", subtitle: "旧版", count: 4 };

test("official song keys survive without signed URLs or provider session fields", () => {
  const s = initialState();
  const item = { ...song, id: "netease-open:00AbC+/9==", accessToken: "never-save",
    url: "https://audio.invalid/never-save", artwork: "https://p1.music.126.net/cover?never-save" };
  expect(isCloudTrack(item)).toBe(true);
  expect(openID(item)).toBe("00AbC+/9==");
  expect(sourceLabel(item)).toBe("在线音乐");
  expect(cloudID(item)).toBeUndefined();
  for (const id of ["", "a b", "123?secret", "x".repeat(257), "x%0a"]) {
    expect(openID({ ...song, id: "netease-open:" + id })).toBeUndefined();
  }
  s.queue = replace(s.queue, [item, item]);
  s.library.likes = [item];
  const raw = encodeState(s);
  expect(raw).not.toContain("never-save");
  const after = decodeState(raw);
  expect(after.library.likes[0].id).toBe(item.id);
  expect(after.queue.entries[1].track.id).toBe(item.id);
});

test("source identity survives a restart for collections, tracks, lyrics offsets and the active occurrence", () => {
  const s = initialState();
  const ids = ["netease:1", "qqmusic:1", "kugou:1", "qqmusic-open:1", "kugou-open:1"];
  const rows = ids.map((id, i) => ({ ...song, id, title: "歌曲" + i }));
  s.library.collections = [list, { ...list, source: "qqmusic" }, { ...list, source: "kugou" }];
  s.preferences.source = "kugou";
  s.library.likes = rows;
  s.library.history = [...rows].reverse();
  s.library.playlists = [{ id: "mix", name: "混合歌单", tracks: playlistTracks([...rows, rows[0]]).songs }];
  s.library.offsets = Object.fromEntries(ids.map((id, i) => [id, i + 0.5]));
  s.queue = replace(s.queue, [...rows, rows[1]], 5);
  const saved = JSON.parse(encodeState(s));
  expect(saved.library.collections[0].source).toBe("netease");
  delete saved.library.collections[0].source; // A real v1 collection had no source field.
  const restored = decodeState(JSON.stringify(saved));
  expect(collectionKey(list)).toBe("playlist:1");
  expect(collectionKey({ ...list, source: "netease" })).toBe(collectionKey(list));
  expect(restored.library.collections.map(collectionKey)).toEqual(["playlist:1", "qqmusic:playlist:1", "kugou:playlist:1"]);
  expect(restored.preferences.source).toBe("kugou");
  expect(restored.library.likes.map(t => t.id)).toEqual(ids);
  expect(restored.library.history.map(t => t.id)).toEqual([...ids].reverse());
  expect(restored.library.playlists[0].tracks.map(t => t.id)).toEqual(ids);
  expect(restored.library.offsets).toEqual(s.library.offsets);
  expect(restored.queue.current).toBe(s.queue.current);
  expect(activeTrack(restored.queue)?.title).toBe("歌曲1");
  expect(restored.queue.entries.map(entry => entry.track.id)).toEqual([...ids, ids[1]]);
});

test("an invalid collection source cannot silently migrate to another catalog, but a bad preference can be dropped", () => {
  const s = initialState();
  s.preferences.online = false;
  const saved = JSON.parse(encodeState(s));
  for (const source of ["", "local", "toneply", "file", "q:q", "UPPER", "x".repeat(33), null, 1, {}, ["qqmusic"]]) {
    const preferences = { ...saved.preferences, source };
    const restored = decodeState(JSON.stringify({ ...saved, preferences }));
    expect(restored.preferences.source).toBeUndefined();
    expect(restored.preferences.online).toBe(false);
    const library = { ...saved.library, collections: [{ ...list, source }] };
    expect(() => decodeState(JSON.stringify({ ...saved, library }))).toThrow();
    expect(() => encodeState({ ...s, library })).toThrow();
  }
  s.preferences.source = "file";
  expect(JSON.parse(encodeState(s)).preferences.source).toBeUndefined();
  for (const id of ["file:1", "local-open:1", "qqmusic:0", "toneply:1"]) {
    const corrupted = JSON.parse(encodeState(s));
    corrupted.tracks[0].id = id;
    corrupted.queue.entries[0].id = id;
    expect(() => decodeState(JSON.stringify(corrupted))).toThrow();
  }
});

test("plugin fields cannot leak into saved collections, playlists, preferences or queue state", () => {
  const s = initialState();
  const extra = { token: "never-save", url: "https://user.invalid/never-save", path: "private/never-save" };
  s.library.collections = [{ ...list, source: "qqmusic", leader: "主打歌", ...extra }];
  s.library.playlists = [{ id: "mine", name: "自选", tracks: [song], ...extra }];
  s.preferences = { ...s.preferences, ...extra };
  s.queue = { ...s.queue, ...extra };
  const raw = encodeState(s);
  expect(raw).not.toContain("never-save");
  expect(decodeState(raw).library.collections[0].leader).toBe("主打歌");
});

test("both directions of persistence enforce artwork hosts and paths per source, including legacy rows", () => {
  const covers = [
    ["netease", "https://p1.music.126.net/cover%3D%3D/song.jpg"],
    ["netease", "https://p2.music.126.net/album/to=ne.jpg"],
    ["qqmusic", "https://y.gtimg.cn/music/photo_new/T002R300x300M000abc.jpg"],
    ["qqmusic", "https://qpic.y.qq.com/music_cover/demo/600"],
    ["kugou", "https://imgessl.kugou.com/stdmusic/2026/album.jpg"],
  ];
  const check = (source: string, artwork: string, allowed: boolean) => {
    const s = initialState();
    s.library.likes = [{ ...song, id: source + "-open:1", artwork }];
    s.library.collections = [{ ...list, source, artwork }];
    const saved = JSON.parse(encodeState(s));
    const track = saved.tracks.find((t: Track) => t.id === s.library.likes[0].id);
    const expected = allowed ? artwork : undefined;
    expect(track.artwork).toBe(expected);
    expect(saved.library.collections[0].artwork).toBe(expected);
    // A previously written snapshot can contain untrusted URLs too.
    track.artwork = saved.library.collections[0].artwork = artwork;
    if (source === "netease") delete saved.library.collections[0].source;
    const restored = decodeState(JSON.stringify(saved));
    expect(restored.library.likes[0].artwork).toBe(expected);
    expect(restored.library.collections[0].artwork).toBe(expected);
  };
  for (const [owner, cover] of covers) {
    for (const key of ["netease", "qqmusic", "kugou", "other"]) check(key, cover, owner === key);
    for (const modified of [cover + "?token", cover + "#x", cover.replace("https:", "http:"),
      cover.replace("://", "://user@"), cover.replace(/(https:\/\/[^/]+)/, "$1.invalid"),
      cover.replace(/(https:\/\/[^/]+)/, "$1:443"), cover + "/%0a", cover + "x".repeat(1024)]) {
      check(owner, modified, false);
    }
  }
  for (const path of ["", "music/", "music2/c", "music//c", "music/../c", "music/%2E./c", "music/%252e%252e/c",
    "music/%2f/c", "music/%5c/c", "music/a%3ftoken", "music/%23x", "music/bad%"]) {
    check("qqmusic", "https://y.gtimg.cn/" + path, false);
    check("qqmusic", "https://qpic.y.qq.com/" + path.replace("music", "music_cover"), false);
  }
  check("qqmusic", "https://qpic.y.qq.com/music/demo.jpg", false);
  check("qqmusic", "https://y.gtimg.cn/music_cover/demo.jpg", false);
});

test("a new playlist saves the first occurrence without changing the source queue", () => {
  const tracks = [song, firstPlay, local, { ...song }, local];
  expect(playlistTracks(tracks)).toEqual({ songs: [song, firstPlay], skipped: 2, duplicates: 1 });
  expect(tracks.length).toBe(5);
});

test("library restores the selected occurrence, queue mode and local-only settings", () => {
  const s = initialState();
  s.queue = select(toggleShuffle(replace(s.queue, [song, local, song, firstPlay])), 4);
  s.position = 19.25;
  s.immersive = true;
  s.library.likes = [song, local];
  s.library.history = [local, firstPlay];
  s.library.playlists = [{ name: "收藏", id: "test", tracks: [song, local] }];
  s.library.offsets = { [song.id]: 0.3, [local.id]: 1.0 };
  const raw = encodeState(s);
  expect(raw).not.toContain("local:");
  expect(raw).not.toContain("blob:");
  const restored = decodeState(raw);
  expect(restored.queue.entries.map(e => e.key)).toEqual([2, 4, 5]);
  expect(restored.queue.current).toBe(4);
  expect(restored.queue.shuffle).toBe(true);
  expect(restored.position).toBe(19.25);
  expect(restored.library.likes[0].artwork).toBe(song.artwork);
  expect(restored.library.playlists[0].tracks[0].id).toBe(song.id);
  expect(restored.library.offsets[song.id]).toBe(0.3);
  expect(restored.library.history).toEqual([firstPlay]);
});

test("lost local files cannot transfer their playhead to the next track", () => {
  const s = initialState();
  s.queue = replace(s.queue, [local, song]);
  s.position = 32;
  const restored = decodeState(encodeState(s));
  expect(restored.position).toBe(0);
  expect(activeTrack(restored.queue)?.id).toBe(song.id);
  s.queue = replace(s.queue, [local]);
  expect(activeTrack(decodeState(encodeState(s)).queue)).toEqual(firstPlay);
  s.queue = replace(s.queue, []);
  expect(decodeState(encodeState(s)).queue.entries).toHaveLength(0);
});

test("a session-only queue loses its files but keeps playback modes when reopened", () => {
  const s = initialState();
  s.queue = { ...toggleShuffle(replace(s.queue, [local, local])), repeat: "all" };
  s.position = 27;
  s.immersive = true;
  const restored = decodeState(encodeState(s));
  expect(activeTrack(restored.queue)).toEqual(firstPlay);
  expect(restored.queue).toMatchObject({ shuffle: true, repeat: "all", pending: [], past: [], priority: [] });
  expect(restored.position).toBe(0);
  expect(restored.immersive).toBe(false);
});

test("a large local shuffle saves no temporary occurrence keys or progress", () => {
  const s = initialState();
  s.queue = toggleShuffle(replace(s.queue, Array(50_000).fill(local), 48_000));
  s.position = 17;
  s.immersive = true;
  const raw = encodeState(s);
  expect(raw.length < 2048).toBe(true);
  expect(JSON.parse(raw).queue).toMatchObject({ entries: [], pending: [], past: [], forward: [], priority: [] });
  const restored = decodeState(raw);
  expect(activeTrack(restored.queue)).toEqual(firstPlay);
  expect(restored.queue.shuffle).toBe(true);
  expect(restored.position).toBe(0);
  expect(restored.immersive).toBe(false);
});

test("mixed queues retain only durable occurrences in each shuffle list", () => {
  const s = initialState();
  s.queue = toggleShuffle(replace(s.queue, [song, local, firstPlay, local, song]));
  s.queue.priority = [3, 4, 5, 6];
  s.queue.forward = [6, 5, 4, 3, 6];
  s.queue.past = [5, 6, 3, 4, 5, 6];
  const raw = encodeState(s);
  expect(JSON.parse(raw).queue).toMatchObject({
    current: 2, pending: [4, 6], priority: [4, 6], forward: [6, 4, 6], past: [6, 4, 6],
  });
  expect(decodeState(raw).queue).toMatchObject({
    current: 2, pending: [4, 6], priority: [4, 6], forward: [6, 4, 6], past: [6, 4, 6],
  });
});

test("shuffle forward history survives restart and drops expired visits", () => {
  const s = initialState();
  s.queue = toggleShuffle(replace(s.queue, [firstPlay, song, local, firstPlay]));
  s.queue.forward = [3, 4, 5, 3, 2];
  const restored = decodeState(encodeState(s)).queue;
  expect(restored.forward).toEqual([3, 5, 3]);
  const old = JSON.parse(encodeState(s));
  delete old.queue.forward;
  expect(decodeState(JSON.stringify(old)).queue.forward).toEqual([]);
});

test("saving partial playlist rows retains the playing copy and fills missing catalog details", () => {
  const s = initialState();
  const partial = { ...song, title: "旧标题", artist: "未知歌手", album: "", duration: 0, artwork: undefined };
  const current = { ...partial, title: "新标题", duration: 190 };
  const rich = { ...song, artistID: 321, albumID: 654, duration: 180 };
  s.queue = replace(s.queue, [partial, current], 1);
  s.library.history = [rich];
  s.library.likes = [partial];
  s.library.playlists = [{ name: "收藏", id: "old", tracks: [partial] }];
  const restored = decodeState(encodeState(s));
  const expected = { ...rich, title: "新标题", duration: 190 };
  expect(activeTrack(restored.queue)).toEqual(expected);
  expect(restored.library.playlists[0].tracks[0]).toEqual(expected);
  expect(restored.library.likes[0]).toEqual(expected);
  expect(partial.duration).toBe(0);
});

test("corrupt or newer data cannot silently replace a collection", () => {
  expect(() => decodeState("{")).toThrow();
  expect(() => decodeState('{"version":2}')).toThrow();
  const raw = JSON.parse(encodeState(initialState()));
  raw.preferences.volume = 400;
  raw.preferences.fontSize = 2;
  raw.queue.entries.push(raw.queue.entries[0]);
  const result = decodeState(JSON.stringify(raw));
  expect(result.preferences.volume).toBe(1);
  expect(result.preferences.fontSize).toBe(20);
  expect(result.queue.entries).toHaveLength(1);
});

test("history is unique, most recent first and bounded", () => {
  let history = [song];
  for (let n = 1; n < 250; n++) history = addHistory(history, { ...song, id: "netease:" + n });
  expect(history).toHaveLength(200);
  expect(history[0].id).toBe("netease:249");
  expect(addHistory(history, history[0])).toBe(history);
  expect(toggleTrack(toggleTrack([], song), song)).toEqual([]);
});

test("a malformed v1 table cannot silently erase referenced tracks or turn networking on", () => {
  const original = JSON.parse(encodeState(initialState()));
  for (const invalid of [
    { tracks: [] }, { library: [] }, { preferences: "offline" },
    { preferences: { online: "false" } }, { queue: [] }, { queue: { entries: null } },
    { queue: { entries: [{ key: 1, id: song.id }] } },
    ...[{ likes: {} }, { playlists: "" }, { offsets: [] }, { collections: [null] },
        { history: [song.id] }, { likes: [song.id] },
        { playlists: [{ name: "收藏", id: "test", tracks: [song.id] }] },
        { playlists: [{ name: "收藏", id: "test", tracks: "x" }] }].map(library => ({ library })),
  ]) expect(() => decodeState(JSON.stringify({ ...original, ...invalid }))).toThrow();

  delete original.library.offsets;
  delete original.library.collections;
  delete original.preferences.appIcon;
  delete original.queue.priority;
  const restored = decodeState(JSON.stringify(original));
  expect(restored.library).toEqual(initialState().library);
  expect(restored.preferences.appIcon).toBe("ink");
});

test("icon preferences survive restart and legacy or unknown choices fall back independently", () => {
  const state = initialState();
  state.preferences.theme = "dark";
  for (const appIcon of ["ink", "ivory", "vermilion"] as const) {
    state.preferences.appIcon = appIcon;
    expect(decodeState(encodeState(state)).preferences.appIcon).toBe(appIcon);
  }
  const saved = JSON.parse(encodeState(state));
  for (const value of [undefined, "", "blue", null, 3, {}]) {
    saved.preferences.appIcon = value;
    expect(decodeState(JSON.stringify(saved)).preferences).toMatchObject({ appIcon: "ink", theme: "dark" });
  }
});
