"""Unit tests for tools/singer/f0_contour.py."""

from __future__ import annotations

import json
import math
import sys
import time
import unittest
from pathlib import Path

import numpy as np

# Ensure tools/singer is on sys.path regardless of cwd
SINGER_DIR = Path(__file__).resolve().parent
if str(SINGER_DIR) not in sys.path:
    sys.path.insert(0, str(SINGER_DIR))

from f0_contour import format_f0_string, generate_human_f0, midi_to_hz  # noqa: E402


def hz_to_cents_offset(hz: np.ndarray | float, target_midi: float) -> np.ndarray | float:
    """Convert Hz values to cent offset relative to target_midi."""
    ref = midi_to_hz(target_midi)
    return 1200.0 * np.log2(np.asarray(hz, dtype=np.float64) / ref)


class TestMidiToHzAndFormat(unittest.TestCase):
    def test_midi_to_hz_standard_notes(self) -> None:
        self.assertAlmostEqual(midi_to_hz(69), 440.0, places=6)
        self.assertAlmostEqual(midi_to_hz(57), 220.0, places=6)
        self.assertAlmostEqual(midi_to_hz(81), 880.0, places=6)
        self.assertAlmostEqual(midi_to_hz(60), 261.6255653, places=5)
        self.assertAlmostEqual(midi_to_hz(69.5), 440.0 * (2.0 ** (0.5 / 12.0)), places=6)

    def test_midi_to_hz_rest_and_nonpositive(self) -> None:
        self.assertEqual(midi_to_hz(0), 0.0)
        self.assertEqual(midi_to_hz(-5), 0.0)

    def test_format_f0_string(self) -> None:
        arr = np.array([0.0, -0.0, -1e-9, 345.24, 440.0], dtype=np.float64)
        self.assertEqual(format_f0_string(arr), "0.0 0.0 0.0 345.2 440.0")
        self.assertEqual(format_f0_string(np.zeros(0)), "")


class TestFrameCountAndRests(unittest.TestCase):
    def test_empty_and_zero_duration(self) -> None:
        f0, s = generate_human_f0([], seed=1)
        self.assertEqual(f0.shape, (0,))
        self.assertEqual(s, "")

        f0_z, s_z = generate_human_f0([{"pitch": 60, "duration": 0.0}], seed=1)
        self.assertEqual(f0_z.shape, (0,))
        self.assertEqual(s_z, "")

    def test_exact_frame_count_matches_data_processor(self) -> None:
        # Matches female.json durations exactly: sum = 5.06 -> 253 frames at 24000/480
        durations = [0.24, 0.36, 0.30, 0.78, 0.24, 0.56, 0.19, 0.53, 0.36, 0.20, 0.32, 0.57, 0.19, 0.22]
        pitches = [0, 63, 65, 0, 65, 67, 68, 62, 62, 64, 67, 67, 65, 0]
        types = [1, 2, 3, 1, 2, 2, 2, 3, 2, 3, 2, 2, 3, 1]
        notes = [
            {"pitch": p, "duration": d, "note_type": t}
            for p, d, t in zip(pitches, durations, types)
        ]

        f0, f0_str = generate_human_f0(notes, sample_rate=24000, hop_size=480, seed=42)
        expected_frames = int(sum(durations) * 24000 / 480)
        self.assertEqual(expected_frames, 253)
        self.assertEqual(len(f0), expected_frames)
        self.assertEqual(len(f0_str.split()), expected_frames)

        # Also test non-default hop_size / sample_rate
        f0_fast, f0_fast_str = generate_human_f0(notes, sample_rate=24000, hop_size=240, seed=42)
        self.assertEqual(len(f0_fast), int(sum(durations) * 24000 / 240))
        self.assertEqual(len(f0_fast_str.split()), len(f0_fast))

    def test_rests_are_strictly_zero(self) -> None:
        notes = [
            {"pitch": 0, "duration": 0.20, "note_type": 1},
            {"pitch": 64, "duration": 0.40, "note_type": 2},
            {"pitch": 64, "duration": 0.30, "note_type": 1},  # note_type=1 forces rest
            {"pitch": 0, "duration": 0.20},
        ]
        f0, f0_str = generate_human_f0(notes, seed=7)
        # Frames 0..9 rest, 10..29 voiced, 30..44 rest, 45..54 rest
        self.assertTrue(np.all(f0[:10] == 0.0))
        self.assertTrue(np.all(f0[10:30] > 0.0))
        self.assertTrue(np.all(f0[30:] == 0.0))
        tokens = f0_str.split()
        self.assertTrue(all(tok == "0.0" for tok in tokens[:10]))
        self.assertTrue(all(tok == "0.0" for tok in tokens[30:]))

    def test_matches_female_json_if_present(self) -> None:
        female_json = Path(r"E:\Dev\Disco Live Coder\tools\singer\voices\female.json")
        if not female_json.is_file():
            self.skipTest("female.json not present")
        meta = json.loads(female_json.read_text(encoding="utf-8"))[0]
        durs = [float(x) for x in meta["duration"].split()]
        pitches = [int(x) for x in meta["note_pitch"].split()]
        types = [int(x) for x in meta["note_type"].split()]
        ref_f0 = [float(x) for x in meta["f0"].split()]
        notes = [
            {"pitch": p, "duration": d, "note_type": t}
            for p, d, t in zip(pitches, durs, types)
        ]
        f0, f0_str = generate_human_f0(notes, seed=123)
        self.assertEqual(len(f0), len(ref_f0))
        self.assertEqual(len(f0_str.split()), len(ref_f0))


