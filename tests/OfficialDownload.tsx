// Entry point for the opt-in release test. It grants HTTP reads only for the
// published project, imports no plugins and never executes downloaded code.
import { signal, Text, View } from "nsh";
import { fetchOfficialRepository, openRepository } from "../src/pluginRepository";

async function exercise(expected: string) {
  const bytes = Uint8Array.from(atob(expected), c => c.charCodeAt(0));
  const local = await openRepository(bytes);
  const routes: string[] = [];
  const native = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = String(input), path = url.split("?")[0], api = url.startsWith("https://api.github.com/");
    if (init?.method !== "GET" || init.credentials !== "omit" || init.redirect !== "manual" ||
        url !== path + (api ? "?ref=main" : "") ||
        !/^https:\/\/(api\.github\.com\/repos\/Kindness-Net\/toneply-plugins\/contents|raw\.githubusercontent\.com\/Kindness-Net\/toneply-plugins\/main)\/sources\/(index\.tpr|packages\/[a-f0-9]{64}\.nshpkg)$/.test(path))
      throw Error("unexpected request");
    routes.push((api ? "api" : "raw") + (path.endsWith(".tpr") ? "-index" : "-package"));
    return native(input, init);
  };
  const start = performance.now();
  try {
    const actual = await fetchOfficialRepository(new AbortController().signal);
    const indexed = performance.now();
    if (actual.length !== local.length || !routes.length || routes.some(r => r.endsWith("-package")))
      return "FAIL directory request or entry count";
    let size = 0;
    for (let i = 0; i < actual.length; i++) {
      const item = actual[i];
      if (JSON.stringify(item) !== JSON.stringify(local[i])) return "FAIL directory metadata";
      const a = await item.packageBytes(), b = await local[i].packageBytes();
      if (a.length !== b.length || !a.every((v, j) => v === b[j])) return "FAIL package mismatch";
      size += a.length;
    }
    return "PASS " + local.length + " signed entries, " + size + " package bytes, index " +
      Math.round(indexed - start) + " ms, total " + Math.round(performance.now() - start) + " ms, " + routes.join(" ");
  } catch (error) {
    return "FAIL " + (error instanceof Error ? error.name : "request") + " " + routes.join(" ");
  } finally { globalThis.fetch = native; }
}

export function OfficialDownload(props: { expected: string }) {
  const result = signal("loading");
  queueMicrotask(() => void exercise(props.expected).then(value => result.set(value), () => result.set("FAIL local signature")));
  return <View><Text>{result()}</Text></View>;
}
