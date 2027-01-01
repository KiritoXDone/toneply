"""Measure the real NSH plugin registry in a disposable macOS arm64 release host.

Example:
    python3 -B scripts/measure-plugins.py --package ../one --package ../two --package ../three --output .nsh/work/plugins.json

Pass three trusted source extensions in standalone directories (API 1.0, build 2 or newer).
Startup enables only the first input, also the rollback target. Browsing a
source enables it and leaves previously enabled sources available. Fetch is
blocked throughout. Each run uses temporary homes and a disposable trust root.

Replace --output FILE with --build-only to check the arm64 release host and
test signatures offline without launching it. --verify needs no plugin sources.

Use --quick for a development check. The same executable runs all cases. Its
small, transparent click-through window measures NSH layout and frame callbacks,
not the production shell, compositor presentation or a catalog request.
"""
import argparse
import ctypes
import hashlib
import json
import math
import os
import platform
import re
import select
import shutil
import statistics
import subprocess
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORK = (ROOT / ".nsh/work").resolve()
SCRATCH = WORK / "measure-plugins"
CASES = ("empty", "offline", "active")
PREFIX = "io.github.kiritoxdone.toneply."
MIB = 1024 ** 2
API = "1.0"
KEY = re.compile(r"[a-z][a-z0-9]{0,31}")
MODULE = re.compile(r"(?:[a-zA-Z][a-zA-Z0-9_-]*/){0,4}[a-zA-Z][a-zA-Z0-9_-]*(?:\.(?:d\.ts|tsx?))?")
PRIVATE = re.compile(r"secret|credential|password|passwd|token|private|config|api[_-]?key|(?:^|/)(?:keys?|env)(?:\.|/|$)", re.I)
IMPORT = re.compile(r"""^[ \t]*(?:import|export)[ \t]+(?:[\w$*{},\s]+?from\s+)?["'](\.[^'"\r\n]+)["']""", re.M)


def lifecycle_modes(keys):
    return ("switches", *("single-" + key for key in keys), "cycles")


def arguments():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--output", "--out", type=Path, help="a new JSON file below .nsh/work/")
    action.add_argument("--build-only", action="store_true", help="build and verify offline without running trials")
    action.add_argument("--verify", type=Path, help="recompute an existing report without building or running NSH")
    parser.add_argument("--package", type=Path, action="append", default=[], metavar="DIR",
                        help="trusted external plugin source directory (repeat three times for --output or --build-only)")
    parser.add_argument("--runs", type=int, default=9, help="measured startup repetitions per mode after one warmup")
    parser.add_argument("--cycles", type=int, default=10, help="matched hot cycles, plus one cold cycle")
    parser.add_argument("--quick", action="store_true", help="one startup per case with short windows, for testing only")
    parser.add_argument("--strict", action="store_true", help="exit nonzero for a budget miss after saving raw data")
    args = parser.parse_args()
    if args.verify:
        if args.package:
            parser.error("--verify takes a report only. No --package inputs are required.")
        return args
    if len(args.package) != 3:
        parser.error("Building requires three external source directories, each supplied with --package DIR.")
    if args.build_only:
        return args
    args.output = args.output.resolve()
    if WORK not in args.output.parents or args.output.suffix != ".json" or args.output.exists():
        parser.error("--output must be a new JSON file below the project's .nsh/work/")
    if not 1 <= args.runs <= 50 or not 10 <= args.cycles <= 50:
        parser.error("--runs must be 1..50, --cycles must be 10..50")
    if args.quick:
        args.runs = 1
    return args


def read_source(path):
    if path.is_symlink() or not path.is_file():
        raise SystemExit(f"Missing or linked plugin source file {path}.")
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as stream:
        return stream.read()


