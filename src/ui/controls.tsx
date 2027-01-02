import { cleanup, computed, signal, Text, untracked, View, type GestureResponderEvent } from "nsh";
import { Slider } from "nsh/base";
import { linux, singleWindow } from "../desktopPlatform";
import { withShortcut } from "../shortcuts";
import { clamp, clock, collectionSource, sourceLabel, trackSource, type CollectionRef, type Track } from "../media";
import { persistent } from "../library";
import { useApp } from "../store";
import { c, center, Cover, ellipsis, focusRing, IconButton, nums, Pill, row, textSize, uiFont, width } from "./kit";

export const footerHeight = 90;
const white = "#FCFCFA";
const subtle = "#F7F9F8B0";
const darkHover = "#FFFFFF1D";
const narrow = () => singleWindow && width() < 880;
export const stageFocus = "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#FFFFFF]";

// Keep the library intact. Only the queue created by a new user action omits
// catalog entries. Count by position so repeated tracks keep their order.
export function playableRows(rows: () => Track[]) {
  const app = useApp();
  const tracks = computed(() => {
    const all = rows();
    let subset: Track[] | undefined;
    for (let i = 0; i < all.length; i++) {
      if (app.plugins.browseOnly(all[i])) subset ??= all.slice(0, i);
      else subset?.push(all[i]);
    }
    return subset ?? all;
  });
  function start(index: number) {
    const all = rows(), queue = tracks();
    if (!all[index] || app.plugins.browseOnly(all[index])) return;
    let at = index;
    if (queue !== all) {
      for (let i = 0; i < index; i++) if (app.plugins.browseOnly(all[i])) at--;
    }
    app.player.start(queue, at);
  }
  return { tracks, start };
}

export function CatalogAction(props: { track: Track; id: string }) {
  const app = useApp();
  return <If when={app.plugins.accepts(props.track)} else={
    <Pill id={"manage-" + props.id} text="管理来源" height={27} font={12}
      onPress={() => app.go({ page: "settings" })} />
  }>
    <If when={app.plugins.canOpenTrack(props.track)}>
      <Pill id={"open-" + props.id} text="打开 ↗" height={27} font={12}
        onPress={() => { if (app.plugins.canOpenTrack(props.track)) app.openTrack(props.track); }} />
    </If>
  </If>;
}

export function CollectionLink(props: { list: CollectionRef; id: string; named?: boolean; bg?: string }) {
  const app = useApp();
  const key = () => collectionSource(props.list);
  const available = () => app.plugins.openable(props.list.kind, props.list.id, key());
  return <If when={available()}>
    <Pill id={props.id} text={props.named && app.plugins.name(key()).length <= 15 ? "在" + app.plugins.name(key()) + "打开 ↗" : "打开 ↗"}
      height={props.named ? 34 : 28} font={props.named ? 13 : 12} bg={props.bg}
      onPress={() => { if (available()) app.openCollection(props.list); }} />
  </If>;
}

export function Heart(props: { track: Track; inverse?: boolean; compact?: boolean; id?: string }) {
  const app = useApp();
  const liked = () => app.liked().has(props.track.id);
  return <If when={persistent(props.track)}>
    <IconButton name="heart" label={liked() ? "取消喜欢" : "喜欢"} color={liked() ? "#F0583D" : props.inverse ? white : c().dim}
      selected={liked()} solid={liked()} id={props.id ?? "heart"} size={props.compact ? 17 : 20}
      box={props.compact ? 28 : 34} hover={props.inverse ? darkHover : undefined} onPress={() => app.like(props.track)} />
  </If>;
}

export function SeekBar(props: { stage?: boolean; mini?: boolean }) {
  const p = useApp().player;
  return <If when={p.streamInfo()?.live} else={<TimedSeek stage={props.stage} mini={props.mini} />}>
    <View style={{ ...row, flex: 1, justifyContent: "center", gap: 6 }}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: props.stage ? white : c().accent }} />
      <Text style={{ ...uiFont, fontSize: 12, color: props.stage ? white : c().text }}>直播</Text>
    </View>
  </If>;
}

