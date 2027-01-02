import { Input } from "nsh/base";
import { signal, Text, View, type InputRef, type JSX } from "nsh";
import { useApp } from "../store";
import { c, ellipsis, Icon, Pill, row, textLine, textSize, uiFont } from "./kit";
import type { Glyph } from "./glyphs";

export const inline = { ...row, gap: 8, flexWrap: "wrap", minWidth: 0 } as const;
export const short = (label: string, limit = 21) => {
  const chars = Array.from(label);
  return chars.length > limit ? chars.slice(0, limit - 1).join("") + "…" : label;
};

export function Heading(p: { text: string; count?: number; children?: JSX.Element }) {
  return <View style={{ ...row, gap: 8, paddingTop: 9, paddingBottom: 4 }}>
    <Text role="header" style={{ ...uiFont, ...ellipsis, flexShrink: 1, fontSize: 15, fontWeight: 600, color: c().ink }}>{p.text}</Text>
    <If when={p.count !== undefined}>
      <Text style={{ ...uiFont, color: c().dim, fontSize: textSize(12) }}>{String(p.count)}</Text>
    </If>
    <View style={{ flex: 1 }} />
    {p.children}
  </View>;
}

export function Hint(p: { text: string; accent?: boolean; lines?: number }) {
  return <Text style={{ ...uiFont, color: p.accent ? c().accent : c().dim, fontSize: textSize(13), lineHeight: textLine(13, 20),
    numberOfLines: p.lines, textOverflow: "ellipsis", minWidth: 0 }}>{p.text}</Text>;
}

export function Card(p: { children: JSX.Element }) {
  return <View style={{ paddingHorizontal: 16, borderWidth: 1, borderColor: c().rule,
    backgroundColor: c().surface, borderRadius: 14, minWidth: 0 }}>{p.children}</View>;
}

export function Item(p: { label: string; detail?: string; icon?: Glyph; lead?: JSX.Element;
  last?: boolean; children?: JSX.Element; lines?: number }) {
  return <View style={{ ...row, gap: 12, minHeight: 54, paddingVertical: 11,
    borderBottomWidth: p.last ? 0 : 1, borderBottomColor: c().rule }}>
    {p.lead}
    <If when={p.icon}><Icon name={p.icon!} size={18} color={c().dim} /></If>
    <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
      <Text style={{ ...uiFont, ...ellipsis, fontSize: 14, fontWeight: 500, color: c().ink }}>{p.label}</Text>
      <If when={p.detail}><Hint text={p.detail!} lines={p.lines ?? 2} /></If>
    </View>
    {p.children}
  </View>;
}

export function Action(p: { text: string; id?: string; onPress: () => void; primary?: boolean;
  selected?: boolean; disabled?: boolean; icon?: Glyph }) {
  const s = useApp().sources;
  return <Pill id={p.id} text={p.text} height={30} font={12} icon={p.icon} primary={p.primary} selected={p.selected}
    disabled={s.busy() || !!p.disabled} onPress={p.onPress} />;
}

export function Draft(p: { label: string; submit: string; run: () => void; allowEmpty?: boolean; length?: number }) {
  const s = useApp().sources;
  let input: InputRef | undefined;
  const disabled = () => s.busy() || (!p.allowEmpty && !s.draft().trim());
  const send = () => { if (!disabled()) { input?.blur(); p.run(); } };
  return <View style={{ ...row, gap: 9 }}>
    <View style={{ ...row, flex: 1, minWidth: 0, paddingHorizontal: 13, borderWidth: 1, borderColor: c().line,
      backgroundColor: c().surface, borderRadius: 10 }} class={"focus-within:!border-[" + c().accent + "]"}>
      <Input ref={ref => { input = ref; }} testID="source-text" accessibilityLabel={p.label}
        placeholder={p.label} spellCheck={false} autoCorrect={false} maxLength={p.length ?? 240}
        value={s.draft()} onChange={e => s.draft.set(e.value)} onSubmit={send}
        style={{ ...uiFont, flex: 1, minWidth: 0, height: 36, padding: 0, fontSize: 14,
          color: c().ink, caretColor: c().accent, placeholderColor: c().hint, backgroundColor: "transparent" }} />
    </View>
    <Action text={p.submit} id="source-submit" primary={!disabled()} disabled={disabled()} onPress={send} />
  </View>;
}

export const pageSize = 24;

// A discovery section presents its tracks followed by its collections.
// Keep their original arrays intact so playback uses the absolute index.
export function pageWindow(count: () => number) {
  const index = signal(0);
  const total = () => Math.max(1, Math.ceil(count() / pageSize));
  const current = () => Math.min(index(), total() - 1);
  const offset = () => current() * pageSize;
  function rows<T>(items: T[] = [], preceding = 0) {
    const start = offset() - preceding;
    return items.slice(Math.max(0, start), Math.max(0, start + pageSize));
  }
  return {
    total, current, offset, rows,
    previous: () => index.set(Math.max(0, current() - 1)),
    next: () => index.set(Math.min(total() - 1, current() + 1)),
  };
}

export function Pager(p: { page: ReturnType<typeof pageWindow>; loadMore?: () => void }) {
  return <If when={p.page.total() > 1 || p.loadMore}>
    <View style={{ ...inline, justifyContent: "center" }}>
      <If when={p.page.current() > 0}><Action text="上一页" onPress={p.page.previous} /></If>
      <If when={p.page.total() > 1}><Hint text={p.page.current() + 1 + " / " + p.page.total()} /></If>
      <If when={p.page.current() + 1 < p.page.total()} else={
        <If when={p.loadMore}><Action text="加载更多" id="source-next" onPress={() => p.loadMore?.()} /></If>
      }><Action text="下一页" onPress={p.page.next} /></If>
    </View>
  </If>;
}
