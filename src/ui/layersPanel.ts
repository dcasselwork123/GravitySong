export interface LayerStripItem {
  id: string;
  name: string;
  volume: number; // 0..1.5
  muted: boolean;
  solo: boolean;
}

export interface LayersPanelCallbacks {
  onSetVolume: (id: string, volume: number) => void;
  onToggleMute: (id: string) => void;
  onToggleSolo: (id: string) => void;
  onRename: (id: string, newName: string) => void;
  onDelete: (id: string) => void;
}

export interface LayersPanelController {
  element: HTMLElement;
  update(layers: readonly LayerStripItem[]): void;
  setMinimized(minimized: boolean): void;
  isMinimized(): boolean;
  resetForFreshSong(): void;
  destroy(): void;
}

export interface LayerStripViewModel {
  id: string;
  name: string;
  volume: number;
  sliderValue: number;
  percentLabel: string;
  muted: boolean;
  solo: boolean;
  isMuted: boolean;
  isSolo: boolean;
  isDimmed: boolean;
  deleteAriaLabel: string;
}

export const EMPTY_LAYERS_HINT =
  "No layers yet — speak, type, or pick an instrument to spawn strips";

const STYLE_ELEMENT_ID = "disco-layers-panel-styles";

const LAYERS_PANEL_CSS = `
.layers-panel {
  background: var(--bg-glass-strong, rgba(10, 8, 22, 0.78));
  backdrop-filter: blur(12px);
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.17));
  border-radius: 10px;
  color: var(--text-main, #f8f5ff);
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, monospace);
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  min-width: 260px;
  max-width: 440px;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.42);
}

.layers-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
}

.layers-panel.is-minimized .layers-panel-header {
  border-bottom-color: transparent;
}

.layers-panel-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-main, #f8f5ff);
}

.layers-panel-count {
  color: var(--tok-num, #00d4ff);
  font-weight: 700;
  letter-spacing: 0.04em;
}

.layers-toggle-btn {
  appearance: none;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.17));
  background: rgba(255, 255, 255, 0.06);
  color: var(--text-main, #f8f5ff);
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, monospace);
  font-size: 12px;
  line-height: 1;
  width: 22px;
  height: 20px;
  border-radius: 6px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background 0.14s ease, border-color 0.14s ease;
}

.layers-toggle-btn:hover {
  background: rgba(255, 255, 255, 0.15);
  border-color: rgba(0, 212, 255, 0.5);
}

.layers-panel-body {
  padding: 7px 8px;
  max-height: 28vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.layers-panel.is-minimized .layers-panel-body {
  display: none;
}

.layers-empty-hint {
  font-size: 11px;
  line-height: 1.4;
  color: var(--text-dim, rgba(248, 245, 255, 0.62));
  padding: 6px 4px;
}

.layers-strip-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.layer-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 7px;
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.045);
  border: 1px solid rgba(255, 255, 255, 0.11);
  transition: opacity 0.14s ease, border-color 0.14s ease, background 0.14s ease;
}

.layer-strip:hover {
  background: rgba(255, 255, 255, 0.075);
  border-color: rgba(255, 255, 255, 0.22);
}

.layer-strip.is-muted {
  opacity: 0.58;
  border-color: rgba(255, 30, 86, 0.35);
}

.layer-strip.is-dimmed {
  opacity: 0.44;
}

.layer-strip.is-solo {
  border-color: rgba(251, 191, 36, 0.65);
  background: rgba(251, 191, 36, 0.08);
  box-shadow: 0 0 10px rgba(251, 191, 36, 0.16);
}

.layer-name-slot {
  flex: 1;
  min-width: 72px;
  display: flex;
  align-items: center;
}

.layer-name-btn {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-main, #f8f5ff);
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, monospace);
  font-size: 11.5px;
  font-weight: 600;
  text-align: left;
  padding: 2px 5px;
  border-radius: 5px;
  cursor: text;
  width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.layer-name-btn:hover {
  background: rgba(255, 255, 255, 0.08);
  border-color: rgba(255, 255, 255, 0.16);
}

.layer-name-input {
  width: 100%;
  min-width: 64px;
  background: rgba(6, 4, 16, 0.92);
  border: 1px solid var(--tok-num, #00d4ff);
  border-radius: 5px;
  padding: 2px 5px;
  color: var(--text-main, #f8f5ff);
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, monospace);
  font-size: 11.5px;
  outline: none;
}

.layer-vol-slider {
  width: 82px;
  height: 16px;
  cursor: pointer;
  accent-color: var(--tok-num, #00d4ff);
  flex-shrink: 0;
}

.layer-vol-pct {
  width: 36px;
  text-align: right;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-dim, rgba(248, 245, 255, 0.62));
  flex-shrink: 0;
}

.layer-btn-mute,
.layer-btn-solo,
.layer-btn-delete {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: rgba(255, 255, 255, 0.06);
  color: var(--text-dim, rgba(248, 245, 255, 0.68));
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, monospace);
  font-size: 10.5px;
  font-weight: 700;
  width: 22px;
  height: 22px;
  border-radius: 5px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.layer-btn-mute:hover,
.layer-btn-solo:hover {
  background: rgba(255, 255, 255, 0.14);
  color: var(--text-main, #f8f5ff);
}

.layer-btn-mute.active {
  background: rgba(255, 30, 86, 0.28);
  border-color: var(--tok-accent, #ff1e56);
  color: #ffe4e6;
  box-shadow: 0 0 8px rgba(255, 30, 86, 0.35);
}

.layer-btn-solo.active {
  background: rgba(251, 191, 36, 0.28);
  border-color: var(--tok-action, #fbbf24);
  color: #fef3c7;
  box-shadow: 0 0 8px rgba(251, 191, 36, 0.35);
}

.layer-btn-delete:hover {
  background: rgba(255, 30, 86, 0.24);
  border-color: rgba(255, 30, 86, 0.72);
  color: #ffe4e6;
}
`;

