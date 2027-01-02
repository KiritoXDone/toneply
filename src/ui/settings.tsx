import { appInfo, cleanup, computed, keymap, Scroll, signal, Text, View, type JSX } from "nsh";
import { ArtworkCache } from "toneply-native";
import { Window } from "nsh/desktop";
import { Dialog } from "nsh/base";
import { onDevice, linux, singleWindow } from "../desktopPlatform";
import { useApp } from "../store";
import { c, ellipsis, focusRing, hoverFill, Icon, IconButton, nums, Pill, row, Spacer, textLine, textSize, uiFont } from "./kit";
import { IconChoices, iconSetting } from "./brand";
import { PluginRepository } from "./repository";
import { ShortcutsSection } from "./shortcutsSettings";
import { resetDesktopPosition } from "../placement";

function Label(props: { text: string }) {
  return <Text role="header" style={{ ...uiFont, color: c().dim, fontSize: textSize(12), fontWeight: 600,
    paddingLeft: 3, paddingTop: 12, paddingBottom: 8 }}>{props.text}</Text>;
}

function Option(props: { text: string; children: JSX.Element; last?: boolean; detail?: string }) {
  return <View style={{ ...row, gap: 12, minHeight: 47, marginHorizontal: 15, paddingVertical: 8,
    borderBottomWidth: props.last ? 0 : 1, borderBottomColor: c().rule }}>
    <View style={{ flex: 1, gap: 3, minWidth: 0 }}>
      <Text style={{ ...uiFont, color: c().ink, fontSize: 14, fontWeight: 500 }}>{props.text}</Text>
      <If when={props.detail}><Text style={{ ...uiFont, color: c().dim, fontSize: textSize(12), lineHeight: textLine(12, 17) }}>{props.detail}</Text></If>
    </View>
    {props.children}
  </View>;
}

function Group(props: { children: JSX.Element }) {
  return <View style={{ backgroundColor: c().surface, borderWidth: 1, borderRadius: 12, borderColor: c().rule }}>
    {props.children}
  </View>;
}

function Switch(props: { id: string; text: string; checked: boolean; change: (next: boolean) => void; disabled?: boolean }) {
  return <View testID={props.id} accessible role="switch" accessibilityLabel={props.text}
        accessibilityState={{ checked: props.checked, disabled: props.disabled }} focusable={!props.disabled} class={focusRing() + " active:opacity-74"}
        onPress={() => { if (!props.disabled) props.change(!props.checked); }} hitSlop={4}
        style={{ width: 38, height: 23, padding: 2, borderRadius: 12, cursor: props.disabled ? "default" : "pointer",
          alignItems: props.checked ? "flex-end" : "flex-start", backgroundColor: props.checked ? c().hot : c().line }}>
        <View style={{ width: 19, height: 19, borderRadius: 10, backgroundColor: "#FFFFFF",
          boxShadow: "0 1px 2px #00000028" }} />
      </View>;
}

function Toggle(props: { id: string; text: string; checked: boolean; change: (next: boolean) => void; last?: boolean; detail?: string }) {
  return <Option text={props.text} detail={props.detail} last={props.last}>
    <Switch id={props.id} text={props.text} checked={props.checked} change={props.change} />
  </Option>;
}

function Stepper(props: { id: string; text: string; lower: string; higher: string; adjust: (d: number) => void;
  min: boolean; max: boolean; reset: () => void }) {
  return <View style={{ ...row, gap: 1 }}>
    <IconButton id={props.id + "-minus"} name="minus" label={props.lower} onPress={() => props.adjust(-1)}
      box={28} size={15} disabled={props.min} />
    <View role="button" accessibilityLabel="恢复默认" onPress={() => props.reset()} testID={props.id + "-reset"}
      accessible focusable style={{ width: 66, borderRadius: 6, paddingVertical: 5, cursor: "pointer" }}
      class={focusRing() + " " + hoverFill()}>
      <Text style={{ ...uiFont, ...nums, textAlign: "center", fontSize: 13, fontWeight: 600, color: c().accent }}>{props.text}</Text>
    </View>
    <IconButton id={props.id + "-plus"} name="add" label={props.higher} onPress={() => props.adjust(1)}
      box={28} size={15} disabled={props.max} />
  </View>;
}

