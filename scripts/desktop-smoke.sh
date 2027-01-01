#!/bin/sh
# An isolated release bundle. No user library, network, real songs or system
# volume changes. The three generated WAVs are silent even before app mute.
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"
nsh=${NSH:-.tools/nsh/bin/nsh}
if ! [ -x "$nsh" ]; then nsh=$(command -v nsh); fi
case "$nsh" in /*) ;; *) nsh="$root/$nsh" ;; esac
if [ -x .tools/typescript/lib/tsc ]; then export NSH_TSC="$root/.tools/typescript/lib/tsc"; fi
mkdir -p .nsh
dir=$(mktemp -d "$root/.nsh/desktop.XXXXXXXX")
trap 'rm -rf -- "$dir"' EXIT
trap 'exit 1' INT TERM HUP
cp -R src assets App.tsx tsconfig.json nsh.json "$dir/"
mkdir -p "$dir/templates/theme"
cp templates/theme/sdk.ts "$dir/templates/theme/"
if [ -d ext ]; then cp -R ext nsh.lock "$dir/"; fi
cd "$dir"
mkdir media
python3 - <<'PY'
from pathlib import Path
import json, wave
file = Path('nsh.json')
cfg = json.loads(file.read_text())
cfg.update(id="io.github.kiritoxdone.toneply.desktop-test")
cfg["capabilities"].pop("network", None)
file.write_text(json.dumps(cfg))
for i in range(1,4):
    with wave.open("media/Track %d.wav" % i,"wb") as w:
        w.setparams((2,2,44100,0,'NONE',''))
        w.writeframes(bytes(18*44100*4))
    Path("media/Track %d.lrc" % i).write_text(f"[00:00.00]听见 {i}\n[00:07.10]到达 {i}\n[00:13.00]回到 {i}\n")
# Timed words and translations for a large-jump/reopen regression test.
with wave.open("media/LongTest.wav", "wb") as w:
    w.setparams((1,2,8000,0,"NONE",""))
    silence = bytes(16000*10)
    for _ in range(180):
        w.writeframes(silence)
def stamp(t):
    return f"{t//60:02d}:{t%60:02d}.00"
with open("media/LongTest.lrc", "w", encoding="utf8") as out:
    for i in range(450):
        ending = "这是为了验证多行换行和文字间距的很长很长的一行校准文字" if i == 1 else str(i)
        words = ["甲","乙","丙","丁"+ending]
        text = "".join(f"<{stamp(i*4+j)}>{word}" for j,word in enumerate(words))
        out.write(f"[{stamp(i*4)}]{text}\n[{stamp(i*4)}]Test translation row {i}\n")
PY
ffmpeg -nostdin -v error -f lavfi -i anullsrc=r=44100:cl=stereo -i assets/FirstPlay/tide.png \
  -map 0:a -map 1:v -t 18 -c:a flac -c:v copy -disposition:v:0 attached_pic \
  -metadata title="另一片海" -metadata artist="叠音校准" -metadata album="静音样本" media/example.flac
"$nsh" --offline test App.tsx --target macos --headless --release <<'STEPS'
const check = (value, message) => { if (!value) throw Error(message); };
await app.waitUntil(() => app.texts().includes("叠音"));
check(app.windowIds().join() === "main", "window set at launch");
if (app.accessibility("id:mute")?.name === "静音") await app.press("id:mute");
check(app.accessibility("id:mute")?.name === "取消静音", "app mute not confirmed");
await app.press("id:settings");
await app.press("id:size-plus");
await app.press("id:scheme-light");
check(app.texts().includes("29 pt") && app.texts().includes("未安装") &&
      app.texts().includes("安装来源插件…"), "local defaults or settings missing");
await app.window("settings").pressClose();
const paths = [1,2,3].flatMap(i => ["wav","lrc"].map(ext =>
  new URL("../../media/Track%20"+i+"."+ext, import.meta.url).href));
await app.dropFiles("id:main-content", paths);
await app.waitUntil(() => app.texts().includes("听见 1"), {timeout: 5000});
await app.wait(430);
await app.keyboard.press("space");
await app.wait(170);
check(app.accessibility("id:play")?.name.startsWith("播放"), "space did not pause");
await app.drag("id:seek", {x:44, y:0});
await app.wait(190);
const position = app.accessibility("id:seek")?.value;
check(/^0:1[0-2]$/.test(position), "release did not seek: "+position);
await app.press("id:queue");
const order = () => app.texts().filter(s => /^Track /.test(s)).slice(-3).join();
check(order() === "Track 1,Track 2,Track 3", "queue before drag");
await app.drag("id:drag-2", "id:entry-0");
await app.wait(90);
check(order() === "Track 1,Track 3,Track 2", "queue after drag: "+order());
await app.keyboard.press("escape");
check(!app.texts().includes("播放队列"), "escape failed to close queue");
check(app.accessibility("id:seek")?.value === position, "queue edit restarted playback");
await app.press("id:collapse");
await app.press("id:desktop");
await app.press("id:mini");
await app.wait(140);
check(app.windowIds().sort().join() === "lyrics,mini", "mini and lyric windows");
await app.press("id:expand");
await app.press("id:desktop");
const example = new URL("../../media/example.flac", import.meta.url).href;
await app.dropFiles("id:main-content", [example,paths[0],paths[1]]);
await app.waitUntil(() => app.texts().includes("另一片海"), {timeout: 4200});
await app.waitUntil(() => app.accessibility("id:play")?.name?.startsWith("暂停"), {timeout: 3000});
check(app.texts().includes("叠音校准") && app.texts().includes("静音样本"), "missing native tags");
await app.press("id:queue");
check(app.texts().includes("Track 1"), "metadata change lost a queued item");
await app.keyboard.press("escape");
const longTrack = ["wav","lrc"].map(ext => new URL("../../media/LongTest."+ext, import.meta.url).href);
await app.dropFiles("id:main-content", longTrack);
const node = id => app.accessibility("id:"+id);
await app.waitUntil(() => node("line-1")?.name.includes("Test translation row 1") &&
  node("play")?.name.startsWith("暂停"), {timeout: 4500});
await app.keyboard.press("space");
await app.wait(300);
check(node("play")?.name.startsWith("播放"), "could not pause long cues");
const height = app.layout("id:line-1")?.height;
await app.hover("id:line-1");
await app.wait(120);
check(height > 100 && app.layout("id:line-1")?.height === height, "hover changed the wrapped cue");
await app.press("id:line-1", {position: {x:81,y:26}});
await app.wait(270);
check(node("seek")?.value === "0:06", "word-level jump failed");
await app.keyboard.press("space");
await app.wait(200);
await app.drag("id:seek", {x:46,y:0});
await app.wait(550);
const at = node("seek")?.value;
const seconds = String(at).split(":").reduce((t,v) => t*60+Number(v),0);
const line = "line-" + Math.floor(seconds/4);
const top = app.layout("id:"+line)?.y;
check(seconds > 300 && node(line)?.selected, "wrong cue after a large seek");
await app.keyboard.press("mod+shift+m");
await app.waitUntil(() => app.windowIds().join() === "mini");
await app.press("id:expand");
await app.waitUntil(() => !!node(line)?.selected);
await app.wait(440);
const box = app.layout("id:"+line);
check(box && !box.clipped && !box.hidden && Math.abs(box.y - top) < 2 && node("seek")?.value === at,
  "reopen lost the focused row or playback position");
console.log("PASS timed words, wrapped translation and reopen at "+at);
const browsingLines = () => app.texts().some(t => t.includes("回到当前句"));
// The macOS host sends trackpad drag phases via scroll(). A mouse
// drag targets selectable content, and wheel() is not a Mac host action.
await app.scroll("id:lines", 175);
await app.wait(3000);
check(browsingLines(), "manual lyric browsing ended too early");
await app.scroll("id:lines", 120);
await app.wait(3650);
check(browsingLines(), "wheel input did not renew manual lyric browsing");
await app.waitUntil(() => !browsingLines(), {timeout:2300});
await app.wait(400);
const returned = app.layout("id:"+line);
check(returned && !returned.clipped && !returned.hidden && node(line)?.selected && node("seek")?.value === at,
  "return from manual browsing lost the cue or changed the audio position");
console.log("PASS repeated trackpad scroll and four-second return");
await app.window("main").pressClose();
await app.wait(150);
check(app.windowIds().length === 0, "unexpected window after close");
console.log("PASS native settings, file drop, lyrics, seek, drag reorder, desktop lyrics, mini, embedded tags and close");
STEPS
