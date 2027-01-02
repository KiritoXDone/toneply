import { computed, Image, reduceMotion, Text, View, type JSX } from "nsh";
import { currentWindow, Menu, titleBar, Window, type MenuItem } from "nsh/desktop";
import { linux, mainToolbarHeight, singleWindow, windows } from "../desktopPlatform";
import { menuShortcut } from "../shortcuts";
import { clamp, clock, cloudID, firstPlay, sourceLabel, trackSource, type Track } from "../media";
import { useApp } from "../store";
import { gtkStage } from "./linuxHeader";
import { localPalette } from "./localCover";
import { center, Cover, ellipsis, height, IconButton, row, spread, textSize, textTracking, uiFont, Vinyl, width } from "./kit";
import { captionWidth, controlsFadeMs, StageCaption } from "./stageCaption";
import { CloudBadge, Heart, Progress, QueueButton, stageFocus, Transport, Volume } from "./controls";
import { Lines } from "./lyrics";
import { nextInOrder } from "../queue";

const bright = "#FAF9F5";
const faint = "#F5F8F5B8";
const hover = "#FFFFFF18";
const fade = () => reduceMotion() ? 0 : controlsFadeMs;
const short = () => singleWindow && height() < 650;
const narrow = () => singleWindow && width() < 1000;
const gap = () => width() < 1030 ? 24 : 39;
const artSize = () => Math.round(clamp(Math.min(width() * 0.318, height() - (singleWindow ? 330 : 316)), singleWindow ? 180 : 238, 390));
const panelWidth = () => Math.round(clamp(width() * 0.342, singleWindow ? 284 : 316, 424));
const leftInset = () => Math.round(width() * (narrow() ? 0.06 : 0.084));

function Atmosphere() {
  const app = useApp(), p = app.player;
  const demo = () => p.track()?.id === firstPlay.id;
  const palette = computed(() => localPalette(p.track()));
  const art = computed(() => {
    const track = p.track(), chosen = app.sources.artwork(track);
    if (chosen) {
      const cover = app.sources.cover();
      return cover ? app.plugins.displayArtwork(cover.source, chosen) : chosen;
    }
    const src = track?.artwork;
    if (!src || (!app.online() && src.startsWith("https://"))) return "";
    return app.plugins.artwork(src, 32, track && trackSource(track));
  });
  return <View style={{ ...spread, backgroundColor: "#162021", pointerEvents: "none",
    backgroundImage: demo() ? "linear-gradient(133deg, #607D77 0%, #24514F 45%, #153838 74%, #102425 100%)"
      : palette() ? "linear-gradient(135deg, " + palette()![2] + " 0%, " + palette()![0] + " 61%, #161B20 100%)"
      : "linear-gradient(120deg, #493F49 0%, #2D343A 47%, #191C20 100%)" }}>
    <If when={art()}>
      <Image src={art()} fadeDuration={reduceMotion() ? 0 : 320} blurRadius={35}
        style={{ ...spread, width: "100%", height: "100%", objectFit: "cover", opacity: 0.95, transform: "scale(1.08)" }} />
    </If>
    <View style={{ ...spread, backgroundImage: demo()
      ? "linear-gradient(145deg, #1733312E 5%, #11212057 62%, #0C1B1C50)"
      : "linear-gradient(120deg, #10131985, #0B1018CC)" }} />
  </View>;
}

