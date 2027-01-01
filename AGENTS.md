# AGENTS.md — Disco Live Coder

This is the single source of truth for AI coding agents working on this app. `CLAUDE.md` imports this file. Antigravity reads this file directly, so no separate `GEMINI.md` is needed. Update this file when setup commands, generated assets, or architecture change.

This fork is maintained in the private repo https://github.com/dcasselwork123/GravitySong. It started from [osazain/disco-live-coder](https://github.com/osazain/disco-live-coder) (MIT, see `LICENSE`). It is a Vite + TypeScript music studio using Strudel for audio and Three.js for visuals.

## Prerequisites

The full app targets 64-bit Windows 10/11 and works with the built-in Windows PowerShell 5.1. Linux and macOS can run the frontend, tests, and build, but both asset setup scripts are Windows-only.

- **Node.js 22 LTS or newer** (Vite 6 and Vitest 3 support 18, 20, and 22+; verified with Node 24), with npm.
- **Git**, with access to the private GravitySong repo.
- **Chrome or Edge** for WebAudio, WebGL, and browser speech recognition.
- **ffmpeg and ffprobe** on `PATH`, with the `libvorbis` encoder. Instrument conversion uses them.
- **Python 3** on `PATH` as `python`, with **numpy**. Two instrument families need it. This is separate from the singer's private Python.
- Built-in Windows **`curl.exe`** (7.66+ for parallel downloads) and **`System32\tar.exe`**.
- **Claude Code CLI**, installed and signed in with the user's Claude subscription. Open a terminal, run `claude`, and sign in with the subscription account. Prefer the native `claude.exe` installer (`%USERPROFILE%\.local\bin\claude.exe`).
- Optional: **Google Antigravity CLI** (`agy`), signed in with the user's Google account, installed at `%LOCALAPPDATA%\agy\bin\agy.exe` or on `PATH`.
- Optional: **NVIDIA GPU** with a current driver for the local singer. The singer installs its own PyTorch 2.2.0 CUDA 11.8 build (tested on a GTX 1070 Ti, compute capability 6.1); no separate CUDA toolkit is needed. Without CUDA it falls back to CPU, which is much slower.
- Optional: **Tailscale**, only for phone or other tailnet access.

Ask the user before installing anything globally or outside the project folder. If the user agrees, a new Windows machine can get the basic tools with:

```powershell
winget install OpenJS.NodeJS.LTS
winget install Git.Git
winget install Gyan.FFmpeg
winget install Python.Python.3.12
```

Open a new PowerShell window after installing tools so `PATH` updates.

## Set up from scratch (Windows PowerShell)

```powershell
git clone https://github.com/dcasselwork123/GravitySong.git
cd GravitySong

# 1. JavaScript dependencies (exact versions from package-lock.json)
npm ci

# 2. Python dependency for instrument conversion
python -m pip install --user numpy

# 3. Real instrument samples: 9 families, about 3,000 OGG files, ~218 MB
powershell -NoProfile -ExecutionPolicy Bypass -File tools\instruments\setup.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File tools\instruments\setup.ps1 -ValidateOnly

# 4. Local singing voice (SoulX-Singer). Downloads several GB; allow ~15 GB free disk.
powershell -NoProfile -ExecutionPolicy Bypass -File tools\singer\setup.ps1

# 5. Verify
npm run typecheck
npm test
npm run build

# 6. Run
npm run dev
```

Run all commands from the repository root, and run the asset scripts in the main checkout rather than a linked git worktree. Stop if a command returns a nonzero exit code.

No API key or `.env` file is needed. The app starts without steps 2–4: missing instruments use fallback sounds and singing is unavailable until the singer is installed. The instrument scripts reuse existing audio when rerun; individual `tools\instruments\fetch-<family>.ps1` scripts accept `-Force` to rebuild one family. They rewrite the tracked `tools\instruments\manifest-<family>.json` files, so check `git status` afterward.

