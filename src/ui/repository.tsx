import { cleanup, computed, effect, openUrl, Scroll, signal, Text, untracked, View } from "nsh";
import { FileDialog } from "nsh/desktop";
import { singleWindow } from "../desktopPlatform";
import { selectedPath } from "../local";
import { useApp } from "../store";
import {
  fetchOfficialRepository, openRepository, repositoryAction, RepositoryCompatibilityError,
  RepositoryNetworkError, type Listing,
} from "../pluginRepository";
import { readArtifact } from "../plugins";
import { c, center, ellipsis, height, Icon, IconButton, isDark, Pill, row, Spacer, textLine, textSize, uiFont } from "./kit";

const contributeURL = "https://github.com/Kindness-Net/toneply-plugins#提交插件";
const invalidLocal = "无法验证仓库。请选择完整、受信任的 .toneplyrepo 文件。";

function sizeLabel(bytes: number) {
  return bytes < 1024 ? bytes + " B" : Math.ceil(bytes / 1024) + " KB";
}

export function PluginRepository(props: { back: () => void }) {
  const app = useApp(), plugins = app.plugins;
  // The general preference applies even before there is a music source.
  const online = computed(() => app.ready() && app.prefs().online);
  const local = signal(false), rows = signal<Listing[]>([]);
  const reading = signal(false), hovering = signal(false), picking = signal(false);
  const status = signal(""), downloading = signal(""), retry = signal<Listing | undefined>();
  // The inline settings pane shares the main window with the player bar.
  const short = () => singleWindow && height() < 590;
  const disabled = () => reading() || picking() || plugins.busy();
  let live = true, request: AbortController | undefined;

  function stop() {
    request?.abort();
    request = undefined;
    reading.set(false);
    downloading.set("");
    retry.set(undefined);
    status.set("");
  }

  cleanup(() => {
    live = false;
    stop();
    rows.set([]);
    app.pluginPrompt()?.finish(false);
  });

  function current(token: AbortController) {
    return live && request === token && !token.signal.aborted;
  }

  async function load(path?: string) {
    stop();
    rows.set([]);
    local.set(path !== undefined);
    if (!local() && !online()) return;
    const token = request = new AbortController();
    reading.set(true);
    try {
      const listing = path !== undefined
        ? await openRepository(await readArtifact(path, "repository"))
        : await fetchOfficialRepository(token.signal);
      if (current(token)) rows.set(listing);
    } catch (error) {
      if (!current(token)) return;
      if (error instanceof RepositoryCompatibilityError) status.set(error.message);
      else if (local()) status.set(invalidLocal);
      else if (error instanceof RepositoryNetworkError) status.set("无法连接官方仓库。请重试，或从本机安装。");
      else status.set("无法验证官方仓库。请重新获取目录。");
    } finally {
      if (current(token)) reading.set(false);
    }
  }

  // A main-window drop may replace this page while it is still mounted.
  // Changes to other preferences must never trigger a refresh.
  let page: ReturnType<typeof app.repository>;
  effect(() => {
    const next = app.repository();
    const allowed = online();
    untracked(() => {
      if (!next) { stop(); return; }
      if (next !== page) {
        page = next;
        void load(next.path);
      } else if (!local()) {
        if (!allowed) app.pluginPrompt()?.finish(false);
        void load();
      }
    });
  });

  async function openLocal() {
    if (plugins.busy() || picking()) return;
    const scope = page;
    picking.set(true);
    try {
      const path = await FileDialog.openFile({
        title: "打开本地插件仓库", buttonLabel: "打开",
        filters: [{ name: "Toneply 插件仓库", extensions: ["toneplyrepo"] }],
      });
      if (path && live && page === scope) void load(path);
    } catch {
      if (live && page === scope) status.set("无法选择仓库文件。请重试。");
    } finally { picking.set(false); }
  }

  function refresh() {
    if (!disabled() && online()) void load();
  }

  function cancel() {
    if (!downloading() && !reading()) return;
    stop();
    status.set(rows().length ? "已取消下载。" : "已取消读取目录。");
  }

  async function single(path?: string) {
    if (plugins.busy() || picking()) return;
    stop();
    const scope = page;
    await app.installSource(path, !!path);
    if (live && page === scope) status.set(plugins.notice());
  }

  function drop(uris: string[], links: string[]) {
    hovering.set(false);
    if (plugins.busy() || picking()) return;
    const path = !links.length && uris.length === 1 && /^file:/i.test(uris[0]) ? selectedPath(uris[0]) : undefined;
    if (path && /\.(?:nshpkg|toneplysource)$/i.test(path)) void single(path);
    else if (path && /\.toneplyrepo$/i.test(path)) void load(path);
    else {
      stop();
      rows.set([]);
      local.set(true);
      status.set(invalidLocal);
    }
  }

  async function contribute() {
    const scope = page;
    try { if ((await openUrl(contributeURL)).opened) return; } catch {}
    if (live && page === scope) status.set("无法在浏览器中打开投稿说明。");
  }

  function action(item: Listing) { return repositoryAction(item, plugins.installedPackage(item.key)); }

  async function install(item: Listing) {
    const mode = action(item);
    if (disabled() || !rows().includes(item) || (mode !== "install" && mode !== "update")) return;
    const remote = !local();
    if (remote && !online()) return;
    stop();
    const token = request = new AbortController(), scope = page;
    const valid = () => current(token) && app.repository() === scope && app.settings() &&
      (!remote || online()) && action(item) === mode;
    const label = mode === "update" ? "更新" : "安装";
    const old = mode === "update" ? plugins.installedPackage(item.key)?.version : "";
    await plugins.install(async () => {
      // Local bytes are already present. Check them before asking for consent.
      // The remote listing is signed separately so no package is fetched yet.
      let bytes: Uint8Array | undefined;
      if (!remote) {
        try { bytes = await item.packageBytes(token.signal); }
        catch (error) {
          if (!(error instanceof RepositoryCompatibilityError)) throw error;
          if (valid()) status.set(error.message);
          return;
        }
      }
      if (!valid()) return;
      const domains = item.hosts.length ? "\n网络域名\n" + item.hosts.join("、") : "";
      const version = old && old !== item.version ? old + " → " + item.version : item.version;
      const accepted = await app.confirmPlugin(label + "「" + item.name + "」" + version + "？",
        "插件与应用共享运行权限。\n" + sizeLabel(item.size) + " · " + item.grants + domains +
        "\n\n" + app.installNotice(item.key), remote ? "下载并" + label : label);
      if (!accepted || !valid()) return;
      if (bytes) return bytes;
      downloading.set(item.key);
      status.set("正在下载并验证" + item.name + "…");
      try {
        const verified = await item.packageBytes(token.signal);
        if (!valid()) return;
        status.set("正在" + label + item.name + "…");
        return verified;
      } catch (error) {
        if (valid()) {
          if (error instanceof RepositoryCompatibilityError) status.set(error.message);
          else if (error instanceof RepositoryNetworkError) {
            status.set("下载失败。请重试，或从本机安装。");
            retry.set(item);
          } else status.set("无法验证插件包。请刷新目录后重试。");
        }
      } finally {
        if (current(token)) downloading.set("");
      }
    }, valid);
    if (current(token)) {
      const message = plugins.notice();
      if (!message) return;
      const activated = plugins.active()?.key === item.key && action(item) === "current";
      const hint = singleWindow
        ? (app.online() ? "返回首页即可浏览曲库。" : "可在设置中开启联网。")
        : (app.online() ? "返回主窗口即可浏览曲库。" : "可在偏好设置中开启联网。");
      status.set(activated ? message + hint : message);
    }
  }

  function Entry(p: { item: Listing }) {
    const item = p.item, current = () => plugins.active()?.key === item.key;
    const state = () => action(item);
    const available = () => state() === "install" || state() === "update";
    const text = () => {
      if (downloading() === item.key) return "下载中…";
      switch (state()) {
        case "install": return "安装";
        case "update": return "更新";
        case "newer": return "已有新版";
        case "repair": return "需要移除";
        case "incompatible": return "不兼容";
        default:
          if (current()) return "浏览中";
          return plugins.isEnabled(item.key) ? "浏览" : "启用";
      }
    };
    const capability = item.playback === "native" ? "原生播放" : "仅浏览";
    return <View style={{ ...row, gap: 13, paddingHorizontal: 15, paddingVertical: short() ? 7 : 12,
      backgroundColor: c().surface, borderColor: c().rule, borderWidth: 1, borderRadius: 12 }}>
      <View style={{ flex: 1, minWidth: 0, gap: short() ? 2 : 5 }}>
        <View style={{ ...row, gap: 8, flexWrap: "wrap" }}>
          <Text style={{ ...uiFont, ...ellipsis, color: c().ink, fontSize: 15, fontWeight: 600, flexShrink: 1 }}>{item.name}</Text>
          <Text style={{ ...uiFont, fontSize: textSize(12), color: c().dim }}>{item.version}</Text>
          <Text style={{ ...uiFont, fontSize: textSize(12), color: c().dim }}>{sizeLabel(item.size)}</Text>
          <Text style={{ ...uiFont, fontSize: textSize(11), color: item.playback === "native" ? c().accent : c().dim }}>{capability}</Text>
        </View>
        <Text style={{ ...uiFont, fontSize: textSize(13), lineHeight: textLine(13, 18), color: c().text }}>{item.summary}</Text>
        <Text style={{ ...uiFont, fontSize: textSize(12), lineHeight: textLine(12, 16), color: c().dim }}>{item.grants}</Text>
        <If when={state() === "repair"}>
          <Text style={{ ...uiFont, fontSize: textSize(12), lineHeight: textLine(12, 17), color: c().ink }}>
            {singleWindow ? "请先在设置中移除未能加载的插件。" : "请先在偏好设置移除未能加载的插件。"}
          </Text>
        </If>
      </View>
      <Pill id={"repository-" + item.key} text={text()} primary={available()}
        disabled={disabled() || (!available() && (state() !== "current" || current()))}
        font={13} height={31} onPress={() => {
          if (available()) void install(item);
          else if (state() === "current") { app.chooseSource(item.key); props.back(); }
        }} />
    </View>;
  }

  function Signature() {
    const green = () => isDark() ? "#78C5A1" : "#247358";
    return <>
      <Icon name="check" color={green()} size={15} />
      <Text style={{ ...uiFont, fontSize: textSize(12), color: green() }}>目录签名已验证</Text>
      <Text style={{ ...uiFont, fontSize: textSize(12), color: c().dim }}>{rows().length + " 个音乐来源"}</Text>
    </>;
  }

  function Empty() {
    const offline = () => !local() && !online();
    const title = () => reading() ? (local() ? "正在验证本地仓库…" : "正在获取官方目录…")
      : offline() ? "当前处于离线模式" : local() ? "从本机打开插件仓库" : "尚未载入官方目录";
    const detail = () => local() || offline() ? "选择或拖入 .toneplyrepo、.nshpkg 或 .toneplysource 文件，即可离线安装。"
      : "仅获取目录，确认安装后才会下载插件。";
    return <View style={{ ...center, paddingHorizontal: 24, paddingVertical: short() ? 18 : 32, gap: 13,
      borderRadius: 15, backgroundColor: c().surface, borderWidth: 1, borderColor: c().rule }}>
      <Icon name={local() ? "folder" : "cloud"} color={c().accent} size={32} />
      <View style={{ ...center, gap: 5 }}>
        <Text style={{ ...uiFont, color: c().ink, fontSize: 17, fontWeight: 600 }}>{title()}</Text>
        <Text style={{ ...uiFont, color: c().dim, fontSize: textSize(13), lineHeight: textLine(13, 20), textAlign: "center" }}>{detail()}</Text>
      </View>
      <If when={reading()} else={
        <If when={!local()}>
          <If when={offline()} else={
            <Pill id="retry-repository" text="重试" primary disabled={disabled()} height={32} onPress={refresh} />
          }>
            <Pill id="repository-online" text="开启在线并刷新" primary disabled={disabled()} height={32}
              onPress={() => app.change({ online: true })} />
          </If>
        </If>
      }>
        <Pill id="cancel-repository" text="取消" height={30} onPress={cancel} />
      </If>
    </View>;
  }

  return <View style={{ flex: 1, minHeight: 0, backgroundColor: c().side,
    borderWidth: 1, borderColor: hovering() ? c().accent : "transparent" }} testID="plugin-repository"
    onFileDragEnter={() => hovering.set(true)} onFileDragLeave={() => hovering.set(false)}
    onFileDrop={e => drop(e.uris, e.links)}>
    <If when={!singleWindow}>
      <View style={{ ...row, paddingHorizontal: 18, paddingTop: 10, gap: 6 }}>
        <IconButton name="left" id="back-settings" label="返回偏好设置" onPress={props.back} />
        <Text role="header" style={{ fontSize: 18, color: c().ink, fontWeight: 600 }}>插件仓库</Text>
        <Spacer />
        <IconButton name="refresh" id="refresh-repository" label="刷新官方仓库" size={17}
          disabled={disabled() || !online()} onPress={refresh} />
      </View>
    </If>
    <View style={{ ...row, paddingHorizontal: 24, minHeight: 37, gap: 6 }}>
      <Text style={{ ...uiFont, color: c().ink, fontSize: textSize(13), fontWeight: 600 }}>
        {local() ? "本地仓库" : "Kindness-Net 官方仓库"}
      </Text>
      <If when={rows().length}><Signature /></If>
      <Spacer />
      <If when={local()}>
        <Pill id="official-repository" text="返回官方仓库" disabled={disabled()} height={26}
          font={12} onPress={() => void load()} />
      </If>
      <If when={singleWindow}>
        <IconButton name="refresh" id="refresh-repository" label="刷新官方仓库" size={17}
          disabled={disabled() || !online()} onPress={refresh} />
      </If>
    </View>
    <If when={!!status()}>
      <View style={{ ...row, paddingHorizontal: 24, paddingBottom: 9, gap: 8 }}>
        <Text role="status" testID="repository-status" accessibilityLiveRegion="polite"
          style={{ ...uiFont, flex: 1, color: c().ink, lineHeight: textLine(13, 18), fontSize: textSize(13) }}>{status()}</Text>
        <If when={!!downloading()}>
          <Pill id="cancel-download" text="取消下载" height={28} font={12} onPress={cancel} />
        </If>
        <If when={retry()}>
          <Pill id="retry-download" text="重试" height={28} font={12} disabled={disabled()}
            onPress={() => { const item = retry(); if (item) void install(item); }} />
        </If>
      </View>
    </If>
    <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ paddingHorizontal: 24, gap: short() ? 4 : 8, paddingBottom: 20 }}>
      <If when={rows().length} else={<Empty />}>
        <Each of={rows()} key={item => item.key + ":" + item.build}>{item => <Entry item={item()} />}</Each>
      </If>
      <View style={{ ...row, flexWrap: "wrap", gap: 7, marginTop: 4 }}>
        <Pill id="local-plugin" text="从本机安装插件…" height={29} font={12} icon="add" disabled={picking() || plugins.busy()}
          onPress={() => void single()} />
        <Pill id="open-repository" text="打开本地仓库…" height={29} font={12} icon="folder" disabled={picking() || plugins.busy()}
          onPress={() => void openLocal()} />
        <Spacer />
        <Pill id="contribute-plugin" text="提交插件" height={29} font={12} icon="external"
          onPress={() => void contribute()} />
      </View>
      <Text testID="repository-trust" style={{ ...uiFont, color: c().dim, fontSize: textSize(12), lineHeight: textLine(12, 18) }}>
        NSH 插件与应用共享运行权限。请仅安装可信插件，启用前核对所需权限。
      </Text>
    </Scroll>
  </View>;
}
