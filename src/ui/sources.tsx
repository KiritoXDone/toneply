import { computed, Scroll, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import { mainCaptionHeight } from "../desktopPlatform";
import { useApp } from "../store";
import { tabs, type SourceTab } from "../sourceCenter";
import { translated } from "../sourceData";
import { c, center, ellipsis, focusRing, hoverFill, Icon, IconButton, isDark, Pill, row, Spacer, uiFont, width } from "./kit";
import type { Glyph } from "./glyphs";
import { Action, Hint, short } from "./sourceKit";
import { Overview, Match, Quality, SourceSettings } from "./sourceDetails";
import { Activity } from "./sourceActivity";

const compact = () => width() < 900;

const cloudTabs = ["playlists", "liked", "recent", "savedAlbums"] as const;
const radioTabs = ["fm", "stations", "shows"] as const;
function groupOf(tab: SourceTab) {
  if (tab === "playlist") return "cloud";
  if (tab === "show" || tab === "station") return "radio";
  if (cloudTabs.some(t => t === tab)) return "cloud";
  if (radioTabs.some(t => t === tab)) return "radio";
  return undefined;
}
function SectionTabs() {
  const s = useApp().sources;
  const items = computed(() => {
    const current = s.page().tab;
    if (current === "playlist" || current === "show" || current === "station") return [];
    const group = groupOf(current);
    const children = group === "cloud" ? cloudTabs : group === "radio" ? radioTabs : [];
    return children.filter(section => s.has(section));
  });
  return <If when={items().length > 1}>
    <View style={{ ...row, flexWrap: "wrap", gap: 7 }}>
      <Each of={items()} key={tab => tab}>{tab =>
        <Action id={"source-section-" + tab()} text={tabs[tab()]}
          selected={s.page().tab === tab()} onPress={() => s.go({ tab: tab() })} />
      }</Each>
    </View>
  </If>;
}

function Rail() {
  const app = useApp(), s = app.sources;
  const menu = () => void app.menu(app.plugins.list().map(item => ({
    label: short(translated(item, item.name), 30) + (app.plugins.isEnabled(item.key) ? "" : " · 未启用"),
    checked: s.key() === item.key,
    onSelect: () => { if (s.key() !== item.key) s.open(item.key); },
  })));
  const sections = computed(() => {
    const items: { tab: SourceTab; icon: Glyph; label?: string }[] = [{ tab: "overview", icon: "layers" }];
    if (!s.enabled()) return items;
    const a = s.source();
    if (s.has("home")) items.push({ tab: "home", icon: "compass" });
    if (s.ownTrack()) items.push({ tab: "track", icon: "music" });
    const cloud = cloudTabs.filter(t => s.has(t));
    if (cloud.length) items.push({ tab: cloud[0], icon: "cloud", label: cloud.length > 1 ? "云端曲库" : undefined });
    const radio = radioTabs.filter(t => s.has(t));
    if (radio.length) items.push({ tab: radio[0], icon: "radio", label: radio.length > 1 ? "节目与电台" : undefined });
    if (s.has("devices") || s.has("remoteState")) items.push({ tab: "devices", icon: "computer" });
    if (a?.resolve && a.qualities?.length) items.push({ tab: "quality", icon: "volume" });
    if (a?.findLyrics || a?.findCover) items.push({ tab: "match", icon: "lyrics" });
    items.push({ tab: "settings", icon: "prefs" });
    return items;
  });
  function selected(tab: SourceTab) {
    const active = s.page().tab;
    const group = groupOf(active);
    return active === tab || (active === "comments" && tab === "track") || (!!group && group === groupOf(tab));
  }
  return <View style={{ width: compact() ? 178 : 213, backgroundColor: c().side, minHeight: 0,
    borderRightWidth: 1, borderRightColor: c().rule }}>
    <View style={{ gap: compact() ? 8 : 11, padding: compact() ? 12 : 15, paddingBottom: 12 }}>
      <View style={{ ...row, gap: 7 }}>
        <Text style={{ ...uiFont, fontSize: 13, color: c().dim, fontWeight: 500 }}>音乐来源</Text>
        <Spacer />
        <Text style={{ ...uiFont, fontSize: 12, color: c().dim }}>{app.plugins.enabled().length + " 个已启用"}</Text>
      </View>
      <View testID="source-picker" role="button" accessible accessibilityLabel="切换管理的来源" focusable
        onPress={menu} disabled={s.writing()} class={focusRing() + " " + hoverFill()}
        style={{ ...row, gap: 9, paddingHorizontal: 11, height: 42, borderRadius: 10, backgroundColor: c().surface,
          borderWidth: 1, borderColor: c().rule, cursor: "pointer" }}>
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: s.ready() ? c().accent : c().hint }} />
        <Text style={{ ...uiFont, ...ellipsis, flex: 1, color: c().ink, fontSize: 14, fontWeight: 600 }}>
          {s.tr(s.source()?.name ?? "")}
        </Text>
        <Icon name="switchSource" size={16} color={c().dim} />
      </View>
    </View>
    <Scroll testID="source-sections" style={{ flex: 1, minHeight: 0 }} contentStyle={{ paddingHorizontal: 12, paddingBottom: compact() ? 8 : 13, gap: compact() ? 1 : 2 }}>
      <Each of={sections()} key={item => item.tab}>{item =>
        <View testID={"source-tab-" + item().tab} role="button" accessible focusable
          accessibilityState={{ selected: selected(item().tab) }} accessibilityLabel={item().label ?? tabs[item().tab]}
          class={focusRing() + " " + (selected(item().tab) ? "" : hoverFill())}
          onPress={() => s.go({ tab: item().tab })}
          style={{ ...row, height: compact() ? 32 : 36, gap: 12, cursor: "pointer", paddingHorizontal: 12, borderRadius: 9,
            backgroundColor: selected(item().tab) ? c().glow : "transparent" }}>
          <Icon name={item().icon} size={17} color={selected(item().tab) ? c().accent : c().dim} />
          <Text style={{ ...uiFont, ...ellipsis, fontSize: 14, fontWeight: selected(item().tab) ? 600 : 400,
            color: selected(item().tab) ? c().accent : c().text }}>{item().label ?? tabs[item().tab]}</Text>
        </View>
      }</Each>
    </Scroll>
    <View style={{ ...row, gap: 9, borderTopWidth: 1, borderTopColor: c().rule, height: compact() ? 51 : 57, paddingHorizontal: 16 }}>
      <IconButton id="source-panel-play" name={app.player.intended() ? "pause" : "play"} box={29} size={15}
        label={app.player.intended() ? "暂停" : "播放"} background={c().surface} disabled={!app.player.track()}
        onPress={() => app.player.toggle()} />
      <Text style={{ ...uiFont, ...ellipsis, flex: 1, color: c().dim, fontSize: 12 }}>{app.player.track()?.title || "等待播放"}</Text>
    </View>
  </View>;
}

