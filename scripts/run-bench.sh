#!/bin/sh
# Run exactly one existing, isolated macOS release build. Every invocation
# produces a new data set. The sampler never activates the app or changes system volume.
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"
scenario=${1:-background}
format=${2:-flac}
case "$format" in flac|m4a|mp3) ;; *) echo 'Expected flac, m4a or mp3' >&2; exit 2;; esac
variant=$format
duration=247
warmup=67
samples=180
options=-i
set --
case "$scenario" in
  host|host-window|audio|audio-window|session|session-window|tray|tray-window) variant=baseline-$format ;;
  tray-window-paused) variant=baseline-$format; duration=309; warmup=129 ;;
  audio-energy|background-energy) variant=$scenario-$format; duration=667; samples=600 ;;
  foreground|lyrics|mini|minimized|hidden) options=-di ;;
  background) ;;
  stream-background|stream-lyrics|stream-foreground|stream-paused|stream-audio|stream-tray-window|stream-tray-window-paused)
    [ "$format" = flac ] || { echo 'Stream trials require FLAC.' >&2; exit 2; }
    variant=stream-flac
    case "$scenario" in
      stream-lyrics|stream-foreground) options=-di ;;
      stream-paused) duration=309; warmup=129 ;;
      stream-audio|stream-tray-window) variant=stream-baseline-flac ;;
      stream-tray-window-paused) variant=stream-baseline-flac; duration=309; warmup=129 ;;
    esac ;;
  paused) duration=309; warmup=129 ;;
  long-pause) duration=1929; warmup=129; samples=1800 ;;
  reopen) duration=255; warmup=0; samples=$duration; options=-di ;;
  switch) duration=360; warmup=0; samples=$duration ;;
  interaction) variant=interaction-$format; duration=160; warmup=0; samples=$duration; options=-di ;;
  start-latency) variant=latency-$format; duration=100; warmup=0; samples=$duration ;;
  resume-latency) variant=latency-$format; duration=2070; warmup=0; samples=$duration ;;
  soak) duration=7250; warmup=0; samples=$duration; options=-di ;;
  *) echo 'Unknown benchmark scenario' >&2; exit 2 ;;
esac
bench="$root/.nsh/bench"
bundle="$bench/$variant/ToneplyBench.app"
[ -x .nsh/measure ] && [ -d "$bundle" ] || {
    echo 'Build the matching benchmark entry first. See docs/BENCHMARKS.md.' >&2; exit 2
}
codesign --verify --strict "$bundle"
# Store the tag in a separate directory too. Refuse to reuse a stale report.
tag="$scenario-$format-$(date -u +%Y%m%dT%H%M%S)-$$"
out="$bench/results/$tag"
report="$HOME/Library/Application Support/io.github.kiritoxdone.toneply.bench/$tag.json"
mkdir -p "$bench/results"
mkdir "$out"
[ ! -e "$report" ] || { echo 'An earlier trial has the same tag' >&2; exit 2; }
printf 'Recording %s\n' "$out"
shasum -a 256 "$bundle/Contents/Resources/nsh/bundle.nshc" "$bundle/Contents/MacOS/ToneplyBench" |
  sed 's| .*/|  |' > "$out/build.sha256"
cp "$bench/$variant/assets.sha256" "$out/assets.sha256"
{
  date -u +%FT%TZ
  sw_vers
  sysctl hw.model hw.logicalcpu hw.memsize machdep.cpu.brand_string
  printf 'format=%s scenario=%s seconds=%s warmup=%s samples=%s\n' "$format" "$scenario" "$duration" "$warmup" "$samples"
} > "$out/environment.txt"
if [ "$variant" = stream-flac ] || [ "$variant" = stream-baseline-flac ]; then
  caffeinate "$options" python3 -B tools/stream_server.py "$scenario" "$duration" "$tag" "$bundle" "$out" > "$out/processes.csv"
  python3 -B - "$report" "$out" <<'PY'
import json, sys
from pathlib import Path
out = Path(sys.argv[2])
events = json.loads(Path(sys.argv[1]).read_bytes())
events["http"] = json.loads((out / "http.json").read_bytes())
(out / "events.json").write_text(json.dumps(events, separators=(",", ":")))
PY
else
  caffeinate "$options" .nsh/measure "$bundle" "$scenario" "$duration" "$tag" "$@" > "$out/processes.csv"
  cp "$report" "$out/events.json"
fi
python3 -B tools/trial.py "$out" --warmup "$warmup" --samples "$samples" > "$out/result.json"
cat "$out/result.json"
