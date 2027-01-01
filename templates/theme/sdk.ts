/** Toneply Theme SDK 1.0. Pure TSX. No Node, DOM or platform globals. */
export type Slot =
  | "shell"
  | "home"
  | "library"
  | "player"
  | "playerBar"
  | "queue"
  | "lyrics"
  | "mini"
  | "desktopLyrics"
  | "settings";
export type Topic = "clock" | "lyrics" | "audio" | "queue" | "library" | "motion" | "sources";
export type Track = { title: string; artist: string; album: string; duration: number };
/** Implemented features only. Permissions and account state stay in Toneply. */
export type SourceCapability = "home" | "catalog" | "search" | "playback" | "quality" |
  "lyrics" | "cover" | "playlists" | "radio" | "shows" | "comments" | "devices";
export type SourceSummary = Readonly<{
  key: string;
  name: string;
  enabled: boolean;
  /** The source currently being browsed, which can differ from stream.source. */
  active: boolean;
  capabilities: readonly SourceCapability[];
}>;
/** Display metadata for the current track. Rates are in bits/s and Hz. */
export type StreamSummary = Readonly<{
  source: string;
  quality?: string;
  format?: string;
  bitrate?: number;
  sampleRate?: number;
  bitDepth?: number;
  preview: boolean;
  live: boolean;
}>;
export type Palette = {
  paper: string;
  surface: string;
  ink: string;
  text: string;
  dim: string;
  rule: string;
  side: string;
  card: string;
  accent: string;
  hot: string;
  glow: string;
};
export type Screen = {
  slot: Slot;
  viewport: { width: number; height: number; compact: boolean; short: boolean; windows: boolean };
  safeArea: { top: number; left: number; right: number };
  colors: Palette;
  dark: boolean;
  reducedMotion: boolean;
  full: boolean;
  options: Readonly<Record<string, string>>;
  state: Readonly<Record<string, string | number | boolean>>;
  page: string;
  /** An in-memory page of the owning Shell. Escape returns to the underlying route. */
  ownsShell?: boolean;
  customPage?: string;
  immersive: boolean;
  queueOpen: boolean;
  track?: Track;
  playing: boolean;
  intended: boolean;
  loading: boolean;
  duration: number;
  volume: number;
  muted: boolean;
  repeat: string;
  shuffle: boolean;
  total: number;
  // The remaining fields only arrive for slots with a matching subscription.
  /** The sources topic includes up to 16 installed items and the current online track. */
  sources?: readonly SourceSummary[];
  stream?: StreamSummary;
  position?: number;
  fraction?: number;
  motion?: number;
  lyrics?: {
    index: number;
    word: number;
    fontSize: number;
    full: boolean;
    /** Valid time-aligned tokens only for the active line. Times use seconds. */
    words?: { text: string; start: number; end?: number }[];
    lines: { index: number; text: string; translation?: string; start: number }[];
  };
  audio?: { waveform: readonly number[]; spectrum: readonly number[]; rms: number; position: number };
  queue?: (Track & { key: number; current: boolean })[];
  library?: { local: (Track & { index: number })[]; total: number; liked: number; recent: number };
};
export type Input = {
  kind: "press" | "hold" | "shortcut" | "start" | "move" | "end" | "cancel";
  name: string;
  /** Pointer coordinates relative to the target, in the range 0..1. */
  x: number;
  y: number;
  dx: number;
  dy: number;
};
export type Action =
  | "toggle"
  | "play"
  | "pause"
  | "previous"
  | "next"
  | "shuffle"
  | "repeat"
  | "mute"
  | "queue"
  | "stage"
  | "desktop"
  | "mini"
  | "expand"
  | "settings"
  | "themes"
  | "search"
  | "open"
  | "demo"
  | "back"
  | "replayLine"
  | "loopLine"
  | "translation"
  | "openSources"
  | "openQuality"
  | "openDevices"
  | "openComments"
  | { type: "source"; key: string }
  | { type: "go"; page: "home" | "library" | "local" | "likes" | "history" }
  | { type: "page"; name: string }
  | {
      type: "seek" | "volume" | "choose" | "playLocal" | "line" | "libraryOffset" | "queueOffset";
      value: number;
    }
  | { type: "set"; key: string; value: string | number | boolean }
  | { type: "option"; key: string; value: string };
