# SoulX-Singer Inference Tuning & Local SVS/SVC Assessment

Target hardware: **NVIDIA GeForce GTX 1070 Ti** (8 GB VRAM, Pascal `sm_61`, CUDA 11.8, PyTorch `2.2.0+cu118`, `transformers 4.41.2`).
Source tree inspected: `tools/singer/SoulX-Singer/` and `tools/singer/server.py` (read-only).

---

## 1. Exact SoulX-Singer `DataProcessor` & `infer()` Contract

### 1.1 Audio, Mel, and Sequence Grid (`soulxsinger/config/soulxsinger.yaml`)

| Parameter | Value | Notes |
| --- | --- | --- |
| `sample_rate` | `24000` Hz | Native model & Vocos vocoder rate (`server.py` upsamples 2× to 48 kHz) |
| `hop_size` | `480` samples | **50.0 Hz frame rate** (exact `20.0 ms` per mel / F0 frame) |
| `n_fft` / `win_size` | `1920` / `1920` | Reflect-padded by `(1920 - 480) / 2 = 720` samples per side (`center=False`) |
| `num_mels` | `128` | `fmin=0`, `fmax=12000`, normalized via `(log_mel - (-4.92)) / sqrt(8.14)` |
| `max_position_embeddings` | `4096` frames | Hard RoPE/position limit in `DiffLlama` = **81.92 s combined (prompt + target)** |
| `vocab_size` | `3000` | `phone_set.json` defines `2820` tokens: `20` special, `70` `en_*`, `1529` `yue_*`, `1201` `zh_*` |
| `f0_bin` | `361` | Bin `0` = unvoiced (`f0 <= 0`); bins `1..360` = C1 (`32.7031956625 Hz`) to B6 in 20-cent steps (**5 bins/semitone**) |
| Flow Matching Decoder | 22-layer `DiffLlama` | Non-causal attention (`hidden_size=1024`, `num_heads=16`, `intermediate_size=4096`, adaptive RMSNorm) |
| Vocoder | `VocosBackbone` + `ISTFTHead` | 30 ConvNeXt layers (`dim=1024`, `intermediate_dim=4096`); complex ISTFT explicitly upcast to FP32 |
| Checkpoint size | `2.82 GB` (`model.pt`) | ~4.6 GB VRAM in FP32 on CUDA (weights + CUDA context + activations) |

### 1.2 Exact `note_type` Codes

`SoulXSinger.note_type_encoder` is `nn.Embedding(256, 512)`, but only **three codes** are produced by the official preprocessing pipeline (`preprocess/tools/note_transcription/model.py:_build_ep_types`, `preprocess/tools/midi_parser.py`, and all official `example/audio/*.json` fixtures):

| `note_type` | Meaning | Expected `note_pitch` | Expected `phoneme` / `text` |
| --- | --- | --- | --- |
| **`1`** | **Rest / Silence / Pause** (and sequence-leading `<PAD>` at index 0) | `0` | `<SP>` (or `<PAD>` internally) |
| **`2`** | **Syllable / word onset** (new lyric attack) | MIDI `1..127` | Language-prefixed phoneme (e.g., `en_HH-UW1`) |
| **`3`** | **Slur / melisma continuation** (pitch change on the same syllable) | MIDI `1..127` | Repeats the previous note's phoneme (in MIDI export, lyric is `"-"`) |

- **Enforcement in `DataProcessor.merge_phoneme()`**: Any entry whose phoneme is `<SP>` (or `<AP>`, which is replaced with `<SP>`) is **forcibly coerced to `note_type = 1`** regardless of input.
- **Current gap in `tools/singer/server.py`**: Every non-rest syllable is currently emitted with `note_type = 2`. Supporting `note_type = 3` for held/slurred pitch changes on the same syllable avoids re-articulating consonants mid-word.

### 1.3 `<SP>`, `<AP>`, and English Phoneme Expansion (`data_processor.py`)

