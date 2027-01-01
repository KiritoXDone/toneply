import { clamp, type Track } from "./media";

export type Repeat = "off" | "all" | "one";
export type Entry = { key: number; track: Track };
export type Queue = {
  entries: Entry[];
  current: number; // A key, never a list position. Zero denotes the empty queue.
  repeat: Repeat;
  shuffle: boolean;
  pending: number[];
  past: number[];
  forward?: number[];
  priority?: number[];
  serial: number;
};

export function blankQueue(): Queue {
  return { entries: [], current: 0, repeat: "off", shuffle: false, pending: [], past: [], serial: 0 };
}

function indexOfKey(entries: Entry[], key: number) {
  // Newly created queues have consecutive keys, even for duplicate tracks.
  // Edits and restored sessions can leave gaps or change their order.
  if (!entries.length) return -1;
  const offset = key - entries[0].key;
  return entries[offset]?.key === key ? offset : entries.findIndex(entry => entry.key === key);
}

export function activeIndex(queue: Queue) {
  return indexOfKey(queue.entries, queue.current);
}

export function activeTrack(queue: Queue) {
  return queue.entries[activeIndex(queue)]?.track as Track | undefined;
}

function pool(entries: Entry[], current: number) {
  return entries.filter(e => e.key !== current).map(e => e.key);
}

// Play-next rows are inserted directly after the current occurrence. An
// explicit selection or edit can detach them from that position.
function adjacent(queue: Queue) {
  const keys = queue.priority;
  if (!keys?.length) return [];
  const first = activeIndex(queue) + 1;
  const end = keys.findIndex((key, i) => queue.entries[first + i]?.key !== key);
  return end < 0 ? keys : keys.slice(0, end);
}

/** History preserves revisits, including the same occurrence in a later
 * round. Removing a row may bring two visits next to each other. */
export function historyKeys(keys: number[], current: number, keep: (key: number) => boolean, queued = 0) {
  const result: number[] = [];
  for (const key of keys) if (keep(key) && key !== result.at(-1)) result.push(key);
  if (result.at(-1) === current) result.pop();
  return result.slice(-(1000 + queued));
}

export function replace(queue: Queue, tracks: Track[], start = 0): Queue {
  let serial = queue.serial;
  const entries = tracks.map(track => ({ key: ++serial, track }));
  const current = entries[Math.floor(clamp(start, 0, entries.length - 1))]?.key ?? 0;
  return { ...queue, entries, current, serial, priority: [], pending: queue.shuffle ? pool(entries, current) : [],
    past: [], forward: [] };
}

export function enqueue(queue: Queue, tracks: Track[], next = false): Queue {
  if (!tracks.length) return queue;
  if (!queue.entries.length) return replace(queue, tracks);
  let serial = queue.serial;
  const rows = tracks.map(track => ({ key: ++serial, track }));
  // A large selection can exceed the VM's function argument limit.
  const at = next ? activeIndex(queue) + 1 : queue.entries.length;
  const entries = next ? queue.entries.slice(0, at).concat(rows, queue.entries.slice(at)) : queue.entries.concat(rows);
  // A user-requested "play next" wins over random order.
  const added = next || queue.shuffle ? rows.map(e => e.key) : [];
  const priority = next ? added.concat(queue.priority ?? []) : queue.priority;
  return { ...queue, entries, priority, serial, pending: queue.shuffle ? queue.pending.concat(added) : [] };
}

export function toggleShuffle(queue: Queue): Queue {
  return { ...queue, shuffle: !queue.shuffle, pending: queue.shuffle ? [] : pool(queue.entries, queue.current),
    priority: queue.shuffle ? [] : adjacent(queue), past: [], forward: [] };
}

export function select(queue: Queue, key: number): Queue {
  if (key === queue.current || indexOfKey(queue.entries, key) < 0) return queue;
  return visit(queue, key, []);
}

