"""
Prepare clean, permissively licensed English reference voice prompts for SoulX-Singer.

Why this exists:
    SoulX-Singer's upstream repo ships `en_prompt.mp3` (English female) and `zh_target.mp3`
    (Mandarin male), but no English male reference prompt. Using `zh_target` for `voice="male"`
    causes SoulX-Singer to sing English with a Mandarin accent.

Male reference voice provenance & license:
    - Dataset: VocalSet — A Singing Voice Dataset
    - Authors: Julia Wilkins, Prem Seetharaman, Alison Wahl, and Bryan Pardo (Northwestern Univ.)
    - Original DOI / Record: https://doi.org/10.5281/zenodo.1442513 (Zenodo record 1203819)
    - Clip: FULL/male5/excerpts/straight/m5_row_straight.wav ("Row, Row, Row Your Boat", dry acapella)
    - Mirror used for single-clip byte-range fetch:
      https://huggingface.co/datasets/ltuncay/earful-vocalset (data/test/shard-000000.tar)
    - License: Creative Commons Attribution 4.0 International (CC BY 4.0)
      https://creativecommons.org/licenses/by/4.0/
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import librosa
import numpy as np
import soundfile as sf

# ---------------------------------------------------------------------------
# Verified English male reference source (VocalSet, CC BY 4.0)
# ---------------------------------------------------------------------------
MALE_SOURCE_URL = (
    "https://huggingface.co/datasets/ltuncay/earful-vocalset/"
    "resolve/main/data/test/shard-000000.tar"
)
MALE_SOURCE_OFFSET = 343775744
MALE_SOURCE_BYTES = 1047956
MALE_SOURCE_SHA256 = "8b2e362e6df63a5ae35f99cdb3eb1bc1bf1c259f95a4fc205a3646da39876f18"
MALE_SOURCE_FILENAME = "vocalset_m5_row_straight.wav"
MALE_LICENSE = "CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)"
MALE_ATTRIBUTION = (
    "Julia Wilkins, Prem Seetharaman, Alison Wahl, and Bryan Pardo — "
    "VocalSet (male5/excerpts/straight/m5_row_straight.wav)"
)

TARGET_SR = 24000
HOP_SIZE = 480  # 50 Hz frame rate @ 24 kHz (matches SoulX-Singer config)
SEGMENT_START_SEC = 0.00
SEGMENT_END_SEC = 5.56  # Clean 5.56s phrase: "Row, row, row your boat, gently down the stream"

# Time-aligned note transcription of m5_row_straight.wav [0.00s .. 5.56s].
# Format: (duration_sec, text_token, fallback_arpabet, fallback_midi, note_type)
# note_type follows SoulX-Singer convention: 1 = <SP>/rest, 2 = note onset, 3 = slur/continuation.
MALE_ALIGNMENT: Sequence[Tuple[float, str, str, int, int]] = (
    (0.22, "<SP>",   "<SP>",                   0, 1),
    (0.72, "Row",    "en_R-OW1",              47, 2),
    (0.66, "row",    "en_R-OW1",              48, 2),
    (0.48, "row",    "en_R-OW1",              48, 2),
    (0.22, "your",   "en_Y-AO1-R",            50, 2),
    (0.44, "boat",   "en_B-OW1-T",            52, 2),
    (0.18, "<SP>",   "<SP>",                   0, 1),
    (0.42, "gently", "en_JH-EH1-N-T-L-IY0",   52, 2),
    (0.28, "gently", "en_JH-EH1-N-T-L-IY0",   50, 3),
    (0.40, "down",   "en_D-AW1-N",            52, 2),
    (0.22, "the",    "en_DH-AH0",             53, 2),
    (0.96, "stream", "en_S-T-R-IY1-M",        55, 2),
    (0.36, "<SP>",   "<SP>",                   0, 1),
)


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _detect_soulx_dir(explicit: Optional[str]) -> Optional[Path]:
    """Locate the SoulX-Singer checkout (handles both main checkout and linked git worktrees)."""
    candidates: List[Path] = []
    if explicit:
        candidates.append(Path(explicit).resolve())
    script_dir = Path(__file__).resolve().parent
    candidates.append(script_dir / "SoulX-Singer")
    # If invoked with the main repo's tools/singer/.venv/Scripts/python.exe from a worktree:
    exe_path = Path(sys.executable).resolve()
    if len(exe_path.parents) >= 3:
        candidates.append(exe_path.parents[2] / "SoulX-Singer")
    for cand in candidates:
        if (cand / "soulxsinger" / "utils" / "data_processor.py").is_file():
            return cand
    return None


def _is_valid_english_male_prompt(voices_dir: Path) -> bool:
    """Return True if voices_dir already contains a valid English male voice prompt."""
    meta_path = voices_dir / "male.json"
    audio_exists = (voices_dir / "male.wav").is_file() or (voices_dir / "male.mp3").is_file()
    if not meta_path.is_file() or not audio_exists:
        return False
    try:
        data = json.loads(meta_path.read_text(encoding="utf-8"))
        if not isinstance(data, list) or not data:
            return False
        entry = data[0]
        return (
            entry.get("language") == "English"
            and bool(entry.get("f0"))
            and bool(entry.get("phoneme"))
            and "en_" in str(entry.get("phoneme", ""))
        )
    except Exception:
        return False


def _download_vocalset_clip(cache_dir: Path) -> Path:
    """Fetch the verified VocalSet CC-BY 4.0 male clip via HTTP Range request (cached)."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    cached_path = cache_dir / MALE_SOURCE_FILENAME
    if cached_path.is_file():
        if _sha256_bytes(cached_path.read_bytes()) == MALE_SOURCE_SHA256:
            return cached_path
        cached_path.unlink(missing_ok=True)

    print(
        f"[prepare_voices] Downloading English male reference ({MALE_SOURCE_BYTES:,} bytes) "
        f"from VocalSet (CC BY 4.0)...",
        flush=True,
    )
    byte_end = MALE_SOURCE_OFFSET + MALE_SOURCE_BYTES - 1
    last_err: Optional[Exception] = None
    for attempt in range(1, 4):
        try:
            req = urllib.request.Request(
                MALE_SOURCE_URL,
                headers={
                    "User-Agent": "DiscoLiveCoder-SingerSetup/1.0",
                    "Range": f"bytes={MALE_SOURCE_OFFSET}-{byte_end}",
                },
            )
            with urllib.request.urlopen(req, timeout=60) as resp:
                raw = resp.read()
            if len(raw) != MALE_SOURCE_BYTES:
                raise IOError(
                    f"Expected {MALE_SOURCE_BYTES} bytes, received {len(raw)} bytes"
                )
            digest = _sha256_bytes(raw)
            if digest != MALE_SOURCE_SHA256:
                raise ValueError(
                    f"SHA-256 mismatch: expected {MALE_SOURCE_SHA256}, got {digest}"
                )
            cached_path.write_bytes(raw)
            return cached_path
        except Exception as exc:
            last_err = exc
            if attempt < 3:
                wait_s = attempt * 2
                print(
                    f"[prepare_voices] Download attempt {attempt} failed ({exc}); retrying in {wait_s}s...",
                    file=sys.stderr,
                    flush=True,
                )
                time.sleep(wait_s)

    raise RuntimeError(f"Failed to download VocalSet reference clip: {last_err}")


