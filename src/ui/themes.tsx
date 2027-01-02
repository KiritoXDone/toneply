import { computed, Scroll, signal, Text, View, type InputRef } from "nsh";
import { Dialog, Input, Tab, Tabs } from "nsh/base";
import { mainCaptionHeight, mainToolbarHeight } from "../desktopPlatform";
import { shortcutHint } from "../shortcuts";
import { useApp } from "../store";
import { themeUpdate, type ThemeListing } from "../themes/catalog";
import { available, names, type SavedMix } from "../themes/mix";
import {
  c, center, ellipsis, focusRing, height, Icon, IconButton, isDark, nums, Pill, row, Spacer, textLine, textSize, uiFont,
} from "./kit";
import { Appearance, Regions } from "./themeAppearance";
import { ThemeArt } from "./themeArt";

const pages = [
  ["appearance", "主题外观"], ["regions", "区域搭配"], ["mixes", "我的搭配"], ["store", "在线主题"],
] as const;
const label = () => ({ ...uiFont, fontSize: 14, fontWeight: 600, color: c().ink } as const);
const note = () => ({ ...uiFont, color: c().dim, fontSize: textSize(12), lineHeight: textLine(12, 18) });
const rule = () => ({ borderTopWidth: 1, borderTopColor: c().rule });

function SavedRow(p: { entry: SavedMix; index: number; editing: boolean; toggle: (edit: boolean) => void }) {
  const t = useApp().themes;
  const missing = computed(() => available(p.entry.mix, t.installed()).missing);
  const summary = () => {
    if (missing().length) return "缺少主题 · " + missing().join("、");
    const base = t.installed().find(m => m.id === p.entry.mix.base);
    const count = Object.keys(p.entry.mix.regions).length;
    return base?.name + (count ? "  ·  单独指定了 " + count + " 个区域" : "  ·  全部跟随主主题");
  };
  const edit = signal("");
  function rename() {
    const value = edit().trim();
    if (!value) return;
    t.rename(p.index, value);
    if (t.saved()[p.index]?.name === value) p.toggle(false);
  }
  return <View style={{ ...row, ...rule(), gap: 10, minHeight: 68, paddingVertical: 10 }}>
    <View style={{ width: 84, borderRadius: 7, overflow: "hidden" }}>
      <ThemeArt id={p.entry.mix.base} accent={p.entry.mix.accent} height={42} />
    </View>
    <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: p.entry.mix.accent || c().accent }} />
    <If when={p.editing} else={<>
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <Text style={{ ...label(), ...ellipsis }}>{p.entry.name}</Text>
        <Text style={{ ...note(), ...ellipsis }}>{summary()}</Text>
      </View>
      <Pill id={"theme-recall-" + p.index} text="载入搭配" height={30} font={12} onPress={() => t.recall(p.index)} />
      <Pill id={"theme-rename-" + p.index} text="改名" height={30} font={12}
        onPress={() => { edit.set(p.entry.name); p.toggle(true); }} />
      <IconButton id={"theme-forget-" + p.index} name="delete" size={16} label={"删除搭配 " + p.entry.name}
        onPress={() => t.forget(p.index)} />
    </>}>
      <NameInput id="theme-rename-input" value={edit()} change={value => edit.set(value)} submit={rename} autoFocus />
      <Pill id="theme-rename-save" text="完成" height={30} font={12} disabled={!edit().trim()} onPress={rename} />
      <Pill id="theme-rename-cancel" text="取消" height={30} font={12} onPress={() => p.toggle(false)} />
    </If>
  </View>;
}

function NameInput(p: { id: string; value: string; change: (value: string) => void; submit: () => void; autoFocus?: boolean }) {
  let input: InputRef | undefined;
  return <View style={{ ...row, flex: 1, minWidth: 0, paddingHorizontal: 12, backgroundColor: c().surface,
    borderRadius: 9, borderWidth: 1, borderColor: c().line }}
    class={"focus-within:!border-[" + c().accent + "]"}>
    <Input ref={node => { input = node; }} testID={p.id} autoFocus={p.autoFocus}
      accessibilityLabel="搭配名称" placeholder="给这套搭配取个名字" spellCheck={false} autoCorrect={false}
      maxLength={40} value={p.value} onChange={e => p.change(e.value)}
      onSubmit={() => { input?.blur(); p.submit(); }}
      style={{ ...uiFont, flex: 1, minWidth: 0, height: 33, padding: 0, fontSize: 14,
        color: c().ink, caretColor: c().accent, placeholderColor: c().hint, backgroundColor: "transparent" }} />
  </View>;
}

