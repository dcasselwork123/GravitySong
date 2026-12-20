// Pure voice-first live song builder powered by Gemini Helium (Antigravity quota via agy CLI).
// Always starts 100% BLANK (tracks: {}). Every voice command composes, layers, mutates,
// mutes, or removes any named track in real time — and Export WAV renders true 48kHz stereo audio.

import { LiveTrackEngine } from "./liveTrackEngine.js";
import { VoiceCommandController, HumRecorder } from "./voiceEngine.js";
import { NeonTunnelVisualizer } from "./visualizer.js";
import { midiToName } from "./musicTheory.js";

function createBlankSong() {
  return {
    title: "Blank Session",
    key: "auto",
    bpm: 110,
    swing: 0.0,
    humanize: 0.04,
    bars: 4,
    palette: {
      primary: "#ff4fd8",
      secondary: "#2cf2ff",
      accent: "#ffbe4f",
      bg: "#12061c"
    },
    master: {
      cutoff: 18000,
      resonance: 0.8,
      filterType: "lowpass",
      drive: 0,
      crush: 0,
      sidechain: 0,
      reverb: 0.14,
      delay: 0.06,
      detune: 0,
      volume: 0.88
    },
    tracks: {}
  };
}

let song = createBlankSong();
const undoStack = [];
let model = localStorage.getItem("helium_voice_model") || "gemini-helium-low";
let exportLoops = parseInt(localStorage.getItem("helium_export_loops") || "2", 10) || 2;
let rvcModelId = localStorage.getItem("helium_rvc_model") || "";
let rvcPitch = parseInt(localStorage.getItem("helium_rvc_pitch") || "0", 10) || 0;
let vocalRecorder = null;
let vocalStream = null;
let vocalChunks = [];
let vocalStopTimer = null;
let pendingHumSpec = null; // voice-requested instrument target for the next hum capture
let pendingAction = null;  // active promptAction CTA button data
let humRec = null;
let humRecStream = null;
let humRecChunks = [];
let humRecStopTimer = null;
let humMeterCtx = null;
let humMeterRaf = null;
let humStartMs = 0;
let humDurSec = 5.0;
const sessionStart = performance.now();
let currentStep = 0;

function pushUndo() {
  undoStack.push(JSON.parse(JSON.stringify(song)));
  if (undoStack.length > 25) undoStack.shift();
}

const $ = (id) => document.getElementById(id);

const els = {
  songTitle: $("song-title"),
  hudMeta: $("hud-meta"),
  btnPlay: $("btn-play"),
  btnUndo: $("btn-undo"),
  btnReset: $("btn-reset"),
  btnSaveSong: $("btn-save-song"),
  btnLibrary: $("btn-library"),
  btnExportWav: $("btn-export-wav"),
  libraryModal: $("library-modal"),
  inputSaveName: $("input-save-name"),
  songsList: $("songs-list"),
  btnExportJson: $("btn-export-json"),
  singIcon: $("sing-icon"),
  singLabel: $("sing-label"),
  inputRvcModel: $("input-rvc-model"),
  inputRvcPitch: $("input-rvc-pitch"),
  rvcStatusNote: $("rvc-status-note"),
  btnToggleType: $("btn-toggle-type"),
  btnSettings: $("btn-settings"),
  layerPills: $("layer-pills"),
  sessionHeader: $("session-header"),
  jsonStream: $("json-stream"),
  humHud: $("hum-hud"),
  humTimer: $("hum-timer"),
  humNote: $("hum-note"),
  humFreq: $("hum-freq"),
  humCents: $("hum-cents-indicator"),
  humLevel: $("hum-level-fill"),
  humFrames: $("hum-frames"),
  btnHum: $("btn-hum"),
  humLabel: $("hum-label"),
  micDial: $("btn-mic-dial"),
  dialLabel: $("dial-label"),
  thinkingPill: $("thinking-pill"),
  thinkingText: $("thinking-text"),
  actionPrompt: $("action-prompt"),
  btnActionPrompt: $("btn-action-prompt"),
  actionPromptIcon: $("action-prompt-icon"),
  actionPromptLabel: $("action-prompt-label"),
  actionPromptSub: $("action-prompt-sub"),
  btnActionDismiss: $("btn-action-dismiss"),
  liveTranscript: $("live-transcript"),
  typeDrawer: $("type-drawer"),
  promptInput: $("prompt-input"),
  settingsModal: $("settings-modal"),
  backendStatus: $("backend-status"),
  inputModel: $("input-model"),
  inputLoops: $("input-loops")
};

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function logStream(event, transcript, detail = "") {
  const t = ((performance.now() - sessionStart) / 1000).toFixed(2) + "s";
  const line = document.createElement("div");
  line.className = "stream-line";
  line.innerHTML =
    `<span class="t">t: ${t}</span> "${escapeHtml(event)}" ` +
    (transcript ? `<span class="tr">"${escapeHtml(transcript)}"</span>` : "") +
    (detail ? `<br/><span class="act">→ ${escapeHtml(detail)}</span>` : "");
  els.jsonStream.appendChild(line);
  while (els.jsonStream.children.length > 10) {
    els.jsonStream.removeChild(els.jsonStream.firstChild);
  }
}

// --- Unlimited-Layer Web Audio Engine ---
const engine = new LiveTrackEngine(
  () => song,
  (step) => { currentStep = step; }
);

// --- Full-Bleed 3D Neon Tunnel Visualizer ---
const visualizer = new NeonTunnelVisualizer(
  $("visualizer"),
  () => song,
  () => ({
    ...engine.getAudioData(),
    meters: engine.meters,
    isPlaying: engine.isPlaying
  })
);
visualizer.start();