// Mount in the selected item's scope. Removing that item or disabling its
// network access must dispose the extension's controls and subscriptions.
function ProviderSettings() {
  const settings = useApp().plugins.active()?.settings;
  if (!settings) return null;
  return settings({ c, row, Option, Pill });
}

function FallbackOrder() {
  const app = useApp(), plugins = app.plugins;
  const available = computed(() => [
    { key: "local", name: "本机音乐", active: true },
    ...plugins.fallbackProviders().map(source => ({
      key: source.key, name: source.name, active: plugins.isEnabled(source.key),
    })),
  ]);
  const selected = computed(() => {
    const custom = app.prefs().fallbackSources;
    const known = new Set(available().map(item => item.key));
    if (custom !== undefined) return custom.filter(key => known.has(key));
    return available().filter(item => item.active).map(item => item.key);
  });
  const ordered = computed(() => {
    const map = new Map(available().map(item => [item.key, item]));
    const first = selected().map(key => map.get(key)!).filter(Boolean);
    const chosen = new Set(selected());
    const rest = available().filter(item => !chosen.has(item.key));
    return [...first, ...rest];
  });
  function toggle(key: string, next: boolean) {
    const current = selected();
    const updated = next ? [...current.filter(k => k !== key), key] : current.filter(k => k !== key);
    app.change({ fallbackSources: updated });
  }
  function move(key: string, delta: -1 | 1) {
    const list = [...selected()];
    const index = list.indexOf(key);
    const next = index + delta;
    if (index < 0 || next < 0 || next >= list.length) return;
    [list[index], list[next]] = [list[next], list[index]];
    app.change({ fallbackSources: list });
  }
  return <View testID="fallback-order" style={{ marginHorizontal: 15, paddingVertical: 10, gap: 6,
    borderBottomWidth: app.online() && !!plugins.active()?.settings ? 1 : 0, borderBottomColor: c().rule }}>
    <View style={{ ...row, gap: 8 }}>
      <Text style={{ ...uiFont, fontSize: textSize(12), fontWeight: 600, color: c().dim }}>替补来源优先级</Text>
      <Spacer />
      <If when={app.prefs().fallbackSources !== undefined}>
        <Pill id="fallback-reset-order" text="恢复默认顺序" height={24} font={11}
          onPress={() => app.change({ fallbackSources: undefined })} />
      </If>
    </View>
    <Each of={ordered()} key={item => item.key}>{item => {
      const checked = () => selected().includes(item().key);
      const pos = () => selected().indexOf(item().key);
      return <View style={{ ...row, gap: 8, minHeight: 34, paddingVertical: 2 }}>
        <Switch id={"fallback-source-" + item().key} text={"允许" + item().name + "作为替补来源"}
          checked={checked()} change={next => toggle(item().key, next)} />
        <Text style={{ ...uiFont, ...ellipsis, flex: 1, minWidth: 0, fontSize: textSize(13), color: checked() ? c().ink : c().dim }}>
          {item().name + (item().active ? "" : " · 未启用")}
        </Text>
        <If when={checked()}>
          <IconButton id={"fallback-up-" + item().key} name="left" label={"上移" + item().name} size={13} box={24}
            disabled={pos() <= 0} style={{ transform: [{ rotate: "90deg" }] }}
            onPress={() => move(item().key, -1)} />
          <IconButton id={"fallback-down-" + item().key} name="left" label={"下移" + item().name} size={13} box={24}
            disabled={pos() < 0 || pos() >= selected().length - 1} style={{ transform: [{ rotate: "-90deg" }] }}
            onPress={() => move(item().key, 1)} />
        </If>
      </View>;
    }}</Each>
  </View>;
}

