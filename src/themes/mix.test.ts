import { expect, test } from "nsh/test";
import type { ThemeManifest } from "./catalog";
import { available, choicesFor, freshMix, importMix, mountable, readCollection, share, supplier, used } from "./mix";
import { stock } from "./stock.js";

const bundled = stock.map(item => item.manifest);
const poem: ThemeManifest = {
  id: "poem", name: "诗页", version: "1.1.0", author: "Demo", summary: "歌词", api: "1.0",
  slots: ["lyrics", "desktopLyrics"],
  options: [{ key: "align", label: "对齐", default: "left", choices: [
    { value: "left", label: "居左" }, { value: "center", label: "居中" },
  ] }],
};
const simple: ThemeManifest = {
  id: "simple", name: "简", version: "2.0.0", author: "Demo", summary: "精简布局", api: "1.0",
  slots: ["shell", "home"], mounts: ["home"],
};
const installed = [...bundled, poem, simple];

test("an explicit region wins over the base and only the effective shell controls mount points", () => {
  const mix = freshMix("tape");
  mix.regions = { shell: "simple", lyrics: "poem", playerBar: "needle" };
  expect(supplier(mix, "shell", installed)).toBe(simple);
  expect(supplier(mix, "home", installed).id).toBe("tape");
  expect(supplier(mix, "library", installed).id).toBe("needle");
  expect(supplier(mix, "playerBar", installed).id).toBe("needle");
  expect(mountable(mix, "lyrics", installed)).toBe(false);
  expect(used(mix, installed).includes(poem)).toBe(false);
  for (const area of ["home", "queue", "desktopLyrics", "mini"] as const)
    expect(mountable(mix, area, installed)).toBe(true);
  delete mix.regions.shell;
  expect(mountable(mix, "lyrics", installed)).toBe(true);
  expect(used(mix, installed)).toContain(poem);
  expect(supplier(mix, "lyrics", installed)).toBe(poem);
});

test("sharing limits options to selected themes and importing uses installed versions and valid choices", () => {
  const mix = freshMix("tape");
  mix.accent = "#ab43FF";
  mix.regions = { lyrics: "poem", desktopLyrics: "poem" };
  mix.options = { poem: { align: "center", retired: "old" }, simple: { hidden: "unused" } };
  const raw = share(mix, installed);
  const data = JSON.parse(raw);
  expect(Object.keys(data.versions).sort()).toEqual(["poem", "tape"]);
  expect(data.mix.options).toEqual({ poem: { align: "center" } });
  expect(mix.options.poem.retired).toBe("old");
  expect(importMix(raw, installed)).toEqual({ mix: data.mix, changed: [], missing: [] });

  const upgraded = { ...poem, version: "1.2.0", slots: ["lyrics"] } satisfies ThemeManifest;
  data.mix.options.poem.align = "gone";
  const result = importMix(JSON.stringify(data), [...bundled, upgraded]);
  expect(result.changed).toEqual([poem.name]);
  expect(result.missing).toEqual(["poem"]);
  expect(result.mix.regions).toEqual({ lyrics: "poem", desktopLyrics: "needle" });
  expect(result.mix.options.poem).toEqual({ align: "left" });
  expect(choicesFor(result.mix, poem)).toEqual({ align: "left" });
  expect(result.mix.accent).toBe(mix.accent);
  expect(importMix(raw, bundled).missing).toEqual(["poem"]);
});

test("a missing base or region can be shared and imported again after default substitution", () => {
  const missing = freshMix("tape");
  missing.regions.lyrics = "poem";
  for (const mix of [freshMix("absent"), missing]) {
    const restored = available(mix, bundled).mix;
    const raw = share(mix, bundled);
    expect(importMix(raw, bundled)).toEqual({ mix: restored, changed: [], missing: [] });
  }
});

test("import rejects unreferenced options, active content, invalid IDs, malformed versions and excess bytes", () => {
  const mix = freshMix();
  const valid = JSON.parse(share(mix, installed));
  for (const edit of [
    { format: "toneply.mix.v2" }, { source: "untrusted" }, { versions: {} },
    { versions: { needle: "1.2" } }, { versions: { needle: "1.2.3", tape: "1.0.0" } },
    { mix: { ...mix, options: { poem: { align: "center" } } } },
    { mix: { ...mix, preferences: { online: true } } },
    { mix: { ...mix, accent: "#fff" } }, { mix: { ...mix, regions: { settings: "poem" } } },
    { mix: { ...mix, base: "../unsafe" } }, { mix: { ...mix, base: "constructor" } },
    { mix: { ...mix, options: { needle: { ["__proto__"]: "value" } } } },
    { mix: { ...mix, options: { needle: { enabled: true } } } },
  ]) expect(() => importMix(JSON.stringify({ ...valid, ...edit }), installed)).toThrow();
  const raw = JSON.stringify({ ...valid, mix: { ...mix, options: { needle: { title: "字" } } } });
  const exact = raw + " ".repeat(65536 - new TextEncoder().encode(raw).length);
  expect(importMix(exact, installed).mix).toEqual(mix);
  expect(() => importMix(exact + " ", installed)).toThrow();
});

test("the wardrobe rejects invalid saved mixes and enforces its own limits independently of imports", () => {
  const mix = freshMix("tape");
  const saved = [{ name: "收藏", mix }];
  const entry = { format: "toneply.wardrobe.v1", current: mix, starting: true, saved };
  expect(readCollection(JSON.stringify(entry))).toEqual({ current: mix, starting: true, saved });
  for (const edit of [
    { starting: 1 }, { saved: Array(9).fill(saved[0]) }, { saved: [{ name: "a".repeat(41), mix }] },
    { saved: [{ name: "损坏", mix: { ...mix, regions: { shell: "bad.id" } } }] },
  ]) expect(() => readCollection(JSON.stringify({ ...entry, ...edit }))).toThrow();
});
