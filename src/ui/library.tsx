import { batch, cleanup, computed, effect, List, Scroll, signal, Text, untracked, View, type ListRef } from "nsh";
import { largeLibrary, LocalSearch } from "../localSearch";
import { scopeNames } from "../browse";
import { isShare } from "../sourceSearch";
import { collectionKey, type Playlist } from "../library";
import { clock, collectionSource, firstPlay, trackSource, type CollectionRef, type Track } from "../media";
import { useApp } from "../store";
import { onDevice } from "../desktopPlatform";
import { shortcutHint } from "../shortcuts";
import { Cards, CompactSong, Home } from "./home";
import { DiscoverPage } from "./discover";
import { CatalogAction, CollectionLink, Heart, playableRows } from "./controls";
import { Artwork, c, center, Cover, ellipsis, Empty, focusRing, hoverFill, gutter, Heading, Icon, IconButton, nums,
  pageWidth, Pill, row, Spacer, textLine, textSize, textTracking, uiFont } from "./kit";
import type { Glyph } from "./glyphs";

const songHeight = 61;

function CatalogHint(props: { source?: string }) {
  const app = useApp();
  return <If when={app.plugins.catalogOnly(props.source)}>
    <Text style={{ ...ellipsis, color: c().hint, fontSize: textSize(12), lineHeight: textLine(12, 17) }}>
      {"仅浏览公开曲库 · 播放请前往 " + app.plugins.name(props.source)}
    </Text>
  </If>;
}

function SourceFilter(props: { name: string; source?: string }) {
  const b = useApp().browse;
  const chosen = () => b.searchSource() === props.source;
  const stat = computed(() => b.searchStats().find(item => item.key === props.source));
  const text = () => props.name + (stat()?.loading ? " …" : stat() ? "  " + stat()!.count : "");
  return <View testID={props.source ? "search-source-" + props.source : "search-all-sources"} accessible focusable role="tab"
    accessibilityLabel={text()} accessibilityState={{ selected: chosen(), busy: !!stat()?.loading }}
    onPress={() => b.selectSearchSource(props.source)}
    class={focusRing() + (chosen() ? "" : " " + hoverFill())}
    style={{ ...row, height: 27, maxWidth: 155, gap: 4, paddingHorizontal: 9, cursor: "pointer",
      borderRadius: 7, backgroundColor: chosen() ? c().tint : "transparent" }}>
    <Text style={{ ...uiFont, ...ellipsis, flexShrink: 1, fontSize: textSize(12), fontWeight: chosen() ? 600 : 500,
      color: chosen() ? c().ink : c().dim }}>{text()}</Text>
    <If when={stat()?.error}><Icon name="warn" color={c().accent} size={13} /></If>
  </View>;
}

function SourceFilters() {
  const app = useApp(), b = app.browse;
  const many = () => b.searchSources().length > 3;
  const selected = computed(() => b.searchSources().find(item => item.key === b.searchSource()));
  function show() {
    void app.menu(b.searchSources().map(item => {
      const stat = b.searchStats().find(row => row.key === item.key);
      const status = stat?.loading ? "加载中" : stat?.error ? "加载失败" : stat?.count;
      return { label: item.name + (status === undefined ? "" : " · " + status),
        checked: b.searchSource() === item.key, onSelect: () => b.selectSearchSource(item.key) };
    }));
  }
  return <View role="tablist" accessibilityLabel="搜索来源" style={{ ...row, flexWrap: "wrap", gap: 4 }}>
    <SourceFilter name="全部来源" />
    <If when={many()} else={
      <Each of={b.searchSources()} key={item => item.key}>{item =>
        <SourceFilter name={item().name} source={item().key} />
      }</Each>
    }>
      <View role="button" accessible focusable testID="search-source-menu" accessibilityLabel="选择搜索来源"
        class={focusRing() + " " + hoverFill()} onPress={show}
        style={{ ...row, gap: 5, height: 27, maxWidth: 230, paddingHorizontal: 9, cursor: "pointer", borderRadius: 7 }}>
        <Text style={{ ...ellipsis, flexShrink: 1, fontSize: textSize(12), color: c().text }}>
          {selected()?.name ?? b.searchSources().length + " 个来源"}
        </Text>
        <Icon name="down" color={c().hint} size={13} />
      </View>
    </If>
  </View>;
}