def source_files(folder, entry):
    # Allow only the declared entry and its static relative TypeScript imports.
    # Never copy whole directories, project config, credentials or build output.
    files, pending = {}, [entry]
    while pending:
        name = pending.pop()
        if not isinstance(name, str) or not MODULE.fullmatch(name) or PRIVATE.search(name):
            raise SystemExit(f"Unsupported source path in {folder}.")
        base = folder / name
        if any(parent.is_symlink() for parent in base.parents):
            raise SystemExit(f"Linked source directory in {folder}.")
        choices = [name] if base.suffix else [name + ext for ext in (".ts", ".tsx", ".d.ts")]
        if any((folder / item).is_symlink() for item in choices):
            raise SystemExit(f"Linked source module {name} in {folder}.")
        matches = [item for item in choices if (folder / item).is_file()]
        if len(matches) != 1:
            raise SystemExit(f"Missing or ambiguous source module {name} in {folder}.")
        filename = matches[0]
        if filename in files:
            continue
        content = read_source(folder / filename)
        files[filename] = content
        for item in IMPORT.findall(content.decode("utf-8")):
            if not item.startswith("./") or not MODULE.fullmatch(item[2:]):
                raise SystemExit(f"Unsupported relative import in {filename}.")
            pending.append(str(Path(filename).parent / item[2:]))
    return files


def sources(args):
    packages = {}
    for path in args.package:
        if path.is_symlink() or any(parent.is_symlink() for parent in path.parents) or not path.is_dir():
            raise SystemExit(f"--package requires an existing external directory without symbolic links, got {path}.")
        folder = path.resolve()
        if folder == ROOT or ROOT in folder.parents:
            raise SystemExit(f"Expected a standalone plugin repository outside Toneply, got {folder}.")
        manifest = read_source(folder / "nsh.json")
        try:
            config = json.loads(manifest)
            key = config["id"].removeprefix(PREFIX)
            if (not KEY.fullmatch(key) or config["id"] != PREFIX + key or config.get("dependencies")
                    or not isinstance(config["capabilities"], dict) or not isinstance(config["version"], str)
                    or type(config["build"]) is not int or config["build"] < 2
                    or not config["entry"].endswith((".ts", ".tsx")) or config["entry"].endswith(".d.ts")):
                raise ValueError
        except (AttributeError, KeyError, ValueError, TypeError):
            raise SystemExit(f"Expected a standalone sources manifest with build >= 2 in {folder}.") from None
        if key in packages:
            raise SystemExit(f"Duplicate plugin key {key}. Select three distinct --package directories.")
        files = source_files(folder, config["entry"])
        files["nsh.json"] = manifest
        packages[key] = (config, files)
    return packages


