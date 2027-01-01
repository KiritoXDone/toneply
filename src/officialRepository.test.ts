import { expect, test } from "nsh/test";
import { fetchOfficialRepository, openRepository, RepositoryCompatibilityError, RepositoryNetworkError } from "./pluginRepository";

const root = "https://api.github.com/repos/Kindness-Net/toneply-plugins/contents/sources/";
const fallback = "https://raw.githubusercontent.com/Kindness-Net/toneply-plugins/main/sources/";
const indexURL = root + "index.tpr?ref=main";
const load = () => fetchOfficialRepository(new AbortController().signal);

// Run the public entry points with the NSH Web APIs, never the network.
async function mocked<T>(request: typeof fetch, action: () => Promise<T>) {
  const original = globalThis.fetch;
  globalThis.fetch = request;
  try { return await action(); }
  finally { globalThis.fetch = original; }
}

async function rejects(promise: Promise<unknown>, expected: "invalid" | "network" | "cancel" | "incompatible" = "invalid") {
  try { await promise; } catch (error) {
    expect(String(error).includes("PRIVATE")).toBe(false);
    if (expected === "network") expect(error instanceof RepositoryNetworkError).toBe(true);
    else if (expected === "incompatible") expect(error instanceof RepositoryCompatibilityError).toBe(true);
    else if (expected === "cancel") expect((error as Error).name).toBe("AbortError");
    else expect((error as Error).message).toBe("无法验证插件仓库。");
    return;
  }
  throw Error("Unexpected acceptance of " + expected + " repository response");
}

test("official repository confines GETs to its own URL and sanitizes transport errors", async () => {
  const calls: string[] = [];
  for (const status of [206, 301, 302, 307, 308, 404, 503]) {
    await mocked(async url => {
      calls.push(String(url));
      return new Response(null, { status, headers: { location: "https://example.invalid/PRIVATE" } });
    }, () => rejects(load(), "network"));
  }
  expect(calls).toEqual(Array(7).fill(indexURL));
  for (const [url, redirected] of [[indexURL, true], [indexURL + "/spoof", false]] as const) {
    const body = new Response("PRIVATE");
    await mocked(async () => ({ status: 200, url, redirected, headers: body.headers, body: body.body } as Response),
      () => rejects(load()));
  }
  await mocked(async () => { throw Error("PRIVATE transport"); }, () => rejects(load(), "network"));
  await mocked(async () => new Response(new ReadableStream<Uint8Array>({
    start(stream) { stream.error(Error("PRIVATE stream")); },
  })), () => rejects(load(), "network"));
});

test("official repository bounds the index stream even without a trustworthy length header", async () => {
  const prefix = new Uint8Array([84, 80, 82, 49, 1, 0, 0, 0]);
  for (const length of ["-1", "1e8", "73, 73", String(72 + 256 * 1024 + 1)]) {
    await mocked(async () => new Response(prefix, { headers: { "content-length": length } }), () => rejects(load()));
  }
  for (const bytes of [new Uint8Array(74), new Uint8Array(72 + 256 * 1024 + 1)]) {
    bytes.set(prefix);
    let canceled = false;
    await mocked(async () => new Response(new ReadableStream<Uint8Array>({
      start(stream) { stream.enqueue(bytes); }, // no EOF: must reject and release immediately
      cancel() { canceled = true; },
    })), () => rejects(load()));
    expect(canceled).toBe(true);
  }
  await mocked(async () => new Response(null), () => rejects(load()));
});

test("official repository aborts before fetch and discards a response arriving after cancellation", async () => {
  const controller = new AbortController();
  let release!: (value: Response) => void;
  const pending = new Promise<Response>(resolve => { release = resolve; });
  let requests = 0, aborted = false, canceled = false;
  await mocked((_, options) => {
    requests++;
    options?.signal?.addEventListener("abort", () => { aborted = true; });
    return pending;
  }, async () => {
    const result = fetchOfficialRepository(controller.signal);
    controller.abort("PRIVATE");
    await rejects(result, "cancel");
    await rejects(fetchOfficialRepository(controller.signal), "cancel");
    release(new Response(new ReadableStream<Uint8Array>({ cancel() { canceled = true; } })));
    await Promise.resolve();
  });
  expect({ requests, aborted, canceled }).toEqual({ requests: 1, aborted: true, canceled: true });
});