1. **`<AP>` normalization**: Although `phone_set.json` contains both `<SP>` (id `1`) and `<AP>` (id `2`, breath/aspirated pause), `DataProcessor.merge_phoneme()` unconditionally rewrites `<AP>` → `<SP>`:
   ```python
   phoneme = [str(x).replace("<AP>", "<SP>") for x in meta["phoneme"].split()]
   note_type = [int(x) if phoneme[i] != "<SP>" else 1 for i, x in enumerate(meta["note_type"].split())]
   ```
   Adjacent `<SP>` entries with matching `note_type` and `note_pitch` are merged by summing their `duration`.
2. **In-place mutation**: `merge_phoneme(meta)` overwrites `meta["phoneme"]`, `meta["duration"]`, `meta["note_pitch"]`, and `meta["note_type"]` from space-delimited strings into Python lists. Callers reusing a metadata dict must pass a copy (`dict(meta)`).
3. **Boundary wrapping & English expansion (`DataProcessor.preprocess()`)**:
   - The entire sequence is prefixed with `<PAD>` (`note_pitch=0, note_type=1`).
   - Every note is wrapped in `<BOW> ... <EOW>`.
   - For `en_*` notes, `phonemes[ph_idx][3:].split('-')` is expanded into individual `en_<ARPABET>` tokens followed by `<SEP>`. Thus an English syllable with $k$ ARPAbet phones occupies $j = k + 1$ inner tokens (`en_P1 ... en_Pk <SEP>`), plus `<BOW>` and `<EOW>` = **$k + 3$ tokens**.
4. **Critical minimum-duration pitfall for English syllables**:
   In `DataProcessor.preprocess()` (lines 113–126):
   ```python
   mel2note[i] = ph_idx                     # <BOW>
   k = i + 1
   while k + j < next_phoneme_start:
       mel2note[k : k + j] = torch.arange(ph_idx, ph_idx + j) + 1
       k += j
   mel2note[next_phoneme_start - 1] = ph_idx + j + 1  # <EOW>
   ```
   Because the inner loop requires `i + 1 + j < next_phoneme_start`, the actual phoneme tokens are **only written into `mel2note` if the note spans at least $j + 2 = k + 3$ frames** ($\ge (k + 3) \times 20\text{ ms}$):
   - 2-phone syllable (e.g., `en_HH-UW1`, $k=2, j=3$): needs $\ge 5$ frames (**100 ms**).
   - 4-phone syllable (e.g., `en_B-EH1-S-T`, $k=4, j=5$): needs $\ge 7$ frames (**140 ms**).
   - 6-phone syllable (e.g., `en_S-T-R-IH1-NG-Z`, $k=6, j=7$): needs $\ge 9$ frames (**180 ms**).
   - If a note is shorter than $(k + 3) \times 20\text{ ms}$ (currently `server.py` allows `0.08 s` = 4 frames), the interior frames stay `0` (`<PAD>`) and the syllable's phonemes are silently dropped! If `i + j > len(mel2note)` on a trailing note, the loop `break`s early.

### 1.4 Exact Frame Count & F0 Formulas

1. **Mel frame count from `duration`** (`data_processor.py:81`):
   $$N_{\text{mel}} = \left\lfloor \frac{\left(\sum_i d_i\right) \cdot 24000}{480} \right\rfloor = \left\lfloor 50.0 \cdot \sum_i d_i \right\rfloor$$
2. **F0 frame count from RMVPE extraction** (`preprocess/tools/f0_extraction.py:441-444`):
   $$N_{\text{f0}} = \min\!\left(\left\lceil \frac{\lfloor T_{\text{sec}} \cdot 24000 \rfloor}{480} \right\rceil,\; \left\lfloor \frac{\text{max\_duration} \cdot 24000}{480} \right\rfloor\right)$$
   evaluated on the 50 Hz grid $t_n = 0.02 \cdot n\text{ s}$ via linear interpolation from RMVPE's 100 Hz grid (`hop=160` at `16000 Hz`).
3. **Final aligned length (`data_processor.py:146-154`)**:
   - When `meta["f0"]` is present and non-empty:
     $$N_{\text{final}} = \min(N_{\text{mel}},\; \text{len}(\text{f0}))$$
     Both `item["f0"]` and `item["mel2note"]` are truncated to `[:N_final]`.
   - When `meta["f0"]` is omitted/empty (`score` mode): `item["f0"] = None`, $N_{\text{final}} = N_{\text{mel}}$.
   - Prompt waveform is sliced to `[:, :N_final * 480]`. Because `MelSpectrogram` pads by `720` samples per side with `win_size=1920, hop_size=480`, a waveform of length $N_{\text{final}} \cdot 480$ yields **exact** mel length $N_{\text{final}}$ (`pt_mel.shape[1] == len_prompt_mel`).
