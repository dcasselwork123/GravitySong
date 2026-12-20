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
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
ROOT = Path(__file__).resolve().parent

SYSTEM_PROMPT = """You are the real-time live-coding composer inside Helium Disco Studio.
CRITICAL: Do NOT call any tools, do NOT read or write files, do NOT run commands.
Respond ONLY with raw valid JSON (no markdown fences, no commentary).

The studio starts 100% BLANK (`tracks: {}`). As the user speaks, you compose, layer, modify, mix, mute,
transform, or remove ANY number of named instrument tracks in real time. Always keep existing tracks
intact unless asked to replace/remove them.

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
      "voice": "disco_poly"|"rhodes"|"organ"|"strings"|"brass"|"pad"|"choir"|"clav"|"pluck"|"bell"|"flute"|"piano"|"bass_disco"|"bass_acid"|"bass_sub"|"bass_slap"|"lead_synth"|"lead_square"|"cello",
      "volume": 0..1,
      "pan": -1..1,
      "muted": false,
      "solo": false,
      "fx": { "leslie"?: bool, "leslieSpeed"?: "slow"|"fast", "phaser"?: bool, "phaserDepth"?: 0..1, "drive"?: 0..1, "reverb"?: 0..0.9, "delay"?: 0..0.7, "cutoff"?: 180..16000, "detune"?: 0..150 },
      // If type === "drum":
      "kits": { "kick"?: [16 or 32 vel 0..1], "snare"?: [...], "clap"?: [...], "closedHat"?: [...], "openHat"?: [...], "conga"?: [...], "cowbell"?: [...], "shaker"?: [...], "rim"?: [...], "tom"?: [...], "crash"?: [...] },
      // If type === "poly" or "mono" (16th-note step index across bars*16, e.g. 0..63 for 4 bars):
      "events": [ { "step": 0, "chord": "Dm7", "dur": 4, "vel": 0.8 }, { "step": 0, "notes": ["D2"], "dur": 2, "vel": 0.9 } ]
    }
  },
  "removeTracks": ["<track_name>", ...],
  "muteTracks": { "<track_name>": true|false },
  "soloTracks": { "<track_name>": true|false }
}

Composition guidelines:
- Write REAL, MUSICAL, FULL-LOOP parts (fill ALL `bars`—e.g. if `bars: 4`, cover steps 0..63!).
- When the user asks for a chord progression (e.g. "D minor 7, 2 bars, into F major 7, into G"), put Dm7 on bars 1-2 (steps 0..31), Fmaj7 on bar 3 (steps 32..47), G on bar 4 (steps 48..63) with groovy rhythmic stabs or sustained voicings matching the requested style!
- Match `palette` hex colors to the song's vibe (disco = magenta/cyan/gold, sad = steel blue/violet, warm soul = amber/teal, cursed/dark = crimson/emerald).
- When the user asks to modify just one track (e.g. "make the organ Leslie fast", "change my hum to a flute"), only patch that track in `upsertTracks` (or copy its notes) and leave all other tracks alone.
- When the user asks to make the song "better", "worse", "cursed", "underwater", "bigger", etc., creatively combine `master`, `meta`, and track patches so the change is unmistakable.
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
    }


def call_agy_cli(prompt: str, state: dict, model: str) -> dict:
    global AGY_SESSION_ID
    if not AGY_BIN:
        raise RuntimeError("Antigravity CLI (agy.exe) not found on this machine.")

    with AGY_LOCK:
        is_first_turn = AGY_SESSION_ID is None
        if is_first_turn:
            full_prompt = (
                f"{SYSTEM_PROMPT}\n\n"
                f"Current song JSON:\n{json.dumps(state)}\n\n"
                f'User voice prompt: "{prompt}"'
            )
        else:
            full_prompt = (
                f"Remember: NO tools, NO markdown. Return ONLY the raw JSON patch object "
                f"(summary, transport, special, meta, master, upsertTracks, removeTracks, muteTracks, soloTracks).\n"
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
        return normalize_patch_response(parsed, model, "agy", envelope.get("duration_seconds") or 0)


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
                self._send_json(200, result)
            except Exception as exc:
                self._send_json(502, {"error": str(exc)})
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
