import { expect, test } from "nsh/test";
import type { OpenFileOptions } from "nsh/desktop";
import { chooseFiles, LocalSession, pickLyrics } from "./local";
import { firstPlay } from "./media";

const MiB = 1_048_576;
const bytes = (text: string) => new TextEncoder().encode(text);

class Selection {
  windows = false;
  paths: string[] = [];
  options?: OpenFileOptions | null;
  data = new Map<string, Uint8Array>();
  sizes = new Map<string, number>();
  reads: string[] = [];
  checks: string[] = [];

  async openFiles(options?: OpenFileOptions | null) {
    this.options = options;
    return this.paths;
  }
  async stat(path: string) {
    this.checks.push(path);
    const size = this.sizes.get(path) ?? this.data.get(path)?.length;
    if (size === undefined) throw Error("ENOENT " + path);
    return { size, isFile: () => true };
  }
  async readFile(path: string) {
    this.reads.push(path);
    const result = this.data.get(path);
    if (!result) throw Error("ENOTFOUND " + path);
    return result;
  }
}

test("local picker accepts a mixed selection and treats cancellation as no change", async () => {
  const files = new Selection();
  expect(await chooseFiles(files)).toEqual([]);
  const extensions = files.options?.filters?.[0].extensions ?? [];
  for (const ext of ["mp3", "flac", "wav", "m4a", "aac", "aiff", "lrc", "yrc", "jpg", "webp", "png"]) {
    expect(extensions).toContain(ext);
  }
  expect(await pickLyrics(files)).toBeUndefined();
  expect(files.options?.filters?.[0].extensions).toEqual(["lrc", "yrc"]);
  expect(files.checks).toHaveLength(0);
});

test("local selection keeps paths private, deduplicates file URLs, and reads only on open", async () => {
  const files = new Selection();
  const first = "/private/user/Mix & 1#.M4A";
  const second = "/private/user/白昼.flac";
  files.data.set(first, bytes("abcd"));
  files.data.set(second, bytes("efgh"));
  const session = new LocalSession(files);
  const { tracks, warnings } = await session.add(["file:///private/user/Mix%20%26%201%23.M4A", first, second]);
  expect(warnings).toEqual([]);
  expect(tracks.map(track => track.title)).toEqual(["Mix & 1#", "白昼"]);
  expect(tracks[0].id).toMatch(/^local:[a-f0-9-]{36}$/);
  expect(tracks[0].id).not.toBe(tracks[1].id);
  expect(JSON.stringify(tracks)).not.toMatch("/private/user");
  expect(files.reads).toEqual([]);
  const source = await session.open(tracks[1]);
  expect(files.reads).toEqual([second]);
  expect(source.url).toMatch(/^blob:/);
  expect(await (await fetch(source.url)).text()).toBe("efgh");
  source.release();
  source.release();
  await expect(fetch(source.url)).rejects.toThrow();
  session.dispose();
});

test("local sidecars match normalized names without probing unselected siblings or crossing folders", async () => {
  const files = new Selection();
  files.data.set("/a/Cafe\u0301.mp3", bytes("a"));
  files.data.set("/b/Café.mp3", bytes("b"));
  files.data.set("/a/café.LRC", bytes("[00:01]原文\n[00:03.5]"));
  files.data.set("/a/CAFÉ.zh-CN.lrc", bytes("[00:01.15]Translation"));
  files.data.set("/b/Café.lrc", bytes("[00:00]not selected"));
  const session = new LocalSession(files);
  const { tracks } = await session.add([...files.data.keys()].slice(0, 4));
  expect(files.reads).toEqual([]);
  expect(await session.lyrics(tracks[1])).toBeUndefined();
  const doc = await session.lyrics(tracks[0]);
  expect(doc?.lines[0]).toMatchObject({ start: 1, end: 3.5, text: "原文", translation: "Translation" });
  expect(files.reads).toEqual(["/a/café.LRC", "/a/CAFÉ.zh-CN.lrc"]);
  expect(files.checks).not.toContain("/b/Café.lrc");
  session.dispose();
});