function Sources(props: { open: () => void }) {
  const app = useApp(), plugins = app.plugins;
  const trust = "签名插件与应用共享权限。独立音源在隔离环境中运行，按来源单独授权。";
  const empty = () => plugins.unavailable().length || plugins.damaged().length ? "无可用来源" : "未安装";
  return <>
    <View style={{ ...row, gap: 10, paddingVertical: 7 }}>
      <Text role="header" style={{ ...uiFont, color: c().dim, fontSize: textSize(12), fontWeight: 600, paddingLeft: 3 }}>音乐来源</Text>
      <Spacer />
      <If when={plugins.list().length}>
        <Pill id="manage-sources" text="管理来源" font={12} height={29}
          disabled={plugins.busy()} onPress={() => app.sources.open()} />
      </If>
      <Pill id="browse-plugins" text="插件仓库" icon="layers" font={12} height={29}
        disabled={plugins.busy()} primary onPress={props.open} />
      <Pill id="install-plugin" text="安装来源插件…" icon="add" font={12} height={29}
        disabled={plugins.busy()} onPress={() => void app.installSource()} />
    </View>
    <Group>
      <If when={plugins.list().length} else={
        <View style={{ marginHorizontal: 15, paddingVertical: 13, gap: 5, borderBottomWidth: 1, borderBottomColor: c().rule }}>
          <Text style={{ ...uiFont, fontSize: 14, fontWeight: 500, color: c().ink }}>{empty()}</Text>
          <Text style={{ ...uiFont, fontSize: textSize(12), lineHeight: textLine(12, 18), color: c().dim }}>{trust}</Text>
        </View>
      }>
        <Each of={plugins.list()} key={source => source.key}>{item =>
          <View style={{ ...row, minHeight: 59, gap: 12, marginHorizontal: 15, paddingVertical: 9,
            borderBottomWidth: 1, borderBottomColor: c().rule }}>
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <View style={{ ...row, gap: 6 }}>
                <Text style={{ ...uiFont, ...ellipsis, fontSize: 14, fontWeight: 600, color: c().ink, flexShrink: 1 }}>
                  {item().name}
                </Text>
                <Text style={{ ...uiFont, ...nums, ...ellipsis, maxWidth: 65, fontSize: textSize(11), color: c().dim }}>
                  {plugins.version(item().key)}
                </Text>
              </View>
              <Text style={{ ...uiFont, ...ellipsis, fontSize: textSize(12), color: c().dim }}>
                {plugins.isEnabled(item().key) ? "已启用" : "已停用"}
              </Text>
            </View>
            <If when={plugins.active() === item()} else={
              <Pill id={"choose-source-" + item().key} height={29} font={12}
                text={plugins.isEnabled(item().key) ? "浏览" : "启用并浏览"}
                disabled={plugins.busy()} onPress={() => app.chooseSource(item().key)} />
            }>
              <View style={{ backgroundColor: c().glow, paddingHorizontal: 12, borderRadius: 15,
                height: 29, justifyContent: "center" }}>
                <Text style={{ ...uiFont, fontSize: textSize(12), fontWeight: 600, color: c().accent }}>当前浏览</Text>
              </View>
            </If>
            <Switch id={"enable-source-" + item().key} text={"启用" + item().name}
              disabled={plugins.busy()} checked={plugins.isEnabled(item().key)}
              change={value => void app.enableSource(item().key, value)} />
            <Pill id={plugins.active() === item() ? "uninstall-plugin" : "uninstall-plugin-" + item().key}
              text="卸载" height={29} font={12} disabled={plugins.busy()}
              onPress={() => void app.uninstallSource(item().key)} />
          </View>
        }</Each>
      </If>
      <Toggle id="online" text="允许联网" checked={app.prefs().online}
        detail={plugins.list().length ? "关闭后暂停所有来源的联网，保留各自的启用状态。" :
          "打开插件仓库时读取官方目录。安装插件前会先征得确认。"}
        change={online => app.change({ online })} last={!plugins.list().length && (!app.online() || !plugins.active()?.settings)} />
      <If when={plugins.list().length}>
        <Toggle id="stream-fallback" text="灰歌 / 试听自动跨源替补" checked={app.prefs().streamFallback === true}
          detail="主来源无法播放或仅返回试听片段时，自动从本机曲库及其他已启用来源匹配完整音频。"
          change={streamFallback => app.change({ streamFallback })}
          last={app.prefs().streamFallback !== true && (!app.online() || !plugins.active()?.settings)} />
        <If when={app.prefs().streamFallback === true}><FallbackOrder /></If>
      </If>
      <Each of={plugins.list()} key={source => source.key}>{item =>
        <If when={app.online() && plugins.active() === item() && !!item().settings}><ProviderSettings /></If>
      }</Each>
    </Group>
    <If when={plugins.damaged().length}>
      <View style={{ marginTop: 7 }}>
        <Group>
          <Each of={plugins.damaged()} key={key => key}>{(key, index) =>
            <Option text="无法读取独立音源" detail={key()} last={index() === plugins.damaged().length - 1}>
              <Pill id={"remove-damaged-source-" + key()} text="移除" height={29} font={12}
                disabled={plugins.busy()} onPress={() => void app.removePackage(plugins.packageID(key()))} />
            </Option>
          }</Each>
        </Group>
      </View>
    </If>
    <If when={plugins.unavailable().length}>
      <View style={{ marginTop: 7 }}>
        <Group>
          <Each of={plugins.unavailable()} key={info => info.id}>{(item, index) =>
            <Option text={item().state === "incompatible" ? "版本不兼容" : "未能加载"}
              detail={item().id + "  ·  " + item().version} last={index() === plugins.unavailable().length - 1}>
              <Pill id={"remove-failed-plugin-" + item().id} text="移除" height={29} font={12}
                disabled={plugins.busy()} onPress={() => void app.removePackage(item().id)} />
            </Option>
          }</Each>
        </Group>
      </View>
    </If>
    <If when={plugins.notice()}>
      <Text testID="source-notice" role="status" accessibilityLiveRegion="polite"
        style={{ ...uiFont, fontSize: textSize(12), lineHeight: textLine(12, 18), color: c().dim, paddingHorizontal: 3, marginTop: 7 }}>
        {plugins.notice()}
      </Text>
    </If>
  </>;
}

