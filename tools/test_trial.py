import unittest
from types import SimpleNamespace

from summarize import MIB
from trial import evaluate


def fixture(scenario, duration=247):
    win = {"foreground": "main", "lyrics": "lyrics"}.get(scenario)
    windows = [win] if win else []
    info = dict(phase="playing", windows=windows, rendered=windows, generation=0, visible=bool(win),
                line=0, lifecycle="inactive" if win else "background")
    report = dict(scenario=scenario, muted=True, failures=0, samples=800, discontinuities=0,
                  viewport=dict(width=1230, height=798, scale=2, hz=144),
                  metrics=[435], starts=1, longestGap=260, lyrics=60, duration=270.002,
                  events=[dict(info, name="settled", ms=1600, at=1),
                          dict(info, name="quit", ms=duration*1000, at=duration-.6)])
    frames = [SimpleNamespace(time=t, footprint=MIB*24) for t in range(duration+1)]
    stats = dict(scenario=scenario, warmup_s=67, samples=180, footprint_p95_mib=36, cpu_avg_pct=.6)
    return report, frames, stats


def timed_trial(scenario, reload_ms=350):
    seconds = {"paused": 309, "long-pause": 1929, "switch": 360, "soak": 7250}[scenario]
    data, rows, stats = fixture(scenario, seconds)
    events = data["events"]
    settled, end = events
    events.insert(0, dict(settled, name="playing", ms=1300, at=.75, windows=["main"], rendered=["main"]))
    stats.update(warmup_s=0, samples=seconds)
    if scenario in ("paused", "long-pause"):
        stats.update(warmup_s=129, samples=seconds-129, footprint_p95_mib=24, cpu_avg_pct=.02)
        data["samples"] = 3
        settled["phase"] = "paused"
        end.update(phase="paused", at=settled["at"])
        events.insert(-1, dict(settled, name="visibility", ms=1700))
        events.insert(-1, dict(settled, name="released", ms=65600))
    elif scenario == "switch":
        data.update(metrics=data["metrics"] + [200]*500, starts=501)
        for n, t in ((100, 33), (500, 171)):
            events.insert(-1, dict(settled, name=f"switch-{n}", ms=t*1000, generation=n, at=.1))
        events.insert(-1, dict(settled, name="complete", ms=184000, generation=500, at=13.1))
        end.update(generation=500, at=189.1)
    else:
        # A 250 ms progress cadence and a variable pause between fixtures.
        # The handoff gap includes two 250 ms edges, unlike a same-track gap.
        period = 270000 + reload_ms
        data.update(duration=270, starts=27, samples=28960, handoffs=[
            {"generation": i, "ms": 600 + period*i + 250, "from": 269.75, "to": .25, "gap": 500 + reload_ms}
            for i in range(1, 27)])

        def position(ms):
            generation, at = divmod(ms - 600, period)
            return dict(ms=ms, at=at/1000, generation=generation)

        for i in range(1, 25):
            close = settled["ms"] + i*300000
            win = "lyrics" if i % 2 else "main"
            events.insert(-1, dict(settled, name=f"show-{i}", lifecycle="inactive", frame=True,
                                   rendered=[win], windows=[win], **position(close-14000)))
            events.insert(-1, dict(settled, name=f"interval-{i}", **position(close+200)))
        end.update(position(end["ms"]))
    return data, rows, stats


