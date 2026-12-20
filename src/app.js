// Main application coordinator for Helium Disco Studio (Live DSP + Gemini Backend Proxy)

import { STYLE_PRESETS, getScaleMidiNotes, midiToName } from "./musicTheory.js";
import { parseLocalIntent } from "./intentParser.js";
import { DiscoAudioEngine } from "./audioEngine.js";
import { VoiceCommandController, HumRecorder } from "./voiceEngine.js";
import { NeonTunnelVisualizer } from "./visualizer.js";

const CHANNEL_LABELS = {
  poly_synth: "Poly Chords",
  organ: "Organ FX",
  bass: "Disco Bass",
  drums: "Drums",
  lead: "Lead / Hum"
};

const STORAGE_KEY = "helium_disco_studio_settings_v3";

function createDefaultState() {
  return {
    key: "D minor",
    bpm: 122,
    style: "disco",
    swing: 0.08,
    humanize: 0,
    transpose: 0,
    masterVolume: 0.85,
    progression: [
      { symbol: "Dm7", bars: 2 },
      { symbol: "Fmaj7", bars: 1 },
      { symbol: "G", bars: 1 }
    ],
    drumParts: {
      kick: true,
      snare: true,
      openHat: true,
      closedHat: true
    },
    patterns: {
      drums: null,
      chordPattern: null,
      organPattern: null,
      bassPattern: null
    },
    synth: {
      polyWave: "sawtooth",
      bassWave: "sawtooth",
      leadWave: "sawtooth",
      arpMode: "disco"
    },
    mixer: {
      poly_synth: { enabled: true, muted: false, solo: false, volume: 0.78 },
      organ: { enabled: false, muted: false, solo: false, volume: 0.65 },
      bass: { enabled: true, muted: false, solo: false, volume: 0.85 },
      drums: { enabled: true, muted: false, solo: false, volume: 0.82 },
      lead: { enabled: false, muted: false, solo: false, volume: 0.62 }
    },
    fx: {
      leslie: false,
      leslieSpeed: "slow",
      phaser: false,
      phaserDepth: 0.6,
      reverb: 0.3,
      delay: 0.2,
      drive: 0,
      crush: 0,
      masterCutoff: 18000,
      masterResonance: 0.8,
      masterFilterType: "lowpass",
      sidechain: 0,
      detune: 0
    },
    autoLead: false,
    leadNotes: []
  };
}

function cloneState(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { apiKey: "", model: "gemini-helium-low", useAi: true };
    return JSON.parse(raw);
  } catch {
    return { apiKey: "", model: "gemini-helium-low", useAi: true };
  }
}

function saveSettings(s) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
}

// --- Session State & Undo History ---
let state = createDefaultState();
const undoStack = [];
let backendHealth = { aiConfigured: false, model: "gemini-helium", source: "none" };
let settings = loadSettings();
const sessionStart = performance.now();
let currentChordIdx = 0;
let currentStep = 0;
let demoTimers = [];

function pushUndoSnapshot() {
  undoStack.push(cloneState(state));
  if (undoStack.length > 25) undoStack.shift();
}

// --- DOM Helpers ---
const $ = (id) => document.getElementById(id);

const els = {
  hudKey: $("hud-key"),
  hudBpm: $("hud-bpm"),
  hudStyle: $("hud-style"),
  hudChord: $("hud-chord"),
  hudBar: $("hud-bar"),
  sessionMeta: $("session-meta"),
  jsonStream: $("json-stream"),
  liveCodeEditor: $("live-code-editor"),
  codeError: $("code-error"),
  chordGrid: $("chord-grid"),
  progInfo: $("prog-info"),
  mixerChannels: $("mixer-channels"),
  bpmInput: $("bpm-input"),
  styleGrid: $("style-grid"),
  drumPartsGrid: $("drum-parts-grid"),
  fxLeslie: $("fx-leslie"),
  fxPhaser: $("fx-phaser"),
  fxPhaserDepth: $("fx-phaser-depth"),
  fxReverb: $("fx-reverb"),
  fxReverbVal: $("fx-reverb-val"),
  fxDelay: $("fx-delay"),
  fxDelayVal: $("fx-delay-val"),
  fxDrive: $("fx-drive"),
  fxDriveVal: $("fx-drive-val"),
  fxCrush: $("fx-crush"),
  fxCrushVal: $("fx-crush-val"),
  fxCutoff: $("fx-cutoff"),
  fxCutoffVal: $("fx-cutoff-val"),
  fxSidechain: $("fx-sidechain"),
  fxSidechainVal: $("fx-sidechain-val"),
  fxDetune: $("fx-detune"),
  fxDetuneVal: $("fx-detune-val"),
  fxTranspose: $("fx-transpose"),
  fxTransposeVal: $("fx-transpose-val"),
  miniKeyboard: $("mini-keyboard"),
  playIcon: $("play-icon"),
  promptForm: $("prompt-form"),
  promptInput: $("prompt-input"),
  liveTranscript: $("live-transcript"),
  micDial: $("btn-mic-dial"),
  dialLabel: $("dial-label"),
  humBtn: $("btn-hum-toggle"),
  humBtnLabel: $("hum-btn-label"),
  humHud: $("hum-hud"),
  humTimer: $("hum-timer"),
  humNote: $("hum-note"),
  humFreq: $("hum-freq"),
  humCents: $("hum-cents-indicator"),
  humCaptured: $("hum-captured-preview"),
  statusToast: $("status-toast"),
  aiModeBadge: $("ai-mode-badge"),
  aiModeText: $("ai-mode-text"),
  backendStatusBanner: $("backend-status-banner"),
  settingsModal: $("settings-modal"),
  inputApiKey: $("input-api-key"),
  inputModel: $("input-model"),
  inputUseAi: $("input-use-ai"),
  inputSaveEnv: $("input-save-env")
};

