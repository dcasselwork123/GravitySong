"""
Studio-grade, pure NumPy/SciPy vocal production post-processing chain at 48 kHz.

All DSP stages are fully vectorized (no Python sample-by-sample loops) and designed
to process 5 seconds of 48 kHz vocal audio in well under 100 ms.
"""

from __future__ import annotations

import math
from typing import Dict, Tuple

import numpy as np
from scipy.ndimage import maximum_filter1d
from scipy.signal import butter, fftconvolve, lfilter, resample_poly, sosfilt, sosfiltfilt

# Style presets (default "pop" matches the exact studio vocal spec)
_STYLE_PRESETS: Dict[str, Dict[str, float]] = {
    "pop": {
        "body_db": 1.5,
        "mud_db": -2.0,
        "presence_db": 2.2,
        "air_db": 1.8,
        "comp_ratio": 2.8,
        "comp_thresh_db": -18.0,
        "comp_knee_db": 6.0,
        "target_rms_db": -12.2,
        "reverb_wet": 0.15,
        "reverb_rt60": 1.05,
    },
    "intimate": {
        "body_db": 2.0,
        "mud_db": -1.8,
        "presence_db": 1.8,
        "air_db": 1.4,
        "comp_ratio": 2.4,
        "comp_thresh_db": -18.0,
        "comp_knee_db": 6.0,
        "target_rms_db": -12.5,
        "reverb_wet": 0.16,
        "reverb_rt60": 1.20,
    },
    "warm": {
        "body_db": 2.2,
        "mud_db": -1.5,
        "presence_db": 1.5,
        "air_db": 1.0,
        "comp_ratio": 2.4,
        "comp_thresh_db": -18.0,
        "comp_knee_db": 6.0,
        "target_rms_db": -12.4,
        "reverb_wet": 0.16,
        "reverb_rt60": 1.15,
    },
    "rock": {
        "body_db": 1.0,
        "mud_db": -2.5,
        "presence_db": 3.0,
        "air_db": 2.0,
        "comp_ratio": 3.5,
        "comp_thresh_db": -18.0,
        "comp_knee_db": 6.0,
        "target_rms_db": -11.8,
        "reverb_wet": 0.14,
        "reverb_rt60": 0.85,
    },
    "dry": {
        "body_db": 1.5,
        "mud_db": -2.0,
        "presence_db": 2.2,
        "air_db": 1.8,
        "comp_ratio": 2.8,
        "comp_thresh_db": -18.0,
        "comp_knee_db": 6.0,
        "target_rms_db": -12.2,
        "reverb_wet": 0.0,
        "reverb_rt60": 0.90,
    },
}

# Cache deterministic plate impulse responses keyed by (sr, rt60_ms, pre_delay_ms)
_PLATE_IR_CACHE: Dict[Tuple[int, int, int], np.ndarray] = {}


def _is_male_voice(voice: str) -> bool:
    v = (voice or "").strip().lower()
    if "female" in v:
        return False
    return (
        v == "male"
        or v.startswith("male_")
        or v.startswith("male-")
        or "baritone" in v
        or "tenor" in v
        or "bass" in v
    )


def _to_mono_f64(audio: np.ndarray) -> np.ndarray:
    arr = np.asarray(audio, dtype=np.float64)
    if arr.ndim == 0:
        arr = arr.reshape(1)
    elif arr.ndim == 2:
        if arr.shape[0] == 1 or arr.shape[1] == 1:
            arr = arr.reshape(-1)
        elif arr.shape[0] <= 2 and arr.shape[1] > arr.shape[0]:
            arr = np.mean(arr, axis=0)
        else:
            arr = np.mean(arr, axis=1)
    elif arr.ndim > 2:
        arr = arr.reshape(-1)
    if not np.all(np.isfinite(arr)):
        arr = np.nan_to_num(arr, nan=0.0, posinf=0.0, neginf=0.0)
    return arr