def _extract_clean_segment(source_wav: Path, out_wav: Path) -> np.ndarray:
    """Extract, resample to 24 kHz mono, normalize, and write the 5.56s reference WAV."""
    y, _ = librosa.load(str(source_wav), sr=TARGET_SR, mono=True)
    start_sample = int(round(SEGMENT_START_SEC * TARGET_SR))
    end_sample = int(round(SEGMENT_END_SEC * TARGET_SR))
    if end_sample > y.size:
        raise ValueError(
            f"Source audio too short ({y.size / TARGET_SR:.2f}s < {SEGMENT_END_SEC:.2f}s)"
        )
    seg = np.asarray(y[start_sample:end_sample], dtype=np.float32)

    # Remove DC offset
    seg = seg - float(np.mean(seg))

    # Peak-normalize to -3.0 dBFS (~0.708) to match female.mp3's loudness level cleanly
    peak = float(np.max(np.abs(seg)))
    if peak > 1e-6:
        target_peak = 10.0 ** (-3.0 / 20.0)
        seg = (seg * (target_peak / peak)).astype(np.float32)

    # Smooth 5 ms fade-in and 20 ms fade-out for zero-click boundaries
    fi = min(int(round(0.005 * TARGET_SR)), seg.size)
    if fi > 1:
        seg[:fi] *= np.linspace(0.0, 1.0, fi, dtype=np.float32)
    fo = min(int(round(0.020 * TARGET_SR)), seg.size)
    if fo > 1:
        seg[-fo:] *= np.linspace(1.0, 0.0, fo, dtype=np.float32)

    out_wav.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(out_wav), seg, TARGET_SR, subtype="PCM_16")
    return seg


