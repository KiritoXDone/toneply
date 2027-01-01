import { signal, windowSize } from "nsh";
import { singleWindow } from "../desktopPlatform";

// NSH reports the oldest live window's size. A floating lyric window can
// outlive the main window, so measure the one real navigation pane directly.
const frame = singleWindow ? {
  width: signal(0), height: signal(0), manual: signal<boolean | undefined>(),
} : undefined;
export function measureFrame(size: { width: number; height: number }) {
  if (frame && size.width > 0 && size.height > 0) {
    frame.width.set(size.width);
    frame.height.set(size.height);
  }
}
export const mainWidth = () => frame?.width() || windowSize().width;
export const mainHeight = () => frame?.height() || windowSize().height;
export const compactPane = () => singleWindow && (mainWidth() < 900 || (frame?.manual() ?? mainWidth() < 1008));
export const togglePane = () => frame?.manual.set(!compactPane());
