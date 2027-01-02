import type { RemoteLayerSummary } from "../composer/layers";
import type { AiMode } from "../state/aiMode";
import type { RemoteSectionSummary } from "../state/sections";
import type { TvOverlayMode } from "../stream/tvBroadcaster";
import type { HexPalette, SceneArchetype, StreamEvent } from "../types/session";
import type { QualityTier, VisualQualityMode } from "../visuals/quality";

export type { RemoteLayerSummary };

export type RemoteCommandName =
  | "toggle-play"
  | "stop"
  | "arm-audio"
  | "undo"
  | "redo"
  | "new-song"
  | "set-layer-volume"
  | "toggle-layer-mute"
  | "toggle-layer-solo"
  | "rename-layer"
  | "delete-layer"
  | "bpm-delta"
  | "set-bpm"
  | "volume"
  | "toggle-pc-mute"
  | "reload-live-scene"
  | "save-favorite"
  | "load-favorite"
  | "toggle-record-wav"
  | "export-midi"
  | "export-project"
  | "vibe"
  | "toggle-backend"
  | "toggle-ai-mode"
  | "sing"
  | "eval-code"
  | "pick-instrument"
  | "pick-drum-kit"
  | "toggle-record-vocal"
  | "record-vocal-bars"
  | "add-recorded-vocal"
  | "add-recorded-instrument"
  | "add-recorded-drums"
  | "merge-clip"
  | "goto-section"
  | "new-section"
  | "rename-section"
  | "delete-section"
  | "next-section"
  | "prev-section"
  | "toggle-play-all"
  | "scene"
  | "save-scene"
  | "cycle-overlay"
  | "set-overlay"
  | "toggle-tv-broadcast"
  | "cycle-visual-quality"
  | "set-visual-quality"
  | "set-world"
  | "update-settings"
  | "request-state"
  | "ping";

export type CommandAckStatus = "received" | "progress" | "ok" | "error";

export interface RemoteCommandEnvelope {
  to: "studio";
  type: "remote-cmd";
  cmd: RemoteCommandName | string;
  value?: unknown;
  bars?: number;
  countInBars?: number;
  cmdId: string;
  clientId: string;
  sentAt: number;
}

export interface CommandAck {
  type: "cmd-ack";
  cmdId: string;
  clientId?: string;
  cmd?: string;
  status: CommandAckStatus;
  message?: string;
  data?: Record<string, unknown>;
  at: number;
}

export interface StudioStatusEvent {
  type: "studio-status";
  online: boolean;
  studioSessionId?: string;
  remoteCount?: number;
  at: number;
}

export interface HudMirrorEvent {
  type: "hud-status";
  message: string;
  level: "info" | "warn" | "error";
  at: number;
}

export interface StudioTelemetryEvent {
  type: "studio-telemetry";
  beatIndex: number;
  isPlaying: boolean;
  rms: number;
  bass: number;
  mid: number;
  high: number;
  bpm: number;
  at: number;
}

export interface RemoteFavoriteItem {
  id: string;
  label: string;
  genre: string;
  bpm: number;
}

export interface RemoteSettingsSnapshot {
  provider: "subscription" | "gemini";
  autoDuck: boolean;
  sensitivity: number;
}

