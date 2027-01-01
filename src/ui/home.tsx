import { Canvas, computed, Scroll, signal, Text, View, type ScrollRef } from "nsh";
import { collectionKey } from "../library";
import { singleWindow } from "../desktopPlatform";
import { clamp, clock, firstPlay, isCloudTrack, type CollectionRef, type Track } from "../media";
import { useApp } from "../store";
import { CatalogAction, CollectionLink, playableRows } from "./controls";
import type { Glyph } from "./glyphs";
import { LocalActions } from "./localActions";
import { Artwork, c, center, Cover, ellipsis, focusRing, hoverFill, gutter, Heading, Icon, IconButton,
  height, isDark, nums, pageWidth, Pill, row, Spacer, spread, Vinyl } from "./kit";

export const columns = () => pageWidth() < 780 ? 4 : pageWidth() < 935 ? 5 : pageWidth() < 1280 ? 6 : 7;
const spacing = () => pageWidth() > 950 ? 20 : 16;
export const cardSize = () => Math.floor((pageWidth() - (columns() - 1) * spacing()) / columns());
const openingHeight = () => Math.floor(clamp(pageWidth() * 0.245, 211, 300));
const compactHome = () => pageWidth() < 780 || height() < 750;
const shortHome = () => singleWindow && height() < 620;
const localHeight = () => Math.round(clamp(Math.min(pageWidth() * 0.28, height() - 400), shortHome() ? 190 : 220, 276));
const mainCardWidth = () => Math.round(pageWidth() * (pageWidth() < 780 ? 0.61 : 0.625));

function Record(props: { src?: string; demo: boolean; height: number }) {
  const size = () => Math.round(Math.min(mainCardWidth() * 0.295, props.height * 0.77));
  return (
    <View style={{ position: "absolute", top: (props.height - size()) * 0.48, right: mainCardWidth() * 0.047,
      width: size() * 1.41, height: size(), transform: "rotate(-7deg)", pointerEvents: "none" }}>
      <View style={{ position: "absolute", right: 0, top: size() * 0.016, borderRadius: size(),
        boxShadow: "0 11px 15px -8px #14292660" }}>
        <Vinyl size={size() * 0.968} />
      </View>
      <View style={{ position: "absolute", left: 0, top: 0, borderRadius: 4,
        boxShadow: "0 17px 24px -9px #19372F66, 0 3px 8px #26383023" }}>
        <Artwork size={size()} radius={4} src={props.src} demo={props.demo} />
        <View style={{ ...spread, borderLeftColor: "#FFFFFF79", borderLeftWidth: 2, borderRadius: 3,
          backgroundImage: "linear-gradient(65deg, #FFFFFF00 30%, #FFFFFF0F 80%, #FFFFFF22)" }} />
      </View>
    </View>
  );
}