function animMeters() {
  engine.decayMeters();
  requestAnimationFrame(animMeters);
}
requestAnimationFrame(animMeters);

// --- Update Minimal Floating HUD ---
function renderHud() {
  const trackNames = Object.keys(song.tracks || {});
  const hasTracks = trackNames.length > 0;

  els.songTitle.textContent = song.title || (hasTracks ? "Untitled Track" : "Blank Session");
  els.hudMeta.textContent = hasTracks
    ? `${song.key} · ${song.bpm} bpm · ${trackNames.length} layer${trackNames.length > 1 ? "s" : ""}`
    : "waiting for voice";

  els.sessionHeader.textContent = hasTracks
    ? `session: "${song.key}"  bpm: ${song.bpm}  bars: ${song.bars}  layers: ${trackNames.length}`
    : `session: "blank"  tracks: 0`;

  els.btnPlay.classList.toggle("hidden", !hasTracks);
  els.btnPlay.textContent = engine.isPlaying ? "❚❚" : "▶";
  els.btnUndo.classList.toggle("hidden", undoStack.length === 0);
  els.btnReset.classList.toggle("hidden", !hasTracks);
  els.btnSaveSong.classList.toggle("hidden", !hasTracks);
  els.btnExportWav.classList.toggle("hidden", !hasTracks);

  // Minimal floating track pills (tap to quick-mute/unmute if desired)
  els.layerPills.innerHTML = "";
  for (const name of trackNames) {
    const tr = song.tracks[name];
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = `layer-pill ${tr.muted ? "muted" : ""}`;
    pill.innerHTML = `<span class="lp-dot"></span>${escapeHtml(name)}`;
    pill.title = `${tr.voice || tr.type} — click to ${tr.muted ? "unmute" : "mute"}`;
    pill.addEventListener("click", () => {
      tr.muted = !tr.muted;
      engine.syncGraph();
      renderHud();
    });
    els.layerPills.appendChild(pill);
  }
}

// --- Apply AI Composer Patch Seamlessly Without Stopping Music ---
function applyPatch(patch) {
  if (patch.special === "undo") {
    if (undoStack.length > 0) {
      song = undoStack.pop();
      engine.syncGraph();
      if (Object.keys(song.tracks).length === 0) engine.stop();
    }
    return;
  }
  if (patch.special === "reset") {
    pushUndo();
    engine.stop();
    engine.resetPosition();
    song = createBlankSong();
    engine.syncGraph();
    return;
  }

  pushUndo();

  if (patch.meta && typeof patch.meta === "object") {
    for (const [k, v] of Object.entries(patch.meta)) {
      if (v !== undefined && v !== null) song[k] = v;
    }
  }
  if (patch.master && typeof patch.master === "object") {
    song.master = { ...song.master, ...patch.master };
  }
  if (patch.upsertTracks && typeof patch.upsertTracks === "object") {
    for (const [name, tr] of Object.entries(patch.upsertTracks)) {
      if (!tr || typeof tr !== "object") continue;
      song.tracks[name] = song.tracks[name]
        ? { ...song.tracks[name], ...tr, fx: { ...(song.tracks[name].fx || {}), ...(tr.fx || {}) } }
        : tr;
    }
  }
  if (Array.isArray(patch.removeTracks)) {
    for (const name of patch.removeTracks) delete song.tracks[name];
  }
  if (patch.muteTracks && typeof patch.muteTracks === "object") {
    for (const [name, muted] of Object.entries(patch.muteTracks)) {
      if (song.tracks[name]) song.tracks[name].muted = Boolean(muted);
    }
  }
  if (patch.soloTracks && typeof patch.soloTracks === "object") {
    for (const [name, solo] of Object.entries(patch.soloTracks)) {
      if (song.tracks[name]) song.tracks[name].solo = Boolean(solo);
    }
  }

  engine.ensureContext();
  engine.syncGraph();

  const hasTracks = Object.keys(song.tracks).length > 0;
  if (patch.transport === "stop" || !hasTracks) {
    engine.stop();
  } else if (patch.transport === "play" && hasTracks) {
    engine.start();
  }
  visualizer.spawnBurst("prompt");
}

