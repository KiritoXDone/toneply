"""Exercise only the freshly unpacked Linux release on the private test desktop."""
from array import array
from contextlib import contextmanager
import json
import math
import os
from pathlib import Path
import select
import subprocess
import sys
import time

import archive


@contextmanager
def child(*args, **kwargs):
    proc = subprocess.Popen(args, stdin=subprocess.DEVNULL, **kwargs)
    try:
        yield proc
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
        if proc.stdout:
            proc.stdout.close()


def output(*args):
    return subprocess.check_output(args, timeout=5)


def local_copy(source, destination):
    # Only remove the project's ID3v2 tag block. The actual MP3
    # frames are unchanged. The picker track now has a distinct MPRIS title.
    data = source.read_bytes()
    if data.startswith(b"ID3"):
        size = 0
        for byte in data[6:10]:
            archive.require(byte < 128, "Invalid ID3 tag size")
            size = (size << 7) | byte
        data = data[10 + size:]
    archive.require(len(data) > 10000 and data[0] == 0xff and data[1] & 0xe0 == 0xe0, "Missing MP3 frames")
    destination.write_bytes(data)


def levels(block):
    samples = array("h", block)
    peak = max(map(abs, samples))
    rms = math.sqrt(sum(s * s for s in samples) / len(samples))
    return {"peak": peak, "rms": round(rms, 1)}


def measure(audible):
    # A new connection for each check prevents old buffered samples from
    # satisfying a later assertion. Read only this null sink's monitor.
    monitor = "toneply.monitor"
    with child("parec", "--device=" + monitor, "--raw", "--format=s16le",
               "--rate=16000", "--channels=1", "--latency-msec=50", stdout=subprocess.PIPE) as proc:
        deadline = time.monotonic() + 6
        block = bytearray()
        matched = 0
        while time.monotonic() < deadline:
            if not select.select([proc.stdout], [], [], 0.25)[0]:
                continue
            data = os.read(proc.stdout.fileno(), 6400 - len(block))
            if not data:
                break
            block.extend(data)
            if len(block) == 6400:
                level = levels(block)
                block.clear()
                valid = level["peak"] > 128 and level["rms"] > 20 if audible else level["rms"] < 5
                matched = matched + 1 if valid else 0
                if matched >= 2:
                    return level
    raise RuntimeError("No audio on the private monitor" if audible else "Audio continued after pause")


