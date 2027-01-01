import { expect, test } from "nsh/test";
import { initialState, Repository } from "./library";
import { LocalSession } from "./local";
import { firstPlay } from "./media";
import { replace } from "./queue";
import { Toneply } from "./store";
import { windows } from "./desktopPlatform";

async function fixture() {
  const repo = new Repository(), state = initialState();
  state.preferences.online = false;
  repo.read = async () => state;
  repo.save = async () => {};
  const app = new Toneply(repo);
  await Promise.resolve();
  return app;
}

test("only a resolved collection can enter saved items", async () => {
  const app = await fixture();
  try {
    const list = { id: 7, kind: "playlist" as const, title: "", subtitle: "乐评人", count: 24 };
    app.saveList(list);
    expect(app.library().collections).toEqual([]);
    const details = { ...list, title: "夜晚电台", artwork: "https://p1.music.126.net/cover.jpg" };
    app.saveList(details);
    expect(app.library().collections).toEqual([details]);
  } finally { app.dispose(); }
});

test("system paths and dropped file URLs preserve literal percent escapes exactly once", async () => {
  const app = await fixture();
  try {
    const root = windows ? "C:\\Samples\\" : "/Samples/";
    const url = windows ? "file:///C:/Samples/" : "file:///Samples/";
    const imports: string[][] = [], packages: unknown[] = [];
    app.files.add = async paths => {
      imports.push(paths);
      return { tracks: [], warnings: [] };
    };
    app.installSource = async (path, dropped) => { packages.push([path, dropped]); };
    await app.openSelection([root + "%20 1.wav"], [], "system");
    await app.openSelection([url + "%2520%201.wav"], [], "drop");
    expect(imports).toEqual([[root + "%20 1.wav"], [root + "%20 1.wav"]]);
    await app.openSelection([root + "%20.toneplyrepo"], [], "system");
    expect(app.repository()?.path).toBe(root + "%20.toneplyrepo");
    await app.openSelection([url + "%2520%2Enshpkg"], [], "drop");
    await app.openSelection([root + "%20.nshpkg"], [], "system");
    expect(packages).toEqual([[root + "%20.nshpkg", true], [root + "%20.nshpkg", false]]);
    await app.openSelection([root + "a.nshpkg", root + "b.wav"], [], "system");
    expect(app.message()).toContain("单独打开");
    await app.openSelection([url + "a.nshpkg"], [], "system");
    await app.openSelection([root + "a.nshpkg"], [], "drop");
    await app.openSelection(["file://elsewhere/file.toneplyrepo"], [], "drop");
    expect([imports.length, packages.length, app.repository()]).toEqual([2, 2, undefined]);
  } finally { app.dispose(); }
});

test("shared text never opens an external URL or searches without an active source", async () => {
  const app = await fixture();
  try {
    const view = app.browse.view();
    await app.openSelection([], ["  \u0000\n "], "system");
    expect(app.message()).toBe("");
    await app.openSelection([], ["https://music.163.com/song?id=7"], "system");
    expect(app.manageSource()).toBe(true);
    await app.openSelection([], ["file:///private/example"], "system");
    expect(app.message()).toContain("无法识别");
    await app.openSelection([], ["a".repeat(513)], "system");
    expect(app.message()).toContain("过长");
    expect(app.browse.view()).toBe(view);
  } finally { app.dispose(); }
});

test("a delayed file import keeps its rows without taking over after a later pause", async () => {
  const app = await fixture();
  try {
    const song = { ...firstPlay, id: "local:pending" };
    let finish!: () => void;
    const scan = new Promise<void>(done => { finish = done; });
    app.files.add = async () => {
      await scan;
      return { tracks: [song], warnings: [] };
    };
    const pending = app.importFiles(["fixture.wav"]);
    await Promise.resolve();
    expect(app.openingFiles()).toBe(true);
    app.player.pause();
    finish();
    await pending;
    expect(app.local()).toEqual([song]);
    expect(app.player.track()?.id).toBe(firstPlay.id);
    expect(app.immersive()).toBe(false);
    expect(app.openingFiles()).toBe(false);
  } finally { app.dispose(); }
});

