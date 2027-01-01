#!/bin/sh
# Opt-in macOS arm64 probe. Run in a logged-in desktop session, on an idle Mac.
# sh scripts/measure-library.sh > .nsh/library.json
set -eu
cd -P "$(dirname "$0")/.."
exec python3 -I -B - "$@" <<'PY'
import hashlib
import json
import math
import os
import platform
import re
import secrets
import runpy
import shutil
import statistics
import time
import subprocess
import sys
import tempfile
from pathlib import Path

root = Path.cwd()
sizes = (10000, 50000)
phases = ("before", "building", "indexed", "released", "after")


def validate(series, count):
    values = sorted(sample["ms"] for sample in series["samples"])
    if (len(values) != count or series["count"] != count or
            not all(math.isfinite(x) and x >= 0 for x in values) or
            series["p95_ms"] != values[math.ceil(count * 0.95) - 1] or series["max_ms"] != values[-1]):
        raise SystemExit("Inconsistent raw samples and timing summary.")


def validate_slices(result):
    sliced = result["sliced"]
    validate(sliced["warm"], 50)
    if not sliced["superseded"]:
        raise SystemExit("A stale query published results.")
    pairs = zip([sliced["cold"]] + sliced["warm"]["samples"],
                [result["cold"]] + result["warm"]["samples"])
    for sample, reference in pairs:
        work = sample["slices_ms"]
        if (sample["query"] != reference["query"] or sample["hits"] != reference["hits"] or not work or
                not all(math.isfinite(x) and x >= 0 for x in work) or not math.isfinite(sample["ms"]) or
                sample["ms"] + len(work) * 0.001 < sum(work)):
            raise SystemExit("Inconsistent slice work, duration or result count.")


