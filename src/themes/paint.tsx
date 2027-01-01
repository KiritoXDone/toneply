import { Canvas, computed, Path2D, reduceMotion, type CanvasRenderingContext2D, type TextStyle } from "nsh";
import type { Shape, Style } from "../../templates/theme/sdk";
import { linux, windows } from "../desktopPlatform";
import { useApp } from "../store";
import { uiFont } from "../ui/kit";
import { listen } from "./screen";

const fonts = {
  ui: uiFont,
  mono: {
    fontFamily: linux ? "monospace, Noto Sans CJK SC" : windows ? "Cascadia Mono, Consolas, Microsoft YaHei UI" : "Menlo, PingFang SC",
    fontVariant: "tabular-nums" as const,
  },
  editorial: { fontFamily: linux ? "Noto Serif CJK SC, serif" : windows ? "Georgia, SimSun, serif" : "New York, Songti SC, Georgia, serif" },
  display: {
    fontFamily: linux ? "system-ui, Noto Sans CJK SC, sans-serif" : windows ? "Segoe UI Variable Display, Microsoft YaHei UI" : "Avenir Next, PingFang SC",
  },
};
const materials = {
  paper: { boxShadow: "0 2px 6px #13151516" },
  raised: { boxShadow: "inset 0 1px 0 #FFFFFF70, inset 0 -3px 0 #00000032, 0 2px 3px #00000036" },
  inset: { boxShadow: "inset 0 2px 4px #00000058" },
  glass: { backdropFilter: "blur(14px) saturate(130%)", borderColor: "#FFFFFF24", borderWidth: 1 },
  flat: {},
};

// Only SDK style fields that passed the tree validator reach this function.
// In particular themes cannot create native windows, focus traps or classes.
export function style(s: Style | undefined, moving: () => boolean, text = false): TextStyle {
  if (!s) return text ? ({ ...uiFont, numberOfLines: 1, textOverflow: "ellipsis" } as TextStyle) : {};
  const { font, lines, material, spin, rotate, scale, translateX, translateY, transition, ...plain } = s;
  const result: TextStyle = {
    ...(text ? { ...fonts[font ?? "ui"], numberOfLines: lines ?? 1, textOverflow: "ellipsis" } : {}),
    ...(material ? materials[material] : {}),
    ...plain,
  } as TextStyle;
  if (rotate || scale || translateX || translateY)
    result.transform =
      "translate(" +
      (translateX ?? 0) +
      "px, " +
      (translateY ?? 0) +
      "px) rotate(" +
      (rotate ?? 0) +
      "deg) scale(" +
      (scale ?? 1) +
      ")";
  if (spin && moving())
    Object.assign(result, {
      animationName: "spin",
      animationDuration: spin,
      animationTimingFunction: "linear",
      animationIterationCount: "infinite",
      animationFrameRate: 15,
    });
  if (transition && !reduceMotion())
    Object.assign(result, {
      transitionProperty: "opacity, transform, background-color",
      transitionDuration: transition,
    });
  return result;
}

export function draw(ctx: CanvasRenderingContext2D, shapes: Shape[]) {
  for (const item of shapes) {
    switch (item[0]) {
      case "rect": {
        const [, x, y, w, h, color, r] = item;
        ctx.fillStyle = color;
        if (!r) ctx.fillRect(x, y, w, h);
        else {
          ctx.beginPath();
          ctx.roundRect(x, y, w, h, r);
          ctx.fill();
        }
        break;
      }
      case "gradient": {
        const [, x, y, w, h, a, b, axis] = item;
        const gradient = ctx.createLinearGradient(x, y, x + (axis === "x" ? w : 0), y + (axis === "x" ? 0 : h));
        gradient.addColorStop(0, a);
        gradient.addColorStop(1, b);
        ctx.fillStyle = gradient;
        ctx.fillRect(x, y, w, h);
        break;
      }
      case "path": {
        const path = new Path2D(item[1]);
        if (item[3]) {
          ctx.strokeStyle = item[2];
          ctx.lineWidth = item[3];
          ctx.stroke(path);
        } else {
          ctx.fillStyle = item[2];
          ctx.fill(path);
        }
        break;
      }
      case "circle": {
        const [, x, y, r, color, stroke] = item;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        if (stroke) {
          ctx.strokeStyle = color;
          ctx.lineWidth = stroke;
          ctx.stroke();
        } else {
          ctx.fillStyle = color;
          ctx.fill();
        }
        break;
      }
      case "arc": {
        const [, x, y, r, a, b, color, stroke] = item;
        ctx.beginPath();
        ctx.arc(x, y, r, a, b);
        ctx.lineWidth = stroke;
        ctx.strokeStyle = color;
        ctx.stroke();
        break;
      }
      case "line": {
        const [, x, y, x2, y2, color, stroke] = item;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x2, y2);
        ctx.lineWidth = stroke;
        ctx.strokeStyle = color;
        ctx.stroke();
        break;
      }
    }
  }
}

export function Meter(props: { wave: boolean; color: string; active: () => boolean }) {
  const app = useApp();
  const live = computed(() => props.active() && app.player.playing() && !reduceMotion());
  listen(app, live, "audio");
  return (
    <Canvas
      style={{ flex: 1, minWidth: 0 }}
      draw={(ctx, { width, height }) => {
        const frame = live() ? app.themes.audio() : undefined;
        const mid = height / 2;
        if (!frame) {
          ctx.fillStyle = props.color;
          ctx.globalAlpha = 0.35;
          ctx.fillRect(0, mid, width, 1);
          return;
        }
        if (props.wave) {
          ctx.strokeStyle = props.color;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          frame.waveform.forEach((n, i) => {
            const x = (width * i) / (frame.waveform.length - 1),
              y = mid - n * mid;
            if (i) ctx.lineTo(x, y);
            else ctx.moveTo(x, y);
          });
          ctx.stroke();
        } else {
          const spacing = width / frame.spectrum.length;
          frame.spectrum.forEach((n, i) => {
            ctx.fillStyle = n > 0.91 ? "#F2B84B" : props.color;
            const h = Math.max(1, n * height);
            ctx.fillRect(i * spacing, height - h, Math.max(1, spacing * 0.55), h);
          });
        }
      }}
    />
  );
}