class Desktop:
    def __init__(self, runner, pulse, evidence, captures, layout):
        # Distro GI bindings are available on the Ubuntu smoke host only.
        import gi
        gi.require_version("Atspi", "2.0")
        from gi.repository import Atspi, Gio, GLib

        self.atspi, self.gio, self.glib = Atspi, Gio, GLib
        self.runner, self.pulse, self.evidence = runner, pulse, evidence
        self.captures, self.layout = captures, layout
        self.bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        Atspi.init()
        Atspi.set_timeout(800, 2500)
        self.desktop = Atspi.get_desktop(0)
        self.window = self.wait("visible Toneply window", self.find_window, 14)
        self.focus(self.window)
        print(f"Toneply pid={runner.pid} X11 window={self.window}")

    def wait(self, description, probe, seconds=7):
        deadline = time.monotonic() + seconds
        last = ""
        while time.monotonic() < deadline:
            if self.runner.poll() is not None or self.pulse.poll() is not None:
                raise RuntimeError("Toneply or the isolated audio server stopped while waiting for " + description)
            context = self.glib.MainContext.default()
            while context.pending():
                context.iteration(False)
            try:
                result = probe()
                if result:
                    return result
            except self.glib.Error as exc:
                last = str(exc)  # The bus name or an accessible node can change between queries.
            time.sleep(0.09)
        raise RuntimeError(f"Timed out waiting for {description}. {last}")

    def find_window(self, chooser=False):
        # FileChooserNative's X11 title is localized and may be encoded
        # differently from _NET_WM_NAME. Its modal is the only other large
        # toplevel after activating the import button on this private display.
        pattern = ".*" if chooser else "^Toneply$"
        result = subprocess.run(["xdotool", "search", "--onlyvisible", "--all", "--pid", str(self.runner.pid),
                                 "--maxdepth", "1", "--name", pattern], capture_output=True, text=True, timeout=3)
        if result.returncode == 1:
            return None
        result.check_returncode()
        for wid in result.stdout.split():
            if not wid.isdecimal() or (chooser and wid == self.window):
                continue
            try:
                if not self.owned(wid):
                    continue
                lines = output("xdotool", "getwindowgeometry", "--shell", wid).decode().splitlines()
            except subprocess.CalledProcessError:
                continue  # A transient window may have closed during the query.
            geometry = dict(line.split("=", 1) for line in lines if "=" in line)
            minimum = (320, 220) if chooser else (760, 540)
            if int(geometry["WIDTH"]) >= minimum[0] and int(geometry["HEIGHT"]) >= minimum[1]:
                return wid
        return None

    def owned(self, wid):
        return output("xdotool", "getwindowpid", wid).strip() == str(self.runner.pid).encode()

    def focus(self, wid):
        archive.require(self.owned(wid), "Refusing to target another process")
        output("xdotool", "windowfocus", "--sync", wid)

    def key(self, key):
        self.focus(self.window)
        output("xdotool", "key", "--clearmodifiers", key)

    def controls(self):
        def children(node):
            for i in range(node.get_child_count()):
                child = node.get_child_at_index(i)
                if child:
                    yield child

        stack = [app for app in children(self.desktop) if app.get_process_id() == self.runner.pid]
        while stack:
            node = stack.pop()
            yield node
            stack.extend(children(node))

    def action(self, label, name):
        # The application exposes nsh.activate. A native GtkButton exposes
        # click and may still be disabled while the folder loads.
        for node in self.controls():
            if " ".join((node.get_name() or "").split()) != label:
                continue
            if name == "click" and not node.get_state_set().contains(self.atspi.StateType.SENSITIVE):
                continue
            action = node.get_action_iface()
            if action:
                for i in range(action.get_n_actions()):
                    if action.get_action_name(i) == name:
                        return action, i

    def button(self, label):
        return self.wait("button " + label, lambda: self.action(label, "nsh.activate"))

    def press(self, label):
        action, index = self.button(label)
        archive.require(action.do_action(index), "Could not activate " + label)
        print("Activated", label)

    def playback(self, title, state):
        def matches():
            values = self.bus.call_sync(
                f"org.mpris.MediaPlayer2.toneply.instance{self.runner.pid}", "/org/mpris/MediaPlayer2",
                "org.freedesktop.DBus.Properties", "GetAll",
                self.glib.Variant("(s)", ("org.mpris.MediaPlayer2.Player",)), None,
                self.gio.DBusCallFlags.NO_AUTO_START, 1000, None).unpack()[0]
            return values.get("PlaybackStatus") == state and values.get("Metadata", {}).get("xesam:title") == title

        self.wait(f"MPRIS {title} {state}", matches, 11)
        print("MPRIS", title, state)

    def capture(self, name, *, compact=False):
        path = self.evidence / (name + ".png")
        if compact:
            archive.require(self.owned(self.window), "Refusing to resize another process")
            output("xdotool", "windowsize", "--sync", self.window, "760", "540")
        time.sleep(0.25)
        archive.require(self.owned(self.window), "Window owner changed")
        # Never capture the root display or the chooser.
        output("import", "-silent", "-window", hex(int(self.window)), "-strip", "PNG24:" + str(path))
        w, h = map(int, output("identify", "-format", "%w %h", path).split())
        pixels = output("convert", path, "-resize", "64x40!", "-colorspace", "Gray", "-depth", "8", "gray:-")
        archive.require(w >= 760 and h >= 540 and len(pixels) == 2560 and max(pixels) - min(pixels) > 40,
                        f"Empty or undersized {name} window")
        if compact:
            # Allow for GTK's client-side frame around the minimum content size.
            archive.require(w < 900 and h < 620, "The window did not enter the compact layout")
        self.captures[name] = dict(width=w, height=h, gtk_decoration_layout=self.layout)
        print(f"Captured {name} {w}x{h} gtk-decoration-layout={self.layout}")
        return pixels

    def choose_file(self, fixture):
        self.press("打开本机音乐")
        chooser = self.wait("Toneply GTK chooser", lambda: self.find_window(chooser=True))

        # Paste an exact file URI into the chooser's list. Ctrl+L and Return
        # can leave GtkEntryCompletion open without ever selecting a row.
        # Only the private Xvfb receives this clipboard. No host display or
        # selection is inherited by smoke-linux.sh.
        uri = fixture.resolve(strict=True).as_uri().encode()
        selection = fixture.with_suffix(".uri")
        with selection.open("xb") as stream:
            stream.write(uri)
        with child("xclip", "-quiet", "-selection", "clipboard", "-in", str(selection)):
            def available():
                try:
                    return subprocess.check_output(["xclip", "-selection", "clipboard", "-out"],
                                                   stderr=subprocess.DEVNULL, timeout=2) == uri
                except subprocess.CalledProcessError:
                    return False

            self.wait("private clipboard", available)
            archive.require(self.find_window(chooser=True) == chooser, "GTK chooser changed")
            self.focus(chooser)
            archive.require(output("xdotool", "getwindowfocus", "-f").strip() == chooser.encode(),
                            "GTK chooser did not receive keyboard focus")
            output("xdotool", "key", "--clearmodifiers", "ctrl+v")
            action, index = self.wait("enabled GTK import button", lambda: self.action("加入播放", "click"))
            archive.require(self.find_window(chooser=True) == chooser, "Lost GTK chooser")
            print("GTK import enabled after URI selection")
            archive.require(action.do_action(index), "GTK did not accept the selection")
            self.wait("file chooser dismissal", lambda: not self.find_window(chooser=True))
        self.focus(self.window)