test("official repository deadline also interrupts an unfinished body", async () => {
  const timer = globalThis.setTimeout;
  let canceled = false;
  globalThis.setTimeout = (fn, delay, ...args) => timer(fn, delay === 8_000 ? 1 : delay, ...args);
  try {
    await mocked(async () => new Response(new ReadableStream<Uint8Array>({
      start(stream) { stream.enqueue(new Uint8Array([84])); },
      cancel() { canceled = true; },
    })), () => rejects(load(), "network"));
    expect(canceled).toBe(true);
  } finally { globalThis.setTimeout = timer; }
});

type Cases = Record<string, string>;
type SignedFixtures = {
  valid: string; framing: Cases; incompatible: Cases; oldPackage: string; entries: Cases; packages: Cases;
  boundary: string; largeItem: string; largeFile: string;
};

function decode(encoded: string) {
  return Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
}
function split(encoded: string) {
  const file = decode(encoded);
  const start = 72 + new DataView(file.buffer).getUint32(4, true);
  return { file, index: file.subarray(0, start), body: file.subarray(start) };
}
function chunked(bytes: Uint8Array) {
  // Split inside the TPR1 header, with non-zero byte offsets.
  const padded = new Uint8Array(bytes.length + 4);
  padded.set(bytes, 3);
  return new Response(new ReadableStream<Uint8Array>({
    start(stream) {
      stream.enqueue(padded.subarray(3, 8));
      stream.enqueue(padded.subarray(8, bytes.length + 3));
      stream.close();
    },
  }));
}

