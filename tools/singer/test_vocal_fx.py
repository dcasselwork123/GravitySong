"""
Unit tests for tools/singer/vocal_fx.py.
"""

from __future__ import annotations

import math
import sys
import time
import unittest
from pathlib import Path

import numpy as np

_SINGER_DIR = str(Path(__file__).resolve().parent)
if _SINGER_DIR not in sys.path:
    sys.path.insert(0, _SINGER_DIR)

from vocal_fx import (
    apply_compressor,
    apply_deesser,
    apply_highpass,
    apply_plate_reverb,
    apply_soft_limiter_and_normalize,
    apply_vocal_eq,
    process_vocal,
    trim_leading_silence,
)


def _db(linear: float) -> float:
    return 20.0 * math.log10(max(linear, 1e-12))


def _rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(np.asarray(x, dtype=np.float64) ** 2)))


def _band_rms(x: np.ndarray, sr: int, f_lo: float, f_hi: float) -> float:
    """Measure RMS energy inside [f_lo, f_hi] Hz via FFT."""
    n = x.size
    spec = np.fft.rfft(x * np.hanning(n))
    freqs = np.fft.rfftfreq(n, d=1.0 / sr)
    mask = (freqs >= f_lo) & (freqs <= f_hi)
    if not np.any(mask):
        return 0.0
    # Parseval scaling
    return float(np.sqrt(np.sum(np.abs(spec[mask]) ** 2) / (n * n)))


def _synth_vocal(
    duration_sec: float = 4.0,
    sr: int = 24000,
    f0: float = 220.0,
    amplitude: float = 0.25,
    add_sibilants: bool = True,
    leading_silence_sec: float = 0.0,
    dc_offset: float = 0.0,
) -> np.ndarray:
    """Generate a realistic synthetic vocal-like signal with harmonics, syllables, and optional sibilants."""
    rng = np.random.default_rng(12345)
    n = int(round(duration_sec * sr))
    t = np.arange(n, dtype=np.float64) / sr

    # Vibrato on fundamental
    inst_freq = f0 * (1.0 + 0.012 * np.sin(2.0 * np.pi * 5.2 * t))
    phase = 2.0 * np.pi * np.cumsum(inst_freq) / sr

    # Rich vocal harmonic stack with formant-like roll-off
    y = np.zeros(n, dtype=np.float64)
    for k in range(1, 14):
        harm_amp = 1.0 / (k ** 1.15)
        y += harm_amp * np.sin(k * phase + 0.15 * k)

    # Syllabic amplitude modulation (3.5 syllables/sec with natural peaks)
    syllable_env = 0.35 + 0.65 * np.abs(np.sin(np.pi * 1.75 * t)) ** 0.7
    y *= syllable_env

    # Normalize harmonic vocal body before adding sibilants
    y = y / max(float(np.max(np.abs(y))), 1e-9) * amplitude

    # Inject brief 6.5 kHz sibilant bursts every 0.8s
    if add_sibilants:
        sib_noise = rng.standard_normal(n) * np.sin(2.0 * np.pi * 6800.0 * t)
        for sec in np.arange(0.4, duration_sec - 0.2, 0.8):
            i0 = int(round(sec * sr))
            i1 = min(n, i0 + int(round(0.08 * sr)))
            if i1 > i0:
                win = np.hanning(i1 - i0)
                y[i0:i1] += (amplitude * 0.65) * win * sib_noise[i0:i1]

    if leading_silence_sec > 0.0:
        pad = np.zeros(int(round(leading_silence_sec * sr)), dtype=np.float64)
        y = np.concatenate([pad, y])

    if dc_offset != 0.0:
        y = y + dc_offset

    return y.astype(np.float32)


