import { mount } from "nsh";
import { Shell } from "../src/Desktop";
import { Toneply } from "../src/store";
import { installed } from "./runtime";

function LongSection() {
  const tracks = Array.from({ length: 25 }, (_, index) => ({
    id: "shelf:" + (index + 1), title: "同名曲目", artist: "版本 " + (index + 1), album: "", duration: 60,
  }));
  const lists = Array.from({ length: 25 }, (_, index) => ({
    kind: "playlist" as const, id: index + 1, title: "合集 " + (index + 1), count: 1, subtitle: "",
  }));
  const runtime = installed("shelf", api => api.register({
    runtime: "sources", key: "shelf", name: "测试曲库", pages: [{ id: "page", title: "本周推荐" }],
    actions: {
      home: async () => ({ title: "本周推荐", sections: [{ title: "本周上新", tracks, lists }] }),
      liked: async ({ offset }) => offset === 0 ? { rows: [tracks[0]], more: true, nextOffset: 40 } :
        { rows: offset === 40 ? [tracks[24]] : [] },
    },
  }));
  return <Shell app={new Toneply(undefined, runtime)} />;
}

mount(LongSection);
