import { expect, test } from "nsh/test";
import { Browse } from "../src/browse";
import type { CollectionRef, Track } from "../src/media";
import type { SearchOptions, SearchSource } from "../src/sourceSearch";
import { list, origin, sampleCatalog, SampleError, track } from "./sampleCatalog";

const tracks = (count: number, start = 1) => Array.from({ length: count }, (_, i) => track(start + i));

// A controllable provider can ignore cancellation and complete in the wrong
// order. Those responses must also be rejected by the browse controller.
function pending<T>() {
  let resolve!: (data: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

// Navigation starts asynchronous loads without returning a promise. Finish the
// current microtask queue, including in-memory Response stream reads.
const turn = () => new Promise<void>(done => setTimeout(done, 0));

function fixture(respond?: (url: URL) => Response) {
  const notices: string[] = [];
  const calls: URL[] = [];
  let enabled = true;
  const catalog = sampleCatalog(async endpoint => {
    const url = new URL(String(endpoint));
    calls.push(url);
    if (!respond) throw new Error("Unexpected catalog call");
    return respond(url);
  });
  const b = new Browse(() => enabled, message => notices.push(message), catalog, undefined, () => "sample");
  const online = (value: boolean) => { enabled = value; b.clearOnline(); };
  return { b, catalog, calls, notices, online };
}

test("browse history retains search text, tabs, data and scroll position across back and forward", async () => {
  const { b, catalog, calls } = fixture();
  const album = list(11, "album");
  let searches = 0;
  catalog.searchCollections = async () => { searches++; return [album]; };
  catalog.songs = async () => [track(1)];
  expect(b.route().page).toBe("home");
  expect(b.canBack()).toBe(false);
  b.go({ page: "library" });
  b.go({ page: "library" });
  b.search("  合集  ", "album");
  expect(searches).toBe(0);
  b.activate(true);
  b.activate(true);
  await turn();
  b.view().y = 220;
  b.open(album);
  await turn();
  expect(b.searchText()).toBe("");
  expect(b.data().tracks).toEqual([track(1)]);
  b.view().y = 48;
  b.back();
  expect(b.route()).toEqual({ page: "search", query: "合集", tab: "album" });
  expect(b.data().lists).toEqual([album]);
  expect(b.searchText()).toBe("合集");
  expect(b.view().y).toBe(220);
  expect(b.canForward()).toBe(true);
  b.forward();
  expect(b.route().list).toEqual(album);
  expect(b.view().y).toBe(48);
  expect(searches).toBe(1);
  b.back();
  b.go({ page: "likes" });
  expect(b.canForward()).toBe(false);
  b.forward();
  expect(b.route().page).toBe("likes");
  b.activate(false);
  b.back(); b.back(); b.back();
  expect(b.route().page).toBe("home");
  expect(b.canBack()).toBe(false);
  expect(calls).toEqual([]);
});

test("browse home retries a cancelled genre change instead of reusing another genre's freshness", async () => {
  const { b, catalog } = fixture();
  const old = pending<CollectionRef[]>();
  const genres: string[] = [];
  let interrupted: AbortSignal | undefined;
  catalog.charts = async () => [];
  catalog.recommendations = async (_, genre, signal) => {
    genres.push(genre!);
    if (genres.length === 2) { interrupted = signal; return old.promise; }
    return [list(genre === "全部" ? 1 : 2)];
  };
  b.activate(true);
  await turn();
  expect(b.picks()).toEqual([list(1)]);
  b.selectedGenre.set("爵士");
  const refresh = b.home(true);
  b.go({ page: "library" });
  expect(interrupted?.aborted).toBe(true);
  b.back();
  await turn();
  old.resolve([list(99)]);
  await refresh;
  expect(genres).toEqual(["全部", "爵士", "爵士"]);
  expect(b.picks()).toEqual([list(2)]);
  expect(b.homeBusy()).toBe(false);
});

test("browse home drops stale highlights when a refresh returns no charts", async () => {
  const { b, catalog } = fixture();
  catalog.charts = async () => [list(1)];
  catalog.songs = async () => [track(9)];
  catalog.recommendations = async () => [];
  b.activate(true);
  await turn();
  expect(b.highlights()).toEqual([track(9)]);
  catalog.charts = async () => [];
  await b.home(true);
  expect(b.charts()).toEqual([]);
  expect(b.highlights()).toEqual([]);
});

test("browse refetches an evicted history entry but restores its scroll position", async () => {
  const { b, catalog } = fixture();
  const seen: string[] = [];
  catalog.searchSongs = async query => { seen.push(query); return [track(Number(query))]; };
  b.go({ page: "library" });
  b.activate(true);
  for (const query of ["1", "2", "3", "4"]) {
    b.search(query);
    await turn();
    b.view().y = Number(query) * 80;
  }
  b.back(); b.back();
  expect(seen).toEqual(["1", "2", "3", "4"]);
  expect(b.data().tracks).toEqual([track(2)]);
  b.back();
  expect(b.view().y).toBe(80);
  await turn();
  expect(seen).toEqual(["1", "2", "3", "4", "1"]);
  expect(b.data().tracks).toEqual([track(1)]);
  b.activate(false);
  b.release();
  b.forward();
  expect(b.view().y).toBe(160);
  b.activate(true);
  await turn();
  expect(seen.at(-1)).toBe("2");
  expect(b.data().tracks).toEqual([track(2)]);
});

test("browse caps history and never submits an empty search", () => {
  const { b, calls, notices } = fixture();
  for (let n = 1; n <= 60; n++) b.go({ page: "playlist", playlistID: String(n) });
  b.search("   \n ");
  expect(b.route().playlistID).toBe("60");
  for (let i = 0; i < 60; i++) b.back();
  expect(b.route().playlistID).toBe("10");
  expect(b.canBack()).toBe(false);
  expect(calls).toEqual([]);
  expect(notices).toEqual([]);
});

test("browse keeps a new search busy when the old one sends a late preview and failure", async () => {
  const { b, catalog } = fixture();
  const old = pending<Track[]>(), next = pending<Track[]>();
  let preview: ((rows: Track[]) => void) | undefined;
  let stale: AbortSignal | undefined;
  catalog.searchSongs = async (q, offset, limit, signal, onRows) => {
    if (q === "旧") { preview = onRows; stale = signal; return old.promise; }
    return next.promise;
  };
  b.search("旧");
  b.activate(true);
  b.search("新");
  expect(stale?.aborted).toBe(true);
  preview?.([track(1)]);
  old.reject(new SampleError("已取消的错误"));
  await turn();
  expect(b.data().tracks).toEqual([]);
  expect(b.error()).toBe("");
  expect(b.loading()).toBe(true);
  next.resolve([track(2)]);
  await turn();
  expect(b.route().query).toBe("新");
  expect(b.data().tracks).toEqual([track(2)]);
  expect(b.loading()).toBe(false);
});

test("browse resumes an interrupted collection when shown and ignores its late first response", async () => {
  const { b, catalog } = fixture();
  const old = pending<Track[]>();
  const signals: AbortSignal[] = [];
  catalog.songs = async (_, signal) => {
    signals.push(signal!);
    return signals.length === 1 ? old.promise : [track(2)];
  };
  b.open(list(1));
  b.activate(true);
  expect(b.loading()).toBe(true);
  b.activate(false);
  expect(signals[0].aborted).toBe(true);
  expect(b.loading()).toBe(false);
  b.load(true);
  expect(signals.length).toBe(1);
  b.activate(true);
  await turn();
  old.resolve([track(1)]);
  await turn();
  expect(signals.length).toBe(2);
  expect(b.data().tracks).toEqual([track(2)]);
  expect(b.error()).toBe("");
});

test("browse appends a preview page once and then replaces its covers without duplicates", async () => {
  const { b, catalog } = fixture();
  const requests: number[][] = [];
  const covers = pending<Track[]>();
  catalog.searchSongs = async (_, offset, limit, __, preview) => {
    requests.push([offset!, limit!]);
    if (!offset) return tracks(30);
    preview?.(tracks(2, 31));
    return covers.promise;
  };
  b.search("测试");
  b.activate(true);
  await turn();
  expect(b.data().more).toBe(true);
  const loading = b.results(true);
  expect(b.loading()).toBe(true);
  expect(b.data().tracks).toEqual(tracks(32));
  const enriched = tracks(2, 31).map(t => ({ ...t, artwork: origin + "/cover/1.jpg" }));
  covers.resolve(enriched);
  await loading;
  expect(requests).toEqual([[0, 30], [30, 30]]);
  expect(b.data()).toEqual({ tracks: tracks(30).concat(enriched), lists: [], more: false, offset: 32 });
  b.go({ page: "likes" });
  b.back();
  expect(b.data().tracks).toEqual(tracks(30).concat(enriched));
  expect(requests.length).toBe(2);
});

test("browse retries failed collection pagination from the same offset and discards old tab data", async () => {
  const { b, catalog } = fixture();
  const requests: string[] = [];
  catalog.searchCollections = async (_, kind, offset, limit) => {
    requests.push([kind, offset, limit].join("/"));
    if (requests.length === 2) throw new SampleError("请稍后重试。");
    const count = requests.length === 1 ? 30 : 1;
    return Array.from({ length: count }, (__, i) => list(offset! + i + 1, kind));
  };
  b.search("测试", "album");
  b.activate(true);
  await turn();
  const first = b.data();
  expect(first.lists.length).toBe(30);
  expect(first.more).toBe(true);
  await b.results(true);
  expect(b.error()).toBe("请稍后重试。");
  expect(b.loading()).toBe(false);
  expect(b.data()).toEqual(first);
  await b.results(true);
  expect(b.error()).toBe("");
  expect(b.data().lists.at(-1)).toEqual(list(31, "album"));
  expect(b.data().offset).toBe(31);
  expect(b.data().more).toBe(false);
  b.search("测试", "artist");
  expect(b.data().lists).toEqual([]);
  await turn();
  expect(b.data().lists).toEqual([list(1, "artist")]);
  expect(requests).toEqual(["album/0/30", "album/30/30", "album/30/30", "artist/0/30"]);
});

test("browse ignores a previous tab's append after a different page finished", async () => {
  const { b, catalog } = fixture();
  const old = pending<CollectionRef[]>();
  let oldSignal: AbortSignal | undefined;
  catalog.searchCollections = async (_, kind, offset, limit, signal) => {
    if (!offset) return Array.from({ length: limit! }, (__, i) => list(i + 1, kind));
    oldSignal = signal;
    return old.promise;
  };
  catalog.recommendations = async (limit, genre) => [{ ...list(limit!), title: genre! }];
  b.search("过期页", "artist");
  b.activate(true);
  await turn();
  const loadPage = b.results(true);
  b.go({ page: "featured", category: "民谣" });
  await turn();
  old.resolve([list(31, "artist")]);
  await loadPage;
  expect(oldSignal?.aborted).toBe(true);
  expect(b.data().lists).toEqual([{ ...list(60), title: "民谣" }]);
  expect(b.loading()).toBe(false);
  b.back();
  expect(b.data().offset).toBe(30);
  expect(b.data().lists.length).toBe(30);
});

test("browse restores visible second-page rows if navigation interrupts cover loading", async () => {
  const { b, catalog } = fixture();
  const late = pending<Track[]>();
  catalog.searchSongs = async (_, offset, limit, signal, preview) => {
    if (!offset) return tracks(30);
    preview?.(tracks(2, 31));
    return late.promise;
  };
  b.search("搜索");
  b.activate(true);
  await turn();
  const nextPage = b.results(true);
  expect(b.data().offset).toBe(32);
  b.view().y = 1350;
  b.go({ page: "library" });
  b.back();
  late.resolve([track(88)]);
  await nextPage;
  expect(b.view().y).toBe(1350);
  expect(b.data().offset).toBe(32);
  expect(b.data().tracks.at(-1)).toEqual(track(32));
});

test("browse home preserves successful branches, retries failures and caches only the successful refresh", async () => {
  const { b, catalog } = fixture();
  const chart = list(3, "playlist", "推荐榜");
  const requested: number[] = [];
  let attempts = 0;
  catalog.charts = async () => [list(2), chart];
  catalog.highlight = rows => rows.find(item => item.id === chart.id);
  catalog.songs = async source => { requested.push(source.id); return tracks(17); };
  catalog.recommendations = async () => {
    if (++attempts === 1) throw new SampleError("请稍后重试。");
    return [list(4)];
  };
  b.activate(true);
  expect(b.homeBusy()).toBe(true);
  b.load();
  await turn();
  expect(attempts).toBe(1);
  expect(b.homeError()).toBe("请稍后重试。");
  expect(b.homeBusy()).toBe(false);
  expect(b.charts()).toEqual([list(2), chart]);
  expect(b.highlights()).toEqual(tracks(9));
  b.load();
  expect(b.homeError()).toBe("");
  await turn();
  expect(b.picks()).toEqual([list(4)]);
  expect(b.homeBusy()).toBe(false);
  b.go({ page: "library" });
  b.back();
  await turn();
  expect(attempts).toBe(2);
  expect(requested).toEqual([3, 3]);
});

test("browse chart refresh preserves visible rows after throttling and replaces them on retry", async () => {
  let attempt = 0;
  const { b, calls } = fixture(() => ++attempt === 2 ? new Response(null, { status: 429 }) :
    Response.json([list(attempt)]));
  b.go({ page: "charts" });
  b.activate(true);
  await turn();
  expect(b.data().lists[0]?.id).toBe(1);
  b.load(true);
  await turn();
  expect(b.error()).toContain("繁忙");
  expect(b.data().lists[0]?.id).toBe(1);
  expect(b.loading()).toBe(false);
  b.load(true);
  await turn();
  expect(b.error()).toBe("");
  expect(b.data().lists.map(item => item.id)).toEqual([3]);
  expect(calls.map(url => url.pathname)).toEqual(Array(3).fill("/charts"));
});

test("browse ignores obsolete home highlights even if a different chart has already loaded", async () => {
  const { b, catalog } = fixture();
  const obsolete = pending<Track[]>();
  let revision = 0;
  catalog.charts = async () => [list(++revision)];
  catalog.songs = async chart => chart.id === 1 ? obsolete.promise : [track(2)];
  catalog.recommendations = async () => [list(10 + revision)];
  b.activate(true);
  await turn();
  expect(b.homeBusy()).toBe(true);
  await b.home(true);
  expect(b.homeBusy()).toBe(false);
  obsolete.resolve([track(1)]);
  await turn();
  expect(b.charts()).toEqual([list(2)]);
  expect(b.highlights()).toEqual([track(2)]);
  expect(b.homeError()).toBe("");
});

test("browse offline mode cancels pending work, purges history data and blocks remote actions", async () => {
  const { b, catalog, online, calls, notices } = fixture();
  const pendingSearch = pending<Track[]>();
  let signal: AbortSignal | undefined;
  let details = 0, used = 0;
  catalog.charts = async () => [list(1)];
  catalog.recommendations = async () => [list(2)];
  catalog.songs = async () => [track(++details)];
  catalog.searchSongs = async (_, offset, limit, s) => {
    signal = s;
    if (++used === 1) return pendingSearch.promise;
    return [track(7)];
  };
  b.activate(true);
  await turn();
  b.open(list(3));
  await turn();
  expect(b.data().tracks).toEqual([track(2)]);
  b.search("搜索");
  online(false);
  expect(signal?.aborted).toBe(true);
  expect(b.loading()).toBe(false);
  expect(b.charts()).toEqual([]);
  expect(b.picks()).toEqual([]);
  expect(b.highlights()).toEqual([]);
  expect(b.error()).toContain("离线");
  b.search(origin + "/short/offline");
  expect(b.route().query).toBe(origin + "/short/offline");
  expect(b.error()).toContain("离线");
  expect(calls).toEqual([]);
  await b.instantPlay(list(8), () => { throw new Error("offline callback"); });
  expect(notices.length).toBe(1);
  expect(details).toBe(2);
  b.back();
  expect(b.data().tracks).toEqual([]);
  expect(b.error()).toContain("离线");
  expect(b.route().query).toBe("搜索");
  online(true);
  await turn();
  pendingSearch.resolve([track(88)]);
  await turn();
  expect(b.data().tracks).toEqual([track(7)]);
  expect(b.error()).toBe("");
  expect(calls).toEqual([]);
});

test("browse resolves a shared song once and rejects foreign links without submitting them as queries", async () => {
  const { b, calls } = fixture(() => Response.json(track(42, "示例单曲")));
  b.go({ page: "library" });
  b.activate(true);
  b.search("分享 " + origin + "/song/42?note=12345");
  await turn();
  expect(b.data().tracks[0]?.id).toBe("sample:42");
  expect(b.data().more).toBe(false);
  expect(calls.map(url => url.href)).toEqual([origin + "/song/42"]);
  b.search("https://foreign.invalid/song/42");
  await turn();
  expect(b.error()).toContain("分享链接");
  expect(b.data().tracks).toEqual([]);
  expect(b.loading()).toBe(false);
  expect(calls.length).toBe(1);
  b.back();
  expect(b.data().tracks[0]?.title).toBe("示例单曲");
  expect(b.error()).toBe("");
});

test("browse short links replace the intermediate search route and match collections by kind and ID", async () => {
  const { b, calls } = fixture(url => {
    if (url.pathname === "/short/picks") return Response.json({ kind: "playlist", id: 15 });
    return Response.json({ tracks: url.pathname === "/playlist/15" ? [track(87)] : [] });
  });
  b.go({ page: "library" });
  b.activate(true);
  b.charts.set([list(15)]);
  b.search(origin + "/short/picks");
  await turn();
  expect(b.route()).toEqual({ page: "collection", list: list(15) });
  expect(b.data().tracks[0]?.id).toBe("sample:87");
  expect(b.loading()).toBe(false);
  expect(calls.map(url => url.pathname)).toEqual(["/short/picks", "/playlist/15"]);
  b.back();
  expect(b.route().page).toBe("library");
  b.forward();
  expect(b.route().page).toBe("collection");
  expect(calls.length).toBe(2);
  b.search(origin + "/album/15");
  await turn();
  expect(b.route().list?.kind).toBe("album");
  expect(b.route().list?.id).toBe(15);
  expect(calls[2].pathname).toBe("/album/15");
});

test("browse ignores a late share resolution after navigating away", async () => {
  const { b, catalog, calls } = fixture();
  const share = pending<{ kind: "album"; id: number }>();
  catalog.resolveShare = async () => share.promise;
  b.search(origin + "/short/demo");
  b.activate(true);
  b.go({ page: "saved" });
  share.resolve({ kind: "album", id: 42 });
  await turn();
  expect(b.route()).toEqual({ page: "saved" });
  expect(b.loading()).toBe(false);
  expect(calls).toEqual([]);
});

test("a pasted playlist restores its real card and scroll position with one metadata request", async () => {
  const details = { ...list(77), title: "小小唱片店", subtitle: "澄", count: 101, artwork: origin + "/cover.jpg" };
  const { b, calls } = fixture(() => Response.json({ collection: details, tracks: [track(700, "校准")] }));
  b.go({ page: "library" });
  b.activate(true);
  b.search(origin + "/playlist/77");
  await turn();
  expect(b.route().list).toEqual(details);
  expect(b.data().tracks[0].id).toBe("sample:700");
  b.view().y = 84;
  b.back();
  b.forward();
  expect(b.route().list).toEqual(details);
  expect(b.view().y).toBe(84);
  expect(calls.length).toBe(1);
});

test("delayed collection metadata cannot rename the next page", async () => {
  const { b, catalog } = fixture();
  const previous = pending<Track[]>();
  catalog.songs = async (source, _, accept) => {
    if (source.id === 1) {
      const rows = await previous.promise;
      accept?.({ ...source, title: "已过期的标题" });
      return rows;
    }
    return [track(2)];
  };
  b.open(list(1));
  b.activate(true);
  b.open(list(2));
  previous.resolve([track(1)]);
  await turn();
  expect(b.route().list).toEqual(list(2));
  expect(b.data().tracks).toEqual([track(2)]);
});

test("browse retries a failed detail without exposing internal provider errors", async () => {
  const { b, catalog } = fixture();
  let attempts = 0;
  catalog.songs = async () => {
    if (++attempts === 1) throw new Error("private provider details");
    return [track(1)];
  };
  b.open(list(1));
  b.activate(true);
  await turn();
  expect(b.loading()).toBe(false);
  expect(b.error()).toContain("重试");
  expect(b.error().includes("private")).toBe(false);
  b.load(true);
  expect(b.error()).toBe("");
  expect(b.loading()).toBe(true);
  await turn();
  expect(b.data().tracks).toEqual([track(1)]);
  expect(b.loading()).toBe(false);
});

test("browse instant play accepts only the last choice, clears progress and recovers after empty results", async () => {
  const { b, catalog, notices } = fixture();
  const old = pending<Track[]>(), current = pending<Track[]>();
  const played: Track[][] = [];
  const play = (items: Track[]) => { played.push(items); };
  catalog.songs = async source => {
    if (source.id === 1) return old.promise;
    if (source.id === 2) return current.promise;
    if (source.id === 3) return [];
    throw new SampleError("暂时无法公开查看。");
  };
  b.go({ page: "library" });
  b.activate(true);
  const a = b.instantPlay(list(1), play);
  const next = b.instantPlay(list(2, "album"), play);
  old.resolve([track(1)]);
  await a;
  expect(played).toEqual([]);
  expect(b.audition()).toBe("sample:album:2");
  current.resolve([track(2)]);
  await next;
  expect(b.audition()).toBe("");
  await b.instantPlay(list(3), play);
  await b.instantPlay(list(4), play);
  expect(played).toEqual([[track(2)]]);
  expect(notices[0]).toContain("没有");
  expect(notices[1]).toBe("暂时无法公开查看。");
  expect(b.audition()).toBe("");
});

test("browse leaving a page cancels instant play without showing a late error", async () => {
  const { b, catalog, notices } = fixture();
  const old = pending<Track[]>();
  let request: AbortSignal | undefined;
  catalog.songs = async (_, signal) => { request = signal; return old.promise; };
  b.go({ page: "library" });
  b.activate(true);
  const audition = b.instantPlay(list(1), () => { throw new Error("stale instant play"); });
  b.go({ page: "settings" });
  expect(request?.aborted).toBe(true);
  expect(b.audition()).toBe("");
  old.reject(new SampleError("服务暂时繁忙。"));
  await audition;
  expect(notices).toEqual([]);
});

test("changing application access refreshes song search and cancels late results from the previous provider", async () => {
  let connected = false;
  const catalog = sampleCatalog(async () => { throw new Error("unexpected transport"); });
  let publicSearch = 0, request: AbortSignal | undefined;
  const more = pending<Track[]>();
  const calls: [string, number, number][] = [];
  catalog.searchSongs = async () => { publicSearch++; return [track(42)]; };
  const b = new Browse(() => true, () => {}, catalog, {
    connected: () => connected,
    search: async (keyword, offset, size, signal) => {
      request = signal;
      calls.push([keyword, offset, size]);
      if (offset) return more.promise;
      return tracks(30).map((row, i) => ({ ...row, id: "sample-open:key" + i }));
    },
  });
  b.search("独奏");
  b.activate(true);
  await turn();
  expect(b.data().tracks).toEqual([track(42)]);
  connected = true;
  b.clearOnline();
  await turn();
  expect(b.data().tracks[0].id).toBe("sample-open:key0");
  expect(b.data().more).toBe(true);
  const loading = b.results(true);
  expect(calls).toEqual([["独奏", 0, 30], ["独奏", 30, 30]]);
  connected = false;
  b.clearOnline();
  expect(request?.aborted).toBe(true);
  more.resolve([track(77)]);
  await loading;
  await turn();
  expect(b.data().tracks).toEqual([track(42)]);
  expect(publicSearch).toBe(2);
  expect(b.error()).toBe("");
});

function aggregate(items: SearchSource[], options: Partial<SearchOptions> = {}) {
  const discovery = sampleCatalog(async () => { throw new Error("Unexpected discovery request"); });
  const state = { enabled: true, items, active: "alpha" };
  const b = new Browse(() => state.enabled, () => {}, discovery, undefined, () => state.active,
    { sources: () => state.items, debounceMs: 0, ...options });
  b.go({ page: "library" });
  b.activate(true);
  return { b, state, discovery };
}

const song = (key: string, id = 7): Track => ({ ...track(id, "春日"), id: key + ":" + id });

test("discovery skips unsupported branches even when there are no search sources", async () => {
  let capability: SearchSource["catalog"];
  const { b, discovery } = aggregate([], { discovery: () => capability });
  const calls: string[] = [];
  discovery.charts = async () => { calls.push("charts"); return [list(1)]; };
  discovery.recommendations = async () => { calls.push("picks"); return [list(2)]; };
  discovery.songs = async () => { calls.push("songs"); return [track(1)]; };
  b.go({ page: "home" });
  await turn();
  expect(calls).toEqual([]);
  expect(b.homeBusy()).toBe(false);
  capability = { charts: discovery.charts };
  b.switchSource();
  await turn();
  expect(calls).toEqual(["charts"]);
  expect(b.charts()).toEqual([list(1)]);
  expect(b.homeError()).toBe("");
  capability = { recommendations: discovery.recommendations };
  b.switchSource();
  await turn();
  expect(calls).toEqual(["charts", "picks"]);
  expect(b.charts()).toEqual([]);
  expect(b.picks()).toEqual([list(2)]);
});

test("aggregate search caches source filters, resumes individual cursors and survives discovery changes", async () => {
  const calls: string[] = [];
  const sources: SearchSource[] = ["alpha", "beta"].map(key => ({
    key, name: key, catalog: { searchSongs: async (query, offset) => {
      calls.push(key + "/" + offset);
      return { rows: [song(key, offset + 7)], more: offset === 0 };
    } },
  }));
  const { b, state } = aggregate(sources);
  b.search("春日");
  await turn();
  expect(b.searchTabs()).toEqual(["song"]);
  expect(b.searchSources().map(item => item.key)).toEqual(["alpha", "beta"]);
  expect(b.data().tracks).toEqual([song("alpha"), song("beta")]);
  b.selectSearchSource("beta");
  expect(b.searchSource()).toBe("beta");
  expect(b.data().tracks).toEqual([song("beta")]);
  await b.moreFrom("beta");
  b.view().y = 125;
  state.active = "beta";
  b.switchSource();
  expect(b.view().y).toBe(125);
  expect(b.searchText()).toBe("春日");
  b.back();
  expect(b.searchSource()).toBe(undefined);
  expect(b.data().tracks).toEqual([song("alpha"), song("beta"), song("beta", 8)]);
  await b.results(true);
  expect(calls).toEqual(["alpha/0", "beta/0", "beta/1", "alpha/1"]);
  b.forward();
  expect(b.searchSource()).toBe("beta");
  expect(b.view().y).toBe(125);
  expect(b.data().tracks).toEqual([song("beta"), song("beta", 8)]);
});

test("narrowing the filter reuses a pending query and cancels only the sources it hides", async () => {
  const response = pending<Track[]>();
  const pendingKeys: string[] = [], cancelled: string[] = [];
  const sources: SearchSource[] = ["alpha", "beta"].map(key => ({
    key, name: key, catalog: {
      async searchSongs(_, __, ___, signal) {
        pendingKeys.push(key);
        signal.addEventListener("abort", () => cancelled.push(key));
        return response.promise;
      },
    },
  }));
  const { b } = aggregate(sources);
  b.search("春日");
  b.selectSearchSource("beta");
  expect(b.loading()).toBe(true);
  expect(pendingKeys).toEqual(["alpha", "beta"]);
  expect(cancelled).toEqual(["alpha"]);
  response.resolve([song("beta")]);
  await turn();
  expect(b.data().tracks).toEqual([song("beta")]);
  expect(b.loading()).toBe(false);
});

test("an explicitly selected collection-only source starts with an implemented search type", async () => {
  const { b } = aggregate([
    { key: "alpha", name: "甲", catalog: { searchSongs: async () => [song("alpha")] } },
    { key: "beta", name: "乙", catalog: {
      searchCollections: async (_, kind) => [{ ...list(7, kind), source: "beta" }],
    } },
  ]);
  b.search("专辑", undefined, "beta");
  await turn();
  expect(b.route().tab).toBe("album");
  expect(b.searchTabs()).toEqual(["album", "artist", "playlist"]);
  expect(b.data().lists[0]?.source).toBe("beta");
});

test("an empty authorization list never falls back to discovery, even after leaving and returning", async () => {
  let calls = 0;
  const { b, state, discovery } = aggregate([]);
  discovery.searchSongs = async () => { calls++; return []; };
  b.search("不公开");
  await turn();
  expect(b.error()).toContain("来源");
  expect(b.searchSources()).toEqual([]);
  state.items = [{ key: "alpha", name: "甲", catalog: { searchSongs: async () => [song("alpha")] } }];
  b.sourcesChanged("alpha");
  await turn();
  expect(b.data().tracks).toEqual([song("alpha")]);
  b.go({ page: "likes" });
  state.items = [];
  b.sourcesChanged("alpha");
  b.back();
  expect(b.data().tracks).toEqual([]);
  expect(b.searchStats()).toEqual([]);
  expect(calls).toBe(0);
});

test("revocation drops one pending source, while a new grant only refreshes that source", async () => {
  let signal: AbortSignal | undefined, connected = false, betaCalls = 0;
  const late = pending<Track[]>();
  const alpha = { key: "alpha", name: "甲", account: {
    connected: () => connected, search: async () => [song("alpha", 8)],
  }, catalog: { searchSongs: async (_: string, __: number, ___: number, s: AbortSignal) => {
    signal = s;
    return late.promise;
  } } };
  const beta = { key: "beta", name: "乙", catalog: { searchSongs: async () => {
    betaCalls++;
    return [song("beta")];
  } } };
  const { b, state } = aggregate([alpha, beta]);
  b.search("春日");
  await turn();
  expect(b.loading()).toBe(true);
  state.items = [beta];
  b.sourcesChanged("alpha");
  expect(signal?.aborted).toBe(true);
  expect(b.data().tracks).toEqual([song("beta")]);
  expect(b.loading()).toBe(false);
  state.items = [alpha, beta];
  connected = true;
  b.sourcesChanged("alpha");
  late.resolve([song("alpha")]);
  await turn();
  expect(b.data().tracks).toEqual([song("alpha", 8), song("beta")]);
  expect(betaCalls).toBe(1);
});

test("suggestions debounce, honor the filter, cancel on navigation and never send links or local text", async () => {
  const calls: string[] = [], old = pending<string[]>();
  let signal: AbortSignal | undefined;
  const sources: SearchSource[] = ["alpha", "beta"].map(key => ({
    key, name: key, catalog: { suggest: async (q, request) => {
      calls.push(key + "/" + q);
      if (q === "慢") { signal = request; return old.promise; }
      return [q + "日"];
    } },
  }));
  const { b, state } = aggregate(sources);
  b.selectSearchSource("alpha");
  b.suggest("旧"); b.suggest("春");
  await turn();
  expect(b.suggestions()).toEqual(["春日"]);
  b.suggest("慢");
  await turn();
  expect(b.suggesting()).toBe(true);
  b.go({ page: "local" });
  expect(signal?.aborted).toBe(true);
  old.resolve(["过期"]);
  b.suggest("私有");
  await turn();
  b.go({ page: "library" });
  b.suggest(" https://other.invalid/sensitive ");
  await turn();
  state.enabled = false;
  b.clearOnline();
  b.suggest("离线");
  await turn();
  expect(b.suggestions()).toEqual([]);
  expect(b.suggesting()).toBe(false);
  expect(calls).toEqual(["alpha/春", "alpha/慢"]);
});

test("a share uses only its original source, including collection cache lookups, and never becomes a keyword", async () => {
  const calls: string[] = [];
  const items: SearchSource[] = ["alpha", "beta"].map(key => ({
    key, name: key, catalog: {
      searchSongs: async () => { calls.push(key + "/search"); return []; },
      resolveShare: async text => {
        calls.push(key + "/share");
        return { kind: text.endsWith("song") ? "song" : "album", id: 7 };
      },
      song: async id => song(key, id),
    },
  }));
  const { b, discovery } = aggregate(items, {
    shareSource: text => text.startsWith("https://beta.invalid/") ? "beta" : undefined,
  });
  discovery.songs = async row => { calls.push(row.source + "/album"); return []; };
  b.picks.set([{ ...list(7, "album"), source: "alpha" }]);
  b.selectSearchSource("alpha");
  b.search("https://beta.invalid/song");
  await turn();
  expect(b.data().tracks).toEqual([song("beta")]);
  b.search("https://beta.invalid/album");
  await turn();
  expect(b.route().list?.source).toBe("beta");
  expect(b.route().list?.title).toBe("");
  for (const value of ["https://else.invalid/track", "ftp://else.invalid/path", "www.else.invalid"]) {
    b.search(value);
    await turn();
    expect(b.error()).toContain("分享链接");
  }
  expect(calls).toEqual(["beta/share", "beta/share", "beta/album"]);
});

test("a cached share never migrates to a different plugin claiming the same host", async () => {
  const calls: string[] = [];
  let owner = "alpha";
  const sources: SearchSource[] = ["alpha", "beta"].map(key => ({
    key, name: key, catalog: {
      resolveShare: async () => { calls.push(key); return { kind: "song", id: 7 }; },
      song: async id => song(key, id),
    },
  }));
  const { b, state } = aggregate(sources, { shareSource: () => owner });
  b.search("https://share.invalid/song/7");
  await turn();
  b.sourcesChanged("beta");
  await turn();
  expect(b.data().tracks).toEqual([song("alpha")]);
  owner = "beta";
  state.items = sources.slice(1);
  b.sourcesChanged("alpha");
  await turn();
  expect(b.error()).toContain("分享链接");
  expect(b.data().tracks).toEqual([]);
  expect(calls).toEqual(["alpha"]);
});

test("an unrelated grant never restarts a pending share resolution", async () => {
  let calls = 0;
  const waiting = pending<Track>();
  const { b } = aggregate([{ key: "alpha", name: "甲", catalog: {
    resolveShare: async () => { calls++; return { kind: "song", id: 7 }; },
    song: async () => waiting.promise,
  } }], { shareSource: () => "alpha" });
  b.search("https://share.invalid/song/7");
  await turn();
  b.sourcesChanged("beta");
  expect(calls).toBe(1);
  expect(b.loading()).toBe(true);
  waiting.resolve(song("alpha"));
  await turn();
  expect(b.data().tracks).toEqual([song("alpha")]);
});
