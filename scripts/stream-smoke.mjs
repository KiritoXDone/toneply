#!/usr/bin/env node
// node scripts/stream-smoke.mjs                 in-memory checks only
// node scripts/stream-smoke.mjs --run [direct retry errors switch offline]
// Node 18.2+ and NSH 0.12.0. Only --run starts a loopback server and a native host.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const routes = {
  direct: ["ready"], retry: ["missing-1", "ready"], errors: ["missing-1", "missing-2"],
  switch: ["ready"], offline: ["ready"],
};
const modes = Object.keys(routes);
const seconds = 64, rate = 44100, total = 44 + seconds * rate * 4;
const header = Buffer.alloc(44), silence = Buffer.alloc(65536);
header.write("RIFF", 0);
header.writeUInt32LE(total - 8, 4);
header.write("WAVEfmt ", 8);
header.writeUInt32LE(16, 16);
header.writeUInt16LE(1, 20);
header.writeUInt16LE(2, 22);
header.writeUInt32LE(rate, 24);
header.writeUInt32LE(rate * 4, 28);
header.writeUInt16LE(4, 32);
header.writeUInt16LE(16, 34);
header.write("data", 36);
header.writeUInt32LE(total - 44, 40);

function span(range) {
  if (range === undefined) return [0, total - 1];
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (!match || (!match[1] && !match[2])) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, total - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
  if (start <= end && start < total) return [start, end];
}

function fixture(port, mode) {
  const host = "127.0.0.1:" + port, prefix = "/" + randomBytes(16).toString("hex");
  const base = "http://" + host + prefix;
  const app = 'import { mount } from "nsh";\nimport { StreamProbe } from "./tests/StreamProbe";\n' +
    "mount(() => StreamProbe(" + JSON.stringify({ base, mode, seconds }) + "));\n";
  const manifest = {
    name: "ToneplyStreamProbe", id: "io.github.kiritoxdone.toneply.streamprobe", version: "0.1.0",
    capabilities: { audio: true, windows: { kinds: ["normal"] }, network: { http: [
      { host: "127.0.0.1", port, schemes: ["http"], methods: ["GET", "HEAD"], pathPrefix: prefix },
    ] } },
  };
  const rows = [];
  function handle(req, res) {
    function empty(status, headers = {}) {
      res.writeHead(status, { "Cache-Control": "no-store", "Content-Length": 0, ...headers });
      res.end();
    }
    if (req.headers.host !== host || !req.url.startsWith(prefix + "/") || !["GET", "HEAD"].includes(req.method))
      return empty(404);
    const match = /^(ready|missing-[12]|stale)\.wav$/.exec(req.url.slice(prefix.length + 1));
    const row = { route: match?.[1] ?? "unknown", method: req.method, sent: 0, status: 404, start: 0 };
    rows.push(row);
    // Never serve a file, proxy another address or return a redirect.
    if (row.route !== "ready" || !routes[mode].includes(row.route)) return empty(404);
    const segment = span(req.headers.range);
    if (!segment) {
      row.status = 416;
      return empty(416, { "Content-Range": "bytes */" + total });
    }
    const [start, end] = segment;
    row.start = start;
    const headers = { "Content-Type": "audio/wav", "Cache-Control": "no-store",
      "Accept-Ranges": "bytes", "Content-Length": end - start + 1 };
    row.status = req.headers.range ? 206 : 200;
    if (row.status === 206) headers["Content-Range"] = "bytes " + start + "-" + end + "/" + total;
    res.writeHead(row.status, headers);
    if (req.method === "HEAD") return res.end();
    // Pace delivery so a seek can occur before the entire recording arrives.
    let offset = start, timer;
    const schedule = () => { if (!res.destroyed) timer = setTimeout(write, 24); };
    function write() {
      if (res.destroyed) return;
      const part = offset < header.length ? header.subarray(offset, Math.min(header.length, end + 1)) :
        silence.subarray(0, Math.min(silence.length, end - offset + 1));
      row.sent += part.length;
      offset += part.length;
      if (offset > end) return res.end(part);
      if (res.write(part)) schedule();
      else res.once("drain", schedule);
    }
    res.once("close", () => clearTimeout(timer));
    write();
  }
  return { app, manifest, handle, host, prefix, rows };
}