// --- Backend Health Check ---
async function checkBackendHealth() {
  try {
    const res = await fetch("/api/health");
    if (res.ok) {
      backendHealth = await res.json();
    }
  } catch {
    backendHealth = { aiConfigured: false, model: settings.model || "gemini-helium", source: "offline" };
  }
  updateAiBadge();
}

function isLiveAiAvailable() {
  return settings.useAi && (backendHealth.agyAvailable || backendHealth.apiConfigured || Boolean(settings.apiKey));
}

function updateAiBadge() {
  const live = isLiveAiAvailable();
  const modelName = settings.model || backendHealth.model || "gemini-helium-low";
  els.aiModeText.textContent = live
    ? `Live ${modelName.replace("gemini-", "")}${backendHealth.agyAvailable && !settings.apiKey ? " (AGY)" : ""}`
    : "Local Smart Mode";
  const dot = els.aiModeBadge.querySelector(".dot");
  if (dot) {
    dot.className = `dot ${live ? "pulse-cyan" : "pulse-amber"}`;
  }
  if (els.backendStatusBanner) {
    if (backendHealth.agyAvailable && !settings.apiKey) {
      els.backendStatusBanner.innerHTML = `<strong style="color:var(--green)">✓ Connected to Antigravity Quota!</strong> Using local <code>agy</code> CLI (<code>${escapeHtml(modelName)}</code>) — zero extra API cost.`;
    } else if (backendHealth.apiConfigured || settings.apiKey) {
      els.backendStatusBanner.innerHTML = `<strong style="color:var(--cyan)">● Using Gemini Developer API Key</strong> via <code>server.py</code> proxy.`;
    } else {
      els.backendStatusBanner.innerHTML = `<strong style="color:var(--amber)">Backend unavailable.</strong> Running in Local Smart Mode.`;
    }
  }
}

// --- Toast ---
let toastTimer = null;
function showToast(msg, ms = 3200) {
  els.statusToast.textContent = msg;
  els.statusToast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.statusToast.classList.add("hidden"), ms);
}

