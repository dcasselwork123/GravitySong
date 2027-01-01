"""
Disco Live Coder — Universal Server-Side Hum & Beatbox Analyzer (scripts/analyze-perform.py)
Accepts ANY phone/browser audio recording (m4a, webm, ogg, wav, mp3, aac), decodes via ffmpeg,
and converts it into a key-quantized Strudel melody (YIN + median step vote) or a 16-step
Strudel beatbox drum stack (spectral-flux onset + 3-band + ZCR classifier).

Usage:
  python scripts/analyze-perform.py <audio_file> <hum|beatbox> <bpm> <key>
"""
from __future__ import annotations

import json
import math
import subprocess
import sys
from pathlib import Path

import numpy as np
from scipy import signal

SR = 24000
ROOTS = {"c": 0, "d": 2, "e": 4, "f": 5, "g": 7, "a": 9, "b": 11}
SCALES = {
    "major": [0, 2, 4, 5, 7, 9, 11],
    "minor": [0, 2, 3, 5, 7, 8, 10],
    "dorian": [0, 2, 3, 5, 7, 9, 10],
    "mixolydian": [0, 2, 4, 5, 7, 9, 10],
    "phrygian": [0, 1, 3, 5, 7, 8, 10],
    "lydian": [0, 2, 4, 6, 7, 9, 11],
    "harmonic minor": [0, 2, 3, 5, 7, 8, 11],
    "minor pentatonic": [0, 3, 5, 7, 10],
    "major pentatonic": [0, 2, 4, 7, 9],
}
NOTE_NAMES = ["c", "c#", "d", "eb", "e", "f", "f#", "g", "ab", "a", "bb", "b"]


def load_mono(path: Path) -> np.ndarray:
    raw = subprocess.check_output([
        "ffmpeg", "-v", "error", "-i", str(path),
        "-f", "f32le", "-ar", str(SR), "-ac", "1", "pipe:1",
    ])
    x = np.frombuffer(raw, dtype=np.float32).copy()
    # Normalize peak so quiet phone mics analyze cleanly
    peak = float(np.max(np.abs(x)) + 1e-9)
    if peak > 1e-4:
        x /= peak
    return x


def parse_key(key_str: str) -> tuple[int, list[int]]:
    s = key_str.strip().replace("♭", "b").replace("♯", "#").lower()
    if not s:
        return 0, SCALES["minor"]
    letter = s[0]
    if letter not in ROOTS:
        return 0, SCALES["minor"]
    root = ROOTS[letter]
    rest = s[1:]
    if rest.startswith("#"):
        root = (root + 1) % 12
        rest = rest[1:]
    elif rest.startswith("b"):
        root = (root - 1) % 12
        rest = rest[1:]
    mode = rest.strip()
    if mode in SCALES:
        return root, SCALES[mode]
    if mode in ("m", "min", "minor", "aeolian"):
        return root, SCALES["minor"]
    return root, SCALES["major"]


def quantize_midi(hz: float, root: int, scale: list[int]) -> int | None:
    if hz <= 0 or not math.isfinite(hz):
        return None
    midi = 69.0 + 12.0 * math.log2(hz / 440.0)
    best = int(round(midi))
    best_dist = 999.0
    for cand in range(int(math.floor(midi)) - 3, int(math.ceil(midi)) + 4):
        if (cand - root + 120) % 12 in scale:
            d = abs(cand - midi)
            if d < best_dist:
                best_dist = d
                best = cand
    return best


def snap_melody_pitch(corrected_midi: float, root: int, scale: list[int]) -> int:
    nearest_chromatic = int(round(corrected_midi))
    chromatic_dist = abs(corrected_midi - nearest_chromatic)
    nearest_scale = nearest_chromatic
    best_scale_dist = 999.0
    base = int(math.floor(corrected_midi))
    for cand in range(base - 2, base + 4):
        if (cand - root + 120) % 12 in scale:
            d = abs(cand - corrected_midi)
            if d < best_scale_dist:
                best_scale_dist = d
                nearest_scale = cand
    if best_scale_dist <= 0.40 and best_scale_dist <= chromatic_dist + 1e-9:
        return nearest_scale
    if abs(chromatic_dist - 0.5) <= 0.01 and best_scale_dist <= 0.51:
        return nearest_scale
    return nearest_chromatic