The singer setup downloads everything itself: portable uv, Python 3.10, the virtual environment, SoulX-Singer, the ~2.8 GB `model.pt`, default female and male reference voices, NLTK data, and Whisper base. No manual model download is required. Rerunning it restores the default `female` and `male` voices, overwriting any changes to those reference files; back up customizations first. Keep `tools\singer\.cache\hf`, which holds Whisper. The upgraded human singing pipeline uses `control="melody"` continuous F0 contours (`f0_contour.py`), whole-word English G2P alignment (`g2p_align.py`), 48 kHz studio vocal FX (`vocal_fx.py`), and a CC-BY-4.0 VocalSet English male reference prompt generated via `tools/singer/prepare_voices.py`.

## Run

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server on `http://127.0.0.1:5173` only. Port 5173 is strict; it fails if the port is taken. |
| `npm run dev:lan` | Same port on `0.0.0.0`, exposing it to the local network. Use only when the user asks for LAN/TV mode. |
| `npm run build` | Typecheck, then write a static bundle to `dist/`. |
| `npm run preview` | Serve the static build. The `/api/*` middleware only runs in the dev server, so use `dev` for the full app. |
| `npm run tv:pack -- <LAN-IP>` | Package the Samsung TV app. Rewrites tracked Tizen and `public/tv.html` files with the LAN address. |

Open `http://127.0.0.1:5173/` in Chrome and click once in the studio to unlock audio. Keep one studio tab open; the phone remote needs a running studio. Pages: `/` studio, `/remote.html` phone remote, `/tv.html` TV receiver, `/cinema.html` cinema view.

Phone microphone access requires a secure context. For optional tailnet access:

```powershell
tailscale serve --bg --https=8446 http://127.0.0.1:5173
# open https://<machine>.<tailnet>.ts.net:8446/ and /remote.html
```

Disable only this mapping with `tailscale serve --https=8446 off`. Do not change other Tailscale serve ports. The studio URL is `https://<your-machine>.<tailnet>.ts.net:8446/`. The phone must have Tailscale on. Vite accepts any `*.ts.net` host. Set `DISCO_ALLOWED_HOSTS` to a comma-separated list only if you need extra hostnames.

Vite hot-reloads source edits. Changes to `vite.config.ts` need a dev server restart. Stop only processes you started for this app.

## AI provider rules

- Default: the user's **Claude subscription through the Claude Code CLI**. The server removes Anthropic API key variables from the child environment. A persistent Sonnet worker (`sonnet` alias, `--effort medium`) handles quick voice actions; Sonnet (`--effort medium`) also handles full-code generation and fallback. Override with `DISCO_CLAUDE_MODEL` / `DISCO_CLAUDE_EFFORT` if needed.
- Optional alternative: **Antigravity OAuth quota** through `agy`, selected with the backend switch in the studio (default is Claude; the choice is saved in browser storage).
- The **paid Gemini API is opt-in only**, behind the **AI Provider** setting. Never switch to it yourself, never fall back to it automatically, and **never add any per-use paid API**.
- Gemini API keys, if the user explicitly opts in, are entered in the studio settings and stored in the browser.

## Project layout

