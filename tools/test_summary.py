"""Run with python3 -B tools/test_summary.py. No app or network is used."""

import csv
import io
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

if __package__:
    from . import summarize as report
else:
    import summarize as report


def row(tick, duration=2, *, footprint=20, rss=81, cpu=0, reaped=0, **overrides):
    data = dict.fromkeys(report.COLUMNS, 0)
    data.update(scenario="background", planned_s=duration, sample=tick, elapsed_s=tick, awake_s=tick,
                processes=1, root_pid=11, pid=11, ppid=1, start_ticks=1001,
                timebase_numer=125, timebase_denom=3, footprint_bytes=footprint * report.MIB,
                rss_bytes=rss * report.MIB, cpu_s=cpu, reaped_cpu_s=reaped,
                cpu_ticks=round(cpu * 24_000_000), reaped_cpu_ticks=round(reaped * 24_000_000))
    data.update(overrides)
    return data


def csv_data(rows, fields=report.COLUMNS):
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=fields)
    writer.writeheader()
    writer.writerows(rows)
    out.seek(0)
    return out


class SummaryTests(unittest.TestCase):
    def test_energy_is_an_optional_single_process_delta_over_the_measured_window(self):
        def stats(sequence, **extra):
            rows = [row(i, 3, energy_nj=n, **extra) for i, n in enumerate(sequence)]
            return report.summarize(csv_data(rows, report.COLUMNS + ("energy_nj",)), 1, 2)
        data = [12, 8000000, 10000000, 13000000]
        self.assertEqual(stats(data)["process_energy_nj"], 5000000)
        self.assertEqual(stats(data)["process_estimate_mw"], 2.5)
        for sequence in ([1, 2, 0, 4], [1, 5, 5, 5], [0, 0, 0, 0]):
            self.assertNotIn("process_estimate_mw", stats(sequence))
        self.assertNotIn("process_estimate_mw", stats(data, reaped=.1))
        self.assertNotIn("process_estimate_mw", report.summarize(csv_data([row(i) for i in range(3)]), 0, 2))

    def test_legacy_process_tree_alone_cannot_represent_the_full_trial(self):
        rows = [row(i, scenario="web-paused") for i in range(3)]
        with self.assertRaisesRegex(ValueError, "生成记录时的工具"):
            report.summarize(csv_data(rows), 0, 2)

    def test_full_window_nearest_rank_and_separate_memory_measures(self):
        rows = [row(i, 240, footprint=999, rss=999, cpu=i) for i in range(61)]
        rows.extend(row(i + 60, 240, footprint=i, rss=i * 2, cpu=60 + i / 100,
                        idle_wakeups=i, interrupt_wakeups=i * 4) for i in range(1, 181))
        stats = report.summarize(csv_data(rows))
        self.assertEqual(stats["samples"], 180)
        self.assertEqual(stats["elapsed_s"], 180)
        self.assertEqual(stats["footprint_p50_mib"], 90)
        self.assertEqual(stats["footprint_p95_mib"], 171)
        self.assertEqual(stats["footprint_peak_mib"], 180)
        self.assertEqual(stats["rss_p50_mib"], 180)
        self.assertEqual(stats["rss_p95_mib"], 342)
        self.assertEqual(stats["rss_peak_mib"], 360)
        self.assertEqual(stats["cpu_avg_pct"], 1)
        self.assertEqual(stats["cpu_peak_pct"], 1)
        self.assertEqual(stats["idle_wakeups"], 180)
        self.assertEqual(stats["interrupt_wakeups"], 720)

    def test_wall_time_weights_cpu_and_wakeup_rates(self):
        rows = [row(0), row(1, elapsed_s=1.2, awake_s=1.2, cpu=0.25, idle_wakeups=12, interrupt_wakeups=6),
                row(2, cpu=0.75, idle_wakeups=16, interrupt_wakeups=14)]
        stats = report.summarize(csv_data(rows), 0, 2)
        self.assertEqual(stats["cpu_avg_pct"], 37.5)
        self.assertEqual(stats["cpu_peak_pct"], 62.5)
        self.assertEqual(stats["idle_avg_wakeups_per_s"], 8)
        self.assertEqual(stats["idle_peak_wakeups_per_s"], 10)
        self.assertEqual(stats["interrupt_avg_wakeups_per_s"], 7)
        self.assertEqual(stats["interrupt_peak_wakeups_per_s"], 10)

    def test_aggregate_memory_at_each_instant_and_transfer_reaped_child_counters_once(self):
        rows = [row(0), row(1, processes=2, cpu=0.2, footprint=10, rss=70, idle_wakeups=1),
                row(1, pid=12, ppid=11, start_ticks=1200, processes=2, cpu=0.45, footprint=20, rss=60,
                    idle_wakeups=3, interrupt_wakeups=10),
                row(2, cpu=0.3, reaped=0.5, footprint=20, rss=80, idle_wakeups=2,
                    reaped_idle_wakeups=3, reaped_interrupt_wakeups=11)]
        stats = report.summarize(csv_data(rows), 0, 2)
        self.assertEqual(stats["max_processes"], 2)
        self.assertEqual(stats["footprint_p50_mib"], 20)
        self.assertEqual(stats["footprint_peak_mib"], 30)
        self.assertEqual(stats["rss_peak_mib"], 130)
        self.assertEqual(stats["cpu_avg_pct"], 40)
        self.assertEqual(stats["cpu_peak_pct"], 65)
        self.assertEqual(stats["idle_wakeups"], 5)
        self.assertEqual(stats["interrupt_wakeups"], 11)

    def test_does_not_divide_by_hardware_core_count(self):
        stats = report.summarize(csv_data([row(0), row(1, cpu=1.5), row(2, cpu=3)]), 0, 2)
        self.assertEqual(stats["cpu_avg_pct"], 150)

    def test_rejects_incomplete_windows_and_missing_baseline(self):
        for rows in [[], [row(1), row(2)], [row(0), row(2)], [row(0), row(1)],
                     [row(0), row(1), row(1), row(2)]]:
            with self.subTest(samples=len(rows)), self.assertRaises(ValueError):
                report.summarize(csv_data(rows), 0, 1)
        complete = [row(0), row(1), row(2)]
        for warmup, samples in [(60, 180), (1, 2), (0, 0), (-1, 3)]:
            with self.subTest(warmup=warmup, samples=samples), self.assertRaises(ValueError):
                report.summarize(csv_data(complete), warmup, samples)

    def test_rejects_inconsistent_identity_clocks_payload_and_counters(self):
        for values in [
            {"scenario": "other"}, {"start_ticks": 444}, {"pid": 12}, {"processes": 2}, {"ppid": 11},
            {"elapsed_s": "nan"}, {"elapsed_s": 1.8, "awake_s": 1.8}, {"awake_s": 0.25},
            {"timebase_denom": 0}, {"timebase_numer": 1}, {"cpu_s": 1}, {"cpu_ticks": 300},
            {"footprint_bytes": -1}, {"rss_bytes": ""}, {"hidden": 2},
            {"idle_wakeups": 1}, {"interrupt_wakeups": 1}, {"cpu": 0.8},
        ]:
            with self.subTest(values=values), self.assertRaises(ValueError):
                report.summarize(csv_data([row(0), row(1, **values), row(2)]), 0, 2)

    def test_rejects_unattributed_descendants_and_lost_child_counters(self):
        for overrides in [{"ppid": 99}, {"ppid": 12}, {"pid": 11}, {"start_ticks": 23},
                          {"cpu": 0.9}, {"active": 1}]:
            child = row(1, pid=12, ppid=11, start_ticks=2000, processes=2)
            child.update(overrides)
            if "cpu" in overrides:
                child.update(cpu_s=child.pop("cpu"), cpu_ticks=21_600_000)
            with self.subTest(overrides=overrides), self.assertRaises(ValueError):
                report.summarize(csv_data([row(0), row(1, processes=2), child, row(2)]), 0, 2)

    def test_cli_keeps_independent_runs_separate_and_fails_before_emitting_partial_results(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = [Path(tmp) / name for name in ("first.csv", "second,with,commas.csv")]
            for index, path in enumerate(paths):
                path.write_text(csv_data([row(i, footprint=10 + index) for i in range(3)]).read(), encoding="utf-8")
            args = ["--warmup", "0", "--samples", "2", *map(str, paths)]
            out = io.StringIO()
            with redirect_stdout(out), redirect_stderr(io.StringIO()):
                report.main(args)
            results = list(csv.DictReader(io.StringIO(out.getvalue())))
            self.assertEqual([r["file"] for r in results], list(map(str, paths)))
            self.assertEqual([float(r["footprint_p95_mib"]) for r in results], [10, 11])
            paths[1].write_text("invalid", encoding="utf-8")
            out = io.StringIO()
            with redirect_stdout(out), redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                report.main(args)
            self.assertEqual(out.getvalue(), "")


if __name__ == "__main__":
    unittest.main()