function Extras() {
  const app = useApp(), p = app.player;
  const names = { cover: "封面与歌词", vinyl: "黑胶与歌词", lyrics: "全屏歌词" };
  function showMenu() {
    const track = p.track(), key = track && trackSource(track);
    const id = track && app.plugins.accepts(track) && cloudID(track);
    const source = key && app.plugins.forKey(key);
    const extra = app.plugins.enabled().filter(item => item.findLyrics || item.findCover);
    const doc = p.doc(), has = !!doc?.lines.length;
    const hasTranslations = doc?.lines.some(line => !!line.translation);
    const offset = (value: number) => {
      app.align(value);
      app.notify("歌词偏移  " + (p.adjustment() > 0 ? "+" : "") + p.adjustment().toFixed(1) + " 秒");
    };
    const layouts: MenuItem[] = (["cover", "vinyl", "lyrics"] as const).map(kind => ({
      label: names[kind], checked: app.layout() === kind, disabled: kind === "lyrics" && !has,
      onSelect: () => app.layout.set(kind),
    }));
    void app.menu([
      ...layouts,
      { type: "separator" },
      { label: "显示译文", disabled: !hasTranslations, checked: app.prefs().translation,
        onSelect: () => app.change({ translation: !app.prefs().translation }) },
      { label: "桌面歌词", checked: app.desktop(), onSelect: () => app.toggleDesktop() },
      app.desktop() && { label: "锁定桌面歌词", checked: app.locked(), onSelect: () => app.locked.update(v => !v) },
      { label: "歌词字号", submenu: [20, 24, 28, 32, 36, 40].map(size => ({
        label: size + " 磅", checked: app.prefs().fontSize === size, onSelect: () => app.change({ fontSize: size }),
      })) },
      { label: "歌词偏移  " + p.adjustment().toFixed(1) + " 秒", disabled: !has, submenu: [
        { label: "提前 0.1 秒", onSelect: () => offset(p.adjustment() + 0.1) },
        { label: "延后 0.1 秒", onSelect: () => offset(p.adjustment() - 0.1) },
        { label: "恢复默认", onSelect: () => offset(0) },
      ] },
      !!source && !!source.qualities?.length &&
        { label: "音质与播放…", onSelect: () => app.sources.open(key, "quality") },
      !!track && !!key && app.plugins.accepts(track) && (app.local().length > 0 || app.plugins.enabled().some(item => item.key !== key && !!(item.findStream || (item.resolve && item.catalog?.searchSongs)))) &&
        { label: "从其他来源替补播放", onSelect: () => app.playWithFallback(track) },
      !!source && !!source.actions?.comments &&
        { label: "查看评论…", onSelect: () => app.sources.open(key, "comments", undefined, track) },
      !!source && !!source.actions?.devices &&
        { label: "远程设备…", onSelect: () => app.sources.open(key, "devices", undefined, track) },
      !!extra.length && { label: "匹配歌词与封面", submenu: extra.map(item => ({ label: item.name,
        onSelect: () => app.sources.open(item.key, "match", undefined, track) })) },
      { label: "导入本地歌词…", onSelect: () => void app.importLyrics() },
      { type: "separator" },
      { label: "重听当前句", disabled: p.line() < 0 || !p.seekable(),
        onSelect: () => { const line = p.doc()?.lines[p.line()]; if (line) p.seekLine(line); } },
      { label: "单句循环", checked: !!p.loop(), disabled: p.line() < 0 || !p.seekable(), onSelect: () => p.toggleLoop() },
      { label: "自动隐藏控件", checked: app.prefs().autoHide, onSelect: () => app.change({ autoHide: !app.prefs().autoHide }) },
      { type: "separator" },
      !!id && app.plugins.openable("song", id, key) &&
        { label: "在" + app.plugins.name(key) + "打开", onSelect: () => void app.external("song", id, key) },
      { label: "迷你播放器", shortcut: singleWindow ? menuShortcut(app.prefs().shortcuts, "miniPlayer") : undefined, onSelect: () => app.openMini() },
      { label: "切换全屏", shortcut: singleWindow ? "f11" : undefined, onSelect: () => {
        if (!singleWindow) return Menu.perform("toggleFullScreen");
        const main = Window.get("main");
        main?.setMode(main.state()?.mode === "fullScreen" ? "normal" : "fullScreen");
      } },
      { label: singleWindow ? "设置" : "偏好设置…", shortcut: singleWindow ? menuShortcut(app.prefs().shortcuts, "settings") : undefined, onSelect: () => app.go({ page: "settings" }) },
    ]);
  }
  return <IconButton id="options" label="播放与歌词设置" name="more" color={bright}
    size={21} hover={hover} box={36} onPress={showMenu} />;
}

function Sleeve(props: { track: Track }) {
  const app = useApp();
  return <If when={app.layout() === "vinyl"} else={
    <View style={{ width: artSize(), height: artSize(), borderRadius: 17,
      boxShadow: "0 23px 46px -14px #00110FC2, 0 3px 9px #0C161520" }}>
      <Cover track={props.track} size={artSize()} radius={16} hero />
    </View>
  }>
    <View style={{ ...center, width: artSize(), height: artSize(), borderRadius: artSize() / 2,
      boxShadow: "0 25px 32px -16px #0B0D0FC0" }}>
      <View style={{ animationName: app.mainVisible() && app.player.playing() && !reduceMotion() ? "spin" : "none",
        animationDuration: 32000, animationTimingFunction: "linear", animationIterationCount: "infinite", animationFrameRate: 15 }}>
        <Vinyl size={artSize()} />
      </View>
      <View style={{ ...spread, ...center }}>
        <Cover track={props.track} size={artSize() * 0.42} radius={artSize()} hero />
        <View style={{ position: "absolute", width: 10, height: 10, borderRadius: 6, backgroundColor: "#111212" }} />
      </View>
    </View>
  </If>;
}

