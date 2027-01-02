import { Tooltip } from "nsh/base";
import { Canvas, colorScheme, computed, context, effect, Image, Path2D, reduceMotion, Text, View, type ViewStyle } from "nsh";
import demoCover from "../../assets/FirstPlay/tide.png";
import { clamp, firstPlay, trackSource, type Track } from "../media";
import { useApp } from "../store";
import { linux, singleWindow, windows } from "../desktopPlatform";
import { compactPane, mainHeight, mainWidth } from "./frame";
import { LocalSleeve, localPalette } from "./localCover";
import { glyphs, type Glyph } from "./glyphs";

const light = {
  paper: "#FCFCFA", side: "#F4F4F1", surface: "#FFFFFF",
  ink: windows ? "#161614" : "#201F1D", text: windows ? "#343531" : "#484944",
  dim: windows ? "#595A55" : "#73746E", hint: windows ? "#6B6C66" : "#888982",
  accent: "#DE482A", hot: "#DB4427", glow: "#FBEBE5",
  card: "#F2F2EF", hover: "#24231F0C", rule: "#E9E9E5", line: "#DADBD5", track: "#DDDED9",
  tint: "#ECEDE9", bubble: "#292B29", bubbleText: "#FFFFFF",
};
const dark = {
  paper: "#191A19", side: "#151615", surface: "#232423",
  ink: windows ? "#FAF9F5" : "#F6F5F0", text: windows ? "#E4E5E1" : "#D6D7D3",
  dim: windows ? "#B8B9B4" : "#A4A5A0", hint: windows ? "#A8AAA4" : "#979993",
  accent: "#FF7559", hot: "#E54C2C", glow: "#4C2B24",
  card: "#282927", hover: "#FFFFFF0F", rule: "#30312F", line: "#424341", track: "#454744",
  tint: "#30322F", bubble: "#F0F1EE", bubbleText: "#191A19",
};
export const isDark = () => colorScheme() === "dark";
const defaults = { light, dark };
export const colors = context<() => typeof defaults>(() => defaults);
export function accentPalette(value: string) {
  if (!/^#[0-9a-f]{6}$/i.test(value)) return defaults;
  const channels = [1,3,5].map(i => parseInt(value.slice(i,i+2),16));
  const mix = (target: number, ratio: number) => "#" + channels.map(n =>
    Math.round(n*(1-ratio) + target*ratio).toString(16).padStart(2,"0")).join("");
  const luma = (channels[0]*0.2126 + channels[1]*0.7152 + channels[2]*0.0722) / 255;
  const hot = luma > 0.46 ? mix(0, 1 - 0.46/luma) : value;
  const accent = luma < 0.63 ? mix(255,(0.63-luma)/(1-luma)) : value;
  return {
    light: { ...light, hot, accent:hot, glow:mix(255,0.88) },
    dark: { ...dark, hot, accent, glow:mix(24,0.76) },
  };
}
export const c = () => isDark() ? colors()().dark : colors()().light;
// Prefer static hinted Segoe UI paired with Microsoft YaHei UI on Windows:
// under NSH's grayscale DirectWrite rendering, variable UI fonts render softer
// at small sizes and diverge from YaHei UI's 400/700 weight steps.
export const uiFont = windows
  ? { fontFamily: "Segoe UI, Microsoft YaHei UI, system-ui" }
  : linux ? { fontFamily: "system-ui, Noto Sans CJK SC, Noto Sans, sans-serif" } : {};
export const textSize = (size: number) => windows && size <= 13 ? size + 1 : size;
export const textLine = (size: number, lineHeight: number) => windows && size <= 13 ? lineHeight + 2 : lineHeight;
export const textTracking = (value: number) => windows ? 0 : value;
export const onAccent = () => "#FFFFFF";
export const width = mainWidth;
export const height = mainHeight;
export const side = () => compactPane() ? 56 : Math.round(clamp(width() * 0.165, 180, 218));
export const gutter = () => singleWindow && width() < 980 ? 20 : Math.round(clamp(width() * 0.029, 25, 46));
export const pageWidth = () => width() - side() - 2 * gutter();
export const spread = { position: "absolute", left: 0, right: 0, top: 0, bottom: 0 } as const;
export const row = { flexDirection: "row", alignItems: "center" } as const;
export const center = { alignItems: "center", justifyContent: "center" } as const;
export const ellipsis = { numberOfLines: 1, textOverflow: "ellipsis", minWidth: 0 } as const;
export const nums = { fontVariant: "tabular-nums" } as const;
// NSH interns named classes. Repeated list rows and reopened windows can
// share their native state rules instead of retaining one set per mount.
// The palette and the hover colors used here are finite, app-owned hex values.
export const focusRing = () => "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[" + c().accent + "]";
export const hoverFill = (color = c().hover) => "hover:!bg-[" + color + "]";
const shapes = new Map<string, Path2D>();
const filled = new Set(["more", "prev", "next", "play", "pause"]);
type IconProps = { name: Glyph; size?: number; color?: string; solid?: boolean; weight?: number };
export function Icon(props: IconProps) {
  const d = () => props.size ?? 20;
  return <Canvas style={{ width: d(), height: d(), flexShrink: 0, pointerEvents: "none" }}
    draw={(ctx, size) => {
      const key = props.name;
      let path = shapes.get(key);
      if (!path) { path = new Path2D(glyphs[key]); shapes.set(key, path); }
      ctx.scale(size.width / 24, size.height / 24);
      if (props.solid || filled.has(key)) { ctx.fillStyle = props.color ?? c().ink; ctx.fill(path); }
      else {
        ctx.lineWidth = props.weight ?? 1.75;
        ctx.lineCap = "round"; ctx.lineJoin = "round";
        ctx.strokeStyle = props.color ?? c().ink;
        ctx.stroke(path);
      }
    }} />;
}

type IconAction = {
  name: Glyph; label: string; id?: string; size?: number; box?: number; color?: string; weight?: number;
  background?: string; hover?: string; solid?: boolean; disabled?: boolean; selected?: boolean;
  onPress: () => void; onContextMenu?: () => void; hold?: () => void; release?: () => void; style?: ViewStyle;
};
export function IconButton(props: IconAction) {
  const d = () => props.box ?? 32;
  return (
    <View testID={props.id} accessible role="button" accessibilityLabel={props.label}
      accessibilityState={{ disabled: !!props.disabled, selected: !!props.selected }}
      tooltip={<Tooltip style={{ backgroundColor: c().bubble, paddingVertical: 5, paddingHorizontal: 9,
        borderRadius: 6 }}><Text style={{ ...uiFont, color: c().bubbleText, fontSize: textSize(12) }}>{props.label}</Text></Tooltip>} focusable={!props.disabled} disabled={props.disabled}
      onPress={() => { if (!props.disabled) props.onPress(); }} onContextMenu={props.onContextMenu}
      delayLongPress={350} onLongPress={props.hold} onPressUp={props.release}
      style={[{ ...center, width: d(), height: d(), flexShrink: 0, borderRadius: d() / 2,
        cursor: props.disabled ? "default" : "pointer", backgroundColor: props.background ?? "transparent",
        opacity: props.disabled ? 0.32 : 1 }, props.style]}
      class={props.disabled ? "" : focusRing() + " " + hoverFill(props.hover ?? props.background) + " active:!opacity-63"}>
      <Icon name={props.name} size={props.size ?? 18} color={props.color ?? (props.selected ? c().accent : c().text)}
        solid={props.solid} weight={props.weight} />
    </View>
  );
}

export function Pill(props: {
  id?: string; text: string; icon?: Glyph; primary?: boolean; selected?: boolean; disabled?: boolean;
  bg?: string; color?: string; width?: number; height?: number; font?: number; onPress: () => void;
}) {
  const color = () => props.color ?? (props.primary ? onAccent() : props.selected ? c().accent : c().text);
  const height = () => props.height ?? 35;
  const fill = () => props.bg ?? (props.primary ? c().hot : props.selected ? c().glow : c().card);
  return (
    <View role="button" accessible focusable={!props.disabled} disabled={props.disabled}
      accessibilityLabel={props.text} testID={props.id} onPress={() => props.onPress()}
      style={{ ...row, justifyContent: "center", gap: 7, backgroundColor: fill(),
        borderRadius: height() / 2, height: height(), width: props.width,
        paddingHorizontal: Math.round(height() * 0.5),
        flexShrink: 0, cursor: props.disabled ? "default" : "pointer", opacity: props.disabled ? 0.4 : 1 }}
      class={props.disabled ? "" : focusRing() + " hover:!opacity-84 active:!opacity-62"}>
      <If when={props.icon}><Icon name={props.icon!} size={props.font ?? 15} color={color()} /></If>
      <Text style={{ ...uiFont, fontSize: textSize(props.font ?? 13), fontWeight: 600, color: color() }}>{props.text}</Text>
    </View>
  );
}

export function Spacer() { return <View style={{ flex: 1, minWidth: 0 }} />; }

export function Heading(props: { text: string; large?: boolean; link?: string; onPress?: () => void; id?: string }) {
  return (
    <View style={{ ...row, justifyContent: "space-between", minHeight: props.large ? 38 : 29, gap: 12 }}>
      <Text role="header" style={{ ...uiFont, ...ellipsis, flexShrink: 1, fontSize: props.large ? 27 : 20,
        fontWeight: 700, letterSpacing: textTracking(props.large ? -0.65 : -0.3), color: c().ink }}>{props.text}</Text>
      <If when={props.link}>
        <View role="button" accessible accessibilityLabel={props.link} focusable testID={props.id}
          onPress={() => props.onPress?.()} style={{ ...row, gap: 2, cursor: "pointer", paddingVertical: 5, borderRadius: 6 }}
          class={focusRing() + " hover:opacity-65"}>
          <Text style={{ ...uiFont, fontSize: textSize(13), color: c().dim }}>{props.link}</Text>
          <Icon name="right" color={c().dim} size={14} />
        </View>
      </If>
    </View>
  );
}

export function Artwork(props: {
  src?: string; source?: string; track?: Track; size: number; radius?: number; demo?: boolean; fallback?: Glyph; style?: ViewStyle;
  hero?: boolean;
}) {
  const app = useApp();
  const override = computed(() => {
    const url = props.track && app.sources.artwork(props.track);
    if (!url) return;
    const cover = app.sources.cover();
    return cover ? app.plugins.displayArtwork(cover.source, url) || undefined : url;
  });
  const src = computed(() => override() ?? app.plugins.artwork(props.src, props.size, props.source));
  const radius = () => props.radius ?? Math.min(12, Math.round(props.size / 6));
  return (
    <View style={[{ ...center, flexShrink: 0, width: props.size, height: props.size, borderRadius: radius(), overflow: "hidden", backgroundColor: c().tint }, props.style]}>
      <If when={props.demo && !override()} else={
        <>
          <Icon name={props.fallback ?? "music"} size={Math.min(52, props.size * 0.43)} color={c().dim} />
          <If when={src()}>
            <Image src={src()} fadeDuration={reduceMotion() ? 0 : props.hero ? 320 : 120}
              style={{ ...spread, width: props.size, height: props.size, objectFit: "cover" }} />
          </If>
        </>
      }>
        <Image src={demoCover} style={{ width: props.size, height: props.size, objectFit: "cover" }} />
      </If>
      <View style={{ ...spread, borderWidth: 0.5, borderRadius: radius(),
        borderColor: isDark() ? "#FFFFFF12" : "#00000010", pointerEvents: "none" }} />
    </View>
  );
}

export function Cover(props: { track?: Track; size: number; radius?: number; hero?: boolean }) {
  const app = useApp();
  const localID = computed(() => {
    const id = props.track?.id;
    return id?.startsWith("local:") ? id : undefined;
  });
  // Keep the lease while the row is mounted, even when its placeholder
  // switches to the decoded artwork or the same track receives new tags.
  effect(() => {
    const id = localID();
    if (id) return app.files.watchCover(id);
  });
  const palette = computed(() => app.sources.artwork(props.track) ? undefined : localPalette(props.track));
  return <If when={palette()} else={
    <Artwork size={props.size} track={props.track} source={props.track && trackSource(props.track)} src={props.track?.artwork} demo={props.track?.id === firstPlay.id}
      radius={props.radius} hero={props.hero} />
  }>{colors => <LocalSleeve size={props.size} radius={props.radius} colors={colors()} />}</If>;
}

export function Vinyl(props: { size: number }) {
  return <Canvas style={{ width: props.size, height: props.size }} draw={(ctx, { width }) => {
    const r = width / 2;
    const circle = (ratio: number) => {
      ctx.beginPath(); ctx.arc(r, r, r * ratio, 0, Math.PI * 2);
    };
    const gloss = ctx.createConicGradient(-1.47, r, r);
    ["#111213", "#515358", "#1F2022", "#141414", "#3A3B3C", "#121313",
      "#1D1D1E", "#444447", "#17191A", "#2F3032", "#111213"].forEach((color, i) => gloss.addColorStop(i / 10, color));
    circle(1); ctx.fillStyle = gloss; ctx.fill();
    ctx.lineWidth = 0.65;
    for (let i = 0; i < 32; i++) {
      circle(0.954 - i * 0.0195);
      ctx.strokeStyle = i % 6 === 0 ? "#070708B0" : "#11121480"; ctx.stroke();
    }
    circle(0.968); ctx.strokeStyle = "#B9BAB960"; ctx.stroke();
    circle(0.25); ctx.fillStyle = "#C98259"; ctx.fill();
    circle(0.216); ctx.fillStyle = "#EFA775"; ctx.fill();
    circle(0.026); ctx.fillStyle = "#151516"; ctx.fill();
  }} />;
}

export function Empty(props: { icon: Glyph; title: string; text?: string; action?: string; actionID?: string; onPress?: () => void }) {
  return (
    <View style={{ ...center, gap: 12, minHeight: 220, paddingVertical: 35, paddingHorizontal: 28 }}>
      <Icon name={props.icon} size={33} color={c().hint} weight={1.45} />
      <Text style={{ ...uiFont, fontSize: 17, fontWeight: 600, color: c().ink, textAlign: "center" }}>{props.title}</Text>
      <If when={props.text}><Text style={{ ...uiFont, color: c().dim, textAlign: "center", fontSize: textSize(13), maxWidth: 440, lineHeight: textLine(13, 20) }}>{props.text}</Text></If>
      <If when={props.action}><Pill id={props.actionID} text={props.action!} onPress={() => props.onPress?.()} /></If>
    </View>
  );
}
