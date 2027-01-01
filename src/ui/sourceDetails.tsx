import { computed, Text, View } from "nsh";
import { trackSource, clock } from "../media";
import { useApp } from "../store";
import { grantNames, requested } from "../sourceData";
import { c, center, Cover, ellipsis, Icon, row, uiFont } from "./kit";
import { Action, Card, Heading, Hint, inline, Item, short } from "./sourceKit";

export function Overview() {
  const app = useApp(), s = app.sources;
  const profile = () => s.session()?.profile();
  const source = () => s.source();
  const browsable = () => !!(source()?.catalog?.charts || source()?.catalog?.recommendations ||
    source()?.catalog?.searchSongs || source()?.catalog?.searchCollections);
  const capabilities = computed(() => {
    const src = source(), catalog = src?.catalog;
    return [
      (catalog?.searchSongs || catalog?.searchCollections) && "曲库搜索",
      catalog?.suggest && "搜索建议", catalog?.charts && "榜单", catalog?.recommendations && "推荐",
      src?.resolve && "授权播放", src?.url && !src.resolve && "官方页面播放", src?.lyrics && "同步歌词",
      src?.findLyrics && "歌词匹配", src?.findCover && "封面匹配", src?.qualities?.length && "音质选择",
      src?.actions?.playlists && "云端歌单", src?.actions?.comments && "评论",
      src?.actions?.fm && "私人 FM", src?.actions?.shows && "播客", src?.actions?.devices && "远程设备",
    ].filter(Boolean).join("   ·   ");
  });
  return <>
    <View style={{ padding: 19, gap: 15, backgroundColor: c().surface, borderRadius: 16, borderWidth: 1, borderColor: c().rule }}>
      <View style={{ ...row, gap: 13 }}>
        <View style={{ ...center, width: 45, height: 45, borderRadius: 14, backgroundColor: c().glow }}>
          <Icon name={s.session()?.portable ? "layers" : "cloud"} size={24} color={c().accent} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ ...uiFont, ...ellipsis, fontWeight: 600, color: c().ink, fontSize: 18 }}>{s.tr(source()?.name ?? s.key(), "name")}</Text>
          <Hint lines={1} text={(s.session()?.portable ? "独立音源" : "NSH 签名插件") +
            "  ·  " + app.plugins.version(s.key()) + "  ·  " + s.key()} />
        </View>
        <Action text={s.enabled() ? "停用" : "启用"} id="source-toggle" primary={!s.enabled()}
          disabled={app.plugins.busy()} onPress={() => s.toggle(!s.enabled())} />
      </View>
      <If when={source()?.description}><Hint text={s.tr(source()?.description ?? "")} lines={4} /></If>
      <If when={s.enabled()}>
        <View style={inline}>
          <If when={browsable()}>
            <Action id="source-browse" primary text="在主窗浏览" icon="switchSource" onPress={() => s.browse()} />
          </If>
          <If when={s.has("home")}><Action id="source-discover" primary={!browsable()}
            text={browsable() ? "预览发现" : "发现音乐"} icon="compass" onPress={() => s.go({ tab: "home" })} /></If>
          <Action text="权限与设置" id="source-manage" icon="prefs" onPress={() => s.go({ tab: "settings" })} />
        </View>
      </If>
    </View>
    <If when={s.enabled() && (source()?.account || source()?.settings || s.has("profile") || s.has("signIn"))}>
      <Heading text="账号" />
      <Card>
        <Item label={profile()?.name || (s.session()?.connected() ?
            app.music.status(s.key()) === "guest" ? "访客" : "已连接" : "未登录")} icon="server" last
          detail={[profile()?.membership, profile()?.bio].filter(Boolean).join(" · ") || "每个来源单独连接"}>
          <If when={source()?.settings}>
            <Action text="连接设置" id="source-account-settings" onPress={() => s.accountSettings()} />
          </If>
          <If when={!s.session()?.connected() && s.has("signIn")}>
            <Action text="登录" id="source-login" primary disabled={!s.ready()}
              onPress={() => void s.act("signIn", {}, "已连接此来源")} />
          </If>
          <If when={s.session()?.connected() && s.has("signOut")}>
            <Action text="退出登录" id="source-logout" onPress={() => s.confirm("退出此账号？",
              "将结束「" + (source()?.name ?? s.key()) + "」的会话，其他来源不受影响。", "退出登录",
              () => void s.act("signOut", {}, "已退出此账号"))} />
          </If>
        </Item>
      </Card>
    </If>
    <If when={capabilities()}>
      <Heading text="提供的功能" />
      <Hint text={capabilities()} />
    </If>
    <If when={s.enabled() && s.ownTrack()}><Target /></If>
    <If when={s.enabled() && s.source()?.findLyrics && !s.ownTrack() && app.player.track()}>
      <View style={inline}><Action text="为正在播放的曲目匹配歌词" onPress={() => s.go({ tab: "match" })} /></View>
    </If>
    <If when={!s.enabled()}><Hint text="启用后，才会将它纳入搜索和播放。已有的歌单与队列保持不变。" /></If>
  </>;
}

