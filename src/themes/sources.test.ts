import { expect, test } from "nsh/test";
import { firstPlay, type Track } from "../media";
import type { MusicSource } from "../source";
import { sourceScreen } from "./sources";

const track: Track = { ...firstPlay, id: "origin-open:PRIVATE" };
const source = (key: string): MusicSource => ({ runtime: "sources", key, name: "来源 " + key });

test("the sources topic copies only bounded public facts, including playing and browsing sources", () => {
  const active = source("browse");
  const origin: MusicSource = {
    ...source("origin"), name: "音源", description: "PRIVATE",
    qualities: [{ id: "studio", label: "PRIVATE" }],
    permissions: { network: [{ host: "PRIVATE", pathPrefix: "/PRIVATE", methods: ["GET"] }] },
    get account(): never { throw Error("Never inspect an account"); },
    async resolve() { throw Error("Never resolve media"); },
    async findLyrics() { throw Error("Never request lyrics"); },
    actions: {
      async comments() { throw Error("Never fetch comments"); },
      async signIn() { throw Error("Never sign in"); },
      async like() { throw Error("Never edit cloud data"); },
    },
  };
  const items = Array.from({ length: 40 }, (_, index) => source("s" + index)).concat(active, origin);
  const directory = { list: () => items, active: () => active, isEnabled: (key: string) => key === "origin" || key === "browse" };
  const metadata = { format: "FLAC", quality: "studio", sampleRate: 96000, bitDepth: 24, bitrate: 2000000,
    url: "https://PRIVATE", expiresAt: 123456789, headers: { authorization: "PRIVATE" } };
  const snapshot = sourceScreen(directory, track, metadata, true);
  expect(snapshot.sources).toHaveLength(16);
  expect(snapshot.sources[0]).toEqual({ key: "origin", name: "音源", enabled: true, active: false,
    capabilities: ["playback", "quality", "lyrics", "comments"] });
  expect(snapshot.sources[1]).toEqual({ key: "browse", name: "来源 browse", enabled: true, active: true, capabilities: [] });
  expect(snapshot.sources[2].enabled).toBe(false);
  metadata.format = "PRIVATE";
  expect(snapshot.stream).toEqual({ source: "origin", quality: "studio", format: "FLAC", preview: true, live: false,
    sampleRate: 96000, bitDepth: 24, bitrate: 2000000 });
  expect(JSON.stringify(snapshot)).not.toContain("PRIVATE");
  expect(Object.isFrozen(snapshot.sources)).toBe(true);
  expect(Object.isFrozen(snapshot.sources[0].capabilities)).toBe(true);
  expect(Object.isFrozen(snapshot.stream)).toBe(true);
});

test("missing, disabled and local sources expose no media details, and unsafe labels fall back to the key", () => {
  let enabled = false;
  const items = [
    { ...source("origin"), name: "https://PRIVATE" }, { ...source("other"), name: "/PRIVATE/recording" },
    { ...source("third"), name: "a".repeat(47) + "🌊".repeat(12) }, source("constructor"), source("local"),
  ];
  const directory = { list: () => items, active: () => undefined, isEnabled: () => enabled };
  const stream = { quality: "PRIVATE?token", format: "/PRIVATE", sampleRate: NaN, bitDepth: -1, live: true };
  expect(sourceScreen(directory, track, stream, false).stream).toBeUndefined();
  enabled = true;
  expect(sourceScreen(directory, firstPlay, stream, false).stream).toBeUndefined();
  expect(sourceScreen(directory, { ...track, id: "absent:5" }, stream, false).stream).toBeUndefined();
  const snapshot = sourceScreen(directory, track, stream, false);
  expect(snapshot.sources.map(item => item.name)).toEqual(["origin", "other", "a".repeat(47)]);
  expect(JSON.parse(JSON.stringify(snapshot.stream))).toEqual({ source: "origin", preview: false, live: true });
  expect(JSON.stringify(snapshot)).not.toContain("PRIVATE");
});
