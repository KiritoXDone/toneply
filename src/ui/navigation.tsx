import { cleanup, Scroll, Text, View } from "nsh";
import { Input } from "nsh/base";
import { titleBar } from "nsh/desktop";
import { PaneToggle } from "./windowsNavigation";
import { linux, mainToolbarHeight, shortcut, singleWindow, windows } from "../desktopPlatform";
import { AppMark } from "./brand";
import type { Route } from "../browse";
import { useApp } from "../store";
import type { Glyph } from "./glyphs";
import { c, ellipsis, focusRing, hoverFill, gutter, Icon, IconButton, isDark, row, side, Spacer, uiFont, width } from "./kit";

function Link(props: { text: string; target: Route; icon: Glyph; id?: string }) {
  const app = useApp();
  const active = () => {
    const route = app.browse.route();
    return !!props.target && !(singleWindow && app.settings()) && route.page === props.target.page && route.playlistID === props.target.playlistID;
  };
  return (
    <View testID={props.id ?? "nav-" + props.target.page} role="button" accessible focusable accessibilityLabel={props.text}
      accessibilityState={{ selected: active() }} onPress={() => app.go(props.target)}
      style={{ ...row, height: 40, gap: 12, paddingHorizontal: 13, borderRadius: 10,
        cursor: "pointer", backgroundColor: active() ? c().glow : "transparent" }}
      class={active() ? focusRing() : focusRing() + " " + hoverFill()}>
      <Icon name={props.icon} color={active() ? c().accent : c().text} size={19} weight={active() ? 2 : 1.72} />
      <Text style={{ ...ellipsis, flex: 1, fontSize: 14, fontWeight: active() ? 600 : 500,
        color: active() ? c().accent : c().text }}>{props.text}</Text>
    </View>
  );
}

function Group(props: { text: string; create?: boolean }) {
  const app = useApp();
  return (
    <View style={{ ...row, paddingLeft: 13, paddingRight: 6, marginTop: 17, marginBottom: 4, height: 25 }}>
      <Text style={{ fontSize: 12, fontWeight: 500, color: c().hint }}>{props.text}</Text>
      <Spacer />
      <If when={props.create}>
        <IconButton id="new-playlist" name="add" label="新建歌单" size={16} box={25} onPress={() => void app.playlist()} />
      </If>
    </View>
  );
}

function SourceMenu() {
  const app = useApp(), plugins = app.plugins;
  const label = () => "来源 · " + (plugins.active()?.name ?? "未选择");
  function show() {
    void app.menu([
      ...plugins.list().map(({ key, name }) => ({
        label: name, checked: plugins.active()?.key === key, disabled: plugins.busy(),
        onSelect: () => { if (plugins.active()?.key !== key) app.chooseSource(key); },
      })),
      { type: "separator" },
      { label: "管理来源…", onSelect: () => app.go({ page: "settings" }) },
    ]);
  }
  return <View role="button" accessible focusable testID="source-menu" accessibilityLabel={label()}
    onPress={show} class={focusRing() + " " + hoverFill()}
    style={{ ...row, marginHorizontal: 15, marginBottom: 7, height: 33, gap: 5,
      paddingHorizontal: 7, borderRadius: 8, cursor: "pointer" }}>
    <Text style={{ ...ellipsis, flex: 1, fontSize: 13, color: c().dim }}>{label()}</Text>
    <Icon name="down" size={14} color={c().hint} />
  </View>;
}

