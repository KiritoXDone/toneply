#!/usr/bin/env bash
# Start a separate display and bus even when invoked from a graphical session.
set -euo pipefail
picker=0
if [[ ${1-} == --picker ]]; then
    picker=1
    shift
fi
if [[ $(uname -sm) != 'Linux x86_64' || $EUID == 0 || $# -gt 1 || ${1-} == --* ]]; then
    echo 'Run bash scripts/linux/smoke-linux.sh [--picker] [archive.tar.gz] as a regular x86_64 Linux user.' >&2
    exit 2
fi
source_env=()
if [[ -n ${TONEPLY_SOURCE_COMMIT+x} ]]; then
    if [[ ! $TONEPLY_SOURCE_COMMIT =~ ^[0-9a-fA-F]{40}$ || $TONEPLY_SOURCE_COMMIT =~ ^0{40}$ ]]; then
        echo 'Expected a full 40-digit preview source commit.' >&2
        exit 2
    fi
    source_env=("TONEPLY_SOURCE_COMMIT=$TONEPLY_SOURCE_COMMIT")
fi
umask 077
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
out=$root/.nsh/linux-evidence
[[ ! -L $root/.nsh && ! -L $out ]] || { echo 'Linked evidence directory.' >&2; exit 1; }
mkdir -p -- "$out"
# Do not follow old output links or let CI upload a previous run's images.
shopt -s nullglob dotglob
for file in "$out"/*; do
    case "${file##*/}" in
        home.png|home-left.png|stage.png|local.png|smoke.log|summary.json)
            [[ ! -L $file && -f $file ]] || { echo 'Unsafe evidence file.' >&2; exit 1; }
            rm -- "$file" ;;
        *) echo 'Unexpected file in .nsh/linux-evidence.' >&2; exit 1 ;;
    esac
done
work=$(mktemp -d /tmp/toneply-linux.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
trap 'exit 1' HUP INT TERM
mkdir "$work"/{home,tmp,cache,config,data,state,run,pulse,services}
# Limit D-Bus activation to the accessibility service. In particular, GTK
# must open its own chooser, not a document portal on an existing desktop.
cp /usr/share/dbus-1/services/org.a11y.Bus.service "$work/services/"
cat > "$work/session.conf" <<EOF
<busconfig>
  <type>session</type>
  <listen>unix:path=$work/run/bus</listen>
  <auth>EXTERNAL</auth>
  <servicedir>$work/services</servicedir>
  <policy context="default">
    <allow own="*"/><allow send_destination="*"/><allow receive_sender="*"/>
  </policy>
</busconfig>
EOF
echo 'autospawn = no' > "$work/config/client.conf"
echo 'pcm.!default { type null }' > "$work/config/alsa.conf"
# No inherited display, audio/DBus sockets, plugin paths, NSH overrides,
# desktop credentials or CI tokens. Use Ubuntu's Python for its GI bindings.
status=0
timeout --kill-after=4s 75s env -i PATH=/usr/bin:/bin LANG=C.UTF-8 "${source_env[@]}" \
    HOME="$work/home" TMPDIR="$work/tmp" XDG_RUNTIME_DIR="$work/run" \
    XDG_CACHE_HOME="$work/cache" XDG_CONFIG_HOME="$work/config" \
    XDG_STATE_HOME="$work/state" XDG_DATA_HOME="$work/data" \
    DBUS_SYSTEM_BUS_ADDRESS="unix:path=$work/no-system-bus" \
    TONEPLY_TEST_PICKER="$picker" GDK_BACKEND=x11 GSK_RENDERER=cairo GTK_A11Y=atspi GTK_MEDIA=gstreamer \
    GTK_USE_PORTAL=0 GSETTINGS_BACKEND=memory GIO_USE_VFS=local \
    PULSE_RUNTIME_PATH="$work/pulse" PULSE_CLIENTCONFIG="$work/config/client.conf" \
    ALSA_CONFIG_PATH="$work/config/alsa.conf" \
    GST_PLUGIN_FEATURE_RANK='pulsesink:512,alsasink:0,pipewiresink:0,jackaudiosink:0,osssink:0,oss4sink:0' \
    xvfb-run -a -s '-screen 0 1536x1024x24 -dpi 96' \
    dbus-run-session --config-file="$work/session.conf" -- \
    /usr/bin/python3 -B -s -u "$root/scripts/linux/smoke.py" "$work" "$out" "$@" \
    > "$work/session.log" 2>&1 || status=$?
tail -c 16384 "$work/session.log" > "$out/smoke.log"
cat "$out/smoke.log"
exit "$status"
