import { expect, test } from "nsh/test";
import type { Screen } from "../../templates/theme/sdk";
import type { ThemeManifest, ThemeSlot } from "./catalog";
import { stock } from "./stock.js";
import { validateAction, validateTree } from "./validate";

const manifest: ThemeManifest = {
  id: "test", name: "测试", author: "Toneply", api: "1.0", version: "1.0.0", summary: "测试",
  slots: ["shell", "home", "library", "player", "playerBar", "lyrics", "queue", "mini", "desktopLyrics", "settings"],
  options: [{ key: "light", label: "灯光", choices: [{ label: "青碧", value: "jade" }], default: "jade" }],
};
const node = (kind: string, props: unknown = {}, children: unknown[] = []) => ({ kind, props, children });
const view = (props: unknown = {}, ...children: unknown[]) => node("view", props, children);
const words = (text: unknown) => node("text", { text });
const slot = (name: string) => node("slot", { name });
const native = (name: string) => node("native", { name });
const canvas = (shapes: unknown[], width = 32, height = 32) => node("canvas", { width, height, shapes });
const valid = (value: unknown, at: ThemeSlot = "home") => validateTree(value, at, manifest);
const rejects = (value: unknown, at: ThemeSlot = "home") => expect(() => valid(value, at)).toThrow();

test("built-in TSX renders valid trees for every declared slot in normal and compact windows", () => {
  for (const { theme, manifest: info } of stock) for (const slot of info.slots) for (const compact of [false, true]) {
    const screen: Screen = {
      slot, viewport: { width: compact ? 760 : 1180, height: compact ? 540 : 850, compact, short: compact, windows: compact },
      safeArea: { left: 76, top: 0, right: 10 },
      colors: { paper: "#fefefe", surface: "#fff", ink: "#000", text: "#222", dim: "#333", rule: "#555",
        side: "#ccc", card: "#fff", accent: "#f50", hot: "#fff", glow: "#fff" },
      dark: false, reducedMotion: false, full: true, options: { caseColor: "carbon", insert: "accent" }, state: {},
      page: compact ? "local" : "home", immersive: false, queueOpen: false, intended: compact, playing: compact,
      loading: false, duration: 300, volume: 0.8, muted: false, repeat: "off", shuffle: false, total: 1,
      position: 70, fraction: 70 / 300, track: { title: "潮 🌊", artist: "Tape", album: "海", duration: 300 },
      lyrics: { index: 1, word: 0, fontSize: 28, full: false, lines: [
        { index: 0, text: "one", translation: "", start: 0 }, { index: 1, text: "two", translation: "二", start: 69 },
      ] },
    };
    const tree = theme[slot]!(screen);
    expect(validateTree(tree, slot, info)).toEqual(tree);
    if (slot === "shell") {
      const player = theme.shell!({ ...screen, immersive: true });
      expect(validateTree(player, slot, info)).toEqual(player);
    }
  }
});

test("one action per event with bounded seconds, volume, integer indices and state", () => {
  expect(validateAction(null)).toBe(undefined);
  for (const value of [
    "toggle", "open", "back", "loopLine", "translation", { type: "go", page: "likes" },
    { type: "seek", value: 7 * 86400 }, { type: "seek", value: 4.125 }, { type: "volume", value: 0.9 },
    ...["choose", "playLocal", "line", "queueOffset", "libraryOffset"].map(type => ({ type, value: 0 })),
    ...[false, "face-b", 20].map(value => ({ type: "set", key: "sideB", value })),
    { type: "set", key: "tape-side-2", value: "b" },
    { type: "option", key: "light", value: "jade" },
  ]) expect(validateAction(value)).toEqual(value);
  for (const value of [
    undefined, true, 1, ["play"], "run", {}, { type: "open" }, { type: "event", name: "again" },
    { type: "go", page: "settings" }, { type: "go", page: "home", extra: true },
    { type: "seek", value: 604801 }, { type: "volume", value: 1.1 }, { type: "choose", value: 1.5 },
    ...[NaN, -Infinity, Infinity, -1, null, "1", [1], {}].map(value => ({ type: "line", value })),
    { type: "set", key: "x", value: {} }, { type: "set", key: "show", value: Infinity },
    { type: "set", key: "a", value: "x".repeat(257) }, { type: "option", key: "a", value: " " },
    ...["__proto__", "prototype", "constructor", "toString", "valueOf", "a.b", "file:///x", ""]
      .map(key => ({ type: "set", key, value: true })),
  ]) expect(() => validateAction(value)).toThrow();
});