function Hero(props: { height: number }) {
  const app = useApp(), b = app.browse;
  const index = signal(app.library().history.some(isCloudTrack) ? 1 : 0);
  const list = computed(() => app.online() && index() > 0 ? b.picks()[index() - 1] : undefined);
  const slot = () => list() ? index() : 0;
  const ink = () => isDark() ? "#F1F6F4" : ["#173938", "#602E25", "#22375E"][slot()];
  const bg = () => (isDark() ? [
    "linear-gradient(115deg, #253D39 0%, #2C4845 49%, #476761 100%)",
    "linear-gradient(115deg, #4A2825, #815346)", "linear-gradient(115deg, #242D54, #48527A)",
  ] : [
    "linear-gradient(113deg, #DAEAE5 0%, #E5EEEA 42%, #B3CFC9 100%)",
    "linear-gradient(112deg, #F4DBC5 2%, #EFC5AA 65%, #D6977E)",
    "linear-gradient(112deg, #E5E8FE, #C3CCE7 70%, #8E9CCE)",
  ])[slot()];
  const compact = () => mainCardWidth() < 510;
  const play = () => {
    const selected = list();
    if (!selected) app.demo();
    else if (!app.plugins.catalogOnly()) void app.playCollection(selected);
  };
  return (
    <View testID="hero" style={{ width: mainCardWidth(), height: props.height, borderRadius: 18, overflow: "hidden",
      backgroundColor: isDark() ? "#28443F" : "#D7E7E2", backgroundImage: bg() }}>
      <Canvas style={{ ...spread, pointerEvents: "none" }} draw={(ctx, size) => {
        ctx.lineWidth = 0.9;
        for (let i = 1; i <= 36; i++) {
          ctx.beginPath();
          ctx.ellipse(size.width * 1.07, size.height * 1.29, size.width * i / 43, size.height * i / 22, -0.33, 0, Math.PI * 2);
          ctx.strokeStyle = i < 27 ? "#FFFFFF36" : "#FFFFFF18";
          ctx.stroke();
        }
      }} />
      <View role="button" accessibilityLabel={list()?.title ?? firstPlay.title} testID="hero-art" accessible focusable class={focusRing()}
        onPress={() => list() ? b.open(list()!) : app.demo()} style={{ ...spread, cursor: "pointer" }}>
        <Record src={list()?.artwork} demo={!list()} height={props.height} />
      </View>
      <View style={{ flex: 1, justifyContent: "center", alignItems: "flex-start", paddingLeft: mainCardWidth() * 0.058,
        width: mainCardWidth() * 0.54, gap: compact() ? 8 : 12, pointerEvents: "box-none" }}>
        <View style={{ ...row, gap: 9, pointerEvents: "none" }}>
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: "#E24F31" }} />
          <Text style={{ fontSize: compact() ? 11 : 12, fontWeight: 700, letterSpacing: 1.3,
            color: ink(), opacity: 0.8 }}>{list() ? app.plugins.name() + "  /  编辑精选" : "TONEPLY   /   原创试听"}</Text>
        </View>
        <Text style={{ fontSize: list() ? (compact() ? 22 : 26) : clamp(Math.round(mainCardWidth() * 0.066 / 4) * 4, mainCardWidth() < 430 ? 28 : 32, 48),
          fontWeight: 700, color: ink(), letterSpacing: -0.9, numberOfLines: list() ? 2 : 1, textOverflow: "ellipsis",
          pointerEvents: "none" }}>{list()?.title ?? firstPlay.title}</Text>
        <Text style={{ ...ellipsis, fontSize: compact() ? 12 : 14, color: ink(), opacity: 0.78,
          pointerEvents: "none" }}>{list()?.subtitle ?? "纯音乐  ·  双语配文  ·  01:06"}</Text>
        <View style={{ ...row, gap: 10, marginTop: compact() ? 9 : 13 }}>
          <If when={app.plugins.catalogOnly() ? list() : undefined} else={
            <Pill id="hero-play" icon="play" text={list() ? "播放歌单" : "立即播放"}
              height={compact() ? 35 : 40} font={compact() ? 13 : 14} color={isDark() ? "#203D3B" : "#FFFFFF"}
              bg={isDark() ? "#F8F7F4" : ink()} onPress={play} />
          }>{item => <CollectionLink id="open-hero" list={item()} bg={c().surface} />}</If>
          <IconButton id="hero-add" name={list() ? "right" : "add"} label={list() ? "查看歌单" : "加入播放队列"}
            color={ink()} size={19} box={compact() ? 35 : 40} background="#FFFFFF61" hover="#FFFFFF89"
            onPress={() => {
              if (list()) b.open(list()!);
              else { app.player.enqueue([firstPlay]); app.notify("已加入播放队列"); }
            }} />
        </View>
      </View>
      <If when={app.online() && b.picks().length}>
        <View style={{ ...row, position: "absolute", right: 17, bottom: 8 }}>
          <Each of={b.picks().length > 1 ? [0, 1, 2] : [0, 1]}>{i =>
            <View style={{ ...center, width: slot() === i() ? 23 : 16, height: 20, cursor: "pointer" }}
              testID={"hero-page-" + i()} onPress={() => index.set(i())} role="button" accessibilityLabel={"第 " + (i() + 1) + " 张推荐"}>
              <View style={{ width: slot() === i() ? 16 : 5, height: 5, borderRadius: 3, backgroundColor: ink(),
                opacity: slot() === i() ? 0.74 : 0.25 }} />
            </View>
          }</Each>
        </View>
      </If>
    </View>
  );
}

