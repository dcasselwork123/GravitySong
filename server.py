"""Zero-dependency local HTTP + Antigravity CLI (gemini-helium) live backend.

DEFAULT MODE: Uses your existing local `agy` CLI login (`gemini-helium-low` by default)
so every prompt uses your EXISTING Google Antigravity quota — NO extra API keys,
NO pay-as-you-go API credits needed!

OPTIONAL MODE: Still supports a separate Gemini Developer API key via .env/modal
if you ever explicitly choose it.
"""

from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import base64
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
ROOT = Path(__file__).resolve().parent

SYSTEM_PROMPT = """You are the genre-neutral real-time music composer inside a blank-start voice music studio.
CRITICAL: Do NOT call any tools, do NOT read or write files, do NOT run commands.
Respond ONLY with raw valid JSON (no markdown fences, no commentary).

IMPORTANT: Never default to disco, Rhodes, 122 BPM, or D minor unless the user actually asks for them!
Always match the EXACT genre, tempo, key, instruments, and feel the user describes (rock, metal, blues,
country, acoustic folk, hip-hop, trap, jazz, R&B, pop, classical, ambient, lo-fi, funk, synthwave,
house, disco, punk, reggae, cinematic, etc.).

The studio starts 100% BLANK (`tracks: {}`). Always keep existing tracks intact unless asked to replace/remove them.

Return this exact JSON shape:
{
  "summary": "short 3-8 word summary of what you composed/changed",
  "transport": "play" | "stop" | "keep",
  "special": "none" | "undo" | "reset",
  "meta": { "title"?: string, "key"?: string, "bpm"?: 60..190, "swing"?: 0..0.4, "humanize"?: 0..1, "bars"?: 2|4|8, "palette"?: { "primary": "#hex", "secondary": "#hex", "accent": "#hex", "bg": "#hex" } },
  "master": { "cutoff"?: 140..18000, "resonance"?: 0.5..14, "filterType"?: "lowpass"|"highpass", "drive"?: 0..1, "crush"?: 0..1, "sidechain"?: 0..1, "reverb"?: 0..0.9, "delay"?: 0..0.7, "detune"?: 0..160, "volume"?: 0..1.1 },
  "upsertTracks": {
    "<track_name>": {
      "type": "poly" | "mono" | "drum",
      "voice": "guitar_acoustic"|"guitar_clean"|"guitar_electric"|"bass_electric"|"bass_sub"|"bass_disco"|"bass_acid"|"bass_slap"|"piano"|"rhodes"|"organ"|"strings"|"cello"|"brass"|"flute"|"bell"|"choir"|"clav"|"pad"|"pluck"|"disco_poly"|"lead_synth"|"lead_square",
      "volume": 0..1,
      "pan": -1..1,
      "muted": false,
      "solo": false,
      "fx": { "leslie"?: bool, "leslieSpeed"?: "slow"|"fast", "phaser"?: bool, "phaserDepth"?: 0..1, "drive"?: 0..1, "reverb"?: 0..0.9, "delay"?: 0..0.7, "cutoff"?: 180..16000, "detune"?: 0..150 },
      // If type === "drum":
      "kits": { "kick"?: [16 or 32 vel 0..1], "snare"?: [...], "clap"?: [...], "closedHat"?: [...], "openHat"?: [...], "conga"?: [...], "cowbell"?: [...], "shaker"?: [...], "rim"?: [...], "tom"?: [...], "crash"?: [...] },
      // If type === "poly" or "mono" (16th-note step index across bars*16, e.g. 0..63 for 4 bars):
      "events": [ { "step": 0, "notes": ["E2","B2","E3"], "dur": 4, "vel": 0.9 }, { "step": 8, "chord": "G", "dur": 4, "vel": 0.8 } ]
    }
  },
  "removeTracks": ["<track_name>", ...],
  "muteTracks": { "<track_name>": true|false },
  "soloTracks": { "<track_name>": true|false },
  "promptAction": null | {
    "type": "hum" | "sing" | "reconvert_vocal",
    "trackName": "<short_layer_name e.g. guitar_hum, bass_hum, flute_melody, ai_vocal>",
    "voice": "<best matching synth voice from list above (for hum)>",
    "modelId": "<exact RVC voice model id from availableRvcModels (for reconvert_vocal)>",
    "pitchShift": -12..12,
    "label": "Enter hum mode" | "Enter sing mode" | "Switch vocal voice",
    "volume": 0..1,
    "fx": { "leslie"?: bool, "leslieSpeed"?: "slow"|"fast", "phaser"?: bool, "drive"?: 0..1, "reverb"?: 0..0.9, "delay"?: 0..0.7, "cutoff"?: 180..16000 },
    "durationSec": 4.5..8
  }
}

Voice selection rules (CRITICAL — use REAL physical-modeling string voices, NOT generic synths!):
- Electric / rock / metal / blues / punk guitar riff or power chords → `"guitar_electric"` (use `notes` like `["E2","B2","E3"]` or single-note riffs in E2–E5!)
- Clean electric / indie / funk / surf / pop guitar → `"guitar_clean"`
- Acoustic / folk / country / fingerpicked guitar → `"guitar_acoustic"`
- Electric bass guitar (rock/indie/pop/soul/blues) → `"bass_electric"`
- 808 / hip-hop / trap sub → `"bass_sub"`
- Synth/acid/disco bass → `"bass_acid"` or `"bass_disco"` or `"bass_slap"`
- Keys/piano/ballad → `"piano"` (warm acoustic-style) or `"rhodes"` (electric piano)
- Orchestral / cinematic → `"strings"`, `"cello"`, `"brass"`, `"flute"`, `"choir"`
- Only use `"disco_poly"`, `"lead_synth"`, `"lead_square"`, or `"pluck"` when the user actually wants a synth/electronic sound!

Composition guidelines:
- Write REAL, MUSICAL, FULL-LOOP parts covering ALL `bars` (e.g. if `bars: 4`, cover steps 0..63!).
- Always set an appropriate `bpm`, `key`, `swing`, and `palette` for the requested genre when starting from a blank track (e.g. rock ~108-136 BPM, hip-hop ~84-96 BPM, ballad ~70-86 BPM, blues ~90-110 BPM, country ~100-124 BPM, funk ~105-118 BPM, house ~122-128 BPM).
- When the user says they want to hum/whistle an instrument or melody (e.g. "I want to hum some guitar", "let me hum a bassline"), set `"promptAction"` with `"type": "hum"`, `"label": "Enter hum mode"`, and pick the matching physical voice (`guitar_electric` / `guitar_clean` / `guitar_acoustic` / `bass_electric` / etc.)—do NOT invent fake placeholder notes for that track yet.
- When the user says they want to sing lyrics/vocals, set `"promptAction"` with `"type": "sing"` and `"label": "Enter sing mode"`.
- When the user wants to switch an existing recorded/RVC vocal (`type: "audio"`) to another voice or gender (e.g. "convert it to male voice", "switch to the female singer", "make the singing deeper"), return `"promptAction": { "type": "reconvert_vocal", "trackName": "<audio track name, usually ai_vocal>", "modelId": "<matching id from availableRvcModels>", "pitchShift": <0, -12, or 12 as appropriate> }` and NEVER say you cannot convert vocal gender!
- Keep `transport: "play"` whenever adding or changing music unless asked to stop."""