| Path | Purpose |
| --- | --- |
| `index.html`, `src/main.ts`, `src/ui/hud.ts` | Studio entry point, wiring, and controls. |
| `vite.config.ts` | Dev server and local backend middleware: WebRTC signaling (`/api/rtc/*`), Claude (`/api/claude/*`), Antigravity (`/api/antigravity/*`), singing (`/api/sing`), recordings (`/api/vocals/save`, `/api/takes/save`), and optional YuE2/Whisper bridges. |
| `src/gemini/`, `src/state/backendSelection.ts` | Client routing to Claude, Antigravity, and opt-in Gemini. |
| `src/live/scene.ts` | `LIVE_SCENE`, the file external agents edit during a live jam. |
| `src/composer/`, `src/state/`, `src/types/` | Prompt actions, instrument commands, undo/redo state, and session types. |
| `src/state/sections.ts` | Named song section buttons. Saying "I'm done with this section, call it chorus" saves a section; the user can move between saved sections from the studio or phone. Saved in browser storage. |
| `src/audio/engine.ts` | Strudel audio engine and persistent master bus. |
| `src/audio/instruments/`, `src/audio/instruments.ts` | Instrument and drum kit registry. Add an instrument to its family file; `catalog.ts` combines all families. |
| `src/audio/instrumentLoader.ts` | Registers installed `/samples/lib/<family>/strudel.json` maps. Strudel loads each audio file on first use and uses fallback sounds for missing banks. |
| `tools/instruments/` | `setup.ps1`, one `fetch-<family>.ps1` per family, and `manifest-<family>.json` with sources and licenses. |
| `tools/singer/`, `src/singer/singerSupervisor.ts`, `src/composer/singScore.ts` | Local SoulX-Singer installer and Python server (`control="melody"` continuous F0, word-level G2P, 48 kHz studio vocal FX, CC-BY-4.0 VocalSet English male voice via `prepare_voices.py`), automatic restart when frozen, and conversion of lyrics and melody into singing requests. Vite starts the singer on demand on a free local port. |
| `src/voice/capture.ts`, `src/audio/vocalRecorder.ts`, `src/audio/performCapture.ts`, `src/audio/midiInput.ts`, `src/composer/recordedTracks.ts` | Voice commands, recorded vocals, hummed melodies, beatboxing, MIDI, and recorded tracks. |
| `src/visuals/` | `stage.ts` runs the Three.js stage; `lightingRig.ts`, `pbrMaterials.ts`, `postFx.ts`, `aaPipeline.ts`, `quality.ts`, and `perfOptimizer.ts` handle lighting, materials, post-processing, antialiasing, and performance. `worldTypography.ts` renders lyrics. |
| `src/cinema/`, `public/remote.html`, `public/tv.html`, `src/stream/tvBroadcaster.ts`, `tizen-tv-app/` | Cinema view, phone remote, and TV streaming. |
| `src/export/dawExport.ts` | WAV and MIDI export. |
| `scripts/` | `pack-tv.mjs`, optional `analyze-perform.py`, and `dj-fusion.py`. |
| `.agents/skills/` | Audio analysis and music theory skills; see `THIRD_PARTY_NOTICES.md`. |

## Gitignored assets

Everything below is excluded by `.gitignore`. Do not commit generated audio, models, environments, or secrets.

| Ignored path | Contents and how to restore it |
| --- | --- |
| `node_modules/`, `dist/` | `npm ci`; `npm run build`. |
| `public/samples/lib/` | Instrument samples and family `strudel.json` maps. Run `tools/instruments/setup.ps1`. |
| `tools/instruments/.cache/`, `tools/instruments/bin/` | Temporary instrument downloads and local tools. Most fetch scripts delete their cache when done. |
| `tools/singer/.venv/`, `python/`, `bin/`, `.cache/`, `models/`, `SoulX-Singer/`, `nltk_data/`, `voices/*.{mp3,wav,json}` | Local singer installation. Run `tools/singer/setup.ps1` to regenerate the defaults. Custom voices must be backed up separately. |
| `public/samples/vocals/*.wav`, `public/samples/vocals/strudel.json` | User vocal recordings and synthesized singing. Created at runtime; cannot be regenerated from the repo. Back up if moving machines. |
| `public/samples/takes/` | Raw debug recordings saved by `/api/takes/save`. User data, created at runtime. |
| `public/samples/yue2/`, `yue2-studio/` | Optional YuE2 engine and imported stems. Manual installation; see below. |
| `.env`, `.env.local` | Local settings. |
| `references/`, `exports/`, `.swarm/`, `*.zip`, `*.wgt`, `__pycache__/`, `ASTRA_PROMPT.md` | Local scratch, exports, and build output; not needed to run the app. |

Personal voice recordings used by the transcription tests are kept locally in `test-fixtures-private/` and are gitignored. Those tests skip when the files are missing. Some older Strudel drum and instrument sounds are fetched online from `github:tidalcycles/dirt-samples` by `src/audio/engine.ts`.

