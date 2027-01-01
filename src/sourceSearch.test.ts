import { expect, test } from "nsh/test";
import { SourceSearch, suggestSources, type SearchSource } from "./sourceSearch";
import type { Track } from "./media";

const song = (id: string): Track => ({ id, title: "同一首歌", artist: "测试歌手", album: "", duration: 90 });
const wait = (ms = 0) => new Promise<void>(done => setTimeout(done, ms));
const nothing = () => {};

test("search preserves distinct recordings and opaque IDs, discarding foreign and repeated rows", async () => {
  const search = new SourceSearch("同一首歌", "song");
  const sources = ["alpha", "beta"].map(key => ({
    key, name: key, catalog: {
      searchSongs: async () => [song(key + ":7"), song(key + ":7"), song(key + "-open:7"),
        song(key + ":8"), song("other:1"), song("local:/private")],
    },
  }));
  await search.run(sources, "load", undefined, undefined, nothing);
  const { data, stats } = search.snapshot();
  expect(data.tracks.map(row => row.id)).toEqual([
    "alpha:7", "beta:7", "alpha-open:7", "beta-open:7", "alpha:8", "beta:8",
  ]);
  expect(stats.map(row => row.count)).toEqual([3, 3]);
});

test("per-source cursors include overlaps, skip exhausted sources and retry the failed page only", async () => {
  const search = new SourceSearch("录音", "song");
  const calls: string[] = [];
  let rejected = false;
  const sources: SearchSource[] = ["alpha", "beta"].map(key => ({
    key, name: key, catalog: {
      async searchSongs(_, offset, limit, signal, partial) {
        calls.push(key + "/" + offset);
        if (!offset) return Array.from({ length: limit }, (__, i) => song(key + ":" + (i || 1)));
        if (key === "beta" && !rejected) {
          rejected = true;
          partial?.([song("beta:130")]);
          throw Error("credentials");
        }
        return [song(key + ":29"), song(key + ":30")];
      },
    },
  }));
  await search.run(sources, "load", undefined, undefined, nothing);
  expect(search.snapshot().stats.map(row => [row.count, row.hasMore])).toEqual([[29, true], [29, true]]);
  await search.run(sources, "more", "alpha", undefined, nothing);
  await search.run(sources, "more", undefined, undefined, nothing);
  expect(search.snapshot().error).toBe("");
  expect(search.snapshot().stats[1].error).toContain("重试");
  expect(search.snapshot().stats[1].error.includes("credentials")).toBe(false);
  expect(search.snapshot().data.tracks.filter(row => row.id.startsWith("beta:")).at(-1)?.id).toBe("beta:29");
  await search.run(sources, "retry", "beta", undefined, nothing);
  expect(calls).toEqual(["alpha/0", "beta/0", "alpha/30", "beta/30", "beta/30"]);
  expect(search.snapshot().stats.map(row => [row.count, row.error, row.hasMore])).toEqual([
    [30, "", false], [30, "", false],
  ]);
});

test("explicit page metadata handles short pages, filtered offsets and non-advancing cursors", async () => {
  const search = new SourceSearch("专辑", "album");
  const calls: string[] = [];
  const sources: SearchSource[] = ["short", "filtered", "end"].map(key => ({
    key, name: key, catalog: {
      async searchCollections(_, kind, offset) {
        calls.push(key + "/" + offset);
        const size = key === "short" ? 20 : key === "filtered" ? 3 : 30;
        const rows = Array.from({ length: size }, (__, i) =>
          ({ kind, id: offset + i + 1, count: 1, title: "同名专辑", subtitle: "" }));
        if (offset && key === "short") return { rows: [], more: true };
        return { rows, more: key !== "end", nextOffset: key === "filtered" ? 40 : undefined };
      },
    },
  }));
  await search.run(sources, "load", undefined, undefined, nothing);
  expect(search.snapshot().stats.map(row => row.hasMore)).toEqual([true, true, false]);
  expect(search.snapshot().data.lists.slice(0, 3).map(row => row.source)).toEqual(["short", "filtered", "end"]);
  await search.run(sources, "more", undefined, undefined, nothing);
  expect(search.snapshot().data.more).toBe(false);
  expect(calls).toEqual(["short/0", "filtered/0", "end/0", "short/20", "filtered/40"]);
});

test("an entirely filtered page with an explicit advancing cursor waits for a manual next page", async () => {
  const search = new SourceSearch("筛选", "song");
  const offsets: number[] = [];
  const sources: SearchSource[] = [{ key: "alpha", name: "甲", catalog: {
    async searchSongs(_, offset) {
      offsets.push(offset);
      return offset ? [song("alpha:1")] : { rows: [], more: true, nextOffset: 42 };
    },
  } }];
  await search.run(sources, "load", undefined, undefined, nothing);
  await search.run(sources, "load", undefined, undefined, nothing);
  expect(offsets).toEqual([0]);
  expect(search.snapshot().data.more).toBe(true);
  await search.run(sources, "more", "alpha", undefined, nothing);
  expect(offsets).toEqual([0, 42]);
  expect(search.snapshot().data.tracks).toEqual([song("alpha:1")]);
});

