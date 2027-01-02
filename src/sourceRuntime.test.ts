import { expect, test } from "nsh/test";
import { parseGrants, SourceRuntime, type SourceRequest } from "./sourceRuntime";

const rule = { host: "api.demo.test", pathPrefix: "/v1", methods: ["GET", "POST"] } as const;
const url = "https://api.demo.test/v1/search?q=%E6%B5%AA";
const grants = { storage: true, network: [rule] };
function memory() {
  const records = new Map<string, string>();
  return {
    records,
    async getItem(key: string) { return records.get(key) ?? null; },
    async setItem(key: string, value: string) { records.set(key, value); },
    async removeItem(key: string) { records.delete(key); },
  };
}
function pending<T>() {
  let finish!: (value: T) => void;
  const promise = new Promise<T>(resolve => { finish = resolve; });
  return { promise, finish };
}

test("source grants accept only bounded, explicit declarations and copy their methods", () => {
  for (const raw of [null, [], { storage: 1 }, { fs: true }, { network: null }, { network: Array(17).fill(rule) }])
    expect(() => parseGrants(raw)).toThrow();
  for (const patch of [{ host: "*.demo.test" }, { host: "localhost" }, { host: "127.0.0.1" },
    { host: "api.demo.test:443" }, { methods: [] }, { methods: ["get"] }, { methods: ["GET", "GET"] },
    { pathPrefix: "v1/" }, { pathPrefix: "/./v1" }, { pathPrefix: "/v1?" }, { pathPrefix: "/%2f" },
    { scheme: "http" }]) {
    expect(() => parseGrants({ network: [{ ...rule, ...patch }] })).toThrow();
  }
  expect(() => parseGrants({ network: [rule, rule] })).toThrow();
  expect(() => new SourceRuntime("../foreign", {})).toThrow();
  const methods: ("GET" | "POST")[] = ["GET"];
  const runtime = new SourceRuntime("demo", { network: [{ ...rule, methods }] });
  methods.push("POST");
  expect(runtime.allows(url)).toBe(true);
  expect(runtime.allows(url, "POST")).toBe(false);
});

test("source proxy checks canonical HTTPS origins, whole path segments and the operation's own POST grant", async () => {
  const calls: RequestInit[] = [];
  const runtime = new SourceRuntime("demo", grants, { fetch: async (_, init) => {
    calls.push(init!);
    return Response.json({ ok: true }, { headers: { "set-cookie": "PRIVATE" } });
  } });
  const origin = "https://api.demo.test";
  for (const address of [
    "http://api.demo.test/v1", "https://user@api.demo.test/v1", "https://api.demo.test:443/v1",
    "https://api.demo.test:81/v1", "https://other.api.demo.test/v1", "https://api.demo.test.evil/v1",
    "https://%61pi.demo.test/v1", "https://api.demo.test./v1", "file:///v1", "blob:demo", "data:,demo",
    ...["/v10", "/v1fake", "/v1#fragment", "/v1/../v1", "/v1/a/..", "/v1/%2e%2e", "/v1/%252f",
      "/v1//a", "/v1?\nbad", "/v1\\a", "/v1/" + "a".repeat(4096)]
      .map(path => origin + path),
  ]) {
    expect(runtime.allows(address)).toBe(false);
    await expect(runtime.request({ url: address })).rejects.toThrow();
  }
  for (const request of [{ url, method: "DELETE" }, { url, method: "POST" }, { url, body: "PRIVATE" },
    { url, headers: { cookie: "PRIVATE" } }, { url, redirect: "follow" }, { url, responseType: "raw" }])
    await expect(runtime.request(request as SourceRequest)).rejects.toThrow();
  const post = { url, method: "POST", body: "{}" } as const;
  await expect(runtime.request({ ...post, body: "字".repeat(12_000) }, undefined, { allowPost: true })).rejects.toThrow();
  expect(calls).toHaveLength(0);
  expect(await runtime.request({ url })).toEqual({ status: 200, data: { ok: true } });
  await runtime.request(post, undefined, { allowPost: true });
  expect(calls).toHaveLength(2);
  expect(calls[0]).toMatchObject({ method: "GET", redirect: "manual", credentials: "omit", cache: "no-store" });
  expect(calls[0].headers).toBe(undefined);
  expect(calls[1]).toMatchObject({ method: "POST", body: "{}", headers: { "Content-Type": "application/json" } });
  runtime.update({ network: [{ ...rule, methods: ["GET"], pathPrefix: "/v1/" }] });
  await expect(runtime.request(post, undefined, { allowPost: true })).rejects.toThrow();
  expect(runtime.allows(origin + "/v1")).toBe(false);
  expect(runtime.allows(url)).toBe(true);
});

