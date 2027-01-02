import "./style.css";
import {
  DRUM_KITS,
  getInstrument,
  resolveDrumKit,
  resolveInstrument,
} from "./audio/instruments";
import { createLiveAudioEngine } from "./audio/engine";
import {
  concatChunks,
  createVocalRecorder,
  saveRawTakeDebug,
  saveVocalTake,
  type CapturedTake,
} from "./audio/vocalRecorder";
import {
  encodeStereoWav,
  exportSessionToMidi,
  exportSessionToStrudelFile,
  slugifyFilename,
  triggerFileDownload,
} from "./export/dawExport";
import { createLiveCoderClient } from "./gemini/client";
import {
  checkClaudeCli,
  createSpeechTranscriber,
  isSpeechRecognitionSupported,
  promptClaudeActions,
  promptClaudeCli,
} from "./gemini/claudeBridge";
import {
  checkAntigravityCli,
  promptAntigravityActions,
  promptAntigravityCli,
  type AntigravityHealthStatus,
} from "./gemini/antigravityBridge";
import { loadBackend, saveBackend, type AiBackend } from "./state/backendSelection";
import { loadAiMode, saveAiMode, type AiMode } from "./state/aiMode";
import {
  ensureLiteralIntent,
  fixLiteralMiniNotation,
  literalGuard,
  sanitizeLiteralActions,
  stripUnrequestedLiteralVisuals,
} from "./composer/literalMode";
import { GEMINI_DEFAULTS, USAGE_GUARDRAILS } from "./gemini/schema";
import { LIVE_SCENE } from "./live/scene";
import { parseCouchConductorCommand } from "./audio/yue2Superstudio";
import {
  analyzeBeatboxTake,
  analyzeHumTake,
  beginCapture,
} from "./audio/performCapture";
import { isValidPerformClip } from "./audio/clipValidator";
import { createMidiInput } from "./audio/midiInput";
import {
  applyLiveCodeResponse,
  createBlankSessionState,
  resetToNewSong,
  snapshot,
  saveScene,
  queueScene,
  commitScene,
  travelHistory,
} from "./state/reducer";
import {
  SCENE_ARCHETYPES,
  type GeminiLiveCodeResponse,
  type SavedSectionsFrameSnapshot,
  type SceneArchetype,
  type SessionState,
  type StreamEvent,
} from "./types/session";
import { createHudController, type SavedFavorite, type TakePickerChoice } from "./ui/hud";
import { cycleVisualQualityMode, type VisualQualityMode } from "./visuals/quality";
import { createStageController } from "./visuals/stage";
import {
  createTvBroadcaster,
  type RemoteCommand,
  type TvOverlayMode,
} from "./stream/tvBroadcaster";
import { createVoiceCapture, type RecordedClip } from "./voice/capture";
import {
  findKitInPatterns,
  hasDrumSounds,
  swapKitSounds,
} from "./composer/instrumentCommands";
import {
  applyComposerActions,
  compileRigToStrudel,
  defaultRig,
  extractSectionActions,
  extractSingActions,
  parseSingAction,
  tryLocalFastCommand,
  type SectionAction,
  type SingAction,
  type StudioRig,
} from "./composer/actions";
import {
  buildRemoteSectionsPayload,
  captureSectionSnapshot,
  cloneRig,
  cloneSectionSnapshot,
  commitQueuedSection,
  createNewSection,
  deleteSection,
  findSection,
  getNextPlayAllSection,
  gotoSection,
  loadSectionsState,
  parseSectionFastCommand,
  renameSection,
  resetSections,
  saveSection,
  saveSectionAndStartNext,
  saveSectionsState,
  setQueuedSection,
  togglePlayAll,
  updateActiveSection,
  type SavedSection,
  type SectionsStoreState,
} from "./state/sections";
import {
  deleteLayer,
  ensureLayerLabels,
  parseLayers,
  renameLayer,
  setLayerVolume,
  toggleLayerMute,
  toggleLayerSolo,
  toRemoteLayerSummaries,
} from "./composer/layers";
import {
  parseLayerVoiceCommand,
  type LayerVoiceCommand,
} from "./composer/layerCommands";
import { buildSingScore } from "./composer/singScore";
import {
  formatSingErrorForHud,
  formatSingPendingHudStatus,
  formatSingSuccessForHud,
  SINGER_CLIENT_TIMEOUT_MS,
  type SingerHealthSnapshot,
} from "./singer/singerSupervisor";
import {
  addRecordedTrackToRig,
  buildBeatboxTrackPattern,
  buildInstrumentTrackPattern,
  buildSungTrackPattern,
  buildVocalTrackPattern,
  extractMarkedRecordedTracks,
  isBlankSongCanvas,
  isRecordedInstrument,
  preserveRecordedTracksInResponse,
  type RecordedInstrument,
  type RecordedTrackName,
} from "./composer/recordedTracks";

const STORAGE_KEY = "disco_live_coder_settings_v2";
const FAVORITES_KEY = "disco_live_coder_favorites_v1";

interface StoredFavorite extends SavedFavorite {
  response: GeminiLiveCodeResponse;
}

function loadFavorites(): StoredFavorite[] {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as StoredFavorite[];
      if (Array.isArray(parsed)) return parsed.slice(0, 12);
    }
  } catch {
    // ignore
  }
  return [];
}

function saveFavorites(list: StoredFavorite[]): void {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(list.slice(0, 12)));
  } catch {
    // ignore
  }
}

interface StoredSettings {
  apiKey: string;
  model: string;
  sessionCap: number;
  sensitivity: number;
  autoDuck: boolean;
  provider: "subscription" | "gemini"; // Goal (f): explicit provider opt-in
}

function loadSettings(): StoredSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredSettings>;
      return {
        apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
        model:
          typeof parsed.model === "string" && parsed.model.trim()
            ? parsed.model
            : GEMINI_DEFAULTS.model,
        sessionCap:
          typeof parsed.sessionCap === "number" && parsed.sessionCap >= 5
            ? parsed.sessionCap
            : USAGE_GUARDRAILS.defaultSessionCap,
        sensitivity:
          typeof parsed.sensitivity === "number" && parsed.sensitivity >= 0.01
            ? parsed.sensitivity
            : 0.045,
        autoDuck: parsed.autoDuck !== false,
        // Goal (f): default to "subscription" even if apiKey already saved
        provider: parsed.provider === "gemini" ? "gemini" : "subscription",
      };
    }
  } catch {
    // ignore storage errors
  }
  return {
    apiKey: "",
    model: GEMINI_DEFAULTS.model,
    sessionCap: USAGE_GUARDRAILS.defaultSessionCap,
    sensitivity: 0.045,
    autoDuck: true,
    provider: "subscription",
  };
}