class TestExpressiveFeatures(unittest.TestCase):
    def test_onset_scoop_on_phrase_initial_note(self) -> None:
        notes = [
            {"pitch": 0, "duration": 0.10, "note_type": 1},
            {"pitch": 67, "duration": 0.50, "note_type": 2, "vibrato": 0.0},
            {"pitch": 67, "duration": 0.40, "note_type": 2, "vibrato": 0.0},
        ]
        for seed in range(20):
            f0, _ = generate_human_f0(notes, seed=seed)
            # Note 1 starts at frame 5 (0.10s * 50 Hz)
            onset_cents = float(hz_to_cents_offset(f0[5], 67))
            # Should start ~30-65 cents below target (allowing +/- 6 cents micro-drift)
            self.assertLessEqual(onset_cents, -22.0, f"seed={seed} onset={onset_cents}")
            self.assertGreaterEqual(onset_cents, -75.0, f"seed={seed} onset={onset_cents}")
            # By ~100ms (frame 10), should have curved up close to target
            settled_cents = float(hz_to_cents_offset(f0[10], 67))
            self.assertGreater(settled_cents, onset_cents + 15.0)
            self.assertLess(abs(settled_cents), 10.0)

    def test_short_note_has_no_onset_scoop(self) -> None:
        notes = [
            {"pitch": 65, "duration": 0.16, "note_type": 2, "vibrato": 0.0},
            {"pitch": 65, "duration": 0.40, "note_type": 2, "vibrato": 0.0},
        ]
        f0, _ = generate_human_f0(notes, seed=5)
        onset_cents = float(hz_to_cents_offset(f0[0], 65))
        # No 30-65 cent scoop on a 0.16s note
        self.assertGreater(onset_cents, -12.0)

    def test_legato_portamento_and_longer_slur(self) -> None:
        # Adjacent voiced notes jumping by a fifth (60 -> 67)
        legato_notes = [
            {"pitch": 60, "duration": 0.40, "note_type": 2, "vibrato": 0.0},
            {"pitch": 67, "duration": 0.40, "note_type": 2, "vibrato": 0.0},
        ]
        slur_notes = [
            {"pitch": 60, "duration": 0.40, "note_type": 2, "vibrato": 0.0},
            {"pitch": 67, "duration": 0.40, "note_type": 3, "vibrato": 0.0},
        ]

        legato_widths = []
        slur_widths = []
        for seed in range(25):
            f0_leg, _ = generate_human_f0(legato_notes, seed=seed)
            f0_slur, _ = generate_human_f0(slur_notes, seed=seed)

            # Check no single-frame jump equals the full 700-cent interval
            semi_leg = 69.0 + 12.0 * np.log2(f0_leg / 440.0)
            max_step_leg = float(np.max(np.abs(np.diff(semi_leg))))
            self.assertLess(max_step_leg, 5.5, "Portamento should avoid robotic full-interval jumps")

            # Count frames strictly in transition zone (between 60.3 and 66.7 semitones)
            leg_trans = int(np.sum((semi_leg > 60.3) & (semi_leg < 66.7)))
            semi_slur = 69.0 + 12.0 * np.log2(f0_slur / 440.0)
            slur_trans = int(np.sum((semi_slur > 60.3) & (semi_slur < 66.7)))

            self.assertGreaterEqual(leg_trans, 1)
            self.assertGreaterEqual(slur_trans, 2)
            legato_widths.append(leg_trans)
            slur_widths.append(slur_trans)

        self.assertGreater(np.mean(slur_widths), np.mean(legato_widths))

    def test_vibrato_onset_delay_depth_rate_and_organic_drift(self) -> None:
        notes = [
            {"pitch": 69, "duration": 2.0, "note_type": 2, "stress": 1},
        ]
        f0, _ = generate_human_f0(notes, sample_rate=24000, hop_size=480, voice="female", seed=101)
        cents = hz_to_cents_offset(f0, 69)

        # After scoop (~85ms = frame 5) and before vibrato onset (160ms = frame 8):
        # frames 5..7 should have low oscillation compared to sustained vibrato region
        early_std = float(np.std(cents[5:8]))
        # Sustained vibrato region: 0.45s..1.85s -> frames 22..92
        sustain = cents[22:92]
        sustain_std = float(np.std(sustain))
        self.assertGreater(sustain_std, early_std * 2.0)

        # Peak vibrato amplitude should be in realistic 20..48 cent envelope (24-38 base + breathing + micro-drift)
        peak_amp = float(np.max(np.abs(sustain)))
        self.assertGreaterEqual(peak_amp, 20.0)
        self.assertLessEqual(peak_amp, 48.0)

        # Spectral peak should be in human vibrato range ~5.0-6.0 Hz
        sustain_zm = sustain - np.mean(sustain)
        freqs = np.fft.rfftfreq(len(sustain_zm), d=1.0 / 50.0)
        mag = np.abs(np.fft.rfft(sustain_zm * np.hanning(len(sustain_zm))))
        dom_freq = float(freqs[int(np.argmax(mag))])
        self.assertGreaterEqual(dom_freq, 4.8)
        self.assertLessEqual(dom_freq, 6.2)

        # Organic rate drift: zero-crossing half-periods should not be identically constant
        # (Use a 4.0s note for plenty of crossings)
        f0_long, _ = generate_human_f0(
            [{"pitch": 69, "duration": 4.0, "note_type": 2, "stress": 1}],
            seed=101,
        )
        c_long = hz_to_cents_offset(f0_long[25:190], 69)
        c_long = c_long - np.mean(c_long)
        # Interpolated upward zero-crossings
        crossings = []
        for idx in range(len(c_long) - 1):
            if c_long[idx] <= 0.0 < c_long[idx + 1]:
                frac = -c_long[idx] / (c_long[idx + 1] - c_long[idx])
                crossings.append((idx + frac) * 0.02)
        periods = np.diff(crossings)
        self.assertGreater(len(periods), 8)
        self.assertGreater(float(np.std(periods)), 1e-4, "Vibrato rate should drift organically")

    def test_vibrato_hint_scaling_and_short_note_cutoff(self) -> None:
        # vibrato=0.0 disables vibrato on long notes
        f0_off, _ = generate_human_f0(
            [{"pitch": 69, "duration": 1.2, "note_type": 2, "vibrato": 0.0}],
            seed=12,
        )
        f0_half, _ = generate_human_f0(
            [{"pitch": 69, "duration": 1.2, "note_type": 2, "vibrato": 0.4}],
            seed=12,
        )
        f0_full, _ = generate_human_f0(
            [{"pitch": 69, "duration": 1.2, "note_type": 2, "vibrato": 1.0}],
            seed=12,
        )
        std_off = float(np.std(hz_to_cents_offset(f0_off[18:52], 69)))
        std_half = float(np.std(hz_to_cents_offset(f0_half[18:52], 69)))
        std_full = float(np.std(hz_to_cents_offset(f0_full[18:52], 69)))

        self.assertLess(std_off, 4.0)
        self.assertGreater(std_half, std_off * 1.5)
        self.assertGreater(std_full, std_half * 1.5)

        # Short note (< 0.32s) should not get vibrato
        f0_short, _ = generate_human_f0(
            [
                {"pitch": 69, "duration": 0.28, "note_type": 2},
                {"pitch": 69, "duration": 0.28, "note_type": 2},
            ],
            seed=12,
        )
        # Second note (frames 14..27) has no scoop and no vibrato
        c_short = hz_to_cents_offset(f0_short[14:24], 69)
        self.assertLess(float(np.max(np.abs(c_short))), 8.0)

    def test_micro_pitch_drift_and_median_accuracy(self) -> None:
        # Micro-pitch drift should be non-zero but subtle, and median pitch within +/- 5 cents
        notes = [
            {"pitch": 0, "duration": 0.20, "note_type": 1},
            {"pitch": 62, "duration": 0.50, "note_type": 2},
            {"pitch": 64, "duration": 0.40, "note_type": 2},
            {"pitch": 67, "duration": 0.80, "note_type": 2, "stress": 2},
            {"pitch": 65, "duration": 0.30, "note_type": 2},
            {"pitch": 0, "duration": 0.20, "note_type": 1},
        ]
        # Check non-zero micro-drift on a vibrato-off note
        f0_flat, _ = generate_human_f0(
            [{"pitch": 64, "duration": 1.0, "note_type": 2, "vibrato": 0.0}],
            seed=33,
        )
        core_cents = hz_to_cents_offset(f0_flat[8:44], 64)
        self.assertGreater(float(np.std(core_cents)), 0.5, "Micro-pitch drift should not be rigidly flat")
        self.assertLessEqual(float(np.max(np.abs(core_cents))), 6.5)

        # Check median pitch accuracy across 30 seeds for all voiced notes in melody
        spans = [(10, 35, 62), (35, 55, 64), (55, 95, 67), (95, 110, 65)]
        for seed in range(30):
            f0, _ = generate_human_f0(notes, seed=seed)
            for s, e, midi in spans:
                med_cents = float(np.median(hz_to_cents_offset(f0[s:e], midi)))
                self.assertLessEqual(
                    abs(med_cents),
                    5.0,
                    f"seed={seed} midi={midi} median offset {med_cents:.2f}c exceeds +/-5c",
                )

    def test_phrase_end_release_before_rest(self) -> None:
        notes = [
            {"pitch": 66, "duration": 0.60, "note_type": 2, "vibrato": 0.0},
            {"pitch": 0, "duration": 0.30, "note_type": 1},
        ]
        for seed in range(20):
            f0, _ = generate_human_f0(notes, seed=seed)
            # Note 0 occupies frames 0..29, rest starts at frame 30
            last_voiced_cents = float(hz_to_cents_offset(f0[29], 66))
            # Expect -15 to -35 cent release taper (allowing +/- 6c micro-drift)
            self.assertLessEqual(last_voiced_cents, -10.0, f"seed={seed} release={last_voiced_cents}")
            self.assertGreaterEqual(last_voiced_cents, -42.0, f"seed={seed} release={last_voiced_cents}")
            self.assertEqual(f0[30], 0.0)


