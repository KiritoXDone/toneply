"""Reconstruct application progress latency, independent of speaker or device output."""

from summarize import percentile, require


WINDOWS = {"start-latency": 100, "resume-latency": 2070}


def bounded(value, maximum):
    return type(value) in (int, float) and 0 <= value <= maximum


def exact(value, expected):
    return type(value) is int and value == expected


def snapshot(event, name, phase, generation, engine, deadline, *, main=False, released=False):
    require(isinstance(event, dict) and event.get("name") == name and bounded(event.get("ms"), deadline)
            and bounded(event.get("at"), 270), f"invalid {name} snapshot")
    require(exact(event.get("generation"), generation) and exact(event.get("engine"), engine),
            f"wrong {name} track or engine generation")
    views = ["main"] if main else []
    require(event.get("visible") is main and event.get("windows") == event.get("rendered") == views
            and event.get("lifecycle") in (("active", "inactive") if main else ("active", "inactive", "background")),
            f"unexpected {name} window state")
    native = ("none",) if released else (("idle", "loading") if phase == "loading" else (phase,))
    require(event.get("phase") == phase and event.get("intended") is (phase != "paused")
            and event.get("native") in native and event.get("playerPresent") is (not released)
            # The bundled control opens without a user-file lease, even while loading.
            and event.get("attached") is False,
            f"wrong {name} playback or attachment state")
    return event


def advancing(run, done, restoring):
    """Find the first real advancing callback, then independently prove continued playback."""
    ticks = run.get("samples")
    require(isinstance(ticks, list) and len(ticks) >= 4, "missing native progress evidence")
    target, issued = run["target"], run["issued"]
    first, advances = None, 0
    previous_ms = run["opened"]["ms"]
    for index, tick in enumerate(ticks):
        require(isinstance(tick, dict) and bounded(tick.get("ms"), done["ms"])
                and tick["ms"] >= previous_ms and bounded(tick.get("at"), 270)
                and exact(tick.get("engine"), done["engine"]), "invalid progress clock or engine")
        ms, at = tick["ms"], tick["at"]
        previous_ms = ms
        elapsed, delta = ms - issued, at - target
        require(-.015 <= delta <= elapsed / 1000 + .1 + 1e-9, "reset or implausible progress")
        playing = tick.get("phase") == tick.get("native") == "playing"
        if first is None:
            require(tick.get("phase") in ("loading", "waiting", "playing")
                    and tick.get("native") in ("idle", "loading", "playing"), "interrupted load")
            # The native seek callback immediately echoes the retained position.
            # A fresh start has no seek, so even its first tiny positive tick counts.
            if not playing or elapsed <= 0 or delta <= 0 or (restoring and (elapsed < 12 or delta <= .015)):
                continue
            first = tick
            high, last_ms = at, ms
            continue
        require(playing and at >= high - .015, "interruption or rollback after first progress")
        if at <= high or ms <= last_ms:
            continue
        advances += 1
        high, last_ms = at, ms
        if advances >= 3 and ms - first["ms"] >= 950 and at - first["at"] >= .8:
            require(index == len(ticks) - 1, "extra callbacks after completion")
    require(first is not None and bounded(run.get("firstMs"), done["ms"]) and run["firstMs"] == first["ms"],
            "missing or incorrect first progress")
    span = last_ms - first["ms"]
    require(advances >= 3 and 950 <= span <= 2000 and high - first["at"] >= .8
            and abs((high - first["at"]) - span / 1000) <= .3
            and 0 <= done["ms"] - last_ms <= 100 and abs(done["at"] - high) <= .02,
            "insufficient sustained progress or wrong final position")
    return first["ms"] - issued


def continuation(before, after, limit):
    seconds = (after["ms"] - before["ms"]) / 1000
    require(0 <= seconds <= limit and after["at"] >= before["at"] - .015
            and abs(after["at"] - before["at"] - seconds) <= .65, "overlap or lost playback cursor")


