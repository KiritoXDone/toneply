"""Synthetic trials exercise the same CSV and event validators as real measurements."""

import io
import json
import shutil
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

import report
from test_summary import csv_data, row
from test_trial import fixture, timed_trial


class ReportTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.serial = 0

    def make(self, scenario="background", fmt="flac", memory=32, cpu=.5, events=None):
        self.serial += 1
        path = self.root / f"round-{self.serial}"
        path.mkdir()
        warmup, count = report.WINDOWS[scenario]
        duration = warmup + count
        plan = f"format={fmt} scenario={scenario} seconds={duration} warmup={warmup} samples={count}"
        (path / "environment.txt").write_text(plan + "\n")
        build = ["bundle.nshc", "ToneplyBench"]
        assets = [f"assets/FirstPlay/fixture.{fmt}", "assets/FirstPlay/tide.lrc", "assets/FirstPlay/tide.png"]
        for filename, names in (("build.sha256", build), ("assets.sha256", assets)):
            (path / filename).write_text("".join(str(i) * 64 + "  " + name + "\n" for i, name in enumerate(names)))
        if events is None:
            events = fixture(scenario, duration)[0]
        (path / "events.json").write_text(json.dumps(events))
        samples = (row(t, duration, scenario=scenario, start_ticks=1000 + self.serial, cpu=t*cpu/100,
                       footprint=memory(t) if callable(memory) else memory) for t in range(duration + 1))
        (path / "processes.csv").write_text(csv_data(samples).getvalue())
        return path

    def groups(self, paths):
        result = report.collect(paths, self.root)
        self.assertEqual(result["invalid"], [])
        return result["groups"]

    def test_an_unpacked_archive_can_be_verified_without_overwriting_local_trials(self):
        source = self.make()
        folder = self.root / "archive"
        saved = folder / source.name
        shutil.copytree(source, saved)
        output = io.StringIO()
        with redirect_stdout(output):
            rc = report.main(["--json", "--root", str(folder), str(saved), str(source)])
        data = json.loads(output.getvalue())
        self.assertEqual(rc, 1)
        self.assertEqual(len(data["groups"]), 1)
        self.assertEqual(len(data["invalid"]), 1)
        self.assertIn("目录", data["invalid"][0]["error"])
        with redirect_stdout(io.StringIO()):
            self.assertEqual(report.main(["--root", str(folder), str(saved)]), 0)

    def test_energy_comparisons_need_complete_evidence_in_each_round(self):
        paths = [self.make() for _ in range(3)]
        for path in paths[1:]:
            raw = path / "processes.csv"
            header, *rows = raw.read_text().splitlines()
            raw.write_text(header + ",energy_nj\n" + "".join(
                f"{row},{100 + i * 1700000}\n" for i, row in enumerate(rows)))
        group, = self.groups(paths)
        self.assertEqual(group["trials"][1]["process_estimate_mw"], 1.7)
        self.assertIsNone(group["median"]["process_estimate_mw"])
        self.assertIsNone(group["worst"]["process_estimate_mw"])
        self.assertIn("不能代表系统总功耗", report.markdown({"invalid": [], "groups": [group]}))

    def test_recompute_from_raw_data_and_apply_every_gate_to_every_round(self):
        paths = [self.make(memory=34, cpu=.8), self.make(memory=32, cpu=.95), self.make(memory=38, cpu=.4)]
        (paths[0] / "result.json").write_text('{"footprint_p95_mib": 999}')
        group, = self.groups(paths)
        self.assertEqual(group["worst"]["host_footprint_p95_mib"], {"trial": "round-3", "value": 38})
        self.assertEqual(group["worst"]["host_cpu_avg_pct"], {"trial": "round-2", "value": .95})
        self.assertEqual(group["median"]["host_footprint_p95_mib"], 34)
        self.assertEqual(group["median"]["host_cpu_avg_pct"], .8)
        self.assertFalse(group["all_trials_pass"])
        self.assertFalse(group["target_three_runs_pass"])
        self.assertEqual(group["all_pass"], {"memory_pass": False, "cpu_pass": False})
        self.assertTrue(group["trials"][0]["cpu_pass"])
        self.assertEqual(group["trials"][0]["progress_events"], 800)
        self.assertEqual(group["trials"][0]["failures"], 0)
        md = report.markdown(dict(groups=[group], invalid=[]))
        for label in ("轮间中位数", "38（3）", "0.95（2）", "未通过", "最长进度间隔"):
            self.assertIn(label, md)
        self.assertNotIn("切歌", md)

    def test_report_separates_rss_and_peaks_from_the_three_run_target(self):
        first = self.make(memory=lambda tick: 40 if tick == 230 else 31)
        second = self.make()
        pair, = self.groups([first, second])
        self.assertTrue(pair["all_trials_pass"])
        self.assertIsNone(pair["target_three_runs_pass"])
        self.assertIn("不足三轮", report.markdown({"groups": [pair], "invalid": []}))
        group, = self.groups([first, second, self.make()])
        self.assertTrue(group["target_three_runs_pass"])
        row = group["trials"][0]
        self.assertEqual(row["host_footprint_p50_mib"], 31)
        self.assertEqual(row["host_footprint_p95_mib"], 31)
        self.assertEqual(group["worst"]["host_footprint_peak_mib"]["value"], 40)
        for key in ("host_rss_p50_mib", "host_rss_p95_mib", "host_rss_peak_mib"):
            self.assertEqual(group["median"][key], 81)
        self.assertEqual(row["host_cpu_peak_pct"], .5)
        text = report.markdown({"groups": [group], "invalid": []})
        self.assertIn("RSS P95 MiB", text)
        self.assertNotIn("不足三轮", text)

    def test_group_on_entire_host_bytecode_and_assets_not_prefixes(self):
        paths = [self.make(), self.make(fmt="m4a"), self.make("lyrics")]
        for manifest, index in [("build.sha256", 0), ("build.sha256", 1), ("assets.sha256", 2)]:
            p = self.make()
            file = p / manifest
            file.write_text(file.read_text().replace(str(index)*64, str(index)*63 + "a"))
            paths.append(p)
        groups = self.groups(paths)
        self.assertEqual(len(groups), len(paths))
        self.assertTrue(all("median" not in group and group["all_trials_pass"] for group in groups))
        self.assertTrue(all(len(group["build_sha256"]) == 2 and len(group["assets_sha256"]) == 3 for group in groups))

    def test_invalid_or_duplicate_trials_are_named_and_return_nonzero_even_with_valid_data(self):
        good = self.make()
        duplicate = self.root / "copied"
        shutil.copytree(good, duplicate)
        failed = self.make(events={**fixture("background")[0], "failures": 2})
        short = self.make()
        file = short / "processes.csv"
        file.write_text("\n".join(file.read_text().splitlines()[:-1]))
        paths = [good, failed, duplicate, short]
        output = io.StringIO()
        with redirect_stdout(output):
            status = report.main(["--json", *map(str, paths)], self.root)
        self.assertNotEqual(status, 0)
        data = json.loads(output.getvalue())
        self.assertEqual([r["trial"] for r in data["invalid"]], [p.name for p in paths[1:]])
        self.assertEqual(data["invalid"][0]["failures"], 2)
        self.assertEqual(len(data["groups"][0]["trials"]), 1)
        self.assertIn("无效记录", report.markdown(data))

    def test_reject_inconsistent_plans_manifests_and_external_paths(self):
        bad = []
        for name, before, after in [
            ("environment.txt", "warmup=67", "warmup=66"),
            ("environment.txt", "scenario=background", "scenario=lyrics"),
            ("assets.sha256", ".flac", ".m4a"),
            ("build.sha256", "1"*64, "g"*64),
            ("build.sha256", "ToneplyBench", "bundle.nshc"),
        ]:
            path = self.make()
            f = path / name
            f.write_text(f.read_text().replace(before, after))
            bad.append(path)
        missing = self.make()
        (missing / "environment.txt").unlink()
        bad.extend([missing, self.root])
        linked = self.make()
        (linked / "events.json").unlink()
        (linked / "events.json").symlink_to(missing / "events.json")
        bad.append(linked)
        data = report.collect(bad, self.root)
        self.assertEqual(data["groups"], [])
        self.assertEqual(len(data["invalid"]), len(bad))

    def test_legacy_web_and_pcm_rounds_never_count_as_native_measurements(self):
        native, legacy, unsupported = self.make(), self.make(), self.make(fmt="pcm")
        (legacy / "environment.txt").write_text(
            "format=pcm scenario=web-background seconds=247 warmup=67 samples=180\n")
        result = report.collect([legacy, native, unsupported], self.root)
        self.assertEqual([x["trial"] for x in result["invalid"]], [legacy.name, unsupported.name])
        self.assertIn("生成记录时的工具", result["invalid"][0]["error"])
        self.assertIn("格式", result["invalid"][1]["error"])
        group, = result["groups"]
        self.assertEqual([x["trial"] for x in group["trials"]], [native.name])

    def test_both_pause_durations_require_release_confirmation(self):
        paths = [self.make(scenario, events=timed_trial(scenario)[0]) for scenario in ("paused", "long-pause")]
        groups = {g["scenario"]: g for g in self.groups(paths)}
        self.assertEqual(groups["long-pause"]["trials"][0]["release_confirmed_ms"], 65600)
        self.assertEqual(groups["paused"]["trials"][0]["release_confirmed_ms"], 65600)
        self.assertFalse(groups["paused"]["all_pass"]["memory_pass"])

    def test_reopen_switch_and_soak_report_only_applicable_counters(self):
        reopen = fixture("reopen", 255)[0]
        reopen["metrics"] += [80] * 30
        for i in range(1, 31):
            event = dict(reopen["events"][0], name=f"open-{i}", ms=i*8000, visible=True, rendered=["main"])
            reopen["events"][-1:-1] = [event, dict(event, name=f"close-{i}", ms=i*8000 + 500)]
        reopen["events"].insert(-1, dict(name="complete", ms=248000))
        switch = timed_trial("switch")[0]
        soak = timed_trial("soak")[0]
        soak["events"][2]["frame"] = False
        paths = [self.make("reopen", memory=lambda t: 32 if t < 100 else 38, events=reopen),
                 self.make("switch", events=switch), self.make("soak", events=soak)]
        groups = {g["scenario"]: g for g in self.groups(paths)}
        self.assertFalse(groups["reopen"]["all_pass"]["growth_pass"])
        self.assertTrue(groups["reopen"]["all_pass"]["reopen_pass"])
        self.assertEqual(groups["reopen"]["trials"][0]["reopen_to_frame_p95_ms"], 80)
        self.assertTrue(groups["switch"]["all_pass"]["growth_pass"])
        self.assertEqual(groups["switch"]["trials"][0]["switch_to_playing_p95_ms"], 200)
        self.assertEqual(groups["soak"]["trials"][0]["shown_intervals"], 23)
        self.assertEqual(groups["soak"]["trials"][0]["occluded_intervals"], 1)
        self.assertEqual(groups["soak"]["trials"][0]["natural_handoffs"], 26)
        self.assertFalse(groups["soak"]["all_pass"]["visibility_pass"])
        self.assertFalse(groups["soak"]["all_trials_pass"])
        self.assertEqual(groups["soak"]["worst"]["played_s"]["value"], 7239.3)
        self.assertNotIn("change_mib", groups["soak"]["trials"][0])


if __name__ == "__main__":
    unittest.main()
