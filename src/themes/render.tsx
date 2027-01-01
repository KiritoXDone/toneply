import {
  Canvas,
  cleanup,
  computed,
  effect,
  ErrorBoundary,
  reduceMotion,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  type GestureResponderEvent,
  type JSX,
} from "nsh";
import type { Element, Input, Press, Screen } from "../../templates/theme/sdk";
import { useApp } from "../store";
import { clamp } from "../media";
import { mainToolbarHeight, singleWindow, windows } from "../desktopPlatform";
import { c, Cover, focusRing, Icon, IconButton, row, spread } from "../ui/kit";
import type { Glyph } from "../ui/glyphs";
import { Sidebar, TopBar } from "../ui/navigation";
import { compactPane } from "../ui/frame";
import { CompactSidebar } from "../ui/windowsNavigation";
import { Content } from "../ui/library";
import { Stage } from "../ui/stage";
import { PlayerBar, Progress, SeekBar, Transport, Volume } from "../ui/controls";
import { QueueDrawer } from "../ui/queue";
import { Lines } from "../ui/lyrics";
import { Compact, FloatingText } from "../ui/windows";
import { supplier } from "./mix";
import type { ThemeManifest, ThemeSlot } from "./catalog";
import { draw, style, Meter } from "./paint";
import { dispatch, project } from "./screen";
import { validateAction, validateTree } from "./validate";
import { headerTone } from "./caption";

type SlotProps = { name: ThemeSlot; full?: boolean; themeId?: string; onClose?: () => void };
type Scope = {
  id: string;
  name: ThemeSlot;
  active(): boolean;
  moving(): boolean;
  full(): boolean;
  close(): void;
  invoke(input: Input, press?: Press): void;
};
type Part = { node: Element; scope: Scope };

// Only the host owns these native widgets. All themes, including Needle,
// address them by the same SDK names and none receives a Toneply instance.
function Widget(props: Part) {
  const attrs = () => props.node.props;
  const scope = props.scope;
  switch (attrs().name) {
    case "sidebar":
      return (
        <If when={compactPane()} else={<Sidebar />}>
          <CompactSidebar />
        </If>
      );
    case "topbar":
      return <TopBar />;
    case "content":
      return <Content />;
    case "bar":
      return <PlayerBar />;
    case "stage":
      return <Stage lyrics={(full) => <Slot name="lyrics" full={full} />} />;
    case "queue":
      return <QueueDrawer />;
    case "lyrics":
      return <Lines full={scope.full()} />;
    case "mini":
      return <Compact onClose={scope.close} />;
    case "floating":
      return <FloatingText />;
    case "transport":
      return <Transport stage={attrs().inverse} mini={attrs().compact} />;
    case "volume":
      return <Volume stage={attrs().inverse} />;
    case "progress":
      return <Progress stage={attrs().inverse} />;
    case "seek":
      return <SeekBar stage={attrs().inverse} mini={attrs().compact} />;
    case "waveform":
    case "spectrum":
      return (
        <Meter wave={attrs().name === "waveform"} color={attrs().color ?? c().accent} active={scope.active} />
      );
    default:
      return null;
  }
}
function identity(node: Element, index: number) {
  const { kind, props } = node;
  // Both meters consume the same frame. Keep the decoder and its primed
  // samples alive when the user changes how that frame is drawn.
  const meter = kind === "native" && (props.name === "spectrum" || props.name === "waveform");
  const variant = meter
    ? "meter"
    : kind === "slot" || kind === "native"
      ? props.name
      : props.runs
        ? "runs"
        : (props.gesture ?? "");
  return kind + "/" + variant + "/" + (props.key ? "k" + props.key : index);
}
function Children(props: Part) {
  return (
    <Each of={props.node.children} key={identity}>
      {(child) => <Node node={child()} scope={props.scope} />}
    </Each>
  );
}