export function Target() {
  const app = useApp(), s = app.sources;
  const current = () => app.player.track();
  const different = () => !!current() && current()!.id !== s.focus()?.id &&
    (s.page().tab === "match" || trackSource(current()!) === s.key());
  return <If when={s.focus()}>{track =>
    <View style={{ ...row, gap: 11, paddingHorizontal: 13, paddingVertical: 11, backgroundColor: c().card, borderRadius: 12 }}>
      <Cover track={track()} size={39} />
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text style={{ ...uiFont, ...ellipsis, color: c().ink, fontWeight: 600, fontSize: 14 }}>{track().title}</Text>
        <Hint lines={1} text={(current()?.id !== track().id ? "已选曲目" : app.player.playing() ? "正在播放" : "当前曲目") +
          "  ·  " + track().artist} />
      </View>
      <If when={different()} else={<If when={s.page().tab === "overview"}>
        <Action text="曲目选项" onPress={() => s.go({ tab: "track" })} />
      </If>}>
        <Action text="切到当前曲目" id="source-current" onPress={() => {
          const change = () => s.open(s.key(), s.page().tab);
          if (s.draft()) s.confirm("切换曲目？", "尚未发送的内容会被清除。", "切换", change);
          else change();
        }} />
      </If>
    </View>
  }</If>;
}

export function SourceSettings() {
  const app = useApp(), s = app.sources;
  const grants = computed(() => s.source() ? requested(s.source()!) : []);
  const options = () => s.source()?.options ?? [];
  return <>
    <Heading text="运行权限" />
    <Hint text={s.session()?.portable ? "独立运行。只授予你需要的权限，更新后需要重新授权。" :
      "NSH 签名插件与应用共享运行权限。下方开关仅控制由播放器代办的操作。"} />
    <If when={grants().length} else={<Hint text="此来源未申请额外的代办权限。" />}>
      <Card>
        <Each of={grants()} key={key => key}>{(grant, index) =>
          <Item label={grantNames[grant()]} detail={s.session()?.allows(grant()) ? "已允许" : "未允许"}
            last={index() === grants().length - 1}>
            <Action id={"source-grant-" + grant()} text={s.session()?.allows(grant()) ? "撤销" : "允许"}
              onPress={() => s.grant(grant(), !s.session()?.allows(grant()))} />
          </Item>
        }</Each>
      </Card>
    </If>
    <Each of={s.source()?.permissions?.network?.slice() ?? []}>{rule =>
      <Hint text={rule().methods.join(" / ") + "   " + rule().host + rule().pathPrefix} />
    }</Each>
    <If when={options().length}>
      <Heading text="来源偏好" />
      <Each of={options()} key={item => item.id}>{option =>
        <Card>
          <View style={{ paddingVertical: 14, gap: 10 }}>
            <Text style={{ ...uiFont, color: c().ink, fontSize: 14 }}>{s.tr(option().title)}</Text>
            <View style={inline}>
              <Each of={option().choices} key={item => item.id}>{choice =>
                <Action text={short(s.tr(choice().title))} selected={choice().id === (s.data().options?.[option().id] ?? option().initial)}
                  id={"source-option-" + option().id + "-" + choice().id} disabled={!s.has("setSetting") || !s.ready()}
                  onPress={() => void s.act("setSetting", { key: option().id, value: choice().id }, "已保存来源偏好")} />
              }</Each>
            </View>
          </View>
        </Card>
      }</Each>
    </If>
    <Heading text="本机安装" />
    <Card>
      <Item last label={"构建 " + s.session()?.policy().build} detail="可在应用设置中管理插件仓库和卸载来源。">
        <Action text="管理安装" onPress={() => app.go({ page: "settings" })} />
      </Item>
    </Card>
  </>;
}