// --- JSON_STREAM Event Log ---
function elapsedSec() {
  return ((performance.now() - sessionStart) / 1000).toFixed(2) + "s";
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function logStreamEvent(eventType, transcript, intentObj, kind = "") {
  const div = document.createElement("div");
  div.className = `stream-entry ${kind}`;
  const intentJson = JSON.stringify(intentObj, null, 0);
  div.innerHTML =
    `<span class="t-badge">t: ${elapsedSec()}</span> ` +
    `<span class="ev-key">"event":</span> <span class="ev-str">"${escapeHtml(eventType)}"</span><br/>` +
    (transcript ? `<span class="ev-key">"transcript":</span> <span class="ev-str">"${escapeHtml(transcript)}"</span><br/>` : "") +
    `<span class="ev-key">"intent":</span> <span class="ev-act">${escapeHtml(intentJson)}</span>`;
  els.jsonStream.appendChild(div);
  while (els.jsonStream.children.length > 70) {
    els.jsonStream.removeChild(els.jsonStream.firstChild);
  }
  els.jsonStream.scrollTop = els.jsonStream.scrollHeight;
}

// --- Audio Engine ---
const audio = new DiscoAudioEngine(
  () => state,
  ({ step, bar, beat, chordIndex, chordSymbol }) => {
    currentStep = step;
    if (chordIndex !== currentChordIdx) {
      currentChordIdx = chordIndex;
      highlightActiveChord();
      visualizer.spawnBurst("chord");
    }
    els.hudChord.textContent = chordSymbol;
    els.hudBar.textContent = `${bar}.${beat}`;
  }
);

// --- 3D Neon Visualizer ---
const visualizer = new NeonTunnelVisualizer(
  $("visualizer"),
  () => state,
  () => ({
    ...audio.getAudioData(),
    meters: audio.meters,
    isPlaying: audio.isPlaying
  })
);
visualizer.start();

// --- Meter Animation ---
const meterEls = {};
function tickMeters() {
  audio.decayMeters();
  for (const ch of Object.keys(CHANNEL_LABELS)) {
    const el = meterEls[ch];
    if (el) el.style.width = `${Math.round(Math.min(1, audio.meters[ch] || 0) * 100)}%`;
  }
  requestAnimationFrame(tickMeters);
}
requestAnimationFrame(tickMeters);

// --- Voice Control ---
const voice = new VoiceCommandController({
  onTranscript: (text) => {
    els.liveTranscript.innerHTML = `🎙 “<strong>${escapeHtml(text)}</strong>”`;
    handlePrompt(text, "voice");
  },
  onInterim: (text) => {
    els.liveTranscript.innerHTML = `🎙 <span class="muted">${escapeHtml(text)}…</span>`;
  },
  onStatus: (listening) => {
    els.micDial.classList.toggle("listening", listening);
    els.dialLabel.textContent = listening ? "LISTENING" : "SPEAK";
    if (listening) showToast("Listening… say literally anything to transform the track!");
  },
  onError: (msg) => {
    showToast(msg, 4200);
    els.liveTranscript.textContent = msg;
  }
});

// --- Hum / Sing Pitch Recorder ---
const humRecorder = new HumRecorder({
  getKey: () => state.key,
  getBpm: () => state.bpm,
  onFrame: ({ elapsed, duration, freq, noteName, cents, sampleCount }) => {
    els.humTimer.textContent = `${(duration - elapsed).toFixed(1)}s`;
    els.humNote.textContent = noteName;
    els.humFreq.textContent = freq > 0 ? `${Math.round(freq)} Hz` : "0 Hz";
    els.humCents.style.left = `${Math.max(5, Math.min(95, 50 + cents * 0.9))}%`;
    els.humCaptured.textContent = sampleCount > 0 ? `Captured ${sampleCount} frames → quantizing to ${state.key}` : "Sing or hum a melody…";
  },
  onComplete: (notes) => {
    els.humBtn.classList.remove("active");
    els.humBtnLabel.textContent = "Hum Melody";
    els.humHud.classList.add("hidden");

    if (notes.length === 0) {
      showToast("No clear melody heard — try humming closer to the mic or tap the Jam Keys!");
      return;
    }

    pushUndoSnapshot();
    state.leadNotes = notes;
    state.autoLead = false;
    state.mixer.lead.enabled = true;
    state.mixer.lead.muted = false;
    audio.ensureContext();
    audio.syncMixerAndFx();
    if (!audio.isPlaying) {
      audio.start();
      updateTransportUi();
    }
    visualizer.spawnBurst("lead");
    logStreamEvent("hum.melody_quantized", `Hummed ${notes.length} notes in ${state.key}`, {
      action: "lead.set_notes",
      notes: notes.map((n) => `${n.name}@${n.step}`)
    }, "hum");
    showToast(`Looping ${notes.length} quantized melody notes in ${state.key}!`);
    renderAll();
  },
  onError: (msg) => {
    els.humBtn.classList.remove("active");
    els.humBtnLabel.textContent = "Hum Melody";
    els.humHud.classList.add("hidden");
    showToast(msg, 4000);
  }
});

// --- Intent Execution Engine ---
function applyIntent(intent) {
  switch (intent.action) {
    case "state.undo": {
      if (undoStack.length > 0) {
        state = undoStack.pop();
        return "undo";
      }
      return "nothing to undo";
    }
    case "state.reset": {
      const wasPlaying = audio.isPlaying;
      state = createDefaultState();
      if (wasPlaying) audio.start();
      return "reset";
    }
    case "compose.set_style": {
      const preset = STYLE_PRESETS[intent.style];
      if (!preset) return null;
      state.style = intent.style;
      state.swing = preset.swing;
      state.bpm = preset.bpm;
      state.patterns.drums = null;
      state.patterns.chordPattern = null;
      state.patterns.bassPattern = null;
      return `style=${intent.style}`;
    }
    case "compose.set_tempo": {
      if (typeof intent.bpm === "number") {
        state.bpm = Math.max(70, Math.min(180, Math.round(intent.bpm)));
        return `bpm=${state.bpm}`;
      }
      return null;
    }
    case "compose.set_swing": {
      if (typeof intent.swing === "number") {
        state.swing = Math.max(0, Math.min(0.42, intent.swing));
        return `swing=${Math.round(state.swing * 100)}%`;
      }
      return null;
    }
    case "compose.set_humanize": {
      if (typeof intent.amount === "number") {
        state.humanize = Math.max(0, Math.min(1, intent.amount));
        return `humanize=${Math.round(state.humanize * 100)}%`;
      }
      return null;
    }
    case "compose.set_transpose": {
      if (typeof intent.semitones === "number") {
        state.transpose = Math.max(-12, Math.min(12, Math.round(intent.semitones)));
        return `pitch=${state.transpose >= 0 ? "+" : ""}${state.transpose}st`;
      }
      return null;
    }
    case "compose.set_progression": {
      if (Array.isArray(intent.chords) && intent.chords.length > 0) {
        state.progression = intent.chords.map((c) =>
          typeof c === "string"
            ? { symbol: c, bars: 1 }
            : { symbol: c.symbol || "Dm7", bars: Math.max(1, Math.min(8, Number(c.bars) || 1)) }
        );
        if (intent.key) state.key = intent.key;
        currentChordIdx = 0;
        visualizer.spawnBurst("chord");
        return `chords=${state.progression.map((c) => c.symbol).join("-")}`;
      }
      return null;
    }
    case "compose.set_drums": {
      if (intent.drums && typeof intent.drums === "object") {
        state.patterns.drums = intent.drums;
        state.mixer.drums.enabled = true;
        state.mixer.drums.muted = false;
        return "custom drums";
      }
      return null;
    }
    case "compose.set_chord_pattern": {
      if (Array.isArray(intent.pattern) && intent.pattern.length === 16) {
        state.patterns.chordPattern = intent.pattern;
        return "custom chord rhythm";
      }
      return null;
    }
    case "compose.set_bass_pattern": {
      if (Array.isArray(intent.pattern) && intent.pattern.length === 16) {
        state.patterns.bassPattern = intent.pattern;
        state.mixer.bass.enabled = true;
        state.mixer.bass.muted = false;
        return "custom bassline";
      }
      return null;
    }
    case "drum.part": {
      if (intent.part in state.drumParts) {
        state.drumParts[intent.part] = Boolean(intent.enabled);
        return `${intent.part}=${intent.enabled ? "on" : "off"}`;
      }
      return null;
    }
    case "synth.set_wave": {
      const allowed = ["sawtooth", "square", "triangle", "sine"];
      if (allowed.includes(intent.wave) && ["polyWave", "bassWave", "leadWave"].includes(intent.target)) {
        state.synth[intent.target] = intent.wave;
        return `${intent.target}=${intent.wave}`;
      }
      return null;
    }
    case "compose.generate_harmony": {
      state.mixer.poly_synth.enabled = true;
      state.mixer.poly_synth.muted = false;
      visualizer.spawnBurst("chord");
      return "chords=on";
    }
    case "compose.generate_lead": {
      state.autoLead = intent.enabled !== false;
      if (intent.arpMode) state.synth.arpMode = intent.arpMode;
      if (state.autoLead) {
        state.leadNotes = [];
        state.mixer.lead.enabled = true;
        state.mixer.lead.muted = false;
        visualizer.spawnBurst("lead");
      }
      return state.autoLead ? `arp=${state.synth.arpMode}` : "lead=off";
    }
    case "instrument.enable": {
      if (state.mixer[intent.inst]) {
        state.mixer[intent.inst].enabled = Boolean(intent.enabled);
        if (intent.enabled) state.mixer[intent.inst].muted = false;
        return `${intent.inst}=${intent.enabled ? "on" : "off"}`;
      }
      return null;
    }
    case "mixer.set_volume": {
      if (state.mixer[intent.inst]) {
        state.mixer[intent.inst].volume = Math.max(0, Math.min(1, Number(intent.volume)));
        return `${intent.inst}=${Math.round(state.mixer[intent.inst].volume * 100)}%`;
      }
      return null;
    }
    case "mixer.mute": {
      if (state.mixer[intent.inst]) {
        state.mixer[intent.inst].muted = Boolean(intent.muted);
        state.mixer[intent.inst].solo = false;
        return `${intent.inst}=${intent.muted ? "muted" : "unmuted"}`;
      }
      return null;
    }
    case "mixer.solo": {
      for (const [k, v] of Object.entries(state.mixer)) {
        v.solo = k === intent.inst;
        if (k === intent.inst) {
          v.enabled = true;
          v.muted = false;
        }
      }
      return `solo=${intent.inst}`;
    }
    case "fx.leslie": {
      state.fx.leslie = Boolean(intent.enabled);
      if (intent.speed === "fast" || intent.speed === "slow") state.fx.leslieSpeed = intent.speed;
      return `leslie=${state.fx.leslie ? state.fx.leslieSpeed : "off"}`;
    }
    case "fx.phaser": {
      state.fx.phaser = Boolean(intent.enabled);
      if (typeof intent.depth === "number") state.fx.phaserDepth = Math.max(0, Math.min(1, intent.depth));
      return `phaser=${state.fx.phaser ? "on" : "off"}`;
    }
    case "fx.reverb": {
      if (typeof intent.amount === "number") {
        state.fx.reverb = Math.max(0, Math.min(0.9, intent.amount));
        return `reverb=${Math.round(state.fx.reverb * 100)}%`;
      }
      return null;
    }
    case "fx.delay": {
      if (typeof intent.amount === "number") {
        state.fx.delay = Math.max(0, Math.min(0.7, intent.amount));
        return `delay=${Math.round(state.fx.delay * 100)}%`;
      }
      return null;
    }
    case "fx.filter": {
      if (typeof intent.cutoff === "number") state.fx.masterCutoff = Math.max(140, Math.min(18000, intent.cutoff));
      if (typeof intent.resonance === "number") state.fx.masterResonance = Math.max(0.5, Math.min(16, intent.resonance));
      if (intent.filterType === "highpass" || intent.filterType === "lowpass") state.fx.masterFilterType = intent.filterType;
      return `filter=${Math.round(state.fx.masterCutoff)}Hz`;
    }
    case "fx.drive": {
      if (typeof intent.amount === "number") {
        state.fx.drive = Math.max(0, Math.min(1, intent.amount));
        return `drive=${Math.round(state.fx.drive * 100)}%`;
      }
      return null;
    }
    case "fx.crush": {
      if (typeof intent.amount === "number") {
        state.fx.crush = Math.max(0, Math.min(1, intent.amount));
        return `crush=${Math.round(state.fx.crush * 100)}%`;
      }
      return null;
    }
    case "fx.detune": {
      if (typeof intent.cents === "number") {
        state.fx.detune = Math.max(0, Math.min(160, intent.cents));
        return `detune=${Math.round(state.fx.detune)}¢`;
      }
      return null;
    }
    case "fx.sidechain": {
      if (typeof intent.amount === "number") {
        state.fx.sidechain = Math.max(0, Math.min(1, intent.amount));
        return `sidechain=${Math.round(state.fx.sidechain * 100)}%`;
      }
      return null;
    }
    case "lead.clear": {
      state.leadNotes = [];
      state.autoLead = false;
      return "lead cleared";
    }
    case "transport.play": {
      audio.start();
      updateTransportUi();
      return "play";
    }
    case "transport.stop": {
      audio.stop();
      updateTransportUi();
      return "stop";
    }
    case "voice.note": {
      showToast(intent.message, 4600);
      return null;
    }
    default:
      return null;
  }
}

async function callBackendGemini(prompt) {
  const useApiKey = Boolean(settings.apiKey) && !backendHealth.agyAvailable;
  const res = await fetch("/api/interpret", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt,
      state,
      backend: settings.apiKey ? "api" : "agy",
      model: settings.model || backendHealth.model || "gemini-helium-low",
      apiKey: settings.apiKey || undefined
    })
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

async function handlePrompt(text, source = "text") {
  const clean = text.trim();
  if (!clean) return;
  els.liveTranscript.innerHTML = `${source === "voice" ? "🎙" : "✦"} “<strong>${escapeHtml(clean)}</strong>”`;
  visualizer.spawnBurst("prompt");

  let result;
  if (isLiveAiAvailable()) {
    try {
      els.liveTranscript.innerHTML = `✦ Gemini thinking on “<strong>${escapeHtml(clean)}</strong>”…`;
      result = await callBackendGemini(clean);
    } catch (err) {
      showToast(`Live Gemini error → Local Smart fallback: ${err.message}`, 4500);
      result = parseLocalIntent(clean, state);
    }
  } else {
    result = parseLocalIntent(clean, state);
  }

  audio.ensureContext();
  const isUndoOrReset = result.intents.some((i) => i.action === "state.undo");
  if (!isUndoOrReset && result.intents.some((i) => i.action !== "voice.note")) {
    pushUndoSnapshot();
  }

  const diffs = [];
  for (const intent of result.intents) {
    const label = applyIntent(intent);
    if (label) diffs.push(label);
    logStreamEvent(
      result.source === "ai" ? "gemini.intent" : source === "voice" ? "voice.prompt" : "studio.prompt",
      clean,
      intent,
      result.source === "ai" ? "ai" : source === "voice" ? "voice" : ""
    );
  }

  if (diffs.length > 0) {
    const timing = result.durationSeconds ? ` (${result.durationSeconds}s)` : "";
    const summaryText = result.source === "ai" ? `${result.summary}${timing} · ${diffs.slice(0, 5).join(" · ")}` : diffs.slice(0, 6).join(" · ");
    showToast(summaryText, 3600);
    els.liveTranscript.innerHTML = `<strong>${escapeHtml(summaryText)}</strong>`;
  }

  audio.syncMixerAndFx();
  renderAll();
}

// --- Demo Build Sequence ---
function runDemoSequence() {
  for (const id of demoTimers) clearTimeout(id);
  demoTimers = [];

  audio.ensureContext();
  audio.resetPosition();
  state = createDefaultState();
  state.mixer.poly_synth.enabled = false;
  state.mixer.organ.enabled = false;
  state.mixer.bass.enabled = false;
  state.mixer.drums.enabled = false;
  state.mixer.lead.enabled = false;
  renderAll();
  audio.syncMixerAndFx();

  const cues = [
    { delay: 0, text: "We want some chords." },
    { delay: 1100, text: "We want them to be kind of disco-y." },
    { delay: 2440, text: "D minor 7, 2 bars, into F major 7, into G." },
    { delay: 4400, text: "Add drums and a funky disco bassline." },
    { delay: 6800, text: "Add an organ with a Leslie speaker and phaser." },
    { delay: 9400, text: "Add a sparkling synth lead with sidechain." }
  ];

  showToast("Running choreographed Disco Demo build…", 3000);
  cues.forEach((cue) => {
    demoTimers.push(setTimeout(() => handlePrompt(cue.text, "voice"), cue.delay));
  });
}

// --- Rendering ---
function updateTransportUi() {
  els.playIcon.textContent = audio.isPlaying ? "❚❚" : "▶";
}

function highlightActiveChord() {
  els.chordGrid.querySelectorAll(".chord-box").forEach((b, i) => b.classList.toggle("active", i === currentChordIdx));
}

function renderMixer() {
  els.mixerChannels.innerHTML = "";
  for (const [ch, label] of Object.entries(CHANNEL_LABELS)) {
    const cfg = state.mixer[ch];
    const row = document.createElement("div");
    row.className = "channel-row";
    row.innerHTML = `
      <span class="ch-name" style="opacity:${cfg.enabled && !cfg.muted ? 1 : 0.45}">${label}</span>
      <div class="ch-slider-wrap">
        <input type="range" min="0" max="1" step="0.01" value="${cfg.volume}" data-ch="${ch}" />
        <div class="ch-meter"><div class="ch-meter-fill" id="meter-${ch}"></div></div>
      </div>
      <button class="ms-btn ${cfg.muted || !cfg.enabled ? "muted-on" : ""}" data-mute="${ch}" title="Mute / Unmute">M</button>
      <button class="ms-btn ${cfg.solo ? "solo-on" : ""}" data-solo="${ch}" title="Solo">S</button>
    `;
    els.mixerChannels.appendChild(row);
    meterEls[ch] = row.querySelector(`#meter-${ch}`);
  }

  els.mixerChannels.querySelectorAll('input[type="range"]').forEach((slider) => {
    slider.addEventListener("input", (e) => {
      state.mixer[e.target.dataset.ch].volume = parseFloat(e.target.value);
      audio.syncMixerAndFx();
      syncCodeEditor();
    });
  });

  els.mixerChannels.querySelectorAll("[data-mute]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const ch = e.target.dataset.mute;
      const cfg = state.mixer[ch];
      if (!cfg.enabled) { cfg.enabled = true; cfg.muted = false; }
      else cfg.muted = !cfg.muted;
      audio.syncMixerAndFx();
      renderAll();
    });
  });

  els.mixerChannels.querySelectorAll("[data-solo]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const ch = e.target.dataset.solo;
      const turningOn = !state.mixer[ch].solo;
      for (const [k, v] of Object.entries(state.mixer)) {
        v.solo = turningOn && k === ch;
        if (turningOn && k === ch) { v.enabled = true; v.muted = false; }
      }
      audio.syncMixerAndFx();
      renderAll();
    });
  });
}