function Surface(props: Part) {
  const app = useApp(),
    scope = props.scope,
    attrs = () => props.node.props;
  const gesture = attrs().gesture;
  const interactive = () => !!(attrs().press || attrs().hold || gesture);
  const id = () => {
    const name = attrs().key;
    if (!name) return undefined;
    if (singleWindow && scope.name === "shell" && name === "page" && scope.id === "needle") return "win-page";
    return "skin-" + scope.id + "-" + name;
  };
  const button = (kind: "press" | "hold", action?: Press) => {
    if (!action || attrs().disabled || moved || !scope.active()) return;
    const name = typeof action === "object" && action.type === "event" ? action.name : "";
    scope.invoke({ kind, name, x: 0, y: 0, dx: 0, dy: 0 }, action);
  };
  let w = 1,
    h = 1,
    x = 0,
    y = 0,
    moved = false,
    tracking = false,
    serial = -1;
  let reset: number | undefined;
  function cancel() {
    if (app.cancelDrag === cancel) app.cancelDrag = undefined;
    tracking = false;
    moved = false;
    clearTimeout(reset);
  }
  function pointer(kind: Input["kind"], e: GestureResponderEvent) {
    if (!gesture || !scope.active() || attrs().disabled) return;
    if (kind === "start") {
      app.cancelDrag?.();
      clearTimeout(reset);
      serial = app.player.serial();
      app.cancelDrag = cancel;
      tracking = true;
      moved = false;
      x = e.pageX;
      y = e.pageY;
    }
    if (!tracking || app.player.serial() !== serial) return;
    const dx = e.pageX - x,
      dy = e.pageY - y;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
    scope.invoke({
      kind,
      name: gesture,
      x: clamp(e.locationX / w, 0, 1),
      y: clamp(e.locationY / h, 0, 1),
      dx: clamp(dx / w, -1, 1),
      dy: clamp(dy / h, -1, 1),
    });
    if (kind === "end" || kind === "cancel") {
      tracking = false;
      if (app.cancelDrag === cancel) app.cancelDrag = undefined;
      if (kind === "end" && !moved && attrs().press) {
        button("press", attrs().press);
        moved = true;
      }
      reset = setTimeout(cancel, 0);
    }
  }
  if (gesture) cleanup(cancel);
  return (
    <View
      testID={id()}
      accessible={interactive() || undefined}
      accessibilityLabel={attrs().label}
      role={interactive() ? "button" : undefined}
      accessibilityState={
        interactive() ? { disabled: !!attrs().disabled, selected: !!attrs().selected } : undefined
      }
      focusable={interactive() && !attrs().disabled ? true : undefined}
      disabled={attrs().disabled}
      desktop={attrs().dragWindow ? { windowDrag: true } : undefined}
      class={interactive() ? focusRing() + " active:opacity-70" : ""}
      style={[
        style(attrs().style, scope.moving),
        interactive() ? { cursor: gesture ? "grab" : "pointer" } : {},
      ]}
      onLayout={
        gesture
          ? (e) => {
              w = Math.max(1, e.bounds.size.width);
              h = Math.max(1, e.bounds.size.height);
            }
          : undefined
      }
      onPress={attrs().press ? () => button("press", attrs().press) : undefined}
      onLongPress={attrs().hold ? () => button("hold", attrs().hold) : undefined}
      onStartShouldSetResponder={gesture ? () => scope.active() && !attrs().disabled : undefined}
      onResponderGrant={gesture ? (e) => pointer("start", e) : undefined}
      onResponderMove={gesture ? (e) => pointer("move", e) : undefined}
      onResponderRelease={gesture ? (e) => pointer("end", e) : undefined}
      onResponderTerminate={gesture ? (e) => pointer("cancel", e) : undefined}
    >
      <Children node={props.node} scope={scope} />
    </View>
  );
}

