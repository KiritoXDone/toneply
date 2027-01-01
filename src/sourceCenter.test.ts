import { signal } from "nsh";
import { expect, test } from "nsh/test";
import { LyricDocument } from "./lyrics";
import { trackSource, type Track } from "./media";
import type { CloudList, MediaQuery, MusicSource, SourceActions, SourceComment, SourceHome } from "./source";
import { SourceCenter } from "./sourceCenter";
import type { Grant } from "./sourceData";
import { SourceRuntime } from "./sourceRuntime";
import { SourceSession } from "./sourceSession";
import type { Toneply } from "./store";

const song = (key = "alpha", id = 1): Track =>
  ({ id: key + ":" + id, title: "曲目 " + id, artist: key, album: "样本", duration: 42 });
const local = { ...song(), id: "local:PRIVATE", path: "/PRIVATE/demo.mp3", artwork: "file:///PRIVATE/local.jpg" };
const original = new LyricDocument("[00:00]原始配文");
const matched = new LyricDocument("[00:00]匹配配文");
const turn = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function pending<T>() {
  let finish!: (value: T) => void;
  const promise = new Promise<T>(resolve => { finish = resolve; });
  return { promise, finish };
}
function session(key: string, fields: Partial<MusicSource>) {
  const item = new SourceSession({ runtime: "sources", key, name: key, ...fields }, new SourceRuntime(key, {}));
  item.restore(2);
  item.enabled.set(true);
  item.resume();
  return item;
}

// Exercise the real center, session, permission checks and response validation.
// Only navigation, the player and the installation lookup are in memory.
function fixture(first: Partial<MusicSource>, second: Partial<MusicSource> = {}) {
  const a = session("alpha", first), b = session("beta", second);
  const entries = new Map([[a.key, a], [b.key, b]]);
  const prefs = { online: true };
  const played: string[] = [], opened: string[] = [], qualities: (string | undefined)[] = [];
  const routes: string[] = [];
  const player = {
    track: signal<Track>(song()), serial: signal(1), doc: signal<LyricDocument | undefined>(original),
    lyricSource: signal<string | undefined>(),
    canUndoLyrics: signal(false),
    changeQuality(id?: string) { qualities.push(id); },
    start(rows: Track[], index: number) { played.push(rows[index].id); },
    replaceLyrics(id: string, doc: LyricDocument, provider?: string) {
      if (id !== player.track().id || !doc.lines.length) return false;
      player.doc.set(doc);
      player.lyricSource.set(provider);
      player.canUndoLyrics.set(true);
      return true;
    },
    undoLyrics() {
      if (!player.canUndoLyrics()) return;
      player.doc.set(original);
      player.lyricSource.set(undefined);
      player.canUndoLyrics.set(false);
    },
    disconnect(_: boolean, key: string) {
      if (player.lyricSource() === key) player.undoLyrics();
    },
  };
  const plugins = {
    list: () => Array.from(entries.values(), item => item.source),
    session: (key = "alpha") => entries.get(key),
    forKey(key: string) { const item = entries.get(key); return item?.enabled() ? item.source : undefined; },
    browseOnly: (track: Track) => !entries.get(trackSource(track)!)?.source.resolve,
    canOpenTrack: (track: Track) => !!entries.get(trackSource(track)!)?.source.url,
    setEnabled(key: string, on: boolean) {
      const item = entries.get(key)!;
      item.enabled.set(on);
      if (on) item.resume();
      else { item.pause(); player.disconnect(false, key); center.invalidated(key); }
    },
    grant(key: string, grant: Grant, on: boolean) {
      entries.get(key)!.grant(grant, on);
      if (!on && (grant === "storage" || grant === "network")) center.invalidated(key);
    },
  };
  const app = {
    plugins, player, prefs: () => prefs, online: () => prefs.online,
    queueOpen: signal(true), pluginPrompt: () => undefined, themes: { prompt: () => undefined },
    prepareThemeStudio() {}, saveSoon() {}, browse: { sourcesChanged() {} },
    go: (page: { page: string }) => routes.push(page.page),
    openTrack: (track: Track) => opened.push(track.id),
  };
  const center = new SourceCenter(app as unknown as Toneply);
  function change(track: Track) {
    player.track.set(track);
    player.serial.update(value => value + 1);
    player.doc.set(original);
    player.lyricSource.set(undefined);
    player.canUndoLyrics.set(false);
    center.changedTrack();
  }
  return { center, a, b, entries, plugins, prefs, player, change, routes, played, opened, qualities };
}

