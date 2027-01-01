#!/usr/bin/env python3
"""
Objective singing quality evaluation harness for Disco Live Coder (SoulX-Singer).

Modes:
  1. Evaluate an existing directory of WAV files:
       python tools/singer/eval_singing.py --dir <path>
  2. Render the standard 6-clip suite (3 phrases x 2 voices) against a running server
     and evaluate the rendered WAVs:
       python tools/singer/eval_singing.py --url http://127.0.0.1:5173/api/sing --out-dir <path>
  3. Compare two metrics JSON files side-by-side:
       python tools/singer/eval_singing.py --compare baseline.json candidate.json

Pure numpy + scipy + soundfile for all acoustic metrics.
Optional faster_whisper / whisper ASR WER if installed; otherwise reports wer: null.
"""

from __future__ import annotations

import argparse
import datetime
import json
import math
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
import soundfile as sf
from scipy import signal

# ---------------------------------------------------------------------------
# Standard 6-clip evaluation suite (3 phrases x 2 voices)
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class EvalCase:
    case_id: str
    lyrics: str
    key: str
    bpm: int
    bars: int


STANDARD_CASES: Tuple[EvalCase, ...] = (
    EvalCase(case_id="c1", lyrics="make it happen", key="Am", bpm=122, bars=1),
    EvalCase(case_id="c2", lyrics="mister sandman bring me a dream", key="C", bpm=118, bars=2),
    EvalCase(case_id="c3", lyrics="we are dancing under neon lights tonight", key="Am", bpm=120, bars=2),
)

STANDARD_VOICES: Tuple[str, ...] = ("female", "male")

CASE_BY_ID: Dict[str, EvalCase] = {c.case_id: c for c in STANDARD_CASES}


def infer_reference_lyrics(filename: str) -> Optional[str]:
    """Infer standard reference lyrics from filenames like 'female-c1.wav' or 'male_c2.wav'."""
    stem = Path(filename).stem.lower()
    m = re.search(r"(?:^|[-_])(c[1-3])(?:$|[-_])", stem)
    if m and m.group(1) in CASE_BY_ID:
        return CASE_BY_ID[m.group(1)].lyrics
    return None


# ---------------------------------------------------------------------------
# Audio loading & preprocessing
# ---------------------------------------------------------------------------

def load_mono_audio(path: Path) -> Tuple[np.ndarray, int]:
    """Load WAV as mono float64 in [-1, 1]."""
    data, sr = sf.read(str(path), dtype="float64", always_2d=False)
    if data.ndim > 1:
        data = np.mean(data, axis=1)
    return np.asarray(data, dtype=np.float64), int(sr)


# ---------------------------------------------------------------------------
# YIN F0 estimator (pure numpy/scipy, FFT-accelerated difference function)
# ---------------------------------------------------------------------------

