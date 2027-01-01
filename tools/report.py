#!/usr/bin/env python3
"""用基准原始事件和进程计数复核各轮，按场景、格式、构建与素材分别汇总。"""

import argparse
import csv
import hashlib
import json
import re
import statistics
from pathlib import Path

from summarize import require, require_current_scenario
from trial import STREAMS, TARGETS, check

RESULTS = Path(__file__).resolve().parents[1] / ".nsh" / "bench" / "results"

# Match scripts/run-bench.sh. Reject an altered or truncated measurement window
# even when a shorter window would still pass the standalone trial checker.
WINDOWS = dict.fromkeys((
    "host", "host-window", "audio", "audio-window", "session", "session-window", "tray", "tray-window",
    "background", "foreground", "mini", "lyrics", "minimized", "hidden",
), (67, 180))
WINDOWS.update({"paused": (129, 180), "tray-window-paused": (129, 180),
                "catalog": (150, 180), "audio-energy": (67, 600), "background-energy": (67, 600),
                "long-pause": (129, 1800), "reopen": (0, 255), "switch": (0, 360), "soak": (0, 7250),
                "interaction": (0, 160), "start-latency": (0, 100), "resume-latency": (0, 2070)})
WINDOWS.update({key: WINDOWS[base] for key, base in STREAMS.items()})
STREAM_STATS = {
    "last_request_ms": "启动服务器至最后请求 ms", "last_byte_ms": "启动服务器至最后发送 ms",
    "stream_progress_ms": "进入应用至流首进度 ms", "http_requests": "HTTP 请求", "range_requests": "Range 请求",
    "sent_bytes": "传输字节", "transfer_pct": "传输 / 文件 %", "steady_requests": "稳态新请求",
    "steady_bytes": "稳态字节", "server_cpu_ms": "独立服务器累计 CPU ms", "server_peak_rss_mib": "服务器峰值 RSS MiB",
}
RESOURCES = {
    "host_footprint_p50_mib": "物理 P50 MiB", "host_footprint_p95_mib": "物理 P95 MiB",
    "host_footprint_peak_mib": "物理峰值 MiB", "host_rss_p50_mib": "RSS P50 MiB",
    "host_rss_p95_mib": "RSS P95 MiB", "host_rss_peak_mib": "RSS 峰值 MiB",
    "host_cpu_avg_pct": "平均 CPU %", "host_cpu_peak_pct": "峰值 CPU %",
}
INTERACTION = {
    "seek_ui_p95_ms": "定位至界面帧回调 P95 ms", "seek_confirm_p95_ms": "定位至确认 P95 ms",
    "seek_align_p95_ms": "确认至歌词帧回调 P95 ms", "cue_error_p95_ms": "确认后字区间偏差 P95 ms",
    "auto_callback_p95_ms": "自然换句回调 P95 ms", "auto_callback_max_ms": "自然换句最长回调间隔 ms",
    "auto_slow_callback_pct": "自然换句慢回调 %", "return_callback_p95_ms": "回追回调 P95 ms",
    "return_callback_max_ms": "回追最长回调间隔 ms", "return_slow_callback_pct": "回追慢回调 %",
}
DETAILS = {
    **STREAM_STATS,
    "latency_count": "有效指令次数", "initial_progress_p50_ms": "首进度 P50 ms",
    "initial_progress_p95_ms": "首进度 P95 ms", "initial_progress_max_ms": "最慢首进度 ms",
    "process_estimate_mw": "单进程能量估计 mW",
    "idle_avg_wakeups_per_s": "空闲唤醒 / 秒", "interrupt_avg_wakeups_per_s": "中断唤醒 / 秒",
    "seek_count": "定位次数", "callback_period_ms": "校准回调周期 ms", **INTERACTION,
    "starts": "启动次数", "progress_events": "进度事件", "first_progress_ms": "首个进度 ms",
    "longest_progress_gap_ms": "最长进度间隔 ms", "progress_discontinuities": "进度异常",
    "failures": "故障", "reopen_to_frame_p95_ms": "重开至首帧 P95 ms",
    "switch_to_playing_p95_ms": "切歌至播放状态 P95 ms", "change_mib": "内存增长 MiB",
    "release_confirmed_ms": "确认释放时刻 ms", "played_s": "累计曲时 s",
    "natural_handoffs": "自然换轨", "longest_handoff_ms": "最长换轨间隔 ms",
    "shown_intervals": "长测可见次数 / 24", "occluded_intervals": "未确认呈现次数 / 24",
    "browsing_peak_mib": "浏览峰值 MiB",
}
CHECKS = {"reopen_pass": "重开至首帧回调 P95 ≤ 150 ms", "progress_pass": "应用内首进度 P95 ≤ 500 ms",
          "memory_pass": "内存", "cpu_pass": "CPU", "growth_pass": "内存增长", "cue_pass": "字区间偏差",
          "visibility_pass": "24 次窗口均呈现"}


def evidence(directory, name):
    path = directory / name
    require(not path.is_symlink() and path.is_file(), f"缺少普通文件 {name}")
    return path


