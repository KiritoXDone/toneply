import { keymap } from "nsh";
import { macos, singleWindow } from "./desktopPlatform";

export type ShortcutGroup = "playback" | "navigation" | "lyrics";

export type ShortcutSpec = {
  readonly id: ShortcutId;
  readonly group: ShortcutGroup;
  readonly label: string;
  readonly localLabel?: string;
  readonly defaultKey: string;
  readonly mini?: boolean;
  readonly alwaysWhenMod?: boolean;
};

export const shortcutGroups: readonly { id: ShortcutGroup; title: string }[] = [
  { id: "playback", title: "播放控制" },
  { id: "navigation", title: "窗口与导航" },
  { id: "lyrics", title: "歌词与播放页" },
];

export const shortcutDefs = [
  { id: "playPause", group: "playback", label: "播放或暂停 · 长按轻声", defaultKey: "space", mini: true },
  { id: "seekBack", group: "playback", label: "快退 5 秒", defaultKey: "left", mini: true },
  { id: "seekForward", group: "playback", label: "快进 5 秒", defaultKey: "right", mini: true },
  { id: "previous", group: "playback", label: "上一首", defaultKey: "mod+left", mini: true },
  { id: "next", group: "playback", label: "下一首", defaultKey: "mod+right", mini: true },
  { id: "volumeUp", group: "playback", label: "增大音量", defaultKey: "mod+up", mini: true },
  { id: "volumeDown", group: "playback", label: "减小音量", defaultKey: "mod+down", mini: true },
  { id: "mute", group: "playback", label: "静音", defaultKey: "m", mini: true },

  { id: "search", group: "navigation", label: "搜索音乐", localLabel: "筛选本机音乐", defaultKey: "mod+k", alwaysWhenMod: true },
  { id: "queue", group: "navigation", label: "播放队列", defaultKey: "mod+j", alwaysWhenMod: true },
  { id: "toggleStage", group: "navigation", label: "播放页", defaultKey: "mod+l" },
  { id: "miniPlayer", group: "navigation", label: "迷你播放器", defaultKey: "mod+shift+m" },
  { id: "openLocal", group: "navigation", label: "打开本机音乐", defaultKey: "mod+o", alwaysWhenMod: true },
  { id: "newPlaylist", group: "navigation", label: "新建歌单", defaultKey: "mod+n", alwaysWhenMod: true },
  { id: "settings", group: "navigation", label: singleWindow ? "设置" : "偏好设置", defaultKey: "mod+,", alwaysWhenMod: true },
  { id: "back", group: "navigation", label: "返回", defaultKey: singleWindow ? "alt+left" : "mod+[", alwaysWhenMod: true },
  { id: "forward", group: "navigation", label: "前进", defaultKey: singleWindow ? "alt+right" : "mod+]", alwaysWhenMod: true },
  { id: "fullScreen", group: "navigation", label: "切换全屏", defaultKey: "f" },
  { id: "openSources", group: "navigation", label: "音乐来源", defaultKey: "mod+shift+s", mini: true, alwaysWhenMod: true },
  { id: "openThemes", group: "navigation", label: "主题与搭配", defaultKey: "mod+shift+t", mini: true, alwaysWhenMod: true },
  { id: "resetTheme", group: "navigation", label: "恢复默认外观", defaultKey: "mod+shift+0", mini: true, alwaysWhenMod: true },

  { id: "desktopLyrics", group: "lyrics", label: "桌面歌词", defaultKey: "d", mini: true },
  { id: "translation", group: "lyrics", label: "显示译文", defaultKey: "t" },
  { id: "nextLine", group: "lyrics", label: "下一句歌词", defaultKey: "j" },
  { id: "prevLine", group: "lyrics", label: "上一句歌词", defaultKey: "k" },
  { id: "replayLine", group: "lyrics", label: "重听本句歌词", defaultKey: "l" },
  { id: "loopLine", group: "lyrics", label: "单句循环", defaultKey: "r" },
] as const;

