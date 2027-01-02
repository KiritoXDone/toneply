import { computed, Text, View } from "nsh";
import { clock, clamp, type Track, type CollectionRef } from "../media";
import type { CloudList, Show, SourceComment, SourceSection } from "../source";
import { useApp } from "../store";
import { c, Artwork, Cover, IconButton, row, uiFont } from "./kit";
import { Action, Card, Draft, Heading, Hint, inline, Item, Pager, pageSize, pageWindow, short } from "./sourceKit";
import { Target } from "./sourceDetails";

// Keep panel costs bounded even for a large cloud library. Lists fetched
// from a provider stay addressable by absolute positions, including duplicates.
function Tracks(p: { rows: Track[]; editable?: boolean; episode?: boolean; offset?: number }) {
  const app = useApp(), s = app.sources;
  const trackAt = (index: number) => index + (p.offset ?? 0);
  const indexed = computed(() => p.rows.slice(p.offset ?? 0, (p.offset ?? 0) + pageSize)
    .map((track, i) => ({ track, index: trackAt(i) })));
  const catalog = () => app.plugins.catalogOnly(s.key());
  return <If when={indexed().length}>
    <Card>
      <Each of={indexed()} key={r => r.index + "/" + r.track.id}>{(r, index) =>
        <Item label={r().track.title} detail={r().track.artist || r().track.album} last={index() === indexed().length - 1}
          lines={1} lead={<Cover track={r().track} size={37} radius={6} />}>
          <If when={p.editable && s.has("movePlaylistTrack")}>
            <IconButton id={"source-up-" + index()} name="left" label="上移" size={15} box={26}
              disabled={!r().index || s.busy()} style={{ transform: [{ rotate: "90deg" }] }}
              onPress={() => s.moveTrack(r().track, r().index, r().index - 1)} />
            <IconButton id={"source-down-" + index()} name="left" label="下移" size={15} box={26}
              disabled={r().index === p.rows.length - 1 || s.busy()} style={{ transform: [{ rotate: "-90deg" }] }}
              onPress={() => s.moveTrack(r().track, r().index, r().index + 1)} />
          </If>
          <If when={p.editable && s.has("removeFromPlaylist")}>
            <IconButton id={"source-remove-" + index()} name="minus" label="从云端歌单移除" size={16}
              box={26} disabled={s.busy()} onPress={() => s.moveTrack(r().track, r().index)} />
          </If>
          <If when={p.episode && s.has("likeEpisode")}>
            <Action text="喜欢节目" onPress={() => void s.act("likeEpisode", { id: r().track.id, on: true }, "已喜欢节目")} />
          </If>
          <IconButton id={"source-more-" + index()} name="more" label="曲目选项" size={17} box={27}
            onPress={() => s.forTrack(r().track)} />
          <If when={!catalog() || app.plugins.canOpenTrack(r().track)}>
            <IconButton id={"source-play-" + index()} name={catalog() ? "external" : "play"}
              label={catalog() ? "去官方页面" : "播放 " + r().track.title} background={c().card} size={15}
              onPress={() => s.play(p.rows, r().index)} />
          </If>
        </Item>
      }</Each>
    </Card>
  </If>;
}

function Collections(p: { lists: CollectionRef[] }) {
  const app = useApp(), s = app.sources;
  return <If when={p.lists.length}>
    <Card>
      <Each of={p.lists} key={list => list.kind + "/" + list.id}>{(list, i) =>
        <Item label={list().title}
          lead={<Artwork src={list().artwork} source={s.key()} size={40}
            radius={list().kind === "artist" ? 20 : 7} fallback={list().kind === "album" ? "album" : "playlist"} />}
          detail={list().subtitle || (list().count ? list().count + " 首" : "")} last={i() === p.lists.length - 1}>
          <If when={s.has(list().kind === "album" ? "saveAlbum" : list().kind === "artist" ? "followArtist" : "savePlaylist")}>
            <Action text={s.page().tab === "savedAlbums" ? "取消收藏" : list().kind === "artist" ? "关注" : "云端收藏"}
              onPress={() => s.saveCollection(list(), s.page().tab !== "savedAlbums")} />
          </If>
          <If when={s.source()?.catalog?.songs}>
            <IconButton id={"source-list-" + i()} label={"打开" + list().title} name="arrow" size={17}
              onPress={() => app.go({ page: "collection", list: list() })} />
          </If>
        </Item>
      }</Each>
    </Card>
  </If>;
}