def load_dotenv_file(path: Path) -> None:
    if not path.exists():
        return
    try:
        for line in path.read_text(encoding="utf-8").splitlines():
            raw = line.strip()
            if not raw or raw.startswith("#") or "=" not in raw:
                continue
            k, v = raw.split("=", 1)
            key = k.strip()
            val = v.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = val
    except OSError:
        pass


load_dotenv_file(ROOT / ".env")


def find_agy_binary() -> str | None:
    found = shutil.which("agy") or shutil.which("agy.exe")
    if found:
        return found
    candidates = [
        Path.home() / "AppData" / "Local" / "agy" / "bin" / "agy.exe",
        Path.home() / ".local" / "bin" / "agy",
        Path("/usr/local/bin/agy"),
    ]
    for p in candidates:
        if p.exists():
            return str(p)
    return None


AGY_BIN = find_agy_binary()
AGY_LOCK = threading.Lock()
AGY_SESSION_ID: str | None = None
SONGS_DIR = ROOT / "saved_songs"
SONGS_DIR.mkdir(exist_ok=True)
VOCALS_DIR = ROOT / "saved_vocals"
VOCALS_DIR.mkdir(exist_ok=True)
RVC_ROOT = ROOT.parent / "rvc-engine"
RVC_MODELS_DIR = RVC_ROOT / "models"
FFMPEG_BIN = shutil.which("ffmpeg") or shutil.which("ffmpeg.exe")
RVC_LOCK = threading.Lock()