test("source selection never falls through to a different provider or displays a stale page", async () => {
  const delayed = pending<SourceHome>();
  let old!: AbortSignal;
  const { center: c, routes } = fixture({
    actions: { async home(_, signal) { old = signal; return delayed.promise; } },
  }, { actions: { async home({ page }) { return { title: "beta " + page, sections: [] }; } } });
  c.open("missing", "home");
  expect(c.visible()).toBe(false);
  expect(routes).toEqual(["settings"]);
  c.open("alpha", "home", "one");
  expect(c.busy()).toBe(true);
  c.open("beta", "home", "two");
  expect(old.aborted).toBe(true);
  c.invalidated("alpha");
  delayed.finish({ title: "stale", sections: [] });
  await turn();
  expect(c.key()).toBe("beta");
  expect(c.data().home?.title).toBe("beta two");
  expect(c.busy()).toBe(false);
  expect(c.problem()).toBe("");
});

test("an old registration cannot publish a result or error into its same-key replacement", async () => {
  for (const fail of [false, true]) {
    const gate = pending<void>();
    const { center: c, entries } = fixture({ actions: { async home() {
      await gate.promise;
      if (fail) throw Error("PRIVATE");
      return { title: "old registration", sections: [] };
    } } });
    c.open("alpha", "home");
    entries.set("alpha", session("alpha", {}));
    gate.finish();
    await turn();
    expect(c.busy()).toBe(false);
    expect(c.problem()).toBe("");
    expect(c.data()).toEqual({});
    entries.delete("alpha");
    c.invalidated("alpha");
    expect(c.visible()).toBe(false);
  }
});

test("account, consent, track ownership and online status independently gate writes", async () => {
  const calls: string[] = [];
  const { center: c, a, b, prefs } = fixture({
    requiresAccount: ["like"], actions: {
      async like({ id }) { calls.push(id); },
      async saveAlbum({ id, on }) { calls.push(id + "/" + on); },
    },
  });
  c.open("alpha", "track");
  await turn();
  const like = (id = "alpha:1") => c.act("like", { id, on: true });
  await like();
  expect(c.problem()).toContain("登录");
  a.profile.set({ name: "示例" });
  await like();
  expect(c.problem()).toContain("权限");
  c.grant("cloud", true);
  const cancelled = c.prompt()!;
  c.back();
  c.grant("cloud", true);
  cancelled.apply();
  expect(a.allows("cloud")).toBe(false);
  c.accept();
  await turn();
  expect(a.allows("cloud")).toBe(true);
  expect(b.allows("cloud")).toBe(false);
  await like("beta:1");
  expect(c.problem()).toContain("不匹配");
  const album = { id: 7, source: "beta", kind: "album", title: "唱片", subtitle: "", count: 3 } as const;
  c.saveCollection(album, true);
  prefs.online = false;
  await like();
  expect(calls).toEqual([]);
  prefs.online = true;
  await like();
  c.saveCollection({ ...album, source: "alpha" }, false);
  expect(c.prompt()?.destructive).toBe(true);
  c.accept();
  await turn();
  expect(calls).toEqual(["alpha:1", "7/false"]);
  c.grant("cloud", false);
  await turn();
  await like();
  expect(c.problem()).toContain("权限");
  expect(calls).toHaveLength(2);
});

function playlists() {
  const calls: string[] = [], offsets: number[] = [];
  let list: CloudList | undefined = { id: "mine", title: "我的", owned: true, count: 2 };
  const shared: CloudList = { id: "shared", title: "共享", owned: false, count: 2 };
  const fixed: CloudList = { id: "fixed", title: "固定", owned: true, fixed: true, count: 2 };
  const rows = [song("alpha", 1), song("alpha", 2)];
  const actions: SourceActions = {
    async playlists({ offset }) {
      offsets.push(offset);
      return offset ? { rows: [shared, fixed] } : { rows: list ? [list] : [], more: true, nextOffset: 9 };
    },
    async playlist() { return { rows: rows.slice() }; },
    async createPlaylist({ title }) {
      calls.push("create " + title);
      rows.length = 0;
      return list = { id: "new", title, owned: true, count: 0 };
    },
    async renamePlaylist({ id, title }) { calls.push("rename " + id + " " + title); list!.title = title; },
    async addToPlaylist({ id, trackId }) { calls.push("add " + id + " " + trackId); rows.push(song("alpha", 3)); },
    async movePlaylistTrack({ id, trackId, from, to }) {
      calls.push("move " + id + " " + trackId + " " + from + " " + to);
      rows.splice(to, 0, ...rows.splice(from, 1));
    },
    async removeFromPlaylist({ id, trackId, index }) {
      calls.push("remove " + id + " " + trackId + " " + index);
      rows.splice(index, 1);
    },
    async deletePlaylist({ id }) { calls.push("delete " + id); list = undefined; },
  };
  const { center, a } = fixture({ actions });
  a.grant("cloud", true);
  center.open("alpha", "playlists", undefined, song("alpha", 3));
  return { c: center, calls, offsets };
}

