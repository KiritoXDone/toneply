import { cleanup, computed, signal, Text, View } from "nsh";
import { Input, Radio, RadioGroup } from "nsh/base";
import { useApp } from "../store";
import type { ThemeManifest } from "../themes/catalog";
import { areas, choicesFor, isHex, mountable, names, supplier, used, type Area } from "../themes/mix";
import { Slot } from "../themes/render";
import { c, center, ellipsis, focusRing, height, hoverFill, Icon, IconButton, nums, Pill, row, Spacer, textLine, textSize, uiFont } from "./kit";
import { ThemeArt } from "./themeArt";

const heading = () => ({ ...uiFont, fontSize: 15, fontWeight: 600, color: c().ink } as const);
const hint = () => ({ ...uiFont, fontSize: textSize(12), lineHeight: textLine(12, 18), color: c().dim });
const divider = () => ({ borderTopWidth: 1, borderTopColor: c().rule });
const builtin = (id: string) => id === "needle" || id === "tape";
const compact = () => height() < 675;
const artHeight = () => compact() ? 92 : 106;

function Choice(p: { id: string; label: string; checked: boolean; select: () => void; disabled?: boolean }) {
  return <Radio testID={p.id} checked={p.checked} disabled={p.disabled} onChange={() => p.select()}
    class={p.disabled ? "" : focusRing() + " " + (p.checked ? "" : hoverFill(c().tint))}
    accessibilityLabel={p.label} style={{ ...center, height: 29, borderRadius: 8, paddingHorizontal: 12,
      maxWidth: 158, backgroundColor: p.checked ? c().glow : c().card, cursor: p.disabled ? "default" : "pointer" }}>
    <Text style={{ ...uiFont, ...ellipsis, maxWidth: "100%", color: p.checked ? c().accent : c().text,
      fontWeight: p.checked ? 600 : 500, fontSize: textSize(13) }}>{p.label}</Text>
  </Radio>;
}

function CoverChoice(p: { theme: ThemeManifest }) {
  const t = useApp().themes;
  const selected = () => t.draft().base === p.theme.id;
  const tint = computed(() => {
    const { insert, light } = choicesFor(t.draft(), p.theme);
    if (p.theme.id === "tape") return insert === "bay" ? "#208488" : insert === "accent" ? t.draft().accent : "";
    if (p.theme.id === "waterline") return light === "ice" ? "#84CEFF" : light === "amber" ? "#F2B84B" : "";
    return t.draft().accent;
  });
  return <Radio testID={"theme-select-" + p.theme.id} accessibilityLabel={p.theme.name} checked={selected()}
    onChange={() => t.select(p.theme.id)} class={focusRing() + " hover:opacity-90 active:opacity-75"}
    style={{ flex: 1, minWidth: 0, borderRadius: 13, cursor: "pointer", gap: 7 }}>
    <View style={{ padding: 3, borderWidth: 2, borderRadius: 14,
      borderColor: selected() ? c().accent : "transparent" }}>
      <View style={{ borderRadius: 9, overflow: "hidden" }}>
        <ThemeArt id={p.theme.id} accent={tint()} height={artHeight()} />
      </View>
      <If when={selected()}>
        <View style={{ ...center, position: "absolute", top: 10, right: 10, width: 21, height: 21, borderRadius: 11,
          backgroundColor: c().hot, borderColor: "#FFFFFFEF", borderWidth: 1.5, pointerEvents: "none" }}>
          <Icon name="check" color="#FFFFFF" size={13} weight={3} />
        </View>
      </If>
    </View>
    <View style={{ ...row, paddingHorizontal: 6, gap: 7 }}>
      <Text style={{ ...heading(), ...ellipsis, flexShrink: 1 }}>{p.theme.name}</Text>
      <Text style={{ ...hint(), ...ellipsis, flexShrink: 1 }}>{builtin(p.theme.id) ? "内置" : p.theme.author}</Text>
    </View>
  </Radio>;
}