test("source proxy rejects redirects, malformed data and oversize streams, and encodes raw bytes only on request", async () => {
  let reply: () => Response;
  const runtime = new SourceRuntime("demo", grants, { fetch: async () => reply() });
  for (const status of [301, 302, 303, 307, 308]) {
    reply = () => new Response("PRIVATE", { status, headers: { location: url } });
    await expect(runtime.request({ url, responseType: "text" })).rejects.toThrow();
  }
  for (const [address, redirected] of [[url, true], [url + "x", false]] as const) {
    reply = () => ({ url: address, redirected, status: 200, body: new Response("PRIVATE").body,
      headers: new Headers() } as Response);
    await expect(runtime.request({ url, responseType: "text" })).rejects.toThrow();
  }
  for (const length of ["-1", "65537", "1e2"]) {
    reply = () => new Response("{}", { headers: { "content-length": length } });
    await expect(runtime.request({ url })).rejects.toThrow();
  }
  let cancelled = false;
  reply = () => new Response(new ReadableStream<Uint8Array>({
    start(stream) { stream.enqueue(new Uint8Array(65536)); stream.enqueue(new Uint8Array([1])); },
    cancel() { cancelled = true; },
  }), { headers: { "content-length": "4" } });
  await expect(runtime.request({ url })).rejects.toThrow();
  expect(cancelled).toBe(true);
  reply = () => new Response(new Uint8Array([0, 255, 128, 9]));
  await expect(runtime.request({ url, responseType: "text" })).rejects.toThrow();
  expect(await runtime.request({ url, responseType: "base64" })).toEqual({ status: 200, data: "AP+ACQ==" });
  reply = () => new Response(null, { status: 204 });
  expect(await runtime.request({ url })).toEqual({ status: 204, data: null });
  reply = () => { throw Error("PRIVATE"); };
  await expect(runtime.request({ url })).rejects.toThrow("音源请求无效或未获授权。");
});

test("changing source grants cancels bounded pending requests and rejects late results", async () => {
  const response = pending<Response>();
  const signals: AbortSignal[] = [];
  const runtime = new SourceRuntime("demo", grants, { fetch: (_, init) => {
    signals.push(init!.signal!);
    return response.promise;
  } });
  await expect(runtime.request({ url }, AbortSignal.abort("PRIVATE"))).rejects.toMatchObject({ name: "AbortError" });
  const results = Promise.allSettled(Array.from({ length: 4 }, () => runtime.request({ url })));
  await expect(runtime.request({ url })).rejects.toThrow();
  runtime.update({ storage: true });
  expect(signals).toHaveLength(4);
  expect(signals.every(signal => signal.aborted)).toBe(true);
  expect((await results).every(item => item.status === "rejected")).toBe(true);
  let cancelled = false;
  response.finish(new Response(new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } })));
  await Promise.resolve();
  expect(cancelled).toBe(true);
  expect(runtime.allows(url)).toBe(false);
});

test("the source deadline also interrupts a response with a stalled body", async () => {
  const timer = globalThis.setTimeout;
  let cancelled = false;
  globalThis.setTimeout = (fn, delay, ...args) => timer(fn, delay === 8_000 ? 2 : delay, ...args);
  const runtime = new SourceRuntime("demo", grants, { fetch: async () =>
    new Response(new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } })) });
  try {
    await expect(runtime.request({ url })).rejects.toThrow();
    expect(cancelled).toBe(true);
  } finally { globalThis.setTimeout = timer; }
});

test("source storage serializes updates, enforces a total UTF-8 quota and deletes only its own record", async () => {
  const storage = memory();
  const a = new SourceRuntime("first", grants, { storage });
  const b = new SourceRuntime("second", {}, { storage });
  await expect(b.get("one")).rejects.toThrow();
  b.update({ storage: true });
  const value = { title: "归帆" };
  const writes = [a.set("one", value), a.set("two", 2), b.set("one", 3)];
  value.title = "changed";
  await Promise.all(writes);
  expect(await a.get("one")).toEqual({ title: "归帆" });
  expect(await a.get("two")).toBe(2);
  expect(await b.get("one")).toBe(3);
  for (const name of ["", "__proto__", "constructor", "prototype", "../first", "x".repeat(65)])
    await expect(a.set(name, false)).rejects.toThrow();
  await a.set("remaining", "字".repeat(20_000));
  await expect(a.set("large", "字".repeat(2_000))).rejects.toThrow();
  expect(await a.get("large")).toBe(null);
  await a.remove("remaining");
  a.pause();
  await expect(a.get("one")).rejects.toThrow();
  a.resume();
  expect(await a.get("remaining")).toBe(null);
  a.dispose();
  a.resume();
  await expect(a.get("one")).rejects.toThrow();
  const reopened = new SourceRuntime("first", grants, { storage });
  expect(await reopened.get("one")).toEqual({ title: "归帆" });
  await reopened.uninstall();
  await reopened.uninstall();
  expect(storage.records.size).toBe(1);
  expect(await b.get("one")).toBe(3);
});

