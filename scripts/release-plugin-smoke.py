"""Check the unmodified, signed distribution in an isolated NSH macOS host."""
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent.parent


def check_release(work):
    config = json.loads((ROOT / "nsh.json").read_bytes())
    package = ROOT / "dist" / ("Toneply-Plugins-" + config["version"] + ".toneplyrepo")
    if package.is_symlink() or not package.is_file() or not 72 < package.stat().st_size <= 16 * 1024 * 1024:
        raise SystemExit("Expected a bounded, signed release under dist/.")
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
    env = dict(PATH="/usr/bin:/bin:/usr/sbin:/sbin", HOME=str(home), CFFIXED_USER_HOME=str(home),
               LANG="en_US.UTF-8", TMPDIR=str(work / "tmp"), NSH_TSC=str(tsc), CARGO_NET_OFFLINE="true",
               CARGO_HOME=str(work / "cargo"), CARGO_TARGET_DIR=str(work / "target"))

    def run(*command):
        result = subprocess.run(command, cwd=project, env=env, timeout=90, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        # A JS error in the window tree can coexist with a successful timer
        # and a zero process status. Never accept the marker alone.
        if result.returncode or "ERROR " in result.stdout or "bundle failed:" in result.stdout:
            detail = result.stdout[-1800:].replace(str(work), "<isolated>")
            raise SystemExit(f"{Path(command[0]).name} failed ({result.returncode})\n{detail}")

    for name in ["plugins", "pluginRepository", "repositoryKey", "source", "library", "media", "audioSource",
                 "queue", "lyrics"]:
        shutil.copyfile(ROOT / "src" / (name + ".ts"), project / "src" / (name + ".ts"))
    for name in ["tsconfig.json", "tests/ReleasePluginProbe.tsx"]:
        shutil.copyfile(ROOT / name, project / name)
    # Keep the published host ID, trust root and permission ceiling. Do not
    # generate, use or copy any secret signing material into the test host.
    identity = {key: config[key] for key in ("id", "version", "build", "extensions")}
    identity["name"] = "ToneplyReleaseCheck"
    grants = {key: config["capabilities"][key] for key in ("network", "picker", "openUrl", "application", "fs")}
    manifest = {**identity, "application": {"quitMode": "platform"},
                "capabilities": {**grants, "windows": {"kinds": ["normal"], "overlay": True}}}
    (project / "nsh.json").write_text(json.dumps(manifest))
    (project / "App.tsx").write_text(
        'import { mount } from "nsh";\nimport { ReleasePluginProbe } from "./tests/ReleasePluginProbe";\n'
        'mount(ReleasePluginProbe, ' + json.dumps({"home": str(data)}) + ');\n')
    shutil.copyfile(package, data / "release.toneplyrepo")
    run(cli, "--offline", "check")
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
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise SystemExit("The production signature check requires macOS arm64.")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="toneply-release-check-") as directory:
        check_release(Path(directory).resolve())
