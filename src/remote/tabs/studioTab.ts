import type { TvOverlayMode } from "../../stream/tvBroadcaster";
import { SCENE_ARCHETYPES, type SceneArchetype } from "../../types/session";
import type { VisualQualityMode } from "../../visuals/quality";
import type {
  CommandAck,
  HudMirrorEvent,
  PhoneVisualMode,
  RemoteContext,
  StudioStatePayload,
  TransportSnapshot,
} from "../protocol";
import { StatusFeedStore, type FeedEntry } from "../statusFeed";

export interface StudioTabHandle {
  update(state: StudioStatePayload): void;
  pushHudStatus(ev: HudMirrorEvent): void;
  pushAck(ack: CommandAck): void;
  updateConnection(snap: TransportSnapshot): void;
  destroy(): void;
}

export interface CodeEditorStudioUpdateResult {
  shouldUpdateTextarea: boolean;
  nextValue: string;
  showSyncButton: boolean;
}

export interface CodeEditorSyncSnapshot {
  studioCode: string;
  draftCode: string;
  dirty: boolean;
  focused: boolean;
  studioChangedWhileDirty: boolean;
}

/**
 * Pure state machine managing code-editor dirty-state & studio sync rules:
 * - Never overwrites user edits while focused or dirty.
 * - Flags `studioChangedWhileDirty` when studio pushes different code during edits.
 */
export class CodeEditorSyncModel {
  private studioCode: string;
  private draftCode: string;
  private dirty = false;
  private focused = false;
  private studioChangedWhileDirty = false;

  constructor(initialCode = "") {
    this.studioCode = initialCode;
    this.draftCode = initialCode;
  }

  getSnapshot(): CodeEditorSyncSnapshot {
    return {
      studioCode: this.studioCode,
      draftCode: this.draftCode,
      dirty: this.dirty,
      focused: this.focused,
      studioChangedWhileDirty: this.studioChangedWhileDirty,
    };
  }

  onStudioCode(incoming: string): CodeEditorStudioUpdateResult {
    if (!this.focused && !this.dirty) {
      this.studioCode = incoming;
      this.draftCode = incoming;
      this.studioChangedWhileDirty = false;
      return {
        shouldUpdateTextarea: true,
        nextValue: incoming,
        showSyncButton: false,
      };
    }

    this.studioCode = incoming;
    if (incoming === this.draftCode) {
      this.dirty = false;
      this.studioChangedWhileDirty = false;
    } else {
      this.studioChangedWhileDirty = true;
    }

    return {
      shouldUpdateTextarea: false,
      nextValue: this.draftCode,
      showSyncButton: this.studioChangedWhileDirty,
    };
  }

  onUserInput(value: string): { dirty: boolean; showSyncButton: boolean } {
    this.draftCode = value;
    this.dirty = this.draftCode !== this.studioCode;
    if (!this.dirty) {
      this.studioChangedWhileDirty = false;
    }
    return {
      dirty: this.dirty,
      showSyncButton: this.studioChangedWhileDirty,
    };
  }

  onFocus(): void {
    this.focused = true;
  }

  onBlur(): void {
    this.focused = false;
  }

  syncFromStudio(): {
    nextValue: string;
    dirty: boolean;
    showSyncButton: boolean;
  } {
    this.draftCode = this.studioCode;
    this.dirty = false;
    this.studioChangedWhileDirty = false;
    return {
      nextValue: this.draftCode,
      dirty: false,
      showSyncButton: false,
    };
  }

  markApplied(appliedCode: string): void {
    this.studioCode = appliedCode;
    this.draftCode = appliedCode;
    this.dirty = false;
    this.studioChangedWhileDirty = false;
  }
}

const WORLD_LABELS: Record<SceneArchetype, string> = {
  disco_ball: "Disco Ball",
  neon_tunnel: "Neon Tunnel",
  liquid_horizon: "Liquid Horizon",
  cosmic_nebula: "Cosmic Nebula",
  wireframe_grid: "Wireframe Grid",
  velvet_lounge: "Velvet Lounge",
  custom_live: "Custom Live",
};

const QUALITY_MODES: readonly { mode: VisualQualityMode; label: string }[] = [
  { mode: "auto", label: "Auto" },
  { mode: "low", label: "Low" },
  { mode: "medium", label: "Med" },
  { mode: "high", label: "High" },
];

const OVERLAY_MODES: readonly { mode: TvOverlayMode; label: string }[] = [
  { mode: "stream", label: "Stream" },
  { mode: "code", label: "Code" },
  { mode: "cinema", label: "Cinema" },
];

