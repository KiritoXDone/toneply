#!/usr/bin/env python3
"""Check application evidence as well as process counters before reporting a trial."""

import argparse
import json
import math
from pathlib import Path
import statistics

from summarize import MIB, percentile, read_samples, require, require_current_scenario, summarize_samples

SCREENS = {"foreground": "main", "lyrics": "lyrics", "mini": "mini"}
TARGETS = {"foreground": (110, 3), "lyrics": (45, 1.2), "mini": (45, 1.2),
           "background": (35, .8), "minimized": (35, .8), "hidden": (35, .8), "paused": (28, .1)}
PAUSES = ("paused", "long-pause")
STREAMS = {"stream-" + key: key for key in ("background", "paused", "foreground", "lyrics")}
TARGETS.update({key: TARGETS[base] for key, base in STREAMS.items()})
# These minimal controls do not run the app and never inherit product targets.
STREAM_CONTROLS = {"stream-" + key: key for key in ("audio", "tray-window", "tray-window-paused")}
STREAMS.update(STREAM_CONTROLS)


def evaluate_catalog(report, rows, stats):
    require(report["scenario"] == stats["scenario"] == "catalog" and report["muted"]
            and not report["plays"] and not report["failures"] and not report["problem"]
            and not report["diskError"], "unexpected media, network or storage error during browsing")
    events = report["events"]
    require([e["name"] for e in events if e["name"] != "visibility"] ==
            ["home", "chart", "search", "settled", "quit"], "incomplete browsing sequence")
    require(all(a["ms"] <= b["ms"] for a, b in zip(events, events[1:])) and
            abs(events[-1]["ms"] / 1000 - rows[-1].time) < 2, "incorrect catalog event clock")
    by_name = {e["name"]: e for e in events}
    for name, page in (("home", "home"), ("chart", "collection"), ("search", "search")):
        e = by_name[name]
        require(e["page"] == page and e["visible"] and e["rendered"] == ["main"]
                and e["windows"] == ["main"] and e["lifecycle"] != "background",
                "catalog window hidden or wrong page")
        require((e["charts"] > 0 and e["picks"] > 0) if name == "home" else e["tracks"] > 0,
                "missing catalog results")
    closed = by_name["settled"]
    require(closed["ms"] <= (stats["warmup_s"] - 60) * 1000 and
            all(not e["windows"] for e in events[events.index(closed):]),
            "insufficient time with the catalog closed")
    require([s["requested"] for s in report["sizes"]] == [400, 120] and
            all(s["width"] > 0 and s["height"] > 0 for s in report["sizes"]), "covers unavailable")
    visible = [r.footprint for r in rows if r.time * 1000 <= by_name["search"]["ms"]]
    return dict(stats, charts=by_name["home"]["charts"], picks=by_name["home"]["picks"],
                chart_tracks=by_name["chart"]["tracks"], search_tracks=by_name["search"]["tracks"],
                images=report["sizes"], browsing_peak_mib=round(max(visible) / MIB, 4),
                closed_ms=closed["ms"])


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def check_phase_trace(report, end_ms):
    """Older runs omit this bounded diagnostic. The full starts count is always checked separately."""
    if "phaseTrace" not in report:
        return
    trace = report["phaseTrace"]
    require(isinstance(trace, list) and 1 <= len(trace) <= 24, "invalid playback trace length")
    time = engine = generation = 0
    started = set()
    fields = {"ms", "phase", "fromPhase", "native", "at", "generation", "engine", "intended"}
    phases = ("idle", "loading", "waiting", "playing", "paused", "ended")
    for index, point in enumerate(trace):
        require(isinstance(point, dict) and set(point) == fields and point["phase"] in phases
                and point["fromPhase"] in ("none", *phases)
                and (index >= 8 or point["fromPhase"] == (trace[index-1]["phase"] if index else "none"))
                and point["native"] in ("none", "idle", "loading", "playing", "paused", "ended")
                and type(point["intended"]) is bool and finite(point["at"]) and 0 <= point["at"] <= report["duration"]
                and type(point["ms"]) is int and time <= point["ms"] <= end_ms
                and type(point["engine"]) is int and point["engine"] >= engine
                and type(point["generation"]) is int and point["generation"] >= generation,
                "invalid playback trace point")
        time, engine, generation = point["ms"], point["engine"], point["generation"]
        if point["phase"] == "playing":
            require(point["intended"] and generation not in started, "unexpected playback restart")
            started.add(generation)
    require(0 < len(started) <= report["starts"], "inconsistent playback trace")