test("a stalled source times out independently and cannot publish stale previews or final results", async () => {
  const search = new SourceSearch("无响应", "song");
  let preview: ((rows: Track[]) => void) | undefined, interrupted: AbortSignal | undefined;
  let finish!: (rows: Track[]) => void;
  const sources: SearchSource[] = [
    { key: "slow", name: "慢", catalog: { searchSongs: async (_, __, ___, signal, partial) => {
      if (interrupted) return [song("slow:2")];
      interrupted = signal;
      preview = partial;
      return new Promise<Track[]>(resolve => { finish = resolve; });
    } } },
    { key: "fast", name: "快", catalog: { searchSongs: async () => [song("fast:1")] } },
  ];
  const request = search.run(sources, "load", undefined, 10, nothing);
  await wait();
  expect(search.snapshot().data.tracks).toEqual([song("fast:1")]);
  expect(search.snapshot().stats.map(row => row.loading)).toEqual([true, false]);
  await request;
  expect(search.snapshot().stats[0].error).toContain("超时");
  expect(search.snapshot().error).toBe("");
  expect(interrupted?.aborted).toBe(true);
  await search.run(sources, "retry", "slow", 10, nothing);
  preview?.([song("slow:3")]);
  finish([song("slow:4")]);
  await wait();
  expect(search.snapshot().data.tracks).toEqual([song("slow:2"), song("fast:1")]);
  expect(search.snapshot().loading).toBe(false);
});

test("queued providers never receive cancelled queries and ignoring abort does not delay navigation", async () => {
  const search = new SourceSearch("取消", "song");
  const pending: AbortSignal[] = [];
  const sources: SearchSource[] = ["one", "two", "three", "four"].map(key => ({
    key, name: key, catalog: { searchSongs: async (_, __, ___, signal) => {
      pending.push(signal);
      return new Promise<Track[]>(nothing);
    } },
  }));
  const request = search.run(sources, "load", undefined, undefined, nothing);
  expect(pending.length).toBe(3);
  search.cancel();
  await request;
  expect(pending.length).toBe(3);
  expect(pending.every(signal => signal.aborted)).toBe(true);
  expect(search.snapshot().loading).toBe(false);
});

test("a cancelled empty preview is never reused as a complete page or a pagination cursor", async () => {
  const search = new SourceSearch("录音", "song");
  const calls: number[] = [];
  const sources: SearchSource[] = [{ key: "alpha", name: "甲", catalog: {
    async searchSongs(_, offset, __, ___, preview) {
      calls.push(offset);
      if (calls.length % 2 === 0) return { rows: [song("alpha:" + (offset + 1))], more: !offset, nextOffset: 20 };
      preview?.([]);
      return new Promise<Track[]>(nothing);
    },
  } }];
  const initial = search.run(sources, "load", undefined, undefined, nothing);
  expect(search.snapshot().data.tracks).toEqual([]);
  search.cancel();
  await initial;
  expect(search.snapshot().data.tracks).toEqual([]);
  await search.run(sources, "load", undefined, undefined, nothing);
  const more = search.run(sources, "more", undefined, undefined, nothing);
  expect(search.snapshot().data.tracks).toEqual([song("alpha:1")]);
  search.cancel();
  await more;
  expect(search.snapshot().data.tracks).toEqual([song("alpha:1")]);
  await search.run(sources, "more", undefined, undefined, nothing);
  expect(calls).toEqual([0, 0, 20, 20]);
  expect(search.snapshot().data.tracks).toEqual([song("alpha:1"), song("alpha:21")]);
});

test("suggestions merge in source order, skip failing sources and enforce per-source and overall limits", async () => {
  const sources: SearchSource[] = [
    { key: "a", name: "甲", catalog: { suggest: async () => {
      await wait();
      return ["  ", "A", "A", "二", "三", "丢弃"];
    } } },
    { key: "b", name: "乙", catalog: { suggest: async () => ["ａ", "四", "五", "丢弃"] } },
    { key: "c", name: "丙", catalog: { suggest: async () => { throw Error("private"); } } },
    { key: "d", name: "丁", catalog: { suggest: async () => [" 六 ", "https://example.invalid", "example.invalid/s", "七", "八"] } },
    { key: "e", name: "戊", catalog: { suggest: async () => ["九", "十"] } },
  ];
  let rows: string[] = [];
  await suggestSources(sources, "建议", new AbortController().signal, undefined, values => { rows = values; });
  expect(rows).toEqual(["A", "二", "三", "四", "五", "六", "七", "八"]);
});