test("small and indexed drops agree on normalized exact names, YRC priority and first sidecars", async () => {
  for (const [extraSongs, extraLyrics] of [[0, 0], [20, 0], [0, 20]]) {
    const files = new Selection();
    const songs = ["/A/Cafe\u0301.flac", "/B/Café.m4a", "/A/Café.zh.wav", "/a/bc.mp3", "/ab/c.mp3"];
    for (let i = 0; i < extraSongs; i++) songs.push("/other/" + i + ".mp3");
    for (const song of songs) files.sizes.set(song, 32);
    const lyric = (name: string, text: string) => files.data.set(name, bytes("[00:01]" + text));
    for (let i = 0; i < extraLyrics; i++) lyric("/other/" + i + ".lrc", "无关");
    lyric("/B/Café.zh.lrc", "没有原文");
    lyric("/A/Café.zh.lrc", "译文一");
    lyric("/A/Café.Translation.yrc", "译文二");
    lyric("/A/Café.lrc", "普通歌词");
    files.data.set("/A/CAFE\u0301.YRC", bytes("[1000,700](1000,700,0)逐字一"));
    lyric("/A/café.yrc", "逐字二");
    lyric("/a/bc.lrc", "第一首");
    lyric("/a/BC.LRC", "第二首");
    lyric("/ab/c.lrc", "另一目录");
    files.data.set("/A/Café.webp", bytes("RIFF____WEBP"));
    files.data.set("/A/café.jpg", taggedJPEG());
    const session = new LocalSession(files);
    const { tracks, warnings } = await session.add([...files.data.keys(), ...songs, songs[0], "/unsupported.bin"]);
    expect(tracks).toHaveLength(songs.length);
    expect(warnings).toHaveLength(1);
    expect(files.reads).toEqual(["/A/Café.webp"]);
    expect(tracks[0].artwork).toMatch(/^blob:/);
    expect(tracks[1].artwork).toBeUndefined();
    const line = (await session.lyrics(tracks[0]))?.lines[0];
    expect(line).toMatchObject({ text: "逐字一", translation: "译文一" });
    expect(line?.words).toHaveLength(1);
    expect(await session.lyrics(tracks[1])).toBeUndefined();
    expect((await session.lyrics(tracks[2]))?.lines[0].text).toBe("译文一");
    expect((await session.lyrics(tracks[3]))?.lines[0].text).toBe("第一首");
    expect((await session.lyrics(tracks[4]))?.lines[0].text).toBe("另一目录");
    for (const unused of ["/B/Café.zh.lrc", "/A/Café.Translation.yrc", "/A/Café.lrc",
      "/A/café.yrc", "/a/BC.LRC", "/A/café.jpg"]) expect(files.checks).not.toContain(unused);
    session.dispose();
  }
});

test("indexed Windows matches share normalized keys but validate each selected track independently", async () => {
  const files = new Selection();
  files.windows = true;
  const first = "D:\\Cafe\u0301\\Song.wav", second = "D:\\Cafe\u0301\\Song.flac";
  const original = "d:\\café\\song.LRC", translation = "D:\\CAFÉ\\Song.译文.lrc";
  files.sizes.set(first, 120);
  files.sizes.set(second, 120);
  files.data.set(original, bytes("[00:01]原文"));
  files.data.set(translation, bytes("[00:01]翻译"));
  let fail = true;
  const stat = files.stat.bind(files);
  files.stat = async path => {
    if (path === original && fail) { fail = false; throw Error("transient"); }
    return stat(path);
  };
  const session = new LocalSession(files);
  const extra = Array.from({ length: 64 }, (_, i) => "D:\\unused\\" + i + ".lrc");
  const { tracks, warnings } = await session.add([first, first.toLowerCase(), second, original, translation, ...extra]);
  expect(tracks).toHaveLength(2);
  expect(warnings).toHaveLength(1);
  expect(await session.lyrics(tracks[0])).toBeUndefined();
  expect((await session.lyrics(tracks[1]))?.lines[0]).toMatchObject({ text: "原文", translation: "翻译" });
  expect(files.reads).toEqual([original, translation]);
  session.dispose();
});

test("a single song and the lyric picker retain loose pairing while exact names take priority", async () => {
  const files = new Selection();
  files.data.set("/music/One.wav", bytes("audio"));
  files.data.set("/music/One.lrc", bytes("[00:01]同名"));
  files.data.set("/words/Two.yrc", bytes("[1000,500](1000,500,0)选中"));
  files.data.set("/other/Extra.zh-Hans.lrc", bytes("[00:01]译文"));
  files.data.set("/other/image.jpg", taggedJPEG());
  const session = new LocalSession(files);
  const paths = [...files.data.keys()];
  const exact = (await session.add(paths)).tracks[0];
  expect((await session.lyrics(exact))?.lines[0]).toMatchObject({ text: "同名", translation: "译文" });
  const loose = (await session.add(paths.filter(p => !p.endsWith("/One.lrc")))).tracks[0];
  expect(loose.artwork).toMatch(/^blob:/);
  expect((await session.lyrics(loose))?.lines[0]).toMatchObject({ text: "选中", translation: "译文" });
  files.paths = paths.slice(1, 4);
  expect((await pickLyrics(files))?.lines[0]).toMatchObject({ text: "选中", translation: "译文" });
  files.data.set("/other/Extra.cn.lrc", bytes("[00:01]有歧义"));
  files.paths.push("/other/Extra.cn.lrc");
  expect((await pickLyrics(files))?.lines[0].translation).toBeUndefined();
  session.dispose();
});

