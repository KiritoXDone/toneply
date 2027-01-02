import { Canvas, cleanup, computed, effect, Scroll, signal, Text, untracked, View, type ScrollRef } from "nsh";
import { SourceError } from "../audioSource";
import { clamp, trackSource, type Track } from "../media";
import type { SourceHome, SourceSection } from "../source";
import { translated } from "../sourceData";
import { useApp } from "../store";
import { playableRows } from "./controls";
import { Cards, cardSize, columns, CompactSong } from "./home";
import {
  Artwork, c, ellipsis, focusRing, gutter, Heading, hoverFill, Icon, IconButton, isDark,
  nums, pageWidth, Pill, row, Spacer, spread, textLine, textSize, textTracking, uiFont, Vinyl,
} from "./kit";
import { Pager, pageWindow } from "./sourceKit";

const cacheFreshMs = 5 * 60 * 1000;
type CacheEntry = { home: SourceHome; at: number; epoch: number };
const discoverCache = new Map<string, CacheEntry>();

function cacheKey(sourceKey: string, section?: string) {
  return sourceKey + "\0" + (section ?? "");
}

function FeatureHero(props: { sourceKey: string; sourceName: string; title: string; tracks: Track[] }) {
  const app = useApp();
  const queue = playableRows(() => props.tracks);
  const first = () => props.tracks[0];
  const second = () => props.tracks[1];
  const heroHeight = () => Math.floor(clamp(pageWidth() * 0.23, 196, 248));
  const compact = () => pageWidth() < 780;
  const coverSize = () => Math.round(clamp(heroHeight() * 0.72, 128, 174));
  const daily = () => /每日|日推|私人|daily/i.test(props.title);
  const day = () => String(new Date().getDate()).padStart(2, "0");
  const ink = () => isDark() ? "#F1F6F4" : "#173938";
  const bg = () => isDark()
    ? "linear-gradient(115deg, #243C38 0%, #2C4845 52%, #44645E 100%)"
    : "linear-gradient(113deg, #DAEAE5 0%, #E6EFEA 45%, #B6D1CB 100%)";
  const preview = () => props.tracks.slice(0, 3).map(t => t.title).join(" · ");
  const hasPlayable = () => queue.tracks().length > 0;
  return (
    <View testID="discover-hero" style={{ height: heroHeight(), borderRadius: 18, overflow: "hidden",
      backgroundColor: isDark() ? "#28443F" : "#D7E7E2", backgroundImage: bg(), marginBottom: 22 }}>
      <Canvas style={{ ...spread, pointerEvents: "none" }} draw={(ctx, size) => {
        ctx.lineWidth = 0.9;
        for (let i = 1; i <= 32; i++) {
          ctx.beginPath();
          ctx.ellipse(size.width * 1.03, size.height * 1.24, size.width * i / 40, size.height * i / 20, -0.32, 0, Math.PI * 2);
          ctx.strokeStyle = i < 24 ? "#FFFFFF30" : "#FFFFFF14";
          ctx.stroke();
        }
      }} />
      <If when={daily() && !compact()}>
        <View style={{ position: "absolute", left: "44%", top: -18, pointerEvents: "none" }}>
          <Text style={{ ...nums, fontSize: 196, fontWeight: 800, letterSpacing: -10, color: ink(), opacity: 0.06 }}>
            {day()}
          </Text>
        </View>
      </If>
      <If when={first()}>
        <View style={{ position: "absolute", top: (heroHeight() - coverSize()) * 0.5, right: compact() ? 22 : 42,
          width: coverSize() * 1.44, height: coverSize(), transform: "rotate(-6deg)", pointerEvents: "none" }}>
          <View style={{ position: "absolute", right: 0, top: coverSize() * 0.02, borderRadius: coverSize(),
            boxShadow: "0 11px 16px -8px #14292660" }}>
            <Vinyl size={coverSize() * 0.96} />
          </View>
          <If when={second()}>
            <View style={{ position: "absolute", left: -16, top: 8, opacity: 0.72, transform: "rotate(-8deg)", borderRadius: 6 }}>
              <Artwork size={Math.round(coverSize() * 0.86)} radius={6} src={second()!.artwork} source={trackSource(second()!)} />
            </View>
          </If>
          <View style={{ position: "absolute", left: 0, top: 0, borderRadius: 6,
            boxShadow: "0 16px 24px -8px #19372F66, 0 3px 8px #26383023" }}>
            <Artwork size={coverSize()} radius={6} src={first()!.artwork} source={trackSource(first()!)} />
            <View style={{ ...spread, borderLeftColor: "#FFFFFF79", borderLeftWidth: 2, borderRadius: 5,
              backgroundImage: "linear-gradient(65deg, #FFFFFF00 30%, #FFFFFF0F 80%, #FFFFFF22)" }} />
          </View>
        </View>
      </If>
      <View style={{ flex: 1, justifyContent: "center", alignItems: "flex-start",
        paddingLeft: compact() ? 22 : 34, width: compact() ? "62%" : "58%", gap: compact() ? 8 : 11 }}>
        <View style={{ ...row, gap: 8 }}>
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: "#E24F31" }} />
          <Text style={{ ...ellipsis, flexShrink: 1, fontSize: textSize(12), fontWeight: 700, letterSpacing: 1.1,
            color: ink(), opacity: 0.78 }}>{props.sourceName + "  /  精选推荐"}</Text>
        </View>
        <Text style={{ fontSize: compact() ? 24 : 32, fontWeight: 700, color: ink(), letterSpacing: textTracking(-0.8),
          numberOfLines: 1, textOverflow: "ellipsis" }}>{props.title}</Text>
        <Text style={{ ...ellipsis, fontSize: textSize(13), color: ink(), opacity: 0.78, maxWidth: "100%" }}>
          {props.tracks.length + " 首精选歌曲" + (preview() ? "  ·  " + preview() : "")}
        </Text>
        <View style={{ ...row, gap: 10, marginTop: compact() ? 6 : 10 }}>
          <Pill id="discover-hero-play" icon="play" text="播放全部" height={compact() ? 34 : 38} font={compact() ? 13 : 14}
            color={isDark() ? "#203D3B" : "#FFFFFF"} bg={isDark() ? "#F8F7F4" : ink()}
            disabled={!hasPlayable()} onPress={() => queue.start(0)} />
          <IconButton id="discover-hero-enqueue" name="add" label="全部加入播放队列" color={ink()} size={18}
            box={compact() ? 34 : 38} background="#FFFFFF61" hover="#FFFFFF89" disabled={!hasPlayable()}
            onPress={() => {
              const songs = queue.tracks();
              if (songs.length) {
                app.player.enqueue(songs);
                app.notify("已加入 " + songs.length + " 首歌曲到播放队列");
              }
            }} />
        </View>
      </View>
    </View>
  );
}