function verify(mode, rows) {
  // The OS may send several GETs, HEADs and byte ranges for one URL. The
  // player's resolver count and distinct URLs are the retry boundary.
  assert.deepEqual([...new Set(rows.map(r => r.route))], routes[mode], "unexpected HTTP source sequence");
  for (const route of routes[mode]) {
    if (route === "ready") {
      assert.ok(rows.some(r => r.route === route && r.method === "GET" && r.sent > 44), "missing audio payload");
    } else {
      assert.ok(rows.some(r => r.route === route && r.status === 404), "missing rejected URL");
    }
  }
}

// Playback imports a bundled demo even when used only with a remote queue.
// Satisfy both imports with test bytes. The resolver never points to either.
function silentAsset() {
  const frame = Buffer.alloc(Math.floor(144 * 128000 / rate));
  frame.writeUInt32BE(0xfffb9000); // MPEG-1 Layer III, 128 kb/s, zero side information and data.
  return Buffer.concat(Array(8).fill(frame));
}

function selfTest() {
  assert.equal(header.readUInt32LE(4) + 8, total);
  assert.equal(header.readUInt32LE(40) / header.readUInt32LE(28), seconds);
  assert.equal(silence.some(Boolean), false);
  assert.equal(silentAsset().length, 417 * 8);
  assert.deepEqual(span(undefined), [0, total - 1]);
  assert.deepEqual(span("bytes=0-1"), [0, 1]);
  assert.deepEqual(span("bytes=-8"), [total - 8, total - 1]);
  assert.deepEqual(span("bytes=100-"), [100, total - 1]);
  assert.deepEqual(span("bytes=1-99999999"), [1, total - 1]);
  for (const bad of ["bytes=4-3", "bytes=-", "bytes=-0", "bytes=1-2,5-6", "bytes=" + total + "-"])
    assert.equal(span(bad), undefined);
  for (const mode of modes) {
    const f = fixture(32100, mode);
    const rule = f.manifest.capabilities.network.http[0];
    assert.equal(rule.pathPrefix, f.prefix);
    assert.ok(f.app.includes("http://" + rule.host + ":" + rule.port + rule.pathPrefix));
    function request(route, range, method = "GET", host = f.host, prefix = f.prefix) {
      const response = { writeHead(code, headers) { this.code = code; this.headers = headers; },
        once() {}, end(bytes) { this.bytes = bytes; } };
      f.handle({ url: prefix + "/" + route + ".wav", method, headers: { host, range } }, response);
      return response;
    }
    assert.equal(request("ready", "bytes=0-1", "POST").code, 404);
    assert.equal(request("ready", "bytes=0-1", "GET", "elsewhere.invalid").code, 404);
    assert.equal(request("ready", "bytes=0-1", "GET", f.host, "/unknown").code, 404);
    assert.equal(f.rows.length, 0);
    for (const route of routes[mode]) {
      if (route !== "ready") {
        assert.equal(request(route).code, 404);
        continue;
      }
      assert.equal(request(route, undefined, "HEAD").headers["Content-Length"], total);
      assert.equal(request(route, "bytes=3-1").code, 416);
      assert.equal(request(route, "bytes=0-3").bytes.toString(), "RIFF");
      const slice = request(route, "bytes=44-99");
      assert.equal(slice.code, 206);
      assert.equal(slice.headers["Content-Range"], "bytes 44-99/" + total);
      assert.deepEqual(slice.bytes, Buffer.alloc(56));
    }
    verify(mode, f.rows);
    assert.equal(request("stale").code, 404);
    assert.throws(() => verify(mode, f.rows));
  }
  console.log("PASS in-memory fixture checks (no server or player started)");
}

async function prepare(dir) {
  for (const path of ["src", "tests", "assets/FirstPlay"]) await mkdir(join(dir, path), { recursive: true });
  for (const file of ["tsconfig.json", "tests/StreamProbe.tsx", "src/playback.ts", "src/queue.ts",
    "src/audioSource.ts", "src/media.ts", "src/lyrics.ts"]) {
    await copyFile(join(root, file), join(dir, file));
  }
  await writeFile(join(dir, "assets/FirstPlay/tide.mp3"), silentAsset());
  await writeFile(join(dir, "assets/FirstPlay/tide.lrc"), "[00:00.00]Test\n");
}

