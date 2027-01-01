import { expect, test } from "nsh/test";
import { isolatedSource } from "./sourceAdapter";
import { requested, type SourcePolicy } from "./sourceData";
import { SourceRuntime } from "./sourceRuntime";
import { SourceSession } from "./sourceSession";
import type { Track } from "./media";
import type { MusicSource } from "./source";

const signal = () => new AbortController().signal;
const url = "https://api.first.test/v1/audio";
const digest = "f".repeat(64);
const permissions = {
  storage: true,
  network: [{ host: "api.first.test", pathPrefix: "/v1/", methods: ["GET"] }],
} as const;
const track: Track = { id: "first:1", title: "示例", artist: "示例", album: "", duration: 10 };
function session(fields: Partial<MusicSource> = {}, portable = false) {
  const source: MusicSource = { runtime: "sources", name: "示例", key: "first", ...fields };
  const runtime = new SourceRuntime(source.key, {});
  const result = new SourceSession(source, runtime, portable ? digest : undefined);
  result.restore(2);
  result.enabled.set(true);
  result.resume();
  return result;
}
function pending<T>() {
  let finish!: (value: T) => void;
  const promise = new Promise<T>(resolve => { finish = resolve; });
  return { promise, finish };
}

test("session restoration binds grants and quality to the requested capabilities, build and package digest", () => {
  const first = session({ permissions, qualities: [{ id: "hq", label: "高" }] }, true);
  const other = session({ key: "other", permissions }, true);
  const approval: SourcePolicy = { build: 2, digest, grants: ["network", "devices"], quality: "hq" };
  first.restore(2, approval);
  expect(first.policy()).toEqual({ ...approval, grants: ["network"] });
  expect(first.runtime.allows(url)).toBe(true);
  expect(other.runtime.allows(url)).toBe(false);
  first.grant("cloud", true);
  expect(first.allows("cloud")).toBe(false);
  first.quality("unknown");
  expect(first.policy().quality).toBe("hq");
  first.quality();
  expect(first.policy().quality).toBeUndefined();
  for (const patch of [{ build: 1 }, { digest: "b".repeat(64) }, { digest: undefined }]) {
    first.restore(2, { ...approval, ...patch });
    expect(first.policy().grants).toEqual([]);
    expect(first.policy().quality).toBeUndefined();
    expect(first.runtime.allows(url)).toBe(false);
  }
  first.dispose();
  other.dispose();
});

test("the optional host services stay scoped, revocable and unavailable while the session is paused", async () => {
  const records = new Map<string, string>();
  const runtime = new SourceRuntime("first", {}, {
    fetch: async () => Response.json({ ok: true }),
    storage: {
      async getItem(key) { return records.get(key) ?? null; },
      async setItem(key, value) { records.set(key, value); },
      async removeItem(key) { records.delete(key); },
    },
  });
  const first = new SourceSession({ runtime: "sources", key: "first", name: "示例", permissions }, runtime);
  first.restore(2);
  const services = first.services();
  expect(Object.isFrozen(services)).toBe(true);
  expect(Object.keys(services).sort()).toEqual(["get", "remove", "request", "set"]);
  await expect(first.invoke(signal(), async () => true)).rejects.toMatchObject({ reason: "missing" });
  first.enabled.set(true);
  await expect(first.invoke(signal(), async () => true)).rejects.toMatchObject({ reason: "offline" });
  first.resume();
  await expect(services.request({ url })).rejects.toThrow();
  first.grant("network", true);
  expect(await services.request({ url })).toEqual({ status: 200, data: { ok: true } });
  await expect(services.request({ url: "https://api.first.test/elsewhere" })).rejects.toThrow();
  await expect(services.get("color")).rejects.toThrow();
  first.grant("storage", true);
  await services.set("color", "red");
  first.grant("network", false);
  await expect(services.request({ url })).rejects.toThrow();
  expect(await services.get("color")).toBe("red");
  first.pause();
  await expect(services.remove("color")).rejects.toThrow();
  first.resume();
  expect(await services.get("color")).toBe("red");
  await services.remove("color");
  expect(await services.get("color")).toBe(null);
  first.dispose();
  await expect(services.get("color")).rejects.toThrow();
});

