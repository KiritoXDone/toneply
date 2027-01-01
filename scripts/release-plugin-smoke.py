"""Check a signed sources distribution in an isolated NSH macOS host."""
import argparse
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent.parent


def check_release(work, check_only):
    config = json.loads((ROOT / "nsh.json").read_bytes())
    package = ROOT / "dist/sources" / ("Toneply-Plugins-" + config["version"] + ".toneplyrepo")
    if not check_only and (package.is_symlink() or not package.is_file() or
                           not 72 < package.stat().st_size <= 16 * 1024 * 1024):
        raise SystemExit("Expected a bounded, signed release under dist/sources/.")
    cli = os.environ.get("NSH") or shutil.which(str(ROOT / ".tools/nsh/bin/nsh")) or shutil.which("nsh")
    if not cli:
        raise SystemExit("Set NSH to the NSH 0.12.0 CLI.")
    cli = Path(cli).resolve(strict=True)
    tsc = Path(os.environ.get("NSH_TSC", ROOT / ".tools/typescript/lib/tsc")).resolve(strict=True)
    project = work / "project"
    home = work / "home"
    data = home / "Library/Application Support" / config["id"]
    for directory in [project / "src", project / "tests", work / "tmp", data]:
        directory.mkdir(parents=True, mode=0o700)
    cargo = ROOT / ".nsh/cargo"
    if not (cargo / "registry").is_dir():
        cargo = Path.home() / ".cargo"
    env = dict(PATH=os.environ["PATH"], HOME=str(home), CFFIXED_USER_HOME=str(home),
               LANG="en_US.UTF-8", TMPDIR=str(work / "tmp"), NSH_TSC=str(tsc), CARGO_NET_OFFLINE="true",
               RUSTUP_HOME=os.environ.get("RUSTUP_HOME", str(Path.home() / ".rustup")),
               CARGO_HOME=os.environ.get("CARGO_HOME", str(cargo)),
               CARGO_TARGET_DIR=os.environ.get("CARGO_TARGET_DIR", str(ROOT / "target")))

    def run(*command):
        result = subprocess.run(command, cwd=project, env=env, timeout=480 if "package" in command else 90, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        # A JS error in the window tree can coexist with a successful timer
        # and a zero process status. Never accept the marker alone.
        if result.returncode or "ERROR " in result.stdout or "bundle failed:" in result.stdout:
            detail = result.stdout[-1800:].replace(str(work), "<isolated>")
            raise SystemExit(f"{Path(command[0]).name} failed ({result.returncode})\n{detail}")

    for name in ["plugins", "pluginRepository", "repositoryKey", "library", "media", "audioSource", "queue", "lyrics",
                 "source", "sourceAdapter", "sourceData", "sourceFiles", "sourceGuest", "sourceLimits", "sourcePrefs",
                 "sourceRuntime", "sourceSession"]:
        shutil.copyfile(ROOT / "src" / (name + ".ts"), project / "src" / (name + ".ts"))
    # The signed extension host now shares its registry with the source VM.
    # Build its real native bindings from a fixed set of source directories.
    for name in ["ext/toneply-native/src", "ext/toneply-native/icons"]:
        shutil.copytree(ROOT / name, project / name)
    for name in ["nsh.lock", "ext/toneply-native/Cargo.toml", "ext/toneply-native/Cargo.lock",
                 "tsconfig.json", "tests/ReleasePluginProbe.tsx"]:
        shutil.copyfile(ROOT / name, project / name)
    # Keep the published host ID, trust root and permission ceiling. Do not
    # generate, use or copy any secret signing material into the test host.
    identity = {key: config[key] for key in ("id", "version", "build", "extensions")}
    identity["name"] = "ToneplyReleaseCheck"
    grants = {key: config["capabilities"][key] for key in ("network", "picker", "openUrl", "application", "fs")}
    manifest = {**identity, "application": {"quitMode": "platform"}, "dependencies": config["dependencies"],
                "capabilities": {**grants, "windows": {"kinds": ["normal"], "overlay": True}}}
    (project / "nsh.json").write_text(json.dumps(manifest))
    (project / "App.tsx").write_text(
        'import { mount } from "nsh";\nimport { ReleasePluginProbe } from "./tests/ReleasePluginProbe";\n'
        'mount(ReleasePluginProbe, ' + json.dumps({"home": str(data)}) + ');\n')
    run(cli, "--offline", "check")
    if check_only:
        print("PASS isolated sources release probe type check")
        return
    shutil.copyfile(package, data / "release.toneplyrepo")
    run(cli, "--offline", "package", "--target", "macos", "--arch", "arm64", "--sign", "-", "--out", work / "out")
    bundle = work / "out" / (identity["name"] + ".app")
    run("/usr/bin/codesign", "--verify", "--strict", "--deep", bundle)
    if json.loads((bundle / "Contents/Resources/nsh/assets/nsh-updater.json").read_bytes()) != identity:
        raise SystemExit("Unexpected packaged identity or trust root.")
    for phase in ("install", "restart", "empty"):
        report = data / "report"
        report.unlink(missing_ok=True)
        (data / "phase").write_text(phase)
        run(bundle / "Contents/MacOS" / identity["name"])
        result = report.read_text() if report.is_file() else "No result from the isolated app."
        if result != "PASS " + phase:
            raise SystemExit(result)
        print(result, flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check-only", action="store_true", help="type-check the probe without reading a release")
    args = parser.parse_args()
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise SystemExit("The production signature check requires macOS arm64.")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="toneply-release-check-") as directory:
        check_release(Path(directory).resolve(), args.check_only)
