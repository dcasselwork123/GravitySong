import type { RemoteContext } from "../protocol";

export interface RemoteLayerItem {
  id: string;
  name: string;
  volume: number; // 0..1.5
  muted: boolean;
  solo: boolean;
}

export interface MountedLayersSection {
  element: HTMLElement;
  update(layers: readonly RemoteLayerItem[]): void;
  setMinimized(minimized: boolean): void;
  resetForFreshSong(): void;
  destroy(): void;
}

export interface LayerVisualState {
  isMuted: boolean;
  isSolo: boolean;
  isDimmed: boolean;
}

export interface ThrottledVolumeSender {
  push(volume: number): void;
  flush(volume: number): void;
  cancel(): void;
}

export const LAYER_VOLUME_MIN = 0;
export const LAYER_VOLUME_MAX = 1.5;
export const LAYER_SLIDER_MIN = 0;
export const LAYER_SLIDER_MAX = 150;
export const VOLUME_THROTTLE_MS = 80;
export const MAX_LAYER_NAME_LENGTH = 40;

const EMPTY_LAYERS_HINT =
  "No layers yet — add a sound, record a take, or prompt the AI";

const STYLE_ELEMENT_ID = "disco-remote-layers-styles";

const LAYERS_SECTION_CSS = `
.layers-card {
  gap: 10px;
}
.layers-card.is-minimized {
  gap: 0;
}
.remote-layers-toggle {
  min-width: 44px;
  min-height: 44px;
  padding: 6px 12px;
  font-size: 13px;
}
.remote-layers-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.remote-layers-body.is-hidden {
  display: none;
}
.remote-layers-empty {
  font-size: 14px;
  color: var(--text-muted, rgba(248, 245, 255, 0.52));
  text-align: center;
  padding: 10px 6px;
}
.remote-layers-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.remote-layer-strip {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: var(--radius-md, 14px);
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.14));
  background: rgba(255, 255, 255, 0.04);
  transition: opacity 0.15s ease, border-color 0.15s ease, background 0.15s ease;
}
.remote-layer-strip.is-solo {
  border-color: var(--amber, #fbbf24);
  background: rgba(251, 191, 36, 0.1);
}
.remote-layer-strip.is-muted {
  opacity: 0.58;
  border-color: rgba(251, 113, 133, 0.45);
}
.remote-layer-strip.is-dimmed {
  opacity: 0.42;
}
.remote-layer-strip.is-deleting {
  opacity: 0.35;
  pointer-events: none;
}
.remote-layer-row-top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.remote-layer-name-wrap {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
}
.remote-layer-name {
  appearance: none;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 44px;
  padding: 8px 10px;
  border-radius: var(--radius-sm, 10px);
  border: 1px solid transparent;
  background: rgba(255, 255, 255, 0.06);
  color: var(--text-primary, #f8f5ff);
  font-family: inherit;
  font-size: 15px;
  font-weight: 700;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  touch-action: manipulation;
}
.remote-layer-name:active {
  background: rgba(255, 59, 154, 0.18);
  border-color: rgba(255, 59, 154, 0.45);
}
.remote-layer-rename-form {
  display: none;
  flex: 1 1 auto;
  min-width: 0;
  align-items: center;
  gap: 6px;
}
.remote-layer-rename-form.is-open {
  display: flex;
}
.remote-layer-rename-input {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 44px;
  padding: 8px 10px;
}
.remote-layer-rename-save,
.remote-layer-rename-cancel {
  min-width: 44px;
  min-height: 44px;
  padding: 6px 10px;
  font-size: 13px;
}
.remote-layer-actions {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
}
.remote-layer-btn {
  min-width: 44px;
  min-height: 44px;
  padding: 0;
  font-size: 15px;
  font-weight: 800;
  font-family: var(--font-mono, monospace);
}
.remote-layer-mute.active {
  background: rgba(251, 113, 133, 0.32);
  border-color: var(--rose, #fb7185);
  color: #ffe4e6;
  box-shadow: 0 0 12px rgba(251, 113, 133, 0.28);
}
.remote-layer-solo.active {
  background: rgba(251, 191, 36, 0.3);
  border-color: var(--amber, #fbbf24);
  color: #fef3c7;
  box-shadow: 0 0 12px rgba(251, 191, 36, 0.28);
}
.remote-layer-row-vol {
  display: flex;
  align-items: center;
  gap: 10px;
}
.remote-layer-slider {
  flex: 1 1 auto;
  min-height: 44px;
}
.remote-layer-vol-pct {
  min-width: 48px;
  text-align: right;
  font-family: var(--font-mono, monospace);
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary, #f8f5ff);
}
`;

