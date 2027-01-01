"""Check the three locked release trees and regenerate Linux notices with --write.

Run after NSH has generated .nsh/rust or .nsh/rust-describe, using a Cargo
cache populated for all three targets. The Mac/Windows texts include manually
sourced upstream notices. Keep their original IDs and use them as the baseline.
"""
import argparse
from collections import defaultdict
import hashlib
import os
from pathlib import Path
import re
import subprocess
import tarfile

ROOT = Path(__file__).resolve().parents[1]
DOCUMENT = ROOT / "docs/THIRD_PARTY_NOTICES.txt"
LOCK = ROOT / "scripts/desktop/Cargo.lock"
CARGO = Path(os.environ.get("CARGO_HOME", ROOT / ".nsh/cargo")).resolve()
# NSH 0.12.0 release runners, not development hosts. AudioPlayer uses GTK.
# https://nsh.dev/docs/linux/#requirements
TARGETS = {
    "M": ("macos", "aarch64-apple-darwin", "js,crypto,svg"),
    "W": ("windows", "x86_64-pc-windows-gnu", "js,crypto,svg,net,media,webp"),
    "L": ("linux", "x86_64-unknown-linux-gnu", "js,crypto,svg,net,webp"),
}
INDEX = "\nComponent index\n===============\n\n"
NOTICES = "\n\nNotices\n-------\n\n"
NOTICE_FILE = re.compile(r"(?:licen[cs]e|notice|copying|copyright)(?:[-._].+)?", re.I)


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def tree(manifest, platform, triple, features):
    package = f"nsh-app-toneply-native-{platform}-app"
    command = [
        "cargo", "tree", "--offline", "--locked", "--manifest-path", str(manifest),
        "--target", triple, "--package", package, "--no-default-features", "--features", features,
        "--edges", "normal,no-proc-macro", "--prefix", "none", "--format", "{p}|{l}",
    ]
    output = subprocess.check_output(command, cwd=ROOT, env={**os.environ, "CARGO_HOME": str(CARGO)},
                                     encoding="utf-8")
    result = set()
    for line in output.splitlines():
        if line.startswith((package + " ", "toneply-native ")):
            continue
        entry = re.fullmatch(r"(\S+) v(\S+)\|([^|]+)", line.removesuffix(" (*)"))
        require(entry, f"Unexpected dependency or missing license: {line}")
        result.add(entry.groups())
    return result


def baseline(document):
    header, rest = document.split(INDEX, 1)
    rows, blocks = rest.split(NOTICES, 1)
    entries = {}
    platforms = {"M": set(), "W": set()}
    for row in rows.splitlines():
        match = re.fullmatch(r"([M-][W-])[L-]? +(\S+) (\S+) +(.+?)   \[(N\d{3}(?:, N\d{3})*)\]", row)
        require(match, f"Malformed component row: {row}")
        flags, name, version, license, refs = match.groups()
        if flags == "--":
            continue
        component = (name, version, license)
        require(component not in entries, f"Duplicate component: {component}")
        entries[component] = refs.split(", ")
        for flag in flags.replace("-", ""):
            platforms[flag].add(component)
    referenced = {ident for refs in entries.values() for ident in refs}
    parts = re.split(r"^\[(N\d{3})\]\n", blocks, flags=re.M)
    texts = {}
    for ident, section in zip(parts[1::2], parts[2::2]):
        if ident in referenced:
            body = section.strip().split("\n\n", 1)[1]
            require(body not in texts and ident == f"N{len(texts)+1:03d}", "Unexpected baseline notice ID")
            texts[body] = ident
    require(set(texts.values()) == referenced, "Missing baseline notices")
    return header, platforms, entries, texts


def archive_notices(name, version, checksum):
    package = f"{name}-{version}"
    archives = list((CARGO / "registry/cache").glob(f"index.crates.io-*/{package}.crate"))
    require(len(archives) == 1, f"Expected one cached crates.io archive for {package}")
    archive = archives[0]
    require(hashlib.sha256(archive.read_bytes()).hexdigest() == checksum, f"Checksum mismatch: {package}")
    found = []
    with tarfile.open(archive, "r:gz") as source:
        for item in sorted(source, key=lambda member: member.name):
            if not NOTICE_FILE.fullmatch(Path(item.name).name):
                continue
            require(item.isfile() and item.name.startswith(package + "/"), f"Check notice file: {item.name}")
            text = source.extractfile(item).read().decode("utf-8-sig")
            text = "\n".join(line.rstrip() for line in text.splitlines()).strip().expandtabs(8)
            require(len(text) > 10 and "\0" not in text, f"Invalid notice: {item.name}")
            found.append(text)
    return found


