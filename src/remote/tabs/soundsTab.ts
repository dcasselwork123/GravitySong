import {
  DRUM_KITS,
  FAMILY_LABELS,
  INSTRUMENTS,
  POPULAR_RECORD_INSTRUMENTS,
  type DrumKitDefinition,
  type InstrumentDefinition,
  type InstrumentFamily,
} from "../../audio/instruments";
import type { CommandAck, RemoteContext, StudioStatePayload } from "../protocol";

export type SoundsFilterFamily = InstrumentFamily | "popular" | "all";
export type InstrumentPickMode = "add" | "swap";

export interface SoundsTabHandle {
  update(state: StudioStatePayload): void;
  destroy(): void;
}

export interface FamilyFilterOption {
  id: SoundsFilterFamily;
  label: string;
}

const FAMILY_ORDER = Object.keys(FAMILY_LABELS) as InstrumentFamily[];

export const FAMILY_FILTER_OPTIONS: readonly FamilyFilterOption[] = [
  { id: "popular", label: "Popular" },
  { id: "all", label: "All" },
  ...FAMILY_ORDER.map((family) => ({ id: family, label: FAMILY_LABELS[family] })),
];

const INSTRUMENT_BY_ID = new Map<string, InstrumentDefinition>(
  INSTRUMENTS.map((inst) => [inst.id, inst]),
);

const POPULAR_INSTRUMENTS: readonly InstrumentDefinition[] = POPULAR_RECORD_INSTRUMENTS.flatMap(
  (id) => {
    const inst = INSTRUMENT_BY_ID.get(id);
    return inst ? [inst] : [];
  },
);

const INSTRUMENT_SEARCH_FIELDS = new Map<string, readonly string[]>(
  INSTRUMENTS.map((inst) => [
    inst.id,
    [
      inst.id.toLowerCase(),
      inst.name.toLowerCase(),
      inst.family.toLowerCase(),
      FAMILY_LABELS[inst.family].toLowerCase(),
      ...inst.synonyms.map((syn) => syn.toLowerCase()),
    ],
  ]),
);

const DRUM_KIT_SEARCH_FIELDS = new Map<string, readonly string[]>(
  DRUM_KITS.map((kit) => [
    kit.id,
    [
      kit.id.toLowerCase(),
      kit.name.toLowerCase(),
      ...kit.synonyms.map((syn) => syn.toLowerCase()),
    ],
  ]),
);

function matchesQuery(fields: readonly string[], tokens: readonly string[]): boolean {
  return tokens.every((token) => fields.some((field) => field.includes(token)));
}

/**
 * Pure filter/search helper for all sampled instruments.
 * Matches against id, name, family (and family label), and aliases/synonyms (case-insensitive).
 */
export function filterInstruments(
  query: string,
  family: SoundsFilterFamily,
): InstrumentDefinition[] {
  let pool: readonly InstrumentDefinition[];
  if (family === "popular") {
    pool = POPULAR_INSTRUMENTS;
  } else if (family === "all") {
    pool = INSTRUMENTS;
  } else {
    pool = INSTRUMENTS.filter((inst) => inst.family === family);
  }

  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    return [...pool];
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  return pool.filter((inst) => {
    const fields = INSTRUMENT_SEARCH_FIELDS.get(inst.id);
    return fields ? matchesQuery(fields, tokens) : false;
  });
}

/**
 * Pure search helper for all 5 drum kits.
 * Matches against id, name, and aliases/synonyms (case-insensitive).
 */
export function filterDrumKits(query: string): DrumKitDefinition[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    return [...DRUM_KITS];
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  return DRUM_KITS.filter((kit) => {
    const fields = DRUM_KIT_SEARCH_FIELDS.get(kit.id);
    return fields ? matchesQuery(fields, tokens) : false;
  });
}

export function formatInstrumentCount(count: number): string {
  return `${count} ${count === 1 ? "instrument" : "instruments"}`;
}

type FeedbackStatus = "loading" | "ok" | "error";

interface CardFeedback {
  status: FeedbackStatus;
  mode?: InstrumentPickMode;
  message: string;
}