4. **F0 coarse binning (`soulxsinger.py:61-106`)**:
   - `f0 <= 0` → bin `0`.
   - Voiced: `bin = clamp(round(1200 * log2(max(f0, 32.7031956625) / 32.7031956625) / 20) + 1, 1, 360)`.
   - A shift of `pitch_shift` semitones shifts voiced F0 bins by `pitch_shift * 5`.

### 1.5 `infer()` Internal Behavior & Subtle Bug in `score` Mode Pitch Shifting

- **`control="score"`**: Reads `note_pitch` for prompt and target; creates all-zero `pt_f0` and `gt_f0`.
- **`control="melody"`**: Reads `f0` for prompt and target; creates all-zero `pt_note_pitch` and `gt_note_pitch`.
- **Reverse diffusion (`flow_matching.py:255-296`)**:
  - Uses uniform midpoint Euler integration: $h = 1 / n_{\text{steps}}$, $t_i = (i + 0.5) \cdot h$ (note: `time_scheduler: cos` in `soulxsinger.yaml` is only used during training in `compute_loss()`, not during inference).
  - When `cfg > 0`, **each step runs 2 forward passes** of 22-layer `DiffLlama`: conditional over `prompt_len + target_len` and unconditional over `target_len`, then applies CFG rescaling (`rescale_cfg = 0.75` hardcoded).
- **Important bug in `soulxsinger.py:166-176`**:
  ```python
  note_pitch = torch.cat([pt_note_pitch, gt_note_pitch], 1)
  ...
  note_pitch[note_pitch > 0] = note_pitch[note_pitch > 0] + f0_shift
  ```
  In `score` mode, non-zero `f0_shift` (from `auto_shift=True` or `pitch_shift != 0`) shifts **both `pt_note_pitch` AND `gt_note_pitch`**, desynchronizing the prompt's `note_pitch` tokens from the unshifted `pt_mel` audio! (In `melody` mode, `f0_course_pt` is left unshifted and only `f0_course_gt` is shifted.)

---

## 2. Recommended Inference Settings (GTX 1070 Ti + Disco Live Coder)

| Parameter | Author Default (`webui.py` / `yaml` / `webui_svc.py`) | Recommended for Disco Live Coder | Rationale |
| --- | --- | --- | --- |
| `control` | `"score"` (`webui.py`, `infer.sh`); `"melody"` (`cli/inference.py`) | **`"score"`** for lyric+MIDI SVS; `"melody"` only if driving from real RMVPE F0 | `"score"` generates natural vibrato/scoops from MIDI notes; `"melody"` needs a real continuous F0 contour (flat step-F0 sounds robotic). |
| `n_steps` | `32` (`soulxsinger.yaml`, `webui_svc.py`) | **`16–20`** on `model.pt` for live jam (`32` for final render); **`4–8`** if upgraded to MeanFlow `model-mf.pt` | Each step = 2× 22-layer transformer passes. Halving `32 → 16` cuts latency ~2× with small quality drop. Switching to official `model-mf.pt` (README 2026-12-25) gives ~32-step quality in 4–8 steps (4–8× faster, same VRAM). |
| `cfg` | `3.0` (SVS `yaml`); `1.0` (SVC `webui_svc.py`, tip: `1–3`) | **`2.5–3.0`** (default `2.5` for 16–20 steps, `3.0` for 32 steps) | `rescale_cfg=0.75` stabilizes higher CFG; `2.5` reduces consonant harshness on dense English lyrics while keeping pitch/timbre locked. |
| `auto_shift` / `pitch_shift` | `auto_shift=True`, `pitch_shift=0` | **`auto_shift=False`, `pitch_shift=0`** | `auto_shift` transposes output to the reference voice's median pitch, breaking the Strudel song key, AND triggers the `pt_note_pitch` shift bug in `score` mode. Instead, octave-fit target MIDI notes to the voice's tessitura (`female`: ~MIDI 62–68, `male`: ~MIDI 50–56) in the score builder. |
| `use_fp16` | `False` (opt-in `--fp16`) | **Benchmark with `bench_infer.py --bench` first; use `True` only when VRAM headroom is needed** | See Pascal `sm_61` analysis below. |
| Leading `<SP>` | Present in all official examples (`0.13–0.24 s`) | **Add `0.15 s` leading `<SP>`** (`pitch=0, type=1`) + `0.30–0.40 s` trailing `<SP>` | Matches training distribution and prevents clipped initial plosives. `server.py:_post_process_audio` already trims leading silence below `-35 dBFS` (with 2 ms pre-roll), so beat-1 alignment is preserved for free (~7 frames overhead). |
| Prompt audio | Up to 30 s (`webui.py`) | **5–8 s clean mono vocal**, English prompt for English singing | Attention scales quadratically with `prompt_len + target_len`. Note: `voices/male.json` is currently Mandarin (`zh_*`) without a trailing `<SP>` — replacing it with a clean 5–6 s English male prompt will improve English male pronunciation. |

