import { expect, test } from "nsh/test";
import { fetchThemes, parseTheme, themeLimit, themeUpdate, type ThemeManifest } from "./catalog";

const choice = { value: "jade", label: "青玉" };
const option = { key: "accentColor", label: "强调色", default: "jade", choices: [choice] };
const shortcut = { key: "F", label: "切换样式" };
const sample: ThemeManifest = {
  id: "north-2", name: "北极光 🌌", author: "Jade", version: "1.10.0", api: "1.0", summary: "示例布局",
  slots: ["shell", "desktopLyrics", "playerBar"], mounts: ["home", "lyrics"],
  subscriptions: { shell: ["audio", "motion", "sources"], desktopLyrics: ["lyrics"], playerBar: [] },
  options: [option], shortcuts: [shortcut],
};
const pack = { format: "toneply.theme.v1", manifest: sample, source: '(() => { throw Error("inert"); })()' };
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

test("local themes validate declarations without evaluating source", () => {
  const data = encode(pack);
  const view = new Uint8Array(data.length + 14).fill(0xff);
  view.set(data, 7);
  expect(parseTheme(view.subarray(7, -7))).toEqual(pack);
  const bare = { ...sample, slots: ["shell"], mounts: [], subscriptions: {}, options: [], shortcuts: [] };
  expect(parseTheme(encode({ ...pack, manifest: bare })).manifest).toEqual(bare);
  for (const invalid of [
    {}, null, [], { ...pack, format: "toneply.theme.v2" }, { ...pack, url: "file:///extra" },
    ...[null, 1, {}, "", "  ", "\0", "\ud800"].map(source => ({ ...pack, source })),
  ]) expect(() => parseTheme(encode(invalid))).toThrow();
  const invalidUTF8 = data.slice();
  invalidUTF8[invalidUTF8.indexOf(0xf0)] = 0xff;
  expect(() => parseTheme(invalidUTF8)).toThrow();
});

test("package and source limits count UTF-8 bytes", () => {
  const bytes = new Uint8Array(themeLimit + 1).fill(32);
  bytes.set(encode(pack));
  expect(parseTheme(bytes.subarray(0, -1))).toEqual(pack);
  expect(() => parseTheme(bytes)).toThrow();
  const source = "🌌".repeat(64 * 1024);
  expect(parseTheme(encode({ ...pack, source })).source.length).toBe(source.length);
  expect(() => parseTheme(encode({ ...pack, source: source + "x" }))).toThrow();
});

test("manifest rejects reserved identities, unsupported regions, duplicate settings and subscriptions", () => {
  const invalid = [
    ...["needle", "tape", "constructor", "9star", "Sun", "a.b", "a/b", "a".repeat(49)].map(id => ({ id })),
    ...["0.1", "01.1.1", "0.0.1-beta", "1.2.1000000", -1].map(version => ({ version })),
    { name: "  " }, { author: "ab\u202ecd" }, { summary: "\n" }, { api: "1.1" }, { permissions: {} },
    { slots: [] }, { slots: ["shell", "shell"] }, { slots: ["shell", "unknown"] },
    { slots: ["home"], mounts: [], subscriptions: {} }, { mounts: ["home", "home"] },
    ...["shell", "mini", "desktopLyrics", "settings"].map(slot => ({ mounts: [slot] })),
    ...["audio", "motion", "queue", "clock", "library", "sources"].map(topic => ({ subscriptions: { desktopLyrics: [topic] } })),
    { subscriptions: { home: [] } }, { subscriptions: { shell: ["network"] } },
    { subscriptions: { shell: ["clock", "clock"] } }, { subscriptions: null },
    { options: [option, option] }, { options: [{ ...option, key: "constructor" }] },
    { options: [{ ...option, key: "Accent" }] }, { options: [{ ...option, default: "missing" }] },
    { options: [{ ...option, choices: [] }] }, { options: [{ ...option, choices: [choice, choice] }] },
    { shortcuts: [shortcut, { ...shortcut, key: "f" }] },
    ...["1", " ", "F2", "é"].map(key => ({ shortcuts: [{ ...shortcut, key }] })),
  ];
  for (const edit of invalid)
    expect(() => parseTheme(encode({ ...pack, manifest: { ...sample, ...edit } }))).toThrow();
});

test("theme updates compare matching IDs and numeric version components", () => {
  expect(themeUpdate(sample)).toBe("install");
  expect(themeUpdate(sample, { ...sample, id: "other" })).toBe("install");
  expect(themeUpdate(sample, sample)).toBe("current");
  expect(themeUpdate(sample, { ...sample, version: "1.9.99" })).toBe("update");
  expect(themeUpdate(sample, { ...sample, version: "2.0.0" })).toBe("newer");
  expect(themeUpdate(sample, { ...sample, version: "1.10.1" })).toBe("newer");
});

const api = "https://api.github.com/repos/Kindness-Net/toneply-themes/contents/v1/";
const raw = "https://raw.githubusercontent.com/Kindness-Net/toneply-themes/main/v1/";
const indexURL = api + "index.tpt?ref=main";
async function mocked(request: typeof fetch, action: () => Promise<void>) {
  const original = globalThis.fetch;
  globalThis.fetch = request;
  try { await action(); }
  finally { globalThis.fetch = original; }
}

