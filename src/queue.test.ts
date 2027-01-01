import { expect, test } from "nsh/test";
import { activeIndex, activeTrack, advance, blankQueue, enqueue, keepCurrent, move, nextInOrder, previous, remove, replace, select, toggleShuffle } from "./queue";
import { clock, cloudID, firstPlay } from "./media";

const a = firstPlay;
const b = { ...a, id: "netease:5923137928", title: "乙" };
const c = { ...a, id: "netease:19", title: "丙" };
const list = () => replace(blankQueue(), [a, b, a, c], 2);

test("key lookup verifies consecutive positions after sparse edits and reordering", () => {
  const q = replace({ ...blankQueue(), serial: 504 }, [a, b, c, a, a], 4);
  expect(activeIndex(q)).toBe(4);
  const sparse = remove(q, 506);
  expect(activeIndex(sparse)).toBe(3);
  expect(select(sparse, 506)).toBe(sparse);
  const changed = move(sparse, 3, 0);
  expect(activeIndex(changed)).toBe(0);
  expect(activeIndex(select(changed, 505))).toBe(1);
  expect(activeIndex(select(changed, 507))).toBe(2);
  expect(activeIndex(remove(changed, 509))).toBe(0);
  expect(activeIndex({ ...changed, current: 510 })).toBe(-1);
  expect(activeIndex(blankQueue())).toBe(-1);
});

test("queue keeps duplicate occurrences distinct while moving and removing", () => {
  const q = list();
  expect(q.current).toBe(3);
  const changed = remove(move(q, 2, 0), 1);
  expect(changed.current).toBe(3);
  expect(activeTrack(changed)).toEqual(a);
  expect(activeTrack(remove(changed, 3))).toEqual(b);
  expect(keepCurrent(changed).entries).toEqual([{ key: 3, track: a }]);
  expect(remove(keepCurrent(changed), 3).current).toBe(0);
  expect(replace(q, [c], 5).current).toBe(5);
});

test("natural end respects repeat mode, manual skip always moves", () => {
  const q = select(list(), 4);
  expect(advance(q, false)).toBeUndefined();
  expect(advance({ ...q, repeat: "all" }, false)?.current).toBe(1);
  expect(advance({ ...q, repeat: "one" }, false)?.current).toBe(4);
  expect(advance({ ...q, repeat: "one" })?.current).toBe(1);
  expect(previous(select(q, 1)).current).toBe(4);
  expect(advance(blankQueue())).toBeUndefined();
});

test("shuffle draws without replacement and can retrace the actual history", () => {
  let q = toggleShuffle(list());
  const seen = [q.current];
  for (let i = 0; i < 3; i++) {
    q = advance(q, false, () => 0.5)!;
    seen.push(q.current);
  }
  expect(new Set(seen).size).toBe(4);
  expect(advance(q, false)).toBeUndefined();
  const back = previous(previous(q));
  expect(back.current).toBe(seen[1]);
  expect(advance(back)?.current).toBe(seen[2]);
  expect(advance(advance(back)!)?.current).toBe(seen[3]);
  expect(advance({ ...q, repeat: "all" }, false)!.current).not.toBe(q.current);
});

test("play-next takes priority in shuffle and is discarded on replacement", () => {
  const q = enqueue(toggleShuffle(list()), [b, c], true);
  expect(advance(q)?.current).toBe(5);
  expect(advance(advance(q)!)?.current).toBe(6);
  expect(advance(replace(q, [a, b]))?.current).toBe(8);
  expect(enqueue(blankQueue(), [c]).current).toBe(1);
});

test("adding a large batch preserves order without spreading function arguments", () => {
  const tracks = Array<typeof a>(65536).fill(a);
  tracks[0] = b;
  tracks[tracks.length - 1] = c;
  for (const next of [true, false]) {
    const q = enqueue(replace(blankQueue(), [c, a]), tracks, next);
    const at = next ? 1 : 2;
    expect(q.entries.length).toBe(65538);
    expect(q.entries[at].track.id).toBe(b.id);
    expect(q.entries[at + tracks.length - 1].track.id).toBe(c.id);
    expect(q.entries[next ? 65537 : 1].key).toBe(2);
    expect(q.current).toBe(1);
  }
});

test("leaving shuffle after going back follows the visible queue", () => {
  const ordered = replace(blankQueue(), [a, b, c]);
  const random = advance(toggleShuffle(ordered), false, () => 0.9)!;
  expect(random.current).toBe(3);
  const back = previous(random);
  expect(advance(back, false)?.current).toBe(3);
  const restored = toggleShuffle(back);
  expect(restored.current).toBe(1);
  expect(advance(restored, false)?.current).toBe(2);
  expect(advance({ ...ordered, priority: [3] })?.current).toBe(2);
  expect(nextInOrder({ ...ordered, priority: [3] })?.key).toBe(2);
  expect(nextInOrder(select(ordered, 3))).toBeUndefined();
  expect(nextInOrder({ ...select(ordered, 3), repeat: "all" })?.key).toBe(1);
});

