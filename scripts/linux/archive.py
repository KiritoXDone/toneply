"""Build the NSH Linux runner and inspect the exact files that will be executed."""
import gzip
import hashlib
import io
import os
from pathlib import Path
import re
import runpy
import shlex
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import xml.etree.ElementTree as ET
import zlib

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts"
# The runtime policy, public extension key and JS bytecode are common to
# all desktop targets. Loading the checker does not invoke macOS tools.
policy = runpy.run_path(str(SCRIPTS / "check-release.py"))
require = policy["require"]
APP_ID = "io.github.kiritoxdone.toneply"
RUNNER = "Toneply"
MANIFEST = "nsh/app.json"
BUNDLE = "nsh/bundle.nshc"
GRANTS = "nsh/capabilities.json"
TRUST = "nsh/assets/nsh-updater.json"
ICON = APP_ID + ".png"
DESKTOP = APP_ID + ".desktop"
META = APP_ID + ".metainfo.xml"
FILES = {RUNNER, MANIFEST, BUNDLE, GRANTS, TRUST, ICON, DESKTOP, META,
         *("nsh/assets/" + name for name in policy["ASSETS"])}
DIRS = {str(p) for name in FILES for p in Path(name).parents if p.name}
NOTICES = {"LICENSE", "SOURCE.txt", "THIRD_PARTY_NOTICES.txt"}
MIB = 1024 * 1024


def regular(path, limit):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and 0 < info.st_size <= limit,
            f"Expected a nonempty, unlinked regular file of bounded size: {path.name}")
    return stat.S_IMODE(info.st_mode)


def project():
    regular(ROOT / "nsh.json", MIB)
    source = policy["read_json"](ROOT / "nsh.json")
    version = source.get("version")
    require(isinstance(version, str) and re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", version),
            "Expected a three-part release version")
    expected = {"name": "Toneply", "id": APP_ID, "application": {"quitMode": "platform"},
                "icon": "assets/toneply.svg", "dependencies": {"toneply-native": {"path": "ext/toneply-native"}}}
    require(all(source.get(key) == value for key, value in expected.items()), "Unexpected Linux project settings")
    policy["check_grants"](source["capabilities"], False)
    return source


def archive_name(source):
    return f"Toneply-{source['version']}-linux-x64.tar.gz"


def check_elf(path):
    # readelf only parses data. ldd can invoke the program's interpreter.
    data = path.read_bytes()
    require(len(data) >= 64 and data.startswith(b"\x7fELF\x02\x01\x01")
            and struct.unpack_from("<HHI", data, 16) in ((2, 62, 1), (3, 62, 1))
            and int.from_bytes(data[24:32], "little"), "Expected an ELF64 x86_64 executable")
    require(all(word in data for word in (b"toneply-native", b"StagedAudio", b"ArtworkCache")),
            "The runner is missing the toneply-native extension")
    require(not any(prefix in data for prefix in (bytes(ROOT), b"/home/", b"/Users/",
                                                   b"/private/var/folders/", b"/.toneply-signing/")),
            "Local build or signing path in the Linux runner")
    result = subprocess.run(["readelf", "-W", "-l", "-d", "-S", path], env={**os.environ, "LC_ALL": "C"},
                            capture_output=True, timeout=15, check=True)
    report = result.stdout
    libraries = re.findall(rb"\(NEEDED\).*?\[([^\]]+)\]", report)
    require(not result.stderr and b"Requesting program interpreter: /lib64/ld-linux-x86-64.so.2]" in report
            and b"libgtk-4.so.1" in libraries and b"libc.so.6" in libraries
            and all(re.fullmatch(rb"[A-Za-z0-9_+.-]+", name) for name in libraries),
            "Expected the GNU/Linux GTK 4 runner with system dependencies")
    require(not re.search(rb"webkit|javascriptcore|chromium|webview|\.(?:z?debug_|gnu_debuglink)|"
                          rb"\((?:RPATH|RUNPATH|AUDIT|DEPAUDIT|FILTER|AUXILIARY)\)", report, re.I),
            "Browser, debug information or unsafe loader configuration in Linux runner")