def attempt(run, index, previous, deadline, *, resume):
    require(isinstance(run, dict) and exact(run.get("index"), index), "missing or disordered attempt")
    prime = index == -1
    generation, engine = previous["generation"], previous["engine"]
    restoring = resume and not prime
    if restoring:
        paused = snapshot(run.get("paused"), "paused", "paused", generation, engine, deadline)
        continuation(previous, paused, 5)
        engine += 1
        released = snapshot(run.get("released"), "released", "paused", generation, engine, deadline, released=True)
        require(63998 <= released["ms"] - paused["ms"] <= 67000 and paused["at"] > 0
                and paused["at"] == released["at"], "short pause, late release or cursor drift")
        previous = released
    else:
        require("paused" not in run and "released" not in run, "unexpected pause")
    if not resume:
        # start() stops the old engine and replaces the queue, even for the same track.
        generation += 1
        engine += 1
    engine += 1
    target = previous["at"] if restoring else 0
    require(bounded(run.get("target"), 270) and run["target"] == target, "wrong launch cursor")
    opened = snapshot(run.get("opened"), "opened", "loading", generation, engine, deadline, main=prime)
    done = snapshot(run.get("done"), "done", "playing", generation, engine, deadline, main=prime)
    require(bounded(run.get("issued"), opened["ms"]) and 0 <= run["issued"] - previous["ms"] <= 2000
            and opened["at"] == target and opened["ms"] < done["ms"] <= opened["ms"] + 8000,
            "overlapping attempts, reset cursor or inconsistent launch clock")
    return done, advancing(run, done, restoring)


def evaluate_latency(report, rows, stats):
    """Validate a single untrimmed run. The visible priming play never enters the distribution."""
    scenario = stats.get("scenario")
    require(isinstance(scenario, str) and scenario in WINDOWS and report.get("scenario") == scenario,
            "incorrect latency scenario")
    seconds = WINDOWS[scenario]
    require(exact(stats.get("warmup_s"), 0) and exact(stats.get("samples"), seconds) and len(rows) == seconds + 1
            and all(bounded(getattr(row, "time", None), seconds + .25) and abs(row.time - i) <= .25
                    for i, row in enumerate(rows)), "incorrect full process sampling window")
    require(report.get("muted") is True and report.get("offline") is True and bounded(report.get("volume"), 0)
            and bounded(report.get("duration"), 271) and 269 < report["duration"] < 271
            and exact(report.get("failures"), 0) and report.get("failureAt") == ""
            and report.get("problem") == report.get("diskError") == "", "invalid media or interrupted trial")
    events, runs = report.get("events"), report.get("attempts")
    require(isinstance(events, list) and len(events) == 4, "incomplete milestone sequence")
    require(isinstance(runs, list) and len(runs) == 30, "expected 30 attempts")
    deadline = (seconds + 2) * 1000
    main = snapshot(events[0], "main", "paused", 0, 1, deadline, main=True, released=True)
    require(main["ms"] <= 5000 and main["at"] == 0, "incorrect startup state")
    resume = scenario == "resume-latency"
    if resume:
        prime, _ = attempt(report.get("prime"), -1, main, deadline, resume=True)
        previous = snapshot(events[1], "settled", "playing", 0, prime["engine"], deadline)
        continuation(prime, previous, 5)
    else:
        require("prime" not in report, "unexpected priming play")
        previous = snapshot(events[1], "settled", "paused", 0, main["engine"], deadline, released=True)
        require(main["ms"] <= previous["ms"] <= main["ms"] + 5000 and previous["at"] == 0,
                "incorrect background startup")
    latencies = []
    for index, run in enumerate(runs):
        previous, latency = attempt(run, index, previous, deadline, resume=resume)
        latencies.append(latency)
    complete = snapshot(events[2], "complete", "playing", previous["generation"], previous["engine"], deadline)
    end = snapshot(events[3], "quit", "playing", previous["generation"], previous["engine"], deadline)
    continuation(previous, complete, 2)
    continuation(complete, end, seconds)
    require(abs(end["ms"] / 1000 - rows[-1].time) < 2, "application and process clocks disagree")
    p95 = percentile(latencies, 95)
    return dict(stats, latency_count=len(latencies), initial_progress_p50_ms=round(percentile(latencies, 50), 4),
                initial_progress_p95_ms=round(p95, 4), initial_progress_max_ms=round(max(latencies), 4),
                progress_pass=p95 <= 500)
