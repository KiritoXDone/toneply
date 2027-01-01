import type { ThemeManifest, ThemeSlot } from "./catalog";

export const areas = [
  "shell",
  "home",
  "library",
  "player",
  "playerBar",
  "queue",
  "lyrics",
  "mini",
  "desktopLyrics",
] as const;
export type Area = (typeof areas)[number];
export const names: Record<Area, string> = {
  shell: "主界面",
  home: "首页",
  library: "曲库",
  player: "播放页",
  playerBar: "播控栏",
  queue: "播放队列",
  lyrics: "歌词",
  mini: "迷你播放器",
  desktopLyrics: "桌面歌词",
};
export type Mix = {
  base: string;
  regions: Partial<Record<Area, string>>;
  accent: string;
  options: Record<string, Record<string, string>>;
};
export type SavedMix = { name: string; mix: Mix };
export const freshMix = (base = "needle"): Mix => ({ base, regions: {}, accent: "", options: {} });
export const isHex = (color: string) => /^#[\da-fA-F]{6}$/.test(color);
const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z][a-z0-9-]{0,47}$/.test(value) && !Object.hasOwn(Object.prototype, value);

function ensure(value: unknown): asserts value {
  if (!value) throw Error("搭配文件无效或格式不兼容。");
}
function object(data: unknown, keys?: readonly string[]) {
  ensure(data && typeof data === "object" && !Array.isArray(data));
  if (keys) ensure(Object.keys(data).every((key) => keys.includes(key)));
  return data as Record<string, unknown>;
}

// Import appearance data only. A mix can never carry source, file names,
// service credentials, a package URL, or changes to playback preferences.
export function readMix(value: unknown): Mix {
  const data = object(value, ["base", "regions", "accent", "options"]);
  ensure(isId(data.base));
  const mix = freshMix(data.base);
  ensure(typeof data.accent === "string" && (!data.accent || isHex(data.accent)));
  mix.accent = data.accent;
  for (const [slot, id] of Object.entries(object(data.regions, areas))) {
    ensure(isId(id));
    mix.regions[slot as Area] = id;
  }
  const options = object(data.options);
  ensure(Object.keys(options).length <= 26);
  for (const [id, record] of Object.entries(options)) {
    ensure(isId(id));
    const choices = object(record);
    ensure(Object.keys(choices).length <= 16);
    for (const [key, selection] of Object.entries(choices)) {
      ensure(
        /^[a-z][a-zA-Z0-9]{0,31}$/.test(key) &&
          !Object.hasOwn(Object.prototype, key) &&
          typeof selection === "string" &&
          selection.length <= 64
      );
      (mix.options[id] ??= {})[key] = selection;
    }
  }
  return mix;
}

export function supplier(mix: Mix, slot: Area, installed: readonly ThemeManifest[]) {
  const preferred = mix.regions[slot] || mix.base;
  return (
    installed.find((theme) => theme.id === preferred && theme.slots.includes(slot)) ??
    installed.find((theme) => theme.id === "needle")!
  );
}
export function mountable(mix: Mix, slot: Area, installed: readonly ThemeManifest[]) {
  if (slot === "shell" || slot === "mini" || slot === "desktopLyrics" || slot === "queue") return true;
  const shell = supplier(mix, "shell", installed);
  return !shell.mounts || shell.mounts.includes(slot);
}
export function choicesFor(mix: Mix, manifest: ThemeManifest) {
  const result: Record<string, string> = {};
  for (const item of manifest.options ?? []) {
    const value = mix.options[manifest.id]?.[item.key];
    result[item.key] = item.choices.some((choice) => choice.value === value) ? value : item.default;
  }
  return result;
}

export function used(mix: Mix, installed: readonly ThemeManifest[]) {
  const ids = new Set([mix.base]);
  for (const area of areas) if (mountable(mix, area, installed)) ids.add(supplier(mix, area, installed).id);
  return installed.filter((m) => ids.has(m.id));
}

export function available(mix: Mix, installed: readonly ThemeManifest[]) {
  const missing = new Set<string>();
  const find = (id: string, slot?: ThemeSlot) => {
    const found = installed.find((m) => m.id === id && (!slot || m.slots.includes(slot)));
    if (!found) missing.add(id);
    return found;
  };
  const clean = freshMix(find(mix.base)?.id);
  clean.accent = mix.accent;
  for (const area of areas) {
    const id = mix.regions[area];
    if (id && find(id, area)) clean.regions[area] = id;
    else if (id) clean.regions[area] = "needle";
  }
  for (const id of Object.keys(mix.options)) {
    const found = installed.find((m) => m.id === id);
    if (found && found.options?.length) clean.options[id] = choicesFor(mix, found);
  }
  return { mix: clean, missing: [...missing] };
}

export function share(mix: Mix, installed: readonly ThemeManifest[]) {
  const clean = available(mix, installed).mix;
  const active = new Set([clean.base, ...Object.values(clean.regions)]);
  const versions: Record<string, string> = {};
  for (const theme of installed) {
    if (active.has(theme.id)) versions[theme.id] = theme.version;
    else delete clean.options[theme.id];
  }
  return JSON.stringify({ format: "toneply.mix.v1", versions, mix: clean }, null, 2);
}
export function importMix(raw: string, installed: readonly ThemeManifest[]) {
  ensure(new TextEncoder().encode(raw).length <= 65536);
  const data = object(JSON.parse(raw), ["format", "versions", "mix"]);
  ensure(data.format === "toneply.mix.v1");
  const versions = object(data.versions);
  const requested = readMix(data.mix);
  const wanted = new Set([requested.base, ...Object.values(requested.regions)]);
  ensure(Object.keys(requested.options).every(id => wanted.has(id)));
  ensure(Object.keys(versions).length === wanted.size);
  const changed: string[] = [];
  for (const id of wanted) {
    const version = versions[id];
    ensure(typeof version === "string" && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version));
    const actual = installed.find((m) => m.id === id);
    if (actual && actual.version !== version) changed.push(actual.name);
  }
  return { ...available(requested, installed), changed };
}

export function readCollection(raw: string) {
  const data = object(JSON.parse(raw), ["format", "current", "saved", "starting"]);
  ensure(
    data.format === "toneply.wardrobe.v1" &&
      Array.isArray(data.saved) &&
      data.saved.length <= 8 &&
      typeof data.starting === "boolean"
  );
  const saved: SavedMix[] = data.saved.map((item) => {
    const entry = object(item, ["name", "mix"]);
    ensure(typeof entry.name === "string" && entry.name.length <= 40);
    return { name: entry.name, mix: readMix(entry.mix) };
  });
  return { current: readMix(data.current), saved, starting: data.starting };
}