async function reconvertExistingVocal(action) {
  const audioTrackNames = Object.keys(song.tracks || {}).filter((k) => song.tracks[k]?.type === "audio");
  const trackName = (action.trackName && song.tracks[action.trackName]?.type === "audio")
    ? action.trackName
    : (audioTrackNames[0] || "ai_vocal");
  const track = song.tracks[trackName];
  if (!track || (!track.sourceVocalUrl && !track.audioUrl)) {
    els.liveTranscript.textContent = "No recorded vocal found yet — tap SING first!";
    return;
  }

  const targetModel = action.modelId || rvcModelId || "";
  const pitch = typeof action.pitchShift === "number" ? action.pitchShift : rvcPitch;

  els.thinkingPill.classList.remove("hidden");
  els.thinkingText.textContent = `Switching vocal → ${targetModel || "RVC voice"}…`;
  els.liveTranscript.textContent = `Converting “${trackName}” to ${targetModel || "new voice"}…`;
  logStream("rvc.reconvert", "", `${trackName} → ${targetModel || "default"} (pitch ${pitch})`);

  try {
    const res = await fetch("/api/vocal-reconvert", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sourceVocalUrl: track.sourceVocalUrl || track.audioUrl,
        audioUrl: track.audioUrl,
        modelId: targetModel,
        pitchShift: pitch
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    pushUndo();
    track.audioUrl = data.audioUrl;
    track.sourceVocalUrl = data.sourceVocalUrl;
    track.rvcModelId = data.modelId;
    track.voice = "rvc_vocal";
    rvcModelId = data.modelId || rvcModelId;
    localStorage.setItem("helium_rvc_model", rvcModelId);

    await engine.loadAudioBuffer(data.audioUrl);
    engine.syncGraph();
    if (!engine.isPlaying) engine.start();
    visualizer.spawnBurst("lead");
    logStream("rvc.converted", "", data.message);
    els.liveTranscript.textContent = data.message;
    renderHud();
  } catch (err) {
    logStream("rvc.error", "", err.message);
    els.liveTranscript.textContent = `Voice swap error: ${err.message}`;
  } finally {
    els.thinkingPill.classList.add("hidden");
  }
}

function showActionPrompt(action) {
  if (!action || !action.type) return;
  pendingAction = action;
  const isSing = action.type === "sing";
  els.actionPromptIcon.textContent = isSing ? "♪" : "∿";
  els.actionPromptLabel.textContent = action.label || (isSing ? "Enter sing mode" : "Enter hum mode");
  const sub = isSing
    ? (rvcModelId ? rvcModelId.replace(/[_-]+/g, " ") : "vocal")
    : (action.voice || action.trackName || "lead_synth").replace(/_/g, " ");
  els.actionPromptSub.textContent = sub;
  els.actionPromptSub.classList.toggle("hidden", !sub);
  els.actionPrompt.classList.remove("hidden");
}

function hideActionPrompt() {
  pendingAction = null;
  els.actionPrompt.classList.add("hidden");
}

function applyCapturedHumNotes(notes, spec, detectedBpm = null) {
  if (!notes || notes.length === 0) {
    els.liveTranscript.textContent = "Didn't catch a clear hum — try again closer to the mic!";
    return;
  }

  const isBlank = Object.keys(song.tracks || {}).length === 0;
  if (isBlank && detectedBpm && detectedBpm >= 70 && detectedBpm <= 180) {
    song.bpm = detectedBpm;
  }

  const trackName = (spec?.trackName || "hum_melody").replace(/[^a-zA-Z0-9_]/g, "_").toLowerCase() || "hum_melody";
  const voiceName = spec?.voice || "lead_synth";
  const isBass = voiceName.startsWith("bass");
  const isCello = voiceName === "cello";
  const isGuitar = voiceName.startsWith("guitar");
  const fx = spec?.fx || (isGuitar ? { reverb: 0.1, delay: 0, drive: 0 } : { reverb: 0.22, delay: 0.08 });
  const vol = typeof spec?.volume === "number" ? Math.max(0.2, Math.min(1, spec.volume)) : 0.85;

  const isLead = voiceName.startsWith("lead") || voiceName === "flute" || voiceName === "bell" || voiceName === "pluck";
  // Compute ONE uniform octave shift for the entire melody so intervals NEVER flip upside down!
  const sortedMidis = notes.map((n) => n.midi).sort((a, b) => a - b);
  const medMidi = sortedMidis[Math.floor(sortedMidis.length / 2)] || 60;
  let octaveShift = 0;
  if (isBass) {
    while (medMidi + octaveShift > 50) octaveShift -= 12;
    while (medMidi + octaveShift < 34) octaveShift += 12;
  } else if (isCello) {
    while (medMidi + octaveShift > 62) octaveShift -= 12;
    while (medMidi + octaveShift < 44) octaveShift += 12;
  } else if (isGuitar) {
    while (medMidi + octaveShift > 68) octaveShift -= 12;
    while (medMidi + octaveShift < 50) octaveShift += 12;
  } else if (isLead) {
    while (medMidi + octaveShift < 60) octaveShift += 12;
    while (medMidi + octaveShift > 78) octaveShift -= 12;
  }

  const mappedEvents = notes.map((n) => {
    const m = Math.max(28, Math.min(92, n.midi + octaveShift));
    return {
      step: n.step,
      notes: [midiToName(m)],
      dur: Math.max(1, n.lenSteps || 2),
      vel: 0.88
    };
  });

  pushUndo();
  song.tracks[trackName] = {
    type: "mono",
    voice: voiceName,
    volume: vol,
    pan: 0,
    muted: false,
    solo: false,
    fx,
    events: mappedEvents
  };

  engine.ensureContext();
  engine.syncGraph();
  engine.start();
  visualizer.spawnBurst("lead");
  const noteList = mappedEvents.map((e) => e.notes[0]).join(" ");
  const bpmNote = isBlank && detectedBpm ? ` @ ${detectedBpm}bpm` : "";
  const msg = `"${trackName}" (${voiceName}${bpmNote}): ${noteList}`;
  logStream("hum.pyin", "", msg);
  els.liveTranscript.textContent = spec
    ? `Added ${trackName.replace(/_/g, " ")} (${voiceName}): ${noteList}`
    : `${msg}`;
  renderHud();
}

function stopHighAccuracyHum() {
  clearTimeout(humRecStopTimer);
  if (humMeterRaf) { cancelAnimationFrame(humMeterRaf); humMeterRaf = null; }
  if (humRec && humRec.state !== "inactive") {
    humRec.stop();
  }
}

async function startHumWithSpec(spec = null) {
  engine.ensureContext();
  if (humRec && humRec.state !== "inactive") { stopHighAccuracyHum(); return; }
  if (humRecorder.active) { humRecorder.stop(); return; }
  if (voice.listening) voice.stop();
  hideActionPrompt();

  // If MediaRecorder is available, use studio-grade server-side librosa pYIN (Viterbi-smoothed)!
  if (!window.MediaRecorder) {
    pendingHumSpec = spec;
    engine.setDuck(true);
    els.btnHum.classList.add("active");
    els.humLabel.textContent = "STOP";
    els.humHud.classList.remove("hidden");
    humRecorder.start(Math.max(3.5, Math.min(8, Number(spec?.durationSec) || 5.0)));
    return;
  }

  // Create/resume metering AudioContext synchronously inside tap gesture (iOS Safari safe!)
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!humMeterCtx) humMeterCtx = new AC();
  try { humMeterCtx.resume(); } catch {}

  try {
    humRecStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true }
    });
  } catch {
    els.liveTranscript.textContent = "Microphone access denied — enable mic to hum!";
    return;
  }

  if (humMeterCtx.state === "suspended") {
    try { await humMeterCtx.resume(); } catch {}
  }

  const targetSpec = spec;
  humDurSec = Math.max(3.5, Math.min(8, Number(spec?.durationSec) || 5.0));
  humStartMs = performance.now();
  const targetLabel = spec?.trackName ? spec.trackName.replace(/_/g, " ") : "melody";

  // Live level bar + countdown timer
  const srcNode = humMeterCtx.createMediaStreamSource(humRecStream);
  const meterAn = humMeterCtx.createAnalyser();
  meterAn.fftSize = 512;
  const silent = humMeterCtx.createGain();
  silent.gain.value = 0;
  srcNode.connect(meterAn);
  meterAn.connect(silent);
  silent.connect(humMeterCtx.destination);
  const meterBuf = new Float32Array(meterAn.fftSize);

  const tickMeter = () => {
    if (!humRec || humRec.state === "inactive") return;
    const elapsed = (performance.now() - humStartMs) / 1000;
    els.humTimer.textContent = `${Math.max(0, humDurSec - elapsed).toFixed(1)}s`;
    meterAn.getFloatTimeDomainData(meterBuf);
    let sum = 0;
    for (let i = 0; i < meterBuf.length; i++) sum += meterBuf[i] * meterBuf[i];
    const rms = Math.sqrt(sum / meterBuf.length);
    if (els.humLevel) els.humLevel.style.width = `${Math.min(100, Math.round(rms * 580))}%`;
    humMeterRaf = requestAnimationFrame(tickMeter);
  };

  const mimeCandidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  const chosenMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) || "";
  humRecChunks = [];
  humRec = chosenMime ? new MediaRecorder(humRecStream, { mimeType: chosenMime }) : new MediaRecorder(humRecStream);

  humRec.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) humRecChunks.push(ev.data);
  };

  humRec.onstop = async () => {
    clearTimeout(humRecStopTimer);
    if (humMeterRaf) { cancelAnimationFrame(humMeterRaf); humMeterRaf = null; }
    engine.setDuck(false);
    els.btnHum.classList.remove("active");
    els.humLabel.textContent = "HUM";
    els.humHud.classList.add("hidden");

    try { srcNode.disconnect(); meterAn.disconnect(); silent.disconnect(); } catch {}
    if (humRecStream) {
      humRecStream.getTracks().forEach((t) => t.stop());
      humRecStream = null;
    }

    const mime = humRec.mimeType || chosenMime || "audio/webm";
    const ext = mime.includes("mp4") ? "mp4" : "webm";
    const blob = new Blob(humRecChunks, { type: mime });
    humRec = null;

    if (blob.size < 600) {
      els.liveTranscript.textContent = "Recording too short — hum a phrase and tap STOP!";
      return;
    }

    els.thinkingPill.classList.remove("hidden");
    els.thinkingText.textContent = "Extracting exact melody (pYIN)…";
    els.liveTranscript.textContent = "Analyzing exact pitches & rhythm on PC…";

    try {
      const audioBase64 = await blobToBase64(blob);
      const isBlank = Object.keys(song.tracks || {}).length === 0;
      const res = await fetch("/api/hum-to-midi", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          audioBase64,
          ext,
          bpm: isBlank ? 0 : (song.bpm || 0),
          maxSteps: Math.max(16, (song.bars || 4) * 16)
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      applyCapturedHumNotes(data.notes || [], targetSpec, data.detectedBpm || null);
    } catch (err) {
      logStream("hum.error", "", err.message);
      els.liveTranscript.textContent = `Hum analysis error: ${err.message}`;
    } finally {
      els.thinkingPill.classList.add("hidden");
    }
  };

  engine.setDuck(true);
  els.btnHum.classList.add("active");
  els.humLabel.textContent = "STOP";
  els.humNote.textContent = "REC";
  els.humFreq.textContent = "48 kHz studio";
  if (els.humLevel) els.humLevel.style.width = "0%";
  if (els.humFrames) els.humFrames.textContent = `hum your ${targetLabel} — tap STOP when done`;
  els.humHud.classList.remove("hidden");

  humRec.start();
  humMeterRaf = requestAnimationFrame(tickMeter);
  humRecStopTimer = setTimeout(stopHighAccuracyHum, humDurSec * 1000);
}

