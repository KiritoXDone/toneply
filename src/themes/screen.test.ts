import { expect, test } from "nsh/test";
import type { Action, Input, Screen } from "../../templates/theme/sdk";
import { firstPlay } from "../media";
import type { MusicSource } from "../source";
import type { Toneply } from "../store";
import type { Instance } from "./pool";
import { dispatch, visible } from "./screen";
import { sourceScreen } from "./sources";

function fixture() {
  const opened: [string?, string?][] = [];
  const forbidden = (): never => { throw Error("Theme invoked a provider"); };
  const active: MusicSource = {
    runtime: "sources", name: "正在浏览", key: "browse", actions: { devices: forbidden },
  };
  const playing: MusicSource = {
    runtime: "sources", name: "正在播放", key: "origin", actions: { comments: forbidden },
    resolve: forbidden, qualities: [{ id: "studio", label: "音乐厅" }],
  };
  const disabled: MusicSource = { runtime: "sources", name: "未启用", key: "third" };
  const list = [active, playing, disabled];
  let track = { ...firstPlay, id: "origin:5" };
  let panel = false;
  const plugins = {
    list: () => list,
    active: () => list[0],
    isEnabled: (key: string) => key !== disabled.key,
    forKey: (key: string) => list.find(item => item.key === key && item !== disabled),
  };
  const host = {
    showing: () => true,
    mainVisible: () => true,
    settings: () => false,
    mini: () => true,
    desktop: () => true,
    pluginPrompt: () => undefined,
    themes: { panel: () => false },
    sources: { visible: () => panel, open: (key?: string, tab?: string) => opened.push([key, tab]) },
    plugins,
    player: { track: () => track },
  } as unknown as Toneply;
  const screen = { slot: "shell", ...sourceScreen(plugins, track, undefined, false) } as Screen;
  const send = (action: Action, kind: Input["kind"] = "press") =>
    dispatch(host, {} as Instance, screen, action, kind);
  return { opened, send, host, screen, list, show: () => { panel = true; }, change: () => { track = firstPlay; } };
}

test("theme actions pin device browsing separately from the recording and only open host pages", () => {
  const { send, opened, change } = fixture();
  send("openSources");
  send("openDevices");
  send("openQuality", "hold");
  send("openComments", "shortcut");
  send({ type: "source", key: "third" });
  change();
  send("openQuality");
  send("openComments");
  expect(opened).toEqual([
    [undefined, undefined], ["browse", "devices"], ["origin", "quality"],
    ["origin", "comments"], ["third", undefined],
  ]);
});

test("source actions cannot target hidden or stale rows, continuous gestures or an open panel", () => {
  const { send, opened, show, host, list, screen } = fixture();
  list.push({ runtime: "sources", name: "新增", key: "other" });
  send({ type: "source", key: "other" });
  list.splice(1, 1);
  send({ type: "source", key: "origin" });
  send("openComments");
  send("openQuality");
  for (const kind of ["start", "move", "cancel"] as const) send("openSources", kind);
  screen.slot = "desktopLyrics";
  send("openSources");
  show();
  expect(visible(host, "shell")).toBe(false);
  expect(visible(host, "mini")).toBe(false);
  expect(visible(host, "desktopLyrics")).toBe(true);
  screen.slot = "shell";
  send("openDevices");
  send("openSources");
  send({ type: "source", key: "browse" });
  expect(opened).toEqual([]);
});