export function clampLayerVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 1;
  const clamped = Math.max(LAYER_VOLUME_MIN, Math.min(LAYER_VOLUME_MAX, volume));
  return Math.round(clamped * 100) / 100;
}

export function volumeToSliderPercent(volume: number): number {
  return Math.round(clampLayerVolume(volume) * 100);
}

export function sliderPercentToVolume(percent: number): number {
  if (!Number.isFinite(percent)) return 1;
  const clampedPct = Math.max(
    LAYER_SLIDER_MIN,
    Math.min(LAYER_SLIDER_MAX, Math.round(percent))
  );
  return Math.round(clampedPct) / 100;
}

export function formatVolumePercent(volume: number): string {
  return `${volumeToSliderPercent(volume)}%`;
}

export function formatLayersHeaderTitle(count: number): string {
  const safeCount = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  return `Layers (${safeCount})`;
}

export function sanitizeLayerName(raw: string): string {
  return raw.replace(/\s+/gu, " ").trim().slice(0, MAX_LAYER_NAME_LENGTH);
}

export function computeLayerVisualState(
  layer: Pick<RemoteLayerItem, "muted" | "solo">,
  allLayers: readonly Pick<RemoteLayerItem, "solo">[]
): LayerVisualState {
  const anySolo = allLayers.some((item) => item.solo);
  return {
    isMuted: Boolean(layer.muted),
    isSolo: Boolean(layer.solo),
    isDimmed: anySolo && !layer.solo,
  };
}