def check_icon(data):
    # NSH 0.12 linux_store::write_icon renders a 256px, 8-bit PNG.
    require(data.startswith(b"\x89PNG\r\n\x1a\n"), "Expected a PNG icon")
    at, pixels, channels = 8, bytearray(), 0
    while at + 12 <= len(data):
        size, kind = struct.unpack_from(">I4s", data, at)
        end = at + 8 + size
        require(end + 4 <= len(data) and zlib.crc32(data[at + 4:end]) == int.from_bytes(data[end:end + 4], "big"),
                "Invalid Linux icon chunk")
        body = data[at + 8:end]
        if at == 8:
            require(kind == b"IHDR" and body in (struct.pack(">IIBBBBB", 256, 256, 8, c, 0, 0, 0) for c in (2, 6)),
                    "Expected a 256x256 RGB or RGBA icon")
            channels = 4 if body[9] == 6 else 3
        elif kind == b"IDAT":
            pixels.extend(body)
        elif kind == b"IEND" and not size and end + 4 == len(data):
            stride = 1 + 256 * channels
            decoder = zlib.decompressobj()
            raw = decoder.decompress(pixels, 256 * stride + 1)
            require(len(raw) == 256 * stride and decoder.eof and not decoder.unused_data
                    and all(f <= 4 for f in raw[::stride]) and any(raw[1:]), "Invalid PNG pixel data")
            return
        else:
            require(kind in (b"sRGB", b"gAMA", b"cHRM", b"pHYs"), "Unexpected Linux icon data")
        at = end + 4
    raise SystemExit("Incomplete PNG icon")


def check_desktop(app, version):
    expected = (f"[Desktop Entry]\nType=Application\nName=Toneply\nExec=Toneply\nIcon={APP_ID}\n"
                f"StartupWMClass={APP_ID}\nTerminal=false\nCategories=Utility;\n")
    require((app / DESKTOP).read_bytes() == expected.encode(), "Incorrect Linux desktop entry")
    data = (app / META).read_bytes()
    require(b"<!" not in data, "Unexpected XML declaration")
    root = ET.fromstring(data)
    release = root.find("releases/release")
    require(root.tag == "component" and root.attrib == {"type": "desktop-application"}
            and [child.tag for child in root] == ["id", "metadata_license", "name", "summary", "description",
                                                  "launchable", "content_rating", "releases"]
            and root.findtext("id") == APP_ID and root.findtext("name") == "Toneply"
            and root.findtext("metadata_license") == "CC0-1.0"
            and root.findtext("launchable") == DESKTOP and root.find("launchable").get("type") == "desktop-id"
            and release is not None and release.get("version") == version, "Incorrect Linux AppStream metadata")
    check_icon((app / ICON).read_bytes())


def inventory(app, source, *, documented=False):
    require(not app.is_symlink() and app.is_dir(), "Expected an unlinked Toneply directory")
    allowed = FILES | NOTICES if documented else FILES
    files = {}
    for path in app.rglob("*"):
        name = path.relative_to(app).as_posix()
        info = path.lstat()
        if stat.S_ISDIR(info.st_mode):
            require(name in DIRS, f"Unexpected release directory: {name}")
            continue
        require(name in allowed, f"Unexpected Linux release entry: {name}")
        mode = regular(path, (128 if name == RUNNER else 8) * MIB)
        require(not mode & 0o7022 and bool(mode & 0o111) == (name == RUNNER), f"Unsafe mode: {name}")
        files[name] = policy["digest"](path)
    require(files.keys() == allowed, f"Missing Linux release files: {sorted(allowed - files.keys())}")
    expected = {key: source[key] for key in ("name", "id", "version", "application")}
    require(policy["read_json"](app / MANIFEST) == expected, "Unexpected identity, version or window policy")
    policy["check_grants"](policy["read_json"](app / GRANTS), True)
    policy["check_extension_metadata"](source, policy["read_json"](app / TRUST))
    policy["check_host_bytecode"]((app / BUNDLE).read_bytes())
    require(not (ROOT / "assets").is_symlink() and not (ROOT / "assets/FirstPlay").is_symlink(),
            "Linked source asset directory")
    for name in policy["ASSETS"]:
        regular(ROOT / name, 8 * MIB)
        require(files["nsh/assets/" + name] == policy["digest"](ROOT / name), f"Stale asset: {name}")
    if documented:
        documents = runpy.run_path(str(SCRIPTS / "release-assets.py"))["documents"](source["version"])
        for name in NOTICES:
            require((app / name).read_bytes() == documents[name], f"Incorrect {name}")
    check_desktop(app, source["version"])
    check_elf(app / RUNNER)
    return files