test("source actions can only open host views using a validated source key", () => {
  for (const action of ["openSources", "openQuality", "openDevices", "openComments", { type: "source", key: "studio42" }]) {
    expect(validateAction(action)).toEqual(action);
    const button = view({ label: "音乐来源", press: action });
    expect(valid(button)).toEqual(button);
    rejects(button, "settings");
    rejects(button, "desktopLyrics");
  }
  for (const action of [
    "grant", "signIn", "signOut", "like", "remotePlay", "setQuality", "openUrl", "postComment",
    { type: "source", key: "studio", value: true }, { type: "source", key: "studio", tab: "signIn" },
    { type: "stream", url: "https://example.invalid" }, { type: "source" },
    ...["", "local", "toneply", "https", "constructor", "prototype", "Demo", "one:1", "abc/", "a".repeat(33)]
      .map(key => ({ type: "source", key })),
  ]) expect(() => validateAction(action)).toThrow();
});

test("a view needs an accessible name and can only invoke declared options or named events", () => {
  const action = { type: "option", key: "light", value: "jade" };
  const event = { type: "event", name: "spool" };
  const button = view({ key: "tape-42", label: "切换", press: action, hold: event, gesture: "seek", selected: true });
  expect(valid(button)).toEqual(button);
  for (const props of [
    { press: "toggle" }, { label: " ", hold: event }, { gesture: "drag" },
    { label: "安全", press: null }, { label: "点击", press: { ...event, name: "constructor" } },
    { label: "点击", gesture: "./file" }, { label: "点击", press: { ...action, value: "unlisted" } },
    { label: "点击", hold: { ...action, key: "system" } }, { label: "x", press: ["play"] },
    { disabled: 0 }, { selected: "true" }, { key: "a.b" }, { key: "constructor" },
  ]) rejects(view(props));
  rejects(view({}, button, button));
  for (const at of manifest.slots) {
    if (["mini", "player", "shell"].includes(at)) valid(view({ dragWindow: true }), at);
    else rejects(view({ dragWindow: true }), at);
  }
});

test("accepts only plain data with exact tag-specific fields and no live references", () => {
  let called = false;
  const accessor = { get label() { called = true; return "click"; } };
  for (const item of [
    undefined, null, [], {}, { kind: "view", props: {} }, { ...view(), id: "host" },
    node("webview"), node("nativeModule"), node("toString"), node("constructor"), view(null),
    view(accessor), view(Object.create({ press: "play" })), view({ [Symbol("x")]: 1 }),
    view(JSON.parse('{"__proto__":{"press":"open"}}')), view({ onPress() {} }),
    view({ url: "file:///home" }), node("cover", { size: 32, src: "https://example.org" }),
    node("icon", { name: "constructor" }), node("icon", { name: "play", size: Infinity }),
    node("text", { text: "a", press: "play" }), node("text", { text: "x" }, [view()]),
    node("slot", { name: "lyrics", style: {} }), node("native", { name: "transport", inverse: "yes" }),
    node("scroll", { press: "play" }), node("view", {}, new Array(1)), words("\n"), words("\u202e"),
    words("\u0000"), words("\ud800"), words(12), words("x".repeat(2049)),
  ]) rejects(item);
  expect(called).toBe(false);
  const style = { color: "#abc" }, input = view({ style }, words("音符 🎵"));
  const output = valid(input);
  style.color = "url(remote)";
  input.children.splice(0);
  expect(output).toEqual(view({ style: { color: "#abc" } }, words("音符 🎵")));
});

test("the mount graph is acyclic and respects the shell declaration", () => {
  for (const from of manifest.slots) for (const into of manifest.slots) {
    const allowed = from === "shell" ? ["home", "library", "player", "playerBar", "lyrics"]
      : from === "player" ? ["playerBar", "lyrics"] : from === "home" ? ["lyrics"] : [];
    if (allowed.includes(into)) valid(slot(into), from);
    else rejects(slot(into), from);
  }
  rejects(view({}, slot("home"), view({}, slot("home"))), "shell");
  expect(() => validateTree(slot("player"), "shell", { ...manifest, mounts: ["lyrics"] })).toThrow();
  expect(() => validateTree(view(), "library", { ...manifest, slots: ["home"] })).toThrow();
  rejects(node("slot", { name: "lyrics", full: 1 }));
});