function DiscoverySection(p: { section: SourceSection }) {
  const s = useApp().sources;
  const trackCount = () => p.section.tracks?.length ?? 0;
  const page = pageWindow(() => trackCount() + (p.section.lists?.length ?? 0));
  return <>
    <Heading text={s.tr(p.section.title)}><Pager page={page} /></Heading>
    <Tracks rows={p.section.tracks ?? []} offset={page.offset()} />
    <Collections lists={page.rows(p.section.lists, trackCount())} />
  </>;
}

function Discover() {
  const s = useApp().sources;
  const repeated = (title: string) => !!s.source()?.pages?.length &&
    (title === "首页" || s.source()?.pages?.some(page => s.tr(page.title) === title));
  return <>
    <If when={s.source()?.pages?.length}>
      <View style={inline}>
        <Action id="source-home-default" text="首页" selected={!s.page().id} onPress={() => s.go({ tab: "home" })} />
        <Each of={s.source()?.pages ?? []} key={page => page.id}>{page =>
          <Action text={short(s.tr(page().title), 18)} id={"source-home-" + page().id} selected={s.page().id === page().id}
            onPress={() => s.go({ tab: "home", id: page().id })} />
        }</Each>
      </View>
    </If>
    <If when={s.data().home}>{home =>
      <>
        <If when={!repeated(s.tr(home().title))}><Hint text={s.tr(home().title)} /></If>
        <Each of={home().sections}>{section => <DiscoverySection section={section()} />}</Each>
      </>
    }</If>
  </>;
}

function CloudHeader() {
  const s = useApp().sources;
  const list = () => s.page().list;
  const editable = () => !!list()?.owned && !list()?.fixed;
  return <>
    <If when={s.ownTrack()}><Target /></If>
    <If when={!list() && s.has("createPlaylist")}>
      <Draft label="新云端歌单名称" submit="在云端新建" run={() => s.editTitle()} />
    </If>
    <If when={list() && !editable()}><Hint text="此歌单为只读，不能在这里修改曲目。" /></If>
    <If when={editable()}>
      <If when={s.has("renamePlaylist")}>
        <Draft label="新的云端歌单名称" submit="重命名" run={() => s.editTitle()} />
      </If>
      <View style={inline}>
        <If when={s.has("addToPlaylist") && s.ownTrack()}>
          <Action id="source-add-current" text="加入所选曲目" icon="add" onPress={() => s.addTrack(list()!)} />
        </If>
        <If when={s.has("deletePlaylist")}>
          <Action id="source-delete" text="删除云端歌单" onPress={() => s.removeList()} />
        </If>
      </View>
    </If>
    <Hint text="这里只显示此来源的云端歌单。本机歌单独立保存。" />
  </>;
}

function Cloud(p: { rows: CloudList[] }) {
  const s = useApp().sources;
  return <If when={p.rows.length}>
    <Card>
      <Each of={p.rows} key={list => list.id}>{(list, i) =>
        <Item icon="cloud" label={list().title} last={i() === p.rows.length - 1}
          detail={(list().owned && !list().fixed ? "我的歌单" : "只读") + "  ·  " + list().count + " 首"}>
          <If when={s.ownTrack() && s.has("addToPlaylist") && list().owned && !list().fixed}>
            <Action id={"source-add-to-" + i()} text="加入所选曲目" onPress={() => s.addTrack(list())} />
          </If>
          <If when={s.has("playlist")}>
            <Action id={"source-cloud-" + i()} text="打开" onPress={() =>
              s.go({ tab: "playlist", id: list().id, title: list().title, list: list() })} />
          </If>
        </Item>
      }</Each>
    </Card>
  </If>;
}

function Shows(p: { rows: Show[] }) {
  const s = useApp().sources, stations = () => s.page().tab === "stations";
  return <If when={p.rows.length}>
    <Card>
      <Each of={p.rows} key={show => show.id}>{(show, i) =>
        <Item icon="radio" label={show().title} detail={show().subtitle} last={i() === p.rows.length - 1}>
          <If when={!stations() && s.has("subscribeShow")}>
            <Action text={show().subscribed ? "取消订阅" : "订阅"} onPress={() => {
              const toggle = () => void s.act("subscribeShow", { id: show().id, on: !show().subscribed }, "已更新订阅");
              if (show().subscribed) s.confirm("取消订阅？", show().title, "取消订阅", toggle, true);
              else toggle();
            }} />
          </If>
          <If when={s.has(stations() ? "stationNext" : "show")}>
            <Action id={"source-show-" + i()} text={stations() ? "收听" : "节目"}
              onPress={() => s.go({ tab: stations() ? "station" : "show", id: show().id, title: show().title })} />
          </If>
        </Item>
      }</Each>
    </Card>
  </If>;
}