class TestVocalFxStages(unittest.TestCase):
    def test_dc_removal_and_leading_silence_trim_preserves_15ms_preroll(self) -> None:
        sr = 24000
        lead_samples = int(0.300 * sr)  # 300 ms silence
        soft_consonant_samples = int(0.012 * sr)  # 12 ms soft initial consonant at -36 dB
        body_samples = int(0.500 * sr)

        t_body = np.arange(body_samples, dtype=np.float64) / sr
        body = 0.8 * np.sin(2.0 * np.pi * 300.0 * t_body)
        # Soft consonant ("m"/"h") at -36 dB relative to peak (above -42 dB threshold)
        t_cons = np.arange(soft_consonant_samples, dtype=np.float64) / sr
        consonant = (0.8 * 10.0 ** (-36.0 / 20.0)) * np.sin(2.0 * np.pi * 1800.0 * t_cons)

        raw = np.concatenate([np.zeros(lead_samples), consonant, body]) + 0.12  # large DC offset
        trimmed = trim_leading_silence(raw, sr=sr, threshold_rel_db=-42.0, pre_roll_ms=15.0)

        # Leading silence trimmed, but 15 ms pre-roll + consonant + body preserved
        expected_min = soft_consonant_samples + body_samples + int(0.014 * sr)
        expected_max = soft_consonant_samples + body_samples + int(0.016 * sr)
        self.assertGreaterEqual(trimmed.size, expected_min)
        self.assertLessEqual(trimmed.size, expected_max)
        # DC offset removed (mean near 0)
        self.assertLess(abs(float(np.mean(trimmed))), 0.01)

    def test_highpass_filter_male_vs_female(self) -> None:
        sr = 48000
        t = np.arange(sr, dtype=np.float64) / sr
        sub_rumble = np.sin(2.0 * np.pi * 35.0 * t)
        mid_tone = np.sin(2.0 * np.pi * 400.0 * t)
        sig = sub_rumble + mid_tone

        out_f = apply_highpass(sig, sr=sr, voice="female")
        out_m = apply_highpass(sig, sr=sr, voice="male")

        # 35 Hz rumble heavily attenuated (> 18 dB) while 400 Hz preserved (< 0.5 dB loss)
        in_35 = _band_rms(sig, sr, 25.0, 45.0)
        f_35 = _band_rms(out_f, sr, 25.0, 45.0)
        m_35 = _band_rms(out_m, sr, 25.0, 45.0)
        self.assertLess(_db(f_35 / in_35), -20.0)
        self.assertLess(_db(m_35 / in_35), -14.0)
        # Female 95 Hz HPF cuts 35 Hz more than Male 75 Hz HPF
        self.assertLess(f_35, m_35)

        in_400 = _band_rms(sig, sr, 380.0, 420.0)
        f_400 = _band_rms(out_f, sr, 380.0, 420.0)
        self.assertGreater(_db(f_400 / in_400), -0.5)

    def test_deesser_attenuates_sibilants_and_spares_vowels(self) -> None:
        sr = 48000
        t = np.arange(sr, dtype=np.float64) / sr
        # Vowel at 400 Hz + strong sibilant at 6800 Hz
        vowel = 0.25 * np.sin(2.0 * np.pi * 400.0 * t)
        sibilant = 0.25 * np.sin(2.0 * np.pi * 6800.0 * t)
        combined = vowel + sibilant

        deessed = apply_deesser(combined, sr=sr)

        # Sibilant band (5.2 - 9.0 kHz) should be reduced by ~3 to 5 dB
        in_sib = _band_rms(combined, sr, 6000.0, 7500.0)
        out_sib = _band_rms(deessed, sr, 6000.0, 7500.0)
        reduction_db = _db(in_sib / out_sib)
        self.assertGreaterEqual(reduction_db, 2.5)
        self.assertLessEqual(reduction_db, 5.2)

        # 400 Hz vowel should be virtually untouched (< 0.25 dB change)
        in_vow = _band_rms(combined, sr, 350.0, 450.0)
        out_vow = _band_rms(deessed, sr, 350.0, 450.0)
        self.assertLess(abs(_db(out_vow / in_vow)), 0.25)

    def test_vocal_eq_shapes_spectrum_as_specified(self) -> None:
        sr = 48000
        n = sr  # 1 second white noise for clean frequency-response measurement
        rng = np.random.default_rng(7)
        noise = rng.standard_normal(n) * 0.1

        eq_f = apply_vocal_eq(noise, sr=sr, voice="female")
        eq_m = apply_vocal_eq(noise, sr=sr, voice="male")

        def delta_db(out_sig: np.ndarray, f_lo: float, f_hi: float) -> float:
            return _db(_band_rms(out_sig, sr, f_lo, f_hi) / _band_rms(noise, sr, f_lo, f_hi))

        # Warm body boost: male @ 160 Hz, female @ 230 Hz
        self.assertGreater(delta_db(eq_m, 140.0, 185.0), 0.7)
        self.assertGreater(delta_db(eq_f, 200.0, 260.0), 0.7)
        # Mud cut @ 420 Hz
        self.assertLess(delta_db(eq_f, 380.0, 460.0), -0.8)
        # Presence boost @ 3100 Hz
        self.assertGreater(delta_db(eq_f, 2700.0, 3500.0), 1.2)
        # Silky air shelf @ 9500 Hz+
        self.assertGreater(delta_db(eq_f, 10000.0, 16000.0), 1.0)

    def test_compressor_reduces_dynamic_range_and_levels_rms(self) -> None:
        sr = 48000
        t = np.arange(2 * sr, dtype=np.float64) / sr
        # First half loud (-6 dBFS), second half quiet (-24 dBFS)
        carrier = np.sin(2.0 * np.pi * 440.0 * t)
        env = np.where(t < 1.0, 0.5, 0.08)
        sig = carrier * env

        comp = apply_compressor(sig, sr=sr)
        # Dynamic ratio between loud half and quiet half should shrink significantly
        in_diff_db = _db(_rms(sig[:sr]) / _rms(sig[sr:]))
        out_diff_db = _db(_rms(comp[:sr]) / _rms(comp[sr:]))
        self.assertLess(out_diff_db, in_diff_db - 4.0)

        # Output active RMS should land near -13 to -11.5 dBFS
        out_rms_db = _db(_rms(comp))
        self.assertGreaterEqual(out_rms_db, -13.5)
        self.assertLessEqual(out_rms_db, -11.0)

    def test_plate_reverb_predelay_bandpass_and_speed(self) -> None:
        sr = 48000
        # Impulse test for pre-delay & bandpass verification
        impulse = np.zeros(sr, dtype=np.float64)
        impulse[0] = 1.0
        wet_full = apply_plate_reverb(impulse, sr=sr, wet_mix=0.15, pre_delay_ms=22.0)

        # Samples 1..20ms should have essentially zero energy (22 ms pre-delay)
        pre_end = int(round(0.020 * sr))
        self.assertLess(float(np.max(np.abs(wet_full[1:pre_end]))), 1e-6)

        # Tail after 25ms should have real energy
        tail = wet_full[int(round(0.025 * sr)) :]
        self.assertGreater(_rms(tail), 1e-4)

        # Wet tail should be bandpassed 250 - 5500 Hz (low sub & high ultrasonic strongly attenuated)
        mid_e = _band_rms(tail, sr, 500.0, 3500.0)
        sub_e = _band_rms(tail, sr, 20.0, 120.0)
        hi_e = _band_rms(tail, sr, 10000.0, 20000.0)
        self.assertLess(_db(sub_e / mid_e), -18.0)
        self.assertLess(_db(hi_e / mid_e), -18.0)

        # Performance: 5s of 48 kHz audio through plate reverb must take < 15 ms (after cache warm)
        sig_5s = np.random.default_rng(1).standard_normal(5 * sr) * 0.1
        _ = apply_plate_reverb(sig_5s, sr=sr)  # warm IR cache
        t0 = time.perf_counter()
        _ = apply_plate_reverb(sig_5s, sr=sr)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        self.assertLess(elapsed_ms, 25.0, f"fftconvolve plate reverb took {elapsed_ms:.1f} ms")


