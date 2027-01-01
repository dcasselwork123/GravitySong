"""Continuous human F0 (pitch contour) generator for SoulX-Singer melody control.

Generates natural, expressive singing F0 contours in Hz at SoulX-Singer's frame rate
(default: sample_rate=24000, hop_size=480 -> 50.0 Hz = 20 ms/frame), using pure NumPy.
"""

from __future__ import annotations

import math
from typing import Any, Mapping, Sequence

import numpy as np


def midi_to_hz(midi: float) -> float:
    """Convert a MIDI note number to frequency in Hz (A4 = MIDI 69 = 440 Hz).

    Returns 0.0 for non-positive MIDI values (rests / unvoiced frames).
    """
    m = float(midi)
    if m <= 0.0:
        return 0.0
    return 440.0 * (2.0 ** ((m - 69.0) / 12.0))


def format_f0_string(f0: np.ndarray) -> str:
    """Format an F0 array (Hz) as space-separated 1-decimal floats matching female.json."""
    arr = np.asarray(f0, dtype=np.float64).ravel()
    if arr.size == 0:
        return ""
    # Clamp negative / tiny negative-zero values to 0.0 so we never emit "-0.0"
    vals = np.where(arr <= 0.0, 0.0, arr)
    return " ".join(f"{v:.1f}" for v in vals)


def _is_rest(note: Mapping[str, Any]) -> bool:
    pitch = float(note.get("pitch", 0) or 0)
    note_type = int(note.get("note_type", 1 if pitch <= 0.0 else 2))
    return pitch <= 0.0 or note_type == 1


def _smooth_micro_drift(
    n_frames: int,
    fps: float,
    rng: np.random.Generator,
    peak_cents: float,
) -> np.ndarray:
    """Generate band-limited smooth pitch drift in cents within [-peak_cents, +peak_cents]."""
    if n_frames <= 1:
        return np.zeros(n_frames, dtype=np.float64)

    raw = rng.standard_normal(n_frames)
    # Gaussian smoothing kernel with sigma ~ 75 ms (3.75 frames at 50 Hz)
    sigma = max(1.0, 0.075 * fps)
    radius = max(2, int(math.ceil(3.0 * sigma)))
    x = np.arange(-radius, radius + 1, dtype=np.float64)
    kernel = np.exp(-0.5 * (x / sigma) ** 2)
    kernel /= np.sum(kernel)

    # Reflect-pad to avoid edge attenuation
    pad = min(radius, n_frames - 1)
    padded = np.pad(raw, pad_width=pad, mode="reflect")
    smooth = np.convolve(padded, kernel, mode="same")[pad : pad + n_frames]

    smooth -= float(np.mean(smooth))
    max_abs = float(np.max(np.abs(smooth)))
    if max_abs > 1e-9:
        smooth = smooth * (peak_cents / max_abs)
    return smooth


