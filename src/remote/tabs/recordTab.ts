import {
  DRUM_KITS,
  FAMILY_LABELS,
  INSTRUMENTS,
  POPULAR_RECORD_INSTRUMENTS,
  getInstrument,
  type InstrumentDefinition,
  type InstrumentFamily,
} from "../../audio/instruments";
import {
  PhoneAudioCapturer,
  uploadTakeWav,
  type CapturedAudioResult,
  type UploadedTake,
} from "../audioCapture";
import type { CommandAck, RemoteContext, StudioStatePayload } from "../protocol";

export type RecordTakeMode = "vocal" | "instrument" | "drums";

export interface RecordTabHandle {
  update(state: StudioStatePayload): void;
  destroy(): void;
}

type BannerTone = "idle" | "recording" | "busy" | "ok" | "error";

interface PendingUploadedTake extends UploadedTake {
  durationSec: number;
}

const STYLE_ID = "dlc-record-tab-styles";

function injectStyles(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.rec-tab {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 12px 14px 28px;
  color: var(--text-primary, #f6f4ff);
  font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif);
  -webkit-tap-highlight-color: transparent;
}
.rec-card {
  background: var(--bg-card, rgba(20, 15, 34, 0.82));
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
  border-radius: 18px;
  padding: 14px;
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
}
.rec-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 18px 14px;
}
.rec-hero-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  font-size: 13px;
  color: var(--text-muted, rgba(246, 244, 255, 0.68));
}
.rec-timer {
  font-variant-numeric: tabular-nums;
  font-size: 28px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: #ffffff;
}
.rec-timer.is-recording {
  color: #ff4d79;
}
.rec-main-btn {
  width: 100%;
  max-width: 320px;
  min-height: 68px;
  border-radius: 999px;
  border: 2px solid rgba(255, 77, 121, 0.65);
  background: linear-gradient(135deg, #ff2e63 0%, #c81d77 100%);
  color: #ffffff;
  font-size: 18px;
  font-weight: 700;
  letter-spacing: 0.02em;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  cursor: pointer;
  touch-action: manipulation;
  box-shadow: 0 8px 26px rgba(255, 46, 99, 0.34);
  transition: transform 0.12s ease, box-shadow 0.15s ease, opacity 0.15s ease;
}
.rec-main-btn:active {
  transform: scale(0.97);
}
.rec-main-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.rec-main-btn.is-recording {
  background: linear-gradient(135deg, #ff512f 0%, #dd2476 100%);
  border-color: #ffffff;
  box-shadow: 0 0 0 4px rgba(255, 77, 121, 0.25), 0 10px 30px rgba(255, 46, 99, 0.5);
}
.rec-dot {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #ffffff;
  flex-shrink: 0;
}
.rec-main-btn.is-recording .rec-dot {
  border-radius: 3px;
  animation: rec-pulse 1s infinite ease-in-out;
}
@keyframes rec-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.55; transform: scale(0.86); }
}
.rec-meter-wrap {
  width: 100%;
  max-width: 320px;
  height: 12px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.1);
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.08);
}
.rec-meter-fill {
  height: 100%;
  width: 0%;
  border-radius: 999px;
  background: linear-gradient(90deg, #00e5ff 0%, #4ade80 55%, #facc15 80%, #ff3b6b 100%);
  transition: width 60ms linear;
}
.rec-status {
  display: flex;
  flex-direction: column;
  gap: 10px;
  border-radius: 14px;
  padding: 12px 14px;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.05);
}
.rec-status[data-tone="recording"] {
  border-color: rgba(255, 77, 121, 0.55);
  background: rgba(255, 46, 99, 0.16);
  color: #ffd7e1;
}
.rec-status[data-tone="busy"] {
  border-color: rgba(0, 229, 255, 0.5);
  background: rgba(0, 229, 255, 0.14);
  color: #d7f9ff;
}
.rec-status[data-tone="ok"] {
  border-color: rgba(74, 222, 128, 0.55);
  background: rgba(34, 197, 94, 0.16);
  color: #dcfce7;
}
.rec-status[data-tone="error"] {
  border-color: rgba(248, 113, 113, 0.65);
  background: rgba(239, 68, 68, 0.18);
  color: #fee2e2;
}
.rec-retry-btn {
  width: 100%;
  min-height: 52px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.35);
  background: linear-gradient(135deg, #f97316 0%, #ef4444 100%);
  color: #ffffff;
  font-size: 16px;
  font-weight: 700;
  cursor: pointer;
  touch-action: manipulation;
}
.rec-section-title {
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-muted, rgba(246, 244, 255, 0.62));
  margin: 0 0 10px;
}
.rec-mode-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}
.rec-choice-btn {
  min-height: 48px;
  padding: 10px 8px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.06);
  color: var(--text-primary, #f6f4ff);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  touch-action: manipulation;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  transition: background 0.12s ease, border-color 0.12s ease, transform 0.1s ease;
}
.rec-choice-btn:active {
  transform: scale(0.97);
}
.rec-choice-btn.is-active {
  border-color: var(--accent-2, #00e5ff);
  background: rgba(0, 229, 255, 0.18);
  color: #ffffff;
  box-shadow: 0 0 0 1px rgba(0, 229, 255, 0.35);
}
.rec-choice-sub {
  font-size: 11px;
  font-weight: 500;
  opacity: 0.72;
}
.rec-picker-panel {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.rec-chip-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
}
.rec-chip-btn {
  min-height: 48px;
  padding: 8px 10px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.13);
  background: rgba(255, 255, 255, 0.05);
  color: #f6f4ff;
  font-size: 13px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  touch-action: manipulation;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rec-chip-btn.is-active {
  border-color: var(--accent, #ff3b9a);
  background: rgba(255, 59, 154, 0.22);
  color: #ffffff;
}
.rec-search-input {
  width: 100%;
  min-height: 48px;
  padding: 10px 14px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(10, 7, 18, 0.75);
  color: #ffffff;
  font-size: 15px;
  box-sizing: border-box;
}
.rec-search-input::placeholder {
  color: rgba(246, 244, 255, 0.45);
}
.rec-select {
  width: 100%;
  min-height: 48px;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(10, 7, 18, 0.85);
  color: #ffffff;
  font-size: 15px;
  box-sizing: border-box;
}
.rec-search-results {
  max-height: 220px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-right: 2px;
  -webkit-overflow-scrolling: touch;
}
.rec-search-item {
  min-height: 48px;
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.04);
  color: #ffffff;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  touch-action: manipulation;
}
.rec-search-item.is-active {
  border-color: var(--accent, #ff3b9a);
  background: rgba(255, 59, 154, 0.22);
}
.rec-search-family {
  font-size: 11px;
  opacity: 0.65;
  font-weight: 500;
}
.rec-post-actions {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid rgba(255, 255, 255, 0.1);
}
.rec-take-badge {
  font-size: 13px;
  color: #a5f3fc;
  font-weight: 600;
}
.rec-action-row {
  display: flex;
  gap: 10px;
}
.rec-send-btn {
  flex: 1;
  min-height: 56px;
  border-radius: 14px;
  border: 1px solid rgba(0, 229, 255, 0.55);
  background: linear-gradient(135deg, #00c6ff 0%, #7c3aed 100%);
  color: #ffffff;
  font-size: 16px;
  font-weight: 700;
  cursor: pointer;
  touch-action: manipulation;
}
.rec-send-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.rec-discard-btn {
  min-height: 56px;
  min-width: 96px;
  padding: 0 14px;
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: rgba(255, 255, 255, 0.08);
  color: #fca5a5;
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
  touch-action: manipulation;
}
.rec-pc-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.rec-pc-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.rec-pc-title {
  font-size: 14px;
  font-weight: 700;
}
.rec-pc-sub {
  font-size: 12px;
  color: var(--text-muted, rgba(246, 244, 255, 0.65));
}
.rec-pc-btn {
  min-height: 48px;
  padding: 10px 14px;
  border-radius: 12px;
  border: 1px solid rgba(168, 85, 247, 0.55);
  background: rgba(139, 92, 246, 0.22);
  color: #ffffff;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
  touch-action: manipulation;
  white-space: nowrap;
}
.rec-pc-btn.is-active {
  border-color: #ff4d79;
  background: rgba(255, 46, 99, 0.28);
}
.rec-hidden {
  display: none !important;
}
`;
  document.head.appendChild(style);
}

function formatTimer(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function getAllMelodicAndCatalogInstruments(): readonly InstrumentDefinition[] {
  return INSTRUMENTS;
}

function getPopularInstruments(): InstrumentDefinition[] {
  const out: InstrumentDefinition[] = [];
  for (const id of POPULAR_RECORD_INSTRUMENTS) {
    const inst = getInstrument(id);
    if (inst) out.push(inst);
  }
  return out;
}

export function mountRecordTab(
  container: HTMLElement,
  ctx: RemoteContext
): RecordTabHandle {
  injectStyles();
  container.innerHTML = "";

  const root = document.createElement("div");
  root.className = "rec-tab";

  // ── State ──
  let mode: RecordTakeMode = "vocal";
  let selectedInstrumentId = POPULAR_RECORD_INSTRUMENTS[0] ?? "grand_piano";
  let selectedDrumKitId = DRUM_KITS[0]?.id ?? "acoustic";
  let searchQuery = "";

  let isBusy = false;
  let pendingUploaded: PendingUploadedTake | null = null;
  let pendingRawCapture: CapturedAudioResult | null = null;
  let timerInterval: ReturnType<typeof setInterval> | null = null;
  let currentStudioState: StudioStatePayload | null = ctx.getState();

  const popularInstruments = getPopularInstruments();
  const allInstruments = getAllMelodicAndCatalogInstruments();

  // ── Hero Recorder Card ──
  const heroCard = document.createElement("section");
  heroCard.className = "rec-card rec-hero";

  const heroMeta = document.createElement("div");
  heroMeta.className = "rec-hero-meta";
  const heroContextLabel = document.createElement("span");
  heroContextLabel.textContent = "Phone Mic · 22kHz Mono WAV";
  const heroKeyBpmLabel = document.createElement("span");
  heroMeta.append(heroContextLabel, heroKeyBpmLabel);

  const timerEl = document.createElement("div");
  timerEl.className = "rec-timer";
  timerEl.textContent = "00:00";

  const recordBtn = document.createElement("button");
  recordBtn.type = "button";
  recordBtn.className = "rec-main-btn";
  const recordDot = document.createElement("span");
  recordDot.className = "rec-dot";
  const recordBtnText = document.createElement("span");
  recordBtnText.textContent = "Tap to Record";
  recordBtn.append(recordDot, recordBtnText);

  const meterWrap = document.createElement("div");
  meterWrap.className = "rec-meter-wrap";
  const meterFill = document.createElement("div");
  meterFill.className = "rec-meter-fill";
  meterWrap.appendChild(meterFill);

  heroCard.append(heroMeta, timerEl, recordBtn, meterWrap);

  // ── Status Banner ──
  const statusBanner = document.createElement("div");
  statusBanner.className = "rec-status";
  statusBanner.dataset.tone = "idle";
  const statusText = document.createElement("div");
  statusText.textContent = "Ready — pick a take mode and tap Record.";
  const retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.className = "rec-retry-btn rec-hidden";
  retryBtn.textContent = "Retry Send";
  statusBanner.append(statusText, retryBtn);

  // ── Mode & Target Selector Card ──
  const modeCard = document.createElement("section");
  modeCard.className = "rec-card";

  const modeTitle = document.createElement("h3");
  modeTitle.className = "rec-section-title";
  modeTitle.textContent = "Take Mode (Before or After Recording)";

  const modeGrid = document.createElement("div");
  modeGrid.className = "rec-mode-grid";

  const modeButtons: Record<RecordTakeMode, HTMLButtonElement> = {
    vocal: createModeButton("Vocal", "Raw voice"),
    instrument: createModeButton("Instrument", "Hum → melody"),
    drums: createModeButton("Drums", "Beatbox → kit"),
  };
  modeGrid.append(modeButtons.vocal, modeButtons.instrument, modeButtons.drums);

  // Instrument Picker Panel
  const instrumentPanel = document.createElement("div");
  instrumentPanel.className = "rec-picker-panel rec-hidden";

  const popularLabel = document.createElement("div");
  popularLabel.className = "rec-section-title";
  popularLabel.textContent = "Popular Instruments";

  const popularGrid = document.createElement("div");
  popularGrid.className = "rec-chip-grid";

  const popularChipButtons = new Map<string, HTMLButtonElement>();
  for (const inst of popularInstruments) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "rec-chip-btn";
    chip.textContent = inst.name;
    chip.addEventListener("click", () => {
      selectedInstrumentId = inst.id;
      ctx.haptic(10);
      syncPickerUI();
    });
    popularChipButtons.set(inst.id, chip);
    popularGrid.appendChild(chip);
  }

  const allInstLabel = document.createElement("div");
  allInstLabel.className = "rec-section-title";
  allInstLabel.textContent = `All ${allInstruments.length} Instruments`;

  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.className = "rec-search-input";
  searchInput.placeholder = `Search all ${allInstruments.length} instruments (e.g. sax, 808, sitar)...`;
  searchInput.autocomplete = "off";
  searchInput.spellcheck = false;

  const instrumentSelect = document.createElement("select");
  instrumentSelect.className = "rec-select";
  instrumentSelect.setAttribute("aria-label", "Choose instrument");
  populateInstrumentSelect(instrumentSelect, allInstruments);
  instrumentSelect.value = selectedInstrumentId;
  instrumentSelect.addEventListener("change", () => {
    selectedInstrumentId = instrumentSelect.value;
    ctx.haptic(10);
    syncPickerUI();
  });

  const searchResults = document.createElement("div");
  searchResults.className = "rec-search-results rec-hidden";

  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value.trim().toLowerCase();
    renderSearchResults();
  });

  instrumentPanel.append(
    popularLabel,
    popularGrid,
    allInstLabel,
    searchInput,
    searchResults,
    instrumentSelect
  );

  // Drum Kit Picker Panel
  const drumsPanel = document.createElement("div");
  drumsPanel.className = "rec-picker-panel rec-hidden";

  const drumsLabel = document.createElement("div");
  drumsLabel.className = "rec-section-title";
  drumsLabel.textContent = `Drum Kit (${DRUM_KITS.length} kits)`;

  const drumsGrid = document.createElement("div");
  drumsGrid.className = "rec-chip-grid";

  const drumKitButtons = new Map<string, HTMLButtonElement>();
  for (const kit of DRUM_KITS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "rec-chip-btn";
    btn.textContent = kit.name;
    btn.addEventListener("click", () => {
      selectedDrumKitId = kit.id;
      ctx.haptic(10);
      syncPickerUI();
    });
    drumKitButtons.set(kit.id, btn);
    drumsGrid.appendChild(btn);
  }
  drumsPanel.append(drumsLabel, drumsGrid);

  // Post-record Action Bar (Send / Discard)
  const postActions = document.createElement("div");
  postActions.className = "rec-post-actions rec-hidden";

  const takeBadge = document.createElement("div");
  takeBadge.className = "rec-take-badge";

  const actionRow = document.createElement("div");
  actionRow.className = "rec-action-row";

  const sendBtn = document.createElement("button");
  sendBtn.type = "button";
  sendBtn.className = "rec-send-btn";
  sendBtn.textContent = "Send Vocal to Studio";

  const discardBtn = document.createElement("button");
  discardBtn.type = "button";
  discardBtn.className = "rec-discard-btn";
  discardBtn.textContent = "Discard";

  actionRow.append(sendBtn, discardBtn);
  postActions.append(takeBadge, actionRow);

  modeCard.append(modeTitle, modeGrid, instrumentPanel, drumsPanel, postActions);

  // ── Studio PC Mic Compact Card ──
  const pcCard = document.createElement("section");
  pcCard.className = "rec-card rec-pc-card";

  const pcInfo = document.createElement("div");
  pcInfo.className = "rec-pc-info";
  const pcTitle = document.createElement("div");
  pcTitle.className = "rec-pc-title";
  pcTitle.textContent = "Studio PC Mic";
  const pcSub = document.createElement("div");
  pcSub.className = "rec-pc-sub";
  pcSub.textContent = "1-bar count-in + 4-bar BPM-synced vocal";
  pcInfo.append(pcTitle, pcSub);

  const pcRecordBtn = document.createElement("button");
  pcRecordBtn.type = "button";
  pcRecordBtn.className = "rec-pc-btn";
  pcRecordBtn.textContent = "4-Bar Vocal";
  pcCard.append(pcInfo, pcRecordBtn);

  root.append(heroCard, statusBanner, modeCard, pcCard);
  container.appendChild(root);

  // ── Audio Capturer ──
  const capturer = new PhoneAudioCapturer({
    onLevel: (rms: number) => {
      // Scale RMS perceptually into [0..100%]
      const pct = Math.min(100, Math.round(Math.pow(Math.min(1, rms * 3.8), 0.7) * 100));
      meterFill.style.width = `${pct}%`;
    },
  });

  // ── Helpers ──
  function setBanner(message: string, tone: BannerTone, showRetry = false): void {
    statusBanner.dataset.tone = tone;
    statusText.textContent = message;
    retryBtn.classList.toggle("rec-hidden", !showRetry);
    if (showRetry) {
      retryBtn.textContent = pendingUploaded ? "Retry Send" : "Retry Upload & Send";
    }
  }

  function getSelectedInstrumentName(): string {
    return getInstrument(selectedInstrumentId)?.name ?? selectedInstrumentId;
  }

  function getSelectedDrumKitName(): string {
    return DRUM_KITS.find((k) => k.id === selectedDrumKitId)?.name ?? selectedDrumKitId;
  }

  function syncPickerUI(): void {
    for (const key of ["vocal", "instrument", "drums"] as const) {
      modeButtons[key].classList.toggle("is-active", mode === key);
    }
    instrumentPanel.classList.toggle("rec-hidden", mode !== "instrument");
    drumsPanel.classList.toggle("rec-hidden", mode !== "drums");

    for (const [id, chip] of popularChipButtons.entries()) {
      chip.classList.toggle("is-active", id === selectedInstrumentId);
    }
    if (instrumentSelect.value !== selectedInstrumentId) {
      instrumentSelect.value = selectedInstrumentId;
    }
    for (const [id, btn] of drumKitButtons.entries()) {
      btn.classList.toggle("is-active", id === selectedDrumKitId);
    }
    renderSearchResults();
    syncPostActionsUI();
  }

  function renderSearchResults(): void {
    if (!searchQuery) {
      searchResults.classList.add("rec-hidden");
      searchResults.innerHTML = "";
      return;
    }

    const matches = allInstruments.filter((inst) => {
      if (inst.name.toLowerCase().includes(searchQuery)) return true;
      if (inst.id.toLowerCase().includes(searchQuery)) return true;
      const fam = FAMILY_LABELS[inst.family].toLowerCase();
      if (fam.includes(searchQuery)) return true;
      return inst.synonyms.some((syn) => syn.toLowerCase().includes(searchQuery));
    });

    searchResults.classList.remove("rec-hidden");
    searchResults.innerHTML = "";

    if (matches.length === 0) {
      const empty = document.createElement("div");
      empty.className = "rec-pc-sub";
      empty.textContent = `No instruments match "${searchInput.value.trim()}".`;
      searchResults.appendChild(empty);
      return;
    }

    for (const inst of matches.slice(0, 40)) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "rec-search-item";
      if (inst.id === selectedInstrumentId) {
        item.classList.add("is-active");
      }
      const nameSpan = document.createElement("span");
      nameSpan.textContent = inst.name;
      const famSpan = document.createElement("span");
      famSpan.className = "rec-search-family";
      famSpan.textContent = FAMILY_LABELS[inst.family];
      item.append(nameSpan, famSpan);
      item.addEventListener("click", () => {
        selectedInstrumentId = inst.id;
        ctx.haptic(10);
        syncPickerUI();
      });
      searchResults.appendChild(item);
    }
  }

  function syncPostActionsUI(): void {
    const hasTake = Boolean(pendingUploaded || pendingRawCapture);
    postActions.classList.toggle("rec-hidden", !hasTake || capturer.isRecording());

    if (pendingUploaded) {
      takeBadge.textContent = `Uploaded: ${pendingUploaded.filename} (${pendingUploaded.durationSec.toFixed(1)}s)`;
    } else if (pendingRawCapture) {
      takeBadge.textContent = `Captured (${pendingRawCapture.durationSec.toFixed(1)}s) — ready to upload`;
    }

    if (mode === "vocal") {
      sendBtn.textContent = "Send Vocal to Studio";
    } else if (mode === "instrument") {
      sendBtn.textContent = `Send as ${getSelectedInstrumentName()}`;
    } else {
      sendBtn.textContent = `Send as ${getSelectedDrumKitName()}`;
    }

    sendBtn.disabled = isBusy;
    discardBtn.disabled = isBusy;
    recordBtn.disabled = isBusy;
  }

  function clearTimer(): void {
    if (timerInterval !== null) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
  }

  function updateStudioMeta(state: StudioStatePayload | null): void {
    currentStudioState = state;
    if (!state) {
      heroKeyBpmLabel.textContent = "";
      return;
    }
    heroKeyBpmLabel.textContent = `${state.bpm} BPM · ${state.key}`;
    pcRecordBtn.classList.toggle("is-active", Boolean(state.vocalRecording));
    pcRecordBtn.textContent = state.vocalRecording ? "Recording..." : "4-Bar Vocal";
  }

  async function sendUploadedTakeToStudio(uploaded: PendingUploadedTake): Promise<void> {
    isBusy = true;
    syncPostActionsUI();

    const onProgress = (ack: CommandAck): void => {
      const msg = ack.message?.trim() || "Analyzing in Studio...";
      setBanner(msg, "busy", false);
    };

    try {
      let ack: CommandAck;
      if (mode === "vocal") {
        setBanner("Sending vocal take to Studio...", "busy", false);
        ack = await ctx.transport.sendCommand(
          "add-recorded-vocal",
          {
            index: uploaded.index,
            manifestUrl: uploaded.manifestUrl,
            durationSec: uploaded.durationSec,
          },
          { timeoutMs: 30000, onProgress }
        );
      } else if (mode === "instrument") {
        setBanner("Analyzing in Studio...", "busy", false);
        ack = await ctx.transport.sendCommand(
          "add-recorded-instrument",
          {
            index: uploaded.index,
            manifestUrl: uploaded.manifestUrl,
            sound: selectedInstrumentId,
          },
          { timeoutMs: 45000, onProgress }
        );
      } else {
        setBanner("Analyzing in Studio...", "busy", false);
        ack = await ctx.transport.sendCommand(
          "add-recorded-drums",
          {
            index: uploaded.index,
            manifestUrl: uploaded.manifestUrl,
            kit: selectedDrumKitId,
          },
          { timeoutMs: 45000, onProgress }
        );
      }

      if (ack.status === "error") {
        const errMsg = ack.message?.trim() || "Studio could not process this take.";
        setBanner(errMsg, "error", true);
        ctx.showToast(errMsg, "error");
        ctx.haptic([30, 50, 30]);
        return;
      }

      const confirmMsg = ack.message?.trim() || "Queued — lands next bar!";
      pendingUploaded = null;
      pendingRawCapture = null;
      setBanner(confirmMsg, "ok", false);
      ctx.showToast(confirmMsg, "ok");
      ctx.haptic([18, 36, 22]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setBanner(`Send failed: ${msg}`, "error", true);
      ctx.showToast("Send failed — tap Retry Send", "error");
      ctx.haptic([30, 50, 30]);
    } finally {
      isBusy = false;
      syncPostActionsUI();
    }
  }

  async function uploadCapturedAudio(captured: CapturedAudioResult): Promise<PendingUploadedTake | null> {
    isBusy = true;
    syncPostActionsUI();
    setBanner("Uploading take...", "busy", false);

    try {
      const uploaded = await uploadTakeWav(captured.wavBlob, 2);
      pendingUploaded = {
        ...uploaded,
        durationSec: captured.durationSec,
      };
      pendingRawCapture = null;
      setBanner(
        `Take uploaded (${uploaded.filename}). Pick mode & tap Send to Studio.`,
        "idle",
        false
      );
      ctx.haptic(15);
      return pendingUploaded;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setBanner(msg, "error", true);
      ctx.showToast("Upload failed — tap Retry", "error");
      ctx.haptic([30, 50, 30]);
      return null;
    } finally {
      isBusy = false;
      syncPostActionsUI();
    }
  }

  async function startRecording(): Promise<void> {
    if (isBusy || capturer.isRecording()) return;
    pendingUploaded = null;
    pendingRawCapture = null;
    syncPostActionsUI();

    try {
      setBanner("Requesting microphone...", "busy", false);
      await capturer.start();
      ctx.haptic(20);

      recordBtn.classList.add("is-recording");
      recordBtnText.textContent = "Stop Recording";
      timerEl.classList.add("is-recording");
      timerEl.textContent = "00:00";
      setBanner("Recording...", "recording", false);

      clearTimer();
      timerInterval = setInterval(() => {
        timerEl.textContent = formatTimer(capturer.getDurationSec());
      }, 150);
    } catch (err) {
      clearTimer();
      recordBtn.classList.remove("is-recording");
      recordBtnText.textContent = "Tap to Record";
      timerEl.classList.remove("is-recording");
      meterFill.style.width = "0%";
      isBusy = false;
      syncPostActionsUI();
      const msg = err instanceof Error ? err.message : String(err);
      setBanner(msg, "error", false);
      ctx.showToast(msg, "error");
      ctx.haptic([30, 40, 30]);
    }
  }

  async function stopRecording(): Promise<void> {
    if (!capturer.isRecording()) return;
    clearTimer();
    recordBtn.classList.remove("is-recording");
    recordBtnText.textContent = "Tap to Record";
    timerEl.classList.remove("is-recording");
    meterFill.style.width = "0%";

    isBusy = true;
    syncPostActionsUI();
    setBanner("Encoding WAV...", "busy", false);
    ctx.haptic(15);

    try {
      const captured = await capturer.stop();
      timerEl.textContent = formatTimer(captured.durationSec);
      pendingRawCapture = captured;
      await uploadCapturedAudio(captured);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setBanner(msg, "error", false);
      ctx.showToast(msg, "error");
      isBusy = false;
      syncPostActionsUI();
    }
  }

  // ── Event Wiring ──
  recordBtn.addEventListener("click", () => {
    if (capturer.isRecording()) {
      void stopRecording();
    } else {
      void startRecording();
    }
  });

  modeButtons.vocal.addEventListener("click", () => {
    mode = "vocal";
    ctx.haptic(10);
    syncPickerUI();
  });
  modeButtons.instrument.addEventListener("click", () => {
    mode = "instrument";
    ctx.haptic(10);
    syncPickerUI();
  });
  modeButtons.drums.addEventListener("click", () => {
    mode = "drums";
    ctx.haptic(10);
    syncPickerUI();
  });

  sendBtn.addEventListener("click", async () => {
    if (isBusy) return;
    ctx.haptic(15);
    if (pendingUploaded) {
      await sendUploadedTakeToStudio(pendingUploaded);
      return;
    }
    if (pendingRawCapture) {
      const uploaded = await uploadCapturedAudio(pendingRawCapture);
      if (uploaded) {
        await sendUploadedTakeToStudio(uploaded);
      }
    }
  });

  retryBtn.addEventListener("click", async () => {
    if (isBusy) return;
    ctx.haptic(15);
    if (pendingUploaded) {
      await sendUploadedTakeToStudio(pendingUploaded);
      return;
    }
    if (pendingRawCapture) {
      const uploaded = await uploadCapturedAudio(pendingRawCapture);
      if (uploaded) {
        await sendUploadedTakeToStudio(uploaded);
      }
    }
  });

  discardBtn.addEventListener("click", () => {
    if (isBusy) return;
    pendingUploaded = null;
    pendingRawCapture = null;
    timerEl.textContent = "00:00";
    setBanner("Take discarded. Ready to record.", "idle", false);
    ctx.haptic(10);
    syncPickerUI();
  });

  pcRecordBtn.addEventListener("click", async () => {
    if (isBusy) return;
    ctx.haptic(15);
    setBanner("Triggering 4-bar vocal count-in on Studio PC...", "busy", false);
    try {
      const ack = await ctx.transport.sendCommand(
        "record-vocal-bars",
        { bars: 4, countInBars: 1 },
        {
          bars: 4,
          countInBars: 1,
          timeoutMs: 15000,
          onProgress: (progressAck) => {
            setBanner(progressAck.message?.trim() || "Studio PC recording...", "recording", false);
          },
        }
      );
      if (ack.status === "error") {
        const errMsg = ack.message?.trim() || "Studio PC mic recording failed.";
        setBanner(errMsg, "error", false);
        ctx.showToast(errMsg, "error");
      } else {
        const okMsg = ack.message?.trim() || "Studio PC 4-bar vocal count-in started!";
        setBanner(okMsg, "ok", false);
        ctx.showToast(okMsg, "ok");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setBanner(`Studio PC mic error: ${msg}`, "error", false);
      ctx.showToast("Could not reach Studio PC mic", "error");
    }
  });

  // Initial render
  updateStudioMeta(currentStudioState);
  syncPickerUI();

  return {
    update(state: StudioStatePayload): void {
      updateStudioMeta(state);
    },
    destroy(): void {
      clearTimer();
      capturer.destroy();
      container.innerHTML = "";
    },
  };
}

function createModeButton(title: string, subtitle: string): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "rec-choice-btn";
  const main = document.createElement("span");
  main.textContent = title;
  const sub = document.createElement("span");
  sub.className = "rec-choice-sub";
  sub.textContent = subtitle;
  btn.append(main, sub);
  return btn;
}

function populateInstrumentSelect(
  select: HTMLSelectElement,
  instruments: readonly InstrumentDefinition[]
): void {
  const byFamily = new Map<InstrumentFamily, InstrumentDefinition[]>();
  for (const inst of instruments) {
    const list = byFamily.get(inst.family);
    if (list) {
      list.push(inst);
    } else {
      byFamily.set(inst.family, [inst]);
    }
  }

  for (const family of Object.keys(FAMILY_LABELS) as InstrumentFamily[]) {
    const list = byFamily.get(family);
    if (!list || list.length === 0) continue;
    const group = document.createElement("optgroup");
    group.label = FAMILY_LABELS[family];
    for (const inst of list) {
      const opt = document.createElement("option");
      opt.value = inst.id;
      opt.textContent = inst.name;
      group.appendChild(opt);
    }
    select.appendChild(group);
  }
}
