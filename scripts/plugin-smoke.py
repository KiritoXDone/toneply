"""Exercise the standalone example extension in a disposable, signed NSH macOS host."""
import json
import os
import platform
import secrets
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PLUGIN = Path("templates/music-source")
API = "1.0"


def main(work):
    cli = os.environ.get("NSH") or shutil.which(str(ROOT / ".tools/nsh/bin/nsh")) or shutil.which("nsh")
    if not cli:
        raise SystemExit("Set NSH to the absolute path of the NSH CLI.")
    cli = Path(cli).resolve(strict=True)
    tsc = Path(os.environ.get("NSH_TSC", ROOT / ".tools/typescript/lib/tsc")).resolve(strict=True)
    project = work / "project"
    home = work / "home"
    app_id = "io.github.kiritoxdone.toneply.smoke.p" + secrets.token_hex(8)
    data = home / "Library/Application Support" / app_id
    for path in [work / "keys", work / "tmp", data, project / PLUGIN, project / "src", project / "tests"]:
        path.mkdir(parents=True, mode=0o700)
    env = dict(PATH="/usr/bin:/bin:/usr/sbin:/sbin", LANG="en_US.UTF-8",
               HOME=str(home), CFFIXED_USER_HOME=str(home), TMPDIR=str(work / "tmp"),
               CARGO_HOME=str(work / "cargo"), CARGO_TARGET_DIR=str(work / "target"),
               CARGO_NET_OFFLINE="true", NSH_TSC=str(tsc))

    def run(*args, timeout=45):
        result = subprocess.run(args, env=env, cwd=project, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=timeout)
        if result.returncode:
            raise SystemExit(f"{Path(args[0]).name} failed ({result.returncode})\n{result.stdout[-1800:]}")

    def nsh(*args):
        run(cli, "--offline", *args)

    # Keep the example's standalone SDK and the host's type contract separate.
    for name in ("nsh.json", "Plugin.tsx", "toneply.d.ts"):
        path = ROOT / PLUGIN / name
        if path.is_symlink() or path.parent.is_symlink():
            raise SystemExit(f"Unexpected linked template file {name}.")
        shutil.copyfile(path, project / PLUGIN / name)
    for name in ("source.ts", "media.ts", "audioSource.ts", "lyrics.ts"):
        shutil.copyfile(ROOT / "src" / name, project / "src" / name)
    shutil.copyfile(ROOT / "tests/PluginProbe.tsx", project / "tests/PluginProbe.tsx")
    plugin = json.loads((project / PLUGIN / "nsh.json").read_text(encoding="utf-8"))
    plugin_id = plugin["id"]
    if (plugin_id != "io.github.kiritoxdone.toneply.example" or plugin.get("entry") != "Plugin.tsx"
            or plugin.get("version") != "0.1.0" or plugin.get("build") != 2
            or plugin.get("capabilities") != {}):
        raise SystemExit("Expected the standalone sources example, build 2 with no extension permissions.")

    def signer(label):
        directory = work / "keys" / label
        directory.mkdir(mode=0o700)
        for key in ["root", "publisher"]:
            nsh("keygen", directory / key)
        nsh("certify", "--root", directory / "root.secret", "--key", directory / "publisher.pub",
            "--apps", plugin_id, "--days", "1", "--out", directory / "publisher.cert")
        for file in directory.iterdir():
            file.chmod(0o600)
        return directory

    trusted = signer("trusted")
    foreign = signer("foreign")
    extensions = {"api": API, "roots": [(trusted / "root.pub").read_text().strip()]}
    identity = {"id": app_id, "name": "ToneplyPluginProbe", "version": "0.0.1", "build": 1}
    manifest = {
        **identity, "extensions": extensions, "application": {"quitMode": "platform"},
        "capabilities": {"application": True, "windows": {"kinds": ["normal"]},
                         "fs": {"read": ["${dataDir}"], "write": ["${dataDir}"]}},
    }
    fixture = {"id": plugin_id, "name": plugin["name"], "api": API, "build": plugin["build"], "version": plugin["version"],
               "dataDir": str(data)}
    (project / "nsh.json").write_text(json.dumps(manifest))
    (project / "tsconfig.json").write_text(json.dumps({
        "extends": "./.nsh/tsconfig.json", "include": ["App.tsx", str(PLUGIN / "Plugin.tsx")],
    }))
    (project / "App.tsx").write_text(
        'import { mount } from "nsh";\nimport { PluginProbe } from "./tests/PluginProbe";\n'
        'mount(() => <PluginProbe {...' + json.dumps(fixture) + '} />);\n')
    nsh("check")

    # NSH's publish --extension with an explicit output writes only a local
    # .nshpkg. Verify each intact package against the root that issued it.
    def publish(name, keys, host):
        package = data / (name + ".nshpkg")
        nsh("publish", PLUGIN / "Plugin.tsx", "--extension", "--host", host, "--api", API,
            "--key", keys / "publisher.secret", "--cert", keys / "publisher.cert",
            "--source-map", "none", "--strip-debug", "--out", package)
        nsh("verify", package, "--root", keys / "root.pub")
        return package

    valid = publish("valid", trusted, app_id)
    publish("foreign-root", foreign, app_id)
    publish("foreign-host", trusted, app_id + ".other")
    shutil.rmtree(work / "keys")
    tampered = bytearray(valid.read_bytes())
    tampered[-1] ^= 1
    (data / "tampered.nshpkg").write_bytes(tampered)

    # The development host omits the immutable extension trust settings, so
    # exercise the packaged runner. It gets its own HOME for every smoke run.
    out = work / "out"
    nsh("package", "--target", "macos", "--arch", "arm64", "--sign", "-", "--out", out)
    app = out / (identity["name"] + ".app")
    run("/usr/bin/codesign", "--verify", "--strict", "--deep", app)
    shipped = app / "Contents/Resources/nsh/assets/nsh-updater.json"
    if json.loads(shipped.read_text()) != {**identity, "extensions": extensions}:
        raise SystemExit("Unexpected extension host configuration.")
    for phase in ("install", "remove", "reinstall", "empty"):
        report = data / "result"
        report.unlink(missing_ok=True)
        (data / "phase").write_text(phase)
        run(app / "Contents/MacOS" / identity["name"], timeout=20)
        result = report.read_text() if report.is_file() else "No result from probe"
        if result != "PASS " + phase:
            raise SystemExit(f"{phase} failed. {result}")
        print(result, flush=True)


if __name__ == "__main__":
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise SystemExit("The plugin smoke test requires macOS arm64.")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="toneply-plugin-smoke-") as temporary:
        main(Path(temporary).resolve())
