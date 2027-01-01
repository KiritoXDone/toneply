#!/bin/sh
# Native macOS grant and playback checks. Only the generated silent fixtures are dropped.
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"
nsh=${NSH:-.tools/nsh/bin/nsh}
if ! [ -x "$nsh" ]; then nsh=$(command -v nsh); fi
case "$nsh" in /*) ;; *) nsh="$root/$nsh" ;; esac
if [ -x .tools/typescript/lib/tsc ]; then export NSH_TSC="$root/.tools/typescript/lib/tsc"; fi
if [ -d .nsh/cargo/registry ]; then export CARGO_HOME="${CARGO_HOME:-$root/.nsh/cargo}"; fi
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$root/target}"
command -v ffmpeg >/dev/null || { echo 'ffmpeg is required to synthesize silence' >&2; exit 1; }

work=$(mktemp -d "${TMPDIR:-/tmp}/toneply-stage.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
trap 'exit 1' HUP INT TERM
mkdir -p "$work/ext/toneply-native" "$work/tests" "$work/media"
cp -R ext/toneply-native/src ext/toneply-native/icons ext/toneply-native/Cargo.toml "$work/ext/toneply-native/"
if [ -f ext/toneply-native/Cargo.lock ]; then cp ext/toneply-native/Cargo.lock "$work/ext/toneply-native/"; fi
cp tsconfig.json "$work/"
cp tests/StageProbe.tsx "$work/tests/"
cd "$work"
cat >nsh.json <<'MANIFEST'
{
  "name": "Toneply Staging Probe", "id": "io.github.kiritoxdone.toneply.stagingprobe",
  "version": "0.1.0", "dependencies": { "toneply-native": { "path": "ext/toneply-native" } },
  "capabilities": {
    "windows": { "kinds": ["normal"] }, "audio": true,
    "fs": { "read": ["${dataDir}"], "write": ["${dataDir}"] }
  }
}
MANIFEST
cat >App.tsx <<'APP'
import { mount } from "nsh";
import { StageProbe } from "./tests/StageProbe";
mount(StageProbe);
APP

# The 400 s PCM file exceeds NSH's 64 MiB readFile limit. The larger file is sparse.
ffmpeg -nostdin -v error -f lavfi -i anullsrc=r=44100:cl=stereo -t 400 -c:a pcm_s16le media/large.wav
mkfile -n 1073741825 media/oversize.wav
for ext in wav flac mp3 m4a aac caf aif aiff; do
  case "$ext" in
    aif)  set -- -f aiff -c:a pcm_s24be ;;
    aiff) set -- -f aiff -c:a pcm_s16be ;;
    m4a)  set -- -c:a alac ;;
    *)    set -- ;;
  esac
  ffmpeg -nostdin -v error -f lavfi -i anullsrc=r=44100:cl=stereo -t 90 "$@" "media/静音 #$ext.$ext"
done

# Locally synthesized reference media. Exercise ID3, Vorbis comments and
# MPEG-4 tags without ever requesting a track from a streaming service.
ffmpeg -nostdin -v error -f lavfi -i "color=c=teal:s=780x520" -frames:v 1 media/art.png
for ext in mp3 flac m4a; do
  case "$ext" in
    mp3) set -- -c:a libmp3lame -id3v2_version 3 ;;
    flac) set -- -c:a flac ;;
    m4a) set -- -c:a aac ;;
  esac
  ffmpeg -nostdin -v error -f lavfi -i anullsrc=r=44100:cl=stereo -i media/art.png \
    -map 0:a -map 1:v -t 2 "$@" -c:v copy -disposition:v:0 attached_pic \
    -metadata title="听一阵风" -metadata artist="叠音" -metadata album="相册" "media/tagged.$ext"
done

"$nsh" --offline check
# The NSH 0.12 steps runner has an independent 30-second deadline.
# Split the real-time playback checks to leave headroom for a slower host.
for group in large tags "wav flac mp3 m4a" "aac caf aif aiff"; do
  "$nsh" --offline test App.tsx --target macos --headless -v <<STEPS
const group = "$group";
const names = group === "tags" ? ["tagged.flac", "tagged.mp3", "tagged.m4a"] :
  group === "large" ? ["large.wav", "oversize.wav"] :
  group.split(" ").map(ext => "静音 #" + ext + "." + ext);
const urls = names.map(name => new URL("../../media/" + encodeURIComponent(name), import.meta.url).href);
await app.dropFiles("id:drop", urls);
await app.waitUntil(() => app.texts().some(line => /PASS|FAIL/.test(line)), { timeout: 27000 });
console.log(group, app.texts().join(" "));
if (!app.texts().some(line => line.startsWith("PASS"))) throw Error(app.texts().join(" "));
STEPS
done