// Registered by scripts/repository-smoke.mjs in a disposable host with
// the matching ephemeral public key. No production signing material is used.
export function signedOfficialTests(data: SignedFixtures) {
  const { file, index } = split(data.valid);
  const signed = JSON.parse(new TextDecoder().decode(index.subarray(72))) as {
    entries: { sha256: string; size: number }[];
  };
  const urls = signed.entries.map(item => root + "packages/" + item.sha256 + ".nshpkg?ref=main");
  let offset = index.length;
  const bodies = signed.entries.map(item => {
    const start = offset;
    offset += item.size;
    return file.subarray(start, offset);
  });

  test("official index lists verified metadata and downloads only the chosen signed digest", async () => {
    const calls: string[] = [], options: RequestInit[] = [];
    await mocked(async (url, init) => {
      calls.push(String(url));
      options.push(init!);
      if (String(url) === indexURL) return chunked(index);
      const bytes = bodies[urls.indexOf(String(url))];
      if (!bytes) throw Error("unexpected address");
      return chunked(bytes);
    }, async () => {
      const local = await openRepository(file);
      const online = await load();
      expect(online.map(row => row.key)).toEqual(["demo", "second", "third"]);
      expect(online.map(row => row.size)).toEqual(bodies.map(bytes => bytes.length));
      expect(local.map(row => row.size)).toEqual(online.map(row => row.size));
      expect(calls).toEqual([indexURL]);
      for (const i of [2, 0, 1]) {
        const bytes = await online[i].packageBytes();
        expect(Array.from(bytes)).toEqual(Array.from(await local[i].packageBytes()));
        bytes.fill(0);
      }
      expect(calls).toEqual([indexURL, urls[2], urls[0], urls[1]]);
      for (const init of options) expect(init).toMatchObject({
        method: "GET", redirect: "manual", credentials: "omit", cache: "no-store",
        headers: { Accept: "application/vnd.github.raw+json" },
      });
    });
  });

  test("a connection failure or API quota selects the other fixed channel for the rest of this listing", async () => {
    const backupIndex = fallback + "index.tpr";
    const backupPackage = fallback + "packages/" + signed.entries[1].sha256 + ".nshpkg";
    for (const status of [0, 403, 429]) {
      const calls: string[] = [];
      await mocked(async (url, init) => {
        const name = String(url);
        calls.push(name);
        if (name === indexURL) {
          if (!status) throw Error("PRIVATE connection reset");
          return new Response(null, { status });
        }
        if (init!.headers) throw Error("Unexpected headers");
        if (name === backupIndex) return chunked(index);
        if (name === backupPackage) return chunked(bodies[1]);
        throw Error("Unexpected address");
      }, async () => {
        const listings = await load();
        expect(calls).toEqual([indexURL, backupIndex]);
        expect((await listings[1].packageBytes()).length).toBe(bodies[1].length);
      });
      expect(calls).toEqual([indexURL, backupIndex, backupPackage]);
    }
    const failures: string[] = [];
    await mocked(async url => {
      failures.push(String(url));
      throw Error("PRIVATE transport");
    }, () => rejects(load(), "network"));
    expect(failures).toEqual([indexURL, backupIndex]);
  });

  test("a bad signature, an altered package or an HTTP redirect stops without switching channels", async () => {
    const calls: string[] = [];
    await mocked(async url => {
      calls.push(String(url));
      return chunked(split(data.framing.signature).index);
    }, () => rejects(load()));
    const [entry] = await mocked(async () => chunked(index), load);
    await mocked(async url => {
      calls.push(String(url));
      const body = bodies[0].slice();
      body[body.length - 1] ^= 1;
      return chunked(body);
    }, () => rejects(entry.packageBytes()));
    await mocked(async url => {
      calls.push(String(url));
      return new Response(null, { status: 307, headers: { location: "https://example.invalid/PRIVATE" } });
    }, () => rejects(entry.packageBytes(), "network"));
    expect(calls).toEqual([indexURL, urls[0], urls[0]]);
  });

  test("rejects incompatible signed runtimes and builds without requesting another channel", async () => {
    for (const encoded of Object.values(data.incompatible)) {
      const calls: string[] = [];
      const { index } = split(encoded);
      await mocked(async url => {
        calls.push(String(url));
        return chunked(index);
      }, () => rejects(load(), "incompatible"));
      expect(calls).toEqual([indexURL]);
      const unsigned = index.slice();
      unsigned[8] ^= 1;
      await mocked(async () => chunked(unsigned), () => rejects(load()));
    }
    const old = split(data.oldPackage);
    const [entry] = await mocked(async () => chunked(old.index), load);
    const calls: string[] = [];
    await mocked(async url => {
      calls.push(String(url));
      return chunked(old.body);
    }, () => rejects(entry.packageBytes(), "incompatible"));
    expect(calls).toHaveLength(1);
  });

  test("official index rejects trailing bodies, missing bytes, bad roots, duplicates and impossible logical sizes", async () => {
    for (const bytes of [
      file, index.subarray(0, index.length - 1), file.subarray(0, index.length + 1),
      ...["signature", "index", "foreign", "duplicate", "tooMany", "wrongHost", "oldFormat", "indexTail"]
        .map(label => split(data.framing[label]).index),
      ...["badKey", "zero", "hash", "hashPath", "upperCaseHash"].map(label => split(data.entries[label]).index),
      decode(data.largeItem), decode(data.largeFile),
    ]) await mocked(async () => new Response(bytes), () => rejects(load()));
    expect(await mocked(async () => new Response(decode(data.boundary)), load)).toHaveLength(1);
    await rejects(openRepository(index));
  });

  test("official packages must match their signed length, SHA-256 and NSHP manifest", async () => {
    const [entry] = await mocked(async () => new Response(index), load);
    const body = bodies[0];
    for (const bytes of [body.subarray(0, -1), new Uint8Array(body.length + 1), bodies[1]]) {
      await mocked(async () => chunked(bytes), () => rejects(entry.packageBytes()));
    }
    await mocked(async () => new Response(body, { headers: { "content-length": String(body.length + 1) } }),
      () => rejects(entry.packageBytes()));
    for (const encoded of Object.values(data.packages)) {
      const altered = split(encoded);
      await mocked(async url => new Response(String(url) === indexURL ? altered.index : altered.body), async () => {
        const [item] = await load();
        await rejects(item.packageBytes());
      });
    }
  });

  test("package cancellation is independent, tears down the stream and allows a clean retry", async () => {
    const query = new AbortController(), selected = new AbortController();
    const [entry] = await mocked(async () => new Response(index), () => fetchOfficialRepository(query.signal));
    query.abort();
    let calls = 0, canceled = false;
    await mocked(async () => {
      calls++;
      return new Response(new ReadableStream<Uint8Array>({
        start(stream) { stream.enqueue(bodies[0].slice(0, 10)); },
        pull() { selected.abort("PRIVATE"); },
        cancel() { canceled = true; },
      }));
    }, async () => {
      await rejects(entry.packageBytes(selected.signal), "cancel");
      await rejects(entry.packageBytes(selected.signal), "cancel");
    });
    expect({ calls, canceled }).toEqual({ calls: 1, canceled: true });
    await mocked(async () => new Response(null, { status: 302 }), () => rejects(entry.packageBytes(), "network"));
    const bytes = await mocked(async () => new Response(bodies[0]), () => entry.packageBytes());
    expect(bytes.length).toBe(entry.size);
  });
}