test("large imports dispatch events before stat and between fulfilled reads, and publish atomically", async () => {
  for (const dispose of [false, true]) {
    const files = new Selection(), session = new LocalSession(files);
    const paths = Array.from({ length: 600 }, (_, i) => "/batch/" + i + ".mp3");
    for (const path of paths) files.sizes.set(path, 1);
    files.data.set(paths[0], bytes("a"));
    let before = -1, during = -1;
    setTimeout(() => { before = files.checks.length; }, 0);
    const stat = files.stat.bind(files);
    files.stat = async path => {
      if (!files.checks.length) setTimeout(() => {
        during = files.checks.length;
        if (dispose) session.dispose();
        else session.retain([]);
      }, 0);
      return stat(path);
    };
    const pending = session.add(paths);
    if (dispose) {
      await expect(pending).rejects.toThrow(/试听已结束/);
      expect(files.checks.length).toBe(during);
    } else {
      const { tracks, warnings } = await pending;
      expect(warnings).toEqual([]);
      expect(tracks).toHaveLength(paths.length);
      expect(tracks[0].title).toBe("0");
      expect(tracks[tracks.length - 1].title).toBe("599");
      (await session.open(tracks[0])).release();
    }
    expect(before).toBe(0);
    expect(during > 0 && during < paths.length).toBe(true);
    session.dispose();
  }
});

test("local lyric picker matches an original and a translation in either order", async () => {
  const files = new Selection();
  files.data.set("/a/Test.zh.lrc", bytes("[00:01]Bilingual"));
  files.data.set("/a/Test.yrc", bytes("[1000,700](1000,250,0)双(1250,450,0)语"));
  files.paths = [...files.data.keys()];
  for (const list of [files.paths, [...files.paths].reverse()]) {
    files.paths = list;
    const doc = await pickLyrics(files);
    expect(doc?.lines[0].translation).toBe("Bilingual");
    expect(doc?.lines[0].words).toHaveLength(2);
  }
  files.data.set("/a/Test.zh.lrc", new Uint8Array([255, 255]));
  expect((await pickLyrics(files))?.lines[0].text).toBe("双语");
  files.paths = ["/a/Test.zh.lrc"];
  await expect(pickLyrics(files)).rejects.toThrow(/UTF-8/);
  files.data.set("/a/Test.zh.lrc", bytes("Untimed"));
  await expect(pickLyrics(files)).rejects.toThrow(/时间/);
});

test("local attachments reject oversize files before read without losing valid audio", async () => {
  const files = new Selection();
  files.sizes.set("/a/Long.wav", 64 * MiB + 1);
  files.sizes.set("/a/Short.mp3", 64 * MiB);
  files.sizes.set("/a/Short.png", 15 * MiB + 1);
  files.sizes.set("/a/Short.lrc", MiB + 1);
  const session = new LocalSession(files);
  const { tracks, warnings } = await session.add([...files.sizes.keys()]);
  expect(tracks.map(track => track.title)).toEqual(["Short"]);
  expect(tracks[0].artwork).toBeUndefined();
  expect(await session.lyrics(tracks[0])).toBeUndefined();
  expect(warnings).toHaveLength(3);
  for (const limit of ["64 MiB", "15 MiB", "1 MiB"]) expect(warnings.join("")).toMatch(limit);
  files.sizes.set("/a/Short.mp3", 65 * MiB);
  await expect(session.open(tracks[0])).rejects.toThrow(/64 MiB/);
  expect(files.reads).toEqual([]);
  session.dispose();
});

test("local session rejects URLs, relative names and unsupported files without touching disk", async () => {
  const files = new Selection();
  const session = new LocalSession(files);
  const result = await session.add([
    "file://other.host/test.flac", "file:///tmp/a.mp3?test", "file:///tmp/b%2Fname.wav",
    "file:///tmp/%00.wav", "file:///tmp/%XX.wav", "https://music.163.com/test.mp3",
    "file:///tmp/%2e%2e/a.mp3", "file:////remote/a.mp3", "file:///tmp/file%FF.mp3",
    "test.mp3", "/tmp/../tmp/a.mp3", "//remote/file.wav", "/tmp/.ncm", "/tmp/test.ncm",
  ]);
  expect(result.tracks).toEqual([]);
  expect(result.warnings).toHaveLength(1);
  expect(files.checks).toEqual([]);
  await expect(session.open(firstPlay)).rejects.toThrow(/重新选择/);
  session.dispose();
});

test("Windows picker and drop forms share a selection without reinterpreting percent signs", async () => {
  const files = new Selection();
  files.windows = true;
  const audio = "D:\\Music\\晴 100%.MP3", original = "d:\\music\\晴 100%.lrc";
  const translation = "D:\\MUSIC\\晴 100%.zh.lrc";
  files.data.set(audio, bytes("audio"));
  files.data.set(original, bytes("[00:00]清晨"));
  files.data.set(translation, bytes("[00:00]Morning"));
  const session = new LocalSession(files);
  const { tracks } = await session.add([
    "file:///D:/Music/%E6%99%B4%20100%25.MP3", audio, "d:/music/晴 100%.mp3", original, translation,
  ]);
  expect(tracks.map(track => track.title)).toEqual(["晴 100%"]);
  expect(files.checks).toContain(audio);
  expect(files.reads).toEqual([]);
  expect((await session.lyrics(tracks[0]))?.lines[0]).toMatchObject({ text: "清晨", translation: "Morning" });
  files.paths = [original, translation];
  expect((await pickLyrics(files))?.lines[0].translation).toBe("Morning");
  session.dispose();
});