function saveSettings(settings: StoredSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

const sessionStartMs = performance.now();
function elapsedTimestamp(): string {
  return `${((performance.now() - sessionStartMs) / 1000).toFixed(2)}s`;
}

const canvas = document.querySelector<HTMLCanvasElement>("#stage-canvas");
const hudRoot = document.querySelector<HTMLElement>("#hud-root");

if (!canvas || !hudRoot) {
  throw new Error("Missing #stage-canvas or #hud-root in index.html");
}

let settings = loadSettings();
let state = createBlankSessionState();
let busy = false;
let latestLiveScene: GeminiLiveCodeResponse = LIVE_SCENE;
let favorites = loadFavorites();
let claudeCliAvailable = false;
let claudeRequestCount = 0;
let lastClaudeLatencyMs = 0;
let aiBackend: AiBackend = loadBackend();
let aiMode: AiMode = loadAiMode();
let agyCli: AntigravityHealthStatus = { available: false, binary: null };
let agyRequestCount = 0;
let lastAgyLatencyMs = 0;

// Goal (a): StudioRig maintained alongside SessionState
let currentRig: StudioRig = defaultRig();
let sectionsStore: SectionsStoreState = loadSectionsState();
let applyingSectionSwitch = false;
let playAllSectionStartBar = 0;

function syncRigToCustomCode(nextState: SessionState): void {
  const detected = extractMarkedRecordedTracks(nextState.strudelCode);
  currentRig = {
    style: nextState.genre,
    key: nextState.key,
    bpm: nextState.bpm,
    chords: currentRig.chords,
    archetype: nextState.visuals.archetype,
    tracks: { ...detected },
    customCode: nextState.strudelCode || undefined,
  };
}

// Goal (c): FIFO command queue
interface QueuedCommand {
  text: string;
  event: "voice.prompt" | "text.prompt";
  version: number;
}
let commandQueue: QueuedCommand[] = [];

// Goal (f): helper — only use Gemini API when explicitly opted in
function isUsingPaidGemini(): boolean {
  return settings.provider === "gemini" && settings.apiKey.trim().length > 0;
}

function snapshotCurrentAsResponse(summary = "Restored groove"): GeminiLiveCodeResponse {
  return {
    ...snapshot(state),
    transcript: summary,
    intent: {
      action: "session.restore",
      genre: state.genre,
      key: state.key,
      bpm: state.bpm,
      detail: `${state.genre} @ ${state.bpm} BPM (${state.key})`,
    },
    genre: state.genre,
    key: state.key,
    bpm: state.bpm,
    strudelCode: state.strudelCode,
    visualCode: state.visualCode,
    visuals: { ...state.visuals },
  };
}

function syncHistoryHud(): void {
  hud.setHistoryState(state.undoStack.length > 0, state.redoStack.length > 0);
}

function withLabeledStrudelCode(s: SessionState): SessionState {
  if (!s.strudelCode || !s.strudelCode.trim()) return s;
  const labeled = ensureLayerLabels(s.strudelCode);
  if (!labeled || labeled === s.strudelCode) return s;
  return { ...s, strudelCode: labeled };
}

function syncLayersUiAndRemote(broadcast = true): void {
  const layers = parseLayers(state.strudelCode);
  hud.setLayers(layers);
  if (broadcast && tvBroadcasterReady) {
    tvBroadcaster.broadcastRemoteState();
  }
}

function cloneSectionsStoreForHistory(store: SectionsStoreState): SavedSectionsFrameSnapshot {
  return {
    sections: store.sections.map((s) => ({
      id: s.id,
      name: s.name,
      snapshot: cloneSectionSnapshot(s.snapshot),
      updatedAt: s.updatedAt,
    })),
    activeSectionId: store.activeSectionId,
    queuedSectionId: store.queuedSectionId,
    playAll: store.playAll,
    playAllBars: store.playAllBars,
  };
}

function restoreSectionsStoreFromHistory(snap: SavedSectionsFrameSnapshot): SectionsStoreState {
  return {
    sections: (snap.sections as SavedSection[]).map((s) => ({
      id: s.id,
      name: s.name,
      snapshot: cloneSectionSnapshot(s.snapshot),
      updatedAt: s.updatedAt,
    })),
    activeSectionId: snap.activeSectionId,
    queuedSectionId: snap.queuedSectionId,
    playAll: snap.playAll,
    playAllBars: snap.playAllBars,
  };
}

let lastVolumeUndoAt = 0;
let lastVolumeUndoLayerId: string | null = null;

function shouldPushVolumeUndo(layerId: string): boolean {
  const now = performance.now();
  if (lastVolumeUndoLayerId !== layerId || now - lastVolumeUndoAt > 1200) {
    lastVolumeUndoLayerId = layerId;
    lastVolumeUndoAt = now;
    return true;
  }
  lastVolumeUndoAt = now;
  return false;
}

async function applyLayerMutation(
  nextCode: string,
  summary: string,
  opts: { pushUndo?: boolean; resetClock?: boolean } = {}
): Promise<boolean> {
  const pushUndo = opts.pushUndo ?? true;
  const resetClock = opts.resetClock ?? false;
  const trimmed = nextCode.trim();
  const labeledCode = trimmed ? ensureLayerLabels(trimmed) || trimmed : "";

  const prevState = state;
  const prevRig = currentRig;

  const response: GeminiLiveCodeResponse = {
    ...snapshotCurrentAsResponse(summary),
    strudelCode: labeledCode,
    intent: {
      action: "layer.mutate",
      genre: state.genre,
      key: state.key,
      bpm: state.bpm,
      detail: summary,
    },
  };

  state = withLabeledStrudelCode(applyLiveCodeResponse(state, response, pushUndo));
  syncRigToCustomCode(state);
  syncHistoryHud();
  hud.renderSession(state);
  syncLayersUiAndRemote(false);
  tvBroadcaster.setSession(state);

  if (!labeledCode) {
    audio.stop();
    hud.setStatus(summary);
    tvBroadcaster.broadcastRemoteState();
  } else if (audio.isPlaying()) {
    const evalResult = await audio.evaluateCode(labeledCode, state.bpm, resetClock);
    if (!evalResult.ok && evalResult.error !== "Superseded") {
      state = prevState;
      currentRig = prevRig;
      syncHistoryHud();
      hud.renderSession(state);
      syncLayersUiAndRemote(false);
      tvBroadcaster.setSession(state);
      hud.setStatus(`Layer update error: ${evalResult.error ?? "unknown"}`, "warn");
      return false;
    }
    hud.setStatus(summary);
    tvBroadcaster.broadcastRemoteState();
  } else {
    hud.setStatus(summary);
    tvBroadcaster.broadcastRemoteState();
  }

  if (
    !applyingSectionSwitch &&
    (state.strudelCode.trim().length > 0 || sectionsStore.activeSectionId !== null)
  ) {
    sectionsStore = updateActiveSection(
      sectionsStore,
      captureSectionSnapshot(state, currentRig)
    );
    syncSectionsUiAndRemote();
  }

  return true;
}

async function handleNewSong(transcript = "new song"): Promise<void> {
  transportVersion++;
  audio.cancelScene();
  audio.stop();
  midi.cancel();
  commandQueue = [];
  lastVolumeUndoAt = 0;
  lastVolumeUndoLayerId = null;

  const sectionsSnapshot = cloneSectionsStoreForHistory(sectionsStore);
  state = resetToNewSong(state, sectionsSnapshot);
  currentRig = defaultRig();
  sectionsStore = resetSections();
  saveSectionsState(sectionsStore);
  hud.renderSections(sectionsStore);

  stage.updateVisuals(state.visuals);
  stage.evaluateVisualCode("");
  stage.setLiveTypography({
    songTitle: state.songTitle,
    genre: state.genre,
    bpm: state.bpm,
    sections: state.sections,
    lyrics: state.lyrics,
    lastSummary: state.lastSummary,
  });
  stage.triggerTransitionPulse(1.0);

  hud.resetLayersPanelForFreshSong();
  syncHistoryHud();
  hud.renderSession(state);
  syncLayersUiAndRemote(false);
  refreshUsageHud();

  const ev: StreamEvent = {
    t: elapsedTimestamp(),
    event: "system.info",
    source: "local",
    transcript,
    intent: {
      action: "compose.new_song",
      genre: state.genre,
      key: state.key,
      bpm: state.bpm,
      detail: state.lastSummary,
    },
  };
  hud.pushEvent(ev);
  tvBroadcaster.pushEvent(ev);
  hud.setStatus("Started new song (C major · 80 BPM) — Undo restores your previous song.");
  tvBroadcaster.setSession(state);
  tvBroadcaster.showToast("✨ NEW SONG", "C major · 80 BPM (Undo restores previous)", "#34d399");
  tvBroadcaster.broadcastRemoteState();
}

async function executeLayerVoiceCommand(
  cmd: LayerVoiceCommand,
  transcript: string
): Promise<void> {
  switch (cmd.kind) {
    case "new-song": {
      await handleNewSong(transcript);
      return;
    }
    case "mute": {
      const nextCode = toggleLayerMute(state.strudelCode, cmd.layerId, cmd.muted);
      await applyLayerMutation(
        nextCode,
        cmd.muted ? `Muted ${cmd.layerName}` : `Unmuted ${cmd.layerName}`,
        { pushUndo: true }
      );
      return;
    }
    case "solo": {
      const nextCode = toggleLayerSolo(state.strudelCode, cmd.layerId, cmd.solo);
      await applyLayerMutation(
        nextCode,
        cmd.solo ? `Soloed ${cmd.layerName}` : `Unsoloed ${cmd.layerName}`,
        { pushUndo: true }
      );
      return;
    }
    case "unsolo-all": {
      const layers = parseLayers(state.strudelCode);
      const soloed = layers.filter((l) => l.solo);
      if (soloed.length === 0) {
        hud.setStatus("No layers are currently soloed.");
        return;
      }
      let nextCode = state.strudelCode;
      for (const layer of soloed) {
        nextCode = toggleLayerSolo(nextCode, layer.id, false);
      }
      await applyLayerMutation(nextCode, "Cleared all solos", { pushUndo: true });
      return;
    }
    case "set-volume": {
      const nextCode = setLayerVolume(state.strudelCode, cmd.layerId, cmd.volume);
      await applyLayerMutation(
        nextCode,
        `${cmd.layerName} volume ${Math.round(cmd.volume * 100)}%`,
        { pushUndo: true }
      );
      return;
    }
    case "delete": {
      const nextCode = deleteLayer(state.strudelCode, cmd.layerId);
      await applyLayerMutation(nextCode, `Deleted ${cmd.layerName}`, { pushUndo: true });
      return;
    }
    case "rename": {
      const nextCode = renameLayer(state.strudelCode, cmd.layerId, cmd.newName);
      await applyLayerMutation(
        nextCode,
        `Renamed ${cmd.layerName} to ${cmd.newName}`,
        { pushUndo: true }
      );
      return;
    }
  }
}

const audio = createLiveAudioEngine();
const vocalRecorder = createVocalRecorder();
const stage = createStageController();
const client = createLiveCoderClient({
  apiKey: settings.provider === "gemini" ? settings.apiKey : "",
  model: settings.model,
  sessionCap: settings.sessionCap,
});
const rawHud = createHudController();
let lastStatusMessage = "";
let lastStatusLevel: "info" | "warn" | "error" = "info";
const studioRecentEvents: StreamEvent[] = [];
let singBusy = false;
let pcMutedState = false;
let tvBroadcasterReady = false;

const hud: typeof rawHud = {
  ...rawHud,
  setStatus(message, level = "info") {
    lastStatusMessage = message;
    lastStatusLevel = level;
    rawHud.setStatus(message, level);
    if (tvBroadcasterReady) {
      tvBroadcaster.broadcastHudStatus(message, level);
    }
  },
  pushEvent(ev) {
    studioRecentEvents.push(ev);
    if (studioRecentEvents.length > 12) {
      studioRecentEvents.shift();
    }
    rawHud.pushEvent(ev);
  },
};

function getActiveDrumKitId(): string | undefined {
  const patterns = [
    ...Object.values(currentRig.tracks).filter((p): p is string => Boolean(p)),
    ...(state.strudelCode ? [state.strudelCode] : []),
  ];
  return findKitInPatterns(patterns)?.id;
}

function isValidSceneArchetype(val: unknown): val is SceneArchetype {
  return typeof val === "string" && (SCENE_ARCHETYPES as readonly string[]).includes(val);
}

function isValidVisualQualityMode(val: unknown): val is VisualQualityMode {
  return val === "auto" || val === "low" || val === "medium" || val === "high";
}

function setPcMutedSynced(muted: boolean): void {
  pcMutedState = muted;
  audio.setLocalOutputMuted(muted);
  hud.setPhoneMuteState(muted);
  tvBroadcaster.setPcMuted(muted);
  tvBroadcaster.broadcastRemoteState();
}

function performToggleBackend(): { ok: boolean; message: string; backend: AiBackend } {
  if (aiBackend === "claude") {
    if (!agyCli.available) {
      const msg = "Antigravity CLI not installed — cannot switch backend";
      hud.setStatus(msg, "warn");
      return { ok: false, message: msg, backend: aiBackend };
    }
    aiBackend = "antigravity";
    saveBackend(aiBackend);
    hud.setBackendState(aiBackend, agyCli);
    hud.setAiModeState(aiMode);
    const msg = "Switched to Antigravity (gemini-helium-medium, $0 quota cost)";
    hud.setStatus(msg);
    refreshUsageHud();
    tvBroadcaster.broadcastRemoteState();
    return { ok: true, message: msg, backend: aiBackend };
  }
  aiBackend = "claude";
  saveBackend(aiBackend);
  hud.setBackendState(aiBackend, agyCli);
  hud.setAiModeState(aiMode);
  const msg = claudeCliAvailable
    ? "Switched to Claude Code ($0 API cost)"
    : "Switched to Claude Code (not detected yet)";
  hud.setStatus(msg);
  refreshUsageHud();
  tvBroadcaster.broadcastRemoteState();
  return { ok: true, message: msg, backend: aiBackend };
}

function performToggleAiMode(): { aiMode: AiMode; message: string } {
  aiMode = aiMode === "creative" ? "literal" : "creative";
  saveAiMode(aiMode);
  hud.setAiModeState(aiMode);
  const message =
    aiMode === "literal"
      ? "AI Mode: Literal — changes only what you ask, keeps existing layers untouched."
      : "AI Mode: Creative — full producer & 3D world mode.";
  hud.setStatus(message);
  tvBroadcaster.broadcastRemoteState();
  return { aiMode, message };
}

function performSetVisualQuality(next: VisualQualityMode): {
  mode: VisualQualityMode;
  activeTier: string;
  fps: number;
  message: string;
} {
  stage.setQualityMode(next);
  const stats = stage.getQualityStats();
  hud.setVisualQualityState(stats.mode, stats.activeTier, stats.fps);
  const message = `3D Graphics Quality set to ${stats.mode.toUpperCase()} (active: ${stats.activeTier})`;
  hud.setStatus(message);
  tvBroadcaster.broadcastRemoteState();
  return {
    mode: stats.mode,
    activeTier: stats.activeTier,
    fps: Math.round(stats.fps),
    message,
  };
}

function performCycleVisualQuality() {
  const current = stage.getQualityStats().mode;
  return performSetVisualQuality(cycleVisualQualityMode(current));
}

function performTogglePlayAll(): { playAll: boolean; message: string } {
  sectionsStore = togglePlayAll(sectionsStore);
  playAllSectionStartBar = audio.getMeterSnapshot().currentBar;
  syncSectionsUiAndRemote();
  const message = sectionsStore.playAll
    ? `Play All ON — cycling ${sectionsStore.sections.length} sections (${sectionsStore.playAllBars} bars each)`
    : "Play All OFF — looping active section";
  hud.setStatus(message);
  return { playAll: sectionsStore.playAll, message };
}

async function performToggleTvBroadcast(): Promise<{ streaming: boolean; message: string }> {
  if (tvManuallyStarted) {
    tvBroadcaster.stop(); // closes TV peer only; signaling (SSE) stays alive
    tvManuallyStarted = false;
    hud.setTvBroadcastState(false);
    stage.setBroadcastActive(false);
    tvBroadcaster.broadcastRemoteState();
    return { streaming: false, message: "TV Broadcast stopped." };
  }
  await audio.init();
  tvBroadcaster.start(); // idempotent — signaling already running
  tvManuallyStarted = true;
  hud.setTvBroadcastState(true);
  stage.setBroadcastActive(true);
  tvBroadcaster.broadcastRemoteState();
  return { streaming: true, message: "TV Broadcast armed." };
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function handleRemoteCommand(command: RemoteCommand): void {
  const ack = (
    status: "received" | "progress" | "ok" | "error",
    message?: string,
    data?: Record<string, unknown>
  ): void => {
    if (!command.cmdId) return;
    tvBroadcaster.sendCommandAck({
      cmdId: command.cmdId,
      clientId: command.clientId,
      cmd: command.cmd,
      status,
      message,
      data,
    });
  };

  ack("received");

  switch (command.cmd) {
    case "ping": {
      ack("ok", "pong", { serverTime: Date.now() });
      break;
    }
    case "request-state": {
      tvBroadcaster.broadcastRemoteState();
      ack("ok", "State broadcasted");
      break;
    }
    case "cycle-overlay": {
      const order: TvOverlayMode[] = ["stream", "code", "cinema"];
      const idx = order.indexOf(tvBroadcaster.getOverlayMode());
      const next = order[(idx + 1) % order.length] ?? "stream";
      tvBroadcaster.setOverlayMode(next);
      hud.setTvOverlayMode(next);
      ack("ok", `Overlay: ${next}`, { overlayMode: next });
      break;
    }
    case "set-overlay": {
      const val = command.value;
      if (val === "stream" || val === "code" || val === "cinema") {
        tvBroadcaster.setOverlayMode(val);
        hud.setTvOverlayMode(val);
        ack("ok", `Overlay: ${val}`, { overlayMode: val });
      } else {
        ack("error", "Invalid overlay mode");
      }
      break;
    }
    case "stop": {
      hush();
      tvBroadcaster.showToast("🔇 HUSHED", "Press PLAY / SPACE to resume", "#fbbf24");
      hud.setStatus("Hushed from remote.");
      ack("ok", "Hushed", { isPlaying: false });
      break;
    }
    case "arm-audio": {
      void audio
        .init()
        .then(async () => {
          hud.setStatus("TV Audio ARMED — ready for live edits!");
          if (state.strudelCode && !audio.isPlaying()) {
            await audio.evaluateCode(state.strudelCode, state.bpm);
          }
          tvBroadcaster.broadcastRemoteState();
          ack("ok", "Audio armed", { isPlaying: audio.isPlaying() });
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          hud.setStatus(`Arm audio failed: ${msg}`, "error");
          ack("error", msg);
        });
      break;
    }
    case "toggle-play": {
      if (audio.isPlaying()) {
        hush();
        tvBroadcaster.showToast("🔇 HUSHED", "Press PLAY / SPACE to resume", "#fbbf24");
        tvBroadcaster.broadcastRemoteState();
        hud.setStatus("Hushed from remote.");
        ack("ok", "Hushed", { isPlaying: false });
      } else if (state.strudelCode) {
        void audio
          .evaluateCode(state.strudelCode, state.bpm)
          .then((res) => {
            if (res.ok) {
              tvBroadcaster.showToast("▶ BACK LIVE", `${state.genre} · ${state.bpm} BPM`, "#34d399");
              tvBroadcaster.broadcastRemoteState();
              hud.setStatus(`Resumed: ${state.genre} @ ${state.bpm} BPM`);
              ack("ok", "Resumed playback", { isPlaying: true });
            } else {
              ack("error", res.error ?? "Failed to resume playback");
            }
          })
          .catch((err) => {
            ack("error", err instanceof Error ? err.message : String(err));
          });
      } else {
        ack("error", "No pattern loaded yet");
      }
      break;
    }
    case "vibe": {
      const prompt = typeof command.value === "string" ? command.value.trim() : "";
      if (!prompt) {
        ack("error", "Empty prompt");
        break;
      }
      ack("progress", `Processing "${prompt.slice(0, 48)}"...`);
      void handleText(prompt)
        .then(() => {
          ack("ok", `Applied: ${prompt.slice(0, 60)}`);
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "reload-live-scene": {
      void applyResponse(latestLiveScene, "audio.swap", "gemini")
        .then((ok) => {
          if (ok) {
            syncRigToCustomCode(state);
            ack("ok", "Reloaded live scene");
          } else {
            ack("error", "Failed to reload live scene");
          }
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "undo": {
      void handleUndo()
        .then((ok) => {
          if (ok) ack("ok", "Undid last change");
          else ack("error", "Nothing to undo");
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "redo": {
      void handleRedo()
        .then((ok) => {
          if (ok) ack("ok", "Redid change");
          else ack("error", "Nothing to redo");
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "new-song": {
      void handleNewSong("new song")
        .then(() => {
          ack("ok", "Started new song (C major · 80 BPM)");
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "set-layer-volume": {
      const payload = asRecord(command.value);
      const id = typeof payload?.id === "string" ? payload.id.trim() : "";
      const rawVol = typeof payload?.volume === "number" ? payload.volume : Number(payload?.volume);
      if (!id || !Number.isFinite(rawVol)) {
        ack("error", "Expected { id, volume }");
        break;
      }
      const volume = Math.min(1.5, Math.max(0, rawVol));
      const layers = parseLayers(state.strudelCode);
      const target = layers.find((l) => l.id === id);
      if (!target) {
        ack("error", `Layer not found: ${id}`);
        break;
      }
      const nextCode = setLayerVolume(state.strudelCode, id, volume);
      const summary = `${target.name} volume ${Math.round(volume * 100)}%`;
      void applyLayerMutation(nextCode, summary, { pushUndo: shouldPushVolumeUndo(id) })
        .then((ok) => {
          if (ok) ack("ok", summary, { id, volume });
          else ack("error", `Failed to set volume for ${target.name}`);
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "toggle-layer-mute": {
      const payload = asRecord(command.value);
      const id =
        typeof command.value === "string"
          ? command.value.trim()
          : typeof payload?.id === "string"
          ? payload.id.trim()
          : "";
      if (!id) {
        ack("error", "Expected { id, muted? }");
        break;
      }
      const layers = parseLayers(state.strudelCode);
      const target = layers.find((l) => l.id === id);
      if (!target) {
        ack("error", `Layer not found: ${id}`);
        break;
      }
      const explicitMuted = typeof payload?.muted === "boolean" ? payload.muted : undefined;
      const nextMuted = explicitMuted !== undefined ? explicitMuted : !target.muted;
      const nextCode = toggleLayerMute(state.strudelCode, id, explicitMuted);
      const summary = nextMuted ? `Muted ${target.name}` : `Unmuted ${target.name}`;
      void applyLayerMutation(nextCode, summary, { pushUndo: true })
        .then((ok) => {
          if (ok) ack("ok", summary, { id, muted: nextMuted });
          else ack("error", `Failed to toggle mute for ${target.name}`);
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "toggle-layer-solo": {
      const payload = asRecord(command.value);
      const id =
        typeof command.value === "string"
          ? command.value.trim()
          : typeof payload?.id === "string"
          ? payload.id.trim()
          : "";
      if (!id) {
        ack("error", "Expected { id, solo? }");
        break;
      }
      const layers = parseLayers(state.strudelCode);
      const target = layers.find((l) => l.id === id);
      if (!target) {
        ack("error", `Layer not found: ${id}`);
        break;
      }
      const explicitSolo = typeof payload?.solo === "boolean" ? payload.solo : undefined;
      const nextSolo = explicitSolo !== undefined ? explicitSolo : !target.solo;
      const nextCode = toggleLayerSolo(state.strudelCode, id, explicitSolo);
      const summary = nextSolo ? `Soloed ${target.name}` : `Unsoloed ${target.name}`;
      void applyLayerMutation(nextCode, summary, { pushUndo: true })
        .then((ok) => {
          if (ok) ack("ok", summary, { id, solo: nextSolo });
          else ack("error", `Failed to toggle solo for ${target.name}`);
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "rename-layer": {
      const payload = asRecord(command.value);
      const id = typeof payload?.id === "string" ? payload.id.trim() : "";
      const name = typeof payload?.name === "string" ? payload.name.trim() : "";
      if (!id || !name) {
        ack("error", "Expected { id, name }");
        break;
      }
      const layers = parseLayers(state.strudelCode);
      const target = layers.find((l) => l.id === id);
      if (!target) {
        ack("error", `Layer not found: ${id}`);
        break;
      }
      const nextCode = renameLayer(state.strudelCode, id, name);
      const summary = `Renamed ${target.name} to ${name}`;
      void applyLayerMutation(nextCode, summary, { pushUndo: true })
        .then((ok) => {
          if (ok) ack("ok", summary, { id, name });
          else ack("error", `Failed to rename ${target.name}`);
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "delete-layer": {
      const payload = asRecord(command.value);
      const id =
        typeof command.value === "string"
          ? command.value.trim()
          : typeof payload?.id === "string"
          ? payload.id.trim()
          : "";
      if (!id) {
        ack("error", "Expected { id }");
        break;
      }
      const layers = parseLayers(state.strudelCode);
      const target = layers.find((l) => l.id === id);
      if (!target) {
        ack("error", `Layer not found: ${id}`);
        break;
      }
      const nextCode = deleteLayer(state.strudelCode, id);
      const summary = `Deleted ${target.name}`;
      void applyLayerMutation(nextCode, summary, { pushUndo: true })
        .then((ok) => {
          if (ok) ack("ok", summary, { id });
          else ack("error", `Failed to delete ${target.name}`);
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "bpm-delta": {
      const delta = typeof command.value === "number" ? command.value : Number(command.value);
      if (!Number.isFinite(delta) || delta === 0 || !state.strudelCode) {
        ack("error", !state.strudelCode ? "No active pattern" : "Invalid BPM delta");
        break;
      }
      const nextBpm = Math.min(200, Math.max(60, Math.round(state.bpm + delta)));
      const updatedCode = /setcpm\([^)]+\)/u.test(state.strudelCode)
        ? state.strudelCode.replace(/setcpm\([^)]+\)/u, `setcpm(${nextBpm}/4)`)
        : `setcpm(${nextBpm}/4)\n${state.strudelCode}`;
      currentRig = { ...currentRig, bpm: nextBpm };
      void applyResponse(
        {
          ...snapshotCurrentAsResponse(`Tempo nudged to ${nextBpm} BPM`),
          bpm: nextBpm,
          strudelCode: updatedCode,
          intent: {
            action: "compose.set_bpm",
            genre: state.genre,
            bpm: nextBpm,
            detail: `${nextBpm} BPM`,
          },
        },
        "audio.swap",
        "local"
      )
        .then((ok) => {
          if (ok) ack("ok", `BPM set to ${nextBpm}`, { bpm: nextBpm });
          else ack("error", "Failed to update BPM");
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "set-bpm": {
      const raw = typeof command.value === "number" ? command.value : Number(command.value);
      if (!Number.isFinite(raw)) {
        ack("error", "Invalid BPM value");
        break;
      }
      const nextBpm = Math.min(200, Math.max(60, Math.round(raw)));
      const updatedCode = state.strudelCode
        ? /setcpm\([^)]+\)/u.test(state.strudelCode)
          ? state.strudelCode.replace(/setcpm\([^)]+\)/u, `setcpm(${nextBpm}/4)`)
          : `setcpm(${nextBpm}/4)\n${state.strudelCode}`
        : "";
      currentRig = { ...currentRig, bpm: nextBpm };
      void applyResponse(
        {
          ...snapshotCurrentAsResponse(`Tempo set to ${nextBpm} BPM`),
          bpm: nextBpm,
          strudelCode: updatedCode,
          intent: {
            action: "compose.set_bpm",
            genre: state.genre,
            bpm: nextBpm,
            detail: `${nextBpm} BPM`,
          },
        },
        "audio.swap",
        "local"
      )
        .then((ok) => {
          if (ok) ack("ok", `BPM set to ${nextBpm}`, { bpm: nextBpm });
          else ack("error", "Failed to update BPM");
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "volume": {
      const raw = typeof command.value === "number" ? command.value : Number(command.value);
      if (!Number.isFinite(raw)) {
        ack("error", "Invalid volume");
        break;
      }
      const vol = Math.min(1.5, Math.max(0, raw));
      audio.setMasterVolume(vol);
      tvBroadcaster.showToast(
        `🔊 MASTER VOLUME: ${Math.round(vol * 100)}%`,
        "Adjusted via remote",
        "#60a5fa"
      );
      tvBroadcaster.broadcastRemoteState();
      ack("ok", `Volume ${Math.round(vol * 100)}%`, { masterVolume: audio.getMasterVolume() });
      break;
    }
    case "toggle-pc-mute": {
      const nextMuted = typeof command.value === "boolean" ? command.value : !pcMutedState;
      setPcMutedSynced(nextMuted);
      ack("ok", nextMuted ? "PC audio muted" : "PC audio unmuted", { pcMuted: nextMuted });
      break;
    }
    case "save-favorite": {
      if (!state.strudelCode) {
        hud.setStatus("Nothing playing to bookmark yet.", "warn");
        ack("error", "Nothing playing to bookmark yet");
        break;
      }
      handleSaveFavorite();
      ack("ok", "Saved favorite");
      break;
    }
    case "load-favorite": {
      const id = typeof command.value === "string" ? command.value.trim() : "";
      const fav = favorites.find((f) => f.id === id);
      if (!fav) {
        ack("error", "Favorite not found");
        break;
      }
      void applyResponse(fav.response, "audio.swap", "local")
        .then((ok) => {
          if (ok) ack("ok", `Loaded favorite: ${fav.label}`);
          else ack("error", "Failed to load favorite");
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "toggle-record-wav": {
      handleToggleRecordWav();
      ack("ok", audio.isRecording() ? "WAV recording started" : "WAV recording toggled");
      break;
    }
    case "toggle-record-vocal": {
      void handleToggleRecordVocal()
        .then(() => {
          ack("ok", vocalRecorder.isRecording() ? "Vocal recording started" : "Vocal recording stopped");
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "record-vocal-bars": {
      const bars = Math.min(32, Math.max(1, Number(command.bars ?? command.value ?? 4)));
      const countInBars = Math.min(4, Math.max(0, Number(command.countInBars ?? 1)));
      void handleTimedVocalRecord(bars, countInBars)
        .then(() => {
          ack("ok", `Started ${bars}-bar vocal capture`, { bars, countInBars });
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "export-midi": {
      if (!state.strudelCode) {
        hud.setStatus("Nothing to export yet — start a groove first!", "warn");
        ack("error", "Nothing to export yet");
        break;
      }
      handleExportMidi();
      ack("ok", "Exported MIDI");
      break;
    }
    case "export-project": {
      if (!state.strudelCode && sectionsStore.sections.length === 0) {
        hud.setStatus("Nothing to export yet — start a groove first!", "warn");
        ack("error", "Nothing to export yet");
        break;
      }
      handleExportProject();
      ack("ok", "Exported .strudel.js project");
      break;
    }
    case "toggle-tv-broadcast": {
      void performToggleTvBroadcast()
        .then((res) => {
          ack("ok", res.message, { tvStreaming: res.streaming });
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "toggle-backend": {
      const res = performToggleBackend();
      ack(res.ok ? "ok" : "error", res.message, { backend: res.backend });
      break;
    }
    case "toggle-ai-mode": {
      const res = performToggleAiMode();
      ack("ok", res.message, { aiMode: res.aiMode });
      break;
    }
    case "cycle-visual-quality": {
      const res = performCycleVisualQuality();
      ack("ok", res.message, {
        visualQualityMode: res.mode,
        activeVisualTier: res.activeTier,
        fps: res.fps,
      });
      break;
    }
    case "set-visual-quality": {
      if (!isValidVisualQualityMode(command.value)) {
        ack("error", "Invalid visual quality mode (expected auto|low|medium|high)");
        break;
      }
      const res = performSetVisualQuality(command.value);
      ack("ok", res.message, {
        visualQualityMode: res.mode,
        activeVisualTier: res.activeTier,
        fps: res.fps,
      });
      break;
    }
    case "set-world": {
      if (!isValidSceneArchetype(command.value)) {
        ack("error", "Invalid 3D world archetype");
        break;
      }
      const archetype = command.value;
      currentRig = { ...currentRig, archetype };
      state = {
        ...state,
        visualCode: "",
        visuals: { ...state.visuals, archetype },
        visualRevision: state.visualRevision + 1,
      };
      stage.updateVisuals(state.visuals);
      stage.evaluateVisualCode("");
      stage.triggerTransitionPulse(1.1);
      hud.renderSession(state);
      tvBroadcaster.setSession(state);
      tvBroadcaster.showToast(`🌌 WORLD: ${archetype.toUpperCase()}`, "Switched from remote", state.visuals.palette[0]);
      hud.setStatus(`Switched 3D world to ${archetype}`);
      ack("ok", `World set to ${archetype}`, { world: archetype });
      break;
    }
    case "eval-code": {
      const payload = asRecord(command.value);
      const code =
        typeof command.value === "string"
          ? command.value
          : typeof payload?.code === "string"
          ? payload.code
          : "";
      if (!code.trim()) {
        ack("error", "Empty Strudel code");
        break;
      }
      void applyResponse(
        {
          ...snapshotCurrentAsResponse("Evaluated code from remote"),
          strudelCode: code,
          intent: {
            action: "compose.eval_code",
            genre: state.genre,
            key: state.key,
            bpm: state.bpm,
            detail: "Remote code edit",
          },
        },
        "audio.swap",
        "local"
      )
        .then((ok) => {
          if (ok) {
            syncRigToCustomCode(state);
            ack("ok", "Code evaluated");
          } else {
            ack("error", "Audio eval error — previous groove kept");
          }
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "pick-instrument": {
      const payload = asRecord(command.value);
      const instrumentId =
        typeof command.value === "string"
          ? command.value.trim()
          : typeof payload?.instrumentId === "string"
          ? payload.instrumentId.trim()
          : "";
      const mode = payload?.mode === "swap" ? "swap" : "add";
      const inst = getInstrument(instrumentId) ?? resolveInstrument(instrumentId);
      if (!inst || inst.family === "drums") {
        ack("error", `Instrument not found: ${instrumentId || "(empty)"}`);
        break;
      }
      const phrase = mode === "swap" ? `switch to ${inst.name}` : `add ${inst.name}`;
      void (async () => {
        try {
          const fastResult = tryLocalFastCommand(phrase, state, currentRig);
          if (fastResult) {
            const prevRig = currentRig;
            currentRig = fastResult.newRig;
            const ok = await applyResponse(fastResult.response, "text.prompt", "local", undefined, false, prevRig);
            if (ok) {
              ack("ok", `${mode === "swap" ? "Swapped to" : "Added"} ${inst.name}`, {
                instrumentId: inst.id,
                mode,
              });
            } else {
              ack("error", `Failed to apply ${inst.name}`);
            }
            return;
          }
          if (!currentRig.customCode) {
            const composed = applyComposerActions(
              [
                mode === "swap"
                  ? { action: "set_instrument", track: inst.id, patch: inst.id }
                  : { action: "add_track", track: inst.id, patch: inst.id },
              ],
              state,
              currentRig
            );
            if (!composed.needsFullCode) {
              const prevRig = currentRig;
              currentRig = composed.newRig;
              const ok = await applyResponse(composed.response, "text.prompt", "local", undefined, false, prevRig);
              if (ok) {
                ack("ok", `${mode === "swap" ? "Swapped to" : "Added"} ${inst.name}`, {
                  instrumentId: inst.id,
                  mode,
                });
              } else {
                ack("error", `Failed to apply ${inst.name}`);
              }
              return;
            }
          }
          ack("progress", `Applying ${inst.name}...`);
          await handleText(phrase);
          ack("ok", `${mode === "swap" ? "Swapped to" : "Added"} ${inst.name}`, {
            instrumentId: inst.id,
            mode,
          });
        } catch (err) {
          ack("error", err instanceof Error ? err.message : String(err));
        }
      })();
      break;
    }
    case "pick-drum-kit": {
      const payload = asRecord(command.value);
      const kitId =
        typeof command.value === "string"
          ? command.value.trim()
          : typeof payload?.kitId === "string"
          ? payload.kitId.trim()
          : "";
      const kit = DRUM_KITS.find((k) => k.id === kitId) ?? resolveDrumKit(kitId);
      if (!kit) {
        ack("error", `Drum kit not found: ${kitId || "(empty)"}`);
        break;
      }
      void (async () => {
        try {
          const fastResult = tryLocalFastCommand(`switch drums to ${kit.name}`, state, currentRig);
          if (fastResult) {
            const prevRig = currentRig;
            currentRig = fastResult.newRig;
            const ok = await applyResponse(fastResult.response, "text.prompt", "local", undefined, false, prevRig);
            if (ok) {
              ack("ok", `Switched drums to ${kit.name}`, { kitId: kit.id, kitName: kit.name });
            } else {
              ack("error", `Failed to apply ${kit.name}`);
            }
            return;
          }
          if (state.strudelCode && hasDrumSounds(state.strudelCode)) {
            const swappedCode = swapKitSounds(state.strudelCode, kit);
            const ok = await applyResponse(
              {
                ...snapshotCurrentAsResponse(`Switched drums to ${kit.name}`),
                strudelCode: swappedCode,
                intent: {
                  action: "compose.switch_drum_kit",
                  genre: state.genre,
                  key: state.key,
                  bpm: state.bpm,
                  detail: kit.name,
                },
              },
              "audio.swap",
              "local"
            );
            if (ok) {
              syncRigToCustomCode(state);
              ack("ok", `Switched drums to ${kit.name}`, { kitId: kit.id, kitName: kit.name });
            } else {
              ack("error", `Failed to apply ${kit.name}`);
            }
            return;
          }
          const baseDrumPattern = swapKitSounds('s("bd*4, ~ sd ~ sd, hh*8").gain(0.85)', kit);
          const prevRig = currentRig;
          const nextRig: StudioRig = {
            ...currentRig,
            tracks: { ...currentRig.tracks, drums: baseDrumPattern },
          };
          const strudelCode = compileRigToStrudel(nextRig);
          currentRig = nextRig;
          const ok = await applyResponse(
            {
              transcript: `Added ${kit.name}`,
              intent: { action: "compose.add_layer", detail: kit.name },
              strudelCode,
              bpm: nextRig.bpm,
              key: nextRig.key,
            },
            "audio.swap",
            "local",
            undefined,
            false,
            prevRig
          );
          if (ok) {
            ack("ok", `Added ${kit.name}`, { kitId: kit.id, kitName: kit.name });
          } else {
            ack("error", `Failed to apply ${kit.name}`);
          }
        } catch (err) {
          ack("error", err instanceof Error ? err.message : String(err));
        }
      })();
      break;
    }
    case "sing": {
      const payload = asRecord(command.value);
      const lyrics =
        typeof command.value === "string"
          ? command.value.trim()
          : typeof payload?.lyrics === "string"
          ? payload.lyrics.trim()
          : "";
      if (!lyrics) {
        ack("error", "Singing request had empty lyrics");
        break;
      }
      const voiceVal = payload?.voice === "male" ? "male" : payload?.voice === "female" ? "female" : undefined;
      const barsVal =
        typeof payload?.bars === "number" && Number.isFinite(payload.bars)
          ? payload.bars
          : typeof command.bars === "number" && Number.isFinite(command.bars)
          ? command.bars
          : undefined;
      const singAct: SingAction = {
        action: "sing",
        lyrics,
        ...(voiceVal ? { voice: voiceVal } : {}),
        ...(barsVal !== undefined ? { bars: barsVal } : {}),
      };
      const playback = transportVersion;
      void executeSingAction(singAct, playback, (progressMsg) => {
        ack("progress", progressMsg);
      })
        .then((res) => {
          ack(res.ok ? "ok" : "error", res.message, res.data);
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "add-recorded-vocal": {
      const payload = asRecord(command.value);
      const index = typeof payload?.index === "number" ? payload.index : -1;
      const durationSec = typeof payload?.durationSec === "number" && payload.durationSec > 0 ? payload.durationSec : 2;
      const manifestUrl = typeof payload?.manifestUrl === "string" ? payload.manifestUrl : "/samples/vocals/strudel.json";
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        !manifestUrl.startsWith("/samples/") ||
        manifestUrl.includes("..")
      ) {
        hud.setStatus("Rejected invalid phone vocal take.", "warn");
        ack("error", "Invalid phone vocal take reference");
        break;
      }
      void (async () => {
        try {
          ack("progress", "Loading vocal take in Studio...");
          await audio.init();
          await audio.loadSampleUrls([manifestUrl], true);
          const { pattern, bars } = buildVocalTrackPattern(index, durationSec, state.bpm);
          const ok = await applyRecordedLayer("vocal", pattern, {
            summary: `Phone vocal:${index} (${bars} bar${bars === 1 ? "" : "s"})`,
            sampleUrl: manifestUrl,
          });
          if (ok) {
            tvBroadcaster.showToast(
              `🎤 PHONE VOCAL QUEUED (${bars} BAR${bars === 1 ? "" : "S"})`,
              `s("vocal:${index}") lands on next bar`,
              "#f472b6"
            );
            tvBroadcaster.broadcastRemoteState({ lastVocal: `vocal:${index}` });
            ack("ok", `Added vocal:${index} (${bars} bar${bars === 1 ? "" : "s"})`, {
              index,
              bars,
              sampleToken: `vocal:${index}`,
            });
          } else {
            ack("error", "Failed to apply vocal take");
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          hud.setStatus(`Phone vocal error: ${msg}`, "error");
          ack("error", msg);
        }
      })();
      break;
    }
    case "add-recorded-instrument": {
      const payload = asRecord(command.value);
      const rawSound = typeof payload?.sound === "string" ? payload.sound : "synth";
      const sound: RecordedInstrument = isRecordedInstrument(rawSound) ? rawSound : "synth";
      if (typeof payload?.index === "number") {
        const index = payload.index;
        const manifestUrl = typeof payload.manifestUrl === "string" ? payload.manifestUrl : "";
        if (
          !Number.isInteger(index) ||
          index < 0 ||
          !manifestUrl.startsWith("/samples/") ||
          manifestUrl.includes("..")
        ) {
          hud.setStatus("Rejected invalid phone instrument take.", "warn");
          ack("error", "Invalid phone instrument take reference");
          break;
        }
        void (async () => {
          try {
            ack("progress", "Analyzing melody in Studio...");
            hud.setStatus(`Analyzing phone ${sound} take...`);
            const { samples, sampleRate } = await loadRecordedTakeMono(index, manifestUrl);
            const freshSong = isBlankSongCanvas(
              state.strudelCode,
              Object.keys(currentRig.tracks).length
            );
            const analyzed = analyzeHumTake(samples, sampleRate, state.bpm, state.key, {
              estimateTempo: freshSong,
            });
            const pattern = buildInstrumentTrackPattern(analyzed.clip, sound);
            if (!pattern) {
              const noNotesMsg =
                "No melody notes detected from phone take — try humming closer to the mic.";
              hud.setStatus(noNotesMsg, "warn");
              ack("error", noNotesMsg);
              return;
            }
            const ok = await applyRecordedLayer("melody", pattern, {
              summary: `Phone ${sound} melody (${analyzed.noteCount} notes)`,
              bpm: freshSong ? analyzed.bpm : undefined,
            });
            if (ok) {
              tvBroadcaster.showToast(
                `🎹 PHONE ${sound.toUpperCase()} QUEUED`,
                `${analyzed.noteCount} notes · lands on next bar`,
                "#38bdf8"
              );
              tvBroadcaster.broadcastRemoteState();
              ack("ok", `Added ${sound} melody (${analyzed.noteCount} notes)`, {
                noteCount: analyzed.noteCount,
                bars: analyzed.bars,
                bpm: analyzed.bpm,
                sound,
              });
            } else {
              ack("error", "Failed to apply analyzed melody");
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            hud.setStatus(`Phone instrument error: ${msg}`, "error");
            ack("error", msg);
          }
        })();
        break;
      }
      const clip = typeof payload?.clip === "string" ? payload.clip : "";
      const summary = typeof payload?.summary === "string" ? payload.summary : `${sound} melody`;
      if (!clip || !isValidPerformClip(clip)) {
        hud.setStatus("Rejected invalid phone instrument clip.", "warn");
        ack("error", "Invalid phone instrument clip");
        break;
      }
      const pattern = buildInstrumentTrackPattern(clip, sound);
      if (!pattern) {
        hud.setStatus("Could not build melody from phone clip.", "warn");
        ack("error", "Could not build melody from phone clip");
        break;
      }
      void applyRecordedLayer("melody", pattern, {
        summary: `Phone ${sound} melody: ${summary}`,
      })
        .then((ok) => {
          if (ok) {
            tvBroadcaster.showToast(
              `🎹 PHONE ${sound.toUpperCase()} QUEUED`,
              `${summary} (lands next bar)`,
              "#38bdf8"
            );
            ack("ok", `Added ${sound} melody: ${summary}`, { sound });
          } else {
            ack("error", "Failed to apply melody clip");
          }
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "add-recorded-drums": {
      const payload = asRecord(command.value);
      const kitQuery = typeof payload?.kit === "string" ? payload.kit.trim() : "";
      const resolvedKit = kitQuery
        ? DRUM_KITS.find((k) => k.id === kitQuery) ?? resolveDrumKit(kitQuery)
        : null;
      if (typeof payload?.index === "number") {
        const index = payload.index;
        const manifestUrl = typeof payload.manifestUrl === "string" ? payload.manifestUrl : "";
        if (
          !Number.isInteger(index) ||
          index < 0 ||
          !manifestUrl.startsWith("/samples/") ||
          manifestUrl.includes("..")
        ) {
          hud.setStatus("Rejected invalid phone drum take.", "warn");
          ack("error", "Invalid phone drum take reference");
          break;
        }
        void (async () => {
          try {
            ack("progress", "Analyzing drums in Studio...");
            hud.setStatus("Analyzing phone drum take...");
            const { samples, sampleRate } = await loadRecordedTakeMono(index, manifestUrl);
            const freshSong = isBlankSongCanvas(
              state.strudelCode,
              Object.keys(currentRig.tracks).length
            );
            const analyzed = analyzeBeatboxTake(samples, sampleRate, state.bpm, {
              estimateTempo: freshSong,
            });
            let pattern = buildBeatboxTrackPattern(analyzed.clip);
            if (!pattern) {
              const noHitsMsg =
                "No drum hits detected from phone take — try beatboxing closer to the mic.";
              hud.setStatus(noHitsMsg, "warn");
              ack("error", noHitsMsg);
              return;
            }
            if (resolvedKit) {
              pattern = swapKitSounds(pattern, resolvedKit);
            }
            const ok = await applyRecordedLayer("beatbox", pattern, {
              summary: resolvedKit
                ? `Phone beatbox drums (${resolvedKit.name})`
                : "Phone beatbox drums",
              bpm: freshSong ? analyzed.bpm : undefined,
            });
            if (ok) {
              tvBroadcaster.showToast(
                "🥁 PHONE BEATBOX QUEUED",
                resolvedKit ? `${resolvedKit.name} · lands on next bar` : "Lands on next bar",
                "#fbbf24"
              );
              tvBroadcaster.broadcastRemoteState();
              ack("ok", `Added beatbox drums (${analyzed.noteCount} hits)`, {
                hitCount: analyzed.noteCount,
                bars: analyzed.bars,
                bpm: analyzed.bpm,
                ...(resolvedKit ? { kit: resolvedKit.id } : {}),
              });
            } else {
              ack("error", "Failed to apply analyzed drums");
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            hud.setStatus(`Phone drums error: ${msg}`, "error");
            ack("error", msg);
          }
        })();
        break;
      }
      const clip = typeof payload?.clip === "string" ? payload.clip : "";
      const summary = typeof payload?.summary === "string" ? payload.summary : "beatbox drums";
      if (!clip || !isValidPerformClip(clip)) {
        hud.setStatus("Rejected invalid phone drum clip.", "warn");
        ack("error", "Invalid phone drum clip");
        break;
      }
      let pattern = buildBeatboxTrackPattern(clip);
      if (!pattern) {
        hud.setStatus("Could not build drums from phone clip.", "warn");
        ack("error", "Could not build drums from phone clip");
        break;
      }
      if (resolvedKit) {
        pattern = swapKitSounds(pattern, resolvedKit);
      }
      void applyRecordedLayer("beatbox", pattern, {
        summary: `Phone beatbox: ${summary}`,
      })
        .then((ok) => {
          if (ok) {
            tvBroadcaster.showToast(
              "🥁 PHONE BEATBOX QUEUED",
              `${summary} (lands next bar)`,
              "#fbbf24"
            );
            ack("ok", `Added beatbox: ${summary}`, {
              ...(resolvedKit ? { kit: resolvedKit.id } : {}),
            });
          } else {
            ack("error", "Failed to apply drum clip");
          }
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "merge-clip": {
      const payload = asRecord(command.value);
      const clip =
        typeof payload?.clip === "string"
          ? payload.clip
          : typeof command.value === "string"
          ? command.value
          : "";
      const mode = typeof payload?.mode === "string" ? payload.mode : "perform";
      const summary = typeof payload?.summary === "string" ? payload.summary : clip.slice(0, 42);
      if (clip && mergeClip(clip)) {
        const icon = mode === "beatbox" ? "🥁" : "🎤";
        const label = mode === "beatbox" ? "PHONE BEATBOX QUEUED" : "PHONE HUM QUEUED";
        tvBroadcaster.showToast(`${icon} ${label}`, `${summary} (lands next bar)`, "#34d399");
        stage.setLiveTypography({
          songTitle: label,
          genre: state.genre,
          bpm: state.bpm,
          sections: state.sections,
          lyrics: [summary],
          lastSummary: summary,
        });
        hud.setStatus(`${icon} Queued phone ${mode}: ${summary}`);
        ack("ok", `Queued ${mode}: ${summary}`);
      } else {
        ack("error", "Invalid or empty clip");
      }
      break;
    }
    case "scene": {
      const name = typeof command.value === "string" ? command.value.trim().toLowerCase() : "";
      if (!name) {
        ack("error", "Scene name required");
        break;
      }
      const next = queueScene(state, name);
      if (next === state) {
        tvBroadcaster.showToast(`⚠ SCENE EMPTY: ${name.toUpperCase()}`, "Tap Save first", "#fbbf24");
        hud.setStatus(`Empty scene ${name}. Tap Save first.`, "warn");
        ack("error", `Empty scene: ${name}`);
      } else {
        void launch(next, true);
        tvBroadcaster.showToast(`🎛 SCENE QUEUED: ${name.toUpperCase()}`, "Landing on next bar", "#00e5ff");
        ack("ok", `Queued scene ${name}`, { scene: name });
      }
      break;
    }
    case "save-scene": {
      const name = typeof command.value === "string" && command.value.trim()
        ? command.value.trim().toLowerCase()
        : "drop";
      state = saveScene(state, name);
      syncHistoryHud();
      tvBroadcaster.showToast(`💾 SAVED SCENE: ${name.toUpperCase()}`, "Instant recall from Phone or TV", "#fbbf24");
      hud.setStatus(`Saved scene ${name}`);
      tvBroadcaster.broadcastRemoteState();
      ack("ok", `Saved scene ${name}`, { scene: name });
      break;
    }
    case "goto-section": {
      const target = typeof command.value === "string" ? command.value.trim() : "";
      if (!target) {
        ack("error", "Section target required");
        break;
      }
      void switchToSection(target)
        .then((ok) => {
          ack(ok ? "ok" : "error", ok ? `Switched to section "${target}"` : `Could not switch to "${target}"`);
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "new-section": {
      const payload = asRecord(command.value);
      const name =
        typeof command.value === "string" && command.value.trim()
          ? command.value.trim()
          : typeof payload?.name === "string" && payload.name.trim()
          ? payload.name.trim()
          : undefined;
      void executeSectionAction({ action: "section", op: "new", ...(name ? { name } : {}) })
        .then((ok) => {
          ack(ok ? "ok" : "error", ok ? "Created new section" : "Failed to create section");
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "rename-section": {
      const payload = asRecord(command.value);
      const id = typeof payload?.id === "string" && payload.id.trim() ? payload.id.trim() : undefined;
      const name =
        typeof payload?.name === "string"
          ? payload.name.trim()
          : typeof command.value === "string"
          ? command.value.trim()
          : "";
      if (!name) {
        ack("error", "Section name required");
        break;
      }
      if (id) {
        const res = renameSection(sectionsStore, id, name);
        if (!res.section) {
          ack("error", `Section not found: ${id}`);
          break;
        }
        sectionsStore = res.store;
        syncSectionsUiAndRemote();
        hud.setStatus(`Renamed section to "${res.section.name}"`);
        tvBroadcaster.showToast("✎ RENAMED SECTION", res.section.name, "#a78bfa");
        ack("ok", `Renamed section to "${res.section.name}"`, { id: res.section.id, name: res.section.name });
      } else {
        void executeSectionAction({ action: "section", op: "rename", name })
          .then((ok) => {
            ack(ok ? "ok" : "error", ok ? `Renamed section to "${name}"` : "Could not rename section");
          })
          .catch((err) => {
            ack("error", err instanceof Error ? err.message : String(err));
          });
      }
      break;
    }
    case "delete-section": {
      const payload = asRecord(command.value);
      const id =
        typeof payload?.id === "string" && payload.id.trim()
          ? payload.id.trim()
          : typeof command.value === "string" && command.value.trim()
          ? command.value.trim()
          : undefined;
      void executeSectionAction({ action: "section", op: "delete", ...(id ? { name: id } : {}) })
        .then((ok) => {
          ack(ok ? "ok" : "error", ok ? "Deleted section" : "Section not found");
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "next-section": {
      if (sectionsStore.sections.length === 0) {
        ack("error", "No saved sections");
        break;
      }
      const curIdx = sectionsStore.sections.findIndex((s) => s.id === sectionsStore.activeSectionId);
      const nextIdx = curIdx >= 0 ? (curIdx + 1) % sectionsStore.sections.length : 0;
      const target = sectionsStore.sections[nextIdx]!;
      void switchToSection(target.id)
        .then((ok) => {
          ack(ok ? "ok" : "error", ok ? `Section: ${target.name}` : `Could not switch to ${target.name}`, {
            sectionId: target.id,
            sectionName: target.name,
          });
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "prev-section": {
      if (sectionsStore.sections.length === 0) {
        ack("error", "No saved sections");
        break;
      }
      const curIdx = sectionsStore.sections.findIndex((s) => s.id === sectionsStore.activeSectionId);
      const prevIdx =
        curIdx >= 0
          ? (curIdx - 1 + sectionsStore.sections.length) % sectionsStore.sections.length
          : sectionsStore.sections.length - 1;
      const target = sectionsStore.sections[prevIdx]!;
      void switchToSection(target.id)
        .then((ok) => {
          ack(ok ? "ok" : "error", ok ? `Section: ${target.name}` : `Could not switch to ${target.name}`, {
            sectionId: target.id,
            sectionName: target.name,
          });
        })
        .catch((err) => {
          ack("error", err instanceof Error ? err.message : String(err));
        });
      break;
    }
    case "toggle-play-all": {
      const res = performTogglePlayAll();
      ack("ok", res.message, { playAll: res.playAll });
      break;
    }
    case "update-settings": {
      const payload = asRecord(command.value);
      if (!payload) {
        ack("error", "Invalid settings payload");
        break;
      }
      const nextProvider =
        payload.provider === "subscription" || payload.provider === "gemini"
          ? payload.provider
          : settings.provider;
      const nextAutoDuck =
        typeof payload.autoDuck === "boolean" ? payload.autoDuck : settings.autoDuck;
      const nextSensitivity =
        typeof payload.sensitivity === "number" && Number.isFinite(payload.sensitivity)
          ? Math.min(1, Math.max(0.01, payload.sensitivity))
          : settings.sensitivity;
      // Preserve apiKey, model, sessionCap — never leak or overwrite apiKey from remote.
      settings = {
        ...settings,
        provider: nextProvider,
        autoDuck: nextAutoDuck,
        sensitivity: nextSensitivity,
      };
      saveSettings(settings);
      client.setConfig({
        apiKey: settings.provider === "gemini" ? settings.apiKey : "",
        model: settings.model,
        sessionCap: settings.sessionCap,
      });
      voice.setSensitivity(settings.sensitivity);
      refreshUsageHud();
      tvBroadcaster.broadcastRemoteState();
      hud.setStatus("Updated studio settings from remote.");
      ack("ok", "Settings updated", {
        settings: {
          provider: settings.provider,
          autoDuck: settings.autoDuck,
          sensitivity: settings.sensitivity,
        },
      });
      break;
    }
    default: {
      ack("error", `Unknown remote command: ${command.cmd}`);
      break;
    }
  }
}

const tvBroadcaster = createTvBroadcaster({
  stageCanvas: canvas,
  ensureAudioReady: () => audio.init(),
  getAudioStream: () => audio.getBroadcastAudioStream(),
  getAudioMeter: () => audio.getMeterSnapshot(),
  getSectionsState: () => buildRemoteSectionsPayload(sectionsStore),
  getExtraRemoteState: () => {
    const q = stage.getQualityStats();
    return {
      strudelCode: state.strudelCode,
      canUndo: state.undoStack.length > 0,
      canRedo: state.redoStack.length > 0,
      masterVolume: audio.getMasterVolume(),
      backend: aiBackend,
      agyAvailable: agyCli.available,
      agyQuotaPct: agyCli.quotaPct,
      aiMode,
      visualQualityMode: q.mode,
      activeVisualTier: q.activeTier,
      fps: Math.round(q.fps),
      activeDrumKit: getActiveDrumKitId(),
      favorites: favorites.map((f) => ({
        id: f.id,
        label: f.label,
        genre: f.genre,
        bpm: f.bpm,
      })),
      layers: toRemoteLayerSummaries(parseLayers(state.strudelCode)),
      savedSections: sectionsStore.sections.map((s) => ({ id: s.id, name: s.name })),
      activeSectionId: sectionsStore.activeSectionId,
      queuedSectionId: sectionsStore.queuedSectionId,
      playAll: sectionsStore.playAll,
      playAllBars: sectionsStore.playAllBars,
      statusMessage: lastStatusMessage,
      statusLevel: lastStatusLevel,
      recentEvents: studioRecentEvents.slice(-12),
      aiBusy: busy,
      singBusy,
      lyrics: state.lyrics ?? [],
      tvStreaming: tvBroadcasterReady ? tvBroadcaster.isStreaming() : false,
      settings: {
        provider: settings.provider,
        autoDuck: settings.autoDuck,
        sensitivity: settings.sensitivity,
      },
    };
  },
  onConnected: () => {
    if (!audio.isPlaying()) {
      audio.playStudioChime();
    }
    tvBroadcaster.showToast(
      "⚡ DISCO LIVE CODER READY",
      "LEFT/RIGHT: Overlay · 1-8: Vibes · 9: Undo · 0: Stats",
      "#34d399"
    );
  },
  onRemoteCommand: handleRemoteCommand,
  onStatus: (msg) => hud.setStatus(msg),
  onPhoneListenerChange: (count) => {
    setPcMutedSynced(count > 0);
  },
  onBroadcastStateChange: (live) => {
    stage.setBroadcastActive(live || tvManuallyStarted);
  },
});
tvBroadcasterReady = true;
audio.onBroadcastAudioStreamChange((nextStream) => {
  tvBroadcaster.replaceAudioStream(nextStream);
});

stage.mount(canvas, state.visuals);
tvBroadcaster.setSession(state);
tvBroadcaster.start(); // connect signaling whenever the studio page is open

async function applyResponse(
  response: GeminiLiveCodeResponse,
  eventType: "voice.prompt" | "text.prompt" | "audio.swap",
  sourceOverride?: "gemini" | "local" | "system",
  target = applyLiveCodeResponse(state, response),
  scheduled = false,
  prevRigSnapshot: StudioRig = currentRig
): Promise<boolean> {
  const labeledTarget = withLabeledStrudelCode(target);
  if (!scheduled && state.queuedScene && !labeledTarget.queuedScene) audio.cancelScene();
  const playback = transportVersion;
  const prevState = state;
  const prevRig = prevRigSnapshot;
  const prevRevision = state.revision;
  const prevVisualRevision = state.visualRevision;
  state = labeledTarget;
  syncHistoryHud();
  hud.renderSession(state);
  syncLayersUiAndRemote(false);
  tvBroadcaster.setSession(state);
  refreshUsageHud();

  const rollbackToPrev = (error?: string, rolledBack?: boolean): false => {
    state = prevState;
    currentRig = prevRig;
    syncHistoryHud();
    hud.renderSession(state);
    syncLayersUiAndRemote(false);
    tvBroadcaster.setSession(state);
    refreshUsageHud();
    hud.pushEvent({
      t: elapsedTimestamp(),
      event: "system.info",
      source: "system",
      transcript: rolledBack
        ? "Audio syntax hiccup — smoothly kept previous groove playing."
        : "Could not evaluate generated Strudel pattern.",
      note: error,
    });
    hud.setStatus(`Audio eval error (auto-protected): ${error ?? "unknown"}`, "warn");
    return false;
  };

  tvBroadcaster.showToast(
    `⚡ ${state.genre.toUpperCase()} · ${state.bpm} BPM`,
    `${state.key} · ${response.intent.detail ?? response.transcript}`,
    state.visuals.palette[0]
  );

  const streamEv = {
    t: elapsedTimestamp(),
    event: eventType,
    source: sourceOverride ?? (isUsingPaidGemini() ? "gemini" : "local"),
    transcript: response.transcript,
    intent: response.intent,
  } as const;
  hud.pushEvent(streamEv);
  tvBroadcaster.pushEvent(streamEv);

  stage.updateVisuals(state.visuals);
  stage.setLiveTypography({
    songTitle: state.songTitle,
    genre: state.genre,
    bpm: state.bpm,
    sections: state.sections,
    lyrics: state.lyrics,
    lastSummary: state.lastSummary,
  });

  // Hot-swap on-the-fly 3D world code if updated
  if (state.visualRevision !== prevVisualRevision) {
    const vRes = stage.evaluateVisualCode(state.visualCode);
    if (vRes.ok) {
      stage.triggerTransitionPulse(1.25);
    } else {
      hud.pushEvent({
        t: elapsedTimestamp(),
        event: "system.info",
        source: "system",
        transcript: "3D world code hiccup — kept previous world running smoothly.",
        note: vRes.error,
      });
      hud.setStatus(`3D eval error (auto-protected): ${vRes.error ?? "unknown"}`, "warn");
    }
  }

  // Goal (d): Bar-quantized audio apply when playing, immediate when stopped
  if (!scheduled && (state.revision !== prevRevision || response.intent.action === "compose.clear")) {
    if (state.sampleUrls.length > 0) {
      await audio.loadSampleUrls(state.sampleUrls);
      if (playback !== transportVersion || state.revision !== target.revision) return true;
    }
    const resetClock = state.sections.length > 0 && response.sections !== undefined;

    if (
      audio.isPlaying() &&
      response.intent.action !== "compose.clear" &&
      state.strudelCode
    ) {
      // Schedule on next bar boundary
      try {
        await audio.scheduleScene(state.strudelCode, state.bpm, resetClock, () => {
          if (transportVersion === playback) {
            stage.triggerTransitionPulse(1.0);
            hud.setStatus(
              `Live: ${state.genre} @ ${state.bpm} BPM (${state.key})`
            );
          }
        });
      } catch {
        // Fallback to immediate evaluation if schedule fails
        const evalResult = await audio.evaluateCode(state.strudelCode, state.bpm, resetClock);
        if (evalResult.ok) {
          stage.triggerTransitionPulse(1.0);
          hud.setStatus(`Live: ${state.genre} @ ${state.bpm} BPM (${state.key})`);
        } else if (evalResult.error !== "Superseded") {
          return rollbackToPrev(evalResult.error, evalResult.rolledBack);
        }
      }
    } else {
      // Not playing or compose.clear: evaluate immediately
      const evalResult = await audio.evaluateCode(state.strudelCode, state.bpm, resetClock);
      if (evalResult.ok) {
        stage.triggerTransitionPulse(1.0);
        hud.setStatus(
          state.strudelCode
            ? `Live: ${state.genre} @ ${state.bpm} BPM (${state.key})`
            : "Blank canvas — ready for your next idea."
        );
      } else if (evalResult.error !== "Superseded") {
        return rollbackToPrev(evalResult.error, evalResult.rolledBack);
      }
    }
  }

  // Auto-save edits into the currently active song section
  if (
    !applyingSectionSwitch &&
    response.intent.action !== "compose.clear" &&
    response.intent.action !== "system.noop" &&
    (state.strudelCode.trim().length > 0 || sectionsStore.activeSectionId !== null)
  ) {
    sectionsStore = updateActiveSection(
      sectionsStore,
      captureSectionSnapshot(state, currentRig)
    );
    syncSectionsUiAndRemote();
  }

  return true;
}

function syncSectionsUiAndRemote(): void {
  saveSectionsState(sectionsStore);
  hud.renderSections(sectionsStore);
  tvBroadcaster.broadcastRemoteState();
}

async function applySectionSnapshotToStudio(
  section: SavedSection,
  scheduled: boolean
): Promise<boolean> {
  const prevRig = currentRig;
  const restoredRig = cloneRig(section.snapshot.rig);
  currentRig = restoredRig;
  applyingSectionSwitch = true;
  try {
    const ok = await applyResponse(
      {
        transcript: `Section: ${section.name}`,
        intent: {
          action: "section.goto",
          genre: section.snapshot.genre,
          key: section.snapshot.key,
          bpm: section.snapshot.bpm,
          detail: section.name,
        },
        songTitle: section.snapshot.songTitle,
        genre: section.snapshot.genre,
        key: section.snapshot.key,
        bpm: section.snapshot.bpm,
        strudelCode: section.snapshot.strudelCode,
        visualCode: section.snapshot.visualCode,
        visuals: { ...section.snapshot.visuals },
        sampleUrls: [...section.snapshot.sampleUrls],
        lyrics: section.snapshot.lyrics ? [...section.snapshot.lyrics] : undefined,
      },
      "audio.swap",
      "local",
      undefined,
      scheduled,
      prevRig
    );
    if (ok) {
      playAllSectionStartBar = audio.getMeterSnapshot().currentBar;
    }
    return ok;
  } finally {
    applyingSectionSwitch = false;
  }
}

async function switchToSection(targetIdOrName: string): Promise<boolean> {
  if (sectionsStore.activeSectionId && !applyingSectionSwitch) {
    sectionsStore = updateActiveSection(
      sectionsStore,
      captureSectionSnapshot(state, currentRig)
    );
  }
  const target = findSection(sectionsStore, targetIdOrName);
  if (!target) {
    hud.setStatus(`Section not found: "${targetIdOrName}"`, "warn");
    return false;
  }

  if (!audio.isPlaying()) {
    const res = gotoSection(sectionsStore, target.id);
    sectionsStore = res.store;
    syncSectionsUiAndRemote();
    const ok = await applySectionSnapshotToStudio(target, false);
    if (ok) {
      tvBroadcaster.showToast(`🎛 SECTION: ${target.name.toUpperCase()}`, `${target.snapshot.bpm} BPM · ${target.snapshot.key}`, "#00d4ff");
      hud.setStatus(`Switched to section "${target.name}"`);
    }
    return ok;
  }

  // Bar-quantized switch while playing (does not stop audio)
  sectionsStore = setQueuedSection(sectionsStore, target.id);
  syncSectionsUiAndRemote();
  hud.setStatus(`Queued section "${target.name}" for next bar...`);
  tvBroadcaster.showToast(`🎛 QUEUED: ${target.name.toUpperCase()}`, "Switching on next bar", "#fbbf24");

  const queuedId = target.id;
  const playback = transportVersion;
  try {
    if (target.snapshot.sampleUrls.length > 0) {
      await audio.loadSampleUrls(target.snapshot.sampleUrls);
    }
    if (sectionsStore.queuedSectionId !== queuedId || playback !== transportVersion) {
      return false;
    }
    await audio.scheduleScene(target.snapshot.strudelCode, target.snapshot.bpm, true, () => {
      if (sectionsStore.queuedSectionId !== queuedId || playback !== transportVersion) return;
      const committed = commitQueuedSection(sectionsStore);
      sectionsStore = committed.store;
      syncSectionsUiAndRemote();
      void applySectionSnapshotToStudio(target, true).then((ok) => {
        if (ok) {
          tvBroadcaster.showToast(`🎛 SECTION: ${target.name.toUpperCase()}`, `${target.snapshot.bpm} BPM · ${target.snapshot.key}`, "#00d4ff");
          hud.setStatus(`Live section: "${target.name}" (${target.snapshot.bpm} BPM)`);
        }
      });
    });
    return true;
  } catch {
    if (sectionsStore.queuedSectionId === queuedId) {
      sectionsStore = setQueuedSection(sectionsStore, null);
      syncSectionsUiAndRemote();
    }
    hud.setStatus(`Could not queue section "${target.name}" — kept current groove.`, "warn");
    return false;
  }
}

async function executeSectionAction(act: SectionAction): Promise<boolean> {
  switch (act.op) {
    case "save": {
      const snap = captureSectionSnapshot(state, currentRig);
      const { store, savedSection, nextSection } = saveSectionAndStartNext(
        sectionsStore,
        snap,
        act.name
      );
      sectionsStore = store;
      syncSectionsUiAndRemote();
      const detail = `Saved "${savedSection.name}" → now editing "${nextSection.name}"`;
      hud.setStatus(detail);
      hud.pushEvent({
        t: elapsedTimestamp(),
        event: "system.info",
        source: "local",
        transcript: detail,
      });
      tvBroadcaster.showToast(
        `💾 SAVED: ${savedSection.name.toUpperCase()}`,
        `Now editing "${nextSection.name}" (copied groove)`,
        "#34d399"
      );
      return true;
    }
    case "new": {
      const snap = captureSectionSnapshot(state, currentRig);
      const { store, section } = createNewSection(sectionsStore, snap, act.name);
      sectionsStore = store;
      syncSectionsUiAndRemote();
      const detail = `Started new section "${section.name}" (copied groove)`;
      hud.setStatus(detail);
      hud.pushEvent({
        t: elapsedTimestamp(),
        event: "system.info",
        source: "local",
        transcript: detail,
      });
      tvBroadcaster.showToast(
        `✨ NEW SECTION: ${section.name.toUpperCase()}`,
        "Copied current groove — ready to edit",
        "#00d4ff"
      );
      return true;
    }
    case "goto": {
      if (!act.name) return false;
      return switchToSection(act.name);
    }
    case "rename": {
      if (!act.name) return false;
      if (!sectionsStore.activeSectionId) {
        const created = saveSection(sectionsStore, captureSectionSnapshot(state, currentRig), act.name);
        sectionsStore = created.store;
        syncSectionsUiAndRemote();
        hud.setStatus(`Named section "${created.section.name}"`);
        return true;
      }
      const renamed = renameSection(sectionsStore, null, act.name);
      if (!renamed.section) return false;
      sectionsStore = renamed.store;
      syncSectionsUiAndRemote();
      hud.setStatus(`Renamed section to "${renamed.section.name}"`);
      tvBroadcaster.showToast(`✎ RENAMED SECTION`, renamed.section.name, "#a78bfa");
      return true;
    }
    case "delete": {
      const res = deleteSection(sectionsStore, act.name ?? null);
      if (!res.deleted) {
        hud.setStatus(
          act.name ? `Section not found: "${act.name}"` : "No section to delete.",
          "warn"
        );
        return false;
      }
      sectionsStore = res.store;
      syncSectionsUiAndRemote();
      hud.setStatus(`Deleted section "${res.deleted.name}"`);
      tvBroadcaster.showToast(`🗑 DELETED SECTION`, res.deleted.name, "#fb7185");
      return true;
    }
  }
}

let transportVersion = 0;
function hush() {
  transportVersion++;
  audio.stop();
  state = { ...state, queuedScene: null };
  if (sectionsStore.queuedSectionId) {
    sectionsStore = setQueuedSection(sectionsStore, null);
    syncSectionsUiAndRemote();
  }
  midi.cancel();
  // Goal (c): clear queued commands on hush
  commandQueue = [];
  tvBroadcaster.broadcastRemoteState();
}

function routeLocal(text: string, event: "voice.prompt" | "text.prompt"): boolean {
  const action = parseCouchConductorCommand(text, state.bpm);
  const edit = (strudelCode: string, bpm = state.bpm, syncCustom = false) => {
    void applyResponse({ transcript: text, intent: { action: action.type }, strudelCode, bpm }, event, "local").then((ok) => {
      if (ok && syncCustom) syncRigToCustomCode(state);
    });
  };
  switch (action.type) {
    case "undo": void handleUndo(); break;
    case "redo": void handleRedo(); break;
    case "hush": hush(); hud.setStatus("Hushed"); break;
    case "play":
      if (!audio.isPlaying() && state.strudelCode) void audio.evaluateCode(state.strudelCode, state.bpm);
      else if (!state.strudelCode) hud.setStatus("No pattern yet");
      break;
    case "save_scene":
      state = saveScene(state, action.name);
      syncHistoryHud();
      hud.setStatus("Saved scene " + action.name);
      break;
    case "scene": {
      const next = queueScene(state, action.name);
      if (next === state) hud.setStatus("Empty scene. Use save as <name> first.", "warn");
      else void launch(next, true);
      break;
    }
    case "set_bpm":
    case "nudge_bpm": {
      const bpm = Math.min(200, Math.max(60, action.type === "set_bpm" ? action.bpm : state.bpm + action.delta));
      const code = state.strudelCode.replace(/\bset(?:cpm|cps)\s*\([^)]*\)/gi, "");
      edit(code.trim() ? `setcpm(${bpm}/4)\n${code.trim()}` : "", bpm);
      break;
    }
    case "mute_layer": {
      if (!state.strudelCode) { hud.setStatus("No layers yet"); break; }
      const test = {
        bass: "/bass|sub/i.test(v.s) || Number(v.note) < 48 || /^[a-g][#b]?[012]$/i.test(v.note)",
        drums: "/^(bd|sd|hh|oh|cp|kick|snare|hat|drum|perc|rim|tom|crash)/i.test(v.s)",
        vocals: "/vox|vocal|voice/i.test(v.s)",
        chords: "/chord|piano|pad|keys/i.test(v.s) || v.chord != null",
      }[action.layer];
      const until = action.bars ? `Number(h.part.begin) >= ${Math.ceil(audio.position()) + action.bars} || ` : "";
      edit(`all(p => p.filterHaps(h => { const v = h.value; return ${until}!(${test}); }))\n${state.strudelCode}`, state.bpm, true);
      break;
    }
    case "record_vocals": void handleTimedVocalRecord(Math.min(32, Math.max(1, action.bars)), 1); break;
    default: return false;
  }
  return true;
}

async function launch(next: SessionState, restart: boolean) {
  const queued = next.queuedScene;
  const scene = queued?.snapshot;
  if (!scene) return;
  audio.cancelScene();
  state = next;
  hud.setStatus("Queued " + queued.name);
  const publish = (scheduled: boolean) => {
    if (state.queuedScene !== queued) return;
    const target = commitScene(state);
    void applyResponse({ transcript: queued.name, intent: { action: "scene" }, strudelCode: scene.strudelCode },
      "audio.swap", "local", target, scheduled).then((ok) => {
      if (ok) syncRigToCustomCode(state);
    });
  };
  if (!audio.isPlaying()) return publish(false);
  try {
    if (scene.sampleUrls.length) await audio.loadSampleUrls(scene.sampleUrls);
    if (state.queuedScene !== queued) return;
    await audio.scheduleScene(scene.strudelCode, scene.bpm, restart, () => publish(true));
  } catch {
    if (state.queuedScene !== queued) return;
    state = { ...state, queuedScene: null };
    hud.setStatus("Could not queue scene. Previous groove retained.", "warn");
  }
}

function mergeClip(clip: string): boolean {
  if (!clip) { hud.setStatus("No notes or hits detected"); return false; }
  if (!isValidPerformClip(clip)) {
    hud.setStatus("Rejected invalid clip format.", "warn");
    return false;
  }
  const base = state.queuedScene?.snapshot ?? snapshot(state);
  const strudelCode = base.strudelCode
    ? `all(p => stack(p, ${clip}))\n${base.strudelCode}`
    : `setcpm(${base.bpm}/4)\n${clip}`;
  const queuedScene = { name: "Live take", snapshot: { ...base, strudelCode } };
  void launch({ ...state, queuedScene }, !!state.queuedScene && state.queuedScene.name !== "Live take");
  return true;
}

async function transcribeLocally(clip: RecordedClip): Promise<string> {
  try {
    const decoder = new OfflineAudioContext(1, 1, 16000);
    const buffer = await decoder.decodeAudioData(await clip.blob.arrayBuffer());
    const mono = [buffer.getChannelData(0)];
    const body = encodeStereoWav(mono, mono, buffer.sampleRate);
    const result = await fetch("/api/couch/transcribe", {
      method: "POST", body: body.buffer as ArrayBuffer, headers: { "Content-Type": "audio/wav" },
      signal: AbortSignal.timeout(8000),
    });
    if (!result.ok) return "";
    const data = await result.json();
    const text = data.text ?? data.transcript ?? data;
    return typeof text === "string" ? text.trim() : "";
  } catch { return ""; }
}

async function handleClip(clip: RecordedClip): Promise<void> {
  hud.setStatus("Listening for local commands…");
  const started = transportVersion;
  const transcript = await transcribeLocally(clip);
  if (started !== transportVersion) return;
  if (transcript) {
    const layerCmd = parseLayerVoiceCommand(transcript, parseLayers(state.strudelCode));
    if (layerCmd) {
      await executeLayerVoiceCommand(layerCmd, transcript);
      return;
    }
    const secCmd = parseSectionFastCommand(
      transcript,
      sectionsStore.sections.map((s) => s.name)
    );
    if (secCmd) {
      await executeSectionAction(secCmd);
      return;
    }
    if (routeLocal(transcript, "voice.prompt")) return;
  }
  if (busy) {
    hud.setStatus("Still cooking previous request — skipping overlapping clip.", "warn");
    return;
  }
  busy = true;
  tvBroadcaster.broadcastRemoteState();
  try {
    const playback = transportVersion;
    const response = await client.sendAudioClip(clip, state);
    if (playback !== transportVersion) return;
    await applyResponse(response, "voice.prompt");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    hud.setStatus(msg, "warn");
    hud.pushEvent({
      t: elapsedTimestamp(),
      event: "system.info",
      source: "system",
      transcript: msg,
    });
  } finally {
    busy = false;
    tvBroadcaster.broadcastRemoteState();
    drainCommandQueue();
  }
}

const speechSupported = isSpeechRecognitionSupported();

function currentLocalUsageLabel(): string | undefined {
  if (!isUsingPaidGemini() && aiBackend === "antigravity" && agyCli.available) {
    const lat = lastAgyLatencyMs ? ` · ${lastAgyLatencyMs}ms` : "";
    const quota = agyCli.quotaPct != null ? ` · ${agyCli.quotaPct}% left` : "";
    return `Antigravity (${agyRequestCount})${lat}${quota}`;
  }
  if (!claudeCliAvailable) return undefined;
  const lat = lastClaudeLatencyMs ? ` · ${lastClaudeLatencyMs}ms` : "";
  return `Claude Sub (${claudeRequestCount})${lat}`;
}

function refreshUsageHud(): void {
  // Goal (f): pass hasKey only for paid Gemini mode
  hud.renderUsage(client.getUsageStats(), isUsingPaidGemini(), currentLocalUsageLabel());
}

function sanitizeLiteralFullResponse(
  response: GeminiLiveCodeResponse,
  userText: string
): GeminiLiveCodeResponse {
  if (aiMode !== "literal") return response;
  const withIntent = ensureLiteralIntent(response, aiMode);
  const withoutUnrequestedVisuals = stripUnrequestedLiteralVisuals(withIntent, userText, aiMode);
  const fixedCode = fixLiteralMiniNotation(withoutUnrequestedVisuals.strudelCode);
  return fixedCode === withoutUnrequestedVisuals.strudelCode
    ? withoutUnrequestedVisuals
    : { ...withoutUnrequestedVisuals, strudelCode: fixedCode };
}

function blockedByLiteralGuard(
  prevCode: string,
  response: GeminiLiveCodeResponse,
  userText: string
): boolean {
  if (aiMode !== "literal") return false;
  const check = literalGuard(prevCode, response.strudelCode, userText);
  if (check.ok) return false;
  const msg =
    "Literal mode: the AI tried to rewrite layers you didn't mention — kept your song unchanged";
  hud.setStatus(msg, "warn");
  hud.pushEvent({
    t: elapsedTimestamp(),
    event: "system.info",
    source: "system",
    transcript: msg,
    note: check.reason,
  });
  return true;
}

// Goal (c): drain command queue in FIFO order
function drainCommandQueue(): void {
  while (commandQueue.length > 0) {
    const next = commandQueue.shift()!;
    // Skip items enqueued before a hush
    if (next.version !== transportVersion) continue;
    void processCommand(next.text, next.event);
    return;
  }
}

const SING_INTENT_HINT_RE = /\b(?:sing|singing|sung|singer|vocals?\s+(?:saying|singing))\b/i;
const SECTION_INTENT_HINT_RE = /\b(?:section|intro|verse|chorus|bridge|outro|drop|breakdown|hook)\b/i;
let singerCpuFallbackNotified = false;

function shouldTryActionPath(text: string): boolean {
  if (!currentRig.customCode) return true;
  return SING_INTENT_HINT_RE.test(text) || SECTION_INTENT_HINT_RE.test(text);
}

interface SingExecutionResult {
  ok: boolean;
  message: string;
  data?: Record<string, unknown>;
}

async function executeSingAction(
  act: SingAction,
  playback: number,
  onProgress?: (message: string) => void
): Promise<SingExecutionResult> {
  const parsed = parseSingAction(act);
  if (!parsed) {
    const msg = "Singing request had empty lyrics.";
    hud.setStatus(msg, "warn");
    return { ok: false, message: msg };
  }

  singBusy = true;
  tvBroadcaster.broadcastRemoteState();
  hud.setStatus("singing…");
  onProgress?.(`Rendering "${parsed.lyrics}" (${parsed.voice})...`);
  tvBroadcaster.showToast(
    "🎤 SINGING…",
    `"${parsed.lyrics}" (${parsed.voice})`,
    "#f472b6"
  );

  const score = buildSingScore({
    lyrics: parsed.lyrics,
    voice: parsed.voice,
    key: state.key,
    bpm: state.bpm,
    bars: parsed.bars,
  });

  let shownRestarting = false;
  const pollHealth = async (): Promise<void> => {
    if (playback !== transportVersion) return;
    try {
      const hRes = await fetch("/api/sing/health", {
        signal: AbortSignal.timeout(1500),
      });
      if (!hRes.ok || playback !== transportVersion) return;
      const health = (await hRes.json().catch(() => null)) as SingerHealthSnapshot | null;
      const pendingStatus = formatSingPendingHudStatus(health);
      if (pendingStatus && !shownRestarting) {
        shownRestarting = true;
        hud.setStatus(pendingStatus, "warn");
        onProgress?.(pendingStatus);
        tvBroadcaster.showToast(
          "🎤 SINGER RESTARTING…",
          "Recovering local singing engine…",
          "#f59e0b"
        );
      }
    } catch {
      // ignore transient poll failures while sing request is pending
    }
  };
  const healthPollTimer = window.setInterval(() => {
    void pollHealth();
  }, 1000);

  try {
    const res = await fetch("/api/sing", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        lyrics: score.lyrics,
        voice: score.voice,
        key: score.key,
        bpm: score.bpm,
        bars: score.bars,
        syllables: score.syllables,
        addReverb: true,
      }),
      signal: AbortSignal.timeout(SINGER_CLIENT_TIMEOUT_MS),
    });

    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      notInstalled?: boolean;
      restarted?: boolean;
      code?: string;
      error?: string;
      sampleToken?: string;
      trackName?: string;
      index?: number;
      filename?: string;
      manifestUrl?: string;
      durationSec?: number;
      bars?: number;
      device?: string;
      renderMs?: number;
      cached?: boolean;
    };

    if (playback !== transportVersion) return { ok: false, message: "Singing cancelled" };

    if (
      !res.ok ||
      !data.ok ||
      typeof data.index !== "number" ||
      !data.trackName ||
      !data.manifestUrl
    ) {
      const errMsg = formatSingErrorForHud({
        status: res.status,
        error: data.error,
        notInstalled: data.notInstalled,
        restarted: data.restarted,
        code: data.code,
      });
      hud.setStatus(errMsg, "error");
      hud.pushEvent({
        t: elapsedTimestamp(),
        event: "system.info",
        source: "system",
        transcript: errMsg,
      });
      return { ok: false, message: errMsg };
    }

    onProgress?.("Loading synthesized vocal into Studio...");
    await audio.init();
    await audio.loadSampleUrls([data.manifestUrl], true);
    if (playback !== transportVersion) return { ok: false, message: "Singing cancelled" };

    const bars = typeof data.bars === "number" ? data.bars : score.bars;
    const pattern = buildSungTrackPattern(data.index, bars);
    const formatted = formatSingSuccessForHud({
      lyrics: score.lyrics,
      voice: score.voice,
      bars,
      device: data.device,
      renderMs: data.renderMs,
      cached: data.cached,
      restarted: data.restarted,
      cpuNotifiedAlready: singerCpuFallbackNotified,
    });

    if (formatted.cpuNotice) {
      singerCpuFallbackNotified = true;
      hud.pushEvent({
        t: elapsedTimestamp(),
        event: "system.info",
        source: "system",
        transcript: formatted.cpuNotice,
      });
    }

    const ok = await applyRecordedLayer(
      data.trackName as RecordedTrackName,
      pattern,
      {
        summary: formatted.statusMsg,
        sampleUrl: data.manifestUrl,
      }
    );
    if (ok) {
      hud.setStatus(formatted.statusMsg);
      tvBroadcaster.showToast(
        `🎤 SUNG: "${score.lyrics}"`,
        formatted.toastSubtitle,
        "#f472b6"
      );
      tvBroadcaster.broadcastRemoteState({ lastVocal: data.sampleToken });
      return {
        ok: true,
        message: formatted.statusMsg,
        data: {
          sampleToken: data.sampleToken,
          bars,
          voice: score.voice,
          lyrics: score.lyrics,
        },
      };
    }
    return { ok: false, message: "Failed to apply synthesized vocal layer" };
  } catch (err) {
    if (playback !== transportVersion) return { ok: false, message: "Singing cancelled" };
    const errMsg = formatSingErrorForHud({
      error: err instanceof Error ? err.message : String(err),
      networkError: true,
    });
    hud.setStatus(errMsg, "error");
    hud.pushEvent({
      t: elapsedTimestamp(),
      event: "system.info",
      source: "system",
      transcript: errMsg,
    });
    return { ok: false, message: errMsg };
  } finally {
    window.clearInterval(healthPollTimer);
    singBusy = false;
    tvBroadcaster.broadcastRemoteState();
  }
}

async function executeActionBatch(
  rawActions: Array<Record<string, unknown>>,
  event: "voice.prompt" | "text.prompt",
  playback: number
): Promise<boolean> {
  const safeActions = sanitizeLiteralActions(rawActions, aiMode);
  const singActions = extractSingActions(safeActions);
  const sectionActions = extractSectionActions(safeActions);
  const nonSpecialActions = safeActions.filter(
    (a) => a["action"] !== "sing" && a["action"] !== "section"
  );

  if (currentRig.customCode && singActions.length === 0 && sectionActions.length === 0) {
    return false;
  }

  if (nonSpecialActions.length > 0 && !currentRig.customCode) {
    const composed = applyComposerActions(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      nonSpecialActions as any,
      state,
      currentRig
    );
    if (composed.needsFullCode) {
      return false;
    }
    const prevRig = currentRig;
    currentRig = composed.newRig;
    await applyResponse(composed.response, event, "local", undefined, false, prevRig);
  }

  for (const singAct of singActions) {
    if (playback !== transportVersion) return true;
    await executeSingAction(singAct, playback);
  }

  for (const secAct of sectionActions) {
    if (playback !== transportVersion) return true;
    await executeSectionAction(secAct);
  }

  return nonSpecialActions.length > 0 || singActions.length > 0 || sectionActions.length > 0;
}

// Goal (a/b): core command processor with local fast path, action path, then full code
async function processCommand(
  text: string,
  event: "voice.prompt" | "text.prompt"
): Promise<void> {
  busy = true;
  tvBroadcaster.broadcastRemoteState();
  const payGemini = isUsingPaidGemini();
  const preferAgy = !payGemini && aiBackend === "antigravity";

  hud.setStatus(
    payGemini
      ? "Helium is cooking..."
      : preferAgy && agyCli.available
      ? `Antigravity is cooking "${text.slice(0, 48)}"...`
      : claudeCliAvailable
      ? `Claude Max is cooking "${text.slice(0, 48)}"...`
      : "Running Local Demo command..."
  );

  try {
    const playback = transportVersion;

    // ── Antigravity path ──────────────────────────────────────────────────────
    if (preferAgy) {
      let agyFailed = false;

      if (!agyCli.available) {
        // Not installed — tell the user and fall through to Claude/Gemini
        if (claudeCliAvailable) {
          hud.setStatus("Antigravity not installed — using Claude Code instead");
          hud.pushEvent({
            t: elapsedTimestamp(),
            event: "system.info",
            source: "system",
            transcript: "Antigravity CLI not installed — used Claude Code instead.",
          });
        }
        agyFailed = true;
      } else {
        try {
          // Goals (b/c): try fast action path first (also runs in customCode mode for sing requests)
          if (shouldTryActionPath(text)) {
            try {
              const actResult = await promptAntigravityActions(text, state, currentRig);
              if (playback !== transportVersion) return;

              if (!actResult.hasFallback) {
                const handled = await executeActionBatch(actResult.actions, event, playback);
                if (handled) {
                  agyRequestCount += 1;
                  lastAgyLatencyMs = actResult.latencyMs;
                  refreshUsageHud();
                  return;
                }
              }
            } catch (actErr) {
              const actCode = (actErr as { errorCode?: string }).errorCode;
              if (actCode === "quota" || actCode === "not_signed_in" || actCode === "timeout" || actCode === "not_installed") {
                throw actErr; // propagate to outer catch — same failure class, skip full-code attempt
              }
              // bad_output or unexpected: fall through to full code
            }
          }

          if (playback !== transportVersion) return;

          const { response: rawResponse, latencyMs } = await promptAntigravityCli(text, state);
          if (playback !== transportVersion) return;
          const sanitized = sanitizeLiteralFullResponse(rawResponse, text);
          const response = preserveRecordedTracksInResponse(state.strudelCode, currentRig, sanitized, text);
          agyRequestCount += 1;
          lastAgyLatencyMs = latencyMs;
          if (blockedByLiteralGuard(state.strudelCode, response, text)) {
            refreshUsageHud();
            return;
          }
          const ok = await applyResponse(response, event, "local");
          if (ok) syncRigToCustomCode(state);
          refreshUsageHud();
          return;
        } catch (err) {
          if (playback !== transportVersion) return;
          agyFailed = true;
          const msg = err instanceof Error ? err.message : String(err);
          const errorCode = (err as { errorCode?: string }).errorCode;
          if (claudeCliAvailable) {
            const statusMsg =
              errorCode === "quota"
                ? "Antigravity quota out — used Claude Code instead"
                : errorCode === "not_signed_in"
                ? "Antigravity not signed in — used Claude Code instead"
                : errorCode === "timeout"
                ? "Antigravity timed out — used Claude Code instead"
                : "Antigravity failed — used Claude Code instead";
            hud.setStatus(statusMsg);
            hud.pushEvent({
              t: elapsedTimestamp(),
              event: "system.info",
              source: "system",
              transcript: `${statusMsg}. ${msg}`,
            });
          } else {
            throw new Error(`Antigravity failed: ${msg}`);
          }
        }
      }

      // Antigravity failed — fall back to Claude if available
      if (agyFailed && claudeCliAvailable) {
        if (shouldTryActionPath(text)) {
          try {
            const actResult = await promptClaudeActions(text, state, currentRig);
            if (playback !== transportVersion) return;

            if (!actResult.hasFallback) {
              const handled = await executeActionBatch(actResult.actions, event, playback);
              if (handled) {
                claudeRequestCount += 1;
                lastClaudeLatencyMs = actResult.latencyMs;
                refreshUsageHud();
                return;
              }
            }
          } catch {
            // Claude action path also failed — fall through to full code
          }
        }

        if (playback !== transportVersion) return;

        const { response: rawResponse, latencyMs } = await promptClaudeCli(text, state);
        if (playback !== transportVersion) return;
        const sanitized = sanitizeLiteralFullResponse(rawResponse, text);
        const response = preserveRecordedTracksInResponse(state.strudelCode, currentRig, sanitized, text);
        claudeRequestCount += 1;
        lastClaudeLatencyMs = latencyMs;
        if (blockedByLiteralGuard(state.strudelCode, response, text)) {
          refreshUsageHud();
          return;
        }
        const ok = await applyResponse(response, event, "local");
        if (ok) syncRigToCustomCode(state);
        refreshUsageHud();
        return;
      }

      // If agyFailed and no Claude, fall through to Gemini/demo below
    }

    // ── Claude path (primary when aiBackend === "claude") ─────────────────────
    if (!payGemini && claudeCliAvailable && aiBackend === "claude") {
      // Goals (b/c): try fast action path first (also runs in customCode mode for sing requests)
      if (shouldTryActionPath(text)) {
        try {
          const actResult = await promptClaudeActions(text, state, currentRig);
          if (playback !== transportVersion) return;

          if (!actResult.hasFallback) {
            const handled = await executeActionBatch(actResult.actions, event, playback);
            if (handled) {
              claudeRequestCount += 1;
              lastClaudeLatencyMs = actResult.latencyMs;
              refreshUsageHud();
              return;
            }
          }
        } catch {
          // Action path failed — fall through to full code
        }
      }

      if (playback !== transportVersion) return;

      // Fall back to full Sonnet code generation
      const { response: rawResponse, latencyMs } = await promptClaudeCli(text, state);
      if (playback !== transportVersion) return;
      const sanitized = sanitizeLiteralFullResponse(rawResponse, text);
      const response = preserveRecordedTracksInResponse(state.strudelCode, currentRig, sanitized, text);
      claudeRequestCount += 1;
      lastClaudeLatencyMs = latencyMs;
      if (blockedByLiteralGuard(state.strudelCode, response, text)) {
        refreshUsageHud();
        return;
      }
      const ok = await applyResponse(response, event, "local");
      if (ok) syncRigToCustomCode(state);
      refreshUsageHud();
      return;
    }

    // ── Gemini API path ───────────────────────────────────────────────────────
    const rawResponse = await client.sendTextPrompt(text, state);
    if (playback !== transportVersion) return;
    const response = preserveRecordedTracksInResponse(state.strudelCode, currentRig, rawResponse, text);
    const ok = await applyResponse(response, event);
    if (ok) syncRigToCustomCode(state);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    hud.setStatus(msg, "error");
    hud.pushEvent({
      t: elapsedTimestamp(),
      event: "system.info",
      source: "system",
      transcript: msg,
    });
  } finally {
    busy = false;
    tvBroadcaster.broadcastRemoteState();
    drainCommandQueue();
  }
}

async function handleText(
  text: string,
  event: "voice.prompt" | "text.prompt" = "text.prompt"
): Promise<void> {
  // 0ms fast-path for layer controls and New Song reset
  const layerCmd = parseLayerVoiceCommand(text, parseLayers(state.strudelCode));
  if (layerCmd) {
    await executeLayerVoiceCommand(layerCmd, text);
    return;
  }

  // Local fast-path for song sections (0ms, no AI round-trip)
  const sectionCmd = parseSectionFastCommand(
    text,
    sectionsStore.sections.map((s) => s.name)
  );
  if (sectionCmd) {
    await executeSectionAction(sectionCmd);
    return;
  }

  // Goal (a): routeLocal FIRST (undo/redo/hush/bpm/mute/scene)
  if (routeLocal(text, event)) return;

  // Goal (a): tryLocalFastCommand BEFORE any model call
  const fastResult = tryLocalFastCommand(text, state, currentRig);
  if (fastResult) {
    const prevRig = currentRig;
    currentRig = fastResult.newRig;
    await applyResponse(fastResult.response, event, "local", undefined, false, prevRig);
    return;
  }

  // Goal (c): queue instead of drop when busy
  if (busy) {
    commandQueue.push({ text, event, version: transportVersion });
    hud.setStatus(`Queued (${commandQueue.length}): "${text.slice(0, 48)}"`, "info");
    return;
  }

  await processCommand(text, event);
}

const speech = createSpeechTranscriber({
  onInterim: (text) => {
    if (pttInProgress && text.trim()) pttSpeechFired = true;
    hud.setStatus('Heard: "' + text + '"');
  },
  onFinal: (text) => {
    hud.setStatus(`Voice: "${text}"`);
    // Goal (h): track whether speech fired during PTT press
    if (pttInProgress) pttSpeechFired = true;
    void handleText(text, "voice.prompt");
  },
  onActiveChange: (active) => {
    if (speech.isContinuousActive()) {
      hud.setMicState({ couchActive: true, speaking: false, pttRecording: false });
    } else {
      hud.setMicState({ couchActive: false, speaking: active, pttRecording: active });
    }
  },
  onError: (message) => {
    hud.setMicState({
      couchActive: speech.isContinuousActive(),
      speaking: false,
      pttRecording: false,
    });
    hud.setStatus(`Mic error: ${message}`, "error");
  },
});

// Goal (h): PTT hum-capture state
let pttInProgress = false;
let pttSpeechFired = false;
let pttHumClip: string | null = null;
let pttHumFinish: (() => void) | null = null;
let pttGraceTimer: number | null = null;

const voice = createVoiceCapture({
  onClipReady: (clip) => {
    void handleClip(clip);
  },
  onSpeechStateChange: (speaking) => {
    if (settings.autoDuck) {
      audio.setDucked(speaking);
    }
    hud.setMicState({
      couchActive: voice.isCouchModeActive(),
      speaking,
      pttRecording: !voice.isCouchModeActive() && speaking,
    });
  },
  onLevel: (rms, threshold) => {
    hud.setMicLevel(rms, threshold);
  },
  onAutoSleep: () => {
    hud.setMicState({ couchActive: false, speaking: false, pttRecording: false });
    hud.setStatus("Couch Mic auto-slept after 30 min of silence (quota protected).", "warn");
    hud.pushEvent({
      t: elapsedTimestamp(),
      event: "system.info",
      source: "system",
      transcript: "Couch Mic auto-slept after 30 minutes of silence.",
    });
  },
  onError: (message) => {
    hud.setStatus(`Mic error: ${message}`, "error");
  },
});
voice.setSensitivity(settings.sensitivity);

async function historyEdit(direction: "undo" | "redo"): Promise<boolean> {
  const currentSectionsSnapshot = cloneSectionsStoreForHistory(sectionsStore);
  const target = travelHistory(state, direction, currentSectionsSnapshot);
  if (target === state) {
    hud.setStatus("Nothing to " + direction, "warn");
    return false;
  }
  const hasRestoredSections = Boolean(target.restoredSectionsStore);
  const prevApplyingSectionSwitch = applyingSectionSwitch;
  if (hasRestoredSections) {
    applyingSectionSwitch = true;
  }
  let ok = false;
  try {
    if (!target.strudelCode.trim()) {
      audio.stop();
    }
    ok = await applyResponse(
      { transcript: direction, intent: { action: direction }, strudelCode: target.strudelCode },
      "audio.swap",
      "local",
      target
    );
    if (ok) {
      if (target.restoredSectionsStore) {
        sectionsStore = restoreSectionsStoreFromHistory(target.restoredSectionsStore);
        syncSectionsUiAndRemote();
      }
      syncRigToCustomCode(state);
      currentRig = { ...currentRig, bpm: state.bpm, key: state.key };
      if (!state.strudelCode.trim()) {
        audio.stop();
      }
      syncLayersUiAndRemote(true);
    }
  } finally {
    applyingSectionSwitch = prevApplyingSectionSwitch;
  }
  tvBroadcaster.showToast(direction.toUpperCase(), target.genre, "#fbbf24");
  return ok;
}
const handleUndo = () => historyEdit("undo");
const handleRedo = () => historyEdit("redo");

// Free-running grid for the blank canvas, Strudel's audio clock during playback.
let idleStart = 0;
function position() {
  return audio.isPlaying() ? audio.position() : (performance.now() - idleStart) * state.bpm / 240000;
}
const midi = createMidiInput(position, msg => hud.setStatus(msg), mergeClip);
const piano = "awsedftgyujkolp";
let held: { key: string; finish: () => void } | undefined;
window.addEventListener("keydown", e => {
  if (e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
  const target = e.target as HTMLElement | null;
  if (target?.isContentEditable || target?.closest("input,textarea,select,[role=textbox]")) return;
  const key = e.key.toLowerCase();
  if (held) return;
  if (key === "m") {
    idleStart = performance.now();
    midi.arm();
  } else if (key === "h" || key === "b") {
    if (vocalRecorder.isRecording() || (voice.isRecording() && !voice.isCouchModeActive())) return;
    const resume = voice.isCouchModeActive();
    const resumeSpeech = speech.isContinuousActive();
    if (resume) voice.stopCouchMode();
    if (resumeSpeech) speech.stopContinuous();
    midi.cancel();
    idleStart = performance.now();
    const playback = transportVersion;
    const finish = beginCapture(key === "h", state.key, position, msg => hud.setStatus(msg), clip => {
      if (playback === transportVersion) mergeClip(clip);
    });
    held = { key, finish: () => {
      finish();
      if (resume) void voice.startCouchMode();
      if (resumeSpeech) speech.startContinuous();
    } };
  } else if (key.length === 1 && piano.includes(key)) midi.hit(60 + piano.indexOf(key));
});
function release() {
  held?.finish();
  held = undefined;
}
window.addEventListener("keyup", e => { if (e.key.toLowerCase() === held?.key) release(); });
window.addEventListener("blur", release);

function handleSaveFavorite(): void {
  if (!state.strudelCode) {
    hud.setStatus("Nothing playing to bookmark yet.", "warn");
    return;
  }
  const fav: StoredFavorite = {
    id: `fav_${Date.now()}`,
    label: `${state.genre} ${state.bpm}`,
    genre: state.genre,
    bpm: state.bpm,
    response: snapshotCurrentAsResponse(`Favorite: ${state.genre} @ ${state.bpm} BPM`),
  };
  favorites = [fav, ...favorites.filter((f) => f.label !== fav.label)].slice(0, 8);
  saveFavorites(favorites);
  hud.renderFavorites(favorites);
  tvBroadcaster.broadcastRemoteState();
  tvBroadcaster.showToast("★ SAVED FAVORITE", `${fav.label} (${state.key})`, "#fbbf24");
  hud.setStatus(`Saved "${fav.label}" to Favorites!`);
}

function handleLoadFavorite(id: string): void {
  const fav = favorites.find((f) => f.id === id);
  if (!fav) return;
  void applyResponse(fav.response, "audio.swap", "local");
}

let timedVocalTimers: number[] = [];

function clearTimedVocalTimers(): void {
  for (const id of timedVocalTimers) window.clearTimeout(id);
  timedVocalTimers = [];
}

async function handleTimedVocalRecord(bars: number, countInBars = 1): Promise<void> {
  clearTimedVocalTimers();
  if (vocalRecorder.isRecording()) {
    await handleToggleRecordVocal();
  }
  await audio.init();

  const beatMs = 60_000 / Math.max(60, state.bpm);
  const countInBeats = countInBars * 4;
  const recordMs = bars * 4 * beatMs;

  if (countInBeats > 0) {
    for (let b = 0; b < countInBeats; b++) {
      const remaining = countInBeats - b;
      const tid = window.setTimeout(() => {
        tvBroadcaster.showToast(
          `🎤 COUNT-IN: ${remaining}...`,
          `Get ready to sing (${bars} bars @ ${state.bpm} BPM)`,
          "#fbbf24"
        );
        hud.setStatus(`Vocal count-in: ${remaining}...`);
      }, Math.round(b * beatMs));
      timedVocalTimers.push(tid);
    }
  }

  const startDelayMs = Math.round(countInBeats * beatMs);
  const startTid = window.setTimeout(() => {
    void handleToggleRecordVocal().then(() => {
      if (!vocalRecorder.isRecording()) return;
      tvBroadcaster.showToast(
        `🎤 SING NOW! (${bars} BARS)`,
        `Auto-saving at end of bar ${bars}`,
        "#f472b6"
      );
      const stopTid = window.setTimeout(() => {
        if (vocalRecorder.isRecording()) {
          void handleToggleRecordVocal();
        }
      }, Math.round(recordMs));
      timedVocalTimers.push(stopTid);
    });
  }, startDelayMs);
  timedVocalTimers.push(startTid);
}

async function loadRecordedTakeMono(
  index: number,
  manifestUrl: string
): Promise<{ samples: Float32Array; sampleRate: number }> {
  if (
    !Number.isInteger(index) ||
    index < 0 ||
    !manifestUrl.startsWith("/samples/") ||
    manifestUrl.includes("..")
  ) {
    throw new Error("Invalid recorded take reference");
  }
  const cacheBust = `${manifestUrl}${manifestUrl.includes("?") ? "&" : "?"}t=${Date.now()}`;
  const manifestRes = await fetch(cacheBust, { cache: "no-store" });
  if (!manifestRes.ok) {
    throw new Error(`Failed to load sample manifest (${manifestRes.status})`);
  }
  const manifest = (await manifestRes.json()) as {
    _base?: unknown;
    vocal?: unknown;
  };
  const takes = Array.isArray(manifest.vocal) ? manifest.vocal : [];
  const entry = takes[index];
  if (typeof entry !== "string" || !entry || entry.includes("..") || /^[a-z]+:/i.test(entry)) {
    throw new Error(`Take index ${index} not found in manifest`);
  }
  const rawBase =
    typeof manifest._base === "string" && manifest._base.startsWith("/samples/") && !manifest._base.includes("..")
      ? manifest._base
      : "/samples/vocals/";
  const wavUrl = `${rawBase.replace(/\/?$/, "/")}${entry.replace(/^\/+/, "")}`;
  const wavRes = await fetch(wavUrl, { cache: "no-store" });
  if (!wavRes.ok) {
    throw new Error(`Failed to fetch recorded WAV (${wavRes.status})`);
  }
  const wavBytes = await wavRes.arrayBuffer();
  const decoder = new OfflineAudioContext(1, 1, 44100);
  const decoded = await decoder.decodeAudioData(wavBytes);
  return {
    samples: decoded.getChannelData(0),
    sampleRate: decoded.sampleRate,
  };
}

let pendingCapturedTake: CapturedTake | null = null;

async function applyRecordedLayer(
  name: RecordedTrackName,
  pattern: string,
  opts: { summary: string; sampleUrl?: string; bpm?: number }
): Promise<boolean> {
  const blankCanvas = isBlankSongCanvas(state.strudelCode, Object.keys(currentRig.tracks).length);
  if (
    !currentRig.customCode &&
    Object.keys(currentRig.tracks).length === 0 &&
    state.strudelCode.trim().length > 0 &&
    !blankCanvas
  ) {
    syncRigToCustomCode(state);
  }
  const prevRig = currentRig;
  let baseRig = currentRig;
  if (blankCanvas && opts.bpm && Number.isFinite(opts.bpm)) {
    baseRig = {
      ...currentRig,
      bpm: Math.round(Math.min(180, Math.max(60, opts.bpm))),
      customCode: undefined,
    };
  }
  const nextRig = addRecordedTrackToRig(baseRig, name, pattern);
  const strudelCode = compileRigToStrudel(nextRig);
  const sampleUrls = opts.sampleUrl
    ? Array.from(new Set([...state.sampleUrls, opts.sampleUrl]))
    : undefined;
  currentRig = nextRig;
  return applyResponse(
    {
      transcript: opts.summary,
      intent: { action: "compose.add_layer", detail: opts.summary },
      strudelCode,
      bpm: nextRig.bpm,
      key: nextRig.key,
      sampleUrls,
    },
    "audio.swap",
    "local",
    undefined,
    false,
    prevRig
  );
}

async function handleToggleRecordTake(): Promise<void> {
  if (vocalRecorder.isRecording()) {
    audio.setDucked(false);
    hud.setTakeRecordingState(false);
    const take = vocalRecorder.stop();
    tvBroadcaster.broadcastRemoteState({ vocalRecording: false });
    if (!take) {
      hud.setStatus("Recorded take was empty.", "warn");
      return;
    }
    pendingCapturedTake = take;
    hud.showTakePicker(take.durationSec);
    hud.setStatus(`Captured ${take.durationSec.toFixed(1)}s take — choose Vocal, Instrument, or Drums.`);
    return;
  }

  if (pttInProgress || held || (voice.isRecording() && !voice.isCouchModeActive())) {
    hud.setStatus("Finish push-to-talk before recording a take.", "warn");
    return;
  }

  if (pendingCapturedTake) {
    pendingCapturedTake = null;
    hud.showTakePicker(null);
  }

  try {
    await audio.init();
    await vocalRecorder.start();
    if (settings.autoDuck) audio.setDucked(true);
    hud.setTakeRecordingState(true, 0);
    tvBroadcaster.showToast(
      "🎙 RECORDING TAKE...",
      "Sing, hum, or beatbox — tap Stop when done",
      "#f472b6"
    );
    tvBroadcaster.broadcastRemoteState({ vocalRecording: true });
    hud.setStatus("Recording take (sing, hum, or beatbox) — tap again to stop...");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    hud.setStatus(`Mic access error: ${msg}`, "error");
  }
}

async function handleApplyRecordedTake(choice: TakePickerChoice): Promise<void> {
  hud.showTakePicker(null);
  const take = pendingCapturedTake;
  pendingCapturedTake = null;
  if (choice.kind === "discard" || !take) {
    hud.setStatus("Take discarded.");
    return;
  }

  if (choice.kind === "vocal") {
    saveRawTakeDebug(take, "vocal");
    hud.setStatus("Saving vocal take...");
    try {
      const saved = await saveVocalTake(take);
      if (!saved) {
        hud.setStatus("Vocal take was empty.", "warn");
        return;
      }
      await audio.loadSampleUrls([saved.manifestUrl], true);
      const { pattern, bars } = buildVocalTrackPattern(saved.index, saved.durationSec, state.bpm);
      const ok = await applyRecordedLayer("vocal", pattern, {
        summary: `Added vocal:${saved.index} (${bars} bar${bars === 1 ? "" : "s"})`,
        sampleUrl: saved.manifestUrl,
      });
      if (ok) {
        tvBroadcaster.showToast(
          `🎤 VOCAL QUEUED (${bars} BAR${bars === 1 ? "" : "S"})`,
          `s("vocal:${saved.index}") lands on next bar`,
          "#f472b6"
        );
        tvBroadcaster.broadcastRemoteState({ lastVocal: `vocal:${saved.index}` });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      hud.setStatus(`Vocal save error: ${msg}`, "error");
    }
    return;
  }

  const mono = concatChunks(take.left);
  const freshSong = isBlankSongCanvas(state.strudelCode, Object.keys(currentRig.tracks).length);
  if (choice.kind === "instrument") {
    saveRawTakeDebug(take, "instrument");
    const analyzed = analyzeHumTake(mono, take.sampleRate, state.bpm, state.key, {
      estimateTempo: freshSong,
    });
    const pattern = buildInstrumentTrackPattern(analyzed.clip, choice.instrument);
    if (!pattern) {
      hud.setStatus("No melody notes detected — try humming a bit closer to the mic.", "warn");
      return;
    }
    const ok = await applyRecordedLayer("melody", pattern, {
      summary: `Added ${choice.instrument} melody`,
      bpm: freshSong ? analyzed.bpm : undefined,
    });
    if (ok) {
      tvBroadcaster.showToast(
        `🎹 ${choice.instrument.toUpperCase()} MELODY QUEUED`,
        "Lands on next bar",
        "#38bdf8"
      );
    }
    return;
  }

  if (choice.kind === "drums") {
    saveRawTakeDebug(take, "drums");
    const analyzed = analyzeBeatboxTake(mono, take.sampleRate, state.bpm, {
      estimateTempo: freshSong,
    });
    let pattern = buildBeatboxTrackPattern(analyzed.clip);
    if (!pattern) {
      hud.setStatus("No drum hits detected — try beatboxing closer to the mic.", "warn");
      return;
    }
    const activeKitId = getActiveDrumKitId();
    const activeKit = activeKitId
      ? DRUM_KITS.find((k) => k.id === activeKitId) ?? null
      : null;
    if (activeKit) {
      pattern = swapKitSounds(pattern, activeKit);
    }
    const ok = await applyRecordedLayer("beatbox", pattern, {
      summary: activeKit ? `Added beatbox drums (${activeKit.name})` : "Added beatbox drums",
      bpm: freshSong ? analyzed.bpm : undefined,
    });
    if (ok) {
      tvBroadcaster.showToast(
        "🥁 BEATBOX DRUMS QUEUED",
        activeKit ? `${activeKit.name} · lands on next bar` : "Lands on next bar",
        "#fbbf24"
      );
    }
  }
}

async function handleToggleRecordVocal(): Promise<void> {
  if (vocalRecorder.isRecording()) {
    audio.setDucked(false);
    hud.setTakeRecordingState(false);
    let lastVocal: string | undefined;
    try {
      const saved = await vocalRecorder.stopAndSave();
      if (!saved) {
        hud.setStatus("Vocal take was empty.", "warn");
        return;
      }
      await audio.loadSampleUrls([saved.manifestUrl], true);
      const token = `vocal:${saved.index}`;
      lastVocal = token;
      const { pattern, bars } = buildVocalTrackPattern(saved.index, saved.durationSec, state.bpm);
      await applyRecordedLayer("vocal", pattern, {
        summary: `Recorded ${saved.durationSec.toFixed(1)}s vocal -> ${token} (${bars} bar${bars === 1 ? "" : "s"})`,
        sampleUrl: saved.manifestUrl,
      });
      tvBroadcaster.showToast(
        `🎤 VOCAL SAVED: ${token}`,
        `Looped (${bars} bar${bars === 1 ? "" : "s"}) on next bar`,
        "#f472b6"
      );
      hud.setStatus(`Saved ${saved.filename} as s("${token}") and queued on next bar!`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      hud.setStatus(`Vocal save error: ${msg}`, "error");
    } finally {
      tvBroadcaster.broadcastRemoteState(
        lastVocal ? { vocalRecording: false, lastVocal } : { vocalRecording: false }
      );
    }
    return;
  }

  try {
    await audio.init();
    await vocalRecorder.start();
    if (settings.autoDuck) audio.setDucked(true);
    hud.setTakeRecordingState(true, 0);
    tvBroadcaster.showToast(
      "🎤 RECORDING VOCAL STEM...",
      "Sing, rap, or hum — tap Stop when done",
      "#f472b6"
    );
    tvBroadcaster.broadcastRemoteState({ vocalRecording: true });
    hud.setStatus("Recording vocal stem (sing/hum/rap now)...");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    hud.setStatus(`Mic access error: ${msg}`, "error");
  }
}

function handleToggleRecordWav(): void {
  if (audio.isRecording()) {
    const wav = audio.stopRecordingAndEncodeWav();
    hud.setRecordingState(false);
    tvBroadcaster.broadcastRemoteState();
    if (!wav) {
      hud.setStatus("Recording was empty.", "warn");
      return;
    }
    const name = `${slugifyFilename(state.songTitle || state.genre)}-${state.bpm}bpm.wav`;
    triggerFileDownload(new Blob([wav.buffer as ArrayBuffer], { type: "audio/wav" }), name);
    tvBroadcaster.showToast("💾 EXPORTED MASTER WAV", name, "#34d399");
    hud.setStatus(`Downloaded mastered stereo audio: ${name}`);
  } else {
    void audio.init().then(() => {
      const started = audio.startRecording();
      if (started) {
        hud.setRecordingState(true, 0);
        tvBroadcaster.showToast("● RECORDING MASTER WAV", "Press again to save 16-bit Stereo WAV", "#fb7185");
        tvBroadcaster.broadcastRemoteState();
        hud.setStatus("Recording MasterBus to Stereo WAV...");
      }
    });
  }
}

function handleExportMidi(): void {
  if (!state.strudelCode) {
    hud.setStatus("Nothing to export yet — start a groove first!", "warn");
    return;
  }
  const midi = exportSessionToMidi(state);
  const name = `${slugifyFilename(state.songTitle || state.genre)}-${state.bpm}bpm.mid`;
  triggerFileDownload(new Blob([midi.buffer as ArrayBuffer], { type: "audio/midi" }), name);
  tvBroadcaster.showToast("🎹 EXPORTED DAW MIDI (.MID)", "Drag into Ableton, FL Studio, or Logic Pro", "#60a5fa");
  hud.setStatus(`Exported multi-track MIDI: ${name}`);
}

function handleExportProject(): void {
  if (!state.strudelCode && sectionsStore.sections.length === 0) {
    hud.setStatus("Nothing to export yet — start a groove first!", "warn");
    return;
  }
  const base = `${slugifyFilename(state.songTitle || state.genre)}-${state.bpm}bpm`;
  const strudelText = exportSessionToStrudelFile(state, sectionsStore.sections);
  triggerFileDownload(new Blob([strudelText], { type: "text/javascript" }), `${base}.strudel.js`);
  tvBroadcaster.showToast("📄 EXPORTED .STRUDEL.JS", `${base}.strudel.js`, "#a78bfa");
  hud.setStatus(`Exported editable Strudel arrangement: ${base}.strudel.js`);
}

// Tracks whether the user has explicitly armed the TV beam via the button toggle.
// Signaling (SSE) is always active; this only guards whether audio is armed for TV.
let tvManuallyStarted = false;

hud.mount(hudRoot, settings, {
  onArmAudio: () => {
    void audio.init().then(async () => {
      hud.setStatus("TV Audio ARMED — ready for instant Antigravity Helium live edits!");
      if (state.strudelCode && !audio.isPlaying()) {
        await audio.evaluateCode(state.strudelCode, state.bpm);
      }
      tvBroadcaster.broadcastRemoteState();
    });
  },
  onToggleTvBroadcast: () => {
    void performToggleTvBroadcast();
  },
  onSetTvOverlayMode: (mode) => {
    tvBroadcaster.setOverlayMode(mode);
    hud.setTvOverlayMode(mode);
  },
  onUndo: () => {
    void handleUndo();
  },
  onRedo: () => {
    void handleRedo();
  },
  onNewSong: () => {
    void handleNewSong("New");
  },
  onLayerVolume: (id, volume) => {
    const layers = parseLayers(state.strudelCode);
    const target = layers.find((l) => l.id === id);
    const nextCode = setLayerVolume(state.strudelCode, id, volume);
    const label = target?.name ?? id;
    void applyLayerMutation(
      nextCode,
      `${label} volume ${Math.round(volume * 100)}%`,
      { pushUndo: shouldPushVolumeUndo(id) }
    );
  },
  onLayerMute: (id) => {
    const layers = parseLayers(state.strudelCode);
    const target = layers.find((l) => l.id === id);
    const nextMuted = target ? !target.muted : true;
    const nextCode = toggleLayerMute(state.strudelCode, id);
    const label = target?.name ?? id;
    void applyLayerMutation(
      nextCode,
      nextMuted ? `Muted ${label}` : `Unmuted ${label}`,
      { pushUndo: true }
    );
  },
  onLayerSolo: (id) => {
    const layers = parseLayers(state.strudelCode);
    const target = layers.find((l) => l.id === id);
    const nextSolo = target ? !target.solo : true;
    const nextCode = toggleLayerSolo(state.strudelCode, id);
    const label = target?.name ?? id;
    void applyLayerMutation(
      nextCode,
      nextSolo ? `Soloed ${label}` : `Unsoloed ${label}`,
      { pushUndo: true }
    );
  },
  onLayerRename: (id, newName) => {
    const layers = parseLayers(state.strudelCode);
    const target = layers.find((l) => l.id === id);
    const nextCode = renameLayer(state.strudelCode, id, newName);
    const oldLabel = target?.name ?? id;
    void applyLayerMutation(
      nextCode,
      `Renamed ${oldLabel} to ${newName}`,
      { pushUndo: true }
    );
  },
  onLayerDelete: (id) => {
    const layers = parseLayers(state.strudelCode);
    const target = layers.find((l) => l.id === id);
    const nextCode = deleteLayer(state.strudelCode, id);
    const label = target?.name ?? id;
    void applyLayerMutation(nextCode, `Deleted ${label}`, { pushUndo: true });
  },
  onSaveFavorite: handleSaveFavorite,
  onLoadFavorite: handleLoadFavorite,
  onToggleRecordWav: handleToggleRecordWav,
  onToggleRecordTake: () => {
    void handleToggleRecordTake();
  },
  onApplyRecordedTake: (choice) => {
    void handleApplyRecordedTake(choice);
  },
  onExportMidi: handleExportMidi,
  onExportProject: handleExportProject,
  onToggleBackend: () => {
    performToggleBackend();
  },
  onToggleAiMode: () => {
    performToggleAiMode();
  },
  onCycleVisualQuality: () => {
    performCycleVisualQuality();
  },
  onSelectSection: (id) => {
    void switchToSection(id);
  },
  onCreateSection: () => {
    void executeSectionAction({ action: "section", op: "new" });
  },
  onRenameSection: (id, newName) => {
    const res = renameSection(sectionsStore, id, newName);
    if (!res.section) return;
    sectionsStore = res.store;
    syncSectionsUiAndRemote();
    hud.setStatus(`Renamed section to "${res.section.name}"`);
  },
  onDeleteSection: (id) => {
    void executeSectionAction({ action: "section", op: "delete", name: id });
  },
  onTogglePlayAll: () => {
    performTogglePlayAll();
  },
  onToggleCouchMode: () => {
    if (!isUsingPaidGemini() && speechSupported) {
      if (speech.isContinuousActive()) {
        speech.stopContinuous();
        hud.setMicState({ couchActive: false, speaking: false, pttRecording: false });
        hud.setStatus("Couch Mic turned OFF.");
      } else {
        void audio.init();
        speech.startContinuous();
        hud.setMicState({ couchActive: true, speaking: false, pttRecording: false });
        hud.setStatus(
          claudeCliAvailable
            ? "Couch Mic LIVE (Chrome Speech → Claude Max, $0 API cost) — just talk!"
            : "Couch Mic LIVE (Chrome Speech, $0 API cost) — say commands like '128 bpm' or 'mute bass'."
        );
      }
      return;
    }
    if (voice.isCouchModeActive()) {
      voice.stopCouchMode();
      audio.setDucked(false);
      hud.setMicState({ couchActive: false, speaking: false, pttRecording: false });
      hud.setStatus("Couch Mic turned OFF.");
    } else {
      void audio.init();
      void voice
        .startCouchMode()
        .then(() => {
          hud.setMicState({ couchActive: true, speaking: false, pttRecording: false });
          hud.setStatus(
            "Couch Mic LIVE — just talk, hum, or sing from the couch (silence = $0)."
          );
        })
        .catch(() => {
          hud.setMicState({ couchActive: false, speaking: false, pttRecording: false });
        });
    }
  },
  onPushToTalkStart: () => {
    if (held || vocalRecorder.isRecording()) return;
    void audio.init();

    if (!isUsingPaidGemini() && speechSupported) {
      // Goal (h): subscription mode — speech + parallel silent hum capture
      pttInProgress = true;
      pttSpeechFired = false;
      pttHumClip = null;
      if (pttGraceTimer !== null) window.clearTimeout(pttGraceTimer);
      speech.startOnce();
      // Parallel hum capture (errors are silently ignored)
      const capturePlayback = transportVersion;
      try {
        pttHumFinish = beginCapture(true, state.key, position, () => {}, (clip) => {
          if (capturePlayback === transportVersion && clip) {
            pttHumClip = clip;
          }
        });
      } catch {
        pttHumFinish = null;
      }
      return;
    }

    void voice.startPushToTalk();
  },
  onPushToTalkEnd: () => {
    if (!isUsingPaidGemini() && speechSupported) {
      speech.stopOnce();
      // Stop hum capture
      try {
        pttHumFinish?.();
      } catch {
        // ignore mic-sharing errors
      }
      pttHumFinish = null;
      // Goal (h): grace window — if speech produced no words, use hum
      pttGraceTimer = window.setTimeout(() => {
        pttGraceTimer = null;
        pttInProgress = false;
        if (!pttSpeechFired && pttHumClip) {
          if (mergeClip(pttHumClip)) {
            hud.setStatus("Hummed melody layered on next bar!");
          }
        }
        pttHumClip = null;
        pttSpeechFired = false;
      }, 250);
      return;
    }
    void voice.stopPushToTalk();
  },
  onStopAudio: () => {
    hush();
    tvBroadcaster.showToast("🔇 HUSHED", "Audio paused", "#fbbf24");
    tvBroadcaster.broadcastRemoteState();
    hud.setStatus("Hushed audio.");
  },
  onSubmitText: (text) => {
    void handleText(text);
  },
  onSaveSettings: (next) => {
    settings = next;
    saveSettings(next);
    client.setConfig({
      apiKey: next.provider === "gemini" ? next.apiKey : "",
      model: next.model,
      sessionCap: next.sessionCap,
    });
    voice.setSensitivity(next.sensitivity);
    refreshUsageHud();
    tvBroadcaster.broadcastRemoteState();
    hud.setStatus(
      isUsingPaidGemini()
        ? `Saved! Gemini API connected to ${next.model} (cap: ${next.sessionCap} req).`
        : claudeCliAvailable
        ? "Saved! Using your Claude subscription via local Claude CLI ($0 API cost)."
        : "Saved! Running in zero-key Antigravity HMR + Local Mode."
    );
  },
});

hud.setBackendState(aiBackend, agyCli);
hud.setAiModeState(aiMode);
{
  const initialGfx = stage.getQualityStats();
  hud.setVisualQualityState(initialGfx.mode, initialGfx.activeTier, initialGfx.fps);
}
hud.renderFavorites(favorites);
hud.renderSections(sectionsStore);
syncHistoryHud();

// Apply initial scene visuals + HUD immediately; defer audio eval until armed/gesture
if (LIVE_SCENE.strudelCode || LIVE_SCENE.visualCode) {
  state = withLabeledStrudelCode(applyLiveCodeResponse(state, LIVE_SCENE, false));
  tvBroadcaster.setSession(state);
  hud.renderSession(state);
  syncLayersUiAndRemote(true);
  refreshUsageHud();
  stage.updateVisuals(state.visuals);
  stage.setLiveTypography({
    songTitle: state.songTitle,
    genre: state.genre,
    bpm: state.bpm,
    sections: state.sections,
    lyrics: state.lyrics,
    lastSummary: state.lastSummary,
  });
  if (state.visualCode) {
    stage.evaluateVisualCode(state.visualCode);
  }
  const initEv = {
    t: elapsedTimestamp(),
    event: "audio.swap" as const,
    source: "gemini" as const,
    transcript: LIVE_SCENE.transcript,
    intent: LIVE_SCENE.intent,
  };
  hud.pushEvent(initEv);
  tvBroadcaster.pushEvent(initEv);
} else {
  hud.renderSession(state);
  syncLayersUiAndRemote(true);
  refreshUsageHud();
  hud.pushEvent({
    t: elapsedTimestamp(),
    event: "system.info",
    source: "system",
    transcript:
      "Click 'Arm TV Audio' once, then just talk to Gemini Helium in Antigravity — edits to src/live/scene.ts hot-swap live on your TV with ZERO API key!",
  });
}

// ANTIGRAVITY LIVE-JAM HMR BRIDGE (Instant ~50ms hot-swap, ZERO page reload, ZERO API key!)
if (import.meta.hot) {
  import.meta.hot.accept("./live/scene.ts", (nextModule) => {
    const nextScene = (nextModule as { LIVE_SCENE?: GeminiLiveCodeResponse } | undefined)
      ?.LIVE_SCENE;
    if (nextScene) {
      latestLiveScene = nextScene;
      void applyResponse(nextScene, "voice.prompt", "gemini").then((ok) => {
        if (ok) syncRigToCustomCode(state);
      });
    }
  });
}

// Detect local Claude Code CLI bridge (uses existing Claude Pro/Max subscription at $0 API cost)
void checkClaudeCli().then((health) => {
  claudeCliAvailable = health.available;
  refreshUsageHud();
  if (health.available && !isUsingPaidGemini() && aiBackend === "claude") {
    hud.setStatus(
      speechSupported
        ? "Claude Max + Chrome Speech ready ($0 API cost) — talk or type anything!"
        : "Claude Max ready ($0 API cost) — type any music or 3D world request!"
    );
  }
});

// Detect local Antigravity (agy) CLI — uses David's OAuth plan quota ($0 API key cost)
void checkAntigravityCli().then((health) => {
  agyCli = health;
  hud.setBackendState(aiBackend, agyCli);
  hud.setAiModeState(aiMode);
  refreshUsageHud();
  tvBroadcaster.broadcastRemoteState();
  if (health.available && !isUsingPaidGemini() && aiBackend === "antigravity") {
    const quota = health.quotaPct != null ? ` · ${health.quotaPct}% quota left` : "";
    hud.setStatus(
      `Antigravity ready (gemini-helium-medium${quota}) — talk or type anything!`
    );
  }
});

// Auto-arm & auto-beam when launched by TV Auto-Wake (?autobeam=1)
const autoBeam = new URLSearchParams(window.location.search).get("autobeam") === "1";
if (autoBeam) {
  void audio.init().then(() => {
    tvManuallyStarted = true;
    hud.setTvBroadcastState(true);
    // tvBroadcaster.start() was already called at load; just arm audio here.
  });
}

// 60fps Audio -> 3D stage & desktop beat-clock bridge
let lastBeatIdx = -1;
let lastPlayingFlag = false;
let lastRecSec = -1;
let lastVocalRecSec = -1;
let lastGfxKey = "";
let lastGfxCheckMs = 0;
function meterLoop(nowMs = performance.now()): void {
  const snap = audio.getMeterSnapshot();
  stage.setAudioMeter(snap);
  tvBroadcaster.broadcastTelemetry({
    beatIndex: snap.beatIndex,
    isPlaying: snap.isPlaying,
    rms: snap.energy,
    bass: snap.low,
    mid: snap.mid,
    high: snap.high,
    bpm: snap.bpm,
  });
  if (nowMs - lastGfxCheckMs > 500) {
    lastGfxCheckMs = nowMs;
    const q = stage.getQualityStats();
    const key = `${q.mode}:${q.activeTier}`;
    if (key !== lastGfxKey) {
      lastGfxKey = key;
      hud.setVisualQualityState(q.mode, q.activeTier, q.fps);
    }
  }
  if (snap.beatIndex !== lastBeatIdx || snap.isPlaying !== lastPlayingFlag) {
    lastBeatIdx = snap.beatIndex;
    lastPlayingFlag = snap.isPlaying;
    hud.setBeatIndex(snap.beatIndex, snap.isPlaying);
  }
  if (
    sectionsStore.playAll &&
    snap.isPlaying &&
    sectionsStore.sections.length >= 2 &&
    !sectionsStore.queuedSectionId &&
    snap.currentBar - playAllSectionStartBar >= sectionsStore.playAllBars - 1
  ) {
    const nextSec = getNextPlayAllSection(sectionsStore);
    if (nextSec) {
      void switchToSection(nextSec.id);
    }
  }
  if (snap.isRecording) {
    const sec = Math.floor(snap.recordingSeconds);
    if (sec !== lastRecSec) {
      lastRecSec = sec;
      hud.setRecordingState(true, sec);
    }
  } else if (lastRecSec !== -1) {
    lastRecSec = -1;
    hud.setRecordingState(false);
  }
  if (vocalRecorder.isRecording()) {
    const vSec = Math.floor(vocalRecorder.getDurationSec());
    if (vSec !== lastVocalRecSec) {
      lastVocalRecSec = vSec;
      hud.setTakeRecordingState(true, vSec);
    }
  } else if (lastVocalRecSec !== -1) {
    lastVocalRecSec = -1;
    hud.setTakeRecordingState(false);
  }
  requestAnimationFrame(meterLoop);
}
requestAnimationFrame(meterLoop);