def build(work, args, windows, inputs):
    plugin_keys = tuple(inputs)
    cli = os.environ.get("NSH") or shutil.which(str(ROOT / ".tools/nsh/bin/nsh")) or shutil.which("nsh")
    if not cli:
        raise SystemExit("Set NSH to the absolute path of the NSH CLI.")
    cli = Path(cli).resolve(strict=True)
    tsc = Path(os.environ.get("NSH_TSC", ROOT / ".tools/typescript/lib/tsc")).resolve(strict=True)
    project = work / "project"
    keys = work / "keys"
    for folder in [project / "src", project / "tests", keys, work / "tmp", work / "build-home"]:
        folder.mkdir(mode=0o700, parents=True)
    # The registry validates the host ID in each signed package. Keep that
    # identity, but isolate the data directories and replace the trust root.
    config = json.loads((ROOT / "nsh.json").read_bytes())
    app_id = config["id"]
    if app_id + "." != PREFIX or config["extensions"]["api"] != API:
        raise SystemExit("Unexpected Toneply extension identity or API.")
    name = "ToneplyPluginBench"
    identity = {"id": app_id, "name": name, "version": config["version"], "build": config["build"]}
    cargo = ROOT / ".nsh/cargo"
    if not (cargo / "registry").is_dir():
        cargo = Path.home() / ".cargo"
    env = dict(PATH=os.environ["PATH"], LANG="en_US.UTF-8",
               HOME=str(work / "build-home"), CFFIXED_USER_HOME=str(work / "build-home"),
               TMPDIR=str(work / "tmp"), NSH_TSC=str(tsc), CARGO_NET_OFFLINE="true",
               RUSTUP_HOME=os.environ.get("RUSTUP_HOME", str(Path.home() / ".rustup")),
               CARGO_HOME=os.environ.get("CARGO_HOME", str(cargo)),
               CARGO_TARGET_DIR=os.environ.get("CARGO_TARGET_DIR", str(ROOT / "target")))

    def run(*command):
        # Linking a release with the native VM can take several minutes on a cold cache.
        completed = subprocess.run(command, env=env, cwd=project, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                   timeout=480 if "package" in command else 60)
        if completed.returncode:
            raise SystemExit(f"Build command failed ({completed.returncode})\n{completed.stdout[-2400:]}")
        return completed.stdout.strip()

    def nsh(*command):
        return run(cli, "--offline", *command)

    version = re.search(r"\bnsh (\d+\.\d+\.\d+)\b", nsh("--version"))
    if not version:
        raise SystemExit("Could not identify the NSH version.")

    grants = {key: config["capabilities"][key] for key in ("network", "picker", "openUrl")}
    plugins = {}
    for key, (cfg, files) in inputs.items():
        if not set(cfg["capabilities"]).issubset(grants):
            raise SystemExit(f"Unexpected {key} capabilities.")
        target = project / "plugins" / key
        # Hash the exact snapshot being packaged, before adding the rollback
        # fixture. Test-host keys and absolute paths stay local.
        digest = hashlib.sha256()
        for filename, content in sorted(files.items()):
            (target / filename).parent.mkdir(parents=True, exist_ok=True)
            (target / filename).write_bytes(content)
            digest.update(filename.encode("utf8") + b"\0")
            digest.update(hashlib.sha256(content).digest())
        plugins[key] = {"version": cfg["version"], "build": cfg["build"], "source_sha256": digest.hexdigest()}

    # Signed sources share the registry with the native isolated-source VM.
    for item in ("plugins", "audioSource", "media", "lyrics", "library", "queue", "source", "sourceAdapter",
                 "sourceData", "sourceFiles", "sourceGuest", "sourceLimits", "sourcePrefs", "sourceRuntime",
                 "sourceSession"):
        shutil.copyfile(ROOT / "src" / (item + ".ts"), project / "src" / (item + ".ts"))
    for item in ("ext/toneply-native/src", "ext/toneply-native/icons"):
        shutil.copytree(ROOT / item, project / item)
    for item in ("nsh.lock", "ext/toneply-native/Cargo.toml", "ext/toneply-native/Cargo.lock", "tests/PluginBench.tsx"):
        shutil.copyfile(ROOT / item, project / item)
    broken = project / "plugins" / plugin_keys[0] / "_rollback.tsx"
    broken.write_text('export default function activate() { throw Error("intentional benchmark rollback"); }\n')

    for label in ("root", "publisher"):
        nsh("keygen", keys / label)
    app_args = [part for key in plugin_keys for part in ("--apps", PREFIX + key)]
    nsh("certify", "--root", keys / "root.secret", "--key", keys / "publisher.pub", *app_args,
        "--days", "1", "--out", keys / "publisher.cert")
    for path in keys.iterdir():
        path.chmod(0o600)
    extensions = {"api": API, "roots": [(keys / "root.pub").read_text().strip()]}
    manifest = {
        **identity, "extensions": extensions, "application": {"quitMode": "platform"},
        "dependencies": config["dependencies"],
        "capabilities": {**grants, "windows": {"kinds": ["normal"], "overlay": True}, "application": True,
                         "fs": {"read": ["${dataDir}"], "write": ["${dataDir}"]}},
    }
    homes = {}
    roots = []
    for group in ("empty", "installed", *lifecycle_modes(plugin_keys)):
        home = work / group
        data = home / "Library/Application Support" / app_id
        data.mkdir(mode=0o700, parents=True)
        roots.append(str(data))
        homes[group] = (data, dict(env, HOME=str(home), CFFIXED_USER_HOME=str(home)))
    fixture = {"roots": roots, "keys": plugin_keys, "cycles": args.cycles, "tailMs": windows["tail_ms"],
               "builds": {key: plugin["build"] for key, plugin in plugins.items()}}
    for mode, field in [("startup", "startupMs"), ("rest", "restMs")]:
        fixture[field] = windows[mode]["settle_ms"] + windows[mode]["sample_ms"] + windows["guard_ms"]
    (project / "nsh.json").write_text(json.dumps(manifest))
    (project / "App.tsx").write_text(
        'import { mount } from "nsh";\nimport { PluginBench } from "./tests/PluginBench";\n'
        'mount(() => <PluginBench {...' + json.dumps(fixture) + '} />);\n')
    (project / "tsconfig.json").write_text(json.dumps({
        "extends": "./.nsh/tsconfig.json", "include": ["App.tsx", "plugins/**/*.ts", "plugins/**/*.tsx"],
    }))
    nsh("check")
    # Sign a deliberately failing replacement for the rollback path. No keys
    # survive into any measured process. All four packages are local files.
    for key in (*plugin_keys, "rollback-test"):
        entry = broken if key == "rollback-test" else project / "plugins" / key / inputs[key][0]["entry"]
        override = ["--build", str(plugins[plugin_keys[0]]["build"] + 1)] if key == "rollback-test" else []
        package = work / (key + ".nshpkg")
        nsh("publish", entry.relative_to(project), "--extension", "--host", app_id, "--api", API,
            "--key", keys / "publisher.secret", "--cert", keys / "publisher.cert", *override,
            "--source-map", "none", "--strip-debug", "--out", package)
        nsh("verify", package, "--root", keys / "root.pub")
        if key in plugins:
            plugins[key]["bytes"] = package.stat().st_size
        for data, _ in homes.values():
            shutil.copyfile(package, data / package.name)
    shutil.rmtree(keys)
    nsh("package", "--target", "macos", "--arch", "arm64", "--sign", "-", "--out", work / "out")
    app = work / "out" / (name + ".app")
    run("/usr/bin/codesign", "--verify", "--strict", "--deep", app)
    packaged = app / "Contents/Resources/nsh/assets/nsh-updater.json"
    if json.loads(packaged.read_text()) != {**identity, "extensions": extensions}:
        raise SystemExit("Unexpected benchmark host signature configuration.")
    return app / "Contents/MacOS" / name, homes, plugins, version.group(1)