test("Windows drops reject network paths, device names, drive-relative paths and streams before stat", async () => {
  const files = new Selection();
  files.windows = true;
  const session = new LocalSession(files);
  const { tracks } = await session.add([
    "\\\\server\\share\\song.mp3", "\\\\?\\C:\\song.mp3", "\\\\.\\C:\\song.mp3", "file://example.org/test.mp3",
    "C:relative.mp3", "\\absolute.mp3", "/tmp/mac.mp3", "C:\\folder\\..\\escape.mp3", "D:/./song.wav",
    "D:/music./song.wav", "D:/music /song.wav", "C:/path/file.wav:stream.mp3", "C:/aux.mp3", "C:/LPT¹.wav",
    "C:/conin$.flac", "C:/NUL /song.mp3", "file:///C:/%2e%2e/other.mp3", "file:///C:/x%5cpath.mp3",
    "D:/Clock$.wav", "D:/CLOCK$/song.flac", "D:/con\u00a0.wav", "D:/COM1\u3000.wav", "D:/aux\u0085.wav",
    "D:/clock$ .mp3", "file:///D:/CLOCK%24.png", "C:/clock$/words.lrc",
  ]);
  expect(tracks).toEqual([]);
  expect(files.checks).toEqual([]);
  await session.add(["D:/clock.wav", "D:/CLOCK$2.flac"]);
  expect(files.checks).toEqual(["D:\\clock.wav", "D:\\CLOCK$2.flac"]);
  session.dispose();
});

test("local covers live through a track change and are revoked once on disposal", async () => {
  const files = new Selection();
  files.data.set("/tmp/name.mp3", bytes("1"));
  files.data.set("/tmp/name.wav", bytes("2"));
  files.data.set("/tmp/name.webp", bytes("RIFF____WEBP"));
  const session = new LocalSession(files);
  const { tracks } = await session.add([...files.data.keys()]);
  const cover = tracks[0].artwork!;
  expect(cover).toMatch(/^blob:/);
  expect(tracks[1].artwork).toBe(cover);
  expect(files.reads).toEqual(["/tmp/name.webp"]);
  (await session.open(tracks[0])).release();
  const source = await session.open(tracks[1]);
  expect(await (await fetch(cover)).text()).toBe("RIFF____WEBP");
  session.dispose();
  session.dispose();
  source.release();
  await expect(fetch(cover)).rejects.toThrow();
  await expect(fetch(source.url)).rejects.toThrow();
  await expect(session.open(tracks[0])).rejects.toThrow(/重新选择/);
  await expect(session.add([])).rejects.toThrow(/重新选择/);
});

test("local malformed cover and inaccessible audio generate safe recoverable warnings", async () => {
  const files = new Selection();
  files.data.set("/private/a.flac", bytes("audio"));
  files.data.set("/private/a.jpg", bytes("<svg>untrusted</svg>"));
  const session = new LocalSession(files);
  const { tracks, warnings } = await session.add([...files.data.keys(), "/private/gone.mp3"]);
  expect(tracks).toHaveLength(1);
  expect(tracks[0].artwork).toBeUndefined();
  expect(warnings).toHaveLength(2);
  expect(warnings.join("")).not.toMatch("/private/");
  files.data.clear();
  await expect(session.open(tracks[0])).rejects.toThrow(/重新选择/);
  session.dispose();
});

test("local rapid switches supersede pending reads and disposal invalidates outstanding work", async () => {
  const files = new Selection();
  files.data.set("/a/first.mp3", bytes("a"));
  files.data.set("/a/latest.mp3", bytes("b"));
  const session = new LocalSession(files);
  const { tracks } = await session.add([...files.data.keys()]);
  const stale = session.open(tracks[0]);
  const latest = session.open(tracks[1]);
  await expect(stale).rejects.toThrow();
  (await latest).release();
  expect(files.reads).toEqual(["/a/latest.mp3"]);
  const cancelled = session.open(tracks[0]);
  session.dispose();
  await expect(cancelled).rejects.toThrow();
  expect(files.reads).toEqual(["/a/latest.mp3"]);
});