function Comments(p: { rows: SourceComment[] }) {
  const s = useApp().sources;
  return <If when={s.ownTrack()} else={<Hint text="请先选择这个来源的曲目。" />}>{track =>
    <>
      <Target />
      <If when={s.has("postComment")}>
        <Draft label="写下公开评论" submit="发布…" length={2000} run={() => s.post()} />
      </If>
      <Each of={p.rows} key={item => item.id}>{item =>
        <Card>
          <View style={{ paddingVertical: 13, gap: 6 }}>
            <View style={{ ...row, gap: 12 }}>
              <Text style={{ ...uiFont, flex: 1, fontSize: 13, fontWeight: 600, color: c().text }}>{item().author}</Text>
              <If when={s.has("likeComment")}>
                <Action text={(item().liked ? "已赞 " : "点赞 ") + item().likes} selected={item().liked}
                  onPress={() => void s.act("likeComment", { trackId: track().id, id: item().id, on: !item().liked })} />
              </If>
            </View>
            <Text style={{ ...uiFont, color: c().ink, fontSize: 14, lineHeight: 22 }}>{item().text}</Text>
          </View>
        </Card>
      }</Each>
    </>
  }</If>;
}

function Remote() {
  const app = useApp(), s = app.sources;
  const state = () => s.data().remote, devices = () => s.data().devices ?? [];
  const seek = (n: number) => void s.act("remoteSeek", { position: clamp(state()!.position + n, 0, state()!.duration) });
  const volume = (n: number) => void s.act("remoteVolume", { volume: clamp(state()!.volume + n, 0, 100) });
  return <>
    <Hint text="只控制所选的远程设备。本机的队列、音量和播放状态保持独立。" />
    <If when={devices().length}>
      <Card>
        <Each of={devices()} key={d => d.id}>{(device, i) =>
          <Item label={device().name} icon="computer" last={i() === devices().length - 1}>
            <Action id={"source-device-" + i()} text={device().active ? "当前设备" : "选择"}
              selected={device().active} disabled={device().active || !s.has("remoteUse")}
              onPress={() => void s.act("remoteUse", { deviceId: device().id }, "已切换远程设备")} />
          </Item>
        }</Each>
      </Card>
    </If>
    <If when={state()}>{current =>
      <>
        <Heading text={current().title || "远程播放"} />
        <Hint text={[current().playing ? "播放中" : "已暂停", clock(current().position) + " / " + clock(current().duration),
          "音量 " + current().volume + "%"].join("   ·   ")} />
        <View style={inline}>
          <If when={s.has(current().playing ? "remotePause" : "remoteResume")}>
            <Action primary text={current().playing ? "远程暂停" : "远程继续"}
              onPress={() => void s.act(current().playing ? "remotePause" : "remoteResume", {})} />
          </If>
          <If when={s.has("remoteSeek") && current().duration > 0}>
            <Action text="退 15 秒" onPress={() => seek(-15)} />
            <Action text="进 15 秒" onPress={() => seek(15)} />
          </If>
          <If when={s.has("remoteVolume")}>
            <Action text="音量 −" onPress={() => volume(-5)} />
            <Action text="音量 +" onPress={() => volume(5)} />
          </If>
        </View>
      </>
    }</If>
    <If when={s.has("remotePlay") ? s.ownTrack() : undefined}>{track =>
      <>
        <Target />
        <View style={inline}>
          <Action id="source-cast" text="在远程设备播放…" onPress={() => {
            const song = track();
            s.confirm("在远程设备播放？", "《" + song.title + "》 · " + (devices().find(d => d.active)?.name ?? "当前设备"),
              "播放", () => void s.act("remotePlay", { trackId: song.id,
                position: app.player.track()?.id === song.id ? app.player.position() : 0 }));
          }} />
        </View>
      </>
    }</If>
    <If when={!s.busy() && !s.problem() && !state() && !devices().length}><Hint text="没有找到在线设备。" /></If>
  </>;
}

