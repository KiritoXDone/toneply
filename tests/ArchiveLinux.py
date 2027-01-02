"""Offline fixtures for the release archive. Never start a runner or an audio service."""
from array import array
from contextlib import contextmanager, redirect_stdout
import copy
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import runpy
import shlex
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch
import zlib

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts/linux"))
import archive as linux
import smoke

REPORT = (b"[Requesting program interpreter: /lib64/ld-linux-x86-64.so.2]\n"
          b"(NEEDED) Shared library: [libgtk-4.so.1]\n(NEEDED) Shared library: [libc.so.6]\n")


def fixture_png():
    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    pixels = (b"\0" + b"\x71\x25\x22\xff" * 256) * 256
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 256, 256, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b""))


def fixture(app, project):
    app.mkdir()
    for name in sorted(linux.DIRS):
        (app / name).mkdir()
    elf = bytearray(64)
    elf[:7] = b"\x7fELF\x02\x01\x01"
    struct.pack_into("<HHIQ", elf, 16, 3, 62, 1, 4096)
    (app / linux.RUNNER).write_bytes(elf + b"toneply-native\0StagedAudio\0ArtworkCache")
    (app / linux.RUNNER).chmod(0o755)
    (app / linux.ICON).write_bytes(fixture_png())
    app_id = project["id"]
    (app / linux.DESKTOP).write_text(
        f"[Desktop Entry]\nType=Application\nName=Toneply\nExec=Toneply\nIcon={app_id}\n"
        f"StartupWMClass={app_id}\nTerminal=false\nCategories=Utility;\n")
    (app / linux.META).write_text(f"""<?xml version="1.0" encoding="UTF-8"?>
<component type="desktop-application">
  <id>{app_id}</id>
  <metadata_license>CC0-1.0</metadata_license>
  <name>Toneply</name>
  <summary>Toneply</summary>
  <description><p>Toneply</p></description>
  <launchable type="desktop-id">{app_id}.desktop</launchable>
  <content_rating type="oars-1.1"/>
  <releases><release version="{project['version']}" date="2026-12-31"/></releases>
</component>
""")
    for name, fields in ((linux.MANIFEST, ("name", "id", "version", "application")),
                         (linux.TRUST, ("name", "id", "version", "build", "extensions"))):
        (app / name).write_text(json.dumps({key: project[key] for key in fields}))
    grants = copy.deepcopy(project["capabilities"])
    grants.update(process={"execute": [], "exit": False, "env": []}, statusBar=False)
    for row in grants["network"]["http"]:
        if "scheme" in row:
            row["schemes"] = [row.pop("scheme")]
        if "pathPrefix" in row:
            row["pathPrefixes"] = [row.pop("pathPrefix")]
    (app / linux.GRANTS).write_text(json.dumps(grants))
    (app / linux.BUNDLE).write_bytes(b"\x1d\x01bundle.js\0")
    for name in linux.policy["ASSETS"]:
        shutil.copyfile(ROOT / name, app / "nsh/assets" / name)
    for name in linux.FILES - {linux.RUNNER}:
        (app / name).chmod(0o644)