export function Sidebar() {
  const app = useApp();
  return (
    <View testID={singleWindow ? "win-nav" : undefined} style={{ width: side(), flexShrink: 0, backgroundColor: c().side, borderRightWidth: 1, borderRightColor: c().rule }}>
      <View desktop={linux ? undefined : { windowDrag: true }} style={{ paddingTop: singleWindow ? 18 : 48, paddingBottom: 21, paddingHorizontal: 22 }}>
        <View style={{ ...row, gap: 8 }}>
          <AppMark id="sidebar-icon" value={app.prefs().appIcon} />
          <Text style={{ fontSize: 24, fontWeight: 700, letterSpacing: -0.95, color: c().ink }}>Toneply</Text>
        </View>
      </View>
      <Scroll style={{ flex: 1 }} scrollbar={false} contentStyle={{ paddingHorizontal: 12, gap: 2, paddingBottom: 18 }}>
        <Link text="首页" icon="home" target={{ page: "home" }} />
        <Link text="音乐库" icon="albums" target={{ page: "library" }} />
        <Group text="我的音乐" />
        <Link text="我喜欢的音乐" icon="heart" target={{ page: "likes" }} />
        <Link text="最近播放" icon="history" target={{ page: "history" }} />
        <If when={app.plugins.installed()}><Link text="收藏歌单" icon="playlist" target={{ page: "saved" }} /></If>
        <Link text="本机音乐" icon="computer" target={{ page: "local" }} />
        <Group text="创建的歌单" create />
        <Each of={app.library().playlists} key={p => p.id}>
          {p => <Link text={p().name} target={{ page: "playlist", playlistID: p().id }} icon="music" id={"list-" + p().id} />}
        </Each>
        <If when={!app.library().playlists.length}>
          <View style={{ ...row, paddingHorizontal: 13, height: 32, gap: 7, borderRadius: 8, cursor: "pointer" }}
            class={hoverFill()} onPress={() => void app.playlist()} role="button" accessibilityLabel="创建第一张歌单">
            <Text style={{ fontSize: 13, color: c().hint }}>创建第一张歌单</Text>
          </View>
        </If>
      </Scroll>
      <If when={app.plugins.list().length > (singleWindow ? 0 : 1)}><SourceMenu /></If>
      <View style={{ ...row, gap: 9, marginHorizontal: 15, paddingHorizontal: 6, paddingVertical: 13,
        borderTopWidth: 1, borderTopColor: c().rule }}>
        <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: c().tint,
          justifyContent: "center", alignItems: "center" }}>
          <Icon name="album" size={17} color={c().dim} />
        </View>
        <Text style={{ color: c().text, fontWeight: 600, fontSize: 14 }}>叠音</Text>
        <Spacer />
        <IconButton name="prefs" label={singleWindow ? "设置  Ctrl+," : "偏好设置  ⌘,"} selected={singleWindow && app.settings()} id="settings" size={18} onPress={() => app.go({ page: "settings" })} />
      </View>
    </View>
  );
}

export function SearchBox(props: { local?: boolean }) {
  const app = useApp(), b = app.browse;
  // Keep the local input separate from both the online draft and its submit
  // handler, including when an IME finishes editing across a page change.
  const local = !!props.local;
  const query = local ? app.localFilter : b.searchText;
  cleanup(() => { app.searchRef = undefined; });
  return (
    <View desktop={{ windowDrag: false }}
      style={{ ...row, paddingHorizontal: 12, gap: 8, height: 37, width: Math.min(392, Math.round(width() * 0.305)),
        minWidth: 0, flexShrink: 1, backgroundColor: c().card, borderRadius: 11, borderWidth: 1, borderColor: "transparent" }}
      class={"focus-within:!bg-[" + c().surface + "] focus-within:!border-[" + c().line + "]"}>
      <Icon name="search" size={17} color={c().dim} />
      <Input testID={local ? "local-filter" : "search"} ref={node => { app.searchRef = node; }}
        accessibilityLabel={local ? "筛选本机音乐" : "搜索" + app.plugins.name() + "或粘贴分享链接"}
        placeholder={local ? "筛选本机音乐、歌手或专辑" : app.online() ? "搜索音乐、歌手或粘贴链接" : "离线模式 · 联网后可搜索"}
        spellCheck={false} autoCorrect={false} maxLength={local ? 160 : 4096}
        value={query()} onChange={({ value }) => query.set(value)}
        onSubmit={({ text }) => {
          if (!local && b.route().page !== "local") b.search(text);
          app.searchRef?.blur();
        }}
        style={{ ...uiFont, flex: 1, minWidth: 0, height: 34, padding: 0, fontSize: singleWindow ? 14 : 13, color: c().ink,
          caretColor: c().accent, placeholderColor: c().hint, backgroundColor: "transparent" }} />
      <If when={query()} else={
        <If when={!singleWindow || width() >= 1120}><View style={{ borderWidth: 1, borderColor: c().line, borderRadius: 5, paddingVertical: 2, paddingHorizontal: 5 }}>
          <Text style={{ color: c().dim, fontSize: 11, fontWeight: 500 }}>{shortcut("⌘ K")}</Text>
        </View></If>
      }>
        <IconButton name="close" label={local ? "清空筛选" : "清空搜索"}
          id={local ? "clear-local-filter" : "clear-search"} size={14} box={22}
          onPress={() => { query.set(""); app.searchRef?.focus(); }} />
      </If>
    </View>
  );
}