export interface StudioStatePayload {
  type?: "studio-state";
  studioSessionId?: string;
  songTitle: string;
  genre: string;
  key: string;
  bpm: number;
  world: SceneArchetype | string;
  palette: HexPalette;
  activeSection: string;
  overlayMode: TvOverlayMode;
  isPlaying: boolean;
  isRecording: boolean;
  vocalRecording?: boolean;
  tvConnected: boolean;
  tvStreaming?: boolean;
  stats: string;
  transcript: string;
  lyrics?: string[];
  pcMuted: boolean;
  masterVolume?: number;
  strudelCode?: string;
  canUndo?: boolean;
  canRedo?: boolean;
  backend?: "claude" | "antigravity";
  agyAvailable?: boolean;
  agyQuotaPct?: number;
  aiMode?: AiMode;
  visualQualityMode?: VisualQualityMode;
  activeVisualTier?: QualityTier;
  fps?: number;
  activeDrumKit?: string;
  favorites?: RemoteFavoriteItem[];
  layers?: RemoteLayerSummary[];
  savedSections?: RemoteSectionSummary[];
  activeSectionId?: string | null;
  queuedSectionId?: string | null;
  playAll?: boolean;
  playAllBars?: number;
  statusMessage?: string;
  statusLevel?: "info" | "warn" | "error";
  recentEvents?: StreamEvent[];
  aiBusy?: boolean;
  singBusy?: boolean;
  lastVocal?: string;
  settings?: RemoteSettingsSnapshot;
}

export type ConnectionStatus =
  | "connected"
  | "studio-offline"
  | "reconnecting"
  | "disconnected";

export type RemoteTabId = "play" | "ai" | "record" | "sounds" | "studio";
export type PhoneVisualMode = "light" | "minimal";

export interface SendCommandOptions {
  timeoutMs?: number;
  retries?: number;
  bars?: number;
  countInBars?: number;
  onProgress?: (ack: CommandAck) => void;
}

export interface TransportSnapshot {
  status: ConnectionStatus;
  studioOnline: boolean;
  clientId: string;
  rttMs: number | null;
  pendingCount: number;
  lastError: string | null;
}

export interface RemoteTransportClient {
  connect(): void;
  disconnect(): void;
  reconnectNow(): void;
  getSnapshot(): TransportSnapshot;
  sendCommand(
    cmd: RemoteCommandName | string,
    value?: unknown,
    opts?: SendCommandOptions
  ): Promise<CommandAck>;
  postRaw(payload: Record<string, unknown>): Promise<boolean>;
  onState(cb: (state: StudioStatePayload) => void): () => void;
  onTelemetry(cb: (ev: StudioTelemetryEvent) => void): () => void;
  onHudStatus(cb: (ev: HudMirrorEvent) => void): () => void;
  onAck(cb: (ack: CommandAck) => void): () => void;
  onConnection(cb: (snap: TransportSnapshot) => void): () => void;
  onRtcSignal(cb: (msg: Record<string, unknown>) => void): () => void;
}

export interface RemoteContext {
  transport: RemoteTransportClient;
  getState(): StudioStatePayload | null;
  setTab(tab: RemoteTabId): void;
  showToast(message: string, level?: "info" | "ok" | "warn" | "error"): void;
  haptic(pattern?: number | number[]): void;
  getVisualMode(): PhoneVisualMode;
  setVisualMode(mode: PhoneVisualMode): void;
}

export function createDefaultStudioState(): StudioStatePayload {
  return {
    songTitle: "DISCO STUDIO",
    genre: "Ready",
    key: "C minor",
    bpm: 120,
    world: "disco_ball",
    palette: ["#ff3b9a", "#00e5ff", "#6a3dff"],
    activeSection: "",
    overlayMode: "stream",
    isPlaying: false,
    isRecording: false,
    vocalRecording: false,
    tvConnected: false,
    tvStreaming: false,
    stats: "Waiting for studio...",
    transcript: "",
    lyrics: [],
    pcMuted: false,
    masterVolume: 0.85,
    strudelCode: "",
    canUndo: false,
    canRedo: false,
    backend: "antigravity",
    agyAvailable: true,
    aiMode: "literal",
    visualQualityMode: "auto",
    activeVisualTier: "medium",
    favorites: [],
    layers: [],
    savedSections: [],
    activeSectionId: null,
    queuedSectionId: null,
    playAll: false,
    playAllBars: 8,
    recentEvents: [],
    aiBusy: false,
    singBusy: false,
    settings: {
      provider: "subscription",
      autoDuck: true,
      sensitivity: 0.5,
    },
  };
}