test("local retain keeps duplicate occurrences and shares artwork until the last owner leaves", async () => {
  const files = new Selection();
  files.data.set("/tmp/full.wav", bytes("a"));
  files.data.set("/tmp/full.flac", bytes("b"));
  files.data.set("/tmp/full.webp", bytes("RIFF____WEBP"));
  files.data.set("/tmp/full.lrc", bytes("[00:00]内容"));
  const session = new LocalSession(files);
  const { tracks } = await session.add([...files.data.keys()]);
  const [a, b] = tracks;
  const cover = a.artwork!;
  const first = await session.open(a);
  const second = await session.open(b);
  session.retain([firstPlay, b, { ...b }]);
  await expect(fetch(first.url)).rejects.toThrow();
  await expect(session.open(a)).rejects.toThrow(/重新选择/);
  expect(await session.lyrics(a)).toBeUndefined();
  expect((await session.lyrics(b))?.lines[0].text).toBe("内容");
  expect(await (await fetch(cover)).text()).toBe("RIFF____WEBP");
  expect(await (await fetch(second.url)).text()).toBe("b");
  session.retain([firstPlay]);
  await expect(fetch(second.url)).rejects.toThrow();
  await expect(fetch(cover)).rejects.toThrow();
  first.release();
  second.release();
  session.retain([]);
  session.dispose();
});

test("local retain frees the cover budget and invalidates a pending playback read", async () => {
  const files = new Selection();
  const image = new Uint8Array(2 * MiB);
  image.set(bytes("RIFF____WEBP"));
  files.data.set("/a/first.mp3", bytes("audio"));
  files.data.set("/a/first.webp", image);
  files.data.set("/a/second.mp3", bytes("audio"));
  files.data.set("/a/second.webp", bytes("RIFF____WEBP"));
  files.sizes.set("/a/second.webp", 15 * MiB);
  const session = new LocalSession(files);
  const initial = await session.add([...files.data.keys()]);
  expect(initial.tracks[0].artwork).toMatch(/^blob:/);
  expect(initial.tracks[1].artwork).toBeUndefined();
  expect(initial.warnings.join("")).toMatch("16 MiB");
  expect(files.reads).toEqual(["/a/first.webp"]);
  const pending = session.open(initial.tracks[0]);
  session.retain([]);
  await expect(pending).rejects.toThrow(/重新选择/);
  const next = await session.add(["/a/second.mp3", "/a/second.webp"]);
  expect(next.tracks[0].artwork).toMatch(/^blob:/);
  expect(next.warnings).toEqual([]);
  session.dispose();
});

test("local attachments reject a lyric that grew between its size check and the read", async () => {
  const files = new Selection();
  files.paths = ["/tmp/changed.lrc"];
  files.sizes.set(files.paths[0], 20);
  files.data.set(files.paths[0], new Uint8Array(MiB + 1));
  await expect(pickLyrics(files)).rejects.toThrow(/1 MiB/);
});

test("Windows native leases decode a Unicode profile path once, without accepting a network share", async () => {
  const files = new Selection(), released: string[] = [];
  files.windows = true;
  const audio = "C:\\Media\\输入.wav";
  files.sizes.set(audio, 71 * MiB);
  let url = "file:///C:/Users/%E4%BA%91%20%231%2520/Toneply/clip-001.wav";
  const session = new LocalSession(files, {
    async prepare() { return { url, token: "lease" }; },
    release(token) { released.push(token); },
  });
  const { tracks } = await session.add([audio]);
  const lease = await session.open(tracks[0]);
  expect(lease.url).toBe("C:\\Users\\云 #1%20\\Toneply\\clip-001.wav");
  lease.release();
  url = "file://elsewhere/test.wav";
  await expect(session.open(tracks[0])).rejects.toThrow();
  expect(released).toEqual(["lease", "lease"]);
  session.dispose();
});

test("native sessions stage the selected file without ever passing audio bytes to the JS VM", async () => {
  const files = new Selection();
  files.sizes.set("/media/Uncompressed.wav", 1024 * MiB);
  files.sizes.set("/media/Huge.wav", 1024 * MiB + 1);
  const calls: string[] = [];
  const session = new LocalSession(files, {
    async prepare(path) { calls.push(path); return { url: "file:///private/temporary.wav", token: "only" }; },
    release(token) { calls.push(token); },
  });
  const { tracks, warnings } = await session.add([...files.sizes.keys()]);
  expect(warnings.join("")).toContain("1 GiB");
  expect(tracks.length).toBe(1);
  expect(calls).toEqual([]);
  const lease = await session.open(tracks[0]);
  expect(files.reads).toEqual([]);
  expect(lease.url).toBe("file:///private/temporary.wav");
  lease.release();
  lease.release();
  session.dispose();
  expect(calls).toEqual(["/media/Uncompressed.wav", "only"]);
});