function SearchHeader() {
  const app = useApp(), b = app.browse;
  const link = () => isShare(b.route().query ?? "");
  const single = computed(() => {
    const track = b.data().tracks[0];
    if (link()) return track && trackSource(track);
    return b.searchStats().length === 1 ? b.searchStats()[0].key : undefined;
  });
  const failures = computed(() => b.searchStats().length > 1 ? b.searchStats().filter(row => row.error) : []);
  return (
    <View style={{ gap: 9, marginBottom: 6 }}>
      <Heading large text={link() ? single() ? "来自" + app.plugins.name(single()) : "分享链接" : "“" + b.route().query + "” 的搜索结果"} />
      <If when={single()}>{key => <CatalogHint source={key()} />}</If>
      <If when={!link()}>
        <If when={b.searchTabs().length > 1}>
          <View style={{ ...row, gap: 7 }}>
            <Each of={b.searchTabs()}>{tab =>
              <Pill id={"tab-" + tab()} text={scopeNames[tab()]} height={30}
                selected={b.route().tab === tab()} onPress={() => b.search(b.route().query!, tab())} />
            }</Each>
          </View>
        </If>
        <If when={b.searchSources().length > 1 || b.searchSource()}><SourceFilters /></If>
        <Each of={failures()} key={item => item.key}>{failure =>
          <View style={{ ...row, gap: 7 }}>
            <Icon name="warn" size={14} color={c().accent} />
            <Text role="status" style={{ ...uiFont, ...ellipsis, flexShrink: 1, fontSize: textSize(12), color: c().dim }}>
              {failure().name + " · " + failure().error}
            </Text>
            <Pill text="重试" id={"retry-source-" + failure().key} height={26} font={12}
              onPress={() => void b.retrySource(failure().key)} />
          </View>
        }</Each>
      </If>
    </View>
  );
}

function MoreResults() {
  const b = useApp().browse;
  const sources = computed(() => b.searchStats().filter(item => item.hasMore && !item.error && !item.loading));
  const multiple = () => b.searchStats().length > 1;
  return <View style={{ ...row, justifyContent: "center", flexWrap: "wrap", gap: 7 }}>
    <If when={!multiple() || sources().length > 1}>
      <Pill text="加载更多" id="more-results" height={32} onPress={() => void b.results(true)} />
    </If>
    <If when={multiple()}>
      <Each of={sources()} key={item => item.key}>{item =>
        <View role="button" accessible focusable testID={"more-source-" + item().key}
          accessibilityLabel={"加载更多" + item().name} class={focusRing() + " " + hoverFill()}
          onPress={() => void b.moreFrom(item().key)}
          style={{ ...row, cursor: "pointer", height: 32, borderRadius: 8, gap: 4, paddingHorizontal: 9, maxWidth: 180 }}>
          <Text style={{ ...uiFont, ...ellipsis, flexShrink: 1, fontSize: textSize(13), color: c().text }}>{item().name}</Text>
          <Icon name="down" size={14} color={c().dim} />
        </View>
      }</Each>
    </If>
  </View>;
}

function EmptyLibrary(props: { list?: Playlist }) {
  const app = useApp(), page = app.browse.route().page;
  if (page === "history") {
    return <Empty icon="history" title="还没有播放记录" text="开始播放后，最近听过的歌曲会出现在这里。"
      actionID="empty-import" action="打开本机音乐" onPress={() => void app.importFiles()} />;
  }
  const likes = page === "likes";
  if (!likes && !props.list) {
    return <Empty icon="playlist" title="这张歌单已删除" actionID="empty-library"
      action="返回音乐库" onPress={() => app.go({ page: "library" })} />;
  }
  const saveDemo = () => {
    if (likes) app.like(firstPlay);
    else if (props.list) app.addTo(props.list, firstPlay);
  };
  return <Empty icon={likes ? "heart" : "playlist"} title={likes ? "还没有喜欢的音乐" : "这张歌单还是空的"}
    text={app.online()
      ? likes ? "点歌曲旁的爱心，就能在这里找到它。" : "在歌曲的「…」菜单中选择「添加到歌单」。"
      : likes ? "本机导入的歌曲仅本次有效，暂时不能收藏。" : "本机导入的歌曲仅本次有效，暂时不能加入歌单。"}
    actionID="empty-collection"
    action={app.online() ? "搜索音乐" : (likes ? "喜欢" : "加入") + "《" + firstPlay.title + "》"}
    onPress={() => app.online() ? app.focusSearch() : saveDemo()} />;
}

