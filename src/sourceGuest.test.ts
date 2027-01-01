import { expect, test } from "nsh/test";
import { SourceGuest, sourceLimit } from "./sourceGuest";
import { SourceRuntime } from "./sourceRuntime";

const url = "https://api.demo.test/v1/rows";
const grants = { storage: true, network: [{ host: "api.demo.test", pathPrefix: "/v1/", methods: ["GET", "POST"] }] } as const;
const counter = `(() => {
  let count = 0;
  return ({operation, input}) => {
    const names = ["nsh", "require", "fetch", "fs", "WebSocket", "Storage", "process", "setTimeout",
      "nativeModule", "ThemeVm", "XMLHttpRequest", "Function", "eval", "queueMicrotask", "console"];
    if (names.some(k => k in globalThis) || (() => {}).constructor) throw Error("unexpected host");
    return { result: { operation, input, count: ++count } };
  };
})()`;
function pending<T>() {
  let finish!: (value: T) => void;
  const promise = new Promise<T>(resolve => { finish = resolve; });
  return { promise, finish };
}

test("real source VMs retain only their own closures and release them on pause, revocation or opt-out", async () => {
  const runtime = new SourceRuntime("first", grants);
  const a = new SourceGuest(counter, runtime);
  const b = new SourceGuest(counter, new SourceRuntime("second", {}));
  const input = { title: "浪 🌊" };
  try {
    const calls = [a.invoke("searchSongs", input), a.invoke("login", {}), b.invoke("profile", {})];
    input.title = "changed";
    expect(await Promise.all(calls)).toEqual([
      { operation: "searchSongs", input: { title: "浪 🌊" }, count: 1 },
      { operation: "login", input: {}, count: 2 }, { operation: "profile", input: {}, count: 1 },
    ]);
    runtime.pause();
    await expect(a.invoke("play", {})).rejects.toMatchObject({ name: "AbortError" });
    runtime.resume();
    expect((await a.invoke("profile", {})).count).toBe(1);
    runtime.update({});
    expect((await a.invoke("profile", {}, undefined, { retain: false })).count).toBe(1);
    expect((await a.invoke("profile", {})).count).toBe(1);
    expect((await b.invoke("playlists", {})).count).toBe(2);
  } finally { a.dispose(); b.dispose(); }
  await expect(a.invoke("play", {})).rejects.toThrow();
});

test("real source guest exchanges bounded JSON replies for its own storage and a granted request", async () => {
  const records = new Map<string, string>();
  const runtime = new SourceRuntime("demo", grants, {
    storage: {
      async getItem(key) { return records.get(key) ?? null; },
      async setItem(key, value) { records.set(key, value); },
      async removeItem(key) { records.delete(key); },
    },
    fetch: async address => {
      expect(address).toBe(url);
      return Response.json({ rows: [1, 2] }, { headers: { "set-cookie": "PRIVATE" } });
    },
  });
  const guest = new SourceGuest(`({input, reply, state}) => {
    if (!state) return { request: { url: input.url }, state: { step: 1 } };
    if (state.step === 1) {
      if (reply.headers || reply.status !== 200) throw Error("unexpected reply");
      return { storage: { op: "set", name: "rows", value: reply.data }, state: { step: 2 } };
    }
    if (state.step === 2) return { storage: { op: "get", name: "rows" }, state: { step: 3 } };
    if (state.step === 3) return { storage: { op: "remove", name: "rows" }, state: reply.value };
    return { result: state };
  }`, runtime);
  try {
    expect(await guest.invoke("searchSongs", { url })).toEqual({ rows: [1, 2] });
    expect(await runtime.get("rows")).toBe(null);
    runtime.update({ network: grants.network });
    await expect(guest.invoke("searchSongs", { url })).rejects.toThrow();
    await runtime.uninstall();
    expect(records.size).toBe(0);
    await expect(guest.invoke("searchSongs", { url })).rejects.toThrow();
  } finally { guest.dispose(); }
});

test("reset observers run once per lost persistent guest and ignore temporary calls and startup failures", async () => {
  const runtime = new SourceRuntime("demo", {});
  let resets = 0;
  const unsubscribe = runtime.onReset(() => { resets++; });
  const guest = new SourceGuest(`({operation}) => {
    if (operation === "fail") throw Error("PRIVATE");
    return { result: { ok: true } };
  }`, runtime);
  try {
    runtime.update({});
    await expect(guest.invoke("fail", {})).rejects.toThrow();
    await guest.invoke("profile", {}, undefined, { retain: false });
    await guest.invoke("signIn", {});
    expect(resets).toBe(0);
    await expect(guest.invoke("fail", {})).rejects.toThrow();
    expect(resets).toBe(1);
    runtime.pause();
    runtime.resume();
    await guest.invoke("signIn", {});
    runtime.update({ storage: true });
    runtime.update({});
    expect(resets).toBe(2);
    await guest.invoke("signIn", {});
    runtime.pause();
    runtime.pause();
    expect(resets).toBe(3);
    unsubscribe();
    runtime.resume();
    await guest.invoke("signIn", {});
    runtime.dispose();
    expect(resets).toBe(3);
  } finally { guest.dispose(); }
});

test("a granted source POST requires a fresh host decision for each write", async () => {
  let posts = 0;
  const runtime = new SourceRuntime("demo", grants, { fetch: async () => {
    posts++;
    return Response.json({ ok: true });
  } });
  const guest = new SourceGuest(`({input, reply}) => {
    if (!reply || input.twice) return {request: {url: input.url, method: "POST", body: "{}"}};
    return {result: reply.data};
  }`, runtime);
  try {
    await expect(guest.invoke("searchSongs", { url, allowPost: true })).rejects.toThrow();
    expect(posts).toBe(0);
    expect(await guest.invoke("like", { url }, undefined, { allowPost: true })).toEqual({ ok: true });
    await expect(guest.invoke("like", { url })).rejects.toThrow();
    await expect(guest.invoke("like", { url, twice: true }, undefined, { allowPost: true })).rejects.toThrow();
    expect(posts).toBe(2);
  } finally { guest.dispose(); }
});

