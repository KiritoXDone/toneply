"""Read-only verification for the signed macOS app and its unpacked copy."""
import base64
import hashlib
import json
import plistlib
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ASSETS = {"assets/toneply.svg", "assets/toneply-template.svg", "assets/toneply-ivory.svg",
          "assets/toneply-vermilion.svg", *("assets/FirstPlay/tide." + ext for ext in ("png", "mp3", "lrc"))}
REQUIRED = {
    "Contents/Info.plist", "Contents/_CodeSignature/CodeResources", "Contents/MacOS/Toneply",
    "Contents/Resources/AppIcon.icns", "Contents/Resources/nsh/app.json",
    "Contents/Resources/nsh/capabilities.json", "Contents/Resources/nsh/bundle.nshc",
    "Contents/Resources/nsh/assets/nsh-updater.json",
    *("Contents/Resources/nsh/assets/" + name for name in ASSETS),
}
HOSTS = ["music.163.com", "163cn.tv", "p1.music.126.net", "p2.music.126.net"]
GET_PREFIXES = {
    "u.y.qq.com": ("/cgi-bin/musicu.fcg",),
    "c.y.qq.com": ("/splcloud/fcgi-bin/smartbox_new.fcg",),
    "qpic.y.qq.com": ("/music_cover/",),
    "y.gtimg.cn": ("/music/",),
    "mobiles.kugou.com": ("/api/v3/",),
    "m.kugou.com": ("/plist/index",),
    "imgessl.kugou.com": ("/",),
    "api.github.com": ("/repos/Kindness-Net/toneply-plugins/contents/sources/",
                       "/repos/Kindness-Net/toneply-themes/contents/v1/"),
    "raw.githubusercontent.com": ("/Kindness-Net/toneply-plugins/main/sources/",
                                  "/Kindness-Net/toneply-themes/main/v1/"),
}
HTTP = [
    *json.loads((ROOT / "scripts/source-grants.json").read_text(encoding="utf-8")),
    {"host": "openapi.music.163.com", "methods": ["POST"], "schemes": ["https"],
     "port": 443, "pathPrefixes": ["/openapi/music/basic/"]},
    {"host": "*.music.126.net", "methods": ["GET"], "schemes": ["https"], "port": 443},
    *({"host": host, "methods": ["GET"], "schemes": ["https"], "port": 443, "pathPrefixes": [prefix]}
      for host, prefixes in GET_PREFIXES.items() for prefix in prefixes),
]


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def read_json(path):
    def unique(pairs):
        obj = dict(pairs)
        require(len(obj) == len(pairs), f"Duplicate JSON field in {path}")
        return obj

    try:
        return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique)
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise SystemExit(f"Invalid JSON in {path}") from None


def check_extension_metadata(source, metadata):
    # NSH uses the same filename for extension trust and online updates.
    # Only the host's identity and one Ed25519 verification key may ship.
    fields = {"id", "name", "version", "build", "extensions"}
    require(isinstance(source, dict) and source.keys() >= fields and "updater" not in source,
            "Missing extension trust or unexpected updater in nsh.json")
    require(type(source["build"]) is int and source["build"] > 0, "Invalid release build")
    extensions = source["extensions"]
    require(isinstance(extensions, dict) and extensions.keys() == {"api", "roots"}
            and extensions["api"] == "1.0", "Unexpected extension API or settings")
    roots = extensions["roots"]
    require(isinstance(roots, list) and len(roots) == 1 and isinstance(roots[0], str)
            and re.fullmatch(r"[A-Za-z0-9+/]{43}=", roots[0]), "Expected one Base64 extension root")
    key = base64.b64decode(roots[0], validate=True)
    require(len(key) == 32 and any(key) and base64.b64encode(key).decode("ascii") == roots[0],
            "Expected a canonical 32-byte extension root")
    expected = {field: source[field] for field in fields}
    require(json.dumps(metadata, sort_keys=True) == json.dumps(expected, sort_keys=True),
            "Extension trust metadata differs from nsh.json or enables an updater")


def check_host_bytecode(code):
    # NSH 0.12 writes QuickJS-NG v29. Its atoms can be narrow or UTF-16.
    require(code.startswith(b"\x1d") and b"bundle.js" in code[:64], "Expected compiled NSH 0.12 bytecode")
    atoms = code.replace(b"\0", b"")
    require(not re.search(rb"openapi\.music\.163\.com|/openapi/music/basic/", atoms, re.I),
            "Unexpected provider endpoints in host bytecode")
    require(not re.search(rb"webview|webkit|outchain/player|sourceMappingURL|sourcesContent|"
                          rb"nsh/test|\.tsx\b|/Users/|/private/var/folders/|/home/", atoms, re.I),
            "Browser code, debug resource or local build path in application bytecode")