test("cloud playlists use the displayed order and reject stale rows, invalid moves and cancelled removals", async () => {
  const { c, calls, offsets } = playlists();
  await turn();
  await c.reload(true);
  expect(offsets).toEqual([0, 9]);
  expect(c.data().cloud?.map(list => list.id)).toEqual(["mine", "shared", "fixed"]);
  const first = c.data().cloud![0];
  c.addTrack({ ...first });
  c.addTrack(first);
  await turn();
  c.addTrack(first);
  expect(calls).toEqual(["add mine alpha:3"]);
  const list = c.data().cloud![0];
  c.go({ tab: "playlist", list, id: list.id, title: list.title });
  await turn();
  const before = c.data().songs!;
  c.moveTrack(before[2], 2, 0);
  c.moveTrack(before[0], 0, -1);
  c.moveTrack(before[2], 1, 0);
  expect(calls).toHaveLength(1);
  c.moveTrack(before[2], 2, 1);
  await turn();
  expect(c.data().songs?.map(t => t.id)).toEqual(["alpha:1", "alpha:3", "alpha:2"]);
  c.moveTrack(before[0], 0);
  expect(c.prompt()).toBeUndefined();
  const current = c.data().songs![1];
  c.moveTrack(current, 1);
  expect(c.prompt()?.destructive).toBe(true);
  c.back();
  expect(calls).toHaveLength(2);
  c.moveTrack(current, 1);
  c.accept();
  await turn();
  expect(c.data().songs?.map(t => t.id)).toEqual(["alpha:1", "alpha:2"]);
  expect(calls).toEqual(["add mine alpha:3", "move mine alpha:3 2 1", "remove mine alpha:3 1"]);
});

test("playlist names are bounded, deletion needs one fresh confirmation and creation opens the new list", async () => {
  const { c, calls } = playlists();
  await turn();
  const list = c.data().cloud![0];
  c.go({ tab: "playlist", id: list.id, title: list.title, list });
  await turn();
  for (const title of ["  ", "x".repeat(241)]) { c.draft.set(title); c.editTitle(); }
  expect(calls).toEqual([]);
  c.draft.set("  新名  ");
  c.editTitle();
  await turn();
  expect(c.title()).toBe("新名");
  expect(c.draft()).toBe("");
  c.removeList();
  const cancelled = c.prompt()!;
  expect(cancelled.title).toContain("新名");
  expect(cancelled.destructive).toBe(true);
  c.back();
  cancelled.apply();
  expect(calls).toEqual(["rename mine 新名"]);
  c.removeList();
  const accepted = c.prompt()!;
  c.accept();
  await turn();
  accepted.apply();
  expect(c.page().tab).toBe("playlists");
  c.draft.set("新建");
  c.editTitle();
  await turn();
  expect(c.page().list?.id).toBe("new");
  expect(c.title()).toBe("新建");
  expect(c.data().songs).toEqual([]);
  expect(calls).toEqual(["rename mine 新名", "delete mine", "create 新建"]);
});

test("shared and fixed cloud lists stay read-only even with a cloud write grant", async () => {
  const { c, calls } = playlists();
  await turn();
  for (const id of ["shared", "fixed"]) {
    await c.reload(true);
    const list = c.data().cloud!.find(row => row.id === id)!;
    c.addTrack(list);
    c.go({ tab: "playlist", id: list.id, list });
    await turn();
    expect(c.page().list?.id).toBe(id);
    c.draft.set("不能修改");
    c.editTitle();
    c.addTrack(list);
    c.removeList();
    c.moveTrack(c.data().songs![0], 0, 1);
    c.moveTrack(c.data().songs![0], 0);
    expect(c.prompt()).toBeUndefined();
    expect(calls).toEqual([]);
    c.back();
    await turn();
  }
});

