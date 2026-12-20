# AGENTS.md

Instructions for AI coding agents and contributors working on **Helium Disco Studio** — a blank-start, voice-first, live-coding music studio with a full-bleed 3D neon tunnel visualizer, local Antigravity CLI (`agy`) backend, offline 48 kHz stereo WAV export, shared saved-songs library, and optional local RVC singing-voice conversion.

## Architecture Overview

Zero-build, zero-npm-dependency frontend + zero-pip-dependency Python 3 stdlib backend.

```text
helium-disco-studio/
├── index.html             # Minimal full-bleed mobile-first shell (iPhone 16 safe areas, 100dvh)
├── styles.css             # Glassmorphic neon UI, floating JSON_STREAM, bottom-sheet modals
├── server.py              # HTTP static server + /api/* proxy to agy CLI, Gemini API, songs, & RVC
├── .env.example           # Optional standalone Gemini Developer API key template
├── .gitignore             # Excludes .env, saved_songs/, saved_vocals/, __pycache__/
└── src/
    ├── app.js             # Blank-start song state, undo stack, voice/hum/sing orchestration, UI
    ├── liveTrackEngine.js # Unlimited-layer Web Audio synth (19 voices + 11 drums + audio layers + WAV export)
    ├── musicTheory.js     # MIDI/note math, chord parsing, voicings, scales, palette presets
    ├── voiceEngine.js     # Web Speech API (desktop continuous + iOS single-shot) + ACF2+ pitch detector
    └── visualizer.js      # Full-bleed 3D neon tunnel Canvas renderer reacting to FFT + track pulses
```

## Key Design Rules (Do Not Regress)