test("source protocol rejects ambiguous effects, invalid JSON objects and excessive rounds", async () => {
  let requests = 0;
  const runtime = new SourceRuntime("demo", grants, { fetch: async () => {
    requests++;
    return Response.json({});
  } });
  const guest = new SourceGuest("({input}) => input.step", runtime);
  try {
    for (const step of [[], {}, null, 0, { result: [] }, { result: {}, extra: true },
      { result: {}, request: { url } }, { storage: { op: "get", name: "a" }, request: { url } },
      { request: { url }, state: [] }, { storage: { op: "clear" } }, { request: { url, allowPost: true } }])
      await expect(guest.invoke("play", { step })).rejects.toThrow();
    expect(requests).toBe(0);
    await expect(guest.invoke("play", { step: { request: { url } } })).rejects.toThrow();
    expect(requests).toBe(8);
    const cycle: Record<string, unknown> = {};
    cycle.loop = cycle;
    for (const input of [cycle, { x: Infinity }, { fn() {} }, { text: "字".repeat(45_000) }, { sparse: new Array(10) },
      Object.defineProperty({}, "toJSON", { value: () => ({ hidden: "PRIVATE" }) }),
      { entries: Array(8192).fill(1) }]) await expect(guest.invoke("play", input)).rejects.toThrow();
    expect(() => new SourceGuest("字".repeat(sourceLimit / 2), runtime)).toThrow();
    await expect(guest.invoke("bad-operation", {})).rejects.toThrow();
  } finally { guest.dispose(); }
});

test("a late response after network revocation cannot write through a still-granted storage capability", async () => {
  const started = pending<void>(), response = pending<Response>();
  let writes = 0;
  const runtime = new SourceRuntime("demo", grants, {
    fetch: () => { started.finish(); return response.promise; },
    storage: {
      async getItem() { return null; },
      async setItem() { writes++; },
      async removeItem() {},
    },
  });
  const guest = new SourceGuest(`({input, reply}) => {
    if (reply) return { storage:{ op:"set", name:"stale", value:reply } };
    if (input.url) return { request:{url:input.url} };
    return { result:{ok:true} };
  }`, runtime);
  try {
    const old = guest.invoke("searchSongs", { url });
    await started.promise;
    runtime.update({ storage: true });
    await expect(old).rejects.toMatchObject({ name: "AbortError" });
    response.finish(Response.json({ old: true }));
    expect(await guest.invoke("profile", {})).toEqual({ ok: true });
    expect(writes).toBe(0);
  } finally { guest.dispose(); }
});

test("a timed-out, asynchronous or oversize guest cannot expose error text or poison the next call", async () => {
  const guest = new SourceGuest(`(() => {
    let active = false;
    return ({operation}) => {
      if (active) throw Error("PRIVATE stale state");
      active = true;
      if (operation === "spin") while (true) {}
      if (operation === "fail") throw Error("PRIVATE");
      if (operation === "huge") return {result:{data:"字".repeat(45000)}};
      if (operation === "later") return Promise.resolve({result:{}});
      return {result:{ok:true}};
    };
  })()`, new SourceRuntime("demo", {}));
  try {
    for (const operation of ["spin", "fail", "huge", "later"])
      await expect(guest.invoke(operation, {})).rejects.toThrow("音源请求无效或未获授权。");
    expect(await guest.invoke("profile", {})).toEqual({ ok: true });
  } finally { guest.dispose(); }
});

test("source queue is bounded and queued cancellation never interrupts another caller", async () => {
  const waiting = pending<void>(), finish = pending<Response>();
  const runtime = new SourceRuntime("demo", grants, { fetch: () => { waiting.finish(); return finish.promise; } });
  const guest = new SourceGuest(`({input, reply}) => {
    if (input.url && !reply) return { request: {url:input.url} };
    return {result: {id: input.id}};
  }`, runtime);
  try {
    const first = guest.invoke("searchSongs", { url, id: "first" });
    await waiting.promise;
    const cancel = new AbortController();
    const next = guest.invoke("searchSongs", { id: "cancel" }, cancel.signal);
    const others = Promise.all(Array.from({ length: 6 }, (_, id) => guest.invoke("searchSongs", { id })));
    await expect(guest.invoke("searchSongs", {})).rejects.toThrow();
    cancel.abort("PRIVATE");
    await expect(next).rejects.toMatchObject({ name: "AbortError" });
    finish.finish(Response.json({}));
    expect(await first).toEqual({ id: "first" });
    expect((await others).map(row => row.id)).toEqual([0, 1, 2, 3, 4, 5]);
  } finally { guest.dispose(); }
});

test("pause while opening rejects every queued operation and retires even a late handle", async () => {
  const started = pending<void>(), opened = pending<string>();
  const closed: string[] = [];
  const runtime = new SourceRuntime("demo", {});
  const guest = new SourceGuest(counter, runtime, {
    async openSource() { started.finish(); return opened.promise; },
    async call() { throw Error("unexpected call"); },
    close(id) { closed.push(id); },
  });
  const calls = Promise.allSettled([guest.invoke("login", {}), guest.invoke("profile", {})]);
  await started.promise;
  runtime.pause();
  runtime.resume();
  expect((await calls).every(item => item.status === "rejected")).toBe(true);
  opened.finish("late");
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  guest.dispose();
  expect(closed).toEqual(["late"]);
});