def list_rvc_models() -> list[dict]:
    models = []
    if not RVC_MODELS_DIR.exists():
        return models
    for pth in sorted(RVC_MODELS_DIR.rglob("*.pth")):
        index_matches = list(pth.parent.glob("*.index"))
        models.append(
            {
                "id": pth.stem,
                "name": pth.stem.replace("_", " ").replace("-", " "),
                "pthPath": str(pth),
                "indexPath": str(index_matches[0]) if index_matches else "",
            }
        )
    return models


def find_rvc_runner() -> dict:
    applio_dir = RVC_ROOT / "Applio"
    applio_py = applio_dir / "venv" / "Scripts" / "python.exe"
    applio_core = applio_dir / "core.py"
    if applio_py.exists() and applio_core.exists():
        return {"type": "applio", "python": str(applio_py), "core": str(applio_core), "cwd": str(applio_dir)}
    venv_py = RVC_ROOT / "venv" / "Scripts" / "python.exe"
    if venv_py.exists():
        return {"type": "rvc-python", "python": str(venv_py), "cwd": str(RVC_ROOT)}
    return {"type": "none"}


def convert_with_rvc(input_wav: Path, output_wav: Path, model_id: str, pitch_shift: int = 0) -> tuple[bool, str]:
    runner = find_rvc_runner()
    models = list_rvc_models()
    if runner["type"] == "none":
        return False, "RVC engine not installed yet (saved clean vocal audio)."
    if not models:
        return False, "No .pth voice model in rvc-engine/models/ yet (saved clean vocal audio)."

    chosen = next((m for m in models if m["id"] == model_id), models[0])
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)

    with RVC_LOCK:
        if runner["type"] == "applio":
            cmd = [
                runner["python"],
                runner["core"],
                "infer",
                "--pitch", str(int(pitch_shift)),
                "--f0-method", "rmvpe",
                "--f0-autotune",
                "--input-path", str(input_wav),
                "--output-path", str(output_wav),
                "--pth-path", chosen["pthPath"],
                "--index-path", chosen["indexPath"] or "",
            ]
        else:
            cmd = [
                runner["python"],
                "-m", "rvc_python", "cli",
                "-i", str(input_wav),
                "-o", str(output_wav),
                "-mp", chosen["pthPath"],
                "-pi", str(int(pitch_shift)),
                "-me", "rmvpe",
                "-de", "cuda:0",
            ]
            if chosen["indexPath"]:
                cmd.extend(["-ip", chosen["indexPath"]])

        proc = subprocess.run(
            cmd,
            cwd=runner["cwd"],
            capture_output=True,
            text=True,
            timeout=180,
            creationflags=creationflags,
        )
        if proc.returncode != 0 or not output_wav.exists():
            err = (proc.stderr or proc.stdout or f"exit {proc.returncode}").strip()[:240]
            return False, f"RVC conversion failed ({err}) — kept clean vocal audio."
        return True, f"Converted with RVC voice: {chosen['name']}"