function Body() {
  const app = useApp(), s = app.sources;
  const tab = () => s.page().tab;
  const note = () => s.busy() ? s.writing() ? "正在提交…" : "正在读取…" : s.info();
  return <View style={{ flex: 1, minWidth: 0 }}>
    <View style={{ ...row, gap: 10, paddingHorizontal: compact() ? 16 : 24, height: compact() ? 58 : 70,
      borderBottomWidth: 1, borderBottomColor: c().rule }}>
      <If when={tab() !== "overview"}>
        <IconButton name="left" label="返回" id="source-back" onPress={() => s.back()} />
      </If>
      <Text role="header" style={{ ...uiFont, ...ellipsis, flexShrink: 1, fontWeight: 700, fontSize: compact() ? 19 : 21, color: c().ink }}>
        {s.title()}
      </Text>
      <View style={{ flex: 1, minWidth: 0, alignItems: "flex-end" }}>
        <If when={note() && !s.problem()}>
          <Text role="status" accessibilityLiveRegion="polite" style={{ ...uiFont, ...ellipsis, fontSize: 12,
            color: c().dim, maxWidth: "100%" }}>{note()}</Text>
        </If>
      </View>
      <If when={s.ready() && !["track", "quality", "match"].includes(tab())}>
        <IconButton name="refresh" label="刷新" id="source-refresh" size={17} disabled={s.busy()} onPress={() => void s.reload()} />
      </If>
      <IconButton id="source-close" name="close" label="关闭音乐来源" size={17} box={31}
        onPress={() => s.close()} background={c().card} />
    </View>
    <If when={s.problem()}>
      <View role="status" accessibilityLiveRegion="polite" style={{ ...row, gap: 8, backgroundColor: c().card,
        paddingHorizontal: 24, paddingVertical: 8 }}>
        <View style={{ flex: 1 }}><Hint text={s.problem()} accent lines={2} /></View>
        <If when={!s.busy() && s.problem() && s.enabled()}>
          <Action text="权限与设置" onPress={() => s.go({ tab: "settings" })} />
        </If>
      </View>
    </If>
    <Each of={[s.key() + "/" + tab()]} key={id => id}>{() =>
      <Scroll testID="source-content" style={{ flex: 1, minHeight: 0 }}
        contentStyle={{ gap: 11, paddingHorizontal: compact() ? 20 : 28, paddingTop: compact() ? 15 : 22, paddingBottom: 27 }}>
        <If when={s.enabled() && !app.prefs().online}>
          <View style={{ ...row, gap: 12 }}>
            <View style={{ flex: 1 }}><Hint text="离线模式已暂停来源会话。" /></View>
            <Action id="source-go-online" text="允许联网" onPress={() => {
              app.change({ online: true });
              void s.reload();
            }} />
          </View>
        </If>
        <If when={s.ready()}><SectionTabs /></If>
        <If when={tab() === "overview"}><Overview /></If>
        <If when={tab() === "settings"}><SourceSettings /></If>
        <If when={tab() === "quality"}><Quality /></If>
        <If when={tab() === "match"}><Match /></If>
        <If when={s.ready() && !["overview", "settings", "quality", "match"].includes(tab())}><Activity /></If>
      </Scroll>
    }</Each>
  </View>;
}