def exercise(ui, report, fixture=None):
    def audio(tag, title, state):
        ui.playback(title, state)
        reading = measure(state == "Playing")
        print(tag, reading)
        report["checks"].append(dict(test=tag, title=title, state=state, **reading))

    title = "潮汐来信"
    ui.button("立即播放")
    home = ui.capture("home")
    ui.press("立即播放")
    ui.button("收起播放页 Esc")
    audio("sample", title, "Playing")
    stage = ui.capture("stage")
    archive.require(sum(abs(a - b) for a, b in zip(home, stage)) / len(home) > 12,
                    "The player view did not replace the home view")
    ui.key("space")
    audio("pause", title, "Paused")
    ui.key("space")
    audio("resume", title, "Playing")
    if fixture is None:
        return

    report["picker"] = "failed"
    ui.key("space")
    ui.playback(title, "Paused")
    ui.key("Escape")
    ui.choose_file(fixture)
    audio("local", fixture.stem, "Playing")
    ui.capture("local")
    ui.key("space")
    ui.playback(fixture.stem, "Paused")
    report["picker"] = "passed"


def run_layouts(app, pulse, evidence, report, fixture):
    # Without an XSettings daemon GTK reads settings.ini at startup. Give
    # each launch fresh state so playback and restored bounds cannot leak.
    report["windows"] = {}
    for side, layout in (("right", ":minimize,maximize,close"), ("left", "close,minimize,maximize:")):
        root = app.parent if side == "right" else app.parent / "left"
        gtk = root / "config/gtk-4.0"
        gtk.mkdir(parents=True)
        (gtk / "settings.ini").write_text(f"[Settings]\ngtk-decoration-layout={layout}\n", encoding="utf-8")
        for name in ("home", "data", "state"):
            (root / name).mkdir(exist_ok=True)
        env = dict(os.environ, HOME=str(root / "home"), XDG_CONFIG_HOME=str(root / "config"),
                   XDG_DATA_HOME=str(root / "data"), XDG_STATE_HOME=str(root / "state"))
        with child(app / "Toneply", env=env) as runner:
            ui = Desktop(runner, pulse, evidence, report["windows"], layout)
            if side == "right":
                exercise(ui, report, fixture)
            else:
                ui.button("立即播放")
                ui.capture("home-left", compact=True)
            archive.require(runner.poll() is None, "The packaged runner exited unexpectedly")


def main(work, evidence, package=None):
    archive.require(os.geteuid() != 0 and Path.home() == work / "home"
                    and os.environ["DBUS_SESSION_BUS_ADDRESS"].startswith(f"unix:path={work}/run/bus")
                    and os.environ["XAUTHORITY"].startswith(str(work / "tmp") + "/")
                    and os.environ["PULSE_RUNTIME_PATH"] == str(work / "pulse"),
                    "Run smoke-linux.sh in its isolated test session")
    source = archive.project()
    path = package or archive.ROOT / "dist" / archive.archive_name(source)
    archive.require(not path.parent.is_symlink(), "Refusing a linked archive directory")
    files, checksum = archive.unpack(path, work, source)
    os.environ.pop("TONEPLY_SOURCE_COMMIT", None)
    app = work / "Toneply"
    fixture = None
    if os.environ.get("TONEPLY_TEST_PICKER") == "1":
        fixture = work / "ToneplyLocal.mp3"
        local_copy(app / "nsh/assets/assets/FirstPlay/tide.mp3", fixture)
    report = {"status": "failed", "picker": "pending" if fixture else "not_requested",
              "archive": path.name, "archive_sha256": checksum,
              "runner_sha256": files[archive.RUNNER].hex(), "checks": []}
    os.chdir(work)
    start = time.monotonic()
    try:
        socket = work / "pulse/native"
        with child("pulseaudio", "-n", "--daemonize=no", "--use-pid-file=no", "--disable-shm=yes",
                   "--exit-idle-time=-1", "--log-target=stderr", "--log-level=warn",
                   "-L", "module-null-sink sink_name=toneply rate=48000 channels=2",
                   "-L", f"module-native-protocol-unix socket={socket}") as pulse:
            os.environ.update(PULSE_SERVER="unix:" + str(socket), PULSE_SINK="toneply", PULSE_SOURCE="toneply.monitor")
            for _ in range(60):
                if pulse.poll() is not None:
                    raise RuntimeError("Private PulseAudio failed")
                if socket.is_socket():
                    break
                time.sleep(0.05)
            archive.require(socket.is_socket(), "Private PulseAudio did not start")
            for kind, expected in (("sinks", b"toneply"), ("sources", b"toneply.monitor")):
                names = [row.split()[1] for row in output("pactl", "list", "short", kind).splitlines()]
                archive.require(names == [expected], "Unexpected PulseAudio device")
            output("gst-inspect-1.0", "pulsesink")
            run_layouts(app, pulse, evidence, report, fixture)
            report["status"] = "passed"
    finally:
        report["seconds"] = round(time.monotonic() - start, 2)
        (evidence / "summary.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("PASS packaged Linux window, sample, pause/resume")
    print("PASS local picker playback" if fixture else "SKIP GTK file picker (use --picker to opt in)")


if __name__ == "__main__":
    main(*map(Path, sys.argv[1:]))