export function clampLayerVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 1;
  return Math.min(1.5, Math.max(0, volume));
}

export function volumeToSliderPercent(volume: number): number {
  return Math.round(clampLayerVolume(volume) * 100);
}

export function sliderPercentToVolume(percent: number): number {
  if (!Number.isFinite(percent)) return 1;
  const clamped = Math.min(150, Math.max(0, Math.round(percent)));
  return Math.round(clamped) / 100;
}

export function formatVolumePercent(volume: number): string {
  return `${volumeToSliderPercent(volume)}%`;
}

export function resolveRenameCommit(
  originalName: string,
  draftName: string
): string | null {
  const trimmed = draftName.trim();
  if (!trimmed || trimmed === originalName.trim()) {
    return null;
  }
  return trimmed;
}

export function computeLayerStripViewModels(
  layers: readonly LayerStripItem[]
): LayerStripViewModel[] {
  const anySolo = layers.some((layer) => layer.solo);
  return layers.map((layer) => {
    const volume = clampLayerVolume(layer.volume);
    const sliderValue = volumeToSliderPercent(volume);
    return {
      id: layer.id,
      name: layer.name,
      volume,
      sliderValue,
      percentLabel: `${sliderValue}%`,
      muted: Boolean(layer.muted),
      solo: Boolean(layer.solo),
      isMuted: Boolean(layer.muted),
      isSolo: Boolean(layer.solo),
      isDimmed: anySolo && !layer.solo,
      deleteAriaLabel: `Delete ${layer.name}`,
    };
  });
}

export class LayersPanelState {
  private minimized = false;
  private userMinimized = false;
  private layerCount = 0;

  isMinimized(): boolean {
    return this.minimized;
  }

  isUserMinimized(): boolean {
    return this.userMinimized;
  }

  getLayerCount(): number {
    return this.layerCount;
  }

  toggleByUser(): boolean {
    this.minimized = !this.minimized;
    this.userMinimized = this.minimized;
    return this.minimized;
  }

  setMinimized(minimized: boolean, byUser = true): void {
    this.minimized = Boolean(minimized);
    if (byUser) {
      this.userMinimized = this.minimized;
    }
  }

  resetForFreshSong(): void {
    this.minimized = false;
    this.userMinimized = false;
    this.layerCount = 0;
  }

  onLayersUpdated(nextCount: number): {
    autoExpanded: boolean;
    minimized: boolean;
  } {
    const prevCount = this.layerCount;
    const normalizedCount = Math.max(0, Math.floor(nextCount));
    this.layerCount = normalizedCount;

    let autoExpanded = false;
    if (prevCount === 0 && normalizedCount > 0 && !this.userMinimized) {
      autoExpanded = this.minimized;
      this.minimized = false;
    }

    return {
      autoExpanded,
      minimized: this.minimized,
    };
  }
}