test("listed session files skip rescans but clearing still retains queue and history owners", async () => {
  const app = await fixture(), p = app.player;
  const files = new LocalSession({
    openFiles: async () => [],
    stat: async () => ({ size: 24, isFile: () => true }),
    readFile: async () => { throw Error("unexpected read"); },
  });
  Object.assign(app, { files });
  const retain = files.retain.bind(files);
  let calls = 0;
  files.retain = rows => { calls++; retain(rows); };
  p.start = tracks => p.queue.set(replace(p.queue(), tracks));
  try {
    await app.importFiles(["/library/a.wav", "/library/b.wav", "/library/c.wav"]);
    const [a, b, c] = app.local();
    expect(new Set([a.id, b.id, c.id]).size).toBe(3);
    expect(files.sourceCount).toBe(3);
    p.queue.set(replace(p.queue(), [b, b]));
    app.library.set({ ...app.library(), history: [a] });
    app.local.update(rows => rows.map(t => ({ ...t, title: "新标签" })));
    expect(calls).toBe(0);
    app.local.set([]);
    expect(files.sourceCount).toBe(2);
    await app.importFiles(["/library/d.wav"]);
    expect(files.sourceCount).toBe(2); // new list and queue own d, history owns a
    app.library.set({ ...app.library(), history: [] });
    expect(files.sourceCount).toBe(1);
    const afterClear = calls;
    p.queue.set(replace(p.queue(), []));
    app.library.set({ ...app.library(), likes: [firstPlay] });
    expect(calls).toBe(afterClear);
    app.local.set([]);
    expect(files.sourceCount).toBe(0);
    await app.importFiles(["/library/a.wav"]);
    expect(files.sourceCount).toBe(1);
    expect(app.local()[0].id).not.toBe(a.id);
  } finally { app.dispose(); }
});

test("idle artwork eviction clears the same session rows together without touching playback", async () => {
  const app = await fixture(), p = app.player;
  try {
    const tracks = Array.from({ length: 51 }, (_, i) => ({
      ...firstPlay, id: "local:" + i, title: "曲目 " + i, artwork: "blob:art-" + i,
    }));
    app.local.set(tracks);
    p.queue.set(replace(p.queue(), tracks));
    p.position.set(42);
    app.library.set({ ...app.library(), history: [tracks[2], firstPlay, tracks[0]] });
    const generation = p.serial();
    let calls = 0;
    app.files.trimCovers = (current, clear) => {
      expect(current).toBe(tracks[0].id);
      calls++;
      clear(new Set(tracks.slice(1).map(t => t.id)));
    };
    app.trimLocalCovers();
    app.main.set(false);
    app.openingFiles.set(true);
    app.trimLocalCovers();
    app.openingFiles.set(false);
    p.intended.set(true);
    app.trimLocalCovers();
    expect(calls).toBe(0);
    p.intended.set(false);
    app.trimLocalCovers();
    expect(calls).toBe(1);
    expect(app.local()[0]).toBe(tracks[0]);
    expect(p.track()).toBe(tracks[0]);
    expect(app.local().slice(1).every(t => !t.artwork)).toBe(true);
    expect(p.queue().entries.slice(1).every(e => !e.track.artwork)).toBe(true);
    expect(app.library().history[0]).toEqual({ ...tracks[2], artwork: undefined });
    expect(app.library().history[1]).toBe(firstPlay);
    expect(app.library().history[2]).toBe(tracks[0]);
    expect([p.position(), p.serial(), p.intended()]).toEqual([42, generation, false]);
  } finally { app.dispose(); }
});

test("a short space press pauses on release and a long one restores the latest gain", async () => {
  const app = await fixture(), p = app.player;
  try {
    p.phase.set("playing");
    p.intended.set(true);
    app.pressSpace();
    app.releaseSpace();
    expect(p.playing()).toBe(false);
    p.phase.set("playing");
    p.intended.set(true);
    app.pressSpace();
    await new Promise<void>(done => setTimeout(done, 380));
    expect(p.soft()).toBe(true);
    app.volume(0.53);
    app.releaseSpace();
    expect(p.soft()).toBe(false);
    expect(p.playing()).toBe(true);
    expect(app.prefs().volume).toBe(0.53);
    app.pressSpace();
    app.cancelSpace();
    app.releaseSpace();
    expect(p.playing()).toBe(true);
  } finally { app.dispose(); }
});

test("changing songs while space is held cannot pause the new song", async () => {
  const app = await fixture(), p = app.player;
  try {
    p.phase.set("playing");
    p.intended.set(true);
    app.pressSpace();
    p.serial.update(v => v + 1);
    app.releaseSpace();
    expect(p.playing()).toBe(true);
    expect(p.soft()).toBe(false);
  } finally { app.dispose(); }
});

test("saving playlists and likes never promotes a session file into the permanent library", async () => {
  const app = await fixture();
  try {
    const playlist = { id: "list", name: "示例", tracks: [] };
    const local = { ...firstPlay, id: "local:42" };
    app.library.set({ ...app.library(), playlists: [playlist] });
    app.addTo(playlist, local);
    expect(app.library().playlists[0].tracks).toEqual([]);
    app.addTo(playlist, firstPlay);
    app.addTo(app.library().playlists[0], firstPlay);
    expect(app.library().playlists[0].tracks.length).toBe(1);
    app.like(local);
    expect(app.library().likes.length).toBe(0);
    app.like(firstPlay);
    expect(app.liked().has(firstPlay.id)).toBe(true);
    app.like(firstPlay);
    expect(app.liked().size).toBe(0);
  } finally { app.dispose(); }
});
