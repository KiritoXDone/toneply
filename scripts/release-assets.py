"""Check desktop ZIPs and append the release notices without repacking the apps."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import tempfile
import zipfile
import zlib


ROOT = Path(__file__).resolve().parent.parent
PLATFORMS = {
    "macos-arm64": ("Toneply.app/Contents/MacOS/Toneply", "Toneply.app/Contents/Resources/nsh"),
    "windows-x64": ("Toneply/Toneply.exe", "Toneply/nsh"),
}
SUMS = "SHA256SUMS"
GPL_SHA256 = "3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986"
DOCUMENTS = ("LICENSE", "THIRD_PARTY_NOTICES.txt", "SOURCE.txt")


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
    if b"@VERSION@" not in result["SOURCE.txt"]:
        raise ValueError("Missing @VERSION@ in the SOURCE.txt template")
    result["SOURCE.txt"] = result["SOURCE.txt"].replace(b"@VERSION@", release.encode("ascii"))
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
    else:
        files.add(runtime + "/icon.ico")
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


def check_zip(path, platform, release):
    required, allowed = app_members(platform)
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
        app = json.loads(archive.read(manifest), object_pairs_hook=unique_fields)
        if (not isinstance(app, dict) or app.get("name") != "Toneply"
                or app.get("id") != "io.github.kiritoxdone.toneply" or app.get("version") != release):
            raise ValueError(f"Application identity or version mismatch in {path.name}")
        if not seen & notices:
            return False
        if not notices <= seen:
            raise ValueError(f"Incomplete release notices in {path.name}")
        for name, data in documents(release).items():
            if archive.read(prefix + name) != data:
                raise ValueError(f"Incorrect {name} in {path.name}")
        return True


def checksum_line(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return f"{digest.hexdigest()}  {path.name}\n".encode("ascii")


def check_checksum(path):
    line = checksum_line(path).removesuffix(b"\n")
    with path.with_suffix(".zip.sha256").open("rb") as stream:
        data = stream.read(len(line) + 6).removeprefix(b"\xef\xbb\xbf")
    data = data[:64].lower() + data[64:]
    if data not in (line, line + b"\n", line + b"\r\n"):
        raise ValueError(f"Invalid checksum or filename for {path.name}")
    return line + b"\n"


def verify(directory, release, *, raw=False):
    archives = {f"Toneply-{release}-{platform}.zip": platform for platform in PLATFORMS}
    expected = set(archives) | {name + ".sha256" for name in archives}
    check_directory(directory)
    names = {entry.name for entry in directory.iterdir()}
    if names - {SUMS} != expected or (raw and SUMS in names):
        raise ValueError("Expected only the two release ZIPs and their .sha256 files")
    for name in names:
        regular_file(directory / name)

    checksums, documented = {}, set()
    for name, platform in sorted(archives.items()):
        path = directory / name
        checksums[platform] = check_checksum(path)
        documented.add(check_zip(path, platform, release))
    if len(documented) != 1:
        raise ValueError("Expected a matching pair of raw or documented archives")
    if raw and True in documented:
        raise ValueError("Cannot package archives with pre-existing release notices")
    return checksums, True in documented


def collect(directory, release, *, require_notices=False):
    checksums, documented = verify(directory, release)
    if require_notices and not documented:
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


def package(raw, destination, release):
    check_directory(destination.parent)
    if os.path.lexists(destination) or raw.resolve() in destination.resolve().parents:
        raise ValueError("Use a new release directory outside the raw input")
    original, _ = verify(raw, release, raw=True)
    texts = documents(release)
    with tempfile.TemporaryDirectory(prefix=".package-", dir=destination.parent) as tmp:
        staged = Path(tmp) / "assets"
        staged.mkdir()
        for platform, expected in original.items():
            path = staged / f"Toneply-{release}-{platform}.zip"
            shutil.copyfile(raw / path.name, path)
            if checksum_line(path) != expected:
                raise ValueError(f"Input changed while copying {path.name}")
            # Append after the original local records, outside the signed .app.
            with zipfile.ZipFile(path, "a") as archive:
                for name, data in texts.items():
                    entry = zipfile.ZipInfo(notice_prefix(platform) + name, (1980, 1, 1, 0, 0, 0))
                    entry.create_system = 3
                    entry.external_attr = (stat.S_IFREG | 0o644) << 16
                    # Stored text stays byte-identical across zlib versions.
                    archive.writestr(entry, data, compress_type=zipfile.ZIP_STORED)
            path.with_suffix(".zip.sha256").write_bytes(checksum_line(path))
        collect(staged, release, require_notices=True)
        if os.path.lexists(destination):
            raise ValueError("Release directory already exists")
        staged.rename(destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("version", "collect", "package"):
        command = commands.add_parser(name, allow_abbrev=False)
        command.add_argument("--tag", action="append", required=name == "package")
        if name == "collect":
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
            package(args.raw, args.destination, release)
        else:
            collect(args.directory, release)
    except (OSError, ValueError, RuntimeError, zipfile.BadZipFile, zlib.error) as error:
        parser.exit(1, f"release-assets: {error}\n")


if __name__ == "__main__":
    main()
