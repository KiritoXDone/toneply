import { expect, open, test } from "nsh/test";
import { SourceError } from "../src/audioSource";
import { decodeState, encodeState, initialState } from "../src/library";
import type { Track } from "../src/media";
import { Plugins } from "../src/plugins";
import type { MusicSource, SourceHost } from "../src/source";
import type { ExtensionInfo, ExtensionsModule } from "nsh/extensions";

function hostWith(sources: MusicSource[]) {
  const infos: ExtensionInfo[] = sources.map(source => ({
    id: "io.github.kiritoxdone.toneply." + source.key,
    name: source.name,
    version: "1.0.0",
    build: 2,
    api: "1.0",
    state: "running",
    builtin: false,
    capabilities: {},
  } as unknown as ExtensionInfo));
  const runtime = {
    list: () => infos,
    activate: async (api: SourceHost) => {
      for (const source of sources) api.register(source);
      return infos.map(info => ({ id: info.id, ok: true }));
    },
    install: async () => { throw Error("unused"); },
    uninstall: async () => {},
  } as unknown as ExtensionsModule;
  const plugins = new Plugins({
    enabled: () => true,
    settings: () => false,
    selected: () => {},
    changed: () => {},
    switched: () => {},
  }, runtime);
  return plugins;
}

const targetTrack: Track = {
  id: "alpha:10",
  title: "夜曲",
  artist: "周杰伦",
  album: "十一月的萧邦",
  duration: 226,
};

test("resolveFallback uses findStream first and falls back to searchSongs + resolve while skipping previews", async () => {
  const calls: string[] = [];
  const alpha: MusicSource = {
    runtime: "sources", key: "alpha", name: "甲音源",
    resolve: async () => { throw new SourceError("unavailable"); },
  };
  const previewOnly: MusicSource = {
    runtime: "sources", key: "beta", name: "乙音源",
    findStream: async () => {
      calls.push("beta:findStream");
      return { url: "https://beta.example.com/clip.mp3", preview: { start: 0, end: 30 } };
    },
  };
  const searchable: MusicSource = {
    runtime: "sources", key: "gamma", name: "丙音源",
    catalog: {
      searchSongs: async query => {
        calls.push("gamma:search:" + query);
        return [
          { id: "gamma:1", title: "夜曲 (Live)", artist: "周杰伦", album: "演唱会", duration: 226 },
          { id: "gamma:2", title: "夜曲", artist: "周杰伦", album: "十一月的萧邦", duration: 227 },
        ];
      },
    },
    resolve: async track => {
      calls.push("gamma:resolve:" + track.id);
      return { url: "https://gamma.example.com/full.flac", format: "flac" };
    },
  };

  const plugins = hostWith([alpha, previewOnly, searchable]);
  await plugins.start("alpha", { enabled: ["alpha", "beta", "gamma"], isolated: [], access: {} });
  plugins.networkChanged();

  const stream = await plugins.resolveFallback(targetTrack, new AbortController().signal, {
    order: ["beta", "gamma"],
  });
  expect(stream).toEqual({
    url: "https://gamma.example.com/full.flac",
    format: "flac",
    source: "gamma",
  });
  expect(calls).toEqual([
    "beta:findStream",
    "gamma:search:夜曲 周杰伦",
    "gamma:resolve:gamma:2",
  ]);
  plugins.dispose();
});

test("resolveFallback prefers local matches and supports custom findStream sources without spoofing source key", async () => {
  const custom: MusicSource = {
    runtime: "sources", key: "delta", name: "丁解析源",
    findStream: async () => ({
      url: "https://delta.example.com/track.mp3",
      format: "mp3",
      // A plugin trying to spoof another source key must be overwritten by the host.
      source: "alpha",
    }),
  };
  const alpha: MusicSource = {
    runtime: "sources", key: "alpha", name: "甲音源",
    resolve: async () => { throw new SourceError("unavailable"); },
  };
  const plugins = hostWith([alpha, custom]);
  await plugins.start("alpha", { enabled: ["alpha", "delta"], isolated: [], access: {} });
  plugins.networkChanged();

  const localHit = await plugins.resolveFallback(targetTrack, new AbortController().signal, {
    order: ["local", "delta"],
    localTracks: [{ id: "local:7", title: "夜曲", artist: "周杰伦", album: "十一月的萧邦", duration: 226 }],
  });
  expect(localHit).toEqual({ url: "toneply:local:local:7", source: "local" });

  const remoteHit = await plugins.resolveFallback(targetTrack, new AbortController().signal, {
    order: ["delta"],
  });
  expect(remoteHit).toEqual({
    url: "https://delta.example.com/track.mp3",
    format: "mp3",
    source: "delta",
  });
  plugins.dispose();
});

test("streamFallback and fallbackSources preferences persist and sanitize cleanly", () => {
  const state = initialState();
  state.preferences.streamFallback = true;
  state.preferences.fallbackSources = ["local", "qqmusic", "bad key!", "kugou", "qqmusic"];
  const decoded = decodeState(encodeState(state));
  expect(decoded.preferences.streamFallback).toBe(true);
  expect(decoded.preferences.fallbackSources).toEqual(["local", "qqmusic", "kugou"]);
});

test("Settings toggles stream fallback and reorders fallback priority persistently", async () => {
  const state = initialState();
  state.preferences.source = "alpha";
  state.preferences.sources = { enabled: ["alpha", "beta"], isolated: [], access: {} };
  const app = await open("./AggregateSearch.tsx", {
    platform: "windows", width: 1230, height: 798, clock: {}, reducedMotion: true,
    network: {}, storage: { "toneply.v1": encodeState(state) },
  });
  await app.press("id:settings");
  expect(app.accessibility("id:stream-fallback")?.checked).toBe("false");
  expect(app.layout("id:fallback-order")).toBe(null);

  await app.press("id:stream-fallback");
  expect(app.accessibility("id:stream-fallback")?.checked).toBe("true");
  expect(app.layout("id:fallback-order")).not.toBe(null);
  expect(app.accessibility("id:fallback-source-local")?.checked).toBe("true");

  await app.press("id:fallback-source-local");
  expect(app.accessibility("id:fallback-source-local")?.checked).toBe("false");
  await app.clock!.fastForward(400);
  const saved = decodeState(app.storage()["toneply.v1"]);
  expect(saved.preferences.streamFallback).toBe(true);
  expect(saved.preferences.fallbackSources).not.toContain("local");

  await app.press("id:fallback-reset-order");
  expect(app.accessibility("id:fallback-source-local")?.checked).toBe("true");
  app.dispose();
});