def manifest(directory, filename, expected):
    entries = {}
    for line in evidence(directory, filename).read_text(encoding="utf8").splitlines():
        digest, _, name = line.partition("  ")
        require(name in expected and name not in entries and re.fullmatch("[0-9a-f]{64}", digest),
                f"{filename} 含有重复、未知或无效的校验项")
        entries[name] = digest
    require(entries.keys() == expected, f"{filename} 校验项不全")
    return tuple(sorted(entries.items()))


def identity(directory):
    lines = evidence(directory, "environment.txt").read_text(encoding="utf8").splitlines()
    plans = [s for s in lines if s.startswith("format=")]
    require(len(plans) == 1, "环境记录必须含有唯一采样计划")
    match = re.fullmatch(r"format=(\w+) scenario=([a-z-]+) seconds=(\d+) warmup=(\d+) samples=(\d+)", plans[0])
    require(match, "采样计划格式无效")
    fmt, scenario, seconds, warmup, samples = match.groups()
    require_current_scenario(scenario)
    require(WINDOWS.get(scenario) == (int(warmup), int(samples)) and int(seconds) == int(warmup) + int(samples),
            "场景或采样时长与基准协议不符")
    require(fmt in ("flac", "m4a", "mp3"), "场景与格式不符")
    require(scenario not in STREAMS or fmt == "flac", "回环流基准只支持 FLAC")
    build = manifest(directory, "build.sha256", {"bundle.nshc", "ToneplyBench"})
    assets = {"assets/FirstPlay/tide.lrc", "assets/FirstPlay/tide.png", f"assets/FirstPlay/fixture.{fmt}"}
    return scenario, fmt, build, manifest(directory, "assets.sha256", assets)


def read_trial(directory, seen, diagnostic):
    key = identity(directory)
    scenario = key[0]
    warmup, samples = WINDOWS[scenario]
    source = evidence(directory, "processes.csv")
    with source.open(encoding="utf8", newline="") as stream:
        first = next(csv.DictReader(stream, strict=True), {})
    require(first.get("scenario") == scenario and first.get("planned_s") == str(warmup + samples),
            "进程记录与采样计划不符")
    fingerprint = hashlib.sha256(source.read_bytes()).digest()
    require(fingerprint not in seen, "重复的进程记录，不能算作独立一轮")
    events = json.loads(evidence(directory, "events.json").read_text(encoding="utf8"))
    failures = events["failures"]
    require(type(failures) is int and failures >= 0, "故障次数无效")
    diagnostic["failures"] = failures
    # Recompute from counters and events. Never trust a cached result.json.
    stats = check(directory, warmup, samples)
    row = dict(trial=directory.name, failures=failures)
    row.update({key: stats[key.removeprefix("host_")] for key in RESOURCES})
    row.update({k: stats[k] for k in DETAILS if k in stats})
    # Baseline probes record the gap directly in their progress events.
    if "longestGap" in events and row.get("progress_events"):
        row.setdefault("longest_progress_gap_ms", events["longestGap"])
    for field in DETAILS:
        if field in row:
            value = row[field]
            require(type(value) in (int, float) and (field == "change_mib" or value >= 0), f"{field} 数值无效")
    row.update({k: stats[k] for k in CHECKS if k in stats})
    json.dumps(row, allow_nan=False)
    seen.add(fingerprint)
    return key, row


def summarize_group(key, rows):
    scenario, fmt, build, assets = key
    warmup, samples = WINDOWS[scenario]
    checks = {k: all(row[k] for row in rows) for k in CHECKS if k in rows[0]}
    group = dict(scenario=scenario, format=fmt, build_sha256=dict(build), assets_sha256=dict(assets),
                 warmup_s=warmup, samples=samples, trials=rows, worst={}, all_pass=checks,
                 all_trials_pass=all(checks.values()) if checks else None)
    # A single passing sample says nothing about the three-run target.
    # Baselines with no configured threshold have no pass/fail verdict.
    group["target_three_runs_pass"] = group["all_trials_pass"] if len(rows) >= 3 else None
    if len(rows) >= 3:
        group["median"] = {}
    for field in (*RESOURCES, *STREAM_STATS, *INTERACTION, "process_estimate_mw", "idle_avg_wakeups_per_s", "interrupt_avg_wakeups_per_s",
                  "change_mib", "reopen_to_frame_p95_ms", "switch_to_playing_p95_ms",
                  "initial_progress_p50_ms", "initial_progress_p95_ms", "initial_progress_max_ms",
                  "first_progress_ms", "longest_progress_gap_ms", "progress_discontinuities", "shown_intervals",
                  "occluded_intervals", "release_confirmed_ms", "played_s", "longest_handoff_ms"):
        if not any(field in row for row in rows):
            continue
        # An optional counter must be known in every round before aggregation.
        known = all(row.get(field) is not None for row in rows)
        worst = min if field in ("shown_intervals", "played_s") else max
        if known:
            row = worst(rows, key=lambda r: r[field])
            group["worst"][field] = dict(trial=row["trial"], value=row[field])
        else:
            group["worst"][field] = None
        if "median" in group:
            group["median"][field] = statistics.median(r[field] for r in rows) if known else None
    return group