## Optional configuration

- Server environment variables must be set in the shell before starting Vite. The Vite config reads `process.env`; it does not load server variables from `.env.local`.
  - `CLAUDE_BIN`, `AGY_BIN`: override the CLI executable paths.
  - `CLAUDE_ALLOWED_ORIGINS`: comma-separated extra allowed browser origins.
  - `DISCO_ALLOWED_HOSTS`: comma-separated extra hostnames Vite should accept. Tailscale hosts (`*.ts.net`) are already allowed.
  - `YUE2_API_URL` (default `http://127.0.0.1:8791`), `YUE2_ROOT` (default `./yue2-studio`), `YUE_SERVER_URL` (default `http://127.0.0.1:18087`).
- **YuE2** is a separate optional full-song generator that must be installed manually. See `docs/YUE2-SUPERSTUDIO-GUIDE.md`. The bridge lives in `vite.config.ts` and `src/audio/yue2Superstudio.ts`.
- The studio first tries a local Whisper service at `127.0.0.1:8795/transcribe` (`/api/couch/transcribe`) for recorded voice clips. That service is external to this repo. The studio and phone remote also use the browser's speech recognition (`src/gemini/claudeBridge.ts`, `public/remote.html`).
- The optional `/api/perform/analyze` endpoint runs `scripts/analyze-perform.py`, which needs system Python with numpy and scipy, plus ffmpeg. `scripts/dj-fusion.py` needs the same for YuE2.

## Checks

Before committing app changes, all three must pass:

```powershell
npm run typecheck
npm test
npm run build
```

The test that verifies installed instrument audio is skipped in a fresh clone and runs after instrument setup. After installing samples, also run `tools/instruments/setup.ps1 -ValidateOnly`.

## Git rules

- Commit in small logical commits. Check `git status` first and commit any required new source files, including tests and fixtures.
- Push only to the private **GravitySong** repo: `https://github.com/dcasselwork123/GravitySong`.
- **Never push to osazain/disco-live-coder.** In existing clones, the `origin` remote may still point to osazain, so check `git remote -v` before pushing.
- Never commit credentials, tokens, or personal recordings.

---

## Live-jam mode

When the user talks to you during a jam session (e.g., *"give me a dark late-night Afrobeats song with a dreamy breakdown and floating gold lanterns"* or *"more bounce, add a snare build before the drop"*):

1. **ONLY edit `src/live/scene.ts`** (`LIVE_SCENE`). Do NOT touch other source files or restart Vite unless the user asks for an app feature change.
2. **Vite HMR hot-swaps your edit in ~50ms** straight to the studio & TV without reloading or killing the WebRTC stream.
3. Make **one fast edit** per turn and reply in 1–2 concise lines so the creative flow stays effortless.

### Local performance controls

- Set `STUDIO_ORIGIN` to your running studio URL for the shell examples below.
- Type or speak `save as breakdown`, `scene 2`, `undo`, `redo`, `128 bpm`, `mute bass`, `play` or `hush`. The studio tries the optional local Whisper service first, then sends an untranscribed clip to the configured composition client.
- Reducer API `saveScene`, `queueScene`, `commitScene`, `travelHistory`. Slots 1–4 are intro, verse, drop and breakdown. Custom names append. The last queued snapshot wins at the next unscheduled Strudel bar. Stopped sessions load immediately. History holds 20 edits in memory.
- Outside text fields, hold **H** to hum in the session scale or **B** to beatbox. Release to layer a 16-step loop. **M** arms one bar of count-in then one bar of MIDI note onsets or computer keys `AWSEDFTGYUJKOLP` (chromatic from C4).
- `POST /api/yue2/fusion` estimates each movement’s key and downbeat, then shifts roots by at most four semitones without changing tempo or converting major to minor. Timeline fields include `detectedKey`, `semitoneShift`, `downbeatSec` and per-bar `chords`. Uncertain harmony may be null.
- See `.agents/skills/symbolic-midi-and-theory/` for pitch spelling and MIDI clips, and `.agents/skills/audio-harmonic-analysis/` for chroma and chord matching. Keep runtime DSP dependency-free in the browser.