function Node(props: Part): JSX.Element {
  const scope = props.scope,
    app = useApp();
  const p = () => props.node.props;
  switch (props.node.kind) {
    case "view":
      return <Surface node={props.node} scope={scope} />;
    case "scroll":
      return (
        <Scroll style={style(p().style, scope.moving)}>
          <Children node={props.node} scope={scope} />
        </Scroll>
      );
    case "text": {
      const floating = scope.name === "desktopLyrics";
      const typography = () => ({
        ...style(p().style, scope.moving, true),
        ...(floating
          ? { maxWidth: "100%" as const, textShadow: "0 1px 4px #181310E0, 0 1px 9px #00000080" }
          : {}),
      });
      if (p().runs)
        return (
          <Text
            accessibilityLabel={p().label}
            style={typography()}
            adjustsFontSizeToFit={floating}
            minimumFontScale={0.65}
          >
            <Each of={p().runs ?? []} key="index">
              {(part) => <Text style={{ color: part()[1] }}>{part()[0]}</Text>}
            </Each>
          </Text>
        );
      return (
        <Text
          accessibilityLabel={p().label}
          style={typography()}
          adjustsFontSizeToFit={floating}
          minimumFontScale={0.65}
        >
          {p().text}
        </Text>
      );
    }
    case "cover":
      return (
        <View style={style(p().style, scope.moving)}>
          <Cover track={app.player.track()} size={p().size!} radius={p().radius} />
        </View>
      );
    case "icon":
      return (
        <View style={style(p().style, scope.moving)}>
          <Icon name={p().name as Glyph} size={p().size} color={p().color} />
        </View>
      );
    case "canvas":
      return (
        <Canvas
          style={[
            { width: p().width, height: p().height, pointerEvents: "none" },
            style(p().style, scope.moving),
          ]}
          draw={(ctx, size) => {
            const attr = p();
            ctx.scale(size.width / attr.width!, size.height / attr.height!);
            draw(ctx, attr.shapes!);
          }}
        />
      );
    case "native":
      return <Widget node={props.node} scope={scope} />;
    case "slot":
      return <Slot name={p().name as ThemeSlot} full={p().full} />;
  }
}

function Root(props: Part) {
  const app = useApp(),
    scope = props.scope;
  const native = () => props.node.kind === "native";
  if (scope.name === "mini" && !native()) {
    return (
      <View style={{ ...row, flex: 1, backgroundColor: c().surface }}>
        <View
          desktop={{ windowDrag: true }}
          style={{ flex: 1, alignSelf: "stretch", minWidth: 0, overflow: "hidden" }}
        >
          <Node node={props.node} scope={scope} />
        </View>
        <View style={{ gap: 4, paddingHorizontal: 5 }}>
          <IconButton name="expand" id="expand" label="返回主窗口" box={26} onPress={() => app.openMain()} />
          <IconButton
            name="close"
            id="close-mini"
            label={singleWindow ? "退出 Toneply" : "关闭迷你播放器"}
            box={26}
            onPress={scope.close}
          />
        </View>
      </View>
    );
  }
  if (scope.name === "queue" && !native()) {
    return (
      <View style={{ ...spread, top: singleWindow ? mainToolbarHeight : 0, zIndex: 25 }}>
        <View style={{ ...spread, backgroundColor: "#00000028" }} onPress={() => app.queueOpen.set(false)} />
        <View
          style={{
            position: "absolute",
            right: 0,
            top: 0,
            bottom: 0,
            width: 400,
            backgroundColor: c().surface,
            overflow: "hidden",
          }}
        >
          <View style={{ ...row, justifyContent: "flex-end", padding: 8 }}>
            <IconButton
              name="close"
              id="close-queue"
              label="关闭队列"
              onPress={() => app.queueOpen.set(false)}
            />
          </View>
          <Node node={props.node} scope={scope} />
        </View>
      </View>
    );
  }
  if (scope.name === "desktopLyrics" && !native()) {
    return (
      <View style={{ maxWidth: "100%", overflow: "hidden", pointerEvents: "none" }}>
        <Node node={props.node} scope={scope} />
      </View>
    );
  }
  return <Node node={props.node} scope={scope} />;
}

