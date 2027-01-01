"""Verify the archived large-library run through its public command."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
CAPTURE = ROOT / "docs/measurements/mac-library.json"


@unittest.skipUnless(shutil.which("sh") and shutil.which("python3"), "requires the shell probe")
class LibraryReportTests(unittest.TestCase):
    def setUp(self):
        self.data = json.loads(CAPTURE.read_bytes())
        self.layout = self.data["runs"][1]["list"]

    def verify(self, error=None):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "capture.json"
            path.write_text(json.dumps(self.data), encoding="utf-8")
            run = subprocess.run(["sh", "scripts/measure-library.sh", "--verify", str(path)],
                                 cwd=ROOT, capture_output=True, text=True, timeout=15)
        if error is None:
            self.assertEqual(run.returncode, 0, run.stderr)
        else:
            self.assertNotEqual(run.returncode, 0)
            self.assertIn(error, run.stderr)

    def test_fifty_first_rows_exclude_six_setup_samples(self):
        self.verify()
        for run in self.data["runs"]:
            rows = run["list"]
            self.assertEqual(len(rows["samples"]), 56)
            elapsed = sorted(row["query_frame_ms"] for row in rows["samples"][6:])
            self.assertEqual(rows["queries"], dict(count=50, p95_ms=elapsed[47], max_ms=elapsed[-1]))

    def test_rejects_a_query_summary_that_omits_the_filter(self):
        self.layout["queries"]["p95_ms"] = 0
        self.verify("Inconsistent raw samples")

    def test_rejects_the_previous_cells_layout(self):
        rows = self.layout["samples"]
        rows[12]["row_width"] = rows[11]["row_width"]
        self.verify("List layout")

    def test_rejects_an_early_frame(self):
        row = self.layout["samples"][-1]
        row["query_frame_ms"] = row["frame_ms"] - .01
        self.verify("List layout")

    def test_rejects_a_truncated_after_reset_window(self):
        self.data["index"]["samples"]["after"] = self.data["index"]["samples"]["after"][:4]
        self.verify("Missing search cache samples")
