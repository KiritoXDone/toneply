import type { MenuItem } from "nsh/desktop";
import type { Route } from "../browse";
import type { Toneply } from "../store";
import type { Glyph } from "./glyphs";

export type NavigationLink = { text: string; target?: Route; action?: () => void; icon: Glyph; id?: string };

// The wide sidebar, compact Windows rail and home all refer to the same
// browsing source. Search and playback keep their own source selections.
export function sourceLinks(app: Toneply) {
  const source = app.plugins.active();
  const items: NavigationLink[] = [];
  if (!app.online() || !source || !app.plugins.isEnabled(source.key)) return items;
  if (source.actions?.home) {
    for (const page of source.pages ?? []) {
      items.push({ id: "nav-source-" + page.id, text: page.title, icon: "compass",
        target: { page: "discover", source: source.key, section: page.id } });
    }
  }
  if (source.catalog?.charts) items.push({ text: "官方榜单", icon: "list", target: { page: "charts" } });
  if (source.catalog?.recommendations) items.push({ text: "精选歌单", icon: "radio",
    target: { page: "featured", category: source.categories?.[0] ?? "全部" } });
  return items;
}

export function sourceCommands(app: Toneply, extra = sourceLinks(app)): MenuItem[] {
  const plugins = app.plugins, enabled = plugins.enabled();
  return [
    ...enabled.map(({ key, name }) => ({
      label: name, checked: plugins.active()?.key === key, disabled: plugins.busy(),
      onSelect: () => { if (plugins.isEnabled(key) && plugins.active()?.key !== key) app.chooseSource(key); },
    })),
    ...(enabled.length ? [{ type: "separator" as const }] : []),
    ...extra.map(item => ({
      label: item.text, onSelect: () => item.target ? app.go(item.target) : item.action?.(),
    })),
    { label: "来源…", onSelect: () => app.sources.open() },
    { label: "管理来源…", onSelect: () => app.go({ page: "settings" }) },
  ];
}
