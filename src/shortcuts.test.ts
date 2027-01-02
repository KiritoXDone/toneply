import { expect, test } from "nsh/test";
import {
  allowsAlwaysWhen,
  defaultShortcut,
  findShortcutConflict,
  hasCustomShortcuts,
  normalizeShortcut,
  reservedShortcutReason,
  resetShortcut,
  resolveShortcuts,
  sanitizeShortcuts,
  updateShortcut,
} from "./shortcuts";

test("normalizes modifiers, aliases, and platform mod keys", () => {
  expect(normalizeShortcut("Mod+Shift+M", true)).toBe("shift+cmd+m");
  expect(normalizeShortcut("Mod+Shift+M", false)).toBe("ctrl+shift+m");
  expect(normalizeShortcut("Option+Command+Left", true)).toBe("alt+cmd+left");
  expect(normalizeShortcut("Control+Plus", false)).toBe("ctrl+=");
  expect(normalizeShortcut("  ", false)).toBe(undefined);
  expect(normalizeShortcut("ctrl+ctrl+k", false)).toBe(undefined);
  expect(normalizeShortcut("ctrl+", false)).toBe(undefined);
});

test("rejects platform-reserved, focus, and editing keystrokes", () => {
  expect(reservedShortcutReason("cmd+q", true)).toBeTruthy();
  expect(reservedShortcutReason("cmd+h", true)).toBeTruthy();
  expect(reservedShortcutReason("cmd+m", true)).toBeTruthy();
  expect(reservedShortcutReason("ctrl+cmd+f", true)).toBeTruthy();
  expect(reservedShortcutReason("ctrl+q", false)).toBeTruthy();
  expect(reservedShortcutReason("alt+f4", false)).toBeTruthy();
  expect(reservedShortcutReason("f11", false)).toBeTruthy();
  expect(reservedShortcutReason("escape", false)).toBeTruthy();
  expect(reservedShortcutReason("tab", false)).toBeTruthy();
  expect(reservedShortcutReason("enter", false)).toBeTruthy();
  expect(reservedShortcutReason("ctrl+c", false)).toBeTruthy();
  expect(reservedShortcutReason("cmd+v", true)).toBeTruthy();

  expect(reservedShortcutReason("space", false)).toBe(undefined);
  expect(reservedShortcutReason("ctrl+shift+p", false)).toBe(undefined);
  expect(reservedShortcutReason("alt+p", true)).toBe(undefined);
  expect(reservedShortcutReason("f5", false)).toBe(undefined);
});

test("only allows always-when firing for modified or function keys", () => {
  expect(allowsAlwaysWhen("ctrl+k", false)).toBe(true);
  expect(allowsAlwaysWhen("alt+left", false)).toBe(true);
  expect(allowsAlwaysWhen("f8", false)).toBe(true);
  expect(allowsAlwaysWhen("k", false)).toBe(false);
  expect(allowsAlwaysWhen("shift+k", false)).toBe(false);
  expect(allowsAlwaysWhen("space", false)).toBe(false);
});

test("detects conflicts, remaps cleanly, clears, and resets defaults", () => {
  const initial = undefined;
  expect(hasCustomShortcuts(initial, false)).toBe(false);
  expect(findShortcutConflict(initial, "mute", "ctrl+k", false)).toBe("search");
  expect(findShortcutConflict(initial, "search", "ctrl+k", false)).toBe(undefined);

  const remapped = updateShortcut(initial, "mute", "ctrl+k", "search", false);
  expect(hasCustomShortcuts(remapped, false)).toBe(true);
  const resolved = resolveShortcuts(remapped, false);
  expect(resolved.mute).toBe("ctrl+k");
  expect(resolved.search).toBe("");

  const restoredSearch = resetShortcut(remapped, "search", false);
  const resolvedAfterReset = resolveShortcuts(restoredSearch, false);
  expect(resolvedAfterReset.search).toBe(defaultShortcut("search", false));
  expect(resolvedAfterReset.mute).toBe("");

  const fullyDefault = resetShortcut(restoredSearch, "mute", false);
  expect(fullyDefault).toBe(undefined);
  expect(hasCustomShortcuts(fullyDefault, false)).toBe(false);
});

test("sanitizes persisted shortcut overrides and drops invalid or duplicate entries", () => {
  const clean = sanitizeShortcuts({
    mute: "Ctrl+Shift+U",
    search: "",
    previous: "ctrl+q",
    next: "ctrl+shift+u",
    unknownKey: "alt+x",
    desktopLyrics: "d",
  }, false);
  expect(clean).toEqual({
    mute: "ctrl+shift+u",
    search: "",
  });
});
