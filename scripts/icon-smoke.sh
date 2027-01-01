#!/bin/sh
# Verify the icon read back from AppKit across two separate native processes.
# The shipping target contains no diagnostic entry points.
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"
nsh=${NSH:-.tools/nsh/bin/nsh}
if ! [ -x "$nsh" ]; then nsh=$(command -v nsh); fi
case "$nsh" in /*) ;; *) nsh="$root/$nsh" ;; esac
if [ -x .tools/typescript/lib/tsc ]; then export NSH_TSC="$root/.tools/typescript/lib/tsc"; fi
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$root/target}"
work="$root/.nsh/dock-test"
mkdir -p "$work/tests" "$work/templates/theme"
cp tsconfig.json nsh.lock nsh.json "$work/"
cp templates/theme/sdk.ts "$work/templates/theme/"
for tree in src assets ext; do
  mkdir -p "$work/$tree"
  rsync -a --delete --exclude target/ "$tree/" "$work/$tree/"
done
cp tests/DockProbe.tsx tests/dock-readback.rs "$work/tests/"
cd "$work"
printf '%s\n' 'import "./tests/DockProbe";' >App.tsx
python3 - <<'PY'
from pathlib import Path
import json
cfg = json.loads(Path('nsh.json').read_text())
cfg.update(name='ToneplyDockTest', id='io.github.kiritoxdone.toneply.docktest')
for key in ['network', 'openUrl']:
    cfg['capabilities'].pop(key)
Path('nsh.json').write_text(json.dumps(cfg))
ext = Path('ext/toneply-native')
p = ext/'Cargo.toml'
p.write_text(p.read_text().replace('"NSResponder"', '"NSResponder", "objc2-core-foundation", "NSBitmapImageRep", "NSColor", "NSColorSpace", "NSImageRep"'))
p = ext/'src/icon.rs'
src = p.read_text()
if src.count('app.applicationIconImage().is_some()') != 1: raise SystemExit('Check readback point')
src = src.replace('app.applicationIconImage().is_some()', 'read_back(&app, bytes).is_some()')
p.write_text(src.replace('    fn update(', Path('tests/dock-readback.rs').read_text()+'\n    fn update('))
PY
"$nsh" --offline check
"$nsh" --offline package --target macos --arch arm64 --sign - --out dist
codesign --verify --deep --strict dist/ToneplyDockTest.app
python3 - <<'PY'
from pathlib import Path
import json, re, subprocess
binary = Path("dist/ToneplyDockTest.app/Contents/MacOS/ToneplyDockTest").resolve()
report = Path.home()/"Library/Application Support/io.github.kiritoxdone.toneply.docktest/icon-test.json"
for mode in ["choose", "reopen"]:
    report.unlink(missing_ok=True)
    run = subprocess.run([binary, mode], capture_output=True, text=True, timeout=24)
    print(run.stderr, end="")
    run.check_returncode()
    state = json.loads(report.read_text())
    want = "ink" if mode == "choose" else "vermilion"
    if state != {"mode": mode, "initial": want, "final": "vermilion"}:
        raise SystemExit(f"Unexpected preferences: {state}")
    icons = re.findall(r"Verified Dock (\w+)", run.stderr)
    if not icons or icons[-1] != "vermilion" or (mode == "choose" and icons[:3] != ["ivory","vermilion","ink"]):
        raise SystemExit(f"Unexpected native icons: {icons}")
    print(f"PASS {mode} with persisted {state['final']} and verified native colors")
PY
