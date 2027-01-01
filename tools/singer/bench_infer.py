#!/usr/bin/env python3
"""
SoulX-Singer inspection and standalone inference benchmark utility.

Modes:
  --inspect  Read-only inspection of SoulX-Singer config, phoneset, infer()
             signature, DataProcessor contract (CPU-only), voices, and GPU
             capabilities. Loads ZERO GPU weights and is safe while the live
             singer server is running.
  --bench    Standalone benchmark sweeping n_steps, cfg, control, and fp32/fp16
             precision. Run ONLY when the live singer server is stopped (checks
             free VRAM before loading model.pt).
"""

from __future__ import annotations

import argparse
import inspect
import json
import math
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


def _resolve_singer_root(explicit_root: Optional[str]) -> Path:
    """Locate tools/singer containing SoulX-Singer/, supporting git worktrees."""
    if explicit_root:
        return Path(explicit_root).resolve()

    local_root = Path(__file__).resolve().parent
    if (local_root / "SoulX-Singer").is_dir():
        return local_root

    # Fallback for linked git worktrees: resolve main checkout via git common-dir
    try:
        out = subprocess.check_output(
            ["git", "rev-parse", "--git-common-dir"],
            cwd=str(local_root),
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
        if out:
            common_dir = Path(out)
            if not common_dir.is_absolute():
                common_dir = (local_root / common_dir).resolve()
            main_repo = common_dir.parent
            candidate = main_repo / "tools" / "singer"
            if (candidate / "SoulX-Singer").is_dir():
                return candidate
    except Exception:
        pass

    return local_root


def _analyze_phoneset(phoneset_path: Path) -> Dict[str, Any]:
    with phoneset_path.open("r", encoding="utf-8") as f:
        phoneset: List[str] = json.load(f)

    phone2idx = {p: i for i, p in enumerate(phoneset)}
    special = [p for p in phoneset if p.startswith("<") and p.endswith(">")]
    en_count = sum(1 for p in phoneset if p.startswith("en_"))
    yue_count = sum(1 for p in phoneset if p.startswith("yue_"))
    zh_count = sum(1 for p in phoneset if p.startswith("zh_"))

    required_special = ["<PAD>", "<SP>", "<AP>", "<BOW>", "<EOW>", "<SEP>"]
    missing_special = [tok for tok in required_special if tok not in phone2idx]
    if missing_special:
        raise AssertionError(f"Missing required special tokens in phoneset: {missing_special}")

    return {
        "path": str(phoneset_path),
        "total_tokens": len(phoneset),
        "special_count": len(special),
        "special_indices": {tok: phone2idx[tok] for tok in required_special},
        "en_tokens": en_count,
        "yue_tokens": yue_count,
        "zh_tokens": zh_count,
    }


def _inspect_voices(voices_dir: Path) -> List[Dict[str, Any]]:
    results: List[Dict[str, Any]] = []
    if not voices_dir.is_dir():
        return results

    for json_path in sorted(voices_dir.glob("*.json")):
        stem = json_path.stem
        audio_path = None
        for ext in (".mp3", ".wav"):
            cand = voices_dir / f"{stem}{ext}"
            if cand.is_file():
                audio_path = cand
                break
        if audio_path is None:
            continue

        with json_path.open("r", encoding="utf-8") as f:
            meta_list = json.load(f)
        if not isinstance(meta_list, list) or not meta_list:
            continue
        seg = meta_list[0]
        durs = [float(x) for x in seg.get("duration", "").split()]
        phs = seg.get("phoneme", "").split()
        pitches = [int(x) for x in seg.get("note_pitch", "").split()]
        types = [int(x) for x in seg.get("note_type", "").split()]
        f0_vals = [float(x) for x in seg.get("f0", "").split()]
        voiced_pitches = sorted(p for p in pitches if p > 0)
        median_pitch = voiced_pitches[len(voiced_pitches) // 2] if voiced_pitches else 0

        results.append(
            {
                "voice": stem,
                "audio_file": audio_path.name,
                "language": seg.get("language", "unknown"),
                "duration_sec": round(sum(durs), 3),
                "note_count": len(phs),
                "f0_frames": len(f0_vals),
                "expected_mel_frames": int(sum(durs) * 24000 / 480),
                "has_leading_sp": bool(phs and phs[0] == "<SP>"),
                "has_trailing_sp": bool(phs and phs[-1] == "<SP>"),
                "pitch_min": min(voiced_pitches) if voiced_pitches else 0,
                "pitch_max": max(voiced_pitches) if voiced_pitches else 0,
                "pitch_median": median_pitch,
                "note_types_used": sorted(set(types)),
            }
        )
    return results


def _verify_data_processor_cpu(
    soulx_dir: Path,
    config: Any,
    phoneset_path: Path,
) -> Dict[str, Any]:
    """Run CPU-only contract verification on DataProcessor and f0_to_coarse."""
    from soulxsinger.models.soulxsinger import SoulXSinger
    from soulxsinger.utils.data_processor import DataProcessor

    sr = int(config.audio.sample_rate)
    hop = int(config.audio.hop_size)
    dp = DataProcessor(
        hop_size=hop,
        sample_rate=sr,
        phoneset_path=str(phoneset_path),
        device="cpu",
    )

    # Test 1: <AP> normalization, consecutive <SP> merge, slur note_type=3, exact frame count
    sample_meta = {
        "duration": "0.10 0.10 0.40 0.30 0.30",
        "phoneme": "<AP> <SP> en_B-EH1-S-T en_B-EH1-S-T <SP>",
        "note_pitch": "0 0 64 67 0",
        "note_type": "2 1 2 3 1",
    }
    expected_frames = int(sum(float(x) for x in sample_meta["duration"].split()) * sr / hop)
    item = dp.process(dict(sample_meta), wav_path=None)

    actual_frames = int(item["mel2note"].shape[1])
    assert actual_frames == expected_frames, f"Expected {expected_frames} frames, got {actual_frames}"
    assert item["f0"] is None, "Expected item['f0'] to be None when meta has no f0"

    # Verify <AP> + <SP> merged into single <SP> with note_type=1
    # Sequence: <PAD> | <BOW> <SP> <EOW> | <BOW> en_B en_EH1 en_S en_T <SEP> <EOW> | <BOW> ... <EOW> | <BOW> <SP> <EOW>
    expected_token_len = 1 + 3 + 7 + 7 + 3
    actual_token_len = int(item["phoneme"].shape[1])
    assert actual_token_len == expected_token_len, (
        f"Expected {expected_token_len} expanded tokens, got {actual_token_len}"
    )

    # Test 2: Verify short English note phoneme-drop pitfall
    # en_B-EH1-S-T has k=4 phones -> j=5 inner tokens -> needs >= 7 frames (0.14s)
    short_meta = {
        "duration": "0.08 0.30",
        "phoneme": "en_B-EH1-S-T <SP>",
        "note_pitch": "64 0",
        "note_type": "2 1",
    }
    short_item = dp.process(dict(short_meta), wav_path=None)
    # In a 4-frame (0.08s) note with j=5, frames 1..2 remain 0 (<PAD>) because k+j < next_start is False
    short_m2n = short_item["mel2note"][0, :4].tolist()
    short_note_dropped_phonemes = (0 in short_m2n[1:3])

    # Test 3: f0_to_coarse quantization (C1=32.7031956625 -> bin 1, A4=440Hz -> bin 226, 0Hz -> bin 0)
    import torch

    test_f0 = torch.tensor([[0.0, 32.7031956625, 440.0]])
    coarse = SoulXSinger.f0_to_coarse(test_f0).tolist()[0]
    assert coarse[0] == 0 and coarse[1] == 1, f"Unexpected coarse bins: {coarse}"
    # Shift by +1 semitone = +5 bins
    coarse_shifted = SoulXSinger.f0_to_coarse(test_f0, f0_shift=5).tolist()[0]
    assert coarse_shifted[0] == 0 and coarse_shifted[2] == coarse[2] + 5, (
        f"Unexpected shifted coarse bins: {coarse_shifted}"
    )

    return {
        "frame_rate_hz": sr / hop,
        "ms_per_frame": 1000.0 * hop / sr,
        "test_expected_frames": expected_frames,
        "test_actual_frames": actual_frames,
        "test_expanded_tokens": actual_token_len,
        "ap_merged_to_sp": True,
        "short_en_note_drops_phonemes_at_80ms": short_note_dropped_phonemes,
        "f0_coarse_samples": {"0Hz": coarse[0], "C1": coarse[1], "A4_440Hz": coarse[2], "A4_plus_1st": coarse_shifted[2]},
    }


def run_inspect(singer_root: Path, as_json: bool) -> int:
    soulx_dir = singer_root / "SoulX-Singer"
    config_path = soulx_dir / "soulxsinger" / "config" / "soulxsinger.yaml"
    phoneset_path = soulx_dir / "soulxsinger" / "utils" / "phoneme" / "phone_set.json"
    model_path = singer_root / "models" / "model.pt"
    voices_dir = singer_root / "voices"

    for req_path in (soulx_dir, config_path, phoneset_path):
        if not req_path.exists():
            print(f"[inspect] ERROR: required path not found: {req_path}", file=sys.stderr)
            return 2

    if str(soulx_dir) not in sys.path:
        sys.path.insert(0, str(soulx_dir))

    import torch
    from soulxsinger.models.soulxsinger import SoulXSinger
    from soulxsinger.utils.file_utils import load_config

    config = load_config(str(config_path))
    phoneset_info = _analyze_phoneset(phoneset_path)
    dp_check = _verify_data_processor_cpu(soulx_dir, config, phoneset_path)
    voices_info = _inspect_voices(voices_dir)

    infer_sig = inspect.signature(SoulXSinger.infer)
    infer_params = {
        name: (None if p.default is inspect.Parameter.empty else p.default)
        for name, p in infer_sig.parameters.items()
        if name != "self"
    }

    gpu_info: Dict[str, Any] = {
        "torch_version": torch.__version__,
        "cuda_version": torch.version.cuda,
        "cuda_available": torch.cuda.is_available(),
    }
    if torch.cuda.is_available():
        props = torch.cuda.get_device_properties(0)
        cap = torch.cuda.get_device_capability(0)
        gpu_info.update(
            {
                "device_name": props.name,
                "compute_capability": f"{cap[0]}.{cap[1]}",
                "total_vram_gb": round(props.total_memory / (1024**3), 2),
                "has_tensor_cores": cap >= (7, 0),
                "pascal_fp16_warning": cap < (7, 0),
            }
        )

    report = {
        "ok": True,
        "mode": "inspect",
        "singer_root": str(singer_root),
        "checkpoint": {
            "path": str(model_path),
            "exists": model_path.is_file(),
            "size_gb": round(model_path.stat().st_size / (1024**3), 2) if model_path.is_file() else 0.0,
        },
        "config": {
            "infer": dict(config.infer),
            "audio": dict(config.audio),
            "encoder": dict(config.model.encoder),
            "flow_matching": dict(config.model.flow_matching),
        },
        "infer_signature_defaults": infer_params,
        "phoneset": phoneset_info,
        "data_processor_contract_cpu": dp_check,
        "voices": voices_info,
        "gpu": gpu_info,
    }

    if as_json:
        print(json.dumps(report, indent=2))
    else:
        print("=== SoulX-Singer Inspect Report (CPU-only, zero GPU weights loaded) ===")
        print(f"Singer root : {report['singer_root']}")
        print(f"Checkpoint  : {report['checkpoint']['path']} (exists={report['checkpoint']['exists']}, {report['checkpoint']['size_gb']} GB)")
        print(f"Audio grid  : {config.audio.sample_rate} Hz, hop={config.audio.hop_size} ({dp_check['frame_rate_hz']:.1f} Hz / {dp_check['ms_per_frame']:.1f} ms/frame), {config.audio.num_mels} mels")
        print(f"YAML infer  : n_steps={config.infer.n_steps}, cfg={config.infer.cfg}")
        print(f"infer() sig : {infer_params}")
        print(
            f"Phoneset    : {phoneset_info['total_tokens']} tokens "
            f"(special={phoneset_info['special_count']}, en={phoneset_info['en_tokens']}, "
            f"yue={phoneset_info['yue_tokens']}, zh={phoneset_info['zh_tokens']})"
        )
        print(
            f"Contract    : frames={dp_check['test_actual_frames']}/{dp_check['test_expected_frames']} OK, "
            f"tokens={dp_check['test_expanded_tokens']} OK, "
            f"<AP>-><SP>=OK, "
            f"80ms_4phone_drops_phonemes={dp_check['short_en_note_drops_phonemes_at_80ms']}, "
            f"f0_coarse={dp_check['f0_coarse_samples']}"
        )
        print("Voices      :")
        for v in voices_info:
            print(
                f"  - {v['voice']} ({v['audio_file']}): lang={v['language']}, "
                f"dur={v['duration_sec']}s, pitch={v['pitch_min']}..{v['pitch_max']} (med {v['pitch_median']}), "
                f"lead_sp={v['has_leading_sp']}, trail_sp={v['has_trailing_sp']}, types={v['note_types_used']}"
            )
        print(
            f"GPU         : {gpu_info.get('device_name', 'CPU')} "
            f"(cc={gpu_info.get('compute_capability', 'n/a')}, "
            f"vram={gpu_info.get('total_vram_gb', 0)} GB, "
            f"tensor_cores={gpu_info.get('has_tensor_cores', False)}, "
            f"torch={gpu_info['torch_version']})"
        )
        if gpu_info.get("pascal_fp16_warning"):
            print("Advisory    : Pascal (sm_61) has no Tensor Cores; fp16 halves VRAM (~2 GB saved) but must be benchmarked for speed.")
        print("Status      : PASS")

    return 0


def _build_bench_target_meta(bpm: float, bars: int, leading_sp: float) -> Tuple[Dict[str, Any], float]:
    """Create a realistic English 1-4 bar test phrase for standalone benchmarking."""
    beat_sec = 60.0 / bpm
    # 8-syllable hook per 2 bars (quarter-note / eighth-note rhythm)
    phrase = [
        ("shine", "en_SH-AY1-N", 64, 0.5 * beat_sec, 2),
        ("bright", "en_B-R-AY1-T", 67, 0.5 * beat_sec, 2),
        ("to", "en_T-UW1", 69, 0.5 * beat_sec, 2),
        ("night", "en_N-AY1-T", 67, 1.0 * beat_sec, 2),
        ("night", "en_N-AY1-T", 64, 0.5 * beat_sec, 3),  # slur continuation
        ("feel", "en_F-IY1-L", 62, 0.5 * beat_sec, 2),
        ("the", "en_DH-AH0", 64, 0.5 * beat_sec, 2),
        ("light", "en_L-AY1-T", 67, 1.5 * beat_sec, 2),
    ]
    repeats = max(1, (bars + 1) // 2)
    durs: List[str] = []
    texts: List[str] = []
    phs: List[str] = []
    pitches: List[str] = []
    types: List[str] = []

    total_sec = 0.0
    if leading_sp > 0:
        durs.append(f"{leading_sp:.4f}")
        texts.append("<SP>")
        phs.append("<SP>")
        pitches.append("0")
        types.append("1")
        total_sec += leading_sp

    for _ in range(repeats):
        for txt, ph, midi_p, dur_s, ntype in phrase:
            durs.append(f"{dur_s:.4f}")
            texts.append(txt)
            phs.append(ph)
            pitches.append(str(midi_p))
            types.append(str(ntype))
            total_sec += dur_s

    trailing_sp = 0.35
    durs.append(f"{trailing_sp:.4f}")
    texts.append("<SP>")
    phs.append("<SP>")
    pitches.append("0")
    types.append("1")
    total_sec += trailing_sp

    meta = {
        "index": "bench_0",
        "language": "English",
        "time": [0, int(round(total_sec * 1000.0))],
        "duration": " ".join(durs),
        "text": " ".join(texts),
        "phoneme": " ".join(phs),
        "note_pitch": " ".join(pitches),
        "note_type": " ".join(types),
    }
    return meta, total_sec


def run_bench(args: argparse.Namespace, singer_root: Path) -> int:
    soulx_dir = singer_root / "SoulX-Singer"
    config_path = soulx_dir / "soulxsinger" / "config" / "soulxsinger.yaml"
    phoneset_path = soulx_dir / "soulxsinger" / "utils" / "phoneme" / "phone_set.json"
    model_path = Path(args.model) if args.model else (singer_root / "models" / "model.pt")
    voices_dir = singer_root / "voices"

    if str(soulx_dir) not in sys.path:
        sys.path.insert(0, str(soulx_dir))

    import numpy as np
    import soundfile as sf
    import torch
    from cli.inference import build_model
    from soulxsinger.utils.data_processor import DataProcessor
    from soulxsinger.utils.file_utils import load_config

    device = args.device
    if device.startswith("cuda") and not torch.cuda.is_available():
        print("[bench] CUDA requested but unavailable; falling back to CPU.", file=sys.stderr)
        device = "cpu"

    # Guard against colliding with a running live singer server on an 8 GB GPU
    if device.startswith("cuda") and not args.force:
        free_bytes, total_bytes = torch.cuda.mem_get_info()
        free_gb = free_bytes / (1024**3)
        total_gb = total_bytes / (1024**3)
        if free_gb < 5.0:
            print(
                f"[bench] ABORT: only {free_gb:.2f} / {total_gb:.2f} GB CUDA VRAM free "
                f"(live singer server may be running). Stop it first or pass --force.",
                file=sys.stderr,
            )
            return 3

    config = load_config(str(config_path))
    voice_json = voices_dir / f"{args.voice}.json"
    voice_audio = next((voices_dir / f"{args.voice}{ext}" for ext in (".mp3", ".wav") if (voices_dir / f"{args.voice}{ext}").is_file()), None)
    if not voice_json.is_file() or voice_audio is None:
        print(f"[bench] ERROR: voice '{args.voice}' not found in {voices_dir}", file=sys.stderr)
        return 2

    with voice_json.open("r", encoding="utf-8") as f:
        prompt_meta_raw = json.load(f)[0]

    target_meta_raw, target_sec = _build_bench_target_meta(args.bpm, args.bars, args.leading_sp)
    steps_list = [int(x.strip()) for x in args.steps.split(",") if x.strip()]
    cfgs_list = [float(x.strip()) for x in args.cfgs.split(",") if x.strip()]
    dtypes_list = [x.strip().lower() for x in args.dtypes.split(",") if x.strip()]
    out_dir = Path(args.out_dir) if args.out_dir else None
    if out_dir:
        out_dir.mkdir(parents=True, exist_ok=True)

    rows: List[Dict[str, Any]] = []
    for dtype_name in dtypes_list:
        use_fp16 = (dtype_name == "fp16") and device.startswith("cuda")
        if device.startswith("cuda"):
            torch.cuda.empty_cache()
            torch.cuda.reset_peak_memory_stats()

        t_load0 = time.perf_counter()
        model = build_model(
            model_path=str(model_path),
            config=config,
            device=device,
            use_fp16=use_fp16,
        )
        load_ms = (time.perf_counter() - t_load0) * 1000.0
        dp = DataProcessor(
            hop_size=config.audio.hop_size,
            sample_rate=config.audio.sample_rate,
            phoneset_path=str(phoneset_path),
            device=device,
        )
        prompt_data = dp.process(dict(prompt_meta_raw), str(voice_audio))
        target_data = dp.process(dict(target_meta_raw), None)
        infer_data = {"prompt": prompt_data, "target": target_data}

        # Warmup pass
        torch.manual_seed(args.seed)
        with torch.no_grad():
            _ = model.infer(infer_data, auto_shift=False, pitch_shift=0, n_steps=4, cfg=2.0, control=args.control, use_fp16=use_fp16)
        if device.startswith("cuda"):
            torch.cuda.synchronize()

        for n_steps in steps_list:
            for cfg in cfgs_list:
                if device.startswith("cuda"):
                    torch.cuda.reset_peak_memory_stats()
                    torch.cuda.synchronize()
                torch.manual_seed(args.seed)
                t0 = time.perf_counter()
                with torch.no_grad():
                    wav_t = model.infer(
                        infer_data,
                        auto_shift=False,
                        pitch_shift=0,
                        n_steps=n_steps,
                        cfg=cfg,
                        control=args.control,
                        use_fp16=use_fp16,
                    )
                if device.startswith("cuda"):
                    torch.cuda.synchronize()
                elapsed_ms = (time.perf_counter() - t0) * 1000.0

                wav_np = wav_t.squeeze().detach().float().cpu().numpy()
                has_nan = bool(not np.all(np.isfinite(wav_np)))
                peak = float(np.max(np.abs(wav_np))) if wav_np.size and not has_nan else 0.0
                rms = float(np.sqrt(np.mean(wav_np**2))) if wav_np.size and not has_nan else 0.0
                audio_sec = float(wav_np.size) / float(config.audio.sample_rate)
                rtf = (elapsed_ms / 1000.0) / max(1e-6, audio_sec)
                peak_vram_gb = (
                    round(torch.cuda.max_memory_allocated() / (1024**3), 2)
                    if device.startswith("cuda")
                    else 0.0
                )

                if out_dir and not has_nan:
                    fname = f"bench_{dtype_name}_{args.control}_s{n_steps}_cfg{cfg:.1f}.wav"
                    sf.write(str(out_dir / fname), wav_np, int(config.audio.sample_rate))

                row = {
                    "dtype": dtype_name,
                    "control": args.control,
                    "n_steps": n_steps,
                    "cfg": cfg,
                    "load_ms": round(load_ms, 1),
                    "render_ms": round(elapsed_ms, 1),
                    "audio_sec": round(audio_sec, 2),
                    "rtf": round(rtf, 3),
                    "peak_vram_gb": peak_vram_gb,
                    "rms_dbfs": round(20.0 * math.log10(max(rms, 1e-9)), 1),
                    "peak_dbfs": round(20.0 * math.log10(max(peak, 1e-9)), 1),
                    "finite": not has_nan,
                }
                rows.append(row)
                print(
                    f"[bench] {dtype_name:4s} steps={n_steps:2d} cfg={cfg:3.1f} | "
                    f"render={row['render_ms']:7.1f} ms (RTF={row['rtf']:.3f}) | "
                    f"peak_vram={row['peak_vram_gb']:.2f} GB | rms={row['rms_dbfs']} dBFS | finite={row['finite']}"
                )

        del model
        if device.startswith("cuda"):
            torch.cuda.empty_cache()

    if args.json:
        print(json.dumps({"ok": True, "mode": "bench", "target_sec": round(target_sec, 2), "results": rows}, indent=2))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="SoulX-Singer inspector & standalone benchmark")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--inspect", action="store_true", help="Inspect config, phoneset, contract (CPU-only, no GPU weights)")
    mode.add_argument("--bench", action="store_true", help="Run standalone inference benchmark (stop live singer first)")

    parser.add_argument("--singer-root", type=str, default=None, help="Path to tools/singer directory")
    parser.add_argument("--json", action="store_true", help="Emit JSON output")

    # --bench options
    parser.add_argument("--model", type=str, default=None, help="Override path to model.pt (or model-mf.pt)")
    parser.add_argument("--device", type=str, default="cuda", help="Device for --bench (default: cuda)")
    parser.add_argument("--voice", type=str, default="female", help="Voice name in voices/ (default: female)")
    parser.add_argument("--control", type=str, default="score", choices=["score", "melody"], help="Control mode")
    parser.add_argument("--steps", type=str, default="16,24,32", help="Comma-separated n_steps values")
    parser.add_argument("--cfgs", type=str, default="2.0,2.5,3.0", help="Comma-separated cfg values")
    parser.add_argument("--dtypes", type=str, default="fp32,fp16", help="Comma-separated dtypes: fp32,fp16")
    parser.add_argument("--bpm", type=float, default=122.0, help="Benchmark phrase BPM")
    parser.add_argument("--bars", type=int, default=2, help="Benchmark phrase length in bars")
    parser.add_argument("--leading-sp", type=float, default=0.15, help="Leading <SP> duration in seconds")
    parser.add_argument("--seed", type=int, default=12306, help="Random seed")
    parser.add_argument("--out-dir", type=str, default=None, help="Optional directory to save benchmark WAVs")
    parser.add_argument("--force", action="store_true", help="Bypass free VRAM guard in --bench mode")

    args = parser.parse_args()
    singer_root = _resolve_singer_root(args.singer_root)

    if args.inspect:
        return run_inspect(singer_root, as_json=args.json)
    return run_bench(args, singer_root)


if __name__ == "__main__":
    raise SystemExit(main())
