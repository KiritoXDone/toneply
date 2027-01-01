// Mounted only by scripts/source-ui-smoke.mjs. This is the real application
// with two fixed local files instead of a system picker and a read-only audit.
import { effect, host, Storage } from "nsh";
import { windows } from "nsh/desktop";
import { mkdir, readFile, writeFile } from "fs/promises";
import { Shell } from "../src/Desktop";
import { Repository } from "../src/library";
import { Toneply } from "../src/store";

type Fixtures = { island: string; islandwords: string };
const keys = ["island", "islandwords"] as const;
const folder = (dir: string) => dir + "/toneply/sources-v1";
const installed = (dir: string, key: string) => folder(dir) + "/source-" + key + ".toneplysource";

// NSH requires Shell to mount synchronously, and each native open gets a
// fresh dataDir. Copy the actual SourceFiles output before reading prefs.
class RestoredFiles extends Repository {
  constructor(private readonly dir: string) { super(); }
  override async read() {
    const raw = await Storage.getItem("saved-packages");
    if (raw) {
      const files = JSON.parse(raw);
      await mkdir(folder(this.dir), { recursive: true, mode: 0o700 });
      for (const key of keys) await writeFile(installed(this.dir, key), files[key]);
    }
    return super.read();
  }
}

export function SourceUI(props: { sandbox: string; fixtures: Fixtures }) {
  const dir = process.dataDir;
  if (!dir || !dir.replace(/\\/g, "/").includes("/" + props.sandbox + "/"))
    throw Error("The native runner did not isolate application data");
  const app = new Toneply(new RestoredFiles(dir)), player = app.player;
  let sample = false, fault = "";
  effect(() => {
    if (!app.ready()) return;
    const id = player.track()?.id;
    if (!app.prefs().muted || app.prefs().volume !== 0) fault = "Expected muted, zero-volume playback";
    if ((player.playing() || player.intended()) && id !== "island:1") fault = "Unexpected audio source";
    if (player.playing() && id === "island:1" && player.position() > 0 && !sample) {
      sample = true;
      void Storage.setItem("sample", id);
    }
    if (player.problem()) void Storage.setItem("playback-error", player.problem());
    if (fault) void Storage.setItem("audit-error", fault);
  });
  host.on("install", async key => {
    if (key !== "island" && key !== "islandwords") throw Error("Unexpected local input");
    const path = dir + "/" + key + ".toneplysource";
    await writeFile(path, props.fixtures[key]);
    await app.openSelection([path], [], "system");
    await Storage.setItem("install-" + key, app.plugins.session(key) ? "ok" : app.plugins.notice() || "cancelled");
  });
  host.on("resize-settings", () => {
    windows().find(win => win.id === "settings")?.setBounds({ size: { width: 560 } });
  });
  host.on("checkpoint", async name => {
    await app.flush();
    if (name === "saved") {
      const files: Record<string, string> = {};
      for (const key of keys) files[key] = await readFile(installed(dir, key), "utf8");
      await Storage.setItem("saved-packages", JSON.stringify(files));
    }
    const session = app.plugins.session("island");
    await Storage.setItem("checkpoint-" + name, JSON.stringify({
      connected: session?.connected() ?? false, sample, fault, active: app.plugins.active()?.key,
      prefs: app.plugins.snapshot(), track: player.track()?.id, playing: player.playing(),
      queue: player.queue().entries.map(entry => entry.key), current: player.queue().current,
      lyrics: player.lyricSource(), diskError: app.diskError(), local: app.library().playlists.length,
    }));
  });
  return <Shell app={app} />;
}