function renderMiniKeyboard() {
  const startMidi = 60;
  const endMidi = 74;
  const scaleSet = new Set(getScaleMidiNotes(state.key, startMidi, endMidi));
  const whiteOffsets = [0, 2, 4, 5, 7, 9, 11];
  els.miniKeyboard.innerHTML = "";
  for (let m = startMidi; m <= endMidi; m++) {
    if (!whiteOffsets.includes(m % 12)) continue;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `key-btn ${scaleSet.has(m) ? "in-scale" : ""}`;
    btn.textContent = midiToName(m).replace(/\d+/, "");
    btn.addEventListener("pointerdown", () => {
      btn.classList.add("pressed");
      audio.auditionNote(m);
      visualizer.spawnBurst("lead");
      if (audio.isPlaying) {
        const loopStep = currentStep % 32;
        state.leadNotes = state.leadNotes.filter((n) => n.step !== loopStep);
        state.leadNotes.push({ step: loopStep, midi: m, name: midiToName(m), lenSteps: 2 });
        state.autoLead = false;
        state.mixer.lead.enabled = true;
        state.mixer.lead.muted = false;
        audio.syncMixerAndFx();
        logStreamEvent("keys.record", `Played ${midiToName(m)}`, { action: "lead.overdub", note: midiToName(m), step: loopStep }, "hum");
        syncCodeEditor();
      }
    });
    btn.addEventListener("pointerup", () => btn.classList.remove("pressed"));
    btn.addEventListener("pointerleave", () => btn.classList.remove("pressed"));
    els.miniKeyboard.appendChild(btn);
  }
}