function TimedSeek(props: { stage?: boolean; mini?: boolean }) {
  const app = useApp(), p = app.player;
  const length = signal(1);
  const mouse = signal<number | undefined>();
  const fine = signal(false);
  const percent = (value: number) => (clamp(value / (p.duration() || 1), 0, 1) * 100 + "%") as `${number}%`;
  const target = () => app.preview() ?? mouse();
  const time = () => app.preview() ?? p.position();
  // The transparent stage controls keep their layout and accessibility.
  // Drop only their visual subscription until the same render that reveals them.
  const visualTime = computed(() => props.stage && !app.hasControls() && p.playing() &&
    app.prefs().autoHide && !app.scrubbing() ? untracked(time) : time());
  const second = computed(() => Math.floor(time()));
  const detail = computed(() => {
    const t = target();
    if (t === undefined) return "";
    const doc = p.doc();
    return (fine() ? "精调  ·  " : "") + clock(t) + (doc?.lines[doc.index(t + p.offset())]?.text
      ? "   " + doc.lines[doc.index(t + p.offset())].text : "");
  });
  const rail = () => props.stage ? "#FFFFFF36" : c().track;
  const ink = () => props.stage ? white : c().hot;
  const number = () => props.stage ? subtle : c().dim;
  const timeWidth = () => singleWindow ? (p.duration() >= 3600 ? 60 : 40) : 31;
  const visible = () => p.seekable() && (app.scrubbing() || mouse() !== undefined);
  let pageX = 0, pageY = 0, serial = -1, value = 0, pointer = false;
  function cancel() {
    if (serial >= 0) setTimeout(() => { pointer = false; }, 0);
    serial = -1;
    fine.set(false);
    mouse.set(undefined);
    app.preview.set(undefined);
    app.scrubbing.set(false);
    if (app.cancelDrag === cancel) app.cancelDrag = undefined;
  }
  function drag(e: GestureResponderEvent) {
    if (serial < 0 || p.serial() !== serial || !app.scrubbing()) return;
    const away = pageY - e.pageY;
    if (away >= 58) fine.set(true);
    if (away < 40) fine.set(false);
    value = clamp(value + (e.pageX - pageX) / length() * p.duration() * (fine() ? 0.2 : 1), 0, p.duration());
    pageX = e.pageX;
    app.preview.set(value);
  }
  cleanup(() => { if (app.cancelDrag === cancel) cancel(); });
  return (
    <View style={{ flexDirection: props.stage ? "column" : "row", gap: props.stage ? 0 : 9,
      alignItems: props.stage ? "stretch" : "center", minWidth: 0, flexGrow: props.stage ? 0 : 1 }}>
      <If when={!props.stage && !props.mini}>
        <Text style={{ ...uiFont, ...nums, fontSize: 12, color: number(), textAlign: "right", minWidth: timeWidth() }}>{clock(second())}</Text>
      </If>
      <View testID="seek" role="adjustable" accessible accessibilityLabel="播放进度"
        focusable={singleWindow ? p.seekable() : undefined}
        class={singleWindow ? props.stage ? stageFocus : focusRing() : ""}
        accessibilityValue={{ min: 0, max: Math.floor(p.duration()), now: second(), text: clock(second()) }}
        style={{ height: props.mini ? 11 : 22, minWidth: 1, justifyContent: "center", flex: props.stage ? undefined : 1,
          cursor: p.seekable() ? "pointer" : "default", borderRadius: 5 }}
        onLayout={({ bounds }) => length.set(Math.max(1, bounds.size.width))}
        onMouseMove={e => {
          if (!p.seekable() || app.scrubbing()) return;
          if (!p.doc() && mouse() === undefined) p.ensureLyrics(false, true);
          mouse.set(clamp(e.position.x / length(), 0, 1) * p.duration());
        }} onMouseLeave={() => mouse.set(undefined)}
        onPress={e => {
          if (!pointer && p.seekable()) p.seek(clamp(e.position.x / length(), 0, 1) * p.duration());
        }}
        onStartShouldSetResponder={() => p.seekable() && !app.scrubbing()}
        onResponderGrant={e => {
          if (!p.seekable()) return;
          pageX = e.pageX; pageY = e.pageY;
          serial = p.serial();
          pointer = true;
          value = clamp(e.locationX / length(), 0, 1) * p.duration();
          app.cancelDrag = cancel;
          app.scrubbing.set(true);
          app.preview.set(value);
          p.ensureLyrics(false, true);
        }}
        onResponderMove={drag} onResponderTerminate={cancel}
        onResponderRelease={e => {
          if (serial < 0 || serial !== p.serial()) return;
          drag(e);
          const at = value;
          cancel();
          p.seek(at);
        }}
        onAccessibilityAction={e => p.seek(time() + (e.actionName === "increment" ? 5 : -5))}>
        <View style={{ height: props.mini ? 2.5 : visible() ? 5 : 3.5, width: "100%", borderRadius: 5, backgroundColor: rail(),
          justifyContent: "center", pointerEvents: "none" }}>
          <View style={{ width: percent(visualTime()), borderRadius: 5, height: "100%", backgroundColor: ink() }} />
          <If when={visible()}>
            <View style={{ position: "absolute", left: percent(visualTime()), marginLeft: -5.5,
              width: 11, height: 11, borderRadius: 6, backgroundColor: ink(), boxShadow: "0 1px 4px #00000026" }} />
          </If>
        </View>
        <If when={visible() && !props.mini}>
          <View style={{ position: "absolute", bottom: 25, width: Math.min(262, length()), alignItems: "center", pointerEvents: "none",
            left: clamp((target() ?? 0) / (p.duration() || 1) * length() - 131, 0, length() - 262), zIndex: 8 }}>
            <View style={{ backgroundColor: "#202421F5", borderRadius: 8, paddingVertical: 7, paddingHorizontal: 11,
              maxWidth: "100%", boxShadow: "0 4px 14px #0000001F" }}>
              <Text style={{ ...uiFont, ...ellipsis, ...nums, fontSize: 12, color: white }}>{detail()}</Text>
            </View>
          </View>
        </If>
      </View>
      <If when={!props.mini}>
        <If when={props.stage} else={
          <Text style={{ ...uiFont, ...nums, minWidth: timeWidth(), color: number(), fontSize: 12 }}>{clock(p.duration())}</Text>
        }>
          <View style={{ ...row, justifyContent: "space-between", marginTop: -2 }}>
            <Text style={{ ...uiFont, ...nums, fontSize: 12, color: number() }}>{clock(visualTime())}</Text>
            <Text style={{ ...uiFont, ...nums, fontSize: 12, color: number() }}>{clock(p.duration())}</Text>
          </View>
        </If>
      </If>
    </View>
  );
}

