import { expect, test } from "nsh/test";
import {
  cloudID, collectionSource, firstPlay, isCloudTrack, legacySource, openID, sourceLabel, trackSource,
  validSourceKey, type CollectionRef,
} from "./media";

const track = (id: string) => ({ ...firstPlay, id });

test("only short lowercase source keys can own cloud track IDs", () => {
  for (const key of ["netease", "qqmusic", "kugou", "a", "x1", "a".repeat(32)]) {
    expect(validSourceKey(key)).toBe(true);
    expect(trackSource(track(key + ":1"))).toBe(key);
    expect(trackSource(track(key + "-open:1"))).toBe(key);
  }
  expect(validSourceKey("qqmusic-open")).toBe(false);
  for (const key of ["", "9a", "A", "q-q", "q_q", "x:", " q", "x\n", "歌", "a".repeat(33),
    "local", "toneply", "file", "blob", "data", "http", "https", "nsh"]) {
    expect(validSourceKey(key)).toBe(false);
    expect(trackSource(track(key + ":17"))).toBeUndefined();
    expect(isCloudTrack(track(key + "-open:17"))).toBe(false);
  }
  for (const key of [null, undefined, 1, true, {}, ["qqmusic"]]) expect(validSourceKey(key)).toBe(false);
});

test("numeric IDs stay safe and opaque IDs keep their exact bytes", () => {
  const last = track("kugou:9007199254740991");
  expect(cloudID(last)).toBe(Number.MAX_SAFE_INTEGER);
  expect(openID(last)).toBeUndefined();
  for (const raw of ["0001", "00Ab_1+/9-==", "9007199254740992", "X".repeat(256)]) {
    const item = track("qqmusic-open:" + raw);
    expect(trackSource(item)).toBe("qqmusic");
    expect(cloudID(item)).toBeUndefined();
    expect(openID(item)).toBe(raw);
  }
  for (const id of ["qqmusic:", "qqmusic:0", "qqmusic:01", "qqmusic:+1", "qqmusic:12.0", "qqmusic:7e3",
    "qqmusic:9007199254740992", "qqmusic:1:2", "kugou:3?token", "kugou:4\n", "kugou-open:",
    "kugou-open:abc%00", "kugou-open:abc:1", "kugou-open:abc def", "kugou-open:" + "A".repeat(257)]) {
    const item = track(id);
    expect(trackSource(item)).toBeUndefined();
    expect(cloudID(item)).toBeUndefined();
    expect(openID(item)).toBeUndefined();
    expect(isCloudTrack(item)).toBe(false);
  }
});

test("only legacy collections default to the original source, and labels are supplied by the host", () => {
  const old: CollectionRef = { id: 1, kind: "album", title: "旧专辑", subtitle: "", count: 1 };
  expect(legacySource).toBe("netease");
  expect(collectionSource(old)).toBe(legacySource);
  expect(collectionSource({ ...old, source: "qqmusic" })).toBe("qqmusic");
  expect(sourceLabel(track("netease:1"))).toBe("在线音乐");
  expect(sourceLabel(track("qqmusic-open:X"), "测试来源")).toBe("测试来源");
  expect(sourceLabel(firstPlay, "测试来源")).toBe("原创试听");
  expect(sourceLabel(track("local:1"), "测试来源")).toBe("本机文件");
});