test("host widgets belong to their own slot and cannot mount twice", () => {
  const pairs = {
    sidebar: ["shell"], topbar: ["shell"], content: ["home", "library"], bar: ["playerBar"], stage: ["player"],
    queue: ["queue"], lyrics: ["lyrics"], mini: ["mini"], floating: ["desktopLyrics"],
  };
  for (const [name, slots] of Object.entries(pairs)) for (const at of manifest.slots) {
    if (slots.includes(at)) {
      valid(native(name), at);
      rejects(view({}, native(name), native(name)), at);
    } else rejects(native(name), at);
  }
  for (const name of ["seek", "transport", "volume", "progress", "waveform", "spectrum"]) {
    valid(native(name));
    rejects(native(name), "desktopLyrics");
    rejects(native(name), "settings");
  }
  rejects(native("Application"));
});

test("desktop lyrics and settings previews cannot capture input or reach host controls", () => {
  for (const at of ["desktopLyrics", "settings"] as const) {
    for (const blocked of [
      view({ label: "播放", press: "toggle" }), view({ label: "按住", hold: "settings" }),
      view({ label: "手势", gesture: "swipe" }), node("scroll"), slot("lyrics"), native("seek"),
      view({ style: { spin: 3000 } }), view({ style: { transition: 100 } }),
      view({ style: { position: "absolute" } }), view({ style: { overflow: "visible" } }),
    ]) rejects(blocked, at);
  }
  const lyrics = node("text", { text: "浮光", style: { fontSize: 26, fontWeight: 700, color: "#ffb", lines: 2 } });
  expect(validateTree(lyrics, "desktopLyrics", { ...manifest, subscriptions: { desktopLyrics: ["lyrics"] } })).toEqual(lyrics);
  for (const topic of ["audio", "motion", "clock", "queue", "library", "sources"] as const) {
    expect(() => validateTree(lyrics, "desktopLyrics", { ...manifest, subscriptions: { desktopLyrics: [topic] } })).toThrow();
  }
  for (const item of [
    canvas([]), node("cover", { size: 32 }), node("icon", { name: "music" }), words("x".repeat(513)),
    view({ style: { lines: 10 } }), view({ style: { fontSize: 120 } }), view({ style: { letterSpacing: 20 } }),
  ]) rejects(item, "desktopLyrics");
  valid(view({ style: { padding: 14, backgroundColor: "#184e4f" } }, words("水线")), "settings");
  rejects(view({ style: { marginLeft: -20 } }), "settings");
});

test("style fields and dimensions are bounded and cannot carry resource URLs", () => {
  const item = view({ style: {
    fontWeight: 600, font: "editorial", letterSpacing: -0.5, lineHeight: 26, lines: 2, margin: -8,
    backgroundColor: "#ffffff42", borderColor: "#abcd", color: "transparent", opacity: 0.6,
    position: "absolute", left: "-10%", width: "33.333333333333336%", material: "inset", spin: 3600,
  } });
  expect(valid(item)).toEqual(item);
  for (const style of [
    null, [], { width: "-1%" }, { height: "101%" }, { maxHeight: "1e3%" }, { minWidth: 1e15 },
    { fontSize: "28" }, { fontWeight: 600.5 }, { lines: 0 }, { padding: -1 }, { material: "blur" },
    { opacity: 1.01 }, { borderWidth: Infinity }, { letterSpacing: NaN }, { spin: 1 }, { transition: 1e6 },
    { backgroundColor: "red" }, { color: "#ffaaa" }, { borderColor: "url(remote)" }, { position: "fixed" },
    { pointerEvents: "auto" }, { transform: [] }, { desktop: { windowDrag: true } }, { fontFamily: "file:///Other" },
    JSON.parse('{"__proto__":{"color":"#fff"}}'),
  ]) rejects(view({ style }));
});

