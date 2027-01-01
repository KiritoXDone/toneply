"""Offline synthetic interaction evidence. No app, clock, audio or network is required."""

from types import SimpleNamespace
import unittest

from interaction_trial import cue_distance, evaluate_interaction


def fixture():
    stats = dict(scenario="interaction", warmup_s=0, samples=160, footprint_p95_mib=62, cpu_avg_pct=2.8)
    rows = [SimpleNamespace(time=i) for i in range(161)]
    frames = [dict(kind="auto", line=i, ms=500+4500*i, intervals=[10.0]*68+[15, 25]) for i in range(1, 13)]
    frames.extend(dict(kind="return", line=12+i//4, ms=55520+1000*i, intervals=[20.0]*35) for i in range(12))
    seeks = []
    for i in range(40):
        line = 2 + i*23 % 51
        target = line*4.5 + (0, 1.5, .04, 2.5)[i % 4]
        issued = 67500 + i*1650
        # Immediate echo, early tick, stale old location, another echo, tiny
        # advance. None qualifies until the 200 ms sample.
        points = [(0, 0), (5, .1), (15, 25), (25, 0), (40, .01), (200, .2),
                  (450, .45), (700, .7), (950, .95), (1200, 1.2)]
        seeks.append(dict(index=i, target=target, issued=issued, ui=issued+12.5, aligned=issued+216,
                          line=line, word=(0, 3, 0, 5)[i % 4], translated=True,
                          samples=[dict(ms=issued+t, at=target+delta) for t, delta in points]))
        if i % 4 == 3:
            first = (line + 17) % 55
            seeks[-1]["previous"] = dict(issued=issued-80, target=first*4.5, line=first)
    main = dict(phase="playing", generation=0, lifecycle="inactive", visible=True, windows=["main"], rendered=["main"])
    events = [dict(main, name="settled", ms=1000, at=.5), dict(main, name="complete", ms=134000, at=148.65),
              dict(main, name="quit", ms=160000, at=174.65)]
    data = dict(scenario="interaction", muted=True, offline=True, duration=270.0016, lyrics=60, translations=60,
                reducedMotion=False, failures=0, failureAt="", problem="", diskError="", calibration=[8.0]*30+[12.0]*30,
                frames=frames, seeks=seeks, events=events)
    return data, rows, stats


class InteractionTests(unittest.TestCase):
    def test_ignores_echo_stale_and_early_ticks_then_times_three_distinct_ui_stages(self):
        result = evaluate_interaction(*fixture())
        self.assertEqual(result["footprint_p95_mib"], 62)
        self.assertEqual(result["cpu_avg_pct"], 2.8)
        self.assertEqual(result["seek_count"], 40)
        self.assertEqual(result["seek_ui_p95_ms"], 12.5)
        self.assertEqual(result["seek_confirm_p95_ms"], 200)
        self.assertEqual(result["seek_align_p95_ms"], 16)
        self.assertEqual(result["cue_error_p95_ms"], 0)
        self.assertTrue(result["cue_pass"])

    def test_rapid_seeks_need_an_observed_initial_change_near_the_second_request(self):
        for change in ("missing", "wrong target", "no change", "too late", "unexpected"):
            with self.subTest(change=change):
                data, rows, stats = fixture()
                seek = data["seeks"][3]
                if change == "missing":
                    del seek["previous"]
                elif change == "wrong target":
                    seek["previous"]["target"] += 1
                elif change == "no change":
                    seek["previous"]["line"] = seek["line"]
                elif change == "too late":
                    seek["previous"]["issued"] -= 180
                else:
                    data["seeks"][2]["previous"] = seek["previous"]
                with self.assertRaisesRegex(ValueError, "preliminary seek"):
                    evaluate_interaction(data, rows, stats)

    def test_slow_callback_threshold_is_strict_and_groups_keep_independent_intervals(self):
        data, rows, stats = fixture()
        data["reducedMotion"] = True
        data["monitor"] = [{"dropped": 999}]  # Does not measure our application callback timing.
        result = evaluate_interaction(data, rows, stats)
        self.assertEqual(result["callback_period_ms"], 10)
        self.assertEqual(result["auto_callback_p95_ms"], 10)
        self.assertEqual(result["auto_callback_max_ms"], 25)
        self.assertEqual(result["auto_slow_callback_pct"], 1.4286)
        self.assertEqual(result["return_callback_p95_ms"], 20)
        self.assertEqual(result["return_callback_max_ms"], 20)
        self.assertEqual(result["return_slow_callback_pct"], 100)

    def test_latency_percentiles_use_the_38th_rank_of_all_40_seeks(self):
        data, rows, stats = fixture()
        for i, seek in enumerate(data["seeks"]):
            seek["ui"] = seek["issued"] + 10 + i
            seek["aligned"] = seek["issued"] + 200 + i + 5 + i
            for sample in seek["samples"][5:]:
                sample["ms"] += i
        result = evaluate_interaction(data, rows, stats)
        self.assertEqual(result["seek_ui_p95_ms"], 47)
        self.assertEqual(result["seek_confirm_p95_ms"], 237)
        self.assertEqual(result["seek_align_p95_ms"], 42)

    def test_exactly_three_advances_over_900ms_suffice_even_when_confirmation_precedes_ui(self):
        data, rows, stats = fixture()
        for seek in data["seeks"]:
            seek["ui"] = seek["issued"] + 220
            seek["aligned"] = seek["ui"]
            seek["samples"] = seek["samples"][:8] + [
                dict(ms=seek["issued"] + 1100, at=seek["target"] + 1.1)]
        result = evaluate_interaction(data, rows, stats)
        self.assertEqual(result["seek_confirm_p95_ms"], 200)
        self.assertEqual(result["seek_align_p95_ms"], 20)

    def test_uses_the_confirmed_media_position_and_nearest_rank_for_the_100ms_limit(self):
        data, rows, stats = fixture()
        # Two errors are above rank 38 of 40. The third error decides P95.
        for i in (0, 4):
            data["seeks"][i]["word"] = 2
        self.assertEqual(evaluate_interaction(data, rows, stats)["cue_error_p95_ms"], 0)
        seek = data["seeks"][8]
        seek["word"] = 1
        seek["samples"][5].update(ms=seek["issued"]+400, at=seek["target"]+.4)
        seek["aligned"] = seek["issued"]+417
        for sample in seek["samples"][6:]:
            sample["ms"] += 200
            sample["at"] += .2
        result = evaluate_interaction(data, rows, stats)
        self.assertEqual(result["cue_error_p95_ms"], 100)
        self.assertTrue(result["cue_pass"])
        seek["samples"][5]["at"] -= .001
        result = evaluate_interaction(data, rows, stats)
        self.assertEqual(result["cue_error_p95_ms"], 101)
        self.assertFalse(result["cue_pass"])

    def test_eighth_word_extends_to_the_next_line(self):
        final = dict(line=2, word=7, translated=True)
        self.assertEqual(cue_distance(final, 13.4), 0)
        self.assertAlmostEqual(cue_distance(final, 13.57), 70)
        self.assertAlmostEqual(cue_distance(dict(final, line=3, word=0), 13.4), 100)

    def test_early_samples_alone_or_repeated_positions_cannot_prove_a_seek(self):
        for clock in ("echo", "late confirmation", "too few advances", "short", "duplicate time"):
            data, rows, stats = fixture()
            seek = data["seeks"][3]
            samples = seek["samples"]
            if clock == "echo":
                for sample in samples:
                    sample["at"] = seek["target"]
            elif clock == "late confirmation":
                samples[5]["at"] = seek["target"]
            elif clock == "too few advances":
                for sample in samples[6:9]:
                    sample["at"] = samples[5]["at"]
            elif clock == "short":
                samples.pop()
            else:
                for sample in samples[6:9]:
                    sample["ms"] = samples[-1]["ms"]
            with self.subTest(clock=clock), self.assertRaises(ValueError):
                evaluate_interaction(data, rows, stats)

    def test_rejects_rollback_old_position_and_reordered_samples_after_confirmation(self):
        for change in (dict(at=9.049), dict(at=79.1), dict(ms=67501), dict(at=float("nan"))):
            data, rows, stats = fixture()
            data["seeks"][0]["samples"][6].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                evaluate_interaction(data, rows, stats)
        data, rows, stats = fixture()
        data["seeks"][0]["samples"][6]["at"] = 9.05  # exactly 150 ms behind
        self.assertTrue(evaluate_interaction(data, rows, stats)["cue_pass"])

    def test_rejects_wrong_targets_incomplete_seeks_and_unobservable_alignment(self):
        for change in (dict(index=4), dict(target=47.54), dict(translated=False), dict(word=8), dict(line=-1),
                       dict(ui=0), dict(aligned=72600), dict(aligned=float("inf")), dict(issued=67600)):
            data, rows, stats = fixture()
            data["seeks"][3].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                evaluate_interaction(data, rows, stats)
        data, rows, stats = fixture()
        data["seeks"].pop()
        with self.assertRaisesRegex(ValueError, "40"):
            evaluate_interaction(data, rows, stats)

    def test_each_span_needs_real_intervals_a_complete_window_and_the_expected_transition(self):
        for index, fault in [(0, dict(intervals=[10]*69)), (23, dict(intervals=[20]*34)),
                             (0, dict(intervals=[0, 710])), (20, dict(intervals=[float("nan")])),
                             (2, dict(kind="return")), (11, dict(line=10)), (3, dict(ms=14510)),
                             (12, dict(ms=55100)), (23, dict(ms=67500))]:
            data, rows, stats = fixture()
            data["frames"][index].update(fault)
            with self.subTest(index=index, fault=fault), self.assertRaises(ValueError):
                evaluate_interaction(data, rows, stats)
        for calibration in ([10]*59, [10]*59+[False], [90]*60):
            data, rows, stats = fixture()
            with self.subTest(calibration=calibration[-1]), self.assertRaises(ValueError):
                evaluate_interaction(dict(data, calibration=calibration), rows, stats)

    def test_rejects_partial_sampling_lost_visibility_or_interrupted_media(self):
        data, rows, stats = fixture()
        for changes in [dict(warmup_s=1), dict(samples=159), dict(scenario="switch")]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                evaluate_interaction(data, rows, {**stats, **changes})
        for changes in [dict(muted=False), dict(offline=False), dict(lyrics=59), dict(translations=59),
                        dict(duration=30), dict(failures=1), dict(failureAt="return-3"), dict(problem="failed"),
                        dict(diskError="save failed"), dict(reducedMotion=1), dict(events=data["events"][:-1])]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                evaluate_interaction({**data, **changes}, rows, stats)
        for change in (dict(phase="paused"), dict(generation=1), dict(rendered=[]), dict(visible=False),
                       dict(windows=["main", "mini"]), dict(lifecycle="background"), dict(ms=157000), dict(at=147)):
            data, rows, stats = fixture()
            data["events"][-1].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                evaluate_interaction(data, rows, stats)


if __name__ == "__main__":
    unittest.main()