function Options(props: { open: () => void }) {
  const app = useApp(), pref = app.prefs, p = app.player;
  const cleared = signal(false);
  let labelTimer: number | undefined;
  cleanup(() => clearTimeout(labelTimer));
  const theme = (value: "system" | "dark" | "light", name: string) => (
    <View testID={"scheme-" + value} role="radio" accessible focusable accessibilityLabel={name}
      accessibilityState={{ checked: pref().theme === value }} class={focusRing()}
      onPress={() => app.change({ theme: value })}
      style={{ height: 26, paddingHorizontal: 12, justifyContent: "center", alignItems: "center",
        borderRadius: 6, cursor: "pointer", backgroundColor: pref().theme === value ? c().surface : "transparent",
        boxShadow: pref().theme === value ? "0 1px 3px #0000001C" : undefined }}>
      <Text style={{ ...uiFont, color: pref().theme === value ? c().ink : c().dim, fontSize: textSize(13), fontWeight: 500 }}>{name}</Text>
    </View>
  );
  return <Scroll testID="options" style={{ flex: 1, minHeight: 0, backgroundColor: c().side }}
    contentStyle={{ paddingHorizontal: 25, paddingBottom: 28, paddingTop: 5 }}>
    <If when={app.diskError()}>
      <View testID="storage-notice" role="status" accessibilityLiveRegion="polite"
        style={{ marginTop: 12, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10, backgroundColor: c().glow }}>
        <Text style={{ ...uiFont, fontSize: 13, lineHeight: 19, color: c().ink }}>{app.diskError()}</Text>
      </View>
    </If>
    <Sources open={props.open} />
    <Label text="外观与播放" />
    <Group>
      <Option text="主题与搭配" detail="更换整套界面，或单独挑选喜欢的区域。">
        <Pill id="open-themes" text="挑选主题" icon="layers" height={29} font={12}
          onPress={() => app.themes.show()} />
      </Option>
      <Option text="主题">
        <View role="radiogroup" accessibilityLabel="主题"
          style={{ ...row, padding: 2, borderRadius: 8, backgroundColor: c().tint }}>
          {theme("system", "跟随系统")}{theme("light", "暖白")}{theme("dark", "深炭")}
        </View>
      </Option>
      <Option text={iconSetting}>
        <IconChoices />
      </Option>
      <Toggle id="auto-hide" text="播放时自动隐藏控制栏" checked={pref().autoHide} last
        change={autoHide => app.change({ autoHide })} />
    </Group>
    <Label text="歌词" />
    <Group>
      <Toggle id="translation" text="显示译文" checked={pref().translation} change={translation => app.change({ translation })} />
      <Option text="播放页字号">
        <Stepper id="size" text={pref().fontSize + " pt"} min={pref().fontSize <= 20} max={pref().fontSize >= 40}
          lower="减小字号" higher="增大字号" adjust={d => app.change({ fontSize: pref().fontSize + d })}
          reset={() => app.change({ fontSize: 28 })} />
      </Option>
      <If when={p.track()}>
        <Option text="当前歌曲的歌词时间" detail="正值提前，负值延后。点数值可复位。">
          <Stepper id="offset" text={(p.adjustment() > 0 ? "+" : "") + p.adjustment().toFixed(1) + " 秒"}
            min={p.adjustment() <= -10} max={p.adjustment() >= 10} lower="歌词延后" higher="歌词提前"
            adjust={d => app.align(p.adjustment() + d / 10)} reset={() => app.align(0)} />
        </Option>
      </If>
      <Toggle id="float-lyrics" text="桌面歌词" checked={app.desktop()} change={() => app.toggleDesktop()} last={!app.desktop()} />
      <If when={app.desktop()}>
        <Option text="桌面歌词窗口" last>
          <View style={{ ...row, gap: 8 }}>
            <Pill id="unpin" text={app.locked() ? "解锁" : "锁定"} height={28} font={12}
              onPress={() => app.locked.update(v => !v)} />
            <If when={!linux}><Pill id="recenter" text="重置位置" height={28} font={12} onPress={resetDesktopPosition} /></If>
          </View>
        </Option>
      </If>
    </Group>
    <Label text="本机存储" />
    <Group>
      <Option text="图片缓存" detail="释放内存中暂时不用的封面。" last>
        <Pill id="trim-images" height={28} font={12} text={cleared() ? "已释放" : "释放缓存"} disabled={cleared()}
          onPress={() => {
            ArtworkCache.releaseUnused();
            cleared.set(true);
            labelTimer = setTimeout(() => cleared.set(false), 1900);
          }} />
      </Option>
    </Group>
    <Text style={{ ...uiFont, fontSize: textSize(12), lineHeight: textLine(12, 19), color: c().dim, paddingHorizontal: 3, marginTop: 9 }}>
      {(app.diskError() ? "" : "喜欢、歌单和播放记录保存在" + onDevice + "。") +
        "本机文件只在本次运行中可用。播放时会创建临时副本，" +
        (singleWindow ? "播放器关闭后清理。" : "加载后释放。")}
    </Text>
    <ShortcutsSection />
    <Text style={{ ...uiFont, marginTop: 20, textAlign: "center", color: c().hint, fontSize: textSize(12) }}>Toneply   叠音    ·    {appInfo().version ?? "开发版"}</Text>
  </Scroll>;
}

