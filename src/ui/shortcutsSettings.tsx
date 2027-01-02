import { computed, signal, Text, View } from "nsh";
import { ShortcutInput } from "nsh/base";
import { useApp } from "../store";
import {
  findShortcutConflict, hasCustomShortcuts, isDefaultShortcut, normalizeShortcut,
  reservedShortcutReason, resetShortcut, resolveShortcuts, shortcutDefs, shortcutGroups,
  shortcutLabel, shortcutTitle, updateShortcut, type ShortcutId,
} from "../shortcuts";
import { c, ellipsis, focusRing, IconButton, Pill, row, Spacer, textLine, textSize, uiFont } from "./kit";

type PendingConflict = { id: ShortcutId; stroke: string; conflict: ShortcutId };

export function ShortcutsSection() {
  const app = useApp();
  const pending = signal<PendingConflict | undefined>(undefined);
  const notice = signal("");
  const recording = signal<ShortcutId | undefined>(undefined);
  const resolved = computed(() => resolveShortcuts(app.prefs().shortcuts));
  const hasSource = () => app.plugins.installed();
  const modified = () => hasCustomShortcuts(app.prefs().shortcuts);

  function activeThemeConflict(stroke: string): string | undefined {
    const mix = app.themes.active();
    const ids = new Set([mix.base, ...Object.values(mix.regions)]);
    for (const id of ids) {
      const manifest = app.themes.installed().find(item => item.id === id);
      const hit = manifest?.shortcuts?.find(item => item.key.toLowerCase() === stroke);
      if (hit) return hit.label;
    }
    return undefined;
  }

  function apply(id: ShortcutId, value: string) {
    pending.set(undefined);
    notice.set("");
    if (value === "") {
      app.change({ shortcuts: updateShortcut(app.prefs().shortcuts, id, "") });
      return;
    }
    const normalized = normalizeShortcut(value);
    const reason = normalized ? reservedShortcutReason(normalized) : "无法识别该按键组合。";
    if (!normalized || reason) {
      notice.set(reason ?? "无法识别该按键组合。");
      return;
    }
    const conflict = findShortcutConflict(app.prefs().shortcuts, id, normalized);
    if (conflict) {
      pending.set({ id, stroke: normalized, conflict });
      return;
    }
    app.change({ shortcuts: updateShortcut(app.prefs().shortcuts, id, normalized) });
    const themeLabel = activeThemeConflict(normalized);
    if (themeLabel) notice.set("已覆盖当前主题的「" + themeLabel + "」快捷键。");
  }

  function replaceConflict() {
    const item = pending();
    if (!item) return;
    pending.set(undefined);
    app.change({ shortcuts: updateShortcut(app.prefs().shortcuts, item.id, item.stroke, item.conflict) });
    const themeLabel = activeThemeConflict(item.stroke);
    notice.set(themeLabel ? "已替换并覆盖当前主题的「" + themeLabel + "」快捷键。" : "");
  }

  function resetOne(id: ShortcutId) {
    pending.set(undefined);
    notice.set("");
    app.change({ shortcuts: resetShortcut(app.prefs().shortcuts, id) });
  }

  function resetAll() {
    pending.set(undefined);
    notice.set("");
    app.change({ shortcuts: undefined });
  }

  return <>
    <View style={{ ...row, gap: 10, paddingTop: 12, paddingBottom: 8 }}>
      <Text role="header" style={{ ...uiFont, color: c().dim, fontSize: textSize(12), fontWeight: 600, paddingLeft: 3 }}>
        键盘快捷键
      </Text>
      <Spacer />
      <If when={modified()}>
        <Pill id="shortcuts-reset-all" text="恢复全部默认" height={26} font={12} onPress={resetAll} />
      </If>
    </View>
    <Text style={{ ...uiFont, fontSize: textSize(12), lineHeight: textLine(12, 18), color: c().dim, paddingHorizontal: 3, marginBottom: 8 }}>
      点按右侧键位框后直接按下组合键即可修改，Backspace 清除，Esc 取消录制。Esc 固定用于关闭浮层。
    </Text>
    <If when={pending()}>{item =>
      <View testID="shortcut-conflict" role="status" accessibilityLiveRegion="polite"
        style={{ ...row, flexWrap: "wrap", gap: 8, marginBottom: 8, paddingHorizontal: 13, paddingVertical: 10,
          borderRadius: 10, backgroundColor: c().glow, borderWidth: 1, borderColor: c().rule }}>
        <Text style={{ ...uiFont, flex: 1, minWidth: 180, fontSize: textSize(12), lineHeight: textLine(12, 18), color: c().ink }}>
          {"「" + shortcutLabel(item().stroke) + "」已被「" + shortcutTitle(item().conflict, hasSource()) + "」占用。"}
        </Text>
        <View style={{ ...row, gap: 6 }}>
          <Pill id="shortcut-conflict-cancel" text="取消" height={26} font={12} onPress={() => pending.set(undefined)} />
          <Pill id="shortcut-conflict-replace" text="替换并清除原项" height={26} font={12} primary onPress={replaceConflict} />
        </View>
      </View>
    }</If>
    <If when={notice()}>
      <Text testID="shortcut-notice" role="status" accessibilityLiveRegion="polite"
        style={{ ...uiFont, fontSize: textSize(12), lineHeight: textLine(12, 18), color: c().accent, paddingHorizontal: 3, marginBottom: 8 }}>
        {notice()}
      </Text>
    </If>
    <View style={{ gap: 10 }}>
      <Each of={shortcutGroups} key={group => group.id}>{group => {
        const items = shortcutDefs.filter(def => def.group === group().id);
        return <View style={{ backgroundColor: c().surface, borderWidth: 1, borderRadius: 12, borderColor: c().rule }}>
          <View style={{ paddingHorizontal: 15, paddingTop: 10, paddingBottom: 4 }}>
            <Text style={{ ...uiFont, fontSize: textSize(11), fontWeight: 600, color: c().hint }}>{group().title}</Text>
          </View>
          <Each of={items} key={item => item.id}>{(item, index) => {
            const id = item().id;
            const title = () => shortcutTitle(id, hasSource());
            const value = () => resolved()[id];
            const custom = () => !isDefaultShortcut(app.prefs().shortcuts, id);
            const active = () => recording() === id;
            return <View style={{ ...row, gap: 8, minHeight: 40, marginHorizontal: 15, paddingVertical: 5,
              borderBottomWidth: index() === items.length - 1 ? 0 : 1, borderBottomColor: c().rule }}>
              <Text style={{ ...uiFont, ...ellipsis, flex: 1, minWidth: 0, fontSize: 13, color: c().text }}>{title()}</Text>
              <If when={custom()}>
                <IconButton id={"shortcut-reset-" + id} name="refresh" label={"恢复「" + title() + "」默认快捷键"}
                  size={13} box={26} onPress={() => resetOne(id)} />
              </If>
              <If when={!!value()}>
                <IconButton id={"shortcut-clear-" + id} name="close" label={"清除「" + title() + "」快捷键"}
                  size={13} box={26} onPress={() => apply(id, "")} />
              </If>
              <ShortcutInput testID={"shortcut-input-" + id} value={value()} placeholder={active() ? "请按键…" : "未绑定"}
                accessibilityLabel={title() + " 快捷键"}
                onFocus={() => recording.set(id)}
                onBlur={() => { if (recording() === id) recording.set(undefined); }}
                onChange={({ value: next }) => apply(id, next)}
                class={focusRing() + " text-[12px] font-medium text-[" + (active() ? c().accent : value() ? c().ink : c().dim) + "] data-[empty=true]:opacity-70"}
                style={{ minWidth: 108, height: 28, paddingHorizontal: 10, borderRadius: 7,
                  borderWidth: 1, borderColor: active() ? c().accent : c().rule,
                  backgroundColor: active() ? c().glow : c().side,
                  justifyContent: "center", alignItems: "center", cursor: "pointer" }} />
            </View>;
          }}</Each>
        </View>;
      }}</Each>
    </View>
  </>;
}