// --- Send Voice Prompt to Gemini Helium (Antigravity quota via server.py) ---
let pendingQueue = [];
let busy = false;

async function processCommand(text, source = "voice") {
  const clean = text.trim();
  if (!clean) return;

  if (busy) {
    pendingQueue.push({ text: clean, source });
    return;
  }

  busy = true;
  els.micDial.classList.add("thinking");
  els.dialLabel.textContent = "COMPOSING";
  els.thinkingPill.classList.remove("hidden");
  els.thinkingText.textContent = `“${clean}”`;
  els.liveTranscript.textContent = `“${clean}”`;
  logStream(source === "voice" ? "voice.prompt" : "prompt", clean);

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 32000);
    const res = await fetch("/api/interpret", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: clean, state: song, backend: "agy", model }),
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    applyPatch(data);
    const added = Object.keys(data.upsertTracks || {});
    const removed = data.removeTracks || [];
    const detail = `${data.summary}${data.durationSeconds ? ` (${data.durationSeconds}s)` : ""}` +
      (added.length ? ` [ +${added.join(", ")} ]` : "") +
      (removed.length ? ` [ -${removed.join(", ")} ]` : "");
    logStream("helium.compose", "", detail);
    els.liveTranscript.textContent = data.summary;
    if (data.promptAction) {
      if (data.promptAction.type === "reconvert_vocal") {
        reconvertExistingVocal(data.promptAction);
      } else if (data.promptAction.type === "hum" || data.promptAction.type === "sing") {
        showActionPrompt(data.promptAction);
      }
    }
  } catch (err) {
    const msg = err.name === "AbortError" ? "Timed out waiting for Gemini — try tapping SPEAK again!" : err.message;
    logStream("error", "", msg);
    els.liveTranscript.textContent = msg;
  } finally {
    busy = false;
    els.micDial.classList.remove("thinking");
    els.dialLabel.textContent = voice.listening ? "LISTENING" : "SPEAK";
    els.thinkingPill.classList.add("hidden");
    renderHud();
    if (pendingQueue.length > 0) {
      const next = pendingQueue.shift();
      processCommand(next.text, next.source);
    }
  }
}