### Natural-Speak → Producer-Speak Translation
Translate casual vibes into real studio craft:
- **"Make it a full song / add a drop / build it up"** → Use Strudel's `arrange([4, intro], [8, verse], [4, build], [8, drop], [4, outro])` AND set `sections: [{ name: "INTRO", bars: 4 }, ...]` so the TV renders the live **Song Arrangement Timeline Bar** and the **DAW MIDI export (`.mid`)** embeds real section markers for Ableton / FL Studio / Logic Pro!
- **"Hit harder / punchier"** → Tight kick (`0.9+`), sub-bass octave movement, resonant `.lpq(4)` filter punch, contrast sparse build vs explosive drop.
- **"More bounce / pocket"** → `.swing(4)`, syncopated hats/percussion, ghost snares, offbeat bass hits.
- **"Dreamy / cinematic / lush"** → 7th/9th/11th chord voicings, `.room(0.6)`, `.delay(0.35)`, sweeping `.lpf(sine.range(500, 2800).slow(4))`, stereo `.pan(sine.range(-0.4, 0.4).slow(2))`.
- **"Drum fills / evolution"** → `.every(4, x => x.fast(2))` or `.every(8, x => x.rev())` so loops feel alive and human.
- **100% Genre-Agnostic**: Support *any* genre on earth (disco, funk, house, techno, liquid DnB, UK garage, trap, phonk, Afrobeats, amapiano, reggaeton, bossa nova, jazz, shoegaze, orchestral score, Bollywood/sitar/tabla fusion, hyperpop, ambient, metal, anything).

### Live Vocals, Singing, Rapping & Humming (Real Voice Stems!)
When the user says **"I want to record vocals for 4 bars / count me in / record my singing right now"**:
1. **Trigger a hands-free BPM-synced count-in + exact N-bar recording** directly on the studio & TV via HTTP POST (no button press needed!):
   ```powershell
   Invoke-RestMethod -Method Post -Uri "$STUDIO_ORIGIN/api/rtc/send" -ContentType 'application/json' -Body '{"to":"studio","type":"tv-cmd","cmd":"record-vocal-bars","bars":4,"countInBars":1}'
   ```
   *(The TV flashes a 4-beat countdown `4... 3... 2... 1... SING NOW!`, records exact `bars` synced to BPM, and auto-saves `public/samples/vocals/take-N.wav` + `public/samples/vocals/strudel.json`!)*
2. Check `public/samples/vocals/strudel.json` to see all recorded takes (`take-1.wav` = `vocal:0`, `take-2.wav` = `vocal:1`, etc.).
3. If your agent supports audio reading (e.g. Antigravity / Gemini Helium `read_file`), **listen directly to `public/samples/vocals/take-N.wav`** so you hear their exact pitch, vibe, words, and rhythm!
4. Include `sampleUrls: ["/samples/vocals/strudel.json"]` in `LIVE_SCENE`, then place & flip their real voice in `strudelCode` at the exact section(s) they asked for (e.g. inside the `DROP` or `VERSE` block of `arrange(...)`):
   - **Full vocal hook with studio FX:** `s("vocal:0").loopAt(4).hpf(180).room(0.55).delay(0.28).gain(0.85)`
   - **Fred again.. / Kaytranada / Daft Punk vocal chops:** `s("vocal:0").slice(8, "0 2 4 3 5 7 4 6").hpf(220).lpf(4200).room(0.5).delay(0.32).pan(sine.range(-0.3, 0.3).slow(2)).gain(0.78)`
   - **Pitched / pitched-down dark vocal texture:** `s("vocal:0").speed(0.85).lpf(1800).room(0.7).gain(0.72)`
   - **Turn their humming/singing into instruments:** Transcribe their pitch contour & rhythm from `take-N.wav` into a `note(...)` synth/bass/chord layer in key — OR layer both their real voice AND a matching synth harmony!