def mode_for(name):
    return 0o755 if name in DIRS or name in ("", RUNNER) else 0o644


def write_archive(app, output):
    # Do not include tar's local uid, username, absolute paths or NSH's
    # adjacent source map. Only the audited directory goes into the upload.
    with output.open("xb") as file, gzip.GzipFile(filename="", mode="wb", fileobj=file, mtime=0) as compressed, \
            tarfile.open(fileobj=compressed, mode="w|", format=tarfile.USTAR_FORMAT) as archive:
        for name in ["", *sorted(DIRS), *sorted(FILES)]:
            item = tarfile.TarInfo("Toneply/" + name)
            item.mode = mode_for(name)
            if name in FILES:
                with (app / name).open("rb") as content:
                    item.size = os.fstat(content.fileno()).st_size
                    archive.addfile(item, content)
            else:
                item.type = tarfile.DIRTYPE
                archive.addfile(item)
    checksum = policy["digest"](output).hex()
    output.with_suffix(".gz.sha256").write_bytes(f"{checksum}  {output.name}\n".encode())


def unpack(archive, destination, source):
    """Check the sidecar and extract only known regular files into a fresh private directory."""
    require(archive.name == archive_name(source), "Unexpected archive name")
    regular(archive, 160 * MIB)
    sha = archive.with_suffix(".gz.sha256")
    regular(sha, 256)
    data = archive.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    require(sha.read_bytes() == f"{digest}  {archive.name}\n".encode(), "Invalid SHA-256 checksum or filename")
    app = destination / "Toneply"
    app.mkdir(mode=0o700)
    seen = set()
    # Read one physical header at a time. PAX overrides, GNU long names,
    # links and concatenated archives have no place in this short path set.
    with gzip.GzipFile(fileobj=io.BytesIO(data), mode="rb") as stream:
        while True:
            header = stream.read(512)
            if header == bytes(512):
                tail = stream.read(10241)
                require(512 <= len(tail) <= 10240 and len(tail) % 512 == 0 and not any(tail),
                        "Invalid tar padding or additional payload")
                break
            item = tarfile.TarInfo.frombuf(header, "utf-8", "strict")
            name = item.name.removeprefix("Toneply/") if item.name != "Toneply" else ""
            directory = name in DIRS or name == ""
            member = ("Toneply/" + name).rstrip("/") + ("/" if directory else "")
            require(header[:100].rstrip(b"\0") == member.encode() and not any(header[345:500])
                    and name not in seen and (directory or name in FILES | NOTICES)
                    and item.type == (tarfile.DIRTYPE if directory else tarfile.REGTYPE)
                    and not item.linkname and item.mode == mode_for(name)
                    and not (item.uid or item.gid or item.uname or item.gname),
                    "Unsafe or duplicate Linux archive entry")
            seen.add(name)
            target = app / name
            if directory:
                require(item.size == 0, "Nonempty directory entry")
                target.mkdir(exist_ok=True)
                target.chmod(0o755)
                continue
            require(0 < item.size <= (128 if name == RUNNER else 8) * MIB, "Invalid archive file size")
            with target.open("xb") as file:
                remaining = item.size
                while remaining:
                    chunk = stream.read(min(remaining, MIB))
                    require(chunk, "Truncated Linux archive")
                    file.write(chunk)
                    remaining -= len(chunk)
            target.chmod(item.mode)
            require(stream.read(-item.size % 512) == bytes(-item.size % 512), "Invalid file padding")
    documented = bool(seen & NOTICES)
    require(seen == {"", *DIRS, *FILES, *(NOTICES if documented else ())}, "Incomplete Linux archive")
    return inventory(app, source, documented=documented), digest