export function Quality() {
  const app = useApp(), s = app.sources, p = app.player;
  const playing = () => !!p.track() && trackSource(p.track()!) === s.key();
  const choices = () => s.source()?.qualities ?? [];
  const facts = computed(() => {
    const d = p.streamInfo(), excerpt = p.excerpt();
    if (!d || !playing()) return "";
    return [d.live ? "直播" : excerpt ? "试听 " + clock(excerpt.start) + " – " + clock(excerpt.end) : "",
      d.format?.toUpperCase(), d.bitrate ? Math.round(d.bitrate / 1000) + " kbps" : "",
      d.sampleRate ? d.sampleRate / 1000 + " kHz" : "", d.bitDepth ? d.bitDepth + " bit" : ""].filter(Boolean).join("   ·   ");
  });
  return <>
    <If when={playing()}>
      <Card><Item label={p.track()?.title ?? ""} detail={facts() || "播放后显示实际音频信息"} last icon="music" /></Card>
    </If>
    <Heading text="此来源的首选音质" />
    <Hint text="可用音质以曲目和账号授权为准。选择新档位后，会从当前进度重新加载。" />
    <Card>
      <Item label="自动" detail="由来源选择合适的音质" last={!choices().length}>
        <Action text={s.session()?.policy().quality ? "选择" : "已选择"} id="source-quality-auto"
          selected={!s.session()?.policy().quality} onPress={() => s.quality()} />
      </Item>
      <Each of={choices()} key={q => q.id}>{(q, index) =>
        <Item label={s.tr(q().label)} detail={q().lossless ? "无损" : undefined} last={index() === choices().length - 1}>
          <Action id={"source-quality-" + q().id} text={s.session()?.policy().quality === q().id ? "已选择" : "选择"}
            selected={s.session()?.policy().quality === q().id} onPress={() => s.quality(q().id)} />
        </Item>
      }</Each>
    </Card>
  </>;
}

export function Match() {
  const app = useApp(), s = app.sources, p = app.player;
  return <>
    <Target />
    <Hint text="仅为所选版本查找，匹配结果仅在本次播放有效。导入本机歌词可覆盖当前显示的歌词。" />
    <If when={p.track() && s.focus()?.id === p.track()?.id} else={<Hint accent text="请先在播放器中选择一首歌。" />}>
      <If when={s.session()?.allows("enrich")} else={
        <View style={inline}><Action primary text="设置匹配权限" onPress={() => s.go({ tab: "settings" })} /></View>
      }>
        <Card>
          <If when={s.source()?.findLyrics}>
            <Item label="同步歌词" detail={p.lyricSource() ? "来自 " + app.plugins.name(p.lyricSource()) : "按歌名、歌手、专辑和时长匹配"} last={!s.source()?.findCover}>
              <If when={s.canUndo()}><Action text="还原" onPress={() => s.undoLyrics()} /></If>
              <Action text="查找歌词" id="source-find-lyrics" onPress={() => s.match("lyrics")} />
            </Item>
          </If>
          <If when={s.source()?.findCover}>
            <Item label="专辑封面" detail={s.cover() ? "来自 " + app.plugins.name(s.cover()?.source) : "不修改本机文件"} last>
              <If when={s.cover()}><Action text="还原" onPress={() => s.undoCover()} /></If>
              <Action text="查找封面" id="source-find-cover" onPress={() => s.match("cover")} />
            </Item>
          </If>
        </Card>
      </If>
    </If>
  </>;
}