### Writing `LIVE_SCENE` in `src/live/scene.ts`
- `songTitle`: Evocative 2–4 word track name (shown on TV & used for `.wav` / `.mid` export filenames).
- `transcript`: What the user asked for.
- `intent`: `{ action: "compose.*", genre, key, bpm, detail }`.
- `sections`: Optional array of `{ name, bars, color? }` matching your `arrange(...)` bar counts.
- `sampleUrls`: Optional array of extra Strudel sample pack URLs (e.g. `"github:eddyflux/crate"` or custom `/samples/strudel.json`) loaded automatically before evaluation!
- `strudelCode`: Complete, valid `@strudel/web` JS (NO imports, NO markdown fences):
  - Always start with `setcpm(<bpm>/4)`.
  - Mix balance: drums `0.75–0.92`, bass `0.55–0.75`, chords `0.35–0.50`, lead/arp `0.32–0.55`.
  - For realistic instruments, use the sampled banks registered by `src/audio/instrumentLoader.ts`, for example `s("tenor_sax")` or `s("grand_piano")`. See `src/audio/instruments/` for the full catalog. Keep the attributions and licenses in `tools/instruments/manifest-*.json` when adding samples.
  - Built-in synths (`sawtooth`, `triangle`, `square`, `sine`, `supersaw`) + preloaded `dirt-samples` (`bd`, `sd`, `hh`, `cp`, `oh`, `rim`, `perc`, `casio`, `arpy`, `jazz`, `bass`, `pad`, `guitar`, `sitar`, `tabla`, `sax`, `trump`, `piano`).
- `visualCode`: Bespoke on-the-fly **Three.js** 3D world (body of `function(ctx) { ... }`, NO imports, NO external texture URLs):
  - `ctx` gives you: `THREE`, `group`, `camera`, `scene`, `colors` (`[c0, c1, c2]`), `geo(g)` & `mat(m)` (wrap all geometries/materials for auto-disposal!).
  - Return `(t, meter, pulse) => { ... }` where `meter = { low, mid, high, energy, kickPulse, beatPhase, beatIndex, currentBar, bands, bpm }` (`bands` = 24-band FFT array `0..1`).
  - Keep `<= 800` particles and `<= 80` meshes for crisp, clean 720p30 TV visuals (never cluttered!).
  - You can swap **visuals independently** at any time — editing ONLY `visualCode` (leaving `strudelCode` untouched) hot-swaps the entire 3D world in ~50ms without interrupting a single beat of music!

---

## Smart TV setup

If the user asks to put the app on their TV, read [TV-SETUP-GUIDE.md](TV-SETUP-GUIDE.md). Find the PC's LAN IP with `ipconfig` (Windows) or `ifconfig` and start `npm run dev:lan`, which binds `0.0.0.0:5173`. Open `http://<PC-LAN-IP>:5173/tv.html` on any smart TV browser, or package the native Samsung Tizen app with `npm run tv:pack -- <PC-LAN-IP>` and sideload it. Use LAN mode only when the user asks.

## Exporting to DAWs (Ableton, FL Studio, Logic Pro, Reaper)
Users can export directly from the Studio HUD or Phone Remote (`/remote.html`):
- **`● Rec WAV`**: Captures uncompressed 16-bit Stereo PCM `.wav` directly from the mastered `MasterBus`.
- **`MIDI`**: Exports a Multi-Track Standard MIDI File (`.mid`, SMF Format 1, 480 PPQ) with Tempo, 4/4 Time Signature, Section Markers, GM Drums (Ch. 10), and separate Bass / Chords / Synth tracks.
- **`.strudel`**: Exports the full editable Strudel arrangement script with header metadata.

---

## Optional YuE2 neural studio bridge

YuE2 is a separate local engine and is not required for the studio, sampled instruments, or the SoulX-Singer voice. When it is running, Vite exposes these endpoints (see [docs/YUE2-SUPERSTUDIO-GUIDE.md](docs/YUE2-SUPERSTUDIO-GUIDE.md)):