class StreamTrials(unittest.TestCase):
    def sample(self, base="background"):
        if base == "paused":
            report, rows, stats = timed_trial(base)
        else:
            report, rows, stats = fixture(base)
        stats["scenario"] = report["scenario"] = "stream-" + base
        report["stream"] = dict(resolutions=1, historyWrites=1, cloud=True, coverReady=True, synced=base != "paused", posMs=402)
        report["http"] = dict(bytes=768, size=1024, ranges=2, requests=3, steadyRequests=0, steadyBytes=0,
                              serverCpuMs=121, serverMaxRss=2*MIB)
        return report, rows, stats

    def test_network_evidence_and_matching_budgets(self):
        for base in ("background", "paused", "foreground", "lyrics"):
            row = evaluate(*self.sample(base))
            self.assertEqual(row["scenario"], "stream-" + base)
            self.assertEqual(row["memory_pass"], base != "background")
            self.assertTrue(row["cpu_pass"])
            self.assertEqual(row["transfer_pct"], 75)
            self.assertEqual(row["server_peak_rss_mib"], 2)
        self.assertEqual(evaluate(*self.sample("paused"))["release_confirmed_ms"], 65600)

    def test_silent_retries_stale_clocks_and_impossible_transfers_fail(self):
        for block, key, value in [
            ("stream", "resolutions", 2), ("stream", "historyWrites", True), ("stream", "posMs", 0),
            ("stream", "cloud", False), ("stream", "coverReady", False), ("stream", "synced", False), ("http", "ranges", 0),
            ("http", "ranges", 4), ("http", "requests", True), ("http", "size", 0),
            ("http", "steadyBytes", 800), ("http", "serverCpuMs", -2), ("http", "unknown", 0),
        ]:
            with self.subTest(field=key), self.assertRaises(ValueError):
                report, rows, stats = self.sample()
                report[block][key] = value
                evaluate(report, rows, stats)

    def test_pause_requires_actual_disposal_and_no_more_http_traffic(self):
        for fault in ("steadyRequests", "steadyBytes", "missing", "retained"):
            report, rows, stats = self.sample("paused")
            if fault == "missing":
                report["events"].pop(-2)
            elif fault == "retained":
                report["stream"]["synced"] = True
            else:
                report["http"][fault] = 1
            with self.subTest(fault=fault), self.assertRaises(ValueError):
                evaluate(report, rows, stats)


class StreamControlTests(unittest.TestCase):
    def control(self, scenario):
        paused = scenario.endswith("-paused")
        data, rows, stats = fixture(scenario, 309 if paused else 247)
        data["posMs"] = 280
        data["http"] = dict(requests=3, ranges=2, bytes=768, size=1024, steadyRequests=0, steadyBytes=0,
                            serverCpuMs=121, serverMaxRss=2*MIB, lastRequestMs=647, lastByteMs=1655)
        settled, end = data["events"]
        if "window" in scenario:
            data["events"].insert(0, dict(settled, name="window", ms=1280, windows=["main"], rendered=["main"]))
        if paused:
            stats["warmup_s"] = 129
            settled["phase"] = "paused"
            end.update(phase="none", at=0)
            data["events"][-1:-1] = [dict(settled, name="idle", ms=61280), dict(end, name="released", ms=61281)]
        return data, rows, stats

    def test_controls_are_kept_separate_from_product_targets(self):
        for scenario in ("stream-audio", "stream-tray-window", "stream-tray-window-paused"):
            report, rows, stats = self.control(scenario)
            result = evaluate(report, rows, stats)
            self.assertEqual(result["last_byte_ms"], 1655)
            self.assertEqual(result["stream_progress_ms"], 280)
            self.assertNotIn("memory_pass", result)
            self.assertNotIn("cpu_pass", result)
            for fault in (dict(starts=2), dict(samples=1), dict(posMs=0), dict(posMs=7000),
                          dict(discontinuities=1), dict(longestGap=1900), dict(stream={})):
                with self.subTest(scenario=scenario, fault=fault), self.assertRaises(ValueError):
                    evaluate({**report, **fault}, rows, stats)

    def test_controls_reject_early_close_or_missing_stream_clock(self):
        data, rows, stats = self.control("stream-tray-window")
        for k in ("lastRequestMs", "lastByteMs"):
            http = {key: value for key, value in data["http"].items() if key != k}
            with self.assertRaises(ValueError):
                evaluate({**data, "http": http}, rows, stats)
        data["events"][0]["ms"] = 350
        with self.assertRaisesRegex(ValueError, "before confirmed"):
            evaluate(data, rows, stats)
        data, rows, stats = self.control("stream-audio")
        data["events"][-1]["at"] -= 2.2
        with self.assertRaisesRegex(ValueError, "drift"):
            evaluate(data, rows, stats)

    def test_released_control_must_have_no_steady_network_activity(self):
        for change in (dict(lastByteMs=129000), dict(lastByteMs=129000, steadyBytes=20),
                       dict(lastRequestMs=130000, steadyRequests=1)):
            data, rows, stats = self.control("stream-tray-window-paused")
            data["http"].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                evaluate(data, rows, stats)