def check_grants(grants, packaged):
    # Check both independently against policy. Comparing just the two files
    # would also allow a new, broader permission copied by the packager.
    origin = "capabilities.json" if packaged else "nsh.json"
    require(isinstance(grants, dict) and "webview" not in grants, f"Unexpected WebView access in {origin}")
    network = grants.get("network")
    require(isinstance(network, dict) and network.keys() == {"hosts", "http"},
            f"Unexpected network grants in {origin}")
    hosts, rules = network["hosts"], network["http"]
    require(isinstance(hosts, list) and all(isinstance(h, str) for h in hosts)
            and sorted(hosts) == sorted(HOSTS), f"Unexpected network hosts in {origin}")
    require(isinstance(rules, list) and len(rules) == len(HTTP), f"Unexpected HTTP grants in {origin}")
    normalized = []
    for rule in rules:
        require(isinstance(rule, dict), f"Invalid HTTP grant in {origin}")
        row = rule.copy()
        # NSH 0.12 serializes the singular spellings as one-element arrays.
        for one, many in (("scheme", "schemes"), ("pathPrefix", "pathPrefixes")):
            if one in row:
                require(many not in row, f"Ambiguous {one} grant in {origin}")
                row[many] = [row.pop(one)]
        normalized.append(json.dumps(row, sort_keys=True))
    require(sorted(normalized) == sorted(json.dumps(row, sort_keys=True) for row in HTTP),
            f"Unexpected HTTP policy in {origin}")

    expected = {
        "application": True, "windows": {"kinds": ["normal", "panel", "overlay"], "overlay": True},
        "audio": True, "mediaSession": True, "picker": True, "clipboard": True,
        "openUrl": {"schemes": ["https"]}, "fs": {"read": ["${dataDir}"], "write": ["${dataDir}"]},
    }
    if packaged:
        # NSH writes defaults for these disabled capabilities.
        expected.update(process={"execute": [], "exit": False, "env": []}, statusBar=False)
    rest = {k: v for k, v in grants.items() if k != "network"}
    require(json.dumps(rest, sort_keys=True) == json.dumps(expected, sort_keys=True),
            f"Unexpected native permissions in {origin}")


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(chunk)
    return h.digest()


def inventory(app):
    require(not app.is_symlink() and app.is_dir(), f"Expected a real app directory at {app}")
    dirs = {d.as_posix() for name in REQUIRED for d in Path(name).parents}
    files = {}
    for path in app.rglob("*"):
        name = path.relative_to(app).as_posix()
        require(not path.is_symlink(), f"Linked release entry: {name}")
        if path.is_dir():
            require(name in dirs, f"Unexpected release directory: {name}")
        else:
            require(name in REQUIRED and path.is_file() and path.stat().st_size > 0,
                    f"Unexpected or empty release file: {name}")
            files[name] = digest(path)
    require(files.keys() == REQUIRED, f"Missing release files: {sorted(REQUIRED - files.keys())}")
    return files


def check_macho(exe):
    def tool(*args):
        return subprocess.check_output(["xcrun", *args, str(exe)], text=True)

    require(tool("lipo", "-archs").strip() == "arm64", "Expected an arm64 application")
    # NSH contains dormant dlopen paths and class names for its generic
    # renderer. Inspect actual Mach-O dependencies and imports, not strings.
    libraries = tool("otool", "-L").splitlines()[1:]
    require(libraries and all(line.strip().startswith(("/System/Library/Frameworks/", "/usr/lib/"))
                              for line in libraries), "Expected only system dependencies")
    commands = "\n".join(tool("otool", "-l").splitlines()[1:])
    require("LC_LOAD_DYLIB" in commands, "Missing Mach-O dependency commands")
    imports = "\n".join(libraries) + "\n" + commands + "\n" + tool("nm", "-u")
    require(not re.search(r"WebKit|WebCore|JavaScriptCore|WebView|Chromium", imports, re.I)
            and not re.search(r"_WK[A-Z]", imports), "Unexpected browser framework or import")
    require(not re.search(r"__DWARF|__debug_|LC_DYLD_ENVIRONMENT", commands),
            "Unexpected debug or loader configuration in the Mach-O image")


def check_app(app, reference=None):
    files = inventory(app)
    if reference is not None:
        require(list(app.parent.iterdir()) == [app], "Unexpected top-level archive entry")
        require(files == inventory(reference), "Unpacked app differs from signed input")
    subprocess.check_call(["/usr/bin/codesign", "--verify", "--deep", "--strict", str(app)])
    contents = app / "Contents"
    check_macho(contents / "MacOS/Toneply")
    image = (contents / "MacOS/Toneply").read_bytes()
    require(bytes(ROOT) not in image and b"/Users/" not in image and b"/private/var/folders/" not in image,
            "Local build paths in the native executable. Run make mac with path remapping.")
    source = read_json(ROOT / "nsh.json")
    nsh = contents / "Resources/nsh"
    info = plistlib.loads((contents / "Info.plist").read_bytes())
    manifest = read_json(nsh / "app.json")
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", source["version"]), "Unexpected release version")
    expected = {"name": "Toneply", "id": "io.github.kiritoxdone.toneply",
                "version": source["version"], "application": {"quitMode": "platform"}}
    require(manifest == expected and all(source[k] == v for k, v in expected.items()),
            "Unexpected application identity, version or window policy")
    for key, value in (("CFBundleName", "Toneply"), ("CFBundleExecutable", "Toneply"),
                       ("CFBundleIdentifier", expected["id"]), ("CFBundlePackageType", "APPL"),
                       ("CFBundleShortVersionString", source["version"]), ("CFBundleVersion", str(source["build"]))):
        require(info.get(key) == value, f"Unexpected {key}")
    check_grants(source["capabilities"], False)
    check_grants(read_json(nsh / "capabilities.json"), True)
    check_extension_metadata(source, read_json(nsh / "assets/nsh-updater.json"))
    check_host_bytecode((nsh / "bundle.nshc").read_bytes())
    for name in ASSETS:
        require(digest(ROOT / name) == files["Contents/Resources/nsh/assets/" + name], f"Stale asset: {name}")
    return source["version"]


if __name__ == "__main__":
    require(len(sys.argv) in (2, 3), "Usage: check-release.py APP [SIGNED_ORIGINAL]")
    print(check_app(*map(Path, sys.argv[1:])))
