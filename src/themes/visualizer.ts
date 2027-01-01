import { computed, effect, untracked } from "nsh";
import { AudioVisualizer, type AudioVisualizerModule } from "toneply-native";
import type { Screen } from "../../templates/theme/sdk";
import type { Playback } from "../playback";
import type { LocalSession } from "../local";
import { firstPlay, isCloudTrack } from "../media";

export type AudioFrame = Readonly<NonNullable<Screen["audio"]>>;

// The host owns a single subscription and shares only its measured numbers.
// Pausing, hiding the last consumer or leaving a local song closes the reader.
export function observeAudio(
  player: Pick<Playback, "track" | "playing" | "estimatedTime">,
  files: Pick<LocalSession, "visualizerPath">,
  publish: (frame: AudioFrame | undefined) => void,
  native: AudioVisualizerModule = AudioVisualizer,
): () => void {
  const source = computed(() => {
    if (!player.playing()) return;
    const track = player.track();
    if (!track || isCloudTrack(track)) return;
    if (track.id === firstPlay.id) return "";
    const path = files.visualizerPath(track.id);
    if (path && /\.(mp3|flac|wav|aiff?)$/i.test(path)) return path;
  });
  let disposed = false;
  let stop: (() => void) | undefined;
  effect(() => {
    if (disposed) return;
    const path = source();
    if (path === undefined) return;
    let token: number;
    try { token = native.begin(path); }
    catch { return; }
    if (!token) return;
    let closed = false, previous = -1;
    let timer: number | undefined;
    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      native.end(token);
      stop = undefined;
      publish(undefined);
    };
    stop = close;

    // One pull at a time, capped at 15 Hz even when decoding is very fast.
    // Reject a completed request after a seek or a delayed host turn.
    const pull = async () => {
      if (closed) return;
      const started = performance.now();
      const position = player.estimatedTime();
      if (position !== previous) {
        let result;
        try { result = await native.sample(token, position); }
        catch { return close(); }
        if (closed || source() !== path) return;
        if (!result) return close();
        if (Math.abs(player.estimatedTime() - position) < 0.15) {
          previous = position;
          const { waveform, spectrum, rms } = result;
          publish({ position, waveform, spectrum, rms });
        } else publish(undefined);
      }
      const elapsed = performance.now() - started;
      if (!closed) timer = setTimeout(pull, Math.max(0, Math.ceil(1000 / 15 - elapsed)));
    };
    untracked(() => void pull());
    return close;
  });
  return () => {
    disposed = true;
    stop?.();
  };
}