function syncCodeEditor() {
  if (document.activeElement === els.liveCodeEditor) return;
  els.liveCodeEditor.value = JSON.stringify(state, null, 2);
}

function formatCutoff(hz) {
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 0 : 1)}kHz` : `${Math.round(hz)}Hz`;
}

function renderAll() {
  els.hudKey.textContent = state.key + (state.transpose ? ` (${state.transpose > 0 ? "+" : ""}${state.transpose})` : "");
  els.hudBpm.textContent = state.bpm;
  els.hudStyle.textContent = state.style;
  els.bpmInput.value = state.bpm;

  const totalBars = state.progression.reduce((a, c) => a + (c.bars || 1), 0);
  els.sessionMeta.textContent = `session: "${state.key}"  bpm: ${state.bpm}  style: "${state.style}"  drive: ${Math.round(state.fx.drive * 100)}%  crush: ${Math.round(state.fx.crush * 100)}%  filter: ${formatCutoff(state.fx.masterCutoff)}`;

  els.chordGrid.innerHTML = "";
  state.progression.forEach((ch, idx) => {
    const box = document.createElement("div");
    box.className = `chord-box ${idx === currentChordIdx ? "active" : ""}`;
    box.innerHTML = `<div class="name">${escapeHtml(ch.symbol)}</div><div class="bars">${ch.bars || 1} bar${(ch.bars || 1) > 1 ? "s" : ""}</div>`;
    els.chordGrid.appendChild(box);
  });
  els.progInfo.textContent = `${totalBars} bar loop`;

  els.styleGrid.querySelectorAll(".style-chip").forEach((c) => c.classList.toggle("active", c.dataset.style === state.style));
  els.drumPartsGrid.querySelectorAll("[data-drum]").forEach((b) => b.classList.toggle("active", state.drumParts[b.dataset.drum] !== false));

  els.fxLeslie.textContent = state.fx.leslie ? "ON" : "OFF";
  els.fxLeslie.classList.toggle("on", state.fx.leslie);
  document.querySelectorAll("[data-leslie]").forEach((b) => b.classList.toggle("active", b.dataset.leslie === state.fx.leslieSpeed));

  els.fxPhaser.textContent = state.fx.phaser ? "ON" : "OFF";
  els.fxPhaser.classList.toggle("on", state.fx.phaser);
  els.fxPhaserDepth.value = state.fx.phaserDepth;

  els.fxReverb.value = state.fx.reverb;
  els.fxReverbVal.textContent = `${Math.round(state.fx.reverb * 100)}%`;
  els.fxDelay.value = state.fx.delay;
  els.fxDelayVal.textContent = `${Math.round(state.fx.delay * 100)}%`;
  els.fxDrive.value = state.fx.drive;
  els.fxDriveVal.textContent = `${Math.round(state.fx.drive * 100)}%`;
  els.fxCrush.value = state.fx.crush;
  els.fxCrushVal.textContent = `${Math.round(state.fx.crush * 100)}%`;
  els.fxCutoff.value = state.fx.masterCutoff;
  els.fxCutoffVal.textContent = formatCutoff(state.fx.masterCutoff);
  els.fxSidechain.value = state.fx.sidechain;
  els.fxSidechainVal.textContent = `${Math.round(state.fx.sidechain * 100)}%`;
  els.fxDetune.value = state.fx.detune;
  els.fxDetuneVal.textContent = `${Math.round(state.fx.detune)}¢`;
  els.fxTranspose.value = state.transpose;
  els.fxTransposeVal.textContent = `${state.transpose > 0 ? "+" : ""}${state.transpose} st`;

  updateAiBadge();
  renderMixer();
  renderMiniKeyboard();
  syncCodeEditor();
  updateTransportUi();
}

// --- Wire UI Events ---
$("btn-play").addEventListener("click", () => {
  if (audio.isPlaying) audio.stop();
  else audio.start();
  updateTransportUi();
});

$("btn-undo").addEventListener("click", () => handlePrompt("undo", "text"));
$("btn-reset").addEventListener("click", () => handlePrompt("reset", "text"));

$("btn-clear-lead").addEventListener("click", () => {
  pushUndoSnapshot();
  state.leadNotes = [];
  state.autoLead = false;
  showToast("Cleared recorded lead melody");
  logStreamEvent("lead.clear", null, { action: "lead.clear" });
  renderAll();
});

$("btn-demo-seq").addEventListener("click", runDemoSequence);
$("btn-fullscreen").addEventListener("click", () => document.body.classList.toggle("viz-only"));

$("btn-export").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `helium-disco-${state.style}-${state.bpm}bpm.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  showToast("Exported track JSON!");
});

