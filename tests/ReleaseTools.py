"""Exercise the setup-nsh gates without network access or installing tools."""
import io
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import urllib.request


ROOT = Path(__file__).resolve().parent.parent
tools = runpy.run_path(str(ROOT / "scripts/verify-release-tools.py"))
verify = tools["verify"]


def response(data, url="https://example.invalid/sums"):
    result = io.BytesIO(data)
    result.url = url
    return result


class ReleaseTools(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.cache = Path(work.name)
        env = patch.dict(os.environ, RUNNER_TOOL_CACHE=work.name, NSH_VERSION="0.12.0",
                         NSH_TAG="v0.12.0", NSH_CACHE_HIT="false", NSH_SETUP_VERSION="0.1.2")
        env.start()
        self.addCleanup(env.stop)

    def test_clean_download_and_cli_for_each_host(self):
        for host, (platform, digest) in tools["SDK"].items():
            with self.subTest(host=host), patch.object(sys, "platform", host):
                windows = host == "win32"
                sdk = self.cache / "nsh/v0.12.0" / platform
                name = f"nsh-{platform}" + (".zip" if windows else ".tar.gz")
                separator = " *" if windows else "  "
                answers = [response(f"{digest}{separator}{name}\n".encode())]
                paths = {"nsh": str(sdk / "bin" / ("nsh.exe" if windows else "nsh"))}
                if windows:
                    answers.append(response((f"{'0' * 64}  another.tar.gz\n"
                                             f"{tools['SETUP_DIGEST']}  nsh-setup-windows-x86_64.zip\n").encode()))
                    paths["ISCC.exe"] = str(self.cache / "nsh-setup/0.1.2/ISCC.exe")
                with patch.object(urllib.request, "urlopen", side_effect=answers) as read:
                    verify("before")
                    self.assertEqual(len(answers), read.call_count)
                    self.assertTrue(read.call_args_list[0].args[0].endswith(f"/v0.12.0/{name}.sha256"))
                    if windows:
                        self.assertTrue(read.call_args.args[0].endswith("/v0.1.2/SHA256SUMS"))
                with patch.object(shutil, "which", side_effect=paths.get), \
                        patch.object(subprocess, "check_output", return_value="nsh 0.12.0 (7b4d3a7)") as run:
                    verify("after")
                    run.assert_called_once_with([Path(paths["nsh"]), "--version"], text=True)
                    if windows:
                        paths["ISCC.exe"] = str(self.cache / "Inno Setup 6/ISCC.exe")
                        with self.assertRaisesRegex(ValueError, "ISCC"):
                            verify("after")
                    paths["nsh"] = str(self.cache / "other/nsh")
                    with self.assertRaisesRegex(ValueError, "CLI path"):
                        verify("after")
                sdk.mkdir(parents=True)
                with patch.object(urllib.request, "urlopen") as read, self.assertRaisesRegex(ValueError, "clean"):
                    verify("before")
                read.assert_not_called()

    def test_digests_must_be_unique_and_pinned(self):
        check = tools["check_published_sum"]
        digest = "a" * 64
        name = "nsh-linux-x86_64.tar.gz"
        line = f"{digest}  {name}\n".encode()
        for content in (b"", line * 2, line.replace(b"a", b"b", 1), line + b"x" * 4096,
                        line.replace(b"linux", b"macos"), b"junk\n" + line):
            with patch.object(urllib.request, "urlopen", return_value=response(content)), self.assertRaises(ValueError):
                check("https://example.invalid/nsh.sha256", name, digest)
        with patch.object(urllib.request, "urlopen", return_value=response(line, "http://example.invalid")), \
                self.assertRaisesRegex(ValueError, "redirect"):
            check("https://example.invalid/nsh.sha256", name, digest)

    def test_wrong_versions_and_cache_hits_fail(self):
        with patch.object(sys, "platform", "linux"), \
                patch.object(shutil, "which", return_value=str(self.cache / "nsh/v0.12.0/linux-x86_64/bin/nsh")), \
                patch.object(subprocess, "check_output", return_value="nsh 0.12.1") as run:
            with self.assertRaisesRegex(ValueError, "version"):
                verify("after")
            run.return_value = "nsh 0.12.0"
            for key in ("NSH_TAG", "NSH_VERSION", "NSH_CACHE_HIT"):
                with patch.dict(os.environ, {key: "unexpected"}), self.assertRaisesRegex(ValueError, "version"):
                    verify("after")


if __name__ == "__main__":
    unittest.main()