function Mixes() {
  const t = useApp().themes, name = signal(""), editing = signal<SavedMix>();
  function save() {
    if (t.busy() || !name().trim()) return;
    t.save(name());
    if (t.saved()[0]?.name === name().trim()) name.set("");
  }
  return <View style={{ gap: 15 }}>
    <View style={{ ...row, gap: 10 }}>
      <Text role="header" style={label()}>保存当前搭配</Text>
      <Text style={{ ...note(), ...nums }}>{t.saved().length + " / 8"}</Text>
      <Spacer />
      <Pill id="theme-import-mix" icon="folder" text="导入搭配…" height={29} font={12}
        disabled={t.busy()} onPress={() => void t.importMix()} />
      <Pill id="theme-export-mix" icon="external" text="导出当前搭配…" height={29} font={12}
        disabled={t.busy()} onPress={() => void t.exportMix()} />
    </View>
    <View style={{ ...row, gap: 10 }}>
      <NameInput id="theme-mix-name" value={name()} change={value => name.set(value)} submit={save} />
      <Pill id="theme-save" text="保存搭配" selected disabled={t.busy() || !name().trim()} onPress={save} />
    </View>
    <Text style={note()}>搭配文件只保存各区域的主题、配色和选项。导入后可先预览，再决定是否应用。</Text>
    <If when={t.saved().length} else={
      <View style={{ ...center, ...rule(), gap: 11, paddingVertical: 50 }}>
        <Icon name="layers" color={c().dim} size={28} weight={1.4} />
        <Text style={label()}>还没有保存的搭配</Text>
        <Text style={note()}>把常用的组合存到这里，随时切换。</Text>
      </View>
    }>
      <View>
        <Each of={t.saved()} key={entry => entry.name}>{(entry, index) =>
          <SavedRow entry={entry()} index={index()} editing={editing() === entry()}
            toggle={edit => editing.set(edit ? entry() : undefined)} />
        }</Each>
      </View>
    </If>
  </View>;
}

function StoreEntry(p: { item: ThemeListing }) {
  const t = useApp().themes;
  const theme = () => p.item.manifest;
  const installed = () => t.installed().find(m => m.id === theme().id);
  const state = () => themeUpdate(theme(), installed());
  const action = () => ({ install: "安装", update: "更新", current: "已安装", newer: "本机版本较新" })[state()];
  const version = () => (state() === "update" ? installed()!.version + " → " : "") + theme().version;
  const scope = () => {
    const slots = theme().slots;
    if (slots.includes("shell")) return;
    const part = slots.includes("lyrics") ? "lyrics" : slots.find(slot => slot !== "settings");
    return part ? "局部 · " + names[part] : "局部";
  };
  return <View style={{ ...row, ...rule(), paddingVertical: 15, gap: 17 }}>
    <View style={{ width: 128, borderRadius: 9, overflow: "hidden" }}>
      <ThemeArt id={theme().id} height={theme().id === "afterglow" ? 80 : 64} />
    </View>
    <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
      <View style={{ ...row, gap: 9 }}>
        <Text style={{ ...label(), ...ellipsis, fontSize: 16, flexShrink: 1 }}>{theme().name}</Text>
        <If when={scope()}>
          <Text style={{ ...note(), color: isDark() ? "#F4AB71" : "#974522", fontWeight: 600 }}>{scope()}</Text>
        </If>
        <Text style={{ ...note(), ...nums }}>{version()}</Text>
      </View>
      <Text style={{ ...note(), ...ellipsis }}>{theme().author + "  ·  " + Math.ceil(p.item.size / 1024) + " KiB"}</Text>
      <Text style={{ ...uiFont, color: c().text, fontSize: 13, lineHeight: 19 }}>{theme().summary}</Text>
    </View>
    <Pill id={"theme-store-" + theme().id} text={action()} height={31} font={13}
      primary={state() === "install" || state() === "update"}
      disabled={t.busy() || state() === "current" || state() === "newer"} onPress={() => t.install(p.item)} />
  </View>;
}

