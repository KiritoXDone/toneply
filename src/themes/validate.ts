import type { Action, Element, Press, Shape, Style, Tags, Widget } from "../../templates/theme/sdk";
import { glyphs } from "../ui/glyphs";
import { validSourceKey } from "../media";
import type { ThemeManifest, ThemeSlot } from "./catalog";

// External results are JSON. Apply the same rules to local TSX and copy only
// checked data. A native prop must never come from a getter or a prototype.
function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("主题返回了不支持的界面或操作。");
}

type Fields = Record<string, unknown>;
function data(value: object, key: string): unknown {
  const d = Object.getOwnPropertyDescriptor(value, key);
  check(d?.enumerable && Object.hasOwn(d, "value") && d.value !== undefined);
  return d.value;
}

function fields(value: unknown, names: readonly string[]): Fields {
  check(value && typeof value === "object" && !Array.isArray(value));
  const proto = Object.getPrototypeOf(value);
  check(proto === Object.prototype || proto === null);
  const out: Fields = {};
  for (const name of Reflect.ownKeys(value)) {
    check(typeof name === "string" && names.includes(name));
    out[name] = data(value, name);
  }
  return out;
}

function list(value: unknown, max: number): unknown[] {
  check(Array.isArray(value) && value.length <= max && Object.getPrototypeOf(value) === Array.prototype);
  check(Reflect.ownKeys(value).length === value.length + 1);
  return Array.from({ length: value.length }, (_, i) => data(value, String(i)));
}

const oneOf = <T extends string>(...choices: T[]) =>
  (v: unknown): v is T => typeof v === "string" && choices.includes(v as T);
const range = (min: number, max: number) =>
  (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const integer = (min: number, max: number) => {
  const within = range(min, max);
  return (v: unknown): v is number => within(v) && Number.isInteger(v);
};

function text(value: unknown, max: number, empty = false): value is string {
  return typeof value === "string" && value.length <= max && (empty || !!value.trim()) &&
    !/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ud800-\udfff]/u.test(value);
}

function name(value: unknown, pattern = /^[a-z][a-zA-Z0-9_-]{0,47}$/): value is string {
  return typeof value === "string" && pattern.test(value) &&
    value !== "prototype" && !Object.hasOwn(Object.prototype, value);
}

const simple = oneOf("toggle", "play", "pause", "previous", "next", "shuffle", "repeat", "mute",
  "queue", "stage", "desktop", "mini", "expand", "settings", "themes", "search", "open", "demo",
  "back", "replayLine", "loopLine", "translation", "openSources", "openQuality", "openDevices", "openComments");
const page = oneOf("home", "library", "local", "likes", "history");
const indexAction = oneOf("choose", "playLocal", "line", "libraryOffset", "queueOffset");
const index = integer(0, 0x7fffffff), seek = range(0, 7 * 86400), unit = range(0, 1);
const stateNumber = range(-1_000_000, 1_000_000);

function press(raw: unknown): Press {
  if (simple(raw)) return raw;
  const item = fields(raw, ["type", "page", "name", "key", "value"]);
  const { type, key, value } = item;
  const count = Object.keys(item).length;
  if (type === "set" || type === "option") {
    check(count === 3 && name(key, type === "set" ? /^[a-z][a-zA-Z0-9-]{0,31}$/ : /^[a-z][a-zA-Z0-9]{0,31}$/));
    if (type === "option") {
      check(text(value, 64));
      return { type, key, value };
    }
    check(typeof value === "boolean" || stateNumber(value) || text(value, 256, true));
    return { type, key, value };
  }
  check(count === 2);
  if (type === "source") {
    check(validSourceKey(key));
    return { type, key };
  }
  if (type === "event" || type === "page") {
    check(name(item.name));
    return { type, name: item.name };
  }
  if (type === "go") {
    check(page(item.page));
    return { type, page: item.page };
  }
  check((type === "seek" && seek(value)) || (type === "volume" && unit(value)) ||
    (indexAction(type) && index(value)));
  return { type, value };
}

/** An event can return a single host action or null. It cannot dispatch another event. */
export function validateAction(value: unknown): Action | undefined {
  if (value === null) return;
  const action = press(value);
  if (typeof action === "string") return action;
  check(action.type !== "event");
  return action;
}

function color(value: unknown): value is string {
  return value === "transparent" || (typeof value === "string" &&
    /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value));
}

