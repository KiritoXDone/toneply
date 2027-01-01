import { mount } from "nsh";
import type { ExtensionsModule } from "nsh/extensions";
import { Shell } from "../src/Desktop";
import type { CollectionRef, Track } from "../src/media";
import { Toneply } from "../src/store";
import { installed } from "./runtime";

// Both sources deliberately reuse numeric IDs. Only the first provides links.
// NSH headless records openUrl without launching a browser.
function catalog(key: string, name: string, links: boolean) {
  const list: CollectionRef = { kind: "playlist", id: 7, title: name + "精选", subtitle: "测试歌单", count: 2 };
  const song = (id: number): Track => ({
    id: key + ":" + id, title: name + "样本" + id, artist: "测试作者", album: "测试专辑", duration: 120,
  });
  const rows = () => [song(1), song(2)];
  return installed(key, api => api.register({
    runtime: "sources", key, name,
    catalog: {
      charts: async () => [list],
      recommendations: async () => [list],
      songs: async () => rows(),
      searchSongs: async () => rows(),
      searchCollections: async (_, kind) => [{ ...list, kind }],
      resolveShare: async () => undefined,
      song: async id => song(id),
    },
    url: !links ? undefined : (kind, id) => id === 2 ? undefined : "https://" + key + ".invalid/" + kind + "/" + id,
  }));
}

function CatalogOnly() {
  const first = catalog("spring", "春日曲库", true);
  const second = catalog("autumn", "秋日曲库", false);
  const runtime: ExtensionsModule = {
    ...first,
    list: () => [...first.list(), ...second.list()],
    activate: async api => [...await first.activate(api), ...await second.activate(api)],
    uninstall: id => (id.endsWith(".spring") ? first : second).uninstall(id),
  };
  return <Shell app={new Toneply(undefined, runtime)} />;
}

mount(CatalogOnly);
