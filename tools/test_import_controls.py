"""Check the ordering and clocks behind the large-library response report."""
from pathlib import Path
import runpy
import unittest

probe = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/measure-import-controls.py"))
analyze = probe["analyze"]
analyze_queue = probe["analyze_queue"]


def actions():
    samples = []
    stats = batches = 0
    for device in ("space", "button"):
        for block in range(5):
            for loaded in ((False, True) if block % 2 == 0 else (True, False)):
                if loaded:
                    stats += 150000
                    batches += 1
                for i in range(10):
                    after = stats + (50 if loaded else 0)
                    samples.append(dict(input=device, round=block, loaded=loaded, action=("play", "pause")[i % 2],
                                        before=stats, after=after, batches=batches,
                                        ms=block * 10 + i, handler_ms=.05, frame_ms=1, dispatch_ms=0,
                                        command_frame_ms=1, state_ms=200, confirmed_ms=250, advance_ms=250 if i % 2 == 0 else 0))
                    stats = after
    return samples


def queue():
    return dict(tracks=50000, shuffled=49999, serialized_keys=0, bytes=500,
                prepare_calls=0, selection_calls=0, encoding=list(range(1, 21)),
                samples=[dict(index=49999-(i+2)*41, handler_ms=i+1, settled_ms=i+2) for i in range(50)])


class ImportControlsTests(unittest.TestCase):
    def test_alternating_baselines_use_nearest_rank_for_each_action(self):
        summary = analyze(actions())
        self.assertEqual(summary["space"]["scan_play"]["ms"], dict(count=25, p50=24, p95=46, max=48))
        self.assertEqual(summary["space"]["idle_pause"]["ms"]["p95"], 47)
        self.assertEqual(summary["button"]["scan_play"]["command_frame_ms"]["p95"], 1)

    def test_invalid_import_or_button_evidence_rejects_the_whole_run(self):
        for index, edit in [(0, dict(after=1)), (10, dict(after=150000)), (19, dict(before=0)),
                            (10, dict(batches=0)), (20, dict(batches=0)), (3, dict(round=False)),
                            (11, dict(loaded=1)), (2, dict(ms=float("nan"))), (4, dict(handler_ms=2)),
                            (12, dict(frame_ms=False)), (90, dict(action="pause")),
                            (2, dict(dispatch_ms=-1, command_frame_ms=0)), (0, dict(dispatch_ms=True)),
                            (0, dict(dispatch_ms=5, command_frame_ms=6)), (4, dict(command_frame_ms=2)),
                            (4, dict(confirmed_ms=.5)), (4, dict(advance_ms=0)), (5, dict(advance_ms=3)),
                            (104, dict(state_ms=.5)), (119, dict(state_ms=251)), (100, dict(input="space"))]:
            samples = actions()
            samples[index].update(edit)
            with self.subTest(index=index, edit=edit), self.assertRaises(ValueError):
                analyze(samples)
        with self.assertRaises(ValueError):
            analyze(actions()[:-1])

    def test_queue_keeps_before_and_after_results_independent(self):
        for saved in (0, 49999):
            data = dict(queue(), serialized_keys=saved)
            summary = analyze_queue(data)
            self.assertEqual(summary["encode_ms"]["p95"], 19)
            self.assertEqual(summary["handler_ms"]["p95"], 48)

    def test_queue_rejects_wrong_positions_and_inconsistent_samples(self):
        for edit in [dict(shuffled=50000), dict(bytes=0), dict(prepare_calls=True),
                     dict(encoding=[1] * 19), dict(serialized_keys=50000)]:
            with self.subTest(edit=edit), self.assertRaises(ValueError):
                analyze_queue(dict(queue(), **edit))
        for edit in [dict(index=50000), dict(settled_ms=0), dict(handler_ms=-.1)]:
            data = queue()
            data["samples"][0].update(edit)
            with self.subTest(edit=edit), self.assertRaises(ValueError):
                analyze_queue(data)
