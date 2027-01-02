import { computed, signal, Text, View } from "nsh";
import { trackSource } from "../media";
import { useApp } from "../store";
import { c, center, Icon, IconButton, Pill, row, spread, textSize } from "./kit";

export function Feedback() {
  const app = useApp(), p = app.player;
  const dismiss = signal("");
  const state = computed(() => {
    const id = p.serial() + "/" + p.failureSerial() + "/" + (p.problem() || app.diskError());
    const transient = app.openingFiles() ? "正在读取所选文件…" : p.soft() ? "轻声播放  ·  15%" : app.message();
    if (transient) return { message: transient, manage: app.manageSource() && transient === app.message() };
    if (dismiss() === id) return { message: "" };
    return { id, message: p.problem() || app.diskError(), audio: !!p.problem() };
  });
  const key = () => p.track() && trackSource(p.track()!);
  const missing = () => p.isCloud() && (p.issue() === "missing" || !p.track() || !app.plugins.accepts(p.track()!));
  const catalog = () => p.issue() === "catalog" || (!!p.track() && app.plugins.browseOnly(p.track()!));
  const offline = () => p.isCloud() && !missing() && !app.online();
  const external = () => {
    const track = p.track();
    return track && !missing() && app.online() && app.plugins.canOpenTrack(track) ? track : undefined;
  };
  const needsSetup = () => p.isCloud() && (missing() || offline() || (!catalog() && (
    (!!app.plugins.forKey(key())?.account && !app.music.connected(key())) || p.issue() === "signIn" ||
    p.issue() === "expired" || (p.issue() === "denied" && app.music.status(key()) === "guest"))));
  const skipFirst = () => !needsSetup() && p.isCloud() && p.queue().entries.length > 1;
  return <>
    <If when={state().message && !app.pluginPrompt()}>
      <View style={{ position: "absolute", left: 0, right: 0, bottom: app.immersive() && app.themes.customCaption() ? 38 : 126,
        ...center, pointerEvents: "box-none", zIndex: 28 }}>
        <View testID="notice" role="status" accessibilityLiveRegion="polite"
          style={{ ...row, maxWidth: "82%", gap: 12, paddingVertical: state().id ? 9 : 12, paddingHorizontal: 16,
            borderRadius: 14, backgroundColor: c().bubble, boxShadow: "0 5px 18px #00000020" }}>
          <If when={state().id}>
            <Icon name="warn" color={c().bubbleText} size={18} />
          </If>
          <Text style={{ fontSize: 14, color: c().bubbleText, flexShrink: 1, minWidth: 0 }}>{state().message}</Text>
          <If when={state().manage}>
            <Pill text="管理来源" id="manage-drop-source" height={29} font={12} primary
              onPress={() => { app.message.set(""); app.go({ page: "settings" }); }} />
          </If>
          <If when={state().audio}>
            <If when={skipFirst()}>
              <Pill text="下一首" id="skip-failed" height={29} font={12} primary onPress={() => p.next()} />
            </If>
            <If when={needsSetup()} else={
              <If when={!catalog()}>
                <Pill text="重试" id="retry-play" height={29} font={12} primary={!skipFirst()} onPress={() => {
                  dismiss.set("");
                  p.retry();
                }} />
              </If>
            }>
              <Pill text={missing() ? "管理来源" : offline() ? "开启联网" :
                app.music.connected(key()) ? "去扫码登录" : "连接" + app.plugins.name(key())}
                id="connect-source" height={29} font={12} primary onPress={() => {
                  dismiss.set("");
                  if (offline()) app.change({ online: true });
                  if (key() && app.plugins.forKey(key())?.settings) {
                    app.chooseSource(key()!);
                    app.go({ page: "settings" });
                  } else app.sources.open(key());
                }} />
            </If>
            <If when={!skipFirst() && p.queue().entries.length > 1}>
              <Pill text="下一首" id="skip-failed" height={29} font={12} onPress={() => p.next()} />
            </If>
            <If when={external()}>{track =>
              <Pill id="open-failed-track" text={app.plugins.label(track()).length > 15 ? "打开 ↗" :
                "在" + app.plugins.label(track()) + "打开" + (catalog() ? " ↗" : "")}
                height={29} font={12} onPress={() => {
                  if (app.plugins.canOpenTrack(track())) app.openTrack(track());
                }} />
            }</If>
          </If>
          <If when={state().id}><IconButton name="close" id="hide-notice" label="关闭提示" size={14} box={24}
            color={c().bubbleText} onPress={() => dismiss.set(state().id!)} /></If>
        </View>
      </View>
    </If>
    <If when={app.dragOver() && !app.pluginPrompt()}>
      <View style={{ ...spread, ...center, backgroundColor: "#12141266", pointerEvents: "none", zIndex: 30 }}>
        <View style={{ ...center, padding: 36, backgroundColor: c().paper, gap: 10, borderRadius: 20,
          boxShadow: "0 12px 50px #18181720" }}>
          <Icon name="folder" size={38} color={c().accent} />
          <Text style={{ fontSize: 18, fontWeight: 600, color: c().ink }}>松开以打开文件</Text>
          <Text style={{ fontSize: textSize(13), color: c().dim }}>音频可搭配歌词和封面，插件请单独拖入</Text>
        </View>
      </View>
    </If>
  </>;
}