def _compute_f0_50hz(seg_24k: np.ndarray, total_frames: int) -> np.ndarray:
    """Compute clean 50 Hz f0 (hop 480 @ 24 kHz) with silence gating."""
    f0, _, _ = librosa.pyin(
        seg_24k,
        fmin=80.0,
        fmax=320.0,
        sr=TARGET_SR,
        hop_length=HOP_SIZE,
    )
    f0 = np.nan_to_num(f0, nan=0.0).astype(np.float64)

    rms = librosa.feature.rms(y=seg_24k, frame_length=1024, hop_length=HOP_SIZE)[0]
    peak_rms = float(np.max(rms)) if rms.size else 0.0
    rms_gate = peak_rms * 0.04  # Suppress spurious f0 detections during silence

    # Align both arrays to exact target frame count
    if f0.size < total_frames:
        f0 = np.pad(f0, (0, total_frames - f0.size), mode="constant")
    else:
        f0 = f0[:total_frames]

    if rms.size < total_frames:
        rms = np.pad(rms, (0, total_frames - rms.size), mode="constant")
    else:
        rms = rms[:total_frames]

    f0[rms < rms_gate] = 0.0

    # Also zero out f0 inside explicit <SP> rest spans
    t_cursor = 0.0
    for dur, text, _, _, _ in MALE_ALIGNMENT:
        f_start = int(round(t_cursor * TARGET_SR / HOP_SIZE))
        f_end = int(round((t_cursor + dur) * TARGET_SR / HOP_SIZE))
        if text == "<SP>":
            f0[max(0, f_start) : min(total_frames, f_end)] = 0.0
        t_cursor += dur

    return f0


def _word_to_phoneme(word: str, fallback: str, g2p_instance: Any) -> str:
    """Convert an English word to SoulX-Singer's `en_PH1-PH2-...` ARPAbet format."""
    if word == "<SP>":
        return "<SP>"
    if g2p_instance is not None:
        try:
            raw = [tok.strip().upper() for tok in g2p_instance(word.lower()) if tok.strip()]
            tokens = [t for t in raw if t.isalnum()]
            if tokens:
                return "en_" + "-".join(tokens)
        except Exception:
            pass
    return fallback