class TestDeterminismVoicesAndPerformance(unittest.TestCase):
    def test_determinism_and_seed_variation(self) -> None:
        notes = [
            {"pitch": 0, "duration": 0.16, "note_type": 1},
            {"pitch": 64, "duration": 0.44, "note_type": 2, "stress": 1},
            {"pitch": 67, "duration": 0.50, "note_type": 3},
            {"pitch": 69, "duration": 0.70, "note_type": 2, "stress": 2},
            {"pitch": 0, "duration": 0.20, "note_type": 1},
        ]
        f0_a, s_a = generate_human_f0(notes, voice="female", seed=2026)
        f0_b, s_b = generate_human_f0(notes, voice="female", seed=2026)
        f0_c, s_c = generate_human_f0(notes, voice="female", seed=2027)

        self.assertTrue(np.array_equal(f0_a, f0_b))
        self.assertEqual(s_a, s_b)
        self.assertFalse(np.array_equal(f0_a, f0_c))
        self.assertNotEqual(s_a, s_c)

    def test_male_and_female_voices_and_validity(self) -> None:
        notes = [
            {"pitch": 0, "duration": 0.10},
            {"pitch": 52, "duration": 0.60, "stress": 1},
            {"pitch": 55, "duration": 0.50, "note_type": 3},
            {"pitch": 57, "duration": 0.80, "stress": 2},
            {"pitch": 0, "duration": 0.10},
        ]
        for voice in ("female", "male", "custom_voice"):
            f0, s = generate_human_f0(notes, voice=voice, seed=99)
            self.assertTrue(np.all(np.isfinite(f0)))
            self.assertTrue(np.all(f0 >= 0.0))
            self.assertEqual(len(s.split()), len(f0))

    def test_performance_under_5ms_per_phrase(self) -> None:
        # Typical ~5s phrase with 16 notes
        notes = [
            {"pitch": 0, "duration": 0.20, "note_type": 1},
            {"pitch": 62, "duration": 0.30, "note_type": 2, "stress": 1},
            {"pitch": 64, "duration": 0.26, "note_type": 2},
            {"pitch": 67, "duration": 0.44, "note_type": 3},
            {"pitch": 69, "duration": 0.60, "note_type": 2, "stress": 2},
            {"pitch": 0, "duration": 0.24, "note_type": 1},
            {"pitch": 67, "duration": 0.32, "note_type": 2, "stress": 1},
            {"pitch": 65, "duration": 0.28, "note_type": 2},
            {"pitch": 64, "duration": 0.36, "note_type": 3},
            {"pitch": 62, "duration": 0.52, "note_type": 2},
            {"pitch": 60, "duration": 0.70, "note_type": 2, "stress": 2},
            {"pitch": 0, "duration": 0.28, "note_type": 1},
        ]
        # Warm-up
        generate_human_f0(notes, seed=0)

        runs = 100
        t0 = time.perf_counter()
        for idx in range(runs):
            generate_human_f0(notes, seed=idx)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0 / runs
        self.assertLess(elapsed_ms, 5.0, f"Mean runtime {elapsed_ms:.3f} ms exceeds 5 ms budget")


if __name__ == "__main__":
    unittest.main()
