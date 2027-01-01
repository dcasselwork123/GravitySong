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


def midi_to_strudel(m: int) -> str:
    return f"{NOTE_NAMES[m % 12]}{(m // 12) - 1}"


def yin_pitch(frame: np.ndarray, sr: int = SR) -> float:
    rms = float(np.sqrt(np.mean(frame ** 2)))
    if rms < 0.025:
        return 0.0
    half = len(frame) // 2
    min_lag = max(2, int(sr / 1000))
    max_lag = min(half - 2, int(sr / 65))
    if max_lag <= min_lag + 2:
        return 0.0
    # Fast vectorized difference function via FFT autocorrelation
    x = frame[:half]
    # Use direct difference on decimated/full half (half=1024 is <0.3ms in numpy!)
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
    sil_rms = max(0.015, peak * 0.05)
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


def analyze_hum(x: np.ndarray, bpm: float, key_str: str) -> dict:
    trimmed = trim_silence(x, SR)
    if len(trimmed) == 0:
        return {"ok": False, "error": "No pitched humming detected — try humming a bit closer to the mic."}

    sos = signal.butter(3, [75.0 / (0.5 * SR), 1100.0 / (0.5 * SR)], btype="bandpass", output="sos")
    xf = signal.sosfilt(sos, trimmed).astype(np.float32)

    win = 2048
    hop = 512
    rms_win = max(64, int(round(SR * 0.01)))
    if len(xf) < win:
        xf = np.pad(xf, (0, win - len(xf)))

    root, scale = parse_key(key_str)
    safe_bpm = max(60.0, min(220.0, bpm)) if math.isfinite(bpm) and bpm > 0 else 122.0
    bar_sec = (60.0 / safe_bpm) * 4.0
    step_sec = bar_sec / 16.0

    frames: list[tuple[float, float, int | None]] = []
    for start in range(0, len(xf) - win + 1, hop):
        center = start + (win // 2)
        r0 = max(0, center - rms_win // 2)
        r1 = min(len(xf), center + rms_win // 2)
        local_rms = float(np.sqrt(np.mean(xf[r0:r1] ** 2))) if r1 > r0 else 0.0
        note: int | None = None
        if local_rms >= 0.025:
            hz = yin_pitch(xf[start:start + win], SR)
            note = quantize_midi(hz, root, scale)
        frames.append((center / SR, local_rms, note))

    # Smooth isolated 1-frame pitch glitches (preserve None gaps)
    notes_list: list[int | None] = [f[2] for f in frames]
    for i in range(1, len(notes_list) - 1):
        prev_n, cur_n, next_n = notes_list[i - 1], notes_list[i], notes_list[i + 1]
        if prev_n is not None and cur_n is not None and next_n is not None:
            if prev_n == next_n and cur_n != prev_n:
                notes_list[i] = prev_n
            elif abs(cur_n - prev_n) >= 10 and abs(cur_n - next_n) >= 10 and abs(prev_n - next_n) <= 5:
                notes_list[i] = int(round((prev_n + next_n) / 2.0))

    segments: list[tuple[int, int, int]] = []
    active: dict | None = None

    def flush_active(override_end: int | None = None) -> None:
        nonlocal active
        if active is None:
            return
        end_idx = max(active["start"], override_end) if override_end is not None else active["end"]
        segments.append((active["note"], active["start"], end_idx))
        active = None

    for i, (t_sec, local_rms, _) in enumerate(frames):
        n = notes_list[i]
        if n is None:
            flush_active()
            continue
        if active is None or n != active["note"]:
            flush_active()
            active = {
                "note": n,
                "start": i,
                "end": i,
                "peak": local_rms,
                "min_rms": local_rms,
                "min_idx": i,
                "last_onset": t_sec,
            }
            continue
        had_dip = active["min_rms"] < active["peak"] * 0.55
        rose_after = local_rms > active["min_rms"] * 1.55
        if had_dip and rose_after and (t_sec - active["last_onset"]) >= 0.065:
            flush_active(max(active["start"], active["min_idx"] - 1))
            active = {
                "note": n,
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

    if not segments:
        return {"ok": False, "error": "No pitched humming detected — try humming a bit closer to the mic."}

    filtered = [s for s in segments if (s[2] - s[1] + 1) >= 2]
    kept = filtered if filtered else segments

    hop_sec = hop / SR
    t0 = frames[kept[0][1]][0]
    timed = [
        (n, max(0.0, frames[s][0] - t0), max(hop_sec, frames[e][0] - t0 + hop_sec))
        for (n, s, e) in kept
    ]

    take_dur = max(len(trimmed) / SR - t0, timed[-1][2])
    bars = snap_bars_power_of_two(take_dur, safe_bpm)
    total_steps = bars * 16

    quantized: list[list[int]] = []
    for (n, start_sec, end_sec) in timed:
        start_step = max(0, int(round(start_sec / step_sec)))
        prev = quantized[-1] if quantized else None
        if start_step >= total_steps:
            if prev is None or prev[1] < total_steps - 1:
                start_step = total_steps - 1
            else:
                continue
        if prev is not None and start_step <= prev[1]:
            start_step = prev[1] + 1
            if start_step >= total_steps:
                continue
        if prev is not None and prev[1] + prev[2] > start_step:
            prev[2] = max(1, start_step - prev[1])
        dur_steps = max(1, int(round((end_sec - start_sec) / step_sec)))
        dur_steps = max(1, min(dur_steps, total_steps - start_step))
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