function TrackOptions() {
  const app = useApp(), s = app.sources, player = app.player;
  const current = () => !!s.source()?.resolve && player.track()?.id === s.ownTrack()?.id;
  const pausing = () => current() && player.intended();
  const toggle = (op: "like" | "saveAlbum" | "followArtist", id: string, on: boolean) => {
    const apply = () => void s.act(op, { id, on }, "已提交到此来源");
    if (on) apply(); else s.confirm("从云端取消？", s.ownTrack()?.title ?? "", "确认取消", apply, true);
  };
  return <If when={s.ownTrack()} else={<Hint text="请先选择此来源的曲目。" />}>{track =>
    <>
      <Target />
      <View style={inline}>
        <If when={s.has("comments")}><Action text="评论" onPress={() => s.go({ tab: "comments" })} /></If>
        <If when={s.has("playlists")}><Action text="云端歌单" onPress={() => s.go({ tab: "playlists" })} /></If>
        <If when={s.source()?.qualities?.length}><Action text="音质" onPress={() => s.go({ tab: "quality" })} /></If>
        <If when={s.has("devices")}><Action text="远程播放" onPress={() => s.go({ tab: "devices" })} /></If>
      </View>
      <If when={s.has("like") || s.has("played") || (s.has("followArtist") && track().artistID) ||
        (s.has("saveAlbum") && track().albumID)}>
        <Heading text="云端操作" />
        <Hint text="仅提交操作，当前状态在来源中查看。本机的喜欢、歌单和历史不会自动同步。" />
        <Card>
          <If when={s.has("like")}>
            <Item label="喜欢这首歌" icon="heart">
              <Action text="喜欢" id="source-like" onPress={() => toggle("like", track().id, true)} />
              <Action text="取消喜欢" onPress={() => toggle("like", track().id, false)} />
            </Item>
          </If>
          <If when={s.has("saveAlbum") && track().albumID}>
            <Item label={track().album || "专辑"} icon="album">
              <Action text="收藏专辑" onPress={() => toggle("saveAlbum", String(track().albumID), true)} />
              <Action text="取消收藏" onPress={() => toggle("saveAlbum", String(track().albumID), false)} />
            </Item>
          </If>
          <If when={s.has("followArtist") && track().artistID}>
            <Item label={track().artist || "歌手"} icon="music">
              <Action text="关注歌手" onPress={() => toggle("followArtist", String(track().artistID), true)} />
              <Action text="取消关注" onPress={() => toggle("followArtist", String(track().artistID), false)} />
            </Item>
          </If>
          <If when={s.has("played")}>
            <Item label="播放历史" icon="history" last>
              <Action text="同步这一首" id="source-sync" onPress={() => s.confirm("同步这首歌的播放记录？",
                track().title, "同步", () => void s.act("played", { trackId: track().id }, "已记录到云端历史"))} />
            </Item>
          </If>
        </Card>
      </If>
      <If when={s.source()?.resolve || s.source()?.url}>
        <View style={inline}>
          <Action primary id="source-track-play" icon={pausing() ? "pause" : s.source()?.resolve ? "play" : "external"}
            text={current() ? pausing() ? "暂停" : "播放" : s.source()?.resolve ? "在本机播放" : "在官方页面打开"}
            onPress={() => current() ? player.toggle() : s.play([track()])} />
        </View>
      </If>
    </>
  }</If>;
}

export function Activity() {
  const app = useApp(), s = app.sources;
  const tab = () => s.page().tab;
  const data = () => s.data();
  const length = computed(() => {
    const d = data();
    return (d.songs ?? d.lists ?? d.comments ?? d.cloud ?? d.shows)?.length;
  });
  const page = pageWindow(() => length() ?? 0);
  return <>
    <If when={tab() === "track"}><TrackOptions /></If>
    <If when={tab() === "home"}><Discover /></If>
    <If when={tab() === "playlist" || tab() === "playlists"}><CloudHeader /></If>
    <If when={tab() === "shows"}>
      <Draft label="查找播客" submit="搜索" length={100} allowEmpty run={() => s.go({ tab: "shows", query: s.draft().trim() })} />
    </If>
    <If when={data().songs?.length}>
      <Heading text="曲目" count={data().songs?.length}>
        <If when={s.source()?.resolve}>
          <Action text="播放已加载曲目" icon="play" onPress={() => s.play(data().songs!)} />
        </If>
      </Heading>
      <Tracks rows={data().songs ?? []} offset={page.offset()} episode={tab() === "show"}
        editable={tab() === "playlist" && s.page().list?.owned && !s.page().list?.fixed} />
    </If>
    <If when={tab() === "comments"}><Comments rows={page.rows(data().comments)} /></If>
    <If when={tab() === "devices"}><Remote /></If>
    <If when={data().cloud?.length}><Cloud rows={page.rows(data().cloud)} /></If>
    <If when={data().lists?.length}><Collections lists={page.rows(data().lists)} /></If>
    <If when={data().shows?.length}><Shows rows={page.rows(data().shows)} /></If>
    <If when={length() === 0 && !s.busy() && !s.problem()}><Hint text="暂时没有内容。" /></If>
    <Pager page={page} loadMore={data().next !== undefined ? () => void s.reload(true) : undefined} />
  </>;
}