def _build_male_metadata(seg_24k: np.ndarray) -> List[Dict[str, Any]]:
    """Build the SoulX-Singer metadata JSON list matching female.json's exact schema."""
    total_dur = sum(item[0] for item in MALE_ALIGNMENT)
    total_frames = int(round(total_dur * TARGET_SR / HOP_SIZE))
    total_ms = int(round(total_dur * 1000.0))

    f0 = _compute_f0_50hz(seg_24k, total_frames)

    g2p_instance: Any = None
    try:
        from g2p_en import G2p

        g2p_instance = G2p()
    except Exception:
        g2p_instance = None

    durations: List[str] = []
    texts: List[str] = []
    phonemes: List[str] = []
    note_pitches: List[str] = []
    note_types: List[str] = []

    t_cursor = 0.0
    for dur, text, fallback_ph, fallback_midi, note_type in MALE_ALIGNMENT:
        f_start = int(round(t_cursor * TARGET_SR / HOP_SIZE))
        f_end = int(round((t_cursor + dur) * TARGET_SR / HOP_SIZE))
        t_cursor += dur

        if text == "<SP>":
            midi_pitch = 0
        else:
            span = f0[max(0, f_start) : min(total_frames, f_end)]
            voiced = span[span > 0.0]
            if voiced.size >= 3:
                med_hz = float(np.median(voiced))
                midi_pitch = int(round(69.0 + 12.0 * math.log2(med_hz / 440.0)))
            else:
                midi_pitch = fallback_midi

        durations.append(f"{dur:.2f}")
        texts.append(text)
        phonemes.append(_word_to_phoneme(text, fallback_ph, g2p_instance))
        note_pitches.append(str(midi_pitch))
        note_types.append(str(note_type))

    f0_str = " ".join(f"{val:.1f}" for val in f0)

    return [
        {
            "index": f"vocal_0_{total_ms}",
            "language": "English",
            "time": [0, total_ms],
            "duration": " ".join(durations),
            "text": " ".join(texts),
            "phoneme": " ".join(phonemes),
            "note_pitch": " ".join(note_pitches),
            "note_type": " ".join(note_types),
            "f0": f0_str,
        }
    ]


def _verify_with_data_processor(voices_dir: Path, soulx_dir: Path) -> None:
    """Verify that SoulX-Singer's DataProcessor.process loads male.json + male.wav cleanly."""
    if str(soulx_dir) not in sys.path:
        sys.path.insert(0, str(soulx_dir))

    from soulxsinger.utils.data_processor import DataProcessor

    phoneset_path = soulx_dir / "soulxsinger" / "utils" / "phoneme" / "phone_set.json"
    if not phoneset_path.is_file():
        raise FileNotFoundError(f"SoulX-Singer phoneset not found: {phoneset_path}")

    processor = DataProcessor(
        hop_size=HOP_SIZE,
        sample_rate=TARGET_SR,
        phoneset_path=str(phoneset_path),
        device="cpu",
    )

    male_json = voices_dir / "male.json"
    male_audio = voices_dir / "male.wav"
    if not male_audio.is_file():
        male_audio = voices_dir / "male.mp3"
    if not male_json.is_file() or not male_audio.is_file():
        raise FileNotFoundError(f"Missing male voice files in {voices_dir}")

    # Ensure stale Mandarin male.mp3 is not shadowing male.wav
    if (voices_dir / "male.wav").is_file() and (voices_dir / "male.mp3").is_file():
        raise RuntimeError(
            f"Both male.wav and male.mp3 exist in {voices_dir}; stale male.mp3 would shadow male.wav"
        )

    meta_list = json.loads(male_json.read_text(encoding="utf-8"))
    assert isinstance(meta_list, list) and len(meta_list) == 1, "male.json must be a 1-element list"
    meta = dict(meta_list[0])

    required_keys = {
        "index",
        "language",
        "time",
        "duration",
        "text",
        "phoneme",
        "note_pitch",
        "note_type",
        "f0",
    }
    missing = required_keys - set(meta.keys())
    assert not missing, f"male.json missing keys: {missing}"
    assert meta["language"] == "English", f"Expected language='English', got {meta['language']!r}"

    item = processor.process(meta, str(male_audio))

    for key in ("phoneme", "note_pitch", "note_type", "mel2note", "f0", "waveform"):
        assert key in item and item[key] is not None, f"DataProcessor output missing '{key}'"
        assert item[key].numel() > 0, f"DataProcessor output '{key}' is empty"

    f0_vals = item["f0"].squeeze(0).cpu().numpy()
    voiced = f0_vals[f0_vals > 0.0]
    assert voiced.size > 50, f"Too few voiced f0 frames: {voiced.size}"
    med_f0 = float(np.median(voiced))
    assert 90.0 <= med_f0 <= 240.0, f"Unexpected male median f0: {med_f0:.1f} Hz"

    frames = int(item["mel2note"].shape[1])
    wf_samples = int(item["waveform"].shape[1])
    assert wf_samples == frames * HOP_SIZE, (
        f"Waveform length {wf_samples} != frames*hop ({frames * HOP_SIZE})"
    )

    print(
        f"[prepare_voices] Verified male voice via DataProcessor: "
        f"frames={frames} ({frames * HOP_SIZE / TARGET_SR:.2f}s), "
        f"voiced={voiced.size}/{f0_vals.size}, median_f0={med_f0:.1f} Hz, "
        f"phonemes={int(item['phoneme'].shape[1])}, waveform={tuple(item['waveform'].shape)}",
        flush=True,
    )


