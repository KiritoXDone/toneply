"""Exercise the release tools on synthetic desktop packages, never a real app."""
import gzip
import hashlib
import io
import json
import lzma
import os
from pathlib import Path
import runpy
import shutil
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import warnings
import zipfile
import zlib


ROOT = Path(__file__).resolve().parent.parent
MAC = "Toneply-0.1.0-macos-arm64.zip"
WIN = "Toneply-0.1.0-windows-x64.zip"
LINUX = "Toneply-0.1.0-linux-x64.tar.gz"
SETUP = "Toneply-0.1.0-windows-x64-setup.exe"
APP = {"id": "io.github.kiritoxdone.toneply", "name": "Toneply", "version": "0.1.0"}
RUNTIME = {
    "nsh/app.json": json.dumps(APP).encode(),
    "nsh/bundle.nshc": b"compiled bundle",
    "nsh/capabilities.json": b"{}",
    "nsh/assets/nsh-updater.json": b"metadata",
    **{"nsh/assets/assets/toneply" + suffix + ".svg": b"icon"
       for suffix in ("", "-template", "-ivory", "-vermilion")},
    **{"nsh/assets/assets/FirstPlay/tide." + ext: b"placeholder" for ext in ("png", "mp3", "lrc")},
}
LINUX_FILES = {
    **RUNTIME,
    "Toneply": b"\x7fELF\x02\x01\x01" + bytes(9) + struct.pack("<HHIQ", 3, 62, 1, 4096) + bytes(32),
    **{APP["id"] + "." + ext: b"metadata" for ext in ("desktop", "metainfo.xml", "png")},
}
COMPILER_NOTICES = {name: name.encode() for name in ("LICENSE", "THIRD_PARTY_NOTICES.md", "LICENSES-CRATES.txt")}


def write_sum(path):
    line = f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}\n".encode()
    path.with_name(path.name + ".sha256").write_bytes(line)
    return line


def snapshot(directory):
    return {entry.name: entry.read_bytes() for entry in directory.iterdir()}


def write_linux(path, files=LINUX_FILES, *, extra=None, mode=0o755):
    with tarfile.open(path, "w:gz", format=tarfile.USTAR_FORMAT) as archive:
        for directory in ("", "nsh", "nsh/assets", "nsh/assets/assets", "nsh/assets/assets/FirstPlay"):
            item = tarfile.TarInfo("Toneply/" + directory)
            item.mode, item.type = 0o755, tarfile.DIRTYPE
            archive.addfile(item)
        for name, data in files.items():
            item = tarfile.TarInfo("Toneply/" + name)
            item.mode, item.size = mode if name == "Toneply" else 0o644, len(data)
            archive.addfile(item, io.BytesIO(data))
        if extra:
            archive.addfile(extra)
    write_sum(path)


def setup_bytes(files, version="0.1.0", *, corrupt_program=False, corrupt_file=None):
    """Small inert PE header and NSH Setup metadata. No Windows code."""
    def string(value):
        return bytes([len(value)]) + value.encode()

    def block(data):
        return struct.pack("<II", len(data), zlib.crc32(data)) + data

    metadata = string("Toneply") + string("Toneply " + version) + string(APP["id"])
    for name, content in sorted(files.items()):
        metadata += string("{app}\\" + name.replace("/", "\\")) + hashlib.sha256(content).digest()
    compressed = lzma.compress(metadata, format=lzma.FORMAT_RAW, filters=[{"id": lzma.FILTER_LZMA2}])
    records = b"nsh-setup data 1" + block(b"header") + block(compressed)
    loader = bytearray(1024)
    loader[:2] = b"MZ"
    struct.pack_into("<I", loader, 60, 128)
    loader[128:134] = b"PE\0\0\x4c\x01"
    struct.pack_into("<H", loader, 128 + 92, 2)
    contents = b"".join(value if name != corrupt_file else b"tampered" for name, value in sorted(files.items()))
    payload = b"nsc\x1a" + struct.pack("<I", 1 << 20) + lzma.compress(
        contents, format=lzma.FORMAT_RAW, filters=[{"id": lzma.FILTER_LZMA2, "dict_size": 1 << 20}])
    stub = b"MZ" + bytes(32)
    program = lzma.compress(stub, format=lzma.FORMAT_RAW, filters=[
        {"id": lzma.FILTER_X86}, {"id": lzma.FILTER_LZMA2, "dict_size": 16 << 20}])
    offset = len(loader) + len(payload)
    data = offset + len(program)
    table = b"nshStp\xe6\xd6\xfe\x42\x01\0" + struct.pack("<QQIIQQ", data + len(records), offset,
                                                        len(stub), zlib.crc32(stub) ^ corrupt_program, data, len(loader))
    loader[512:568] = table + struct.pack("<I", zlib.crc32(table))
    return bytes(loader) + payload + program + records