def _safe_sosfiltfilt(sos: np.ndarray, y: np.ndarray) -> np.ndarray:
    if y.size < 4:
        return y.copy()
    default_pad = 3 * (2 * sos.shape[0] + 1)
    padlen = min(default_pad, y.size - 1)
    return sosfiltfilt(sos, y, padlen=padlen)


def _peaking_sos(fc: float, gain_db: float, q: float, sr: int) -> np.ndarray:
    """RBJ Audio EQ Cookbook peaking biquad as a single SOS row."""
    nyq = 0.5 * sr
    fc_clamped = min(max(fc, 10.0), nyq * 0.95)
    a_amp = 10.0 ** (gain_db / 40.0)
    w0 = 2.0 * math.pi * fc_clamped / sr
    cos_w0 = math.cos(w0)
    sin_w0 = math.sin(w0)
    alpha = sin_w0 / (2.0 * max(q, 0.1))

    b0 = 1.0 + alpha * a_amp
    b1 = -2.0 * cos_w0
    b2 = 1.0 - alpha * a_amp
    a0 = 1.0 + alpha / a_amp
    a1 = -2.0 * cos_w0
    a2 = 1.0 - alpha / a_amp

    return np.array([b0 / a0, b1 / a0, b2 / a0, 1.0, a1 / a0, a2 / a0], dtype=np.float64)


def _high_shelf_sos(fc: float, gain_db: float, slope: float, sr: int) -> np.ndarray:
    """RBJ Audio EQ Cookbook high-shelf biquad as a single SOS row."""
    nyq = 0.5 * sr
    fc_clamped = min(max(fc, 100.0), nyq * 0.95)
    a_amp = 10.0 ** (gain_db / 40.0)
    w0 = 2.0 * math.pi * fc_clamped / sr
    cos_w0 = math.cos(w0)
    sin_w0 = math.sin(w0)
    s_clamped = min(max(slope, 0.2), 1.0)
    alpha = (sin_w0 / 2.0) * math.sqrt((a_amp + 1.0 / a_amp) * (1.0 / s_clamped - 1.0) + 2.0)
    two_sqrt_a_alpha = 2.0 * math.sqrt(a_amp) * alpha

    b0 = a_amp * ((a_amp + 1.0) + (a_amp - 1.0) * cos_w0 + two_sqrt_a_alpha)
    b1 = -2.0 * a_amp * ((a_amp - 1.0) + (a_amp + 1.0) * cos_w0)
    b2 = a_amp * ((a_amp + 1.0) + (a_amp - 1.0) * cos_w0 - two_sqrt_a_alpha)
    a0 = (a_amp + 1.0) - (a_amp - 1.0) * cos_w0 + two_sqrt_a_alpha
    a1 = 2.0 * ((a_amp - 1.0) - (a_amp + 1.0) * cos_w0)
    a2 = (a_amp + 1.0) - (a_amp - 1.0) * cos_w0 - two_sqrt_a_alpha

    return np.array([b0 / a0, b1 / a0, b2 / a0, 1.0, a1 / a0, a2 / a0], dtype=np.float64)


def _one_pole_smooth(x: np.ndarray, tau_sec: float, sr: int) -> np.ndarray:
    """Vectorized 1-pole exponential smoother via scipy.signal.lfilter."""
    if x.size == 0 or tau_sec <= 0.0:
        return x.copy()
    alpha = 1.0 - math.exp(-1.0 / max(tau_sec * sr, 1e-6))
    return lfilter([alpha], [1.0, -(1.0 - alpha)], x)


def _active_rms(y: np.ndarray, sr: int) -> float:
    """Compute RMS over active vocal blocks (20 ms windows, ignoring deep pauses/silence)."""
    if y.size == 0:
        return 0.0
    block_size = max(1, int(round(0.020 * sr)))
    n_blocks = y.size // block_size
    if n_blocks == 0:
        return float(np.sqrt(np.mean(y * y)))
    trimmed = y[: n_blocks * block_size].reshape(n_blocks, block_size)
    block_power = np.mean(trimmed * trimmed, axis=1)
    peak_power = float(np.max(block_power))
    if peak_power <= 1e-12:
        return float(np.sqrt(np.mean(block_power)))
    active_mask = block_power >= peak_power * (10.0 ** (-30.0 / 10.0))
    if not np.any(active_mask):
        return float(np.sqrt(np.mean(block_power)))
    return float(np.sqrt(np.mean(block_power[active_mask])))