class LinuxArchive(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.source = linux.project()
        self.app = self.work / "Toneply"
        self.path = self.work / linux.archive_name(self.source)
        self.sha = self.path.with_suffix(".gz.sha256")
        fixture(self.app, self.source)
        self.report = subprocess.CompletedProcess([], 0, REPORT, b"")
        mock = patch.object(linux.subprocess, "run", return_value=self.report)
        self.readelf = mock.start()
        self.addCleanup(mock.stop)

    def unpack(self):
        dest = Path(tempfile.mkdtemp(dir=self.work))
        files, digest = linux.unpack(self.path, dest, self.source)
        self.assertEqual(hashlib.sha256(self.path.read_bytes()).hexdigest(), digest)
        return files

    def resign(self, data):
        self.path.write_bytes(data)
        self.sha.write_bytes(f"{hashlib.sha256(data).hexdigest()}  {self.path.name}\n".encode())

    def test_real_tree_round_trip_and_final_notices(self):
        before = linux.inventory(self.app, self.source)
        self.assertEqual(len(before), 15)
        linux.write_archive(self.app, self.path)
        self.assertEqual(self.unpack(), before)
        self.assertEqual(self.readelf.call_args.args[0][0], "readelf")
        with tarfile.open(self.path) as tar:
            self.assertEqual(len(tar.getmembers()), 20)
            for member in tar:
                self.assertEqual((member.uid, member.gid, member.uname, member.gname), (0, 0, "", ""))
                self.assertEqual(member.mode, 0o755 if member.isdir() or member.name == "Toneply/Toneply" else 0o644)
        release = runpy.run_path(str(ROOT / "scripts/release-assets.py"))
        version = self.source["version"]
        self.assertFalse(release["check_linux"](self.path, version))
        release["add_linux_notices"](self.path, release["documents"](version))
        self.resign(self.path.read_bytes())
        self.assertTrue(release["check_linux"](self.path, version))
        documented = self.unpack()
        self.assertEqual(documented.keys(), before.keys() | linux.NOTICES)
        self.assertEqual({name: documented[name] for name in before}, before)
        raw = gzip.decompress(self.path.read_bytes())
        self.resign(gzip.compress(raw.replace(b"GNU GENERAL PUBLIC LICENSE", b"GNU GENERAL PUBLIC LICENSe", 1)))
        with self.assertRaisesRegex(SystemExit, "Incorrect LICENSE"):
            self.unpack()

    def test_preview_notices_require_the_exact_source_commit(self):
        release = runpy.run_path(str(ROOT / "scripts/release-assets.py"))
        linux.write_archive(self.app, self.path)
        with patch.dict(os.environ, {"GITHUB_REF_TYPE": "branch", "GITHUB_SHA": "b" * 40}, clear=True):
            documents = release["documents"](self.source["version"])
            release["add_linux_notices"](self.path, documents)
        self.resign(self.path.read_bytes())
        with patch.dict(os.environ, {"TONEPLY_SOURCE_COMMIT": "b" * 40}, clear=True):
            self.assertIn("SOURCE.txt", self.unpack())
            os.environ["TONEPLY_SOURCE_COMMIT"] = "c" * 40
            with self.assertRaisesRegex(SystemExit, "Incorrect SOURCE.txt"):
                self.unpack()

    def test_checksums_and_linked_inputs(self):
        linux.write_archive(self.app, self.path)
        good = self.sha.read_bytes()
        for data in (good.replace(b"linux", b"macos"), good + b"\n", b"0" * 64 + good[64:]):
            with self.subTest(checksum=data), self.assertRaises(SystemExit):
                self.sha.write_bytes(data)
                self.unpack()
        original = self.work / "source"
        self.sha.rename(original)
        self.sha.symlink_to(original)
        with self.assertRaises(SystemExit):
            self.unpack()
        self.sha.unlink()
        original.rename(self.sha)
        self.path.rename(original)
        self.path.symlink_to(original)
        with self.assertRaises(SystemExit):
            self.unpack()

    def test_reject_bad_physical_members_even_with_valid_checksum(self):
        # Replace the first physical header. No archive path is ever passed to tar.extract*.
        linux.write_archive(self.app, self.path)
        raw = gzip.decompress(self.path.read_bytes())
        original = tarfile.TarInfo.frombuf(raw[:512], "utf-8", "strict")
        for name in ("../escape", "Toneply/../escape", "/absolute", "Toneply/./nsh", "Toneply//nsh",
                     "Toneply/.toneply-signing", "Toneply/plugin.nshpkg", "Toneply\\nsh", "Toneply/extra"):
            item = copy.copy(original)
            item.name = name
            with self.subTest(name=name), self.assertRaises(SystemExit):
                self.resign(gzip.compress(item.tobuf() + raw[512:], 1))
                self.unpack()
        for kind in (tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.FIFOTYPE, tarfile.CHRTYPE, tarfile.XHDTYPE):
            item = tarfile.TarInfo("Toneply/Toneply")
            item.type = kind
            item.mode = 0o755
            if kind in (tarfile.SYMTYPE, tarfile.LNKTYPE):
                item.linkname = "../../escape"
            with self.subTest(kind=kind), self.assertRaises(SystemExit):
                self.resign(gzip.compress(raw[:512] + item.tobuf() + raw[512:], 1))
                self.unpack()
        self.assertFalse((self.work / "escape").exists())

    def test_reject_duplicate_bad_modes_missing_or_extra_payload(self):
        linux.write_archive(self.app, self.path)
        raw = gzip.decompress(self.path.read_bytes())
        with tarfile.open(self.path) as archive:
            runner = archive.getmember("Toneply/Toneply")
            icon = archive.getmember("Toneply/" + linux.ICON)
        for mode in (0o644, 0o4755, 0o777):
            bad = copy.copy(runner)
            bad.mode = mode
            start = runner.offset
            with self.subTest(mode=mode), self.assertRaises(SystemExit):
                self.resign(gzip.compress(raw[:start] + bad.tobuf() + raw[start + 512:], 1))
                self.unpack()
        after = icon.offset_data + ((icon.size + 511) // 512 * 512)
        for label, bad in (("duplicate", raw[:512] + raw), ("missing", raw[:icon.offset] + raw[after:]),
                           ("extra", raw + b"secret"), ("truncated", raw[:runner.offset_data])):
            with self.subTest(label=label), self.assertRaises(SystemExit):
                self.resign(gzip.compress(bad, 1))
                self.unpack()
        self.resign(gzip.compress(raw)[:-5])
        with self.assertRaises(EOFError):
            self.unpack()

    def test_reject_missing_notice_and_noncanonical_owner(self):
        linux.write_archive(self.app, self.path)
        release = runpy.run_path(str(ROOT / "scripts/release-assets.py"))
        release["add_linux_notices"](self.path, {"LICENSE": (ROOT / "LICENSE").read_bytes()})
        self.resign(self.path.read_bytes())
        with self.assertRaisesRegex(SystemExit, "Incomplete"):
            self.unpack()
        raw = gzip.decompress(self.path.read_bytes())
        member = tarfile.TarInfo.frombuf(raw[:512], "utf-8", "strict")
        member.uname = "private-builder"
        self.resign(gzip.compress(member.tobuf() + raw[512:]))
        with self.assertRaisesRegex(SystemExit, "Unsafe"):
            self.unpack()

    def test_reject_linked_or_unexpected_source_files(self):
        extra = self.app / ".secret"
        extra.write_bytes(b"credential")
        with self.assertRaises(SystemExit):
            linux.inventory(self.app, self.source)
        extra.unlink()
        path = self.app / linux.BUNDLE
        temp = self.work / "real"
        path.rename(temp)
        path.symlink_to(temp)
        with self.assertRaises(SystemExit):
            linux.inventory(self.app, self.source)
        path.unlink()
        os.link(temp, path)
        with self.assertRaises(SystemExit):
            linux.inventory(self.app, self.source)
        temp.unlink()
        nested = self.app / "nsh/assets/assets"
        nested.rename(temp)
        nested.symlink_to(temp, target_is_directory=True)
        with self.assertRaises(SystemExit):
            linux.inventory(self.app, self.source)

    def test_reject_stale_assets_metadata_and_unsafe_code(self):
        for name, change in (
            (linux.BUNDLE, lambda _: b"plain JS"),
            (linux.BUNDLE, lambda b: b + b"sourceMappingURL"),
            (linux.BUNDLE, lambda b: b + "WebView".encode("utf-16le")),
            (linux.MANIFEST, lambda b: b.replace(b"Toneply", b"Host")),
            (linux.MANIFEST, lambda b: b'{"id": "duplicate",' + b[1:]),
            (linux.TRUST, lambda b: b.replace(b'"build": ', b'"build": 9')),
            (linux.GRANTS, lambda b: b.replace(b'"audio": true', b'"audio": false')),
            (linux.GRANTS, lambda b: b.replace(b'"execute": []', b'"execute": ["sh"]')),
            (linux.DESKTOP, lambda b: b.replace(b"Exec=Toneply", b"Exec=sh")),
            (linux.META, lambda b: b.replace(b"Toneply", b"Host")),
            (linux.ICON, lambda b: b[:-1]),
            (linux.ICON, lambda b: b[:42] + bytes([b[42] ^ 1]) + b[43:]),
            ("nsh/assets/assets/FirstPlay/tide.mp3", lambda _: b"unrelated audio"),
            (linux.RUNNER, lambda b: b[:18] + b"\xb7\0" + b[20:]),
            (linux.RUNNER, lambda b: b.replace(b"StagedAudio", b"placeholder")),
            (linux.RUNNER, lambda b: b + b"/home/runner/work/source"),
        ):
            path = self.app / name
            original = path.read_bytes()
            path.write_bytes(change(original))
            with self.subTest(name=name), self.assertRaises(SystemExit):
                linux.inventory(self.app, self.source)
            path.write_bytes(original)

    def test_reject_browser_and_dynamic_loader_injections(self):
        for report in (REPORT + b"(NEEDED) Shared library: [libwebkitgtk-6.0.so.4]",
                       REPORT + b"(RUNPATH) Library runpath: [/tmp]",
                       REPORT + b"(NEEDED) Shared library: [../injected.so]",
                       REPORT.replace(b"libgtk-4", b"stub"), REPORT + b" .debug_info"):
            self.report.stdout = report
            with self.subTest(report=report), self.assertRaises(SystemExit):
                linux.check_elf(self.app / linux.RUNNER)

    def test_package_runs_the_native_target_and_retains_original_output_on_failure(self):
        repo = self.work / "repo"
        repo.mkdir()
        for name in ("nsh.json", "nsh.lock"):
            shutil.copyfile(ROOT / name, repo / name)
        for name in linux.policy["ASSETS"]:
            (repo / name).parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(ROOT / name, repo / name)

        def fake_run(command, **kwargs):
            if command[0] == "readelf":
                return self.report
            if command[-1] == "--check":
                self.assertEqual(command[-2], ROOT / "scripts/desktop/lock.py")
                return
            self.assertEqual(command[:-1], ["fake nsh", "package", "--target", "linux", "--out"])
            self.assertEqual(kwargs["cwd"], repo)
            self.assertIn(f"--remap-path-prefix={repo}=/toneply", kwargs["env"]["CARGO_ENCODED_RUSTFLAGS"])
            shutil.copytree(self.app, command[-1] / "Toneply")

        self.readelf.side_effect = fake_run
        with patch.object(linux, "ROOT", repo), patch.dict(os.environ, NSH="fake nsh"), \
                patch.object(subprocess, "check_output", return_value="nsh 0.12.0\n"), redirect_stdout(io.StringIO()):
            linux.package()
            target = repo / "dist" / self.path.name
            before = target.read_bytes()
            (self.app / "private.key").write_text("fake")
            with self.assertRaises(SystemExit):
                linux.package()
            self.assertEqual(target.read_bytes(), before)
            self.assertEqual({p.name for p in target.parent.iterdir()}, {target.name, self.sha.name})

    def test_encoded_compiler_arguments_with_spaces(self):
        key = "CFLAGS_x86_64_unknown_linux_gnu"
        target = str(self.work / "a builder's target")
        env = {"HOME": str(self.work), "CARGO_TARGET_DIR": target, "RUSTFLAGS": "--ignored",
               "CARGO_ENCODED_RUSTFLAGS": "-C\x1flink-arg=-Ldir with spaces", key: "-DNAME=abc"}
        with patch.dict(os.environ, env, clear=True):
            built = linux.build_env()
        flags = built["CARGO_ENCODED_RUSTFLAGS"].split("\x1f")
        self.assertEqual(flags[:2], ["-C", "link-arg=-Ldir with spaces"])
        self.assertIn(f"--remap-path-prefix={target}=/cargo_target_dir", flags)
        self.assertEqual(built["CC_SHELL_ESCAPED_FLAGS"], "1")
        self.assertIn(f"-ffile-prefix-map={target}=/cargo_target_dir", shlex.split(built[key]))
        self.assertIn("-DNAME=abc", shlex.split(built[key]))


class SmokeInputs(unittest.TestCase):
    def test_local_import_preserves_project_audio_without_the_embedded_title(self):
        src = ROOT / "assets/FirstPlay/tide.mp3"
        with tempfile.TemporaryDirectory() as directory:
            dest = Path(directory) / "ToneplyLocal.mp3"
            smoke.local_copy(src, dest)
            data = dest.read_bytes()
            self.assertTrue(src.read_bytes().endswith(data))
            self.assertFalse(data.startswith(b"ID3"))
            self.assertGreater(len(data), 1_000_000)

    def test_virtual_monitor_levels_distinguish_silence_and_signed_samples(self):
        self.assertEqual(smoke.levels(bytes(6400)), {"peak": 0, "rms": 0})
        self.assertEqual(smoke.levels(array("h", [-1000, 1000] * 1600).tobytes()), {"peak": 1000, "rms": 1000})

    def test_monitor_requires_two_consecutive_intervals_on_the_private_device(self):
        sound = array("h", [-500, 500] * 1600).tobytes()
        silence = bytes(6400)

        @contextmanager
        def recording(command, *args, **kwargs):
            self.assertEqual(command, "parec")
            self.assertIn("--device=toneply.monitor", args)
            with tempfile.TemporaryFile() as data:
                data.write(blocks)
                data.seek(0)
                yield SimpleNamespace(stdout=data)

        with patch.object(smoke, "child", recording):
            blocks = silence + sound + sound
            self.assertEqual(smoke.measure(True)["rms"], 500)
            blocks = sound + silence + silence
            self.assertEqual(smoke.measure(False)["peak"], 0)
            blocks = sound + silence + sound
            for audible in (True, False):
                with self.assertRaises(RuntimeError):
                    smoke.measure(audible)

    def exercise(self, fixture=None, *, fail=None):
        ui = Mock()
        ui.capture.side_effect = [bytes(2560), bytes([80]) * 2560, bytes(2560)]
        ui.choose_file.side_effect = fail
        report = {"checks": [], "picker": "pending" if fixture else "not_requested"}
        with patch.object(smoke, "measure", side_effect=lambda playing: {"peak": 500 if playing else 0}), \
                redirect_stdout(io.StringIO()):
            smoke.exercise(ui, report, fixture)
        return ui, report

    def test_default_checks_audio_without_opening_a_chooser(self):
        ui, report = self.exercise()
        ui.choose_file.assert_not_called()
        self.assertEqual([call.args[0] for call in ui.capture.call_args_list], ["home", "stage"])
        self.assertEqual([call.args[0] for call in ui.key.call_args_list], ["space", "space"])
        self.assertEqual(report["picker"], "not_requested")
        self.assertEqual([(r["test"], r["state"], r["peak"]) for r in report["checks"]],
                         [("sample", "Playing", 500), ("pause", "Paused", 0), ("resume", "Playing", 500)])

    def test_left_layout_uses_fresh_state_and_only_captures_home(self):
        right, left = Mock(), Mock()
        report = {}
        with tempfile.TemporaryDirectory() as temp, patch.object(smoke, "child") as child, \
                patch.object(smoke, "Desktop", side_effect=[right, left]), patch.object(smoke, "exercise") as exercise:
            app = Path(temp) / "Toneply"
            child.return_value.__enter__.return_value.poll.return_value = None
            smoke.run_layouts(app, None, Path(temp), report, None)
            exercise.assert_called_once_with(right, report, None)
            left.button.assert_called_once_with("立即播放")
            left.capture.assert_called_once_with("home-left", compact=True)
            left.choose_file.assert_not_called()
            first, second = [call.kwargs["env"] for call in child.call_args_list]
            for key in ("HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"):
                self.assertNotEqual(first[key], second[key])
            for env, layout in ((first, ":minimize,maximize,close"), (second, "close,minimize,maximize:")):
                ini = Path(env["XDG_CONFIG_HOME"]) / "gtk-4.0/settings.ini"
                self.assertEqual(ini.read_text(), f"[Settings]\ngtk-decoration-layout={layout}\n")

    def test_compact_capture_requires_own_window_and_a_real_resize(self):
        ui = object.__new__(smoke.Desktop)
        ui.window, ui.evidence, ui.captures, ui.layout = "10", Path("."), {}, "close,minimize,maximize:"
        ui.owned = Mock(return_value=False)
        pixels = bytes([0, 255]) * 1280
        with patch.object(smoke, "output") as output, patch.object(smoke.time, "sleep"), redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(SystemExit, "another process"):
                ui.capture("home-left", compact=True)
            output.assert_not_called()
            ui.owned.return_value = True
            output.side_effect = [b"", b"", b"1230 798", pixels, b"", b"", b"760 540", pixels]
            with self.assertRaisesRegex(SystemExit, "compact layout"):
                ui.capture("home-left", compact=True)
            self.assertFalse(ui.captures)
            ui.capture("home-left", compact=True)
            output.assert_any_call("xdotool", "windowsize", "--sync", "10", "760", "540")
            self.assertEqual(ui.captures["home-left"], dict(width=760, height=540, gtk_decoration_layout=ui.layout))

    def test_requested_picker_must_complete_or_fail_the_run(self):
        fixture = Path("ToneplyLocal.mp3")
        ui, report = self.exercise(fixture)
        ui.choose_file.assert_called_once_with(fixture)
        ui.playback.assert_called_with("ToneplyLocal", "Paused")
        self.assertEqual(report["picker"], "passed")
        self.assertEqual(report["checks"][-1]["test"], "local")
        with self.assertRaisesRegex(RuntimeError, "chooser"):
            self.exercise(fixture, fail=RuntimeError("chooser did not close"))

    def test_window_input_is_restricted_to_the_child(self):
        desktop = object.__new__(smoke.Desktop)
        desktop.runner = SimpleNamespace(pid=214)
        with patch.object(smoke, "output", return_value=b"999\n") as calls:
            with self.assertRaisesRegex(SystemExit, "another process"):
                desktop.focus("3")
            calls.assert_called_once_with("xdotool", "getwindowpid", "3")

    def test_gtk_import_requires_a_sensitive_click_instead_of_a_label_or_nsh_action(self):
        desktop = object.__new__(smoke.Desktop)
        desktop.atspi = SimpleNamespace(StateType=SimpleNamespace(SENSITIVE="sensitive"))
        action = SimpleNamespace(get_n_actions=lambda: 2, get_action_name=lambda i: ("nsh.activate", "click")[i])
        node = SimpleNamespace(get_name=lambda: "加入播放", get_action_iface=lambda: action)
        desktop.controls = lambda: [node]
        node.get_state_set = lambda: SimpleNamespace(contains=lambda _: False)
        self.assertIsNone(desktop.action("加入播放", "click"))
        node.get_state_set = lambda: SimpleNamespace(contains=lambda state: state == "sensitive")
        self.assertEqual(desktop.action("加入播放", "click"), (action, 1))
        self.assertEqual(desktop.action("加入播放", "nsh.activate"), (action, 0))
        self.assertIsNone(desktop.action("关闭", "click"))

    def test_gtk_import_pastes_a_uri_into_the_owned_modal_then_accepts_and_refocuses(self):
        desktop = object.__new__(smoke.Desktop)
        desktop.window = "10"
        events = []
        desktop.press = events.append
        desktop.focus = lambda wid: events.append(("focus", wid))
        desktop.wait = lambda name, fn: fn()
        desktop.find_window = lambda chooser: None if "click" in events else "20"
        click = SimpleNamespace(do_action=lambda i: events.append("click") or i == 1)
        desktop.action = lambda label, name: (click, 1) if (label, name) == ("加入播放", "click") else None

        @contextmanager
        def clipboard(*args):
            self.assertEqual(args[:-1], ("xclip", "-quiet", "-selection", "clipboard", "-in"))
            self.assertEqual(Path(args[-1]).read_bytes(), track.as_uri().encode())
            yield

        def xdo(cmd, action, *args):
            self.assertEqual(cmd, "xdotool")
            if action == "getwindowfocus":
                return b"20\n"
            self.assertEqual((action, *args), ("key", "--clearmodifiers", "ctrl+v"))
            events.append("paste")

        with tempfile.TemporaryDirectory() as temp:
            track = Path(temp).resolve() / "本机 #1.mp3"
            track.touch()
            with redirect_stdout(io.StringIO()), patch.object(smoke, "child", clipboard), \
                    patch.object(smoke, "output", xdo), \
                    patch.object(subprocess, "check_output", return_value=track.as_uri().encode()):
                desktop.choose_file(track)
        self.assertEqual(events, ["打开本机音乐", ("focus", "20"), "paste", "click", ("focus", "10")])

    def test_chooser_is_a_distinct_visible_window_of_the_runner(self):
        desktop = object.__new__(smoke.Desktop)
        desktop.runner = SimpleNamespace(pid=214)
        desktop.window = "1"
        result = subprocess.CompletedProcess([], 0, "1\n2\n3\n4\n")

        def xdo(command, action, *args):
            self.assertEqual(command, "xdotool")
            if action == "getwindowpid":
                return b"999" if args[0] == "2" else b"214"
            self.assertEqual(action, "getwindowgeometry")
            return b"WIDTH=50\nHEIGHT=15" if args[-1] == "3" else b"WIDTH=800\nHEIGHT=640"

        with patch.object(subprocess, "run", return_value=result), patch.object(smoke, "output", xdo):
            self.assertEqual(desktop.find_window(chooser=True), "4")


if __name__ == "__main__":
    unittest.main()