function ensurePanelStyles(doc: Document): void {
  if (!doc.head) return;
  if (typeof doc.getElementById === "function" && doc.getElementById(STYLE_ELEMENT_ID)) {
    return;
  }
  const style = doc.createElement("style");
  style.id = STYLE_ELEMENT_ID;
  style.textContent = LAYERS_PANEL_CSS;
  doc.head.appendChild(style);
}

interface StripDomEntry {
  id: string;
  currentName: string;
  root: HTMLElement;
  nameSlot: HTMLElement;
  nameBtn: HTMLButtonElement;
  nameInput: HTMLInputElement | null;
  slider: HTMLInputElement;
  pctEl: HTMLElement;
  muteBtn: HTMLButtonElement;
  soloBtn: HTMLButtonElement;
  deleteBtn: HTMLButtonElement;
  isDraggingSlider: boolean;
  isEditingName: boolean;
  cleanupListeners: Array<() => void>;
}

export function createLayersPanel(
  callbacks: LayersPanelCallbacks,
  doc?: Document
): LayersPanelController {
  const d = doc ?? document;
  ensurePanelStyles(d);

  const state = new LayersPanelState();
  const strips = new Map<string, StripDomEntry>();
  const rootListeners: Array<() => void> = [];

  const root = d.createElement("section");
  root.className = "layers-panel hud-interactive";
  root.setAttribute("aria-label", "Song layers");

  const header = d.createElement("div");
  header.className = "layers-panel-header";

  const titleWrap = d.createElement("div");
  titleWrap.className = "layers-panel-title-wrap";

  const titleEl = d.createElement("span");
  titleEl.className = "layers-panel-title";
  titleEl.textContent = "LAYERS";

  const countEl = d.createElement("span");
  countEl.className = "layers-panel-count";
  countEl.setAttribute("data-layers-count", "");
  countEl.textContent = "(0)";

  titleWrap.appendChild(titleEl);
  titleWrap.appendChild(countEl);

  const toggleBtn = d.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "layers-toggle-btn";
  toggleBtn.setAttribute("data-layers-toggle", "");

  header.appendChild(titleWrap);
  header.appendChild(toggleBtn);

  const body = d.createElement("div");
  body.className = "layers-panel-body";

  const emptyHintEl = d.createElement("div");
  emptyHintEl.className = "layers-empty-hint";
  emptyHintEl.textContent = EMPTY_LAYERS_HINT;

  const listEl = d.createElement("div");
  listEl.className = "layers-strip-list";

  body.appendChild(emptyHintEl);
  body.appendChild(listEl);

  root.appendChild(header);
  root.appendChild(body);

  function syncMinimizedDom(): void {
    const minimized = state.isMinimized();
    root.classList.toggle("is-minimized", minimized);
    body.hidden = minimized;
    toggleBtn.setAttribute("aria-expanded", minimized ? "false" : "true");
    toggleBtn.textContent = minimized ? "+" : "−";
    toggleBtn.title = minimized ? "Expand layers" : "Minimize layers";
  }

  function syncEmptyState(count: number): void {
    countEl.textContent = `(${count})`;
    emptyHintEl.hidden = count > 0;
    listEl.hidden = count === 0;
  }

  const onToggleClick = () => {
    state.toggleByUser();
    syncMinimizedDom();
  };
  toggleBtn.addEventListener("click", onToggleClick);
  rootListeners.push(() => toggleBtn.removeEventListener("click", onToggleClick));

  function finishNameEdit(entry: StripDomEntry, commit: boolean): void {
    if (!entry.isEditingName || !entry.nameInput) return;
    const input = entry.nameInput;
    const draft = input.value;
    entry.isEditingName = false;
    entry.nameInput = null;

    if (input.parentNode === entry.nameSlot) {
      entry.nameSlot.removeChild(input);
    }
    entry.nameBtn.hidden = false;

    if (commit) {
      const nextName = resolveRenameCommit(entry.currentName, draft);
      if (nextName !== null) {
        entry.currentName = nextName;
        entry.nameBtn.textContent = nextName;
        callbacks.onRename(entry.id, nextName);
      }
    }
  }

  function beginNameEdit(entry: StripDomEntry): void {
    if (entry.isEditingName) return;
    entry.isEditingName = true;

    const input = d.createElement("input");
    input.type = "text";
    input.className = "layer-name-input";
    input.value = entry.currentName;
    input.setAttribute("aria-label", `Rename ${entry.currentName}`);

    let settled = false;

    const onKeyDown = (event: KeyboardEvent) => {
      event.stopPropagation();
      if (event.key === "Enter") {
        event.preventDefault();
        if (settled) return;
        settled = true;
        finishNameEdit(entry, true);
        entry.nameBtn.focus?.();
      } else if (event.key === "Escape") {
        event.preventDefault();
        if (settled) return;
        settled = true;
        finishNameEdit(entry, false);
        entry.nameBtn.focus?.();
      }
    };

    const onBlur = () => {
      if (settled) return;
      settled = true;
      finishNameEdit(entry, true);
    };

    input.addEventListener("keydown", onKeyDown);
    input.addEventListener("blur", onBlur);

    entry.nameInput = input;
    entry.nameBtn.hidden = true;
    entry.nameSlot.appendChild(input);
    input.focus?.();
    input.select?.();
  }

  function createStripEntry(vm: LayerStripViewModel): StripDomEntry {
    const stripEl = d.createElement("div");
    stripEl.className = "layer-strip";
    stripEl.setAttribute("data-layer-id", vm.id);

    const nameSlot = d.createElement("div");
    nameSlot.className = "layer-name-slot";

    const nameBtn = d.createElement("button");
    nameBtn.type = "button";
    nameBtn.className = "layer-name-btn";
    nameBtn.title = "Click to rename";
    nameSlot.appendChild(nameBtn);

    const slider = d.createElement("input");
    slider.type = "range";
    slider.className = "layer-vol-slider";
    slider.min = "0";
    slider.max = "150";
    slider.step = "1";

    const pctEl = d.createElement("span");
    pctEl.className = "layer-vol-pct";

    const muteBtn = d.createElement("button");
    muteBtn.type = "button";
    muteBtn.className = "layer-btn-mute";
    muteBtn.textContent = "M";

    const soloBtn = d.createElement("button");
    soloBtn.type = "button";
    soloBtn.className = "layer-btn-solo";
    soloBtn.textContent = "S";

    const deleteBtn = d.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "layer-btn-delete";
    deleteBtn.textContent = "×";
    deleteBtn.title = "Delete layer";

    stripEl.appendChild(nameSlot);
    stripEl.appendChild(slider);
    stripEl.appendChild(pctEl);
    stripEl.appendChild(muteBtn);
    stripEl.appendChild(soloBtn);
    stripEl.appendChild(deleteBtn);

    const cleanupListeners: Array<() => void> = [];
    const entry: StripDomEntry = {
      id: vm.id,
      currentName: vm.name,
      root: stripEl,
      nameSlot,
      nameBtn,
      nameInput: null,
      slider,
      pctEl,
      muteBtn,
      soloBtn,
      deleteBtn,
      isDraggingSlider: false,
      isEditingName: false,
      cleanupListeners,
    };

    const bind = <K extends keyof HTMLElementEventMap>(
      target: HTMLElement,
      type: K,
      handler: (event: HTMLElementEventMap[K]) => void
    ) => {
      target.addEventListener(type, handler);
      cleanupListeners.push(() => target.removeEventListener(type, handler));
    };

    bind(nameBtn, "click", () => {
      beginNameEdit(entry);
    });

    bind(slider, "pointerdown", () => {
      entry.isDraggingSlider = true;
    });
    bind(slider, "mousedown", () => {
      entry.isDraggingSlider = true;
    });
    bind(slider, "touchstart", () => {
      entry.isDraggingSlider = true;
    });
    bind(slider, "pointerup", () => {
      entry.isDraggingSlider = false;
    });
    bind(slider, "mouseup", () => {
      entry.isDraggingSlider = false;
    });
    bind(slider, "touchend", () => {
      entry.isDraggingSlider = false;
    });
    bind(slider, "change", () => {
      entry.isDraggingSlider = false;
    });
    bind(slider, "blur", () => {
      entry.isDraggingSlider = false;
    });
    bind(slider, "input", () => {
      const pct = Number(slider.value);
      const nextVol = sliderPercentToVolume(pct);
      pctEl.textContent = `${volumeToSliderPercent(nextVol)}%`;
      callbacks.onSetVolume(entry.id, nextVol);
    });

    bind(muteBtn, "click", () => {
      callbacks.onToggleMute(entry.id);
    });

    bind(soloBtn, "click", () => {
      callbacks.onToggleSolo(entry.id);
    });

    bind(deleteBtn, "click", () => {
      callbacks.onDelete(entry.id);
    });

    return entry;
  }

  function patchStripEntry(entry: StripDomEntry, vm: LayerStripViewModel): void {
    entry.currentName = vm.name;
    entry.root.classList.toggle("is-muted", vm.isMuted);
    entry.root.classList.toggle("is-solo", vm.isSolo);
    entry.root.classList.toggle("is-dimmed", vm.isDimmed);

    if (!entry.isEditingName) {
      if (entry.nameBtn.textContent !== vm.name) {
        entry.nameBtn.textContent = vm.name;
      }
    }

    const sliderFocused = d.activeElement === entry.slider;
    if (!entry.isDraggingSlider && !sliderFocused) {
      const nextSliderStr = String(vm.sliderValue);
      if (entry.slider.value !== nextSliderStr) {
        entry.slider.value = nextSliderStr;
      }
      if (entry.pctEl.textContent !== vm.percentLabel) {
        entry.pctEl.textContent = vm.percentLabel;
      }
    }
    entry.slider.setAttribute("aria-label", `Volume for ${vm.name}`);

    entry.muteBtn.classList.toggle("active", vm.muted);
    entry.muteBtn.setAttribute("aria-pressed", vm.muted ? "true" : "false");
    entry.muteBtn.setAttribute("aria-label", `Mute ${vm.name}`);
    entry.muteBtn.title = vm.muted ? `Unmute ${vm.name}` : `Mute ${vm.name}`;

    entry.soloBtn.classList.toggle("active", vm.solo);
    entry.soloBtn.setAttribute("aria-pressed", vm.solo ? "true" : "false");
    entry.soloBtn.setAttribute("aria-label", `Solo ${vm.name}`);
    entry.soloBtn.title = vm.solo ? `Unsolo ${vm.name}` : `Solo ${vm.name}`;

    entry.deleteBtn.setAttribute("aria-label", vm.deleteAriaLabel);
  }

  function removeStripEntry(entry: StripDomEntry): void {
    for (const cleanup of entry.cleanupListeners) {
      cleanup();
    }
    entry.cleanupListeners.length = 0;
    if (entry.root.parentNode === listEl) {
      listEl.removeChild(entry.root);
    }
    strips.delete(entry.id);
  }

  syncMinimizedDom();
  syncEmptyState(0);

  return {
    element: root,

    update(layers) {
      const vms = computeLayerStripViewModels(layers);
      state.onLayersUpdated(vms.length);
      syncMinimizedDom();
      syncEmptyState(vms.length);

      const activeIds = new Set(vms.map((vm) => vm.id));
      for (const [id, entry] of Array.from(strips.entries())) {
        if (!activeIds.has(id)) {
          removeStripEntry(entry);
        }
      }

      for (let i = 0; i < vms.length; i += 1) {
        const vm = vms[i]!;
        let entry = strips.get(vm.id);
        if (!entry) {
          entry = createStripEntry(vm);
          strips.set(vm.id, entry);
        }
        patchStripEntry(entry, vm);

        const currentChild = listEl.children[i] as HTMLElement | undefined;
        if (currentChild !== entry.root) {
          listEl.insertBefore(entry.root, currentChild ?? null);
        }
      }
    },

    setMinimized(minimized) {
      state.setMinimized(minimized, true);
      syncMinimizedDom();
    },

    isMinimized() {
      return state.isMinimized();
    },

    resetForFreshSong() {
      state.resetForFreshSong();
      syncMinimizedDom();
    },

    destroy() {
      for (const entry of Array.from(strips.values())) {
        removeStripEntry(entry);
      }
      for (const cleanup of rootListeners) {
        cleanup();
      }
      rootListeners.length = 0;
      root.remove?.();
    },
  };
}
