import { cleanup, computed, effect, List, reduceMotion, signal, Text, untracked, View, type ListRef } from "nsh";
import { clamp, clock, trackSource } from "../media";
import type { LyricLine } from "../lyrics";
import { useApp } from "../store";
import { singleWindow } from "../desktopPlatform";
import { center, ellipsis, Icon, nums, row, textSize, textTracking, uiFont, width } from "./kit";
import { stageFocus } from "./controls";

const ink = "#FFFFFF";
const soft = "#F0F4F06F";
const translation = "#F4F7F5D6";
// NSH skips a style write when the same object is returned again.
const wordInk = { color: ink };
const wordSoft = { color: soft };
const wordActive = { color: "#FFCAAD" };
const wordAhead = { color: "#FFFFFFAB" };

function Group(props: {
  item: LyricLine; index: number; font: number; translation: boolean;
  full: boolean; synced: boolean; line: number; onReturn: () => void;
}) {
  const app = useApp(), p = app.player;
  const selected = computed(() => props.line === props.index);
  const hot = signal(false);
  // Text spans carry press handlers and native layout objects. The active
  // and hovered lines need them, the other virtual rows need one text run.
  const detailed = computed(() => props.item.words.length > 0 && (selected() || hot()));
  const prominent = () => !props.synced || selected() || hot();
  const textColor = () => prominent() ? ink : soft;
  function wordStyle(index: number) {
    if (!selected() || !props.synced) return prominent() ? wordInk : wordSoft;
    const current = p.word();
    if (index === current) return wordActive;
    return current < 0 || index < current ? wordInk : wordAhead;
  }
  const size = () => props.font;
  const alignment = () => props.full ? "center" as const : "left" as const;
  const showTiming = () => hot() && p.seekable();
  function jump(at?: number) {
    if (!p.seekable()) {
      const key = p.track() && trackSource(p.track()!);
      if (p.streamInfo()?.live) app.notify("直播无法跳转进度。");
      else if (key && !app.plugins.isEnabled(key)) app.notify("启用对应来源插件后可定位播放。");
      else if (key && app.plugins.session(key)?.needs("stream")) app.notify("连接" + app.plugins.name(key) + "后可定位播放。");
      else app.notify("开始播放后可跳到这一句。");
      return;
    }
    p.seekLine(props.item, at);
    props.onReturn();
  }
  return (
    <View style={{ paddingVertical: 4 }}>
      <View testID={"line-" + props.index} role="button" accessible
        accessibilityLabel={clock(props.item.start) + "  " + props.item.text +
          (props.translation && props.item.translation ? "  " + props.item.translation : "")}
        accessibilityState={{ selected: selected() }} onPress={() => jump()}
        onMouseEnter={() => hot.set(true)} onMouseLeave={() => hot.set(false)}
        class="hover:bg-[#FFFFFF0D] focus-visible:bg-[#FFFFFF18]"
        style={{ gap: 5, paddingHorizontal: 15, paddingVertical: 12, borderRadius: 13, cursor: "pointer" }}>
        <If when={detailed()} else={
          <Text style={{ ...uiFont, fontSize: size(), fontWeight: 600, letterSpacing: textTracking(-0.48), lineHeight: Math.ceil(size() * 1.36),
            textAlign: alignment(), color: textColor(), pointerEvents: "none" }}>{props.item.text}</Text>
        }>
          <Text style={{ ...uiFont, fontSize: size(), fontWeight: 600, letterSpacing: textTracking(-0.48), lineHeight: Math.ceil(size() * 1.36),
            textAlign: alignment(), color: textColor() }}>
            <Each of={props.item.words} key="index">
              {(word, i) => <Text onPress={() => jump(word().start)} style={wordStyle(i())}>{word().text}</Text>}
            </Each>
          </Text>
        </If>
        <If when={props.translation && props.item.translation}>
          <Text style={{ ...uiFont, fontSize: Math.round(size() * 0.59), fontWeight: 400,
            color: prominent() ? translation : "#F0F4F064", textAlign: alignment(),
            lineHeight: Math.round(size() * 0.84), pointerEvents: "none" }}>{props.item.translation}</Text>
        </If>
        <If when={showTiming() && !props.full}>
          <View style={{ ...row, gap: 4, position: "absolute", top: -5, right: 8, paddingHorizontal: 8,
            paddingVertical: 3, backgroundColor: "#0C18177A", borderRadius: 7, pointerEvents: "none" }}>
            <Icon name="play" size={9} color={ink} />
            <Text style={{ ...uiFont, ...nums, fontSize: textSize(11), color: ink }}>{clock(props.item.start)}</Text>
          </View>
        </If>
      </View>
    </View>
  );
}