test("an old row cannot open or edit a different provider's playlist with the same ID", async () => {
  const calls: string[] = [];
  const provider = (key: string, owned: boolean): Partial<MusicSource> => ({ actions: {
    async playlists() { return { rows: [{ id: "1", title: key, count: 0, owned }] }; },
    async playlist({ id }) { calls.push("open " + key + id); return { rows: [] }; },
    async deletePlaylist({ id }) { calls.push("delete " + key + id); },
  } });
  const { center: c, a, b } = fixture(provider("alpha", true), provider("beta", false));
  a.grant("cloud", true);
  b.grant("cloud", true);
  c.open("alpha", "playlists");
  await turn();
  const old = c.data().cloud![0];
  c.open("beta", "playlists");
  await turn();
  const current = c.data().cloud![0];
  c.go({ tab: "playlist", id: old.id, list: old });
  c.go({ tab: "playlist", id: "wrong", list: current });
  c.go({ tab: "overview", list: old });
  await turn();
  expect(calls).toEqual([]);
  expect(c.page().tab).toBe("playlists");
  c.go({ tab: "playlist", id: current.id, list: current });
  await turn();
  c.removeList();
  expect(c.prompt()).toBeUndefined();
  expect(calls).toEqual(["open beta1"]);
});

test("direct playlist navigation never reuses an editable row from another provider", async () => {
  const { c } = playlists();
  await turn();
  const list = c.data().cloud![0];
  c.go({ tab: "playlist", list, id: list.id });
  await turn();
  c.open("beta", "playlist", list.id);
  await turn();
  expect(c.key()).toBe("beta");
  expect(c.page().tab).toBe("playlists");
  expect(c.page().id).toBeUndefined();
  expect(c.page().list).toBeUndefined();
  expect(c.data().songs).toBeUndefined();
});

test("an account change releases the previous list and invalidates pending edit controls", async () => {
  const { c, calls } = playlists();
  await turn();
  const list = c.data().cloud![0];
  c.go({ tab: "playlist", id: list.id, list });
  await turn();
  c.removeList();
  const prompt = c.prompt()!;
  c.invalidated("alpha");
  expect(c.page().tab).toBe("playlists");
  expect(c.page().list).toBeUndefined();
  expect(c.data()).toEqual({});
  prompt.apply();
  c.removeList();
  c.addTrack(list);
  c.go({ tab: "playlist", list, id: list.id });
  await turn();
  expect(c.page().list).toBeUndefined();
  expect(c.prompt()).toBeUndefined();
  expect(calls).toEqual([]);
});

const comment: SourceComment = { id: "c", author: "示例", text: "例子", likes: 0, liked: false };

test("comments disclose the exact public text, pin the displayed track and cannot reuse a cancelled confirmation", async () => {
  const sent: string[] = [], reads: string[] = [];
  const { center: c, a, change } = fixture({ actions: {
    async comments({ trackId }) { reads.push(trackId); return { rows: sent.length ? [comment] : [] }; },
    async postComment({ trackId, text }) { sent.push(trackId + "/" + text); return comment; },
  } });
  a.grant("cloud", true);
  c.open("alpha", "comments", undefined, song("beta"));
  await turn();
  c.draft.set("例子");
  c.post();
  expect(c.prompt()).toBeUndefined();
  expect(reads).toEqual([]);
  c.open("alpha", "comments");
  await turn();
  for (const text of [" ", "x".repeat(2001)]) { c.draft.set(text); c.post(); }
  expect(c.prompt()).toBeUndefined();
  c.draft.set("  例子  ");
  c.post();
  const cancelled = c.prompt()!;
  expect(cancelled.title).toContain("公开");
  expect(cancelled.detail).toBe("《曲目 1》\n例子");
  c.back();
  expect(c.draft()).toBe("  例子  ");
  c.post();
  cancelled.apply();
  expect(sent).toEqual([]);
  change(song("beta"));
  const active = c.prompt()!;
  c.accept();
  await turn();
  active.apply();
  expect(sent).toEqual(["alpha:1/例子"]);
  expect(reads).toEqual(["alpha:1", "alpha:1"]);
  expect(c.data().comments).toEqual([comment]);
  expect(c.draft()).toBe("");
});