def collect(directories, root=RESULTS):
    grouped, invalid, seen = {}, [], set()
    for directory in directories:
        diagnostic = {"trial": directory.name}
        try:
            require(not directory.is_symlink() and directory.resolve().parent == root.resolve()
                    and directory.is_dir(), "需要 results 下的独立基准目录")
            key, row = read_trial(directory, seen, diagnostic)
            grouped.setdefault(key, []).append(row)
        except (KeyError, OSError, ValueError, TypeError, IndexError, csv.Error, ArithmeticError, RuntimeError) as error:
            invalid.append(dict(diagnostic, error=str(error)))
    return {"groups": [summarize_group(key, rows) for key, rows in sorted(grouped.items())], "invalid": invalid}


def text(value):
    if value is None:
        return "未测"
    if type(value) is bool:
        return "通过" if value else "未通过"
    if isinstance(value, float):
        return f"{value:.6f}".rstrip("0").rstrip(".")
    return str(value).replace("|", r"\|").replace("\n", " ")


def table(headers, rows):
    def line(items):
        return "| " + " | ".join(text(v) for v in items) + " |"
    return [line(headers), line(["---"] + ["---:"] * (len(headers) - 1)), *map(line, rows), ""]


def markdown(report):
    out = ["# Toneply 基准复核", "",
           "内存按物理占用计。CPU 100% 表示占满一个逻辑核。各轮独立计算，满三轮才列轮间中位数。", ""]
    if report["invalid"]:
        out += ["## 无效记录", "", "以下记录未计入统计，本次复核不完整。", ""]
        out += table(["轮次", "故障", "原因"], [[x["trial"], x.get("failures"), x["error"]] for x in report["invalid"]])
    for group in report["groups"]:
        rows = group["trials"]
        scenario = group["scenario"]
        status = {True: "本组所列门槛每轮均通过。", False: "本组至少一轮未通过所列门槛。", None: ""}
        note = status[group["all_trials_pass"]]
        if group["all_pass"] and len(rows) < 3:
            note += "不足三轮，无法确认三轮达标。"
        out += [f"## {scenario} · {group['format'].upper()} · {len(rows)} 轮", "",
                f"预热 {group['warmup_s']} 秒，采样 {group['samples']} 秒。" + note, ""]
        for kind in ("build", "assets"):
            entries = group[kind + "_sha256"]
            out += [f"- `{kind}.sha256`　" + "　".join(f"`{k}` `{v}`" for k, v in entries.items())]
        out += [""]
        fields = [k for k in RESOURCES if k in rows[0]]
        labels = CHECKS.copy()
        if scenario in TARGETS:
            memory, cpu = TARGETS[scenario]
            labels.update(memory_pass=f"内存 ≤ {memory} MiB", cpu_pass=f"CPU ≤ {cpu}%")
        if "growth_pass" in group["all_pass"]:
            labels["growth_pass"] = f"增长 ≤ {2 if scenario == 'long-pause' else 5} MiB"
        checks = list(group["all_pass"])
        values = [[f"{i} · {r['trial']}", *(r[k] for k in fields + checks)] for i, r in enumerate(rows, 1)]
        index = {r["trial"]: i for i, r in enumerate(rows, 1)}
        worst = [group["worst"][k] for k in fields]
        values.append(["逐项最坏值（轮次）", *(None if w is None else f"{text(w['value'])}（{index[w['trial']]}）"
                      for w in worst), *group["all_pass"].values()])
        if "median" in group:
            values.append(["轮间中位数", *(group["median"][k] for k in fields), *(["—"] * len(checks))])
        out += table(["轮次", *(RESOURCES[k] for k in fields), *(labels[k] for k in checks)], values)
        detail = [k for k in DETAILS if any(k in r for r in rows)]
        out += table(["轮次", *(DETAILS[k] for k in detail)],
                     [[i, *(r.get(k) for k in detail)] for i, r in enumerate(rows, 1)])
        if "process_estimate_mw" in detail:
            out += ["估计值按当前进程的内核能量计数差分计算，不能代表系统总功耗。", ""]
    return "\n".join(out)


def main(argv=None, root=RESULTS):
    parser = argparse.ArgumentParser(description=__doc__, epilog=(
        "直接读取原始记录，不使用 result.json。无效轮次逐一列出并返回状态码 1。"
        "性能超标仍保留在有效轮次中。"))
    parser.add_argument("directories", type=Path, nargs="+", help="要复核的基准轮次目录")
    parser.add_argument("--root", type=Path, default=root, help="所有轮次的父目录，默认 .nsh/bench/results")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    args = parser.parse_args(argv)
    report = collect(args.directories, args.root)
    print(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) if args.json else markdown(report))
    return 1 if report["invalid"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
