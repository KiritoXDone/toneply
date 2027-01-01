#!/bin/sh
# The release benchmark uses the production shell and player in its own app.
# Only startup, identity, network permissions and test assets differ.
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"
nsh=${NSH:-.tools/nsh/bin/nsh}
if ! [ -x "$nsh" ]; then nsh=$(command -v nsh); fi
case "$nsh" in /*) ;; *) nsh="$root/$nsh" ;; esac
if [ -x .tools/typescript/lib/tsc ]; then export NSH_TSC="$root/.tools/typescript/lib/tsc"; fi
format=${1:-flac}
case "$format" in flac|m4a|mp3) ;; *) echo 'Expected flac, m4a or mp3' >&2; exit 2;; esac
entry=${2:-Benchmark}
length=270
case "$entry" in
  Benchmark) variant=$format ;;
  StreamBenchmark|StreamBaseline)
    [ "$format" = flac ] || { echo 'Stream trials require the FLAC control.' >&2; exit 2; }
    if [ "$entry" = StreamBenchmark ]; then
      variant=stream-flac; entry=Benchmark
    else
      variant=stream-baseline-flac; entry=Baseline
    fi ;;
  Baseline) variant=baseline-$format ;;
  InteractionBenchmark) variant=interaction-$format ;;
  LatencyBenchmark) variant=latency-$format ;;
  EnergyBaseline) variant=audio-energy-$format; entry=Baseline; length=720 ;;
  EnergyBenchmark) variant=background-energy-$format; entry=Benchmark; length=720 ;;
  *) echo 'Unknown benchmark entry. See docs/BENCHMARKS.md.' >&2; exit 2 ;;
esac
mkdir -p .nsh/bench
# Keep one Rust workspace so a second format reuses the exact same NSH host.
dir="$root/.nsh/bench/host-project"
mkdir -p "$dir"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$root/target}"
if [ -d .nsh/cargo/registry ]; then export CARGO_HOME="${CARGO_HOME:-$root/.nsh/cargo}"; fi
xcrun clang -O2 -fobjc-arc -fblocks -Wall -Wextra -framework AppKit tools/measure.m -o .nsh/measure
mkdir -p "$dir/assets/FirstPlay" "$dir/tests" "$dir/templates/theme"
cp tsconfig.json nsh.json nsh.lock "$dir/"
cp templates/theme/sdk.ts "$dir/templates/theme/"
# Only these generated mirrors are replaced, never paths from an app argument.
for tree in src ext; do
  mkdir -p "$dir/$tree"
  rsync -a --delete --exclude target/ --exclude .nsh/ "$tree/" "$dir/$tree/"
done
cp assets/toneply.svg assets/toneply-template.svg assets/toneply-ivory.svg assets/toneply-vermilion.svg "$dir/assets/"
cp assets/FirstPlay/tide.png "$dir/assets/FirstPlay/"
# The generated project is reused between builds. Mirror the current probes
# so a retired entry point cannot remain in the TypeScript check.
rsync -a --delete --delete-excluded --include=Benchmark.tsx --include=Baseline.tsx --include=runtime.ts \
  --include=InteractionBenchmark.tsx --include=LatencyBenchmark.tsx \
  --exclude='*' tests/ "$dir/tests/"
cd "$dir"
printf 'import "./tests/%s";\n' "$entry" > App.tsx
python3 - "$format" "$entry" "$variant" <<'PY'
import json,sys,pathlib
file = pathlib.Path("nsh.json")
cfg = json.loads(file.read_text())
cfg.update(name="ToneplyBench",id="io.github.kiritoxdone.toneply.bench")
stream = sys.argv[3] in ("stream-flac", "stream-baseline-flac")
if stream:
    cfg["capabilities"]["network"] = {"http": [
        {"host": "127.0.0.1", "port": 51872, "methods": ["GET", "HEAD"], "schemes": ["http"],
         "pathPrefix": "/toneply/"}
    ]}
    cfg["capabilities"].pop("openUrl", None)
else:
    cfg["capabilities"].pop("network",None)
file.write_text(json.dumps(cfg))
# Keep window trials comparable even when someone has manually resized a
# previous benchmark. This change applies only to this isolated copy.
desktop = pathlib.Path("src/Desktop.tsx")
body = desktop.read_text()
if body.count(" restoreBounds>") != 1:
    sys.exit("Unexpected benchmark window configuration")
desktop.write_text(body.replace(" restoreBounds>", ">"))
for source in map(pathlib.Path, ["src/playback.ts", "tests/Baseline.tsx"]):
    body = source.read_text().replace("FirstPlay/tide.mp3", "FirstPlay/fixture."+sys.argv[1]+"?url")
    if stream:
        # No stream bundle may carry a local copy of the audio.
        alias = "demoAudio" if source.name == "playback.ts" else "waveform"
        line = f'import {alias} from "../assets/FirstPlay/fixture.flac?url";'
        if body.count(line) != 1:
            sys.exit("Unexpected bundled audio import in " + source.name)
        # Route the benchmark's sample identifier to the validated loopback
        # fixture. Production sources always retain HTTPS-only validation.
        url = 'Application.launch().args[2]' if source.name == "playback.ts" else '""'
        decl = 'import { Application } from "nsh";\n' if source.name == "playback.ts" else ""
        body = body.replace(line, decl + f'const {alias} = {url};')
    source.write_text(body)
def stamp(millis):
    return "%02d:%02d.%02d" % (millis//60000, millis//1000%60, millis//10%100)
with open("assets/FirstPlay/tide.lrc","w",encoding="utf-8") as out:
    for i in range(60):
        start = i*4500
        text = "".join("<"+stamp(start+j*500)+">"+token for j,token in enumerate("等一朵云降落海面"))
        out.write("["+stamp(start)+"]"+text+"\n")
        out.write("["+stamp(start)+"]A cloud settles on the water  ·  "+str(i+1)+"\n")
PY
# Two low-level, stationary calibration signals. No external media or microphone.
case "$format" in
  flac) set -- -c:a flac -sample_fmt s16 -compression_level 5 ;;
  m4a) set -- -c:a aac -b:a 192k ;;
  mp3) set -- -c:a libmp3lame -b:a 192k ;;
esac
ffmpeg -nostdin -y -loglevel error -f lavfi -i "aevalsrc=0.014*sin(2*PI*261*t)|0.013*sin(2*PI*395*t):s=44100:d=$length" \
  -af aformat=sample_fmts=s16:channel_layouts=stereo "$@" "assets/FirstPlay/fixture.$format"
shasum -a 256 "assets/FirstPlay/fixture.$format" assets/FirstPlay/tide.lrc assets/FirstPlay/tide.png > "$root/.nsh/bench/$format.sha256"
"$nsh" --offline check
"$nsh" --offline package --target macos --arch arm64 --sign - --out "$root/.nsh/bench/$variant"
cp "$root/.nsh/bench/$format.sha256" "$root/.nsh/bench/$variant/assets.sha256"
if [ "$variant" = stream-flac ] || [ "$variant" = stream-baseline-flac ]; then
  cp assets/FirstPlay/fixture.flac "$root/.nsh/bench/$variant/fixture.flac"
  ! find "$root/.nsh/bench/$variant/ToneplyBench.app" -name '*.flac' -print | grep . ||
    { echo 'Unexpected bundled audio in the streaming fixture.' >&2; exit 1; }
fi