// --- Voice Command Listener ---
const voice = new VoiceCommandController({
  onTranscript: (text) => processCommand(text, "voice"),
  onInterim: (text) => {
    if (!busy) els.liveTranscript.textContent = `${text}…`;
  },
  onStatus: (listening) => {
    // Duck music softly while mic listens so phone mic hears your voice cleanly over drums!
    engine.setDuck(listening);
    els.micDial.classList.toggle("listening", listening);
    if (!busy) els.dialLabel.textContent = listening ? "LISTENING" : "SPEAK";
    if (listening && Object.keys(song.tracks).length === 0) {
      els.liveTranscript.textContent = "Listening… try any genre: rock guitar riff, lo-fi piano, hip-hop beat, acoustic folk…";
    } else if (!listening && !busy && Object.keys(song.tracks).length > 0 && voice.isIOS) {
      els.liveTranscript.textContent = "Tap SPEAK to add or change the next layer";
    }
  },
  onError: (msg) => {
    engine.setDuck(false);
    els.liveTranscript.textContent = msg;
    logStream("voice.error", "", msg);
  }
});

// --- Hum / Sing Pitch Capture → Adds `tracks.hum_melody`! ---
const humRecorder = new HumRecorder({
  getKey: () => (song.key && song.key !== "auto" ? song.key : "C major"),
  getBpm: () => song.bpm || 110,
  getBars: () => song.bars || 4,
  isBlank: () => Object.keys(song.tracks || {}).length === 0 || song.key === "auto",
  onFrame: ({ elapsed, duration, freq, rms, noteName, cents, sampleCount }) => {
    els.humTimer.textContent = `${Math.max(0, duration - elapsed).toFixed(1)}s`;
    els.humNote.textContent = noteName;
    els.humFreq.textContent = freq > 0 ? `${Math.round(freq)} Hz` : "0 Hz";
    els.humCents.style.left = `${Math.max(5, Math.min(95, 50 + cents * 0.9))}%`;
    if (els.humLevel) {
      els.humLevel.style.width = `${Math.min(100, Math.round((rms || 0) * 650))}%`;
    }
    if (els.humFrames) {
      els.humFrames.textContent = sampleCount > 0 ? `${sampleCount} pitch frames captured` : "hum louder or closer to mic…";
    }
  },
  onComplete: (notes) => {
    try {
      engine.setDuck(false);
      els.btnHum.classList.remove("active");
      els.humLabel.textContent = "HUM";
      els.humHud.classList.add("hidden");

      if (notes.length === 0) {
        pendingHumSpec = null;
        els.liveTranscript.textContent = "Didn't catch a clear hum — try again closer to the mic!";
        return;
      }

      const spec = pendingHumSpec;
      pendingHumSpec = null;
      const trackName = (spec?.trackName || "hum_melody").replace(/[^a-zA-Z0-9_]/g, "_").toLowerCase() || "hum_melody";
      const voiceName = spec?.voice || "lead_synth";
      const isBass = voiceName.startsWith("bass");
      const isCello = voiceName === "cello";
      const isGuitar = voiceName.startsWith("guitar");
      const fx = spec?.fx || (isGuitar ? { reverb: 0.1, delay: 0, drive: 0 } : { reverb: 0.22, delay: 0.08 });
      const vol = typeof spec?.volume === "number" ? Math.max(0.2, Math.min(1, spec.volume)) : 0.85;

      const mappedEvents = notes.map((n) => {
        let m = n.midi;
        if (isBass) {
          while (m > 55) m -= 12;
          while (m < 36) m += 12;
        } else if (isCello) {
          while (m > 67) m -= 12;
          while (m < 45) m += 12;
        } else if (isGuitar) {
          while (m > 74) m -= 12;
          while (m < 48) m += 12;
        }
        return {
          step: n.step,
          notes: [midiToName(m)],
          dur: Math.max(1, n.lenSteps || 2),
          vel: 0.88
        };
      });

      pushUndo();
      song.tracks[trackName] = {
        type: "mono",
        voice: voiceName,
        volume: vol,
        pan: 0,
        muted: false,
        solo: false,
        fx,
        events: mappedEvents
      };

      engine.ensureContext();
      engine.syncGraph();
      engine.start();
      visualizer.spawnBurst("lead");
      const noteList = mappedEvents.map((e) => e.notes[0]).join(" ");
      const msg = `"${trackName}" (${voiceName}): ${noteList}`;
      logStream("hum.capture", "", msg);
      els.liveTranscript.textContent = spec
        ? `Added ${trackName.replace(/_/g, " ")} (${voiceName}): ${noteList}`
        : `${msg}`;
      renderHud();
    } catch (err) {
      logStream("hum.error", "", err.message);
      els.liveTranscript.textContent = `Hum error: ${err.message}`;
    } finally {
      pendingHumSpec = null;
      engine.setDuck(false);
    }
  },
  onError: (msg) => {
    engine.setDuck(false);
    els.btnHum.classList.remove("active");
    els.humLabel.textContent = "HUM";
    els.humHud.classList.add("hidden");
    els.liveTranscript.textContent = msg;
  }
});

