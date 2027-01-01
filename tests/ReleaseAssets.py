"""Run python3 -B tests/ReleaseAssets.py. All manifests, ZIPs and links are temporary."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
import zipfile


ROOT = Path(__file__).resolve().parent.parent
MAC = "Toneply-0.1.0-macos-arm64.zip"
WIN = "Toneply-0.1.0-windows-x64.zip"
APP = {"id": "io.github.kiritoxdone.toneply", "name": "Toneply", "version": "0.1.0"}


def write_sum(path):
    line = f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}\n".encode()
    path.with_suffix(".zip.sha256").write_bytes(line)
    return line


class ReleaseAssets(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=ROOT / "tests")
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.script = root / "scripts/release-assets.py"
        self.script.parent.mkdir()
        shutil.copyfile(ROOT / "scripts/release-assets.py", self.script)
        self.manifest = root / "nsh.json"
        self.manifest.write_text(json.dumps(APP))
        self.assets = root / "desktop assets"
        self.assets.mkdir()
        self.sums = self.assets / "SHA256SUMS"
        self.win = self.assets / WIN
        for name in (MAC, WIN):
            with zipfile.ZipFile(self.assets / name, "w") as archive:
                if name == MAC:
                    archive.writestr("Toneply.app/", b"")
                    archive.writestr("__MACOSX/._Toneply.app", b"metadata")
                    archive.writestr("Toneply.app/Contents/Info.plist", b"plist")
                    archive.writestr("Toneply.app/Contents/MacOS/Toneply", b"macOS")
                    runtime = "Toneply.app/Contents/Resources/nsh/"
                else:
                    archive.writestr("Toneply/Toneply.exe", b"windows")
                    runtime = "Toneply/nsh/"
                archive.writestr(runtime + "app.json", json.dumps(APP))
                archive.writestr(runtime + "bundle.nshc", b"compiled bundle")
                archive.writestr(runtime + "capabilities.json", b"{}")
        self.mac_line = write_sum(self.assets / MAC)
        self.win_line = write_sum(self.win)

    def invoke(self, *args, valid=True, error=None):
        result = subprocess.run([sys.executable, "-B", self.script, *args], cwd=self.assets, capture_output=True)
        self.assertNotIn(b"Traceback", result.stderr)
        self.assertEqual(result.returncode == 0, valid, result.stderr)
        if error:
            self.assertIn(error, result.stderr)
        return result.stdout

    def reject(self, error=None):
        self.invoke("collect", self.assets, valid=False, error=error)
        self.assertFalse(self.sums.exists())

    def test_version_and_tag_are_exact(self):
        self.assertEqual(self.invoke("version").splitlines(), [b"0.1.0"])
        self.assertEqual(self.invoke("version", "--tag", "v0.1.0").splitlines(), [b"0.1.0"])
        self.invoke("version", "--tag", "v0.1.0", "--tag", "v0.1.0", valid=False)
        for tag in ("v0.1.1", "0.1.0", "v0.1.0\n", "../v0.1.0", ""):
            self.assertEqual(self.invoke("version", "--tag", tag, valid=False), b"")
        self.invoke("collect", self.assets, "--tag", "v0.1.1", valid=False)
        self.assertFalse(self.sums.exists())
        for value in ("01.2.3", "0.01.0", "0.1.00", "0.1", "0.1.0\n", "1.2.3/zip", "1.2.３", 123):
            self.manifest.write_text(json.dumps({"version": value}))
            self.invoke("version", valid=False)
        self.manifest.write_text('{"version":"0.0.1","version":"0.1.0"}')
        self.invoke("version", valid=False)

    def test_deterministic_sums_and_repeat_collection(self):
        (self.assets / (WIN + ".sha256")).write_bytes(b"\xef\xbb\xbf" + self.win_line[:-1] + b"\r\n")
        for _ in range(2):
            self.invoke("collect", self.assets, "--tag", "v0.1.0")
            self.assertEqual(self.sums.read_bytes(), self.mac_line + self.win_line)
        self.sums.write_bytes(b"stale\n")
        self.invoke("collect", self.assets, valid=False)
        self.assertEqual(self.sums.read_bytes(), b"stale\n")

    def test_wrong_filename_or_digest_and_extra_lines(self):
        for line in (self.win_line * 2, self.win_line + b"\n", b"0" * 64 + self.win_line[64:],
                     self.win_line[:66] + b"../" + self.win_line[66:], self.mac_line):
            (self.assets / (WIN + ".sha256")).write_bytes(line)
            self.reject()

    def test_unexpected_missing_or_linked_files(self):
        extra = self.assets / ".hidden"
        extra.touch()
        self.reject()
        extra.unlink()
        outside = self.assets.parent / "original"
        self.win.rename(outside)
        self.reject()
        os.link(outside, self.win)
        self.reject()
        self.win.unlink()
        outside.rename(self.win)
        try:
            self.sums.symlink_to(outside)
        except OSError as error:
            self.skipTest(f"Cannot create a symlink on this runner: {error}")
        self.invoke("collect", self.assets, valid=False)
        self.assertFalse(outside.exists())

    def test_bad_zip_crc_and_missing_entry_even_with_matching_digests(self):
        good = self.win.read_bytes()
        for bad, reason in ((b"", b"not a zip"), (good.replace(b"compiled bundle", b"corrupt! bundle"), b"ZIP checksum"),
                            (good.replace(b"Toneply.exe", b"Missing.exe"), b"Missing or empty")):
            self.win.write_bytes(bad)
            write_sum(self.win)
            self.reject(reason)

    def test_stale_application_in_an_otherwise_valid_archive(self):
        with zipfile.ZipFile(self.win) as archive:
            entries = {key: archive.read(key) for key in archive.namelist()}
        entries["Toneply/nsh/app.json"] = json.dumps(dict(APP, version="0.0.9"))
        with zipfile.ZipFile(self.win, "w") as archive:
            for name, body in entries.items():
                archive.writestr(name, body)
        write_sum(self.win)
        self.reject(b"version mismatch")

    def test_unsafe_zip_members(self):
        link = zipfile.ZipInfo("Toneply/link")
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        original = self.win.read_bytes()
        for item in ("Toneply/../escape", "Toneply/evil\\path", "Toneply/nsh/APP.JSON", "Toneply/nsh", "C:/bad", link):
            self.win.write_bytes(original)
            with zipfile.ZipFile(self.win, "a") as archive:
                archive.writestr(item, b"x")
            write_sum(self.win)
            self.reject()


if __name__ == "__main__":
    unittest.main()