test("inline runs and local font names obey text, node and desktop budgets", () => {
  const line = node("text", { runs: [["清晨 ", "#FFF"], ["☀", "#FD8700"]], style: { fontFamily: "思源宋体 CN" } });
  expect(valid(line, "desktopLyrics")).toEqual(line);
  for (const family of ["", "Arial, Times", "url(font)", "font.otf/..", "a".repeat(81)]) {
    rejects(node("text", { text: "歌词", style: { fontFamily: family } }));
  }
  const run = ["hello", "#fac"];
  for (const runs of [[], ["x"], [["x"]], [["x", "#fac", 4]], [["x", "var(white)"]],
    [["x\n", "#fac"]], Array(9).fill(run), [["x".repeat(300),"#fac"],["y".repeat(300),"#fff"]]]) {
    rejects(node("text", { runs }), "desktopLyrics");
  }
  rejects(node("text", { runs: [run], text: "overlap" }));
  rejects(view({}, ...Array(8).fill(node("text", { runs: Array(50).fill(run) }))));
});

test("node, depth, text and style limits apply across the entire tree", () => {
  const many = Array.from({ length: 399 }, () => view());
  valid(view({}, ...many));
  rejects(view({}, ...many, view()));
  let deep = view();
  for (let d = 1; d < 18; d++) deep = view({}, deep);
  valid(deep);
  rejects(view({}, deep));
  const cyclic = view();
  cyclic.children.push(cyclic);
  rejects(cyclic);
  rejects(view({}, ...Array(9).fill(words("a".repeat(2048)))));
  const style = { flex: 1, margin: 0, gap: 4, width: 50, height: 60, padding: 3, borderWidth: 1,
    borderRadius: 1, borderColor: "#333", opacity: 1, backgroundColor: "#fff" };
  rejects(view({}, ...Array(390).fill(view({ style }))));
});

test("checks every canvas tuple, coordinate, path group and aggregate drawing limit", () => {
  const drawing = canvas([
    ["rect", 0, 0, 200, 100, "#fff", 3], ["circle", 10, 10, 9.5, "#fff", 1],
    ["line", 10, 10, 70.55, 44.33, "#ffffff99", 0.8], ["arc", 8, 8, 2, 0, 2 * Math.PI, "#ccc", 1],
    ["path", "M0,0 10 10h8v5l-1-4 C1 2 3 4 5 6 Q7 8 9 10 A4 4 0 1 0 3 4Z", "#f00", 1.5],
    ["gradient", 0, 0, 30, 16, "#000", "#fff", "x"],
  ], 200, 100);
  expect(valid(drawing)).toEqual(drawing);
  for (const shape of [
    {}, [], ["constructor"], ["image", "https://example.org"], ["rect", 0, 0, -1, 1, "#fff"],
    ["line", 0, 0, 1, 1, "#fff"], ["line", 0, 0, NaN, 1, "#fff", 2],
    ["circle", 0, 0, 1, "rgb(1,1,1)"], ["circle", 0, 0, 1, "#fff", 3, 2],
    ["arc", 0, 0, 1, 0, Infinity, "#fff", 1], ["gradient", 0, 0, 1, 1, "#fff", "#000", "z"],
    ...["", "H2", "M0", "M0,,0", "M0 0,", "M0 0L", "M0 0 R2 2", "M0 0 Z 1", "M0 0L1e99 2", "M0\n0", "M0 0<script>",
      "M0 0A5 5 0 2 1 5 6", "M0 0L-20000 1", "M3000 0h3000", "M0 0" + "h1".repeat(128),
      "M0 0" + " ".repeat(2048)].map(d => ["path", d, "#fff"]),
  ]) rejects(canvas([shape]));
  rejects(canvas([], 0));
  rejects(canvas([], 2049));
  const scaled = (style: unknown) => node("canvas", { width: 1, height: 1, shapes: [], style });
  rejects(scaled({ width: 4096 }));
  rejects(view({}, scaled({ width: 2048, minHeight: 2048 }), canvas([])));
  rejects(view({}, canvas([], 2048, 2048), canvas([])));
  rejects(view({}, ...Array(17).fill(canvas([]))));
  const shapes = Array(512).fill(["circle", 10, 10, 3, "#abc"]);
  rejects(canvas([...shapes, shapes[0]]));
  rejects(view({}, canvas(shapes), canvas(shapes), canvas([shapes[0]])));
});
