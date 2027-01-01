import { effect, signal, untracked } from "nsh";
import { expect, test } from "nsh/test";
import { AudioVisualizer, type AudioVisualizerModule, type VisualSample } from "toneply-native";
import { firstPlay, type Track } from "../media";
import { observeAudio, type AudioFrame } from "./visualizer";

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const sample = { waveform: [-0.4, 0.1], spectrum: [0.2], rms: 0.3 };
function fixture() {
  const playing = signal(false), track = signal<Track | undefined>(firstPlay), time = signal(2);
  const visible = signal(true);
  const paths: string[] = [], ended: number[] = [], published: (AudioFrame | undefined)[] = [];
  const pulls: { token: number; position: number; complete: (result: VisualSample | null) => void }[] = [];
  const native: AudioVisualizerModule = {
    begin: path => paths.push(path),
    end: token => { ended.push(token); },
    sample: (token, position) => new Promise(complete => { pulls.push({ token, position, complete }); }),
  };
  const player = { playing, track, estimatedTime: time };
  const files = {
    visualizerPath(id: string) {
      if (id !== "local:missing") return "/private/" + id + (id === "local:unsupported" ? ".m4a" : ".FLAC");
    },
  };
  effect(() => {
    if (visible()) return untracked(() => observeAudio(player, files, frame => published.push(frame), native));
  });
  return { playing, track, time, visible, paths, pulls, ended, published };
}

test("analysis follows playback through an untracked host subscription and stops while hidden", async () => {
  const { playing, track, visible, paths, pulls, ended, published } = fixture();
  await settle();
  expect(paths).toEqual([]);
  playing.set(true);
  await settle();
  expect(paths).toEqual([""]);
  expect(pulls.length).toBe(1);
  pulls[0].complete({ ...sample, path: "/never-forward-this" } as VisualSample);
  await settle();
  expect(published).toEqual([{ position: 2, ...sample }]);
  playing.set(false);
  await settle();
  expect(ended).toEqual([1]);
  expect(published.at(-1)).toBe(undefined);
  playing.set(true);
  track.set({ ...firstPlay, id: "local:2" });
  await settle();
  expect(paths.at(-1)).toBe("/private/local:2.FLAC");
  visible.set(false);
  await settle();
  expect(ended.at(-1)).toBe(paths.length);
  pulls.at(-1)!.complete(sample);
  await settle();
  expect(published.at(-1)).toBe(undefined);
});

test("seeks and late results cannot leak old samples across songs or cloud playback", async () => {
  const { playing, track, visible, time, paths, pulls, ended, published } = fixture();
  playing.set(true);
  await settle();
  time.set(33);
  pulls[0].complete(sample);
  await settle();
  expect(published.filter(Boolean)).toEqual([]);
  track.set({ ...firstPlay, id: "local:1" });
  await settle();
  expect(ended).toEqual([1]);
  const old = pulls.at(-1)!;
  expect(old.position).toBe(33);
  track.set({ ...firstPlay, id: "netease:123" });
  await settle();
  old.complete(sample);
  track.set({ ...firstPlay, id: "local:missing" });
  await settle();
  track.set({ ...firstPlay, id: "local:unsupported" });
  await settle();
  expect(ended).toEqual([1, 2]);
  expect(paths).toEqual(["", "/private/local:1.FLAC"]);
  expect(published.filter(Boolean)).toEqual([]);
  visible.set(false);
});

test("an unavailable decoder releases its token without affecting playback", async () => {
  const { playing, visible, pulls, ended, published } = fixture();
  playing.set(true);
  await settle();
  pulls[0].complete(null);
  await settle();
  expect(playing()).toBe(true);
  expect(ended).toEqual([1]);
  expect(published).toEqual([undefined]);
  visible.set(false);
  await settle();
  expect(ended).toEqual([1]);
});

test("bundled audio bridge resolves demo at a requested time", async () => {
  const token = AudioVisualizer.begin("");
  expect(token > 0).toBe(true);
  try {
    const frame = await AudioVisualizer.sample(token, 0.22);
    expect(frame?.waveform.length).toBe(64);
    expect(frame?.spectrum.length).toBe(24);
    expect((frame?.rms ?? 0) > 0.001).toBe(true);
  } finally { AudioVisualizer.end(token); }
});