test("moving unrelated rows leaves an explicit play-next request in shuffle", () => {
  const base = toggleShuffle(replace(blankQueue(), [a, b, a, c]));
  const added = enqueue(base, [b, c], true);
  const moved = move(added, 5, 4);
  expect(moved.entries.map(row => row.key)).toEqual([1, 5, 6, 2, 4, 3]);
  const next = advance(moved, false, () => 0)!;
  expect(next.current).toBe(5);
  expect(advance(next, false, () => 0)?.current).toBe(6);
  const detached = move(added, 1, 5);
  expect(advance(detached, false, () => 0)?.current).toBe(2);
  const inserted = move(added, 3, 1);
  expect(advance(inserted, false, () => 0)?.current).toBe(2);
  const sequential = enqueue(replace(blankQueue(), [a, b, c]), [a], true);
  expect(advance(toggleShuffle(sequential), false, () => 0)?.current).toBe(4);
  expect(advance(toggleShuffle(select(sequential, 2)), false, () => 0)?.current).toBe(1);
});

test("removing the current song in shuffle cannot put its successor ahead of itself", () => {
  const q = toggleShuffle(replace(blankQueue(), [a, b, c], 1));
  const resumed = remove(select(q, 1), 1);
  expect(resumed.current).toBe(2);
  const back = previous(resumed);
  expect(back.current).toBe(2);
  expect(back.priority).toEqual([]);
  expect(back.pending).toEqual([3]);
  for (const manual of [false, true]) {
    const next = advance(back, manual, () => 0)!;
    expect(next.current).toBe(3);
    expect(advance(next, false)).toBeUndefined();
  }
});

test("forward history remembers repeated occurrences across shuffled rounds", () => {
  let q = toggleShuffle(replace(blankQueue(), [a, b, c]));
  q.repeat = "all";
  for (const roll of [0, 0, 0.9]) q = advance(q, false, () => roll)!;
  expect([...q.past, q.current]).toEqual([1, 2, 3, 2]);
  const back = previous(previous(previous(q)));
  expect(back.current).toBe(1);
  let replay = back;
  for (const key of [2, 3, 2]) {
    replay = advance(replay, true, () => 0)!;
    expect(replay.current).toBe(key);
  }
  const urgent = enqueue(back, [c], true);
  expect(advance(urgent)?.current).toBe(4);
  expect(advance(advance(urgent)!)?.current).toBe(2);
  expect(advance(remove(back, 2))?.current).toBe(3);
  expect(advance(advance(remove(back, 3))!, false, () => 0)?.current).toBe(1);
});

test("going back defers earlier requests but respects new play-next choices", () => {
  const q = toggleShuffle(replace(blankQueue(), [a, b, c]));
  const second = advance(q, false, () => 0)!;
  const back = previous(enqueue(second, [a, c], true));
  const fresh = enqueue(back, [b], true);
  let replay = fresh;
  for (const key of [6, 2, 4, 5, 3]) {
    replay = advance(replay, false, () => 0)!;
    expect(replay.current).toBe(key);
  }
  expect(advance(replay, false)).toBeUndefined();
  const direct = select(back, 3);
  expect(direct.forward).toEqual([]);
  expect(direct.pending).toContain(4);
  expect(keepCurrent(back).forward).toEqual([]);
  expect(toggleShuffle(back).forward).toEqual([]);
});

test("shuffle skips stale self references but keeps distinct occurrences of one song", () => {
  const q = toggleShuffle(list());
  const repeated = { ...q, past: [1, 3, 3] };
  const back = previous(repeated);
  expect(back.current).toBe(1);
  expect(back.past).toEqual([]);
  expect(advance(back, false)?.current).toBe(3);
  const stale = { ...q, priority: [3, 3, 2], pending: [3, 2, 4] };
  const next = advance(stale, false)!;
  expect(next.current).toBe(2);
  expect(next.priority).toEqual([]);
  expect(next.pending).toEqual([4]);
  expect(advance({ ...q, pending: [3], priority: [3] }, false)).toBeUndefined();
  expect(advance({ ...q, repeat: "one", pending: [3] }, false)?.current).toBe(3);
  const trimmed = remove({ ...q, past: [1, 2, 1, 3, 2, 3] }, 2);
  expect(trimmed.past).toEqual([1]);
  expect(previous(trimmed).current).toBe(1);
});

test("large catalog ids, unsafe identifiers and hour-long recordings", () => {
  expect(cloudID(b)).toBe(5923137928);
  for (const id of ["netease:0", "netease:-1", "netease:1?key", "netease:9999999999999999", "file:32"]) {
    expect(cloudID({ ...a, id })).toBeUndefined();
  }
  expect(clock(0)).toBe("0:00");
  expect(clock(3601.9)).toBe("1:00:01");
  expect(clock(NaN)).toBe("0:00");
});