// --- UI Events ---
els.micDial.addEventListener("click", () => {
  engine.ensureContext();
  if (humRecorder.active) humRecorder.stop();
  voice.toggle();
});

els.btnHum.addEventListener("click", () => startHumWithSpec(null));

els.btnActionPrompt.addEventListener("click", () => {
  const act = pendingAction;
  if (!act) return;
  if (act.type === "sing") {
    hideActionPrompt();
    toggleVocalRecording();
  } else {
    startHumWithSpec(act);
  }
});

els.btnActionDismiss.addEventListener("click", hideActionPrompt);

els.btnPlay.addEventListener("click", () => {
  if (engine.isPlaying) engine.stop();
  else if (Object.keys(song.tracks).length > 0) engine.start();
  renderHud();
});

els.btnUndo.addEventListener("click", () => {
  if (undoStack.length === 0) return;
  song = undoStack.pop();
  engine.syncGraph();
  if (Object.keys(song.tracks).length === 0) engine.stop();
  logStream("session.undo", "", "Reverted last step");
  renderHud();
});

els.btnReset.addEventListener("click", () => {
  pushUndo();
  engine.stop();
  engine.resetPosition();
  song = createBlankSong();
  engine.syncGraph();
  logStream("session.reset", "", "Cleared back to blank");
  els.liveTranscript.textContent = "Blank canvas — tap the dial and speak!";
  renderHud();
});

// True 48kHz 16-bit Stereo WAV Export
els.btnExportWav.addEventListener("click", async () => {
  try {
    const prevText = els.btnExportWav.textContent;
    els.btnExportWav.textContent = "Rendering…";
    els.btnExportWav.disabled = true;
    const blob = await engine.exportWav(exportLoops);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    const slug = (song.title || "helium-track").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    a.download = `${slug || "helium-track"}-${song.bpm}bpm.wav`;
    a.click();
    URL.revokeObjectURL(a.href);
    logStream("export.wav", "", `Rendered ${exportLoops}× loop @ 48kHz stereo`);
    els.liveTranscript.textContent = `Exported ${a.download}!`;
    els.btnExportWav.textContent = prevText;
    els.btnExportWav.disabled = false;
  } catch (err) {
    els.liveTranscript.textContent = err.message;
    els.btnExportWav.textContent = "↓ WAV";
    els.btnExportWav.disabled = false;
  }
});

// --- Real Singing Recorder → Local RVC Voice Conversion (/api/vocal-convert) ---
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const s = String(reader.result || "");
      const idx = s.indexOf(",");
      resolve(idx >= 0 ? s.slice(idx + 1) : s);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function stopVocalRecording() {
  clearTimeout(vocalStopTimer);
  if (vocalRecorder && vocalRecorder.state !== "inactive") {
    vocalRecorder.stop();
  }
}

