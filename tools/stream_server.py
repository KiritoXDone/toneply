#!/usr/bin/env python3
"""Run the macOS sampler against one verified FLAC on IPv4 loopback."""

import hashlib
import json
import os
import re
import resource
import secrets
import signal
import socket
import stat
import subprocess
import sys
import threading
import time
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from socketserver import ThreadingMixIn, TCPServer

ROOT = Path(__file__).resolve().parents[1]
ADDRESS = ("127.0.0.1", 51872)
HOST = "%s:%d" % ADDRESS
CONTROLS = {"stream-audio": 67, "stream-tray-window": 67, "stream-tray-window-paused": 129}
WARMUP = {"stream-background": 67, "stream-foreground": 67, "stream-lyrics": 67, "stream-paused": 129, **CONTROLS}
CHUNK = 128 * 1024


def directory(scenario):
    return "stream-baseline-flac" if scenario in CONTROLS else "stream-flac"


def validate(scenario, duration, tag, bundle, out):
    if scenario not in WARMUP or not re.fullmatch(r"[1-9][0-9]{0,9}", duration) or int(duration) >= 2**31 - 1:
        raise ValueError("invalid stream scenario or duration")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", tag):
        raise ValueError("invalid trial tag")
    bench = ROOT / ".nsh/bench"
    app = bench / directory(scenario) / "ToneplyBench.app"
    results = bench / "results" / tag
    # Compare lexically before touching any path supplied on the command line.
    if ROOT / bundle != app or ROOT / out != results:
        raise ValueError("expected the isolated stream bundle and trial directory")
    return app


def open_at(stack, parent, name, directory=False):
    flags = os.O_RDONLY | os.O_NOFOLLOW | (os.O_DIRECTORY if directory else os.O_NONBLOCK)
    fd = os.open(name, flags, dir_fd=parent)
    stack.callback(os.close, fd)
    if not directory and not stat.S_ISREG(os.fstat(fd).st_mode):
        raise ValueError("expected a regular file")
    return fd


def verified_fixture(stack, variant):
    manifest = open_at(stack, variant, "assets.sha256")
    if os.fstat(manifest).st_size > 65536:
        raise ValueError("oversized asset manifest")
    rows = os.read(manifest, 65536).splitlines()
    entries = [row for row in rows if row.endswith((b" assets/FirstPlay/fixture.flac",
                                                    b"*assets/FirstPlay/fixture.flac"))]
    if len(entries) != 1 or not re.fullmatch(rb"[0-9a-fA-F]{64} [ *]assets/FirstPlay/fixture\.flac", entries[0]):
        raise ValueError("expected one FLAC digest")
    fd = open_at(stack, variant, "fixture.flac")
    size = os.fstat(fd).st_size
    if size <= 4 or os.pread(fd, 4, 0) != b"fLaC":
        raise ValueError("expected FLAC fixture")
    digest = hashlib.sha256()
    while True:
        block = os.read(fd, CHUNK)
        if not block:
            break
        digest.update(block)
    if digest.hexdigest().encode("ascii") != entries[0][:64].lower():
        raise ValueError("FLAC checksum mismatch")
    # All handlers use pread on this same descriptor, independent of file offset.
    return fd, size


def byte_span(value, size):
    """Inclusive bounds for one RFC byte range, or None for a 416 response."""
    match = re.fullmatch(r"bytes=([0-9]{0,20})-([0-9]{0,20})", value, re.ASCII | re.I)
    if not match:
        return None
    start, end = match.groups()
    if not start:
        count = int(end or 0)
        return (max(0, size - count), size - 1) if count else None
    start, end = int(start), min(int(end), size - 1) if end else size - 1
    return (start, end) if start <= end else None


class Counters:
    def __init__(self, size):
        self.lock = threading.Lock()
        self.fields = dict(requests=0, ranges=0, bytes=0, size=size, steadyRequests=0, steadyBytes=0)

    def start(self, scenario):
        self.baseline = resource.getrusage(resource.RUSAGE_SELF)
        self.began = time.monotonic()
        self.steady = self.began + WARMUP[scenario]
        self.last_request = self.last_byte = 0

    def record(self, *, ranged=False, sent=0):
        observed = time.monotonic()
        steady = observed >= self.steady
        ms = int((observed - self.began) * 1000)
        with self.lock:
            if sent:
                self.last_byte = max(self.last_byte, ms)
                self.fields["bytes"] += sent
                if steady:
                    self.fields["steadyBytes"] += sent
            else:
                self.last_request = max(self.last_request, ms)
                self.fields["requests"] += 1
                self.fields["ranges"] += int(ranged)
                if steady:
                    self.fields["steadyRequests"] += 1

    def result(self):
        usage = resource.getrusage(resource.RUSAGE_SELF)
        cpu = usage.ru_utime - self.baseline.ru_utime + usage.ru_stime - self.baseline.ru_stime
        # Darwin reports peak RSS in bytes. RUSAGE_SELF includes request threads only in this process.
        return dict(self.fields, lastRequestMs=self.last_request, lastByteMs=self.last_byte,
                    serverCpuMs=round(1000 * cpu), serverMaxRss=int(usage.ru_maxrss))


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # No access log containing the per-trial URL.

    def send_error(self, code, *args):
        if code == 501:
            code = 405
        self.headers_for(code, 0)

    def headers_for(self, status, length, content_range=None):
        self.close_connection = True
        self.send_response_only(status)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.send_header("Content-Length", str(length))
        if status == 405:
            self.send_header("Allow", "GET, HEAD")
        if status in (200, 206):
            self.send_header("Content-Type", "audio/flac")
            self.send_header("Accept-Ranges", "bytes")
        if content_range:
            self.send_header("Content-Range", content_range)
        self.end_headers()

    def do_GET(self):
        server = self.server
        # Check the original target too. BaseHTTPRequestHandler may normalize leading slashes.
        if (self.headers.get_all("Host") != [HOST] or self.path != server.path
                or self.requestline.split()[1] != server.path):
            self.send_error(404)
            return
        ranges = self.headers.get_all("Range", [])
        server.counters.record(ranged=bool(ranges))
        start, end = 0, server.size - 1
        content_range = None
        if ranges:
            span = byte_span(ranges[0], server.size) if len(ranges) == 1 else None
            if not span:
                self.headers_for(416, 0, f"bytes */{server.size}")
                return
            start, end = span
            content_range = f"bytes {start}-{end}/{server.size}"
        self.headers_for(206 if ranges else 200, end - start + 1, content_range)
        if self.command == "HEAD":
            return
        while start <= end:
            data = memoryview(os.pread(server.fd, min(CHUNK, end - start + 1), start))
            if not data:
                raise OSError("truncated fixture")
            # A client can abandon a range. Account for every successful partial write.
            while data:
                sent = self.connection.send(data)
                if not sent:
                    return
                server.counters.record(sent=sent)
                data = data[sent:]
                start += sent

    do_HEAD = do_GET