1. **Always start 100% blank (`tracks: {}`)** — no preloaded chords, mixer racks, FX sliders, or prompt chip clutter. The 3D visualizer + floating `JSON_STREAM` + glowing blue `SPEAK` dial are the core UI.
2. **Voice-first orchestration** — every musical change goes through `POST /api/interpret` (Gemini Helium via local `agy` CLI by default, using the user's existing Antigravity quota with no API key required).
3. **Never clobber existing layers** — AI patches use `upsertTracks`, `removeTracks`, `muteTracks`, `soloTracks`, `meta`, and `master` so new instruments layer seamlessly while playback continues.
4. **iOS Safari (`iPhone 16`, `393×852`) safety:**
   - Keep `viewport-fit=cover`, `100dvh`, `env(safe-area-inset-*)`, and `>= 16px` input font sizes (prevents Safari auto-zoom).
   - **Never** reuse a stale `SpeechRecognition` instance or call `recognition.start()` inside `setTimeout` on iOS (`VoiceCommandController` uses single-utterance per tap + `lastInterim` fallback on iOS).
   - **Always** create & resume `AudioContext` synchronously inside a user tap gesture *before* `await getUserMedia(...)` (`HumRecorder` does this, with `noiseSuppression: false` so soft hums are not filtered out).
   - Voice-triggered hum/sing flows must show a tap button (`promptAction` → **`Enter hum mode`** / **`Enter sing mode`**) instead of attempting to auto-open the mic after an async fetch.
   - Smoothly duck master playback (`engine.setDuck(true)`) whenever mic listening, humming, or singing recording is active.
5. **Never commit secrets or user recordings** — `.env`, `saved_songs/`, and `saved_vocals/` stay gitignored.
6. **Keep Python installs isolated** — if setting up optional local RVC (Applio), install it in a separate sibling `../rvc-engine/` Python 3.10 venv rather than modifying the system Python environment.

## Local Setup & Run

```powershell
# 1. Start the studio backend (defaults to port 8765)
python server.py 8765

# 2. Open locally (Chrome/Edge)
# http://localhost:8765
```

### AI Backend Modes (`server.py`)
- **Default (`agy` CLI — Antigravity Quota):** Auto-detects `agy` / `agy.exe` (PATH or `%LOCALAPPDATA%\agy\bin\agy.exe`). Calls `agy --model gemini-helium-low --output-format json --disable-slash-commands` and reuses one `--conversation` ID per studio session (`POST /api/new-session` resets it).
- **Optional (Gemini Developer API):** Copy `.env.example` to `.env` and set `GEMINI_API_KEY=...` (uses AI Studio API quota separately from Antigravity).

### Optional Phone Access via Tailscale HTTPS
Mobile browsers require HTTPS (or `localhost`) for microphone access:

```powershell
tailscale serve --bg --https=8445 http://127.0.0.1:8765
# Open https://<your-machine>.<tailnet>.ts.net:8445 on your phone
```

### Optional Local RVC Singing-Voice Conversion
`server.py` automatically detects **Applio** at `../rvc-engine/Applio/` (`venv\Scripts\python.exe` + `core.py`) and lists every `.pth` (+ optional `.index`) model found inside `../rvc-engine/models/`.

- **Compatibility note for older NVIDIA GPUs (e.g., GTX 1070 Ti, `sm_61`):** use Python `3.10` + `torch==2.7.1+cu126` `torchaudio==2.7.1+cu126` (avoid `torch>=2.8`, which drops Pascal kernels, and `torch<2.6`, which triggers `transformers` CVE-2025-32434 load errors).
- `core.py infer` **requires** `--index-path` (pass `""` when no `.index` exists); `server.py` also passes `--f0-autotune` and `--f0-method rmvpe`.
- Requires `ffmpeg` on `PATH` to normalize iOS Safari `mp4` / Chrome `webm` uploads to 48 kHz mono `.wav`.

## Backend HTTP API

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Reports `agyAvailable`, `apiConfigured`, `sessionId`, and default `model` |
| `POST` | `/api/interpret` | Sends `{ prompt, state, backend, model }` → returns structured song patch JSON |
| `POST` | `/api/new-session` | Clears cached `AGY_SESSION_ID` to start a fresh AI conversation |
| `POST` | `/api/save-env` | Saves optional `GEMINI_API_KEY` + `GEMINI_MODEL` to local `.env` |
| `GET` | `/api/songs` | Lists saved songs in `saved_songs/` |
| `GET` | `/api/songs/<id>` | Loads a saved song JSON for continued editing |
| `POST` | `/api/songs` | Saves `{ title, song }` to `saved_songs/<slug>.json` |
| `DELETE` | `/api/songs/<id>` | Deletes a saved song |
| `GET` | `/api/rvc-status` | Reports RVC runner availability, `ffmpeg` status, and installed `.pth` models |
| `POST` | `/api/vocal-convert` | Uploads base64 vocal audio → normalizes via `ffmpeg` → runs local RVC (or keeps clean take) |
| `GET` | `/api/vocals/<file>` | Serves recorded/converted vocal `.wav` files |

## Song & AI Patch Contract

### Song State Shape
```json
{
  "title": "Blank Session",
  "key": "D minor",
  "bpm": 122,
  "swing": 0.06,
  "humanize": 0.04,
  "bars": 4,
  "palette": { "primary": "#ff4fd8", "secondary": "#2cf2ff", "accent": "#ffbe4f", "bg": "#140416" },
  "master": {
    "cutoff": 18000, "resonance": 0.8, "filterType": "lowpass",
    "drive": 0, "crush": 0, "sidechain": 0,
    "reverb": 0.28, "delay": 0.18, "detune": 0, "volume": 0.88
  },
  "tracks": {}
}
```

### Track Types
- `type: "poly" | "mono"` — uses `voice` (one of 19 synth voices in `src/liveTrackEngine.js`) and `events: [{ step, chord | notes, dur, vel }]` where `step` spans `0 .. bars*16 - 1`.
- `type: "drum"` — uses `kits: { kick, snare, clap, closedHat, openHat, conga, cowbell, shaker, rim, tom, crash }` (arrays of velocities `0..1`).
- `type: "audio"` — uses `audioUrl` (e.g. `/api/vocals/take_...wav`), played loop-synced at bar 1 and mixed directly into offline WAV exports.

### `promptAction` (Voice-Triggered Hum/Sing)
When Gemini detects the user wants to hum an instrument or sing lyrics, it returns:
```json
{
  "type": "hum",
  "trackName": "guitar_hum",
  "voice": "pluck",
  "label": "Enter hum mode",
  "volume": 0.85,
  "fx": { "drive": 0.12, "reverb": 0.25, "delay": 0.15 },
  "durationSec": 6
}
```
The UI shows a tap-safe CTA button (`Enter hum mode` / `Enter sing mode`). `bass*` voices automatically shift hummed MIDI notes down to `36–55`; `cello` shifts to `48–67`.

### Supported Voices & Drum Parts
- **Voices (23):**
  - Physical-modeling strings (Karplus-Strong): `guitar_acoustic`, `guitar_clean`, `guitar_electric`, `bass_electric`
  - Keys/orchestral/acoustic-style: `piano`, `rhodes`, `organ`, `strings`, `cello`, `brass`, `flute`, `bell`, `choir`, `clav`
  - Synth/electronic: `disco_poly`, `pad`, `pluck`, `bass_disco`, `bass_acid`, `bass_sub`, `bass_slap`, `lead_synth`, `lead_square`
- **Drum parts (11):** `kick`, `snare`, `clap`, `closedHat`, `openHat`, `conga`, `cowbell`, `shaker`, `rim`, `tom`, `crash`
- **Per-track FX:** `leslie`, `leslieSpeed` (`slow`|`fast`), `phaser`, `phaserDepth`, `drive`, `reverb`, `delay`, `cutoff`, `resonance`, `detune`

## Verification Checklist

```powershell
# JS & Python syntax checks
node --check src/app.js
node --check src/liveTrackEngine.js
node --check src/musicTheory.js
node --check src/voiceEngine.js
node --check src/visualizer.js
python -m py_compile server.py

# Health checks (when server is running)
curl.exe -s http://127.0.0.1:8765/api/health
curl.exe -s http://127.0.0.1:8765/api/rvc-status
curl.exe -s http://127.0.0.1:8765/api/songs
```

When modifying `server.py`, restart the server process before testing `/api/*` endpoints. Static HTML/CSS/JS changes apply immediately on browser refresh because `server.py` sends `Cache-Control: no-store`.
