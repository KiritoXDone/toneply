import { cleanup, computed, effect, keymap, Overlay, Scroll, signal, Text, View, type ViewRef } from "nsh";
import { Input } from "nsh/base";
import { titleBar } from "nsh/desktop";
import { gtkToolbar } from "./linuxHeader";
import { PaneToggle } from "./windowsNavigation";
import { linux, mainToolbarHeight, singleWindow, windows } from "../desktopPlatform";
import { shortcutHint, withShortcut } from "../shortcuts";
import { AppMark } from "./brand";
import { useApp } from "../store";
import { sourceCommands, sourceLinks, type NavigationLink } from "./sourceNavigation";
import { c, ellipsis, focusRing, hoverFill, gutter, height, Icon, IconButton, isDark, row, side, Spacer, uiFont, width } from "./kit";

const compact = () => height() < 730;
function Link(props: NavigationLink) {
  const app = useApp();
  const active = () => {
    if (singleWindow && app.settings()) return false;
    if (app.sources.visible()) {
      const page = app.sources.page();
      const sameSource = app.sources.key() === app.plugins.active()?.key;
      const onSourceHome = sameSource && page.tab === "home" && !!page.id &&
        app.plugins.active()?.pages?.some(item => item.id === page.id);
      if (props.id === "nav-sources") return !onSourceHome;
      if (props.id?.startsWith("nav-source-")) return onSourceHome && page.id === props.id.slice("nav-source-".length);
      return false;
    }
    const route = app.browse.route();
    return !!props.target && route.page === props.target.page && route.playlistID === props.target.playlistID;
  };
  return (
    <View testID={props.id ?? "nav-" + props.target?.page} role="button" accessible focusable accessibilityLabel={props.text}
      accessibilityState={{ selected: active() }} onPress={() => props.target ? app.go(props.target) : props.action?.()}
      style={{ ...row, height: compact() ? 32 : 38, gap: 12, paddingHorizontal: 13, borderRadius: 10,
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
    <View style={{ ...row, paddingLeft: 13, paddingRight: 6, marginTop: compact() ? 6 : 14, marginBottom: 3, height: compact() ? 21 : 25 }}>
      <Text style={{ fontSize: 12, fontWeight: 500, color: c().hint }}>{props.text}</Text>
      <Spacer />
      <If when={props.create}>
        <IconButton id="new-playlist" name="add" label="新建歌单" size={16} box={25} onPress={() => void app.playlist()} />
      </If>
    </View>
  );
}

function SourceMenu(props: { extra: NavigationLink[] }) {
  const app = useApp(), plugins = app.plugins;
  const label = () => "浏览 · " + (plugins.active()?.name ?? "未选择");
  return <View role="button" accessible focusable testID="source-menu" accessibilityLabel={label()}
    onPress={() => void app.menu(sourceCommands(app, props.extra))} class={focusRing() + " " + hoverFill()}
    style={{ ...row, marginHorizontal: 15, marginBottom: 7, height: 33, gap: 5,
      paddingHorizontal: 7, borderRadius: 8, cursor: "pointer" }}>
    <Text style={{ ...ellipsis, flex: 1, fontSize: 13, color: c().dim }}>{label()}</Text>
    <Icon name="down" size={14} color={c().hint} />
  </View>;
}

export function Sidebar() {
  const app = useApp();
  const links = computed(() => sourceLinks(app));
  const leftControls = () => linux && titleBar().left > 0;
  const headingTop = () => leftControls() ? titleBar().height + 6 : singleWindow ? 18 : compact() ? 40 : 48;
  // Preserve the fixed library shortcuts at the minimum window height.
  const visible = () => Math.min(3, Math.max(0, Math.floor((height() - (singleWindow ? 662 : 700) - (leftControls() ? headingTop() - 18 : 0)) / 40)));
  return (
    <View testID={singleWindow ? "win-nav" : undefined} style={{ width: side(), flexShrink: 0, backgroundColor: c().side, borderRightWidth: 1, borderRightColor: c().rule }}>
      <View desktop={{ windowDrag: true }} style={{ paddingTop: headingTop(), paddingBottom: compact() ? 12 : 21, paddingHorizontal: 22 }}>
        <View style={{ ...row, gap: 8 }}>
          <AppMark id="sidebar-icon" value={app.prefs().appIcon} />
          <Text style={{ fontSize: 24, fontWeight: 700, letterSpacing: -0.95, color: c().ink }}>Toneply</Text>
        </View>
      </View>
      <Scroll style={{ flex: 1 }} scrollbar={false} contentStyle={{ paddingHorizontal: 12, gap: 2, paddingBottom: 18 }}>
        <Link text="首页" icon="home" target={{ page: "home" }} />
        <Link text="音乐库" icon="albums" target={{ page: "library" }} />
        <If when={app.plugins.list().length}>
          <Link text="来源" icon="layers" id="nav-sources" action={() => app.sources.open()} />
          <Each of={links().slice(0, visible())} key={item => item.id ?? item.target?.page}>{item =>
            <Link id={item().id} text={item().text} icon={item().icon} target={item().target} action={item().action} />
          }</Each>
        </If>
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
      <If when={app.plugins.list().length}><SourceMenu extra={links().slice(visible())} /></If>
      <View style={{ ...row, gap: 9, marginHorizontal: 15, paddingHorizontal: 6, paddingVertical: compact() ? 7 : 13,
        borderTopWidth: 1, borderTopColor: c().rule }}>
        <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: c().tint,
          justifyContent: "center", alignItems: "center" }}>
          <Icon name="album" size={17} color={c().dim} />
        </View>
        <Text style={{ color: c().text, fontWeight: 600, fontSize: 14 }}>叠音</Text>
        <Spacer />
        <IconButton name="prefs" label={withShortcut(singleWindow ? "设置" : "偏好设置", app.prefs().shortcuts, "settings")} selected={singleWindow && app.settings()} id="settings" size={18} onPress={() => app.go({ page: "settings" })} />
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
  const focused = signal(false), composing = signal(false);
  const selected = signal<string>();
  const boxWidth = () => Math.min(392, Math.round(width() * 0.305));
  let anchor: ViewRef | undefined;
  function close() {
    selected.set(undefined);
    if (!local) b.cancelSuggestions();
  }
  function submit(text: string) {
    if (!local && (app.sources.visible() || b.route().page !== "local") && !composing()) {
      app.sources.close();
      b.search(text);
    }
    close();
    app.searchRef?.blur();
  }
  function move(step: number) {
    const values = b.suggestions();
    const index = values.indexOf(selected() ?? "");
    selected.set(values[index < 0 ? step > 0 ? 0 : values.length - 1 : (index + step + values.length) % values.length]);
  }
  if (!local) effect(() => {
    if (!focused() || composing()) return;
    const options = { when: "always", forFocus: true, scope: "window" } as const;
    if (!b.suggestions().length) {
      if (b.suggesting()) return keymap.bind("escape", close, options);
      return;
    }
    return keymap.bind({
      down: () => move(1), up: () => move(-1), escape: close,
      enter: () => submit(b.suggestions().find(value => value === selected()) ?? query()),
    }, options);
  });
  cleanup(() => { close(); app.searchRef = undefined; });
  return (
    <View desktop={{ windowDrag: false }} ref={node => { anchor = node; }} onFocusOut={close}
      style={{ ...row, paddingHorizontal: 12, gap: 8, height: 37, width: boxWidth(),
        minWidth: 0, flexShrink: 1, backgroundColor: c().card, borderRadius: 11, borderWidth: 1, borderColor: "transparent" }}
      class={"focus-within:!bg-[" + c().surface + "] focus-within:!border-[" + c().line + "]"}>
      <Icon name="search" size={17} color={c().dim} />
      <Input testID={local ? "local-filter" : "search"} ref={node => { app.searchRef = node; }}
        accessibilityLabel={local ? "筛选本机音乐" : "搜索" + (b.searchSource() ? app.plugins.name(b.searchSource()) : "音乐") + "或粘贴分享链接"}
        placeholder={local ? "筛选本机音乐、歌手或专辑" : app.online() ? "搜索音乐、歌手或粘贴链接" : "离线模式 · 联网后可搜索"}
        spellCheck={false} autoCorrect={false} maxLength={local ? 160 : 4096}
        value={query()} submitBehavior="submit" onFocus={() => focused.set(true)} onBlur={() => focused.set(false)}
        onCompositionChange={event => {
          composing.set(event.composing);
          if (event.composing) close();
          else if (!local && focused()) b.suggest(query());
        }}
        onChange={({ value }) => {
          query.set(value);
          selected.set(undefined);
          if (!local && !composing()) b.suggest(value);
        }}
        onSubmit={({ text }) => submit(!local ? b.suggestions().find(value => value === selected()) ?? text : text)}
        style={{ ...uiFont, flex: 1, minWidth: 0, height: 34, padding: 0, fontSize: singleWindow ? 14 : 13, color: c().ink,
          caretColor: c().accent, placeholderColor: c().hint, backgroundColor: "transparent" }} />
      <If when={query()} else={
        <If when={(!singleWindow || width() >= 1120) && !!shortcutHint(app.prefs().shortcuts, "search")}><View style={{ borderWidth: 1, borderColor: c().line, borderRadius: 5, paddingVertical: 2, paddingHorizontal: 5 }}>
          <Text style={{ color: c().dim, fontSize: 11, fontWeight: 500 }}>{shortcutHint(app.prefs().shortcuts, "search")}</Text>
        </View></If>
      }>
        <IconButton name="close" label={local ? "清空筛选" : "清空搜索"}
          id={local ? "clear-local-filter" : "clear-search"} size={14} box={22}
          onPress={() => { close(); query.set(""); app.searchRef?.focus(); }} />
      </If>
      <If when={!local && b.suggestions().length}>
        <Overlay anchor={anchor} placement="bottom" align="start" offset={6} margin={10}
          onCancel={close} onPressOutside={close}>
          <View testID="search-suggestions" role="listbox" accessibilityLabel="搜索建议"
            style={{ width: boxWidth(), backgroundColor: c().surface, padding: 5, borderRadius: 12,
              borderWidth: 1, borderColor: c().rule, boxShadow: [{ x: 0, y: 5, blur: 16, color: "#0000001A" }] }}>
            <Each of={b.suggestions()} key={text => text}>{(text, index) =>
              <View testID={"suggestion-" + index()} role="option" accessible focusable accessibilityLabel={text()}
                accessibilityState={{ selected: selected() === text() }} onPress={() => submit(text())}
                class={focusRing() + " " + hoverFill()} style={{ ...row, gap: 9, height: 34, paddingHorizontal: 9,
                  borderRadius: 7, backgroundColor: selected() === text() ? c().glow : "transparent", cursor: "pointer" }}>
                <Icon name="search" size={14} color={selected() === text() ? c().accent : c().hint} />
                <Text style={{ ...uiFont, ...ellipsis, flex: 1, fontSize: 13, color: selected() === text() ? c().accent : c().text }}>{text()}</Text>
                <If when={selected() === text()}><Icon name="arrow" size={14} color={c().accent} /></If>
              </View>
            }</Each>
          </View>
        </Overlay>
      </If>
    </View>
  );
}

export function TopBar() {
  const app = useApp(), b = app.browse;
  // The extra breathing room belongs below the caption, not above its center.
  const inset = () => singleWindow && !app.settings() ? 8 : 0;
  const gtk = linux ? computed(() => gtkToolbar(titleBar(), side(), gutter())) : undefined;
  return (
    <View testID={singleWindow ? "win-title" : undefined} desktop={linux ? { windowDrag: true } : undefined}
      style={{ ...row, height: singleWindow ? mainToolbarHeight + inset() : 72,
      paddingLeft: gtk?.().left ?? gutter(), paddingRight: windows ? titleBar().right + 16 : gtk?.().right ?? gutter(),
      paddingBottom: inset(), gap: 7,
      backgroundColor: singleWindow && app.settings() ? c().side : c().paper }}>
      <View style={{ ...row, marginLeft: -8, marginRight: singleWindow ? 5 : 12 }}>
        <If when={singleWindow}><PaneToggle /></If>
        <IconButton name="left" label={withShortcut("返回", app.prefs().shortcuts, "back", singleWindow)}
          id={singleWindow && app.repository() ? "back-settings" : "back"} size={18}
          disabled={!(app.sources.visible() || (singleWindow && (app.settings() || app.queueOpen()))) && !b.canBack()}
          onPress={() => app.sources.visible() ? app.sources.back() : singleWindow ? app.back() : b.back()} />
        <IconButton name="right" label="前进" id="forward" size={18}
          disabled={app.sources.visible() || (singleWindow && app.settings()) || !b.canForward()} onPress={() => b.forward()} />
      </View>
      <If when={!singleWindow || !app.settings()}>
        <If when={!app.sources.visible() && b.route().page === "local"} else={<If when={app.plugins.searchable()}><SearchBox /></If>}>
          <SearchBox local />
        </If>
      </If>
      <View desktop={{ windowDrag: true }} style={{ flex: 1, minWidth: windows ? 64 : linux ? 48 : 0, alignSelf: "stretch", marginBottom: -inset() }} />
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
        <IconButton name="small" label={withShortcut("迷你播放器", app.prefs().shortcuts, "miniPlayer", singleWindow)} id="mini"
          size={singleWindow ? 15 : 19} color={singleWindow ? c().dim : undefined} weight={singleWindow ? 1.5 : undefined}
          onPress={() => app.openMini()} />
      </View>
    </View>
  );
}
