import { computed, signal, Text, untracked, View, type JSX } from "nsh";
import { Window } from "nsh/desktop";
import { clock } from "../media";
import { useApp } from "../store";
import { windowKeys } from "../system";
import { linux, singleWindow } from "../desktopPlatform";
import { Cover, c, center, ellipsis, focusRing, IconButton, nums, row, textSize, uiFont } from "./kit";
import { Heart, SeekBar, Transport } from "./controls";
import { desktopSize, place } from "../placement";
import { SettingsWindow } from "./settings";
import { shortcutFor } from "../shortcuts";

function FloatingLyrics(props: { children: JSX.Element }) {
  const app = useApp();
  const hover = signal(false);
  return (
    <View testID="floating-lyrics" onMouseEnter={() => hover.set(true)} onMouseLeave={() => hover.set(false)} desktop={{ windowDrag: true }} style={{ ...uiFont, ...center, flex: 1, paddingHorizontal: 26,
      paddingTop: app.locked() ? 0 : 7, borderRadius: 18, backgroundColor: app.locked() ? "transparent" : "#171917CC",
      borderWidth: app.locked() ? 0 : 1, borderColor: "#FFFFFF1E", gap: 6 }}>
      <If when={!app.locked() && hover()}>
        <View style={{ position: "absolute", right: 11, top: 3, ...row, gap: 1 }}>
          <IconButton name="unlock" id="lock" label={linux ? "锁定桌面歌词 · 从播放栏解锁" :
            singleWindow ? "锁定并穿透鼠标 · 从系统托盘解锁" : "锁定并穿透鼠标 · 从菜单栏解锁"} color="#FFFFFFDC" hover="#FFFFFF24"
            box={26} size={14} onPress={() => app.locked.set(true)} />
          <IconButton name="prefs" label="歌词设置" color="#FFFFFFDC" hover="#FFFFFF24"
            box={26} size={14} onPress={() => app.go({ page: "settings" })} />
          <IconButton name="close" label="关闭桌面歌词" color="#FFFFFFDC" hover="#FFFFFF24"
            id="close-desktop" box={26} size={14} onPress={() => app.toggleDesktop()} />
        </View>
      </If>
      {props.children}
    </View>
  );
}

export function FloatingText() {
  const app = useApp(), p = app.player;
  const current = computed(() => p.doc()?.lines[p.line()]);
  const text = computed(() => current()?.text ?? p.track()?.title ?? "Toneply");
  const translation = computed(() => current() ? app.prefs().translation ? current()!.translation ?? "" : "" : p.track()?.artist ?? "");
  const shadow = "0 1px 4px #000000DF, 0 2px 10px #00000080";
  return <>
      <Text style={{ ...uiFont, ...ellipsis, maxWidth: "100%", color: "#FFFFFF", fontSize: Math.min(35, app.prefs().fontSize),
        fontWeight: 700, textAlign: "center", textShadow: shadow, pointerEvents: "none" }}
        adjustsFontSizeToFit minimumFontScale={0.65}>{text()}</Text>
      <If when={translation()}>
        <Text style={{ ...uiFont, ...ellipsis, maxWidth: "100%", color: "#F1F6F3E8", fontSize: Math.min(23, Math.round(app.prefs().fontSize * 0.65)),
          fontWeight: 500, textAlign: "center", textShadow: shadow, pointerEvents: "none" }}
          adjustsFontSizeToFit minimumFontScale={0.65}>{translation()}</Text>
      </If>
  </>;
}

export function Compact(props: { onClose: () => void }) {
  const app = useApp(), p = app.player;
  return (
    <View
      style={{ flex: 1, backgroundColor: c().surface, paddingHorizontal: 14,
        borderRadius: 16, paddingTop: 11, paddingBottom: 5, borderWidth: 1, borderColor: c().rule }}>
      <View style={{ ...row, gap: 10 }}>
        <View style={{ ...row, gap: 9, flex: 1, minWidth: 0 }} desktop={{ windowDrag: true }}>
          <View testID="expand" role="button" accessibilityLabel="返回主窗口" focusable={singleWindow || undefined}
            class={singleWindow ? focusRing() : ""} style={{ cursor: "pointer", borderRadius: 9 }}
            onPress={() => app.openMain()}><Cover track={p.track()} size={49} radius={9} /></View>
          <View style={{ flex: 1, minWidth: 0, gap: 4, pointerEvents: "none" }}>
            <Text style={{ ...uiFont, ...ellipsis, color: c().ink, fontSize: 14, fontWeight: 600 }}>{p.track()?.title ?? "Toneply"}</Text>
            <Text style={{ ...uiFont, ...ellipsis, color: c().dim, fontSize: textSize(12) }}>{p.problem() ? p.problem() : (p.excerpt() ? "试听片段  ·  " : "") + (p.track()?.artist ?? "队列为空")}</Text>
          </View>
        </View>
        <If when={p.track()}>{track => <Heart track={track()} compact />}</If>
        <Transport mini />
        <View style={{ gap: 2 }}>
          <IconButton name="expand" label="返回主窗口" box={24} size={13} onPress={() => app.openMain()} />
          <IconButton id="close-mini" name="close" label={singleWindow ? "退出 Toneply" : "关闭迷你播放器"}
            box={24} size={14} onPress={props.onClose} />
        </View>
      </View>
      <View style={{ ...row, gap: 8, flex: 1 }}>
        <SeekBar mini />
        <Text style={{ ...uiFont, ...nums, color: c().dim, fontSize: 10 }}>{clock(p.position())}</Text>
      </View>
    </View>
  );
}

function MiniFrame(props: { children: JSX.Element }) {
  const app = useApp(), keyUp = windowKeys(app, true);
  return <View testID="mini-player" captureKeys={shortcutFor(app.prefs().shortcuts, "playPause") === "space" ? ["space"] : "none"} onKeyUp={keyUp}
    style={{ ...uiFont, flex:1, overflow:"hidden", borderRadius:16 }}>{props.children}</View>;
}

export function OtherWindows(props: { onCloseMini: () => void; mini: JSX.Element; floating: JSX.Element }) {
  const app = useApp();
  return <>
    <If when={!singleWindow}><SettingsWindow /></If>
    <Window id="mini" kind="panel" frame="none" title="Toneply · 迷你播放器"
      level="floating" defaultSize={{ width: 420, height: 90 }} restoreBounds resizable={false}
      transparent open={app.mini()} onOpenChange={e => {
        if (e.open) app.mini.set(true);
        else if (app.mini()) props.onCloseMini();
      }}
      onFocusChange={e => { if (!e.focused) app.cancelSpace(); }}>
      <MiniFrame>{props.mini}</MiniFrame>
    </Window>
    <Window id="lyrics" title="Toneply · 桌面歌词" kind="overlay" frame="none"
      defaultSize={desktopSize} defaultPosition={linux ? undefined : untracked(() => place())}
      level="floating" restoreBounds={!linux}
      transparent activate={false} focusable={false} workspaces="all" shadow={false} resizable={false}
      pointerEvents={app.locked() ? "none" : "auto"} open={app.desktop()} onOpenChange={e => app.desktop.set(e.open)}>
      <FloatingLyrics>{props.floating}</FloatingLyrics>
    </Window>
  </>;
}
