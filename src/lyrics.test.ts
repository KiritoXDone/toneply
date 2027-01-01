import { expect, test } from "nsh/test";
import { LyricDocument } from "./lyrics";

test("lyrics handle BOM, metadata, CRLF, unsorted rows and multi-stamps", () => {
  const doc = new LyricDocument(
    "\uFEFF[ti:录音测试]\r\n[00:09.1][001:00:055]重复\r\n[0:03.45]  开始  \r[00:05]中间",
  );
  expect(doc.lines.map(line => [line.start, line.text])).toEqual([
    [3.45, "开始"], [5, "中间"], [9.1, "重复"], [60.055, "重复"],
  ]);
  expect(doc.index(3.449)).toBe(-1);
  expect(doc.index(3.45)).toBe(0);
  expect(doc.index(5)).toBe(1);
  expect(doc.index(60.06)).toBe(3);
  expect(doc.lines[3].end).toBeUndefined();
  expect(doc.nextBoundary(60.055)).toBeUndefined();
});

test("lyrics mark gaps and an explicit outro without displaying empty lines", () => {
  const doc = new LyricDocument("[00:00]\n[00:02]甲\n[00:03]\n[00:08]乙\n[00:13.50]  \n");
  expect(doc.lines).toEqual([
    { start: 2, end: 3, text: "甲", words: [] },
    { start: 8, end: 13.5, text: "乙", words: [] },
  ]);
  expect([-1, 0, 2, 2.99, 3, 7.99, 8, 13.5, 18].map(time => doc.index(time)))
    .toEqual([-1, -1, 0, 0, -1, -1, 1, -1, -1]);
  expect([0, 2, 3, 7, 8, 13.5].map(time => doc.nextBoundary(time)))
    .toEqual([2, 3, 8, 8, 13.5, undefined]);
});

test("lyrics group inline translations, discard empty duplicates and prefer inline pairs", () => {
  const doc = new LyricDocument(
    "[00:01]\n[00:01.000]原文\n[00:01.00]原文\n[00:01]Inline\n[00:01]Inline\n[00:01.15]后句",
    "[00:01]Other\n[00:01.145]Next",
  );
  expect(doc.lines.map(l => [l.text, l.translation])).toEqual([["原文", "Inline"], ["后句", "Next"]]);
});

test("lyrics match independent offsets to the nearest original within 250 ms", () => {
  const doc = new LyricDocument(
    "[00:01.00]甲\n[00:03.00]乙\n[00:04]丙\n[00:09]丁\n[OFFSET:+500]",
    "[offset:-100]\n[00:00.15]A\n[00:02.651]B\n[00:03.650]C\n[00:08.4]丁",
  );
  expect(doc.lines.map(l => l.start)).toEqual([0.5, 2.5, 3.5, 8.5]);
  expect(doc.lines.map(l => l.translation)).toEqual(["A", undefined, "C", undefined]);
});

test("lyrics neither reuse translations nor steal a closer translation from a neighboring line", () => {
  const doc = new LyricDocument(
    "[00:01.00]甲\n[00:01.20]乙\n[00:03.00]丙\n[00:04.00]丁",
    "[00:01.135]B\n[00:02.83]Far\n[00:02.97]C\n[00:03.21]Also far",
  );
  expect(doc.lines.map(l => l.translation)).toEqual([undefined, "B", "C", undefined]);
});

test("lyrics preserve enhanced LRC word groups, spaces and explicit end markers", () => {
  const doc = new LyricDocument(
    "[offset:50]\n[00:01]<00:01.10>First <00:01.950>第二<00:02.05>\n[00:05]后句",
  );
  expect(doc.lines[0]).toEqual({
    start: 0.95, end: 2, text: "First 第二",
    words: [{ start: 1.05, text: "First " }, { start: 1.9, text: "第二" }],
  });
  expect([0, 0.95, 1.05, 1.9, 2, 4.95].map(time => doc.nextBoundary(time)))
    .toEqual([0.95, 1.05, 1.9, 2, 4.95, undefined]);
  expect(doc.index(2)).toBe(-1);
  expect(doc.index(4.95)).toBe(1);
});