test("abandoning a private copy stops pending work once and releases a late result", async () => {
  for (const action of ["pause", "retain", "dispose"]) {
    const files = new Selection();
    files.sizes.set("/music/large.wav", 750 * MiB);
    const log: string[] = [];
    let finish!: () => void;
    const session = new LocalSession(files, {
      async prepare() {
        await new Promise<void>(resolve => { finish = resolve; });
        return { token: "late", url: "file:///late" };
      },
      cancelPending() { log.push("cancel"); },
      release(token) { log.push(token); },
    });
    const { tracks } = await session.add([...files.sizes.keys()]);
    const pending = session.open(tracks[0]);
    session.retain(tracks);
    expect(log).toEqual([]);
    if (action === "retain") session.retain([]);
    else if (action === "dispose") session.dispose();
    else session.cancelOpen();
    expect(log).toEqual(["cancel"]);
    session.cancelOpen();
    finish();
    await expect(pending).rejects.toThrow(/试听已结束/);
    session.dispose();
    expect(log).toEqual(["cancel", "late"]);
  }
});

test("a superseded native preparation releases only its own token, even after a newer one finishes", async () => {
  const files = new Selection();
  files.sizes.set("/a/old.wav", 70 * MiB);
  files.sizes.set("/a/new.wav", 80 * MiB);
  let finish!: () => void;
  const released: string[] = [];
  const session = new LocalSession(files, {
    async prepare(path) {
      const token = path.includes("old") ? "old" : "new";
      if (token === "old") await new Promise<void>(resolve => { finish = resolve; });
      return { token, url: "file:///copy/" + token };
    },
    release(token) { released.push(token); },
  });
  const { tracks } = await session.add([...files.sizes.keys()]);
  const stale = session.open(tracks[0]);
  const current = await session.open(tracks[1]);
  finish();
  await expect(stale).rejects.toThrow(/试听已结束/);
  expect(released).toEqual(["old"]);
  session.retain([tracks[1]]);
  expect(released).toEqual(["old"]);
  session.dispose();
  current.release();
  expect(released).toEqual(["old", "new"]);
});

const emptyArt = () => new Uint8Array();
function taggedJPEG(size = 32) {
  const bytes = new Uint8Array(size);
  bytes.set([255, 216, 255, 224]);
  return bytes;
}

async function metadataFixture(details: (path: string, side: number) => Promise<{
  title: string; artist: string; album: string; jpeg: Uint8Array;
}>, companion = false) {
  const files = new Selection();
  for (const title of ["A", "B", "C", "D"]) files.sizes.set("/" + title + ".flac", 2000);
  if (companion) files.data.set("/A.jpg", taggedJPEG());
  const releases: string[] = [];
  const session = new LocalSession(files, {
    details, async prepare() { return { url: "file:///copy", token: "1" }; }, release(token) { releases.push(token); },
  });
  const { tracks } = await session.add([...files.sizes.keys(), ...files.data.keys()]);
  return { files, session, tracks, releases, ids: tracks.map(t => t.id) };
}

test("current, next, visible and recent tags use one reader with bounded pictures", async () => {
  const reads: string[] = [];
  const { session, ids } = await metadataFixture(async (path, side) => {
    reads.push(path + ":" + side);
    return { title: path[1], artist: "演唱者", album: "专辑", jpeg: side ? taggedJPEG() : emptyArt() };
  });
  const leave = session.watchCover(ids[3]);
  const updates: string[] = [];
  const focus = { current: ids[0], next: ids[1], recent: ids, publish(id: string, patch: { artwork?: string }) {
    updates.push(id + (patch.artwork ? "+" : "-"));
  } };
  await session.inspect(focus);
  expect(reads).toEqual(["/A.flac:512", "/B.flac:0", "/D.flac:128", "/C.flac:0"]);
  expect(updates).toEqual([ids[0] + "+", ids[1] + "-", ids[3] + "+", ids[2] + "-"]);
  leave();
  await session.inspect({ ...focus, current: ids[3] });
  expect(reads.slice(4)).toEqual(["/D.flac:512"]);
  await session.inspect(focus);
  expect(reads.length).toBe(5);
  session.dispose();
});

test("sidecars take precedence and unreadable tags keep their filename fallback", async () => {
  const reads: number[] = [];
  const { session, ids, tracks } = await metadataFixture(async (path, side) => {
    reads.push(side);
    if (path.startsWith("/B")) throw Error("bad optional tag");
    return { title: "", artist: "演唱者", album: "", jpeg: taggedJPEG() };
  }, true);
  expect(tracks[0].artwork?.startsWith("blob:")).toBe(true);
  const changes: object[] = [];
  const focus = { current: ids[0], next: ids[1], recent: [], publish(_id: string, patch: object) { changes.push(patch); } };
  await session.inspect(focus);
  await session.inspect(focus);
  expect(reads).toEqual([0, 0]);
  expect(changes).toEqual([{ artist: "演唱者" }]);
  expect(tracks[1].title).toBe("B");
  session.dispose();
});