function SectionView(props: {
  section: SourceSection;
  sourceKey: string;
  sourceName: string;
  hideTitle: boolean;
  leadHero: boolean;
  tr: (text: string) => string;
}) {
  const app = useApp();
  const title = () => props.tr(props.section.title);
  const tracks = () => props.section.tracks ?? [];
  const lists = () => props.section.lists ?? [];
  const trackCount = () => tracks().length;
  const page = pageWindow(() => trackCount() + lists().length);
  const visibleTracks = computed(() => tracks().slice(page.offset(), page.offset() + 24));
  const visibleLists = computed(() => page.rows(lists(), trackCount()));
  const queue = playableRows(tracks);
  const twoCol = () => pageWidth() >= 680;
  const songWidth = () => twoCol() ? Math.floor((pageWidth() - 10) / 2) : pageWidth();

  return <View style={{ marginBottom: 26 }}>
    <If when={props.leadHero && tracks().length > 0}>
      <FeatureHero sourceKey={props.sourceKey} sourceName={props.sourceName} title={title()} tracks={tracks()} />
    </If>
    <If when={(!props.leadHero || !tracks().length) && (!props.hideTitle || page.total() > 1 || tracks().length > 0)}>
      <View style={{ ...row, gap: 10, marginBottom: 12 }}>
        <If when={!props.hideTitle}><Heading text={title()} /></If>
        <Spacer />
        <If when={!props.leadHero && tracks().length > 0 && queue.tracks().length > 0}>
          <Pill text="播放全部" icon="play" height={28} font={12} bg={c().card} onPress={() => queue.start(0)} />
        </If>
        <Pager page={page} />
      </View>
    </If>
    <If when={props.leadHero && page.total() > 1}>
      <View style={{ ...row, marginBottom: 10 }}>
        <Spacer />
        <Pager page={page} />
      </View>
    </If>
    <If when={visibleTracks().length > 0}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 24, marginHorizontal: -7,
        marginBottom: visibleLists().length ? 22 : 0 }}>
        <Each of={visibleTracks()} key={(t, i) => (page.offset() + i) + "/" + t.id}>{(track, i) =>
          <View style={{ width: songWidth() }}>
            <CompactSong track={track()} id={"discover-song-" + i()} add
              onPress={() => {
                const abs = page.offset() + i();
                const all = tracks();
                if (!app.plugins.browseOnly(all[abs])) app.player.start(all, abs);
              }} />
          </View>
        }</Each>
      </View>
    </If>
    <If when={visibleLists().length > 0}>
      <Cards lists={visibleLists()} wrap subtitle />
    </If>
  </View>;
}