function ResultStatus(props: { hasRows: boolean; local?: boolean; list?: Playlist }) {
  const app = useApp(), b = app.browse;
  const name = () => {
    const list = b.route().list;
    if (list) return app.plugins.name(collectionSource(list));
    const stats = b.searchStats();
    return stats.length > 1 ? "各个来源" : stats[0]?.name ?? app.plugins.name(b.searchSource());
  };
  const external = () => {
    const list = b.route().list;
    return list && app.online() && !app.plugins.catalogOnly(collectionSource(list))
      && app.plugins.openable(list.kind, list.id, collectionSource(list)) ? list : undefined;
  };
  return (
    <View style={{ ...center, paddingBottom: 30 }}>
      <If when={!props.local && b.loading()} else={
        <If when={!props.local && b.error()} else={
          <If when={!props.hasRows && (props.local || !b.data().more)} else={
            <If when={!props.local && b.data().more}><MoreResults /></If>
          }>
            <If when={props.local} else={
              <Empty icon="search" title="没有找到相关内容" text="试试其他关键词，或稍后再来看看。"
                action="搜索音乐" onPress={() => app.focusSearch()} />
            }>
              <EmptyLibrary list={props.list} />
            </If>
          </If>
        }>
          <Empty icon={app.online() ? "warn" : "cloud"} title={app.online() ? "暂时无法显示" : name() + "已关闭"} text={b.error()}
            action={app.online() ? "重试" : "开启" + name()} actionID="resume-results" onPress={() => {
              if (!app.online()) app.change({ online: true });
              else if (b.searchStats().some(item => item.error)) void b.retrySource();
              else if (b.data().more) void b.results(true);
              else b.load(true);
            }} />
          <If when={!app.online()}><Pill id="source-settings" text="前往设置" icon="prefs"
            onPress={() => app.go({ page: "settings" })} /></If>
          <If when={external()}>{list =>
            <Pill text={"在" + name() + "打开"} icon="arrow"
              onPress={() => app.openCollection(list())} />
          }</If>
        </If>
      }>
        <View style={{ ...row, height: props.hasRows ? 45 : 145, gap: 8 }}>
          <Icon name="cloud" color={c().dim} size={18} />
          <Text role="status" style={{ fontSize: 13, color: c().dim }}>{"正在读取" + name() + "…"}</Text>
        </View>
        <If when={b.searchStats().some(item => !item.loading && item.hasMore && !item.error)}><MoreResults /></If>
      </If>
    </View>
  );
}

function GridResults() {
  const app = useApp(), b = app.browse;
  const view = b.view(), page = view.route.page;
  const saved = page === "saved";
  const lists = computed(() => saved ? app.collections() : b.data().lists);
  const allCharts = page === "charts";
  return (
    <Scroll testID="grid" style={{ flex: 1 }} contentStyle={{ paddingHorizontal: gutter(), paddingTop: 6, paddingBottom: 30 }}
      contentOffset={{ y: view.y }} onScroll={event => { view.y = event.offset.y; }}>
      <If when={page === "search"} else={
        <View style={{ gap: 16, marginBottom: 23 }}>
          <Heading large text={saved ? "我的收藏" : allCharts ? "官方榜单" : "精选歌单"} />
          <CatalogHint />
          <If when={page === "featured" && app.plugins.categories().length}>
            <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>
              <Each of={app.plugins.categories()}>{name =>
                <Pill text={name()} selected={view.route.category === name()} height={29} font={13}
                  onPress={() => app.go({ page: "featured", category: name() })} />
              }</Each>
            </View>
          </If>
        </View>
      }><SearchHeader /></If>
      <If when={lists().length}><Cards lists={lists()} wrap /></If>
      <View style={{ height: 22 }} />
      <If when={saved} else={<ResultStatus hasRows={!!lists().length} />}>
        <If when={!lists().length}>
          <Empty icon="playlist" title="还没有收藏" text="打开歌单、专辑或歌手，在详情页点收藏。"
            action={app.plugins.active()?.catalog?.recommendations ? "浏览精选歌单" : "浏览来源"}
            onPress={() => app.plugins.active()?.catalog?.recommendations
              ? app.go({ page: "featured", category: app.plugins.categories()[0] ?? "全部" })
              : app.sources.open()} />
        </If>
      </If>
    </Scroll>
  );
}

