"""Synthetic progress callbacks and process clocks. No desktop or media access."""

from types import SimpleNamespace
import unittest

from latency_trial import evaluate_latency


def fixture(resume=False, p95=500):
    seconds = 2070 if resume else 100
    scenario = "resume-latency" if resume else "start-latency"
    stats = dict(scenario=scenario, warmup_s=0, samples=seconds, footprint_p95_mib=45)
    rows = [SimpleNamespace(time=i) for i in range(seconds + 1)]
    report = dict(scenario=scenario, muted=True, volume=0, offline=True, duration=270.001,
                  failures=0, failureAt="", problem="", diskError="", attempts=[])
    engine, generation = 1, 0

    def point(name, ms, at, phase, native, main=False):
        return dict(name=name, ms=ms, at=at, phase=phase, intended=phase != "paused",
                    generation=generation, engine=engine, native=native, playerPresent=native != "none", attached=False,
                    lifecycle="inactive" if main else "background", visible=main,
                    windows=["main"] if main else [], rendered=["main"] if main else [])

    def play(index, before, delay):
        nonlocal engine, generation
        prime = index < 0
        run = dict(index=index, target=0)
        if resume and not prime:
            target = run["target"] = before["at"] + .02
            run["paused"] = point("paused", before["ms"] + 40, target, "paused", "paused")
            engine += 1
            before = run["released"] = point("released", before["ms"] + 64040, target, "paused", "none")
        if not resume:
            generation += 1
            engine += 1
        engine += 1
        issued = run["issued"] = before["ms"] + 30
        target = run["target"]
        run["opened"] = point("opened", issued + 1, target, "loading", "idle", prime)
        run["firstMs"] = issued + delay
        # Echoes, including a slightly rounded clock, may have a playing state.
        ticks = [(3, 0)]
        if target:
            ticks += [(8, .02), (28, .005)]
        advance = min(.1, delay / 2000)
        ticks += [(delay + i * 250, advance + i * .25) for i in range(5)]
        run["samples"] = [dict(ms=issued + ms, at=target + at, phase="playing",
                               native="playing", engine=engine) for ms, at in ticks]
        last = run["samples"][-1]
        run["done"] = point("done", last["ms"] + 1, last["at"], "playing", "playing", prime)
        return run

    main = point("main", 500, 0, "paused", "none", True)
    if resume:
        prime = report["prime"] = play(-1, main, 1200)
        done = prime["done"]
        prev = point("settled", done["ms"] + 40, done["at"], "playing", "playing")
    else:
        prev = point("settled", 550, 0, "paused", "none")
    report["events"] = [main, prev]
    for index, latency in enumerate([10] + [125] * 14 + [300] * 13 + [p95, 912]):
        run = play(index, prev, max(40, latency) if resume else latency)
        report["attempts"].append(run)
        prev = run["done"]
    complete = point("complete", prev["ms"] + 20, prev["at"], "playing", "playing")
    end = point("quit", seconds * 1000, complete["at"] + seconds - complete["ms"] / 1000,
                "playing", "playing")
    report["events"].extend((complete, end))
    return report, rows, stats