export function createThrottledVolumeSender(
  send: (volume: number) => void,
  intervalMs = VOLUME_THROTTLE_MS,
  now: () => number = () => Date.now()
): ThrottledVolumeSender {
  let lastSentAt = -Infinity;
  let pendingValue: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function clearTimer(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function emit(value: number): void {
    const normalized = clampLayerVolume(value);
    lastSentAt = now();
    pendingValue = null;
    send(normalized);
  }

  return {
    push(volume: number): void {
      const normalized = clampLayerVolume(volume);
      const elapsed = now() - lastSentAt;
      if (elapsed >= intervalMs && timer === null) {
        emit(normalized);
        return;
      }

      pendingValue = normalized;
      if (timer === null) {
        const delay = Math.max(0, intervalMs - Math.max(0, elapsed));
        timer = setTimeout(() => {
          timer = null;
          if (pendingValue !== null) {
            emit(pendingValue);
          }
        }, delay);
      }
    },

    flush(volume: number): void {
      const normalized = clampLayerVolume(volume);
      clearTimer();
      pendingValue = null;
      emit(normalized);
    },

    cancel(): void {
      clearTimer();
      pendingValue = null;
    },
  };
}

function ensureLayersStyles(): void {
  if (typeof document === "undefined" || !document.head) return;
  if (typeof document.getElementById === "function" && document.getElementById(STYLE_ELEMENT_ID)) {
    return;
  }
  const style = document.createElement("style");
  style.id = STYLE_ELEMENT_ID;
  style.textContent = LAYERS_SECTION_CSS;
  document.head.appendChild(style);
}

interface OptimisticField<T> {
  value: T;
  settled: boolean;
}

interface OptimisticOverride {
  name?: OptimisticField<string>;
  volume?: OptimisticField<number>;
  muted?: OptimisticField<boolean>;
  solo?: OptimisticField<boolean>;
  deleting?: OptimisticField<boolean>;
}

interface StripEntry {
  id: string;
  el: HTMLElement;
  nameBtn: HTMLButtonElement;
  renameForm: HTMLFormElement;
  renameInput: HTMLInputElement;
  renameSaveBtn: HTMLButtonElement;
  renameCancelBtn: HTMLButtonElement;
  muteBtn: HTMLButtonElement;
  soloBtn: HTMLButtonElement;
  deleteBtn: HTMLButtonElement;
  slider: HTMLInputElement;
  volPctEl: HTMLElement;
  isDragging: boolean;
  isEditing: boolean;
  volumeSender: ThrottledVolumeSender;
  cleanup: () => void;
}

export function mountLayersSection(
  container: HTMLElement,
  ctx: RemoteContext
): MountedLayersSection {
  ensureLayersStyles();

  const card = document.createElement("div");
  card.className = "card layers-card";

  // ── Header Row ────────────────────────────────────────────────
  const header = document.createElement("div");
  header.className = "card-header";

  const titleEl = document.createElement("div");
  titleEl.className = "section-label";
  titleEl.textContent = formatLayersHeaderTitle(0);

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "btn remote-layers-toggle";
  toggleBtn.textContent = "▾ Minimize";
  toggleBtn.setAttribute("aria-expanded", "true");

  header.append(titleEl, toggleBtn);

  // ── Collapsible Body ──────────────────────────────────────────
  const body = document.createElement("div");
  body.className = "remote-layers-body";

  const emptyHint = document.createElement("div");
  emptyHint.className = "remote-layers-empty muted-hint";
  emptyHint.textContent = EMPTY_LAYERS_HINT;

  const listEl = document.createElement("div");
  listEl.className = "remote-layers-list";
  listEl.style.display = "none";

  body.append(emptyHint, listEl);
  card.append(header, body);
  container.appendChild(card);

  // ── Internal State ────────────────────────────────────────────
  let minimized = false;
  let serverLayers: RemoteLayerItem[] = [];
  const optimistic = new Map<string, OptimisticOverride>();
  const strips = new Map<string, StripEntry>();
  let destroyed = false;

  function getEffectiveLayers(): RemoteLayerItem[] {
    return serverLayers.map((layer) => {
      const ov = optimistic.get(layer.id);
      if (!ov) return layer;
      return {
        id: layer.id,
        name: ov.name ? ov.name.value : layer.name,
        volume: ov.volume ? ov.volume.value : layer.volume,
        muted: ov.muted ? ov.muted.value : layer.muted,
        solo: ov.solo ? ov.solo.value : layer.solo,
      };
    });
  }

  function setOptimisticField<K extends keyof OptimisticOverride>(
    id: string,
    key: K,
    value: NonNullable<OptimisticOverride[K]>["value"]
  ): void {
    const prev = optimistic.get(id) ?? {};
    prev[key] = { value, settled: false } as OptimisticOverride[K];
    optimistic.set(id, prev);
  }

  function markOptimisticSettled(id: string, key: keyof OptimisticOverride): void {
    const prev = optimistic.get(id);
    const field = prev?.[key];
    if (field) {
      field.settled = true;
    }
  }

  function clearOptimisticKey(id: string, key: keyof OptimisticOverride): void {
    const prev = optimistic.get(id);
    if (!prev) return;
    delete prev[key];
    if (Object.keys(prev).length === 0) {
      optimistic.delete(id);
    }
  }

  function applyVisualStates(): void {
    const effective = getEffectiveLayers();
    for (const layer of effective) {
      const strip = strips.get(layer.id);
      if (!strip) continue;
      const visual = computeLayerVisualState(layer, effective);
      const ov = optimistic.get(layer.id);

      strip.el.classList.toggle("is-muted", visual.isMuted);
      strip.el.classList.toggle("is-solo", visual.isSolo);
      strip.el.classList.toggle("is-dimmed", visual.isDimmed);
      strip.el.classList.toggle("is-deleting", Boolean(ov?.deleting?.value));

      strip.muteBtn.classList.toggle("active", visual.isMuted);
      strip.muteBtn.setAttribute("aria-pressed", String(visual.isMuted));

      strip.soloBtn.classList.toggle("active", visual.isSolo);
      strip.soloBtn.setAttribute("aria-pressed", String(visual.isSolo));

      if (!strip.isEditing) {
        strip.nameBtn.textContent = layer.name;
        strip.muteBtn.setAttribute("aria-label", `Mute ${layer.name}`);
        strip.soloBtn.setAttribute("aria-label", `Solo ${layer.name}`);
        strip.deleteBtn.setAttribute("aria-label", `Delete ${layer.name}`);
        strip.slider.setAttribute("aria-label", `${layer.name} volume`);
      }

      if (!strip.isDragging) {
        const pct = volumeToSliderPercent(layer.volume);
        strip.slider.value = String(pct);
        strip.volPctEl.textContent = `${pct}%`;
      }
    }
  }

  function openInlineRename(strip: StripEntry): void {
    const current =
      getEffectiveLayers().find((l) => l.id === strip.id)?.name ??
      strip.nameBtn.textContent ??
      "";
    strip.isEditing = true;
    strip.nameBtn.style.display = "none";
    strip.renameForm.classList.add("is-open");
    strip.renameInput.value = current;
    strip.renameInput.focus();
    if (typeof strip.renameInput.select === "function") {
      strip.renameInput.select();
    }
  }

  function closeInlineRename(strip: StripEntry): void {
    strip.isEditing = false;
    strip.renameForm.classList.remove("is-open");
    strip.nameBtn.style.display = "";
  }

  function sendLayerCommand(
    cmd: string,
    payload: Record<string, unknown>,
    onError: (message: string) => void,
    onSuccess?: () => void
  ): void {
    void ctx.transport
      .sendCommand(cmd, payload)
      .then((ack) => {
        if (destroyed) return;
        if (ack.status === "error") {
          onError(ack.message || `Command ${cmd} failed`);
        } else {
          onSuccess?.();
        }
      })
      .catch((err: unknown) => {
        if (destroyed) return;
        const msg = err instanceof Error ? err.message : `Command ${cmd} failed`;
        onError(msg);
      });
  }

  function createStrip(layer: RemoteLayerItem): StripEntry {
    const el = document.createElement("div");
    el.className = "remote-layer-strip";
    el.dataset.layerId = layer.id;
    el.setAttribute("data-layer-id", layer.id);

    // ── Row 1: Name / Inline Rename + M / S / × ──────────────────
    const topRow = document.createElement("div");
    topRow.className = "remote-layer-row-top";

    const nameWrap = document.createElement("div");
    nameWrap.className = "remote-layer-name-wrap";

    const nameBtn = document.createElement("button");
    nameBtn.type = "button";
    nameBtn.className = "remote-layer-name";
    nameBtn.textContent = layer.name;
    nameBtn.title = "Tap to rename layer";

    const renameForm = document.createElement("form");
    renameForm.className = "remote-layer-rename-form";

    const renameInput = document.createElement("input");
    renameInput.type = "text";
    renameInput.className = "field-input remote-layer-rename-input";
    renameInput.maxLength = MAX_LAYER_NAME_LENGTH;
    renameInput.autocomplete = "off";
    renameInput.setAttribute("aria-label", "Layer name");

    const renameSaveBtn = document.createElement("button");
    renameSaveBtn.type = "submit";
    renameSaveBtn.className = "btn btn-accent remote-layer-rename-save";
    renameSaveBtn.textContent = "Save";

    const renameCancelBtn = document.createElement("button");
    renameCancelBtn.type = "button";
    renameCancelBtn.className = "btn remote-layer-rename-cancel";
    renameCancelBtn.textContent = "✕";
    renameCancelBtn.setAttribute("aria-label", "Cancel rename");

    renameForm.append(renameInput, renameSaveBtn, renameCancelBtn);
    nameWrap.append(nameBtn, renameForm);

    const actions = document.createElement("div");
    actions.className = "remote-layer-actions";

    const muteBtn = document.createElement("button");
    muteBtn.type = "button";
    muteBtn.className = "btn remote-layer-btn remote-layer-mute";
    muteBtn.textContent = "M";

    const soloBtn = document.createElement("button");
    soloBtn.type = "button";
    soloBtn.className = "btn remote-layer-btn remote-layer-solo";
    soloBtn.textContent = "S";

    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "btn btn-danger remote-layer-btn remote-layer-delete";
    deleteBtn.textContent = "×";

    actions.append(muteBtn, soloBtn, deleteBtn);
    topRow.append(nameWrap, actions);

    // ── Row 2: Full-width Volume Slider + Percentage ─────────────
    const volRow = document.createElement("div");
    volRow.className = "remote-layer-row-vol";

    const slider = document.createElement("input");
    slider.type = "range";
    slider.className = "slider-lg remote-layer-slider";
    slider.min = String(LAYER_SLIDER_MIN);
    slider.max = String(LAYER_SLIDER_MAX);
    slider.step = "1";
    const initPct = volumeToSliderPercent(layer.volume);
    slider.value = String(initPct);

    const volPctEl = document.createElement("span");
    volPctEl.className = "slider-val remote-layer-vol-pct";
    volPctEl.textContent = `${initPct}%`;

    volRow.append(slider, volPctEl);
    el.append(topRow, volRow);

    const volumeSender = createThrottledVolumeSender((vol) => {
      sendLayerCommand(
        "set-layer-volume",
        { id: layer.id, volume: vol },
        (msg) => {
          clearOptimisticKey(layer.id, "volume");
          applyVisualStates();
          ctx.showToast(msg, "error");
        },
        () => {
          markOptimisticSettled(layer.id, "volume");
        }
      );
    }, VOLUME_THROTTLE_MS);

    const entry: StripEntry = {
      id: layer.id,
      el,
      nameBtn,
      renameForm,
      renameInput,
      renameSaveBtn,
      renameCancelBtn,
      muteBtn,
      soloBtn,
      deleteBtn,
      slider,
      volPctEl,
      isDragging: false,
      isEditing: false,
      volumeSender,
      cleanup: () => {},
    };

    const onNameClick = (): void => {
      ctx.haptic(8);
      openInlineRename(entry);
    };

    const onRenameCancel = (): void => {
      closeInlineRename(entry);
      applyVisualStates();
    };

    const onRenameKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        closeInlineRename(entry);
        applyVisualStates();
      }
    };

    const onRenameSubmit = (ev: SubmitEvent): void => {
      ev.preventDefault();
      const nextName = sanitizeLayerName(renameInput.value);
      const currentName =
        getEffectiveLayers().find((l) => l.id === layer.id)?.name ?? "";
      closeInlineRename(entry);
      if (!nextName || nextName === currentName) {
        applyVisualStates();
        return;
      }
      ctx.haptic(10);
      setOptimisticField(layer.id, "name", nextName);
      applyVisualStates();
      sendLayerCommand(
        "rename-layer",
        { id: layer.id, name: nextName },
        (msg) => {
          clearOptimisticKey(layer.id, "name");
          applyVisualStates();
          ctx.showToast(msg, "error");
        },
        () => {
          markOptimisticSettled(layer.id, "name");
        }
      );
    };

    const onMuteClick = (): void => {
      ctx.haptic(10);
      const current = getEffectiveLayers().find((l) => l.id === layer.id);
      const nextMuted = !(current?.muted ?? false);
      setOptimisticField(layer.id, "muted", nextMuted);
      applyVisualStates();
      sendLayerCommand(
        "toggle-layer-mute",
        { id: layer.id },
        (msg) => {
          clearOptimisticKey(layer.id, "muted");
          applyVisualStates();
          ctx.showToast(msg, "error");
        },
        () => {
          markOptimisticSettled(layer.id, "muted");
        }
      );
    };

    const onSoloClick = (): void => {
      ctx.haptic(10);
      const current = getEffectiveLayers().find((l) => l.id === layer.id);
      const nextSolo = !(current?.solo ?? false);
      setOptimisticField(layer.id, "solo", nextSolo);
      applyVisualStates();
      sendLayerCommand(
        "toggle-layer-solo",
        { id: layer.id },
        (msg) => {
          clearOptimisticKey(layer.id, "solo");
          applyVisualStates();
          ctx.showToast(msg, "error");
        },
        () => {
          markOptimisticSettled(layer.id, "solo");
        }
      );
    };

    const onDeleteClick = (): void => {
      ctx.haptic(14);
      setOptimisticField(layer.id, "deleting", true);
      applyVisualStates();
      sendLayerCommand(
        "delete-layer",
        { id: layer.id },
        (msg) => {
          clearOptimisticKey(layer.id, "deleting");
          applyVisualStates();
          ctx.showToast(msg, "error");
        },
        () => {
          markOptimisticSettled(layer.id, "deleting");
        }
      );
    };

    const onSliderPointerDown = (): void => {
      entry.isDragging = true;
    };

    const onSliderPointerUp = (): void => {
      entry.isDragging = false;
    };

    const onSliderInput = (): void => {
      entry.isDragging = true;
      const vol = sliderPercentToVolume(Number(slider.value));
      volPctEl.textContent = formatVolumePercent(vol);
      setOptimisticField(layer.id, "volume", vol);
      volumeSender.push(vol);
    };

    const onSliderChange = (): void => {
      entry.isDragging = false;
      const vol = sliderPercentToVolume(Number(slider.value));
      volPctEl.textContent = formatVolumePercent(vol);
      setOptimisticField(layer.id, "volume", vol);
      volumeSender.flush(vol);
    };

    nameBtn.addEventListener("click", onNameClick);
    renameCancelBtn.addEventListener("click", onRenameCancel);
    renameInput.addEventListener("keydown", onRenameKeyDown);
    renameForm.addEventListener("submit", onRenameSubmit);
    muteBtn.addEventListener("click", onMuteClick);
    soloBtn.addEventListener("click", onSoloClick);
    deleteBtn.addEventListener("click", onDeleteClick);
    slider.addEventListener("pointerdown", onSliderPointerDown);
    slider.addEventListener("pointerup", onSliderPointerUp);
    slider.addEventListener("pointercancel", onSliderPointerUp);
    slider.addEventListener("input", onSliderInput);
    slider.addEventListener("change", onSliderChange);

    entry.cleanup = () => {
      volumeSender.cancel();
      nameBtn.removeEventListener("click", onNameClick);
      renameCancelBtn.removeEventListener("click", onRenameCancel);
      renameInput.removeEventListener("keydown", onRenameKeyDown);
      renameForm.removeEventListener("submit", onRenameSubmit);
      muteBtn.removeEventListener("click", onMuteClick);
      soloBtn.removeEventListener("click", onSoloClick);
      deleteBtn.removeEventListener("click", onDeleteClick);
      slider.removeEventListener("pointerdown", onSliderPointerDown);
      slider.removeEventListener("pointerup", onSliderPointerUp);
      slider.removeEventListener("pointercancel", onSliderPointerUp);
      slider.removeEventListener("input", onSliderInput);
      slider.removeEventListener("change", onSliderChange);
    };

    return entry;
  }

  function reconcileOptimisticWithServer(layers: readonly RemoteLayerItem[]): void {
    const activeIds = new Set(layers.map((l) => l.id));
    for (const id of Array.from(optimistic.keys())) {
      if (!activeIds.has(id)) {
        optimistic.delete(id);
      }
    }
    for (const layer of layers) {
      const ov = optimistic.get(layer.id);
      if (!ov) continue;
      if (ov.name && (ov.name.settled || ov.name.value === layer.name)) {
        delete ov.name;
      }
      if (
        ov.volume &&
        (ov.volume.settled ||
          Math.abs(ov.volume.value - clampLayerVolume(layer.volume)) < 0.005)
      ) {
        delete ov.volume;
      }
      if (ov.muted && (ov.muted.settled || ov.muted.value === layer.muted)) {
        delete ov.muted;
      }
      if (ov.solo && (ov.solo.settled || ov.solo.value === layer.solo)) {
        delete ov.solo;
      }
      if (ov.deleting && ov.deleting.settled) {
        delete ov.deleting;
      }
      if (Object.keys(ov).length === 0) {
        optimistic.delete(layer.id);
      }
    }
  }

  function update(layers: readonly RemoteLayerItem[]): void {
    if (destroyed) return;
    serverLayers = layers.map((l) => ({
      id: l.id,
      name: l.name,
      volume: clampLayerVolume(l.volume),
      muted: Boolean(l.muted),
      solo: Boolean(l.solo),
    }));

    reconcileOptimisticWithServer(serverLayers);
    titleEl.textContent = formatLayersHeaderTitle(serverLayers.length);

    if (serverLayers.length === 0) {
      emptyHint.style.display = "block";
      listEl.style.display = "none";
      for (const [id, strip] of strips) {
        strip.cleanup();
        strip.el.remove();
        strips.delete(id);
      }
      return;
    }

    emptyHint.style.display = "none";
    listEl.style.display = "flex";

    const incomingIds = new Set(serverLayers.map((l) => l.id));
    for (const [id, strip] of strips) {
      if (!incomingIds.has(id)) {
        strip.cleanup();
        strip.el.remove();
        strips.delete(id);
      }
    }

    for (let i = 0; i < serverLayers.length; i += 1) {
      const layer = serverLayers[i]!;
      let strip = strips.get(layer.id);
      if (!strip) {
        strip = createStrip(layer);
        strips.set(layer.id, strip);
      }
      const currentChildAtIndex = listEl.children[i];
      if (currentChildAtIndex !== strip.el) {
        listEl.insertBefore(strip.el, currentChildAtIndex ?? null);
      }
    }

    applyVisualStates();
  }

  function setMinimized(nextMinimized: boolean): void {
    minimized = Boolean(nextMinimized);
    card.classList.toggle("is-minimized", minimized);
    body.classList.toggle("is-hidden", minimized);
    toggleBtn.setAttribute("aria-expanded", String(!minimized));
    toggleBtn.textContent = minimized ? "▸ Expand" : "▾ Minimize";
  }

  function resetForFreshSong(): void {
    optimistic.clear();
    for (const strip of strips.values()) {
      strip.volumeSender.cancel();
      strip.isDragging = false;
      if (strip.isEditing) {
        closeInlineRename(strip);
      }
    }
    setMinimized(false);
    applyVisualStates();
  }

  const onToggleClick = (): void => {
    ctx.haptic(8);
    setMinimized(!minimized);
  };

  toggleBtn.addEventListener("click", onToggleClick);

  // Open by default on a fresh song
  setMinimized(false);

  return {
    element: card,
    update,
    setMinimized,
    resetForFreshSong,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      toggleBtn.removeEventListener("click", onToggleClick);
      optimistic.clear();
      for (const strip of strips.values()) {
        strip.cleanup();
        strip.el.remove();
      }
      strips.clear();
      card.remove();
    },
  };
}