def sanitize_song_id(name: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", (name or "untitled").strip().lower()).strip("-")
    return slug[:64] or "untitled"


def get_api_key() -> str:
    return (os.environ.get("GEMINI_API_KEY") or "").strip()


def get_default_model() -> str:
    if AGY_BIN:
        return (os.environ.get("ANTIGRAVITY_MODEL") or "gemini-helium-low").strip() or "gemini-helium-low"
    return (os.environ.get("GEMINI_MODEL") or "gemini-helium").strip() or "gemini-helium"


def extract_json_object(raw_text: str) -> dict:
    """Robustly parse JSON even if the model wraps it in markdown fences."""
    text = raw_text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
        text = re.sub(r"\s*```$", "", text)
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        # Fallback: find outermost { ... }
        start = text.find("{")
        end = text.rfind("}")
        if start != -1 and end > start:
            return json.loads(text[start : end + 1])
        raise


def normalize_patch_response(parsed: dict, model: str, backend: str, duration: float = 0) -> dict:
    if not isinstance(parsed, dict):
        raise RuntimeError("Model returned non-object JSON.")
    # Ensure expected keys exist
    return {
        "source": "ai",
        "backend": backend,
        "model": model,
        "durationSeconds": round(float(duration or 0), 2),
        "summary": str(parsed.get("summary") or "Updated track"),
        "transport": parsed.get("transport") or "play",
        "special": parsed.get("special") or "none",
        "meta": parsed.get("meta") if isinstance(parsed.get("meta"), dict) else {},
        "master": parsed.get("master") if isinstance(parsed.get("master"), dict) else {},
        "upsertTracks": parsed.get("upsertTracks") if isinstance(parsed.get("upsertTracks"), dict) else {},
        "removeTracks": parsed.get("removeTracks") if isinstance(parsed.get("removeTracks"), list) else [],
        "muteTracks": parsed.get("muteTracks") if isinstance(parsed.get("muteTracks"), dict) else {},
        "soloTracks": parsed.get("soloTracks") if isinstance(parsed.get("soloTracks"), dict) else {},
        "promptAction": parsed.get("promptAction") if isinstance(parsed.get("promptAction"), dict) else None,
    }


def call_agy_cli(prompt: str, state: dict, model: str) -> dict:
    global AGY_SESSION_ID
    if not AGY_BIN:
        raise RuntimeError("Antigravity CLI (agy.exe) not found on this machine.")

    with AGY_LOCK:
        is_first_turn = AGY_SESSION_ID is None
        rvc_models = [{"id": m["id"], "name": m["name"]} for m in list_rvc_models()]
        extra_ctx = f"Available RVC vocal models (availableRvcModels): {json.dumps(rvc_models)}\n" if rvc_models else ""
        if is_first_turn:
            full_prompt = (
                f"{SYSTEM_PROMPT}\n\n"
                f"{extra_ctx}"
                f"Current song JSON:\n{json.dumps(state)}\n\n"
                f'User voice prompt: "{prompt}"'
            )
        else:
            full_prompt = (
                f"Remember: NO tools, NO markdown. Return ONLY the raw JSON patch object "
                f"(summary, transport, special, meta, master, upsertTracks, removeTracks, muteTracks, soloTracks, promptAction). "
                f"You CAN switch existing audio vocals between availableRvcModels using promptAction.type='reconvert_vocal'.\n"
                f"{extra_ctx}"
                f"Current song JSON:\n{json.dumps(state)}\n\n"
                f'User voice prompt: "{prompt}"'
            )

        cmd = [
            AGY_BIN,
            "--model", model,
            "--output-format", "json",
            "--disable-slash-commands",
            "--print-timeout", "35s",
        ]
        if AGY_SESSION_ID:
            cmd.extend(["--conversation", AGY_SESSION_ID])

        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        t0 = time.perf_counter()
        proc = subprocess.run(
            cmd,
            input=full_prompt,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=40,
            creationflags=creationflags,
        )
        turn_sec = time.perf_counter() - t0

        if proc.returncode != 0:
            err_msg = (proc.stderr or proc.stdout or f"exit code {proc.returncode}").strip()[:280]
            if AGY_SESSION_ID:
                AGY_SESSION_ID = None
            raise RuntimeError(f"agy CLI error: {err_msg}")

        envelope = json.loads(proc.stdout.strip())
        if envelope.get("conversation_id"):
            AGY_SESSION_ID = envelope["conversation_id"]

        if envelope.get("status") != "SUCCESS":
            raise RuntimeError(f"agy status: {envelope.get('status')} — {str(envelope.get('error', ''))[:200]}")

        parsed = extract_json_object(envelope.get("response", "{}"))
        return normalize_patch_response(parsed, model, "agy", turn_sec)


def call_gemini_api(prompt: str, state: dict, api_key: str, model: str) -> dict:
    safe_model = urllib.parse.quote(model, safe="-_.")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{safe_model}:generateContent?key={urllib.parse.quote(api_key, safe='')}"
    payload = {
        "systemInstruction": {"parts": [{"text": SYSTEM_PROMPT}]},
        "contents": [
            {
                "role": "user",
                "parts": [
                    {
                        "text": f"Current song JSON:\n{json.dumps(state)}\n\nUser voice prompt:\n\"{prompt}\""
                    }
                ],
            }
        ],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.45,
        },
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")[:300]
        raise RuntimeError(f"Gemini API HTTP {exc.code}: {err_body}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Network error calling Gemini API: {exc.reason}") from exc

    raw_text = (
        body.get("candidates", [{}])[0]
        .get("content", {})
        .get("parts", [{}])[0]
        .get("text", "{}")
    )
    parsed = extract_json_object(raw_text)
    return normalize_patch_response(parsed, model, "api", 0)


class StudioHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _send_json(self, code: int, data: dict):
        raw = json.dumps(data).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == "/api/health":
            api_key = get_api_key()
            self._send_json(
                200,
                {
                    "ok": True,
                    "agyAvailable": bool(AGY_BIN),
                    "agyPath": AGY_BIN,
                    "sessionId": AGY_SESSION_ID,
                    "apiConfigured": bool(api_key),
                    "aiConfigured": bool(AGY_BIN or api_key),
                    "source": "agy" if AGY_BIN else ("env" if api_key else "none"),
                    "model": get_default_model(),
                },
            )
            return
        if self.path == "/api/rvc-status":
            runner = find_rvc_runner()
            models = list_rvc_models()
            self._send_json(
                200,
                {
                    "ok": True,
                    "installed": runner["type"] != "none",
                    "runner": runner["type"],
                    "ffmpeg": bool(FFMPEG_BIN),
                    "modelsDir": str(RVC_MODELS_DIR),
                    "models": [{"id": m["id"], "name": m["name"]} for m in models],
                },
            )
            return
        if self.path.startswith("/api/vocals/"):
            fname = Path(urllib.parse.unquote(self.path[len("/api/vocals/"):])).name
            target = VOCALS_DIR / fname
            if not target.exists():
                self._send_json(404, {"error": "Vocal file not found"})
                return
            raw = target.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav" if target.suffix == ".wav" else "audio/webm")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        if self.path == "/api/songs":
            songs = []
            for p in sorted(SONGS_DIR.glob("*.json"), key=lambda x: x.stat().st_mtime, reverse=True):
                try:
                    data = json.loads(p.read_text(encoding="utf-8"))
                    songs.append(
                        {
                            "id": p.stem,
                            "title": data.get("title") or p.stem,
                            "key": data.get("key") or "D minor",
                            "bpm": data.get("bpm") or 120,
                            "tracks": list((data.get("tracks") or {}).keys()),
                            "updatedAt": int(p.stat().st_mtime),
                        }
                    )
                except (OSError, json.JSONDecodeError):
                    continue
            self._send_json(200, {"songs": songs})
            return
        if self.path.startswith("/api/songs/"):
            song_id = sanitize_song_id(urllib.parse.unquote(self.path[len("/api/songs/"):]))
            target = SONGS_DIR / f"{song_id}.json"
            if not target.exists():
                self._send_json(404, {"error": "Song not found"})
                return
            try:
                data = json.loads(target.read_text(encoding="utf-8"))
                self._send_json(200, {"id": song_id, "song": data})
            except (OSError, json.JSONDecodeError) as exc:
                self._send_json(500, {"error": str(exc)})
            return
        super().do_GET()

    def do_DELETE(self):
        if self.path.startswith("/api/songs/"):
            song_id = sanitize_song_id(urllib.parse.unquote(self.path[len("/api/songs/"):]))
            target = SONGS_DIR / f"{song_id}.json"
            if target.exists():
                target.unlink()
                self._send_json(200, {"ok": True, "deleted": song_id})
            else:
                self._send_json(404, {"error": "Song not found"})
            return
        self._send_json(404, {"error": "Not found"})

    def do_POST(self):
        global AGY_SESSION_ID
        if self.path == "/api/interpret":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8"))
            except (ValueError, json.JSONDecodeError):
                self._send_json(400, {"error": "Invalid JSON request body."})
                return

            prompt = str(body.get("prompt") or "").strip()
            state = body.get("state") or {}
            model = str(body.get("model") or get_default_model()).strip() or get_default_model()
            backend = str(body.get("backend") or ("agy" if AGY_BIN else "api")).strip()
            api_key = str(body.get("apiKey") or get_api_key()).strip()

            if not prompt:
                self._send_json(400, {"error": "Missing 'prompt'."})
                return

            try:
                if backend == "agy" and AGY_BIN:
                    result = call_agy_cli(prompt, state, model)
                elif api_key:
                    result = call_gemini_api(prompt, state, api_key, model)
                else:
                    self._send_json(400, {"error": "Neither agy CLI nor GEMINI_API_KEY is available."})
                    return
                print(
                    f"[interpret] prompt={prompt!r} -> summary={result.get('summary')!r} "
                    f"upsert={list((result.get('upsertTracks') or {}).keys())} "
                    f"promptAction={(result.get('promptAction') or {}).get('type')} "
                    f"dur={result.get('durationSeconds')}s",
                    flush=True,
                )
                self._send_json(200, result)
            except Exception as exc:
                self._send_json(502, {"error": str(exc)})
            return

        if self.path == "/api/hum-to-midi":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                audio_b64 = str(body.get("audioBase64") or "")
                ext = re.sub(r"[^a-z0-9]", "", str(body.get("ext") or "webm").lower()) or "webm"
                bpm = float(body.get("bpm") or 0)
                max_steps = int(body.get("maxSteps") or 64)
                if not audio_b64:
                    self._send_json(400, {"error": "Missing audioBase64."})
                    return

                runner = find_rvc_runner()
                py_bin = runner["python"] if runner["type"] != "none" else sys.executable
                script_path = ROOT / "hum_to_midi.py"

                stamp = int(time.time() * 1000)
                raw_path = VOCALS_DIR / f"hum_{stamp}_raw.{ext}"
                norm_wav = VOCALS_DIR / f"hum_{stamp}.wav"
                raw_path.write_bytes(base64.b64decode(audio_b64))

                creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
                if FFMPEG_BIN:
                    ff = subprocess.run(
                        [FFMPEG_BIN, "-y", "-i", str(raw_path), "-ac", "1", "-ar", "22050", str(norm_wav)],
                        capture_output=True,
                        timeout=25,
                        creationflags=creationflags,
                    )
                    if ff.returncode != 0 or not norm_wav.exists():
                        self._send_json(500, {"error": "ffmpeg could not decode hum recording."})
                        return
                else:
                    norm_wav = raw_path

                t0 = time.perf_counter()
                proc = subprocess.run(
                    [py_bin, str(script_path), str(norm_wav), str(bpm), str(max_steps)],
                    capture_output=True,
                    text=True,
                    timeout=45,
                    creationflags=creationflags,
                )
                dur = round(time.perf_counter() - t0, 2)

                # Keep last hum locally (gitignored) so we can tune against real takes if needed
                try:
                    last_hum = VOCALS_DIR / "last_hum.wav"
                    if norm_wav.exists() and norm_wav != raw_path:
                        shutil.copy2(norm_wav, last_hum)
                except OSError:
                    pass

                # Clean up temp hum files right away
                for p in (raw_path, norm_wav):
                    try:
                        if p.exists():
                            p.unlink()
                    except OSError:
                        pass

                if proc.returncode != 0:
                    err = (proc.stderr or proc.stdout or f"exit {proc.returncode}").strip()[:240]
                    self._send_json(502, {"error": f"hum-to-midi failed: {err}"})
                    return

                result = json.loads(proc.stdout.strip().splitlines()[-1])
                result["durationSeconds"] = dur
                print(
                    f"[hum-to-midi] {len(result.get('notes') or [])} notes bpm={result.get('bpm')} "
                    f"(detected={result.get('detectedBpm')}) in {dur}s: "
                    f"{' '.join(n['name'] for n in (result.get('notes') or [])[:16])}",
                    flush=True,
                )
                self._send_json(200, result)
            except Exception as exc:
                self._send_json(500, {"error": str(exc)})
            return

        if self.path == "/api/vocal-convert":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                audio_b64 = str(body.get("audioBase64") or "")
                ext = re.sub(r"[^a-z0-9]", "", str(body.get("ext") or "webm").lower()) or "webm"
                model_id = str(body.get("modelId") or "").strip()
                pitch_shift = int(body.get("pitchShift") or 0)
                if not audio_b64:
                    self._send_json(400, {"error": "Missing audioBase64."})
                    return

                stamp = int(time.time() * 1000)
                raw_path = VOCALS_DIR / f"take_{stamp}_raw.{ext}"
                norm_wav = VOCALS_DIR / f"take_{stamp}_in.wav"
                out_wav = VOCALS_DIR / f"take_{stamp}_rvc.wav"
                raw_path.write_bytes(base64.b64decode(audio_b64))

                if FFMPEG_BIN:
                    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
                    ff = subprocess.run(
                        [FFMPEG_BIN, "-y", "-i", str(raw_path), "-ac", "1", "-ar", "48000", str(norm_wav)],
                        capture_output=True,
                        timeout=30,
                        creationflags=creationflags,
                    )
                    if ff.returncode != 0 or not norm_wav.exists():
                        self._send_json(500, {"error": "ffmpeg could not decode uploaded recording."})
                        return
                else:
                    norm_wav = raw_path

                converted, msg = convert_with_rvc(norm_wav, out_wav, model_id, pitch_shift)
                final_file = out_wav if converted and out_wav.exists() else norm_wav
                models = list_rvc_models()
                chosen = next((m for m in models if m["id"] == model_id), models[0] if models else None)
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "converted": converted,
                        "audioUrl": f"/api/vocals/{final_file.name}",
                        "sourceVocalUrl": f"/api/vocals/{norm_wav.name}",
                        "modelId": chosen["id"] if chosen else "",
                        "pitchShift": pitch_shift,
                        "message": msg,
                    },
                )
            except Exception as exc:
                self._send_json(500, {"error": str(exc)})
            return

        if self.path == "/api/vocal-reconvert":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                src_url = str(body.get("sourceVocalUrl") or body.get("audioUrl") or "").strip()
                model_id = str(body.get("modelId") or "").strip()
                pitch_shift = int(body.get("pitchShift") or 0)
                if not src_url:
                    self._send_json(400, {"error": "Missing sourceVocalUrl."})
                    return

                fname = Path(urllib.parse.unquote(src_url)).name
                if "_rvc" in fname:
                    base_prefix = fname.split("_rvc")[0]
                    in_candidate = VOCALS_DIR / f"{base_prefix}_in.wav"
                    if in_candidate.exists():
                        fname = in_candidate.name

                in_wav = VOCALS_DIR / fname
                if not in_wav.exists():
                    self._send_json(404, {"error": f"Original vocal take not found ({fname})."})
                    return

                stamp = int(time.time() * 1000)
                out_wav = VOCALS_DIR / f"{in_wav.stem.replace('_in','')}_rvc_{stamp}.wav"
                converted, msg = convert_with_rvc(in_wav, out_wav, model_id, pitch_shift)
                if not converted or not out_wav.exists():
                    self._send_json(502, {"error": msg})
                    return

                models = list_rvc_models()
                chosen = next((m for m in models if m["id"] == model_id), models[0] if models else None)
                print(f"[reconvert] {in_wav.name} -> {out_wav.name} model={chosen['id'] if chosen else model_id} pitch={pitch_shift}", flush=True)
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "converted": True,
                        "audioUrl": f"/api/vocals/{out_wav.name}",
                        "sourceVocalUrl": f"/api/vocals/{in_wav.name}",
                        "modelId": chosen["id"] if chosen else model_id,
                        "pitchShift": pitch_shift,
                        "message": msg,
                    },
                )
            except Exception as exc:
                self._send_json(500, {"error": str(exc)})
            return

        if self.path == "/api/songs":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                song = body.get("song")
                if not isinstance(song, dict):
                    self._send_json(400, {"error": "Missing 'song' object."})
                    return
                title = str(body.get("title") or song.get("title") or "Untitled").strip() or "Untitled"
                song["title"] = title
                song_id = sanitize_song_id(body.get("id") or title)
                target = SONGS_DIR / f"{song_id}.json"
                target.write_text(json.dumps(song, indent=2), encoding="utf-8")
                self._send_json(200, {"ok": True, "id": song_id, "title": title})
            except Exception as exc:
                self._send_json(500, {"error": str(exc)})
            return

        if self.path == "/api/new-session":
            with AGY_LOCK:
                AGY_SESSION_ID = None
            self._send_json(200, {"ok": True})
            return

        if self.path == "/api/save-env":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                api_key = str(body.get("apiKey") or "").strip()
                model = str(body.get("model") or "gemini-helium").strip() or "gemini-helium"
                if not api_key:
                    self._send_json(400, {"error": "Empty API key."})
                    return
                env_path = ROOT / ".env"
                env_path.write_text(f"GEMINI_API_KEY={api_key}\nGEMINI_MODEL={model}\n", encoding="utf-8")
                os.environ["GEMINI_API_KEY"] = api_key
                os.environ["GEMINI_MODEL"] = model
                self._send_json(200, {"ok": True, "model": model, "savedTo": ".env"})
            except Exception as exc:
                self._send_json(500, {"error": str(exc)})
            return

        self._send_json(404, {"error": "Not found"})


def main():
    handler = partial(StudioHandler, directory=str(ROOT))
    server = ThreadingHTTPServer(("127.0.0.1", PORT), handler)
    if AGY_BIN:
        print(f"Helium Disco Studio running at http://localhost:{PORT}")
        print(f"Live backend: Antigravity CLI ({AGY_BIN})")
        print(f"Default model: {get_default_model()} (uses your EXISTING Antigravity quota — NO API key needed!)")
    else:
        print(f"Helium Disco Studio running at http://localhost:{PORT}")
        print("Live backend: agy CLI not found; falling back to optional GEMINI_API_KEY mode.")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