async function toggleVocalRecording() {
  engine.ensureContext();
  if (vocalRecorder && vocalRecorder.state !== "inactive") {
    stopVocalRecording();
    return;
  }
  if (voice.listening) voice.stop();
  if (humRecorder.active) humRecorder.stop();

  if (!window.MediaRecorder) {
    els.liveTranscript.textContent = "Audio recording not supported in this browser.";
    return;
  }

  try {
    vocalStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true }
    });
  } catch {
    els.liveTranscript.textContent = "Microphone access denied — allow mic to record singing!";
    return;
  }

  // Pick a codec supported on both iPhone Safari (mp4) and Chrome (webm)
  const mimeCandidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  const chosenMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) || "";
  vocalChunks = [];
  vocalRecorder = chosenMime ? new MediaRecorder(vocalStream, { mimeType: chosenMime }) : new MediaRecorder(vocalStream);

  vocalRecorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) vocalChunks.push(ev.data);
  };

  vocalRecorder.onstop = async () => {
    engine.setDuck(false);
    els.btnExportJson.classList.remove("active");
    els.singLabel.textContent = "SING";
    if (vocalStream) {
      vocalStream.getTracks().forEach((t) => t.stop());
      vocalStream = null;
    }

    const mime = vocalRecorder.mimeType || chosenMime || "audio/webm";
    const ext = mime.includes("mp4") ? "mp4" : "webm";
    const blob = new Blob(vocalChunks, { type: mime });
    vocalRecorder = null;

    if (blob.size < 800) {
      els.liveTranscript.textContent = "Recording too short — hold/sing a phrase and tap STOP!";
      return;
    }

    els.thinkingPill.classList.remove("hidden");
    els.thinkingText.textContent = rvcModelId ? "Converting singing with local RVC…" : "Uploading vocal take…";
    els.liveTranscript.textContent = "Processing vocal layer on PC…";

    try {
      const audioBase64 = await blobToBase64(blob);
      const res = await fetch("/api/vocal-convert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audioBase64, ext, modelId: rvcModelId, pitchShift: rvcPitch })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      pushUndo();
      song.tracks.ai_vocal = {
        type: "audio",
        voice: data.converted ? "rvc_vocal" : "raw_vocal",
        audioUrl: data.audioUrl,
        sourceVocalUrl: data.sourceVocalUrl || data.audioUrl,
        rvcModelId: data.modelId || rvcModelId,
        volume: 0.92,
        pan: 0,
        muted: false,
        solo: false,
        fx: { reverb: 0.22, delay: 0.1 }
      };
      await engine.loadAudioBuffer(data.audioUrl);
      engine.syncGraph();
      engine.start();
      visualizer.spawnBurst("lead");
      logStream(data.converted ? "rvc.converted" : "vocal.recorded", "", data.message);
      els.liveTranscript.textContent = data.message;
      renderHud();
    } catch (err) {
      logStream("vocal.error", "", err.message);
      els.liveTranscript.textContent = `Vocal error: ${err.message}`;
    } finally {
      els.thinkingPill.classList.add("hidden");
    }
  };

  engine.setDuck(true);
  els.btnExportJson.classList.add("active");
  els.singLabel.textContent = "STOP";
  const maxMs = Math.min(20000, Math.max(4000, ((song.bars || 4) * 4 * 60000) / Math.max(60, song.bpm || 120)));
  els.liveTranscript.textContent = `Sing your vocal phrase now! Tap STOP when done (auto-stops at ${(maxMs / 1000).toFixed(1)}s)`;
  vocalRecorder.start();
  vocalStopTimer = setTimeout(stopVocalRecording, maxMs);
}

els.btnExportJson.addEventListener("click", toggleVocalRecording);

// JSON export moved into Settings modal
$("btn-code-export").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(song, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${(song.title || "helium-track").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
});

// --- Saved Songs Library (server-side JSON so Desktop + Phone share the same library!) ---
async function refreshLibrary() {
  try {
    const res = await fetch("/api/songs");
    const data = await res.json();
    const list = data.songs || [];
    if (list.length === 0) {
      els.songsList.innerHTML = `<div class="modal-note">No saved songs yet. Build something with your voice and save it here!</div>`;
      return;
    }
    els.songsList.innerHTML = "";
    for (const s of list) {
      const row = document.createElement("div");
      row.className = "song-item";
      row.innerHTML = `
        <div class="song-item-meta">
          <div class="song-item-title">${escapeHtml(s.title)}</div>
          <div class="song-item-sub">${escapeHtml(s.key)} · ${s.bpm} bpm · ${s.tracks.length} layer${s.tracks.length === 1 ? "" : "s"}</div>
        </div>
        <div class="song-item-actions">
          <button class="pill-btn primary" data-load="${escapeHtml(s.id)}">Load</button>
          <button class="icon-btn" data-del="${escapeHtml(s.id)}" title="Delete">✕</button>
        </div>
      `;
      row.querySelector("[data-load]").addEventListener("click", () => loadSavedSong(s.id));
      row.querySelector(".song-item-meta").addEventListener("click", () => loadSavedSong(s.id));
      row.querySelector("[data-del]").addEventListener("click", () => deleteSavedSong(s.id));
      els.songsList.appendChild(row);
    }
  } catch {
    els.songsList.innerHTML = `<div class="modal-note">Could not load library.</div>`;
  }
}

async function saveCurrentSong(customTitle) {
  const hasTracks = Object.keys(song.tracks || {}).length > 0;
  if (!hasTracks) {
    els.liveTranscript.textContent = "Build a layer first before saving!";
    return;
  }
  const title = (customTitle || song.title || "Untitled Song").trim() || "Untitled Song";
  song.title = title;
  const res = await fetch("/api/songs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, song })
  });
  const data = await res.json();
  if (!res.ok) {
    els.liveTranscript.textContent = data.error || "Save failed";
    return;
  }
  logStream("song.saved", title, `saved to saved_songs/${data.id}.json`);
  els.liveTranscript.textContent = `Saved “${title}”!`;
  els.inputSaveName.value = "";
  renderHud();
  refreshLibrary();
}

async function loadSavedSong(id) {
  const res = await fetch(`/api/songs/${encodeURIComponent(id)}`);
  const data = await res.json();
  if (!res.ok || !data.song) {
    els.liveTranscript.textContent = "Could not load song.";
    return;
  }
  pushUndo();
  song = data.song;
  engine.ensureContext();
  engine.syncGraph();
  if (Object.keys(song.tracks || {}).length > 0) engine.start();
  els.libraryModal.classList.add("hidden");
  logStream("song.loaded", song.title || id, `${Object.keys(song.tracks || {}).length} layers ready for voice editing`);
  els.liveTranscript.textContent = `Loaded “${song.title || id}” — speak to keep editing!`;
  renderHud();
}

async function deleteSavedSong(id) {
  await fetch(`/api/songs/${encodeURIComponent(id)}`, { method: "DELETE" });
  refreshLibrary();
}