export function PlayButton(props: { stage?: boolean; mini?: boolean }) {
  const app = useApp(), p = app.player;
  const size = () => props.stage ? 54 : props.mini ? 32 : 38;
  const catalog = computed(() => !!p.track() && app.plugins.browseOnly(p.track()!));
  let held = false;
  return <IconButton name={catalog() ? "warn" : p.intended() ? "pause" : "play"} id="play"
    label={catalog() ? "查看歌曲来源说明" : withShortcut(p.intended() ? "暂停" : "播放", app.prefs().shortcuts, "playPause")}
    box={size()} size={props.stage ? 23 : props.mini ? 15 : 17}
    background={props.stage ? white : c().ink}
    hover={props.stage ? "#E7EFEB" : c().text}
    disabled={!p.track()} color={props.stage ? "#1A302E" : c().paper}
    hold={() => { if (p.playing() && p.seekable()) { held = true; p.setSoft(true); } }}
    release={() => { if (held) { p.setSoft(false); setTimeout(() => { held = false; }, 0); } }}
    onPress={() => {
      if (held) return;
      if (!catalog() && p.phase() === "error") p.retry();
      else p.toggle();
    }} />;
}

export function Transport(props: { stage?: boolean; mini?: boolean }) {
  const app = useApp(), p = app.player;
  const color = () => props.stage ? white : c().ink;
  const secondary = () => props.stage ? subtle : c().dim;
  const bg = () => props.stage ? darkHover : undefined;
  const size = () => props.stage ? 22 : props.mini ? 15 : 17;
  const box = () => props.mini ? 26 : props.stage ? 40 : 31;
  const spacing = () => props.mini ? 3 : props.stage ? 17 : 15;
  return (
    <View style={{ ...row, justifyContent: "center", gap: spacing() }}>
      <If when={!props.mini}>
        <IconButton name="shuffle" id="shuffle" label="随机播放" selected={p.queue().shuffle}
          color={p.queue().shuffle ? (props.stage ? "#FF987E" : c().accent) : secondary()}
          size={props.stage ? 20 : 17} hover={bg()} onPress={() => app.shuffle()} />
      </If>
      <IconButton name="prev" id="prev" label={withShortcut("上一首", app.prefs().shortcuts, "previous", singleWindow)} color={color()} hover={bg()} size={size()} box={box()}
        disabled={!p.track()} onPress={() => p.previous()} />
      <PlayButton stage={props.stage} mini={props.mini} />
      <IconButton name="next" id="next" label={withShortcut("下一首", app.prefs().shortcuts, "next", singleWindow)} color={color()} hover={bg()} size={size()} box={box()}
        disabled={!p.track()} onPress={() => p.next()} />
      <If when={!props.mini}>
        <View style={{ ...center }}>
          <IconButton name="repeat" id="repeat"
            label={{ off: "顺序播放", all: "列表循环", one: "单曲循环" }[p.queue().repeat]}
            selected={p.queue().repeat !== "off"} hover={bg()} size={props.stage ? 20 : 17}
            color={p.queue().repeat === "off" ? secondary() : props.stage ? "#FF987E" : c().accent} onPress={() => app.cycle()} />
          <If when={p.queue().repeat === "one"}>
            <Text style={{ ...uiFont, position: "absolute", pointerEvents: "none", fontSize: 8,
              color: props.stage ? "#FF987E" : c().accent, fontWeight: 700 }}>1</Text>
          </If>
        </View>
      </If>
    </View>
  );
}