function PlaybackGroup() {
  const app = useApp();
  return <View style={{ width: "100%", gap: short() ? 4 : 9, opacity: app.hasControls() ? 1 : 0, marginTop: short() ? 8 : 15,
    transitionProperty: "opacity", transitionDuration: fade(),
    pointerEvents: app.hasControls() ? "auto" : "none" }}>
    <Progress stage />
    <Transport stage />
    <View style={{ ...row, justifyContent: "center", gap: 14, height: 33 }}>
      <Volume stage />
      <View style={{ height: 13, width: 1, backgroundColor: "#FFFFFF29" }} />
      <QueueButton stage />
    </View>
  </View>;
}

function Now(props: { track: Track; noLyrics: boolean }) {
  const app = useApp(), p = app.player;
  const retryLyrics = () => p.lyricState() === "error" && (!p.isCloud() || app.plugins.installed());
  return (
    <View style={{ width: panelWidth(), alignItems: "center", justifyContent: "center" }}>
      <Sleeve track={props.track} />
      <View style={{ width: "100%", gap: short() ? 3 : 6, marginTop: short() ? 12 : height() < 685 ? 17 : 25 }}>
        <View style={{ ...row, gap: 12 }}>
          <Text style={{ ...uiFont, ...ellipsis, flex: 1, fontSize: width() < 1050 ? 23 : 26, fontWeight: 700,
            letterSpacing: textTracking(-0.55), color: bright }}>{props.track.title}</Text>
          <Heart track={props.track} inverse />
        </View>
        <View style={{ ...row, gap: 8 }}>
          <Text style={{ ...uiFont, ...ellipsis, flexShrink: 1, fontSize: 14, fontWeight: 400, color: faint }}>{props.track.artist}</Text>
          <Text style={{ ...uiFont, fontSize: textSize(13), color: "#F8FAF7A0" }}>·</Text>
          <Text style={{ ...uiFont, ...ellipsis, flexShrink: singleWindow ? 1 : undefined, fontSize: textSize(13), color: faint }}>{p.lyricSource() ?
            "歌词 · " + app.plugins.name(p.lyricSource()) : props.track.id === firstPlay.id ?
            "原创试听 · 双语配文" : props.track.id.startsWith("local:") ? props.track.album : sourceLabel(props.track, app.plugins.label(props.track))}</Text>
        </View>
      </View>
      <PlaybackGroup />
      <If when={props.noLyrics && app.hasControls()}>
        <View style={{ ...row, justifyContent: "center", position: "absolute", bottom: -22, left: 0, right: 0 }}>
          <Text style={{ ...uiFont, color: faint, fontSize: textSize(13) }}>{
            p.lyricState() === "loading" ? "正在读取歌词…" : retryLyrics() ? "歌词加载失败" : "暂无同步歌词"}</Text>
          <If when={p.lyricState() !== "loading"}>
            <Text role="button" onPress={() => retryLyrics() ? p.ensureLyrics(true) : void app.importLyrics()}
              style={{ ...uiFont, fontSize: textSize(13), color: bright, paddingHorizontal: 9, cursor: "pointer" }}>
              {retryLyrics() ? "重试" : "导入歌词"}
            </Text>
          </If>
        </View>
      </If>
    </View>
  );
}

function NextUp() {
  const app = useApp(), p = app.player;
  const next = computed(() => {
    if (!app.hasControls() || !p.playing() || p.loop() || !p.seekable()) return;
    const q = p.queue();
    if (q.entries.length < 2 || q.shuffle || q.repeat === "one") return;
    return nextInOrder(q)?.track;
  });
  const remaining = computed(() => next() ? p.duration() - p.position() : 0);
  return <If when={remaining() > 0 && remaining() <= 12}>
    <View role="button" focusable={singleWindow || undefined} class={singleWindow ? stageFocus : ""}
      style={{ ...row, position: "absolute", right: narrow() ? 20 : 38, bottom: 26,
        borderRadius: 18, backgroundColor: "#0E1A1BCC", cursor: "pointer", paddingVertical: 9, paddingHorizontal: 16,
        maxWidth: singleWindow ? clamp((width() - panelWidth()) / 2 - (narrow() ? 36 : 54), 160, 330) : 330 }}
      onPress={() => p.next()}>
      <Text style={{ ...uiFont, ...ellipsis, flexShrink: singleWindow ? 1 : undefined, fontSize: textSize(13), color: bright }}>{"下一首  ·  " + next()?.title + "    " + clock(remaining())}</Text>
    </View>
  </If>;
}