export function TopBar() {
  const app = useApp(), b = app.browse;
  // The extra breathing room belongs below the caption, not above its center.
  const inset = () => singleWindow && !app.settings() ? 8 : 0;
  return (
    <View testID={singleWindow ? "win-title" : undefined} style={{ ...row, height: singleWindow ? mainToolbarHeight + inset() : 72,
      paddingLeft: gutter(), paddingRight: windows ? titleBar().right + 16 : gutter(), paddingBottom: inset(), gap: 7,
      backgroundColor: singleWindow && app.settings() ? c().side : c().paper }}>
      <View style={{ ...row, marginLeft: -8, marginRight: singleWindow ? 5 : 12 }}>
        <If when={singleWindow}><PaneToggle /></If>
        <IconButton name="left" label={singleWindow ? "返回  Alt+←" : "返回"}
          id={singleWindow && app.repository() ? "back-settings" : "back"} size={18}
          disabled={!(singleWindow && (app.settings() || app.queueOpen())) && !b.canBack()}
          onPress={() => singleWindow ? app.back() : b.back()} />
        <IconButton name="right" label="前进" id="forward" size={18}
          disabled={(singleWindow && app.settings()) || !b.canForward()} onPress={() => b.forward()} />
      </View>
      <If when={!singleWindow || !app.settings()}>
        <If when={b.route().page === "local"} else={<If when={app.plugins.installed()}><SearchBox /></If>}>
          <SearchBox local />
        </If>
      </If>
      <View desktop={linux ? undefined : { windowDrag: true }} style={{ flex: 1, minWidth: windows ? 64 : 0, alignSelf: "stretch", marginBottom: -inset() }} />
      <If when={app.plugins.installed() && (!singleWindow || (!app.settings() && width() >= 1190))}>
        <View role="button" testID="source" accessible focusable accessibilityLabel="音乐来源设置" onPress={() => app.go({ page: "settings" })}
          style={{ ...row, gap: 7, maxWidth: 170, flexShrink: 1, minWidth: 0,
            cursor: "pointer", padding: 6, borderRadius: 8 }} class={hoverFill()}>
          <Icon name={app.online() ? "cloud" : "computer"} size={16} color={c().dim} />
          <Text style={{ ...ellipsis, flexShrink: 1, fontSize: 13, color: c().dim }}>
            {app.online() ? app.plugins.name() : "离线模式"}
          </Text>
        </View>
        <View style={{ height: 15, width: 1, backgroundColor: c().line, marginHorizontal: 3 }} />
      </If>
      <View style={{ ...row, gap: singleWindow ? 4 : 7, flexShrink: 0 }}>
        <IconButton name={isDark() ? "sun" : "moon"} label={isDark() ? "切换到暖白" : "切换到深炭"}
          id="theme" size={singleWindow ? isDark() ? 14 : 15 : 18} color={singleWindow ? c().dim : undefined}
          weight={singleWindow ? 1.5 : undefined} onPress={() => app.change({ theme: isDark() ? "light" : "dark" })} />
        <IconButton name="small" label={singleWindow ? "迷你播放器  Ctrl+Shift+M" : "迷你播放器"} id="mini"
          size={singleWindow ? 15 : 19} color={singleWindow ? c().dim : undefined} weight={singleWindow ? 1.5 : undefined}
          onPress={() => app.openMini()} />
      </View>
    </View>
  );
}
