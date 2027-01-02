import { expect, test } from "nsh/test";
import type { Track } from "./media";
import { fallbackSearchQuery, rankFallbackCandidates, scoreFallbackCandidate } from "./streamFallback";

const base: Track = {
  id: "netease:101",
  title: "晴天",
  artist: "周杰伦",
  album: "叶惠美",
  duration: 269,
};

test("matches exact song with slight duration variance and ranks best candidate first", () => {
  const exact: Track = { id: "qqmusic:1", title: "晴天", artist: "周杰伦", album: "叶惠美", duration: 270 };
  const otherAlbum: Track = { id: "qqmusic:2", title: "晴天", artist: "周杰伦", album: "精选集", duration: 274 };
  const wrongDuration: Track = { id: "qqmusic:3", title: "晴天", artist: "周杰伦", album: "叶惠美", duration: 30 };

  expect(scoreFallbackCandidate(base, exact)).toBeGreaterThan(scoreFallbackCandidate(base, otherAlbum));
  expect(scoreFallbackCandidate(base, wrongDuration)).toBe(0);
  expect(rankFallbackCandidates(base, [otherAlbum, wrongDuration, exact]).map(t => t.id)).toEqual([
    "qqmusic:1",
    "qqmusic:2",
  ]);
});

test("rejects covers, live recordings, instrumentals, and mismatched artists", () => {
  const live: Track = { id: "kugou:1", title: "晴天 (Live)", artist: "周杰伦", album: "演唱会", duration: 269 };
  const instrumental: Track = { id: "kugou:2", title: "晴天 (伴奏)", artist: "周杰伦", album: "叶惠美", duration: 269 };
  const remix: Track = { id: "kugou:3", title: "晴天 (DJ Remix)", artist: "周杰伦", album: "叶惠美", duration: 269 };
  const cover: Track = { id: "kugou:4", title: "晴天", artist: "某翻唱歌手", album: "翻唱合集", duration: 269 };

  expect(scoreFallbackCandidate(base, live)).toBe(0);
  expect(scoreFallbackCandidate(base, instrumental)).toBe(0);
  expect(scoreFallbackCandidate(base, remix)).toBe(0);
  expect(scoreFallbackCandidate(base, cover)).toBe(0);
});

test("allows matching a Live target against a Live candidate and builds clean search queries", () => {
  const target: Track = { id: "netease:202", title: "晴天 (Live)", artist: "周杰伦 / 合唱", album: "演唱会", duration: 280 };
  const candidate: Track = { id: "qqmusic:202", title: "晴天（Live）", artist: "周杰伦", album: "现场", duration: 282 };
  expect(scoreFallbackCandidate(target, candidate)).toBeGreaterThanOrEqual(70);
  expect(fallbackSearchQuery({ ...base, title: "晴天 (电视剧插曲)" })).toBe("晴天 周杰伦");
});
