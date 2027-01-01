"""Validate foreground cue timing and application callbacks using raw NSH observations."""

import math
import statistics

from summarize import percentile, require


def bounded(value, upper):
    # The comparisons also exclude NaN and infinities. A bool is not a timestamp.
    return type(value) in (int, float) and 0 <= value <= upper


def intervals(values):
    require(isinstance(values, list) and values and all(bounded(v, 160000) and v > 0 for v in values),
            "invalid callback intervals")
    return math.fsum(values)


def callbacks(report, settled, complete, result):
    calibration = report["calibration"]
    start = settled["ms"] + intervals(calibration)
    require(len(calibration) == 60, "expected 60 calibration intervals")
    period = statistics.median(calibration)
    result["callback_period_ms"] = round(period, 4)
    frames = report["frames"]
    require(isinstance(frames, list) and len(frames) == 24, "incomplete callback spans")
    groups = {"auto": [], "return": []}
    for i, span in enumerate(frames):
        kind = "auto" if i < 12 else "return"
        ms, line = span["ms"], span["line"]
        require(span["kind"] == kind and type(line) is int and 0 <= line < 60,
                "invalid callback span or cue")
        # The return action follows a 280 ms preview. The first callback
        # establishes a baseline, so recorded intervals are a lower bound.
        require(bounded(ms, complete["ms"]) and ms >= start + (275 if kind == "return" else 0) - 1e-6,
                "overlapping or mistimed callback spans")
        if kind == "auto":
            media = settled["at"] + (ms - settled["ms"]) / 1000
            require(line == i + 1 and line * 4.5 - .5 <= media < (line + 1) * 4.5 + .5,
                    "missing or mistimed automatic cue transition")
        elapsed = intervals(span["intervals"])
        require(elapsed >= 700 - 1e-6 and ms + elapsed <= complete["ms"], "short or incomplete callback span")
        groups[kind].extend(span["intervals"])
        start = ms + elapsed
    for kind, values in groups.items():
        result[f"{kind}_callback_p95_ms"] = round(percentile(values, 95), 4)
        result[f"{kind}_callback_max_ms"] = round(max(values), 4)
        slow = sum(v > 1.5 * period for v in values)
        result[f"{kind}_slow_callback_pct"] = round(100 * slow / len(values), 4)
    return start


def confirmation(seek, duration, deadline):
    issued, target = seek["issued"], seek["target"]
    samples = seek["samples"]
    require(isinstance(samples, list) and len(samples) >= 4, "too few native position samples")
    confirmed = None
    previous_ms = issued
    advances = 0
    for sample in samples:
        ms, at = sample["ms"], sample["at"]
        require(bounded(ms, deadline) and ms >= previous_ms and bounded(at, duration),
                "invalid native position or sample clock")
        previous_ms = ms
        elapsed, advance = ms - issued, at - target
        if confirmed is None:
            # A seek echoes its target and may race with progress from the
            # previous location. Use the first plausible *advancing* tick.
            if elapsed >= 12 and .015 < advance <= elapsed / 1000 + .1:
                confirmed = sample
                high, last_advance = at, ms
            continue
        require(at >= high - .15 - 1e-9 and advance <= elapsed / 1000 + .1 + 1e-9,
                "rollback or stale progress after seek confirmation")
        if at > high and ms > last_advance:
            advances += 1
            high, last_advance = at, ms
    require(confirmed is not None, "no advancing seek confirmation")
    require(advances >= 3 and last_advance - confirmed["ms"] >= 900 - 1e-6,
            "insufficient advancing progress after confirmation")
    return confirmed


def cue_distance(seek, at):
    line, word = seek["line"], seek["word"]
    require(type(line) is int and 0 <= line < 60 and type(word) is int and 0 <= word < 8
            and seek["translated"] is True, "missing aligned bilingual cue")
    # The eighth word runs to the next 4.5 s line boundary, not just 500 ms.
    start = line * 4.5 + word * .5
    end = start + (1 if word == 7 else .5)
    return max(0, start - at, at - end) * 1000