test("a pending write locks provider and page switching until closed, then ignores the late response", async () => {
  const waiting = pending<SourceComment>();
  let signal!: AbortSignal;
  let sends = 0;
  const { center: c, a } = fixture({ actions: {
    async comments() { return { rows: [] }; },
    async postComment(_, child) { sends++; signal = child; return waiting.promise; },
  } });
  a.grant("cloud", true);
  c.open("alpha", "comments");
  await turn();
  c.draft.set("例子");
  c.post();
  c.open("beta");
  expect(c.key()).toBe("alpha");
  c.accept();
  c.back();
  c.open("beta");
  c.post();
  c.accept();
  expect(c.writing()).toBe(true);
  expect(c.key()).toBe("alpha");
  expect(c.page().tab).toBe("comments");
  expect(sends).toBe(1);
  c.close();
  expect(signal.aborted).toBe(true);
  expect(c.writing()).toBe(false);
  expect(c.focus()).toBeUndefined();
  expect(c.draft()).toBe("");
  c.open("beta", "track");
  c.draft.set("新草稿");
  waiting.finish(comment);
  await turn();
  expect(c.key()).toBe("beta");
  expect(c.info()).toBe("");
  expect(c.problem()).toBe("");
  expect(c.data()).toEqual({});
  expect(c.draft()).toBe("新草稿");
});

test("revoking a grant or disabling a source cancels guarded edits without disturbing another session", async () => {
  for (const reason of ["revoke", "disable"]) {
    const waiting = pending<void>();
    let signal!: AbortSignal;
    const { center: c, a, b, plugins } = fixture({ actions: {
      async like(_, child) { signal = child; return waiting.promise; },
    } });
    a.grant("cloud", true);
    c.open("alpha", "track");
    await turn();
    const request = c.act("like", { id: "alpha:1", on: true });
    expect(c.writing()).toBe(true);
    if (reason === "revoke") c.grant("cloud", false);
    else plugins.setEnabled("alpha", false);
    expect(signal.aborted).toBe(true);
    waiting.finish();
    await request;
    expect(c.busy()).toBe(false);
    expect(c.writing()).toBe(false);
    expect(c.info()).not.toContain("操作已完成");
    expect(b.enabled()).toBe(true);
    if (reason === "disable") {
      expect(c.page().tab).toBe("overview");
      expect(c.enabled()).toBe(false);
      c.toggle(true);
      await turn();
      c.toggle(false);
      c.back();
      expect(c.enabled()).toBe(true);
      c.toggle(false);
      c.accept();
      expect(c.enabled()).toBe(false);
    } else expect(c.actionRequired("like")).toContain("权限");
  }
});

test("device control requires its own consent and never sends another provider's recording", async () => {
  const calls: string[] = [];
  const { center: c, a } = fixture({ actions: {
    async like() {},
    async devices() { return [{ id: "one", name: "示例设备", active: true }]; },
    async remoteState() { return { title: "曲目", playing: false, position: 1, duration: 42, volume: 8 }; },
    async remoteUse({ deviceId }) { calls.push(deviceId); },
    async remotePlay({ trackId, position }) { calls.push(trackId + "/" + position); },
  } });
  a.grant("cloud", true);
  c.open("alpha", "devices");
  await turn();
  expect(c.data().devices?.[0].id).toBe("one");
  expect(c.data().remote?.volume).toBe(8);
  await c.act("remoteUse", { deviceId: "one" });
  expect(c.problem()).toContain("权限");
  c.grant("devices", true);
  c.accept();
  await turn();
  await c.act("remotePlay", { trackId: "beta:1", position: 1 });
  expect(calls).toEqual([]);
  await c.act("remoteUse", { deviceId: "one" });
  await turn();
  await c.act("remotePlay", { trackId: "alpha:1", position: 2 });
  await turn();
  expect(calls).toEqual(["one", "alpha:1/2"]);
});

