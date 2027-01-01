"""Exercise the archive with synthetic event logs and counters, with no desktop or network."""

import hashlib
import json
import os
import shutil
import tempfile
import unittest
import zipfile
from pathlib import Path

import evidence
import report
import test_report
from test_interaction_trial import fixture as interaction
from test_latency_trial import fixture as latency
from test_trial import fixture, timed_trial

ENVIRONMENT = """2026-12-01T00:00:00Z
ProductName:\t\tmacOS
ProductVersion:\t\t15.5
BuildVersion:\t\t24F74
hw.model: Mac14,7
hw.logicalcpu: 8
hw.memsize: 17179869184
machdep.cpu.brand_string: Apple M2
"""


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.output = self.base / "evidence.zip"
        self.root = self.base / "results"
        self.root.mkdir()
        # Use the raw-data fixtures of the actual re-computation tests.
        self.samples = test_report.ReportTests()
        self.samples.root = self.root
        self.samples.serial = 0

    def make(self, scenario="background", **opts):
        path = self.samples.make(scenario, **opts)
        env = path / "environment.txt"
        env.write_text(ENVIRONMENT + env.read_text())
        fmt = opts.get("fmt", "flac")
        return path.rename(self.root / f"{scenario}-{fmt}-20261201T000000-{self.samples.serial}")

    def reject(self, *paths):
        with self.assertRaises((ValueError, OSError)):
            evidence.package(paths, self.output, self.root)
        self.assertFalse(self.output.exists())

    def test_phase_trace_is_diagnostic_and_rejects_unreviewed_fields(self):
        row = dict(ms=90, fromPhase="loading", phase="waiting", native="playing",
                   at=0, generation=0, engine=2, intended=True)
        evidence.screen("events.json", json.dumps(dict(phaseTrace=[row])).encode())
        for edit in (dict(phase="a private message"), dict(extra=7)):
            with self.subTest(edit=edit), self.assertRaises(ValueError):
                evidence.screen("events.json", json.dumps(dict(phaseTrace=[{**row, **edit}])).encode())

    def test_only_raw_measurements_round_trip_including_missed_targets(self):
        native = self.make(memory=40)
        steps = (("home", "home"), ("chart", "collection"), ("search", "search"))
        events = [dict(name=name, page=page, ms=i * 5000, windows=["main"], rendered=["main"],
                       visible=True, lifecycle="active", charts=9, picks=12, tracks=30)
                  for i, (name, page) in enumerate(steps, 1)]
        events.extend([dict(name="settled", windows=[], ms=15100), dict(name="quit", windows=[], ms=330000)])
        catalog = self.make("catalog", events=dict(
            scenario="catalog", muted=True, plays=0, failures=0, problem="", diskError="", events=events,
            sizes=[dict(requested=n, width=n, height=n) for n in (400, 120)]))
        (native / "result.json").write_text('{"memory_pass":true}')
        (native / "debug.log").write_text("private log")
        (native / "extra.csv").write_text("unreviewed data")
        self.make()  # Unselected.
        evidence.package([catalog, native], self.output, self.root)
        expected = {f"results/{d.name}/{file}": (d / file).read_bytes() for d in (native, catalog)
                    for file in ("environment.txt", "build.sha256", "assets.sha256", "events.json", "processes.csv")}
        with zipfile.ZipFile(self.output) as archive:
            self.assertEqual(sorted(archive.namelist()), sorted([*expected, "MANIFEST.json"]))
            manifest = json.loads(archive.read("MANIFEST.json"))
            self.assertEqual(manifest["recompute"], "python3 -B tools/report.py --root ./results ./results/*")
            self.assertEqual(manifest["files"], {k: hashlib.sha256(v).hexdigest() for k, v in expected.items()})
            for name, data in expected.items():
                self.assertEqual(archive.read(name), data)
            archive.extractall(self.base / "extracted")
        root = self.base / "extracted" / "results"
        result = report.collect(sorted(root.iterdir()), root)
        self.assertEqual(result, report.collect([native, catalog], self.root))
        self.assertFalse(result["groups"][0]["all_pass"]["memory_pass"])
        self.assertEqual(result["groups"][1]["trials"][0]["browsing_peak_mib"], 32)
        for original, saved in zip(result["groups"], manifest["groups"]):
            for key in ("scenario", "format", "build_sha256", "assets_sha256"):
                self.assertEqual(saved[key], original[key])
            self.assertEqual(saved["trials"], [t["trial"] for t in original["trials"]])
        other = self.base / "repeat.zip"
        evidence.package([native, catalog], other, self.root)
        self.assertEqual(other.read_bytes(), self.output.read_bytes())

    def test_complete_baseline_soak_interaction_and_latency_traces_are_shareable(self):
        host = fixture("host")[0]
        host.update(starts=0, samples=0, duration=0)
        for event in host["events"]:
            event.update(phase="none", at=0)
        trace = interaction()[0]
        trace["monitor"] = [{"ms": 1000, "hz": None, "dropped": 0}]
        data = [host, timed_trial("soak")[0], trace, latency()[0], latency(True)[0]]
        paths = [self.make(d["scenario"], events=d) for d in data]
        evidence.package(paths, self.output, self.root)
        with zipfile.ZipFile(self.output) as archive:
            self.assertEqual(len(json.loads(archive.read("MANIFEST.json"))["groups"]), len(data))

    def test_one_failed_short_or_duplicate_trial_blocks_publication(self):
        good = self.make()
        failed = self.make(events={**fixture("background")[0], "failures": 1})
        short, duplicate = self.make(), self.make()
        csv = short / "processes.csv"
        csv.write_text("\n".join(csv.read_text().splitlines()[:-1]))
        shutil.copyfile(good / csv.name, duplicate / csv.name)
        for bad in (failed, short, duplicate):
            with self.subTest(directory=bad.name):
                self.reject(good, bad)
        self.assertEqual(list(self.base.iterdir()), [self.root])

    def test_reject_free_text_sensitive_keys_and_unknown_columns(self):
        trial = self.make()
        for filename, before, after in (
            ("environment.txt", "Mac14,7", "example.local"),
            ("environment.txt", "Apple M2", "Apple M2\nSerialNumber: SN000000"),
            ("environment.txt", "macOS", "macOS\nusername: testuser"),
            ("events.json", '"phase": "playing"', '"phase": "/Users/example/Private.flac"'),
            ("events.json", '"generation": 0', '"access_token": 42'),
            ("events.json", '"lyrics": 60', '"lyrics": 60, "diagnostic": true'),
            ("events.json", '"line": 0', '"line": 0, "line": 1'),
            ("processes.csv", "scenario,", "account,scenario,"),
            ("assets.sha256", "assets/FirstPlay/tide.png", "assets/FirstPlay/Personal.png"),
        ):
            with self.subTest(field=after):
                path = trial / filename
                source = path.read_text()
                self.assertIn(before, source)
                path.write_text(source.replace(before, after, 1))
                self.reject(trial)
                path.write_text(source)

    def test_only_canonical_direct_children_and_unlinked_files(self):
        trial = self.make()
        alias = self.base / "alias"
        alias.symlink_to(self.root, target_is_directory=True)
        self.reject(alias / trial.name)
        linked = self.root / "background-flac-20261201T000000-80"
        linked.symlink_to(trial, target_is_directory=True)
        self.reject(linked)
        self.reject(trial.rename(self.base / trial.name))
        path = self.base / trial.name
        self.reject(path.rename(self.root / "personal-name"))
        wrong = self.root / "foreground-flac-20261201T000000-4"
        self.reject((self.root / "personal-name").rename(wrong))
        wrong.rename(trial)
        saved = (trial / "events.json").rename(self.base / "original.json")
        (trial / "events.json").symlink_to(saved)
        self.reject(trial)
        (trial / "events.json").unlink()
        os.link(saved, trial / "events.json")
        self.reject(trial)

    def test_legacy_measurements_cannot_enter_a_native_archive(self):
        good = self.make()
        legacy = self.make().rename(self.root / "web-background-pcm-20261201T000000-2")
        self.reject(good, legacy)
        self.reject(good, legacy.rename(self.root / "background-pcm-20261201T000000-2"))

    def test_never_replace_or_publish_inside_original_trials(self):
        trial = self.make()
        self.output.write_bytes(b"keep")
        with self.assertRaises(ValueError):
            evidence.package([trial], self.output, self.root)
        self.assertEqual(self.output.read_bytes(), b"keep")
        for dest in (self.root / "out.zip", trial / "out.zip", self.base / "file.txt"):
            with self.assertRaises(ValueError):
                evidence.package([trial], dest, self.root)
            self.assertFalse(dest.exists())


if __name__ == "__main__":
    unittest.main()