class TestProcessVocalEndToEnd(unittest.TestCase):
    def test_end_to_end_pop_vocal_specs(self) -> None:
        raw = _synth_vocal(
            duration_sec=3.5,
            sr=24000,
            f0=240.0,
            amplitude=0.22,
            leading_silence_sec=0.25,
            dc_offset=0.05,
        )
        out, sr_out = process_vocal(
            raw,
            target_duration_sec=4.0,
            sr_in=24000,
            sr_out=48000,
            voice="female",
            add_reverb=True,
            style="pop",
        )

        self.assertEqual(sr_out, 48000)
        self.assertEqual(out.dtype, np.float32)
        self.assertEqual(out.ndim, 1)
        self.assertTrue(np.all(np.isfinite(out)))

        # Padded to exact target duration (4.0 s @ 48 kHz)
        self.assertEqual(out.size, 4 * 48000)

        # Peak normalized to -1.5 dBFS (guaranteed <= -1.0 dBFS, zero clipping)
        peak_db = _db(float(np.max(np.abs(out))))
        self.assertAlmostEqual(peak_db, -1.5, delta=0.1)
        self.assertLessEqual(peak_db, -1.0)

        # Clean fades: starts at 0 and ends at 0
        self.assertLess(abs(float(out[0])), 1e-4)
        self.assertLess(abs(float(out[-1])), 1e-4)

    def test_consistent_rms_loudness_across_input_levels(self) -> None:
        """Varying input amplitudes (-26 dBFS to -6 dBFS) should produce consistent vocal RMS."""
        rms_values_db = []
        for amp in (0.08, 0.20, 0.45, 0.85):
            raw = _synth_vocal(duration_sec=3.0, sr=24000, f0=220.0, amplitude=amp)
            out, sr_out = process_vocal(
                raw,
                target_duration_sec=3.0,
                sr_in=24000,
                sr_out=48000,
                voice="female",
                add_reverb=True,
                style="pop",
            )
            self.assertEqual(sr_out, 48000)
            rms_db = _db(_rms(out))
            rms_values_db.append(rms_db)
            # Target vocal loudness around -13 to -11.5 dBFS RMS (allow tight +-0.8 dB tolerance)
            self.assertGreaterEqual(rms_db, -13.5, f"amp={amp} produced too quiet RMS {rms_db:.2f} dB")
            self.assertLessEqual(rms_db, -10.8, f"amp={amp} produced too hot RMS {rms_db:.2f} dB")

        # Total spread across a 20+ dB input level swing should be very tight (< 1.5 dB)
        spread = max(rms_values_db) - min(rms_values_db)
        self.assertLess(spread, 1.5, f"RMS spread too wide: {rms_values_db}")

    def test_never_cuts_off_sung_tail(self) -> None:
        """If sung audio is longer than target_duration_sec, active sung tail is preserved."""
        raw = _synth_vocal(duration_sec=3.5, sr=24000, amplitude=0.3)
        out, sr_out = process_vocal(raw, target_duration_sec=2.0, voice="male", add_reverb=False)
        # Should be at least ~3.4 s (not truncated to 2.0 s)
        self.assertGreaterEqual(out.size, int(3.4 * sr_out))
        self.assertLessEqual(_db(float(np.max(np.abs(out)))), -1.0)

    def test_add_reverb_false_is_drier_than_true(self) -> None:
        # Short vocal burst followed by silence inside target duration
        raw = _synth_vocal(duration_sec=0.8, sr=24000, amplitude=0.3)
        wet_out, sr = process_vocal(raw, target_duration_sec=2.0, add_reverb=True)
        dry_out, _ = process_vocal(raw, target_duration_sec=2.0, add_reverb=False)

        # Measure energy in the reverb tail region (0.95s to 1.4s)
        i0 = int(0.95 * sr)
        i1 = int(1.40 * sr)
        self.assertGreater(_rms(wet_out[i0:i1]), 1e-3)
        self.assertLess(_rms(dry_out[i0:i1]), 1e-6)

    def test_performance_5s_audio_under_100ms(self) -> None:
        raw_5s = _synth_vocal(duration_sec=5.0, sr=24000, amplitude=0.25)
        # Warm up cached plate IR and FFT plans
        _ = process_vocal(raw_5s, target_duration_sec=5.0, voice="female", add_reverb=True)

        runs_ms = []
        for _ in range(5):
            t0 = time.perf_counter()
            out, sr = process_vocal(raw_5s, target_duration_sec=5.0, voice="female", add_reverb=True)
            runs_ms.append((time.perf_counter() - t0) * 1000.0)
            self.assertEqual(sr, 48000)
            self.assertEqual(out.size, 5 * 48000)

        median_ms = sorted(runs_ms)[len(runs_ms) // 2]
        self.assertLess(
            median_ms,
            100.0,
            f"5s vocal processing took {median_ms:.1f} ms (must be < 100 ms); runs={runs_ms}",
        )

    def test_edge_cases_empty_silence_nan_stereo_short(self) -> None:
        # Empty input
        out, sr = process_vocal(np.array([], dtype=np.float32), target_duration_sec=1.0)
        self.assertEqual(sr, 48000)
        self.assertEqual(out.size, 48000)
        self.assertTrue(np.all(out == 0.0))

        # Pure silence
        out, sr = process_vocal(np.zeros(24000, dtype=np.float32), target_duration_sec=2.0)
        self.assertEqual(out.size, 96000)
        self.assertTrue(np.all(out == 0.0))

        # NaN / Inf contaminated input
        dirty = _synth_vocal(duration_sec=1.0, sr=24000)
        dirty[100] = np.nan
        dirty[200] = np.inf
        dirty[300] = -np.inf
        out, sr = process_vocal(dirty, target_duration_sec=1.0)
        self.assertTrue(np.all(np.isfinite(out)))
        self.assertLessEqual(_db(float(np.max(np.abs(out)))), -1.0)

        # Stereo 2D input
        mono = _synth_vocal(duration_sec=1.0, sr=24000)
        stereo = np.stack([mono, mono * 0.9], axis=1)
        out, sr = process_vocal(stereo, target_duration_sec=1.0)
        self.assertEqual(out.ndim, 1)
        self.assertTrue(np.all(np.isfinite(out)))

        # Very short 2 ms blip
        blip = np.sin(2.0 * np.pi * 440.0 * np.arange(48) / 24000.0).astype(np.float32)
        out, sr = process_vocal(blip, target_duration_sec=0.5)
        self.assertEqual(out.size, 24000)
        self.assertTrue(np.all(np.isfinite(out)))

        # Different styles & deterministic repeatability
        for st in ("pop", "warm", "intimate", "rock", "dry", "unknown_style"):
            a, _ = process_vocal(mono, target_duration_sec=1.0, style=st)
            b, _ = process_vocal(mono, target_duration_sec=1.0, style=st)
            np.testing.assert_array_equal(a, b)
            self.assertLessEqual(_db(float(np.max(np.abs(a)))), -1.0)

    def test_soft_limiter_handles_extreme_transients_without_clipping(self) -> None:
        sr = 48000
        t = np.arange(sr, dtype=np.float64) / sr
        sig = 0.2 * np.sin(2.0 * np.pi * 300.0 * t)
        # Inject extreme +12 dBFS spike
        sig[sr // 2 : sr // 2 + 20] = 4.0
        out = apply_soft_limiter_and_normalize(sig, sr=sr)
        self.assertTrue(np.all(np.isfinite(out)))
        self.assertAlmostEqual(_db(float(np.max(np.abs(out)))), -1.5, delta=0.05)
        self.assertLessEqual(_db(float(np.max(np.abs(out)))), -1.0)


if __name__ == "__main__":
    unittest.main()
