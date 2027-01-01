import { displays, Window } from "nsh/desktop";

export const desktopSize = { width: 760, height: 114 };
export function place() {
  const main = Window.get("main")?.state();
  const area = main?.display?.visibleBounds ?? displays().find(d => d.primary)?.visibleBounds ?? displays()[0]?.visibleBounds;
  if (!area) return "center" as const;
  const { origin, size } = area;
  return { x: origin.x + (size.width - desktopSize.width) / 2, y: origin.y + size.height - desktopSize.height - 46 };
}
export function resetDesktopPosition() {
  const origin = place();
  if (origin !== "center") Window.get("lyrics")?.setBounds({ origin, size: desktopSize });
  else Window.get("lyrics")?.center();
}