function ShortCut(props: { name: string; count: number; icon: Glyph; tint: string; wash: string; onPress: () => void; id: string }) {
  return (
    <View style={{ flex: 1, minWidth: 0, backgroundColor: c().card, borderRadius: 13, padding: 17, gap: 13, cursor: "pointer" }}
      class={focusRing() + " " + hoverFill(c().tint)}
      onPress={() => props.onPress()} accessible role="button" focusable accessibilityLabel={props.name + " " + props.count} testID={props.id}>
      <View style={{ ...center, borderRadius: 12, width: 43, height: 43, backgroundColor: props.wash }}>
        <Icon name={props.icon} size={22} color={props.tint} solid={props.icon === "heart"} />
      </View>
      <View style={{ ...row, gap: 6 }}>
        <Text style={{ ...ellipsis, fontSize: 14, fontWeight: 600, color: c().ink, flexShrink: 1 }}>{props.name}</Text>
        <Spacer />
        <Text style={{ ...nums, color: c().dim, fontSize: 12 }}>{props.count}</Text>
      </View>
    </View>
  );
}

function Library() {
  const app = useApp(), b = app.browse, l = app.library;
  const view = b.view();
  return (
    <Scroll testID="library" style={{ flex: 1 }} contentStyle={{ paddingHorizontal: gutter(), paddingTop: 6, paddingBottom: 35, gap: 20 }}
      contentOffset={{ y: view.y }} onScroll={e => { view.y = e.offset.y; }}>
      <View style={{ ...row }}>
        <Heading large text="音乐库" />
        <Spacer />
        <Pill text="打开本机音乐" id="open-files" icon="folder" onPress={() => void app.importFiles()} />
      </View>
      <View style={{ ...row, gap: 13 }}>
        <ShortCut id="library-likes" name="我喜欢的音乐" icon="heart" count={l().likes.length} wash="#EC654820" tint="#E6573C"
          onPress={() => app.go({ page: "likes" })} />
        <ShortCut id="library-history" name="最近播放" icon="history" count={l().history.length} wash="#659F9424" tint="#489989"
          onPress={() => app.go({ page: "history" })} />
        <If when={app.plugins.installed()}>
          <ShortCut id="library-saved" name="我的收藏" icon="playlist" count={app.collections().length} wash="#8285CA24" tint="#7B7FC9"
            onPress={() => app.go({ page: "saved" })} />
        </If>
        <ShortCut id="library-local" name="本机音乐" icon="computer" count={app.local().length} wash="#D2A24C28" tint="#BF903F"
          onPress={() => app.go({ page: "local" })} />
      </View>
      <View style={{ ...row, marginTop: 8 }}>
        <Heading text="创建的歌单" /><Spacer />
        <IconButton name="add" label="新建歌单" onPress={() => void app.playlist()} />
      </View>
      <If when={l().playlists.length} else={
        <View role="button" testID="first-playlist" accessible focusable accessibilityLabel="创建第一张歌单"
          onPress={() => void app.playlist()} class={focusRing() + " " + hoverFill(c().card)}
          style={{ ...row, gap: 11, padding: 18, borderRadius: 11, borderStyle: "dashed", borderWidth: 1, borderColor: c().line, cursor: "pointer" }}>
          <Icon name="add" color={c().dim} size={18} />
          <Text style={{ fontSize: 14, color: c().dim }}>创建第一张歌单</Text>
        </View>
      }>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
          <Each of={l().playlists} key={item => item.id}>{item =>
            <View style={{ ...row, gap: 12, padding: 10, width: Math.floor((pageWidth() - 12) / 2), cursor: "pointer",
              borderRadius: 10 }} class={focusRing() + " " + hoverFill()} role="button"
              testID={"library-list-" + item().id} accessible focusable
              accessibilityLabel={item().name + "，" + item().tracks.length + " 首"}
              onPress={() => app.go({ page: "playlist", playlistID: item().id })}>
              <Cover size={54} track={item().tracks[0]} radius={9} />
              <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                <Text style={{ ...ellipsis, fontSize: 15, fontWeight: 600, color: c().ink }}>{item().name}</Text>
                <Text style={{ fontSize: 12, color: c().dim }}>{item().tracks.length + " 首"}</Text>
              </View>
              <Icon name="right" size={16} color={c().dim} />
            </View>
          }</Each>
        </View>
      </If>
      <If when={app.plugins.searchable() && app.plugins.enabled().some(item => item.catalog?.resolveShare)}>
        <View style={{ gap: 13, marginTop: 8 }}>
          <Heading text="从音乐来源添加" />
          <View style={{ ...row, gap: 20, padding: 18, borderRadius: 13, backgroundColor: c().card }}>
            <View style={{ flex: 1, gap: 7 }}>
              <Text style={{ fontSize: 15, color: c().ink, fontWeight: 600 }}>打开分享链接</Text>
              <Text style={{ color: c().dim, fontSize: 13, lineHeight: 20 }}>
                {"将已启用来源的单曲、歌单、专辑或歌手分享链接粘贴到搜索框，按回车打开。收藏只保存在" + onDevice + "。"}
              </Text>
            </View>
            <Pill text="前往搜索" icon="search" bg={c().surface} onPress={() => app.focusSearch()} />
          </View>
        </View>
      </If>
      <Heading text="原创试听" />
      <CompactSong track={firstPlay} onPress={() => app.demo()} />
    </Scroll>
  );
}