def _yin_frame_f0(
    frame: np.ndarray,
    sr: int,
    fmin: float,
    fmax: float,
    threshold: float = 0.22,
) -> Tuple[float, float]:
    """
    Estimate F0 (Hz) and YIN confidence (min CMNDF) for a single frame.
    Returns (0.0, 1.0) when unvoiced.
    """
    n = frame.size
    tau_min = max(2, int(math.floor(sr / fmax)))
    tau_max = min(n // 2, int(math.ceil(sr / fmin)))
    if tau_max <= tau_min + 2:
        return 0.0, 1.0

    # Zero-mean frame
    x = frame - np.mean(frame)
    w = n - tau_max
    if w < 16:
        return 0.0, 1.0

    # Compute YIN difference function d(tau) = sum_{j=0}^{W-1} (x[j] - x[j+tau])^2
    # = E0 + E_tau - 2 * cross_corr(tau)
    x0 = x[:w]
    energy0 = float(np.dot(x0, x0))
    if energy0 <= 1e-12:
        return 0.0, 1.0

    # Cumulative energy of shifted windows x[tau : tau + w]
    sq = x * x
    csum = np.concatenate(([0.0], np.cumsum(sq)))
    e_tau = csum[w : w + tau_max + 1] - csum[0 : tau_max + 1]

    # Cross-correlation via FFT: corr[tau] = sum_{j=0}^{w-1} x[j] * x[j + tau]
    nfft = 1 << int(math.ceil(math.log2(n + w)))
    fx = np.fft.rfft(x, n=nfft)
    fx0 = np.fft.rfft(x0, n=nfft)
    corr = np.fft.irfft(fx * np.conj(fx0), n=nfft)[: tau_max + 1]

    d = np.maximum(0.0, energy0 + e_tau - 2.0 * corr)
    d[0] = 0.0

    # Cumulative mean normalized difference function (CMNDF)
    cmndf = np.ones(tau_max + 1, dtype=np.float64)
    running_sum = np.cumsum(d[1:])
    lags = np.arange(1, tau_max + 1, dtype=np.float64)
    cmndf[1:] = np.where(running_sum > 1e-12, d[1:] * lags / np.maximum(running_sum, 1e-12), 1.0)

    # Search for first local minimum below threshold in [tau_min, tau_max]
    search = cmndf[tau_min : tau_max + 1]
    best_tau = -1
    below = np.flatnonzero(search < threshold)
    if below.size > 0:
        idx = int(below[0]) + tau_min
        while idx + 1 <= tau_max and cmndf[idx + 1] < cmndf[idx]:
            idx += 1
        best_tau = idx
    else:
        return 0.0, float(np.min(search))

    min_val = float(cmndf[best_tau])

    # Parabolic interpolation around best_tau
    tau_interp = float(best_tau)
    if 1 <= best_tau < tau_max:
        y_m1 = cmndf[best_tau - 1]
        y_0 = cmndf[best_tau]
        y_p1 = cmndf[best_tau + 1]
        denom = y_m1 - 2.0 * y_0 + y_p1
        if abs(denom) > 1e-12:
            delta = 0.5 * (y_m1 - y_p1) / denom
            if abs(delta) < 1.0:
                tau_interp = best_tau + delta

    if tau_interp <= 0.0:
        return 0.0, min_val
    f0 = sr / tau_interp
    if f0 < fmin or f0 > fmax:
        return 0.0, min_val
    return float(f0), min_val


def extract_f0_track(
    y: np.ndarray,
    sr: int,
    hop_sec: float = 0.010,
    win_sec: float = 0.040,
    fmin: float = 75.0,
    fmax: float = 800.0,
    yin_threshold: float = 0.22,
) -> Tuple[np.ndarray, np.ndarray, float]:
    """
    Extract F0 contour (0.0 for unvoiced frames) and per-frame RMS dBFS.
    Decimates to <= 24 kHz for fast, accurate YIN estimation.
    Returns (f0_hz, frame_rms_db, frame_rate_hz).
    """
    if y.size == 0 or sr <= 0:
        return np.zeros(0, dtype=np.float64), np.zeros(0, dtype=np.float64), 1.0 / hop_sec

    # Decimate by integer factor to ~16-24 kHz if sr >= 32 kHz
    work = y
    work_sr = sr
    if sr >= 32000 and sr % 2 == 0:
        work = signal.resample_poly(y, up=1, down=2)
        work_sr = sr // 2

    hop = max(1, int(round(hop_sec * work_sr)))
    win = max(64, int(round(win_sec * work_sr)))
    frame_rate = work_sr / float(hop)

    if work.size < win:
        pad = np.zeros(win, dtype=np.float64)
        pad[: work.size] = work
        work = pad

    n_frames = 1 + (work.size - win) // hop
    f0 = np.zeros(n_frames, dtype=np.float64)
    rms_db = np.full(n_frames, -120.0, dtype=np.float64)

    peak_abs = float(np.max(np.abs(work)))
    # Silence gate: max of -45 dBFS or -38 dB below peak
    gate_lin = max(10.0 ** (-45.0 / 20.0), peak_abs * (10.0 ** (-38.0 / 20.0)))

    for i in range(n_frames):
        start = i * hop
        frame = work[start : start + win]
        rms = float(np.sqrt(np.mean(frame * frame)))
        rms_db[i] = 20.0 * math.log10(rms + 1e-12)
        if rms < gate_lin:
            continue
        est_f0, _ = _yin_frame_f0(frame, work_sr, fmin=fmin, fmax=fmax, threshold=yin_threshold)
        f0[i] = est_f0

    return f0, rms_db, frame_rate


# ---------------------------------------------------------------------------
# Pitch & Vibrato metrics
# ---------------------------------------------------------------------------

def compute_pitch_and_vibrato(
    f0_hz: np.ndarray,
    frame_rate_hz: float,
) -> Dict[str, Any]:
    """Compute voiced_ratio, f0_median_hz, vibrato_amp_cents, vibrato_rate_hz, jitter, jump_rate."""
    n_frames = f0_hz.size
    if n_frames == 0:
        return {
            "voiced_ratio": 0.0,
            "f0_median_hz": None,
            "vibrato_amp_cents": 0.0,
            "vibrato_rate_hz": None,
            "pitch_jitter_cents": 0.0,
            "pitch_jump_rate": 0.0,
        }

    voiced_mask = f0_hz > 0.0
    n_voiced = int(np.sum(voiced_mask))
    voiced_ratio = float(n_voiced / n_frames)

    if n_voiced == 0:
        return {
            "voiced_ratio": 0.0,
            "f0_median_hz": None,
            "vibrato_amp_cents": 0.0,
            "vibrato_rate_hz": None,
            "pitch_jitter_cents": 0.0,
            "pitch_jump_rate": 0.0,
        }

    f0_median = float(np.median(f0_hz[voiced_mask]))

    # Convert voiced frames to cents relative to median F0
    cents = np.full(n_frames, np.nan, dtype=np.float64)
    cents[voiced_mask] = 1200.0 * np.log2(f0_hz[voiced_mask] / f0_median)

    # Adjacent voiced frame differences
    adj_mask = voiced_mask[:-1] & voiced_mask[1:]
    n_adj = int(np.sum(adj_mask))
    if n_adj > 0:
        diffs = np.abs(cents[1:][adj_mask] - cents[:-1][adj_mask])
        pitch_jump_rate = float(np.mean(diffs > 100.0))
    else:
        pitch_jump_rate = 0.0

    # Local 3-point pitch jitter (PPQ3-like curvature in cents) on within-note voiced triplets
    # Excludes note transitions (>100c jumps) so melody intervals do not inflate jitter.
    triplet_errs: List[float] = []
    for i in range(1, n_frames - 1):
        if voiced_mask[i - 1] and voiced_mask[i] and voiced_mask[i + 1]:
            d1 = abs(cents[i] - cents[i - 1])
            d2 = abs(cents[i + 1] - cents[i])
            if d1 <= 100.0 and d2 <= 100.0:
                pred = 0.5 * (cents[i - 1] + cents[i + 1])
                triplet_errs.append(abs(cents[i] - pred))
    pitch_jitter_cents = float(np.mean(triplet_errs)) if triplet_errs else 0.0

    # Vibrato analysis on contiguous voiced segments >= 250 ms (split on >100c jumps)
    min_seg_frames = max(10, int(math.ceil(0.250 * frame_rate_hz)))
    segments: List[np.ndarray] = []
    cur: List[float] = []
    for i in range(n_frames):
        if voiced_mask[i]:
            if cur and abs(cents[i] - cur[-1]) > 100.0:
                if len(cur) >= min_seg_frames:
                    segments.append(np.asarray(cur, dtype=np.float64))
                cur = [float(cents[i])]
            else:
                cur.append(float(cents[i]))
        else:
            if len(cur) >= min_seg_frames:
                segments.append(np.asarray(cur, dtype=np.float64))
            cur = []
    if len(cur) >= min_seg_frames:
        segments.append(np.asarray(cur, dtype=np.float64))

    vib_amps: List[float] = []
    vib_rates: List[float] = []
    vib_weights: List[float] = []

    for seg in segments:
        seg_len = seg.size
        # Linear detrend to remove slow pitch drift / portamento
        t = np.arange(seg_len, dtype=np.float64)
        slope, intercept = np.polyfit(t, seg, 1)
        detrended = seg - (slope * t + intercept)

        # Hann-windowed zero-padded FFT
        win = np.hanning(seg_len)
        win_sum = float(np.sum(win))
        if win_sum <= 1e-12:
            continue
        nfft = max(1024, 1 << int(math.ceil(math.log2(seg_len * 4))))
        spec = np.abs(np.fft.rfft(detrended * win, n=nfft))
        freqs = np.fft.rfftfreq(nfft, d=1.0 / frame_rate_hz)

        # Vibrato band: 4.5 - 7.0 Hz
        band_idx = np.flatnonzero((freqs >= 4.5) & (freqs <= 7.0))
        if band_idx.size == 0:
            continue

        local_peak = int(band_idx[int(np.argmax(spec[band_idx]))])
        peak_mag = float(spec[local_peak])
        peak_freq = float(freqs[local_peak])

        # Parabolic refinement of peak frequency if interior bin
        if 1 <= local_peak < spec.size - 1:
            y_m1, y_0, y_p1 = spec[local_peak - 1], spec[local_peak], spec[local_peak + 1]
            denom = y_m1 - 2.0 * y_0 + y_p1
            if denom < -1e-12:
                delta = 0.5 * (y_m1 - y_p1) / denom
                if abs(delta) < 1.0:
                    df = freqs[1] - freqs[0]
                    peak_freq = float(np.clip(peak_freq + delta * df, 4.5, 7.0))
                    peak_mag = float(y_0 - 0.25 * (y_m1 - y_p1) * delta)

        # Zero-to-peak amplitude in cents for a Hann-windowed sinusoid
        amp_cents = 2.0 * peak_mag / win_sum
        vib_amps.append(amp_cents)
        vib_rates.append(peak_freq)
        vib_weights.append(float(seg_len))

    if vib_weights:
        w_arr = np.asarray(vib_weights, dtype=np.float64)
        w_sum = float(np.sum(w_arr))
        vibrato_amp_cents = float(np.sum(np.asarray(vib_amps) * w_arr) / w_sum)
        vibrato_rate_hz: Optional[float] = float(np.sum(np.asarray(vib_rates) * w_arr) / w_sum)
    else:
        vibrato_amp_cents = 0.0
        vibrato_rate_hz = None

    return {
        "voiced_ratio": round(voiced_ratio, 4),
        "f0_median_hz": round(f0_median, 2),
        "vibrato_amp_cents": round(vibrato_amp_cents, 2),
        "vibrato_rate_hz": round(vibrato_rate_hz, 2) if vibrato_rate_hz is not None else None,
        "pitch_jitter_cents": round(pitch_jitter_cents, 2),
        "pitch_jump_rate": round(pitch_jump_rate, 4),
    }


# ---------------------------------------------------------------------------
# Spectral & Clarity metrics (pure numpy/scipy)
# ---------------------------------------------------------------------------

def compute_hnr_db(
    y: np.ndarray,
    sr: int,
    f0_hz: np.ndarray,
    hop_sec: float = 0.010,
    win_sec: float = 0.040,
    fmin: float = 75.0,
    fmax: float = 800.0,
) -> float:
    """
    Boersma (1993) autocorrelation-based Harmonic-to-Noise Ratio (dB)
    computed across voiced frames.
    """
    if y.size == 0 or f0_hz.size == 0:
        return 0.0

    # Decimate to <= 24 kHz for consistency with F0 track & speed
    work = y
    work_sr = sr
    if sr >= 32000 and sr % 2 == 0:
        work = signal.resample_poly(y, up=1, down=2)
        work_sr = sr // 2

    hop = max(1, int(round(hop_sec * work_sr)))
    win_len = max(64, int(round(win_sec * work_sr)))
    if work.size < win_len:
        return 0.0

    tau_min = max(2, int(math.floor(work_sr / fmax)))
    tau_max = min(win_len // 2, int(math.ceil(work_sr / fmin)))
    if tau_max <= tau_min + 1:
        return 0.0

    window = np.hanning(win_len)
    nfft = 1 << int(math.ceil(math.log2(2 * win_len)))

    # Normalized autocorrelation of the Hann window
    fw = np.fft.rfft(window, n=nfft)
    rw = np.fft.irfft(fw * np.conj(fw), n=nfft)[: tau_max + 1]
    rw = rw / max(float(rw[0]), 1e-12)

    hnr_vals: List[float] = []
    n_frames = min(f0_hz.size, 1 + (work.size - win_len) // hop)
    for i in range(n_frames):
        if f0_hz[i] <= 0.0:
            continue
        start = i * hop
        frame = work[start : start + win_len]
        frame = (frame - np.mean(frame)) * window
        fx = np.fft.rfft(frame, n=nfft)
        rx = np.fft.irfft(fx * np.conj(fx), n=nfft)[: tau_max + 1]
        if rx[0] <= 1e-12:
            continue
        rx_norm = rx / float(rx[0])
        # Window-compensated autocorrelation
        r_comp = rx_norm[tau_min : tau_max + 1] / np.maximum(rw[tau_min : tau_max + 1], 1e-3)
        r_max = float(np.max(r_comp))
        r_max = float(np.clip(r_max, 1e-6, 1.0 - 1e-6))
        hnr_vals.append(10.0 * math.log10(r_max / (1.0 - r_max)))

    if not hnr_vals:
        return 0.0
    return float(np.median(hnr_vals))


def compute_spectral_metrics(
    y: np.ndarray,
    sr: int,
    f0_hz: np.ndarray,
) -> Dict[str, float]:
    """Compute hnr_db, sibilance_ratio_db, spectral_flatness, sub_rumble_db."""
    if y.size == 0 or sr <= 0:
        return {
            "hnr_db": 0.0,
            "sibilance_ratio_db": -60.0,
            "spectral_flatness": 0.0,
            "sub_rumble_db": -60.0,
        }

    hnr_db = compute_hnr_db(y, sr, f0_hz)

    # Extract active regions (above -40 dBFS) for spectral balance so trailing silence doesn't skew PSD
    peak = float(np.max(np.abs(y)))
    thresh = max(10.0 ** (-45.0 / 20.0), peak * (10.0 ** (-40.0 / 20.0)))
    # Frame-level activity mask (20 ms frames)
    frame_len = max(128, int(round(0.020 * sr)))
    hop_len = frame_len // 2
    n_frames = max(1, 1 + max(0, y.size - frame_len) // hop_len)

    active_chunks: List[np.ndarray] = []
    flatness_vals: List[float] = []
    win = np.hanning(frame_len)
    freqs_stft = np.fft.rfftfreq(frame_len, d=1.0 / sr)
    vox_band_stft = (freqs_stft >= 100.0) & (freqs_stft <= min(12000.0, sr * 0.48))

    for i in range(n_frames):
        start = i * hop_len
        seg = y[start : start + frame_len]
        if seg.size < frame_len:
            seg = np.pad(seg, (0, frame_len - seg.size))
        rms = float(np.sqrt(np.mean(seg * seg)))
        if rms < thresh:
            continue
        active_chunks.append(seg)
        psd_frame = np.abs(np.fft.rfft(seg * win)) ** 2
        band_psd = np.maximum(psd_frame[vox_band_stft], 1e-20)
        geo_mean = float(np.exp(np.mean(np.log(band_psd))))
        arith_mean = float(np.mean(band_psd))
        if arith_mean > 1e-20:
            flatness_vals.append(geo_mean / arith_mean)

    spectral_flatness = float(np.mean(flatness_vals)) if flatness_vals else 0.0

    # Welch PSD with fine low-frequency resolution for sub-rumble (<75 Hz) and sibilance (5.5-9.0 kHz)
    psd_input = y if y.size >= 4096 else np.pad(y, (0, 4096 - y.size))
    nperseg = min(4096, psd_input.size)
    freqs, psd = signal.welch(psd_input, fs=sr, nperseg=nperseg, noverlap=nperseg // 2)

    # Sibilance ratio: 5.5-9.0 kHz vs 0.3-3.0 kHz
    sib_mask = (freqs >= 5500.0) & (freqs <= 9000.0)
    mid_mask = (freqs >= 300.0) & (freqs <= 3000.0)
    e_sib = float(np.sum(psd[sib_mask])) if np.any(sib_mask) else 0.0
    e_mid = float(np.sum(psd[mid_mask])) if np.any(mid_mask) else 0.0
    sibilance_ratio_db = 10.0 * math.log10((e_sib + 1e-18) / (e_mid + 1e-18))

    # Sub-rumble: <75 Hz (excluding DC bin 0 Hz) vs vocal band (100-4000 Hz)
    sub_mask = (freqs > 0.0) & (freqs < 75.0)
    vox_mask = (freqs >= 100.0) & (freqs <= 4000.0)
    e_sub = float(np.sum(psd[sub_mask])) if np.any(sub_mask) else 0.0
    e_vox = float(np.sum(psd[vox_mask])) if np.any(vox_mask) else 0.0
    sub_rumble_db = 10.0 * math.log10((e_sub + 1e-18) / (e_vox + 1e-18))

    return {
        "hnr_db": round(hnr_db, 2),
        "sibilance_ratio_db": round(sibilance_ratio_db, 2),
        "spectral_flatness": round(spectral_flatness, 4),
        "sub_rumble_db": round(sub_rumble_db, 2),
    }


# ---------------------------------------------------------------------------
# Loudness & Dynamics
# ---------------------------------------------------------------------------

def compute_loudness_metrics(y: np.ndarray, sr: int) -> Dict[str, Any]:
    """Compute rms_dbfs, peak_dbfs, crest_factor_db, clipping_samples, duration_sec."""
    if y.size == 0 or sr <= 0:
        return {
            "duration_sec": 0.0,
            "rms_dbfs": -120.0,
            "peak_dbfs": -120.0,
            "crest_factor_db": 0.0,
            "clipping_samples": 0,
        }

    rms = float(np.sqrt(np.mean(y * y)))
    peak = float(np.max(np.abs(y)))
    rms_dbfs = 20.0 * math.log10(rms + 1e-12)
    peak_dbfs = 20.0 * math.log10(peak + 1e-12)
    crest_factor_db = peak_dbfs - rms_dbfs
    clipping_samples = int(np.sum(np.abs(y) >= 0.999))

    return {
        "duration_sec": round(y.size / float(sr), 3),
        "rms_dbfs": round(rms_dbfs, 2),
        "peak_dbfs": round(peak_dbfs, 2),
        "crest_factor_db": round(crest_factor_db, 2),
        "clipping_samples": clipping_samples,
    }


# ---------------------------------------------------------------------------
# Optional ASR WER (faster_whisper or openai-whisper)
# ---------------------------------------------------------------------------

class _AsrHelper:
    """Lazy loader for faster_whisper or whisper; cleanly no-ops if neither is installed."""

    def __init__(self) -> None:
        self._checked = False
        self._backend: Optional[str] = None
        self._model: Any = None

    def _init(self) -> None:
        if self._checked:
            return
        self._checked = True
        try:
            from faster_whisper import WhisperModel  # type: ignore[import-not-found]
            self._model = WhisperModel("base.en", device="cpu", compute_type="int8")
            self._backend = "faster_whisper"
            return
        except Exception:
            pass
        try:
            import whisper  # type: ignore[import-not-found]
            self._model = whisper.load_model("base.en")
            self._backend = "whisper"
            return
        except Exception:
            pass
        self._backend = None

    @property
    def available(self) -> bool:
        self._init()
        return self._backend is not None

    def transcribe(self, wav_path: Path) -> Optional[str]:
        self._init()
        if self._backend == "faster_whisper":
            segments, _ = self._model.transcribe(str(wav_path), language="en")
            return " ".join(seg.text.strip() for seg in segments).strip()
        if self._backend == "whisper":
            res = self._model.transcribe(str(wav_path), language="en", fp16=False)
            return str(res.get("text", "")).strip()
        return None


_ASR = _AsrHelper()


def _normalize_words(text: str) -> List[str]:
    cleaned = re.sub(r"[^a-z0-9\s']", " ", text.lower())
    return [w for w in cleaned.split() if w]


def compute_wer(reference: str, hypothesis: str) -> float:
    """Standard Word Error Rate via Levenshtein edit distance."""
    ref = _normalize_words(reference)
    hyp = _normalize_words(hypothesis)
    if not ref:
        return 0.0 if not hyp else 1.0
    m, n = len(ref), len(hyp)
    dp = [[0] * (n + 1) for _ in range(m + 1)]
    for i in range(m + 1):
        dp[i][0] = i
    for j in range(n + 1):
        dp[0][j] = j
    for i in range(1, m + 1):
        for j in range(1, n + 1):
            cost = 0 if ref[i - 1] == hyp[j - 1] else 1
            dp[i][j] = min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
    return round(dp[m][n] / float(m), 4)


# ---------------------------------------------------------------------------
# Composite human_score (0 - 100)
# ---------------------------------------------------------------------------

def _band_score(val: float, lo: float, hi: float, margin_lo: float, margin_hi: float) -> float:
    """1.0 inside [lo, hi], linearly decaying to 0.0 over margin_lo / margin_hi outside."""
    if lo <= val <= hi:
        return 1.0
    if val < lo:
        return max(0.0, 1.0 - (lo - val) / max(margin_lo, 1e-6))
    return max(0.0, 1.0 - (val - hi) / max(margin_hi, 1e-6))


def compute_human_score(metrics: Dict[str, Any]) -> Tuple[float, Dict[str, float]]:
    """
    Weighted 0-100 heuristic combining:
      - Natural vibrato (target 18-38c):                  15 pts
      - Smooth pitch transitions (low jumps & jitter):    20 pts
      - Clean HNR (higher is cleaner, studio >= 28 dB):   20 pts
      - Balanced sibilance (sweet spot -23 to -17 dB):    15 pts
      - Consistent loudness (target -15 to -10 dBFS):     15 pts
      - Low sub-rumble (target <= -40 dB):                10 pts
      - Zero clipping:                                     5 pts
    """
    # 1. Natural vibrato (target 18 - 38 cents, ideal center ~28c)
    vib_amp = float(metrics.get("vibrato_amp_cents", 0.0))
    vib_score = _band_score(vib_amp, 18.0, 38.0, margin_lo=18.0, margin_hi=35.0)

    # 2. Smooth pitch transitions (low adjacent jumps >100c & low local curvature jitter)
    jump_rate = float(metrics.get("pitch_jump_rate", 0.0))
    jitter = float(metrics.get("pitch_jitter_cents", 0.0))
    voiced_ratio = float(metrics.get("voiced_ratio", 0.0))
    jump_score = _band_score(jump_rate, 0.0, 0.005, margin_lo=0.005, margin_hi=0.06)
    jitter_score = _band_score(jitter, 0.0, 1.5, margin_lo=1.0, margin_hi=12.0)
    voiced_factor = min(1.0, voiced_ratio / 0.25) if voiced_ratio < 0.25 else 1.0
    pitch_smooth_score = (0.50 * jump_score + 0.50 * jitter_score) * voiced_factor

    # 3. Clean HNR (smooth ramp 6 dB -> 28 dB so improvements above 20 dB remain visible)
    hnr = float(metrics.get("hnr_db", 0.0))
    hnr_score = float(np.clip((hnr - 6.0) / 22.0, 0.0, 1.0))

    # 4. Balanced sibilance (sweet spot -23 to -17 dB; penalize muffled < -23 or harsh > -17)
    sib = float(metrics.get("sibilance_ratio_db", -60.0))
    sib_score = _band_score(sib, -23.0, -17.0, margin_lo=16.0, margin_hi=10.0)

    # 5. Consistent loudness (target -15 to -10 dBFS)
    rms = float(metrics.get("rms_dbfs", -120.0))
    loudness_score = _band_score(rms, -15.0, -10.0, margin_lo=8.0, margin_hi=5.0)

    # 6. Low sub-rumble (<= -42 dB ideal studio HPF, 0 at -12 dB)
    sub = float(metrics.get("sub_rumble_db", -60.0))
    sub_score = float(np.clip((-12.0 - sub) / 30.0, 0.0, 1.0))

    # 7. Zero clipping
    clips = int(metrics.get("clipping_samples", 0))
    clip_score = 1.0 if clips == 0 else max(0.0, 1.0 - clips / 10.0)

    breakdown = {
        "vibrato": round(vib_score * 15.0, 2),
        "pitch_smoothness": round(pitch_smooth_score * 20.0, 2),
        "hnr": round(hnr_score * 20.0, 2),
        "sibilance": round(sib_score * 15.0, 2),
        "loudness": round(loudness_score * 15.0, 2),
        "sub_rumble": round(sub_score * 10.0, 2),
        "clipping": round(clip_score * 5.0, 2),
    }
    total = round(sum(breakdown.values()), 2)
    return total, breakdown


# ---------------------------------------------------------------------------
# Single-clip & directory evaluation
# ---------------------------------------------------------------------------

def evaluate_wav(
    wav_path: Path,
    reference_lyrics: Optional[str] = None,
    enable_asr: bool = True,
) -> Dict[str, Any]:
    y, sr = load_mono_audio(wav_path)
    f0_hz, _, frame_rate = extract_f0_track(y, sr)
    pitch_m = compute_pitch_and_vibrato(f0_hz, frame_rate)
    spec_m = compute_spectral_metrics(y, sr, f0_hz)
    loud_m = compute_loudness_metrics(y, sr)

    ref = reference_lyrics if reference_lyrics is not None else infer_reference_lyrics(wav_path.name)
    wer_val: Optional[float] = None
    asr_text: Optional[str] = None
    if enable_asr and ref and _ASR.available:
        asr_text = _ASR.transcribe(wav_path)
        if asr_text is not None:
            wer_val = compute_wer(ref, asr_text)

    combined: Dict[str, Any] = {
        "file": wav_path.name,
        "sample_rate": sr,
        **loud_m,
        **pitch_m,
        **spec_m,
        "wer": wer_val,
    }
    if ref is not None:
        combined["reference_lyrics"] = ref
    if asr_text is not None:
        combined["asr_transcript"] = asr_text

    score, breakdown = compute_human_score(combined)
    combined["human_score"] = score
    combined["score_breakdown"] = breakdown
    return combined


NUMERIC_SUMMARY_KEYS: Tuple[str, ...] = (
    "human_score",
    "voiced_ratio",
    "f0_median_hz",
    "vibrato_amp_cents",
    "vibrato_rate_hz",
    "pitch_jitter_cents",
    "pitch_jump_rate",
    "hnr_db",
    "sibilance_ratio_db",
    "spectral_flatness",
    "sub_rumble_db",
    "rms_dbfs",
    "peak_dbfs",
    "crest_factor_db",
    "clipping_samples",
    "wer",
)


def summarize_clips(clips: Sequence[Dict[str, Any]]) -> Dict[str, Optional[float]]:
    summary: Dict[str, Optional[float]] = {}
    for key in NUMERIC_SUMMARY_KEYS:
        vals = [float(c[key]) for c in clips if c.get(key) is not None]
        if vals:
            summary[key] = round(float(np.mean(vals)), 4 if key in ("voiced_ratio", "pitch_jump_rate", "spectral_flatness", "wer") else 2)
        else:
            summary[key] = None
    return summary


def evaluate_directory(
    wav_dir: Path,
    enable_asr: bool = True,
    extra_meta: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    wav_files = sorted(wav_dir.glob("*.wav"))
    if not wav_files:
        raise FileNotFoundError(f"No .wav files found in {wav_dir}")

    clips = [evaluate_wav(p, enable_asr=enable_asr) for p in wav_files]
    result: Dict[str, Any] = {
        "evaluated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "source_dir": str(wav_dir),
        "clip_count": len(clips),
        "asr_available": _ASR.available if enable_asr else False,
        "summary": summarize_clips(clips),
        "clips": clips,
    }
    if extra_meta:
        result.update(extra_meta)
    return result


# ---------------------------------------------------------------------------
# HTTP suite rendering (--url http://127.0.0.1:5173/api/sing)
# ---------------------------------------------------------------------------

def render_suite_from_url(url: str, out_dir: Path, timeout_sec: float = 180.0) -> Dict[str, Any]:
    out_dir.mkdir(parents=True, exist_ok=True)
    parsed = urllib.parse.urlparse(url)
    base_origin = f"{parsed.scheme}://{parsed.netloc}"

    render_log: List[Dict[str, Any]] = []
    for voice in STANDARD_VOICES:
        for case in STANDARD_CASES:
            clip_name = f"{voice}-{case.case_id}.wav"
            out_wav = out_dir / clip_name
            payload = json.dumps({
                "lyrics": case.lyrics,
                "voice": voice,
                "key": case.key,
                "bpm": case.bpm,
                "bars": case.bars,
            }).encode("utf-8")

            req = urllib.request.Request(
                url,
                data=payload,
                headers={
                    "Content-Type": "application/json",
                    "Origin": base_origin,
                },
                method="POST",
            )
            t0 = time.perf_counter()
            try:
                with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
                    ctype = (resp.headers.get("Content-Type") or "").lower()
                    body = resp.read()
            except urllib.error.HTTPError as exc:
                err_body = exc.read().decode("utf-8", errors="replace")[:400]
                raise RuntimeError(f"HTTP {exc.code} rendering {clip_name} at {url}: {err_body}") from exc
            elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)

            if "audio/wav" in ctype or body[:4] == b"RIFF":
                wav_bytes = body
                meta: Dict[str, Any] = {"render_ms": elapsed_ms}
            else:
                meta = json.loads(body.decode("utf-8"))
                if not meta.get("ok"):
                    raise RuntimeError(f"Server error rendering {clip_name}: {meta.get('error', meta)}")
                filename = meta.get("filename")
                if not filename:
                    raise RuntimeError(f"Server JSON missing 'filename' for {clip_name}: {meta}")
                wav_url = urllib.parse.urljoin(base_origin + "/", f"samples/vocals/{filename}")
                with urllib.request.urlopen(wav_url, timeout=30.0) as wresp:
                    wav_bytes = wresp.read()

            out_wav.write_bytes(wav_bytes)
            render_log.append({
                "file": clip_name,
                "voice": voice,
                "case_id": case.case_id,
                "elapsed_ms": elapsed_ms,
                "server_render_ms": meta.get("renderMs"),
                "device": meta.get("device"),
                "cached": meta.get("cached"),
            })
            print(f"[eval] Rendered {clip_name} ({len(wav_bytes)} bytes, {elapsed_ms} ms)", file=sys.stderr)

    return evaluate_directory(
        out_dir,
        extra_meta={"server_url": url, "render_log": render_log},
    )


# ---------------------------------------------------------------------------
# Markdown reporting & side-by-side comparison
# ---------------------------------------------------------------------------

def _fmt(val: Any, fmt_spec: str = ".2f", suffix: str = "") -> str:
    if val is None:
        return "n/a"
    return f"{val:{fmt_spec}}{suffix}"


def format_markdown_report(report: Dict[str, Any]) -> str:
    lines: List[str] = []
    lines.append("# Singing Quality Evaluation Report")
    lines.append("")
    lines.append(f"- **Source**: `{report.get('source_dir', '')}`")
    if report.get("server_url"):
        lines.append(f"- **Server URL**: `{report['server_url']}`")
    lines.append(f"- **Clips**: {report.get('clip_count', 0)}")
    lines.append(f"- **ASR Available**: {report.get('asr_available', False)}")
    lines.append("")

    # Per-clip table
    lines.append("## Per-Clip Metrics")
    lines.append("")
    headers = [
        "Clip", "Score", "Voiced", "F0 (Hz)", "Vib (c)", "Vib Hz",
        "Jitter (c)", "Jump%", "HNR (dB)", "Sib (dB)", "Flat",
        "Sub (dB)", "RMS (dBFS)", "Peak", "Crest", "Clips", "WER",
    ]
    lines.append("| " + " | ".join(headers) + " |")
    lines.append("| " + " | ".join(["---"] + ["---:"] * (len(headers) - 1)) + " |")

    for c in report.get("clips", []):
        row = [
            c["file"],
            _fmt(c.get("human_score"), ".1f"),
            _fmt(c.get("voiced_ratio", 0.0) * 100.0, ".1f", "%"),
            _fmt(c.get("f0_median_hz"), ".1f"),
            _fmt(c.get("vibrato_amp_cents"), ".1f"),
            _fmt(c.get("vibrato_rate_hz"), ".2f"),
            _fmt(c.get("pitch_jitter_cents"), ".1f"),
            _fmt(c.get("pitch_jump_rate", 0.0) * 100.0, ".2f", "%"),
            _fmt(c.get("hnr_db"), ".2f"),
            _fmt(c.get("sibilance_ratio_db"), ".2f"),
            _fmt(c.get("spectral_flatness"), ".4f"),
            _fmt(c.get("sub_rumble_db"), ".2f"),
            _fmt(c.get("rms_dbfs"), ".2f"),
            _fmt(c.get("peak_dbfs"), ".2f"),
            _fmt(c.get("crest_factor_db"), ".2f"),
            str(c.get("clipping_samples", 0)),
            _fmt(c.get("wer"), ".3f") if c.get("wer") is not None else "null",
        ]
        lines.append("| " + " | ".join(row) + " |")

    # Summary row
    s = report.get("summary", {})
    lines.append("")
    lines.append("## Aggregate Summary (Mean)")
    lines.append("")
    lines.append("| Metric | Mean |")
    lines.append("| --- | ---: |")
    summary_rows = [
        ("Composite `human_score` (0-100)", _fmt(s.get("human_score"), ".2f")),
        ("Voiced Ratio", _fmt((s["voiced_ratio"] * 100.0) if s.get("voiced_ratio") is not None else None, ".1f", "%")),
        ("F0 Median (Hz)", _fmt(s.get("f0_median_hz"), ".1f")),
        ("Vibrato Amp (cents, target 18-38c)", _fmt(s.get("vibrato_amp_cents"), ".2f")),
        ("Vibrato Rate (Hz, 4.5-7.0 Hz)", _fmt(s.get("vibrato_rate_hz"), ".2f")),
        ("Pitch Jitter (cents)", _fmt(s.get("pitch_jitter_cents"), ".2f")),
        ("Pitch Jump Rate (>100c)", _fmt((s["pitch_jump_rate"] * 100.0) if s.get("pitch_jump_rate") is not None else None, ".2f", "%")),
        ("HNR (dB)", _fmt(s.get("hnr_db"), ".2f")),
        ("Sibilance Ratio (dB)", _fmt(s.get("sibilance_ratio_db"), ".2f")),
        ("Spectral Flatness", _fmt(s.get("spectral_flatness"), ".4f")),
        ("Sub-Rumble (dB)", _fmt(s.get("sub_rumble_db"), ".2f")),
        ("RMS Loudness (dBFS, target -15..-10)", _fmt(s.get("rms_dbfs"), ".2f")),
        ("Peak (dBFS)", _fmt(s.get("peak_dbfs"), ".2f")),
        ("Crest Factor (dB)", _fmt(s.get("crest_factor_db"), ".2f")),
        ("Clipping Samples", _fmt(s.get("clipping_samples"), ".1f")),
        ("ASR WER", _fmt(s.get("wer"), ".3f") if s.get("wer") is not None else "null"),
    ]
    for label, val in summary_rows:
        lines.append(f"| {label} | {val} |")

    lines.append("")
    return "\n".join(lines)


# Metric direction for comparison status:
#   "higher": higher is better
#   "lower": lower is better
#   "band": (lo, hi) closer to target band is better
#   "neutral": informational
METRIC_COMPARE_SPEC: Tuple[Tuple[str, str, str, Any], ...] = (
    ("human_score", "Composite human_score", ".2f", "higher"),
    ("voiced_ratio", "Voiced Ratio", ".4f", "higher"),
    ("vibrato_amp_cents", "Vibrato Amp (cents)", ".2f", ("band", 18.0, 38.0)),
    ("vibrato_rate_hz", "Vibrato Rate (Hz)", ".2f", "neutral"),
    ("pitch_jitter_cents", "Pitch Jitter (cents)", ".2f", "lower"),
    ("pitch_jump_rate", "Pitch Jump Rate", ".4f", "lower"),
    ("hnr_db", "HNR (dB)", ".2f", "higher"),
    ("sibilance_ratio_db", "Sibilance Ratio (dB)", ".2f", ("band", -23.0, -17.0)),
    ("spectral_flatness", "Spectral Flatness", ".4f", "lower"),
    ("sub_rumble_db", "Sub-Rumble (dB)", ".2f", "lower"),
    ("rms_dbfs", "RMS Loudness (dBFS)", ".2f", ("band", -15.0, -10.0)),
    ("peak_dbfs", "Peak (dBFS)", ".2f", "neutral"),
    ("crest_factor_db", "Crest Factor (dB)", ".2f", "neutral"),
    ("clipping_samples", "Clipping Samples", ".1f", "lower"),
    ("wer", "ASR WER", ".4f", "lower"),
)


def _dist_to_band(val: float, lo: float, hi: float) -> float:
    if lo <= val <= hi:
        return 0.0
    return (lo - val) if val < lo else (val - hi)


def _judge_delta(base: Optional[float], cand: Optional[float], spec: Any) -> str:
    if base is None or cand is None:
        return "n/a"
    diff = cand - base
    if abs(diff) < 1e-6:
        return "="
    if spec == "neutral":
        return "~"
    if spec == "higher":
        return "BETTER" if diff > 0 else "WORSE"
    if spec == "lower":
        return "BETTER" if diff < 0 else "WORSE"
    if isinstance(spec, tuple) and spec[0] == "band":
        _, lo, hi = spec
        d_base = _dist_to_band(base, lo, hi)
        d_cand = _dist_to_band(cand, lo, hi)
        if abs(d_cand - d_base) < 1e-6:
            return "="
        return "BETTER" if d_cand < d_base else "WORSE"
    return "~"


def format_comparison_markdown(
    baseline: Dict[str, Any],
    candidate: Dict[str, Any],
    baseline_label: str,
    candidate_label: str,
) -> str:
    lines: List[str] = []
    lines.append("# Singing Quality Comparison")
    lines.append("")
    lines.append(f"- **Baseline**: `{baseline_label}`")
    lines.append(f"- **Candidate**: `{candidate_label}`")
    lines.append("")
    lines.append("## Aggregate Metric Deltas")
    lines.append("")
    lines.append("| Metric | Baseline | Candidate | Delta | Verdict |")
    lines.append("| --- | ---: | ---: | ---: | :---: |")

    b_sum = baseline.get("summary", {})
    c_sum = candidate.get("summary", {})
    for key, label, fmt_spec, direction in METRIC_COMPARE_SPEC:
        bv = b_sum.get(key)
        cv = c_sum.get(key)
        if bv is None and cv is None:
            delta_str = "n/a"
        elif bv is not None and cv is not None:
            delta = cv - bv
            sign = "+" if delta > 0 else ""
            delta_str = f"{sign}{delta:{fmt_spec}}"
        else:
            delta_str = "n/a"
        verdict = _judge_delta(bv, cv, direction)
        lines.append(
            f"| {label} | {_fmt(bv, fmt_spec)} | {_fmt(cv, fmt_spec)} | {delta_str} | {verdict} |"
        )

    # Per-clip comparison
    b_clips = {c["file"]: c for c in baseline.get("clips", [])}
    c_clips = {c["file"]: c for c in candidate.get("clips", [])}
    all_files = sorted(set(b_clips.keys()) | set(c_clips.keys()))

    lines.append("")
    lines.append("## Per-Clip Comparison")
    lines.append("")
    lines.append("| Clip | Base Score | Cand Score | Score Δ | HNR Δ (dB) | Vib Δ (c) | Jitter Δ (c) | RMS Δ (dB) |")
    lines.append("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |")

    def _dstr(a: Optional[float], b: Optional[float], fmt_spec: str = ".2f") -> str:
        if a is None or b is None:
            return "n/a"
        d = b - a
        return f"{'+' if d > 0 else ''}{d:{fmt_spec}}"

    for fname in all_files:
        bc = b_clips.get(fname, {})
        cc = c_clips.get(fname, {})
        lines.append(
            f"| {fname} | {_fmt(bc.get('human_score'), '.1f')} | {_fmt(cc.get('human_score'), '.1f')} | "
            f"{_dstr(bc.get('human_score'), cc.get('human_score'), '.1f')} | "
            f"{_dstr(bc.get('hnr_db'), cc.get('hnr_db'), '.2f')} | "
            f"{_dstr(bc.get('vibrato_amp_cents'), cc.get('vibrato_amp_cents'), '.1f')} | "
            f"{_dstr(bc.get('pitch_jitter_cents'), cc.get('pitch_jitter_cents'), '.1f')} | "
            f"{_dstr(bc.get('rms_dbfs'), cc.get('rms_dbfs'), '.2f')} |"
        )

    lines.append("")
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="Objective singing quality evaluation harness (SoulX-Singer).",
    )
    mode = p.add_mutually_exclusive_group(required=True)
    mode.add_argument(
        "--dir",
        type=Path,
        help="Evaluate all .wav files in this directory.",
    )
    mode.add_argument(
        "--url",
        type=str,
        help="Render the standard 6-clip suite against this HTTP endpoint (e.g. http://127.0.0.1:5173/api/sing).",
    )
    mode.add_argument(
        "--compare",
        nargs=2,
        metavar=("BASELINE_JSON", "CANDIDATE_JSON"),
        help="Compare two metrics JSON files and print a side-by-side Markdown delta table.",
    )
    p.add_argument(
        "--out-dir",
        type=Path,
        default=None,
        help="Output directory for rendered WAVs, metrics.json, and report.md.",
    )
    p.add_argument(
        "--out-json",
        type=Path,
        default=None,
        help="Explicit path to write metrics JSON.",
    )
    p.add_argument(
        "--out-md",
        type=Path,
        default=None,
        help="Explicit path to write Markdown report.",
    )
    p.add_argument(
        "--no-asr",
        action="store_true",
        help="Skip optional Whisper / faster_whisper ASR transcription.",
    )
    p.add_argument(
        "--timeout",
        type=float,
        default=180.0,
        help="HTTP request timeout in seconds for --url mode (default: 180).",
    )
    return p


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    if args.compare:
        base_path = Path(args.compare[0])
        cand_path = Path(args.compare[1])
        baseline = json.loads(base_path.read_text(encoding="utf-8"))
        candidate = json.loads(cand_path.read_text(encoding="utf-8"))
        md = format_comparison_markdown(baseline, candidate, str(base_path), str(cand_path))
        print(md)
        if args.out_md:
            args.out_md.parent.mkdir(parents=True, exist_ok=True)
            args.out_md.write_text(md, encoding="utf-8")
        return 0

    if args.url:
        out_dir = args.out_dir or Path("eval_output")
        report = render_suite_from_url(args.url, out_dir, timeout_sec=args.timeout)
        json_path = args.out_json or (out_dir / "metrics.json")
        md_path = args.out_md or (out_dir / "report.md")
    else:
        wav_dir: Path = args.dir
        report = evaluate_directory(wav_dir, enable_asr=not args.no_asr)
        json_path = args.out_json or ((args.out_dir / "metrics.json") if args.out_dir else None)
        md_path = args.out_md or ((args.out_dir / "report.md") if args.out_dir else None)

    md = format_markdown_report(report)
    print(md)

    if json_path is not None:
        json_path.parent.mkdir(parents=True, exist_ok=True)
        json_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    if md_path is not None:
        md_path.parent.mkdir(parents=True, exist_ok=True)
        md_path.write_text(md, encoding="utf-8")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