export function Volume(props: { stage?: boolean }) {
  const app = useApp();
  const muted = () => app.prefs().muted || !app.prefs().volume;
  const ink = () => props.stage ? white : c().text;
  const length = () => props.stage ? 73 : narrow() ? 44 : width() < 1030 ? 48 : 75;
  const hitHeight = singleWindow ? 32 : 23;
  return (
    <View style={{ ...row, gap: 4 }}>
      <IconButton id="mute" name={muted() ? "mute" : "volume"} color={ink()}
        label={muted() ? "取消静音" : "静音"} hover={props.stage ? darkHover : undefined} onPress={() => app.mute()} />
      <Slider min={0} max={100} step={1} value={muted() ? 0 : Math.round(app.prefs().volume * 100)}
        testID="volume" accessibilityLabel="播放音量" style={{ width: length(), height: hitHeight }}
        trackStyle={{ height: hitHeight, justifyContent: "center" }}
        indicatorStyle={{ height: 3.5, borderRadius: 3, backgroundColor: props.stage ? "#FFFFFF30" : c().track }}
        rangeStyle={{ backgroundColor: ink(), borderRadius: 4 }}
        thumbClass={singleWindow ? props.stage ? stageFocus : focusRing() : undefined}
        thumbStyle={{ width: 9, height: 9, borderRadius: 5, backgroundColor: ink(), borderWidth: 0 }}
        onChange={({ value }) => { if (typeof value === "number") app.volume(value / 100); }} />
    </View>
  );
}

export function CloudBadge(props: { stage?: boolean }) {
  const app = useApp();
  const current = () => app.player.track() && app.plugins.accepts(app.player.track()!);
  const key = () => app.player.track() && trackSource(app.player.track()!);
  const provider = () => app.plugins.forKey(key());
  const quality = () => !!provider()?.qualities?.length;
  const label = () => {
    const facts = app.player.streamInfo();
    if (facts?.source) {
      return "由" + (facts.source === "local" ? "本机" : app.plugins.name(facts.source)) + "替补";
    }
    return app.player.excerpt() ? "试听片段" : facts?.live ? "直播" :
      facts?.format?.toUpperCase() ?? (provider()?.qualities?.find(q => q.id === facts?.quality)?.label || "");
  };
  return <View role="button" accessible focusable={singleWindow || undefined}
    class={singleWindow ? props.stage ? stageFocus : focusRing() : ""}
    accessibilityLabel={current() ? app.plugins.name(key()) + (quality() ? "音质选择" : "来源设置") : "管理来源"} testID="source-options"
    style={{ ...row, gap: 5, backgroundColor: props.stage ? "#FFFFFF1F" : c().glow,
      maxWidth: 156,
      paddingVertical: 3, paddingHorizontal: 7, borderRadius: 5, cursor: "pointer" }}
    onPress={() => app.sources.open(key(), current() && quality() ? "quality" : "overview")}>
    <Text style={{ ...uiFont, ...ellipsis, flexShrink: 1, fontSize: textSize(11), color: props.stage ? white : c().accent }}>
      {!current() ? "管理来源" : app.plugins.catalogOnly(key()) ? "仅浏览公开曲库" :
        label() || (!provider()?.account || app.music.connected(key()) ? app.plugins.name(key()) : "连接" + app.plugins.name(key()))}
    </Text>
  </View>;
}