test("revocation and uninstall invalidate queued storage writes before a late read can commit", async () => {
  const gate = pending<string | null>();
  const storage = memory();
  storage.getItem = () => gate.promise;
  const runtime = new SourceRuntime("demo", grants, { storage });
  const results = Promise.allSettled(Array.from({ length: 8 }, (_, i) => runtime.set("count", i)));
  await expect(runtime.set("count", 9)).rejects.toThrow();
  runtime.update({});
  await runtime.uninstall();
  expect((await results).every(item => item.status === "rejected")).toBe(true);
  gate.finish(null);
  await Promise.resolve();
  expect(storage.records.size).toBe(0);
});

test("fetchMedia blocks redirects, playlist/non-media types, spoofed payloads, empty bodies and notifies invalidation", async () => {
  let reply: () => Response;
  let invalidations = 0;
  const runtime = new SourceRuntime("demo", grants, { fetch: async () => reply() });
  runtime.onInvalidate(() => { invalidations++; });
  const mediaURL = "https://api.demo.test/v1/cover.png";
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
  const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00]);
  reply = () => new Response(pngBytes, { status: 200, headers: { "content-type": "image/png; charset=binary" } });
  expect(await runtime.fetchMedia(mediaURL, "image")).toEqual({ bytes: pngBytes, type: "image/png" });
  reply = () => new Response(mp3Bytes, { status: 200, headers: { "content-type": "audio/mpeg" } });
  expect(await runtime.fetchMedia(mediaURL, "audio")).toEqual({ bytes: mp3Bytes, type: "audio/mpeg" });
  for (const status of [301, 302, 307, 308]) {
    reply = () => new Response("redirect", { status, headers: { location: mediaURL } });
    await expect(runtime.fetchMedia(mediaURL, "audio")).rejects.toThrow();
    await expect(runtime.fetchMedia(mediaURL, "image")).rejects.toThrow();
  }
  for (const badType of ["text/html", "application/json", "image/svg+xml", "audio/mpeg"]) {
    reply = () => new Response(pngBytes, { status: 200, headers: { "content-type": badType } });
    await expect(runtime.fetchMedia(mediaURL, "image")).rejects.toThrow();
  }
  for (const badAudio of ["text/html", "audio/mpegurl", "audio/x-mpegurl", "audio/vnd.apple.mpegurl", "audio/x-m3u", "audio/scpls", "application/vnd.apple.mpegurl"]) {
    reply = () => new Response(mp3Bytes, { status: 200, headers: { "content-type": badAudio } });
    await expect(runtime.fetchMedia(mediaURL, "audio")).rejects.toThrow();
  }
  // Playlist text masquerading as octet-stream or audio/mpeg must fail magic-byte check.
  for (const spoof of ["#EXTM3U\nhttps://evil.example/a.ts\n", "[playlist]\nFile1=https://evil.example/a.mp3\n", "<html>nope</html>"]) {
    reply = () => new Response(spoof, { status: 200, headers: { "content-type": "application/octet-stream" } });
    await expect(runtime.fetchMedia(mediaURL, "audio")).rejects.toThrow();
    reply = () => new Response(spoof, { status: 200, headers: { "content-type": "audio/mpeg" } });
    await expect(runtime.fetchMedia(mediaURL, "audio")).rejects.toThrow();
    reply = () => new Response(spoof, { status: 200, headers: { "content-type": "image/png" } });
    await expect(runtime.fetchMedia(mediaURL, "image")).rejects.toThrow();
  }
  reply = () => new Response(new Uint8Array([]), { status: 200, headers: { "content-type": "image/png" } });
  await expect(runtime.fetchMedia(mediaURL, "image")).rejects.toThrow();
  await expect(runtime.fetchMedia("https://other.demo.test/v1/cover.png", "image")).rejects.toThrow();
  runtime.update({});
  runtime.pause();
  runtime.dispose();
  expect(invalidations).toBeGreaterThanOrEqual(2);
});