# macOS SDK sys/resource.h, struct rusage_info_v2. Sample only the exact
# subprocess launched for this trial. No discovery of other processes.
class Usage(ctypes.Structure):
    _fields_ = [("uuid", ctypes.c_uint8 * 16)] + [(key, ctypes.c_uint64) for key in (
        "user", "system", "pkg_wakeups", "interrupt_wakeups", "pageins", "wired", "resident",
        "footprint", "start", "exit", "child_user", "child_system", "child_idle", "child_interrupt",
        "child_pageins", "child_elapsed", "disk_read", "disk_written")]


def reader():
    measure = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True).proc_pid_rusage
    measure.argtypes = (ctypes.c_int, ctypes.c_int, ctypes.POINTER(Usage))
    measure.restype = ctypes.c_int

    def sample(pid):
        value = Usage()
        if measure(pid, 2, ctypes.byref(value)):
            raise OSError(ctypes.get_errno(), "cannot measure benchmark child")
        return value.footprint
    return sample


def trial(executable, homes, mode, windows, cycles, sample):
    group = "installed" if mode in ("seed", "active", "offline") else mode
    data, env = homes[group]
    report = data / "result"
    report.unlink(missing_ok=True)
    for marker in data.glob("mark-*"):
        marker.unlink()
    interval = windows["interval_ms"] / 1000
    observed = {}
    descriptor = os.open(data, os.O_RDONLY)
    queue = select.kqueue()
    event = select.kevent(descriptor, filter=select.KQ_FILTER_VNODE,
                          flags=select.KQ_EV_ADD | select.KQ_EV_CLEAR, fflags=select.KQ_NOTE_WRITE)
    queue.control([event], 0, 0)
    child = None
    try:
        start = time.monotonic()
        child = subprocess.Popen([executable, mode], env=env, cwd=executable.parent, stdin=subprocess.DEVNULL,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        def marker(name):
            file = data / ("mark-" + name)
            deadline = time.monotonic() + (windows["tail_ms"] / 1000 if name == "tail" else 0) + 12
            while not file.exists():
                if child.poll() is not None:
                    return None
                if time.monotonic() > deadline:
                    raise SystemExit(f"{mode}: timed out waiting for the {name} checkpoint")
                queue.control([], 1, 0.25)
            return time.monotonic()

        frame = marker("frame")
        cycling = mode in ("switches", "cycles") or mode.startswith("single-")
        names = (["round-" + str(index) for index in range(cycles + 2)] if cycling
                 else [] if mode == "seed" else ["ready"])
        if mode == "cycles":
            names.append("tail")
        settings = windows["rest" if cycling else "startup"]
        for name in names:
            origin = marker(name)
            if origin is None:
                break
            rows = []
            count = settings["sample_ms"] // windows["interval_ms"]
            for index in range(count):
                target = origin + settings["settle_ms"] / 1000 + index * interval
                time.sleep(max(0.0, target - time.monotonic()))
                elapsed = (time.monotonic() - origin) * 1000
                if elapsed > settings["settle_ms"] + settings["sample_ms"]:
                    raise SystemExit("Sampler missed its idle window. Retry without machine contention.")
                rows.append([round(elapsed, 3), sample(child.pid)])
            observed[name] = rows
        child.wait(timeout=10)
        if not report.is_file() or child.returncode:
            raise SystemExit(f"{mode}: host failed with status {child.returncode}")
        result = json.loads(report.read_text())
        if result.get("problem") or result.get("mode") != mode or frame is None or len(observed) != len(names):
            raise SystemExit(f"{mode}: incomplete trial. {result.get('problem')} {result.get('observed')}")
        result["spawn_frame_marker_ms"] = round((frame - start) * 1000, 3)
        result["footprint"] = observed
        return result
    finally:
        if child and child.poll() is None:
            child.kill()
            child.wait()
        queue.close()
        os.close(descriptor)


def distribution(values):
    ordered = sorted(values)
    return {"n": len(ordered), "median": round(statistics.median(ordered), 4),
            "p95": round(ordered[math.ceil(0.95 * len(ordered)) - 1], 4),
            "max": round(ordered[-1], 4)}


def footprint(rows):
    return statistics.median(value for _, value in rows) / MIB


def summarize(trials, series, cycles, keys):
    startup, deltas = {}, {}
    for case in CASES:
        runs = [r for r in trials if r["mode"] == case]
        startup[case] = {
            "spawn_frame_marker_ms": distribution(r["spawn_frame_marker_ms"] for r in runs),
            "idle_mib": distribution(footprint(r["footprint"]["ready"]) for r in runs),
            **{field: distribution(r["startup"][field] for r in runs) for field in
               ("activation_ms", "layout_context_ms", "frame_context_ms", "ready_context_ms")},
        }
        if case != "empty":
            deltas[case] = {
                field: round(values["median"] - startup["empty"][field]["median"], 4)
                for field, values in startup[case].items()
            }
    # Show cold growth and the matched ten-cycle delta. Never discard the
    # first allocation or measure a populated host against an empty one.
    growth = {}
    for mode, life in series.items():
        expected_switches = (cycles + 1) * (2 if mode.startswith("single-") else 3)
        if (life["rollbacks"] != (cycles + 1 if mode == "cycles" else 0)
                or life["switches"] != expected_switches or life["activations"] != 1):
            raise SystemExit("Incomplete lifecycle counts.")
        idle = [footprint(life["footprint"][f"round-{index}"]) for index in range(cycles + 2)]
        growth[mode] = {"idle_mib": [round(item, 5) for item in idle],
                        "cold_delta_mib": round(idle[cycles] - idle[0], 5),
                        "warm_delta_mib": round(idle[cycles + 1] - idle[1], 5)}
        if mode == "cycles":
            tail = footprint(life["footprint"]["tail"])
            growth[mode]["tail_mib"] = round(tail, 5)
            growth[mode]["tail_delta_vs_last_mib"] = round(tail - idle[-1], 5)
    operations = {}
    for op in ("install", "switch", "rollback", "uninstall"):
        rows = [item for life in series.values() for item in life["timings"]
                if item["action"] == op and item["round"] > 1]
        if len(rows) != cycles * {"rollback": 1, "switch": 12, "install": 6, "uninstall": 6}[op]:
            raise SystemExit("Incomplete timed operations.")
        fields = ("registry_ms",) if op == "rollback" else ("registry_ms", "layout_ms", "frame_ms")
        operations[op] = {key: distribution(row[key] for row in rows) for key in fields}
        operations[op]["per_plugin"] = {
            plugin: {key: distribution(row[key] for row in rows if row["key"] == plugin) for key in fields}
            for plugin in keys if any(row["key"] == plugin for row in rows)
        }
        operations[op]["per_series"] = {}
        for mode, life in series.items():
            subset = [item for item in life["timings"] if item["action"] == op and item["round"] > 1]
            if subset:
                operations[op]["per_series"][mode] = {
                    key: distribution(row[key] for row in subset) for key in fields
                }
    limits = {
        **{f"{case}_median_first_frame_delta_ms": (values["spawn_frame_marker_ms"], 15)
           for case, values in deltas.items()},
        **{f"hot_{op}_to_layout_p95_ms": (operations[op]["layout_ms"]["p95"], ms)
           for op, ms in [("install", 120), ("switch", 50), ("uninstall", 50)]},
        **{f"hot_{op}_to_frame_p95_ms": (operations[op]["frame_ms"]["p95"], ms)
           for op, ms in [("install", 120), ("switch", 50), ("uninstall", 50)]},
        **{f"{case}_{window}_growth_mib": (values[f"{window}_delta_mib"], 2)
           for case, values in growth.items() for window in ("cold", "warm")},
    }
    checks = {key: {"actual": value, "limit": limit, "pass": value <= limit}
              for key, (value, limit) in limits.items()}
    return {"startup": startup, "delta_vs_empty": deltas, "hot": operations, "cycles": growth, "budgets": checks}


def recompute(raw, runs, cycles, windows, packages):
    startup, lifecycle = raw["startup"], raw["lifecycle"]
    # The seed records installation order, including in schema 1 reports
    # created before the runner accepted arbitrary package names.
    keys = [row["key"] for row in raw["seed"]["timings"] if row["action"] == "install"]
    if (len(keys) != 3 or len(set(keys)) != 3 or any(not KEY.fullmatch(key) for key in keys)
            or not isinstance(packages, dict) or set(keys) != set(packages)):
        raise SystemExit("Inconsistent plugin inventory in report.")
    series = lifecycle_modes(keys)
    order = [case for i in range(runs) for case in CASES[i % len(CASES):] + CASES[:i % len(CASES)]]
    if ([r["mode"] for r in startup] != order or set(lifecycle) != set(series)
            or [r["mode"] for r in raw["warmup"]] != list(CASES)
            or raw["reopened"]["mode"] != "empty" or raw["seed"]["mode"] != "seed"
            or any(key != run["mode"] for key, run in lifecycle.items())):
        raise SystemExit("Missing, reordered or mislabeled plugin trials.")
    trials = [raw["seed"], *raw["warmup"], *startup, *lifecycle.values(), raw["reopened"]]
    for run in trials:
        mode = run["mode"]
        stages = ({f"round-{n}" for n in range(cycles + 2)} if mode in series
                  else set() if mode == "seed" else {"ready"})
        if mode == "cycles":
            stages.add("tail")
        if set(run["footprint"]) != stages or run.get("problem") or not run["verified"]:
            raise SystemExit("Incomplete plugin trial.")
        if any(row["key"] not in packages for row in run["timings"]):
            raise SystemExit("Unknown plugin in timing samples.")
        timing = windows["rest" if mode in series else "startup"]
        count = timing["sample_ms"] // windows["interval_ms"]
        for samples in run["footprint"].values():
            if len(samples) != count or any(type(size) is not int or size <= 0 for _, size in samples):
                raise SystemExit("Invalid memory samples.")
    result = summarize(startup, lifecycle, cycles, keys)
    result["observed"] = {k: sum(run["observed"][k] for run in trials)
                          for k in ("fetch", "timeouts", "intervals", "frame_requests")}
    return result


def main():
    args = arguments()
    if args.verify:
        try:
            data = json.loads(args.verify.read_bytes())
            if (data["schema"] != 1 or not 1 <= data["runs_per_mode"] <= 50 or not 10 <= data["cycles"] <= 50
                    or recompute(data["raw"], data["runs_per_mode"], data["cycles"],
                                 data["windows"], data["packages"]) != data["summary"]):
                raise SystemExit("Recorded results do not match the samples.")
        except (KeyError, ValueError, TypeError, ArithmeticError, IndexError, OSError) as exc:
            raise SystemExit("Unreadable plugin report.") from exc
        print("Verified raw samples and summary." + (" Development run only." if data["quick"] else ""))
        if args.strict and not all(b["pass"] for b in data["summary"]["budgets"].values()):
            raise SystemExit(1)
        return
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise SystemExit("Requires an interactive macOS arm64 desktop.")
    inputs = sources(args)
    windows = {
        "startup": {"settle_ms": 180, "sample_ms": 250} if args.quick else {"settle_ms": 1500, "sample_ms": 1200},
        "rest": {"settle_ms": 60, "sample_ms": 150} if args.quick else {"settle_ms": 600, "sample_ms": 800},
        "interval_ms": 25 if args.quick else 100, "guard_ms": 160 if args.quick else 300,
        "tail_ms": 900 if args.quick else 12_000,
    }
    if not args.build_only:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        SCRATCH.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=None if args.build_only else SCRATCH, prefix="plugin-bench-") as temporary:
        executable, homes, packages, version = build(Path(temporary).resolve(), args, windows, inputs)
        print(f"Built and verified the isolated NSH {version} release host, 3 sources and rollback package.", flush=True)
        if args.build_only:
            return
        sample = reader()

        def run(mode):
            return trial(executable, homes, mode, windows, args.cycles, sample)

        seed = run("seed")
        warmup = [run(mode) for mode in CASES]
        startup = []
        for index in range(args.runs):
            # Rotate order to avoid always using the same case first.
            order = index % len(CASES)
            startup.extend(run(mode) for mode in CASES[order:] + CASES[:order])
            print(f"Startup block {index + 1}/{args.runs} complete.", flush=True)
        lifecycle = {}
        for mode in lifecycle_modes(packages):
            lifecycle[mode] = run(mode)
            print(f"Lifecycle series {mode} complete.", flush=True)
        reopened = trial(executable, {"empty": homes["cycles"]}, "empty", windows, args.cycles, sample)
        raw = {"seed": seed, "warmup": warmup, "startup": startup, "lifecycle": lifecycle, "reopened": reopened}
        summary = recompute(raw, args.runs, args.cycles, windows, packages)
        report = {
            "schema": 1, "quick": args.quick, "os": "macOS " + platform.mac_ver()[0], "arch": platform.machine(),
            "nsh": version, "api": API, "runtime": "sources",
            "packages": packages, "windows": windows, "runs_per_mode": args.runs, "cycles": args.cycles,
            "scope": {
                "build": "Arm64 NSH release with toneply-native, the player host ID, temporary trust root and isolated homes.",
                "modes": "One executable. Empty or 3 persisted sources. Offline and active both enable and browse only the first input. Offline closes all online gates. Active opens the enabled source's gate. No provider command, player or album art.",
                "frame": "Python monotonic spawn to file event from first requestAnimationFrame after a nonzero native layout. Includes launch, scheduling and marker creation, not display presentation.",
                "context": "NSH performance.now in ms since context startup. Ready also waits for activation, marker write and selected-state layout.",
                "operations": "In-process performance.now through registry completion, changed native layout and its next frame callback. Install includes bounded file read and validation. No file picker, prompt or network latency.",
                "memory": "One child PID, proc_pid_rusage v2 ri_phys_footprint. Raw samples are [ms since marker, bytes]. Per-window median in MiB (1048576 bytes). Includes instrumentation. No forced GC.",
                "cycles": "Cold compares rounds 0 and N. Warm compares 1 and N+1. Browsing enables the target and keeps prior sources enabled. Switch-only keeps 3 installed, all enabled after round 1. Single keeps the named plugin, alternates installing one other, switches to it and back, uninstalls it.",
                "stress": "Cycles installs all 3, switches 3 times, rolls back a signed failing replacement and uninstalls all 3 per round. Its tail window follows additional idle. Reopen checks an empty registry.",
                "weak_refs": "Seen, still accessible and distinct weak targets after each idle window. Plain and self-referencing controls distinguish pending cycle collection. Prototype methods may survive independently of retired objects. A live weak target alone does not prove a leak.",
                "stats": "One excluded warmup per mode, then rotating order. Median differences vs empty. Nearest-rank p95. Hot operation summaries exclude round 1.",
                "network": "Shared JS fetch blocked and counted. JS timeouts, intervals and animation-frame requests counted excluding harness calls. No OS-wide network or scheduler tracing.",
            },
            "summary": summary, "raw": raw,
        }
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(report, output, indent=2, ensure_ascii=False, allow_nan=False)
        output.write("\n")
    for key, check in summary["budgets"].items():
        print("PASS" if check["pass"] else "MISS", key, check["actual"], "/", check["limit"])
    if args.quick:
        print("Development check only. Rerun without --quick for measurements.")
    if args.strict and not all(item["pass"] for item in summary["budgets"].values()):
        raise SystemExit(1)


if __name__ == "__main__":
    os.umask(0o077)
    main()
