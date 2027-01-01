#!/usr/bin/env bash
# NSH builds a native runner for the host. Do not relabel cross-builds.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
if [[ $(uname -sm) != 'Linux x86_64' || $# != 0 ]]; then
    echo 'Run bash scripts/linux/package-linux.sh on x86_64 Linux.' >&2
    exit 2
fi
umask 022
pkg-config --print-errors --atleast-version=4.14 gtk4
rustc -vV | grep -Fx 'host: x86_64-unknown-linux-gnu'
python3 -B scripts/desktop/lock.py
exec timeout --kill-after=15s 60m python3 -B scripts/linux/archive.py
