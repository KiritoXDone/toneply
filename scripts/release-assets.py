"""Verify desktop packages and prepare an allowlisted set of release assets."""
import argparse
import gzip
import hashlib
import io
import json
import lzma
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import struct
import subprocess
import tarfile
import tempfile
import zipfile
import zlib


ROOT = Path(__file__).resolve().parent.parent
APP_ID = "io.github.kiritoxdone.toneply"
PLATFORMS = {
    "macos-arm64": ("Toneply.app/Contents/MacOS/Toneply", "Toneply.app/Contents/Resources/nsh"),
    "windows-x64": ("Toneply/Toneply.exe", "Toneply/nsh"),
    "linux-x64": ("Toneply/Toneply", "Toneply/nsh"),
}
SETUP = "windows-x64-setup.exe"
LINUX = "linux-x64.tar.gz"
WINDOWS = "windows-x64.zip"
SUMS = "SHA256SUMS"
GPL_SHA256 = "3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986"
DOCUMENTS = ("LICENSE", "THIRD_PARTY_NOTICES.txt", "SOURCE.txt")
SETUP_NOTICES = ("LICENSE", "THIRD_PARTY_NOTICES.md", "LICENSES-CRATES.txt")
# NSH v0.12.0 windows.rs::inno_script for Toneply, with only AppVersion and
# AppVerName normalized. Inno script preprocessing can run commands. Never
# give ISCC an arbitrary script from dist/, even if the filename looks right.
ISS_SHA256 = "bc88cf111f899ccab226b0fdc4dffd187951d1fa339100068c5ee3ba6c61bc79"


