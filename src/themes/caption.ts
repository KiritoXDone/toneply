import type { Element } from "../../templates/theme/sdk";

export type HeaderTone = "light" | "dark" | "player" | "stage" | "unknown";

// Determine the backing of the top-right buttons from already validated
// layout data. No pixel reads, native color changes or package-specific IDs.
export function headerTone(root: Element): HeaderTone {
  let color: string | undefined;
  let node: Element | undefined = root;
  while (node) {
    const { props, kind } = node;
    if (kind === "slot" && props.name === "player") return "player";
    if (kind === "native" && props.name === "stage") return "stage";
    if (kind !== "view") break;
    const fill = props.style?.backgroundColor;
    if (fill && fill !== "transparent") color = fill;
    if (props.dragWindow || props.style?.flexDirection === "row") break;
    node = node.children[0];
  }
  if (!color) return "unknown";
  let hex = color.slice(1);
  if (hex.length <= 4) hex = hex.replace(/./g, (digit) => digit + digit);
  if (hex.length === 8 && hex.slice(6).toLowerCase() !== "ff") return "unknown";
  const linear = (offset: number) => {
    const v = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * linear(0) + 0.7152 * linear(2) + 0.0722 * linear(4);
  // Where black and white give equal contrast against a solid surface.
  return luminance < 0.179 ? "dark" : "light";
}