def build_env():
    env = os.environ.copy()
    roots = {Path.home(): "builder", ROOT: "toneply", Path(env.get("CARGO_HOME") or Path.home() / ".cargo"): "cargo",
             Path(env.get("RUSTUP_HOME") or Path.home() / ".rustup"): "rustup"}
    for key in ("CARGO_TARGET_DIR", "NSH_HOME", "TMPDIR"):
        if env.get(key):
            roots[Path(env[key])] = key.lower()
    paths = {p: label for orig, label in roots.items() for p in (orig.absolute(), orig.resolve()) if p.parent != p}
    flags = env.get("CARGO_ENCODED_RUSTFLAGS")
    rust = flags.split("\x1f") if flags is not None else env.get("RUSTFLAGS", env.get("CARGO_BUILD_RUSTFLAGS", "")).split()
    # cc-rs compiles QuickJS separately. Its __FILE__ literals do not pass through rustc.
    compiler = "CFLAGS_x86_64_unknown_linux_gnu"
    escaped = env.get("CC_SHELL_ESCAPED_FLAGS", "") not in ("", "0", "false", "no")
    cflags = env.get(compiler, "")
    args = shlex.split(cflags) if escaped else cflags.split()
    for path in sorted(paths, key=lambda p: len(p.parts)):
        mapping = f"{path}=/{paths[path]}"
        rust.append("--remap-path-prefix=" + mapping)
        args.append("-ffile-prefix-map=" + mapping)
    env["CARGO_ENCODED_RUSTFLAGS"] = "\x1f".join(filter(None, rust))
    if not escaped and any(re.search(r"[ \t\n\r\f]", arg) for arg in args):
        for key in env:
            if re.fullmatch(r"(?:(?:HOST|TARGET)_)?(?:C|CXX|CPP|AR|RANLIB)FLAGS(?:_.*)?", key):
                env[key] = shlex.join(env[key].split())
        env["CC_SHELL_ESCAPED_FLAGS"] = "1"
        escaped = True
    env[compiler] = shlex.join(args) if escaped else " ".join(args)
    return env


def package():
    source = project()
    cli = os.environ.get("NSH") or "nsh"
    version = subprocess.check_output([cli, "--version"], text=True, timeout=10).split()
    require(version[:2] == ["nsh", "0.12.0"], "Expected NSH 0.12.0")
    lock = ROOT / "nsh.lock"
    regular(lock, MIB)
    before = lock.read_bytes()
    require(policy["read_json"](lock) == {"version": 2, "packages": [
        {"name": "toneply-native", "version": "0.1.0", "module": "toneply-native", "path": "ext/toneply-native"}
    ]}, "Unexpected NSH extension lock")
    dist = ROOT / "dist"
    require(not dist.is_symlink(), "Refusing a linked dist directory")
    dist.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".linux-", dir=dist) as tmp:
        work = Path(tmp)
        subprocess.run([cli, "package", "--target", "linux", "--out", work / "native"],
                       cwd=ROOT, check=True, env=build_env())
        subprocess.run([sys.executable, "-B", SCRIPTS / "desktop/lock.py", "--check"], check=True)
        require(lock.read_bytes() == before, "NSH changed the native extension lock")
        require(not (work / "native").is_symlink(), "Linked NSH output directory")
        app = work / "native/Toneply"
        original = inventory(app, source)
        archive = work / archive_name(source)
        write_archive(app, archive)
        extracted, checksum = unpack(archive, work, source)
        require(extracted == original, "Archive differs from NSH output")
        sha = archive.with_suffix(".gz.sha256")
        for file in (archive, sha):
            target = dist / file.name
            if target.exists() or target.is_symlink():
                regular(target, 160 * MIB)
        archive.replace(dist / archive.name)
        sha.replace(dist / sha.name)
        print(f"PASS {len(original)} Linux files")
        print(f"{checksum}  {archive.name}")


if __name__ == "__main__":
    package()