export type ShortcutId = (typeof shortcutDefs)[number]["id"];
export type ShortcutOverrides = Partial<Record<ShortcutId, string>>;
export type ResolvedShortcuts = Record<ShortcutId, string>;

export const shortcutList: readonly ShortcutSpec[] = shortcutDefs;
const defById = new Map<ShortcutId, ShortcutSpec>(shortcutList.map(item => [item.id, item]));

export function isShortcutId(value: string): value is ShortcutId {
  return defById.has(value as ShortcutId);
}

export function shortcutSpec(id: ShortcutId): ShortcutSpec {
  return defById.get(id)!;
}

export function shortcutTitle(id: ShortcutId, hasSource = true): string {
  const spec = shortcutSpec(id);
  return !hasSource && spec.localLabel ? spec.localLabel : spec.label;
}

const namedKeys = new Set([
  "space", "enter", "escape", "tab", "backspace", "delete", "insert",
  "up", "down", "left", "right", "home", "end", "pageup", "pagedown",
]);
const charKeys = new Set("abcdefghijklmnopqrstuvwxyz0123456789-=[]\\;',./`".split(""));

type Parsed = { ctrl: boolean; alt: boolean; shift: boolean; cmd: boolean; key: string };

function parseParts(raw: string, apple = macos): Parsed | undefined {
  if (typeof raw !== "string") return;
  const text = raw.trim().toLowerCase();
  if (!text || text.length > 48 || /\s/.test(text)) return;
  let modPart = "";
  let keyPart = text;
  if (text === "+" || text.endsWith("++")) {
    modPart = text.length > 1 ? text.slice(0, -2) : "";
    keyPart = "=";
  } else {
    const idx = text.lastIndexOf("+");
    if (idx >= 0) {
      modPart = text.slice(0, idx);
      keyPart = text.slice(idx + 1);
    }
  }
  if (!keyPart) return;
  let key = keyPart;
  if (key === "plus") key = "=";
  else if (key === "minus") key = "-";
  else if (key === "esc") key = "escape";
  else if (key === "return") key = "enter";
  else if (key === "del") key = "delete";
  else if (/^f([1-9]|1\d|2[0-4])$/.test(key)) {
    // valid function key f1..f24
  } else if (!namedKeys.has(key) && !charKeys.has(key)) {
    return;
  }
  const mods = { ctrl: false, alt: false, shift: false, cmd: false };
  if (modPart) {
    for (const token of modPart.split("+")) {
      if (!token) return;
      if (token === "ctrl" || token === "control") {
        if (mods.ctrl) return;
        mods.ctrl = true;
      } else if (token === "alt" || token === "option" || token === "opt") {
        if (mods.alt) return;
        mods.alt = true;
      } else if (token === "shift") {
        if (mods.shift) return;
        mods.shift = true;
      } else if (token === "cmd" || token === "command" || token === "meta" || token === "super" || token === "win") {
        if (mods.cmd) return;
        mods.cmd = true;
      } else if (token === "mod" || token === "cmdorctrl") {
        if (apple) {
          if (mods.cmd) return;
          mods.cmd = true;
        } else {
          if (mods.ctrl) return;
          mods.ctrl = true;
        }
      } else {
        return;
      }
    }
  }
  return { ...mods, key };
}

function formatCanonical(p: Parsed): string {
  const parts: string[] = [];
  if (p.ctrl) parts.push("ctrl");
  if (p.alt) parts.push("alt");
  if (p.shift) parts.push("shift");
  if (p.cmd) parts.push("cmd");
  parts.push(p.key);
  return parts.join("+");
}

/** Normalize a keystroke for the current platform, or return undefined if invalid. */
export function normalizeShortcut(raw: string, apple = macos): string | undefined {
  const parsed = parseParts(raw, apple);
  return parsed ? formatCanonical(parsed) : undefined;
}

