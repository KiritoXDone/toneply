import { platform } from "nsh";

export const linux = platform.os === "linux";
export const macos = platform.os === "macos";
export const windows = platform.os === "windows";
export const singleWindow = windows || linux;
export const mainToolbarHeight = singleWindow ? 48 : 42;
export const mainCaptionHeight = mainToolbarHeight;
export const onDevice = macos ? "这台 Mac 上" : "本机";

/** Keep the visible shortcut in sync with NSH's platform-specific "mod". */
export function shortcut(label: string) {
  return singleWindow ? label.replaceAll("⇧ ⌘ ", "Ctrl+Shift+").replace(/⌘ ?/g, "Ctrl+") : label;
}