def estimate_global_tuning_offset(raw_midis: list[float]) -> float:
    if len(raw_midis) < 3:
        return 0.0

    def mse_at(o: float) -> float:
        loss = 0.0
        for m in raw_midis:
            diff = m - o
            w = diff - round(diff)
            loss += w * w
        return loss / len(raw_midis)

    steps = 200  # 0.005 semitone (0.5 cent) grid over [-0.5, 0.5)
    zero_prior = 0.07
    best_offset = 0.0
    best_score = float("inf")
    for i in range(steps):
        o = -0.5 + (i / steps)
        score = mse_at(o) + zero_prior * o * o
        if score < best_score - 1e-12 or (abs(score - best_score) <= 1e-12 and abs(o) < abs(best_offset)):
            best_score = score
            best_offset = o

    if abs(best_offset) > 0.02:
        lo = max(-0.5, best_offset - 0.1)
        hi = min(0.5, best_offset + 0.1)
        refined = best_offset
        refined_loss = mse_at(best_offset)
        o = lo
        while o <= hi + 1e-9:
            clamped = max(-0.5, min(0.5, o))
            loss = mse_at(clamped)
            if loss < refined_loss - 1e-12:
                refined_loss = loss
                refined = clamped
            o += 0.005
        best_offset = refined

    return max(-0.5, min(0.5, best_offset))


def estimate_grid_phase_steps(onset_times_sec: list[float], step_sec: float) -> float:
    if not onset_times_sec or not (step_sec > 0.0):
        return 0.0
    sum_sin = 0.0
    sum_cos = 0.0
    for t in onset_times_sec:
        ang = 2.0 * math.pi * (t / step_sec)
        sum_sin += math.sin(ang)
        sum_cos += math.cos(ang)
    if math.hypot(sum_sin, sum_cos) < 1e-9:
        return 0.0
    phase = math.atan2(sum_sin, sum_cos) / (2.0 * math.pi)
    return max(-0.49, min(0.49, phase))