- `GET /api/yue2/health`: engine status and imported stems. `GET /api/yue2/samples` lists imported samples.
- `POST /api/yue2/import`: import raw audio bytes or JSON `{"sourcePath":"...","name":"hook-1"}`. `sourcePath` must be inside `YUE2_ROOT`. Audio is copied to `public/samples/yue2/` and registered in its `strudel.json`. Add `/samples/yue2/strudel.json` to `LIVE_SCENE.sampleUrls` and play `s("yue2:0")`.
- `/api/yue2/proxy/*`: proxy to `YUE2_API_URL`.
- `POST /api/yue2/analyze`: MixLens mix critique. `POST /api/yue2/stems`: split into `yue2_vox`, `yue2_bass`, `yue2_other`. `POST /api/yue2/transcribe`: hum transcription.
- `POST /api/yue2/fusion` (or `python scripts/dj-fusion.py <recipe.json>`): render a multi-genre fusion. For distinct genres, define one movement per genre instead of combining them in one prompt.

## Visuals

- **3D Worlds + Bidirectional 3D Spatial Typography:** `VisualStage` (`src/visuals/stage.ts` + `src/visuals/worldTypography.ts`) ALWAYS renders a real-time **UnrealBloomPass** morphing 3D world with **3D holographic kinetic typography living inside the 3D scene**. Add a `lyrics?: string[]` array to `LIVE_SCENE` so every lyric line floats, orbits, and reacts to the 3D world's palette/kicks while firing shockwave impulses back into the world's lighting, bloom, and geometry on every phrase change or live edit!
## Phone Remote (`/remote.html`)

The phone remote is a Vite multi-page TypeScript app (`remote.html` -> `src/remote/main.ts`, built alongside `index.html` and `cinema.html` via `build.rollupOptions.input`).

- **Protocol & Transport:** `src/remote/protocol.ts` defines shared command, ack, telemetry, and state types. `src/remote/relayServer.ts` powers `/api/rtc/events`, `/api/rtc/send`, and `/api/rtc/status` in `vite.config.ts`, tracking `studioOnline`, `studioSessionId`, multi-phone `clientId`s, targeted `cmd-ack` delivery, and a 20-second offline command buffer that flushes when the studio reconnects. `src/remote/transport.ts` handles exponential backoff reconnect, sleep/wake (`visibilitychange`/`online`), heartbeat watchdog, and automatic command retries; `src/stream/tvBroadcaster.ts` deduplicates retried `cmdId`s.
- **Full Desktop Parity (5 Tabs):** `playTab.ts` (Play/Pause/Hush, Undo/Redo, BPM + Tap Tempo, Master Volume, PC Mute, WebRTC Listen + iOS AirPlay, Song Sections, Favorites, WAV/MIDI/`.strudel` exports), `aiTab.ts` (text + voice prompts via Web Speech API with `/api/couch/transcribe` fallback, Antigravity/Claude backend & Direct/Creative mode toggles, local Female/Male Sing), `recordTab.ts` (22 kHz 16-bit mono PCM WAV capture via `wavEncoder.ts` + `audioCapture.ts`, uploading to `/api/vocals/save` and analyzing Instrument and Drums takes in the studio browser via `analyzeHumTake` / `analyzeBeatboxTake` with no Python `scipy`), `soundsTab.ts` (searchable 166-instrument catalog across 9 families + 5 drum kits), and `studioTab.ts` (live Strudel code editor, studio 3D quality/world & TV controls, settings, connection diagnostics, and mirrored HUD/error feed).
- **Lightweight Phone Visuals:** `src/remote/lightVisuals.ts` renders an audio-reactive 2D Canvas visualizer (capped DPR <= 1.5, 30 FPS Light / 15 FPS Minimal, pauses when hidden) driven by studio telemetry and optional WebRTC audio analyser; desktop 3D visuals remain unchanged.