test("cloud writes, account actions and device controls enforce independent consent and source-qualified track IDs", async () => {
  const calls: string[] = [];
  const first = session({ requiresAccount: ["like", "stream"], actions: {
    async signIn() { calls.push("signIn"); return { name: "访客", privateToken: "PRIVATE" }; },
    async signOut() { calls.push("signOut"); },
    async like({ id }) { calls.push("like " + id); },
    async addToPlaylist({ trackId }) { calls.push("add " + trackId); },
    async remotePlay({ trackId }) { calls.push("play " + trackId); },
    async setSetting() { calls.push("settings"); },
  }, async resolve() { return { url: "toneply:sample" }; } });
  const like = (user: boolean, id = track.id) => first.run("like", { id, on: true }, signal(), user);
  const play = (user: boolean, trackId = track.id) =>
    first.run("remotePlay", { trackId, position: 0 }, signal(), user);
  expect(requested(first.source)).toEqual(["cloud", "devices"]);
  await expect(first.run("profile", {}, signal(), true)).rejects.toMatchObject({ reason: "unavailable" });
  await expect(first.run("signIn", {}, signal(), false)).rejects.toMatchObject({ reason: "denied" });
  await expect(first.run("setSetting", { key: "a", value: "b" }, signal(), false)).rejects.toMatchObject({ reason: "denied" });
  await expect(like(true)).rejects.toMatchObject({ reason: "denied" });
  first.grant("cloud", true);
  await expect(like(true)).rejects.toMatchObject({ reason: "signIn" });
  await expect(first.resolve(track, signal())).rejects.toMatchObject({ reason: "signIn" });
  expect(calls).toEqual([]);
  expect((await first.run("signIn", {}, signal(), true)).name).toBe("访客");
  expect(first.connected()).toBe(true);
  expect(JSON.stringify(first.profile())).not.toContain("PRIVATE");
  await expect(like(false)).rejects.toMatchObject({ reason: "denied" });
  await expect(play(true)).rejects.toMatchObject({ reason: "denied" });
  first.grant("devices", true);
  await expect(play(false)).rejects.toMatchObject({ reason: "denied" });
  for (const id of ["second:1", "second-open:1", "local:1", "first:01"]) {
    await expect(like(true, id)).rejects.toMatchObject({ reason: "unmatched" });
    await expect(play(true, id)).rejects.toMatchObject({ reason: "unmatched" });
    await expect(first.run("addToPlaylist", { id: "list", trackId: id }, signal(), true))
      .rejects.toMatchObject({ reason: "unmatched" });
  }
  await like(true);
  first.grant("cloud", false);
  await expect(like(true)).rejects.toMatchObject({ reason: "denied" });
  await play(true, "first-open:1");
  await first.run("signOut", {}, signal(), true);
  expect(first.connected()).toBe(false);
  expect(calls).toEqual(["signIn", "like first:1", "play first-open:1", "signOut"]);
  first.dispose();
});

test("revoking a write or pausing one session stops stale replies without cancelling a second session", async () => {
  const write = pending<void>(), read = pending<{ name: string }>(), second = pending<number>();
  const requests: AbortSignal[] = [];
  const first = session({ actions: {
    async like(_, signal) { requests.push(signal); return write.promise; },
    async profile(_, signal) { requests.push(signal); return read.promise; },
  } });
  const other = session({ key: "other" });
  first.grant("cloud", true);
  const posted = first.run("like", { id: track.id, on: true }, signal(), true);
  const profile = first.run("profile", {}, signal(), false);
  const unrelated = other.invoke(signal(), async request => { requests.push(request); return second.promise; });
  first.grant("cloud", false);
  await expect(posted).rejects.toMatchObject({ name: "AbortError" });
  expect(requests.map(request => request.aborted)).toEqual([true, false, false]);
  first.pause();
  await expect(profile).rejects.toMatchObject({ name: "AbortError" });
  expect(requests.map(request => request.aborted)).toEqual([true, true, false]);
  first.resume();
  write.finish();
  read.finish({ name: "stale" });
  second.finish(42);
  expect(await unrelated).toBe(42);
  expect(first.profile()).toBeUndefined();
  first.dispose();
  other.dispose();
});