def milestones(report, names):
    """Keep lifecycle snapshots for state checks, but require unique, ordered checkpoints."""
    events = report["events"]
    checkpoints = [e for e in events if e["name"] != "visibility"]
    require([e["name"] for e in checkpoints] == names, "missing, duplicate or unexpected checkpoints")
    require(all(finite(e["ms"]) and e["ms"] >= 0 and type(e["generation"]) is int
                and e["generation"] >= 0 and finite(e["at"]) and 0 <= e["at"] <= report["duration"]
                for e in events), "invalid time, position or generation")
    playing, settled = checkpoints[:2]
    require(playing["phase"] == "playing" and 0 < playing["at"] and playing["ms"] < settled["ms"]
            and playing["generation"] == settled["generation"], "unconfirmed initial playback")
    return events[events.index(settled):]


def validate_pause(report, stats, result):
    tail = milestones(report, ["playing", "settled", "released", "quit"])
    settled = tail[0]
    require(report["starts"] == 1 and settled["ms"] <= (stats["warmup_s"] - 120) * 1000,
            "interrupted playback or insufficient pause warmup")
    require(all(e["phase"] == "paused" and not e["windows"] and not e["rendered"]
                and e["generation"] == settled["generation"] for e in tail),
            "pause, closed window or generation not preserved")
    require(all(abs(e["at"] - settled["at"]) < .1 for e in tail), "position drift while paused")
    release = next(e["ms"] for e in tail if e["name"] == "released")
    require(settled["ms"] + 60000 <= release <= min(69000, (stats["warmup_s"] - 60) * 1000),
            "release missing or outside the warmup window")
    result["release_confirmed_ms"] = release


def validate_switch(report):
    metrics = report["metrics"]
    require(report["starts"] == 501 and len(metrics) == 501, "missing switches or unexpected restarts")
    require(all(finite(v) and v > 0 for v in metrics), "invalid switch timings")
    tail = milestones(report, ["playing", "settled", "switch-100", "switch-500", "complete", "quit"])
    settled, hundred, last, complete, end = [e for e in tail if e["name"] != "visibility"]
    require(all(not e["windows"] and not e["rendered"] for e in tail), "unexpected window during switching")
    require(all(e["phase"] == "playing" for e in (settled, hundred, last, complete, end)),
            "switch checkpoint not playing")
    require([e["generation"] - settled["generation"] for e in (hundred, last, complete, end)]
            == [100, 500, 500, 500] and all(a["generation"] <= b["generation"] for a, b in zip(tail, tail[1:])),
            "stale generation")
    # Each iteration waits 110 ms after playback starts. Allow 1 ms per
    # iteration for timer rounding. Both measured checkpoints hold for 13 s.
    def elapsed_minimum(timings):
        return sum(max(t + 109, 199) for t in timings)

    require(hundred["ms"] - settled["ms"] >= elapsed_minimum(metrics[1:101]) and
            last["ms"] - hundred["ms"] >= elapsed_minimum(metrics[101:]) + 12900 and
            complete["ms"] - last["ms"] >= 12900, "incomplete switch or comparison window")
    require(all(e["at"] <= 1 for e in (hundred, last)) and
            all(abs((e["ms"] - last["ms"]) / 1000 - (e["at"] - last["at"])) <= 2
                for e in (complete, end)), "stale position after switching")


