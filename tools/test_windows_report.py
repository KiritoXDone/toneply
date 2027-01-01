"""Cross-check the archived Windows capture and reject incomplete evidence."""
import json
from pathlib import Path
import unittest

from windows_report import analyze, BANDS, check_resume


CAPTURE = Path(__file__).resolve().parents[1] / "docs/measurements/windows-x64-0.1.0.json"


class WindowsReportTests(unittest.TestCase):
    def setUp(self):
        self.data = json.loads(CAPTURE.read_bytes())
        self.run = self.data["rounds"][0]

    def test_recompute_all_three_rounds_from_process_samples(self):
        table, latencies = analyze(self.data)
        self.assertEqual(list(table), list(BANDS))
        self.assertTrue(all(len(rows) == 3 for rows in table.values()))
        self.assertEqual(len(latencies), 3)
        self.assertTrue(all(value > 0 for value in latencies))

    def test_does_not_trust_recorded_percentiles(self):
        self.run["measurements"][0]["privateBytesP95MiB"] += .02
        with self.assertRaisesRegex(ValueError, "inconsistent privateBytesP95MiB"):
            analyze(self.data)

    def test_rejects_missing_process_sample(self):
        del self.run["samples"][20]
        with self.assertRaisesRegex(ValueError, "gap"):
            analyze(self.data)

    def test_rejects_reused_round(self):
        self.data["rounds"][1]["samples"] = self.run["samples"]
        with self.assertRaisesRegex(ValueError, "duplicated round"):
            analyze(self.data)

    def test_rejects_a_player_that_stayed_alive(self):
        released = next(event for event in self.run["media"]["events"] if event["name"] == "released")
        released["player"] = True
        with self.assertRaisesRegex(ValueError, "player state"):
            analyze(self.data)

    def test_rejects_echoes_as_resume_evidence(self):
        resume = self.run["media"]["resume"]
        for tick in resume["ticks"]:
            tick["nativeTime"] = resume["held"]
        with self.assertRaisesRegex(ValueError, "sustained progress"):
            check_resume(self.run["media"])

    def test_rejects_a_reported_latency_not_tied_to_an_event(self):
        self.run["media"]["resume"]["latencyMs"] -= 1
        with self.assertRaisesRegex(ValueError, "first advancing tick"):
            analyze(self.data)