test("playback and quality respect the provider, playback owner and directory-only fallback", async () => {
  const resolved: Track[] = [];
  const { center: c, a, b, prefs, played, opened, qualities, change } = fixture({
    qualities: [{ id: "low", label: "标准" }, { id: "high", label: "高清" }],
    async resolve(track) { resolved.push(track); return { url: "toneply:sample" }; },
  }, { url() { return "https://catalog.example/item"; } });
  c.open("alpha", "track");
  await turn();
  c.play([song("beta")]);
  c.play([local]);
  c.play([song()], 1);
  prefs.online = false;
  c.play([song()]);
  prefs.online = true;
  c.play([song(), song("alpha", 2)], 1);
  expect(played).toEqual(["alpha:2"]);
  expect(c.focus()?.id).toBe("alpha:2");
  c.quality("missing");
  c.quality("high");
  c.quality("high");
  change(song("beta"));
  c.quality("low");
  expect(qualities).toEqual(["high"]);
  expect(a.policy().quality).toBe("low");
  expect(b.policy().quality).toBeUndefined();
  const withPrivateData = { ...song(), path: local.path, url: "https://example.invalid/PRIVATE", artwork: local.artwork };
  await a.resolve(withPrivateData, new AbortController().signal);
  expect(resolved[0].id).toBe("alpha:1");
  expect(JSON.stringify(resolved)).not.toContain("PRIVATE");
  c.open("beta", "track");
  await turn();
  c.play([song("beta")]);
  c.play([song()]);
  expect(opened).toEqual(["beta:1"]);
  expect(played).toEqual(["alpha:2"]);
});

const coverURL = "https://art.example/covers/sample.jpg";
const permissions = { network: [{ host: "art.example", pathPrefix: "/covers", methods: ["GET"] }] } as const;

test("permission changes are per provider, per capability, confirmed and tied to the original registration", async () => {
  const capability = { permissions: { ...permissions, storage: true } };
  const { center: c, a, b, entries } = fixture(capability, capability);
  c.open("alpha", "settings");
  await turn();
  c.grant("devices", true);
  expect(c.prompt()).toBeUndefined();
  c.grant("network", true);
  expect(c.prompt()?.title).toContain("alpha");
  expect(a.runtime.allows(coverURL)).toBe(false);
  c.accept();
  await turn();
  expect(a.runtime.allows(coverURL)).toBe(true);
  expect(a.runtime.allows(coverURL, "POST")).toBe(false);
  expect(a.runtime.allows("https://art.example/covers-other/image.jpg")).toBe(false);
  expect(a.allows("storage")).toBe(false);
  expect(b.runtime.allows(coverURL)).toBe(false);
  c.grant("storage", true);
  c.accept();
  await turn();
  c.grant("network", false);
  await turn();
  expect(a.runtime.allows(coverURL)).toBe(false);
  expect(a.allows("storage")).toBe(true);
  c.grant("network", true);
  const replacement = session("alpha", capability);
  entries.set("alpha", replacement);
  c.accept();
  await turn();
  expect(replacement.policy().grants).toEqual([]);
  expect(b.policy().grants).toEqual([]);
});

test("each match needs consent, sends only public metadata, validates covers and restores prior lyrics", async () => {
  const queries: MediaQuery[] = [];
  let url = "https://art.example/private/sample.jpg";
  const { center: c, a, change, player, prefs } = fixture({
    permissions, requiresAccount: ["lyrics"],
    async findLyrics(query) { queries.push(query); return matched; },
    async findCover(query) { queries.push(query); return url; },
  });
  change(local);
  c.open("alpha", "match");
  await turn();
  c.match("lyrics");
  expect(c.problem()).toContain("权限");
  c.grant("enrich", true);
  c.accept();
  await turn();
  c.match("lyrics");
  expect(c.problem()).toContain("登录");
  a.profile.set({ name: "示例" });
  c.match("lyrics");
  expect(c.prompt()?.detail).not.toContain("PRIVATE");
  c.back();
  expect(queries).toEqual([]);
  const match = async (kind: "lyrics" | "cover") => {
    c.match(kind);
    expect(c.prompt()?.detail).toContain("曲目 1 · alpha · 样本 · 42 秒");
    c.accept();
    await turn();
  };
  await match("lyrics");
  expect(player.doc()).toBe(matched);
  expect(player.lyricSource()).toBe("alpha");
  expect(c.canUndo()).toBe(true);
  c.undoLyrics();
  expect(player.doc()).toBe(original);
  expect(player.lyricSource()).toBeUndefined();
  expect(c.canUndo()).toBe(false);
  await match("lyrics");
  await match("cover");
  expect(c.cover()).toBeUndefined();
  a.grant("network", true);
  await match("cover");
  expect(c.problem()).toContain("未获授权");
  url = coverURL;
  await match("cover");
  expect(c.artwork(local)).toBe(coverURL);
  expect(c.artwork(song())).toBeUndefined();
  prefs.online = false;
  expect(c.artwork(local)).toBeUndefined();
  prefs.online = true;
  c.grant("enrich", false);
  await turn();
  expect(c.artwork(local)).toBeUndefined();
  expect(c.cover()).toBeUndefined();
  expect(player.doc()).toBe(original);
  expect(queries).toHaveLength(5);
  for (const query of queries) expect(query).toEqual({ title: local.title, artist: local.artist, album: local.album, duration: 42 });
});

