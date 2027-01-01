import { platform } from "nsh";

export const linux = platform.os === "linux";
export const macos = platform.os === "macos";
export const windows = platform.os === "windows";
export const singleWindow = windows || linux;
// GTK supplies its own decoration outside the app's content area.
export const mainToolbarHeight = singleWindow ? 48 : 42;
export const mainCaptionHeight = linux ? 0 : mainToolbarHeight;
export const onDevice = macos ? "这台 Mac 上" : "本机";

/** Keep the visible shortcut in sync with NSH's platform-specific "mod". */
export function shortcut(label: string) {
  return singleWindow ? label.replaceAll("⇧ ⌘ ", "Ctrl+Shift+").replace(/⌘ ?/g, "Ctrl+") : label;
}