function Store() {
  const app = useApp(), t = app.themes;
  const online = () => app.prefs().online;
  const verified = () => online() && t.listings();
  const green = () => isDark() ? "#80CFA6" : "#226F53";
  function refresh() {
    if (!online()) app.change({ online: true });
    void t.refresh();
  }
  return <View style={{ gap: 12 }}>
    <View style={{ ...row, gap: 7 }}>
      <Text role="header" style={label()}>Kindness-Net 官方主题仓库</Text>
      <If when={verified()}>
        <Icon name="check" color={green()} size={15} weight={2.2} />
        <Text style={{ ...note(), color: green() }}>目录签名已验证</Text>
      </If>
      <Spacer />
      <If when={t.busy()} else={
        <If when={verified()}>
          <Pill id="theme-refresh" icon="refresh" text="刷新" height={29} font={12} onPress={refresh} />
        </If>
      }>
        <Pill id="theme-abort" text="取消请求" height={29} font={12} onPress={() => t.offline()} />
      </If>
    </View>
    <If when={verified()} else={
      <View style={{ ...center, ...rule(), gap: 12, paddingVertical: 46 }}>
        <Icon name="cloud" color={c().accent} size={33} weight={1.5} />
        <Text style={{ ...label(), fontSize: 17 }}>
          {!online() ? "当前处于离线模式" : t.busy() ? "正在获取并验证目录…" : "尚未载入主题目录"}
        </Text>
        <Text style={note()}>{online() ? "可以重新获取目录，或从本机安装主题。" : "允许 Toneply 联网后即可浏览，确认安装时才下载主题包。"}</Text>
        <If when={!t.busy()}>
          <Pill id={online() ? "theme-refresh" : "theme-online"} text={online() ? "重新获取目录" : "允许联网并获取目录"}
            height={33} primary onPress={refresh} />
        </If>
      </View>
    }>
      <View>
        <Each of={t.listings() ?? []} key={entry => entry.manifest.id}>{item => <StoreEntry item={item()} />}</Each>
      </View>
      <Text style={note()}>确认后才下载主题包。安装前会再次核对文件内容和版本。</Text>
    </If>
  </View>;
}

function Workspace() {
  const t = useApp().themes;
  const invalid = signal(false);
  const compact = () => height() < 675;
  const disabled = () => t.busy() || (t.tab() === "appearance" && invalid());
  return <>
    <View style={{ ...row, gap: 13, paddingHorizontal: 26, paddingTop: compact() ? 13 : 19, paddingBottom: compact() ? 6 : 9 }}>
      <Text role="header" style={{ ...uiFont, fontSize: 22, fontWeight: 700, color: c().ink }}>主题与搭配</Text>
      <Spacer />
      <Pill id="theme-import-package" text="从本机安装…" icon="add" height={30} font={12} disabled={t.busy()}
        onPress={() => void t.importPackage()} />
      <IconButton id="theme-close" label="关闭主题与搭配" name="close" size={17} box={30} onPress={() => t.close()} />
    </View>
    <View style={{ paddingHorizontal: 25, borderBottomWidth: 1, borderBottomColor: c().rule }}>
      <Tabs accessibilityLabel="主题设置" orientation="horizontal" style={{ ...row, height: 43, gap: 23 }}
        indicatorStyle={{ height: 2.5, borderRadius: 2, bottom: 0, backgroundColor: c().accent }}>
        <Each of={pages} key={page => page[0]}>{page =>
          <Tab testID={"theme-tab-" + page()[0]} selected={t.tab() === page()[0]} accessibilityLabel={page()[1]}
            onPress={() => t.show(page()[0])}
            class={focusRing() + " hover:opacity-72"}
            style={{ ...center, paddingHorizontal: 3, height: 32, borderRadius: 5, cursor: "pointer" }}>
            <Text style={{ ...uiFont, color: t.tab() === page()[0] ? c().ink : c().dim,
              fontWeight: t.tab() === page()[0] ? 600 : 500, fontSize: 14 }}>{page()[1]}</Text>
          </Tab>
        }</Each>
      </Tabs>
    </View>
    <Each of={[t.tab()]} key={tab => tab}>{tab =>
      <Scroll testID="theme-content" style={{ flex: 1, minHeight: 0 }}
        contentStyle={{ paddingHorizontal: 28, paddingTop: compact() ? 14 : 20, paddingBottom: 24 }}>
        <If when={tab() === "appearance"}><Appearance invalid={value => invalid.set(value)} /></If>
        <If when={tab() === "regions"}><Regions /></If>
        <If when={tab() === "mixes"}><Mixes /></If>
        <If when={tab() === "store"}><Store /></If>
      </Scroll>
    }</Each>
    <If when={t.status() || t.busy()}>
      <Text testID="theme-status" accessibilityLiveRegion="polite" role="status"
        style={{ ...uiFont, color: c().text, fontSize: 13, lineHeight: 18, paddingHorizontal: 28,
          paddingVertical: 8, numberOfLines: 2, textOverflow: "ellipsis", backgroundColor: c().glow }}>
        {t.status() || "正在处理，请稍候…"}
      </Text>
    </If>
    <View style={{ ...row, ...rule(), flexShrink: 0, paddingHorizontal: 26, paddingVertical: compact() ? 12 : 16, gap: 11,
      backgroundColor: c().side }}>
      <Pill id="theme-restore" text="恢复落针" icon="refresh" height={31} font={12} bg="transparent"
        onPress={() => t.reset()} />
      <If when={shortcutHint(useApp().prefs().shortcuts, "resetTheme")}>
        <Text style={{ ...note(), ...nums }}>{shortcutHint(useApp().prefs().shortcuts, "resetTheme")}</Text>
      </If>
      <Spacer />
      <Pill id="theme-preview" text="预览" width={86} disabled={disabled()} bg={c().surface} onPress={() => t.tryOn()} />
      <Pill id="theme-apply" text="应用" width={91} disabled={disabled()} primary onPress={() => t.apply()} />
    </View>
  </>;
}

