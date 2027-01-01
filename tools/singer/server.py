"""
Persistent local English singing-voice synthesis HTTP server powered by SoulX-Singer.
Binds strictly to 127.0.0.1 and keeps the SoulX-Singer checkpoint loaded in memory.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import re
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import soundfile as sf
import torch

# Ensure SoulX-Singer and local singer helper modules are importable
SINGER_ROOT = Path(__file__).resolve().parent
SOULX_DIR = SINGER_ROOT / "SoulX-Singer"
for _p in (str(SINGER_ROOT), str(SOULX_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from f0_contour import generate_human_f0  # noqa: E402
from g2p_align import WordG2PAligner  # noqa: E402
from soulxsinger.models.soulxsinger import SoulXSinger  # noqa: E402
from soulxsinger.utils.data_processor import DataProcessor  # noqa: E402
from soulxsinger.utils.file_utils import load_config  # noqa: E402
from vocal_fx import process_vocal  # noqa: E402

VOICE_NAME_RE = re.compile(r"^[a-zA-Z0-9_-]{1,48}$")
VALID_CONTROLS = ("melody", "score")
DEFAULT_N_STEPS = 20
DEFAULT_CFG = 2.5
LEADING_SP_SEC = 0.15
TRAILING_SP_SEC = 0.35


def _discover_voices(voices_dir: Path) -> List[str]:
    if not voices_dir.is_dir():
        return []
    found: List[str] = []
    for json_path in sorted(voices_dir.glob("*.json")):
        stem = json_path.stem
        if not VOICE_NAME_RE.match(stem):
            continue
        if (voices_dir / f"{stem}.mp3").is_file() or (voices_dir / f"{stem}.wav").is_file():
            found.append(stem)
    return found


def _find_voice_audio(voices_dir: Path, voice: str) -> Optional[Path]:
    for ext in (".wav", ".mp3"):
        candidate = voices_dir / f"{voice}{ext}"
        if candidate.is_file():
            return candidate
    return None


def _is_breath_syllable(syl: Dict[str, Any]) -> bool:
    if syl.get("isBreath") or syl.get("is_breath"):
        return True
    raw_nt = syl.get("noteType")
    if raw_nt is None:
        raw_nt = syl.get("note_type")
    try:
        if raw_nt is not None and int(raw_nt) == 1:
            return True
    except (TypeError, ValueError):
        pass
    try:
        if syl.get("pitch") is not None and float(syl.get("pitch")) <= 0.0:
            return True
    except (TypeError, ValueError):
        pass
    text = str(syl.get("text", "")).strip().upper()
    if text in ("<SP>", "<AP>"):
        return True
    ph = str(syl.get("phoneme", "") or "").strip().upper()
    if ph in ("<SP>", "<AP>"):
        return True
    return False


def _min_duration_for_phoneme(phoneme: str) -> float:
    """
    Minimum syllable duration guard from TUNING_REPORT.md Section 1.3 #4:
    For en_* syllables with k ARPAbet phones, DataProcessor requires at least
    (k + 3) frames at 20 ms/frame plus 5 ms margin so phonemes are never dropped.
    """
    if phoneme.startswith("en_"):
        phones = [p for p in phoneme[3:].split("-") if p]
        k = max(1, len(phones))
        return (k + 3) * 0.02 + 0.005
    return 0.05


class SingerEngine:
    def __init__(self, model_path: Path, config_path: Path, phoneset_path: Path, voices_dir: Path) -> None:
        self.model_path = model_path
        self.config_path = config_path
        self.phoneset_path = phoneset_path
        self.voices_dir = voices_dir
        self.lock = threading.Lock()
        self._state_lock = threading.Lock()
        self._busy: bool = False
        self._render_started_monotonic: Optional[float] = None
        self._queued: int = 0

        self.config = load_config(str(config_path))
        self.device: str = "cpu"
        self.gpu_name: Optional[str] = None
        self.model: Optional[SoulXSinger] = None
        self.data_processor: Optional[DataProcessor] = None
        self.prompt_cache: Dict[str, Dict[str, Any]] = {}
        self.g2p_aligner = WordG2PAligner(phoneset_path=self.phoneset_path)

        self._load_model()

    def _load_model(self) -> None:
        preferred_device = "cuda" if torch.cuda.is_available() else "cpu"
        if preferred_device == "cuda":
            try:
                self._init_on_device("cuda")
                self.gpu_name = torch.cuda.get_device_name(0)
                return
            except Exception as exc:
                print(f"[singer] CUDA load failed ({exc}); falling back to CPU.", file=sys.stderr, flush=True)
                try:
                    torch.cuda.empty_cache()
                except Exception:
                    pass
        self._init_on_device("cpu")
        self.gpu_name = None

    def _init_on_device(self, device: str) -> None:
        if not self.model_path.is_file():
            raise FileNotFoundError(f"Model checkpoint not found: {self.model_path}")

        model = SoulXSinger(self.config).to(device)
        checkpoint = torch.load(str(self.model_path), weights_only=False, map_location="cpu")
        if "state_dict" not in checkpoint:
            raise KeyError(f"Checkpoint at {self.model_path} missing 'state_dict'")
        model.load_state_dict(checkpoint["state_dict"], strict=True)
        model.eval()
        model.to(device)

        self.model = model
        self.device = device
        self.data_processor = DataProcessor(
            hop_size=self.config.audio.hop_size,
            sample_rate=self.config.audio.sample_rate,
            phoneset_path=str(self.phoneset_path),
            device=device,
        )
        self.prompt_cache.clear()
        print(f"[singer] SoulX-Singer loaded on {device} (fp32).", flush=True)

    def _fallback_to_cpu(self) -> None:
        if self.device == "cpu":
            return
        print("[singer] Switching SoulX-Singer to CPU after CUDA inference error.", file=sys.stderr, flush=True)
        try:
            torch.cuda.empty_cache()
        except Exception:
            pass
        self._init_on_device("cpu")
        self.gpu_name = None

    def list_voices(self) -> List[str]:
        return _discover_voices(self.voices_dir)

    def get_health_status(self) -> Dict[str, Any]:
        with self._state_lock:
            busy = self._busy
            started = self._render_started_monotonic
            queued = self._queued
        rendering_for_ms = (
            int(round(max(0.0, (time.monotonic() - started) * 1000.0)))
            if (busy and started is not None)
            else 0
        )
        return {
            "ok": True,
            "device": self.device,
            "gpuName": self.gpu_name,
            "voices": self.list_voices(),
            "modelLoaded": self.model is not None,
            "busy": busy,
            "renderingForMs": rendering_for_ms,
            "queued": queued,
        }

    def _get_prompt_data(self, voice: str) -> Dict[str, Any]:
        if not VOICE_NAME_RE.match(voice):
            raise ValueError(f"Invalid voice name: {voice}")
        if voice in self.prompt_cache:
            return self.prompt_cache[voice]

        meta_path = self.voices_dir / f"{voice}.json"
        audio_path = _find_voice_audio(self.voices_dir, voice)
        if not meta_path.is_file() or audio_path is None:
            available = self.list_voices()
            raise FileNotFoundError(f"Voice '{voice}' not found. Available: {available}")

        with meta_path.open("r", encoding="utf-8") as f:
            meta_list = json.load(f)
        if not isinstance(meta_list, list) or not meta_list:
            raise ValueError(f"Voice metadata '{meta_path}' is empty or invalid")

        # Deep-copy dict because DataProcessor.process mutates meta in place
        prompt_meta = dict(meta_list[0])
        assert self.data_processor is not None
        prompt_data = self.data_processor.process(prompt_meta, str(audio_path))
        self.prompt_cache[voice] = prompt_data
        return prompt_data

    def _validate_en_phoneme(self, phoneme_str: str) -> str:
        """Ensure every hyphen-separated ARPAbet token exists in SoulX-Singer's phoneset."""
        return self.g2p_aligner.validate_phoneme(phoneme_str)

    def text_to_phoneme(self, text: str) -> str:
        return self.g2p_aligner.word_to_syllable_phonemes(text or "", 1)[0]

    def _align_syllables(self, syllables: List[Dict[str, Any]]) -> List[str]:
        """
        Convert a syllable sequence into validated SoulX-Singer ARPAbet phonemes
        using whole-word G2P alignment while respecting breaths (<SP>), explicit
        phoneme overrides, and slurs (noteType == 3 repeating the previous syllable).
        """
        non_slur_indices: List[int] = []
        non_slur_items: List[Dict[str, Any]] = []
        slur_indices: set[int] = set()

        has_prev_voiced = False
        for idx, syl in enumerate(syllables):
            if _is_breath_syllable(syl):
                breath_item = dict(syl)
                breath_item["isBreath"] = True
                breath_item["text"] = "<SP>"
                non_slur_indices.append(idx)
                non_slur_items.append(breath_item)
                has_prev_voiced = False
                continue

            raw_nt = syl.get("noteType")
            if raw_nt is None:
                raw_nt = syl.get("note_type")
            is_slur = False
            try:
                is_slur = raw_nt is not None and int(raw_nt) == 3
            except (TypeError, ValueError):
                is_slur = False

            raw_ph = syl.get("phoneme")
            has_explicit_ph = isinstance(raw_ph, str) and bool(raw_ph.strip())

            if is_slur and has_prev_voiced and not has_explicit_ph:
                slur_indices.add(idx)
            else:
                non_slur_indices.append(idx)
                non_slur_items.append(syl)
                has_prev_voiced = True

        aligned_non_slur = self.g2p_aligner.align_syllable_sequence(non_slur_items)
        result: List[str] = ["en_AH1"] * len(syllables)
        for orig_idx, ph in zip(non_slur_indices, aligned_non_slur):
            result[orig_idx] = ph

        last_voiced_ph = "en_AH1"
        for idx in range(len(syllables)):
            if idx in slur_indices:
                result[idx] = last_voiced_ph
            elif result[idx] != "<SP>":
                last_voiced_ph = result[idx]

        return result

    def synthesize(
        self,
        syllables: List[Dict[str, Any]],
        voice: str,
        bpm: float,
        bars: int,
        add_reverb: bool = True,
        style: str = "pop",
        control: str = "melody",
        n_steps: Optional[int] = None,
        cfg: Optional[float] = None,
    ) -> Tuple[bytes, float, float, str]:
        if not syllables:
            raise ValueError("syllables must be a non-empty list")

        control_mode = (control or "melody").strip().lower()
        if control_mode not in VALID_CONTROLS:
            raise ValueError(f"Invalid control mode '{control}' (expected 'melody' or 'score')")

        resolved_n_steps = DEFAULT_N_STEPS if n_steps is None else int(n_steps)
        if resolved_n_steps < 8 or resolved_n_steps > 64:
            raise ValueError("nSteps must be an integer between 8 and 64")

        resolved_cfg = DEFAULT_CFG if cfg is None else float(cfg)
        if resolved_cfg < 1.0 or resolved_cfg > 6.0:
            raise ValueError("cfg must be a number between 1.0 and 6.0")

        resolved_style = (style or "pop").strip().lower() or "pop"

        t0 = time.perf_counter()
        with self._state_lock:
            self._queued += 1
        dequeued = False
        try:
            with self.lock:
                with self._state_lock:
                    self._queued = max(0, self._queued - 1)
                    dequeued = True
                    self._busy = True
                    self._render_started_monotonic = time.monotonic()

                try:
                    # Testing/debug hook (inert unless DISCO_SINGER_DEBUG_FREEZE_FILE is set):
                    # When DISCO_SINGER_DEBUG_FREEZE_FILE points to an existing file on disk,
                    # /synthesize marks the engine busy and blocks forever (simulating a GPU
                    # driver freeze) while /health keeps answering from its own handler thread.
                    freeze_file = os.environ.get("DISCO_SINGER_DEBUG_FREEZE_FILE", "").strip()
                    if freeze_file and os.path.exists(freeze_file):
                        print(
                            f"[singer] DEBUG FREEZE triggered by {freeze_file}; blocking render indefinitely.",
                            file=sys.stderr,
                            flush=True,
                        )
                        while True:
                            time.sleep(60.0)

                    assert self.model is not None and self.data_processor is not None

                    aligned_phonemes = self._align_syllables(syllables)

                    durations: List[str] = []
                    texts: List[str] = []
                    phonemes: List[str] = []
                    pitches: List[str] = []
                    note_types: List[str] = []
                    f0_notes: List[Dict[str, Any]] = []

                    # Prepend 0.15s leading <SP> matching SoulX-Singer's training distribution
                    # (prevents clipped initial plosives; vocal_fx trims leading silence with 15ms pre-roll).
                    durations.append(f"{LEADING_SP_SEC:.4f}")
                    texts.append("<SP>")
                    phonemes.append("<SP>")
                    pitches.append("0")
                    note_types.append("1")
                    f0_notes.append({"pitch": 0, "duration": LEADING_SP_SEC, "note_type": 1})

                    total_dur_sec = LEADING_SP_SEC

                    for syl, ph in zip(syllables, aligned_phonemes):
                        is_breath = _is_breath_syllable(syl) or ph == "<SP>"
                        raw_dur = float(syl.get("durationSec", 0.35))

                        if is_breath:
                            dur = max(0.05, min(4.0, raw_dur))
                            durations.append(f"{dur:.4f}")
                            texts.append("<SP>")
                            phonemes.append("<SP>")
                            pitches.append("0")
                            note_types.append("1")
                            f0_notes.append({"pitch": 0, "duration": dur, "note_type": 1})
                            total_dur_sec += dur
                            continue

                        syl_text = str(syl.get("text", "")).strip() or "la"
                        pitch = int(round(float(syl.get("pitch", 69))))
                        pitch = max(36, min(88, pitch))

                        raw_nt = syl.get("noteType")
                        if raw_nt is None:
                            raw_nt = syl.get("note_type")
                        try:
                            nt_val = int(raw_nt) if raw_nt is not None else 2
                        except (TypeError, ValueError):
                            nt_val = 2
                        if nt_val not in (2, 3):
                            nt_val = 2

                        min_dur = _min_duration_for_phoneme(ph)
                        dur = max(min_dur, min(4.0, raw_dur))

                        durations.append(f"{dur:.4f}")
                        texts.append(re.sub(r"\s+", "_", syl_text))
                        phonemes.append(ph)
                        pitches.append(str(pitch))
                        note_types.append(str(nt_val))

                        note_entry: Dict[str, Any] = {
                            "pitch": pitch,
                            "duration": dur,
                            "note_type": nt_val,
                        }
                        if syl.get("stress") is not None:
                            try:
                                note_entry["stress"] = int(syl["stress"])
                            except (TypeError, ValueError):
                                pass
                        if syl.get("vibrato") is not None:
                            try:
                                note_entry["vibrato"] = float(syl["vibrato"])
                            except (TypeError, ValueError):
                                pass
                        f0_notes.append(note_entry)
                        total_dur_sec += dur

                    # Short trailing <SP> (0.35s) for clean vocal release
                    durations.append(f"{TRAILING_SP_SEC:.4f}")
                    texts.append("<SP>")
                    phonemes.append("<SP>")
                    pitches.append("0")
                    note_types.append("1")
                    f0_notes.append({"pitch": 0, "duration": TRAILING_SP_SEC, "note_type": 1})
                    total_dur_sec += TRAILING_SP_SEC

                    total_ms = int(round(total_dur_sec * 1000.0))
                    target_meta: Dict[str, Any] = {
                        "index": "sing_0",
                        "language": "English",
                        "time": [0, total_ms],
                        "duration": " ".join(durations),
                        "text": " ".join(texts),
                        "phoneme": " ".join(phonemes),
                        "note_pitch": " ".join(pitches),
                        "note_type": " ".join(note_types),
                    }

                    if control_mode == "melody":
                        _, f0_str = generate_human_f0(
                            f0_notes,
                            sample_rate=int(self.config.audio.sample_rate),
                            hop_size=int(self.config.audio.hop_size),
                            voice=voice,
                        )
                        target_meta["f0"] = f0_str

                    try:
                        generated_24k = self._run_infer(
                            voice,
                            target_meta,
                            control=control_mode,
                            n_steps=resolved_n_steps,
                            cfg=resolved_cfg,
                        )
                    except RuntimeError as exc:
                        if self.device == "cuda" and (
                            "cuda" in str(exc).lower() or "out of memory" in str(exc).lower()
                        ):
                            self._fallback_to_cpu()
                            generated_24k = self._run_infer(
                                voice,
                                target_meta,
                                control=control_mode,
                                n_steps=resolved_n_steps,
                                cfg=resolved_cfg,
                            )
                        else:
                            raise

                    bar_sec = (240.0 / max(40.0, min(240.0, float(bpm)))) * max(1, min(8, int(bars)))
                    audio_48k, sr_out = process_vocal(
                        generated_24k,
                        target_duration_sec=bar_sec,
                        sr_in=int(self.config.audio.sample_rate),
                        sr_out=48000,
                        voice=voice,
                        add_reverb=add_reverb,
                        style=resolved_style,
                    )

                    buf = io.BytesIO()
                    sf.write(buf, audio_48k, sr_out, format="WAV", subtype="PCM_16")
                    wav_bytes = buf.getvalue()
                    duration_sec = float(audio_48k.size) / float(sr_out)
                    render_ms = (time.perf_counter() - t0) * 1000.0
                    return wav_bytes, render_ms, duration_sec, self.device
                finally:
                    with self._state_lock:
                        self._busy = False
                        self._render_started_monotonic = None
        finally:
            if not dequeued:
                with self._state_lock:
                    self._queued = max(0, self._queued - 1)

    def _run_infer(
        self,
        voice: str,
        target_meta: Dict[str, Any],
        control: str = "melody",
        n_steps: int = DEFAULT_N_STEPS,
        cfg: float = DEFAULT_CFG,
    ) -> np.ndarray:
        assert self.model is not None and self.data_processor is not None
        prompt_data = self._get_prompt_data(voice)
        target_data = self.data_processor.process(dict(target_meta), None)
        infer_data = {
            "prompt": prompt_data,
            "target": target_data,
        }
        with torch.no_grad():
            generated_audio = self.model.infer(
                infer_data,
                auto_shift=False,
                pitch_shift=0,
                n_steps=n_steps,
                cfg=cfg,
                control=control,
                use_fp16=False,
            )
        return generated_audio.squeeze().detach().cpu().numpy().astype(np.float32)