def validate_soak(report, result):
    cycle_names = [name for i in range(1, 25) for name in (f"show-{i}", f"interval-{i}")]
    tail = milestones(report, ["playing", "settled", *cycle_names, "quit"])
    start, end = tail[0], tail[-1]
    duration = report["duration"]
    require(start["phase"] == "playing" and not start["windows"] and end["ms"] - start["ms"] >= 7200000,
            "short or incomplete continuous playback")
    # A 7,250 s trial of the 270 s fixture must cross precisely 26 ends.
    handoffs = report.get("handoffs")
    require(isinstance(handoffs, list) and len(handoffs) == 26 and report["starts"] == 27
            and end["generation"] - start["generation"] == 26, "missing handoffs or unexpected restarts")
    require(type(report["samples"]) is int and report["samples"] >= 7200 and report["discontinuities"] == 0
            and finite(report["longestGap"]) and 0 < report["longestGap"] <= 2000,
            "insufficient or discontinuous playback progress")

    # Anchor each generation to a real position sample. Account for ordinary
    # track changes separately from gaps while playing the same track.
    anchors = [(start["ms"], start["at"])]
    gaps = []
    for i, handoff in enumerate(handoffs, 1):
        ms, old, new, gap = (handoff[k] for k in ("ms", "from", "to", "gap"))
        require(all(finite(v) for v in (ms, old, new, gap)) and
                type(handoff["generation"]) is int and handoff["generation"] == start["generation"] + i and
                duration - 1 <= old <= duration and 0 < new <= 1 and 0 < gap <= 5000 and
                anchors[-1][0] < ms - gap < ms <= end["ms"], "invalid natural handoff")
        prior_ms, prior_at = anchors[-1]
        require(abs((ms - gap - prior_ms) / 1000 - (old - prior_at)) <= 2, "progress drift before handoff")
        anchors.append((ms, new))
        gaps.append(gap)

    previous = 0
    for event in tail:
        generation = event["generation"] - start["generation"]
        require(previous <= generation < len(anchors), "out-of-order playback generation")
        previous = generation
        ms, at = anchors[generation]
        # A visibility snapshot can land exactly on a natural
        # transition, between the old track's last tick and the new first one.
        loading = (event["name"] == "visibility" and generation > 0
                   and event["phase"] in ("loading", "waiting") and event["at"] == 0
                   and ms - gaps[generation-1] <= event["ms"] <= ms)
        require(loading or (event["phase"] == "playing" and
                abs((event["ms"] - ms) / 1000 - (event["at"] - at)) <= 2),
                "unexpected stop or position drift during continuous playback")
        if event["windows"]:
            # An unrelated reopen between the scheduled visits contaminates
            # both the memory history and the requested window exercise.
            relative = event["ms"] - start["ms"]
            cycle = round(relative / 300000)
            require(1 <= cycle <= 24 and -15500 <= relative - cycle * 300000 <= 5000
                    and event["windows"] == ["lyrics" if cycle % 2 else "main"],
                    "unexpected window during continuous playback")
    played = len(handoffs) * duration + end["at"] - start["at"]
    require(7200 <= played <= (end["ms"] - start["ms"]) / 1000 + 1, "less than two hours of media progress")

    checkpoints = {e["name"]: e for e in tail}
    shown = 0
    for i in range(1, 25):
        show, closed = checkpoints[f"show-{i}"], checkpoints[f"interval-{i}"]
        target = start["ms"] + i * 300000 - 15000
        expected = "lyrics" if i % 2 else "main"
        require(500 <= show["ms"] - target <= 5500 and 14500 <= closed["ms"] - target <= 20000,
                "incorrect soak window cadence")
        require(show["windows"] == [expected] and type(show.get("frame")) is bool and
                all(e["phase"] == "playing" and e["at"] > 0 for e in (show, closed)) and
                not closed["windows"] and not closed["rendered"],
                "missing or incorrect soak window")
        if (show["lifecycle"] in ("active", "inactive") and show["rendered"] == [expected]
                and show["line"] >= 0 and show["frame"]):
            shown += 1
    result.update(played_s=round(played, 3), natural_handoffs=len(handoffs), longest_handoff_ms=max(gaps),
                  shown_intervals=shown, occluded_intervals=24-shown, visibility_pass=shown == 24)


def validate_stream(report, stats, result):
    stream = report.get("stream")
    paused = stats["scenario"] == "stream-paused"
    require(isinstance(stream, dict) and
            set(stream) == {"cloud", "synced", "resolutions", "historyWrites", "posMs", "coverReady"}
            and stream["coverReady"] is True
            and stream["cloud"] is True and stream["synced"] is (not paused)
            and type(stream["resolutions"]) is int and type(stream["historyWrites"]) is int
            and stream["resolutions"] == stream["historyWrites"] == 1, "expected one native stream and one history entry")
    require(type(stream["posMs"]) is int and 0 < stream["posMs"] < 5500
            and report["lyrics"] == 60 and report["discontinuities"] == 0
            and report["samples"] >= (1 if paused else 200)
            and stats["warmup_s"] == (129 if paused else 67) and stats["samples"] == 180,
            "missing native stream progress, cue sheet or sampling window")
    result["stream_progress_ms"] = stream["posMs"]