test("hiding the library or releasing an import cancels stale metadata without pausing the player", async () => {
  let resume!: () => void;
  const reads: string[] = [];
  const { session, ids, tracks } = await metadataFixture(async path => {
    reads.push(path);
    await new Promise<void>(r => { resume = r; });
    return { title: "晚到的资料", artist: "", album: "", jpeg: taggedJPEG() };
  });
  let updates = 0;
  const interest = { current: ids[0], recent: ids, publish() { updates++; } };
  const first = session.inspect(interest);
  await Promise.resolve();
  const lease = await session.open(tracks[0]);
  expect(lease.url).toBe("file:///copy");
  session.inspect();
  resume();
  await first;
  expect(updates).toBe(0);
  const again = session.inspect(interest);
  await Promise.resolve();
  session.retain([]);
  resume();
  await again;
  expect(reads).toEqual(["/A.flac", "/A.flac"]);
  expect(updates).toBe(0);
  lease.release();
  session.dispose();
});

test("the 16 MiB budget counts shared sidecars once and evicts only enough eligible embedded art", async () => {
  const files = new Selection(), reads: string[] = [];
  for (const name of ["A", "B", "C", "D", "E", "F", "G", "shared", "extra", "over"]) {
    files.sizes.set("/" + name + ".flac", 2000);
  }
  files.sizes.set("/shared.wav", 2000);
  files.data.set("/shared.jpg", taggedJPEG(15 * MiB));
  files.data.set("/extra.jpg", taggedJPEG(MiB / 2));
  files.sizes.set("/over.jpg", MiB);
  const session = new LocalSession(files, {
    async prepare() { throw Error(); }, release() {},
    async details(path) {
      reads.push(path[1]);
      const count = path[1] === "G" ? 3 : path[1] === "F" ? 2 : 1;
      return { title: path[1], artist: "", album: "", jpeg: taggedJPEG(count * MiB / 8) };
    },
  });
  const { tracks, warnings } = await session.add([...files.sizes.keys(), ...files.data.keys()]);
  files.data.clear();
  const [a, b, c, d, e, f, g] = tracks.map(t => t.id);
  const [shared, duplicate] = tracks.filter(t => t.title === "shared");
  expect(shared.artwork).toMatch(/^blob:/);
  expect(duplicate.artwork).toBe(shared.artwork);
  expect(files.reads).toEqual(["/shared.jpg", "/extra.jpg"]);
  expect(warnings.join("")).toContain("16 MiB");

  const urls = new Map<string, string>(), batches: string[][] = [];
  const publish = (id: string, patch: { artwork?: string }) => {
    if (patch.artwork) urls.set(id, patch.artwork);
  };
  const clearArtworks = (ids: ReadonlySet<string>) => {
    batches.push([...ids]);
    for (const id of ids) urls.delete(id);
  };
  for (const current of [a, b, c, d]) await session.inspect({ current, recent: [], publish });
  const old = urls.get(c)!;
  const focus = { current: e, next: b, recent: [a], publish };
  await session.inspect(focus); // Legacy callers cannot clear other tracks' references.
  await session.inspect(focus);
  expect(reads).toEqual(["A", "B", "C", "D", "E"]);
  expect(urls.size).toBe(4);
  await session.inspect({ ...focus, clearArtworks });
  expect(batches).toEqual([[c]]); // A is recent, B is next, C is older than D.
  await expect(fetch(old)).rejects.toThrow();
  const leave = session.watchCover(d), leaveAgain = session.watchCover(d);
  await session.inspect({ ...focus, current: c, clearArtworks });
  expect(urls.get(c)).toMatch(/^blob:/);
  expect(urls.get(c)).not.toBe(old);
  await session.inspect({ ...focus, current: f, clearArtworks });
  expect(batches).toEqual([[c], [e], [c, a]]);

  const blocked = { ...focus, current: g, recent: [f], clearArtworks };
  await session.inspect(blocked);
  leave();
  session.retain(tracks.filter(t => t !== shared));
  await session.inspect(blocked);
  expect(batches).toHaveLength(3); // F alone cannot make room. B and D are protected.
  expect(urls.has(g)).toBe(false);
  expect(reads).toEqual(["A", "B", "C", "D", "E", "E", "C", "F", "G"]);
  session.retain(tracks.filter(t => t !== shared && t !== duplicate));
  await session.inspect(blocked);
  expect(urls.has(g)).toBe(true);
  expect(reads.slice(8)).toEqual(["G", "G"]);
  expect(batches).toHaveLength(3);
  await expect(fetch(shared.artwork!)).rejects.toThrow();
  leaveAgain();
  session.dispose();
});