test("a new playback serial, including the same track again, invalidates pending matches before and after consent", async () => {
  const gate = pending<void>();
  let calls = 0;
  const { center: c, a, player, change } = fixture({
    async findLyrics() { calls++; await gate.promise; return matched; },
  });
  a.grant("enrich", true);
  change(local);
  c.open("alpha", "match");
  await turn();
  c.match("lyrics");
  change(local);
  c.accept();
  expect(calls).toBe(0);
  c.match("lyrics");
  c.accept();
  expect(calls).toBe(1);
  change(song("beta"));
  change(local);
  gate.finish();
  await turn();
  expect(player.doc()).toBe(original);
  expect(c.canUndo()).toBe(false);
  expect(c.info()).toBe("");
});

test("losing the account before confirmation or during a match invalidates privileged lookup", async () => {
  const gate = pending<LyricDocument>();
  let requests = 0;
  const { center: c, a, player } = fixture({
    requiresAccount: ["lyrics"],
    async findLyrics() { requests++; return gate.promise; },
  });
  a.grant("enrich", true);
  c.open("alpha", "match");
  await turn();
  a.profile.set({ name: "示例" });
  c.match("lyrics");
  expect(c.prompt()).toBeTruthy();
  a.runtime.guestReset();
  a.profile.set({ name: "重新登录" });
  c.accept();
  expect(requests).toBe(0);
  c.match("lyrics");
  a.grant("enrich", false);
  a.grant("enrich", true);
  c.accept();
  expect(requests).toBe(0);
  a.profile.set({ name: "示例" });
  c.match("lyrics");
  c.accept();
  expect(requests).toBe(1);
  a.runtime.guestReset();
  a.profile.set({ name: "另一账号" });
  gate.finish(matched);
  await turn();
  expect(player.doc()).toBe(original);
  expect(c.canUndo()).toBe(false);
  expect(c.info()).toBe("");
});

test("undo cancels a replacement cover and signing out drops the applied cover", async () => {
  const gate = pending<string>();
  let child!: AbortSignal, calls = 0;
  const { center: c, a } = fixture({
    permissions, requiresAccount: ["cover"], actions: { async signOut() {} },
    async findCover(_, signal) {
      child = signal;
      return ++calls === 2 ? gate.promise : coverURL;
    },
  });
  a.grant("enrich", true);
  a.grant("network", true);
  a.profile.set({ name: "示例" });
  c.open("alpha", "match");
  await turn();
  c.match("cover");
  c.accept();
  await turn();
  expect(c.artwork(song())).toBe(coverURL);
  c.match("cover");
  c.accept();
  c.undoCover();
  expect(child.aborted).toBe(true);
  gate.finish(coverURL);
  await turn();
  expect(c.cover()).toBeUndefined();
  c.match("cover");
  c.accept();
  await turn();
  expect(c.artwork(song())).toBe(coverURL);
  await c.act("signOut", {});
  a.profile.set({ name: "另一账号" });
  expect(c.cover()).toBeUndefined();
  expect(c.artwork(song())).toBeUndefined();
});

test("an invalidated source cannot publish a pending cover or reuse a stale consent callback", async () => {
  const gate = pending<string>();
  let requests = 0, child!: AbortSignal;
  const { center: c, a, plugins } = fixture({
    permissions, async findCover(_, signal) { child = signal; requests++; return gate.promise; },
  });
  a.grant("enrich", true);
  a.grant("network", true);
  c.open("alpha", "match");
  await turn();
  c.match("cover");
  const stale = c.prompt()!;
  c.invalidated("alpha");
  stale.apply();
  expect(requests).toBe(0);
  c.match("cover");
  c.accept();
  expect(requests).toBe(1);
  plugins.grant("alpha", "network", false);
  expect(child.aborted).toBe(true);
  gate.finish(coverURL);
  await turn();
  expect(c.cover()).toBeUndefined();
  expect(c.problem()).toContain("权限已改变");
});
