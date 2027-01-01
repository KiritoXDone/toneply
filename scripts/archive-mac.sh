#!/bin/sh
# Verify an NSH release and the copy a user would obtain from the ZIP.
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"
app=dist/Toneply.app
version=$(python3 -B scripts/check-release.py "$app")
archive=Toneply-$version-macos-arm64.zip
tmp=$(mktemp -d "$root/dist/.archive.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
trap 'exit 1' INT TERM HUP
ditto -c -k --sequesterRsrc --keepParent "$app" "$tmp/$archive"
ditto -x -k "$tmp/$archive" "$tmp/extracted"
python3 -B scripts/check-release.py "$tmp/extracted/Toneply.app" "$app" >/dev/null
(cd "$tmp" && shasum -a 256 "$archive" > "$archive.sha256")
mv "$tmp/$archive" "$tmp/$archive.sha256" dist/
(cd dist && shasum -a 256 -c "$archive.sha256")
