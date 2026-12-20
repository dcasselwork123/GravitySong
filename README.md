# Helium Disco Studio

A blank-start, voice-first, live-coding music studio with a full-bleed 3D neon tunnel visualizer—inspired by Google's Dec 18, 2026 **Gemini Helium coding demo, disco edition**.

For AI agents and contributors building on or modifying this repo, see **[AGENTS.md](./AGENTS.md)**.

## Quick Start

```powershell
python server.py 8765
```

Open **http://localhost:8765** in Chrome or Edge.

### Mobile Access Over Tailscale (iPhone 16 Ready)

Mobile browsers require HTTPS for microphone permissions. Expose the local server on your tailnet with:

```powershell
tailscale serve --bg --https=8445 http://127.0.0.1:8765
```

Open `https://<your-machine>.<tailnet>.ts.net:8445` in Safari and optionally **Share → Add to Home Screen** for full-screen Dynamic Island layout.

## Key Features

- **Starts 100% blank:** Full-bleed 3D neon tunnel visualizer, subtle floating `JSON_STREAM` overlay, glowing blue **`SPEAK`** dial, and minimal corner icons (`↓ WAV`, `♡` Save, `♫` Library, `↶`, `↺`, `⌨`, `⚙`).
- **Uses your existing Antigravity quota:** `server.py` calls your local signed-in `agy` CLI (`gemini-helium-low` by default) via `POST /api/interpret`—zero API keys or pay-as-you-go credits required. (Optional standalone `GEMINI_API_KEY` via `.env` is also supported.)
- **Unlimited instrument layers:** 19 built-in synth voices (`disco_poly`, `rhodes`, `organ`, `strings`, `brass`, `pad`, `choir`, `clav`, `pluck`, `bell`, `flute`, `piano`, `bass_disco`, `bass_acid`, `bass_sub`, `bass_slap`, `lead_synth`, `lead_square`, `cello`) and 11 drum/percussion sounds (`kick`, `snare`, `clap`, `closedHat`, `openHat`, `conga`, `cowbell`, `shaker`, `rim`, `tom`, `crash`), plus per-track Leslie/phaser/reverb/delay/drive and master filter/crush/sidechain/detune.
- **Voice-triggered Hum & Sing modes:** Say *"Hey, I want to hum some guitar"* (or bassline, flute, etc.) and a glowing **`Enter hum mode`** button appears—tap, hum with live pitch/level metering, and it drops straight into the song as the requested instrument.
- **Local AI singing-voice conversion (optional):** Connects to local **Applio / RVC** on your GPU (`../rvc-engine/`). Drop any `.pth` (+ optional `.index`) singing voice model into `../rvc-engine/models/`, pick it in **`⚙`**, and tap **`SING`**.
- **Saved Songs Library (`♡` / `♫`):** Server-side persistence in `saved_songs/` (gitignored), shared seamlessly across desktop and phone.
- **True 48 kHz Stereo WAV Export (`↓ WAV`):** Offline render of your full mix (including vocal layers and reverb/delay tails) directly to `.wav`.

## Files

- `AGENTS.md` — Architecture, invariants, API contract, and verification instructions for AI agents/contributors
- `index.html` & `styles.css` — Minimal mobile-first glassmorphic UI with iPhone 16 safe areas and bottom sheets
- `server.py` — Zero-dependency HTTP server + `agy` CLI proxy + saved songs API + local RVC runner
- `src/liveTrackEngine.js` — Unlimited-layer Web Audio synth engine + loop-synced audio layers + WAV exporter
- `src/voiceEngine.js` — Web Speech API (iOS-tuned single-shot + desktop continuous) & ACF2+ pitch detector
- `src/visualizer.js` — Full-bleed 3D neon tunnel & audio-reactive canvas renderer
- `src/musicTheory.js` — MIDI/chord parsing, voicings, scales, and palettes
- `src/app.js` — App state, voice orchestration, `promptAction` flows, library, and settings