def validate_http(http, stats, result):
    paused = stats["scenario"].endswith("-paused")
    fields = {"requests", "ranges", "bytes", "size", "steadyRequests", "steadyBytes", "serverCpuMs", "serverMaxRss"}
    timing = {"lastRequestMs", "lastByteMs"}
    require(isinstance(http, dict) and set(http) in (fields, fields | timing)
            and all(type(n) is int and 0 <= n < 2**53 for n in http.values()), "invalid loopback counters")
    if timing <= http.keys():
        warmup = stats["warmup_s"] * 1000
        for name, count in (("lastRequestMs", "steadyRequests"), ("lastByteMs", "steadyBytes")):
            require(http[name] <= warmup + (stats["samples"] + 55) * 1000
                    and (http[name] >= warmup) == bool(http[count]), "inconsistent server clock")
        result.update(last_request_ms=http["lastRequestMs"], last_byte_ms=http["lastByteMs"])
    else:
        require(stats["scenario"] not in STREAM_CONTROLS, "missing control server clock")
    require(0 < http["ranges"] <= http["requests"] and http["size"] > 0 and http["bytes"] > 0 and
            http["serverMaxRss"] > 0 and http["steadyRequests"] <= http["requests"] and
            http["steadyBytes"] <= http["bytes"], "missing range requests or inconsistent loopback counts")
    if paused:
        require(not http["steadyRequests"] and not http["steadyBytes"], "network traffic during idle pause")
    result.update(http_requests=http["requests"], range_requests=http["ranges"],
                  sent_bytes=http["bytes"], transfer_pct=round(100 * http["bytes"] / http["size"], 3),
                  steady_requests=http["steadyRequests"], steady_bytes=http["steadyBytes"],
                  server_cpu_ms=http["serverCpuMs"], server_peak_rss_mib=round(http["serverMaxRss"] / MIB, 3))


def validate_control(report, stats, result, scenario, by_name):
    # A matched pair varies only its source and the loopback capability.
    paused = scenario == "tray-window-paused"
    first = report.get("posMs")
    settled = by_name["settled"]
    require(type(first) is int and 0 < first < 5500 and report["starts"] == 1
            and report["discontinuities"] == 0 and 0 < report["longestGap"] <= 1000
            and type(report["samples"]) is int and report["samples"] >= (2 if paused else 200)
            and first + 1250 <= settled["ms"] <= 7000, "missing or discontinuous control playback")
    if "window" in by_name:
        window = by_name["window"]
        require(first + 950 <= window["ms"] < settled["ms"] and window["phase"] == "playing"
                and 0 < window["at"] <= 3, "control window closed before confirmed playback")
    if not paused:
        end = by_name["quit"]
        require(settled["phase"] == "playing" and 0 < settled["at"] <= 3
                and abs((end["at"] - settled["at"]) - (end["ms"] - settled["ms"]) / 1000) < 2,
                "control playback drift")
    result["first_progress_ms"] = first
    if stats["scenario"] in STREAM_CONTROLS:
        require("stream" not in report and stats["samples"] == 180
                and stats["warmup_s"] == (129 if paused else 67), "invalid streaming control")
        result["stream_progress_ms"] = first