def create_handler(engine: SingerEngine):
    class SingerRequestHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:
            # Keep stdout/stderr concise
            sys.stderr.write("[singer] " + (format % args) + "\n")
            sys.stderr.flush()

        def _send_json(self, status: int, payload: Dict[str, Any]) -> None:
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:
            path = self.path.split("?", 1)[0]
            if path == "/health":
                self._send_json(200, engine.get_health_status())
                return
            self._send_json(404, {"ok": False, "error": "Not found"})

        def do_POST(self) -> None:
            path = self.path.split("?", 1)[0]
            if path != "/synthesize":
                self._send_json(404, {"ok": False, "error": "Not found"})
                return

            try:
                content_len = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                self._send_json(400, {"ok": False, "error": "Invalid Content-Length"})
                return

            if content_len <= 0 or content_len > 256 * 1024:
                self._send_json(400, {"ok": False, "error": "Invalid request body size"})
                return

            raw_body = self.rfile.read(content_len)
            try:
                body = json.loads(raw_body.decode("utf-8"))
            except Exception:
                self._send_json(400, {"ok": False, "error": "Invalid JSON body"})
                return

            if not isinstance(body, dict):
                self._send_json(400, {"ok": False, "error": "Expected JSON object"})
                return

            syllables = body.get("syllables")
            voice = str(body.get("voice") or "female").strip()
            bpm = body.get("bpm", 122)
            bars = body.get("bars", 1)
            add_reverb = bool(body.get("addReverb", True))
            style = str(body.get("style") or "pop").strip().lower() or "pop"
            control = str(body.get("control") or "melody").strip().lower() or "melody"

            raw_n_steps = body.get("nSteps")
            n_steps: Optional[int] = None
            if raw_n_steps is not None:
                if isinstance(raw_n_steps, bool) or not isinstance(raw_n_steps, int):
                    self._send_json(400, {"ok": False, "error": "nSteps must be an integer between 8 and 64"})
                    return
                if raw_n_steps < 8 or raw_n_steps > 64:
                    self._send_json(400, {"ok": False, "error": "nSteps must be an integer between 8 and 64"})
                    return
                n_steps = raw_n_steps

            raw_cfg = body.get("cfg")
            cfg_val: Optional[float] = None
            if raw_cfg is not None:
                if isinstance(raw_cfg, bool) or not isinstance(raw_cfg, (int, float)):
                    self._send_json(400, {"ok": False, "error": "cfg must be a number between 1.0 and 6.0"})
                    return
                cfg_float = float(raw_cfg)
                if cfg_float < 1.0 or cfg_float > 6.0:
                    self._send_json(400, {"ok": False, "error": "cfg must be a number between 1.0 and 6.0"})
                    return
                cfg_val = cfg_float

            if control not in VALID_CONTROLS:
                self._send_json(400, {"ok": False, "error": "control must be 'melody' or 'score'"})
                return

            if not isinstance(syllables, list) or len(syllables) == 0 or len(syllables) > 128:
                self._send_json(400, {"ok": False, "error": "syllables must be a list of 1..128 items"})
                return
            if not VOICE_NAME_RE.match(voice):
                self._send_json(400, {"ok": False, "error": "Invalid voice name"})
                return

            try:
                wav_bytes, render_ms, duration_sec, device = engine.synthesize(
                    syllables=syllables,
                    voice=voice,
                    bpm=float(bpm),
                    bars=int(bars),
                    add_reverb=add_reverb,
                    style=style,
                    control=control,
                    n_steps=n_steps,
                    cfg=cfg_val,
                )
            except FileNotFoundError as exc:
                self._send_json(404, {"ok": False, "error": str(exc)})
                return
            except ValueError as exc:
                self._send_json(400, {"ok": False, "error": str(exc)})
                return
            except Exception as exc:
                traceback.print_exc(file=sys.stderr)
                self._send_json(500, {"ok": False, "error": str(exc)})
                return

            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(wav_bytes)))
            self.send_header("X-Render-Ms", f"{render_ms:.1f}")
            self.send_header("X-Device", device)
            self.send_header("X-Duration-Sec", f"{duration_sec:.4f}")
            self.end_headers()
            self.wfile.write(wav_bytes)

    return SingerRequestHandler