els.promptForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const val = els.promptInput.value.trim();
  if (!val) return;
  els.promptInput.value = "";
  handlePrompt(val, "text");
});

$("prompt-chips").querySelectorAll(".chip").forEach((chip) => {
  chip.addEventListener("click", () => handlePrompt(chip.dataset.prompt, "voice"));
});

els.micDial.addEventListener("click", () => {
  audio.ensureContext();
  voice.toggle();
});

els.humBtn.addEventListener("click", () => {
  audio.ensureContext();
  if (humRecorder.active) { humRecorder.stop(); return; }
  if (voice.listening) voice.stop();
  els.humBtn.classList.add("active");
  els.humBtnLabel.textContent = "Stop Hum";
  els.humHud.classList.remove("hidden");
  humRecorder.start(4.5);
});

// Tabs
document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    const target = tab.dataset.tab;
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
    $("tab-stream").classList.toggle("active", target === "stream");
    $("tab-code").classList.toggle("active", target === "code");
    if (target === "code") syncCodeEditor();
  });
});

$("btn-apply-code").addEventListener("click", () => {
  try {
    const parsed = JSON.parse(els.liveCodeEditor.value);
    pushUndoSnapshot();
    state = { ...createDefaultState(), ...parsed };
    els.codeError.classList.add("hidden");
    audio.syncMixerAndFx();
    visualizer.spawnBurst("prompt");
    logStreamEvent("code.apply", "Live JSON updated", { action: "state.replace", bpm: state.bpm, style: state.style });
    showToast("Live code applied!");
    renderAll();
  } catch (err) {
    els.codeError.textContent = `JSON error: ${err.message}`;
    els.codeError.classList.remove("hidden");
  }
});