def trim_leading_silence(
    y: np.ndarray,
    sr: int,
    threshold_rel_db: float = -42.0,
    pre_roll_ms: float = 15.0,
) -> np.ndarray:
    """Remove DC offset and gently trim leading silence below threshold_rel_db while preserving pre-roll."""
    if y.size == 0:
        return y
    y = y - float(np.mean(y))
    peak = float(np.max(np.abs(y)))
    if peak <= 1e-7:
        return y
    thresh = peak * (10.0 ** (threshold_rel_db / 20.0))
    above = np.flatnonzero(np.abs(y) >= thresh)
    if above.size == 0:
        return y
    pre_roll_samples = int(round((pre_roll_ms / 1000.0) * sr))
    start_idx = max(0, int(above[0]) - pre_roll_samples)
    return y[start_idx:]


def apply_highpass(y: np.ndarray, sr: int, voice: str = "female") -> np.ndarray:
    """2nd-order Butterworth high-pass filter (male: 75 Hz, female: 95 Hz) via sosfiltfilt."""
    if y.size < 4:
        return y
    cutoff = 75.0 if _is_male_voice(voice) else 95.0
    nyq = 0.5 * sr
    sos = butter(2, min(cutoff / nyq, 0.95), btype="highpass", output="sos")
    return _safe_sosfiltfilt(sos, y)


def apply_deesser(
    y: np.ndarray,
    sr: int,
    low_hz: float = 5200.0,
    high_hz: float = 9000.0,
    max_atten_db: float = 4.5,
) -> np.ndarray:
    """
    Dynamic split-band de-esser (5.2 - 9.0 kHz) using vectorized bandpass SOS and
    smoothed RMS envelope via lfilter, attenuating harsh sibilants by up to 4-5 dB.
    """
    if y.size < 16:
        return y
    nyq = 0.5 * sr
    if low_hz >= nyq * 0.92:
        return y
    hi = min(high_hz, nyq * 0.95)
    bp_sos = butter(2, [low_hz / nyq, hi / nyq], btype="bandpass", output="sos")

    # Zero-phase split keeps dry + attenuated band phase-coherent
    sib = _safe_sosfiltfilt(bp_sos, y)

    # Smoothed RMS envelope of sibilant band (4 ms integration)
    sib_env = np.sqrt(np.maximum(_one_pole_smooth(sib * sib, 0.004, sr), 1e-18))

    # Adaptive threshold relative to active vocal RMS so vowels are untouched
    # while prominent sibilant bursts trigger up to max_atten_db attenuation.
    vocal_rms = _active_rms(y, sr)
    if vocal_rms <= 1e-7:
        return y
    thresh = max(vocal_rms * 0.14, 1e-5)

    # Compute gain reduction in dB above threshold (3:1 ratio, capped at max_atten_db)
    ratio = 3.0
    inv_thresh = 1.0 / thresh
    atten_db = np.zeros_like(sib_env)
    hot = sib_env > thresh
    if np.any(hot):
        over_db = (20.0 / math.log(10.0)) * np.log(sib_env[hot] * inv_thresh)
        atten_db[hot] = np.minimum(max_atten_db, over_db * (1.0 - 1.0 / ratio))
    else:
        return y
    # Smooth gain curve slightly (2 ms) to avoid any zipper/click artifacts
    atten_db = _one_pole_smooth(atten_db, 0.002, sr)
    gain = np.exp(atten_db * (-math.log(10.0) / 20.0))

    return y - (1.0 - gain) * sib