class TrialTests(unittest.TestCase):
    def test_paired_energy_requires_a_long_fixture_and_uninterrupted_playback(self):
        for name in ("audio-energy", "background-energy"):
            data, rows, stats = fixture(name, 667)
            data["duration"] = 720
            stats.update(samples=600, process_estimate_mw=1.7)
            self.assertEqual(evaluate(data, rows, stats)["process_estimate_mw"], 1.7)
            for target, key, bad in [(data, "duration", 270), (stats, "samples", 599),
                                     (data, "discontinuities", 1), (data["events"][0], "windows", ["main"])]:
                old, target[key] = target[key], bad
                with self.assertRaises(ValueError):
                    evaluate(data, rows, stats)
                target[key] = old
            del stats["process_estimate_mw"]
            with self.assertRaises(ValueError):
                evaluate(data, rows, stats)

    def test_empty_host_and_released_audio_baselines_require_a_real_window(self):
        data, rows, stats = fixture("host-window")
        data.update(starts=0, duration=0, samples=0)
        for event in data["events"]:
            event.update(phase="none", at=0)
        window = dict(data["events"][0], name="window", ms=1300, windows=["main"], rendered=["main"])
        data["events"].insert(0, window)
        self.assertEqual(evaluate(data, rows, stats)["starts"], 0)
        window["rendered"] = []
        with self.assertRaisesRegex(ValueError, "baseline window"):
            evaluate(data, rows, stats)

        data, rows, stats = fixture("tray-window-paused", 309)
        stats.update(warmup_s=129, samples=180)
        settled, end = data["events"]
        settled.update(phase="paused", at=1.1)
        end.update(phase="none", at=0)
        window.update(phase="playing", at=1, rendered=["main"])
        idle = dict(settled, name="idle", ms=61300)
        released = dict(end, name="released", ms=61301)
        data["events"] = [window, settled, idle, released, end]
        self.assertEqual(evaluate(data, rows, stats)["release_confirmed_ms"], 61301)
        for event, field, bad in [(idle, "at", 3), (idle, "ms", 3000), (released, "phase", "paused"),
                                  (end, "windows", ["main"]), (end, "phase", "playing")]:
            old, event[field] = event[field], bad
            with self.assertRaises(ValueError):
                evaluate(data, rows, stats)
            event[field] = old

    def test_catalog_requires_visible_pages_covers_and_no_playback(self):
        stats = dict(scenario="catalog", warmup_s=150, samples=180)
        frames = [SimpleNamespace(time=i, footprint=MIB*(62 if i < 15 else 34)) for i in range(331)]
        steps = (("home", "home", 5000), ("chart", "collection", 10000), ("search", "search", 15000))
        events = [dict(name=name, page=page, ms=ms, visible=True, rendered=["main"], windows=["main"],
                       lifecycle="active", charts=9, picks=12, tracks=30) for name, page, ms in steps]
        events += [dict(name="settled", windows=[], ms=15100), dict(name="quit", windows=[], ms=330000)]
        sizes = [dict(requested=n, width=n, height=n) for n in [400, 120]]
        report = dict(scenario="catalog", muted=True, plays=0, failures=0, problem="", diskError="",
                      sizes=sizes, events=events)
        self.assertEqual(evaluate(report, frames, stats)["browsing_peak_mib"], 62)
        for field, value in (("sizes", sizes[:1]), ("plays", 1), ("events", events[1:])):
            with self.subTest(field=field), self.assertRaises(ValueError):
                evaluate({**report, field: value}, frames, stats)
        events[1]["visible"] = False
        with self.assertRaisesRegex(ValueError, "hidden"):
            evaluate(report, frames, stats)

    def test_memory_and_cpu_are_independent(self):
        result = evaluate(*fixture("background"))
        self.assertFalse(result["memory_pass"])
        self.assertTrue(result["cpu_pass"])
        self.assertTrue(evaluate(*fixture("lyrics"))["memory_pass"])

    def test_reject_screen_occluded_even_for_part_of_trial(self):
        r, rows, s = fixture("foreground")
        r["events"].insert(1, dict(r["events"][0], lifecycle="background", name="visibility", ms=66000))
        with self.assertRaisesRegex(ValueError, "locked"):
            evaluate(r, rows, s)

    def test_bounded_trace_checks_restart_identity_and_order_even_with_good_totals(self):
        data, rows, stats = fixture("background")
        waiting = dict(ms=80, phase="waiting", fromPhase="none", native="loading",
                       intended=True, at=0, generation=0, engine=2)
        playing = dict(waiting, ms=330, phase="playing", fromPhase="waiting", native="playing", at=.25)
        evaluate(dict(data, phaseTrace=[waiting, playing]), rows, stats)
        reset = dict(waiting, fromPhase="playing", ms=410)
        for trace in ([], [waiting], [waiting, playing, reset, dict(playing, ms=500)],
                      [waiting, dict(playing, ms=75)], [waiting, dict(playing, engine=1)],
                      [waiting, dict(playing, engine=True)], [waiting, dict(playing, intended=False)],
                      [waiting, dict(playing, generation=-1)], [waiting, dict(playing, ms=300000)],
                      [waiting, dict(playing, fromPhase="paused")], [waiting, dict(playing, native="lost")],
                      [waiting, dict(playing, at=float("nan"))], [waiting] * 24 + [playing]):
            with self.subTest(trace=trace), self.assertRaises(ValueError):
                evaluate(dict(data, phaseTrace=trace), rows, stats)

    def test_reject_stale_or_failed_app_report(self):
        for change in [dict(muted=False), dict(failures=1), dict(problem="error"),
                       dict(scenario="paused"), dict(starts=0), dict(starts=2), dict(samples=0), dict(duration=66)]:
            r, rows, s = fixture("background")
            with self.subTest(change=change), self.assertRaises(ValueError):
                evaluate({**r, **change}, rows, s)

    def test_pause_measures_thirty_minutes_after_release(self):
        data, rows, stats = timed_trial("long-pause")
        result = evaluate(data, rows, stats)
        self.assertEqual(result["release_confirmed_ms"], 65600)
        for row in rows[-180:]:
            row.footprint += 2 * MIB
        self.assertTrue(evaluate(data, rows, stats)["growth_pass"])
        for row in rows[-180:]:
            row.footprint += MIB
        self.assertFalse(evaluate(data, rows, stats)["growth_pass"])

    def test_long_pause_medians_are_invariant_to_sampler_jitter(self):
        data, rows, stats = timed_trial("long-pause")
        for row in rows[-91:]:
            row.footprint += 4 * MIB
        for delay in (0, .003):
            for tick, row in enumerate(rows):
                row.time = tick + delay
            result = evaluate(data, rows, stats)
            self.assertEqual(result["change_mib"], 4)
            self.assertFalse(result["growth_pass"])

    def test_long_pause_requires_release_evidence_with_time_to_warm_up(self):
        for ms in (None, 60000, 69001):
            data, rows, stats = timed_trial("long-pause")
            if ms is None:
                del data["events"][-2]
            else:
                data["events"][-2]["ms"] = ms
            with self.subTest(ms=ms), self.assertRaises(ValueError):
                evaluate(data, rows, stats)

    def test_background_requires_the_same_full_window_warmup(self):
        for key, value in [("width", 920), ("height", 0), ("scale", True), ("hz", -1)]:
            data, rows, stats = fixture("background")
            data["viewport"][key] = value
            with self.subTest(field=key), self.assertRaises(ValueError):
                evaluate(data, rows, stats)

    def test_background_rejects_even_temporary_windows_or_pauses(self):
        for extra in (dict(windows=["main"]), dict(rendered=["lyrics"]), dict(phase="paused")):
            data, rows, stats = fixture("background")
            data["events"].insert(1, dict(data["events"][0], name="visibility", ms=1700, **extra))
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                evaluate(data, rows, stats)

    def test_intermediate_pause_samples_must_remain_paused_closed_and_stable(self):
        self.assertTrue(evaluate(*timed_trial("paused"))["memory_pass"])
        for scenario in ("paused", "long-pause"):
            data, rows, stats = timed_trial(scenario)
            data["events"].pop(-2)
            with self.subTest(scenario=scenario), self.assertRaises(ValueError):
                evaluate(data, rows, stats)
            for fault in (dict(phase="playing"), dict(generation=1), dict(at=3), dict(windows=["main"])):
                data, rows, stats = timed_trial(scenario)
                data["events"][2].update(fault)
                with self.subTest(scenario=scenario, fault=fault), self.assertRaises(ValueError):
                    evaluate(data, rows, stats)
            data, rows, stats = timed_trial(scenario)
            data["starts"] = 2
            with self.assertRaises(ValueError):
                evaluate(data, rows, stats)

    def test_reopen_requires_correct_cue_and_same_generation(self):
        r, rows, s = fixture("reopen", 255)
        r["metrics"] += [55] * 28 + [126, 170]
        for i in range(1, 31):
            e = dict(r["events"][0], ms=i*8000, name=f"open-{i}", rendered=["main"], visible=True)
            r["events"][-1:-1] = [e, dict(e, name=f"close-{i}", ms=e["ms"]+500)]
        r["events"].insert(-1, dict(name="complete", ms=248000))
        self.assertEqual(evaluate(r, rows, s)["reopen_to_frame_p95_ms"], 126)
        self.assertTrue(evaluate(r, rows, s)["reopen_pass"])
        r["metrics"][-2] = 150.001
        self.assertFalse(evaluate(r, rows, s)["reopen_pass"])
        r["events"][1]["generation"] = 2
        with self.assertRaisesRegex(ValueError, "reopen state"):
            evaluate(r, rows, s)

    def test_switch_count_and_matched_memory_window(self):
        data, rows, stats = timed_trial("switch")
        rows[180].footprint = 100*MIB
        result = evaluate(data, rows, stats)
        self.assertEqual(result["change_mib"], 0)
        self.assertEqual(result["switch_to_playing_p95_ms"], 200)
        for index, fault in [(2, dict(generation=99)), (2, dict(phase="paused")),
                             (3, dict(ms=33500)), (4, dict(ms=172000)), (-1, dict(generation=502)),
                             (4, dict(at=0)), (3, dict(windows=["main"]))]:
            data, rows, stats = timed_trial("switch")
            data["events"][index].update(fault)
            with self.subTest(index=index, fault=fault), self.assertRaises(ValueError):
                evaluate(data, rows, stats)
        for fault in ({"starts": 502}, {"metrics": [100]*501+[1]}, {"metrics": [100]*500+[0]},
                      {"metrics": [100]*500+[float("nan")]}):
            with self.assertRaises(ValueError):
                evaluate({**timed_trial("switch")[0], **fault}, rows, stats)

    def test_soak_accepts_regular_crossings_and_checks_visibility_separately(self):
        data, rows, stats = timed_trial("soak")
        result = evaluate(data, rows, stats)
        self.assertTrue(result["visibility_pass"])
        self.assertEqual(result["natural_handoffs"], 26)
        self.assertEqual(result["longest_handoff_ms"], 850)
        self.assertAlmostEqual(result["played_s"], 7239.3)
        for i, missing in enumerate([dict(rendered=[]), dict(line=-1), dict(lifecycle="background"), dict(frame=False)]):
            data["events"][2+i*2].update(missing)
        result = evaluate(data, rows, stats)
        self.assertFalse(result["visibility_pass"])
        self.assertEqual(result["shown_intervals"], 20)
        self.assertEqual(result["occluded_intervals"], 4)

    def test_soak_separates_expected_handoff_time_from_two_hours_of_played_media(self):
        # Neither schedule drifts within a track. Long enough cumulative gaps
        # can still leave less than two hours of actual media progression.
        result = evaluate(*timed_trial("soak", reload_ms=700))
        self.assertEqual(result["played_s"], 7230.2)
        with self.assertRaisesRegex(ValueError, "two hours"):
            evaluate(*timed_trial("soak", reload_ms=2000))

    def test_natural_transition_may_coincide_with_lifecycle_observation(self):
        data, rows, stats = timed_trial("soak")
        first = data["handoffs"][0]
        data["events"].insert(2, dict(data["events"][1], name="visibility", ms=first["ms"]-500,
                                      phase="loading", generation=1, at=0))
        self.assertTrue(evaluate(data, rows, stats)["visibility_pass"])
        crossing = data["events"][2]
        crossing["phase"] = "waiting"
        self.assertTrue(evaluate(data, rows, stats)["visibility_pass"])
        for fault in (dict(at=.25), dict(phase="paused"), dict(ms=first["ms"]+1)):
            data["events"][2] = {**crossing, **fault}
            with self.subTest(fault=fault), self.assertRaises(ValueError):
                evaluate(data, rows, stats)
        data["events"][2] = crossing
        data["events"][2]["ms"] -= 5000
        with self.assertRaises(ValueError):
            evaluate(data, rows, stats)

    def test_soak_rejects_incomplete_wrong_or_mistimed_window_cycles(self):
        for fault in [dict(windows=["main"]), dict(windows=[]), dict(ms=2000),
                      dict(phase="paused"), dict(at=0), dict(frame=None), dict(generation=2)]:
            data, rows, stats = timed_trial("soak")
            data["events"][2].update(fault)
            with self.subTest(fault=fault), self.assertRaises(ValueError):
                evaluate(data, rows, stats)
        for change in ("duplicate", "missing", "late", "not closed"):
            data, rows, stats = timed_trial("soak")
            events = data["events"]
            if change == "duplicate":
                events.insert(2, events[2])
            elif change == "missing":
                del events[3]
            elif change == "late":
                events[3]["ms"] += 20000
            else:
                events[3]["windows"] = ["lyrics"]
            with self.subTest(change=change), self.assertRaises(ValueError):
                evaluate(data, rows, stats)

    def test_unplanned_visibility_and_partial_observation_windows_are_rejected(self):
        for scenario in ("switch", "soak"):
            data, rows, stats = timed_trial(scenario)
            with self.assertRaisesRegex(ValueError, "entire measurement"):
                evaluate(data, rows, {**stats, "samples": 180})
            data["events"].insert(2, dict(data["events"][1], name="visibility", ms=2000,
                                          at=1.4, windows=["main"]))
            with self.assertRaisesRegex(ValueError, "unexpected window"):
                evaluate(data, rows, stats)

    def test_soak_rejects_jumps_interruptions_and_weak_progress_evidence(self):
        data, rows, stats = timed_trial("soak")
        for fault in (dict(samples=1), dict(starts=28), dict(discontinuities=1), dict(longestGap=2001),
                      dict(handoffs=data["handoffs"][:-1])):
            with self.subTest(fault=list(fault)), self.assertRaises(ValueError):
                evaluate({**data, **fault}, rows, stats)
        for fault in [{"generation": 9}, {"from": 259}, {"to": 4}, {"gap": 6000},
                      {"to": 0}, {"ms": 1270000}, {"gap": float("nan")}]:
            data, rows, stats = timed_trial("soak")
            data["handoffs"][2].update(fault)
            with self.subTest(fault=fault), self.assertRaises(ValueError):
                evaluate(data, rows, stats)
        data, rows, stats = timed_trial("soak")
        data["events"][-1]["at"] -= 180
        with self.assertRaises(ValueError):
            evaluate(data, rows, stats)


if __name__ == "__main__":
    unittest.main()
