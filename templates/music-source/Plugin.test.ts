import { expect, test } from "nsh/test";
import activate from "./Plugin";
import type { CollectionRef, MusicSource } from "./toneply";

function fixture() {
  let source!: MusicSource;
  let online = true, disposed = 0;
  const stop = activate({
    register(item) { source = item; return () => { disposed++; }; },
    online: key => key === source.key && online,
    settingsOpen: () => false,
    changed() {},
  });
  return { source, catalog: source.catalog, signal: new AbortController().signal,
    stop, disposed: () => disposed, offline: () => { online = false; } };
}

test("注册纯浏览来源，停用后旧实例不能继续返回数据", async () => {
  const { source, catalog, signal, stop, disposed } = fixture();
  expect(source.key).toBe("example");
  expect(source.playback).toBe("catalog");
  expect(source.externalLinks).toBe(false);
  expect(source.account).toBeUndefined();
  expect(source.url).toBeUndefined();
  expect(await catalog.resolveShare("示例文字", signal)).toBeUndefined();
  stop();
  stop();
  expect(disposed()).toBe(1);
  await expect(catalog.charts(signal)).rejects.toThrow();
});

test("榜单和推荐歌单使用稳定编号，返回的记录互不影响", async () => {
  const { catalog, signal } = fixture();
  const [chart] = await catalog.charts(signal);
  expect(chart).toMatchObject({ source: "example", kind: "playlist", count: 3 });
  let details: CollectionRef | undefined;
  const songs = await catalog.songs(chart, signal, value => { details = value; });
  expect(details).toEqual(chart);
  expect(songs).toHaveLength(chart.count);
  songs[0].title = "副本";
  expect((await catalog.song(1, signal)).title).toBe("玻璃星图");
  expect(await catalog.recommendations(1, "全部", signal)).toEqual([chart]);
  await expect(catalog.songs({ ...chart, source: "other" }, signal)).rejects.toThrow();
  await expect(catalog.song(999, signal)).rejects.toThrow();
});

test("按歌曲、歌手、专辑或歌单名称搜索，可翻页", async () => {
  const { catalog, signal } = fixture();
  expect((await catalog.searchSongs(" 天文台 ", 1, 1, signal))[0].id).toBe("example:2");
  expect(await catalog.searchSongs("天文台", 2, 1, signal)).toEqual([]);
  expect(await catalog.searchSongs("玻璃", 0, 10, signal)).toHaveLength(1);
  expect(await catalog.searchSongs("样本一号", 0, 10, signal)).toHaveLength(2);
  expect(await catalog.searchSongs(" ", 0, 10, signal)).toEqual([]);
  const [list] = await catalog.searchCollections("精选", "playlist", 0, 1, signal);
  expect(await catalog.songs(list, signal)).toHaveLength(2);
  expect(await catalog.searchCollections("精选", "artist", 0, 1, signal)).toEqual([]);
});

test("取消或离线时不交付结果", async () => {
  const { catalog, signal, offline } = fixture();
  const request = new AbortController();
  request.abort();
  await expect(catalog.searchSongs("星图", 0, 1, request.signal)).rejects.toMatchObject({ name: "AbortError" });
  offline();
  await expect(catalog.recommendations(2, undefined, signal)).rejects.toThrow();
});