### Pascal GTX 1070 Ti (`sm_61`) FP16 Considerations

- **No Tensor Cores**: Pascal GP104 (`sm_61`) executes native FP16 arithmetic at **1/64th of FP32 throughput** (~128 GFLOPS FP16 vs ~8.18 TFLOPS FP32). Unlike Turing/Ampere (`sm_75+`), `--fp16` on GTX 1070 Ti does **not** guarantee a speedup and can be **neutral or slower** on GEMM-heavy `DiffLlama` layers.
- **Large VRAM savings**: `model.half()` (keeping `model.mel.float()`, as implemented in `cli/inference.py:build_model`) halves weight storage from `2.82 GB` → `1.41 GB` and reduces total CUDA footprint from **~4.6 GB → ~2.4–2.6 GB** (~2 GB saved).
- **Numerical safety**: `build_model()` keeps `mel` in FP32, `LlamaAdaptiveRMSNorm` accumulates variance in FP32, and `ISTFTHead` upcasts complex STFT to FP32. Main risk is `flow_pred_cfg.std()` division in `flow_matching.py:287` if activations underflow (mitigated by `torch.amp.autocast`).
- **Verdict**: Keep FP32 if latency is primary and total VRAM (singer ~4.6 GB + Chrome/Three.js ~1.0–1.5 GB + Windows DWM ~0.5 GB ≈ 6.1–6.6 GB) stays safely under 8 GB. Enable `use_fp16=True` if Three.js post-processing / high-res canvas pushes VRAM near 7.5+ GB (preventing WDDM shared-memory paging, which tanks inference speed by 5–10×). Run `tools/singer/bench_infer.py --bench` standalone (with the live singer stopped) to measure exact FP32 vs FP16 wall-clock latency on this machine.

---

## 3. Free Local SVS / SVC Options Within 8 GB VRAM (Alongside Three.js)

VRAM budget on GTX 1070 Ti (8.0 GB total): Windows DWM + Chrome WebGL + Three.js `UnrealBloomPass` typically consume **1.0–1.8 GB**, leaving **~6.0–6.8 GB** safe headroom for audio AI without WDDM spillover.