class Loopback(ThreadingMixIn, TCPServer):
    # TCPServer binds the numeric address without an HTTPServer reverse lookup.
    allow_reuse_address = True
    timeout = 0.25

    def __init__(self, fd, size, path, counters):
        self.fd, self.size, self.path, self.counters = fd, size, path, counters
        self.active = set()
        self.lock = threading.Lock()
        self.failed = False
        super().__init__(ADDRESS, Handler)

    def get_request(self):
        client, address = super().get_request()
        client.settimeout(5)
        with self.lock:
            self.active.add(client)
        return client, address

    def close_request(self, client):
        with self.lock:
            self.active.discard(client)
        super().close_request(client)

    def handle_error(self, request, address):
        if not isinstance(sys.exc_info()[1], (ConnectionError, socket.timeout)):
            self.failed = True

    def server_close(self):
        # Break blocked reads and writes before ThreadingMixIn joins the handlers.
        with self.lock:
            for client in self.active:
                try:
                    client.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
        super().server_close()


def stop_child(child):
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=12)  # measure gives its own identified app up to eight seconds to quit.
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait(timeout=3)


def run(scenario, duration, tag, bundle, out):
    app = validate(scenario, duration, tag, bundle, out)
    interrupted = 0

    def stop(signum, frame):
        nonlocal interrupted
        interrupted = signum

    with ExitStack() as stack:
        for signum in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            previous = signal.signal(signum, stop)
            stack.callback(signal.signal, signum, previous)
        # Pin directories and reject symlinks at every level, including dangling output links.
        root = open_at(stack, None, ROOT, True)
        nsh = open_at(stack, root, ".nsh", True)
        bench = open_at(stack, nsh, "bench", True)
        variant = open_at(stack, bench, directory(scenario), True)
        open_at(stack, variant, "ToneplyBench.app", True)
        results = open_at(stack, bench, "results", True)
        trial = open_at(stack, results, tag, True)
        if not stat.S_ISREG(os.stat("measure", dir_fd=nsh, follow_symlinks=False).st_mode):
            raise ValueError("expected the local sampler")
        try:
            os.stat("http.json", dir_fd=trial, follow_symlinks=False)
        except FileNotFoundError:
            pass
        else:
            raise ValueError("refusing to reuse a previous stream trial")
        fd, size = verified_fixture(stack, variant)
        path = f"/toneply/{secrets.token_hex(16)}/fixture.flac"
        command = [str(ROOT / ".nsh/measure"), str(app), scenario, duration, tag, "http://" + HOST + path]
        counters = Counters(size)
        with Loopback(fd, size, path, counters) as server:
            if interrupted:
                return 128 + interrupted
            deadline = time.monotonic() + int(duration) + 55
            counters.start(scenario)
            child = subprocess.Popen(command, cwd=ROOT)
            try:
                while child.poll() is None and not interrupted and not server.failed:
                    if time.monotonic() >= deadline:
                        raise TimeoutError("stream sampler deadline exceeded")
                    server.handle_request()
            finally:
                stop_child(child)
        if interrupted:
            return 128 + interrupted
        if child.returncode:
            return child.returncode if child.returncode > 0 else 128 - child.returncode
        metrics = counters.result()
        if server.failed or not metrics["bytes"]:
            raise ValueError("incomplete stream service")
        flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW
        with os.fdopen(os.open("http.json", flags, 0o600, dir_fd=trial), "w") as stream:
            json.dump(metrics, stream, separators=(",", ":"))
            stream.write("\n")
    return 0


def main(argv):
    try:
        if sys.platform != "darwin" or len(argv) != 5:
            raise ValueError("macOS usage: stream_server.py scenario duration tag bundle out")
        return run(*argv)
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        message = "sampler did not exit" if isinstance(error, subprocess.TimeoutExpired) else str(error)
        print("stream server:", message, file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