export function PluginConfirmation() {
  const prompt = useApp().pluginPrompt()!;
  const cancel = () => prompt.finish(false);
  return <Dialog testID="plugin-confirmation" role="alertdialog" accessibilityLabel={prompt.title}
    accessibilityDescription={prompt.description} animation="none" onCancel={cancel}
    backdropTestID="plugin-confirmation-backdrop" backdropStyle={{ backgroundColor: "#12141266" }}
    style={{ width: "100%", height: "100%", padding: 24, alignItems: "center", justifyContent: "center",
      pointerEvents: "box-none" }}>
    <View testID="plugin-confirmation-card" style={{ ...uiFont, width: "100%", maxWidth: 448, maxHeight: "100%", flexShrink: 1,
        borderRadius: 20, borderWidth: 1, borderColor: c().rule, overflow: "hidden",
        backgroundColor: c().surface, boxShadow: "0 12px 50px #18181720" }}>
      <Scroll style={{ maxHeight: 280, flexShrink: 1 }} contentStyle={{ padding: 24, gap: 12 }}>
        <Text role="header" style={{ ...uiFont, fontSize: 20, fontWeight: 600, lineHeight: 28, color: c().ink }}>{prompt.title}</Text>
        <Text style={{ ...uiFont, fontSize: 14, color: c().text, lineHeight: 21 }}>{prompt.description}</Text>
      </Scroll>
      <View style={{ ...row, gap: 12, flexShrink: 0, paddingHorizontal: 24, paddingVertical: 18,
        backgroundColor: c().side, borderTopWidth: 1, borderTopColor: c().rule }}>
        <View style={{ flex: 1, alignItems: "stretch" }}>
          <Pill primary text={prompt.label} font={14} id="confirm-plugin-operation" onPress={() => prompt.finish(true)} />
        </View>
        <View style={{ flex: 1, alignItems: "stretch" }}>
          <Pill text="取消" font={14} id="cancel-plugin-operation" onPress={cancel} />
        </View>
      </View>
    </View>
  </Dialog>;
}