export function Stage(props: { lyrics?: (full:boolean) => JSX.Element } = {}) {
  const app = useApp(), p = app.player;
  const available = computed(() => !!p.doc()?.lines.length);
  const full = computed(() => available() && app.layout() === "lyrics");
  const main = windows ? currentWindow() : undefined;
  const gtk = linux ? computed(() => gtkStage(titleBar())) : undefined;
  const caption = () => windows && app.themes.customCaption() && main?.state()?.mode !== "fullScreen";
  const wake = () => app.wake();
  return (
    <View style={{ flex: 1, overflow: "hidden" }} testID="stage" onMouseMove={wake}
      onTouchStartCapture={singleWindow ? wake : undefined} onKeyDown={singleWindow ? wake : undefined}
      onFocusIn={singleWindow ? wake : undefined}
      onContextMenu={() => { const track = p.track(); if (track) app.songMenu(track); }}>
      <Atmosphere />
      <View desktop={{ windowDrag: true }} onPress={singleWindow ? wake : undefined}
        style={{ position: "absolute", top: 0, left: 0, right: 0,
          height: singleWindow ? mainToolbarHeight : 51, zIndex: singleWindow ? 3 : undefined }} />
      <If when={caption()}><StageCaption duration={fade()} /></If>
      <View accessibilityElementsHidden={singleWindow && !app.hasControls()}
        style={{ ...row, position: "absolute", top: singleWindow ? 0 : 5, left: gtk?.().left ?? (windows ? 8 : 85),
        right: gtk?.().right ?? (windows ? (caption() ? captionWidth : 0) + 16 : 20),
        height: singleWindow ? mainToolbarHeight : 37, zIndex: 4,
        pointerEvents: app.hasControls() ? "box-none" : "none", opacity: app.hasControls() ? 1 : 0,
        transitionProperty: "opacity", transitionDuration: fade() }}>
        <IconButton id="collapse" name="down" label="收起播放页  Esc"
          color={bright} hover={hover}
          size={21} box={36}
          onPress={() => app.toggleStage(false)} />
        <If when={full()}>
          <Text style={{ ...uiFont, ...ellipsis, flexShrink: 1, maxWidth: "60%", color: faint,
            pointerEvents: singleWindow ? "none" : undefined, fontSize: 14, marginLeft: 8 }}>{p.track()?.title + "  ·  " + p.track()?.artist}</Text>
        </If>
        <View desktop={singleWindow ? { windowDrag: true } : undefined}
          style={{ flex: 1, minWidth: 0, alignSelf: singleWindow ? "stretch" : undefined }} />
        <If when={p.isCloud()}><CloudBadge stage /></If>
        <View style={{ width: 7 }} />
        <Extras />
      </View>
      <If when={p.track()}>{track =>
        <If when={full()} else={
          <View style={{ flex: 1, ...row, paddingTop: singleWindow ? mainToolbarHeight : 47, paddingBottom: 35, justifyContent: available() ? "flex-start" : "center",
            paddingLeft: available() ? leftInset() : 0, paddingRight: available() ? leftInset() * 0.64 : 0,
            gap: width() * (narrow() ? 0.055 : 0.078) }}>
            <Now track={track()} noLyrics={!available()} />
            <If when={available()}>
              <View style={{ flex: 1, minWidth: 0, alignSelf: "stretch", paddingVertical: gap() * 0.45 }}>{props.lyrics ? props.lyrics(false) : <Lines />}</View>
            </If>
          </View>
        }>
          <View style={{ flex: 1, alignItems: "center", paddingTop: 48, paddingBottom: 19 }}>
            <View style={{ flex: 1, width: "78%", maxWidth: 870 }}>{props.lyrics ? props.lyrics(true) : <Lines full />}</View>
            <View style={{ width: panelWidth() }}><PlaybackGroup /></View>
          </View>
        </If>
      }</If>
      <NextUp />
      <If when={!app.hasControls() && (!p.isCloud() || p.synced())}>
        <View style={{ position: "absolute", left: 0, bottom: 0, right: 0, height: 2, overflow: "hidden", backgroundColor: "#FFFFFF14" }}>
          <View style={{ width: "100%", height: 2, backgroundColor: "#FDF9ED90",
            transform: [{ translateX: width() * (clamp(p.position() / (p.duration() || 1), 0, 1) - 1) }] }} />
        </View>
      </If>
    </View>
  );
}