class ReleaseAssets(unittest.TestCase):
    def setUp(self):
        environment = patch.dict(os.environ)
        environment.start()
        self.addCleanup(environment.stop)
        for key in ("GITHUB_REF_TYPE", "GITHUB_SHA", "TONEPLY_SOURCE_COMMIT"):
            os.environ.pop(key, None)
        temp = tempfile.TemporaryDirectory(dir=ROOT / "tests")
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.script = root / "scripts/release-assets.py"
        self.script.parent.mkdir()
        shutil.copyfile(ROOT / "scripts/release-assets.py", self.script)
        self.manifest = root / "nsh.json"
        self.manifest.write_text(json.dumps(APP))
        self.output = root / "release"
        self.license = root / "LICENSE"
        shutil.copyfile(ROOT / "LICENSE", self.license)
        (root / "docs").mkdir()
        (root / "docs/SOURCE.txt").write_bytes(b"Toneply @VERSION@\narchive/@ARCHIVE_REF@.zip\ntree/@SOURCE_REF@\n")
        (root / "docs/THIRD_PARTY_NOTICES.txt").write_bytes(b"Third party notices\n")
        self.notices = {"LICENSE": self.license.read_bytes(), "THIRD_PARTY_NOTICES.txt": b"Third party notices\n",
                        "SOURCE.txt": b"Toneply 0.1.0\narchive/refs/tags/v0.1.0.zip\ntree/v0.1.0\n"}
        self.assets = root / "desktop assets"
        self.assets.mkdir()
        self.sums = self.assets / "SHA256SUMS"
        self.win = self.assets / WIN
        self.linux = self.assets / LINUX
        self.setup = self.assets / SETUP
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

    def installer_files(self):
        with zipfile.ZipFile(self.win, "a") as archive:
            for name, data in {**RUNTIME, "nsh/icon.ico": b"icon"}.items():
                if "Toneply/" + name not in archive.namelist():
                    archive.writestr("Toneply/" + name, data)
            files = {key.removeprefix("Toneply/"): archive.read(key) for key in archive.namelist()}
        write_sum(self.win)
        return {**files, **self.notices, **{"NSH-Setup/" + k: v for k, v in COMPILER_NOTICES.items()}}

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
                            (good.replace(b"Toneply.exe", b"Missing.exe"), b"Unexpected application entry")):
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
        link = zipfile.ZipInfo("Toneply/nsh/icon.ico")
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        original = self.win.read_bytes()
        for item in ("Toneply/../escape", "Toneply/evil\\path", "Toneply/nsh/APP.JSON", "Toneply/nsh", "C:/bad", link):
            self.win.write_bytes(original)
            with zipfile.ZipFile(self.win, "a") as archive:
                archive.writestr(item, b"x")
            write_sum(self.win)
            self.reject()

    def test_package_keeps_raw_archives_and_appends_only_the_three_texts(self):
        before = snapshot(self.assets)
        second = self.output.with_name("second build")
        for directory in (self.output, second):
            self.invoke("package", self.assets, directory, "--tag", "v0.1.0")
            self.assertEqual(snapshot(self.assets), before)
            self.assertEqual(set(snapshot(directory)), set(before) | {"SHA256SUMS"})
            self.invoke("collect", directory, "--tag", "v0.1.0")
        self.assertEqual(snapshot(self.output), snapshot(second))
        lines = []
        for name, prefix in ((MAC, ""), (WIN, "Toneply/")):
            path = self.output / name
            data = path.read_bytes()
            lines.append(f"{hashlib.sha256(data).hexdigest()}  {name}\n".encode())
            self.assertEqual((self.output / (name + ".sha256")).read_bytes(), lines[-1])
            with zipfile.ZipFile(self.assets / name) as raw, zipfile.ZipFile(path) as result:
                self.assertEqual(data[:raw.start_dir], before[name][:raw.start_dir])
                self.assertEqual(result.namelist(), raw.namelist() + [prefix + key for key in self.notices])
                for item in raw.infolist():
                    self.assertEqual(result.read(item.filename), raw.read(item))
                    self.assertEqual(result.getinfo(item.filename).external_attr, item.external_attr)
                for key, text in self.notices.items():
                    entry = result.getinfo(prefix + key)
                    self.assertEqual(result.read(entry), text)
                    self.assertEqual(entry.date_time, (1980, 1, 1, 0, 0, 0))
                    self.assertEqual(entry.external_attr >> 16, stat.S_IFREG | 0o644)
        self.assertEqual((self.output / "SHA256SUMS").read_bytes(), b"".join(lines))

    def test_package_requires_a_matching_tag_new_destination_and_verified_inputs(self):
        args = ("package", self.assets, self.output)
        self.invoke(*args, valid=False)
        self.invoke(*args, "--tag", "v0.1.1", valid=False)
        self.assertFalse(self.output.exists())
        self.output.mkdir()
        self.invoke(*args, "--tag", "v0.1.0", valid=False)
        self.output.rmdir()
        self.invoke("package", self.assets, self.assets / "nested", "--tag", "v0.1.0", valid=False)
        self.sums.write_bytes(self.mac_line + self.win_line)
        self.invoke(*args, "--tag", "v0.1.0", valid=False)
        self.sums.unlink()
        self.win.with_suffix(".zip.sha256").write_bytes(self.mac_line)
        self.invoke(*args, "--tag", "v0.1.0", valid=False, error=b"Invalid checksum")
        write_sum(self.win)
        self.license.write_bytes(b"Wrong license\n")
        self.invoke(*args, "--tag", "v0.1.0", valid=False, error=b"GNU GPL")
        self.assertFalse(self.output.exists())
        self.assertFalse(self.sums.exists())
        self.assertEqual(list(self.output.parent.glob(".package-*")), [])

    def test_collect_rejects_incomplete_mixed_stale_and_duplicate_notices(self):
        original = self.win.read_bytes()
        valid = list(self.notices.items())
        cases = [
            (valid[:2], b"Incomplete"),
            (valid, b"matching pair"),  # macOS archive still raw
            (valid + valid[:1], b"duplicate"),
            (valid + [("README.txt", b"extra")], b"Unexpected"),
        ]
        for key in self.notices:
            bad = self.notices.copy()
            bad[key] += b"!"
            cases.append((bad.items(), b"Incorrect"))
        for entries, reason in cases:
            self.win.write_bytes(original)
            with warnings.catch_warnings(), zipfile.ZipFile(self.win, "a") as archive:
                warnings.filterwarnings("ignore", "Duplicate name")
                for name, data in entries:
                    archive.writestr("Toneply/" + name, data)
            write_sum(self.win)
            self.reject(reason)

    def test_repackaging_an_existing_pair_is_rejected(self):
        self.invoke("package", self.assets, self.output, "--tag", "v0.1.0")
        (self.output / "SHA256SUMS").unlink()
        target = self.output.with_name("double")
        self.invoke("package", self.output, target, "--tag", "v0.1.0", valid=False)
        self.assertFalse(target.exists())

    def test_interruption_after_the_first_archive_leaves_no_partial_release(self):
        package = runpy.run_path(str(self.script))["package"]
        before = snapshot(self.assets)
        copy = shutil.copyfile

        def fail_second(source, destination):
            if source.name == WIN:
                raise OSError("interrupted copy")
            return copy(source, destination)

        with patch.object(shutil, "copyfile", fail_second), self.assertRaisesRegex(OSError, "interrupted copy"):
            package(self.assets, self.output, "0.1.0")
        self.assertFalse(self.output.exists())
        self.assertEqual(snapshot(self.assets), before)
        self.assertEqual(list(self.output.parent.glob(".package-*")), [])

    def test_three_platforms_produce_nine_verified_assets(self):
        write_linux(self.linux)
        self.setup.write_bytes(setup_bytes(self.installer_files()))
        write_sum(self.setup)
        original = snapshot(self.assets)
        second = self.output.with_name("repeated")
        for target in (self.output, second):
            self.invoke("package", self.assets, target, "--tag", "v0.1.0", "--complete")
            self.invoke("collect", target, "--tag", "v0.1.0", "--complete")
            self.assertEqual(snapshot(self.assets), original)
            self.assertEqual(set(snapshot(target)), set(original) | {"SHA256SUMS"})
            self.assertEqual(len(snapshot(target)), 9)
            self.assertEqual((target / SETUP).read_bytes(), original[SETUP])
            sums = b""
            for name in sorted((MAC, WIN, LINUX, SETUP)):
                digest = hashlib.sha256((target / name).read_bytes()).hexdigest()
                line = f"{digest}  {name}\n".encode()
                self.assertEqual((target / (name + ".sha256")).read_bytes(), line)
                sums += line
            self.assertEqual((target / "SHA256SUMS").read_bytes(), sums)
            with tarfile.open(target / LINUX, "r:gz") as archive:
                members = {item.name.removeprefix("Toneply/"): item for item in archive if item.isfile()}
                self.assertEqual(members.keys(), LINUX_FILES.keys() | self.notices.keys())
                for key, data in {**LINUX_FILES, **self.notices}.items():
                    self.assertEqual(archive.extractfile(members[key]).read(), data)
                    self.assertEqual(members[key].mode, 0o755 if key == "Toneply" else 0o644)
        self.assertEqual(snapshot(second), snapshot(self.output))

    def test_linux_only_preview_binds_notices_and_rejects_other_packages(self):
        commit = "abcd" * 10
        raw = self.assets.parent / "linux-only"
        raw.mkdir()
        write_linux(raw / LINUX)
        args = ("package", raw, self.output, "--tag", "v0.1.0", "--linux-preview")
        self.invoke(*args, valid=False, error=b"source commit")
        with patch.dict(os.environ, GITHUB_REF_TYPE="tag", GITHUB_SHA=commit):
            self.invoke(*args, valid=False, error=b"source commit")
        with patch.dict(os.environ, GITHUB_REF_TYPE="branch", GITHUB_SHA=commit):
            self.invoke(*args, "--complete", valid=False)
            self.invoke("collect", raw, "--linux-preview", valid=False, error=b"Missing release notices")
            self.invoke("collect", self.assets, "--linux-preview", valid=False)
            self.invoke(*args)
            self.assertEqual(set(snapshot(self.output)), {LINUX, LINUX + ".sha256", "SHA256SUMS"})
            self.assertEqual((self.output / "SHA256SUMS").read_bytes(), (self.output / (LINUX + ".sha256")).read_bytes())
            with tarfile.open(self.output / LINUX) as archive:
                self.assertIn(commit.encode(), archive.extractfile("Toneply/SOURCE.txt").read())
            self.invoke("collect", self.output, "--linux-preview")
            self.invoke("collect", self.output, "--complete", valid=False)
            os.environ["GITHUB_SHA"] = "ef01" * 10
            self.invoke("collect", self.output, "--linux-preview", valid=False, error=b"incorrect Linux release notices")

    def test_preview_uses_the_exact_source_commit_for_every_platform(self):
        commit = "0123456789abcdef" * 2 + "01234567"
        source = f"Toneply 0.1.0\narchive/{commit}.zip\ntree/{commit}\n".encode()
        write_linux(self.linux)
        files = self.installer_files()
        args = ("package", self.assets, self.output, "--tag", "v0.1.0", "--complete")
        with patch.dict(os.environ, GITHUB_REF_TYPE="branch", GITHUB_SHA=commit):
            self.setup.write_bytes(setup_bytes(files))
            write_sum(self.setup)
            self.invoke(*args, valid=False, error=b"SOURCE.txt")
            self.setup.write_bytes(setup_bytes({**files, "SOURCE.txt": source}))
            write_sum(self.setup)
            self.invoke(*args)
        for name, prefix in ((MAC, ""), (WIN, "Toneply/")):
            with zipfile.ZipFile(self.output / name) as archive:
                self.assertEqual(archive.read(prefix + "SOURCE.txt"), source)
        with tarfile.open(self.output / LINUX) as archive:
            self.assertEqual(archive.extractfile("Toneply/SOURCE.txt").read(), source)
        with patch.dict(os.environ, TONEPLY_SOURCE_COMMIT=commit.upper()):
            self.invoke("collect", self.output, "--complete")
        self.invoke("collect", self.output, "--complete", valid=False)

    def test_preview_cannot_fall_back_to_an_existing_tag(self):
        args = ("package", self.assets, self.output, "--tag", "v0.1.0")
        for sha in ("", "0" * 40, "f" * 39, "f" * 41, "g" * 40, "f" * 40 + "\n", "../../escape"):
            with patch.dict(os.environ, GITHUB_REF_TYPE="branch", GITHUB_SHA=sha):
                self.invoke(*args, valid=False, error=b"source commit")
        with patch.dict(os.environ, GITHUB_REF_TYPE="branch"):
            self.invoke(*args, valid=False, error=b"source commit")
        with patch.dict(os.environ, GITHUB_REF_TYPE="branch", GITHUB_SHA="a" * 40, TONEPLY_SOURCE_COMMIT="b" * 40):
            self.invoke(*args, valid=False, error=b"differs from GITHUB_SHA")
        with patch.dict(os.environ, GITHUB_REF_TYPE="tag", TONEPLY_SOURCE_COMMIT="a" * 40):
            self.invoke(*args, valid=False, error=b"tagged release")
        with patch.dict(os.environ, GITHUB_REF_TYPE="tag", GITHUB_SHA="b" * 40):
            self.invoke(*args)
            with zipfile.ZipFile(self.output / WIN) as archive:
                self.assertEqual(archive.read("Toneply/SOURCE.txt"), self.notices["SOURCE.txt"])

    def test_complete_mode_never_silently_skips_a_platform_or_installer(self):
        args = ("package", self.assets, self.output, "--tag", "v0.1.0", "--complete")
        self.invoke(*args, valid=False, error=b"missing release")
        write_linux(self.linux)
        self.invoke(*args, valid=False, error=b"missing release")
        self.setup.write_bytes(setup_bytes(self.installer_files()))
        self.invoke(*args, valid=False, error=b"missing release")
        write_sum(self.setup)
        self.invoke("collect", self.assets, "--complete", valid=False, error=b"Missing release notices")
        for name in (SETUP, LINUX):
            sidecar = self.assets / (name + ".sha256")
            sidecar.write_bytes(self.win_line)
            self.invoke(*args, valid=False, error=b"Invalid checksum")
            write_sum(self.assets / name)
        self.linux.unlink()
        (self.assets / (LINUX + ".sha256")).unlink()
        self.invoke(*args, valid=False, error=b"missing release")
        self.assertFalse(self.output.exists())

    def test_linux_structure_elf_and_notices(self):
        for extra in ("../escape", "/absolute", "Toneply/nsh/app.json", "Toneply/plugin.nshpkg"):
            write_linux(self.linux, extra=tarfile.TarInfo(extra))
            self.reject(b"duplicate Linux entry")
        for kind in (tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.FIFOTYPE):
            link = tarfile.TarInfo("Toneply/LICENSE")
            link.type, link.linkname = kind, "Toneply/Toneply"
            write_linux(self.linux, extra=link)
            self.reject(b"Invalid Linux entry")
        for mode in (0o644, 0o777, 0o4755):
            write_linux(self.linux, mode=mode)
            self.reject(b"mode")
        files = dict(LINUX_FILES)
        del files["nsh/assets/nsh-updater.json"]
        write_linux(self.linux, files)
        self.reject(b"Missing Linux")
        write_linux(self.linux, dict(LINUX_FILES, Toneply=b"wrong architecture"))
        self.reject(b"x86-64")
        write_linux(self.linux, {**LINUX_FILES, "nsh/app.json": json.dumps(dict(APP, version="0.2.0")).encode()})
        self.reject(b"version mismatch")
        write_linux(self.linux, dict(LINUX_FILES, LICENSE=b"foreign"))
        self.reject(b"Linux release notices")
        write_linux(self.linux)
        original = self.linux.read_bytes()
        for bad in (original[:-5], original + gzip.compress(b"hidden"), original + original,
                    original[:-8] + bytes(4) + original[-4:]):
            self.linux.write_bytes(bad)
            write_sum(self.linux)
            self.reject()

    def test_windows_setup_requires_the_verified_app_and_notices(self):
        incomplete = self.win.read_bytes()
        files = self.installer_files()
        good = setup_bytes(files)
        for bad, message in (
            (b"", b"Windows GUI installer"), (b"MZ" + bytes(1024), b"Windows GUI installer"),
            (good[:-5], b"offsets"), (good + b"trailing bytes", b"offsets"),
            (good.replace(b"nshStp", b"broken"), b"loader table"),
            (good.replace(b"nsc\x1a", b"junk"), b"payload"),
            (good.replace(b"header", b"broken"), b"Damaged"),
            (setup_bytes(files, corrupt_program=True), b"Damaged NSH Setup program"),
            (setup_bytes(files, corrupt_file="Toneply.exe"), b"Toneply.exe"),
            (setup_bytes(files, "0.1.1"), b"identity or version"),
            (setup_bytes({**files, "Toneply.exe": b"other"}), b"Toneply.exe"),
            (setup_bytes({**files, "SOURCE.txt": b"v0.0.9"}), b"SOURCE.txt"),
            (setup_bytes({k: v for k, v in files.items() if k != "LICENSE"}), b"LICENSE"),
            (setup_bytes({k: v for k, v in files.items() if k != "NSH-Setup/LICENSE"}), b"NSH-Setup"),
        ):
            self.setup.write_bytes(bad)
            write_sum(self.setup)
            self.reject(message)
        # A complete EXE cannot make a stripped portable package acceptable.
        self.setup.write_bytes(good)
        write_sum(self.setup)
        self.win.write_bytes(incomplete)
        write_sum(self.win)
        self.reject(b"Missing or empty application entry")

    def test_installer_compiles_only_a_verified_portable_copy(self):
        build = runpy.run_path(str(self.script))["installer"]
        expected = self.installer_files()
        raw = self.win.read_bytes()
        compiler = self.assets.parent / "NSH Setup" / "ISCC.exe"
        compiler.parent.mkdir()
        for name, data in COMPILER_NOTICES.items():
            (compiler.parent / name).write_bytes(data)
        recipe = self.assets / "Toneply.iss"
        old = self.assets / "Toneply-setup.exe"
        old.write_bytes(b"old")
        stub = b"[Setup]\nAppVersion=0.1.0\nAppVerName=Toneply 0.1.0\n"
        recipe.write_bytes(stub)
        pin = hashlib.sha256(stub.replace(b"0.1.0", b"@VERSION@")).hexdigest()

        def compile_fixture(command, cwd, check):
            self.assertEqual(command, [compiler, "/Q", f"/O{cwd}", "Toneply.iss"])
            self.assertTrue(check)
            self.assertEqual((cwd / "Toneply.iss").read_bytes(), stub)
            app = cwd / "Toneply"
            payload = {p.relative_to(app).as_posix(): p.read_bytes() for p in app.rglob("*") if p.is_file()}
            self.assertEqual(payload, expected)
            (cwd / "Toneply-setup.exe").write_bytes(setup_bytes(payload))

        with patch.object(subprocess, "run") as compile_mock:
            with self.assertRaisesRegex(ValueError, "installer script"):
                build(self.assets, "0.1.0", compiler)
            compile_mock.assert_not_called()
            with patch.dict(build.__globals__, ISS_SHA256=pin):
                # A compiler that returns success without an output cannot
                # cause the stale file in dist to be picked up.
                with self.assertRaises(FileNotFoundError):
                    build(self.assets, "0.1.0", compiler)
                self.assertFalse(self.setup.exists())
                compile_mock.side_effect = compile_fixture
                build(self.assets, "0.1.0", compiler)
        self.assertEqual(self.win.read_bytes(), raw)
        self.assertEqual(old.read_bytes(), b"old")
        self.assertEqual(self.setup.read_bytes(), setup_bytes(expected))
        self.assertEqual((self.assets / (SETUP + ".sha256")).read_bytes(),
                         f"{hashlib.sha256(self.setup.read_bytes()).hexdigest()}  {SETUP}\n".encode())
        self.assertFalse(list(self.assets.glob(".installer-*")))


if __name__ == "__main__":
    unittest.main()
