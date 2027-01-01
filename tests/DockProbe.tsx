// Two separate launches exercise the actual storage and AppKit bridge.
import { mount, Storage } from "nsh";
import { Application } from "nsh/desktop";
import { writeFile } from "fs/promises";
import { Shell } from "../src/Desktop";
import { Toneply } from "../src/store";
import { encodeState, initialState, Repository } from "../src/library";

const mode = Application.launch().args[0];
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const report = process.dataDir! + "/icon-test.json";

class ProbeStorage extends Repository {
  override async read() {
    if (mode === "choose") {
      const old = JSON.parse(encodeState(initialState()));
      delete old.preferences.appIcon;
      old.preferences.online = false;
      old.preferences.theme = "dark";
      await Storage.setItem("toneply.v1", JSON.stringify(old));
    }
    return super.read();
  }
}

function Probe() {
  const app = new Toneply(new ProbeStorage());
  async function exercise() {
    const deadline = performance.now() + 4000;
    while (!app.ready() && performance.now() < deadline) await wait(20);
    if (!app.ready() || app.online() || app.diskError() || app.prefs().theme !== "dark") throw Error("storage");
    const initial = app.prefs().appIcon;
    if (mode === "choose" && initial === "ink") {
      app.go({ page: "settings" });
      for (const appIcon of ["ivory", "vermilion", "ink"] as const) {
        app.change({ appIcon });
        await wait(450);
      }
      for (let i = 0; i < 10; ++i) app.change({ appIcon: i % 2 ? "vermilion" : "ivory" });
    } else if (mode !== "reopen" || initial !== "vermilion") throw Error("restart");
    await wait(830);
    await app.flush();
    if (app.message() || app.diskError()) throw Error("sync");
    await writeFile(report, JSON.stringify({ mode, initial, final: app.prefs().appIcon }));
  }
  queueMicrotask(() => void exercise().catch(error =>
    writeFile(report, JSON.stringify({ mode, error: String(error) }))).finally(() => Application.quit()));
  return <Shell app={app} />;
}

mount(Probe);