test("redirects, invalid framing and oversized streams stop on the first channel", async () => {
  let canceled = false;
  const responses = [
    new Response(null, { status: 307, headers: { location: "https://example.invalid/" } }),
    new Response("bad", { headers: { "content-length": "1e9" } }),
    new Response(new Uint8Array(8)),
    new Response(new ReadableStream<Uint8Array>({
      start(stream) {
        const bytes = new Uint8Array(74);
        bytes.set([84, 80, 84, 49, 1, 0, 0, 0]);
        stream.enqueue(bytes); // One byte beyond the declared frame, no EOF.
      },
      cancel() { canceled = true; },
    })),
  ];
  for (const response of responses) {
    const calls: string[] = [];
    await mocked(async url => { calls.push(String(url)); return response; }, async () => {
      await expect(fetchThemes()).rejects.toThrow();
    });
    expect(calls).toEqual([indexURL]);
  }
  expect(canceled).toBe(true);
});

test("aborting a request prevents retries and discards late responses", async () => {
  const controller = new AbortController();
  let requests = 0, aborted = false, canceled = false;
  let release!: (response: Response) => void;
  await mocked((_, init) => {
    requests++;
    init?.signal?.addEventListener("abort", () => { aborted = true; });
    return new Promise(resolve => { release = resolve; });
  }, async () => {
    const result = fetchThemes(controller.signal);
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    await expect(fetchThemes(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    release(new Response(new ReadableStream<Uint8Array>({ cancel() { canceled = true; } })));
    await Promise.resolve();
  });
  expect({ requests, aborted, canceled }).toEqual({ requests: 1, aborted: true, canceled: true });
});

test("each channel's deadline cancels an unfinished body", async () => {
  const timer = globalThis.setTimeout;
  let canceled = 0;
  globalThis.setTimeout = (fn, delay, ...args) => timer(fn, delay === 8_000 ? 1 : delay, ...args);
  try {
    await mocked(async () => new Response(new ReadableStream<Uint8Array>({
      start(stream) { stream.enqueue(new Uint8Array([84])); },
      cancel() { canceled++; },
    })), async () => { await expect(fetchThemes()).rejects.toThrow("无法连接主题仓库"); });
    expect(canceled).toBe(2);
  } finally { globalThis.setTimeout = timer; }
});

// Registered only by tests/ThemeCatalogProbe.mjs with a disposable trust root.
type SignedFixtures = { index: string; body: string; path: string; invalid: string[]; mismatch: string[] };
export function signedThemeTests(fixtures: SignedFixtures) {
  const decode = (base64: string) => Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  const index = decode(fixtures.index), body = decode(fixtures.body);
  const packageURL = api + fixtures.path + "?ref=main";
  const chunked = (bytes: Uint8Array) => new Response(new ReadableStream<Uint8Array>({
    start(stream) {
      stream.enqueue(bytes.subarray(0, 5));
      stream.enqueue(bytes.subarray(5));
      stream.close();
    },
  }));

  test("signed themes download just the chosen digest on the working channel", async () => {
    for (const status of [200, 403, 429]) {
      const calls: string[] = [], options: RequestInit[] = [];
      await mocked(async (url, init) => {
        const path = String(url);
        calls.push(path);
        options.push(init!);
        if (path === indexURL && status !== 200) return new Response(null, { status });
        return chunked(path === indexURL || path === raw + "index.tpt" ? index : body);
      }, async () => {
        const listing = await fetchThemes();
        expect(listing).toHaveLength(2);
        const selected = listing[1];
        expect(selected.size).toBe(body.length);
        expect(calls).toEqual(status === 200 ? [indexURL] : [indexURL, raw + "index.tpt"]);
        expect(await selected.download()).toEqual(parseTheme(body));
      });
      expect(calls.at(-1)).toBe(status === 200 ? packageURL : raw + fixtures.path);
      for (const init of options) expect(init).toMatchObject({
        method: "GET", credentials: "omit", redirect: "manual", cache: "no-store",
      });
      expect(options[0].headers).toEqual({ Accept: "application/vnd.github.raw+json" });
      if (status !== 200) expect(options.at(-1)?.headers).toBeUndefined();
    }
  });

  test("rejects tampered signatures and invalid signed entries without fallback", async () => {
    for (const encoded of fixtures.invalid) {
      let calls = 0;
      await mocked(async () => { calls++; return chunked(decode(encoded)); }, async () => {
        await expect(fetchThemes()).rejects.toThrow();
      });
      expect(calls).toBe(1);
    }
  });

  test("rechecks package length, hash, version and full signed declarations", async () => {
    const altered = body.slice();
    altered[altered.length - 1] ^= 1;
    for (const [catalog, bytes] of [
      [index, altered], [index, body.slice(0, -1)], [index, new Uint8Array(body.length + 1)],
      ...fixtures.mismatch.map(encoded => [decode(encoded), body]),
    ]) {
      const calls: string[] = [];
      await mocked(async url => {
        calls.push(String(url));
        return chunked(String(url) === indexURL ? catalog : bytes);
      }, async () => {
        const listing = await fetchThemes();
        listing[1].manifest = parseTheme(body).manifest;
        await expect(listing[1].download()).rejects.toThrow();
      });
      expect(calls).toEqual([indexURL, packageURL]);
    }
  });
}