function Gallery() {
  const t = useApp().themes;
  const full = computed(() => t.installed().filter(m => m.slots.includes("shell")));
  const current = computed(() => full().find(m => m.id === t.draft().base) ?? full()[0]);
  const page = signal<number>();
  const last = () => Math.ceil(full().length / 3) - 1;
  const index = () => Math.min(last(), page() ?? Math.floor(full().indexOf(current()) / 3));
  const visible = computed(() => full().slice(index() * 3, index() * 3 + 3));
  return <View style={{ gap: compact() ? 8 : 12 }}>
    <View style={{ ...row, gap: 8 }}>
      <Text role="header" style={heading()}>主主题</Text>
      <Text style={{ ...hint(), ...ellipsis, flex: 1 }}>切换后，所有区域会重新跟随主主题</Text>
      <If when={last() > 0}>
        <IconButton name="left" label="上一组主题" id="theme-prev" size={15} box={26}
          disabled={!index()} onPress={() => page.set(index() - 1)} />
        <Text style={{ ...hint(), ...nums }}>{index() + 1 + " / " + (last() + 1)}</Text>
        <IconButton name="right" label="下一组主题" id="theme-next" size={15} box={26}
          disabled={index() === last()} onPress={() => page.set(index() + 1)} />
      </If>
    </View>
    <RadioGroup accessibilityLabel="主主题" axis="horizontal" style={{ ...row, alignItems: "stretch", gap: 12,
      marginHorizontal: -5 }}>
      <Each of={visible()} key={m => m.id}>{theme => <CoverChoice theme={theme()} />}</Each>
      <If when={visible().length < 3}>
        <View testID="theme-discover" role="button" accessible accessibilityLabel="浏览在线主题" focusable
          class={focusRing() + " hover:opacity-90 active:opacity-75"} onPress={() => t.show("store")}
          style={{ flex: 1, borderRadius: 13, paddingTop: 5, gap: 12, cursor: "pointer" }}>
          <View style={{ marginHorizontal: 5, borderRadius: 9, overflow: "hidden" }}>
            <ThemeArt id="waterline" height={artHeight()} />
          </View>
          <View style={{ ...row, gap: 6, marginLeft: 6 }}>
            <Text style={heading()}>浏览在线主题</Text><Icon name="arrow" color={c().dim} size={15} />
          </View>
        </View>
      </If>
      <If when={visible().length === 1}><Spacer /></If>
    </RadioGroup>
    <View style={{ ...row, gap: 10, minHeight: compact() ? 23 : 27 }}>
      <Text style={{ ...hint(), ...ellipsis, flex: 1 }}>{current().summary}</Text>
      <If when={!builtin(current().id)}>
        <Text style={{ ...hint(), ...nums }}>{"v" + current().version}</Text>
        <Pill id={"theme-remove-" + current().id} text="移除" icon="delete" height={27} font={12}
          disabled={t.busy()} onPress={() => void t.remove(current().id)} />
      </If>
    </View>
  </View>;
}

function Parts() {
  const t = useApp().themes;
  const parts = computed(() => t.installed().filter(m => !m.slots.includes("shell")));
  return <Each of={parts()} key={m => m.id}>{item => {
    const slots = () => areas.filter(area => item().slots.includes(area));
    const count = () => slots().filter(name => t.draft().regions[name] === item().id).length;
    const all = () => count() === slots().length;
    return <View style={{ ...row, ...divider(), gap: 12, paddingVertical: 12 }}>
      <View style={{ width: 80, borderRadius: 7, overflow: "hidden" }}>
        <ThemeArt id={item().id} height={50} />
      </View>
      <View style={{ flex: 1, gap: 3, minWidth: 0 }}>
        <Text style={{ ...heading(), ...ellipsis }}>{item().name + "  ·  " + item().version}</Text>
        <Text style={{ ...hint(), ...ellipsis }}>{"仅替换" + slots().map(name => names[name]).join("、")}</Text>
      </View>
      <Pill id={"theme-select-" + item().id} text={all() ? "取消搭配" : count() ? "全部搭配" : "加入搭配"}
        selected={all()} font={12} height={29} onPress={() => all() ? t.unfollow(item().id) : t.select(item().id)} />
      <IconButton name="delete" id={"theme-remove-" + item().id} label={"移除" + item().name}
        size={15} box={28} disabled={t.busy()} onPress={() => t.remove(item().id)} />
    </View>;
  }}</Each>;
}

const colors = [
  ["朱红", "#DA4429"], ["杏橙", "#CC7232"], ["松绿", "#32815B"], ["湖青", "#18858C"],
  ["靛蓝", "#4966BE"], ["藤紫", "#8A5FB6"], ["玫瑰", "#C44970"],
] as const;