// BPM & Style
$("bpm-down").addEventListener("click", () => { state.bpm = Math.max(70, state.bpm - 2); audio.syncMixerAndFx(); renderAll(); });
$("bpm-up").addEventListener("click", () => { state.bpm = Math.min(180, state.bpm + 2); audio.syncMixerAndFx(); renderAll(); });
els.bpmInput.addEventListener("change", () => { state.bpm = Math.max(70, Math.min(180, parseInt(els.bpmInput.value, 10) || 122)); audio.syncMixerAndFx(); renderAll(); });

els.styleGrid.querySelectorAll(".style-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    pushUndoSnapshot();
    const style = chip.dataset.style;
    const preset = STYLE_PRESETS[style];
    state.style = style;
    state.bpm = preset.bpm;
    state.swing = preset.swing;
    state.patterns.drums = null;
    state.patterns.chordPattern = null;
    state.patterns.bassPattern = null;
    audio.syncMixerAndFx();
    visualizer.spawnBurst("prompt");
    renderAll();
  });
});

// Drum part toggles
els.drumPartsGrid.querySelectorAll("[data-drum]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const part = btn.dataset.drum;
    state.drumParts[part] = !state.drumParts[part];
    renderAll();
  });
});

// FX sliders
els.fxLeslie.addEventListener("click", () => {
  state.fx.leslie = !state.fx.leslie;
  if (state.fx.leslie && !state.mixer.organ.enabled) { state.mixer.organ.enabled = true; state.mixer.organ.muted = false; }
  audio.syncMixerAndFx();
  renderAll();
});
document.querySelectorAll("[data-leslie]").forEach((btn) => {
  btn.addEventListener("click", () => { state.fx.leslieSpeed = btn.dataset.leslie; state.fx.leslie = true; audio.syncMixerAndFx(); renderAll(); });
});
els.fxPhaser.addEventListener("click", () => { state.fx.phaser = !state.fx.phaser; audio.syncMixerAndFx(); renderAll(); });
els.fxPhaserDepth.addEventListener("input", () => { state.fx.phaserDepth = parseFloat(els.fxPhaserDepth.value); audio.syncMixerAndFx(); });
els.fxReverb.addEventListener("input", () => { state.fx.reverb = parseFloat(els.fxReverb.value); els.fxReverbVal.textContent = `${Math.round(state.fx.reverb * 100)}%`; audio.syncMixerAndFx(); });
els.fxDelay.addEventListener("input", () => { state.fx.delay = parseFloat(els.fxDelay.value); els.fxDelayVal.textContent = `${Math.round(state.fx.delay * 100)}%`; audio.syncMixerAndFx(); });
els.fxDrive.addEventListener("input", () => { state.fx.drive = parseFloat(els.fxDrive.value); els.fxDriveVal.textContent = `${Math.round(state.fx.drive * 100)}%`; audio.syncMixerAndFx(); });
els.fxCrush.addEventListener("input", () => { state.fx.crush = parseFloat(els.fxCrush.value); els.fxCrushVal.textContent = `${Math.round(state.fx.crush * 100)}%`; audio.syncMixerAndFx(); });
els.fxCutoff.addEventListener("input", () => { state.fx.masterCutoff = parseFloat(els.fxCutoff.value); els.fxCutoffVal.textContent = formatCutoff(state.fx.masterCutoff); audio.syncMixerAndFx(); });
els.fxSidechain.addEventListener("input", () => { state.fx.sidechain = parseFloat(els.fxSidechain.value); els.fxSidechainVal.textContent = `${Math.round(state.fx.sidechain * 100)}%`; });
els.fxDetune.addEventListener("input", () => { state.fx.detune = parseFloat(els.fxDetune.value); els.fxDetuneVal.textContent = `${Math.round(state.fx.detune)}¢`; });
els.fxTranspose.addEventListener("input", () => { state.transpose = parseInt(els.fxTranspose.value, 10); els.fxTransposeVal.textContent = `${state.transpose > 0 ? "+" : ""}${state.transpose} st`; renderAll(); });