export function SourcesPanel() {
  const s = useApp().sources;
  return <Dialog testID="sources-dialog" accessibilityLabel={s.prompt()?.title ?? "音乐来源"}
    role={s.prompt() ? "alertdialog" : "dialog"} accessibilityDescription={s.prompt()?.detail}
    animation="none" autoFocus={false} closeOnBackdropPress={false} closeOnEscape={false} onCancel={() => s.back()}
    backdropStyle={{ backgroundColor: isDark() ? "#070908AF" : "#10171466" }}
    style={{ ...center, width: "100%", height: "100%", paddingTop: Math.max(mainCaptionHeight, 16),
      paddingHorizontal: compact() ? 10 : 22, paddingBottom: 15, pointerEvents: "box-none" }}>
    <View testID="sources-panel" desktop={{ windowDrag: false }}
      style={{ width: "100%", height: s.prompt() ? undefined : "100%", minHeight: 0, flexShrink: 1,
        maxWidth: s.prompt() ? 452 : 950, maxHeight: 714, backgroundColor: c().paper, borderWidth: 1,
        borderColor: c().rule, borderRadius: 19, overflow: "hidden", boxShadow: "0 16px 60px #10120E42" }}>
      <If when={s.prompt()} else={<View style={{ flex: 1, flexDirection: "row", minHeight: 0 }}><Rail /><Body /></View>}>{prompt =>
        <View style={{ padding: 25, gap: 16, flexShrink: 1 }}>
          <Scroll style={{ maxHeight: 265, flexShrink: 1 }} contentStyle={{ gap: 11 }}>
            <Hint text={[s.tr(s.source()?.name ?? s.key(), "name"), s.session()?.profile()?.name].filter(Boolean).join("  ·  ")} lines={2} />
            <Text role="header" style={{ ...uiFont, color: c().ink, fontSize: 19, fontWeight: 600, lineHeight: 27 }}>{prompt().title}</Text>
            <Text style={{ ...uiFont, color: c().text, fontSize: 14, lineHeight: 22 }}>{prompt().detail}</Text>
          </Scroll>
          <View style={{ ...row, gap: 10, paddingTop: 6 }}>
            <Spacer />
            <Pill text="取消" id="source-cancel" onPress={() => s.back()} />
            <Pill text={prompt().label} id="source-confirm" primary onPress={() => s.accept()} />
          </View>
        </View>
      }</If>
    </View>
  </Dialog>;
}
