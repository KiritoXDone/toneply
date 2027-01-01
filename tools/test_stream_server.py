"""Synthetic requests and sampler stubs. No socket, real media or GUI is opened."""

import contextlib
import hashlib
import io
import json
import signal
import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import stream_server as server


class MemorySocket:
    def __init__(self, request):
        self.reader = io.BytesIO(request)
        self.response = bytearray()
        self.writes = 0

    def makefile(self, mode, buffering):
        return self.reader

    def sendall(self, data):
        self.response.extend(data)

    def send(self, data):
        self.writes += 1
        self.response.extend(data[:3])
        return min(3, len(data))


class Requests(unittest.TestCase):
    def setUp(self):
        self.data = b"fLaC" + bytes(range(32))
        self.stats = server.Counters(len(self.data))
        self.stats.start("stream-background")
        self.path = "/toneply/" + "f" * 32 + "/fixture.flac"
        self.source = SimpleNamespace(counters=self.stats, size=len(self.data), path=self.path, fd=99)

    def request(self, method="GET", path=None, host=server.HOST, extra=""):
        request = f"{method} {path or self.path} HTTP/1.1\r\nHost: {host}\r\n{extra}\r\n"
        client = MemorySocket(request.encode("ascii"))
        with patch.object(server.os, "pread", side_effect=lambda fd, n, pos: self.data[pos:pos+n]):
            server.Handler(client, ("127.0.0.1", 43210), self.source)
        head, body = bytes(client.response).split(b"\r\n\r\n")
        lines = head.decode("ascii").split("\r\n")
        status = int(lines[0].split()[1])
        headers = dict(line.split(": ", 1) for line in lines[1:])
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(headers["Connection"], "close")
        self.assertNotIn("Location", headers)
        return status, headers, body

    def test_head_get_and_partial_writes(self):
        status, headers, body = self.request("HEAD")
        self.assertEqual((status, body), (200, b""))
        self.assertEqual(headers["Content-Type"], "audio/flac")
        self.assertEqual(headers["Content-Length"], str(len(self.data)))
        self.assertEqual(headers["Accept-Ranges"], "bytes")
        self.assertEqual(self.stats.fields["bytes"], 0)
        self.assertEqual(self.request()[2], self.data)
        status, headers, body = self.request(extra="Range: bytes=2-17\r\n")
        self.assertEqual((status, body), (206, self.data[2:18]))
        self.assertEqual(headers["Content-Range"], "bytes 2-17/36")
        self.assertEqual(headers["Content-Length"], "16")
        self.assertEqual(self.request("HEAD", extra="Range: bytes=2-\r\n")[2], b"")
        self.assertEqual(self.request(extra="Range: bytes=-5\r\n")[2], self.data[-5:])
        self.assertEqual(self.request(extra="Range: bytes=29-9999\r\n")[2], self.data[29:])
        self.assertEqual(self.stats.fields, dict(requests=6, ranges=4, size=36, bytes=64,
                                                 steadyRequests=0, steadyBytes=0))

    def test_abandoned_range_counts_only_written_bytes(self):
        with patch.object(MemorySocket, "send", side_effect=[3, ConnectionResetError()]):
            with self.assertRaises(ConnectionResetError):
                self.request(extra="Range: bytes=4-\r\n")
        self.assertEqual(self.stats.fields["bytes"], 3)

    def test_server_shutdown_interrupts_incomplete_requests_before_join(self):
        with patch.object(server.TCPServer, "__init__", return_value=None) as bind, \
                patch.object(server.TCPServer, "server_close") as close:
            listener = server.Loopback(None, 36, self.path, self.stats)
            bind.assert_called_once_with(("127.0.0.1", 51872), server.Handler)
            waiting, gone = Mock(), Mock()
            gone.shutdown.side_effect = OSError()
            listener.active.update([waiting, gone])
            listener.server_close()
            waiting.shutdown.assert_called_once_with(server.socket.SHUT_RDWR)
            close.assert_called_once()

    def test_rejects_wrong_host_methods_and_path_without_logging(self):
        with contextlib.redirect_stderr(io.StringIO()) as err:
            for path in ["/", "/" + self.path, self.path + "?x", self.path + "#", self.path.upper(),
                         self.path.replace("fixture", "../fixture"), "http://" + server.HOST + self.path]:
                self.assertEqual(self.request(path=path)[0], 404, path)
            self.assertEqual(self.request(host="localhost:51872")[0], 404)
            self.assertEqual(self.request(extra="Host: " + server.HOST + "\r\n")[0], 404)
            for method in ["POST", "PUT", "OPTIONS", "DELETE", "CONNECT"]:
                self.assertEqual(self.request(method)[0], 405)
        self.assertEqual(err.getvalue(), "")
        self.assertEqual(self.stats.fields["requests"], 0)

    def test_bad_ranges_are_empty_416(self):
        for raw in ["", "bytes=-", "bytes=-0", "bytes=-1-2", "bytes=8-3", "bytes=36-",
                    "bytes=1-2,4-7", "bits=1-4", "bytes=0-2\r\nRange: bytes=0-2", "bytes=" + "1"*900 + "-"]:
            status, headers, body = self.request(extra=f"Range: {raw}\r\n")
            self.assertEqual((status, body, headers["Content-Range"]), (416, b"", "bytes */36"))
        self.assertEqual(self.stats.fields["bytes"], 0)

    def test_steady_counts_crossing_a_request_boundary_and_self_usage(self):
        for scenario in ("stream-paused", "stream-background", "stream-foreground", "stream-lyrics",
                         "stream-audio", "stream-tray-window", "stream-tray-window-paused"):
            start = SimpleNamespace(ru_utime=2.125, ru_stime=.1)
            end = SimpleNamespace(ru_utime=2.375, ru_stime=.175, ru_maxrss=65536)
            at = 500 + (129 if scenario.endswith("-paused") else 67)
            with patch.object(server.resource, "getrusage", side_effect=[start, end]) as usage, \
                    patch.object(server.time, "monotonic", side_effect=[500, at-.2, at-.1, at, at+.1]):
                self.stats = self.source.counters = server.Counters(36)
                self.stats.start(scenario)
                self.request(extra="Range: bytes=0-4\r\n")  # two writes of 3 and 2 bytes
                self.request("HEAD")
                result = self.stats.result()
            self.assertTrue(all(call.args == (server.resource.RUSAGE_SELF,) for call in usage.call_args_list))
            self.assertEqual(result, dict(size=36, requests=2, ranges=1, bytes=5, steadyRequests=1,
                                          steadyBytes=2, serverCpuMs=325, serverMaxRss=65536,
                                          lastByteMs=(at-500)*1000, lastRequestMs=(at-500)*1000+100))