test("lyrics fall back to plain text for contradictory, repeated or out-of-line word times", () => {
  const doc = new LyricDocument([
    "[00:00]plain <b>text</b>",
    "[00:01]<00:03>错<00:02>序",
    "[00:05]先<00:08>后",
    "[00:06][00:07]<00:06>重复<00:06.4>词",
    "[00:10]前<00:10.55>后",
  ].join("\n"));
  expect(doc.lines.map(l => l.text)).toEqual(["plain <b>text</b>", "错序", "先后", "重复词", "重复词", "前后"]);
  expect(doc.lines.map(l => l.words.length)).toEqual([0, 0, 0, 0, 0, 2]);
  expect(doc.lines[5].words[0]).toEqual({ start: 10, text: "前" });
});

test("lyrics strip padding around marked words without changing internal spaces or timing", () => {
  const doc = new LyricDocument(
    "[00:01]<00:01>  first <00:02>second  <00:03>\n[00:04]<00:04>  末  <00:05>",
  );
  expect(doc.lines[0]).toEqual({
    start: 1, end: 3, text: "first second",
    words: [{ start: 1, text: "first " }, { start: 2, text: "second" }],
  });
  expect(doc.lines[1].words).toEqual([{ start: 4, text: "末" }]);
  expect(doc.nextBoundary(4)).toBe(5);
  expect(doc.index(5)).toBe(-1);
});

test("lyrics recognize YRC timing and wake at word starts, word ends and line ends", () => {
  const doc = new LyricDocument(
    '{"t":0,"c":[{"tx":"元数据"}]}\n[offset:100]\n[1200,1700](1300,300,0)甲(1700,500,0)乙\n[3100,400](3100,400,0)丙',
    "[00:01.10]Pair",
  );
  expect(doc.lines[0]).toEqual({
    start: 1.1, end: 2.8, text: "甲乙", translation: "Pair",
    words: [{ start: 1.2, end: 1.5, text: "甲" }, { start: 1.6, end: 2.1, text: "乙" }],
  });
  expect([0, 1.1, 1.2, 1.5, 1.6, 2.1, 2.8, 3, 3.4].map(t => doc.nextBoundary(t)))
    .toEqual([1.1, 1.2, 1.5, 1.6, 2.1, 2.8, 3, 3.4, undefined]);
  expect(doc.index(2.8)).toBe(-1);
  expect(doc.index(3.4)).toBe(-1);
});

test("lyrics constrain malformed YRC words and never leave overlaps between lines", () => {
  const doc = new LyricDocument(
    "[10,0]bad\n[1000,1200](1000,700,0)甲(1400,200,0)乙\n[2000,1000](2000,1234,0)丙",
  );
  expect(doc.lines).toEqual([
    { start: 1, end: 2, text: "甲乙", words: [] },
    { start: 2, end: 3, text: "丙", words: [] },
  ]);
});

test("lyrics skip binary, invalid encoding and malformed time codes and reject non-finite times", () => {
  const doc = new LyricDocument(
    "[00:02]ok\n[12:65]bad\n[1:61.333]bad\n[00:05]\0binary\n[00:09]\uFFFD\n[99:09.1234]no\nuntimed",
  );
  expect(doc.lines).toHaveLength(1);
  for (const t of [NaN, Infinity, -Infinity]) {
    expect(doc.index(t)).toBe(-1);
    expect(doc.nextBoundary(t)).toBeUndefined();
  }
  const empty = new LyricDocument("[00:02]\n[00:05] ", "[00:02]不会替代缺失的原文");
  expect(empty.lines).toEqual([]);
  expect(empty.index(5)).toBe(-1);
  expect(empty.nextBoundary(-1)).toBeUndefined();
});