function Skeleton() {
  const gap = () => pageWidth() > 950 ? 20 : 16;
  return <View style={{ gap: 22, paddingTop: 6 }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: gap(), rowGap: 22 }}>
      <Each of={Array.from({ length: columns() * 2 }, (_, n) => n)}>{() =>
        <View style={{ width: cardSize(), gap: 9 }}>
          <View style={{ width: cardSize(), height: cardSize(), borderRadius: 11, backgroundColor: c().card }} />
          <View style={{ width: "76%", height: 13, borderRadius: 6, backgroundColor: c().card }} />
          <View style={{ width: "48%", height: 11, borderRadius: 5, backgroundColor: c().card }} />
        </View>
      }</Each>
    </View>
  </View>;
}

export function DiscoverPage() {
  const app = useApp(), b = app.browse;
  const view = b.view(), route = view.route;
  const sourceKey = route.source ?? app.plugins.active()?.key ?? "";
  const sectionId = route.section;
  const session = () => app.plugins.session(sourceKey);
  const source = () => session()?.source;
  const tr = (text: string) => source() ? translated(source()!, text) : text;
  const pages = computed(() => source()?.pages ?? []);
  const currentPage = computed(() => pages().find(item => item.id === sectionId));
  const title = () => {
    const loaded = home()?.title;
    if (currentPage()) return tr(currentPage()!.title);
    if (loaded) return tr(loaded);
    return source() ? tr(source()!.name) : "发现";
  };
  const sourceName = () => source() ? tr(source()!.name) : app.plugins.name(sourceKey);

  const key = cacheKey(sourceKey, sectionId);
  const cached = discoverCache.get(key);
  const freshCached = cached && cached.epoch === b.sourceEpoch() && Date.now() - cached.at < cacheFreshMs
    ? cached.home : undefined;

  const home = signal<SourceHome | undefined>(freshCached);
  const loading = signal(!freshCached);
  const errorKind = signal<string>("");
  const errorText = signal("");
  let request: AbortController | undefined;
  let scroll: ScrollRef | undefined;

  async function load(force = false) {
    const currentSession = session();
    if (!currentSession || !currentSession.enabled()) {
      loading.set(false);
      errorKind.set("disabled");
      errorText.set("该音乐来源尚未启用。");
      return;
    }
    if (!app.online()) {
      loading.set(false);
      errorKind.set("offline");
      errorText.set("当前处于离线模式，开启联网后即可浏览内容。");
      return;
    }
    const epoch = b.sourceEpoch();
    const hit = !force ? discoverCache.get(key) : undefined;
    if (hit && hit.epoch === epoch && Date.now() - hit.at < cacheFreshMs) {
      home.set(hit.home);
      loading.set(false);
      errorKind.set("");
      errorText.set("");
      return;
    }
    request?.abort();
    const ctrl = request = new AbortController();
    loading.set(true);
    errorKind.set("");
    errorText.set("");
    try {
      const data = await currentSession.run("home", { page: sectionId }, ctrl.signal, false);
      if (ctrl.signal.aborted) return;
      discoverCache.set(key, { home: data, at: Date.now(), epoch });
      if (discoverCache.size > 24) {
        const oldest = discoverCache.keys().next().value;
        if (oldest !== undefined) discoverCache.delete(oldest);
      }
      home.set(data);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      if (err instanceof SourceError) {
        errorKind.set(err.reason);
        if (err.reason === "signIn" || err.reason === "expired") {
          errorText.set("登录" + sourceName() + "账号后即可查看「" + title() + "」。");
        } else if (err.reason === "denied") {
          errorText.set("需要允许" + sourceName() + "的网络或账号访问权限。");
        } else if (err.reason === "offline") {
          errorText.set("当前处于离线模式，开启联网后即可浏览内容。");
        } else if (err.reason === "limit") {
          errorText.set("请求过于频繁，请稍后重试。");
        } else {
          errorText.set(err.message || "暂时无法加载此栏目，请稍后重试。");
        }
      } else {
        errorKind.set("network");
        errorText.set("暂时无法加载此栏目，请稍后重试。");
      }
    } finally {
      if (request === ctrl) {
        request = undefined;
        loading.set(false);
      }
    }
  }

  effect(() => {
    b.sourceEpoch();
    app.online();
    untracked(() => void load(false));
  });
  cleanup(() => { request?.abort(); request = undefined; });
  queueMicrotask(() => { if (view.y) scroll?.scrollTo({ y: view.y, animated: false }); });

  const sections = computed(() => home()?.sections ?? []);
  const onlyOneSameTitle = () => sections().length === 1 && tr(sections()[0].title) === title();
  const visibleTabs = computed(() => pages().slice(0, 5));
  const extraTabs = computed(() => pages().slice(5));

  return (
    <Scroll testID="discover" style={{ flex: 1 }} ref={node => { scroll = node; }}
      contentStyle={{ paddingHorizontal: gutter(), paddingTop: 4, paddingBottom: 38 }}
      onScroll={({ offset }) => { view.y = offset.y; }}>
      <View style={{ ...row, gap: 10, marginBottom: 18, flexWrap: "wrap" }}>
        <Heading text={title()} large />
        <View style={{ ...row, gap: 5, paddingHorizontal: 9, height: 25, borderRadius: 13, backgroundColor: c().card }}>
          <Text style={{ ...uiFont, fontSize: textSize(12), fontWeight: 500, color: c().dim }}>{sourceName()}</Text>
        </View>
        <IconButton id="discover-refresh" name="refresh" label={"刷新" + title()} size={16} box={28}
          disabled={loading()} color={c().dim} onPress={() => void load(true)} />
        <Spacer />
        <If when={pages().length > 1}>
          <View style={{ ...row, gap: 4, flexShrink: 1 }}>
            <Each of={visibleTabs()} key={item => item.id}>{item => {
              const selected = () => item().id === sectionId;
              return <View testID={"discover-tab-" + item().id} accessible focusable role="tab"
                accessibilityLabel={tr(item().title)} accessibilityState={{ selected: selected() }}
                class={focusRing() + (selected() ? "" : " " + hoverFill())}
                onPress={() => { if (!selected()) app.go({ page: "discover", source: sourceKey, section: item().id }); }}
                style={{ ...row, height: 30, paddingHorizontal: 11, borderRadius: 8, cursor: "pointer",
                  backgroundColor: selected() ? c().glow : c().card }}>
                <Text style={{ ...uiFont, ...ellipsis, maxWidth: 110, fontSize: textSize(13),
                  fontWeight: selected() ? 600 : 500, color: selected() ? c().accent : c().text }}>
                  {tr(item().title)}
                </Text>
              </View>;
            }}</Each>
            <If when={extraTabs().length > 0}>
              <IconButton id="discover-more-tabs" name="more" label="更多栏目" box={30} size={17}
                onPress={() => void app.menu(extraTabs().map(item => ({
                  label: tr(item.title),
                  checked: item.id === sectionId,
                  onSelect: () => app.go({ page: "discover", source: sourceKey, section: item.id }),
                })))} />
            </If>
          </View>
        </If>
      </View>

      <If when={loading() && !sections().length}>
        <Skeleton />
      </If>

      <If when={errorText() && !loading()}>
        <View testID="discover-error" role="status" style={{ ...row, gap: 14, paddingVertical: 16, paddingHorizontal: 18,
          borderRadius: 14, backgroundColor: c().card, marginBottom: 18 }}>
          <Icon name={errorKind() === "signIn" || errorKind() === "expired" ? "cloud" : "warn"} size={20} color={c().accent} />
          <Text style={{ ...uiFont, flex: 1, fontSize: textSize(13), lineHeight: textLine(13, 20), color: c().text }}>
            {errorText()}
          </Text>
          <If when={errorKind() === "signIn" || errorKind() === "expired"}>
            <Pill id="discover-sign-in" primary text="去登录" onPress={() => {
              if (source()?.settings) app.go({ page: "settings" });
              else app.sources.open(sourceKey, "overview");
            }} />
          </If>
          <If when={errorKind() === "denied"}>
            <Pill id="discover-permissions" text="权限设置" onPress={() => app.sources.open(sourceKey, "settings")} />
          </If>
          <If when={errorKind() === "offline"}>
            <Pill id="discover-go-online" primary text="开启在线" onPress={() => app.change({ online: true })} />
          </If>
          <If when={!["signIn", "expired", "denied", "offline"].includes(errorKind())}>
            <Pill id="discover-retry" text="重试" icon="refresh" onPress={() => void load(true)} />
          </If>
        </View>
      </If>

      <If when={!loading() && !errorText() && !sections().length}>
        <View style={{ ...row, gap: 12, paddingVertical: 22, paddingHorizontal: 18, borderRadius: 14, backgroundColor: c().card }}>
          <Icon name="compass" size={20} color={c().dim} />
          <Text style={{ ...uiFont, flex: 1, fontSize: textSize(13), color: c().dim }}>这个栏目暂时没有内容。</Text>
          <Pill text="刷新" icon="refresh" onPress={() => void load(true)} />
        </View>
      </If>

      <Each of={sections()} key={(sec, i) => i + "/" + sec.title}>{(sec, i) =>
        <SectionView section={sec()} sourceKey={sourceKey} sourceName={sourceName()}
          hideTitle={onlyOneSameTitle() && !(i() === 0 && (sec().tracks?.length ?? 0) > 0)}
          leadHero={i() === 0 && (sec().tracks?.length ?? 0) > 0}
          tr={tr} />
      }</Each>
    </Scroll>
  );
}