export function QueueButton(props: { stage?: boolean }) {
  const app = useApp();
  return <IconButton id="queue" name="queue" label={withShortcut("播放队列  " + app.player.queue().entries.length, app.prefs().shortcuts, "queue", singleWindow, "   ")}
    color={app.queueOpen() ? c().accent : props.stage ? white : c().text} size={20}
    hover={props.stage ? darkHover : undefined} onPress={() => app.queueOpen.update(v => !v)} />;
}
export function DesktopButton(props: { stage?: boolean }) {
  const app = useApp();
  // A Linux desktop need not expose the system tray. Keep unlocking
  // accessible from the main player even with a click-through overlay.
  const locked = () => linux && app.desktop() && app.locked();
  const menu = () => void app.menu([
    { label: locked() ? "解锁桌面歌词" : "锁定桌面歌词", onSelect: () => app.locked.update(value => !value) },
    { label: "关闭桌面歌词", onSelect: () => app.toggleDesktop() },
  ]);
  return <IconButton id="desktop" name={locked() ? "unlock" : "lyrics"}
    label={locked() ? "解锁桌面歌词" : app.desktop() ? "关闭桌面歌词" : "显示桌面歌词"}
    color={app.desktop() ? props.stage ? "#FF987E" : c().accent : props.stage ? white : c().text}
    hover={props.stage ? darkHover : undefined} size={19} onContextMenu={linux && app.desktop() ? menu : undefined}
    onPress={() => locked() ? app.locked.set(false) : app.toggleDesktop()} />;
}
export function Progress(props: { stage?: boolean }) {
  return <SeekBar stage={props.stage} />;
}

export function PlayerBar() {
  const app = useApp(), p = app.player;
  return (
    <View testID="footer" style={{ ...row, height: footerHeight, paddingHorizontal: narrow() ? 16 : 22, flexShrink: 0,
      backgroundColor: c().surface, borderTopWidth: 1, borderTopColor: c().rule }}>
      <View style={{ flex: 1, ...row, gap: 10, minWidth: 0, paddingRight: singleWindow ? 0 : 12 }}>
        <If when={p.track()} else={<Text style={{ ...uiFont, fontSize: 14, color: c().dim }}>还没有选择歌曲</Text>}>
          {track => <>
            <View role="button" accessible={singleWindow || undefined} focusable={singleWindow || undefined} testID="open-stage"
              accessibilityLabel={"展开播放页 " + track().title}
              onPress={() => app.toggleStage(true)} onContextMenu={() => app.songMenu(track())}
              style={{ ...row, gap: 13, minWidth: 0, flexShrink: 1, cursor: "pointer", borderRadius: 10 }} class={focusRing()}>
              <Cover track={track()} size={narrow() ? 46 : 54} radius={9} />
              <View style={{ minWidth: 0, flexShrink: 1, gap: 5, alignItems: "flex-start" }}>
                <Text style={{ ...uiFont, ...ellipsis, fontSize: 15, lineHeight: 20, fontWeight: 600, color: c().ink }}>{track().title}</Text>
                <If when={p.isCloud() && !!p.excerpt()} else={
                  <Text style={{ ...uiFont, ...ellipsis, fontSize: textSize(12), color: c().dim }}>{track().artist + "  ·  " + sourceLabel(track(), app.plugins.label(track()))}</Text>
                }><CloudBadge /></If>
              </View>
            </View>
            <If when={width() >= 1030 && p.isCloud() && !p.excerpt() &&
              (!!p.streamInfo()?.source || !!app.plugins.forKey(trackSource(track()))?.qualities?.length)}><CloudBadge /></If>
            <Heart track={track()} />
          </>}
        </If>
      </View>
      <View style={{ width: Math.min(515, width() * (narrow() ? 0.37 : 0.4)), gap: 0, paddingTop: 1, zIndex: 5 }}>
        <Transport />
        <View style={{ ...row, height: 25 }}><Progress /></View>
      </View>
      <View style={{ flex: 1, minWidth: 0, ...row, gap: width() < 1030 ? 5 : 10, justifyContent: "flex-end" }}>
        <If when={width() >= 1020 && p.isCloud() && p.track() && app.plugins.forKey(trackSource(p.track()!))?.actions?.devices}>
          <IconButton id="remote-devices" name="computer" label="远程设备"
            onPress={() => app.sources.open(trackSource(p.track()!), "devices")} />
        </If>
        <Volume />
        <View style={{ width: 1, height: 16, marginHorizontal: 4, backgroundColor: c().line }} />
        <DesktopButton />
        <QueueButton />
        <If when={singleWindow}>
          <IconButton id="expand-stage" name="expand" label={withShortcut("展开播放页", app.prefs().shortcuts, "toggleStage")} size={17}
            disabled={!p.track()} onPress={() => app.toggleStage(true)} />
        </If>
      </View>
    </View>
  );
}
