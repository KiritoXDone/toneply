import { expect, test } from "nsh/test";
import { ThemeVm } from "toneply-native";
import { validateTree } from "../src/themes/validate";
import type { ThemeManifest } from "../src/themes/catalog";

const manifest: ThemeManifest = {
  id: "vm-probe", api: "1.0", version: "1.0.0", name: "Probe", author: "Toneply",
  summary: "Isolated renderer test", slots: ["home"],
};

test("theme data crosses the real NSH bridge without exposing the host or its native modules", async () => {
  const source = `(() => {
    let counter = 0;
    return text => {
      const { title } = JSON.parse(text);
      if (["fetch", "process", "require", "nativeModule", "ThemeVm", "eval"].some(k => k in globalThis))
        throw Error("host binding available");
      return JSON.stringify({kind:"text", props:{text: title + " " + ++counter}, children:[]});
    }
  })()`;
  const first = await ThemeVm.open(source);
  const second = await ThemeVm.open(source);
  const title = "潮汐 🌊";
  const read = async (id: string) => {
    const raw = await ThemeVm.call(id, JSON.stringify({ title }));
    return validateTree(JSON.parse(raw), "home", manifest).props.text;
  };
  try {
    expect(await read(first)).toBe(title + " 1");
    expect(await read(first)).toBe(title + " 2");
    expect(await read(second)).toBe(title + " 1");
    ThemeVm.close(first);
    await expect(read(first)).rejects.toMatchObject({ code: "ERR_THEME_CLOSED" });
  } finally {
    ThemeVm.close(first);
    ThemeVm.close(second);
  }
});

test("a timed-out renderer retires its handle while another theme stays usable", async () => {
  const spinning = await ThemeVm.open("() => { while (true) {} }");
  const healthy = await ThemeVm.open("text => text");
  try {
    await expect(ThemeVm.call(spinning, "{}")).rejects.toMatchObject({ code: "ERR_THEME_TIMEOUT" });
    await expect(ThemeVm.call(spinning, "{}")).rejects.toMatchObject({ code: "ERR_THEME_CLOSED" });
    expect(await ThemeVm.call(healthy, "{}")).toBe("{}");
  } finally {
    ThemeVm.close(spinning);
    ThemeVm.close(healthy);
  }
});