def _resolve_watchdog_hard_limit_ms(device: str) -> float:
    raw = os.environ.get("DISCO_SINGER_WATCHDOG_HARD_LIMIT_SEC", "").strip()
    if raw:
        try:
            sec = float(raw)
            if sec > 0:
                return sec * 1000.0
        except ValueError:
            pass
    return 90_000.0 if device == "cuda" else 180_000.0


def _start_watchdog(engine: SingerEngine) -> threading.Thread:
    """
    Background watchdog that hard-exits the process via os._exit(99) if a single
    render stays stuck longer than the hard limit (e.g. GPU driver deadlock).
    """

    def _watch() -> None:
        while True:
            time.sleep(1.0)
            status = engine.get_health_status()
            if not status.get("busy"):
                continue
            rendering_for_ms = float(status.get("renderingForMs", 0))
            hard_limit_ms = _resolve_watchdog_hard_limit_ms(str(status.get("device", "cpu")))
            if rendering_for_ms > hard_limit_ms:
                print(
                    f"[singer] WATCHDOG: render stuck for {rendering_for_ms:.0f}ms "
                    f"(hard limit {hard_limit_ms:.0f}ms); calling os._exit(99).",
                    file=sys.stderr,
                    flush=True,
                )
                os._exit(99)

    thread = threading.Thread(target=_watch, name="singer-watchdog", daemon=True)
    thread.start()
    return thread


def main() -> None:
    parser = argparse.ArgumentParser(description="Persistent SoulX-Singer local HTTP server")
    parser.add_argument("--port", type=int, default=8799)
    parser.add_argument("--model", type=str, default=str(SINGER_ROOT / "models" / "model.pt"))
    parser.add_argument(
        "--config",
        type=str,
        default=str(SOULX_DIR / "soulxsinger" / "config" / "soulxsinger.yaml"),
    )
    parser.add_argument(
        "--phoneset",
        type=str,
        default=str(SOULX_DIR / "soulxsinger" / "utils" / "phoneme" / "phone_set.json"),
    )
    parser.add_argument("--voices", type=str, default=str(SINGER_ROOT / "voices"))
    args = parser.parse_args()

    engine = SingerEngine(
        model_path=Path(args.model),
        config_path=Path(args.config),
        phoneset_path=Path(args.phoneset),
        voices_dir=Path(args.voices),
    )

    _start_watchdog(engine)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), create_handler(engine))
    print(f"[singer] Listening on http://127.0.0.1:{args.port} (voices: {engine.list_voices()})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