function Mounted(props: SlotProps & { manifest: ThemeManifest }) {
  const app = useApp(),
    themes = app.themes,
    manifest = props.manifest,
    name = props.name;
  const { instance, release } = themes.pool.acquire(manifest);
  const { active, current } = project(app, instance, name, () => !!props.full);
  const output = signal<Element | undefined>();
  if (windows && (name === "shell" || name === "player")) {
    const header = themes.headers[name];
    const tone = computed(() => {
      const root = output();
      return root && headerTone(root);
    });
    header.set(tone);
    cleanup(() => {
      if (untracked(header) === tone) header.set(undefined);
    });
  }
  const local = instance.local;
  let alive = true,
    failed = false,
    rendering = false,
    pending: Screen | undefined;
  let inputBusy = false,
    queued: Input | undefined;
  const fail = () => {
    if (!alive || failed) return;
    failed = true;
    queueMicrotask(() => {
      if (alive) themes.failed(manifest.id, name);
    });
  };
  const accept = (raw: unknown) => {
    if (alive && !failed) {
      output.set(validateTree(raw, name, manifest));
      if (!local) themes.rendered();
    }
  };
  // A newer clock or drag sample must not starve a slower renderer. Only
  // discard a completed frame if it belongs to a superseded view or track.
  const superseded = (screen: Screen, serial: number) =>
    pending &&
    (serial !== app.player.serial() ||
      screen.page !== pending.page ||
      screen.customPage !== pending.customPage ||
      screen.immersive !== pending.immersive ||
      screen.queueOpen !== pending.queueOpen ||
      screen.ownsShell !== pending.ownsShell);
  const pump = async () => {
    rendering = true;
    try {
      while (alive && !failed && pending) {
        const screen = pending,
          serial = app.player.serial();
        pending = undefined;
        const tree = await instance.call(screen);
        if (!superseded(screen, serial)) accept(tree);
      }
    } catch {
      fail();
    } finally {
      rendering = false;
    }
  };
  function refresh(screen: Screen) {
    if (failed || !alive) return;
    if (local) {
      try {
        accept(local[name]!(screen));
      } catch {
        fail();
      }
    } else {
      pending = screen;
      if (!rendering) void pump();
    }
  }
  effect(() => {
    const visible = active();
    if (!visible && untracked(output)) return;
    if (!visible && name === "settings") return;
    const screen = current();
    untracked(() => refresh(screen));
  });
  async function event(input: Input) {
    if (!alive || failed || !active()) return;
    if (inputBusy) {
      queued = input;
      return;
    }
    inputBusy = true;
    try {
      let next: Input | undefined = input;
      while (next && active() && alive && !failed) {
        const snapshot = current(),
          serial = app.player.serial();
        const raw = local ? local.onEvent?.(snapshot, next) : await instance.call(snapshot, next);
        if (!alive || !active() || failed || serial !== app.player.serial()) break;
        const action = validateAction(raw ?? null);
        if (action) dispatch(app, instance, snapshot, action, next.kind);
        next = queued;
        queued = undefined;
      }
    } catch {
      fail();
    } finally {
      inputBusy = false;
      queued = undefined;
    }
  }
  const scope: Scope = {
    id: manifest.id,
    name,
    active,
    full: () => !!props.full,
    moving: () => active() && app.player.playing() && !reduceMotion(),
    close: () => props.onClose?.(),
    invoke: (input, action) => {
      if (failed || !alive || !active()) return;
      if (action && (typeof action === "string" || action.type !== "event"))
        dispatch(app, instance, current(), action, input.kind);
      else void event(input);
    },
  };
  const shortcuts = themes.shortcuts;
  if (manifest.shortcuts?.length && name !== "settings" && name !== "mini" && name !== "desktopLyrics") {
    const registrations = shortcuts.get(manifest.id) ?? new Set<(input: Input) => void>();
    registrations.add(event);
    shortcuts.set(manifest.id, registrations);
    cleanup(() => {
      registrations.delete(event);
      if (!registrations.size) shortcuts.delete(manifest.id);
    });
  }
  cleanup(() => {
    alive = false;
    pending = undefined;
    queued = undefined;
    release();
  });
  return (
    <ErrorBoundary
      fallback={() => {
        fail();
        return null;
      }}
    >
      <Each of={output() ? [output()!] : []} key={identity}>
        {(root) => <Root node={root()} scope={scope} />}
      </Each>
    </ErrorBoundary>
  );
}

// A slot is keyed by package identity and version, not the current frame.
// This preserves the focus, scroll position and native widget state on ticks.
export function Slot(props: SlotProps): JSX.Element {
  const themes = useApp().themes;
  const selected = computed(() => {
    const list = themes.installed(),
      name = props.name;
    if (props.themeId) return list.find((theme) => theme.id === props.themeId && theme.slots.includes(name));
    if (name === "settings") return;
    return supplier(themes.active(), name, list);
  });
  return (
    <Each of={selected() ? [selected()!] : []} key={(m) => m.id + "@" + m.version}>
      {(item) => <Mounted manifest={item()} name={props.name} full={props.full} onClose={props.onClose} />}
    </Each>
  );
}