const STYLE_ELEMENT_ID = "dlc-sounds-tab-styles";

const SOUNDS_TAB_CSS = `
.dlc-sounds-tab {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 12px 12px calc(24px + env(safe-area-inset-bottom, 0px));
  color: var(--text-primary, #f5f3ff);
  font-family: var(--font-sans, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  -webkit-tap-highlight-color: transparent;
}

.dlc-sounds-card {
  background: var(--surface-card, rgba(22, 18, 36, 0.92));
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
  border-radius: 16px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.dlc-sounds-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dlc-sounds-card-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  letter-spacing: 0.01em;
}

.dlc-sounds-badge {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted, #b8b0d0);
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 999px;
  padding: 4px 10px;
  white-space: nowrap;
}

.dlc-drum-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.dlc-drum-card {
  appearance: none;
  min-height: 56px;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.12));
  background: rgba(255, 255, 255, 0.04);
  color: var(--text-primary, #f5f3ff);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 4px;
  text-align: left;
  cursor: pointer;
  touch-action: manipulation;
  transition: transform 0.1s ease, border-color 0.15s ease, background 0.15s ease;
}

.dlc-drum-card:active {
  transform: scale(0.98);
}

.dlc-drum-card.is-active {
  border-color: var(--accent, #ff3b9a);
  background: rgba(255, 59, 154, 0.16);
  box-shadow: 0 0 0 1px rgba(255, 59, 154, 0.35);
}

.dlc-drum-card[data-status="loading"] {
  border-color: var(--accent-2, #00e5ff);
  opacity: 0.88;
}

.dlc-drum-card[data-status="error"] {
  border-color: #ff5c7c;
}

.dlc-drum-card:last-child:nth-child(odd) {
  grid-column: 1 / -1;
}

.dlc-drum-name {
  font-size: 14px;
  font-weight: 700;
  line-height: 1.2;
}

.dlc-drum-meta {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted, #b8b0d0);
}

.dlc-drum-card.is-active .dlc-drum-meta {
  color: #ff8dc4;
}

.dlc-drum-card[data-status="loading"] .dlc-drum-meta {
  color: #7eeeff;
}

.dlc-drum-card[data-status="ok"] .dlc-drum-meta {
  color: #5ef2a8;
}

.dlc-drum-card[data-status="error"] .dlc-drum-meta {
  color: #ff7b96;
}

.dlc-explorer-sticky {
  position: sticky;
  top: 0;
  z-index: 4;
  background: var(--surface-card, rgba(22, 18, 36, 0.97));
  padding: 4px 0 8px;
  margin: -4px 0 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dlc-search-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.dlc-search-wrap {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
}

.dlc-search-input {
  width: 100%;
  min-height: 46px;
  padding: 10px 44px 10px 14px;
  font-size: 16px;
  line-height: 1.3;
  color: var(--text-primary, #f5f3ff);
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.14));
  border-radius: 12px;
  outline: none;
  box-sizing: border-box;
  -webkit-appearance: none;
}

.dlc-search-input::placeholder {
  color: var(--text-muted, #9f96ba);
}

.dlc-search-input:focus {
  border-color: var(--accent-2, #00e5ff);
  background: rgba(255, 255, 255, 0.1);
}

.dlc-search-clear {
  position: absolute;
  right: 2px;
  top: 50%;
  transform: translateY(-50%);
  width: 44px;
  height: 44px;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: var(--text-muted, #c9c2df);
  font-size: 20px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  touch-action: manipulation;
}

.dlc-search-clear[hidden] {
  display: none;
}

.dlc-family-pills {
  display: flex;
  align-items: center;
  gap: 8px;
  overflow-x: auto;
  overflow-y: hidden;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
  padding-bottom: 2px;
}

.dlc-family-pills::-webkit-scrollbar {
  display: none;
}

.dlc-family-pill {
  appearance: none;
  flex: 0 0 auto;
  min-height: 44px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.14));
  background: rgba(255, 255, 255, 0.05);
  color: var(--text-primary, #e7e2f8);
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  touch-action: manipulation;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.dlc-family-pill.is-active {
  background: var(--accent, #ff3b9a);
  border-color: var(--accent, #ff3b9a);
  color: #ffffff;
}

.dlc-inst-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
}

@media (min-width: 560px) {
  .dlc-inst-list {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.dlc-inst-card {
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
  border-radius: 14px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.dlc-inst-card[data-status="loading"] {
  border-color: var(--accent-2, #00e5ff);
  background: rgba(0, 229, 255, 0.08);
}

.dlc-inst-card[data-status="ok"] {
  border-color: #36e28e;
  background: rgba(54, 226, 142, 0.1);
}

.dlc-inst-card[data-status="error"] {
  border-color: #ff5c7c;
  background: rgba(255, 92, 124, 0.1);
}

.dlc-inst-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.dlc-inst-name {
  font-size: 15px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--text-primary, #f5f3ff);
}

.dlc-inst-family {
  flex: 0 0 auto;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted, #b8b0d0);
  background: rgba(255, 255, 255, 0.07);
  border-radius: 999px;
  padding: 3px 8px;
  white-space: nowrap;
}

.dlc-inst-feedback {
  font-size: 12px;
  font-weight: 600;
  min-height: 16px;
}

.dlc-inst-feedback[hidden] {
  display: none;
}

.dlc-inst-card[data-status="loading"] .dlc-inst-feedback {
  color: #7eeeff;
}

.dlc-inst-card[data-status="ok"] .dlc-inst-feedback {
  color: #5ef2a8;
}

.dlc-inst-card[data-status="error"] .dlc-inst-feedback {
  color: #ff7b96;
}

.dlc-inst-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.dlc-inst-btn {
  appearance: none;
  min-height: 48px;
  border-radius: 10px;
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
  touch-action: manipulation;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.1s ease, opacity 0.15s ease, background 0.15s ease;
}

.dlc-inst-btn:active:not(:disabled) {
  transform: scale(0.97);
}

.dlc-inst-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.dlc-inst-btn--add {
  border: 1px solid rgba(0, 229, 255, 0.45);
  background: rgba(0, 229, 255, 0.16);
  color: #d9fbff;
}

.dlc-inst-btn--swap {
  border: 1px solid rgba(255, 59, 154, 0.45);
  background: rgba(255, 59, 154, 0.16);
  color: #ffe0f0;
}

.dlc-sounds-empty {
  padding: 24px 12px;
  text-align: center;
  color: var(--text-muted, #b8b0d0);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  font-size: 14px;
}

.dlc-sounds-empty-btn {
  appearance: none;
  min-height: 44px;
  padding: 0 16px;
  border-radius: 999px;
  border: 1px solid var(--accent-2, #00e5ff);
  background: rgba(0, 229, 255, 0.14);
  color: #e6fcff;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  touch-action: manipulation;
}
`;