function TableRow(props: { track: Track; index: number; play: () => void; menu: () => void; focused: boolean; onFocus: () => void }) {
  const app = useApp(), p = app.player;
  const hover = signal(false);
  const current = computed(() => props.track.id === p.track()?.id);
  const catalog = computed(() => app.plugins.browseOnly(props.track));
  const source = computed(() => trackSource(props.track) ? app.plugins.label(props.track) : "");
  const time = () => props.track.duration || (current() ? p.duration() : 0);
  return (
    <View onContextMenu={() => props.menu()} onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={{ ...row, height: songHeight, borderRadius: 9, gap: 11, paddingHorizontal: 7,
        backgroundColor: props.focused ? c().glow : hover() ? c().hover : "transparent" }}>
      <View style={{ ...row, gap: 11, flex: 1.25, minWidth: 0, cursor: catalog() ? "default" : "pointer", borderRadius: 7 }}
        testID={"song-" + props.index} accessible role={catalog() ? "text" : "button"} focusable={!catalog()}
        class={catalog() ? "" : focusRing()} onFocus={() => props.onFocus()}
        accessibilityLabel={(catalog() ? "仅浏览 " : "播放 ") + props.track.title + " · " + props.track.artist + (source() ? " · " + source() : "")}
        onPress={() => { if (!catalog()) props.play(); }}>
        <View style={{ ...center, width: 31, height: 34 }}>
          <If when={!catalog() && (hover() || current())} else={
            <Text style={{ ...nums, fontSize: textSize(13), color: c().hint }}>{String(props.index + 1).padStart(2, "0")}</Text>
          }>
            <Icon name={current() && p.playing() && !hover() ? "volume" : "play"} size={15} color={current() ? c().accent : c().dim} />
          </If>
        </View>
        <Cover track={props.track} size={43} radius={7} />
        <View style={{ gap: 4, flex: 1, minWidth: 0 }}>
          <Text style={{ ...uiFont, ...ellipsis, fontSize: 14, color: current() ? c().accent : c().ink, fontWeight: 500 }}>{props.track.title}</Text>
          <View style={{ ...row, gap: 5 }}>
            <If when={source()}>
              <Text style={{ ...ellipsis, maxWidth: "44%", fontSize: textSize(12), color: c().dim }}>{source()}</Text>
              <Text style={{ fontSize: textSize(12), color: c().hint }}>·</Text>
            </If>
            <Text style={{ ...ellipsis, flex: 1, fontSize: textSize(12), color: c().dim }}>{props.track.artist}</Text>
          </View>
        </View>
      </View>
      <View style={{ ...row, flex: 0.87, minWidth: 0, gap: 7 }}>
        <Text style={{ ...ellipsis, flex: 1, fontSize: textSize(13), color: c().dim }}>{props.track.album || "—"}</Text>
        <If when={catalog()}>
          <CatalogAction track={props.track} id={"track-" + props.index} />
        </If>
      </View>
      <View style={{ width: 28 }}><Heart compact track={props.track} id={"like-" + props.index} /></View>
      <Text style={{ ...nums, fontSize: textSize(12), minWidth: 57, textAlign: "right", color: c().dim }}>{time() ? clock(time()) : "—"}</Text>
      <IconButton name="more" label="更多操作" size={17} id={"row-more-" + props.index} onPress={() => props.menu()} />
    </View>
  );
}

