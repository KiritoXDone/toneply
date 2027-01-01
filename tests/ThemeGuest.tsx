import { cleanup, effect, host, mount, Storage } from "nsh";
import { Shell } from "../src/Desktop";
import { Toneply } from "../src/store";
import { parseTheme, type ThemePackage } from "../src/themes/catalog";
import { installed } from "./runtime";

// The source of this in-memory .toneplytheme is only evaluated by ThemeVm.
// The three failure buttons let the same healthy shell fail after mounting.
const pack: ThemePackage = {
  format: "toneply.theme.v1",
  manifest: {
    id: "guest", name: "来客", version: "1.0.0", api: "1.0", author: "Toneply", summary: "桌面测试",
    slots: ["shell", "playerBar"], mounts: ["playerBar"], subscriptions: { shell: ["clock", "sources"] },
  },
  source: `request => {
    const { screen: s, event } = JSON.parse(request);
    if (typeof process !== "undefined" || typeof fetch !== "undefined" || s.queue || s.library)
      throw Error("Unexpected host access");
    if (request.includes("PRIVATE") || (s.slot === "playerBar" && ("sources" in s || "stream" in s)))
      throw Error("Unexpected source data");
    if (s.slot === "shell" && s.position != null && !Array.isArray(s.sources))
      throw Error("Missing opt-in source list");
    const origin = s.sources?.[0];
    if (origin ? (origin.key !== s.stream?.source || !origin.enabled || !origin.active) : s.stream)
      throw Error("Unexpected source or stream");
    if (event) {
      if (event.kind !== "press") return "null";
      if (event.name === "queue") return JSON.stringify("queue");
      if (event.name === "sources")
        return JSON.stringify(origin ? { type: "source", key: origin.key } : "openSources");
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
        button("queue", "来客队列"), button("sources", origin?.name || "音乐来源"), button("tree", "非法组件"),
        button("timeout", "渲染超时"), button("action", "非法操作")),
      node("slot", { name: "playerBar" })));
  }`,
};

function ThemeGuest() {
  const runtime = host.params.origin ? installed("origin", api => api.register({
    runtime: "sources", key: "origin", name: "虚拟来源", description: "PRIVATE",
    qualities: [{ id: "standard", label: "PRIVATE" }],
    async resolve() { throw Error("No playback in this test"); },
  })) : undefined;
  const app = new Toneply(undefined, runtime);
  if (runtime) effect(() => {
    if (app.sources.visible()) void Storage.setItem("opened-panel", app.sources.key() + "/" + app.sources.page().tab);
  });
  // Only replace the installed file lookup. Leave the manager, VM pool,
  // projection, validation and native render path intact.
  const bytes = new TextEncoder().encode(JSON.stringify(pack));
  app.themes.files.listManifests = async () => [parseTheme(bytes).manifest];
  app.themes.files.read = async id => {
    if (id !== pack.manifest.id) throw Error("Unknown test package");
    return parseTheme(bytes);
  };
  if (host.params.gate) {
    // Delay delivery of a real VM result without spending CPU or relying
    // on wall time. The playhead can move again while a frame is in flight.
    const { instance, release } = app.themes.pool.acquire(parseTheme(bytes).manifest);
    cleanup(release);
    const render = instance.call.bind(instance);
    let resume: (() => void) | undefined;
    instance.call = async (screen, event) => {
      const tree = await render(screen, event);
      if (!event && screen.slot === "shell" && (screen.position ?? 0) >= 16) {
        await new Promise<void>(resolve => {
          resume = resolve;
          void Storage.setItem("pending-frame", String(screen.position));
        });
      }
      return tree;
    };
    cleanup(host.on("move", data => app.preview.set(typeof data === "number" ? data : undefined)));
    cleanup(host.on("resume", () => resume?.()));
  }
  return <Shell app={app} />;
}

mount(ThemeGuest);