def evaluate(report, rows, stats):
    scenario = stats["scenario"]
    require_current_scenario(scenario)
    if scenario == "catalog":
        return evaluate_catalog(report, rows, stats)
    if scenario == "interaction":
        from interaction_trial import evaluate_interaction
        return evaluate_interaction(report, rows, stats)
    if scenario in ("start-latency", "resume-latency"):
        from latency_trial import evaluate_latency
        return evaluate_latency(report, rows, stats)
    require(report["scenario"] == scenario, "different scenarios in report and counters")
    require(not report["failures"] and report["muted"], "benchmark failure or unexpected volume")
    require(not report.get("problem") and not report.get("diskError"), "player or storage error")
    events = report["events"]
    require(events and events[-1]["name"] == "quit", "missing final application snapshot")
    require(all(a["ms"] <= b["ms"] for a, b in zip(events, events[1:])), "out-of-order snapshots")
    end = events[-1]
    require(abs(end["ms"] / 1000 - rows[-1].time) < 2, "app and process clocks disagree")
    check_phase_trace(report, end["ms"])
    by_name = {e["name"]: e for e in events}
    require("settled" in by_name and "failed" not in by_name, "setup did not complete")
    settled = by_name["settled"]
    result = dict(stats, starts=report["starts"], progress_events=report["samples"],
                  progress_discontinuities=report["discontinuities"])
    if scenario.startswith("stream-"):
        require(scenario in STREAMS, "unknown loopback scenario")
        validate_http(report.get("http"), stats, result)
        if scenario not in STREAM_CONTROLS:
            validate_stream(report, stats, result)
        scenario = STREAMS[scenario]
    else:
        require("stream" not in report and "http" not in report, "stream evidence in local trial")
    baseline = scenario.split("-")[0] in ("host", "audio", "session", "tray")
    if baseline:
        expected = ["window"] if "-window" in scenario else []
        expected += ["settled"]
        if scenario == "tray-window-paused":
            expected += ["idle", "released"]
        require([e["name"] for e in events] == expected + ["quit"], "incomplete baseline phases")
        for e in events:
            windows = ["main"] if e["name"] == "window" else []
            require(e["windows"] == e["rendered"] == windows, "wrong baseline window state")
    if scenario.startswith("host"):
        require(not report["starts"] and not report["samples"] and not report["duration"]
                and all(e["phase"] == "none" for e in events), "incorrect host baseline")
        return result
    require(report["starts"] and report["samples"], "audio did not start")
    if baseline and ("posMs" in report or stats["scenario"] in STREAM_CONTROLS):
        validate_control(report, stats, result, scenario, by_name)
    energy = scenario in ("audio-energy", "background-energy")
    expected_duration = 720 if energy else 270
    require(abs(report["duration"] - expected_duration) < 1, "unexpected fixture duration")
    if energy:
        require(stats["warmup_s"] == 67 and stats["samples"] == 600 and len(rows) == 668
                and abs(rows[-1].time - 667) <= .25 and "process_estimate_mw" in stats,
                "missing single-process energy counter or full ten-minute window")
        require(settled["ms"] <= 7000 and report["discontinuities"] == 0 and report["longestGap"] <= 1000
                and all(not e["windows"] and e["phase"] == "playing"
                        for e in events if e["ms"] >= settled["ms"]),
                "energy trial interrupted or a window was open")
    if scenario == "tray-window-paused":
        window, idle, released = (by_name[key] for key in ("window", "idle", "released"))
        require(report["starts"] == 1 and not report["discontinuities"] and window["phase"] == "playing"
                and 0 < window["at"] <= 3 and settled["phase"] == idle["phase"] == "paused"
                and 0 < settled["at"] <= 3 and abs(idle["at"] - settled["at"]) <= .1,
                "incomplete playback or advancing paused baseline")
        require(released["phase"] == end["phase"] == "none" and 59900 <= idle["ms"] - window["ms"] <= 65000
                and released["ms"] - idle["ms"] <= 1000 and 1000 * stats["warmup_s"] - released["ms"] >= 60000
                and stats["warmup_s"] == 129 and stats["samples"] == 180,
                "missing or mistimed baseline disposal")
        result["release_confirmed_ms"] = released["ms"]
        return result
    if not baseline:
        viewport = report.get("viewport")
        require(isinstance(viewport, dict) and set(viewport) == {"width", "height", "scale", "hz"}
                and all(finite(value) for value in viewport.values())
                and viewport["width"] == 1230 and viewport["height"] == 798
                and 0 < viewport["scale"] <= 8 and 0 <= viewport["hz"] <= 1000,
                "missing or inconsistent main-window geometry")
        require(report["metrics"] and report["metrics"][0] > 0, "missing positive progress timing")
        result["first_progress_ms"] = report["metrics"][0]
        result["longest_progress_gap_ms"] = report["longestGap"]
    if scenario in ("switch", "soak"):
        require(stats["warmup_s"] == 0 and stats["samples"] == len(rows) - 1,
                "switch and soak require the entire measurement window")
    if scenario in PAUSES:
        validate_pause(report, stats, result)
    else:
        require(end["phase"] == "playing", "audio not playing at exit")
    if scenario not in ("switch", "soak") + PAUSES:
        require(report["starts"] == 1 and abs(end["at"] - rows[-1].time) < 3, "stopped or restarted")
    if baseline or scenario in PAUSES + ("background", "switch", "soak", "reopen"):
        require(not end["windows"], "unexpected open window")
    if scenario == "background":
        require(settled["ms"] <= 1000 * (stats["warmup_s"] - 60)
                and all(not event["windows"] and not event["rendered"] and event["phase"] == "playing"
                        for event in events[events.index(settled):]),
                "background playback interrupted or a window reopened")
    if scenario in SCREENS or scenario in ("minimized", "hidden"):
        require(settled["ms"] <= 1000 * (stats["warmup_s"] - 60), "not enough warmup after setup")
        # Lifecycle changes are recorded immediately. A locked screen or an
        # obscured main window must not get credit for cheap frame timing.
        evidence = [settled] + [e for e in events if e["ms"] > settled["ms"]]
        if scenario in SCREENS:
            win = SCREENS[scenario]
            require(all(e["lifecycle"] != "background" and e["rendered"] == [win] for e in evidence),
                    "screen was hidden, obscured or locked")
            if win != "mini":
                require(report["lyrics"] == 60 and end["line"] >= 0, "expected live bilingual cues")
        else:
            require(end["suspended"] and not end["visible"], "hidden content did not suspend")
            if scenario == "minimized":
                require(end["minimized"], "minimize did not take effect")
            else:
                require(stats["hidden_samples"] == stats["samples"], "hide did not take effect")
        result["ending_lifecycle"] = end["lifecycle"]
    if scenario in TARGETS:
        memory, cpu = TARGETS[scenario]
        result["memory_pass"] = stats["footprint_p95_mib"] <= memory
        result["cpu_pass"] = stats["cpu_avg_pct"] <= cpu

    def median(begin, finish):
        values = [r.footprint for r in rows if begin < r.time <= finish]
        require(len(values) >= 3 and rows[-1].time >= finish - .1, "incomplete comparison window")
        return statistics.median(values) / MIB

    def drift(a, b, limit):
        result.update(first_median_mib=round(a, 4), last_median_mib=round(b, 4),
                      change_mib=round(b-a, 4), growth_pass=b-a <= limit)

    def after(event, offset, length):
        when = by_name[event]["ms"] / 1000 + offset
        return median(when, when + length)

    if scenario == "long-pause":
        t = stats["warmup_s"]
        require(stats["samples"] == 1800 and len(rows) == t + 1801 and rows[-1].time >= t + 1799.9,
                "less than 30 min after release")
        # Match summarize(): tick t is the counter baseline, never a sample.
        # A few milliseconds of sampler jitter must not shift either median.
        measured = rows[t+1:]
        drift(statistics.median(r.footprint for r in measured[:180]) / MIB,
              statistics.median(r.footprint for r in measured[-180:]) / MIB, 2)
    elif scenario == "reopen":
        values = report["metrics"][1:]
        require(len(values) == 30 and all(finite(v) and v > 0 for v in values)
                and "complete" in by_name, "missing reopen cycles")
        for i in range(1, 31):
            opened, closed = by_name[f"open-{i}"], by_name[f"close-{i}"]
            after_close = by_name[f"open-{i + 1}" if i < 30 else "complete"]
            require(opened["visible"] and opened["line"] >= 0 and opened["rendered"] == ["main"]
                    and opened["generation"] == settled["generation"]
                    and closed["generation"] == settled["generation"] and not closed["windows"]
                    and opened["ms"] < closed["ms"] <= after_close["ms"] - 7400, "incorrect reopen state")
        p95 = percentile(values, 95)
        result.update(reopen_to_frame_p95_ms=round(p95, 2), reopen_pass=p95 <= 150)
        # Compare three or more samples after the 3.75 s artwork trim, before reopening.
        drift(after("close-1", 4.25, 3.1), after("close-30", 4.25, 3.1), 5)
    elif scenario == "switch":
        validate_switch(report)
        result["switch_to_playing_p95_ms"] = round(percentile(report["metrics"][1:], 95), 2)
        drift(after("switch-100", 4, 8), after("switch-500", 4, 8), 5)
    elif scenario == "soak":
        validate_soak(report, result)
    return result


def check(directory, warmup, samples):
    report = json.loads((directory / "events.json").read_text(encoding="utf8"))
    with (directory / "processes.csv").open(newline="") as source:
        scenario, scale, rows = read_samples(source)
    stats = summarize_samples(scenario, scale, rows, warmup, samples)
    return evaluate(report, rows, stats)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("directory", type=Path)
    cli.add_argument("--warmup", type=int, default=67)
    cli.add_argument("--samples", type=int, default=180)
    args = cli.parse_args()
    try:
        print(json.dumps(check(args.directory, args.warmup, args.samples), indent=2))
    except (KeyError, OSError, ValueError, TypeError, IndexError) as error:
        cli.error(f"invalid trial: {error}")
