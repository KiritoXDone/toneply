import { mount } from "nsh";
import { Shell } from "../src/Desktop";
import { Toneply } from "../src/store";
import { parseTheme, type ThemePackage } from "../src/themes/catalog";

// The source of this in-memory .toneplytheme is only evaluated by ThemeVm.
// The three failure buttons let the same healthy shell fail after mounting.
const pack: ThemePackage = {
  format: "toneply.theme.v1",
  manifest: {
    id: "guest", name: "来客", version: "1.0.0", api: "1.0", author: "Toneply", summary: "桌面测试",
    slots: ["shell", "playerBar"], mounts: ["playerBar"], subscriptions: { shell: ["clock"] },
  },
  source: `request => {
    const { screen: s, event } = JSON.parse(request);
    if (typeof process !== "undefined" || typeof fetch !== "undefined" || s.queue || s.library)
      throw Error("Unexpected host access");
    if (event) {
      if (event.kind !== "press") return "null";
      if (event.name === "queue") return JSON.stringify("queue");
      if (event.name === "action") return JSON.stringify({ type: "volume", value: 2 });
      return JSON.stringify({ type: "set", key: "fault", value: event.name });
    }
    const node = (kind, props, ...children) => ({ kind, props, children });
    const text = text => node("text", { text });
    if (s.slot === "playerBar")
      return JSON.stringify(node("view", { key: "bar", style: { height: 60 } }, text("来客播控栏")));
    if (s.state.fault === "tree") return JSON.stringify(node("native", { name: "bar" }));
    if (s.state.fault === "timeout") while (true) {}
    const button = (key, label) => node("view", {
      key, label, press: { type: "event", name: key }, style: { height: 44, width: 200 }
    }, text(label));
    return JSON.stringify(node("view", { key: "shell", style: { flex: 1, paddingTop: s.safeArea.top } },
      node("view", { style: { flex: 1 } },
        text(s.track.title + " · " + s.total + " · " + s.position),
        button("queue", "来客队列"), button("tree", "非法组件"),
        button("timeout", "渲染超时"), button("action", "非法操作")),
      node("slot", { name: "playerBar" })));
  }`,
};

function ThemeGuest() {
  const app = new Toneply();
  // Only replace the installed file lookup. Leave the manager, VM pool,
  // projection, validation and native render path intact.
  const bytes = new TextEncoder().encode(JSON.stringify(pack));
  app.themes.files.listManifests = async () => [parseTheme(bytes).manifest];
  app.themes.files.read = async id => {
    if (id !== pack.manifest.id) throw Error("Unknown test package");
    return parseTheme(bytes);
  };
  return <Shell app={app} />;
}

mount(ThemeGuest);