function Panel() {
  const t = useApp().themes;
  return <Dialog testID="theme-dialog" accessibilityLabel={t.prompt()?.title ?? "主题与搭配"}
    role={t.prompt() ? "alertdialog" : "dialog"} accessibilityDescription={t.prompt()?.detail}
    animation="none" autoFocus={false} closeOnBackdropPress={false} closeOnEscape={false} onCancel={() => t.close()}
    backdropTestID="theme-backdrop" backdropStyle={{ backgroundColor: isDark() ? "#070908A1" : "#15181657" }}
    style={{ ...center, width: "100%", height: "100%", paddingHorizontal: 18, paddingTop: Math.max(mainCaptionHeight, 16),
      paddingBottom: 16, pointerEvents: "box-none" }}>
    <View testID="theme-panel" desktop={{ windowDrag: false }}
      style={{ ...uiFont, width: "100%", maxWidth: t.prompt() ? 470 : 760, minHeight: 0, flexShrink: 1,
        height: t.prompt() ? undefined : "100%", maxHeight: 650, backgroundColor: c().paper, borderWidth: 1,
        borderColor: c().rule, borderRadius: 21, overflow: "hidden", boxShadow: "0 16px 56px #10120E40" }}>
      <If when={t.prompt()} else={<Workspace />}>{prompt =>
        <View testID="theme-confirm" style={{ padding: 26, gap: 16, flexShrink: 1 }}>
          <Scroll style={{ maxHeight: 260, flexShrink: 1 }} contentStyle={{ gap: 12 }}>
            <Text role="header" style={{ ...label(), fontSize: 19, lineHeight: 26 }}>{prompt().title}</Text>
            <Text style={{ ...uiFont, color: c().text, fontSize: 14, lineHeight: 22 }}>{prompt().detail}</Text>
          </Scroll>
          <View style={{ ...row, gap: 12, paddingTop: 6 }}>
            <Spacer />
            <Pill id="theme-dismiss" text="取消" width={86} onPress={() => t.dismiss()} />
            <Pill id="theme-accept" text={prompt().label} primary onPress={() => prompt().approve()} />
          </View>
        </View>
      }</If>
    </View>
  </Dialog>;
}

export function ThemeStudio() {
  const t = useApp().themes;
  return <If when={t.panel()}><Panel /></If>;
}

export function PreviewRail() {
  const app = useApp(), t = app.themes;
  const name = () => t.installed().find(m => m.id === t.preview()?.base)?.name ?? "落针";
  return <If when={t.preview() && !t.panel()}>
    <View style={{ position: "absolute", left: 0, right: 0, top: mainToolbarHeight + 24,
      alignItems: "center", pointerEvents: "box-none", zIndex: 48 }}>
      <View testID="theme-rail" desktop={{ windowDrag: false }} style={{ ...row, gap: 8, maxWidth: "95%",
        paddingLeft: 16, paddingRight: 9, paddingVertical: 9, backgroundColor: c().surface, borderRadius: 17,
        borderWidth: 1, borderColor: c().rule, boxShadow: "0 4px 22px #15181535" }}>
        <Icon name="layers" size={17} color={c().accent} />
        <Text style={{ ...label(), ...ellipsis, maxWidth: 150, flexShrink: 1 }}>{"预览 · " + name()}</Text>
        <View style={{ width: 1, height: 19, marginHorizontal: 3, backgroundColor: c().line }} />
        <Pill id="theme-look-home" text="首页" font={12} height={30}
          selected={!app.immersive() && app.browse.route().page === "home"} onPress={() => t.look("home")} />
        <Pill id="theme-look-player" text="播放页" font={12} height={30} selected={app.immersive()}
          onPress={() => t.look("player")} />
        <Pill id="theme-edit" text="继续搭配" font={12} height={30} onPress={() => t.edit()} />
        <Pill id="theme-cancel" text="放弃  Esc" font={12} height={30} bg="transparent" onPress={() => t.cancel()} />
        <Pill id="theme-apply" text="应用" font={13} height={32} primary onPress={() => t.apply()} />
      </View>
    </View>
  </If>;
}
