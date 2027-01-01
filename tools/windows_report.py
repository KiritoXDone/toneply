"""Recompute an extended Toneply Windows run from its sample and event streams."""
import argparse
import json
import math
from pathlib import Path
import re
from statistics import median

# Seconds from the sampler's first observation of each application marker.
# Each row gives the duration of the stage and both edges of the stable band.
BANDS = {
    "main": (20, 5, 19), "mini": (18, 5, 17), "paused": (8, 1, 7),
    "minimized": (32, 3, 27), "suspended": (15, 5, 14),
    "idle": (64, 3, 56), "released": (16, 2, 15), "restored": (15, 5, 14),
}
MIB = 1024 ** 2
TICKS = 10_000_000


def require(condition, message):
    if not condition:
        raise ValueError(message)


def number(value):
    require(type(value) in (int, float) and math.isfinite(value), "invalid numeric sample")
    return value


def metric(stage, origin, samples, recorded):
    _, start, end = BANDS[stage]
    band = [s for s in samples if origin + start <= s["seconds"] <= origin + end]
    require(len(band) >= math.floor(1.4 * (end - start)), f"{stage}: insufficient samples")
    wall = band[-1]["seconds"] - band[0]["seconds"]
    require(wall >= end - start - 1.5, f"{stage}: incomplete interval")
    cpu = (band[-1]["cpuTicks"] - band[0]["cpuTicks"]) / TICKS
    identity = dict(stage=stage, fromSeconds=start, untilSeconds=end,
                    firstIndex=band[0]["index"], lastIndex=band[-1]["index"], samples=len(band))
    require(all(recorded[k] == v for k, v in identity.items()), f"{stage}: wrong measurement band")
    result = {"wallSeconds": wall, "cpuSeconds": cpu, "cpuPctOneCore": cpu * 100 / wall}
    for field, label in (("workingBytes", "workingSet"), ("privateBytes", "privateBytes")):
        values = sorted(s[field] for s in band)
        result[label + "MedianMiB"] = median(values) / MIB
        result[label + "P95MiB"] = values[math.ceil(.95 * len(band)) - 1] / MIB
    # PowerShell stores formatted data. All later aggregation uses the raw values.
    for key, value in result.items():
        digits = {"cpuSeconds": 4, "wallSeconds": 3}.get(key, 2)
        require(abs(number(recorded[key]) - value) <= .5 * 10 ** -digits + 1e-9,
                f"{stage}: inconsistent {key}")
    return result


def check_resume(media):
    res = media["resume"]
    held, issued = number(res["held"]), number(res["issuedMs"])
    require(0 < held < 180 and len(res["ticks"]) >= 4, "missing resume progress")
    first, last, advances, previous_ms = None, held, 0, issued
    for tick in res["ticks"]:
        ms, at, app = map(number, (tick["ms"], tick["nativeTime"], tick["position"]))
        require(previous_ms <= ms <= issued + 8000 and app >= held - .015, "invalid resume tick")
        previous_ms = ms
        if first is None:
            if tick["playing"] is not True or ms - issued < 12 or min(at, app) <= held + .015:
                continue
            require(at - held <= (ms - issued) / 1000 + .1, "implausible first advancing tick")
            first, last = tick, at
        else:
            require(tick["playing"] is True and at >= last - .015, "resume stalled or reversed")
            if at > last:
                advances += 1
                last = at
    require(first and advances >= 3 and previous_ms - first["ms"] >= 950
            and last - first["nativeTime"] >= .8, "resume lacks sustained progress")
    latency = first["ms"] - issued
    require(first["ms"] == res["firstMs"] and abs(number(res["latencyMs"]) - latency) < 1e-6,
            "reported latency does not use first advancing tick")
    return latency


