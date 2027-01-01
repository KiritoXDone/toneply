"""Check the release metadata and the installation made by pinned setup-nsh."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import urllib.request

NSH_VERSION = "0.12.0"
SETUP_VERSION = "0.1.2"
# The action checks each download against the publisher's checksums. Pin those
# checksums here too, before giving the action a chance to run the new CLI.
SDK = {
    "darwin": ("macos-arm64", "630bf19f5a5c056029a3d6d87053ba3432773b0d5abc936663c8932dd75ed5b2"),
    "linux": ("linux-x86_64", "51bfac1ad4a0cda659142aa786fb90de2f141ef26c8c93571348c13a9a693cb0"),
    "win32": ("windows-x86_64", "d2301b25c0356f74ff3fdbcf738a527f0eaec168ede43b5263639e7460073430"),
}
SETUP_DIGEST = "d1a3927b307cf85121dd42e883489afc6df56aaabc709069f11e05694c745b4d"


def check_published_sum(url, name, digest):
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=30) as response:
                if not response.url.startswith("https://"):
                    raise ValueError("Insecure checksum redirect")
                body = response.read(4097)
            break
        except OSError:
            if attempt == 2:
                raise
            time.sleep(2)
    lines = [line.split() for line in body.decode("ascii").splitlines()]
    matches = [row[0] for row in lines if len(row) == 2 and row[1].removeprefix("*").removeprefix("./") == name]
    if len(body) > 4096 or matches != [digest] or (url.endswith(".sha256") and len(lines) != 1):
        raise ValueError(f"Unexpected published SHA-256 for {name}")


def verify(phase):
    platform, digest = SDK[sys.platform]
    windows = sys.platform == "win32"
    tools = Path(os.environ["RUNNER_TOOL_CACHE"])
    sdk = tools / "nsh" / f"v{NSH_VERSION}" / platform
    setup = tools / "nsh-setup" / SETUP_VERSION
    if phase == "before":
        # cache: false disables actions/cache. The action also checks the
        # runner's local tool cache, where an existing file skips verification.
        if os.path.lexists(sdk) or (windows and os.path.lexists(setup)):
            raise ValueError("Expected a clean hosted runner for setup-nsh")
        name = f"nsh-{platform}" + (".zip" if windows else ".tar.gz")
        check_published_sum(f"https://github.com/longbridge/nsh/releases/download/v{NSH_VERSION}/{name}.sha256",
                            name, digest)
        if windows:
            check_published_sum(f"https://github.com/huacnlee/nsh-setup/releases/download/v{SETUP_VERSION}/SHA256SUMS",
                                "nsh-setup-windows-x86_64.zip", SETUP_DIGEST)
        return

    cli = sdk / "bin" / ("nsh.exe" if windows else "nsh")
    if (os.environ["NSH_VERSION"] != NSH_VERSION or os.environ["NSH_TAG"] != f"v{NSH_VERSION}"
            or os.environ["NSH_CACHE_HIT"] != "false" or Path(shutil.which("nsh") or "") != cli
            or subprocess.check_output([cli, "--version"], text=True).split()[:2] != ["nsh", NSH_VERSION]):
        raise ValueError("Unexpected NSH version, cached installation or CLI path")
    if windows and (os.environ["NSH_SETUP_VERSION"] != SETUP_VERSION
                    or Path(shutil.which("ISCC.exe") or "") != setup / "ISCC.exe"):
        raise ValueError("Expected NSH Setup ISCC on PATH")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=("before", "after"))
    try:
        verify(parser.parse_args().phase)
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"verify-release-tools: {exc}\n")