def generate_human_f0(
    notes: Sequence[Mapping[str, Any]],
    sample_rate: int = 24000,
    hop_size: int = 480,
    voice: str = "female",
    seed: int | None = None,
) -> tuple[np.ndarray, str]:
    """Generate a realistic human singing F0 contour in Hz for SoulX-Singer.

    Args:
        notes: Sequence of note dicts, each containing:
            - pitch (int/float): MIDI note number, 0 for <SP>/rest.
            - duration (float): Duration in seconds.
            - note_type (int, optional): 1=rest, 2=normal, 3=slur.
            - stress (int, optional): 0=unstressed, 1=stressed, 2=primary stress.
            - vibrato (float, optional): 0.0..1.0 explicit vibrato depth scale.
        sample_rate: Audio sample rate in Hz (default 24000).
        hop_size: STFT/mel hop size in samples (default 480 -> 50 Hz frame rate).
        voice: Voice profile hint (e.g. "female", "male").
        seed: Optional RNG seed for deterministic output.

    Returns:
        Tuple of (f0_hz_array, formatted_f0_string).
    """
    if sample_rate <= 0 or hop_size <= 0:
        raise ValueError("sample_rate and hop_size must be positive integers")

    if not notes:
        empty = np.zeros(0, dtype=np.float64)
        return empty, ""

    durations = [max(0.0, float(n.get("duration", 0.0))) for n in notes]
    fps = float(sample_rate) / float(hop_size)
    dt = 1.0 / fps

    # Exact frame count matching SoulX-Singer DataProcessor.preprocess:
    # duration = sum(note_duration) * sample_rate / hop_size; int(duration)
    total_frames = int(sum(durations) * sample_rate / hop_size)
    if total_frames <= 0:
        empty = np.zeros(0, dtype=np.float64)
        return empty, ""

    rng = np.random.default_rng(seed)
    voice_key = (voice or "female").strip().lower()

    # Compute per-note frame boundaries matching DataProcessor.preprocess
    starts: list[int] = []
    dur_sum = 0.0
    for dur in durations:
        start_idx = int(np.round(dur_sum * sample_rate / hop_size))
        start_idx = min(max(0, start_idx), total_frames - 1)
        starts.append(start_idx)
        dur_sum += dur

    spans: list[tuple[int, int]] = []
    n_notes = len(notes)
    for i in range(n_notes):
        s = starts[i]
        e = starts[i + 1] if i < n_notes - 1 else total_frames
        if e < s:
            e = s
        spans.append((s, e))

    voiced_flags = [not _is_rest(n) for n in notes]
    pitches = [float(n.get("pitch", 0) or 0) if voiced_flags[i] else 0.0 for i, n in enumerate(notes)]
    note_types = [
        int(n.get("note_type", 1 if not voiced_flags[i] else 2))
        for i, n in enumerate(notes)
    ]

    # Work in continuous semitone space (1 semitone = 100 cents)
    semi = np.zeros(total_frames, dtype=np.float64)
    voiced_mask = np.zeros(total_frames, dtype=bool)

    for i in range(n_notes):
        s, e = spans[i]
        if voiced_flags[i] and e > s:
            semi[s:e] = pitches[i]
            voiced_mask[s:e] = True

    # 1. Legato portamento glides between adjacent voiced notes
    for i in range(1, n_notes):
        if not (voiced_flags[i - 1] and voiced_flags[i]):
            continue
        s_prev, e_prev = spans[i - 1]
        s_curr, e_curr = spans[i]
        len_prev = e_prev - s_prev
        len_curr = e_curr - s_curr
        if len_prev <= 0 or len_curr <= 0:
            continue

        p_prev = pitches[i - 1]
        p_curr = pitches[i]
        if p_prev == p_curr:
            continue

        is_slur = note_types[i] == 3
        if is_slur:
            glide_sec = float(rng.uniform(0.070, 0.110))
        else:
            glide_sec = float(rng.uniform(0.045, 0.080))

        glide_frames = max(2, int(round(glide_sec * fps)))

        # Straddle boundary: ~35% on tail of previous note, ~65% on head of current note
        # Clamped so short notes keep a clear target-pitch core
        pre_cap = max(0, len_prev // 3)
        post_cap = max(1, int(math.floor(0.45 * len_curr)))
        pre_frames = min(int(round(0.35 * glide_frames)), pre_cap)
        post_frames = min(max(1, glide_frames - pre_frames), post_cap)

        g_start = s_curr - pre_frames
        g_end = s_curr + post_frames
        g_len = g_end - g_start
        if g_len >= 2:
            # Raised-cosine S-curve strictly between p_prev and p_curr
            u = (np.arange(g_len, dtype=np.float64) + 1.0) / float(g_len + 1)
            w = 0.5 * (1.0 - np.cos(np.pi * u))
            semi[g_start:g_end] = p_prev + (p_curr - p_prev) * w

    # 2. Micro-pitch humanization (+/- 3..6 cents smooth drift, zero-centered per note)
    drift_amp_cents = float(rng.uniform(3.2, 5.5))
    global_drift = _smooth_micro_drift(total_frames, fps, rng, peak_cents=drift_amp_cents)

    # 3. Per-note expressive contours: onset scoop, vibrato, micro-drift, phrase-end release
    for i in range(n_notes):
        if not voiced_flags[i]:
            continue
        s, e = spans[i]
        n_i = e - s
        if n_i <= 0:
            continue

        note = notes[i]
        dur_sec = durations[i]
        stress = int(note.get("stress", 0) or 0)
        vib_hint_raw = note.get("vibrato", None)
        vib_hint = None if vib_hint_raw is None else float(np.clip(float(vib_hint_raw), 0.0, 1.0))

        prev_voiced = i > 0 and voiced_flags[i - 1] and (spans[i - 1][1] > spans[i - 1][0])
        next_voiced = i < n_notes - 1 and voiced_flags[i + 1] and (spans[i + 1][1] > spans[i + 1][0])
        is_phrase_initial = not prev_voiced
        is_slur = note_types[i] == 3

        # Allocate budgets for scoop & release so they never overlap and leave a steady core
        will_scoop = (
            dur_sec >= 0.22
            and not is_slur
            and (
                is_phrase_initial
                or (stress >= 1 and (not prev_voiced or pitches[i - 1] <= pitches[i]))
            )
        )
        will_release = (not next_voiced) and (n_i >= 3)

        scoop_frames = 0
        if will_scoop:
            scoop_sec = float(rng.uniform(0.050, 0.085))
            scoop_frames = max(2, int(round(scoop_sec * fps)))
            max_scoop = max(2, int(math.floor(0.32 * n_i)))
            scoop_frames = min(scoop_frames, max_scoop)

        rel_frames = 0
        if will_release:
            rel_sec = float(rng.uniform(0.040, 0.060))
            rel_frames = max(2, int(round(rel_sec * fps)))
            max_rel = max(2, int(math.floor(0.25 * n_i)))
            rel_frames = min(rel_frames, max_rel)

        # Ensure scoop + release never exceed 45% of the note (preserves median pitch accuracy)
        if scoop_frames + rel_frames > int(math.floor(0.45 * n_i)) and n_i >= 6:
            while scoop_frames + rel_frames > int(math.floor(0.45 * n_i)):
                if scoop_frames > 2 and scoop_frames >= rel_frames:
                    scoop_frames -= 1
                elif rel_frames > 2:
                    rel_frames -= 1
                else:
                    break

        # 3a. Natural onset scoop (30-65 cents below target, curving up over 50-85 ms)
        if scoop_frames >= 2:
            if stress >= 2:
                scoop_cents = float(rng.uniform(42.0, 65.0))
            elif stress == 1:
                scoop_cents = float(rng.uniform(35.0, 60.0))
            else:
                scoop_cents = float(rng.uniform(30.0, 55.0))

            u = np.arange(scoop_frames, dtype=np.float64) / float(scoop_frames)
            # Raised-cosine ease-out from 1.0 at frame 0 to ~0.0 at scoop_frames
            env = 0.5 * (1.0 + np.cos(np.pi * u))
            semi[s : s + scoop_frames] -= (scoop_cents / 100.0) * env

        # 3b. Micro-pitch humanization (zero-centered on the note's steady core)
        note_drift = global_drift[s:e].copy()
        core_start = min(scoop_frames, n_i - 1)
        core_end = max(core_start + 1, n_i - rel_frames)
        core_median = float(np.median(note_drift[core_start:core_end]))
        note_drift -= core_median
        # Keep micro-drift strictly subtle (+/- 3-6 cents)
        note_drift = np.clip(note_drift, -6.0, 6.0)
        semi[s:e] += note_drift / 100.0

        # 3c. Realistic vocal vibrato on sustained notes (>= 0.32s)
        if dur_sec >= 0.24:
            if vib_hint is not None:
                vib_scale = vib_hint
            else:
                vib_scale = 1.0

            if vib_scale > 0.0:
                delay_sec = float(rng.uniform(0.145, 0.195))
                if voice_key == "male":
                    base_rate = float(rng.uniform(5.2, 5.6))
                else:
                    base_rate = float(rng.uniform(5.3, 5.8))

                if stress >= 2:
                    base_depth_cents = float(rng.uniform(30.0, 38.0))
                elif stress == 1:
                    base_depth_cents = float(rng.uniform(27.0, 36.0))
                else:
                    base_depth_cents = float(rng.uniform(24.0, 34.0))

                depth_cents = base_depth_cents * vib_scale

                t_note = np.arange(n_i, dtype=np.float64) * dt
                # Smooth ramp-up after onset delay over 110-160 ms
                ramp_sec = float(rng.uniform(0.110, 0.160))
                t_after = t_note - delay_sec
                ramp_u = np.clip(t_after / ramp_sec, 0.0, 1.0)
                vib_env = 0.5 * (1.0 - np.cos(np.pi * ramp_u))

                # Gentle fade-out over the last 40 ms so vibrato doesn't clip at release/transition
                fade_sec = 0.040
                t_rem = (n_i * dt) - t_note
                fade_u = np.clip(t_rem / fade_sec, 0.0, 1.0)
                vib_env *= 0.5 * (1.0 - np.cos(np.pi * fade_u))

                # Organic rate drift: slow non-metronomic modulation (+/- 0.18..0.28 Hz)
                drift_freq1 = float(rng.uniform(0.65, 1.15))
                drift_freq2 = float(rng.uniform(1.4, 2.1))
                drift_phase1 = float(rng.uniform(0.0, 2.0 * math.pi))
                drift_phase2 = float(rng.uniform(0.0, 2.0 * math.pi))
                drift_hz = (
                    0.18 * np.sin(2.0 * math.pi * drift_freq1 * t_note + drift_phase1)
                    + 0.08 * np.sin(2.0 * math.pi * drift_freq2 * t_note + drift_phase2)
                )
                inst_rate = np.clip(base_rate + drift_hz, 4.9, 6.1)
                phase0 = float(rng.uniform(0.0, 2.0 * math.pi))
                phase = phase0 + 2.0 * math.pi * np.cumsum(inst_rate * dt)

                # Subtle organic amplitude breathing (+/- 8%)
                amp_mod = 1.0 + 0.08 * np.sin(
                    2.0 * math.pi * float(rng.uniform(0.8, 1.5)) * t_note
                    + float(rng.uniform(0.0, 2.0 * math.pi))
                )
                vib_cents = depth_cents * vib_env * amp_mod * np.sin(phase)
                semi[s:e] += vib_cents / 100.0

        # 3d. Phrase-end release (-15 to -35 cent taper over last 40-60 ms before <SP>/end)
        if rel_frames >= 2:
            rel_cents = float(rng.uniform(15.0, 35.0))
            u = np.linspace(0.0, 1.0, rel_frames + 1, dtype=np.float64)[1:]
            taper = 0.5 * (1.0 - np.cos(np.pi * u))
            semi[e - rel_frames : e] -= (rel_cents / 100.0) * taper

    # Convert voiced semitones to Hz; unvoiced frames stay strictly 0.0
    f0 = np.zeros(total_frames, dtype=np.float64)
    if np.any(voiced_mask):
        f0[voiced_mask] = 440.0 * np.power(2.0, (semi[voiced_mask] - 69.0) / 12.0)

    return f0, format_f0_string(f0)