def check_events(media, boundaries):
    require(media["name"] == "complete" and media["extended"] is True, "incomplete extended run")
    rows = media["events"]
    events = {row["name"]: row for row in rows}
    require(len(events) == len(rows) and all(number(a["ms"]) <= number(b["ms"]) for a, b in zip(rows, rows[1:])),
            "repeated or reordered event")
    require(29500 <= media["suspendMs"] - media["minimizeMs"] <= 33500, "invalid suspension time")
    for row in [*rows, media]:
        require(row["muted"] is True and row["online"] is False and row["volume"] == 0
                and row["attachment"] is False and row["windows"] == 1 and row["serial"] == media["serial"]
                and abs(number(row["duration"]) - 180) < .1, "unexpected media or window state")

    initial_offset = boundaries["main"] - events["main"]["ms"] / 1000
    last = 0
    for stage, (seconds, _, _) in BANDS.items():
        start = events[stage]
        require(start["ms"] >= last and abs(boundaries[stage] - start["ms"] / 1000 - initial_offset) <= .9,
                f"{stage}: late or reordered marker")
        playing = stage not in ("paused", "idle", "released")
        main, mini = stage in ("main", "restored"), stage in ("mini", "paused")
        native_pause = None
        for t in [0, *range(5, min(60, seconds), 5), seconds]:
            label = stage if t == 0 else stage + ("-end" if t == seconds else f"-{t}")
            row = events[label]
            elapsed = (row["ms"] - start["ms"]) / 1000
            require(abs(elapsed - t) < 1.2, f"{label}: checkpoint time")
            require((row["main"], row["mini"], row["minimized"], row["playerVisible"], row["lyricsVisible"]) ==
                    (main, mini, not (main or mini), main or mini, main), f"{label}: visibility")
            if stage in ("suspended", "idle", "released"):
                require(row["suspended"] is True, f"{label}: expected suspended main view")
            engine = 2 if stage == "restored" else 0 if stage == "released" or label == "idle-end" else 1
            require(row["engine"] == engine and row["player"] is bool(engine)
                    and row["phase"] == ("playing" if playing else "paused") and row["intended"] is playing,
                    f"{label}: player state")
            if engine:
                require(row["native"] == row["phase"] and abs(number(row["nativeTime"]) - row["position"]) < 1,
                        f"{label}: native player mismatch")
            else:
                require(row["native"] == "none" and row["nativeTime"] is None, f"{label}: player still alive")
            if playing:
                require(abs(row["position"] - start["position"] - elapsed) < 1, f"{label}: progress stalled")
            else:
                require(row["position"] == start["position"], f"{label}: paused position drift")
                if engine:
                    if native_pause is None:
                        native_pause = row["nativeTime"]
                    require(abs(row["nativeTime"] - native_pause) < .015, f"{label}: native position drift")
            if main:
                cue = row["line"] * 4 + row["word"] / 2
                require(row["translated"] and row["line"] >= 0 and 0 <= row["word"] < 8
                        and -.08 <= row["estimated"] - cue <= .58, f"{label}: cue mismatch")
        last = events[stage + "-end"]["ms"]

    held = media["resume"]["held"]
    require(events["mini-resumed"]["engine"] == events["main-return"]["engine"] == 1
            and events["mini-resumed"]["position"] > events["paused"]["position"] + .2, "short pause lost player")
    require(all(events[k]["position"] == held for k in ("idle", "released", "restore-paused")),
            "long pause lost position")
    paused = events["restore-paused"]
    require(not paused["player"] and not paused["intended"] and paused["phase"] == "paused"
            and paused["translated"] and paused["line"] == math.floor(held / 4)
            and paused["word"] == math.floor((held % 4) * 2), "restoring the paused window changed playback")
    require(paused["ms"] <= media["resume"]["issuedMs"] <= media["resume"]["ticks"][-1]["ms"]
            <= events["restored"]["ms"] and media["ms"] >= last, "invalid resume order")
    return check_resume(media)


def analyze(data):
    require(data["schema"] == "toneply.win-native.v1" and data["nsh"] == "0.12.0"
            and data["cpuTicksPerSecond"] == TICKS and data["samplePeriodMs"] == 500, "unsupported capture")
    exe, fixture = data["exe"], data["fixture"]
    require(exe["name"] == "ToneplyWinPerf.exe" and exe["bytes"] > 0 and fixture["seconds"] == 180
            and fixture["format"] == "silent stereo PCM16 44100 Hz", "unexpected executable or fixture")
    for digest in exe["sha256"], fixture["wavSha256"], fixture["lrcSha256"]:
        require(re.fullmatch("[0-9a-fA-F]{64}", digest), "missing capture hash")
    runs = data["rounds"]
    require([r["round"] for r in runs] == [1, 2, 3], "expected three ordered rounds")
    results = {stage: [] for stage in BANDS}
    latencies = []
    for i, run in enumerate(runs):
        samples, origins = run["samples"], run["stageStartSeconds"]
        require(samples and not any(samples == r["samples"] for r in runs[:i]), "missing or duplicated round")
        last, ticks, times = 0, 0, set()
        for index, sample in enumerate(samples):
            t = number(sample["seconds"])
            require(sample["index"] == index and 0 < t - last <= 1.6, "gap in process samples")
            require(type(sample["cpuTicks"]) is int and sample["cpuTicks"] >= ticks and
                    all(type(sample[k]) is int and sample[k] > 0 for k in ("workingBytes", "privateBytes")),
                    "invalid process counter")
            last, ticks = t, sample["cpuTicks"]
            times.add(t)
        require(0 <= number(run["wallSeconds"]) - last <= 1.6 and run["wallSeconds"] <= 240, "missing tail")
        require([row["stage"] for row in run["measurements"]] == list(BANDS)
                and set(origins) == set(BANDS) and all(t in times for t in origins.values()), "invalid bands")
        latencies.append(check_events(run["media"], origins))
        for row in run["measurements"]:
            stage = row["stage"]
            results[stage].append(metric(stage, origins[stage], samples, row))
    return results, latencies


def render(results, latencies):
    def pair(rows, key):
        values = [r[key] for r in rows]
        return f"{median(values):.2f} / {max(values):.2f}"

    print("Windows x64 · one process · per-round median / highest of three")
    print("| Stage | Observed s (min–max) | CPU % of one core | Private P95 MiB | Working set P95 MiB |")
    print("| --- | ---: | ---: | ---: | ---: |")
    for stage, rows in results.items():
        lengths = [r["wallSeconds"] for r in rows]
        print(f"| {stage} | {min(lengths):.2f}–{max(lengths):.2f} | {pair(rows, 'cpuPctOneCore')} | "
              f"{pair(rows, 'privateBytesP95MiB')} | {pair(rows, 'workingSetP95MiB')} |")
    print("Resume to first advancing media position (ms)", " / ".join(f"{v:.1f}" for v in latencies))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("capture", type=Path)
    args = parser.parse_args()
    try:
        render(*analyze(json.loads(args.capture.read_bytes())))
    except (ValueError, KeyError, IndexError, TypeError, OSError, OverflowError) as exc:
        parser.error(f"invalid Windows measurement ({exc})")