const coordinate = range(-4096, 4096), size = range(0, 4096);
function percent(value: unknown, min: number) {
  if (typeof value !== "string" || !/^-?(?:\d{1,3}(?:\.\d{1,18})?|\.\d{1,18})%$/.test(value)) return false;
  const n = Number(value.slice(0, -1));
  return n >= min && n <= 100;
}
const dimension = (value: unknown) => size(value) || percent(value, 0);
const offset = (value: unknown) => coordinate(value) || percent(value, -100);
const pad = range(0, 512), margin = range(-512, 512), flex = range(0, 100);
const align = oneOf("center", "flex-start", "flex-end", "stretch");

type Rule = (value: unknown) => boolean;
const styleRules: Record<keyof Style, Rule> = {
  flex, flexGrow: flex, flexShrink: flex, flexDirection: oneOf("row", "column", "row-reverse", "column-reverse"),
  flexWrap: oneOf("nowrap", "wrap"), alignItems: align, alignSelf: align,
  justifyContent: oneOf("center", "flex-start", "flex-end", "space-between", "space-around", "space-evenly"),
  gap: pad, width: dimension, height: dimension, maxWidth: dimension, maxHeight: dimension,
  minWidth: dimension, minHeight: dimension, overflow: oneOf("hidden", "visible"),
  position: oneOf("absolute", "relative"), left: offset, top: offset, right: offset, bottom: offset,
  padding: pad, paddingHorizontal: pad, paddingVertical: pad, paddingTop: pad, paddingRight: pad,
  paddingLeft: pad, paddingBottom: pad, margin, marginHorizontal: margin, marginVertical: margin,
  marginLeft: margin, marginRight: margin, marginBottom: margin, marginTop: margin,
  backgroundColor: color, borderColor: color, borderWidth: range(0, 64), borderRadius: size,
  opacity: unit, color, fontSize: range(1, 192), fontWeight: integer(100, 900),
  font: oneOf("ui", "editorial", "display", "mono"), letterSpacing: range(-32, 32),
  fontFamily: v => text(v, 80) && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._-]*$/u.test(v),
  lineHeight: range(1, 256), textAlign: oneOf("left", "right", "center"), lines: integer(1, 32),
  material: oneOf("flat", "paper", "glass", "raised", "inset"), transition: range(0, 3000),
  rotate: range(-3600, 3600), scale: range(0.01, 8), translateX: coordinate, translateY: coordinate,
  spin: range(250, 120000),
};
const styleNames = Object.keys(styleRules);
const desktopTypeRules: Partial<Record<keyof Style, Rule>> = {
  fontSize: range(8, 96), lineHeight: range(8, 128), lines: integer(1, 4), letterSpacing: range(-12, 12),
};
const desktopStyles = ["font", "fontFamily", "fontSize", "fontWeight", "textAlign", "lineHeight", "letterSpacing",
  "lines", "color", "opacity", "flex", "alignItems", "justifyContent", "gap", "padding",
  "paddingVertical", "paddingHorizontal"];
const previewStyles = styleNames.filter(k => !["left", "top", "bottom", "right", "translateX", "translateY",
  "scale", "rotate", "transition", "spin", "position"].includes(k));

function style(raw: unknown, slot: ThemeSlot): Fields {
  const desktop = slot === "desktopLyrics", preview = slot === "settings";
  const out = fields(raw, desktop ? desktopStyles : preview ? previewStyles : styleNames);
  for (const k of Object.keys(out) as (keyof Style)[]) {
    const accept = desktop ? desktopTypeRules[k] ?? styleRules[k] : styleRules[k];
    check(accept(out[k]));
    if (preview) check(out[k] !== "visible" && (!k.startsWith("margin") || size(out[k])));
  }
  return out;
}