// Settings modal (defaults to local Antigravity agy CLI — uses your existing quota!)
function openSettings() {
  els.inputApiKey.value = settings.apiKey || "";
  els.inputModel.value = settings.model || backendHealth.model || "gemini-helium-low";
  els.inputUseAi.checked = Boolean(settings.useAi);
  updateAiBadge();
  els.settingsModal.classList.remove("hidden");
}
$("btn-settings").addEventListener("click", openSettings);
els.aiModeBadge.addEventListener("click", openSettings);
$("btn-close-modal").addEventListener("click", () => els.settingsModal.classList.add("hidden"));

$("btn-new-session").addEventListener("click", async () => {
  await fetch("/api/new-session", { method: "POST" });
  showToast("Started fresh Antigravity CLI session");
});

$("btn-save-settings").addEventListener("click", async () => {
  const apiKey = els.inputApiKey.value.trim();
  const model = els.inputModel.value.trim() || "gemini-helium-low";
  const useAi = els.inputUseAi.checked;
  const saveToEnv = els.inputSaveEnv.checked;

  if (apiKey && saveToEnv) {
    try {
      const res = await fetch("/api/save-env", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey, model })
      });
      if (res.ok) {
        settings = { apiKey: "", model, useAi };
        saveSettings(settings);
        await checkBackendHealth();
        els.settingsModal.classList.add("hidden");
        showToast(`Saved API key to .env (${model}).`, 3800);
        return;
      }
    } catch {
      // fall through
    }
  }

  settings = { apiKey, model, useAi };
  saveSettings(settings);
  els.settingsModal.classList.add("hidden");
  updateAiBadge();
  showToast(isLiveAiAvailable() ? `Live ${model} enabled (${apiKey ? "API key" : "Antigravity quota"})!` : "Using Local Smart Mode");
});

$("btn-clear-key").addEventListener("click", () => {
  els.inputApiKey.value = "";
  settings = { apiKey: "", model: "gemini-helium-low", useAi: true };
  saveSettings(settings);
  updateAiBadge();
  showToast("Switched back to Antigravity quota (agy CLI)");
});

// Keyboard shortcuts
window.addEventListener("keydown", (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA") return;
  if (e.code === "Space") {
    e.preventDefault();
    if (audio.isPlaying) audio.stop();
    else audio.start();
    updateTransportUi();
  } else if (e.key === "Escape") {
    document.body.classList.remove("viz-only");
    els.settingsModal.classList.add("hidden");
  }
});

// Initial boot
checkBackendHealth();
logStreamEvent("session.ready", "Helium Disco Studio ready (full DSP + live Gemini proxy)", {
  key: state.key,
  bpm: state.bpm,
  style: state.style,
  backend: "/api/interpret"
});
renderAll();