def prepare_voices(
    voices_dir: Path,
    cache_dir: Path,
    soulx_dir: Optional[Path] = None,
    *,
    force: bool = False,
    verify: bool = False,
) -> None:
    voices_dir.mkdir(parents=True, exist_ok=True)

    # Ensure NLTK_DATA points to tools/singer/nltk_data if present
    script_nltk = Path(__file__).resolve().parent / "nltk_data"
    if not os.environ.get("NLTK_DATA") and script_nltk.is_dir():
        os.environ["NLTK_DATA"] = str(script_nltk)

    if not force and _is_valid_english_male_prompt(voices_dir):
        print(
            f"[prepare_voices] English male voice already present in {voices_dir} (use --force to rebuild).",
            flush=True,
        )
    else:
        src_wav = _download_vocalset_clip(cache_dir)
        out_wav = voices_dir / "male.wav"
        out_json = voices_dir / "male.json"

        # Remove any stale male.mp3 (e.g. old Mandarin zh_target.mp3) so server.py loads male.wav
        stale_mp3 = voices_dir / "male.mp3"
        if stale_mp3.exists():
            stale_mp3.unlink()

        seg_24k = _extract_clean_segment(src_wav, out_wav)
        meta_list = _build_male_metadata(seg_24k)
        out_json.write_text(json.dumps(meta_list, indent=2) + "\n", encoding="utf-8")

        print(
            f"[prepare_voices] Built English male voice: {out_wav} + {out_json} "
            f"(source: {MALE_ATTRIBUTION}; license: {MALE_LICENSE})",
            flush=True,
        )

    if verify:
        if soulx_dir is None:
            raise FileNotFoundError(
                "Could not locate SoulX-Singer directory for --verify. Pass --soulx-dir <path>."
            )
        _verify_with_data_processor(voices_dir, soulx_dir)


def main(argv: Optional[Sequence[str]] = None) -> int:
    script_dir = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(
        description="Download, extract, align, and verify English voice prompts for SoulX-Singer."
    )
    parser.add_argument(
        "--voices-dir",
        type=Path,
        default=script_dir / "voices",
        help="Output directory for male.wav and male.json (default: tools/singer/voices)",
    )
    parser.add_argument(
        "--cache-dir",
        type=Path,
        default=script_dir / ".cache" / "voices",
        help="Cache directory for downloaded source audio",
    )
    parser.add_argument(
        "--soulx-dir",
        type=str,
        default=None,
        help="Path to SoulX-Singer repo (auto-detected if omitted)",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Rebuild male.wav and male.json even if an English male prompt already exists",
    )
    parser.add_argument(
        "--verify",
        action="store_true",
        help="Verify generated male voice loads cleanly in SoulX-Singer DataProcessor",
    )
    args = parser.parse_args(argv)

    soulx_dir = _detect_soulx_dir(args.soulx_dir)
    prepare_voices(
        voices_dir=args.voices_dir.resolve(),
        cache_dir=args.cache_dir.resolve(),
        soulx_dir=soulx_dir,
        force=args.force,
        verify=args.verify,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
