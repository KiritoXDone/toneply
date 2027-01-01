import { platform } from "nsh";

export const windows = platform.os === "windows";
export const mainCaptionHeight = windows ? 48 : 42;
export const onDevice = windows ? "本机" : "这台 Mac 上";

/** Keep the visible shortcut in sync with NSH's platform-specific "mod". */
export function shortcut(label: string) {
  return windows ? label.replaceAll("⇧ ⌘ ", "Ctrl+Shift+").replace(/⌘ ?/g, "Ctrl+") : label;
}