def apply_vocal_eq(
    y: np.ndarray,
    sr: int,
    voice: str = "female",
    preset: Dict[str, float] | None = None,
) -> np.ndarray:
    """
    Musical 4-band biquad vocal EQ:
    - Warm body: +1.5 dB (male 160 Hz / female 230 Hz)
    - Mud cut: -2.0 dB @ 420 Hz
    - Presence: +2.2 dB @ 3100 Hz
    - Silky air shelf: +1.8 dB @ 9500 Hz
    """
    if y.size < 4:
        return y
    cfg = preset or _STYLE_PRESETS["pop"]
    body_hz = 160.0 if _is_male_voice(voice) else 230.0

    sos = np.vstack(
        [
            _peaking_sos(body_hz, cfg["body_db"], q=1.1, sr=sr),
            _peaking_sos(420.0, cfg["mud_db"], q=1.4, sr=sr),
            _peaking_sos(3100.0, cfg["presence_db"], q=1.2, sr=sr),
            _high_shelf_sos(9500.0, cfg["air_db"], slope=0.75, sr=sr),
        ]
    )
    return sosfilt(sos, y)


def apply_compressor(
    y: np.ndarray,
    sr: int,
    threshold_db: float = -18.0,
    ratio: float = 2.8,
    knee_db: float = 6.0,
    attack_ms: float = 8.0,
    release_ms: float = 85.0,
    target_rms_db: float = -12.2,
) -> np.ndarray:
    """
    Smooth soft-knee vocal compressor with vectorized asymmetric envelope follower
    (8 ms attack / 85 ms release) and automatic makeup gain targeting -13 to -11.5 dBFS RMS.
    """
    if y.size == 0:
        return y
    peak = float(np.max(np.abs(y)))
    if peak <= 1e-7:
        return y

    # Vectorized asymmetric attack/release RMS envelope via dual 1-pole lfilters
    sq = y * y
    env_att_sq = np.maximum(_one_pole_smooth(sq, attack_ms / 1000.0, sr), 1e-18)
    env_rel_sq = np.maximum(_one_pole_smooth(env_att_sq, release_ms / 1000.0, sr), 1e-18)
    env_sq = np.maximum(env_att_sq, env_rel_sq)

    # Convert power envelope directly to dBFS (10 * log10(env_sq) = (10/ln(10)) * ln(env_sq))
    level_db = (10.0 / math.log(10.0)) * np.log(env_sq)
    over_db = level_db - threshold_db
    half_knee = 0.5 * knee_db
    slope = (1.0 / ratio) - 1.0  # negative

    # Soft-knee gain computer (Giannoulis et al.)
    gain_db = np.zeros_like(level_db)
    in_knee = (over_db > -half_knee) & (over_db < half_knee)
    above_knee = over_db >= half_knee

    if knee_db > 0.0 and np.any(in_knee):
        gain_db[in_knee] = slope * ((over_db[in_knee] + half_knee) ** 2) / (2.0 * knee_db)
    if np.any(above_knee):
        gain_db[above_knee] = slope * over_db[above_knee]

    compressed = y * np.exp(gain_db * (math.log(10.0) / 20.0))

    # Makeup gain targeting consistent vocal loudness around -13 to -11.5 dBFS RMS
    cur_rms = _active_rms(compressed, sr)
    if cur_rms > 1e-7:
        target_rms_lin = 10.0 ** (target_rms_db / 20.0)
        makeup_lin = target_rms_lin / cur_rms
        # Clamp makeup gain to sensible studio bounds (-18 dB to +24 dB)
        makeup_lin = min(max(makeup_lin, 10.0 ** (-18.0 / 20.0)), 10.0 ** (24.0 / 20.0))
        compressed = compressed * makeup_lin

    return compressed