def evaluate_interaction(report, rows, stats):
    """Reconstruct all latencies. Callback intervals do not measure display drops or acoustic output."""
    require(report["scenario"] == stats["scenario"] == "interaction" and stats["warmup_s"] == 0
            and stats["samples"] == 160 and len(rows) == 161 and abs(rows[-1].time - 160) <= .25,
            "incorrect interaction sampling window")
    require(report["muted"] is True and report["offline"] is True and type(report["reducedMotion"]) is bool
            and bounded(report["duration"], 271) and 269 < report["duration"] < 271
            and report["lyrics"] == report["translations"] == 60 and type(report["failures"]) is int
            and report["failures"] == 0 and not report.get("failureAt") and report["problem"] == ""
            and report["diskError"] == "", "unexpected media, configuration or interaction failure")
    events = report["events"]
    require([e["name"] for e in events] == ["settled", "complete", "quit"], "incomplete interaction sequence")
    settled, complete, end = events
    require(all(bounded(e["ms"], 162000) and bounded(e["at"], report["duration"]) and e["at"] > 0
                and e["phase"] == "playing" and type(e["generation"]) is int and e["generation"] == 0
                and e["visible"] is True
                and e["lifecycle"] in ("active", "inactive") and e["windows"] == e["rendered"] == ["main"]
                for e in events), "hidden window, wrong generation or interrupted playback")
    require(settled["ms"] < complete["ms"] <= end["ms"] and abs(end["ms"] / 1000 - rows[-1].time) < 2,
            "inconsistent interaction clock")
    result = dict(stats)
    previous = callbacks(report, settled, complete, result)

    seeks = report["seeks"]
    require(isinstance(seeks, list) and len(seeks) == 40, "expected 40 completed seeks")
    ui_times, confirm_times, align_times, errors = [], [], [], []
    for index, seek in enumerate(seeks):
        target = (2 + index * 23 % 51) * 4.5 + (0, 1.5, .04, 2.5)[index % 4]
        require(type(seek["index"]) is int and seek["index"] == index and
                bounded(seek["target"], report["duration"]) and abs(seek["target"] - target) < 1e-6,
                "incorrect seek index or target")
        issued, ui, aligned = seek["issued"], seek["ui"], seek["aligned"]
        # A fourth seek follows a preliminary request by 80 ms. Only the
        # final command and its subsequent samples enter the latency series.
        require(all(bounded(t, complete["ms"]) for t in (issued, ui, aligned))
                and issued >= previous and issued < ui <= aligned,
                "overlapping seeks or invalid frame times")
        if index % 4 == 3:
            first = seek.get("previous")
            first_line = (2 + index * 23 % 51 + 17) % 55
            require(isinstance(first, dict) and bounded(first["issued"], issued)
                    and previous <= first["issued"] and 75 <= issued - first["issued"] <= 150
                    and bounded(first["target"], report["duration"])
                    and abs(first["target"] - first_line * 4.5) < 1e-6
                    and type(first["line"]) is int and first["line"] == first_line,
                    "missing or mistimed preliminary seek")
        else:
            require("previous" not in seek, "unexpected preliminary seek")
        confirmed = confirmation(seek, report["duration"], complete["ms"])
        require(aligned > confirmed["ms"], "missing a frame after seek confirmation")
        ui_times.append(ui - issued)
        confirm_times.append(confirmed["ms"] - issued)
        align_times.append(aligned - confirmed["ms"])
        errors.append(cue_distance(seek, confirmed["at"]))
        previous = max(aligned, seek["samples"][-1]["ms"])

    last = seeks[-1]["samples"][-1]
    require(abs(complete["at"] - last["at"] - (complete["ms"] - last["ms"]) / 1000) <= 1
            and abs(end["at"] - complete["at"] - (end["ms"] - complete["ms"]) / 1000) <= 2,
            "playback stopped or changed after the final seek")
    error = percentile(errors, 95)
    result.update(seek_count=len(seeks), seek_ui_p95_ms=round(percentile(ui_times, 95), 4),
                  seek_confirm_p95_ms=round(percentile(confirm_times, 95), 4),
                  seek_align_p95_ms=round(percentile(align_times, 95), 4),
                  cue_error_p95_ms=round(error, 6), cue_pass=error <= 100 + 1e-8)
    return result