test("lyrics clip long lines without cutting joined emoji, non-BMP or combining sequences", () => {
  const prefix = "a".repeat(449);
  const doc = new LyricDocument(
    "[00:00]" + prefix + "🪐x\n[00:02]" + prefix + "e\u0301x\n[00:03]" + prefix.slice(1) + "👩‍💻x",
  );
  expect(doc.lines.map(line => line.text)).toEqual([prefix, prefix, prefix.slice(1)]);
});

test("lyrics bound byte size and repeated stamps, while preserving 2000 pairs", () => {
  expect(new LyricDocument("[00:00]A\n" + "x".repeat(1_048_576)).lines).toEqual([]);
  expect(new LyricDocument("[00:00]A\n" + "界".repeat(350_000)).lines).toEqual([]);
  const input: string[] = [];
  for (let i = 0; i < 2_001; i++) {
    const tag = "[" + Math.floor(i / 60) + ":" + String(i % 60).padStart(2, "0") + "]";
    input.push(tag + "片段" + i, tag + "Group " + i);
  }
  const doc = new LyricDocument(input.join("\n"));
  expect(doc.lines).toHaveLength(2_000);
  expect(doc.lines[1_999].translation).toBe("Group 1999");
  expect(doc.index(1_111.9)).toBe(1_111);
  expect(doc.nextBoundary(1_111.9)).toBe(1_112);
  expect(doc.nextBoundary(1_999.9)).toBe(2_000);
  expect(doc.index(2_000)).toBe(-1);
});

test("lyrics never expose unparsed markers after exhausting the timestamp budget", () => {
  const doc = new LyricDocument([
    "[00:01]".repeat(2_000) + "A",
    "[00:02]".repeat(2_000) + "B",
    "[00:03]".repeat(1_100) + "C",
  ].join("\n"));
  expect(doc.lines.map(line => line.text)).toEqual(["A", "B"]);
});

test("foreign lyrics preserve valid word timing and translation without retaining callbacks or extra fields", () => {
  const word = { start: 1, end: 1.4, text: "甲", hidden: "discard" };
  const row = { start: 1, text: "甲乙", translation: "示例", hidden: "discard",
    words: [word, { start: 1.6, end: 2, text: "乙" }] };
  const foreign = {
    lines: [row, { start: 3, text: "丙", words: [] }],
    index() { throw Error("foreign callback"); },
    nextBoundary() { throw Error("foreign callback"); },
  };
  const doc = new LyricDocument(foreign);
  word.start = 20;
  row.translation = "changed";
  expect(doc.lines[0]).toEqual({
    start: 1, end: 3, text: "甲乙", translation: "示例",
    words: [{ start: 1, end: 1.4, text: "甲" }, { start: 1.6, end: 2, text: "乙" }],
  });
  expect([doc.index(1), doc.nextBoundary(1.5)]).toEqual([0, 1.6]);
});

test("invalid plugin cues fall back to line timing while invalid documents are rejected", () => {
  const row = { start: 1, text: "甲", translation: "bad\nline", words: [{ start: 2.1, text: "甲" }] };
  const next = { start: 2, text: "乙", words: [{ start: 2, text: "丙" }] };
  expect(new LyricDocument({ lines: [row, next] }).lines).toEqual([
    { start: 1, end: 2, text: "甲", words: [] }, { start: 2, text: "乙", words: [] },
  ]);
  for (const lines of [
    [next, row], [row, row], [{ ...row, start: NaN }], [{ ...row, end: Infinity }],
    [{ ...row, text: "a".repeat(451) }], [{ ...row, end: 3 }, next], Array(2001).fill(row),
  ]) expect(new LyricDocument({ lines }).lines).toEqual([]);
  expect(new LyricDocument({ get lines(): never { throw Error("unloaded"); } }).lines).toEqual([]);
});
