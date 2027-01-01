"""Run the NSH release builder with private, stable Rust source path labels."""
import os
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent.parent


def flags(environment, home, root):
    # Cargo uses the unit separator to preserve a single flag containing spaces.
    if "CARGO_ENCODED_RUSTFLAGS" in environment:
        values = environment["CARGO_ENCODED_RUSTFLAGS"].split("\x1f")
    else:
        values = environment.get("RUSTFLAGS", environment.get("CARGO_BUILD_RUSTFLAGS", "")).split()
    values = [arg for arg in values if arg]
    # rustc applies the last matching prefix. Prefer the narrowest root.
    paths = [(home, "home"), (root, "toneply"),
             (Path(environment.get("CARGO_HOME") or home / ".cargo"), "cargo"),
             (Path(environment.get("RUSTUP_HOME") or home / ".rustup"), "rustup")]
    for path, label in paths:
        for prefix in dict.fromkeys((path.absolute(), path.resolve())):
            if prefix.parent != prefix:
                values.append(f"--remap-path-prefix={prefix}=/{label}")
    return "\x1f".join(values)


if __name__ == "__main__":
    os.chdir(ROOT)
    nsh = sys.argv[1]
    env = dict(os.environ)
    env["CARGO_ENCODED_RUSTFLAGS"] = flags(env, Path.home(), ROOT)
    os.execvpe(nsh, [nsh, "package", "--target", "macos", "--arch", "arm64",
                    "--sign", "-", "--out", "dist"], env)