function Detail(props: { list?: CollectionRef; created?: Playlist; tracks: Track[]; playable: Track[];
  name: string; detail: string; sort: () => void }) {
  const app = useApp(), b = app.browse;
  const local = () => b.route().page === "local";
  const saved = () => !!props.list && app.saved().has(collectionKey(props.list));
  const search = () => b.route().page === "search";
  const source = () => props.list ? collectionSource(props.list) : undefined;
  const all = () => props.playable.length === props.tracks.length;
  return (
    <View style={{ marginBottom: 6, gap: 11 }}>
      <If when={search()}><SearchHeader /></If>
      <View style={{ ...row, gap: 22 }}>
        <If when={!search()}>
          <If when={props.list || props.created} else={
            <View style={{ ...center, width: 105, height: 105, borderRadius: 15, backgroundColor: c().glow }}>
              <Icon name={local() ? "computer" : b.route().page === "likes" ? "heart" : "history"}
                solid={b.route().page === "likes"} color={c().accent} size={44} />
            </View>
          }>
            <Artwork src={props.list?.artwork ?? props.tracks[0]?.artwork} fallback="playlist"
              source={props.list?.artwork ? source() : props.tracks[0] && trackSource(props.tracks[0])}
              demo={!props.list?.artwork && props.tracks[0]?.id === firstPlay.id}
              size={133} radius={props.list?.kind === "artist" ? 67 : 13} />
          </If>
        </If>
        <View style={{ flex: 1, minWidth: 0, gap: search() ? 0 : 8 }}>
          <If when={!search()}>
            <Text role="header" style={{ ...uiFont, fontSize: 24, fontWeight: 700, color: c().ink, letterSpacing: textTracking(-0.4),
              numberOfLines: 2, textOverflow: "ellipsis" }}>{props.name}</Text>
            <Text style={{ ...ellipsis, fontSize: textSize(13), color: c().dim }}>{props.detail}</Text>
            <If when={props.list}><CatalogHint source={source()} /></If>
          </If>
          <View style={{ ...row, gap: 10, marginTop: 5 }}>
            <If when={props.playable.length}>
              <Pill id="play-all" primary text={all() ? "播放全部" : "播放 " + props.playable.length + " 首"} icon="play"
                onPress={() => app.player.start(props.playable)} />
              <IconButton id="enqueue-all" name="add" label={all() ? "全部加入队列" : "加入 " + props.playable.length + " 首可播歌曲"}
                background={c().card} box={35}
                onPress={() => { app.player.enqueue(props.playable); app.notify("已加入 " + props.playable.length + " 首歌"); }} />
            </If>
            <If when={app.plugins.catalogOnly(source()) ? props.list : undefined}>{list =>
              <CollectionLink id="open-collection" list={list()} named />
            }</If>
            <If when={props.list}>
              <If when={props.list?.title}>
                <Pill id="save-collection" icon={saved() ? "check" : "playlist"} selected={saved()}
                  text={saved() ? "已收藏" : "收藏"} onPress={() => app.saveList(props.list!)} />
              </If>
              <If when={props.list && !app.plugins.catalogOnly(source()) && app.plugins.openable(props.list.kind, props.list.id, source())}>
                <IconButton name="external" label={"在" + app.plugins.name(source()) + "打开"}
                  onPress={() => app.openCollection(props.list!)} />
              </If>
            </If>
            <If when={local()}>
              <Pill text="选择文件" id="add-files" icon="folder" onPress={() => void app.importFiles()} />
              <If when={app.local().length}>
                <IconButton name="delete" label="清空本次导入" onPress={() => void app.clearLocal()} />
              </If>
            </If>
            <If when={props.created}>
              <Pill id="rename" text="重命名" onPress={() => void app.playlist(props.created!)} />
              <IconButton id="delete-list" name="delete" label="删除歌单" onPress={() => void app.deleteList(props.created!)} />
            </If>
            <If when={b.route().page === "history" && props.tracks.length}>
              <Pill text="清空记录" id="clear-history" onPress={() => void app.clearRecent()} />
            </If>
            <Spacer />
            <If when={search() && props.tracks.length}>
              <Text style={{ ...nums, fontSize: textSize(12), color: c().dim }}>{props.tracks.length + " 首"}</Text>
            </If>
            <If when={props.tracks.length > 1}>
              <IconButton name="sort" label="排序" id="sort" size={18} onPress={() => props.sort()} />
            </If>
          </View>
        </View>
      </View>
      <If when={local()}>
        <Text style={{ color: c().dim, fontSize: textSize(13), lineHeight: textLine(13, 20) }}>
          拖入音频、同名封面和 UTF-8 歌词，译文请用「歌名.zh.lrc」。单首最多 1 GiB，退出后清空本次导入。
        </Text>
      </If>
      <If when={props.tracks.length}>
        <View style={{ ...row, marginTop: 6, paddingHorizontal: 7, gap: 11, height: 36, borderBottomWidth: 1, borderBottomColor: c().rule }}>
          <View style={{ ...row, gap: 11, flex: 1.25 }}>
            <Text style={{ fontSize: textSize(12), color: c().hint, width: 31, textAlign: "center" }}>#</Text>
            <Text style={{ fontSize: textSize(12), color: c().dim }}>歌曲</Text>
          </View>
          <Text style={{ flex: 0.87, fontSize: textSize(12), color: c().dim }}>专辑</Text>
          <View style={{ width: 28 }} />
          <Text style={{ fontSize: textSize(12), minWidth: 57, textAlign: "right", color: c().dim }}>时长</Text>
          <View style={{ width: 32 }} />
        </View>
      </If>
    </View>
  );
}

