"""Studio-grade offline hum-to-MIDI extractor using librosa pYIN (Viterbi-smoothed).

Called by server.py on POST /api/hum-to-midi using the isolated Python 3.10 venv
at ../rvc-engine/Applio/venv. Extracts:
- Exact melody curve via probabilistic YIN (global Viterbi path — kills octave errors)
- Syllable boundaries via BOTH pitch jumps (>= 0.85 st) AND energy/onset valleys
  (so repeated same-pitch notes like "da-da" stay separated!)
- Steady-core median pitch per note (ignores attack scoop-ins and tail drop-offs)
- Auto-estimated BPM when the song is still blank
"""

from pathlib import Path
import json
import sys
import warnings

warnings.filterwarnings("ignore")

import librosa
import numpy as np

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def midi_to_name(midi: int) -> str:
    return f"{NOTE_NAMES[midi % 12]}{(midi // 12) - 1}"


def extract_notes(wav_path: str, bpm: float = 0, max_steps: int = 64) -> dict:
    sr = 22050
    y, _ = librosa.load(wav_path, sr=sr, mono=True)
    if y.size < sr * 0.25:
        return {"notes": [], "bpm": bpm or 120, "detectedBpm": None}

    # Trim leading/trailing room silence cleanly
    y_trim, _ = librosa.effects.trim(y, top_db=26)
    if y_trim.size >= sr * 0.2:
        y = y_trim

    hop = 256  # ~11.6 ms per frame
    frame_dur = hop / sr

    # 1. Probabilistic YIN with global Viterbi decoding (vastly cleaner than per-frame pitch)
    f0, voiced_flag, voiced_prob = librosa.pyin(
        y,
        fmin=librosa.note_to_hz("D2"),
        fmax=librosa.note_to_hz("C6"),
        sr=sr,
        frame_length=2048,
        hop_length=hop,
    )

    rms = librosa.feature.rms(y=y, frame_length=1024, hop_length=hop)[0]
    n_frames = min(len(f0), len(rms))
    f0 = f0[:n_frames]
    voiced_flag = voiced_flag[:n_frames]
    voiced_prob = voiced_prob[:n_frames]
    rms = rms[:n_frames]

    if n_frames == 0:
        return {"notes": [], "bpm": bpm or 120, "detectedBpm": None}

    # Convert to float MIDI and filter unvoiced/weak frames
    # Use a gentle 50th-percentile floor so one loud opening breath never deletes softer middle notes!
    rms_thresh = max(0.008, float(np.percentile(rms, 50)) * 0.28)
    midi_curve = np.full(n_frames, np.nan, dtype=np.float64)
    for i in range(n_frames):
        if voiced_flag[i] and np.isfinite(f0[i]) and rms[i] >= rms_thresh and voiced_prob[i] >= 0.25:
            midi_curve[i] = librosa.hz_to_midi(f0[i])

    # Median-smooth valid points (5 frames ~ 58ms) to eliminate transition scoops/vibrato jitter
    valid_idx = np.where(np.isfinite(midi_curve))[0]
    if valid_idx.size < 4:
        return {"notes": [], "bpm": bpm or 120, "detectedBpm": None}
    smoothed_curve = midi_curve.copy()
    for i in valid_idx:
        lo = max(0, i - 2)
        hi = min(n_frames, i + 3)
        win = midi_curve[lo:hi]
        win = win[np.isfinite(win)]
        if win.size > 0:
            smoothed_curve[i] = float(np.median(win))
    midi_curve = smoothed_curve

    # Only fire onsets on STRONG real re-attacks/syllables (prevents splitting held notes into C3 C3 C3!)
    onset_frames = set(
        int(x) for x in librosa.onset.onset_detect(
            y=y,
            sr=sr,
            hop_length=hop,
            backtrack=True,
            delta=0.22,
            wait=max(10, int(0.16 / frame_dur)),
        )
    )

    # 2. Segment voiced regions into discrete notes
    # Split on: unvoiced gap >= 4 frames (~46ms), pitch shift >= 0.85 st, OR strong onset after >= 14 frames (~160ms)
    raw_groups = []
    cur = []
    last_i = None
    for i in valid_idx:
        if not cur:
            cur = [i]
            last_i = i
            continue

        gap = i - last_i
        cur_vals = midi_curve[cur[-min(len(cur), 12):]]
        cur_med = float(np.median(cur_vals))
        pitch_jump = abs(midi_curve[i] - cur_med)
        is_onset = any(o in onset_frames for o in range(max(last_i, i - 1), i + 1)) and len(cur) >= 14

        if gap >= 4 or pitch_jump >= 0.85 or is_onset:
            raw_groups.append(cur)
            cur = [i]
        else:
            cur.append(i)
        last_i = i
    if cur:
        raw_groups.append(cur)

    # Only skip extreme trailing/leading dips — keep every real musical note >= 8 frames (~93ms)
    good_notes = []
    for g in raw_groups:
        dur_sec = (g[-1] - g[0] + 1) * frame_dur
        if len(g) < 8 or dur_sec < 0.093:
            continue
        vals = midi_curve[g]
        if len(vals) >= 12:
            trim = max(1, int(len(vals) * 0.2))
            core = vals[trim:-trim]
        else:
            core = vals
        pitch = int(round(float(np.median(core))))
        # Allow natural low male voices down to C2 (36) — NEVER fold G#2/G2 up an octave!
        while pitch < 36:
            pitch += 12
        while pitch > 84:
            pitch -= 12
        good_notes.append(
            {
                "startSec": float(g[0] * frame_dur),
                "endSec": float((g[-1] + 1) * frame_dur),
                "durSec": float(dur_sec),
                "midi": pitch,
            }
        )

    if not good_notes:
        return {"notes": [], "bpm": bpm or 120, "detectedBpm": None}

    # Shift start time so note 0 lands cleanly at t=0
    t0 = good_notes[0]["startSec"]
    for n in good_notes:
        n["startSec"] -= t0
        n["endSec"] -= t0

    # Auto-detect BPM from median inter-onset interval when blank (bpm <= 0)
    detected_bpm = None
    if len(good_notes) >= 3:
        iois = [
            good_notes[i + 1]["startSec"] - good_notes[i]["startSec"]
            for i in range(len(good_notes) - 1)
            if 0.14 <= (good_notes[i + 1]["startSec"] - good_notes[i]["startSec"]) <= 1.2
        ]
        if iois:
            med_ioi = float(np.median(iois))
            # Assume humming mostly eighth notes (common riff feel)
            est = 60.0 / (med_ioi * 2.0)
            while est < 76:
                est *= 2.0
            while est > 160:
                est /= 2.0
            detected_bpm = int(round(est))

    final_bpm = float(bpm) if bpm and bpm > 0 else float(detected_bpm or 116)
    step_dur = 60.0 / final_bpm / 4.0  # 16th-note step duration

    # Quantize to 16th-note grid cleanly (snap nearly-even eighths cleanly)
    out_notes = []
    for n in good_notes:
        step = int(round(n["startSec"] / step_dur))
        if step < 0 or step >= max_steps:
            continue
        len_steps = max(1, min(16, int(round(max(n["durSec"], step_dur) / step_dur))))
        # Deduplicate exact same step collision
        if out_notes and out_notes[-1]["step"] == step:
            if n["durSec"] >= out_notes[-1].get("_durSec", 0):
                out_notes[-1] = {
                    "step": step,
                    "midi": n["midi"],
                    "name": midi_to_name(n["midi"]),
                    "lenSteps": len_steps,
                    "_durSec": n["durSec"],
                }
        else:
            out_notes.append(
                {
                    "step": step,
                    "midi": n["midi"],
                    "name": midi_to_name(n["midi"]),
                    "lenSteps": len_steps,
                    "_durSec": n["durSec"],
                }
            )

    for n in out_notes:
        n.pop("_durSec", None)

    return {
        "notes": out_notes,
        "bpm": int(round(final_bpm)),
        "detectedBpm": detected_bpm,
    }


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Missing wav_path"}))
        sys.exit(1)
    wav_path = sys.argv[1]
    bpm = float(sys.argv[2]) if len(sys.argv) >= 3 else 0.0
    max_steps = int(sys.argv[3]) if len(sys.argv) >= 4 else 64
    res = extract_notes(wav_path, bpm=bpm, max_steps=max_steps)
    print(json.dumps(res))


if __name__ == "__main__":
    main()