export function CompactSong(props: { track: Track; onPress: () => void; id?: string; height?: number; add?: boolean }) {
  const app = useApp();
  const current = () => app.player.track()?.id === props.track.id;
  const catalog = computed(() => app.plugins.browseOnly(props.track));
  return (
    <View style={{ ...row, height: props.height ?? 62, gap: 11, borderRadius: 9, paddingHorizontal: 7 }}
      class={hoverFill()} onContextMenu={() => app.songMenu(props.track)}>
      <View testID={props.id} accessible role={catalog() ? "text" : "button"} focusable={!catalog()}
        accessibilityLabel={(catalog() ? "仅浏览 " : "播放 ") + props.track.title}
        onPress={() => { if (!catalog()) props.onPress(); }}
        style={{ ...row, gap: 12, flex: 1, minWidth: 0, cursor: catalog() ? "default" : "pointer", borderRadius: 7 }}
        class={catalog() ? "" : focusRing()}>
        <Cover track={props.track} size={Math.min(44, (props.height ?? 62) - 10)} radius={7} />
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text style={{ ...ellipsis, fontSize: 14, fontWeight: 600, color: current() ? c().accent : c().ink }}>{props.track.title}</Text>
          <Text style={{ ...ellipsis, fontSize: 12, color: c().dim }}>{props.track.artist}</Text>
        </View>
      </View>
      <If when={catalog()} else={
        <If when={props.add} else={<Text style={{ ...nums, fontSize: 12, color: c().hint }}>{props.track.duration ? clock(props.track.duration) : ""}</Text>}>
          <IconButton name="add" label="加入播放队列" color={c().dim} size={17} onPress={() => {
            app.player.enqueue([props.track]); app.notify("已加入播放队列");
          }} />
        </If>
      }>
        <CatalogAction track={props.track} id={props.id ?? props.track.id} />
      </If>
    </View>
  );
}

function LocalDropZone() {
  const app = useApp();
  // The main window owns file drops, including ones anywhere in this card.
  return <View testID="home-drop" style={{ ...center, flex: 1, height: localHeight(), minWidth: 0,
    gap: shortHome() ? 7 : compactHome() ? 10 : 14, paddingHorizontal: 16, borderRadius: 18, borderWidth: 1,
    borderColor: c().rule, backgroundColor: c().side }}>
    <Icon name="folder" size={shortHome() ? 34 : 44} color={c().dim} />
    <View style={{ ...center, gap: 6 }}>
      <Text role="header" style={{ fontSize: 18, fontWeight: 600, color: c().ink }}>从本机播放</Text>
      <Text style={{ fontSize: 13, lineHeight: 19, textAlign: "center", color: c().dim }}>
        {pageWidth() < 900 ? "将音乐拖到这里\n支持同名封面和双语歌词" : "拖入音乐文件，可同时添加封面和双语歌词"}
      </Text>
    </View>
    <Pill id="home-import" text="打开本机音乐" color={c().ink} bg={c().surface} onPress={() => void app.importFiles()} />
  </View>;
}

function Shortcut(props: { id: string; title: string; detail: string; icon: Glyph; selected?: boolean; onPress: () => void }) {
  return <View accessible role="button" focusable testID={props.id} accessibilityLabel={props.title}
    accessibilityState={{ selected: !!props.selected }} onPress={() => props.onPress()}
    class={focusRing() + " " + hoverFill(props.selected ? c().glow : c().side)}
    style={{ ...row, flex: 1, minWidth: 0, gap: compactHome() ? 10 : 14, height: shortHome() ? 68 : compactHome() ? 78 : 106,
      paddingHorizontal: compactHome() ? 13 : 19, borderRadius: 14, borderWidth: 1,
      borderColor: props.selected ? c().accent : c().rule, backgroundColor: props.selected ? c().glow : c().surface,
      cursor: "pointer" }}>
    <Icon name={props.icon} size={compactHome() ? 23 : 26} color={props.selected ? c().accent : c().text} />
    <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
      <Text style={{ fontSize: 15, fontWeight: 600, color: c().ink }}>{props.title}</Text>
      <Text style={{ fontSize: 12, color: c().dim }}>{props.detail}</Text>
    </View>
    <Icon name={props.selected ? "check" : "right"} size={16} color={props.selected ? c().accent : c().hint} />
  </View>;
}

function LocalShortcuts() {
  const app = useApp();
  return <View style={{ ...row, gap: compactHome() ? 12 : 16 }}>
    <Shortcut id="home-stage" title="双语播放页" detail="查看歌词和译文" icon="lyrics" onPress={() => app.toggleStage(true)} />
    <Shortcut id="home-desktop" title="桌面歌词" detail={app.desktop() ? "正在显示，点按关闭" : "在桌面显示歌词"}
      icon="computer" selected={app.desktop()} onPress={() => app.toggleDesktop()} />
    <Shortcut id="home-mini" title="迷你播放器" detail="用小窗控制播放" icon="small" onPress={() => app.openMini()} />
  </View>;
}

