"""Validate the release tag and collect the two desktop archives without extracting them."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import stat
import zipfile
import zlib


ROOT = Path(__file__).resolve().parent.parent
PLATFORMS = {
    "macos-arm64": ("Toneply.app/Contents/MacOS/Toneply", "Toneply.app/Contents/Resources/nsh"),
    "windows-x64": ("Toneply/Toneply.exe", "Toneply/nsh"),
}
SUMS = "SHA256SUMS"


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


def check_zip(path, platform, release):
    executable, runtime = PLATFORMS[platform]
    manifest = runtime + "/app.json"
    required = {executable, manifest, runtime + "/bundle.nshc", runtime + "/capabilities.json"}
    roots = {executable.split("/")[0]}
    if platform == "macos-arm64":
        required.add("Toneply.app/Contents/Info.plist")
        roots.add("__MACOSX")  # ditto can include AppleDouble metadata.

    with zipfile.ZipFile(path) as archive:
        directories = {}
        for item in archive.infolist():
            # Check the original name before zipfile strips NULs or changes separators.
            name = item.orig_filename.removesuffix("/")
            parts = name.split("/")
            if parts[0] not in roots or any(
                not re.fullmatch(r"[A-Za-z0-9_.-]+", part) or part.endswith(".")
                or re.fullmatch(r"(?i:aux|con|nul|prn|com[1-9]|lpt[1-9])", part.split(".")[0])
                for part in parts
            ):
                raise ValueError(f"Unsafe member path in {path.name}")
            # .NET omits Unix file modes. Reject links, special files and aliases.
            kind = stat.S_IFMT(item.external_attr >> 16)
            if (kind not in (0, stat.S_IFDIR if item.is_dir() else stat.S_IFREG)
                    or item.external_attr & stat.FILE_ATTRIBUTE_REPARSE_POINT or name.casefold() in directories):
                raise ValueError(f"Linked, special or duplicate member in {path.name}")
            directories[name.casefold()] = item.is_dir()
            if not item.is_dir() and item.file_size:
                required.discard(name)
        for name in directories:
            if any(directories.get(str(parent)) is False for parent in PurePosixPath(name).parents):
                raise ValueError(f"File used as a directory in {path.name}")
        if required:
            raise ValueError(f"Missing or empty application entry in {path.name}")
        if archive.testzip() is not None:
            raise ValueError(f"ZIP checksum failed for {path.name}")
        app = json.loads(archive.read(manifest), object_pairs_hook=unique_fields)
        if (not isinstance(app, dict) or app.get("name") != "Toneply"
                or app.get("id") != "io.github.kiritoxdone.toneply" or app.get("version") != release):
            raise ValueError(f"Application identity or version mismatch in {path.name}")


def checksum(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    line = f"{digest.hexdigest()}  {path.name}".encode("ascii")
    with path.with_suffix(".zip.sha256").open("rb") as stream:
        data = stream.read(len(line) + 6).removeprefix(b"\xef\xbb\xbf")
    data = data[:64].lower() + data[64:]
    if data not in (line, line + b"\n", line + b"\r\n"):
        raise ValueError(f"Invalid checksum or filename for {path.name}")
    return line + b"\n"


def collect(directory, release):
    archives = {f"Toneply-{release}-{platform}.zip": platform for platform in PLATFORMS}
    expected = set(archives) | {name + ".sha256" for name in archives}
    for parent in (*reversed(directory.parents), directory):
        info = parent.lstat()
        if not stat.S_ISDIR(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError("Expected a directory without links")
    names = {entry.name for entry in directory.iterdir()}
    if names - {SUMS} != expected:
        raise ValueError("Expected only the two release ZIPs and their .sha256 files")
    for name in names:
        info = (directory / name).lstat()
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
            raise ValueError(f"Expected a regular unlinked file for {name}")

    lines = []
    for name, platform in sorted(archives.items()):
        path = directory / name
        lines.append(checksum(path))
        check_zip(path, platform, release)
    result = b"".join(lines)
    output = directory / SUMS
    if SUMS in names:
        with output.open("rb") as stream:
            if stream.read(len(result) + 1) != result:
                raise ValueError("Existing SHA256SUMS differs from verified archives")
    else:
        with output.open("xb") as stream:
            stream.write(result)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("version", "collect"):
        command = commands.add_parser(name, allow_abbrev=False)
        command.add_argument("--tag", action="append")
        if name == "collect":
            command.add_argument("directory", type=Path)
    args = parser.parse_args()
    try:
        release = version(args.tag)
        if args.command == "version":
            print(release)
        else:
            collect(args.directory, release)
    except (OSError, ValueError, RuntimeError, zipfile.BadZipFile, zlib.error) as error:
        parser.exit(1, f"release-assets: {error}\n")


if __name__ == "__main__":
    main()