const STYLE_ELEMENT_ID = "dlc-remote-studio-tab-styles";

function ensureStudioTabStyles(): void {
  if (typeof document === "undefined" || !document.head) return;
  if (document.getElementById(STYLE_ELEMENT_ID)) return;

  const style = document.createElement("style");
  style.id = STYLE_ELEMENT_ID;
  style.textContent = `
.st-root {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 12px 12px 28px;
  color: #f4f2ff;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
.st-card {
  background: rgba(18, 14, 30, 0.88);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 16px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.st-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.st-card-title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #c9c2e8;
}
.st-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: rgba(255, 255, 255, 0.08);
  color: #e6e2ff;
}
.st-badge--warn {
  background: rgba(255, 196, 61, 0.18);
  color: #ffd670;
  border: 1px solid rgba(255, 196, 61, 0.45);
}
.st-badge--error {
  background: rgba(255, 77, 109, 0.2);
  color: #ff9eb0;
  border: 1px solid rgba(255, 77, 109, 0.5);
}
.st-badge--ok {
  background: rgba(45, 212, 191, 0.18);
  color: #6ff7e4;
  border: 1px solid rgba(45, 212, 191, 0.45);
}
.st-code-area {
  width: 100%;
  min-height: 170px;
  box-sizing: border-box;
  padding: 12px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: #0b0815;
  color: #e8f5ff;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
  font-size: 14px;
  line-height: 1.45;
  white-space: pre;
  overflow-x: auto;
  overflow-y: auto;
  resize: vertical;
  tab-size: 2;
}
.st-code-area:focus {
  outline: none;
  border-color: #00e5ff;
  box-shadow: 0 0 0 2px rgba(0, 229, 255, 0.25);
}
.st-btn-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.st-btn-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.st-btn {
  min-height: 48px;
  padding: 10px 14px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.08);
  color: #f6f4ff;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  touch-action: manipulation;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
.st-btn:active {
  transform: scale(0.98);
}
.st-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
  transform: none;
}
.st-btn--primary {
  background: linear-gradient(135deg, #ff3b9a, #6a3dff);
  border-color: rgba(255, 255, 255, 0.28);
  color: #ffffff;
}
.st-btn--accent {
  background: rgba(0, 229, 255, 0.18);
  border-color: rgba(0, 229, 255, 0.55);
  color: #a3f7ff;
}
.st-btn--warn {
  background: rgba(255, 196, 61, 0.18);
  border-color: rgba(255, 196, 61, 0.55);
  color: #ffe08a;
}
.st-btn--danger {
  background: rgba(255, 77, 109, 0.2);
  border-color: rgba(255, 77, 109, 0.55);
  color: #ffb3c1;
}
.st-btn--active {
  background: rgba(0, 229, 255, 0.22);
  border-color: #00e5ff;
  color: #ffffff;
  box-shadow: 0 0 0 1px rgba(0, 229, 255, 0.35);
}
.st-btn--compact {
  min-height: 44px;
  padding: 8px 12px;
  font-size: 13px;
}
.st-segmented {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: 6px;
}
.st-world-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
  gap: 8px;
}
.st-section-label {
  font-size: 12px;
  font-weight: 600;
  color: #a8a0cc;
  text-transform: uppercase;
  letter-spacing: 0.06em;
}
.st-setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 0;
}
.st-slider {
  width: 100%;
  accent-color: #00e5ff;
  min-height: 36px;
}
.st-warning-box {
  padding: 12px;
  border-radius: 12px;
  background: rgba(255, 77, 109, 0.14);
  border: 1px solid rgba(255, 77, 109, 0.55);
  color: #ffd1da;
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 13px;
  line-height: 1.4;
}
.st-diag-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  background: rgba(0, 0, 0, 0.28);
  border-radius: 12px;
  padding: 10px 12px;
  font-size: 13px;
}
.st-diag-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.st-diag-key {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #9e96c2;
}
.st-diag-val {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 13px;
  color: #f4f2ff;
  word-break: break-all;
}
.st-hud-banner {
  padding: 10px 12px;
  border-radius: 12px;
  font-size: 13px;
  font-weight: 600;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.06);
  color: #e9e6ff;
}
.st-hud-banner--info {
  background: rgba(0, 229, 255, 0.12);
  border-color: rgba(0, 229, 255, 0.35);
  color: #c2f9ff;
}
.st-hud-banner--warn {
  background: rgba(255, 196, 61, 0.16);
  border-color: rgba(255, 196, 61, 0.45);
  color: #ffe399;
}
.st-hud-banner--error {
  background: rgba(255, 77, 109, 0.18);
  border-color: rgba(255, 77, 109, 0.55);
  color: #ffb8c5;
}
.st-feed-list {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 260px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.st-feed-item {
  padding: 8px 10px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.04);
  border-left: 3px solid rgba(255, 255, 255, 0.25);
  font-size: 12px;
  line-height: 1.35;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.st-feed-item--info { border-left-color: #00e5ff; }
.st-feed-item--ok { border-left-color: #2dd4bf; }
.st-feed-item--warn { border-left-color: #ffc43d; }
.st-feed-item--error {
  border-left-color: #ff4d6d;
  background: rgba(255, 77, 109, 0.1);
}
.st-feed-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #a9a2cc;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
}
.st-feed-msg {
  color: #f4f2ff;
  word-break: break-word;
}
.st-feed-detail {
  color: #b7b0d6;
  font-size: 11px;
  word-break: break-word;
}
.st-empty {
  font-size: 13px;
  color: #8e87b0;
  padding: 8px 2px;
}
.st-hidden {
  display: none !important;
}
`;
  document.head.appendChild(style);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountStudioTab(
  container: HTMLElement,
  ctx: RemoteContext
): StudioTabHandle {
  ensureStudioTabStyles();

  const ac = new AbortController();
  const { signal } = ac;

  const feedStore = new StatusFeedStore();
  const codeSync = new CodeEditorSyncModel(ctx.getState()?.strudelCode ?? "");
  let latestState: StudioStatePayload | null = ctx.getState();
  let pendingPaidGeminiConfirm = false;

  container.innerHTML = "";
  const root = el("div", "st-root");
  container.appendChild(root);

  // =========================================================================
  // 1. Live Code Editor Card
  // =========================================================================
  const codeCard = el("section", "st-card");
  codeCard.dataset["card"] = "code-editor";

  const codeHeader = el("div", "st-card-header");
  const codeTitle = el("h3", "st-card-title", "Live Code Editor");
  const codeStatusBadge = el("span", "st-badge", "Synced");
  codeHeader.append(codeTitle, codeStatusBadge);

  const syncFromStudioBtn = el(
    "button",
    "st-btn st-btn--warn st-btn--compact st-hidden",
    "Sync from Studio"
  );
  syncFromStudioBtn.type = "button";
  syncFromStudioBtn.dataset["action"] = "sync-from-studio";

  const codeTextarea = el("textarea", "st-code-area");
  codeTextarea.spellcheck = false;
  codeTextarea.setAttribute("autocapitalize", "off");
  codeTextarea.setAttribute("autocomplete", "off");
  codeTextarea.setAttribute("autocorrect", "off");
  codeTextarea.placeholder = "setcpm(120/4)\n// Edit Strudel code here...";
  codeTextarea.value = codeSync.getSnapshot().draftCode;

  const codeBtnGrid = el("div", "st-btn-grid");
  const applyCodeBtn = el("button", "st-btn st-btn--primary", "Apply Code");
  applyCodeBtn.type = "button";
  applyCodeBtn.dataset["action"] = "eval-code";

  const reloadSceneBtn = el("button", "st-btn", "Reload Scene");
  reloadSceneBtn.type = "button";
  reloadSceneBtn.dataset["action"] = "reload-live-scene";

  const undoBtn = el("button", "st-btn", "Undo");
  undoBtn.type = "button";
  undoBtn.dataset["action"] = "undo";

  const redoBtn = el("button", "st-btn", "Redo");
  redoBtn.type = "button";
  redoBtn.dataset["action"] = "redo";

  codeBtnGrid.append(applyCodeBtn, reloadSceneBtn, undoBtn, redoBtn);
  codeCard.append(codeHeader, syncFromStudioBtn, codeTextarea, codeBtnGrid);
  root.appendChild(codeCard);

  function renderCodeSyncBadge(): void {
    const snap = codeSync.getSnapshot();
    if (snap.studioChangedWhileDirty) {
      codeStatusBadge.className = "st-badge st-badge--warn";
      codeStatusBadge.textContent = "Studio updated";
      syncFromStudioBtn.classList.remove("st-hidden");
    } else if (snap.dirty) {
      codeStatusBadge.className = "st-badge st-badge--warn";
      codeStatusBadge.textContent = "Unsaved edits";
      syncFromStudioBtn.classList.add("st-hidden");
    } else {
      codeStatusBadge.className = "st-badge st-badge--ok";
      codeStatusBadge.textContent = "Synced";
      syncFromStudioBtn.classList.add("st-hidden");
    }
  }

  codeTextarea.addEventListener(
    "focus",
    () => {
      codeSync.onFocus();
    },
    { signal }
  );

  codeTextarea.addEventListener(
    "blur",
    () => {
      codeSync.onBlur();
    },
    { signal }
  );

  codeTextarea.addEventListener(
    "input",
    () => {
      codeSync.onUserInput(codeTextarea.value);
      renderCodeSyncBadge();
    },
    { signal }
  );

  syncFromStudioBtn.addEventListener(
    "click",
    () => {
      ctx.haptic(10);
      const res = codeSync.syncFromStudio();
      codeTextarea.value = res.nextValue;
      renderCodeSyncBadge();
      ctx.showToast("Synced latest code from studio", "info");
    },
    { signal }
  );

  applyCodeBtn.addEventListener(
    "click",
    () => {
      const code = codeTextarea.value;
      ctx.haptic(18);
      void ctx.transport
        .sendCommand("eval-code", code)
        .then((ack) => {
          if (ack.status === "ok") {
            codeSync.markApplied(code);
            renderCodeSyncBadge();
            ctx.showToast("Code applied to studio", "ok");
          } else if (ack.status === "error") {
            ctx.showToast(ack.message ?? "Code evaluation failed", "error");
          }
        })
        .catch(() => {
          ctx.showToast("Failed to send code to studio", "error");
        });
    },
    { signal }
  );

  undoBtn.addEventListener(
    "click",
    () => {
      ctx.haptic(12);
      void ctx.transport.sendCommand("undo");
    },
    { signal }
  );

  redoBtn.addEventListener(
    "click",
    () => {
      ctx.haptic(12);
      void ctx.transport.sendCommand("redo");
    },
    { signal }
  );

  reloadSceneBtn.addEventListener(
    "click",
    () => {
      ctx.haptic(15);
      void ctx.transport.sendCommand("reload-live-scene");
    },
    { signal }
  );

  // =========================================================================
  // 2. Studio Visuals & TV Card
  // =========================================================================
  const visualsCard = el("section", "st-card");
  visualsCard.dataset["card"] = "visuals-tv";

  const visualsHeader = el("div", "st-card-header");
  const visualsTitle = el("h3", "st-card-title", "Studio Visuals & TV");
  const fpsTierBadge = el("span", "st-badge", "-- FPS · MED");
  visualsHeader.append(visualsTitle, fpsTierBadge);

  const qualityLabel = el("div", "st-section-label", "Studio 3D Quality");
  const qualityRow = el("div", "st-segmented");
  const qualityButtons = new Map<VisualQualityMode, HTMLButtonElement>();
  for (const item of QUALITY_MODES) {
    const btn = el("button", "st-btn st-btn--compact", item.label);
    btn.type = "button";
    btn.dataset["quality"] = item.mode;
    btn.addEventListener(
      "click",
      () => {
        ctx.haptic(10);
        void ctx.transport.sendCommand("set-visual-quality", item.mode);
      },
      { signal }
    );
    qualityButtons.set(item.mode, btn);
    qualityRow.appendChild(btn);
  }

  const worldLabel = el("div", "st-section-label", "Studio 3D World");
  const worldGrid = el("div", "st-world-grid");
  const worldButtons = new Map<SceneArchetype, HTMLButtonElement>();
  for (const archetype of SCENE_ARCHETYPES) {
    const btn = el("button", "st-btn st-btn--compact", WORLD_LABELS[archetype]);
    btn.type = "button";
    btn.dataset["world"] = archetype;
    btn.addEventListener(
      "click",
      () => {
        ctx.haptic(10);
        void ctx.transport.sendCommand("set-world", archetype);
      },
      { signal }
    );
    worldButtons.set(archetype, btn);
    worldGrid.appendChild(btn);
  }

  const phoneVisLabel = el("div", "st-section-label", "Phone Visuals");
  const phoneVisRow = el("div", "st-segmented");
  const phoneVisButtons = new Map<PhoneVisualMode, HTMLButtonElement>();
  for (const mode of ["light", "minimal"] as const) {
    const btn = el(
      "button",
      "st-btn st-btn--compact",
      mode === "light" ? "Light" : "Minimal"
    );
    btn.type = "button";
    btn.dataset["phoneVisual"] = mode;
    btn.addEventListener(
      "click",
      () => {
        ctx.haptic(10);
        ctx.setVisualMode(mode);
        renderPhoneVisualMode();
      },
      { signal }
    );
    phoneVisButtons.set(mode, btn);
    phoneVisRow.appendChild(btn);
  }

  function renderPhoneVisualMode(): void {
    const current = ctx.getVisualMode();
    for (const [mode, btn] of phoneVisButtons) {
      btn.classList.toggle("st-btn--active", mode === current);
    }
  }

  const overlayLabel = el("div", "st-section-label", "TV Overlay Mode");
  const overlayRow = el("div", "st-segmented");
  const overlayButtons = new Map<TvOverlayMode, HTMLButtonElement>();
  for (const item of OVERLAY_MODES) {
    const btn = el("button", "st-btn st-btn--compact", item.label);
    btn.type = "button";
    btn.dataset["overlay"] = item.mode;
    btn.addEventListener(
      "click",
      () => {
        ctx.haptic(10);
        void ctx.transport.sendCommand("set-overlay", item.mode);
      },
      { signal }
    );
    overlayButtons.set(item.mode, btn);
    overlayRow.appendChild(btn);
  }

  const tvBroadcastBtn = el("button", "st-btn", "TV Broadcast: OFF");
  tvBroadcastBtn.type = "button";
  tvBroadcastBtn.dataset["action"] = "toggle-tv-broadcast";
  tvBroadcastBtn.addEventListener(
    "click",
    () => {
      ctx.haptic(15);
      void ctx.transport.sendCommand("toggle-tv-broadcast");
    },
    { signal }
  );

  visualsCard.append(
    visualsHeader,
    qualityLabel,
    qualityRow,
    worldLabel,
    worldGrid,
    phoneVisLabel,
    phoneVisRow,
    overlayLabel,
    overlayRow,
    tvBroadcastBtn
  );
  root.appendChild(visualsCard);

  // =========================================================================
  // 3. Settings & Connection Card
  // =========================================================================
  const settingsCard = el("section", "st-card");
  settingsCard.dataset["card"] = "settings-connection";

  const settingsHeader = el("div", "st-card-header");
  const settingsTitle = el("h3", "st-card-title", "Settings & Connection");
  const connStatusBadge = el("span", "st-badge", "Disconnected");
  settingsHeader.append(settingsTitle, connStatusBadge);

  // Auto-Duck toggle
  const autoDuckRow = el("div", "st-setting-row");
  const autoDuckLabel = el("span", "st-section-label", "Auto-Duck Studio Audio");
  const autoDuckBtn = el("button", "st-btn st-btn--compact", "ON");
  autoDuckBtn.type = "button";
  autoDuckBtn.dataset["setting"] = "autoDuck";
  autoDuckRow.append(autoDuckLabel, autoDuckBtn);

  autoDuckBtn.addEventListener(
    "click",
    () => {
      const current = latestState?.settings?.autoDuck ?? true;
      const next = !current;
      ctx.haptic(10);
      autoDuckBtn.textContent = next ? "ON" : "OFF";
      autoDuckBtn.classList.toggle("st-btn--active", next);
      void ctx.transport.sendCommand("update-settings", { autoDuck: next });
    },
    { signal }
  );

  // Mic Sensitivity slider
  const sensHeader = el("div", "st-setting-row");
  const sensLabel = el("span", "st-section-label", "Mic Sensitivity");
  const sensValueLabel = el("span", "st-badge", "50%");
  sensHeader.append(sensLabel, sensValueLabel);

  const sensSlider = el("input", "st-slider");
  sensSlider.type = "range";
  sensSlider.min = "0";
  sensSlider.max = "1";
  sensSlider.step = "0.05";
  sensSlider.value = "0.5";
  sensSlider.dataset["setting"] = "sensitivity";

  sensSlider.addEventListener(
    "input",
    () => {
      const pct = Math.round(Number(sensSlider.value) * 100);
      sensValueLabel.textContent = `${pct}%`;
    },
    { signal }
  );

  sensSlider.addEventListener(
    "change",
    () => {
      const val = Number(sensSlider.value);
      ctx.haptic(8);
      void ctx.transport.sendCommand("update-settings", { sensitivity: val });
    },
    { signal }
  );

  // AI Provider selector with explicit paid Gemini API warning gate
  const providerLabel = el("div", "st-section-label", "AI Provider");
  const providerRow = el("div", "st-btn-row");

  const claudeProviderBtn = el(
    "button",
    "st-btn st-btn--compact",
    "Claude ($0 API)"
  );
  claudeProviderBtn.type = "button";
  claudeProviderBtn.dataset["provider"] = "claude";

  const agyProviderBtn = el(
    "button",
    "st-btn st-btn--compact",
    "Antigravity ($0 API)"
  );
  agyProviderBtn.type = "button";
  agyProviderBtn.dataset["provider"] = "antigravity";

  const geminiProviderBtn = el(
    "button",
    "st-btn st-btn--compact",
    "Paid Gemini API"
  );
  geminiProviderBtn.type = "button";
  geminiProviderBtn.dataset["provider"] = "gemini";

  providerRow.append(claudeProviderBtn, agyProviderBtn, geminiProviderBtn);

  const geminiWarningBox = el("div", "st-warning-box st-hidden");
  geminiWarningBox.dataset["role"] = "paid-gemini-warning";
  const geminiWarningText = el(
    "div",
    undefined,
    "Warning: Paid Gemini API bills per request against your Google API key. Only enable this if you explicitly want to opt in instead of using your $0 Claude / Antigravity subscription."
  );
  const geminiWarningActions = el("div", "st-btn-row");
  const confirmGeminiBtn = el(
    "button",
    "st-btn st-btn--danger st-btn--compact",
    "Confirm Paid Gemini API"
  );
  confirmGeminiBtn.type = "button";
  const cancelGeminiBtn = el(
    "button",
    "st-btn st-btn--compact",
    "Cancel"
  );
  cancelGeminiBtn.type = "button";
  geminiWarningActions.append(confirmGeminiBtn, cancelGeminiBtn);
  geminiWarningBox.append(geminiWarningText, geminiWarningActions);

  function renderPaidGeminiWarning(): void {
    geminiWarningBox.classList.toggle("st-hidden", !pendingPaidGeminiConfirm);
  }

  claudeProviderBtn.addEventListener(
    "click",
    () => {
      pendingPaidGeminiConfirm = false;
      renderPaidGeminiWarning();
      ctx.haptic(10);
      if (latestState?.settings?.provider === "gemini") {
        void ctx.transport.sendCommand("update-settings", {
          provider: "subscription",
        });
      }
      if (latestState?.backend !== "claude") {
        void ctx.transport.sendCommand("toggle-backend", "claude");
      }
    },
    { signal }
  );

  agyProviderBtn.addEventListener(
    "click",
    () => {
      pendingPaidGeminiConfirm = false;
      renderPaidGeminiWarning();
      ctx.haptic(10);
      if (latestState?.settings?.provider === "gemini") {
        void ctx.transport.sendCommand("update-settings", {
          provider: "subscription",
        });
      }
      if (latestState?.backend !== "antigravity") {
        void ctx.transport.sendCommand("toggle-backend", "antigravity");
      }
    },
    { signal }
  );

  geminiProviderBtn.addEventListener(
    "click",
    () => {
      ctx.haptic(15);
      if (latestState?.settings?.provider === "gemini") {
        return;
      }
      pendingPaidGeminiConfirm = true;
      renderPaidGeminiWarning();
    },
    { signal }
  );

  confirmGeminiBtn.addEventListener(
    "click",
    () => {
      pendingPaidGeminiConfirm = false;
      renderPaidGeminiWarning();
      ctx.haptic(20);
      void ctx.transport.sendCommand("update-settings", { provider: "gemini" });
      ctx.showToast("Switched to Paid Gemini API", "warn");
    },
    { signal }
  );

  cancelGeminiBtn.addEventListener(
    "click",
    () => {
      pendingPaidGeminiConfirm = false;
      renderPaidGeminiWarning();
    },
    { signal }
  );

  // Connection Diagnostics
  const diagLabel = el("div", "st-section-label", "Connection Diagnostics");
  const diagGrid = el("div", "st-diag-grid");

  function makeDiagCell(label: string): { root: HTMLDivElement; value: HTMLSpanElement } {
    const cell = el("div", "st-diag-item");
    const k = el("span", "st-diag-key", label);
    const v = el("span", "st-diag-val", "--");
    cell.append(k, v);
    return { root: cell, value: v };
  }

  const diagStatus = makeDiagCell("Status");
  const diagOnline = makeDiagCell("Studio Online");
  const diagRtt = makeDiagCell("RTT");
  const diagPending = makeDiagCell("Pending Cmds");
  const diagClientId = makeDiagCell("Client ID");
  const diagError = makeDiagCell("Last Error");
  diagGrid.append(
    diagStatus.root,
    diagOnline.root,
    diagRtt.root,
    diagPending.root,
    diagClientId.root,
    diagError.root
  );

  const forceReconnectBtn = el(
    "button",
    "st-btn st-btn--accent",
    "Force Reconnect"
  );
  forceReconnectBtn.type = "button";
  forceReconnectBtn.dataset["action"] = "force-reconnect";
  forceReconnectBtn.addEventListener(
    "click",
    () => {
      ctx.haptic(20);
      ctx.transport.reconnectNow();
      ctx.showToast("Reconnecting to studio...", "info");
    },
    { signal }
  );

  settingsCard.append(
    settingsHeader,
    autoDuckRow,
    sensHeader,
    sensSlider,
    providerLabel,
    providerRow,
    geminiWarningBox,
    diagLabel,
    diagGrid,
    forceReconnectBtn
  );
  root.appendChild(settingsCard);

  // =========================================================================
  // 4. Mirrored HUD & Activity Feed Card
  // =========================================================================
  const feedCard = el("section", "st-card");
  feedCard.dataset["card"] = "hud-feed";

  const feedHeader = el("div", "st-card-header");
  const feedTitleGroup = el("div", "st-btn-row");
  const feedTitle = el("h3", "st-card-title", "Mirrored HUD & Activity Feed");
  const unreadErrorBadge = el("span", "st-badge st-badge--error st-hidden", "0 errors");
  feedTitleGroup.append(feedTitle, unreadErrorBadge);

  const clearFeedBtn = el("button", "st-btn st-btn--compact", "Clear");
  clearFeedBtn.type = "button";
  clearFeedBtn.dataset["action"] = "clear-feed";
  feedHeader.append(feedTitleGroup, clearFeedBtn);

  const hudBanner = el(
    "div",
    "st-hud-banner st-hud-banner--info",
    "Waiting for studio HUD status..."
  );
  hudBanner.dataset["role"] = "hud-banner";

  const feedList = el("ul", "st-feed-list");
  const feedEmpty = el("div", "st-empty", "No activity yet.");

  feedCard.append(feedHeader, hudBanner, feedEmpty, feedList);
  root.appendChild(feedCard);

  clearFeedBtn.addEventListener(
    "click",
    () => {
      ctx.haptic(10);
      feedStore.clear();
      renderFeed();
    },
    { signal }
  );

  feedList.addEventListener(
    "click",
    () => {
      if (feedStore.hasUnreadErrors()) {
        feedStore.markErrorsRead();
        renderUnreadErrors();
      }
    },
    { signal }
  );

  function renderUnreadErrors(): void {
    const count = feedStore.getUnreadErrorCount();
    if (count > 0) {
      unreadErrorBadge.textContent = count === 1 ? "1 error" : `${count} errors`;
      unreadErrorBadge.classList.remove("st-hidden");
    } else {
      unreadErrorBadge.classList.add("st-hidden");
    }
  }

  function renderHudBanner(): void {
    const latest = feedStore.getLatestHudStatus();
    if (!latest) {
      hudBanner.className = "st-hud-banner st-hud-banner--info";
      hudBanner.textContent = "Waiting for studio HUD status...";
      return;
    }
    hudBanner.className = `st-hud-banner st-hud-banner--${latest.level}`;
    hudBanner.textContent = latest.message;
  }

  function renderFeedItem(entry: FeedEntry): HTMLLIElement {
    const li = el("li", `st-feed-item st-feed-item--${entry.severity}`);
    const meta = el(
      "div",
      "st-feed-meta",
      `${entry.formattedTime} · ${entry.sourceLabel}`
    );
    const msg = el("div", "st-feed-msg", entry.message);
    li.append(meta, msg);
    if (entry.detail) {
      const detail = el("div", "st-feed-detail", entry.detail);
      li.appendChild(detail);
    }
    return li;
  }

  function renderFeed(): void {
    renderHudBanner();
    renderUnreadErrors();

    const entries = feedStore.getEntriesNewestFirst();
    feedEmpty.classList.toggle("st-hidden", entries.length > 0);
    feedList.innerHTML = "";
    const frag = document.createDocumentFragment();
    for (const entry of entries) {
      frag.appendChild(renderFeedItem(entry));
    }
    feedList.appendChild(frag);
  }

  // =========================================================================
  // State / Connection Sync Handlers
  // =========================================================================
  function update(state: StudioStatePayload): void {
    latestState = state;

    // 1. Code editor sync
    if (typeof state.strudelCode === "string") {
      const res = codeSync.onStudioCode(state.strudelCode);
      if (res.shouldUpdateTextarea && codeTextarea.value !== res.nextValue) {
        codeTextarea.value = res.nextValue;
      }
      renderCodeSyncBadge();
    }
    undoBtn.disabled = state.canUndo === false;
    redoBtn.disabled = state.canRedo === false;

    // 2. Visual quality + FPS/tier badge
    const qualityMode: VisualQualityMode = state.visualQualityMode ?? "auto";
    for (const [mode, btn] of qualityButtons) {
      btn.classList.toggle("st-btn--active", mode === qualityMode);
    }
    const fpsText =
      typeof state.fps === "number" && Number.isFinite(state.fps)
        ? `${Math.round(state.fps)} FPS`
        : "-- FPS";
    const tierText = (state.activeVisualTier ?? "medium").toUpperCase();
    fpsTierBadge.textContent = `${fpsText} · ${tierText}`;

    // 3. World picker
    for (const [archetype, btn] of worldButtons) {
      btn.classList.toggle("st-btn--active", state.world === archetype);
    }

    // 4. Phone visuals
    renderPhoneVisualMode();

    // 5. TV overlay & broadcast
    for (const [mode, btn] of overlayButtons) {
      btn.classList.toggle("st-btn--active", state.overlayMode === mode);
    }
    const isStreaming = Boolean(state.tvStreaming);
    const isConnected = Boolean(state.tvConnected);
    if (isStreaming) {
      tvBroadcastBtn.textContent = isConnected
        ? "TV Broadcast: LIVE (TV Connected)"
        : "TV Broadcast: LIVE";
      tvBroadcastBtn.classList.add("st-btn--active");
    } else {
      tvBroadcastBtn.textContent = isConnected
        ? "TV Broadcast: OFF (TV Ready)"
        : "TV Broadcast: OFF";
      tvBroadcastBtn.classList.remove("st-btn--active");
    }

    // 6. Settings
    const autoDuck = state.settings?.autoDuck ?? true;
    autoDuckBtn.textContent = autoDuck ? "ON" : "OFF";
    autoDuckBtn.classList.toggle("st-btn--active", autoDuck);

    const sensitivity = state.settings?.sensitivity ?? 0.5;
    if (document.activeElement !== sensSlider) {
      sensSlider.value = String(sensitivity);
      sensValueLabel.textContent = `${Math.round(sensitivity * 100)}%`;
    }

    const provider = state.settings?.provider ?? "subscription";
    const backend = state.backend ?? "claude";
    claudeProviderBtn.classList.toggle(
      "st-btn--active",
      provider === "subscription" && backend === "claude"
    );
    agyProviderBtn.classList.toggle(
      "st-btn--active",
      provider === "subscription" && backend === "antigravity"
    );
    agyProviderBtn.disabled = state.agyAvailable === false;
    geminiProviderBtn.classList.toggle("st-btn--active", provider === "gemini");

    // 7. Feed sync from studio state
    feedStore.syncFromStudioState(state);
    renderFeed();
  }

  function pushHudStatus(ev: HudMirrorEvent): void {
    feedStore.pushHudStatus(ev);
    renderFeed();
  }

  function pushAck(ack: CommandAck): void {
    feedStore.pushAck(ack);
    renderFeed();
  }

  function updateConnection(snap: TransportSnapshot): void {
    diagStatus.value.textContent = snap.status;
    diagOnline.value.textContent = snap.studioOnline ? "Yes" : "No";
    diagRtt.value.textContent =
      snap.rttMs !== null ? `${Math.round(snap.rttMs)} ms` : "--";
    diagPending.value.textContent = String(snap.pendingCount);
    diagClientId.value.textContent = snap.clientId || "--";
    diagError.value.textContent = snap.lastError ?? "None";

    if (snap.status === "connected" && snap.studioOnline) {
      connStatusBadge.className = "st-badge st-badge--ok";
      connStatusBadge.textContent = "Connected";
    } else if (snap.status === "reconnecting") {
      connStatusBadge.className = "st-badge st-badge--warn";
      connStatusBadge.textContent = "Reconnecting";
    } else if (snap.status === "studio-offline") {
      connStatusBadge.className = "st-badge st-badge--warn";
      connStatusBadge.textContent = "Studio Offline";
    } else {
      connStatusBadge.className = "st-badge st-badge--error";
      connStatusBadge.textContent = "Disconnected";
    }
  }

  function destroy(): void {
    ac.abort();
    container.innerHTML = "";
  }

  // Initial paint
  renderCodeSyncBadge();
  renderPhoneVisualMode();
  renderFeed();
  updateConnection(ctx.transport.getSnapshot());
  if (latestState) {
    update(latestState);
  }

  return {
    update,
    pushHudStatus,
    pushAck,
    updateConnection,
    destroy,
  };
}
