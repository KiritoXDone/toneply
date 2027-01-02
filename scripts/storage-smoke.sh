#!/bin/sh
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"
nsh=${NSH:-.tools/nsh/bin/nsh}
if ! [ -x "$nsh" ]; then nsh=$(command -v nsh); fi
case "$nsh" in /*) ;; *) nsh="$root/$nsh" ;; esac
if [ -x .tools/typescript/lib/tsc ]; then export NSH_TSC="$root/.tools/typescript/lib/tsc"; fi
mkdir -p .nsh
work=$(mktemp -d "$root/.nsh/storage.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
trap 'exit 1' HUP INT TERM
mkdir "$work/src" "$work/tests"
cp src/media.ts src/library.ts src/queue.ts src/shortcuts.ts src/streamFallback.ts src/desktopPlatform.ts src/sourceRuntime.ts src/sourcePrefs.ts src/sourceData.ts src/source.ts src/audioSource.ts src/lyrics.ts "$work/src/"
cp tests/StorageProbe.tsx "$work/tests/"
cp tsconfig.json "$work/"
cd "$work"
cat >nsh.json <<'MANIFEST'
{
  "name": "Toneply Storage Probe", "id": "io.github.kiritoxdone.toneply.storagetest",
  "version": "0.1.0",
  "capabilities": {
    "windows": { "kinds": ["normal"] },
    "fs": { "read": ["${dataDir}"], "write": ["${dataDir}"] }
  }
}
MANIFEST
cat >App.tsx <<'APP'
import { mount } from "nsh";
import { StorageProbe } from "./tests/StorageProbe";
mount(StorageProbe);
APP
"$nsh" --offline check
"$nsh" --offline test App.tsx --target macos --headless --release <<'STEPS'
await app.waitUntil(() => app.texts().some(t => /PASS|FAIL/.test(t)), { timeout: 24000 });
const value = app.texts().join(" ");
console.log(value);
if (!value.startsWith("PASS")) throw Error(value);
STEPS