export type Press = Action | { type: "event"; name: string };
export type Font = "ui" | "editorial" | "display" | "mono";
export type Dimension = number | `${number}%`;
export type Style = Partial<{
  flex: number;
  flexGrow: number;
  flexShrink: number;
  flexDirection: "row" | "column" | "row-reverse" | "column-reverse";
  flexWrap: "nowrap" | "wrap";
  alignItems: "center" | "flex-start" | "flex-end" | "stretch";
  alignSelf: "center" | "flex-start" | "flex-end" | "stretch";
  justifyContent: "center" | "flex-start" | "flex-end" | "space-between" | "space-around" | "space-evenly";
  gap: number;
  width: Dimension;
  height: Dimension;
  maxWidth: Dimension;
  maxHeight: Dimension;
  minWidth: Dimension;
  minHeight: Dimension;
  overflow: "hidden" | "visible";
  position: "absolute" | "relative";
  left: Dimension;
  top: Dimension;
  right: Dimension;
  bottom: Dimension;
  padding: number;
  paddingHorizontal: number;
  paddingVertical: number;
  paddingTop: number;
  paddingRight: number;
  paddingLeft: number;
  paddingBottom: number;
  margin: number;
  marginHorizontal: number;
  marginVertical: number;
  marginTop: number;
  marginBottom: number;
  marginLeft: number;
  marginRight: number;
  backgroundColor: string;
  borderColor: string;
  borderWidth: number;
  borderRadius: number;
  opacity: number;
  color: string;
  fontSize: number;
  fontWeight: number;
  font: Font;
  letterSpacing: number;
  /** One installed font family, e.g. "Georgia". No path, URL or embedded font. */
  fontFamily: string;
  lineHeight: number;
  textAlign: "left" | "right" | "center";
  lines: number;
  material: "flat" | "paper" | "glass" | "raised" | "inset";
  transition: number;
  rotate: number;
  scale: number;
  translateX: number;
  translateY: number;
  /** Native rotation period in milliseconds. The host stops it when inactive. */
  spin: number;
}>;
/** Shapes are painted in canvas coordinates from (0,0) to (width,height). */
export type Shape =
  | ["rect", number, number, number, number, string, number?]
  | ["circle", number, number, number, string, number?]
  | ["line", number, number, number, number, string, number]
  | ["arc", number, number, number, number, number, string, number]
  | ["path", string, string, number?]
  | ["gradient", number, number, number, number, string, string, ("x" | "y")?];
export type Widget =
  | "sidebar"
  | "topbar"
  | "content"
  | "bar"
  | "stage"
  | "queue"
  | "lyrics"
  | "mini"
  | "floating"
  | "transport"
  | "seek"
  | "volume"
  | "progress"
  | "spectrum"
  | "waveform";
type Base = { key?: string; style?: Style; label?: string };
type Surface = Base & {
  press?: Press;
  hold?: Press;
  gesture?: string;
  dragWindow?: boolean;
  disabled?: boolean;
  selected?: boolean;
  children?: Child;
};
export type Tags = {
  view: Surface;
  scroll: Base & { children?: Child };
  text: Base &
    (
      | { children: string | number | (string | number)[]; runs?: never }
      | { runs: [string, string][]; children?: never }
    );
  icon: Base & { name: string; size?: number; color?: string };
  cover: Base & { size: number; radius?: number };
  canvas: Base & { width: number; height: number; shapes: Shape[] };
  slot: { name: "home" | "library" | "player" | "playerBar" | "lyrics"; full?: boolean; key?: string };
  native: { name: Widget; key?: string; inverse?: boolean; compact?: boolean; color?: string };
};
export type Element = {
  kind: keyof Tags;
  props: Omit<Surface, "children"> & {
    name?: string;
    size?: number;
    radius?: number;
    color?: string;
    text?: string;
    runs?: [string, string][];
    full?: boolean;
    width?: number;
    height?: number;
    shapes?: Shape[];
    inverse?: boolean;
    compact?: boolean;
  };
  children: Element[];
};
export type Child = Element | boolean | undefined | null | readonly Child[];
export type Theme = Partial<Record<Slot, (screen: Screen) => Element>> & {
  onEvent?(screen: Screen, input: Input): Action | undefined;
};
export declare namespace h {
  namespace JSX {
    type Element = import("./sdk").Element;
    interface IntrinsicElements extends Tags {}
    interface ElementChildrenAttribute {
      children: {};
    }
  }
}
/** The same tree factory runs in bundled themes and in independent theme VMs. */
export function h(
  kind: keyof Tags | ((props: any) => Element),
  attrs: Record<string, unknown> | null,
  ...parts: unknown[]
): Element {
  const props = attrs ?? {};
  if (typeof kind === "function") return kind(parts.length ? { ...props, children: parts } : props);
  if (kind === "text" && !props.runs) return { kind, props: { ...props, text: parts.join("") }, children: [] };
  const children: Element[] = [];
  const append = (part: unknown) => {
    if (Array.isArray(part)) part.forEach(append);
    else if (part && typeof part === "object") children.push(part as Element);
  };
  parts.forEach(append);
  return { kind, props, children };
}
export const time = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
};
