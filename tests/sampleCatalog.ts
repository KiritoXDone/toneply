import type { CollectionKind, CollectionRef, Track } from "../src/media";
import type { Catalog, Link } from "../src/source";

export const origin = "https://sample.invalid";
// NSH checks capabilities before dispatching a mocked fetch. UI tests with
// an explicit network map use a reserved test path on an already permitted
// host. The shipping manifest never needs a test-only network exception.
export const fixtureBase = "https://api.github.com/repos/Kindness-Net/toneply-plugins/contents/sources/__test__";
export const track = (id: number, title = "测试曲 " + id): Track => ({
  id: "sample:" + id, title, artist: "测试歌手", album: "", duration: 123,
});
export const list = (id: number, kind: CollectionKind = "playlist", title = "合集 " + id): CollectionRef => ({
  id, kind, title, source: "sample", count: 20, subtitle: "测试",
});

export class SampleError extends Error {}

// NSH stubs return host objects directly. Individual tests control the timing,
// errors and contents without depending on a music service's wire format.
export function sampleCatalog(request: typeof fetch = fetch, base = origin): Catalog {
  async function read<T>(path: string, signal: AbortSignal): Promise<T> {
    const response = await request(base + path, { signal });
    if (response.status === 403) throw new SampleError("暂时无法公开查看。");
    if (!response.ok) throw new SampleError("示例曲库繁忙，请稍后重试。");
    return response.json();
  }
  return {
    describe: error => error instanceof SampleError ? error.message : undefined,
    charts: signal => read("/charts", signal),
    recommendations: (_, __, signal) => read("/picks", signal),
    songs: async (item, signal, details) => {
      const page = await read<{ collection?: CollectionRef; tracks: Track[] }>("/" + item.kind + "/" + item.id, signal);
      if (page.collection) details?.(page.collection);
      return page.tracks;
    },
    searchSongs: (q, offset, _, signal) => read("/search/song/" + offset + "?q=" + encodeURIComponent(q), signal),
    searchCollections: (q, kind, offset, _, signal) =>
      read("/search/" + kind + "/" + offset + "?q=" + encodeURIComponent(q), signal),
    song: (id, signal) => read("/song/" + id, signal),
    resolveShare: async (value, signal) => {
      const text = value.match(/https:\/\/\S+/)?.[0];
      if (!text) return;
      const url = new URL(text);
      if (!url.href.startsWith(base + "/")) return;
      const path = url.pathname.slice(new URL(base + "/").pathname.length - 1);
      if (/^\/short\/[a-z0-9]+$/.test(path)) return read<Link>(path, signal);
      const match = /^\/(playlist|album|artist|song)\/(\d+)$/.exec(path);
      if (match) return { kind: match[1] as Link["kind"], id: Number(match[2]) };
    },
  };
}
