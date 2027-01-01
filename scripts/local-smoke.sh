#!/bin/sh
# macOS, NSH and ffmpeg. The AppKit host gets only the files in the drop.
set -eu
ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"
NSH=${NSH:-.tools/nsh/bin/nsh}
if ! [ -x "$NSH" ]; then NSH=$(command -v nsh); fi
case "$NSH" in /*) ;; *) NSH="$ROOT/$NSH" ;; esac
if [ -x "$ROOT/.tools/typescript/lib/tsc" ]; then
  export NSH_TSC="${NSH_TSC:-$ROOT/.tools/typescript/lib/tsc}"
fi
command -v ffmpeg >/dev/null || { echo "ffmpeg is required to generate silent fixtures" >&2; exit 1; }
WORK=$(mktemp -d "${TMPDIR:-/tmp}/toneply-local.XXXXXXXX")
trap 'rm -rf -- "$WORK"' EXIT
trap 'exit 1' INT TERM HUP
mkdir -p "$WORK/src" "$WORK/tests" "$WORK/assets/FirstPlay" "$WORK/media"
cp tsconfig.json "$WORK/"
cp tests/LocalProbe.tsx "$WORK/tests/"
cp src/local.ts src/lyrics.ts src/media.ts src/playback.ts src/queue.ts src/audioSource.ts "$WORK/src/"
cd "$WORK"
cat > nsh.json <<'MANIFEST'
{
  "name": "Toneply Local Probe", "id": "io.github.kiritoxdone.toneply.local-probe",
  "version": "0.1.0", "application": { "quitMode": "platform" },
  "capabilities": { "application": true, "windows": { "kinds": ["normal"] }, "audio": true }
}
MANIFEST
cat > App.tsx <<'APP'
import { mount } from "nsh";
import { LocalProbe } from "./tests/LocalProbe";
mount(LocalProbe);
APP

# Deliberately exercise Unicode, a space and a literal # in every dropped URI.
# Each album gets a different cover width and distinct translated cues.
width=40
for ext in wav flac mp3 m4a aac caf aif aiff; do
  stem="media/静音 #$ext"
  case "$ext" in
    aif)  set -- -f aiff -c:a pcm_s24be ;;
    aiff) set -- -f aiff -c:a pcm_s16be ;;
    m4a)  set -- -c:a alac ;;
    *)    set -- ;;
  esac
  ffmpeg -nostdin -v error -f lavfi -i anullsrc=r=44100:cl=stereo -t 10 "$@" "$stem.$ext"
  ffmpeg -nostdin -v error -f lavfi -i "color=c=0xED694F:s=${width}x40" -frames:v 1 -threads 1 "$stem.png"
  width=$((width + 2))
  cat > "$stem.lrc" <<LRC
[00:00.00]$ext A
[00:01.50]$ext B
[00:02.50]$ext C
[00:04.00]$ext D
LRC
  cat > "$stem.zh.lrc" <<LRC
[00:00.08]$ext 甲
[00:01.58]$ext 乙
[00:02.58]$ext 丙
[00:04.08]$ext 丁
LRC
done
# Resolve Playback's built-in asset imports with test data only.
cp "media/静音 #mp3.mp3" assets/FirstPlay/tide.mp3
cp "media/静音 #mp3.lrc" assets/FirstPlay/tide.lrc
"$NSH" --offline check
"$NSH" --offline test App.tsx --target macos --headless --release <<'STEPS'
const formats = ["wav", "flac", "mp3", "m4a", "aac", "caf", "aif", "aiff"];
// NSH writes this steps module to <project>/.nsh/test/.
const paths = formats.flatMap(ext => [ext, "png", "lrc", "zh.lrc"].map(suffix =>
  new URL("../../media/" + encodeURIComponent("静音 #" + ext + "." + suffix), import.meta.url).href));
await app.dropFiles("id:drop", paths);
async function stage(name) {
  await app.waitUntil(() => app.windowIds().length > 0 &&
    app.texts().some(text => text === name || text.startsWith("FAIL")), { timeout: 20000 });
  if (!app.texts().includes(name)) throw Error(app.texts().join(" "));
}
await stage("CLOSE");
await app.window("main").pressClose();
await app.wait(150);
if (app.windowIds().length) throw Error("Main window did not close");
await stage("PASS");
if (app.windowIds().join() !== "main") throw Error("Main window did not reopen");
console.log(app.texts().join(" "));
STEPS