/** Explain why a keystroke cannot be bound by the user, or undefined when allowed. */
export function reservedShortcutReason(raw: string, apple = macos): string | undefined {
  const p = parseParts(raw, apple);
  if (!p) return "无法识别该按键组合。";
  const bare = !p.ctrl && !p.alt && !p.shift && !p.cmd;
  const only = (ctrl: boolean, alt: boolean, shift: boolean, cmd: boolean) =>
    p.ctrl === ctrl && p.alt === alt && p.shift === shift && p.cmd === cmd;

  // Keys owned by focus navigation, confirmation, or recording controls.
  if (p.key === "escape" && bare) return "Esc 固定用于关闭浮层或取消录制。";
  if (p.key === "tab" && !p.ctrl && !p.alt && !p.cmd) return "Tab 固定用于切换焦点。";
  if ((p.key === "enter" || p.key === "backspace" || p.key === "delete") && bare) {
    return "该按键用于确认或编辑，请配合修饰键使用。";
  }

  // Platform-reserved bindings rejected by NSH's keymap.bind().
  if (apple) {
    if (p.key === "q" && only(false, false, false, true)) return "该快捷键由系统保留用于退出应用。";
    if (p.key === "h" && (only(false, false, false, true) || only(false, true, false, true))) return "该快捷键由系统保留用于隐藏应用。";
    if (p.key === "m" && only(false, false, false, true)) return "该快捷键由系统保留用于最小化窗口。";
    if (p.key === "f" && only(true, false, false, true)) return "该快捷键由系统保留用于切换全屏。";
    if (p.key === "w" && only(false, false, false, true)) return "该快捷键用于关闭窗口，无法重绑。";
  } else {
    if (p.key === "q" && only(true, false, false, false)) return "该快捷键由系统保留用于退出应用。";
    if (p.key === "f4" && only(false, true, false, false)) return "该快捷键由系统保留用于关闭窗口。";
    if (p.key === "f11" && bare) return "F11 由系统保留用于切换全屏。";
  }

  // Standard clipboard / editing shortcuts so text boxes remain predictable.
  const modOnly = apple ? only(false, false, false, true) : only(true, false, false, false);
  const modShiftOnly = apple ? only(false, false, true, true) : only(true, false, true, false);
  if (modOnly && ["a", "c", "v", "x", "z", "y"].includes(p.key)) return "该快捷键用于文本编辑，无法重绑。";
  if (modShiftOnly && p.key === "z") return "该快捷键用于重做编辑，无法重绑。";

  return undefined;
}

/** Whether a shortcut can safely fire while a text input has focus. */
export function allowsAlwaysWhen(stroke: string, apple = macos): boolean {
  const p = parseParts(stroke, apple);
  if (!p) return false;
  if (/^f\d+$/.test(p.key)) return true;
  if (!p.ctrl && !p.alt && !p.cmd) return false;
  // Never steal arrows/editing keys with modifiers like Alt+Arrow inside text unless it's pure nav,
  // and never steal plain clipboard/select keys.
  if ((p.cmd || p.ctrl) && !p.alt && !p.shift && ["a", "c", "v", "x", "y", "z"].includes(p.key)) return false;
  if (["backspace", "delete", "enter", "tab", "escape"].includes(p.key)) return false;
  return true;
}

/** Default canonical keystroke for a command on the current platform. */
export function defaultShortcut(id: ShortcutId, apple = macos): string {
  return normalizeShortcut(shortcutSpec(id).defaultKey, apple)!;
}