| Option | Type | Zero-Shot? | Native SR | Est. VRAM (CUDA) | Relative Speed (1070 Ti) | Coexists w/ Three.js? | Best Fit for Disco Live Coder |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **SoulX-Singer (`model.pt`)** *(installed)* | SVS (lyrics + MIDI/F0) | Yes | 24 kHz | ~4.6 GB (FP32) / ~2.4 GB (FP16) | Moderate (32 steps); 2× faster at 16 steps | Yes | **Current baseline** for prompt-to-singing hooks |
| **SoulX-Singer MeanFlow (`model-mf.pt`)** | SVS (lyrics + MIDI/F0) | Yes | 24 kHz | ~4.6 GB (FP32) / ~2.4 GB (FP16) | **4–8× faster** (4–8 steps) | Yes | **#1 recommended upgrade** — drop-in speed win, $0 |
| **SoulX-Singer-SVC (`model-svc.pt` / `-mf.pt`)** | SVC (audio → audio) | Yes | 24 kHz | ~5.2 GB (FP32) / ~2.9 GB (FP16) + RMVPE (~0.35 GB) | Moderate (`-mf.pt`: fast) | Yes (alone; **cannot** co-reside w/ FP32 SVS) | Great for converting user's `record-vocal-bars` takes into any reference timbre without lyrics/MIDI |
| **RVC v2** (HuBERT + RMVPE + VITS/HiFi-GAN) | SVC (audio → audio) | No (per-voice model) | 40–48 kHz | **~1.2–1.8 GB** | **Very fast (<1 s / 4 bars)** | Easily (even alongside FP16 SVS) | Best lightweight timbre converter for live recorded vocals or polishing SVS output |
| **DiffSinger** (OpenVPI + NSF-HiFiGAN) | SVS (lyrics + MIDI) | No (per-singer bank) | 44.1 kHz | **~0.8–1.5 GB** | **Very fast (~1–2 s / 4 bars)** | Easily | Crisp 44.1 kHz English MIDI-locked SVS if willing to bundle fixed CC0/MIT voicebanks (loses zero-shot voice cloning) |

### Practical Architecture Recommendation for 8 GB VRAM
1. **Immediate win (zero new dependencies)**: Keep **SoulX-Singer** as the SVS engine, evaluate **`model-mf.pt`** (MeanFlow 4–8 steps) for live-jam latency, add `0.15 s` leading `<SP>`, enforce minimum English syllable duration `(k + 3) * 20 ms`, support slur `note_type=3`, and replace `male.json` with an English reference prompt.
2. **If adding human-vocal timbre conversion**: **RVC v2** is the easiest fit alongside Three.js (~1.5 GB VRAM, sub-second, 48 kHz) if fixed voice models are acceptable; **SoulX-Singer-SVC (`model-svc-mf.pt`)** is better if zero-shot cloning from arbitrary 5-second clips is desired, provided SVS and SVC checkpoints are loaded mutually exclusively (or both in FP16 with careful VRAM budgeting).
3. **If English pronunciation clarity & low VRAM beat zero-shot cloning**: **DiffSinger + NSF-HiFiGAN** (~1.2 GB VRAM, 44.1 kHz) is rock-solid on MIDI pitch and English diction, at the cost of losing zero-shot custom voices.

---

## 4. Honest Assessment: Paid ElevenLabs vs. Local SoulX-Singer (Report Only — Do Not Integrate)

Per project rules (`AGENTS.md`), paid per-use APIs are **not** to be added. For an honest comparison:

- **Where paid ElevenLabs wins**:
  - **English vocal tone & diction**: Frontier commercial vocal models produce cleaner English consonant articulation, fewer accent artifacts, and higher perceived studio polish out of the box.
  - **Zero local VRAM usage**: Frees the entire 8 GB GTX 1070 Ti for Three.js visuals.
- **Where local SoulX-Singer wins (and why ElevenLabs is a poor fit here)**:
  - **Note-accurate MIDI & bar-grid locking**: ElevenLabs does not provide a note-by-note MIDI-pitch + exact-syllable-duration SVS API. ElevenLabs Music generates free-form audio from text prompts (cannot lock syllable-by-syllable to a Strudel chord progression and BPM), TTS speaks rather than sings on MIDI notes, and Speech-to-Speech requires a pre-recorded human singing performance. SoulX-Singer directly synthesizes exact MIDI pitches and durations synced to Strudel.
  - **Cost, offline reliability, and privacy**: Local SoulX-Singer costs $0 across unlimited live-jam iterations, works offline, and keeps personal vocal references local. With MeanFlow (`model-mf.pt`), short 1–4 bar local renders can also match or beat cloud round-trip latency.
- **Bottom line**: Paid ElevenLabs would **not** beat SoulX-Singer for Disco Live Coder's core MIDI-locked SVS use case — you would trade away exact pitch/rhythm synchronization and incur per-use costs for better general English vocal sheen. Fixing the local SoulX-Singer contract (leading `<SP>`, min syllable frame budget, slur `note_type=3`, English male prompt) and adopting `model-mf.pt` delivers the biggest quality and speed jump at $0.
