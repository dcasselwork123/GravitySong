import { getRecordPickerInstruments } from "../audio/instruments";
import type { RecordedInstrument } from "../composer/recordedTracks";
import type { AiMode } from "../state/aiMode";
import type { SectionsStoreState } from "../state/sections";
import type { TvOverlayMode } from "../stream/tvBroadcaster";
import type { SessionState, StreamEvent, UsageStats } from "../types/session";
import {
  formatQualityButtonLabel,
  type QualityTier,
  type VisualQualityMode,
} from "../visuals/quality";
import {
  createLayersPanel,
  type LayerStripItem,
  type LayersPanelController,
} from "./layersPanel";

export type HudViewMode = "stream" | "code" | "split";

export type TakePickerChoice =
  | { kind: "vocal" }
  | { kind: "instrument"; instrument: RecordedInstrument }
  | { kind: "drums" }
  | { kind: "discard" };

export interface SavedFavorite {
  id: string;
  label: string;
  genre: string;
  bpm: number;
}

export interface HudCallbacks {
  onToggleCouchMode: () => void;
  onArmAudio: () => void;
  onToggleTvBroadcast: () => void;
  onSetTvOverlayMode: (mode: TvOverlayMode) => void;
  onUndo: () => void;
  onRedo: () => void;
  onNewSong?: () => void;
  onLayerVolume?: (id: string, volume: number) => void;
  onLayerMute?: (id: string) => void;
  onLayerSolo?: (id: string) => void;
  onLayerRename?: (id: string, newName: string) => void;
  onLayerDelete?: (id: string) => void;
  onSaveFavorite: () => void;
  onLoadFavorite: (id: string) => void;
  onToggleRecordWav: () => void;
  onToggleRecordTake: () => void;
  onApplyRecordedTake: (choice: TakePickerChoice) => void;
  onExportMidi: () => void;
  onExportProject: () => void;
  onPushToTalkStart: () => void;
  onPushToTalkEnd: () => void;
  onStopAudio: () => void;
  onSubmitText: (text: string) => void;
  onToggleBackend: () => void;
  onToggleAiMode: () => void;
  onCycleVisualQuality: () => void;
  onSelectSection: (id: string) => void;
  onCreateSection: () => void;
  onRenameSection: (id: string, newName: string) => void;
  onDeleteSection: (id: string) => void;
  onTogglePlayAll: () => void;
  onSaveSettings: (settings: {
    apiKey: string;
    model: string;
    sessionCap: number;
    sensitivity: number;
    autoDuck: boolean;
    provider: "subscription" | "gemini";
  }) => void;
}

export interface HudController {
  mount(
    root: HTMLElement,
    initialSettings: {
      apiKey: string;
      model: string;
      sessionCap: number;
      sensitivity: number;
      autoDuck: boolean;
      provider: "subscription" | "gemini";
    },
    callbacks: HudCallbacks
  ): void;
  renderSession(state: SessionState): void;
  renderFavorites(favorites: SavedFavorite[]): void;
  renderSections(store: SectionsStoreState): void;
  setLayers(layers: readonly LayerStripItem[]): void;
  resetLayersPanelForFreshSong(): void;
  setHistoryState(canUndo: boolean, canRedo: boolean): void;
  setTvOverlayMode(mode: TvOverlayMode): void;
  setTvBroadcastState(live: boolean): void;
  setRecordingState(recording: boolean, seconds?: number): void;
  setTakeRecordingState(recording: boolean, seconds?: number): void;
  showTakePicker(durationSec: number | null): void;
  setBeatIndex(beatIndex: number, isPlaying: boolean): void;
  pushEvent(event: StreamEvent): void;
  renderUsage(stats: UsageStats, hasKey: boolean, localLabel?: string): void;
  setMicState(opts: { couchActive: boolean; speaking: boolean; pttRecording: boolean }): void;
  setMicLevel(rms: number, threshold: number): void;
  setStatus(message: string, level?: "info" | "warn" | "error"): void;
  setPhoneMuteState(muted: boolean): void;
  setBackendState(
    backend: "claude" | "antigravity",
    agy?: { available: boolean; quotaPct?: number }
  ): void;
  setAiModeState(mode: AiMode): void;
  setVisualQualityState(
    mode: VisualQualityMode,
    activeTier: QualityTier,
    fps?: number
  ): void;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatStreamEntry(ev: StreamEvent): string {
  const intentHtml = ev.intent
    ? `<div><span class="t-key">"intent"</span>: { <span class="t-key">"action"</span>: <span class="t-act">"${escapeHtml(
        ev.intent.action
      )}"</span>${
        ev.intent.genre
          ? `, <span class="t-key">"genre"</span>: <span class="t-str">"${escapeHtml(
              ev.intent.genre
            )}"</span>`
          : ""
      }${
        ev.intent.bpm
          ? `, <span class="t-key">"bpm"</span>: <span class="t-num">${escapeHtml(
              String(ev.intent.bpm)
            )}</span>`
          : ""
      }${
        ev.intent.detail
          ? `, <span class="t-key">"detail"</span>: <span class="t-str">"${escapeHtml(
              ev.intent.detail
            )}"</span>`
          : ""
      } }</div>`
    : "";

  const noteHtml = ev.note
    ? `<div class="t-dim">// ${escapeHtml(ev.note)}</div>`
    : "";

  return `
    <div class="stream-entry">
      <div><span class="t-key">"t"</span>: <span class="t-num">${escapeHtml(
        ev.t
      )}</span>, <span class="t-key">"event"</span>: <span class="t-str">"${escapeHtml(
        ev.event
      )}"</span>, <span class="t-key">"source"</span>: <span class="t-ok">"${escapeHtml(
        ev.source
      )}"</span></div>
      <div><span class="t-key">"transcript"</span>: <span class="t-str">"${escapeHtml(
        ev.transcript
      )}"</span></div>
      ${intentHtml}
      ${noteHtml}
    </div>
  `;
}