/** Sanitize user overrides for storage and decoding. */
export function sanitizeShortcuts(raw: unknown, apple = macos): ShortcutOverrides | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: ShortcutOverrides = {};
  const claimed = new Set<string>();
  const record = raw as Record<string, unknown>;
  for (const [id, value] of Object.entries(record)) {
    if (!isShortcutId(id) || typeof value !== "string") continue;
    if (value === "") {
      out[id] = "";
      continue;
    }
    const normalized = normalizeShortcut(value, apple);
    if (!normalized || reservedShortcutReason(normalized, apple)) continue;
    if (normalized === defaultShortcut(id, apple)) continue;
    if (claimed.has(normalized)) continue;
    claimed.add(normalized);
    out[id] = normalized;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Resolve all commands to their active canonical keystroke (or "" when unbound). */
export function resolveShortcuts(overrides?: ShortcutOverrides, apple = macos): ResolvedShortcuts {
  const result = {} as ResolvedShortcuts;
  // Explicit overrides take precedence; if an override occupies another command's
  // default key (e.g. from imported state), keep the override and leave default clear.
  const overriddenKeys = new Set<string>();
  for (const def of shortcutDefs) {
    const custom = overrides?.[def.id];
    if (custom === "") {
      result[def.id] = "";
    } else if (typeof custom === "string") {
      const normalized = normalizeShortcut(custom, apple);
      if (normalized && !reservedShortcutReason(normalized, apple)) {
        result[def.id] = normalized;
        overriddenKeys.add(normalized);
      }
    }
  }
  for (const def of shortcutDefs) {
    if (result[def.id] !== undefined) continue;
    const base = defaultShortcut(def.id, apple);
    result[def.id] = overriddenKeys.has(base) ? "" : base;
  }
  return result;
}

export function shortcutFor(overrides: ShortcutOverrides | undefined, id: ShortcutId, apple = macos): string {
  return resolveShortcuts(overrides, apple)[id];
}

export function isDefaultShortcut(overrides: ShortcutOverrides | undefined, id: ShortcutId, apple = macos): boolean {
  return shortcutFor(overrides, id, apple) === defaultShortcut(id, apple);
}

export function hasCustomShortcuts(overrides?: ShortcutOverrides, apple = macos): boolean {
  if (!overrides) return false;
  return shortcutDefs.some(def => !isDefaultShortcut(overrides, def.id, apple));
}

export function findShortcutConflict(overrides: ShortcutOverrides | undefined, target: ShortcutId, stroke: string, apple = macos): ShortcutId | undefined {
  const normalized = normalizeShortcut(stroke, apple);
  if (!normalized) return undefined;
  const resolved = resolveShortcuts(overrides, apple);
  for (const def of shortcutDefs) {
    if (def.id !== target && resolved[def.id] === normalized) return def.id;
  }
  return undefined;
}

export function updateShortcut(
  overrides: ShortcutOverrides | undefined,
  id: ShortcutId,
  next: string,
  clearConflict?: ShortcutId,
  apple = macos,
): ShortcutOverrides | undefined {
  const map: ShortcutOverrides = { ...(overrides ?? {}) };
  if (clearConflict && clearConflict !== id) {
    map[clearConflict] = "";
  }
  if (next === "") {
    map[id] = "";
  } else {
    const normalized = normalizeShortcut(next, apple);
    if (!normalized) return overrides;
    if (normalized === defaultShortcut(id, apple)) delete map[id];
    else map[id] = normalized;
  }
  // Remove redundant overrides whose resolved value equals default.
  for (const def of shortcutDefs) {
    if (map[def.id] === defaultShortcut(def.id, apple)) delete map[def.id];
  }
  return Object.keys(map).length ? map : undefined;
}

export function resetShortcut(overrides: ShortcutOverrides | undefined, id: ShortcutId, apple = macos): ShortcutOverrides | undefined {
  const base = defaultShortcut(id, apple);
  const conflict = findShortcutConflict(overrides, id, base, apple);
  return updateShortcut(overrides, id, base, conflict, apple);
}

/** Format a keystroke for menus and UI hints using NSH's platform labeler. */
export function shortcutLabel(stroke: string): string {
  if (!stroke) return "";
  if (stroke === "space") return "空格";
  try {
    return keymap.label(stroke);
  } catch {
    return stroke;
  }
}

export function shortcutHint(overrides: ShortcutOverrides | undefined, id: ShortcutId): string {
  return shortcutLabel(shortcutFor(overrides, id));
}

export function withShortcut(label: string, overrides: ShortcutOverrides | undefined, id: ShortcutId, show = true, gap = "  "): string {
  if (!show) return label;
  const hint = shortcutHint(overrides, id);
  return hint ? label + gap + hint : label;
}

export function menuShortcut(overrides: ShortcutOverrides | undefined, id: ShortcutId): string | undefined {
  const stroke = shortcutFor(overrides, id);
  return stroke || undefined;
}