export function Lines(props: { full?: boolean }) {
  const app = useApp(), p = app.player;
  const synchronized = computed(() => !p.isCloud() || p.synced());
  const lines = computed(() => p.doc()?.lines ?? []);
  const font = computed(() => Math.round(app.prefs().fontSize * (props.full ? 1.18 : width() < 1050 ? 0.85 : 1)));
  const height = signal(520);
  const pad = computed(() => Math.round(height() * 0.42 - font() * 1.52));
  const translationOn = computed(() => app.prefs().translation);
  const highlighted = computed(() => {
    if (!synchronized()) return -1;
    const preview = app.preview();
    return preview === undefined ? p.line() : p.doc()?.index(preview + p.offset()) ?? -1;
  });
  const intro = computed(() => {
    if (p.line() !== -1 || !synchronized() || !p.seekable()) return;
    const time = p.position() + p.offset();
    const next = lines().find(item => item.start > time);
    if (next && next.start - time > 2) return next;
  });
  let list: ListRef | undefined, timer: number | undefined, frame: number | undefined;
  // On reopen, avoid laying out the start of a long song only to throw it
  // away. Do not override NSH's default path for the common first line.
  const initial = untracked(() => synchronized() && highlighted() > 0 ? highlighted() : undefined);
  let last = -1, positioned = false, dragging = false;
  function focus(index: number, animate = false) {
    if (index < 0 || !lines().length) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (app.scrolling() || !list || !lines().length || !synchronized()) return;
      list.scrollToIndex({ index: Math.min(index, lines().length - 1),
        animated: positioned && animate && !reduceMotion() && !app.scrubbing(), viewPosition: 0.42 });
      positioned = true;
    });
  }
  function resume() {
    clearTimeout(timer);
    dragging = false;
    app.scrolling.set(false);
    focus(Math.max(0, highlighted()), true);
  }
  function detach() {
    if (!synchronized()) return;
    app.scrolling.set(true);
    clearTimeout(timer);
    if (!dragging) timer = setTimeout(resume, 4000);
  }
  function settled() {
    dragging = false;
    if (app.scrolling()) detach();
  }
  app.returnToLine = resume;
  effect(() => {
    const index = highlighted();
    height(); translationOn(); font(); lines();
    if (app.scrolling() || !synchronized()) return;
    untracked(() => {
      const animate = last >= 0 && Math.abs(index - last) < 3;
      if (index >= 0) { focus(index, animate); last = index; }
      else if (last === -1) focus(0);
    });
  });
  cleanup(() => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    list = undefined;
    if (app.returnToLine === resume) { app.returnToLine = undefined; app.scrolling.set(false); }
  });
  return (
    <View style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
      <If when={!synchronized()}>
        <Text style={{ ...uiFont, color: translation, fontSize: 13, paddingHorizontal: 15, marginBottom: 12 }}>
          开始播放后歌词会自动跟随，现在可以自由阅读
        </Text>
      </If>
      <List testID="lines" ref={node => { list = node; }} style={{ flex: 1, minHeight: 0 }}
        onLayout={({ bounds }) => { if (bounds.size.height > 0) height.set(bounds.size.height); }}
        initialScrollIndex={initial} each={lines()} keyExtractor={item => String(item.start)}
        scrollbar={false} fadingEdgeLength={height() * 0.16}
        estimatedItemSize={Math.round(32 + font() * (translationOn() ? 2.34 : 1.4))}
        contentStyle={{ paddingTop: synchronized() ? Math.max(0, pad()) : 8,
          paddingBottom: synchronized() ? Math.round(height() * 0.58) : 16 }}
        onWheel={detach} onScrollDragStart={() => { dragging = true; detach(); }}
        onScrollDragEnd={settled} onScrollEnd={settled} scrollEventThrottle={90}
        onScroll={() => { if (!dragging && app.scrolling()) detach(); }}>
        {(item, i) => <Group index={i()} item={item()} font={font()} line={highlighted()} full={!!props.full}
          translation={translationOn()} synced={synchronized()} onReturn={resume} />}
      </List>
      <If when={synchronized() && (app.scrolling() || p.loop() || intro())}>
        <View style={{ position: "absolute", ...center, bottom: 8, left: 0, right: 0, pointerEvents: "box-none" }}>
          <View role="button" testID="line-badge" focusable accessible class={singleWindow ? stageFocus : ""}
            accessibilityLabel={app.scrolling() ? "回到当前句" : p.loop() ? "退出单句循环" : "跳至下一句"}
            style={{ ...row, gap: 7, paddingVertical: 8, paddingHorizontal: 15,
              backgroundColor: "#162322F0", borderRadius: 20, cursor: "pointer", borderWidth: 1, borderColor: "#FFFFFF29" }}
            onPress={() => {
              if (app.scrolling()) resume();
              else if (p.loop()) p.toggleLoop();
              else if (intro()) p.seekLine(intro()!);
            }}>
            <Icon name={app.scrolling() ? "up" : p.loop() ? "repeat" : "next"} size={14} color={ink} />
            <Text style={{ ...uiFont, ...ellipsis, fontSize: 13, color: ink, ...nums }}>
              {app.scrolling() ? "回到当前句  ·  " + clock(p.position()) : p.loop() ? "单句循环中  ·  点击退出" : "跳至下一句"}
            </Text>
          </View>
        </View>
      </If>
    </View>
  );
}