els.btnSaveSong.addEventListener("click", () => {
  els.inputSaveName.value = song.title && song.title !== "Blank Session" ? song.title : "";
  els.libraryModal.classList.remove("hidden");
  refreshLibrary();
  els.inputSaveName.focus();
});

els.btnLibrary.addEventListener("click", () => {
  els.inputSaveName.value = song.title && song.title !== "Blank Session" ? song.title : "";
  els.libraryModal.classList.remove("hidden");
  refreshLibrary();
});

$("btn-close-library").addEventListener("click", () => els.libraryModal.classList.add("hidden"));
$("btn-confirm-save").addEventListener("click", () => saveCurrentSong(els.inputSaveName.value));
els.inputSaveName.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    saveCurrentSong(els.inputSaveName.value);
  }
});

// Optional hidden text drawer (for fallback typing)
els.btnToggleType.addEventListener("click", () => {
  els.typeDrawer.classList.toggle("hidden");
  if (!els.typeDrawer.classList.contains("hidden")) els.promptInput.focus();
});

els.typeDrawer.addEventListener("submit", (e) => {
  e.preventDefault();
  const val = els.promptInput.value.trim();
  if (!val) return;
  els.promptInput.value = "";
  processCommand(val, "text");
});

// Settings Modal
async function checkHealth() {
  try {
    const res = await fetch("/api/health");
    const h = await res.json();
    els.backendStatus.innerHTML = h.agyAvailable
      ? `<strong style="color:var(--green)">✓ Connected to Antigravity Quota</strong> via local <code>agy</code> CLI (zero API credits).`
      : `<strong style="color:var(--amber)">agy CLI not detected.</strong>`;
  } catch {
    els.backendStatus.textContent = "Offline / unreachable backend.";
  }

  try {
    const r = await fetch("/api/rvc-status");
    const rvc = await r.json();
    els.inputRvcModel.innerHTML = "";
    if (rvc.models && rvc.models.length > 0) {
      for (const m of rvc.models) {
        const opt = document.createElement("option");
        opt.value = m.id;
        opt.textContent = m.name;
        els.inputRvcModel.appendChild(opt);
      }
      if (!rvcModelId) rvcModelId = rvc.models[0].id;
      els.inputRvcModel.value = rvcModelId;
      els.rvcStatusNote.innerHTML = `<strong style="color:var(--green)">✓ RVC Ready (${rvc.runner})</strong> · ${rvc.models.length} local voice model(s).`;
    } else {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = rvc.installed ? "No .pth models in rvc-engine/models/" : "RVC not installed yet (records raw vocal)";
      els.inputRvcModel.appendChild(opt);
      els.rvcStatusNote.innerHTML = rvc.installed
        ? `Drop any <code>.pth</code> (+ optional <code>.index</code>) voice into <code>${escapeHtml(rvc.modelsDir)}</code>.`
        : `<code>SING</code> already records & loops your voice right now. Installing local RVC enables AI singing voice conversion on your GTX 1070 Ti.`;
    }
  } catch {
    els.rvcStatusNote.textContent = "Could not check RVC status.";
  }
}

els.btnSettings.addEventListener("click", () => {
  els.inputModel.value = model;
  els.inputLoops.value = String(exportLoops);
  els.inputRvcPitch.value = String(rvcPitch);
  checkHealth();
  els.settingsModal.classList.remove("hidden");
});
$("btn-close-modal").addEventListener("click", () => els.settingsModal.classList.add("hidden"));
$("btn-save-settings").addEventListener("click", () => {
  model = els.inputModel.value;
  exportLoops = parseInt(els.inputLoops.value, 10) || 2;
  rvcModelId = els.inputRvcModel.value || "";
  rvcPitch = parseInt(els.inputRvcPitch.value, 10) || 0;
  localStorage.setItem("helium_voice_model", model);
  localStorage.setItem("helium_export_loops", String(exportLoops));
  localStorage.setItem("helium_rvc_model", rvcModelId);
  localStorage.setItem("helium_rvc_pitch", String(rvcPitch));
  els.settingsModal.classList.add("hidden");
  logStream("settings", "", `model=${model} export=${exportLoops}x rvc=${rvcModelId || "raw"}`);
});
$("btn-new-session").addEventListener("click", async () => {
  await fetch("/api/new-session", { method: "POST" });
  logStream("session.new", "", "Started fresh Antigravity conversation");
  els.settingsModal.classList.add("hidden");
});

// Keyboard shortcuts
window.addEventListener("keydown", (e) => {
  if (document.activeElement?.tagName === "INPUT" || document.activeElement?.tagName === "SELECT") {
    if (e.key === "Escape") els.typeDrawer.classList.add("hidden");
    return;
  }
  if (e.key === "/") {
    e.preventDefault();
    els.typeDrawer.classList.remove("hidden");
    els.promptInput.focus();
  } else if (e.code === "Space" && Object.keys(song.tracks).length > 0) {
    e.preventDefault();
    if (engine.isPlaying) engine.stop();
    else engine.start();
    renderHud();
  } else if (e.key === "Escape") {
    els.settingsModal.classList.add("hidden");
    els.libraryModal.classList.add("hidden");
    els.typeDrawer.classList.add("hidden");
  }
});

// Unlock iOS Safari Web Audio on the very first tap/pointer gesture
function unlockMobileAudio() {
  engine.ensureContext();
}
window.addEventListener("pointerdown", unlockMobileAudio, { once: true, passive: true });
window.addEventListener("touchstart", unlockMobileAudio, { once: true, passive: true });

// Boot 100% blank!
logStream("session.ready", "blank canvas initialized", "gemini-helium-low (Antigravity quota)");
renderHud();