def estimate_bpm_from_onsets(onset_times_sec: list[float], fallback_bpm: float) -> float:
    safe_fb = round(min(180.0, max(60.0, fallback_bpm))) if math.isfinite(fallback_bpm) and fallback_bpm > 0 else 122
    if len(onset_times_sec) < 3:
        return float(safe_fb)
    iois = [
        onset_times_sec[i] - onset_times_sec[i - 1]
        for i in range(1, len(onset_times_sec))
        if 0.08 <= (onset_times_sec[i] - onset_times_sec[i - 1]) <= 2.0
    ]
    if len(iois) < 2:
        return float(safe_fb)
    iois.sort()
    median_ioi = iois[len(iois) // 2]
    natural_bpm = 60.0 / median_ioi
    while natural_bpm < 75.0:
        natural_bpm *= 2.0
    while natural_bpm > 145.0:
        natural_bpm /= 2.0

    best_bpm = int(round(min(145.0, max(75.0, natural_bpm))))
    best_score = float("inf")
    for cand in range(75, 146):
        step_sec = 15.0 / cand
        phase = estimate_grid_phase_steps(onset_times_sec, step_sec)
        mse = sum(((t / step_sec - phase) - round(t / step_sec - phase)) ** 2 for t in onset_times_sec) / len(onset_times_sec)
        odd_long = sum(1 for dt in iois if max(1, int(round(dt / step_sec))) in (3, 5, 7))
        odd_pen = 0.025 if (odd_long / len(iois)) >= 0.6 else 0.0
        range_pen = (80 - cand) * 0.002 if cand < 80 else ((cand - 140) * 0.002 if cand > 140 else 0.0)
        prior_pen = 0.015 * abs(math.log2(cand / natural_bpm))
        score = mse + odd_pen + range_pen + prior_pen
        if score < best_score:
            best_score = score
            best_bpm = cand
    return float(best_bpm)


def resolve_melody_pitches(raw_midis: list[float], root: int, scale: list[int]) -> list[int]:
    if not raw_midis:
        return []
    offset = estimate_global_tuning_offset(raw_midis)
    corrected = [m - offset for m in raw_midis]
    notes = [snap_melody_pitch(m, root, scale) for m in corrected]
    for i in range(len(corrected) - 1):
        diff = corrected[i + 1] - corrected[i]
        abs_diff = abs(diff)
        if abs_diff <= 0.40 and notes[i] != notes[i + 1]:
            unified = snap_melody_pitch((corrected[i] + corrected[i + 1]) / 2.0, root, scale)
            notes[i] = unified
            notes[i + 1] = unified
        elif abs_diff >= 0.90 and notes[i] == notes[i + 1]:
            shared = notes[i]
            err_a = abs(corrected[i] - shared)
            err_b = abs(corrected[i + 1] - shared)
            if diff > 0:
                if err_a > err_b:
                    notes[i] = shared - 1
                else:
                    notes[i + 1] = shared + 1
            else:
                if err_a > err_b:
                    notes[i] = shared + 1
                else:
                    notes[i + 1] = shared - 1
    return notes


def midi_to_strudel(m: int) -> str:
    return f"{NOTE_NAMES[m % 12]}{(m // 12) - 1}"


def yin_pitch(frame: np.ndarray, sr: int = SR, min_rms: float = 0.012) -> float:
    rms = float(np.sqrt(np.mean(frame ** 2)))
    if rms < min_rms:
        return 0.0
    half = len(frame) // 2
    min_lag = max(2, int(sr / 1000))
    max_lag = min(half - 2, int(sr / 65))
    if max_lag <= min_lag + 2:
        return 0.0
    # Use direct difference on half (half=1024 is <0.3ms in numpy!)
    diff = np.zeros(max_lag + 1, dtype=np.float64)
    for tau in range(1, max_lag + 1):
        d = frame[:half] - frame[tau:tau + half]
        diff[tau] = float(np.dot(d, d))
    cmndf = np.ones(max_lag + 1, dtype=np.float64)
    running = np.cumsum(diff[1:])
    taus = np.arange(1, max_lag + 1, dtype=np.float64)
    cmndf[1:] = np.where(running > 1e-12, diff[1:] * taus / running, 1.0)

    best_tau = -1
    for tau in range(min_lag, max_lag):
        if cmndf[tau] < 0.22:
            while tau + 1 < max_lag and cmndf[tau + 1] < cmndf[tau]:
                tau += 1
            best_tau = tau
            break
    if best_tau < 0:
        idx = min_lag + int(np.argmin(cmndf[min_lag:max_lag]))
        if cmndf[idx] < 0.30:
            best_tau = idx
    if best_tau < min_lag:
        return 0.0

    # Subharmonic / octave-down guard: prefer shorter lag if half/third lag has a genuine valley
    for div in (2, 3):
        center = int(round(best_tau / div))
        if center < min_lag + 1:
            continue
        lo = max(min_lag, center - 3)
        hi = min(max_lag - 1, center + 3)
        best_c = lo + int(np.argmin(cmndf[lo:hi + 1]))
        if (
            cmndf[best_c] < 0.28
            and cmndf[best_c] <= cmndf[best_tau] + 0.14
            and cmndf[best_c] <= cmndf[best_c - 1]
            and cmndf[best_c] <= cmndf[best_c + 1]
        ):
            best_tau = best_c
            break

    s0, s1, s2 = cmndf[best_tau - 1], cmndf[best_tau], cmndf[best_tau + 1]
    denom = 2.0 * (s0 - 2.0 * s1 + s2)
    shift = (s0 - s2) / denom if abs(denom) > 1e-9 else 0.0
    refined = best_tau + max(-0.5, min(0.5, shift))
    return float(sr / refined) if refined > 0 else 0.0


def trim_silence(x: np.ndarray, sr: int = SR) -> np.ndarray:
    if len(x) == 0:
        return x
    peak = float(np.max(np.abs(x)))
    if peak < 1e-4:
        return np.zeros(0, dtype=np.float32)
    win = max(64, int(round(sr * 0.01)))
    sil_rms = max(0.010, peak * 0.02)
    first_start = -1
    last_end = -1
    for start in range(0, len(x), win):
        end = min(len(x), start + win)
        rms = float(np.sqrt(np.mean(x[start:end] ** 2)))
        if rms >= sil_rms:
            if first_start < 0:
                first_start = start
            last_end = end
    if first_start < 0 or last_end <= first_start:
        return np.zeros(0, dtype=np.float32)
    return x[first_start:last_end]


def snap_bars_power_of_two(duration_sec: float, bpm: float) -> int:
    safe_bpm = max(60.0, min(220.0, bpm)) if math.isfinite(bpm) and bpm > 0 else 122.0
    bar_sec = (60.0 / safe_bpm) * 4.0
    raw_bars = max(0.0, duration_sec) / bar_sec
    if raw_bars <= 1.08:
        return 1
    if raw_bars <= 2.08:
        return 2
    if raw_bars <= 4.08:
        return 4
    return 8


def split_legato_region(
    midis: list[float | None],
    rms_list: list[float],
    start_idx: int,
    end_idx: int,
    hop_sec: float,
) -> list[tuple[int, int]]:
    min_hold = max(4, int(math.ceil(0.085 / hop_sec)))
    if end_idx - start_idx + 1 < min_hold * 2:
        return [(start_idx, end_idx)]
    region_peak_rms = max((rms_list[k] for k in range(start_idx, end_idx + 1)), default=0.0)
    pre_win = max(3, int(round(0.055 / hop_sec)))
    result: list[tuple[int, int]] = []
    cur_start = start_idx
    while end_idx - cur_start + 1 >= min_hold * 2:
        skip = min(min_hold // 2, int(round(0.04 / hop_sec)))
        split_at = -1
        for i in range(cur_start + min_hold, end_idx - min_hold + 2):
            ref_slice = [midis[k] for k in range(cur_start + skip, i) if midis[k] is not None]
            if not ref_slice:
                continue
            ref_midi = float(np.median(ref_slice))
            next_slice = [midis[k] for k in range(i, i + min_hold) if midis[k] is not None]
            if len(next_slice) < min_hold:
                continue
            next_rms = [rms_list[k] for k in range(i, i + min_hold) if midis[k] is not None]
            if region_peak_rms > 0 and float(np.median(next_rms)) < region_peak_rms * 0.25:
                continue
            next_med = float(np.median(next_slice))
            if abs(next_med - ref_midi) < 1.8:
                continue
            pre_slice = [midis[k] for k in range(max(cur_start, i - pre_win), i) if midis[k] is not None]
            if not pre_slice or abs(next_med - float(np.median(pre_slice))) < 1.2:
                continue
            if all(abs(m - next_med) <= 0.65 and abs(m - ref_midi) >= 1.2 for m in next_slice):
                split_at = i
                break
        if split_at < 0:
            break
        result.append((cur_start, split_at - 1))
        cur_start = split_at
    result.append((cur_start, end_idx))
    return result


def analyze_hum(x: np.ndarray, bpm: float, key_str: str) -> dict:
    trimmed = trim_silence(x, SR)
    if len(trimmed) == 0:
        return {"ok": False, "error": "No pitched humming detected — try humming a bit closer to the mic."}

    sos = signal.butter(3, [75.0 / (0.5 * SR), 1100.0 / (0.5 * SR)], btype="bandpass", output="sos")
    xf = signal.sosfilt(sos, trimmed).astype(np.float32)

    win = 2048
    hop = 512
    hop_sec = hop / SR
    rms_win = max(64, int(round(SR * 0.01)))
    if len(xf) < win:
        xf = np.pad(xf, (0, win - len(xf)))

    root, scale = parse_key(key_str)
    safe_bpm = max(60.0, min(220.0, bpm)) if math.isfinite(bpm) and bpm > 0 else 122.0
    bar_sec = (60.0 / safe_bpm) * 4.0
    step_sec = bar_sec / 16.0

    starts = list(range(0, len(xf) - win + 1, hop))
    if not starts:
        return {"ok": False, "error": "No pitched humming detected — try humming a bit closer to the mic."}

    local_rms_list: list[float] = []
    for start in starts:
        center = start + (win // 2)
        r0 = max(0, center - rms_win // 2)
        r1 = min(len(xf), center + rms_win // 2)
        local_rms_list.append(float(np.sqrt(np.mean(xf[r0:r1] ** 2))) if r1 > r0 else 0.0)

    rms_sorted = sorted(local_rms_list)
    p15 = rms_sorted[int(len(rms_sorted) * 0.15)]
    p90 = rms_sorted[int(len(rms_sorted) * 0.90)]
    min_rms = max(0.010, min(p15 * 2.2, p90 * 0.08))

    frames: list[tuple[float, float]] = []
    midis_list: list[float | None] = []
    for idx, start in enumerate(starts):
        center = start + (win // 2)
        lr = local_rms_list[idx]
        m: float | None = None
        if lr >= min_rms:
            hz = yin_pitch(xf[start:start + win], SR, min_rms)
            if hz > 0 and math.isfinite(hz):
                m = 69.0 + 12.0 * math.log2(hz / 440.0)
        frames.append((center / SR, lr))
        midis_list.append(m)

    # Smooth isolated 1-frame pitch glitches (preserve real silence gaps)
    for i in range(1, len(midis_list) - 1):
        prev_m, cur_m, next_m = midis_list[i - 1], midis_list[i], midis_list[i + 1]
        if prev_m is not None and cur_m is not None and next_m is not None:
            if abs(cur_m - prev_m) >= 5.0 and abs(cur_m - next_m) >= 5.0 and abs(prev_m - next_m) <= 2.5:
                midis_list[i] = (prev_m + next_m) / 2.0
        elif prev_m is not None and cur_m is None and next_m is not None:
            neighbor_rms = (frames[i - 1][1] + frames[i + 1][1]) / 2.0
            if frames[i][1] >= neighbor_rms * 0.65 and abs(prev_m - next_m) <= 2.0:
                midis_list[i] = (prev_m + next_m) / 2.0

    # Primary segmentation: split on unvoiced gaps or clear RMS dip-then-rise re-articulations
    voiced_regions: list[tuple[int, int]] = []
    active: dict | None = None

    def flush_active(override_end: int | None = None) -> None:
        nonlocal active
        if active is None:
            return
        end_idx = max(active["start"], override_end) if override_end is not None else active["end"]
        voiced_regions.append((active["start"], end_idx))
        active = None

    for i, (t_sec, local_rms) in enumerate(frames):
        m = midis_list[i]
        if m is None:
            flush_active()
            continue
        if active is None:
            active = {
                "start": i,
                "end": i,
                "peak": local_rms,
                "min_rms": local_rms,
                "min_idx": i,
                "last_onset": t_sec,
            }
            continue
        had_dip = active["min_rms"] < active["peak"] * 0.45
        rose_after = local_rms > active["min_rms"] * 1.8 and local_rms > active["peak"] * 0.55
        if had_dip and rose_after and (t_sec - active["last_onset"]) >= 0.08:
            flush_active(max(active["start"], active["min_idx"] - 1))
            active = {
                "start": i,
                "end": i,
                "peak": local_rms,
                "min_rms": local_rms,
                "min_idx": i,
                "last_onset": t_sec,
            }
            continue
        active["end"] = i
        if local_rms < active["min_rms"]:
            active["min_rms"] = local_rms
            active["min_idx"] = i
        if not had_dip and local_rms > active["peak"]:
            active["peak"] = local_rms
            active["min_rms"] = local_rms
            active["min_idx"] = i
    flush_active()

    if not voiced_regions:
        return {"ok": False, "error": "No pitched humming detected — try humming a bit closer to the mic."}

    # Secondary segmentation: split continuously voiced regions on deliberate legato pitch changes
    split_regions: list[tuple[int, int]] = []
    for (s, e) in voiced_regions:
        split_regions.extend(split_legato_region(midis_list, local_rms_list, s, e, hop_sec))

    min_seg_frames = max(2, int(round(0.055 / hop_sec)))
    filtered = [seg for seg in split_regions if (seg[1] - seg[0] + 1) >= min_seg_frames]
    kept = filtered if filtered else split_regions

    t0 = frames[kept[0][0]][0]
    raw_segments: list[tuple[float, int, int, float, float]] = []
    for (s, e) in kept:
        length = e - s + 1
        skip_s = min(length // 4, int(round(0.045 / hop_sec)))
        skip_e = min(length // 5, int(round(0.030 / hop_sec)))
        core_s = s + skip_s
        core_e = max(core_s, e - skip_e)
        core_midis = [midis_list[k] for k in range(core_s, core_e + 1) if midis_list[k] is not None]
        if not core_midis:
            continue
        med_midi = float(np.median(core_midis))
        raw_segments.append((med_midi, s, e, max(0.0, frames[s][0] - t0), max(hop_sec, frames[e][0] - t0 + hop_sec)))

    if not raw_segments:
        return {"ok": False, "error": "No pitched humming detected — try humming a bit closer to the mic."}

    resolved_notes = resolve_melody_pitches([seg[0] for seg in raw_segments], root, scale)
    timed = [
        (resolved_notes[idx], seg[1], seg[2], seg[3], seg[4])
        for idx, seg in enumerate(raw_segments)
    ]

    take_dur = max(len(trimmed) / SR - t0, timed[-1][4])
    bars = snap_bars_power_of_two(take_dur, safe_bpm)
    total_steps = bars * 16

    phase_steps = estimate_grid_phase_steps([t[3] for t in timed], step_sec)
    placed: list[tuple[int, int, int, int, float, float]] = []
    for (n, s_idx, e_idx, start_sec, end_sec) in timed:
        start_step = max(0, int(round(start_sec / step_sec - phase_steps)))
        prev = placed[-1] if placed else None
        if start_step >= total_steps:
            if prev is None or prev[1] < total_steps - 1:
                start_step = total_steps - 1
            else:
                continue
        if prev is not None and start_step <= prev[1]:
            start_step = prev[1] + 1
            if start_step >= total_steps:
                continue
        placed.append((n, start_step, s_idx, e_idx, start_sec, end_sec))

    quantized: list[list[int]] = []
    for idx, (n, start_step, _s_idx, e_idx, start_sec, end_sec) in enumerate(placed):
        nxt = placed[idx + 1] if idx + 1 < len(placed) else None
        avail = max(1, nxt[1] - start_step) if nxt is not None else max(1, total_steps - start_step)
        if nxt is not None:
            silent_frames = sum(1 for k in range(e_idx + 1, nxt[2]) if local_rms_list[k] < min_rms)
            silent_gap_sec = silent_frames * hop_sec
            if silent_gap_sec < step_sec:
                dur_steps = avail
            else:
                dur_steps = max(1, min(avail, int(round((end_sec - start_sec + 0.06) / step_sec))))
        else:
            tail_end_sec = min(len(trimmed) / SR - t0, end_sec + 0.12)
            comp_dur = max(end_sec - start_sec + 0.06, tail_end_sec - start_sec)
            dur_steps = max(1, min(avail, int(round(comp_dur / step_sec))))
        quantized.append([n, start_step, dur_steps])

    if not quantized:
        return {"ok": False, "error": "No pitched humming detected — try humming a bit closer to the mic."}

    tokens: list[str] = []
    notes_found: list[str] = []
    cursor = 0
    for idx, (n, start_step, dur_steps) in enumerate(quantized):
        if start_step < cursor:
            continue
        while cursor < start_step:
            tokens.append("~")
            cursor += 1
        next_start = quantized[idx + 1][1] if idx + 1 < len(quantized) else total_steps
        length = max(1, min(dur_steps, min(total_steps, next_start) - start_step))
        name = midi_to_strudel(n)
        notes_found.append(name)
        tokens.append(f"{name}@{length}" if length > 1 else name)
        cursor = start_step + length
    while cursor < total_steps:
        tokens.append("~")
        cursor += 1

    slow_suffix = f".slow({bars})" if bars > 1 else ""
    clip = f'note("{" ".join(tokens)}").s("sawtooth").lpf(1800).room(0.28).gain(0.68){slow_suffix}'
    return {"ok": True, "mode": "hum", "clip": clip, "summary": " ".join(notes_found[:8]), "steps": tokens, "bars": bars}


def analyze_beatbox(x: np.ndarray, bpm: float) -> dict:
    trimmed = trim_silence(x, SR)
    if len(trimmed) == 0:
        return {"ok": False, "error": "Audio clip too short to analyze beatbox."}

    safe_bpm = max(60.0, min(220.0, bpm)) if math.isfinite(bpm) and bpm > 0 else 122.0
    bar_sec = (60.0 / safe_bpm) * 4.0
    step_sec = bar_sec / 16.0
    win = 512
    hop = 160
    buf = trimmed if len(trimmed) >= win else np.pad(trimmed, (0, win - len(trimmed)))
    freqs = np.fft.rfftfreq(win, 1.0 / SR)
    prev_mag = np.zeros_like(freqs)
    flux_vals = []
    rms_vals = []
    mags = []
    zcrs = []

    for start in range(0, len(buf) - win + 1, hop):
        fr = buf[start:start + win]
        rms_vals.append(float(np.sqrt(np.mean(fr ** 2))))
        mag = np.abs(np.fft.rfft(fr * np.hanning(win)))
        flux = float(np.sum(np.maximum(0.0, mag - prev_mag)))
        prev_mag = mag
        flux_vals.append(flux)
        mags.append(mag)
        zcrs.append(float(np.mean(np.abs(np.diff(np.signbit(fr))))))

    if not flux_vals:
        return {"ok": False, "error": "Audio clip too short to analyze beatbox."}

    flux_arr = np.array(flux_vals)
    rms_arr = np.array(rms_vals)
    thresh_f = float(np.percentile(flux_arr, 72) * 1.15)
    thresh_r = float(np.percentile(rms_arr, 65) * 1.10)
    min_gap = max(1, int(0.065 * SR / hop))

    raw_hits: list[tuple[float, str]] = []
    last_idx = -min_gap
    hits_count = {"bd": 0, "sd": 0, "hh": 0}
    for i in range(1, len(flux_arr) - 1):
        if i - last_idx < min_gap:
            continue
        if (flux_arr[i] > thresh_f and flux_arr[i] >= flux_arr[i - 1] and flux_arr[i] >= flux_arr[i + 1]) or rms_arr[i] > max(0.18, thresh_r * 1.5):
            mag = mags[i]
            power = float(np.sum(mag ** 2) + 1e-12)
            centroid = float(np.sum(freqs * (mag ** 2)) / power)
            low_frac = float(np.sum((mag[freqs < 240.0]) ** 2) / power)
            zcr = zcrs[i]
            if low_frac >= 0.42 or centroid < 360.0:
                drum = "bd"
            elif centroid > 3400.0 or (zcr > 0.22 and low_frac < 0.14):
                drum = "hh"
            else:
                drum = "sd"
            raw_hits.append(((i * hop) / SR, drum))
            hits_count[drum] += 1
            last_idx = i

    if not raw_hits:
        return {"ok": False, "error": "No beatbox transients detected — try a punchier boom/tss/kah."}

    t0 = raw_hits[0][0]
    take_dur = max(len(trimmed) / SR - t0, raw_hits[-1][0] - t0)
    bars = snap_bars_power_of_two(take_dur, safe_bpm)
    total_steps = bars * 16

    grid: dict[int, set[str]] = {}
    for (t_sec, drum) in raw_hits:
        step = max(0, min(total_steps - 1, int(round((t_sec - t0) / step_sec))))
        grid.setdefault(step, set()).add(drum)

    layers = []
    for sound in ("bd", "sd", "hh"):
        row = " ".join(sound if sound in grid.get(s, set()) else "~" for s in range(total_steps))
        layers.append(f's("{row}")')
    slow_suffix = f".slow({bars})" if bars > 1 else ""
    clip = f"stack({', '.join(layers)}).gain(0.75){slow_suffix}"
    summary = f"bd:{hits_count['bd']} sd:{hits_count['sd']} hh:{hits_count['hh']}"
    return {"ok": True, "mode": "beatbox", "clip": clip, "summary": summary, "bars": bars}


if __name__ == "__main__":
    if len(sys.argv) < 5:
        print(json.dumps({"ok": False, "error": "Usage: analyze-perform.py <audio> <hum|beatbox> <bpm> <key>"}))
        sys.exit(1)
    audio_path = Path(sys.argv[1])
    mode = sys.argv[2].strip().lower()
    bpm = float(sys.argv[3])
    key_str = sys.argv[4]
    x = load_mono(audio_path)
    res = analyze_hum(x, bpm, key_str) if mode == "hum" else analyze_beatbox(x, bpm)
    print(json.dumps(res))
