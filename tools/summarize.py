#!/usr/bin/env python3
"""Summarize one independent ToneplyBench CSV per file, without pooling trials.

Sample 0 establishes counters. With the default 60 s warmup and 180 samples,
memory comes from samples 61...240 and counter deltas from 60→61 through
239→240. The raw CSV preserves per-process details and transition samples.
"""

import argparse
import csv
import math
import re
import sys
from dataclasses import dataclass
from itertools import groupby
from pathlib import Path

MIB = 1024 ** 2
COUNTERS = ("cpu_ticks", "idle_wakeups", "interrupt_wakeups")
DETAIL = COUNTERS + tuple("reaped_" + name for name in COUNTERS)
COMMON = ("scenario", "planned_s", "sample", "elapsed_s", "awake_s", "processes",
          "root_pid", "hidden", "active", "timebase_numer", "timebase_denom")
COLUMNS = COMMON + DETAIL + ("pid", "ppid", "start_ticks", "footprint_bytes", "rss_bytes",
                             "cpu_s", "reaped_cpu_s")


@dataclass
class Sample:
    time: float
    footprint: int
    rss: int
    cpu: int
    idle: int
    interrupt: int
    processes: int
    hidden: int
    active: int
    energy_nj: int = 0


def require(ok, message):
    if not ok:
        raise ValueError(message)


def require_current_scenario(scenario):
    # The historical process CSV omits part of the cost for these trials.
    require(not scenario.startswith("web-"), "旧网页基准需使用生成记录时的工具复核，不能并入原生统计")


def integer(value):
    require(value and value.isascii() and value.isdecimal() and len(value) <= 20,
            f"invalid counter or integer field {value!r}")
    return int(value)


def seconds(value):
    require(bool(value), "missing time field")
    number = float(value)
    require(math.isfinite(number) and number >= 0, f"invalid time {value!r}")
    return number


