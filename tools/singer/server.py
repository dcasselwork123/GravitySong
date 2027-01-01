"""
Persistent local English singing-voice synthesis HTTP server powered by SoulX-Singer.
Binds strictly to 127.0.0.1 and keeps the SoulX-Singer checkpoint loaded in memory.
"""

from __future__ import annotations

import argparse
import io
import json
import math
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
from scipy.signal import resample_poly

# Ensure SoulX-Singer is importable
SINGER_ROOT = Path(__file__).resolve().parent
SOULX_DIR = SINGER_ROOT / "SoulX-Singer"
if str(SOULX_DIR) not in sys.path:
    sys.path.insert(0, str(SOULX_DIR))

from soulxsinger.models.soulxsinger import SoulXSinger  # noqa: E402
from soulxsinger.utils.data_processor import DataProcessor  # noqa: E402
from soulxsinger.utils.file_utils import load_config  # noqa: E402

try:
    from g2p_en import G2p  # noqa: E402
except Exception:
    G2p = None  # type: ignore[assignment]

VOICE_NAME_RE = re.compile(r"^[a-zA-Z0-9_-]{1,48}$")
ARPABET_TOKEN_RE = re.compile(r"^[A-Z]{1,2}[0-2]?$")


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
    for ext in (".mp3", ".wav"):
        candidate = voices_dir / f"{voice}{ext}"
        if candidate.is_file():
            return candidate
    return None


def _apply_light_reverb(audio: np.ndarray, sr: int) -> np.ndarray:
    """Subtle, clean studio plate/room reverb using multi-tap Schroeder-like reflections."""
    if audio.size == 0:
        return audio
    # Early reflections + short diffuse tail (subtle wet mix ~14%)
    taps_ms = [17.0, 29.0, 43.0, 61.0, 83.0, 113.0, 149.0, 193.0]
    gains = [0.22, 0.18, 0.14, 0.11, 0.085, 0.06, 0.04, 0.025]
    max_delay = int(math.ceil((max(taps_ms) / 1000.0) * sr))
    wet = np.zeros(audio.size + max_delay, dtype=np.float32)
    padded_dry = np.zeros_like(wet)
    padded_dry[: audio.size] = audio

    for delay_ms, g in zip(taps_ms, gains):
        d = int(round((delay_ms / 1000.0) * sr))
        if d < wet.size:
            wet[d : d + audio.size] += audio * g

    # Gentle high-frequency damping on the reverb tail (simple 1-pole lowpass)
    alpha = 0.35
    damped = np.empty_like(wet)
    acc = 0.0
    for i in range(wet.size):
        acc = acc + alpha * (float(wet[i]) - acc)
        damped[i] = acc

    mixed = padded_dry + 0.18 * damped
    return mixed[: audio.size].astype(np.float32)