export function createHudController(): HudController {
  let viewMode: HudViewMode = "stream";
  let panelCollapsed = false;
  const events: StreamEvent[] = [];

  let ribbonEl: HTMLElement | null = null;
  let mainEl: HTMLElement | null = null;
  let streamPanelEl: HTMLElement | null = null;
  let codePanelEl: HTMLElement | null = null;
  let streamListEl: HTMLElement | null = null;
  let codePreEl: HTMLElement | null = null;
  let usageEl: HTMLElement | null = null;
  let couchBtnEl: HTMLButtonElement | null = null;
  let pttBtnEl: HTMLButtonElement | null = null;
  let backendBtnEl: HTMLButtonElement | null = null;
  let aiModeBtnEl: HTMLButtonElement | null = null;
  let qualityBtnEl: HTMLButtonElement | null = null;
  let collapseBtnEl: HTMLButtonElement | null = null;
  let micFillEl: HTMLElement | null = null;
  let statusEl: HTMLElement | null = null;
  let drawerEl: HTMLElement | null = null;
  let undoBtnEl: HTMLButtonElement | null = null;
  let redoBtnEl: HTMLButtonElement | null = null;
  let tvBtnEl: HTMLButtonElement | null = null;
  let recBtnEl: HTMLButtonElement | null = null;
  let takeBtnEl: HTMLButtonElement | null = null;
  let takePickerEl: HTMLElement | null = null;
  let takePickerTitleEl: HTMLElement | null = null;
  let selectedInstrument: RecordedInstrument = "grand_piano";
  let favContainerEl: HTMLElement | null = null;
  let sectionsListEl: HTMLElement | null = null;
  let playAllBtnEl: HTMLButtonElement | null = null;
  let beatDotEls: HTMLElement[] = [];
  let phoneMuteBannerEl: HTMLElement | null = null;
  let layersPanel: LayersPanelController | null = null;
  let rootRef: HTMLElement | null = null;
  let onLoadFavoriteCb: ((id: string) => void) | null = null;
  let onSelectSectionCb: ((id: string) => void) | null = null;
  let onRenameSectionCb: ((id: string, newName: string) => void) | null = null;
  let onDeleteSectionCb: ((id: string) => void) | null = null;

  function applyViewMode(): void {
    if (!mainEl || !streamPanelEl || !codePanelEl) return;
    mainEl.classList.toggle("split", viewMode === "split");
    mainEl.classList.toggle("collapsed", panelCollapsed);
    streamPanelEl.style.display = viewMode === "code" ? "none" : "block";
    codePanelEl.style.display = viewMode === "stream" ? "none" : "block";
    if (collapseBtnEl) {
      collapseBtnEl.textContent = panelCollapsed ? "Show Panel" : "Hide Panel";
      collapseBtnEl.classList.toggle("active", panelCollapsed);
    }
  }

  return {
    mount(root, initialSettings, callbacks) {
      layersPanel?.destroy();
      layersPanel = null;

      const provSub = initialSettings.provider !== "gemini";
      const pickerInstruments = getRecordPickerInstruments();
      const popularPillsHtml = pickerInstruments.popular
        .map(
          (item) =>
            `<button class="vibe-chip take-inst-pill${item.id === selectedInstrument ? " active" : ""}" data-inst="${escapeHtml(
              item.id
            )}">${escapeHtml(item.name)}</button>`
        )
        .join("");
      const familyOptgroupsHtml = pickerInstruments.families
        .map(
          (group) =>
            `<optgroup label="${escapeHtml(group.label)}">${group.instruments
              .map(
                (item) =>
                  `<option value="${escapeHtml(item.id)}"${
                    item.id === selectedInstrument ? " selected" : ""
                  }>${escapeHtml(item.name)}</option>`
              )
              .join("")}</optgroup>`
        )
        .join("");
      root.innerHTML = `
        <div class="hud-topbar hud-interactive">
          <div class="session-ribbon" id="hud-ribbon">
            <span class="ribbon-tag">JSON_STREAM</span>
            <span class="beat-dots" id="hud-beat-dots">
              <span class="beat-dot"></span>
              <span class="beat-dot"></span>
              <span class="beat-dot"></span>
              <span class="beat-dot"></span>
            </span>
            <span id="hud-ribbon-meta"></span>
          </div>
          <div class="topbar-right">
            <div class="pill-group" title="Samsung TV Overlay Mode">
              <button class="btn btn-tab btn-tv-mode active" data-tvmode="stream">TV: JSON</button>
              <button class="btn btn-tab btn-tv-mode" data-tvmode="code">TV: CODE</button>
              <button class="btn btn-tab btn-tv-mode" data-tvmode="cinema">TV: CINE</button>
            </div>
            <div class="pill-group" role="tablist">
              <button class="btn btn-tab active" data-view="stream">JSON_STREAM</button>
              <button class="btn btn-tab" data-view="code">LIVE_CODE</button>
              <button class="btn btn-tab" data-view="split">SPLIT</button>
            </div>
            <button class="btn btn-collapse" id="btn-hud-collapse" title="Collapse or expand transcript/code overlay so the 3D visualizer takes center stage">Hide Panel</button>
            <button class="btn btn-quality" id="btn-visual-quality" title="Cycle 3D Graphics Quality (Auto -> High -> Medium -> Low)">GFX: Auto (High)</button>
            <button class="btn" id="btn-undo" title="Undo Groove (Previous Scene)" disabled>Undo</button>
            <button class="btn" id="btn-redo" title="Redo Groove" disabled>Redo</button>
            <button class="btn btn-new-song" id="btn-new-song" title="Start a new blank song (C major · 80 BPM) — Undo recovers previous song">New</button>
            <button class="btn" id="btn-fav" title="Bookmark Current Groove & 3D World">★ Save</button>
            <button class="btn" id="btn-rec-wav" title="Record & Export Master 16-bit Stereo WAV" style="border-color:#fb7185;">Export Song</button>
            <button class="btn" id="btn-exp-midi" title="Export Multi-Track MIDI (.mid) for Ableton, FL Studio, Logic Pro">MIDI</button>
            <button class="btn" id="btn-exp-proj" title="Export Editable Strudel + Arrangement Bundle">.strudel</button>
            <div class="usage-pill" id="hud-usage">Local Mode · <strong>$0.0000</strong></div>
            <button class="btn" id="hud-settings-btn">Settings</button>
          </div>
        </div>

        <div class="settings-drawer hud-interactive" id="hud-drawer">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <strong>Studio & Quota Guardrails</strong>
            <button class="btn" id="hud-drawer-close" style="padding:4px 10px;">Done</button>
          </div>
          <div class="remote-info">
            <strong>Couch Phone Remote:</strong><br/>
            Open <code>${escapeHtml(window.location.origin)}/remote.html</code><br/>
            (Replace localhost with your PC's LAN IP on your phone)
          </div>
          <label class="field">
            AI Provider
            <select id="set-provider" style="width:100%;background:#111;color:#e2e8f0;border:1px solid #334155;padding:4px 8px;border-radius:4px;">
              <option value="subscription" ${provSub ? "selected" : ""}>Claude Subscription ($0 API)</option>
              <option value="gemini" ${!provSub ? "selected" : ""}>Gemini API (Paid per use)</option>
            </select>
          </label>
          <label class="field">
            Gemini API Key (required for Gemini provider)
            <input type="password" id="set-apikey" placeholder="AIza..." value="${escapeHtml(
              initialSettings.apiKey
            )}" />
          </label>
          <label class="field">
            Model ID (default: gemini-helium)
            <input type="text" id="set-model" value="${escapeHtml(initialSettings.model)}" />
          </label>
          <label class="field">
            Hard Session Request Cap (anti-nuke safety)
            <input type="number" id="set-cap" min="5" max="500" value="${initialSettings.sessionCap}" />
          </label>
          <label class="field">
            Couch Mic Sensitivity (higher = ignores loud TV)
            <input type="range" id="set-sens" min="0.015" max="0.16" step="0.005" value="${
              initialSettings.sensitivity
            }" />
          </label>
          <label class="field-row">
            <span>Soft-duck TV music while speaking</span>
            <input type="checkbox" id="set-duck" ${initialSettings.autoDuck ? "checked" : ""} />
          </label>
          <button class="btn" id="set-save" style="border-color:#34d399;background:rgba(16,48,38,0.8);">
            Save Settings
          </button>
        </div>

        <div class="hud-main" id="hud-main">
          <div class="overlay-panel hud-interactive" id="panel-stream">
            <div class="panel-label">
              <span>VOICE & INTENT STREAM</span>
              <span class="t-dim">Hands-free VAD = $0 on silence</span>
            </div>
            <div class="stream-list" id="hud-stream-list"></div>
          </div>
          <div class="overlay-panel hud-interactive" id="panel-code" style="display:none;">
            <div class="panel-label">
              <span>LIVE STRUDEL ENGINE CODE</span>
              <span class="t-dim">Auto-rollback protected</span>
            </div>
            <pre class="code-block" id="hud-code-pre">// Blank canvas — speak, hum, or pick a vibe below</pre>
          </div>
        </div>

        <div class="take-picker-backdrop hud-interactive" id="take-picker" style="display:none;">
          <div class="take-picker-card">
            <div class="take-picker-header">
              <strong id="take-picker-title">What should this take become?</strong>
              <span class="t-dim" style="font-size:11px;">Single capture · lands on next bar</span>
            </div>
            <div class="take-picker-grid">
              <button class="btn take-choice-btn" id="take-choice-vocal" style="border-color:#f472b6;">
                <span class="take-choice-icon">🎤</span>
                <span>Vocal</span>
                <small class="t-dim">Looping vocal track</small>
              </button>
              <button class="btn take-choice-btn" id="take-choice-instrument" style="border-color:#38bdf8;">
                <span class="take-choice-icon">🎹</span>
                <span>Instrument</span>
                <small class="t-dim">Hum → melody track</small>
              </button>
              <button class="btn take-choice-btn" id="take-choice-drums" style="border-color:#fbbf24;">
                <span class="take-choice-icon">🥁</span>
                <span>Drums</span>
                <small class="t-dim">Beatbox → drum track</small>
              </button>
            </div>
            <div class="take-inst-row">
              <span class="t-dim" style="font-size:11px;">Instrument sound:</span>
              <div class="take-inst-pills" id="take-inst-pills">
                ${popularPillsHtml}
              </div>
              <div style="display:flex;gap:6px;width:100%;margin-top:4px;">
                <input
                  type="text"
                  id="take-inst-search"
                  placeholder="Search all instruments..."
                  autocomplete="off"
                  style="flex:1;min-width:120px;background:#111;color:#e2e8f0;border:1px solid #334155;padding:4px 8px;border-radius:6px;font-size:12px;"
                />
                <select
                  id="take-inst-select"
                  title="More sampled instruments by family"
                  style="flex:1;min-width:150px;background:#111;color:#e2e8f0;border:1px solid #334155;padding:4px 8px;border-radius:6px;font-size:12px;"
                >
                  ${familyOptgroupsHtml}
                </select>
              </div>
            </div>
            <div class="take-picker-footer">
              <button class="btn" id="take-choice-discard" style="border-color:rgba(255,255,255,0.2);color:#94a3b8;">Discard</button>
            </div>
          </div>
        </div>

        <div class="hud-dock hud-interactive">
          <div class="sections-bar" id="hud-sections-bar">
            <span class="sections-label">SECTIONS</span>
            <div class="sections-list" id="hud-sections-list"></div>
            <button class="section-action-btn" id="btn-new-section" title="Start a new section (copies current groove)">+ New section</button>
            <button class="section-action-btn btn-play-all" id="btn-play-all" title="Chain all saved sections in order (8 bars each)" disabled>Play All (8b)</button>
          </div>
          <div class="quick-vibes" id="hud-vibes">
            <button class="vibe-chip" data-vibe="disco">Disco 122</button>
            <button class="vibe-chip" data-vibe="liquid dnb">Liquid DnB 172</button>
            <button class="vibe-chip" data-vibe="phonk">Memphis Phonk</button>
            <button class="vibe-chip" data-vibe="afrobeats">Afrobeats</button>
            <button class="vibe-chip" data-vibe="deep house">Deep House</button>
            <button class="vibe-chip" data-vibe="synthwave">Synthwave</button>
            <button class="vibe-chip" data-vibe="ambient">Cosmic Ambient</button>
            <button class="vibe-chip" data-vibe="clear">Blank Canvas</button>
            <span id="hud-favorites" style="display:contents;"></span>
          </div>
          <div class="dock-row">
            <button class="btn" id="btn-arm" style="border-color:#fbbf24;background:rgba(70,48,12,0.75);">Arm TV Audio</button>
            <button class="btn" id="btn-tv-cast" style="border-color:#60a5fa;background:rgba(16,36,68,0.75);">Beam to TV (RTX 5070)</button>
            <button class="btn" id="btn-backend" title="Toggle AI backend between Claude Code and Antigravity (agy)" style="border-color:#a78bfa;background:rgba(30,20,60,0.75);">AI: Claude</button>
            <button class="btn btn-ai-mode" id="btn-ai-mode" title="Toggle AI prompt mode between Creative (full producer) and Literal (only change what you asked)">Mode: Creative</button>
            <button class="btn btn-couch" id="btn-couch">Couch Mic: OFF</button>
            <div class="mic-meter" title="Live Mic RMS"><div class="mic-meter-fill" id="mic-fill"></div></div>
            <button class="btn btn-ptt" id="btn-ptt">Hold Space / Talk</button>
            <button class="btn btn-record-take" id="btn-rec-take" title="Tap to record from mic, tap again to stop and choose Vocal, Instrument, or Drums">🎙 Record Vocal / Instrument / Drums</button>
            <button class="btn" id="btn-stop">Hush</button>
            <form class="prompt-form" id="prompt-form">
              <input
                type="text"
                class="prompt-input"
                id="prompt-input"
                placeholder='Say or type anything: "D minor 7, 2 bars, disco chords" or "switch to afrobeats"...'
                autocomplete="off"
              />
              <button type="submit" class="btn">Send</button>
            </form>
          </div>
          <div id="hud-phone-mute" style="display:none;font-size:11px;color:#fbbf24;text-align:center;padding:2px 0 1px;">📱 PC muted — playing on phone</div>
          <div class="status-line" id="hud-status"></div>
        </div>
      `;

      ribbonEl = root.querySelector("#hud-ribbon-meta");
      mainEl = root.querySelector("#hud-main");
      streamPanelEl = root.querySelector("#panel-stream");
      codePanelEl = root.querySelector("#panel-code");
      streamListEl = root.querySelector("#hud-stream-list");
      codePreEl = root.querySelector("#hud-code-pre");
      usageEl = root.querySelector("#hud-usage");
      couchBtnEl = root.querySelector("#btn-couch");
      pttBtnEl = root.querySelector("#btn-ptt");
      backendBtnEl = root.querySelector("#btn-backend");
      aiModeBtnEl = root.querySelector("#btn-ai-mode");
      qualityBtnEl = root.querySelector("#btn-visual-quality");
      collapseBtnEl = root.querySelector("#btn-hud-collapse");
      micFillEl = root.querySelector("#mic-fill");
      statusEl = root.querySelector("#hud-status");
      drawerEl = root.querySelector("#hud-drawer");
      undoBtnEl = root.querySelector("#btn-undo");
      redoBtnEl = root.querySelector("#btn-redo");
      tvBtnEl = root.querySelector("#btn-tv-cast");
      recBtnEl = root.querySelector("#btn-rec-wav");
      takeBtnEl = root.querySelector("#btn-rec-take");
      takePickerEl = root.querySelector("#take-picker");
      takePickerTitleEl = root.querySelector("#take-picker-title");
      favContainerEl = root.querySelector("#hud-favorites");
      sectionsListEl = root.querySelector("#hud-sections-list");
      playAllBtnEl = root.querySelector("#btn-play-all");
      beatDotEls = Array.from(root.querySelectorAll<HTMLElement>(".beat-dot"));
      phoneMuteBannerEl = root.querySelector("#hud-phone-mute");
      rootRef = root;
      onLoadFavoriteCb = callbacks.onLoadFavorite;
      onSelectSectionCb = callbacks.onSelectSection;
      onRenameSectionCb = callbacks.onRenameSection;
      onDeleteSectionCb = callbacks.onDeleteSection;

      root.querySelector("#btn-new-section")?.addEventListener("click", () => callbacks.onCreateSection());
      playAllBtnEl?.addEventListener("click", () => callbacks.onTogglePlayAll());

      // View switcher
      root.querySelectorAll<HTMLButtonElement>(".btn-tab[data-view]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const next = btn.dataset.view as HudViewMode | undefined;
          if (!next) return;
          viewMode = next;
          panelCollapsed = false;
          root.querySelectorAll(".btn-tab[data-view]").forEach((b) => b.classList.remove("active"));
          btn.classList.add("active");
          applyViewMode();
        });
      });

      collapseBtnEl?.addEventListener("click", () => {
        panelCollapsed = !panelCollapsed;
        applyViewMode();
      });

      qualityBtnEl?.addEventListener("click", () => {
        callbacks.onCycleVisualQuality();
      });

      // TV overlay mode switcher
      root.querySelectorAll<HTMLButtonElement>(".btn-tv-mode").forEach((btn) => {
        btn.addEventListener("click", () => {
          const mode = btn.dataset.tvmode as TvOverlayMode | undefined;
          if (!mode) return;
          callbacks.onSetTvOverlayMode(mode);
        });
      });

      undoBtnEl?.addEventListener("click", () => callbacks.onUndo());
      redoBtnEl?.addEventListener("click", () => callbacks.onRedo());
      root.querySelector("#btn-new-song")?.addEventListener("click", () => callbacks.onNewSong?.());
      root.querySelector("#btn-fav")?.addEventListener("click", () => callbacks.onSaveFavorite());

      layersPanel = createLayersPanel(
        {
          onSetVolume: (id, volume) => callbacks.onLayerVolume?.(id, volume),
          onToggleMute: (id) => callbacks.onLayerMute?.(id),
          onToggleSolo: (id) => callbacks.onLayerSolo?.(id),
          onRename: (id, newName) => callbacks.onLayerRename?.(id, newName),
          onDelete: (id) => callbacks.onLayerDelete?.(id),
        },
        root.ownerDocument ?? undefined
      );
      root.appendChild(layersPanel.element);
      recBtnEl?.addEventListener("click", () => callbacks.onToggleRecordWav());
      takeBtnEl?.addEventListener("click", () => callbacks.onToggleRecordTake());
      root.querySelector("#btn-exp-midi")?.addEventListener("click", () => callbacks.onExportMidi());
      root.querySelector("#btn-exp-proj")?.addEventListener("click", () => callbacks.onExportProject());

      // Take picker choices
      const instSelectEl = root.querySelector<HTMLSelectElement>("#take-inst-select");
      const instSearchEl = root.querySelector<HTMLInputElement>("#take-inst-search");
      const syncSelectedInstrument = (inst: RecordedInstrument) => {
        selectedInstrument = inst;
        root.querySelectorAll<HTMLButtonElement>(".take-inst-pill").forEach((p) => {
          p.classList.toggle("active", p.dataset.inst === inst);
        });
        if (instSelectEl && instSelectEl.value !== inst) {
          instSelectEl.value = inst;
        }
      };
      root.querySelectorAll<HTMLButtonElement>(".take-inst-pill").forEach((pill) => {
        pill.addEventListener("click", () => {
          const inst = pill.dataset.inst as RecordedInstrument | undefined;
          if (!inst) return;
          syncSelectedInstrument(inst);
        });
      });
      instSelectEl?.addEventListener("change", () => {
        if (instSelectEl.value) syncSelectedInstrument(instSelectEl.value);
      });
      instSearchEl?.addEventListener("input", () => {
        if (!instSelectEl) return;
        const q = instSearchEl.value.trim().toLowerCase();
        const filteredGroups = pickerInstruments.families
          .map((group) => ({
            ...group,
            instruments: q
              ? group.instruments.filter(
                  (item) =>
                    item.name.toLowerCase().includes(q) ||
                    item.id.toLowerCase().includes(q) ||
                    group.label.toLowerCase().includes(q)
                )
              : group.instruments,
          }))
          .filter((group) => group.instruments.length > 0);
        instSelectEl.innerHTML = filteredGroups
          .map(
            (group) =>
              `<optgroup label="${escapeHtml(group.label)}">${group.instruments
                .map(
                  (item) =>
                    `<option value="${escapeHtml(item.id)}"${
                      item.id === selectedInstrument ? " selected" : ""
                    }>${escapeHtml(item.name)}</option>`
                )
                .join("")}</optgroup>`
          )
          .join("");
        const firstOpt = instSelectEl.querySelector("option");
        if (q && firstOpt?.value) {
          syncSelectedInstrument(firstOpt.value);
        }
      });
      root.querySelector("#take-choice-vocal")?.addEventListener("click", () => {
        callbacks.onApplyRecordedTake({ kind: "vocal" });
      });
      root.querySelector("#take-choice-instrument")?.addEventListener("click", () => {
        callbacks.onApplyRecordedTake({ kind: "instrument", instrument: selectedInstrument });
      });
      root.querySelector("#take-choice-drums")?.addEventListener("click", () => {
        callbacks.onApplyRecordedTake({ kind: "drums" });
      });
      root.querySelector("#take-choice-discard")?.addEventListener("click", () => {
        callbacks.onApplyRecordedTake({ kind: "discard" });
      });

      // Settings drawer
      const settingsBtn = root.querySelector("#hud-settings-btn");
      const closeBtn = root.querySelector("#hud-drawer-close");
      const saveBtn = root.querySelector("#set-save");
      settingsBtn?.addEventListener("click", () => drawerEl?.classList.toggle("open"));
      closeBtn?.addEventListener("click", () => drawerEl?.classList.remove("open"));
      saveBtn?.addEventListener("click", () => {
        const apiKey = (root.querySelector<HTMLInputElement>("#set-apikey")?.value ?? "").trim();
        const model = (root.querySelector<HTMLInputElement>("#set-model")?.value ?? "").trim();
        const sessionCap = Number(root.querySelector<HTMLInputElement>("#set-cap")?.value ?? 60);
        const sensitivity = Number(root.querySelector<HTMLInputElement>("#set-sens")?.value ?? 0.045);
        const autoDuck = Boolean(root.querySelector<HTMLInputElement>("#set-duck")?.checked);
        const providerVal = root.querySelector<HTMLSelectElement>("#set-provider")?.value ?? "subscription";
        const provider: "subscription" | "gemini" = providerVal === "gemini" ? "gemini" : "subscription";
        callbacks.onSaveSettings({ apiKey, model, sessionCap, sensitivity, autoDuck, provider });
        drawerEl?.classList.remove("open");
      });

      // Quick vibes
      root.querySelectorAll<HTMLButtonElement>(".vibe-chip").forEach((chip) => {
        chip.addEventListener("click", () => {
          const vibe = chip.dataset.vibe;
          if (vibe) callbacks.onSubmitText(vibe);
        });
      });

      // Backend toggle & AI mode toggle
      backendBtnEl?.addEventListener("click", () => callbacks.onToggleBackend());
      aiModeBtnEl?.addEventListener("click", () => callbacks.onToggleAiMode());

      // Couch mode toggle, arm audio & stop
      const armBtn = root.querySelector<HTMLButtonElement>("#btn-arm");
      armBtn?.addEventListener("click", () => {
        callbacks.onArmAudio();
        armBtn.textContent = "TV Audio: ARMED";
        armBtn.style.borderColor = "#34d399";
        armBtn.style.background = "rgba(16,48,38,0.75)";
      });
      tvBtnEl?.addEventListener("click", () => {
        callbacks.onToggleTvBroadcast();
      });
      couchBtnEl?.addEventListener("click", () => callbacks.onToggleCouchMode());
      root.querySelector("#btn-stop")?.addEventListener("click", () => callbacks.onStopAudio());

      // Push-to-talk pointer & Spacebar
      pttBtnEl?.addEventListener("pointerdown", () => callbacks.onPushToTalkStart());
      pttBtnEl?.addEventListener("pointerup", () => callbacks.onPushToTalkEnd());
      pttBtnEl?.addEventListener("pointerleave", () => {
        if (pttBtnEl?.classList.contains("recording")) callbacks.onPushToTalkEnd();
      });

      let spaceHeld = false;
      window.addEventListener("keydown", (e) => {
        if (e.code !== "Space" || spaceHeld) return;
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        e.preventDefault();
        spaceHeld = true;
        callbacks.onPushToTalkStart();
      });
      window.addEventListener("keyup", (e) => {
        if (e.code !== "Space" || !spaceHeld) return;
        e.preventDefault();
        spaceHeld = false;
        callbacks.onPushToTalkEnd();
      });
      window.addEventListener("blur", () => {
        if (!spaceHeld) return;
        spaceHeld = false;
        callbacks.onPushToTalkEnd();
      });

      // Text form
      const form = root.querySelector<HTMLFormElement>("#prompt-form");
      const input = root.querySelector<HTMLInputElement>("#prompt-input");
      form?.addEventListener("submit", (e) => {
        e.preventDefault();
        const text = input?.value.trim() ?? "";
        if (!text) return;
        if (input) input.value = "";
        callbacks.onSubmitText(text);
      });

      applyViewMode();
    },

    renderSession(state) {
      if (ribbonEl) {
        ribbonEl.innerHTML = `<span class="t-key">"genre"</span>: <span class="t-str">"${escapeHtml(
          state.genre
        )}"</span>, <span class="t-key">"key"</span>: <span class="t-str">"${escapeHtml(
          state.key
        )}"</span>, <span class="t-key">"bpm"</span>: <span class="t-num">${
          state.bpm
        }</span>, <span class="t-key">"world"</span>: <span class="t-act">"${escapeHtml(
          state.visuals.archetype
        )}"</span>`;
      }
      if (codePreEl) {
        const audioBlock =
          state.strudelCode || "// Blank canvas — talk to Helium in AGY or pick a vibe below";
        const worldBlock =
          state.visualCode || `// Built-in 3D archetype: ${state.visuals.archetype}`;
        codePreEl.textContent = `/* ── AUDIO (Strudel) ───────────────────────── */\n${audioBlock}\n\n/* ── 3D WORLD (Three.js Live) ─────────────── */\n${worldBlock}`;
      }
    },

    renderFavorites(favorites) {
      if (!favContainerEl) return;
      favContainerEl.innerHTML = favorites
        .map(
          (f) =>
            `<button class="vibe-chip fav" data-fav-id="${escapeHtml(f.id)}" title="${escapeHtml(
              `${f.genre} @ ${f.bpm} BPM`
            )}">★ ${escapeHtml(f.label)}</button>`
        )
        .join("");
      favContainerEl.querySelectorAll<HTMLButtonElement>("[data-fav-id]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.favId;
          if (id) onLoadFavoriteCb?.(id);
        });
      });
    },

    renderSections(store) {
      if (playAllBtnEl) {
        playAllBtnEl.disabled = store.sections.length < 2;
        playAllBtnEl.classList.toggle("active", store.playAll && store.sections.length >= 2);
        playAllBtnEl.textContent = store.playAll
          ? `■ Play All (${store.playAllBars}b)`
          : `▶ Play All (${store.playAllBars}b)`;
      }
      if (!sectionsListEl) return;
      if (store.sections.length === 0) {
        sectionsListEl.innerHTML = `<span class="sections-empty">No saved sections yet — jam or say "that's the chorus"</span>`;
        return;
      }
      sectionsListEl.innerHTML = store.sections
        .map((sec) => {
          const isActive = sec.id === store.activeSectionId;
          const isQueued = sec.id === store.queuedSectionId;
          const cls = [
            "section-pill",
            isActive ? "active" : "",
            isQueued ? "queued" : "",
          ]
            .filter(Boolean)
            .join(" ");
          const title = isQueued
            ? `${sec.name} — queued for next bar`
            : `${sec.name} (${sec.snapshot.bpm} BPM) — click to switch, double-click to rename`;
          return `
            <div class="${cls}" data-sec-id="${escapeHtml(sec.id)}" title="${escapeHtml(title)}">
              <button type="button" class="section-pill-main" data-sec-select="${escapeHtml(sec.id)}">
                ${isQueued ? '<span class="section-queued-dot" aria-hidden="true"></span>' : ""}
                <span>${escapeHtml(sec.name)}</span>
              </button>
              <span class="section-pill-tools">
                <button type="button" class="section-tool-btn" data-sec-rename="${escapeHtml(sec.id)}" data-sec-name="${escapeHtml(sec.name)}" title="Rename section">✎</button>
                <button type="button" class="section-tool-btn danger" data-sec-delete="${escapeHtml(sec.id)}" title="Delete section">×</button>
              </span>
            </div>
          `;
        })
        .join("");

      sectionsListEl.querySelectorAll<HTMLButtonElement>("[data-sec-select]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.secSelect;
          if (id) onSelectSectionCb?.(id);
        });
        btn.addEventListener("dblclick", (e) => {
          e.stopPropagation();
          const id = btn.dataset.secSelect;
          const sec = store.sections.find((s) => s.id === id);
          if (!id || !sec) return;
          const next = window.prompt("Rename section:", sec.name);
          if (next && next.trim()) onRenameSectionCb?.(id, next.trim());
        });
      });

      sectionsListEl.querySelectorAll<HTMLButtonElement>("[data-sec-rename]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const id = btn.dataset.secRename;
          const currentName = btn.dataset.secName ?? "";
          if (!id) return;
          const next = window.prompt("Rename section:", currentName);
          if (next && next.trim()) onRenameSectionCb?.(id, next.trim());
        });
      });

      sectionsListEl.querySelectorAll<HTMLButtonElement>("[data-sec-delete]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const id = btn.dataset.secDelete;
          if (id) onDeleteSectionCb?.(id);
        });
      });
    },

    setLayers(layers) {
      layersPanel?.update(layers);
    },

    resetLayersPanelForFreshSong() {
      layersPanel?.resetForFreshSong();
    },

    setHistoryState(canUndo, canRedo) {
      if (undoBtnEl) undoBtnEl.disabled = !canUndo;
      if (redoBtnEl) redoBtnEl.disabled = !canRedo;
    },

    setTvOverlayMode(mode) {
      rootRef?.querySelectorAll<HTMLButtonElement>(".btn-tv-mode").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.tvmode === mode);
      });
    },

    setTvBroadcastState(live) {
      if (!tvBtnEl) return;
      tvBtnEl.dataset.live = live ? "1" : "0";
      tvBtnEl.textContent = live ? "TV Beam: LIVE (720p30)" : "Beam to TV (RTX 5070)";
      tvBtnEl.style.borderColor = live ? "#34d399" : "#60a5fa";
      tvBtnEl.style.background = live ? "rgba(16,58,42,0.85)" : "rgba(16,36,68,0.75)";
    },

    setRecordingState(recording, seconds = 0) {
      if (!recBtnEl) return;
      recBtnEl.textContent = recording ? `■ Save Song (${Math.floor(seconds)}s)` : "Export Song";
      recBtnEl.style.background = recording ? "rgba(159, 18, 57, 0.85)" : "";
      recBtnEl.style.borderColor = recording ? "#fb7185" : "rgba(251, 113, 133, 0.55)";
    },

    setTakeRecordingState(recording, seconds = 0) {
      if (!takeBtnEl) return;
      takeBtnEl.classList.toggle("recording", recording);
      takeBtnEl.textContent = recording
        ? `■ Stop Recording (${Math.floor(seconds)}s)`
        : "🎙 Record Vocal / Instrument / Drums";
    },

    showTakePicker(durationSec) {
      if (!takePickerEl) return;
      if (durationSec === null) {
        takePickerEl.style.display = "none";
        return;
      }
      if (takePickerTitleEl) {
        takePickerTitleEl.textContent = `What should this take become? (${durationSec.toFixed(1)}s)`;
      }
      takePickerEl.style.display = "flex";
    },

    setBeatIndex(beatIndex, isPlaying) {
      beatDotEls.forEach((dot, i) => {
        dot.classList.toggle("active", isPlaying && i === beatIndex);
      });
    },

    pushEvent(event) {
      events.push(event);
      if (events.length > 24) events.shift();
      if (streamListEl) {
        streamListEl.innerHTML = events.map(formatStreamEntry).join("");
        if (streamPanelEl) {
          streamPanelEl.scrollTop = streamPanelEl.scrollHeight;
        }
      }
    },

    renderUsage(stats, hasKey, localLabel) {
      if (!usageEl) return;
      if (!hasKey) {
        const label = localLabel ?? `Claude Sub ($0)`;
        usageEl.innerHTML = `${escapeHtml(label)} · <strong style="color:#34d399;">$0.0000</strong>`;
        usageEl.style.borderColor = "";
        return;
      }
      const totalTok = stats.inputTokens + stats.outputTokens + stats.thoughtsTokens;
      usageEl.innerHTML = `<span style="color:#fbbf24;font-weight:700;">PAID Gemini API</span> · ${stats.geminiRequests}/${stats.sessionCap} · ${totalTok.toLocaleString()} tok · <strong style="color:#fbbf24;">$${stats.estimatedUsd.toFixed(
        4
      )}</strong>${stats.lastLatencyMs ? ` · ${stats.lastLatencyMs}ms` : ""}`;
      usageEl.style.borderColor = "#fbbf24";
    },

    setMicState({ couchActive, speaking, pttRecording }) {
      if (couchBtnEl) {
        couchBtnEl.classList.toggle("listening", couchActive && !speaking);
        couchBtnEl.classList.toggle("speaking", couchActive && speaking);
        couchBtnEl.textContent = !couchActive
          ? "Couch Mic: OFF"
          : speaking
          ? "Listening (Capturing...)"
          : "Couch Mic: LIVE";
      }
      if (pttBtnEl) {
        pttBtnEl.classList.toggle("recording", pttRecording);
        pttBtnEl.textContent = pttRecording ? "Recording... (Release)" : "Hold Space / Talk";
      }
    },

    setMicLevel(rms, threshold) {
      if (!micFillEl) return;
      const pct = Math.min(100, Math.round((rms / Math.max(0.02, threshold * 2.5)) * 100));
      micFillEl.style.width = `${pct}%`;
    },

    setStatus(message, level = "info") {
      if (!statusEl) return;
      statusEl.textContent = message;
      statusEl.className = `status-line ${level === "info" ? "" : level}`;
    },

    setPhoneMuteState(muted) {
      if (!phoneMuteBannerEl) return;
      phoneMuteBannerEl.style.display = muted ? "block" : "none";
    },

    setBackendState(backend, agy) {
      if (!backendBtnEl) return;
      if (backend === "antigravity") {
        if (!agy?.available) {
          backendBtnEl.textContent = "AI: Antigravity (unavail) → Claude";
          backendBtnEl.style.borderColor = "#fbbf24";
          backendBtnEl.style.background = "rgba(50,35,10,0.80)";
          backendBtnEl.title =
            "Antigravity not installed — Claude Code is being used instead. Saved preference: Antigravity.";
        } else {
          const quota = agy.quotaPct != null ? ` · ${agy.quotaPct}%` : "";
          backendBtnEl.textContent = `AI: Antigravity${quota}`;
          backendBtnEl.style.borderColor = "#34d399";
          backendBtnEl.style.background = "rgba(16,48,38,0.80)";
          backendBtnEl.title =
            "AI backend: Antigravity (gemini-helium-medium). Click to switch to Claude Code.";
        }
      } else {
        backendBtnEl.textContent = "AI: Claude";
        backendBtnEl.style.borderColor = "#a78bfa";
        backendBtnEl.style.background = "rgba(30,20,60,0.75)";
        backendBtnEl.title =
          "AI backend: Claude Code ($0 API cost). Click to switch to Antigravity.";
      }
    },

    setAiModeState(mode) {
      if (!aiModeBtnEl) return;
      const isLiteral = mode === "literal";
      aiModeBtnEl.textContent = isLiteral ? "Mode: Literal" : "Mode: Creative";
      aiModeBtnEl.classList.toggle("literal", isLiteral);
      aiModeBtnEl.title = isLiteral
        ? "AI mode: Literal (minimal edits only — keeps existing layers untouched). Click to switch to Creative."
        : "AI mode: Creative (full producer & 3D director). Click to switch to Literal.";
    },

    setVisualQualityState(mode, activeTier, fps) {
      if (!qualityBtnEl) return;
      qualityBtnEl.textContent = formatQualityButtonLabel(mode, activeTier);
      const fpsPart = typeof fps === "number" && fps > 0 ? ` · ~${fps} FPS` : "";
      qualityBtnEl.title = `3D Graphics Quality: ${mode.toUpperCase()} (active: ${activeTier}${fpsPart}). Click to cycle Auto → High → Medium → Low.`;
    },
  };
}
