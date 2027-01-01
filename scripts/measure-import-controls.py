"""Measure playback controls during imports or queue operations on 50,000 simulated tracks."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import re
import secrets
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent.parent
STEPS = r"""
import { test, open } from "nsh/test";

test("measure play and pause against a running scan", async () => {
  const app = await open("./App.tsx");
  const check = (ok: unknown, message: string) => { if (!ok) throw Error(message); };
  const hasClock = typeof performance !== "undefined" && typeof performance.now === "function";
  const now = hasClock ? () => performance.now() : () => Date.now();
  const ready = (state: string) => app.texts().includes("mode-" + state);
  const button = () => app.accessibility("id:play")?.name ?? "";
  await app.waitUntil(() => ready("idle") && button().includes("播放"));
  check(app.accessibility("id:mute")?.name === "取消静音", "the app is not muted");
  let serial = 0;
  async function toggle(round: number, input: string) {
    const action = ++serial % 2 ? "play" : "pause";
    const next = action === "play" ? "暂停" : "播放";
    const stamp = Date.now(), at = now();
    if (input === "space") await app.keyboard.press("space");
    else await app.press("id:play");
    if (!button().includes(next)) await app.waitUntil(() => button().includes(next), { timeout: 3000 });
    const ms = Math.round((now() - at) * 1000) / 1000;
    check(Math.abs(Date.now() - stamp - ms) < 3, "driver clock jump");
    const prefix = "sample-" + serial + " ";
    const find = () => app.texts().find(row => row.startsWith(prefix) || row.startsWith("invalid"));
    await app.waitUntil(() => !!find(), { timeout: 6000 });
    const line = find()!;
    check(line.startsWith(prefix), line);
    check(app.accessibility("id:mute")?.name === "取消静音", "mute changed");
    const { received, ...result } = JSON.parse(line.slice(prefix.length));
    result.dispatch_ms = received - stamp;
    result.command_frame_ms = Math.round((result.dispatch_ms + result.frame_ms) * 1000) / 1000;
    check(result.action === action && result.input === input, "wrong action or input route");
    if (round >= 0) console.log("TP_INPUT " + JSON.stringify({ round, ms, ...result }));
  }
  for (const input of ["space", "button"]) {
    await toggle(-1, input);
    await toggle(-1, input);
    for (let round = 0; round < 5; round++) {
      // Alternate order. Finish the active import before every idle block.
      for (const loaded of (round % 2 ? [true, false] : [false, true])) {
        if (loaded) {
          await app.press("id:load");
          await app.waitUntil(() => ready("scanning") || ready("failed"), { timeout: 15000 });
          check(ready("scanning"), "scan failed");
        }
        // The previous load command targeted the probe. Return the pointer
        // to the non-editable main window before sending keys.
        if (input === "space") await app.hover("id:main-content");
        for (let i = 0; i < 10; i++) {
          check(ready(loaded ? "scanning" : "idle"), "wrong mode");
          await toggle(round, input);
        }
        if (loaded) {
          await app.press("id:load");
          await app.waitUntil(() => ready("idle") || ready("failed"), { timeout: 15000 });
          check(ready("idle"), "scan failed on shutdown");
        }
      }
    }
  }
  console.log("TP_CLOCK " + (hasClock ? "performance.now" : "Date.now"));
}, 180_000);
"""


QUEUE = r"""
const result = () => app.texts().find(line => line.startsWith("queue-data ") || line.startsWith("queue-failed "));
await app.waitUntil(() => !!result(), { timeout: 60000 });
if (!result().startsWith("queue-data ")) throw Error(result());
console.log("TP_QUEUE " + result().slice(11));
"""


def distribution(samples, expected=25):
    data = sorted(samples)
    if len(data) != expected or not all(type(value) in (int, float) and math.isfinite(value) and value >= 0
                                        for value in data):
        raise ValueError(f"Expected {expected} finite, nonnegative samples.")
    return {"count": len(data), "p50": data[math.ceil(len(data) * .5) - 1],
            "p95": data[math.ceil(len(data) * .95) - 1], "max": data[-1]}


def analyze(samples):
    inputs = ("space", "button")
    expected = [(device, block, mode, action) for device in inputs for block in range(5)
                for mode in ((True, False) if block % 2 else (False, True))
                for _ in range(5) for action in ("play", "pause")]
    if [(r["input"], r["round"], r["loaded"], r["action"]) for r in samples] != expected:
        raise ValueError("Wrong sample schedule.")
    last = batches = 0
    for row in samples:
        if (type(row["loaded"]) is not bool or
                any(type(row[k]) is not int for k in ("before", "after", "round", "batches")) or
                row["batches"] < batches or row["before"] < last or row["after"] < row["before"] or
                (row["after"] > row["before"]) != row["loaded"] or row["frame_ms"] < row["handler_ms"] or
                (row["loaded"] and row["batches"] == 0) or
                type(row["dispatch_ms"]) is not int or row["dispatch_ms"] > row["ms"] + 2 or
                abs(row["command_frame_ms"] - row["dispatch_ms"] - row["frame_ms"]) > .001 or
                not row["frame_ms"] <= row["state_ms"] <= row["confirmed_ms"] or
                (row["advance_ms"] <= 15 if row["action"] == "play" else row["advance_ms"] != 0)):
            raise ValueError("Unconfirmed import or frame progress.")
        last, batches = row["after"], row["batches"]
    fields = ("ms", "dispatch_ms", "handler_ms", "frame_ms", "command_frame_ms", "state_ms", "confirmed_ms", "advance_ms")
    result = {}
    for device in inputs:
        result[device] = {}
        for loaded in [False, True]:
            for action in ["play", "pause"]:
                group = [r for r in samples if r["input"] == device and r["loaded"] == loaded and r["action"] == action]
                result[device][("scan_" if loaded else "idle_") + action] = {
                    key: distribution(row[key] for row in group) for key in fields
                }
    return result


def analyze_queue(raw):
    rows = raw["samples"]
    counters = ("tracks", "shuffled", "serialized_keys", "bytes", "prepare_calls", "selection_calls")
    if (any(type(raw[k]) is not int for k in counters) or raw["tracks"] != 50000 or raw["shuffled"] != 49999 or
            any(type(r["index"]) is not int for r in rows) or
            [r["index"] for r in rows] != [49999 - (i + 2) * 41 for i in range(50)] or
            any(r["settled_ms"] < r["handler_ms"] for r in rows) or
            not 0 <= raw["serialized_keys"] <= raw["shuffled"] or raw["bytes"] <= 0 or
            min(raw["prepare_calls"], raw["selection_calls"]) < 0):
        raise ValueError("Incomplete queue or encoding samples.")
    return {"handler_ms": distribution((r["handler_ms"] for r in rows), 50),
            "settled_ms": distribution((r["settled_ms"] for r in rows), 50),
            "encode_ms": distribution(raw["encoding"], 20)}


def measure(work, queue):
    cli = shutil.which(os.environ.get("NSH") or str(ROOT / ".tools/nsh/bin/nsh")) or shutil.which("nsh")
    if not cli:
        raise SystemExit("Set NSH to the NSH 0.12.0 CLI.")
    cli = Path(cli).resolve(strict=True)
    env = dict(os.environ, NSH_TSC=str(Path(os.environ.get("NSH_TSC") or ROOT / ".tools/typescript/lib/tsc").resolve()),
               CARGO_NET_OFFLINE="true", CARGO_TARGET_DIR=os.environ.get("CARGO_TARGET_DIR") or str(ROOT / ".nsh/check-target"))
    version = subprocess.check_output([cli, "--offline", "--version"], cwd=work, env=env, text=True)
    if not re.search(r"\bnsh 0\.12\.0\b", version):
        raise SystemExit("Expected NSH 0.12.0.")
    if (ROOT / ".nsh/cargo/registry").is_dir():
        env["CARGO_HOME"] = str(ROOT / ".nsh/cargo")
    for name in ["assets", "src", "ext"]:
        shutil.copytree(ROOT / name, work / name, ignore=shutil.ignore_patterns("target", ".git", ".nsh"))
    entry = "QueueBenchmark" if queue else "ImportControls"
    for name in ["nsh.lock", "tsconfig.json", "templates/theme/sdk.ts",
                 f"tests/{entry}.tsx", "tests/LibraryBenchmark.tsx"]:
        (work / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / name, work / name)
    source = hashlib.sha256()
    for path in sorted(work.rglob("*")):
        if path.is_file():
            source.update(str(path.relative_to(work)).encode() + b"\0" + hashlib.sha256(path.read_bytes()).digest())
    config = json.loads((ROOT / "nsh.json").read_bytes())
    config.update(id="io.github.kiritoxdone.toneply.input.p" + secrets.token_hex(8), name="Input measurement")
    config["capabilities"].pop("network", None)
    (work / "nsh.json").write_text(json.dumps(config))
    (work / "App.tsx").write_text(
        f'import {{ mount }} from "nsh";\nimport {{ {entry} }} from "./tests/{entry}";\nmount({entry});\n')
    # Separate the measurement's app state and plugins from normal use.
    profile = work / "profile"
    profile.mkdir()
    env.setdefault("RUSTUP_HOME", str(Path.home() / ".rustup"))
    env.setdefault("CARGO_HOME", str(Path.home() / ".cargo"))
    env.update(HOME=str(profile), CFFIXED_USER_HOME=str(profile))
    # An entry driven on stdin is capped at 30 seconds by NSH. A named
    # test can give the native input driver and the scanner separate time.
    if not queue:
        (work / "Inputs.test.ts").write_text(STEPS)
    entry = "App.tsx" if queue else "Inputs.test.ts"
    for command in [["check"], ["test", entry, "--target", "macos", "--headless", "--release"]]:
        run = subprocess.run([cli, "--offline", *command], cwd=work, env=env, text=True, input=QUEUE if queue else "",
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=600)
        if run.returncode or "ERROR " in run.stdout or "bundle failed:" in run.stdout:
            hint = run.stdout[-1600:].replace(str(work), "<test>").replace(str(ROOT), "<project>")
            raise SystemExit(hint)
    lines = run.stdout.splitlines()
    if queue:
        values = [json.loads(line[9:]) for line in lines if line.startswith("TP_QUEUE ")]
        if len(values) != 1:
            raise SystemExit("Missing queue measurement.")
        raw = values[0]
        print(json.dumps({
            "scenario": "local-queue", "source_sha256": source.hexdigest(), "macos": platform.mac_ver()[0],
            "host": "NSH 0.12.0 macOS arm64 Release headless", "p95": "nearest rank",
            "clock": "Paused selections in Toneply without mounted queue, media or I/O. Settled includes the next zero-delay timer. Encoding excludes disk I/O.",
            "summary": analyze_queue(raw), "raw": raw,
        }, allow_nan=False, separators=(",", ":")))
        return
    clocks = [line[9:] for line in lines if line.startswith("TP_CLOCK ")]
    if len(clocks) != 1 or clocks[0] not in ("performance.now", "Date.now"):
        raise SystemExit("Missing input timer evidence.")
    raw = [json.loads(line[9:]) for line in lines if line.startswith("TP_INPUT ")]
    print(json.dumps({
        "scenario": "playback-during-scan", "source_sha256": source.hexdigest(), "driver_clock": clocks[0],
        "host": "NSH 0.12.0 macOS arm64 Release headless", "macos": platform.mac_ver()[0],
        "fixture": "Muted first-play track. Independent LocalSession scans 50k WAVs and 100k lyric paths with in-memory metadata.",
        "clock": "ms includes the driver's quiet wait. dispatch_ms compares Date.now across processes. command_frame_ms adds the first application frame interval. state_ms waits for state and play progress. confirmed_ms also waits for file activity. advance_ms is media time. No acoustic or display latency.",
        "p95": "nearest rank", "summary": analyze(raw), "samples": raw,
    }, allow_nan=False, separators=(",", ":")))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", type=Path, help="Recompute statistics from a saved JSON result.")
    parser.add_argument("--queue", action="store_true", help="Measure paused local queue changes and shuffle snapshot encoding.")
    args = parser.parse_args()
    if args.verify:
        report = json.loads(args.verify.read_bytes())
        if report["scenario"] == "local-queue":
            if report["summary"] != analyze_queue(report["raw"]):
                raise SystemExit("Queue benchmark summary did not reproduce.")
            print("Verified 50 selection and 20 encoding samples.")
        elif report["scenario"] != "playback-during-scan" or report["summary"] != analyze(report["samples"]):
            raise SystemExit("Input benchmark summary did not reproduce.")
        else:
            print("Verified import progress, timing and all 200 samples.")
    else:
        if platform.system() != "Darwin" or platform.machine() != "arm64":
            raise SystemExit("Use an Apple Silicon Mac to capture the input benchmark.")
        os.umask(0o077)
        (ROOT / ".nsh/work").mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="import-control-", dir=ROOT / ".nsh/work") as tmp:
            measure(Path(tmp).resolve(), args.queue)