def percentile(values, percent):
    """Nearest rank, with no linear interpolation, as specified in PERFORMANCE.md."""
    return sorted(values)[(len(values) * percent + 99) // 100 - 1]


def read_samples(source):
    reader = csv.DictReader(source, strict=True)
    require(reader.fieldnames and len(set(reader.fieldnames)) == len(reader.fieldnames)
            and set(COLUMNS).issubset(reader.fieldnames), "missing or duplicate CSV columns")
    samples = []
    identity = None
    previous = {}
    for index, (key, group) in enumerate(groupby(reader, lambda row: row["sample"])):
        require(integer(key) == index, f"missing or disordered sample {index}")
        rows = list(group)
        first = rows[0]
        require(integer(first["processes"]) == len(rows), f"incomplete process tree at sample {index}")
        root = integer(first["root_pid"])
        duration = integer(first["planned_s"])
        scenario = first["scenario"]
        require(scenario and re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", scenario), "invalid scenario")
        numer, denom = integer(first["timebase_numer"]), integer(first["timebase_denom"])
        require(numer and denom, "invalid Mach timebase")
        scale = numer / denom * 1e-9
        elapsed, awake = seconds(first["elapsed_s"]), seconds(first["awake_s"])
        require(abs(elapsed - awake) <= 0.1 and abs(elapsed - index) <= 0.25,
                f"sleep or irregular cadence at sample {index}")
        hidden, active = integer(first["hidden"]), integer(first["active"])
        require(hidden <= 1 and active <= 1, "invalid visibility flag")
        footprint = rss = 0
        totals = [0, 0, 0]
        parents, starts, current = {}, {}, {}
        for row in rows:
            require(None not in row and all(row[k] == first[k] for k in COMMON),
                    f"inconsistent data at sample {index}")
            pid, parent, start = (integer(row[k]) for k in ("pid", "ppid", "start_ticks"))
            require(pid > 1 and start and pid not in parents, f"duplicate or invalid PID at sample {index}")
            parents[pid], starts[pid] = parent, start
            counts = tuple(integer(row[k]) for k in DETAIL)
            before = previous.get((pid, start))
            if before:
                require(all(a >= b for a, b in zip(counts, before)), f"counter rollback at sample {index}")
            current[pid, start] = counts
            for i, field in ((0, "cpu_s"), (3, "reaped_cpu_s")):
                require(math.isclose(counts[i] * scale, seconds(row[field]), rel_tol=1e-11, abs_tol=1e-9),
                        f"CPU timebase mismatch at sample {index}")
            footprint += integer(row["footprint_bytes"])
            rss += integer(row["rss_bytes"])
            # A reaped child disappears from the tree. Its final counters move
            # to the parent's child ledger. Difference only the combined total.
            for i in range(3):
                totals[i] += counts[i] + counts[i + 3]
        require(root in parents and parents[root] not in parents, f"missing or circular root at sample {index}")
        for pid in parents:
            seen = set()
            while pid != root:
                parent = parents[pid]
                require(parent in parents and pid not in seen and starts[parent] <= starts[pid],
                        f"unattributed process at sample {index}")
                seen.add(pid)
                pid = parent
        run = scenario, duration, root, starts[root], numer, denom
        if identity is None:
            require_current_scenario(scenario)
            identity = run
        require(run == identity, "mixed runs, timebases or bench identities")
        if samples:
            prev = samples[-1]
            require(all(a >= b for a, b in zip(totals, (prev.cpu, prev.idle, prev.interrupt))),
                    f"lost child counters at sample {index}")
        previous = current
        # The kernel exposes no matching reaped-energy counter. Only a
        # standalone, single-process run can support this comparison.
        energy = 0
        if len(rows) == 1 and not any(integer(first["reaped_" + k]) for k in COUNTERS):
            energy = integer(first.get("energy_nj", "0"))
        samples.append(Sample(elapsed, footprint, rss, *totals, len(rows), hidden, active, energy))
    require(identity is not None, "no samples")
    require(len(samples) == duration + 1, f"incomplete run: got {len(samples)-1} of {duration} seconds")
    return scenario, scale, samples


def summarize(source, warmup=60, samples=180):
    return summarize_samples(*read_samples(source), warmup, samples)


def summarize_samples(scenario, scale, frames, warmup, samples):
    require(warmup >= 0 and samples > 0, "warmup must be nonnegative and samples positive")
    require(len(frames) > warmup + samples,
            f"short run: need {warmup + samples} seconds, got {len(frames) - 1}")
    window = frames[warmup:warmup + samples + 1]
    first, last = window[0], window[-1]
    measured = window[1:]
    elapsed = last.time - first.time
    summary = {
        "scenario": scenario, "warmup_s": warmup, "samples": samples,
        "elapsed_s": round(elapsed, 6), "max_processes": max(s.processes for s in measured),
        "hidden_samples": sum(s.hidden for s in measured), "active_samples": sum(s.active for s in measured),
    }
    # Unavailable or non-monotonic estimates must not turn into zero power.
    if (first.energy_nj and last.energy_nj > first.energy_nj
            and all(a.energy_nj <= b.energy_nj for a, b in zip(window, measured))):
        summary["process_energy_nj"] = last.energy_nj - first.energy_nj
        summary["process_estimate_mw"] = round(summary["process_energy_nj"] / elapsed / 1e6, 6)
    for field in ("footprint", "rss"):
        values = [getattr(frame, field) for frame in measured]
        for p in (50, 95):
            summary[f"{field}_p{p}_mib"] = round(percentile(values, p) / MIB, 4)
        summary[f"{field}_peak_mib"] = round(max(values) / MIB, 4)
    for name, factor, suffix in (("cpu", scale * 100, "pct"),
                                 ("idle", 1, "wakeups_per_s"), ("interrupt", 1, "wakeups_per_s")):
        total = getattr(last, name) - getattr(first, name)
        peak = max((getattr(b, name) - getattr(a, name)) * factor / (b.time - a.time)
                   for a, b in zip(window, measured))
        if name != "cpu":
            summary[f"{name}_wakeups"] = total
        summary[f"{name}_avg_{suffix}"] = round(total * factor / elapsed, 6)
        summary[f"{name}_peak_{suffix}"] = round(peak, 6)
    return summary


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--warmup", type=int, default=60, help="initial seconds to skip (default 60)")
    parser.add_argument("--samples", type=int, default=180, help="following intervals to analyze (default 180)")
    parser.add_argument("files", type=Path, nargs="+", help="successful measure runs, one CSV per trial")
    args = parser.parse_args(argv)
    results = []
    for path in args.files:
        try:
            with path.open(encoding="utf-8", newline="") as source:
                results.append({"file": str(path), **summarize(source, args.warmup, args.samples)})
        except (OSError, ValueError, csv.Error) as error:
            parser.error(f"{path}: {error}")
    print("The counters cover the bench and its descendants. System audio runs separately. "
          "RSS includes shared pages. CPU 100% = one logical core.", file=sys.stderr)
    writer = csv.DictWriter(sys.stdout, fieldnames=list(results[0]), lineterminator="\n")
    writer.writeheader()
    writer.writerows(results)


if __name__ == "__main__":
    main()