function Accent(p: { invalid: (value: boolean) => void }) {
  const t = useApp().themes;
  const input = signal<string>();
  const value = () => input() ?? t.draft().accent;
  const bad = () => !!value() && !isHex(value());
  cleanup(() => p.invalid(false));
  function choose(accent: string) {
    input.set(undefined);
    p.invalid(false);
    t.patch({ accent });
  }
  function edit(value: string) {
    input.set(value);
    p.invalid(bad());
    if (!bad()) t.patch({ accent: value });
  }
  return <View style={{ ...divider(), gap: 8, paddingVertical: compact() ? 12 : 18 }}>
    <View style={{ ...row, gap: 15, flexWrap: "wrap" }}>
      <Text role="header" style={{ ...heading(), width: 78 }}>强调色</Text>
      <RadioGroup accessibilityLabel="强调色" axis="horizontal" style={{ ...row, gap: 10 }}>
        <Choice id="theme-accent-default" label="默认" checked={!value()} select={() => choose("")} />
        <Each of={colors} key={entry => entry[1]}>{entry => {
          const hex = () => entry()[1], selected = () => value().toUpperCase() === hex();
          return <Radio testID={"theme-accent-" + hex().slice(1)} accessibilityLabel={entry()[0]} checked={selected()}
            class={focusRing() + " hover:opacity-80"} onChange={() => choose(hex())}
            style={{ ...center, width: 30, height: 30, borderRadius: 15, borderWidth: 1.5,
              borderColor: selected() ? hex() : "transparent", cursor: "pointer" }}>
            <View style={{ ...center, width: 22, height: 22, borderRadius: 11, backgroundColor: hex() }}>
              <If when={selected()}><Icon name="check" size={14} color="#FFFFFF" weight={2.6} /></If>
            </View>
          </Radio>;
        }}</Each>
      </RadioGroup>
      <Spacer />
      <View style={{ ...row, gap: 8, paddingHorizontal: 10, borderWidth: 1, borderRadius: 8, backgroundColor: c().surface,
        borderColor: bad() ? c().accent : c().line }} class={focusRing() + " focus-within:!border-[" + c().accent + "]"}>
        <View style={{ width: 15, height: 15, borderRadius: 5, backgroundColor: t.draft().accent || c().accent,
          borderWidth: 0.5, borderColor: "#00000026" }} />
        <Input testID="theme-accent" accessibilityLabel="自定义强调色" placeholder="#RRGGBB" maxLength={7}
          autoCorrect={false} spellCheck={false} value={value()} onChange={e => edit(e.value)}
          style={{ ...uiFont, ...nums, color: c().ink, placeholderColor: c().hint, caretColor: c().accent,
            width: 79, padding: 0, backgroundColor: "transparent", fontSize: 13, height: 31 }} />
      </View>
    </View>
    <If when={bad()}>
      <Text role="status" style={{ ...hint(), color: c().accent, textAlign: "right" }}>请输入 # 和六位十六进制色值</Text>
    </If>
  </View>;
}

function ThemeSettings(p: { theme: ThemeManifest }) {
  const t = useApp().themes;
  const choices = computed(() => choicesFor(t.draft(), p.theme));
  const keys = () => p.theme.shortcuts?.map(item => item.key.toUpperCase() + "  " + item.label).join("    ");
  return <View style={{ ...divider(), paddingVertical: compact() ? 12 : 16, gap: compact() ? 8 : 11 }}>
    <View style={{ ...row, gap: 14 }}>
      <Text role="header" style={{ ...heading(), ...ellipsis, flexShrink: 1 }}>{p.theme.name + " · 专属设置"}</Text>
      <Spacer />
      <If when={keys()}><Text style={{ ...hint(), ...ellipsis, flexShrink: 1, maxWidth: "64%" }}>{keys()}</Text></If>
    </View>
    <Each of={p.theme.options ?? []} key={option => option.key}>{option =>
      <View style={{ ...row, gap: 13 }}>
        <Text style={{ ...uiFont, ...ellipsis, fontSize: textSize(13), color: c().text, width: 102 }}>{option().label}</Text>
        <RadioGroup accessibilityLabel={option().label} style={{ ...row, flex: 1, gap: 7, flexWrap: "wrap" }}>
          <Each of={option().choices} key={item => item.value}>{(item, index) =>
            <Choice id={"theme-option-" + p.theme.id + "-" + option().key + "-" + index()}
              label={item().label} checked={choices()[option().key] === item().value}
              select={() => t.option(p.theme.id, option().key, item().value)} />
          }</Each>
        </RadioGroup>
      </View>
    }</Each>
    <If when={p.theme.slots.includes("settings")}>
      <View style={{ maxHeight: 180, overflow: "hidden", borderRadius: 10 }}>
        <Slot name="settings" themeId={p.theme.id} />
      </View>
    </If>
  </View>;
}