class LatencyTests(unittest.TestCase):
    def test_nearest_rank_excludes_visible_prime_and_seek_echoes(self):
        for resume in (False, True):
            with self.subTest(resume=resume):
                result = evaluate_latency(*fixture(resume))
                self.assertEqual(result["footprint_p95_mib"], 45)
                self.assertEqual(result["latency_count"], 30)
                self.assertEqual(result["initial_progress_p50_ms"], 125)
                self.assertEqual(result["initial_progress_p95_ms"], 500)
                self.assertEqual(result["initial_progress_max_ms"], 912)
                self.assertTrue(result["progress_pass"])
                self.assertFalse(evaluate_latency(*fixture(resume, 500.00004))["progress_pass"])

    def test_requires_untrimmed_ordered_process_clock_and_matching_end(self):
        for change in ("short", "shifted", "warmup", "swapped", "wrong scenario", "quit"):
            with self.subTest(change=change):
                report, rows, stats = fixture()
                if change == "short":
                    rows.pop()
                elif change == "shifted":
                    rows[50].time += .26
                elif change == "warmup":
                    stats["warmup_s"] = 1
                elif change == "swapped":
                    rows[5], rows[6] = rows[6], rows[5]
                elif change == "wrong scenario":
                    stats["scenario"] = "resume-latency"
                else:
                    report["events"][-1]["ms"] -= 3000
                    report["events"][-1]["at"] -= 3
                with self.assertRaises(ValueError):
                    evaluate_latency(report, rows, stats)

    def test_rejects_interruption_wrong_generation_and_incomplete_background_run(self):
        for mutate in (
            lambda r: r.update(offline=False), lambda r: r.update(volume=True),
            lambda r: r.update(failureAt="unexpected window"), lambda r: r.update(duration=66.5),
            lambda r: r["events"][0].update(lifecycle="background"),
            lambda r: r["events"][1].update(windows=["main"]),
            lambda r: r["events"][-1].update(at=0), lambda r: r["events"].pop(2),
            lambda r: r["attempts"].pop(), lambda r: r["attempts"].reverse(),
            lambda r: r["attempts"][1].update(issued=r["attempts"][0]["done"]["ms"] - 1),
            lambda r: r["attempts"][2]["opened"].update(engine=5),
            lambda r: r["attempts"][2]["done"].update(generation=2),
            lambda r: r["attempts"][5]["done"].update(rendered=["mini"]),
            lambda r: r["attempts"][8]["done"].update(intended=False),
            lambda r: r.update(prime={}),
        ):
            with self.subTest(line=mutate.__code__.co_firstlineno):
                report, rows, stats = fixture()
                mutate(report)
                with self.assertRaises(ValueError):
                    evaluate_latency(report, rows, stats)

    def test_rejects_invalid_callbacks_or_an_invented_first_time(self):
        for mutate in (
            lambda a: a["opened"].update(attached=True),
            lambda a: a["opened"].update(playerPresent=False),
            lambda a: a["done"].pop("playerPresent"),
            lambda a: a.update(firstMs=a["samples"][0]["ms"]),
            lambda a: a.update(firstMs=a["samples"][-2]["ms"]),
            lambda a: a["samples"].reverse(), lambda a: a["samples"].pop(),
            lambda a: a["samples"][2].update(engine=1),
            lambda a: a["samples"][3].update(native="paused"),
            lambda a: a["samples"][1].update(at=float("nan")),
            lambda a: a["samples"][2].update(ms=float("inf")),
            lambda a: a["samples"][2].update(ms=True),
            lambda a: a["samples"][3].update(at=0),
            lambda a: a["samples"][2].update(at=10),
            lambda a: a["samples"][-1].update(ms=a["done"]["ms"] + 1),
            lambda a: a.update(samples=[a["samples"][1]] * 8),
        ):
            with self.subTest(line=mutate.__code__.co_firstlineno):
                report, rows, stats = fixture()
                mutate(report["attempts"][0])
                with self.assertRaises(ValueError):
                    evaluate_latency(report, rows, stats)

    def test_resume_requires_full_pause_disposal_and_preserved_nonzero_cursor(self):
        for mutate in (
            lambda a: a.pop("released"), lambda a: a["paused"].update(native="playing"),
            lambda a: a["released"].update(ms=a["paused"]["ms"] + 60000),
            lambda a: a["released"].update(native="paused"),
            lambda a: a["released"].update(attached=True),
            lambda a: a["released"].update(playerPresent=True),
            lambda a: a["released"].update(at=a["paused"]["at"] + .01),
            lambda a: a["released"].update(engine=a["paused"]["engine"]),
            lambda a: a.update(target=0), lambda a: a["opened"].update(at=0),
            lambda a: a["samples"][0].update(at=0),
            lambda a: a.update(firstMs=a["samples"][1]["ms"]),
            lambda a: a.update(firstMs=a["samples"][2]["ms"]),
        ):
            with self.subTest(line=mutate.__code__.co_firstlineno):
                report, rows, stats = fixture(True)
                mutate(report["attempts"][14])
                with self.assertRaises(ValueError):
                    evaluate_latency(report, rows, stats)


if __name__ == "__main__":
    unittest.main()