def _get_plate_ir(sr: int, rt60_sec: float = 1.05, pre_delay_ms: float = 22.0) -> np.ndarray:
    """Build and cache a lush, deterministic, bandpassed (250-5500 Hz) studio plate IR."""
    key = (sr, int(round(rt60_sec * 1000.0)), int(round(pre_delay_ms * 10.0)))
    cached = _PLATE_IR_CACHE.get(key)
    if cached is not None:
        return cached

    pre_delay_samples = int(round((pre_delay_ms / 1000.0) * sr))
    tail_sec = max(0.45, min(1.35, rt60_sec * 0.95))
    tail_samples = int(round(tail_sec * sr))

    rng = np.random.default_rng(20250417)
    t = np.arange(tail_samples, dtype=np.float64) / float(sr)

    # Smooth plate diffusion build-up + dual-band exponential decay (highs damp faster)
    buildup = 1.0 - np.exp(-t / 0.014)
    decay_body = np.exp(-6.907755278982137 * t / max(rt60_sec, 0.15))
    decay_air = np.exp(-6.907755278982137 * t / max(rt60_sec * 0.55, 0.10))

    noise_body = rng.standard_normal(tail_samples) * buildup * decay_body
    noise_air = rng.standard_normal(tail_samples) * buildup * decay_air

    nyq = 0.5 * sr
    lp_body = butter(2, min(2200.0 / nyq, 0.95), btype="lowpass", output="sos")
    hp_air = butter(2, min(2200.0 / nyq, 0.95), btype="highpass", output="sos")
    tail = 0.72 * sosfilt(lp_body, noise_body) + 0.28 * sosfilt(hp_air, noise_air)

    # Add subtle early plate reflections for studio density
    er_taps_ms = (3.5, 7.2, 11.8, 17.3, 24.1, 31.7)
    er_gains = (0.35, -0.28, 0.24, -0.19, 0.15, -0.11)
    for tap_ms, g in zip(er_taps_ms, er_gains):
        idx = int(round((tap_ms / 1000.0) * sr))
        if idx < tail_samples:
            tail[idx] += g

    # Bandpass wet IR strictly to 250 - 5500 Hz
    bp_lo = min(250.0 / nyq, 0.90)
    bp_hi = min(5500.0 / nyq, 0.95)
    bp_sos = butter(2, [bp_lo, bp_hi], btype="bandpass", output="sos")
    tail = sosfilt(bp_sos, tail)

    # Smooth tail end to zero
    fade_end = min(int(round(0.030 * sr)), tail_samples)
    if fade_end > 1:
        tail[-fade_end:] *= np.linspace(1.0, 0.0, fade_end, dtype=np.float64)

    # Unit L2 energy normalization so wet_mix maps directly to wet/dry RMS ratio
    energy = float(np.sqrt(np.sum(tail * tail)))
    if energy > 1e-12:
        tail /= energy

    ir = np.zeros(pre_delay_samples + tail_samples, dtype=np.float64)
    ir[pre_delay_samples:] = tail

    _PLATE_IR_CACHE[key] = ir
    return ir


def apply_plate_reverb(
    y: np.ndarray,
    sr: int,
    wet_mix: float = 0.15,
    rt60_sec: float = 1.05,
    pre_delay_ms: float = 22.0,
    max_output_samples: int | None = None,
) -> np.ndarray:
    """
    Lush studio plate reverb using fftconvolve with 22 ms pre-delay,
    250-5500 Hz bandpassed wet tail, and ~14-16% wet mix.
    """
    if y.size == 0 or wet_mix <= 0.0:
        return y

    ir = _get_plate_ir(sr, rt60_sec=rt60_sec, pre_delay_ms=pre_delay_ms)
    wet = fftconvolve(y, ir, mode="full")

    # Preserve natural reverb tail where target duration allows, without inflating tight loops
    if max_output_samples is not None and max_output_samples > y.size:
        out_len = min(wet.size, max_output_samples)
    else:
        out_len = y.size

    out = np.zeros(out_len, dtype=np.float64)
    out[: y.size] = y
    out += wet_mix * wet[:out_len]
    return out