test("stream URLs and quality are validated before returning a minimal copy to the player", async () => {
  let address = url;
  const calls: (string | undefined)[] = [];
  const source: Partial<MusicSource> = {
    permissions, qualities: [{ id: "hq", label: "高" }],
    async resolve(_, __, quality) {
      calls.push(quality);
      return { url: address, quality, bitrate: 320000, headers: { authorization: "PRIVATE" } };
    },
  };
  const portable = session(source, true);
  await expect(portable.resolve(track, signal(), "unknown")).rejects.toMatchObject({ reason: "unavailable" });
  await expect(portable.resolve({ ...track, id: "second:1" }, signal())).rejects.toThrow();
  expect(calls).toEqual([]);
  await expect(portable.resolve(track, signal())).rejects.toMatchObject({ reason: "denied" });
  portable.grant("network", true);
  expect(await portable.resolve(track, signal(), "hq")).toEqual({ url, quality: "hq", bitrate: 320000 });
  address = "https://api.first.test/v10/ungranted";
  await expect(portable.resolve(track, signal())).rejects.toMatchObject({ reason: "denied" });
  portable.grant("network", false);
  address = "toneply:sample";
  expect((await portable.resolve(track, signal())).url).toBe(address);
  const native = session(source);
  for (address of ["file:///PRIVATE", "toneply:other", "data:,PRIVATE", "blob:test", "http://api.first.test/",
    "https://user@api.first.test/", "https://api.first.test:81/", "https://api.first.test/#PRIVATE"]) {
    await expect(native.resolve(track, signal())).rejects.toMatchObject({ reason: "format" });
  }
  portable.dispose();
  native.dispose();
});

test("source home and saved rows strip provider-private fields and reject tracks from another catalog", async () => {
  const metadata = { ...track, url: "https://api.first.test/v1/PRIVATE", token: "PRIVATE" };
  const current = session({ actions: {
    async home() {
      return { title: "首页", token: "PRIVATE", sections: [{ title: "推荐", tracks: [metadata], session: "PRIVATE" }] };
    },
    async liked() { return { rows: [metadata], more: true, nextOffset: 3, token: "PRIVATE" }; },
    async recent() { return { rows: [{ ...track, id: "other:1" }] }; },
  } });
  const home = await current.run("home", {}, signal(), false);
  const liked = await current.run("liked", { offset: 0 }, signal(), false);
  expect(home.sections[0].tracks?.[0]).toEqual(track);
  expect(liked).toEqual({ rows: [track], more: true, nextOffset: 3 });
  expect(JSON.stringify({ home, liked })).not.toContain("PRIVATE");
  await expect(current.run("recent", { offset: 0 }, signal(), false)).rejects.toThrow();
  current.dispose();
});

test("a portable session forgets a profile when an interrupted guest loses its private closure", async () => {
  const runtime = new SourceRuntime("first", {});
  const source = isolatedSource({
    key: "first", name: "示例", format: "toneply.source", api: "1.0", version: "0.1.0", build: 2,
    operations: ["signIn", "profile", "like"], requiresAccount: ["like"],
    code: `(() => {
      let name;
      return ({ operation }) => {
        if (operation === "signIn") name = "示例";
        if (operation === "like") throw Error("PRIVATE");
        return {result: {value: name ? {name} : null}};
      };
    })()`,
  }, runtime);
  const current = new SourceSession(source, runtime, digest);
  current.restore(2);
  current.enabled.set(true);
  current.resume();
  current.grant("cloud", true);
  try {
    await current.run("signIn", {}, signal(), true);
    expect(current.connected()).toBe(true);
    await expect(current.run("like", { id: track.id, on: true }, signal(), true)).rejects.toMatchObject({ reason: "network" });
    expect(current.connected()).toBe(false);
    expect(await current.run("profile", {}, signal(), false)).toBe(null);
    await expect(current.run("like", { id: track.id, on: true }, signal(), true)).rejects.toMatchObject({ reason: "signIn" });
  } finally { current.dispose(); }
});
