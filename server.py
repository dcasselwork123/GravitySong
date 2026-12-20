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

SYSTEM_PROMPT = """You are the live-coding music producer brain of Helium Disco Studio.
CRITICAL: Do NOT call any tools, do NOT read or write files, do NOT run commands.
Translate ANY user creative request—making the song better, worse, cursed, sad, epic, lo-fi, funky,
underwater, weird, changing individual drum hits, basslines, synth waveforms, filters, distortion,
bitcrush, detune, sidechain, tempo, chords, turning anything on/off—into a SINGLE JSON object ONLY.

Respond ONLY with raw valid JSON (no markdown fences, no commentary):
{ "intents": [ ... ], "summary": "brief 3-8 word summary of what changed" }

Available actions:
- { "action": "compose.set_style", "style": "disco"|"funk"|"synthwave"|"house"|"chill"|"trap" }
- { "action": "compose.set_tempo", "bpm": 70..180 }
- { "action": "compose.set_swing", "swing": 0..0.4 }
- { "action": "compose.set_humanize", "amount": 0..1 }
- { "action": "compose.set_transpose", "semitones": -12..12 }
- { "action": "compose.set_progression", "key": "D minor", "chords": [{ "symbol": "Dm7", "bars": 2 }, ...] }
- { "action": "compose.set_drums", "drums": { "kick": [16 bits], "snare": [16 bits], "openHat": [16 bits], "closedHat": [16 bits] } }
- { "action": "compose.set_chord_pattern", "pattern": [16 bits] }
- { "action": "compose.set_bass_pattern", "pattern": [16 entries of null OR { "off": semitoneOffset, "vel": 0.4..1, "len": 0.5..3 }] }
- { "action": "compose.generate_lead", "enabled": boolean, "arpMode": "disco"|"up"|"down"|"random"|"chaos"|"sparse" }
- { "action": "drum.part", "part": "kick"|"snare"|"openHat"|"closedHat", "enabled": boolean }
- { "action": "synth.set_wave", "target": "polyWave"|"bassWave"|"leadWave", "wave": "sawtooth"|"square"|"triangle"|"sine" }
- { "action": "instrument.enable", "inst": "poly_synth"|"organ"|"bass"|"drums"|"lead", "enabled": boolean }
- { "action": "mixer.set_volume", "inst": "poly_synth"|"organ"|"bass"|"drums"|"lead", "volume": 0..1 }
- { "action": "mixer.mute", "inst": "poly_synth"|"organ"|"bass"|"drums"|"lead", "muted": boolean }
- { "action": "mixer.solo", "inst": "poly_synth"|"organ"|"bass"|"drums"|"lead" }
- { "action": "fx.leslie", "enabled": boolean, "speed": "slow"|"fast" }
- { "action": "fx.phaser", "enabled": boolean, "depth": 0..1 }
- { "action": "fx.reverb", "amount": 0..0.9 }
- { "action": "fx.delay", "amount": 0..0.7 }
- { "action": "fx.filter", "cutoff": 140..18000, "resonance": 0.5..14, "filterType": "lowpass"|"highpass" }
- { "action": "fx.drive", "amount": 0..1 }
- { "action": "fx.crush", "amount": 0..1 }
- { "action": "fx.detune", "cents": 0..160 }
- { "action": "fx.sidechain", "amount": 0..1 }
- { "action": "state.reset" }
- { "action": "state.undo" }
- { "action": "lead.clear" }
- { "action": "transport.play" }
- { "action": "transport.stop" }

Be bold and creative—combine multiple DSP, pattern, chord, waveform, and tempo intents so every prompt causes an unmistakable audible change! Always include "transport.play" when building/adding music unless asked to stop."""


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


def call_agy_cli(prompt: str, state: dict, model: str) -> dict:
    global AGY_SESSION_ID
    if not AGY_BIN:
        raise RuntimeError("Antigravity CLI (agy.exe) not found on this machine.")

    # Compact state so prompts stay tiny & ultra-fast
    compact_state = {
        "key": state.get("key"),
        "bpm": state.get("bpm"),
        "style": state.get("style"),
        "swing": state.get("swing"),
        "humanize": state.get("humanize"),
        "transpose": state.get("transpose"),
        "progression": state.get("progression"),
        "drumParts": state.get("drumParts"),
        "synth": state.get("synth"),
        "mixer": state.get("mixer"),
        "fx": state.get("fx"),
        "autoLead": state.get("autoLead"),
    }

    with AGY_LOCK:
        is_first_turn = AGY_SESSION_ID is None
        if is_first_turn:
            full_prompt = (
                f"{SYSTEM_PROMPT}\n\n"
                f"Current session state:\n{json.dumps(compact_state)}\n\n"
                f'User request: "{prompt}"'
            )
        else:
            full_prompt = (
                f"Remember: return ONLY raw valid JSON {{ \"intents\": [...], \"summary\": \"...\" }}. No tools, no markdown.\n"
                f"Current state:\n{json.dumps(compact_state)}\n\n"
                f'User request: "{prompt}"'
            )

        cmd = [
            AGY_BIN,
            "--model", model,
            "--output-format", "json",
            "--disable-slash-commands",
            "--print-timeout", "25s",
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
            timeout=30,
            creationflags=creationflags,
        )

        if proc.returncode != 0:
            err_msg = (proc.stderr or proc.stdout or f"exit code {proc.returncode}").strip()[:280]
            # If resuming conversation failed, clear session so next prompt starts fresh
            if AGY_SESSION_ID:
                AGY_SESSION_ID = None
            raise RuntimeError(f"agy CLI error: {err_msg}")

        envelope = json.loads(proc.stdout.strip())
        if envelope.get("conversation_id"):
            AGY_SESSION_ID = envelope["conversation_id"]

        if envelope.get("status") != "SUCCESS":
            raise RuntimeError(f"agy status: {envelope.get('status')} — {str(envelope.get('error', ''))[:200]}")

        parsed = extract_json_object(envelope.get("response", "{}"))
        if not isinstance(parsed.get("intents"), list):
            raise RuntimeError("Model response did not include an 'intents' array.")

        return {
            "source": "ai",
            "backend": "agy",
            "model": model,
            "durationSeconds": round(float(envelope.get("duration_seconds") or 0), 2),
            "intents": parsed["intents"],
            "summary": parsed.get("summary") or f"Applied {len(parsed['intents'])} intent(s)",
        }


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
                        "text": f"Current session state:\n{json.dumps(state)}\n\nUser request:\n\"{prompt}\""
                    }
                ],
            }
        ],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.35,
        },
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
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
    if not isinstance(parsed.get("intents"), list):
        raise RuntimeError("Gemini returned unexpected JSON without an 'intents' array.")
    return {
        "source": "ai",
        "backend": "api",
        "model": model,
        "intents": parsed["intents"],
        "summary": parsed.get("summary") or f"Applied {len(parsed['intents'])} AI intent(s)",
    }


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
        super().do_GET()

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
