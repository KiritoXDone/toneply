import { expect, test } from "nsh/test";
import activate from "./Plugin";
import type { CollectionRef, MusicSource, SearchRows } from "./toneply";

function fixture() {
  let source!: MusicSource;
  let online = true, disposed = 0;
  const stop = activate({
    runtime: "sources",
    register(item) { source = item; return () => { disposed++; }; },
    online: key => key === source.key && online,
    settingsOpen: () => false,
    changed() {},
    services() { throw Error("示例无需网络和存储服务"); },
  });
  const { suggest, charts, recommendations, songs, searchSongs, searchCollections, song } = source.catalog ?? {};
  if (!suggest || !charts || !recommendations || !songs || !searchSongs || !searchCollections || !song)
    throw Error("缺少示例目录能力");
  const catalog = { suggest, charts, recommendations, songs, searchSongs, searchCollections, song };
  return { source, catalog, signal: new AbortController().signal,
    stop, disposed: () => disposed, offline: () => { online = false; } };
}

function rows<T>(result: SearchRows<T>) {
  return Array.isArray(result) ? result : result.rows;
}

test("注册纯浏览来源，停用后旧实例不能继续返回数据", async () => {
  const { source, catalog, signal, stop, disposed } = fixture();
  expect(source.key).toBe("example");
  expect(source.runtime).toBe("sources");
  expect(source.resolve).toBeUndefined();
  expect(source.account).toBeUndefined();
  expect(source.url).toBeUndefined();
  expect(source.catalog?.resolveShare).toBeUndefined();
  expect(source.permissions).toBeUndefined();
  stop();
  stop();
  expect(disposed()).toBe(1);
  await expect(catalog.charts(signal)).rejects.toThrow();
});

test("来源首页按实际声明的页面加载，保留独立副本", async () => {
  const { source, catalog, signal } = fixture();
  const home = source.actions?.home;
  if (!home) throw Error("缺少示例首页");
  const page = source.pages?.[0];
  const result = await home({ page: page?.id }, signal);
  expect(result.title).toBe(page?.title);
  expect(result.sections[0].lists?.[0].source).toBe("example");
  const first = result.sections[1].tracks?.[0];
  if (!first) throw Error("缺少示例歌曲");
  first.title = "副本";
  expect((await catalog.song(1, signal)).title).toBe("玻璃星图");
  await expect(home({ page: "unknown" }, signal)).rejects.toThrow();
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
  expect(await catalog.suggest("天文台", signal)).toEqual(["玻璃星图", "给浮标的明信片"]);
  expect(await catalog.searchSongs("天文台", 0, 1, signal)).toMatchObject({ more: true, nextOffset: 1 });
  const last = await catalog.searchSongs(" 天文台 ", 1, 1, signal);
  expect(rows(last)[0].id).toBe("example:2");
  expect(last).toMatchObject({ more: false });
  expect(rows(await catalog.searchSongs("天文台", 2, 1, signal))).toEqual([]);
  expect(rows(await catalog.searchSongs("玻璃", 0, 10, signal))).toHaveLength(1);
  expect(rows(await catalog.searchSongs("样本一号", 0, 10, signal))).toHaveLength(2);
  expect(rows(await catalog.searchSongs(" ", 0, 10, signal))).toEqual([]);
  const [list] = rows(await catalog.searchCollections("精选", "playlist", 0, 1, signal));
  expect(await catalog.songs(list, signal)).toHaveLength(2);
  expect(rows(await catalog.searchCollections("精选", "artist", 0, 1, signal))).toEqual([]);
});

test("取消或离线时不交付结果", async () => {
  const { catalog, signal, offline } = fixture();
  const request = new AbortController();
  request.abort();
  await expect(catalog.searchSongs("星图", 0, 1, request.signal)).rejects.toMatchObject({ name: "AbortError" });
  offline();
  await expect(catalog.recommendations(2, undefined, signal)).rejects.toThrow();
});