def _post_process_audio(
    audio_24k: np.ndarray,
    target_duration_sec: float,
    add_reverb: bool,
) -> Tuple[np.ndarray, int]:
    """
    Post-process 24 kHz mono float32 output from SoulX-Singer into 48 kHz mono float32:
    1. Trim leading silence below -35 dBFS so the first sung syllable lands tightly at t=0.
    2. Resample 24 kHz -> 48 kHz via scipy.signal.resample_poly.
    3. Optional subtle reverb + 3 ms fade-in / 40 ms fade-out.
    4. Pad with silence to exact target bar length if shorter (never cut off sung audio).
    5. Peak-normalize to -1.5 dBFS (guaranteed < -1 dBFS, no clipping).
    """
    y = np.asarray(audio_24k, dtype=np.float32).reshape(-1)
    if y.size == 0:
        sr_out = 48000
        n = max(1, int(round(max(0.1, target_duration_sec) * sr_out)))
        return np.zeros(n, dtype=np.float32), sr_out

    # Remove DC offset
    y = y - float(np.mean(y))

    # 1. Trim leading silence below -35 dB relative to peak (or absolute -35 dBFS)
    peak_raw = float(np.max(np.abs(y)))
    if peak_raw > 1e-6:
        thresh = max(peak_raw * (10.0 ** (-35.0 / 20.0)), 10.0 ** (-35.0 / 20.0) * 0.25)
        above = np.flatnonzero(np.abs(y) >= thresh)
        if above.size > 0:
            # Keep a tiny 2 ms pre-roll so consonants aren't clipped
            pre_roll = int(round(0.002 * 24000))
            start_idx = max(0, int(above[0]) - pre_roll)
            y = y[start_idx:]

    # 2. Resample 24 kHz -> 48 kHz (exact 2x polyphase upsampling)
    sr_out = 48000
    y = resample_poly(y, up=2, down=1).astype(np.float32)

    # 3. Subtle reverb
    if add_reverb:
        y = _apply_light_reverb(y, sr_out)

    # Smooth fade-in (3 ms) and fade-out (40 ms)
    fade_in_samples = min(int(round(0.003 * sr_out)), y.size)
    if fade_in_samples > 1:
        y[:fade_in_samples] *= np.linspace(0.0, 1.0, fade_in_samples, dtype=np.float32)

    fade_out_samples = min(int(round(0.040 * sr_out)), y.size)
    if fade_out_samples > 1:
        y[-fade_out_samples:] *= np.linspace(1.0, 0.0, fade_out_samples, dtype=np.float32)

    # 4. Pad to exact target bar duration if shorter; never cut off active sung audio
    if target_duration_sec > 0:
        target_samples = int(round(target_duration_sec * sr_out))
        if y.size < target_samples:
            padded = np.zeros(target_samples, dtype=np.float32)
            padded[: y.size] = y
            y = padded
        elif y.size > target_samples:
            # Trim only trailing near-silence (-50 dB) down to target_samples
            peak_now = float(np.max(np.abs(y)))
            if peak_now > 1e-6:
                tail_thresh = peak_now * (10.0 ** (-50.0 / 20.0))
                active = np.flatnonzero(np.abs(y) >= tail_thresh)
                last_active = int(active[-1]) + int(round(0.040 * sr_out)) if active.size > 0 else target_samples
                keep_len = max(target_samples, min(y.size, last_active))
                y = y[:keep_len]
                # Re-apply gentle fade-out at new end if trimmed
                fo = min(int(round(0.040 * sr_out)), y.size)
                if fo > 1:
                    y[-fo:] *= np.linspace(1.0, 0.0, fo, dtype=np.float32)

    # 5. Normalize peak to -1.5 dBFS
    peak = float(np.max(np.abs(y)))
    if peak > 1e-6:
        target_peak = 10.0 ** (-1.5 / 20.0)  # ~0.8414
        y = (y * (target_peak / peak)).astype(np.float32)
        y = np.clip(y, -0.89, 0.89)

    return y, sr_out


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
        self.g2p = G2p() if G2p is not None else None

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
        """Ensure every hyphen-separated ARPAbet token exists in phone2idx."""
        assert self.data_processor is not None
        phone2idx = self.data_processor.phone2idx
        raw = phoneme_str.strip()
        if raw == "<SP>":
            return "<SP>"
        if raw.startswith("en_"):
            raw = raw[3:]
        parts = [p.strip().upper() for p in raw.split("-") if p.strip()]
        valid: List[str] = []
        for p in parts:
            key = f"en_{p}"
            if key in phone2idx:
                valid.append(p)
            elif len(p) >= 2 and p[-1] in "012" and f"en_{p[:-1]}" in phone2idx:
                valid.append(p[:-1])
        if not valid:
            return "en_AH1"
        return "en_" + "-".join(valid)

    def text_to_phoneme(self, text: str) -> str:
        cleaned = re.sub(r"[^a-zA-Z' ]+", " ", text or "").strip()
        if not cleaned:
            return "en_AH1"

        tokens: List[str] = []
        if self.g2p is not None:
            try:
                raw_phs = self.g2p(cleaned)
                for ph in raw_phs:
                    tok = str(ph).strip().upper()
                    if ARPABET_TOKEN_RE.match(tok):
                        tokens.append(tok)
            except Exception as exc:
                print(f"[singer] g2p_en fallback for '{cleaned}': {exc}", file=sys.stderr, flush=True)

        if not tokens:
            # Ultra-safe vowel fallback so synthesis never crashes
            return "en_AH1"
        return self._validate_en_phoneme("en_" + "-".join(tokens))

    def synthesize(
        self,
        syllables: List[Dict[str, Any]],
        voice: str,
        bpm: float,
        bars: int,
        add_reverb: bool = True,
    ) -> Tuple[bytes, float, float, str]:
        if not syllables:
            raise ValueError("syllables must be a non-empty list")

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

                    durations: List[str] = []
                    texts: List[str] = []
                    phonemes: List[str] = []
                    pitches: List[str] = []
                    note_types: List[str] = []

                    total_syl_dur = 0.0
                    for syl in syllables:
                        syl_text = str(syl.get("text", "")).strip() or "la"
                        pitch = int(round(float(syl.get("pitch", 69))))
                        pitch = max(36, min(88, pitch))
                        dur = float(syl.get("durationSec", 0.35))
                        dur = max(0.08, min(4.0, dur))
                        raw_ph = syl.get("phoneme")
                        if isinstance(raw_ph, str) and raw_ph.strip():
                            ph = self._validate_en_phoneme(raw_ph)
                        else:
                            ph = self.text_to_phoneme(syl_text)

                        durations.append(f"{dur:.4f}")
                        texts.append(re.sub(r"\s+", "_", syl_text))
                        phonemes.append(ph)
                        pitches.append(str(pitch))
                        note_types.append("2")
                        total_syl_dur += dur

                    # No leading <SP>, short trailing <SP> (0.35s) for clean release
                    trailing_sp = 0.35
                    durations.append(f"{trailing_sp:.4f}")
                    texts.append("<SP>")
                    phonemes.append("<SP>")
                    pitches.append("0")
                    note_types.append("1")

                    total_ms = int(round((total_syl_dur + trailing_sp) * 1000.0))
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

                    try:
                        generated_24k = self._run_infer(voice, target_meta)
                    except RuntimeError as exc:
                        if self.device == "cuda" and (
                            "cuda" in str(exc).lower() or "out of memory" in str(exc).lower()
                        ):
                            self._fallback_to_cpu()
                            generated_24k = self._run_infer(voice, target_meta)
                        else:
                            raise

                    bar_sec = (240.0 / max(40.0, min(240.0, float(bpm)))) * max(1, min(8, int(bars)))
                    audio_48k, sr_out = _post_process_audio(
                        generated_24k,
                        target_duration_sec=bar_sec,
                        add_reverb=add_reverb,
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

    def _run_infer(self, voice: str, target_meta: Dict[str, Any]) -> np.ndarray:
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
                n_steps=self.config.infer.n_steps,
                cfg=self.config.infer.cfg,
                control="score",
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

            if not isinstance(syllables, list) or len(syllables) == 0 or len(syllables) > 64:
                self._send_json(400, {"ok": False, "error": "syllables must be a list of 1..64 items"})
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