// NSH accepts a valid prefix of an SVG path. Check complete command groups
// here, including implicit repetitions, flags and the ends of relative moves.
const arity: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
function path(data: unknown): number {
  check(text(data, 2048) && /^ *[Mm][MmLlHhVvCcSsQqTtAaZz0-9., +\-]*$/.test(data));
  check(!/[a-z] *,|, *(?:,|[a-z]|$)/i.test(data));
  const parts = data.match(/[a-z]|[+-]?(?:\d+(?:\.\d*)?|\.\d+)|[^ ,]/gi)!;
  let i = 0, steps = 0, cmd = "", x = 0, y = 0, startX = 0, startY = 0;
  while (i < parts.length) {
    if (/^[a-z]$/i.test(parts[i])) cmd = parts[i++];
    const op = cmd.toUpperCase(), count = arity[op];
    check(cmd && ++steps <= 128 && i + count <= parts.length);
    if (op === "Z") {
      x = startX;
      y = startY;
      cmd = "";
      continue;
    }
    const args = parts.slice(i, i + count);
    i += count;
    const nums = args.map(Number);
    check(args.every(part => part.length <= 24) && nums.every(coordinate));
    if (op === "A") {
      check(nums[0] >= 0 && nums[1] >= 0 && /^[01]$/.test(args[3]) && /^[01]$/.test(args[4]));
    }
    const ox = op === cmd ? 0 : x, oy = op === cmd ? 0 : y;
    if (op === "H") x = ox + nums[0];
    else if (op === "V") y = oy + nums[0];
    else {
      for (let j = op === "A" ? 5 : 0; j < count; j += 2) {
        x = ox + nums[j];
        y = oy + nums[j + 1];
        check(coordinate(x) && coordinate(y));
      }
    }
    check(coordinate(x) && coordinate(y));
    if (op === "M") {
      startX = x;
      startY = y;
      cmd = cmd === "m" ? "l" : "L";
    }
  }
  return steps;
}

const pen = range(0.01, 64), angle = range(-3600, 3600);
const shapeRules: Record<Shape[0], [Rule[], Rule?]> = {
  rect: [[coordinate, coordinate, size, size, color], size],
  circle: [[coordinate, coordinate, size, color], pen],
  line: [[coordinate, coordinate, coordinate, coordinate, color, pen]],
  arc: [[coordinate, coordinate, size, angle, angle, color, pen]],
  path: [[v => typeof v === "string", color], pen],
  gradient: [[coordinate, coordinate, size, size, color, color], oneOf("x", "y")],
};

const base = ["key", "style", "label"];
const properties: Record<keyof Tags, string[]> = {
  view: [...base, "press", "hold", "gesture", "dragWindow", "disabled", "selected"],
  scroll: base, text: [...base, "text", "runs"], icon: [...base, "name", "size", "color"],
  cover: [...base, "size", "radius"], canvas: [...base, "width", "height", "shapes"],
  slot: ["key", "name", "full"], native: ["key", "name", "inverse", "compact", "color"],
};
const mounts: Partial<Record<ThemeSlot, ThemeSlot[]>> = {
  shell: ["home", "library", "player", "playerBar", "lyrics"],
  player: ["playerBar", "lyrics"], home: ["lyrics"],
};
const widgets: Record<ThemeSlot, Widget[]> = {
  shell: ["sidebar", "topbar"], home: ["content"], library: ["content"], player: ["stage"],
  playerBar: ["bar"], queue: ["queue"], lyrics: ["lyrics"], mini: ["mini"],
  desktopLyrics: ["floating"], settings: [],
};
const shared = oneOf("transport", "seek", "progress", "volume", "spectrum", "waveform");
const draggable = oneOf("mini", "shell", "player");
const iconSize = range(1, 256), coverSize = range(1, 1024), canvasSide = range(1, 2048);

// The drawing coordinates and the view's explicit dimensions can differ.
// Charge the larger extent so a 1 × 1 coordinate space cannot hide a large canvas.
function canvasExtent(side: unknown, dimension: unknown, minimum: unknown): number {
  check(canvasSide(side));
  const extent = Math.max(side, typeof dimension === "number" ? dimension : 0,
    typeof minimum === "number" ? minimum : 0);
  check(canvasSide(extent));
  return extent;
}

