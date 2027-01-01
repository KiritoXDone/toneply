import { computed, Scroll, Text, View } from "nsh";
import { Tooltip } from "nsh/base";
import type { MenuItem } from "nsh/desktop";
import type { Place, Route } from "../browse";
import { linux } from "../desktopPlatform";
import { useApp } from "../store";
import { AppMark } from "./brand";
import { compactPane, togglePane } from "./frame";
import type { Glyph } from "./glyphs";
import { c, center, focusRing, hoverFill, Icon, IconButton, side, uiFont, width } from "./kit";

type Destination = { page: Place; title: string; icon: Glyph };
const main: Destination[] = [
  { page: "home", title: "首页", icon: "home" },
  { page: "library", title: "音乐库", icon: "albums" },
  { page: "local", title: "本机音乐", icon: "computer" },
  { page: "likes", title: "我喜欢的音乐", icon: "heart" },
  { page: "history", title: "最近播放", icon: "history" },
];

function playlistCommands() {
  const app = useApp();
  return (): MenuItem[] => [
    { label: "新建歌单…", onSelect: () => void app.playlist() },
    ...app.library().playlists.map(p => ({ label: p.name,
      onSelect: () => app.go({ page: "playlist", playlistID: p.id }) })),
  ];
}

export function PaneToggle() {
  const app = useApp();
  const playlists = playlistCommands();
  const narrow = () => width() < 900;
  const navigate = () => {
    if (!narrow()) return togglePane();
    void app.menu([
      ...main.map(item => ({ label: item.title, onSelect: () => app.go({ page: item.page }) })),
      app.plugins.installed() && { label: "收藏歌单", onSelect: () => app.go({ page: "saved" }) },
      { label: "歌单", submenu: playlists() },
      { type: "separator" },
      { label: "设置", onSelect: () => app.go({ page: "settings" }) },
    ]);
  };
  return <IconButton name="menu" id="pane-toggle"
    label={narrow() ? "导航菜单" : compactPane() ? "展开导航" : "收起导航"}
    box={32} size={17} onPress={navigate} />;
}

function Item(props: { id: string; icon: Glyph; title: string; selected?: boolean; action: () => void }) {
  return <View testID={props.id} accessible focusable role="button" accessibilityLabel={props.title}
    accessibilityState={{ selected: !!props.selected }} onPress={props.action}
    tooltip={<Tooltip style={{ paddingHorizontal: 9, paddingVertical: 5, backgroundColor: c().bubble, borderRadius: 6 }}>
      <Text style={{ ...uiFont, fontSize: 12, color: c().bubbleText }}>{props.title}</Text>
    </Tooltip>}
    class={focusRing() + (props.selected ? "" : " " + hoverFill()) + " active:!opacity-68"}
    style={{ ...center, borderRadius: 10, height: 40, width: 40, flexShrink: 0, cursor: "pointer",
      backgroundColor: props.selected ? c().glow : "transparent" }}>
    <Icon name={props.icon} size={19} color={props.selected ? c().accent : c().text} />
  </View>;
}

// The collapsed rail appears only when room for a labelled sidebar runs out
// or the user has explicitly collapsed it. Full windows share Sidebar.
export function CompactSidebar() {
  const app = useApp(), plugins = app.plugins;
  const page = computed(() => app.settings() ? "settings" : app.browse.route().page);
  const go = (route: Route) => app.go(route);
  const playlists = playlistCommands();
  function sources() {
    void app.menu([
      ...plugins.list().map(({ key, name }) => ({
        label: name, checked: plugins.active()?.key === key, disabled: plugins.busy(),
        onSelect: () => { if (plugins.active()?.key !== key) app.chooseSource(key); },
      })),
      { type: "separator" },
      { label: "管理来源…", onSelect: () => go({ page: "settings" }) },
    ]);
  }
  return <View testID="win-nav" style={{ width: side(), alignItems: "center", paddingBottom: 8, flexShrink: 0,
    backgroundColor: c().side, borderRightWidth: 1, borderRightColor: c().rule }}>
    <View desktop={linux ? undefined : { windowDrag: true }} style={{ ...center, height: 56, alignSelf: "stretch" }}>
      <AppMark id="sidebar-icon" size={30} value={app.prefs().appIcon} />
    </View>
    <Scroll style={{ flex: 1 }} scrollbar={false} contentStyle={{ gap: 2, paddingHorizontal: 5, paddingBottom: 6 }}>
      <Each of={main}>{item =>
        <Item id={"nav-" + item().page} icon={item().icon} title={item().title}
          selected={page() === item().page} action={() => go({ page: item().page })} />
      }</Each>
      <If when={plugins.installed()}>
        <Item id="nav-saved" icon="playlist" title="收藏歌单" selected={page() === "saved"} action={() => go({ page: "saved" })} />
      </If>
      <Item id="playlist-menu" icon="music" title="歌单" selected={page() === "playlist"}
        action={() => void app.menu(playlists())} />
    </Scroll>
    <If when={plugins.list().length}>
      <Item id="source-menu" icon="switchSource"
        title={"切换音乐来源，" + (plugins.active()?.name ?? "音乐来源") + (app.online() ? "" : " · 离线")} action={sources} />
    </If>
    <Item id="settings" icon="prefs" title="设置" selected={page() === "settings"} action={() => go({ page: "settings" })} />
  </View>;
}