def unique_fields(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("Duplicate JSON field")
    return obj


def version(tags):
    manifest = json.loads((ROOT / "nsh.json").read_bytes(), object_pairs_hook=unique_fields)
    value = manifest.get("version") if isinstance(manifest, dict) else None
    if not isinstance(value, str) or not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", value):
        raise ValueError("Expected a three-part numeric version in nsh.json")
    if tags and tags != ["v" + value]:
        raise ValueError("Expected exactly one tag matching v" + value)
    return value


def regular_file(path):
    info = path.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
            or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
        raise ValueError(f"Expected a regular unlinked file for {path.name}")


def check_directory(directory):
    for parent in (*reversed(directory.parents), directory):
        info = parent.lstat()
        if not stat.S_ISDIR(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError("Expected a directory without links")


def source_ref(release):
    """A branch preview and a published tag can share the same app version."""
    commit = os.environ.get("TONEPLY_SOURCE_COMMIT")
    ref_type = os.environ.get("GITHUB_REF_TYPE")
    if ref_type == "branch":
        sha = os.environ.get("GITHUB_SHA", "")
        if commit is not None and commit != sha:
            raise ValueError("Preview source commit differs from GITHUB_SHA")
        commit = sha
    elif ref_type == "tag" and commit is not None:
        raise ValueError("A tagged release cannot override its source commit")
    if commit is None:
        return "v" + release, "refs/tags/v" + release
    if not re.fullmatch(r"[0-9a-fA-F]{40}", commit) or commit == "0" * 40:
        raise ValueError("Expected a full 40-digit source commit")
    return commit.lower(), commit.lower()


def documents(release):
    check_directory(ROOT / "docs")
    result = {}
    for name in DOCUMENTS:
        path = ROOT / name if name == "LICENSE" else ROOT / "docs" / name
        regular_file(path)
        data = path.read_bytes()
        if not data.decode("utf-8").strip() or b"\x00" in data:
            raise ValueError(f"Invalid release text in {name}")
        result[name] = data
    if hashlib.sha256(result["LICENSE"]).hexdigest() != GPL_SHA256:
        raise ValueError("LICENSE does not match the GNU GPL version 3 text")
    ref, archive = source_ref(release)
    for token, value in ((b"@VERSION@", release), (b"@SOURCE_REF@", ref), (b"@ARCHIVE_REF@", archive)):
        if token not in result["SOURCE.txt"]:
            raise ValueError(f"Missing {token.decode()} in the SOURCE.txt template")
        result["SOURCE.txt"] = result["SOURCE.txt"].replace(token, value.encode("ascii"))
    return result


def notice_prefix(platform):
    return "" if platform == "macos-arm64" else "Toneply/"


def app_members(platform):
    """Match the file names accepted by the platform-specific archive scripts."""
    executable, runtime = PLATFORMS[platform]
    required = {executable, runtime + "/app.json", runtime + "/bundle.nshc", runtime + "/capabilities.json"}
    files = {runtime + "/assets/nsh-updater.json"}
    files.update(runtime + "/assets/assets/toneply" + suffix + ".svg"
                 for suffix in ("", "-template", "-ivory", "-vermilion"))
    files.update(runtime + "/assets/assets/FirstPlay/tide." + ext for ext in ("png", "mp3", "lrc"))
    if platform == "macos-arm64":
        required.add("Toneply.app/Contents/Info.plist")
        files.update(("Toneply.app/Contents/_CodeSignature/CodeResources", "Toneply.app/Contents/Resources/AppIcon.icns"))
    elif platform == "windows-x64":
        files.add(runtime + "/icon.ico")
    else:
        files.update(f"Toneply/{APP_ID}.{suffix}" for suffix in ("desktop", "png", "metainfo.xml"))
        required.update(files)
    files.update(required)
    dirs = {str(p) + "/" for name in files for p in PurePosixPath(name).parents if p.name}
    allowed = files | dirs
    if platform == "macos-arm64":
        # ditto can include AppleDouble files for app members and directories.
        allowed |= {"__MACOSX/"} | {"__MACOSX/" + name for name in dirs}
        for name in files | dirs:
            member = PurePosixPath(name)
            allowed.add("__MACOSX/" + str(member.with_name("._" + member.name)))
    return required, allowed


def check_identity(data, path, release):
    app = json.loads(data, object_pairs_hook=unique_fields)
    if (not isinstance(app, dict) or app.get("name") != "Toneply"
            or app.get("id") != APP_ID or app.get("version") != release):
        raise ValueError(f"Application identity or version mismatch in {path.name}")


def check_zip(path, platform, release, *, for_installer=False):
    required, allowed = app_members(platform)
    if for_installer:
        required = {name for name in allowed if not name.endswith("/")}
    prefix = notice_prefix(platform)
    notices = {prefix + name for name in DOCUMENTS}
    seen = set()
    with zipfile.ZipFile(path) as archive:
        for item in archive.infolist():
            # Check the original name before zipfile strips NULs or changes separators.
            name = item.orig_filename
            if name not in allowed and name not in notices:
                raise ValueError(f"Unexpected application entry in {path.name}")
            # .NET omits Unix file modes.
            kind = stat.S_IFMT(item.external_attr >> 16)
            if (kind not in (0, stat.S_IFDIR if item.is_dir() else stat.S_IFREG)
                    or item.external_attr & stat.FILE_ATTRIBUTE_REPARSE_POINT or name in seen):
                raise ValueError(f"Linked, special or duplicate member in {path.name}")
            seen.add(name)
            if item.file_size:
                required.discard(name)
        if required:
            raise ValueError(f"Missing or empty application entry in {path.name}")
        if archive.testzip() is not None:
            raise ValueError(f"ZIP checksum failed for {path.name}")
        manifest = PLATFORMS[platform][1] + "/app.json"
        check_identity(archive.read(manifest), path, release)
        if not seen & notices:
            return False
        if not notices <= seen:
            raise ValueError(f"Incomplete release notices in {path.name}")
        for name, data in documents(release).items():
            if archive.read(prefix + name) != data:
                raise ValueError(f"Incorrect {name} in {path.name}")
        return True


def check_linux(path, release):
    _, allowed = app_members("linux-x64")
    executable, runtime = PLATFORMS["linux-x64"]
    notices = {"Toneply/" + name for name in DOCUMENTS}
    found, seen = {}, set()
    # The Linux builder writes short, fixed USTAR names. Check physical
    # records before tarfile can apply a PAX or GNU override to a name.
    with gzip.open(path, "rb") as stream:
        while True:
            header = stream.read(512)
            if header == bytes(512):
                trailing = stream.read(10241)  # consume and verify the gzip CRC
                if not 512 <= len(trailing) <= 10240 or len(trailing) % 512 or any(trailing):
                    raise ValueError("Unexpected padding or trailing data in Linux archive")
                break
            member = tarfile.TarInfo.frombuf(header, "utf-8", "strict")
            name = member.name + ("/" if member.isdir() else "")
            if (name in seen or name not in allowed | notices or header[:100].rstrip(b"\0") != name.encode()
                    or any(header[345:500])):
                raise ValueError(f"Unexpected or duplicate Linux entry in {path.name}")
            seen.add(name)
            mode = 0o755 if member.isdir() or name == executable else 0o644
            limit = (128 if name == executable else 8) << 20
            if (member.type not in (tarfile.REGTYPE, tarfile.DIRTYPE) or member.linkname or member.mode != mode
                    or (member.size != 0 if member.isdir() else not 0 < member.size <= limit)):
                raise ValueError(f"Invalid Linux entry type, size or mode for {name}")
            if name == executable:
                elf = stream.read(min(member.size, 64))
                if (len(elf) < 64 or not elf.startswith(b"\x7fELF\x02\x01\x01")
                        or struct.unpack_from("<HHI", elf, 16) not in ((2, 62, 1), (3, 62, 1))
                        or not any(elf[24:32])):
                    raise ValueError("Expected an x86-64 Linux executable")
                stream.seek(member.size - len(elf), io.SEEK_CUR)
            elif name == runtime + "/app.json":
                check_identity(stream.read(member.size), path, release)
            elif name in notices:
                found[name.removeprefix("Toneply/")] = stream.read(member.size)
            else:
                stream.seek(member.size, io.SEEK_CUR)
            if stream.read(-member.size % 512) != bytes(-member.size % 512):
                raise ValueError("Invalid Linux archive file padding")
    if not allowed <= seen:
        raise ValueError(f"Missing Linux application entry in {path.name}")
    if found and found != documents(release):
        raise ValueError("Incomplete or incorrect Linux release notices")
    return bool(found)


def add_linux_notices(path, texts):
    # Rebuild only the tar container. Keep the verified file bytes and modes
    # and omit local user names, paths and timestamps from the release.
    raw = path.with_suffix(".raw")
    path.rename(raw)
    with tarfile.open(raw, "r:gz") as source, path.open("xb") as out, \
            gzip.GzipFile(filename="", mode="wb", fileobj=out, mtime=0) as stream, \
            tarfile.open(fileobj=stream, mode="w:", format=tarfile.USTAR_FORMAT) as target:
        for item in source:
            entry = tarfile.TarInfo(item.name)
            entry.type, entry.mode, entry.size = item.type, item.mode, item.size
            target.addfile(entry, source.extractfile(item) if item.isfile() else None)
        for name, data in texts.items():
            entry = tarfile.TarInfo("Toneply/" + name)
            entry.size = len(data)
            target.addfile(entry, io.BytesIO(data))
    raw.unlink()


def sha256(stream):
    digest = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        digest.update(chunk)
    return digest.digest()


def checksum_line(path):
    with path.open("rb") as stream:
        return f"{sha256(stream).hex()}  {path.name}\n".encode("ascii")


def sidecar(path):
    return path.with_name(path.name + ".sha256")


def check_checksum(path):
    line = checksum_line(path).removesuffix(b"\n")
    with sidecar(path).open("rb") as stream:
        data = stream.read(len(line) + 6).removeprefix(b"\xef\xbb\xbf")
    data = data[:64].lower() + data[64:]
    if data not in (line, line + b"\n", line + b"\r\n"):
        raise ValueError(f"Invalid checksum or filename for {path.name}")
    return line + b"\n"


def decode_setup(data, dictionary, limit, *, program=False):
    if not 4096 <= dictionary <= 64 << 20:
        raise ValueError("Invalid NSH Setup LZMA dictionary")
    filters = [{"id": lzma.FILTER_X86}] if program else []
    filters.append({"id": lzma.FILTER_LZMA2, "dict_size": dictionary})
    decoder = lzma.LZMADecompressor(format=lzma.FORMAT_RAW, filters=filters)
    result = decoder.decompress(data, max_length=limit + 1)
    if not decoder.eof or decoder.unused_data or len(result) > limit:
        raise ValueError("Invalid NSH Setup compressed data")
    return result


def setup_contents(path):
    """Read NSH Setup 0.1.2's single-file installer without executing the EXE.

    See huacnlee/nsh-setup v0.1.2 crates/setup-format/src/{program,chunk,data}.rs.
    The loader can be 32-bit even when its payload is an x64 application.
    """
    with path.open("rb") as stream:
        loader = stream.read(4 << 20)
        pe = int.from_bytes(loader[60:64], "little")
        if (not loader.startswith(b"MZ") or pe < 64 or loader[pe:pe+6] not in
                (b"PE\0\0\x4c\x01", b"PE\0\0\x64\x86") or loader[pe+92:pe+94] != b"\x02\0"):
            raise ValueError("Expected a Windows GUI installer")
        tables = []
        for match in re.finditer(re.escape(b"nshStp\xe6\xd6\xfe\x42\x01\0"), loader):
            table = loader[match.start():match.start()+56]
            if len(table) == 56 and zlib.crc32(table[:-4]) == int.from_bytes(table[-4:], "little"):
                tables.append(struct.unpack_from("<QQIIQQ", table, 12))
        if len(tables) != 1:
            raise ValueError("Missing or ambiguous NSH Setup loader table")
        size, program, program_size, program_crc, data, files = tables[0]
        if (size != path.stat().st_size or not pe < files < program < data < size
                or not 0 < program_size <= 64 << 20 or data - program > 64 << 20
                or size - data > 16 << 20 or not 8 < program - files <= 256 << 20):
            raise ValueError("Invalid NSH Setup offsets or size")
        stream.seek(program)
        stub = decode_setup(stream.read(data - program), 16 << 20, program_size, program=True)
        if len(stub) != program_size or zlib.crc32(stub) != program_crc or not stub.startswith(b"MZ"):
            raise ValueError("Damaged NSH Setup program")
        stream.seek(files)
        if stream.read(4) != b"nsc\x1a":
            raise ValueError("Missing NSH Setup payload")
        # The pinned recipe uses one solid, unencrypted LZMA2 chunk.
        dictionary = int.from_bytes(stream.read(4), "little")
        payload = decode_setup(stream.read(program - files - 8), dictionary, 256 << 20)
        stream.seek(data)
        if stream.read(16) != b"nsh-setup data 1":
            raise ValueError("Unexpected NSH Setup data format")
        for _ in range(2):  # encryption header, compressed script
            length, crc = struct.unpack("<II", stream.read(8))
            if not 0 < length <= size - stream.tell():
                raise ValueError("Invalid NSH Setup data length")
            block = stream.read(length)
            if zlib.crc32(block) != crc:
                raise ValueError("Damaged NSH Setup metadata")
        if stream.tell() != size:
            raise ValueError("Invalid NSH Setup script")
        return decode_setup(block, 8 << 20, 32 << 20), payload


def check_installer(path, portable, release, *, compiler_notices=None):
    script, payload = setup_contents(path)
    # The first three postcard strings are the application name, versioned
    # display name and ID. All of our names fit in a single length byte.
    identity = ("Toneply", "Toneply " + release, APP_ID)
    if not script.startswith(b"".join(bytes([len(s)]) + s.encode("ascii") for s in identity)):
        raise ValueError("Windows installer identity or version mismatch")

    def check_file(name, contents):
        dest = ("{app}\\" + name.replace("/", "\\")).encode("ascii")
        if (bytes([len(dest)]) + dest not in script or (contents is not None and
                (hashlib.sha256(contents).digest() not in script or contents not in payload))):
            raise ValueError(f"Missing or stale Windows installer file: {name}")

    for name, contents in documents(release).items():
        check_file(name, contents)
    with zipfile.ZipFile(portable) as archive:
        for item in archive.infolist():
            if not item.is_dir() and item.filename.removeprefix("Toneply/") not in DOCUMENTS:
                if item.file_size > len(payload):
                    raise ValueError(f"Windows installer payload too short for {item.filename}")
                check_file(item.filename.removeprefix("Toneply/"), archive.read(item))
    for name in SETUP_NOTICES:
        check_file("NSH-Setup/" + name, (compiler_notices / name).read_bytes() if compiler_notices else None)


def installer(directory, release, compiler):
    """Compile only the verified portable contents plus the distribution notices."""
    check_directory(directory)
    portable = directory / f"Toneply-{release}-{WINDOWS}"
    recipe = directory / "Toneply.iss"
    for path in (portable, sidecar(portable), recipe):
        regular_file(path)
    expected = check_checksum(portable)
    source = recipe.read_bytes()
    fields = f"AppVersion={release}\nAppVerName=Toneply {release}\n".encode("ascii")
    template = source.replace(fields, b"AppVersion=@VERSION@\nAppVerName=Toneply @VERSION@\n")
    if source.count(fields) != 1 or hashlib.sha256(template).hexdigest() != ISS_SHA256:
        raise ValueError("Unexpected NSH 0.12.0 installer script or version")
    with tempfile.TemporaryDirectory(prefix=".installer-", dir=directory) as tmp:
        work = Path(tmp)
        staged = work / portable.name
        shutil.copyfile(portable, staged)
        if checksum_line(staged) != expected or check_zip(staged, "windows-x64", release, for_installer=True):
            raise ValueError("Expected an unchanged, raw Windows archive")
        with zipfile.ZipFile(staged) as archive:
            archive.extractall(work)  # all names and entry types already allowlisted
        app = work / "Toneply"
        for name, data in documents(release).items():
            (app / name).write_bytes(data)
        notices = app / "NSH-Setup"
        notices.mkdir()
        for name in SETUP_NOTICES:
            path = compiler.parent / name
            regular_file(path)
            if not path.stat().st_size:
                raise ValueError(f"Empty NSH Setup notice: {name}")
            shutil.copyfile(path, notices / name)
        (work / recipe.name).write_bytes(source)
        subprocess.run([compiler, "/Q", f"/O{work}", recipe.name], cwd=work, check=True)
        built = work / "Toneply-setup.exe"
        regular_file(built)
        check_installer(built, staged, release, compiler_notices=notices)
        target = directory / f"Toneply-{release}-{SETUP}"
        built = built.rename(work / target.name)
        sidecar(built).write_bytes(checksum_line(built))
        built.replace(target)
        sidecar(built).replace(sidecar(target))
        check_checksum(target)


def verify(directory, release, *, raw=False, complete=False, linux_preview=False):
    check_directory(directory)
    names = {entry.name for entry in directory.iterdir()}
    if linux_preview:
        if complete or source_ref(release)[0] == "v" + release:
            raise ValueError("A Linux preview requires a branch or explicit source commit")
        suffixes = [LINUX]
    else:
        suffixes = ["macos-arm64.zip", WINDOWS]
        for suffix in (LINUX, SETUP):
            if complete or f"Toneply-{release}-{suffix}" in names:
                suffixes.append(suffix)
    archives = {f"Toneply-{release}-{suffix}": suffix for suffix in suffixes}
    expected = set(archives) | {name + ".sha256" for name in archives}
    if names - {SUMS} != expected or (raw and SUMS in names):
        raise ValueError("Unexpected or missing release package or .sha256 file")
    for name in names:
        regular_file(directory / name)

    checksums, documented = {}, set()
    for name, suffix in sorted(archives.items()):
        path = directory / name
        checksums[suffix] = check_checksum(path)
        if suffix == LINUX:
            documented.add(check_linux(path, release))
        elif suffix != SETUP:
            documented.add(check_zip(path, suffix.removesuffix(".zip"), release,
                                     for_installer=suffix == WINDOWS and SETUP in suffixes))
    if len(documented) != 1:
        raise ValueError("Expected matching pairs of raw or documented archives")
    if raw and True in documented:
        raise ValueError("Cannot package archives with pre-existing release notices")
    if SETUP in checksums:
        check_installer(directory / f"Toneply-{release}-{SETUP}", directory / f"Toneply-{release}-{WINDOWS}", release)
    return checksums, True in documented


def collect(directory, release, *, require_notices=False, complete=False, linux_preview=False):
    checksums, documented = verify(directory, release, complete=complete, linux_preview=linux_preview)
    if (require_notices or linux_preview) and not documented:
        raise ValueError("Missing release notices")
    result = b"".join(checksums.values())
    output = directory / SUMS
    if output.exists():
        with output.open("rb") as stream:
            if stream.read(len(result) + 1) != result:
                raise ValueError("Existing SHA256SUMS differs from verified archives")
    else:
        with output.open("xb") as stream:
            stream.write(result)


def package(raw, destination, release, *, complete=False, linux_preview=False):
    check_directory(destination.parent)
    if os.path.lexists(destination) or raw.resolve() in destination.resolve().parents:
        raise ValueError("Use a new release directory outside the raw input")
    original, _ = verify(raw, release, raw=True, complete=complete, linux_preview=linux_preview)
    texts = documents(release)
    with tempfile.TemporaryDirectory(prefix=".package-", dir=destination.parent) as tmp:
        staged = Path(tmp) / "assets"
        staged.mkdir()
        for suffix, expected in original.items():
            path = staged / f"Toneply-{release}-{suffix}"
            shutil.copyfile(raw / path.name, path)
            if checksum_line(path) != expected:
                raise ValueError(f"Input changed while copying {path.name}")
            if suffix == LINUX:
                add_linux_notices(path, texts)
            elif suffix != SETUP:
                # Append after the original local records, outside the signed .app.
                prefix = notice_prefix(suffix.removesuffix(".zip"))
                with zipfile.ZipFile(path, "a") as archive:
                    for name, data in texts.items():
                        entry = zipfile.ZipInfo(prefix + name, (1980, 1, 1, 0, 0, 0))
                        entry.create_system = 3
                        entry.external_attr = (stat.S_IFREG | 0o644) << 16
                        # Stored text stays byte-identical across zlib versions.
                        archive.writestr(entry, data, compress_type=zipfile.ZIP_STORED)
            sidecar(path).write_bytes(checksum_line(path))
        collect(staged, release, require_notices=True, complete=complete, linux_preview=linux_preview)
        if os.path.lexists(destination):
            raise ValueError("Release directory already exists")
        staged.rename(destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("version", "collect", "package", "installer"):
        command = commands.add_parser(name, allow_abbrev=False)
        command.add_argument("--tag", action="append", required=name == "package")
        if name in ("package", "collect"):
            mode = command.add_mutually_exclusive_group()
            mode.add_argument("--complete", action="store_true", help="require all four desktop packages")
            mode.add_argument("--linux-preview", action="store_true", help="verify just the Linux branch preview")
        if name == "installer":
            command.add_argument("directory", type=Path)
            command.add_argument("--iscc", type=Path, required=True)
        elif name == "collect":
            command.add_argument("directory", type=Path)
        elif name == "package":
            command.add_argument("raw", type=Path)
            command.add_argument("destination", type=Path)
    args = parser.parse_args()
    try:
        release = version(args.tag)
        if args.command == "version":
            print(release)
        elif args.command == "package":
            package(args.raw, args.destination, release, complete=args.complete, linux_preview=args.linux_preview)
        elif args.command == "installer":
            installer(args.directory.absolute(), release, args.iscc.absolute())
        else:
            collect(args.directory, release, complete=args.complete, require_notices=args.complete,
                    linux_preview=args.linux_preview)
    except (OSError, ValueError, RuntimeError, EOFError, tarfile.TarError, zipfile.BadZipFile, zlib.error,
            struct.error, lzma.LZMAError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"release-assets: {error}\n")


if __name__ == "__main__":
    main()