export function Appearance(p: { invalid: (value: boolean) => void }) {
  const t = useApp().themes;
  const extras = computed(() => used(t.draft(), t.installed()).filter(m =>
    m.options?.length || m.shortcuts?.length || m.slots.includes("settings")));
  const overrides = () => Object.keys(t.draft().regions).length;
  return <>
    <Gallery />
    <View style={{ height: compact() ? 9 : 14 }} />
    <Accent invalid={p.invalid} />
    <Parts />
    <Each of={extras()} key={m => m.id + "@" + m.version}>{m => <ThemeSettings theme={m()} />}</Each>
    <View style={{ ...divider(), ...row, paddingTop: 16, gap: 14 }}>
      <Text style={heading()}>区域搭配</Text>
      <Text style={{ ...hint(), flex: 1 }}>{overrides() ? overrides() + " 个区域已单独指定" : "所有区域跟随主主题"}</Text>
      <Pill text="单独调整" id="theme-customize" icon="layers" font={12} height={30} onPress={() => t.show("regions")} />
    </View>
    <Each of={t.broken()} key={id => id}>{id =>
      <View style={{ ...row, gap: 9, marginTop: 16 }}>
        <Icon name="warn" size={16} color={c().accent} />
        <Text style={{ ...hint(), flex: 1 }}>{id() + " 无法读取。可移除后重新安装。"}</Text>
        <Pill id={"theme-remove-broken-" + id()} text="移除" height={28} font={12}
          disabled={t.busy()} onPress={() => void t.remove(id())} />
      </View>
    }</Each>
  </>;
}

function Region(p: { area: Area }) {
  const t = useApp().themes;
  const enabled = () => mountable(t.draft(), p.area, t.installed());
  const sources = computed(() => t.installed().filter(m => m.slots.includes(p.area)));
  const selected = () => t.draft().regions[p.area];
  const owner = () => supplier(t.draft(), p.area, t.installed());
  return <View style={{ ...row, ...divider(), gap: 14, minHeight: 47, paddingVertical: 8 }}>
    <Text style={{ ...uiFont, fontSize: 14, fontWeight: 500, width: 101, color: enabled() ? c().ink : c().dim }}>
      {names[p.area]}
    </Text>
    <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
      <RadioGroup accessibilityLabel={names[p.area]} style={{ ...row, gap: 7, flexWrap: "wrap", opacity: enabled() ? 1 : 0.46 }}>
        <Choice id={"theme-region-" + p.area + "-follow"} label="跟随主主题" checked={!selected()}
          disabled={!enabled()} select={() => t.region(p.area)} />
        <Each of={sources()} key={m => m.id}>{m =>
          <Choice id={"theme-region-" + p.area + "-" + m().id} label={m().name}
            checked={selected() === m().id} disabled={!enabled()} select={() => t.region(p.area, m().id)} />
        }</Each>
      </RadioGroup>
      <If when={!enabled()}><Text style={hint()}>当前主界面没有为此区域预留位置</Text></If>
    </View>
    <If when={enabled() && !selected() && owner().id !== t.draft().base}>
      <Text style={hint()}>由落针补齐</Text>
    </If>
  </View>;
}

export function Regions() {
  const t = useApp().themes;
  return <>
    <View style={{ ...row, gap: 12, paddingBottom: 14 }}>
      <Text style={{ ...hint(), flex: 1 }}>单独选择每个区域的主题。主主题没有提供的区域由落针补齐。</Text>
      <Pill id="theme-follow-all" text="全部跟随主主题" icon="refresh" height={29} font={12}
        disabled={!Object.keys(t.draft().regions).length} onPress={() => t.select(t.draft().base)} />
    </View>
    <Each of={areas} key={area => area}>{area => <Region area={area()} />}</Each>
  </>;
}