function ensureStylesInjected(doc: Document): void {
  if (!doc.head || doc.getElementById(STYLE_ELEMENT_ID)) {
    return;
  }
  const style = doc.createElement("style");
  style.id = STYLE_ELEMENT_ID;
  style.textContent = SOUNDS_TAB_CSS;
  doc.head.appendChild(style);
}

const DRUM_KIT_SHORT_LABELS: Readonly<Record<string, string>> = {
  acoustic: "Acoustic",
  kit_808: "808",
  kit_909: "909",
  jazz_brushes: "Jazz Brushes",
  lofi: "Lo-Fi",
};

function getDrumKitTitle(kit: DrumKitDefinition): string {
  return DRUM_KIT_SHORT_LABELS[kit.id] ?? kit.name;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  if (typeof err === "string" && err.trim()) {
    return err.trim();
  }
  return fallback;
}

export function mountSoundsTab(
  container: HTMLElement,
  ctx: RemoteContext,
): SoundsTabHandle {
  const doc = container.ownerDocument;
  ensureStylesInjected(doc);

  let destroyed = false;
  let activeDrumKit: string | undefined = ctx.getState()?.activeDrumKit;
  let activeFamily: SoundsFilterFamily = "all";
  let searchQuery = "";

  const kitFeedback = new Map<string, CardFeedback>();
  const instFeedback = new Map<string, CardFeedback>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const drumKitButtons = new Map<
    string,
    { button: HTMLButtonElement; metaEl: HTMLSpanElement }
  >();
  const familyPillButtons = new Map<SoundsFilterFamily, HTMLButtonElement>();
  const instCards = new Map<
    string,
    {
      card: HTMLElement;
      feedbackEl: HTMLDivElement;
      addBtn: HTMLButtonElement;
      swapBtn: HTMLButtonElement;
    }
  >();

  function scheduleClear(key: string, delayMs: number, onClear: () => void): void {
    const existing = timers.get(key);
    if (existing !== undefined) {
      clearTimeout(existing);
    }
    const handle = setTimeout(() => {
      timers.delete(key);
      if (!destroyed) {
        onClear();
      }
    }, delayMs);
    timers.set(key, handle);
  }

  function applyDrumKitVisual(kitId: string): void {
    const entry = drumKitButtons.get(kitId);
    if (!entry) return;
    const isActive = activeDrumKit === kitId;
    const fb = kitFeedback.get(kitId);
    entry.button.classList.toggle("is-active", isActive);
    entry.button.setAttribute("aria-pressed", String(isActive));
    if (fb) {
      entry.button.dataset.status = fb.status;
      entry.button.disabled = fb.status === "loading";
      entry.metaEl.textContent = fb.message;
    } else {
      delete entry.button.dataset.status;
      entry.button.disabled = false;
      const kit = DRUM_KITS.find((k) => k.id === kitId);
      entry.metaEl.textContent = isActive ? "Active kit" : (kit?.name ?? kitId);
    }
  }

  function applyAllDrumKitVisuals(): void {
    for (const kit of DRUM_KITS) {
      applyDrumKitVisual(kit.id);
    }
  }

  function applyInstrumentCardFeedback(instId: string): void {
    const entry = instCards.get(instId);
    if (!entry) return;
    const fb = instFeedback.get(instId);
    if (fb) {
      entry.card.dataset.status = fb.status;
      entry.feedbackEl.hidden = false;
      entry.feedbackEl.textContent = fb.message;
      const isLoading = fb.status === "loading";
      entry.addBtn.disabled = isLoading;
      entry.swapBtn.disabled = isLoading;
    } else {
      delete entry.card.dataset.status;
      entry.feedbackEl.hidden = true;
      entry.feedbackEl.textContent = "";
      entry.addBtn.disabled = false;
      entry.swapBtn.disabled = false;
    }
  }

  async function handlePickDrumKit(kit: DrumKitDefinition): Promise<void> {
    if (destroyed) return;
    ctx.haptic(12);
    kitFeedback.set(kit.id, { status: "loading", message: "Loading kit..." });
    applyDrumKitVisual(kit.id);

    try {
      const ack: CommandAck = await ctx.transport.sendCommand(
        "pick-drum-kit",
        { kitId: kit.id },
        {
          onProgress: (progressAck) => {
            if (destroyed) return;
            kitFeedback.set(kit.id, {
              status: "loading",
              message: progressAck.message || "Loading kit...",
            });
            applyDrumKitVisual(kit.id);
          },
        },
      );
      if (destroyed) return;

      if (ack.status === "ok") {
        activeDrumKit = kit.id;
        kitFeedback.set(kit.id, {
          status: "ok",
          message: ack.message || "Active kit",
        });
        applyAllDrumKitVisuals();
        ctx.haptic([10, 30, 10]);
        scheduleClear(`kit:${kit.id}`, 2200, () => {
          kitFeedback.delete(kit.id);
          applyDrumKitVisual(kit.id);
        });
      } else {
        const msg = ack.message || `Could not switch to ${kit.name}`;
        kitFeedback.set(kit.id, { status: "error", message: msg });
        applyDrumKitVisual(kit.id);
        ctx.showToast(msg, "error");
        scheduleClear(`kit:${kit.id}`, 3200, () => {
          kitFeedback.delete(kit.id);
          applyDrumKitVisual(kit.id);
        });
      }
    } catch (err: unknown) {
      if (destroyed) return;
      const msg = getErrorMessage(err, `Failed to load ${kit.name}`);
      kitFeedback.set(kit.id, { status: "error", message: msg });
      applyDrumKitVisual(kit.id);
      ctx.showToast(msg, "error");
      scheduleClear(`kit:${kit.id}`, 3200, () => {
        kitFeedback.delete(kit.id);
        applyDrumKitVisual(kit.id);
      });
    }
  }

  async function handlePickInstrument(
    inst: InstrumentDefinition,
    mode: InstrumentPickMode,
  ): Promise<void> {
    if (destroyed) return;
    ctx.haptic(12);
    const verbLoading = mode === "add" ? "Adding..." : "Swapping...";
    const verbDone = mode === "add" ? "Added" : "Swapped";

    instFeedback.set(inst.id, {
      status: "loading",
      mode,
      message: verbLoading,
    });
    applyInstrumentCardFeedback(inst.id);

    try {
      const ack: CommandAck = await ctx.transport.sendCommand(
        "pick-instrument",
        { instrumentId: inst.id, mode },
        {
          onProgress: (progressAck) => {
            if (destroyed) return;
            instFeedback.set(inst.id, {
              status: "loading",
              mode,
              message: progressAck.message || verbLoading,
            });
            applyInstrumentCardFeedback(inst.id);
          },
        },
      );
      if (destroyed) return;

      if (ack.status === "ok") {
        instFeedback.set(inst.id, {
          status: "ok",
          mode,
          message: ack.message ? `✓ ${ack.message}` : `✓ ${verbDone}`,
        });
        applyInstrumentCardFeedback(inst.id);
        ctx.haptic([10, 30, 10]);
        scheduleClear(`inst:${inst.id}`, 2400, () => {
          instFeedback.delete(inst.id);
          applyInstrumentCardFeedback(inst.id);
        });
      } else {
        const msg = ack.message || `Could not ${mode} ${inst.name}`;
        instFeedback.set(inst.id, {
          status: "error",
          mode,
          message: msg,
        });
        applyInstrumentCardFeedback(inst.id);
        ctx.showToast(msg, "error");
        scheduleClear(`inst:${inst.id}`, 3400, () => {
          instFeedback.delete(inst.id);
          applyInstrumentCardFeedback(inst.id);
        });
      }
    } catch (err: unknown) {
      if (destroyed) return;
      const msg = getErrorMessage(err, `Failed to ${mode} ${inst.name}`);
      instFeedback.set(inst.id, {
        status: "error",
        mode,
        message: msg,
      });
      applyInstrumentCardFeedback(inst.id);
      ctx.showToast(msg, "error");
      scheduleClear(`inst:${inst.id}`, 3400, () => {
        instFeedback.delete(inst.id);
        applyInstrumentCardFeedback(inst.id);
      });
    }
  }

  // ── Root Layout ────────────────────────────────────────────────────────────
  container.innerHTML = "";
  const root = doc.createElement("div");
  root.className = "dlc-sounds-tab";

  // ── 1. Drum Kits Card ──────────────────────────────────────────────────────
  const drumCard = doc.createElement("section");
  drumCard.className = "dlc-sounds-card";
  drumCard.setAttribute("aria-label", "Drum Kits");

  const drumHead = doc.createElement("div");
  drumHead.className = "dlc-sounds-card-head";

  const drumTitle = doc.createElement("h2");
  drumTitle.className = "dlc-sounds-card-title";
  drumTitle.textContent = "Drum Kits";

  const drumCountBadge = doc.createElement("span");
  drumCountBadge.className = "dlc-sounds-badge";
  drumCountBadge.textContent = `${DRUM_KITS.length} kits`;

  drumHead.append(drumTitle, drumCountBadge);

  const drumGrid = doc.createElement("div");
  drumGrid.className = "dlc-drum-grid";

  for (const kit of DRUM_KITS) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "dlc-drum-card";
    btn.dataset.kitId = kit.id;

    const nameEl = doc.createElement("span");
    nameEl.className = "dlc-drum-name";
    nameEl.textContent = getDrumKitTitle(kit);

    const metaEl = doc.createElement("span");
    metaEl.className = "dlc-drum-meta";
    metaEl.textContent = kit.name;

    btn.append(nameEl, metaEl);
    btn.addEventListener("click", () => {
      void handlePickDrumKit(kit);
    });

    drumKitButtons.set(kit.id, { button: btn, metaEl });
    drumGrid.appendChild(btn);
  }

  drumCard.append(drumHead, drumGrid);

  // ── 2. Instruments Explorer Card ───────────────────────────────────────────
  const explorerCard = doc.createElement("section");
  explorerCard.className = "dlc-sounds-card";
  explorerCard.setAttribute("aria-label", "Instruments Explorer");

  const explorerHead = doc.createElement("div");
  explorerHead.className = "dlc-sounds-card-head";

  const explorerTitle = doc.createElement("h2");
  explorerTitle.className = "dlc-sounds-card-title";
  explorerTitle.textContent = "Instruments";

  const countBadge = doc.createElement("span");
  countBadge.className = "dlc-sounds-badge";
  countBadge.setAttribute("aria-live", "polite");

  explorerHead.append(explorerTitle, countBadge);

  const stickyHeader = doc.createElement("div");
  stickyHeader.className = "dlc-explorer-sticky";

  const searchRow = doc.createElement("div");
  searchRow.className = "dlc-search-row";

  const searchWrap = doc.createElement("div");
  searchWrap.className = "dlc-search-wrap";

  const searchInput = doc.createElement("input");
  searchInput.type = "search";
  searchInput.className = "dlc-search-input";
  searchInput.placeholder = `Search ${INSTRUMENTS.length} instruments (sax, rhodes, 808...)`;
  searchInput.setAttribute("aria-label", "Search instruments");
  searchInput.autocomplete = "off";
  searchInput.spellcheck = false;
  searchInput.autocapitalize = "off";

  const clearBtn = doc.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "dlc-search-clear";
  clearBtn.setAttribute("aria-label", "Clear search");
  clearBtn.textContent = "×";
  clearBtn.hidden = true;

  searchWrap.append(searchInput, clearBtn);
  searchRow.appendChild(searchWrap);

  const pillsBar = doc.createElement("div");
  pillsBar.className = "dlc-family-pills";
  pillsBar.setAttribute("role", "tablist");
  pillsBar.setAttribute("aria-label", "Instrument families");

  for (const option of FAMILY_FILTER_OPTIONS) {
    const pill = doc.createElement("button");
    pill.type = "button";
    pill.className = "dlc-family-pill";
    pill.dataset.family = option.id;
    pill.textContent = option.label;
    pill.setAttribute("aria-pressed", String(option.id === activeFamily));
    if (option.id === activeFamily) {
      pill.classList.add("is-active");
    }
    pill.addEventListener("click", () => {
      if (activeFamily === option.id) return;
      ctx.haptic(8);
      activeFamily = option.id;
      updateFamilyPills();
      renderInstrumentList();
    });
    familyPillButtons.set(option.id, pill);
    pillsBar.appendChild(pill);
  }

  stickyHeader.append(searchRow, pillsBar);

  const listEl = doc.createElement("div");
  listEl.className = "dlc-inst-list";

  explorerCard.append(explorerHead, stickyHeader, listEl);
  root.append(drumCard, explorerCard);
  container.appendChild(root);

  function updateFamilyPills(): void {
    for (const [id, pill] of familyPillButtons) {
      const selected = id === activeFamily;
      pill.classList.toggle("is-active", selected);
      pill.setAttribute("aria-pressed", String(selected));
    }
  }

  function renderInstrumentList(): void {
    const results = filterInstruments(searchQuery, activeFamily);
    countBadge.textContent = formatInstrumentCount(results.length);
    clearBtn.hidden = searchQuery.length === 0;

    instCards.clear();
    listEl.innerHTML = "";

    if (results.length === 0) {
      const empty = doc.createElement("div");
      empty.className = "dlc-sounds-empty";

      const msg = doc.createElement("div");
      msg.textContent = searchQuery.trim()
        ? `No instruments match "${searchQuery.trim()}" in this filter.`
        : "No instruments in this category.";
      empty.appendChild(msg);

      if (activeFamily !== "all" && searchQuery.trim()) {
        const showAllBtn = doc.createElement("button");
        showAllBtn.type = "button";
        showAllBtn.className = "dlc-sounds-empty-btn";
        showAllBtn.textContent = `Search all ${INSTRUMENTS.length} instruments`;
        showAllBtn.addEventListener("click", () => {
          ctx.haptic(8);
          activeFamily = "all";
          updateFamilyPills();
          renderInstrumentList();
        });
        empty.appendChild(showAllBtn);
      } else if (searchQuery.trim()) {
        const resetBtn = doc.createElement("button");
        resetBtn.type = "button";
        resetBtn.className = "dlc-sounds-empty-btn";
        resetBtn.textContent = "Clear search";
        resetBtn.addEventListener("click", () => {
          ctx.haptic(8);
          searchQuery = "";
          searchInput.value = "";
          renderInstrumentList();
          searchInput.focus();
        });
        empty.appendChild(resetBtn);
      }

      listEl.appendChild(empty);
      return;
    }

    const fragment = doc.createDocumentFragment();

    for (const inst of results) {
      const card = doc.createElement("article");
      card.className = "dlc-inst-card";
      card.dataset.instrumentId = inst.id;

      const head = doc.createElement("div");
      head.className = "dlc-inst-head";

      const nameEl = doc.createElement("div");
      nameEl.className = "dlc-inst-name";
      nameEl.textContent = inst.name;

      const familyTag = doc.createElement("span");
      familyTag.className = "dlc-inst-family";
      familyTag.textContent = FAMILY_LABELS[inst.family];

      head.append(nameEl, familyTag);

      const feedbackEl = doc.createElement("div");
      feedbackEl.className = "dlc-inst-feedback";
      feedbackEl.setAttribute("aria-live", "polite");
      feedbackEl.hidden = true;

      const actions = doc.createElement("div");
      actions.className = "dlc-inst-actions";

      const addBtn = doc.createElement("button");
      addBtn.type = "button";
      addBtn.className = "dlc-inst-btn dlc-inst-btn--add";
      addBtn.textContent = "+ Add";
      addBtn.setAttribute("aria-label", `Add ${inst.name}`);
      addBtn.addEventListener("click", () => {
        void handlePickInstrument(inst, "add");
      });

      const swapBtn = doc.createElement("button");
      swapBtn.type = "button";
      swapBtn.className = "dlc-inst-btn dlc-inst-btn--swap";
      swapBtn.textContent = "Swap";
      swapBtn.setAttribute("aria-label", `Swap to ${inst.name}`);
      swapBtn.addEventListener("click", () => {
        void handlePickInstrument(inst, "swap");
      });

      actions.append(addBtn, swapBtn);
      card.append(head, feedbackEl, actions);

      instCards.set(inst.id, { card, feedbackEl, addBtn, swapBtn });
      if (instFeedback.has(inst.id)) {
        applyInstrumentCardFeedback(inst.id);
      }

      fragment.appendChild(card);
    }

    listEl.appendChild(fragment);
  }

  const onSearchInput = (): void => {
    searchQuery = searchInput.value;
    renderInstrumentList();
  };

  const onClearClick = (): void => {
    ctx.haptic(8);
    searchQuery = "";
    searchInput.value = "";
    renderInstrumentList();
    searchInput.focus();
  };

  searchInput.addEventListener("input", onSearchInput);
  clearBtn.addEventListener("click", onClearClick);

  // Initial render
  applyAllDrumKitVisuals();
  renderInstrumentList();

  return {
    update(state: StudioStatePayload): void {
      if (destroyed) return;
      if (state.activeDrumKit !== activeDrumKit) {
        activeDrumKit = state.activeDrumKit;
        applyAllDrumKitVisuals();
      }
    },
    destroy(): void {
      destroyed = true;
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
      searchInput.removeEventListener("input", onSearchInput);
      clearBtn.removeEventListener("click", onClearClick);
      drumKitButtons.clear();
      familyPillButtons.clear();
      instCards.clear();
      kitFeedback.clear();
      instFeedback.clear();
      container.innerHTML = "";
    },
  };
}