function runHost(nsh, target, mode, dir, signal) {
  const expected = "PASS " + target + " " + mode + " ";
  const steps = [
    'const result = () => app.texts().find(t => /^(PASS|FAIL) /.test(t));',
    'await app.waitUntil(() => !!result(), { timeout: 38000 });',
    'console.log(result());',
    'if (!result().startsWith(' + JSON.stringify(expected) + ')) throw Error(result());',
  ].join("\n");
  return new Promise((resolveRun, reject) => {
    const args = ["--offline", "test", "App.tsx", "--target", target, "--headless", "--release", "-v"];
    const child = spawn(nsh, args, {
      cwd: dir, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
      env: { ...process.env, CARGO_NET_OFFLINE: "true", NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" },
    });
    let tail = "", killed = false;
    const collect = data => { tail = (tail + data).slice(-8192); };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.stdin.on("error", () => {}); // Failed launches are handled below.
    child.stdin.end(steps + "\n");
    const stop = () => { killed = true; child.kill(); };
    const timer = setTimeout(stop, 60000);
    signal.addEventListener("abort", stop, { once: true });
    let launchError;
    child.once("error", e => { launchError = e; });
    child.once("close", code => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (launchError) return reject(launchError);
      const line = tail.replace(/\x1b\[[0-9;]*m/g, "").match(/\b(?:PASS|FAIL) [^\r\n]{1,240}/)?.[0];
      if (line) console.log(line.replace(/https?:\/\/\S+/g, "[local]"));
      if (killed || code !== 0) {
        if (!line) console.error(tail.trim().split(/\r?\n/).slice(-6).join("\n").replace(/https?:\/\/\S+/g, "[local]"));
        return reject(Error(mode + (killed ? " interrupted or timed out" : " native test exited " + code)));
      }
      resolveRun();
    });
  });
}

async function run(selected) {
  const target = { darwin: "macos", win32: "windows" }[process.platform];
  if (!target) throw Error("Native stream smoke tests require macOS or Windows.");
  const stock = join(root, ".tools/nsh/bin", target === "windows" ? "nsh.exe" : "nsh");
  const cli = process.env.NSH || (existsSync(stock) ? stock : "nsh");
  const nsh = /[\\/]/.test(cli) ? resolve(cli) : cli;
  const dir = await mkdtemp(join(tmpdir(), "toneply-stream-"));
  let current;
  const server = createServer((req, res) => {
    if (!current) { res.writeHead(404); res.end(); return; }
    current.handle(req, res);
  });
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await prepare(dir);
    await new Promise((ok, fail) => {
      server.once("error", fail);
      server.listen(0, "127.0.0.1", ok);
    });
    const { port } = server.address();
    for (const mode of selected) {
      current = fixture(port, mode);
      current.manifest.dataDir = join(dir, "data");
      await writeFile(join(dir, "nsh.json"), JSON.stringify(current.manifest));
      await writeFile(join(dir, "App.tsx"), current.app);
      controller.signal.throwIfAborted();
      console.log("BEGIN", target, mode);
      const { rows } = current;
      try {
        await runHost(nsh, target, mode, dir, controller.signal);
        verify(mode, rows);
      } finally {
        current = undefined;
        server.closeAllConnections();
        const ranges = rows.filter(r => r.status === 206 && r.sent > 0);
        console.log("HTTP", mode, "requests=" + rows.length, "404=" + rows.filter(r => r.status === 404).length,
          "206=" + ranges.length, "nonzeroOffset=" + ranges.some(r => r.start > 0),
          "bytes=" + rows.reduce((n, r) => n + r.sent, 0));
      }
    }
    console.log("PASS", target, selected.length, "native stream cases");
  } finally {
    controller.abort();
    if (server.listening) {
      await new Promise(done => { server.close(done); server.closeAllConnections(); });
    }
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }
}

const [, , choice, ...cases] = process.argv;
if ((choice && choice !== "--run") || cases.some(mode => !modes.includes(mode))) {
  console.error("Usage: node scripts/stream-smoke.mjs [--run [" + modes.join(" ") + "]]");
  process.exitCode = 2;
} else {
  selfTest();
  if (choice === "--run") await run(cases.length ? cases : modes);
}