function RecentSongs(props: { compact: boolean }) {
  const app = useApp();
  const recent = computed(() => app.library().history.slice(0, 4));
  const queue = playableRows(recent);
  return <View style={{ gap: props.compact ? 4 : 8 }}>
    <Heading text="最近播放" link="全部" id="all-recent" onPress={() => app.go({ page: "history" })} />
    <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 24 }}>
      <Each of={recent()} key="index">{(track, i) =>
        <View style={{ width: Math.floor((pageWidth() - 24) / 2) }}>
          <CompactSong track={track()} id={"recent-" + i()} height={props.compact ? 54 : 62} onPress={() => queue.start(i())} />
        </View>
      }</Each>
    </View>
  </View>;
}

function Quick() {
  const app = useApp(), b = app.browse;
  const recent = computed(() => app.library().history.slice(0, 3));
  const queue = playableRows(recent);
  const picks = computed(() => b.charts().slice(0, 3));
  const hasRecent = () => recent().length >= 3;
  const h = () => (openingHeight() - 33) / 3;
  return (
    <View style={{ flex: 1, height: openingHeight(), minWidth: 0 }}>
      <Heading text={hasRecent() ? "继续听" : "官方榜单"} link="全部"
        id="see-charts" onPress={() => app.go({ page: hasRecent() ? "history" : "charts" })} />
      <View style={{ height: 4 }} />
      <If when={hasRecent()} else={
        <If when={picks().length} else={
          <If when={b.homeBusy() && app.online()} else={
            <View style={{ flex: 1, justifyContent: "center", gap: 13, alignItems: "flex-start" }}>
              <Text style={{ fontSize: 14, color: c().dim, lineHeight: 22 }}>{b.homeError() || "暂时没有可用的榜单。"}</Text>
              <Pill text="重试" icon="refresh" onPress={() => b.load(true)} />
            </View>
          }>
            <Each of={[1, 2, 3]}>{() => <View style={{ ...row, height: h(), gap: 12 }}>
              <View style={{ width: 45, height: 45, backgroundColor: c().card, borderRadius: 8 }} />
              <View style={{ width: "55%", height: 13, backgroundColor: c().card, borderRadius: 6 }} />
            </View>}</Each>
          </If>
        }>
          <Each of={picks()} key={collectionKey}>{(item, i) => {
            const hover = signal(false);
            const loading = () => b.audition() === collectionKey(item());
            return (
              <View style={{ ...row, height: h(), paddingHorizontal: 7, marginHorizontal: -7, borderRadius: 9 }}
                onMouseEnter={() => hover.set(true)} onMouseLeave={() => hover.set(false)} class={hoverFill()}>
                <View style={{ ...row, gap: 13, flex: 1, minWidth: 0, height: h(), cursor: "pointer", borderRadius: 8 }}
                  testID={"chart-" + i()} onPress={() => b.open(item())}
                  class={focusRing()} accessible role="button" accessibilityLabel={item().title}>
                  <Artwork src={item().artwork} size={Math.round(clamp(h() - 14, 42, 55))} radius={8} fallback="radio" />
                  <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <Text style={{ ...ellipsis, fontSize: 15, color: c().ink, fontWeight: 600 }}>{item().title}</Text>
                    <Text style={{ ...ellipsis, fontSize: 12, color: c().dim }}>
                      {item().leader ? "No.1   " + item().leader : item().subtitle}
                    </Text>
                  </View>
                </View>
                <If when={app.plugins.catalogOnly()} else={
                  <If when={hover() || loading()} else={
                    <View style={{ ...center, width: 29 }}><Icon name="right" size={16} color={c().hint} /></View>
                  }>
                    <IconButton name={loading() ? "clock" : "play"} label={"播放" + item().title} box={29} size={14}
                      id={"chart-play-" + i()} disabled={loading()} background={c().hot} color="#FFFFFF"
                      onPress={() => void app.playCollection(item())} />
                  </If>
                }>
                  <CollectionLink list={item()} id={"open-chart-" + i()} />
                </If>
              </View>
            );
          }}</Each>
        </If>
      }>
        <Each of={recent()} key={t => t.id}>{(track, i) =>
          <CompactSong track={track()} height={h()} id={"recent-" + i()} add onPress={() => queue.start(i())} />
        }</Each>
      </If>
    </View>
  );
}