def apply_soft_limiter_and_normalize(
    y: np.ndarray,
    sr: int,
    target_peak_dbfs: float = -1.5,
    ceiling_dbfs: float = -1.0,
) -> np.ndarray:
    """
    Vectorized lookahead soft-knee limiter + peak normalize to -1.5 dBFS
    (guaranteed peak <= -1.0 dBFS, zero NaN/Inf, zero hard clipping).
    """
    if y.size == 0:
        return y
    peak = float(np.max(np.abs(y)))
    if peak <= 1e-7:
        return np.zeros_like(y)

    target_peak = 10.0 ** (target_peak_dbfs / 20.0)  # ~0.8414
    ceiling = 10.0 ** (ceiling_dbfs / 20.0)  # ~0.8913
    knee_thresh = 10.0 ** ((target_peak_dbfs - 1.5) / 20.0)  # -3.0 dBFS

    # Lookahead peak envelope (~3 ms window) + 35 ms release
    win = max(1, int(round(0.003 * sr)))
    peak_win = maximum_filter1d(np.abs(y), size=win, mode="constant", cval=0.0)
    peak_rel = _one_pole_smooth(peak_win, 0.035, sr)
    env = np.maximum(peak_win, peak_rel)

    # Smooth soft-knee gain reduction for peaks above knee_thresh
    gain = np.ones_like(y)
    over = env > knee_thresh
    if np.any(over):
        # Softly compress excesses above knee_thresh toward target_peak
        excess = env[over] - knee_thresh
        headroom = max(target_peak - knee_thresh, 1e-4)
        limited_env = knee_thresh + headroom * np.tanh(excess / headroom)
        gain[over] = limited_env / np.maximum(env[over], 1e-12)

    y = y * gain

    # Gentle sample-level soft-knee guard for any fast transient overshoot
    abs_y = np.abs(y)
    hot = abs_y > knee_thresh
    if np.any(hot):
        headroom = max(target_peak - knee_thresh, 1e-4)
        y[hot] = np.sign(y[hot]) * (
            knee_thresh + headroom * np.tanh((abs_y[hot] - knee_thresh) / headroom)
        )

    # Peak normalize to -1.5 dBFS (strictly <= -1.0 dBFS ceiling)
    new_peak = float(np.max(np.abs(y)))
    if new_peak > 1e-7:
        y = y * (target_peak / new_peak)

    y = np.clip(y, -ceiling, ceiling)
    return y