def wrapped(names):
    lines = []
    current = ""
    for name in names:
        if current and len(current) + len(name) > 89:
            lines.append(current)
            current = ""
        current += (", " if current else "") + name
    return "\n".join(lines + [current])


def generate(document):
    manifest = next((ROOT / ".nsh" / directory / "Cargo.toml" for directory in ("rust", "rust-describe")
                     if (ROOT / ".nsh" / directory / "Cargo.toml").is_file()), None)
    require(manifest and manifest.with_name("Cargo.lock").read_bytes() == LOCK.read_bytes(),
            "Generate the NSH workspace with the pinned scripts/desktop/Cargo.lock first")
    header, previous, entries, texts = baseline(document)
    targets = {letter: tree(manifest, *config) for letter, config in TARGETS.items()}
    for letter, expected in previous.items():
        require(expected == targets[letter], f"Review {letter} dependencies: {expected ^ targets[letter]}")
    checksums = {(name, version): checksum for name, version, checksum in re.findall(
        r'^name = "([^"]+)"\nversion = "([^"]+)"\nsource = "registry\+https://github\.com/'
        r'rust-lang/crates\.io-index"\nchecksum = "([a-f0-9]{64})"', LOCK.read_text(encoding="utf-8"), re.M)}
    nsh_license, = entries["nsh-base", "0.12.0", "Apache-2.0"]
    distribution = ROOT / ".tools/nsh/LICENSE-APACHE"
    if distribution.is_file():
        body = distribution.read_text(encoding="utf-8").strip().expandtabs(8)
        require(texts.get(body) == nsh_license, "Review the NSH distribution license")
    rows = []
    used = defaultdict(list)
    for component in sorted(set.union(*targets.values()), key=lambda item: (item[0].lower(), item[1])):
        name, version, license = component
        label = f"{name} {version}"
        require((name, version) in checksums, f"Missing locked crate: {label}")
        if component not in entries:
            refs = []
            if name in ("nsh-linux-app", "nsh-platform-linux"):
                require((version, license) == ("0.12.0", "Apache-2.0"), "Review the NSH distribution")
                refs.append(nsh_license)
            for text in archive_notices(name, version, checksums[name, version]):
                ident = texts.setdefault(text, f"N{len(texts)+1:03d}")
                if ident not in refs:
                    refs.append(ident)
            require(refs, f"Collect upstream notices for {label} before regenerating")
            entries[component] = refs
        refs = entries[component]
        for ident in refs:
            used[ident].append(label)
        flags = "".join(letter if component in graph else "-" for letter, graph in targets.items())
        rows.append(f'{flags}  {label:<45}   {license}   [{", ".join(refs)}]')
    header = header.replace("两个桌面入口", "三个桌面入口").replace("the two NSH", "the three NSH")
    header = header.replace("W 表示 Windows x64。", "W 表示 Windows x64，L 表示 Linux x64。")
    header = header.replace("MW   Both targets", "  L  Linux, x86_64-unknown-linux-gnu\nMWL  All three targets")
    require(all(triple in header for _, triple, _ in TARGETS.values()), "Review target legend")
    require(set(used) == set(texts.values()), "Unreferenced or missing notices")
    sections = [f"[{ident}]\n{wrapped(used[ident])}\n\n{text}" for text, ident in texts.items()]
    print({key: len(graph) for key, graph in targets.items()}, len(rows), "components,", len(texts), "notices")
    return header + INDEX + "\n".join(rows) + NOTICES + "\n\n".join(sections) + "\n"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--write", action="store_true", help="update the checked-in document")
    mode.add_argument("--check", action="store_true", help="compare only (default)")
    args = parser.parse_args()
    original = DOCUMENT.read_bytes()
    expected = generate(original.decode("utf-8")).encode("utf-8")
    if expected != original:
        require(args.write, "Notices differ. Review changes and run tools/notices.py --write")
        DOCUMENT.write_bytes(expected)