function SettingsPage() {
  const app = useApp();
  return <If when={app.repository()} else={<Options open={() => app.openRepository()} />}>
    <PluginRepository back={() => app.repository.set(undefined)} />
  </If>;
}

// The main window owns back navigation, keyboard handling and the modal.
export function WindowsSettings() {
  const app = useApp();
  return <View style={{ flex: 1, minHeight: 0, alignItems: "center", backgroundColor: c().side }}>
    <View style={{ flex: 1, minHeight: 0, width: "100%", maxWidth: 984 }}>
      <View style={{ ...row, gap: 8, paddingHorizontal: 25, paddingTop: 12, paddingBottom: 6, flexShrink: 0 }}>
        <If when={app.repository()}>
          <View role="button" accessible focusable testID="settings-breadcrumb" accessibilityLabel="返回设置"
            class={focusRing() + " hover:opacity-70"} onPress={() => app.back()}
            style={{ borderRadius: 6, cursor: "pointer" }}>
            <Text style={{ ...uiFont, color: c().dim, fontSize: 18, fontWeight: 600 }}>设置</Text>
          </View>
          <Icon name="right" color={c().dim} size={15} />
        </If>
        <Text role="header" style={{ ...uiFont, color: c().ink, fontSize: 18, fontWeight: 600 }}>
          {app.repository() ? "插件仓库" : "设置"}
        </Text>
      </View>
      <SettingsPage />
    </View>
  </View>;
}

function Settings() {
  const app = useApp(), repository = app.repository;
  cleanup(keymap.bind({ escape: () => {
    const pending = app.pluginPrompt();
    if (pending) pending.finish(false);
    else if (repository()) repository.set(undefined);
    else app.settings.set(false);
  } }, { scope: "window" }));
  return <SettingsPage />;
}

export function SettingsWindow() {
  const app = useApp();
  return <Window id="settings" title="Toneply 偏好设置" kind="normal" open={app.settings()}
    defaultSize={{ width: 550, height: 590 }} minSize={{ width: 490, height: 370 }}
    onModeChange={({ minimized }) => { if (minimized) app.plugins.active()?.account?.cancelScan?.(); }}
    onOpenChange={({ open }) => {
      app.settings.set(open);
      if (!open) {
        app.pluginPrompt()?.finish(false);
        app.repository.set(undefined);
      }
    }}>
    <Settings />
  </Window>;
}