def process_vocal(
    audio_24k: np.ndarray,
    target_duration_sec: float,
    sr_in: int = 24000,
    sr_out: int = 48000,
    voice: str = "female",
    add_reverb: bool = True,
    style: str = "pop",
) -> Tuple[np.ndarray, int]:
    """
    Studio-grade vectorized vocal post-processing chain at 48 kHz:
      a. DC removal + gentle leading silence trim (-42 dB rel. to peak, 15 ms pre-roll)
      b. High-quality polyphase resampling (sr_in -> sr_out)
      c. 2nd-order Butterworth HPF via sosfiltfilt (male 75 Hz / female 95 Hz)
      d. Dynamic split-band de-esser (5.2 - 9.0 kHz, up to 4-5 dB reduction)
      e. 4-band musical biquad EQ (body, mud cut, presence, air shelf)
      f. Soft-knee compressor (8 ms attack / 85 ms release, -18 dBFS, 2.8:1, 6 dB knee) + makeup gain
      g. Lush studio plate reverb via fftconvolve (22 ms pre-delay, 250-5500 Hz wet, ~15% mix)
      h. Clean fades (4 ms in / 45 ms out), pad to target_duration_sec without cutting sung tail,
         soft-knee limiter + peak normalize to -1.5 dBFS (peak <= -1.0 dBFS).
    """
    if sr_in <= 0 or sr_out <= 0:
        raise ValueError(f"Sample rates must be positive (got sr_in={sr_in}, sr_out={sr_out})")

    y = _to_mono_f64(audio_24k)
    target_samples = int(round(max(0.0, float(target_duration_sec)) * sr_out))

    if y.size == 0:
        n = max(1, target_samples if target_samples > 0 else int(round(0.1 * sr_out)))
        return np.zeros(n, dtype=np.float32), sr_out

    if float(np.max(np.abs(y))) <= 1e-8:
        g = math.gcd(sr_in, sr_out)
        n_resampled = int(math.ceil(y.size * (sr_out // g) / (sr_in // g)))
        n = max(1, max(n_resampled, target_samples))
        return np.zeros(n, dtype=np.float32), sr_out

    preset = _STYLE_PRESETS.get((style or "pop").strip().lower(), _STYLE_PRESETS["pop"])

    # a. DC removal + gentle leading silence trim preserving 15 ms pre-roll
    y = trim_leading_silence(y, sr=sr_in, threshold_rel_db=-42.0, pre_roll_ms=15.0)

    # b. High-quality resample sr_in -> sr_out
    if sr_in != sr_out:
        g = math.gcd(sr_in, sr_out)
        y = resample_poly(y, up=sr_out // g, down=sr_in // g).astype(np.float64, copy=False)

    # c. High-pass filter (male: 75 Hz, female: 95 Hz)
    y = apply_highpass(y, sr=sr_out, voice=voice)

    # d. Dynamic de-esser (5.2 - 9.0 kHz)
    y = apply_deesser(y, sr=sr_out, low_hz=5200.0, high_hz=9000.0, max_atten_db=4.5)

    # e. Musical vocal EQ (4-band biquad SOS)
    y = apply_vocal_eq(y, sr=sr_out, voice=voice, preset=preset)

    # f. Smooth soft-knee vocal compressor + loudness-targeted makeup gain
    y = apply_compressor(
        y,
        sr=sr_out,
        threshold_db=preset["comp_thresh_db"],
        ratio=preset["comp_ratio"],
        knee_db=preset["comp_knee_db"],
        attack_ms=8.0,
        release_ms=85.0,
        target_rms_db=preset["target_rms_db"],
    )

    # g. Lush studio plate reverb (fftconvolve, 22 ms pre-delay, 250-5500 Hz wet, ~15% mix)
    if add_reverb and preset["reverb_wet"] > 0.0:
        max_out = target_samples if target_samples > y.size else None
        y = apply_plate_reverb(
            y,
            sr=sr_out,
            wet_mix=preset["reverb_wet"],
            rt60_sec=preset["reverb_rt60"],
            pre_delay_ms=22.0,
            max_output_samples=max_out,
        )

    # h1. Clean fades (4 ms fade-in, 45 ms fade-out)
    fade_in = min(int(round(0.004 * sr_out)), y.size)
    if fade_in > 1:
        y[:fade_in] *= np.linspace(0.0, 1.0, fade_in, dtype=np.float64)

    fade_out = min(int(round(0.045 * sr_out)), y.size)
    if fade_out > 1:
        y[-fade_out:] *= np.linspace(1.0, 0.0, fade_out, dtype=np.float64)

    # h2. Pad to target_duration_sec without cutting off sung tail
    if target_samples > 0:
        if y.size < target_samples:
            padded = np.zeros(target_samples, dtype=np.float64)
            padded[: y.size] = y
            y = padded
        elif y.size > target_samples:
            peak_now = float(np.max(np.abs(y)))
            if peak_now > 1e-7:
                tail_thresh = peak_now * (10.0 ** (-50.0 / 20.0))
                active = np.flatnonzero(np.abs(y) >= tail_thresh)
                last_active = (
                    int(active[-1]) + int(round(0.045 * sr_out))
                    if active.size > 0
                    else target_samples
                )
                keep_len = max(target_samples, min(y.size, last_active))
                if keep_len < y.size:
                    y = y[:keep_len]
                    fo = min(int(round(0.045 * sr_out)), y.size)
                    if fo > 1:
                        y[-fo:] *= np.linspace(1.0, 0.0, fo, dtype=np.float64)

    # h3. Soft-knee limiter + peak normalize to -1.5 dBFS (peak <= -1.0 dBFS)
    y = apply_soft_limiter_and_normalize(y, sr=sr_out, target_peak_dbfs=-1.5, ceiling_dbfs=-1.0)

    # Final finite guarantee
    if not np.all(np.isfinite(y)):
        y = np.nan_to_num(y, nan=0.0, posinf=0.0, neginf=0.0)

    return y.astype(np.float32), sr_out
