#!/bin/sh
# Compile the first tile of the original nine-cover atlas with NSH so the
# other eight textures never enter the app bundle or its decoding cache.
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"
nsh=${NSH:-.tools/nsh/bin/nsh}
if ! [ -x "$nsh" ]; then nsh=$(command -v nsh); fi
case "$nsh" in /*) ;; *) nsh="$root/$nsh" ;; esac
mkdir -p "$root/.nsh"
dir=$(mktemp -d "$root/.nsh/cover.XXXXXXXX")
trap 'rm -rf -- "$dir"' EXIT
trap 'exit 1' INT TERM HUP
cp docs/artwork/collection.webp "$dir/"
cd "$dir"
cat > nsh.json <<'MANIFEST'
{
  "id": "io.github.kiritoxdone.toneply.cover", "name": "Toneply Cover", "version": "0.1.0",
  "capabilities": {"fs": {"write": ["OUTPUT_DIRECTORY"]}}
}
MANIFEST
cat > App.tsx <<'APP'
import { mount, OffscreenCanvas, signal, Text } from "nsh";
import { writeFile } from "fs/promises";
import atlas from "./collection.webp";
function Tile() {
  const result = signal("compiling");
  async function compile() {
    const side = atlas.size.width / 3;
    if (atlas.size.height !== side * 3 || side !== 418) throw Error("unexpected source dimensions");
    const texture = new OffscreenCanvas(side, side);
    texture.getContext("2d").drawImage(atlas, 0, 0, side, side, 0, 0, side, side);
    const blob = await texture.convertToBlob({ type: "image/png", scale: 1 });
    if (blob.size < 100000) throw Error("empty tile");
    await writeFile("OUTPUT_DIRECTORY/tide.png", new Uint8Array(await blob.arrayBuffer()));
    result.set("done");
  }
  void compile().catch(error => result.set(String(error)));
  return <Text>{result()}</Text>;
}
mount(Tile);
APP
sed -i '' "s|OUTPUT_DIRECTORY|$dir|g" App.tsx nsh.json
"$nsh" --offline test App.tsx --target macos --headless --release <<'STEPS'
await app.wait(800);
if(!app.texts().includes("done")) throw Error(app.texts().join(" "));
STEPS
cp "tide.png" "$root/assets/FirstPlay/"
