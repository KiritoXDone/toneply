import { Canvas, computed, effect, pixelRatio, signal, View } from "nsh";
import { currentWindow, type WindowControl } from "nsh/desktop";
import { mainCaptionHeight } from "../desktopPlatform";
import { useApp } from "../store";
import { center, hoverFill, isDark, row } from "./kit";

// NSH's Windows caption uses 46 DIP slots and 10 DIP glyphs. Keep their
// coordinates when switching to the borderless playback overlay.
const buttonWidth = 46;
export const captionWidth = buttonWidth * 3;
export const controlsFadeMs = 180;

function CaptionButton(props: { action: WindowControl; label: string; restore?: boolean; live: boolean; darkInk?: boolean }) {
  const closeHover = signal(false);
  return <View testID={props.live ? (props.darkInk === undefined ? "stage-" : "theme-window-") + props.action : undefined}
    desktop={props.live ? { windowControl: props.action } : { windowDrag: false }}
    role="button" accessible={props.live} accessibilityLabel={props.label}
    onMouseEnter={() => closeHover.set(props.action === "close")}
    onMouseLeave={() => closeHover.set(false)}
    class={hoverFill(props.action === "close" ? "#C42B1C" : props.darkInk ? "#00000014" : "#FFFFFF18")}
    style={{ ...center, width: buttonWidth, height: mainCaptionHeight }}>
    <Canvas style={{ width: 12, height: 12, pointerEvents: "none" }} draw={ctx => {
      const scale = pixelRatio();
      const snap = (v: number) => (Math.floor(v * scale) + 0.5) / scale;
      const a = snap(1), b = a + 10 - 1 / scale;
      ctx.lineWidth = 1 / scale;
      ctx.strokeStyle = props.darkInk && !closeHover() ? "#141414" : "#FAF9F5";
      ctx.beginPath();
      if (props.action === "minimize") {
        ctx.moveTo(1, snap(6)); ctx.lineTo(11, snap(6));
      } else if (props.action === "close") {
        ctx.moveTo(a, a); ctx.lineTo(b, b);
        ctx.moveTo(a, b); ctx.lineTo(b, a);
      } else if (props.restore) {
        ctx.strokeRect(a, a + 2, b - a - 2, b - a - 2);
        ctx.moveTo(a + 2, a + 2); ctx.lineTo(a + 2, a);
        ctx.lineTo(b, a); ctx.lineTo(b, b - 2); ctx.lineTo(b - 2, b - 2);
      } else {
        ctx.strokeRect(a, a, b - a, b - a);
      }
      ctx.stroke();
    }} />
  </View>;
}

// GTK paints its own glyphs according to the app appearance. A stage or theme
// with opposing contrast needs a backing only under the occupied corners.
export function GtkControlBackground() {
  const app = useApp(), win = currentWindow();
  const needed = computed(() => app.themes.customCaption() ? !isDark() : !!app.themes.captionOverride(isDark()));
  const plate = () => ({
    position: "absolute", top: 5, height: win.titleBar().height - 10, borderRadius: 19,
    backgroundColor: isDark() ? "#1A1C20C7" : "#FFFFFFB8", zIndex: 50, pointerEvents: "none",
  } as const);
  return <If when={needed() && win.titleBar().height > 10}>
    <If when={win.titleBar().left > 0}>
      <View style={{ ...plate(), left: 3, width: win.titleBar().left - 6 }} />
    </If>
    <If when={win.titleBar().right > 0}>
      <View style={{ ...plate(), right: 3, width: win.titleBar().right - 6 }} />
    </If>
  </If>;
}

// Ordinary themed headers never inherit the stage's auto-hide or wake delay.
export function ThemeCaption(props: { tone: "light" | "dark" | "unknown" }) {
  const win = currentWindow();
  const maximized = () => win.state()?.mode === "maximized";
  const ink = () => props.tone === "light";
  return <If when={win.state()?.mode !== "fullScreen"}>
    <View testID={"theme-caption-" + props.tone}
      style={{ ...row, position: "absolute", right: 0, top: 0, width: captionWidth, height: mainCaptionHeight,
        zIndex: 50, backgroundColor: props.tone === "unknown" ? "#00000099" : "transparent" }}>
      <CaptionButton action="minimize" label="最小化" live darkInk={ink()} />
      <CaptionButton action="maximize" label={maximized() ? "还原" : "最大化"} restore={maximized()} live darkInk={ink()} />
      <CaptionButton action="close" label="关闭" live darkInk={ink()} />
    </View>
  </If>;
}

export function StageCaption(props: { duration: number }) {
  const app = useApp(), win = currentWindow();
  const maximized = () => win.state()?.mode === "maximized";
  // Each reveal owns its delay. Hiding invalidates the previous token
  // immediately, without writing back to the reactive graph in an effect.
  const reveal = computed(() => app.hasControls() ? Symbol() : undefined);
  const armed = signal(reveal());
  // A move can precede the press that wakes a hidden caption. Restore the
  // native hit targets only after that gesture, including with reduced motion.
  effect(() => {
    const token = reveal();
    if (!token || armed() === token) return;
    const timer = setTimeout(() => armed.set(token), controlsFadeMs);
    return () => clearTimeout(timer);
  });
  const live = () => app.hasControls() && armed() === reveal();
  return <View style={{ position: "absolute", right: 0, top: 0, width: captionWidth, height: mainCaptionHeight, zIndex: 5 }}>
    <View accessibilityElementsHidden={!live()} style={{ ...row, opacity: app.hasControls() ? 1 : 0,
      pointerEvents: live() ? "auto" : "none", transitionProperty: "opacity", transitionDuration: props.duration }}>
      <CaptionButton action="minimize" label="最小化" live={live()} />
      <CaptionButton action="maximize" label={maximized() ? "还原" : "最大化"} restore={maximized()} live={live()} />
      <CaptionButton action="close" label="关闭" live={live()} />
    </View>
    <If when={!live()}>
      <View testID="stage-caption-wake" desktop={{ windowDrag: false }} onPress={() => app.wake()}
        style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0 }} />
    </If>
  </View>;
}
