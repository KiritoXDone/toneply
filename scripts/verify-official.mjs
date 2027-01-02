// Explicit live check. NSH runs the same transport, trust root and parser as
// the player. No extensions, audio, user profiles or real music APIs are used.
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";

if (process.env.TONEPLY_LIVE_REPOSITORY !== "1") {
  console.log("Skipped the live repository check. Set TONEPLY_LIVE_REPOSITORY=1 to run it.");
  process.exit(0);
}
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(readFileSync(join(root, "nsh.json"), "utf8"));
const release = resolve(process.argv[2] || join(root, "dist", "sources", "Toneply-Plugins-" + manifest.version + ".toneplyrepo"));
const stat = lstatSync(release);
if (!stat.isFile() || stat.size <= 72 || stat.size > 16 * 1024 * 1024 || !release.endsWith(".toneplyrepo"))
  throw Error("Expected a regular .toneplyrepo release file.");
const target = { darwin: "macos", win32: "windows", linux: "linux" }[process.platform];
if (!target) throw Error("Run the release check on a supported desktop.");
const local = join(root, ".tools/nsh/bin", process.platform === "win32" ? "nsh.exe" : "nsh");
const binary = process.env.NSH || (existsSync(local) ? local : "nsh");
const cli = /[\\/]/.test(binary) ? resolve(binary) : binary;
const base = join(root, ".nsh/work");
mkdirSync(base, { recursive: true });
const work = mkdtempSync(join(base, "repository-live-"));
try {
  const project = join(work, "project");
  const env = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, CARGO_NET_OFFLINE: "true",
    NSH_TSC: resolve(process.env.NSH_TSC || join(root, ".tools/typescript/lib/tsc")),
    HOME: work, CFFIXED_USER_HOME: work, USERPROFILE: work, APPDATA: work, LOCALAPPDATA: work,
    XDG_CONFIG_HOME: work, XDG_DATA_HOME: work, XDG_CACHE_HOME: work, TMPDIR: work, TMP: work, TEMP: work };
  for (const dir of ["src", "tests"]) mkdirSync(join(project, dir), { recursive: true });
  for (const file of ["pluginRepository", "sourceLimits", "media", "repositoryKey"])
    copyFileSync(join(root, "src", file + ".ts"), join(project, "src", file + ".ts"));
  for (const file of ["tsconfig.json", "tests/OfficialDownload.tsx"]) copyFileSync(join(root, file), join(project, file));
  // Probe uses only the two exact source catalog paths. Verify the host grants HTTPS GET to them.
  const http = [
    ["api.github.com", "/repos/Kindness-Net/toneply-plugins/contents/sources/"],
    ["raw.githubusercontent.com", "/Kindness-Net/toneply-plugins/main/sources/"],
  ].map(([host, pathPrefix]) => ({ host, methods: ["GET"], scheme: "https", port: 443, pathPrefix }));
  const wildcard = manifest.capabilities.network.http.some(item =>
    item.host === "*" && item.port === 443 && (item.scheme === "https" || isDeepStrictEqual(item.schemes, ["https"])) &&
    Array.isArray(item.methods) && item.methods.includes("GET"));
  if (!wildcard) {
    for (const rule of http) {
      if (manifest.capabilities.network.http.filter(item => isDeepStrictEqual(item, rule)).length !== 1)
        throw Error("Missing or duplicate official repository grant for " + rule.host);
    }
  }
  writeFileSync(join(project, "nsh.json"), JSON.stringify({
    id: manifest.id + ".distributionprobe", name: "Distribution Probe", version: manifest.version,
    capabilities: { windows: { kinds: ["normal"] }, network: { http } },
  }));
  writeFileSync(join(project, "App.tsx"),
    'import { mount } from "nsh";\nimport { OfficialDownload } from "./tests/OfficialDownload";\n' +
    'mount(OfficialDownload, {expected:"' + readFileSync(release).toString("base64") + '"});\n');
  const input = `
    await app.waitUntil(() => app.texts().some(t => /PASS|FAIL/.test(t)), {timeout: 80000});
    const report = app.texts().join(" ");
    console.log(report);
    if (!report.startsWith("PASS")) throw Error(report);
  `;
  for (const args of [["check"], ["test", "App.tsx", "--target", target, "--headless", "--release"]]) {
    const child = spawnSync(cli, ["--offline", ...args], {
      cwd: project, env, input: args[0] === "check" ? "" : input, timeout: 110_000,
      encoding: "utf8", windowsHide: true, maxBuffer: 1024 * 1024,
    });
    if (child.error) throw child.error;
    const lines = (child.stdout + "\n" + child.stderr).split("\n");
    const summary = lines.find(row => /^(PASS|FAIL) /.test(row));
    if (child.status || (args[0] === "test" && !summary?.startsWith("PASS "))) {
      const hint = lines.filter(line => line && line.length < 300).slice(-6).join("\n");
      throw Error(summary || hint || "NSH distribution probe failed.");
    }
    if (summary) console.log(summary);
  }
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 3 });
}