test("a long pause clears embedded art in one batch before revocation without dropping tags or audio", async () => {
  const reads: string[] = [];
  const { files, session, ids, tracks, releases } = await metadataFixture(async (path, side) => {
    reads.push(path[1] + side);
    return { title: path[1], artist: "歌手", album: "", jpeg: side ? taggedJPEG() : emptyArt() };
  }, true);
  files.sizes.set("/E.flac", 2000);
  const extra = (await session.add(["/E.flac"])).tracks[0];
  const [, b, c, d] = ids, all = [...ids, extra.id];
  const lease = await session.open(tracks[1]);
  const urls = new Map<string, string>(), tagged: string[] = [];
  const publish = (id: string, patch: { artist?: string; artwork?: string }) => {
    if (patch.artwork) urls.set(id, patch.artwork);
    if (patch.artist) tagged.push(id);
  };
  for (const current of all) await session.inspect({ current, recent: [], publish });
  const leave = session.watchCover(c);
  session.inspect();
  const old = urls.get(d)!, alive: Promise<boolean>[] = [], batches: string[][] = [];
  const clear = (ids: ReadonlySet<string>) => {
    batches.push([...ids]);
    for (const id of ids) {
      alive.push(fetch(urls.get(id)!).then(r => r.ok, () => false));
      urls.delete(id);
    }
  };
  session.trimCovers(b, clear);
  session.trimCovers(b, clear);
  expect(batches).toEqual([[d, extra.id]]);
  expect(await Promise.all(alive)).toEqual([true, true]);
  await expect(fetch(old)).rejects.toThrow();
  for (const url of [tracks[0].artwork!, urls.get(b)!, urls.get(c)!]) expect((await fetch(url)).ok).toBe(true);
  expect(releases).toEqual([]);
  const focus = { current: b, next: d, recent: all, publish, clearArtworks: clear };
  await session.inspect(focus);
  expect(reads).toEqual(["A0", "B512", "C512", "D512", "E512"]);
  const leaveD = session.watchCover(d);
  await session.inspect(focus);
  const thumbnail = urls.get(d)!;
  await session.inspect({ ...focus, current: d });
  expect(reads.slice(5)).toEqual(["D128", "D512"]);
  expect(tagged).toEqual(all);
  expect(urls.get(d)).not.toBe(thumbnail);
  await expect(fetch(thumbnail)).rejects.toThrow();
  leave();
  leaveD();
  lease.release();
  expect(releases).toEqual(["1"]);
  session.dispose();
});

test("a pending sidecar reserves its checked size and retries deferred art when it shrinks", async () => {
  const reads: number[] = [];
  const { files, session, ids } = await metadataFixture(async (_path, side) => {
    reads.push(side);
    return { title: "A", artist: "", album: "", jpeg: taggedJPEG() };
  });
  files.sizes.set("/P.flac", 100);
  files.data.set("/P.jpg", taggedJPEG(2 * MiB));
  await session.add(["/P.flac", "/P.jpg"]);
  files.sizes.set("/Q.flac", 100);
  files.sizes.set("/Q.jpg", 14 * MiB);
  files.data.set("/Q.jpg", taggedJPEG());
  let enter!: () => void, resume!: () => void;
  const reading = new Promise<void>(resolve => { enter = resolve; });
  const read = files.readFile.bind(files);
  files.readFile = async path => {
    enter();
    await new Promise<void>(resolve => { resume = resolve; });
    return read(path);
  };
  const pending = session.add(["/Q.flac", "/Q.jpg"]);
  await reading;
  const patches: object[] = [];
  const focus = { current: ids[0], recent: [], publish(_id: string, patch: object) { patches.push(patch); } };
  await session.inspect(focus);
  await session.inspect(focus);
  expect(patches).toEqual([{ title: "A" }]);
  expect(reads).toEqual([512]);
  resume();
  const added = await pending;
  expect(added.tracks[0].artwork).toMatch(/^blob:/);
  await session.inspect(focus);
  expect(reads).toEqual([512, 512]);
  expect(patches).toHaveLength(2);
  expect(Object.keys(patches[1])).toEqual(["artwork"]);
  session.dispose();
});

test("a late full-size sleeve cannot displace the new current track after a switch", async () => {
  let resume!: () => void;
  const reads: string[] = [];
  const { session, ids } = await metadataFixture(async (path, side) => {
    reads.push(path[1] + side);
    if (reads.length === 1) await new Promise<void>(resolve => { resume = resolve; });
    return { title: path[1], artist: "", album: "", jpeg: taggedJPEG() };
  });
  const tags: string[] = [], art: string[] = [];
  const publish = (id: string, patch: { title?: string; artwork?: string }) => {
    if (patch.title) tags.push(id);
    if (patch.artwork) art.push(id);
  };
  const [a, b] = ids;
  const pending = session.inspect({ current: a, recent: [], publish });
  await Promise.resolve();
  session.inspect({ current: b, next: a, recent: [], publish });
  resume();
  await pending;
  expect(art).toEqual([b]);
  await session.inspect({ current: a, recent: [], publish });
  expect(tags).toEqual([a, b]);
  expect(art).toEqual([b, a]);
  expect(reads).toEqual(["A512", "B512", "A512"]);
  session.dispose();
});