/** Validate one complete slot before it can reach the native renderer. */
export function validateTree(value: unknown, slot: ThemeSlot, manifest: ThemeManifest): Element {
  check(Object.hasOwn(widgets, slot) && manifest.slots.includes(slot));
  const desktop = slot === "desktopLyrics", preview = slot === "settings";
  if (desktop) check(!manifest.subscriptions?.desktopLyrics?.some(topic => topic !== "lyrics"));
  const mounted = new Set<string>(), native = new Set<string>();
  let nodes = 0, chars = 0, styles = 0, canvases = 0, area = 0, shapes = 0, segments = 0, pathChars = 0;

  function shape(raw: unknown): Shape {
    const tuple = list(raw, 8), op = tuple[0];
    check(typeof op === "string" && Object.hasOwn(shapeRules, op) && ++shapes <= 1024);
    const [required, extra] = shapeRules[op as Shape[0]];
    check(tuple.length === required.length + 1 ||
      (tuple.length === required.length + 2 && extra?.(tuple[tuple.length - 1])));
    check(required.every((accept, i) => accept(tuple[i + 1])));
    if (op === "path") {
      const d = tuple[1];
      check(typeof d === "string" && (pathChars += d.length) <= 16384 && (segments += path(d)) <= 1024);
    }
    return tuple as Shape;
  }

  function visit(raw: unknown, depth: number): Element {
    check(++nodes <= (desktop ? 24 : 400) && depth <= 18);
    const node = fields(raw, ["kind", "props", "children"]);
    check(typeof node.kind === "string" && Object.hasOwn(properties, node.kind));
    const kind = node.kind as keyof Tags;
    if (desktop) check(kind === "view" || kind === "text" || kind === "native");
    if (preview) check(kind !== "native" && kind !== "slot" && kind !== "scroll");
    const p = fields(node.props, properties[kind]);
    if (p.key !== undefined) check(name(p.key, /^[a-z0-9][a-z0-9-]{0,63}$/));
    if (p.label !== undefined) {
      check(text(p.label, 512));
      chars += p.label.length;
    }
    const layout = p.style === undefined ? undefined : style(p.style, slot);
    if (layout) {
      check((styles += Object.keys(layout).length) <= 4096);
      p.style = layout;
    }
    if (p.color !== undefined) check(color(p.color));
    for (const key of ["disabled", "selected", "dragWindow", "full", "inverse", "compact"])
      if (p[key] !== undefined) check(typeof p[key] === "boolean");

    switch (kind) {
      case "view":
        if (p.dragWindow) check(draggable(slot));
        if (p.press !== undefined || p.hold !== undefined || p.gesture !== undefined) {
          check(!desktop && !preview && p.label !== undefined);
          if (p.gesture !== undefined) check(name(p.gesture));
          for (const key of ["press", "hold"]) if (p[key] !== undefined) {
            const action = press(p[key]);
            if (typeof action === "object" && action.type === "option") {
              check(manifest.options?.some(o => o.key === action.key && o.choices.some(c => c.value === action.value)));
            }
            p[key] = action;
          }
        }
        break;
      case "text": {
        const max = desktop ? 512 : 2048;
        if (p.runs !== undefined) {
          check(p.text === undefined);
          const runs = list(p.runs, desktop ? 8 : 64);
          check(runs.length > 0 && (nodes += runs.length) <= (desktop ? 24 : 400));
          let length = 0;
          p.runs = runs.map(run => {
            const tuple = list(run, 2);
            check(tuple.length === 2 && text(tuple[0], max, true) && color(tuple[1]));
            length += tuple[0].length;
            check(length <= max);
            return tuple;
          });
          chars += length;
        } else {
          check(text(p.text, max, true));
          chars += p.text.length;
        }
        break;
      }
      case "icon":
        check(typeof p.name === "string" && Object.hasOwn(glyphs, p.name));
        check(p.size === undefined || iconSize(p.size));
        break;
      case "cover":
        check(coverSize(p.size) && (p.radius === undefined || size(p.radius)));
        break;
      case "canvas": {
        const width = canvasExtent(p.width, layout?.width, layout?.minWidth);
        const height = canvasExtent(p.height, layout?.height, layout?.minHeight);
        check(++canvases <= 16 && (area += width * height) <= 4 * 1024 * 1024);
        p.shapes = list(p.shapes, 512).map(shape);
        break;
      }
      case "slot":
        check(typeof p.name === "string" && mounts[slot]?.includes(p.name as ThemeSlot) &&
          !mounted.has(p.name) && (!manifest.mounts || manifest.mounts.includes(p.name as ThemeSlot)));
        mounted.add(p.name);
        break;
      case "native":
        check(typeof p.name === "string");
        if (shared(p.name)) check(!desktop && !preview);
        else {
          check(widgets[slot].includes(p.name as Widget) && !native.has(p.name));
          native.add(p.name);
        }
        break;
    }
    check(chars <= (desktop ? 1024 : 16384));
    const children = list(node.children, kind === "view" || kind === "scroll" ? 400 - nodes : 0);
    if (!children.length) return { kind, props: p, children: [] };
    const keys = new Set<string>();
    return { kind, props: p, children: children.map(child => {
      const item = visit(child, depth + 1);
      if (item.props.key !== undefined) {
        check(!keys.has(item.props.key));
        keys.add(item.props.key);
      }
      return item;
    }) };
  }
  return visit(value, 1);
}