function visit(queue: Queue, key: number, forward: number[]): Queue {
  const remaining = (k: number) => k !== key && k !== queue.current;
  return {
    ...queue, current: key, forward,
    pending: queue.pending.filter(remaining),
    priority: queue.priority?.filter(remaining),
    past: queue.shuffle ? [...queue.past.slice(-999), queue.current] : [],
  };
}

/** The stage preview and sequential playback must agree even when an
 * older saved queue has a stale play-next marker. */
export function nextInOrder(queue: Queue, manual = false): Entry | undefined {
  return queue.entries[activeIndex(queue) + 1] ??
    (manual || queue.repeat === "all" ? queue.entries[0] : undefined);
}

/** Undefined means a natural stop. A manual skip never obeys repeat-one. */
export function advance(queue: Queue, user = true, random = Math.random): Queue | undefined {
  if (!queue.current) return;
  if (!user && queue.repeat === "one") return queue;
  if (queue.shuffle) {
    // Old sessions could put the current occurrence at the head of both
    // lists. In sequential mode the visible order alone determines next.
    const next = queue.priority?.find(k => k !== queue.current);
    const forward = queue.forward ?? [];
    if (next !== undefined) return visit(queue, next, forward);
    const replay = forward.at(-1);
    if (replay !== undefined) return visit(queue, replay, forward.slice(0, -1));
    let pending = queue.pending;
    if (pending.includes(queue.current)) pending = pending.filter(k => k !== queue.current);
    if (!pending.length) {
      if (!user && queue.repeat !== "all") return;
      pending = pool(queue.entries, queue.current);
    }
    if (!pending.length) return queue;
    const key = pending[Math.floor(random() * pending.length)];
    return select({ ...queue, pending }, key);
  }
  const next = nextInOrder(queue, user);
  return next && select(queue, next.key);
}

export function previous(queue: Queue): Queue {
  if (queue.shuffle) {
    let i = queue.past.length - 1;
    while (i >= 0 && queue.past[i] === queue.current) i--;
    if (i < 0) return queue;
    const key = queue.past[i];
    // Back then Next returns to the track we just left. Play-next requests
    // made there still follow it. A newer request at this stop takes priority.
    const forward = [...(queue.forward ?? []), ...(queue.priority ?? []).slice().reverse(), queue.current];
    return {
      ...queue, current: key, past: queue.past.slice(0, i),
      pending: [queue.current, ...queue.pending.filter(k => k !== key && k !== queue.current)],
      priority: [],
      forward: historyKeys(forward, key, () => true, queue.entries.length),
    };
  }
  const n = queue.entries.length;
  return n ? select(queue, queue.entries[(activeIndex(queue) - 1 + n) % n].key) : queue;
}

export function move(queue: Queue, from: number, to: number): Queue {
  if (from === to || !queue.entries[from] || !queue.entries[to]) return queue;
  const entries = queue.entries.slice();
  entries.splice(to, 0, ...entries.splice(from, 1));
  const moved = { ...queue, entries };
  const key = queue.entries[from].key;
  const priority = adjacent(moved);
  const rerouted = key === queue.current || queue.forward?.includes(key) ||
    priority.length !== (queue.priority?.length ?? 0);
  return { ...moved, priority, forward: rerouted ? [] : queue.forward };
}

export function remove(queue: Queue, key: number): Queue {
  const index = indexOfKey(queue.entries, key);
  if (index < 0) return queue;
  const entries = queue.entries.filter(e => e.key !== key);
  const current = key === queue.current ? (entries[index] ?? entries.at(-1))?.key ?? 0 : queue.current;
  return {
    ...queue, entries, current,
    past: historyKeys(queue.past, current, k => k !== key),
    forward: historyKeys(queue.forward ?? [], current, k => k !== key, entries.length),
    pending: queue.pending.filter(k => k !== key && k !== current),
    priority: queue.priority?.filter(k => k !== key && k !== current),
  };
}

export function keepCurrent(queue: Queue): Queue {
  return { ...queue, entries: queue.entries.filter(e => e.key === queue.current), pending: [], past: [], forward: [], priority: [] };
}