function TrackTable() {
  const app = useApp(), b = app.browse;
  const view = b.view(), route = view.route;
  const local = route.page === "local" ? new LocalSearch() : undefined;
  const filter = signal(local ? app.localFilter().trim() : "");
  const results = signal<Track[]>(local ? app.local() : []);
  const filtering = signal(false);
  const sorted = signal(0), selected = signal(-1);
  let ref: ListRef | undefined;
  if (local) {
    let published: Track[] | undefined;
    const run = (tracks: Track[], query: string) => {
      const changed = query !== filter();
      filtering.set(false);
      if (!changed && tracks === published) {
        // Esc can clear an unfinished query before it has published a row.
        if (!query) local.reset();
        return;
      }
      // Updating the source (including newly read tags), editing the query,
      // or leaving the page cancels the in-flight scan. Keep the previous
      // complete rows for the table, its sort order and playback until then.
      let timer: number | undefined, notice: number | undefined;
      const next = local.start(tracks, query);
      const step = () => {
        const rows = next();
        if (rows === null) return;
        if (!rows) { timer = setTimeout(step, 0); return; }
        clearTimeout(notice);
        published = tracks;
        batch(() => {
          if (changed) { view.y = 0; selected.set(-1); }
          filter.set(query);
          results.set(rows);
          filtering.set(false);
        });
        if (changed) ref?.scrollToOffset({ offset: 0, animated: false });
      };
      if (query && tracks.length > largeLibrary) {
        notice = setTimeout(() => filtering.set(true), 120);
        timer = setTimeout(step, 0);
      } else step();
      return () => { clearTimeout(timer); clearTimeout(notice); };
    };
    effect(() => {
      const tracks = app.local(), query = app.localFilter().trim();
      return untracked(() => run(tracks, query));
    });
  }
  const created = computed(() => app.library().playlists.find(item => item.id === route.playlistID));
  const source = computed(() => {
    switch (route.page) {
      case "likes": return app.library().likes;
      case "history": return app.library().history;
      case "playlist": return created()?.tracks ?? [];
      case "local": return results();
      default: return b.data().tracks;
    }
  });
  const order = computed(() => {
    const kind = sorted();
    if (!kind) return;
    const tracks = source();
    return tracks.map((_, i) => i).sort((left, right) => {
      const a = tracks[left], b = tracks[right];
      return kind === 3 ? a.duration - b.duration :
        (kind === 1 ? a.title.localeCompare(b.title) : a.artist.localeCompare(b.artist));
    });
  });
  const rows = computed(() => {
    const tracks = source();
    return order()?.map(i => tracks[i]) ?? tracks;
  });
  // The session library contains only playable local tracks. Avoid a
  // second full traversal through the provider registry on every keystroke.
  const queue = local ? { tracks: rows, start: (index: number) => app.player.start(rows(), index) } : playableRows(rows);
  const menu = (track: Track, i: number) => {
    const list = created();
    app.songMenu(track, list && { listID: list.id, index: order()?.[i] ?? i });
  };
  const name = computed(() => route.list ? route.list.title || app.plugins.name(collectionSource(route.list)) + scopeNames[route.list.kind] :
    created()?.name ?? (route.page === "likes" ? "我喜欢的音乐" :
    route.page === "history" ? "最近播放" : route.page === "local" ? "本机音乐" : "歌单"));
  const info = computed(() => {
    const n = rows().length;
    if (filtering()) return "正在筛选…";
    if (local && filter() && app.local().length) return "仅本次会话   ·   匹配 " + n + " / " + app.local().length + " 首";
    const total = route.list?.count;
    const count = total && total > n && route.list?.kind !== "artist" ? "可见 " + n + " / " + total + " 首" : n + " 首";
    if (route.list) return [app.plugins.name(collectionSource(route.list)), route.list.subtitle, count].filter(Boolean).join("   ·   ");
    return (route.page === "local" ? "仅本次会话" : "保存在本机") + "   ·   " + count;
  });
  const sort = () => void app.menu(["默认顺序", "按歌名", "按歌手", "按时长"].map((label, i) => ({
    label, checked: i === sorted(), onSelect: () => { sorted.set(i); selected.set(-1); },
  })));
  let alive = true;
  cleanup(() => { alive = false; });
  if (view.y) queueMicrotask(() => { if (alive && rows().length) ref?.scrollToOffset({ offset: view.y, animated: false }); });
  return (
    <List testID="songs" each={rows()} keyExtractor={(item, i) => item.id + "/" + i} estimatedItemSize={songHeight}
      style={{ flex: 1 }} ref={node => { ref = node; }}
      contentStyle={{ paddingHorizontal: gutter(), paddingTop: 6 }} onScroll={({ offset }) => { view.y = offset.y; }}
      header={<Detail list={route.list} created={created()} name={name()} detail={info()} tracks={rows()}
        playable={queue.tracks()} sort={sort} />}
      footer={<If when={!rows().length && route.page === "local"} else={
        <ResultStatus hasRows={!!rows().length} local={route.page !== "collection" && route.page !== "search"}
          list={created()} />
      }>
        <If when={app.local().length && filter()} else={
          <Empty title="拖入音乐，开始播放" icon="folder" text={(() => {
            const key = shortcutHint(app.prefs().shortcuts, "openLocal");
            return key ? "也可以用 " + key + " 选择一个或多个文件。" : "也可以点击下方按钮选择一个或多个文件。";
          })()}
            action="打开文件" onPress={() => void app.importFiles()} />
        }>
          <Empty title="没有匹配的音乐" icon="search" text="试试其他歌名、歌手或专辑。" action="清空筛选"
            actionID="reset-local-filter" onPress={() => { app.localFilter.set(""); app.searchRef?.focus(); }} />
        </If>
      </If>}>
      {(track, i) =>
        <TableRow track={track()} index={i()} focused={i() === selected()} onFocus={() => selected.set(i())}
          play={() => queue.start(i())} menu={() => menu(track(), i())} />}
    </List>
  );
}

function RoutePage() {
  const app = useApp();
  const route = app.browse.route();
  if (route.page === "home") return <Home />;
  if (route.page === "library") return <Library />;
  if (route.page === "discover") return <If when={app.plugins.installed()} else={<Home />}><DiscoverPage /></If>;
  if (!["charts", "featured", "saved", "collection", "search"].includes(route.page)) return <TrackTable />;
  const grid = ["charts", "featured", "saved"].includes(route.page) ||
    (route.page === "search" && route.tab && route.tab !== "song");
  return <If when={app.plugins.installed()} else={<Home />}>
    <If when={grid} else={<TrackTable />}><GridResults /></If>
  </If>;
}

export function Content() {
  const app = useApp();
  // A history entry owns its scroll position. Release virtual rows on navigation.
  return <Each of={[app.browse.view()]}>{() => <RoutePage />}</Each>;
}