class Runner(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=server.ROOT)
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.tag = "stream-background-flac-20261231T085902-817"
        self.measure = self.root / ".nsh/measure"
        self.app = self.root / ".nsh/bench/stream-flac/ToneplyBench.app"
        self.out = self.root / ".nsh/bench/results" / self.tag
        self.app.mkdir(parents=True)
        self.out.mkdir(parents=True)
        self.measure.touch()
        self.fixture = self.app.parent / "fixture.flac"
        self.asset = self.app.parent / "assets.sha256"
        data = b"fLaC" + bytes(700)
        self.fixture.write_bytes(data)
        self.entry = hashlib.sha256(data).hexdigest() + "  assets/FirstPlay/fixture.flac\n"
        self.asset.write_text(self.entry + "0" * 64 + "  assets/FirstPlay/tide.png\n")
        self.args = ["stream-background", "247", self.tag, str(self.app), str(self.out)]
        self.report = self.out / "http.json"
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(patch.object(server, "ROOT", self.root))
        self.listen = stack.enter_context(patch.object(server, "Loopback"))
        self.host = self.listen.return_value.__enter__.return_value
        self.host.failed = False
        self.popen = stack.enter_context(patch.object(server.subprocess, "Popen"))
        self.child = self.popen.return_value
        self.child.poll.side_effect = [None, 0, 0]
        self.child.returncode = 0

    def test_command_csv_and_exact_http_payload(self):
        def send():
            stats = self.listen.call_args.args[-1]
            stats.record(ranged=True)
            stats.record(sent=89)
        self.host.handle_request.side_effect = send
        with contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertEqual(server.run(*self.args), 0)
        self.assertEqual(output.getvalue(), "")
        self.assertEqual(server.ADDRESS, ("127.0.0.1", 51872))
        command = self.popen.call_args.args[0]
        self.assertEqual(command[:-1], [str(self.measure), str(self.app), *self.args[:3]])
        self.assertRegex(command[-1], r"^http://127\.0\.0\.1:51872/toneply/[a-f0-9]{32}/fixture\.flac$")
        self.assertEqual(self.popen.call_args.kwargs, {"cwd": self.root})
        self.assertTrue(command[-1].endswith(self.listen.call_args.args[2]))
        results = json.loads(self.report.read_text())
        self.assertTrue(all(type(n) is int for n in results.values()))
        self.assertGreater(results.pop("serverMaxRss"), 0)
        self.assertGreaterEqual(results.pop("serverCpuMs"), 0)
        self.assertGreaterEqual(results.pop("lastByteMs"), results.pop("lastRequestMs"))
        self.assertEqual(results, dict(requests=1, ranges=1, bytes=89, size=704, steadyRequests=0, steadyBytes=0))
        self.listen.return_value.__exit__.assert_called_once()
        self.child.terminate.assert_not_called()
        self.reject()
        self.assertEqual(self.popen.call_count, 1)

    def test_control_uses_its_own_bundle_and_will_not_accept_the_full_app(self):
        bundle = self.app.parent.with_name("stream-baseline-flac") / self.app.name
        for scenario in ("stream-audio", "stream-tray-window", "stream-tray-window-paused"):
            args = [scenario, *self.args[1:]]
            with self.subTest(scenario=scenario), self.assertRaises(ValueError):
                server.validate(*args)
            args[3] = str(bundle)
            self.assertEqual(server.validate(*args), bundle)
        with self.assertRaises(ValueError):
            server.validate(*self.args[:3], str(bundle), str(self.out))

    def reject(self, *args):
        with self.assertRaises((ValueError, OSError)):
            server.run(*(args or self.args))

    def test_refuses_misrouted_or_unverified_input_before_listen(self):
        for index, value in [(0, "background"), (0, "stream-extra"), (1, "-1"), (1, "1.5"), (1, "0"),
                             (2, ".."), (2, "../tag"), (3, "Toneply.app"), (4, str(self.out.parent))]:
            args = self.args.copy()
            args[index] = value
            self.reject(*args)
        for contents in ["", self.entry * 2, self.entry.replace("fixture", "something"), self.entry[1:]]:
            self.asset.write_text(contents)
            self.reject()
        self.asset.write_text(self.entry)
        self.fixture.write_bytes(b"fLaCnot the original calibration file")
        self.reject()
        self.listen.assert_not_called()
        self.popen.assert_not_called()

    def test_rejects_symlinks_including_dangling_output(self):
        self.report.symlink_to("never-created")
        self.reject()
        self.report.unlink()
        for path in [self.fixture, self.asset, self.measure, self.app, self.app.parent,
                     self.out, self.out.parent, self.root / ".nsh"]:
            other = path.with_name("original")
            path.rename(other)
            path.symlink_to(other)
            self.reject()
            path.unlink()
            other.rename(path)
        self.listen.assert_not_called()
        self.popen.assert_not_called()

    def test_sampler_failure_and_success_without_traffic_are_not_trials(self):
        for status, expected in [(9, 9), (-signal.SIGTERM, 143), (0, None)]:
            self.child.returncode = status
            self.child.poll.side_effect = [status, status]
            if expected is None:
                self.reject()
            else:
                self.assertEqual(server.run(*self.args), expected)
            self.assertFalse(self.report.exists())

    def test_deadline_stops_a_stalled_sampler_without_contaminating_csv(self):
        self.child.poll.side_effect = [None, None]
        with patch.object(server.time, "monotonic", side_effect=[0, 0, 500]), \
                patch.object(server.sys, "platform", "darwin"), \
                contextlib.redirect_stdout(io.StringIO()) as out, contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(server.main(self.args), 2)
        self.assertEqual(out.getvalue(), "")
        self.assertIn("deadline", err.getvalue())
        self.assertNotIn("http://", err.getvalue())
        self.child.terminate.assert_called_once()
        self.child.kill.assert_not_called()
        self.assertFalse(self.report.exists())

    def test_interruption_reaps_only_our_sampler_and_closes_listener(self):
        handlers = {}
        def install(signum, fn):
            old = handlers.get(signum)
            handlers[signum] = fn
            return old
        self.child.poll.side_effect = [None, None, None]
        self.host.handle_request.side_effect = lambda: handlers[signal.SIGTERM](signal.SIGTERM, None)
        self.child.wait.side_effect = [subprocess.TimeoutExpired("measure", 12), -signal.SIGKILL]
        with patch.object(server.signal, "signal", side_effect=install):
            self.assertEqual(server.run(*self.args), 143)
        self.assertTrue(all(fn is None for fn in handlers.values()))
        self.child.terminate.assert_called_once()
        self.child.kill.assert_called_once()
        self.assertEqual([call.kwargs["timeout"] for call in self.child.wait.call_args_list], [12, 3])
        self.listen.return_value.__exit__.assert_called_once()
        self.assertFalse(self.report.exists())


if __name__ == "__main__":
    unittest.main()
