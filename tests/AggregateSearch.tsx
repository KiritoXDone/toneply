import { mount, Storage } from "nsh";
import { Shell } from "../src/Desktop";
import type { Track } from "../src/media";
import type { MusicSource } from "../src/source";
import { Toneply } from "../src/store";
import { installed } from "./runtime";

// Synthetic sources deliberately share titles and numeric IDs. Only beta
// implements collection search and a link to the official site.
function source(key: string, name: string) {
  const song = (id: number): Track => ({
    id: key + ":" + id, title: "同名录音", artist: "示例歌手", album: "专辑 " + id, duration: 123,
  });
  let fail = true;
  const item: MusicSource = {
    runtime: "sources", key, name,
    catalog: {
      async suggest(keyword) {
        await Storage.setItem("suggest-" + key, keyword);
        return [keyword + "风", keyword + name, keyword + "雨", "第四条"];
      },
      async searchSongs(keyword, offset) {
        await Storage.setItem("query-" + key, keyword + "/" + offset);
        if (key === "beta" && fail && keyword === "重试") {
          fail = false;
          throw Error("private failure");
        }
        if (keyword === "空页" && !offset) return { rows: [], more: true, nextOffset: 42 };
        if (offset) return [song(7), song(8)];
        return { rows: [song(7)], more: key === "alpha", nextOffset: 20 };
      },
    },
  };
  if (key === "beta") {
    item.catalog!.searchCollections = async (_, kind) => [{ id: 7, kind, title: "林间", subtitle: "山谷", count: 1 }];
    item.catalog!.songs = async () => [song(7)];
    item.url = (kind, id) => "https://beta.invalid/" + kind + "/" + id;
  } else if (key === "alpha") {
    Object.assign(item, {
      pages: ["早晨", "午间", "晚安", "深夜"].map((title, index) => ({ id: "page" + index, title })),
      actions: { home: async () => ({ title: "栏目", sections: [] }) },
    });
  }
  return installed(key, api => api.register(item));
}

function AggregateSearch() {
  const list = { id: 1, title: "独立栏目样本", subtitle: "示例", kind: "playlist" as const, count: 0 };
  const items = [
    source("alpha", "甲曲库"), source("beta", "乙曲库"), source("gamma", "丙曲库"), source("delta", "丁曲库"),
    installed("poetry", api => api.register({
      runtime: "sources", key: "poetry", name: "歌词工具", findLyrics: async () => undefined,
    })),
    installed("ranks", api => api.register({
      runtime: "sources", key: "ranks", name: "榜单工具", catalog: { charts: async () => [list] },
    })),
    installed("picks", api => api.register({
      runtime: "sources", key: "picks", name: "推荐工具", catalog: { recommendations: async () => [list] },
    })),
  ];
  const app = new Toneply(undefined, {
    ...items[0],
    list: () => items.flatMap(item => item.list()),
    activate: async api => (await Promise.all(items.map(item => item.activate(api)))).flat(),
    uninstall: id => items.find(item => item.list().some(info => info.id === id))!.uninstall(id),
  });
  return <Shell app={app} />;
}

mount(AggregateSearch);
