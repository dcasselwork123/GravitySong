# Helium Disco Studio

A browser-based live voice, hum, code, and 3D music studio inspired by Google's Dec 18, 2026 **Gemini Helium coding demo, disco edition**.

## Run It

```powershell
python server.py
```

Then open **http://localhost:8765** in Chrome or Edge (serving over `http://localhost` or HTTPS enables microphone permissions for voice commands and hum/sing pitch detection).

### Live Gemini Helium Backend (Uses Your Existing Antigravity Quota)

By default, `server.py` connects to your local signed-in **Antigravity CLI (`agy`)** using **`gemini-helium-low`** (`POST /api/interpret`).

- **No API key required**
- **No pay-as-you-go API credits** — uses your existing Google Antigravity quota directly
- Switch between `gemini-helium-low` (fastest), `medium`, `high`, or `xhigh` inside **⚙ AI Mode**
- Optionally configure a separate `GEMINI_API_KEY` via `.env` (see `.env.example`) if you ever prefer direct Gemini Developer API calls

## Features

- **▶ Demo Build**: Choreographed voice-like `JSON_STREAM` sequence building a full disco track layer by layer (`Dm7 (2 bars) → Fmaj7 → G`, four-on-the-floor drums, octave bass, organ with Leslie + phaser, sparkle lead + sidechain).
- **Glowing Blue Mic Dial (`SPEAK`)**: Continuous voice command control via the Web Speech API—say *literally anything* to reshape the song.
- **Hum Melody Mode**: Autocorrelation pitch detection turns hummed/sung melodies into notes quantized to the active key and looped into the track.
- **Full DSP & Live Patterns**: Drive/fuzz saturation, lo-fi bitcrusher, master resonant filter (underwater/muffled/radio/bright), sidechain pump, detune/warble, pitch transpose (`-12..+12` st), swing, humanize, custom 16-step drum/chord/bass patterns, individual drum part toggles (`Kick`, `Snare`, `Open Hat`, `Closed Hat`), and synth waveforms.
- **Undo / Reset + Live Diffs**: Every prompt shows a live diff badge of what changed; one-click **↶ Undo** and **↺ Reset**.
- **`JSON_STREAM` & Live Code Panel**: Watches every prompt become structured intents in real time, and lets you edit the live JSON track state directly.
- **3D Neon Tunnel Visualizer**: Beat-reactive glowing circular rings, perspective light pathway, floating blocks, radial FFT crown, waveform ribbon, and Leslie rotation swirl.

## Files

- `index.html` — Studio shell, DSP rack, modals, and command dock
- `styles.css` — Neon glassmorphic obsidian/magenta/cyan styling
- `src/musicTheory.js` — Chord parser, voicings, scales, style & mood presets
- `src/intentParser.js` — Local Smart fallback parser + full-control Gemini schema
- `src/audioEngine.js` — Sample-accurate Web Audio synth, custom step patterns, DSP FX (drive, bitcrush, filter, sidechain, Leslie, 4-stage phaser, shimmer reverb, tempo delay)
- `src/voiceEngine.js` — Web Speech API voice controller + ACF2+ pitch detector
- `src/visualizer.js` — 3D neon tunnel & audio-reactive canvas renderer
- `src/app.js` — App state, undo stack, `JSON_STREAM` log, live code editor, Antigravity backend integration
- `server.py` — Zero-dependency local HTTP + Antigravity CLI (`agy`) proxy backend
- `.env.example` — Optional template if using a standalone Gemini Developer API key
