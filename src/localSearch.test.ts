import { expect, test } from "nsh/test";
import { LocalSearch } from "./localSearch";
import { firstPlay } from "./media";

test("local filters fold width, composition and case and preserve matching occurrences", () => {
  const a = { ...firstPlay, id: "local:a", title: "Ｃａｆé ７", artist: "海风", album: "Summer" };
  const b = { ...a, id: "local:b", title: "海边", artist: "夏" };
  const rows = [a, b, a], search = new LocalSearch();
  expect(search.filter(rows, "   ")).toBe(rows);
  expect(search.filter(rows, " 海风  SUMmer  Cafe\u0301 7 ")).toEqual([a, a]);
  expect(search.filter(rows, "夏  海边")).toEqual([b]);
  expect(search.filter(rows, "海风 海边")).toEqual([]);
  expect(search.filter(rows, "local:a")).toEqual([]);
  expect(search.filter(rows, ".*")).toEqual([]);
});

test("metadata arrival cannot leave a stale local search hit", () => {
  const search = new LocalSearch();
  const before = { ...firstPlay, id: "local:a", title: "demo.wav", artist: "本地试听", album: "WAV" };
  const after = { ...before, title: "海风", artist: "海岛", album: "日出" };
  expect(search.filter([before], "demo")).toEqual([before]);
  expect(search.filter([after], "demo")).toEqual([]);
  expect(search.filter([after], "海岛 日出")).toEqual([after]);
});

function finish(step: ReturnType<LocalSearch["start"]>) {
  for (let count = 0; count < 1_000; count++) {
    const result = step();
    if (result !== undefined) return result;
  }
  throw Error("Local scan did not finish");
}

test("large queries yield, cancel and publish the same complete, ordered matches as one pass", () => {
  const tracks = Array.from({ length: 12_005 }, (_, i) => ({
    ...firstPlay, id: "local:" + i, title: "Lumière " + i,
    artist: i % 3 ? "星野" : "森林", album: i % 5 ? "日落" : "深夜",
  }));
  const local = new LocalSearch();
  const stale = local.start(tracks, "星野");
  expect(stale()).toBeUndefined();
  const next = local.start(tracks, " Ｌｕｍｉｅ\u0300ｒｅ   森林 深夜 ");
  expect(stale()).toBeNull();
  expect(next()).toBeUndefined();
  const found = finish(next)!;
  const expected = tracks.filter((_, index) => index % 15 === 0);
  expect(found.length).toBe(expected.length);
  expect(found.every((row, index) => row === expected[index])).toBe(true);
  expect(local.filter(tracks, "lumière   森林 深夜")).toBe(found);
  expect(local.filter(tracks, "lumière   森林 深夜 12000")).toEqual([tracks[12000]]);
  expect(local.filter(tracks, "lumière   森林 深夜 1200")).toEqual([tracks[1200], tracks[12000]]);
});

test("reset and blank input invalidate all scans, including the cached prefix fast path", () => {
  const rows = Array(10_000).fill(firstPlay);
  const local = new LocalSearch();
  const matches = local.filter(rows, firstPlay.title);
  const cached = local.start(rows, firstPlay.title);
  expect(cached()).toBe(matches);
  const delayed = local.start(rows, "missing");
  expect(delayed()).toBeUndefined();
  const cleared = local.start(rows, "　 ");
  expect(cleared()).toBe(rows);
  expect(cached()).toBeNull();
  expect(delayed()).toBeNull();
  const repeated = local.start(rows, firstPlay.title);
  expect(repeated()).toBeUndefined();
  local.reset();
  expect(repeated()).toBeNull();
  expect(cleared()).toBeNull();
});

test("prefix reuse follows the source array and reindexes a retagged object with the same id", () => {
  const local = new LocalSearch();
  const old = { ...firstPlay, id: "local:first", title: "Demo", album: "", artist: "" };
  const tagged = { ...old, title: "Demo", artist: "Owen" };
  const other = { ...old, id: "local:second", artist: "Owen B" };
  const first = [old, other];
  expect(local.filter(first, "demo ow")).toEqual([other]);
  const updated = [tagged, other, tagged];
  expect(local.filter(updated, "demo owen")).toEqual(updated);
  expect(local.filter(updated, "demo owen b")).toEqual([other]);
  expect(local.filter(updated, "owen")).toEqual(updated);
});