def validate_list(series, size):
    # Recompute the expected first fixture position, row marker and result
    # cardinality from the query schedule, independently of the app.
    expected = (("", 0, size), ("vol-01", 100, size // 10), ("air-18", 18, size // 100),
                ("air-39 vol-05", 539, size // 1000), ("Synth 2262", 2262, size // 5000),
                ("vol-06", 600, size // 10))
    # A separate 50-query series uses each first-row width once. Compute
    # expected counts and positions from fixture arithmetic, independently
    # of which results the list actually showed.
    warmup = len(expected)
    albums = (2, 3, 4, 5, 7, 8, 9)
    reserved = {first % 64 for _, first, _ in expected} | {100 * n % 64 for n in albums}
    markers = iter(sorted(set(range(64)) - reserved))
    for index in range(50):
        group, kind = divmod(index, 7)
        if kind == 3:
            album = albums[group]
            row = (f"vol-{album:02}", 100 * album, size // 10)
        else:
            n = next(markers)
            if kind in (0, 4):
                row = (f"air-{n:02}", n, size // 100)
            elif kind in (1, 6):
                title = 64 * (index + 2) + n
                row = (f"Synth {title:04}", title, size // 5000)
            else:
                album = (index + 1) % 10
                artist = (n - album * 100) % 64
                row = (f"air-{artist:02} vol-{album:02}", album * 100 + artist, size // 1000)
        expected += (row,)
    validate(series, len(expected))
    frames = []
    for sample, (query, first, hits) in zip(series["samples"], expected):
        frame = sample["frame_ms"]
        if (sample["query"] != query or sample["first"] != first or sample["hits"] != hits or
                sample["row_width"] != 640 + first % 64 or sample["row_height"] != 61 or
                series["width"] < sample["row_width"] or series["height"] < 61 or
                sample["viewable"] != min(hits, math.ceil(series["height"] / 61)) or
                not math.isfinite(frame) or frame < sample["ms"] or
                not math.isfinite(sample["query_frame_ms"]) or sample["query_frame_ms"] < frame):
            raise SystemExit("List layout, result order or frame callback did not match the query.")
        frames.append({"ms": frame})
    validate({"count": len(frames), "samples": frames, "p95_ms": series["frame_p95_ms"],
              "max_ms": series["frame_max_ms"]}, len(expected))
    measured = series["samples"][warmup:]
    if (len({row["row_width"] for row in series["samples"]}) != len(expected) or
            any(a["hits"] == b["hits"] for a, b in zip(measured, measured[1:])) or
            not any(row["hits"] == row["viewable"] for row in measured) or
            not any(row["hits"] > row["viewable"] for row in measured)):
        raise SystemExit("Missing distinct layout markers or changes in list length.")
    validate(dict(series["queries"], samples=[{"ms": row["query_frame_ms"]} for row in measured]), 50)


def validate_run(result, size):
    timing = result["imported"]
    timer = timing["timer"]
    if (result["tracks"] != size or timing["paths"] != size * 3 or timing["stats"] != size * 3 or
            not math.isfinite(timing["ms"]) or timing["ms"] <= 0 or
            timing["paired"] != [0, size // 2, size - 1] or result["cold"]["hits"] != size or
            result["cold"]["query"] != "sYnTh" or timer["period_ms"] != 16 or timer["callbacks"] < 1 or
            len(timer["gaps_ms"]) != timer["callbacks"] + 1 or timer["max_gap_ms"] != max(timer["gaps_ms"]) or
            not all(math.isfinite(ms) and ms >= 0 for ms in timer["gaps_ms"])):
        raise SystemExit("Incomplete import, pairing or timer samples.")
    validate(result["warm"], 50)
    validate_slices(result)
    counts = [size // 5000, size // 100, size // 10, size // 1000, 0] * 10
    if [x["hits"] for x in result["warm"]["samples"]] != counts:
        raise SystemExit("Unexpected hit counts.")
    if result["list"]["status"] == "ok":
        validate_list(result["list"], size)


def index_summary(samples):
    if set(samples) != set(phases) or any(len(samples[k]) < (2 if k == "building" else 30) for k in phases):
        raise SystemExit("Missing search cache samples.")
    last = -1
    for phase in phases:
        for elapsed, value in samples[phase]:
            if not math.isfinite(elapsed) or elapsed <= last or type(value) is not int or value <= 0:
                raise SystemExit("Invalid elapsed time or search cache footprint.")
            last = elapsed
    stable = {key: statistics.median(v for _, v in samples[key]) for key in ("before", "indexed", "after")}
    peak = max(v for key in ("building", "indexed") for _, v in samples[key])
    return {"tracks": 50000, "stable_bytes": stable, "peak_bytes": peak,
            "sample_columns": ["elapsed_ms", "phys_footprint_bytes"], "samples": samples}


def profile_index(executable, data, env):
    # Same rusage structure and exact-child sampling as the plugin benchmark.
    sample = runpy.run_path(str(root / "scripts/measure-plugins.py"))["reader"]()
    samples = {phase: [] for phase in phases}
    started = time.monotonic()
    with subprocess.Popen([executable, "index"], cwd=executable.parent, env=env, stdin=subprocess.DEVNULL,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as process:
        index = -1
        try:
            while process.poll() is None:
                elapsed = time.monotonic() - started
                if elapsed > 60:
                    raise SystemExit("Timed out measuring the search index footprint.")
                if index + 1 < len(phases) and (data / ("mark-" + phases[index + 1])).is_file():
                    index += 1
                if index >= 0:
                    try:
                        value = sample(process.pid)
                    except OSError:
                        if process.poll() is None:
                            raise
                        break
                    if value:
                        samples[phases[index]].append([round(elapsed * 1000, 3), value])
                time.sleep(0.025)
        finally:
            if process.poll() is None:
                process.kill()
    if process.returncode or json.loads((data / "result.json").read_text()) != {"tracks": 50000, "released": True}:
        raise SystemExit("Search cache process failed.")
    return index_summary(samples)


if sys.argv[1:2] == ["--verify"] and len(sys.argv) == 3:
    report = json.loads(Path(sys.argv[2]).read_bytes())
    if (report["scenario"] != "local-library" or len(report["runs"]) != len(sizes) or
            report["index"] != index_summary(report["index"]["samples"])):
        raise SystemExit("Library measurement summary did not reproduce.")
    for result, size in zip(report["runs"], sizes):
        validate_run(result, size)
        if result["list"]["status"] != "ok":
            raise SystemExit("List measurement incomplete.")
    print("Verified imports, query timings, layout samples and search cache measurements.")
    raise SystemExit(0)

if len(sys.argv) != 1 or platform.system() != "Darwin" or platform.machine() != "arm64":
    raise SystemExit("Usage on macOS arm64: sh scripts/measure-library.sh > library.json")
cli = shutil.which(os.environ.get("NSH") or str(root / ".tools/nsh/bin/nsh")) or shutil.which("nsh")
if not cli:
    raise SystemExit("Set NSH to the path of the NSH 0.12.0 CLI.")
cli = Path(cli).resolve()
tsc = Path(os.environ.get("NSH_TSC") or root / ".tools/typescript/lib/tsc").resolve(strict=True)
os.umask(0o077)
scratch = root / ".nsh/work"
scratch.mkdir(parents=True, exist_ok=True)

with tempfile.TemporaryDirectory(prefix="measure-library-", dir=scratch) as tmp:
    work = Path(tmp).resolve()
    project = work / "project"
    for path in (project / "src", project / "tests", work / "tmp", work / "home"):
        path.mkdir(parents=True)
    name = "ToneplyLibraryBench"
    app_id = "io.github.kiritoxdone.toneply.library.p" + secrets.token_hex(8)
    env = dict(PATH="/usr/bin:/bin:/usr/sbin:/sbin", LANG="en_US.UTF-8", TMPDIR=str(work / "tmp"),
               NSH_TSC=str(tsc), CARGO_HOME=str(work / "cargo"), CARGO_NET_OFFLINE="true",
               CARGO_TARGET_DIR=str(work / "target"))

    def run(*command, home=work / "home", timeout=90):
        isolated = dict(env, HOME=str(home), CFFIXED_USER_HOME=str(home))
        result = subprocess.run(command, cwd=project, env=isolated, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=timeout)
        if result.returncode:
            detail = result.stdout[-1500:].replace(str(work), "<probe>").replace(str(root), "<project>")
            raise SystemExit(f"{Path(command[0]).name} failed ({result.returncode})\n{detail}")
        return result.stdout

    if not re.search(r"\bnsh 0\.12\.0\b", run(cli, "--offline", "--version")):
        raise SystemExit("Expected the local NSH 0.12.0 toolchain.")
    digest = hashlib.sha256()
    for source in ("src/local.ts", "src/localSearch.ts", "src/lyrics.ts", "src/media.ts",
                   "tests/LibraryBenchmark.tsx"):
        data = (root / source).read_bytes()
        (project / source).write_bytes(data)
        digest.update(source.encode() + b"\0" + hashlib.sha256(data).digest())
    roots = {}
    for size in (*sizes, "index"):
        data = work / str(size) / "Library/Application Support" / app_id
        data.mkdir(parents=True)
        roots[str(size)] = str(data)
    (project / "nsh.json").write_text(json.dumps({
        "id": app_id, "name": name, "version": "0.0.1", "build": 1,
        "application": {"quitMode": "explicit"},
        "capabilities": {"application": True, "windows": {"kinds": ["normal"], "overlay": True},
                         "fs": {"write": ["${dataDir}"]}},
    }))
    (project / "tsconfig.json").write_text(json.dumps({
        "extends": "./.nsh/tsconfig.json", "include": ["App.tsx", "tests/LibraryBenchmark.tsx", "src/*.ts"],
    }))
    (project / "App.tsx").write_text(
        'import { mount } from "nsh";\nimport { LibraryBenchmark } from "./tests/LibraryBenchmark";\n'
        'mount(LibraryBenchmark, ' + json.dumps({"roots": roots}) + ');\n')
    run(cli, "--offline", "check")
    run(cli, "--offline", "package", "--target", "macos", "--arch", "arm64", "--sign", "-", "--out", work / "out")
    bundle = work / "out" / (name + ".app")
    run("/usr/bin/codesign", "--verify", "--deep", "--strict", bundle)
    runs = []
    for size in sizes:
        run(bundle / "Contents/MacOS" / name, str(size), home=work / str(size), timeout=180)
        report = Path(roots[str(size)]) / "result.json"
        if not report.is_file():
            raise SystemExit(f"No isolated report for {size} tracks.")
        result = json.loads(report.read_text())
        if "error" in result:
            raise SystemExit(f"{size} tracks: {result['error']}")
        validate_run(result, size)
        runs.append(result)
    isolated = dict(env, HOME=str(work / "index"), CFFIXED_USER_HOME=str(work / "index"))
    index = profile_index(bundle / "Contents/MacOS" / name, Path(roots["index"]), isolated)

print(json.dumps({
    "scenario": "local-library", "host": "NSH 0.12.0 macOS arm64 Release", "macos": platform.mac_ver()[0],
    "source_sha256": digest.hexdigest(), "synthetic": True,
    "fixture": "In-memory WAV metadata, reversed .lrc and .zh.lrc, generated artist and album. No playback or media I/O.",
    "clock": "performance.now", "p95": "nearest rank",
    "timer": "16 ms JS interval during add, including both edge gaps. Use the separate play-button benchmark for input latency.",
    "sliced": "Timer-dispatched cold and 50 warm searches. ms includes scheduling, slices_ms measures only work inside each callback.",
    "list": "After filtering, row assignment to matching first-row text block onLayout (ms) and the subsequent requestAnimationFrame (frame_ms). query_frame_ms also includes filtering and scheduling. The first-row width encodes its fixture ID. queries excludes the first six setup samples and includes 50 nonempty searches. Display latency is unmeasured.",
    "index": index, "runs": runs,
}, ensure_ascii=False, allow_nan=False, separators=(",", ":")))
if any(result["list"]["status"] != "ok" for result in runs):
    raise SystemExit("List measurement incomplete. See list.missing and list.waiting_for in the JSON.")
PY