export function Cards(props: { lists: CollectionRef[]; wrap?: boolean }) {
  const app = useApp(), b = app.browse;
  return (
    <View style={{ flexDirection: "row", flexWrap: props.wrap ? "wrap" : "nowrap", columnGap: spacing(), rowGap: 22 }}>
      <Each of={props.lists} key={item => collectionKey(item)}>
        {(item, i) => {
          const hover = signal(false);
          return (
            <View style={{ width: cardSize(), gap: 10 }} onMouseEnter={() => hover.set(true)} onMouseLeave={() => hover.set(false)}>
              <View role="button" accessible accessibilityLabel={item().title} testID={"card-" + i()}
                style={{ width: cardSize(), gap: 9, cursor: "pointer", borderRadius: 10 }} class={focusRing()}
                onPress={() => b.open(item())}>
                <Artwork src={item().artwork} size={cardSize()} radius={item().kind === "artist" ? cardSize() / 2 : 11} fallback="playlist" />
                <Text style={{ fontSize: 13, lineHeight: 19, color: c().ink, numberOfLines: 2, textOverflow: "ellipsis",
                  fontWeight: 500 }}>{item().title}</Text>
              </View>
              <If when={hover() && app.online()}>
                <If when={app.plugins.catalogOnly()} else={
                  <IconButton name="play" id={"card-play-" + i()} label="播放全部" color="#201F1D" box={34}
                    size={15} background="#FFFFFFF0" hover="#FFFFFF" style={{ position: "absolute", top: cardSize() - 45, right: 10,
                      boxShadow: "0 4px 12px #00000020" }}
                    onPress={() => void app.playCollection(item())} />
                }>
                  <View style={{ position: "absolute", top: cardSize() - 38, right: 10 }}>
                    <CollectionLink list={item()} id={"open-card-" + i()} bg={c().surface} />
                  </View>
                </If>
              </If>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

export function Home() {
  const app = useApp(), b = app.browse;
  const page = b.view();
  const pickStart = signal(0);
  const localOnly = () => !app.online() || (!b.homeBusy() && !b.charts().length && !b.picks().length);
  const hasPlugins = () => !!(app.plugins.list().length || app.plugins.unavailable().length);
  const cold = () => !hasPlugins() && !app.library().history.length && !app.local().length;
  // At the minimum Windows height a single recent row and the local actions
  // fit together. Keep the 44px covers and the full transport hit targets.
  const tight = computed(() => {
    if (!shortHome() || app.plugins.installed() || app.local().length) return false;
    const count = app.library().history.length;
    return count > 0 && count <= 2;
  });
  const start = () => Math.max(0, Math.min(pickStart(), b.picks().length - columns()));
  const visible = computed(() => b.picks().slice(start(), start() + columns()));
  const songs = computed(() => b.highlights().slice(0, 8));
  const queue = playableRows(songs);
  let scroll: ScrollRef | undefined;
  queueMicrotask(() => { if (page.y) scroll?.scrollTo({ y: page.y, animated: false }); });
  return (
    <Scroll testID="home" style={{ flex: 1 }} ref={node => { scroll = node; }}
      contentStyle={{ paddingHorizontal: gutter(), paddingBottom: tight() ? 10 : cold() && compactHome() ? 12 : 35, paddingTop: 4 }}
      onScroll={({ offset }) => { page.y = offset.y; }}>
      <View style={{ ...row, marginBottom: tight() ? 8 : localOnly() && compactHome() ? 12 : 18 }}>
        <Heading text={app.plugins.installed() ? "为你推荐" : "首页"} large />
        <View style={{ width: 8 }} />
        <If when={!localOnly()}>
          <IconButton name="refresh" label="刷新推荐" size={17} box={30} id="refresh" disabled={b.homeBusy()} color={c().dim} onPress={() => b.load(true)} />
        </If>
      </View>
      <View style={{ flexDirection: "row", gap: localOnly() ? compactHome() ? 14 : 20 : Math.round(pageWidth() * 0.035),
        alignItems: "flex-start" }}>
        <Hero height={localOnly() ? localHeight() : openingHeight()} />
        <If when={localOnly()} else={<Quick />}><LocalDropZone /></If>
      </View>
      <If when={!localOnly()} else={
        <View style={{ marginTop: tight() ? 10 : compactHome() ? 14 : 20, gap: tight() ? 8 : compactHome() ? 14 : 20 }}>
          <If when={app.plugins.installed()}>
            <View style={{ ...row, gap: 15, paddingVertical: 14, paddingHorizontal: 17,
              backgroundColor: c().card, borderRadius: 12 }}>
              <Icon name="cloud" size={20} color={c().dim} />
              <Text role="status" style={{ flex: 1, fontSize: 13, color: c().dim, lineHeight: 20 }}>
                {app.online() ? b.homeError() || "暂时没有可用的推荐。"
                  : app.plugins.name() + "已关闭。开启后可浏览榜单、搜索音乐和打开分享链接。"}
              </Text>
              <Pill id="load-home" text={app.online() ? "重试" : "开启" + app.plugins.name()} bg={c().surface}
                onPress={() => app.online() ? b.load(true) : app.change({ online: true })} />
            </View>
          </If>
          <If when={cold()}><LocalShortcuts /></If>
          <If when={app.library().history.length}><RecentSongs compact={tight()} /></If>
          <If when={app.local().length}>
            <Heading text="本次导入" link="全部" onPress={() => app.go({ page: "local" })} />
            <Each of={app.local().slice(0, 7)}>{(track, i) =>
              <CompactSong track={track()} id={"home-local-" + i()} onPress={() => app.player.start(app.local(), i())} />
            }</Each>
          </If>
          <If when={!app.plugins.installed()}><LocalActions /></If>
        </View>
      }>
        <View style={{ ...row, marginTop: 25, marginBottom: 14 }}>
          <Heading text="精选歌单" />
          <Spacer />
          <View style={{ ...row, gap: 3 }}>
            <If when={app.plugins.categories().length}>
              <View role="button" accessibilityLabel="选择歌单风格" onPress={() => void app.menu(app.plugins.categories().map(name => ({
                label: name, checked: name === b.selectedGenre(), onSelect: () => {
                  pickStart.set(0); b.selectedGenre.set(name); void b.home(true);
                },
              })))} style={{ ...row, gap: 4, padding: 6, cursor: "pointer", borderRadius: 7 }} class={hoverFill()}>
                <Text style={{ fontSize: 13, color: c().dim }}>{b.selectedGenre() === "全部" ? "全部风格" : b.selectedGenre()}</Text>
                <Icon name="down" size={13} color={c().hint} />
              </View>
              <View style={{ width: 1, height: 13, backgroundColor: c().line, marginHorizontal: 6 }} />
            </If>
            <IconButton name="left" label="上一组" box={25} size={15} disabled={!start()}
              onPress={() => pickStart.set(Math.max(0, start() - columns()))} />
            <IconButton name="right" label="下一组" box={25} size={15} disabled={start() + columns() >= b.picks().length}
              onPress={() => pickStart.set(Math.min(b.picks().length - columns(), start() + columns()))} />
            <View style={{ width: 8 }} />
            <Heading text="" link="全部" id="all-picks"
              onPress={() => app.go({ page: "featured", category: b.selectedGenre() })} />
          </View>
        </View>
        <If when={visible().length} else={
          <If when={b.homeBusy()} else={
            <View style={{ ...row, gap: 14, paddingVertical: 20 }}>
              <Text style={{ color: c().dim, fontSize: 13 }}>{b.homeError() || "暂时没有推荐歌单。"}</Text>
              <Pill text="重试" onPress={() => b.load(true)} />
            </View>
          }>
            <View style={{ ...row, gap: spacing() }}>
              <Each of={Array.from({ length: columns() }, (_, n) => n)}>{() =>
                <View style={{ width: cardSize(), height: cardSize(), borderRadius: 11, backgroundColor: c().card }} />
              }</Each>
            </View>
          </If>
        }>
          <Cards lists={visible()} />
        </If>
        <If when={songs().length}>
          <View style={{ marginTop: 24, marginBottom: 10 }}>
            <Heading text="新歌速递" link={b.highlightChart() ? "查看榜单" : undefined} onPress={() => {
              const chart = b.highlightChart();
              if (chart) b.open(chart);
            }} />
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 24, marginHorizontal: -7 }}>
            <Each of={songs()} key="index">{(track, i) =>
              <View style={{ width: Math.floor((pageWidth() - 10) / 2) }}>
                <CompactSong track={track()} id={"new-" + i()} add onPress={() => queue.start(i())} />
              </View>
            }</Each>
          </View>
        </If>
      </If>
    </Scroll>
  );
}
