import type { TitleBarArea } from "nsh/desktop";

// GTK reports physical edges in logical points. The toolbar starts after the
// sidebar, while a collapsed rail may be narrower than the button group.
export function gtkToolbar(bar: TitleBarArea, sidebar: number, gutter: number) {
  return {
    // The navigation cluster carries a -8 leading margin. Leave 12pt clear.
    left: Math.max(gutter, bar.left - sidebar + 20),
    right: bar.right ? bar.right + 16 : gutter,
  };
}

export function gtkStage(bar: TitleBarArea) {
  return { left: bar.left ? bar.left + 12 : 8, right: bar.right + 16 };
}
