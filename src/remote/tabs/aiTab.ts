import type { AiMode } from "../../state/aiMode";
import type {
  CommandAck,
  RemoteContext,
  StudioStatePayload,
} from "../protocol";
import {
  createVoicePrompter,
  type VoicePrompter,
  type VoicePrompterMode,
  type VoicePrompterState,
} from "../voicePrompt";

export type SingVoice = "female" | "male";

export interface SingCommandPayload {
  lyrics: string;
  voice: SingVoice;
  hint: string;
}

export interface BackendDisplayInfo {
  label: string;
  quotaBadge: string | null;
  sublabel: string;
  isAntigravity: boolean;
}

export interface AiModeDisplayInfo {
  label: string;
  shortLabel: string;
  description: string;
  isCreative: boolean;
}

export const SING_TIMEOUT_MS = 45_000;

export const QUICK_VIBE_CHIPS: readonly string[] = [
  "Funky bassline",
  "Add tenor sax",
  "Build tension",
  "Drop it",
  "Strip to drums",
  "Chill breakdown",
  "Switch to 808s",
  "More energy",
] as const;

export function formatBackendDisplay(
  state: Pick<StudioStatePayload, "backend" | "agyQuotaPct" | "agyAvailable">
): BackendDisplayInfo {
  const isAntigravity = state.backend === "antigravity";
  if (isAntigravity) {
    const hasQuota =
      typeof state.agyQuotaPct === "number" && Number.isFinite(state.agyQuotaPct);
    const pct = hasQuota ? Math.max(0, Math.min(100, Math.round(state.agyQuotaPct!))) : null;
    const quotaBadge = pct !== null ? `${pct}%` : null;
    return {
      label: quotaBadge ? `Antigravity (${quotaBadge})` : "Antigravity",
      quotaBadge,
      sublabel: state.agyAvailable === false ? "OAuth offline" : "OAuth quota",
      isAntigravity: true,
    };
  }
  return {
    label: "Claude",
    quotaBadge: null,
    sublabel: "Subscription CLI",
    isAntigravity: false,
  };
}

export function formatAiModeDisplay(aiMode: AiMode | undefined): AiModeDisplayInfo {
  if (aiMode === "creative") {
    return {
      label: "Creative (AI)",
      shortLabel: "Creative",
      description: "Full AI composition",
      isCreative: true,
    };
  }
  return {
    label: "Direct (Fast)",
    shortLabel: "Direct",
    description: "Instant local edits",
    isCreative: false,
  };
}

export function formatVibeCommandPayload(
  rawText: string
): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter a prompt or tap a vibe chip first." };
  }
  return { ok: true, value: trimmed };
}

export function validateAndFormatSingPayload(input: {
  lyrics: string;
  voice: SingVoice;
  hint?: string;
}): { ok: true; payload: SingCommandPayload } | { ok: false; error: string } {
  const lyrics = input.lyrics.trim();
  if (!lyrics) {
    return { ok: false, error: "Enter lyrics to sing before tapping Sing Lyrics." };
  }
  const voice: SingVoice = input.voice === "male" ? "male" : "female";
  const hint = (input.hint ?? "").trim();
  return {
    ok: true,
    payload: { lyrics, voice, hint },
  };
}

const STYLE_ID = "disco-remote-ai-tab-styles";

function ensureAiTabStyles(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
    .ai-tab {
      display: flex;
      flex-direction: column;
      gap: 14px;
      padding-bottom: 24px;
      color: #f6f3ff;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }

    .ai-controls-bar {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }

    .ai-pill-btn {
      min-height: 54px;
      padding: 10px 12px;
      border-radius: 16px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(255, 255, 255, 0.06);
      color: #f6f3ff;
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      justify-content: center;
      gap: 2px;
      text-align: left;
      cursor: pointer;
      touch-action: manipulation;
      -webkit-tap-highlight-color: transparent;
      transition: transform 0.12s ease, border-color 0.16s ease, background 0.16s ease;
    }
    .ai-pill-btn:active {
      transform: scale(0.97);
    }
    .ai-pill-btn.is-accent-cyan {
      border-color: rgba(0, 229, 255, 0.45);
      background: linear-gradient(135deg, rgba(0, 229, 255, 0.16), rgba(106, 61, 255, 0.16));
    }
    .ai-pill-btn.is-accent-magenta {
      border-color: rgba(255, 59, 154, 0.45);
      background: linear-gradient(135deg, rgba(255, 59, 154, 0.18), rgba(106, 61, 255, 0.16));
    }
    .ai-pill-kicker {
      font-size: 11px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: rgba(246, 243, 255, 0.62);
      font-weight: 600;
    }
    .ai-pill-value {
      font-size: 15px;
      font-weight: 700;
      color: #ffffff;
      line-height: 1.2;
    }
    .ai-pill-sub {
      font-size: 11px;
      color: rgba(246, 243, 255, 0.72);
    }

    .ai-card {
      border-radius: 18px;
      padding: 14px;
      background: rgba(20, 15, 34, 0.82);
      border: 1px solid rgba(255, 255, 255, 0.1);
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .ai-card-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .ai-card-title {
      margin: 0;
      font-size: 14px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: rgba(246, 243, 255, 0.88);
    }

    .ai-edit-toggle {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: rgba(246, 243, 255, 0.8);
      padding: 6px 10px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.12);
      cursor: pointer;
      user-select: none;
      touch-action: manipulation;
    }
    .ai-edit-toggle input {
      accent-color: #ff3b9a;
      width: 16px;
      height: 16px;
      margin: 0;
    }

    .ai-voice-btn {
      width: 100%;
      min-height: 64px;
      padding: 14px 18px;
      border-radius: 18px;
      border: 1px solid rgba(255, 59, 154, 0.45);
      background: linear-gradient(135deg, rgba(255, 59, 154, 0.24), rgba(106, 61, 255, 0.28));
      color: #ffffff;
      font-size: 17px;
      font-weight: 700;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      cursor: pointer;
      touch-action: manipulation;
      -webkit-tap-highlight-color: transparent;
      transition: transform 0.12s ease, box-shadow 0.2s ease, background 0.2s ease;
    }
    .ai-voice-btn:active {
      transform: scale(0.98);
    }
    .ai-voice-btn.is-listening {
      background: linear-gradient(135deg, #ff3b9a, #b81d7a);
      border-color: #ff7ac0;
      animation: ai-magenta-pulse 1.3s ease-in-out infinite;
    }
    .ai-voice-btn.is-transcribing {
      background: linear-gradient(135deg, rgba(0, 229, 255, 0.28), rgba(106, 61, 255, 0.35));
      border-color: rgba(0, 229, 255, 0.6);
    }

    @keyframes ai-magenta-pulse {
      0%, 100% {
        box-shadow: 0 0 0 0 rgba(255, 59, 154, 0.65), 0 4px 18px rgba(255, 59, 154, 0.35);
      }
      50% {
        box-shadow: 0 0 0 12px rgba(255, 59, 154, 0), 0 4px 24px rgba(255, 59, 154, 0.6);
      }
    }

    .ai-interim-box {
      min-height: 22px;
      padding: 8px 12px;
      border-radius: 12px;
      background: rgba(255, 255, 255, 0.04);
      border: 1px dashed rgba(255, 255, 255, 0.12);
      font-size: 14px;
      color: rgba(246, 243, 255, 0.85);
      line-height: 1.4;
      word-break: break-word;
    }
    .ai-interim-box.is-empty {
      color: rgba(246, 243, 255, 0.48);
    }
    .ai-interim-box.is-error {
      border-color: rgba(255, 92, 122, 0.55);
      background: rgba(255, 59, 92, 0.12);
      color: #ffb4c2;
    }

    .ai-textarea,
    .ai-input {
      width: 100%;
      box-sizing: border-box;
      border-radius: 14px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: rgba(8, 6, 16, 0.85);
      color: #ffffff;
      font-size: 16px;
      line-height: 1.45;
      padding: 12px 14px;
      font-family: inherit;
      outline: none;
      transition: border-color 0.16s ease;
    }
    .ai-textarea {
      min-height: 84px;
      resize: vertical;
    }
    .ai-textarea:focus,
    .ai-input:focus {
      border-color: #00e5ff;
    }
    .ai-textarea::placeholder,
    .ai-input::placeholder {
      color: rgba(246, 243, 255, 0.42);
    }

    .ai-primary-btn {
      width: 100%;
      min-height: 52px;
      padding: 12px 16px;
      border-radius: 14px;
      border: none;
      background: linear-gradient(135deg, #00e5ff, #6a3dff);
      color: #070412;
      font-size: 16px;
      font-weight: 800;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      cursor: pointer;
      touch-action: manipulation;
      -webkit-tap-highlight-color: transparent;
      transition: transform 0.12s ease, opacity 0.16s ease;
    }
    .ai-primary-btn:active {
      transform: scale(0.98);
    }
    .ai-primary-btn:disabled {
      opacity: 0.65;
      cursor: default;
    }

    .ai-sing-btn {
      width: 100%;
      min-height: 56px;
      padding: 14px 16px;
      border-radius: 16px;
      border: none;
      background: linear-gradient(135deg, #ff3b9a, #7c3dff);
      color: #ffffff;
      font-size: 16px;
      font-weight: 800;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      cursor: pointer;
      touch-action: manipulation;
      -webkit-tap-highlight-color: transparent;
      transition: transform 0.12s ease, opacity 0.16s ease;
    }
    .ai-sing-btn:active {
      transform: scale(0.98);
    }
    .ai-sing-btn:disabled {
      opacity: 0.68;
      cursor: default;
    }

    .ai-spinner {
      width: 18px;
      height: 18px;
      border-radius: 50%;
      border: 2.5px solid rgba(255, 255, 255, 0.3);
      border-top-color: currentColor;
      animation: ai-spin 0.75s linear infinite;
      display: inline-block;
      flex-shrink: 0;
    }
    .ai-spinner[hidden] {
      display: none;
    }
    @keyframes ai-spin {
      to { transform: rotate(360deg); }
    }

    .ai-chips-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .ai-chip-btn {
      min-height: 48px;
      padding: 10px 12px;
      border-radius: 14px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(255, 255, 255, 0.06);
      color: #f6f3ff;
      font-size: 14px;
      font-weight: 600;
      text-align: center;
      cursor: pointer;
      touch-action: manipulation;
      -webkit-tap-highlight-color: transparent;
      transition: background 0.15s ease, border-color 0.15s ease, transform 0.1s ease;
    }
    .ai-chip-btn:active {
      transform: scale(0.97);
      background: rgba(0, 229, 255, 0.18);
      border-color: rgba(0, 229, 255, 0.5);
    }
    .ai-chip-btn:disabled {
      opacity: 0.55;
    }

    .ai-response-box {
      padding: 10px 12px;
      border-radius: 12px;
      background: rgba(0, 229, 255, 0.06);
      border: 1px solid rgba(0, 229, 255, 0.2);
      font-size: 13px;
      line-height: 1.45;
      color: rgba(246, 243, 255, 0.9);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .ai-response-kicker {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: #00e5ff;
      font-weight: 700;
    }

    .ai-segmented {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
      padding: 4px;
      border-radius: 16px;
      background: rgba(8, 6, 16, 0.72);
      border: 1px solid rgba(255, 255, 255, 0.12);
    }
    .ai-seg-btn {
      min-height: 48px;
      border-radius: 12px;
      border: 1px solid transparent;
      background: transparent;
      color: rgba(246, 243, 255, 0.72);
      font-size: 15px;
      font-weight: 700;
      cursor: pointer;
      touch-action: manipulation;
      -webkit-tap-highlight-color: transparent;
      transition: background 0.16s ease, color 0.16s ease, border-color 0.16s ease;
    }
    .ai-seg-btn.is-active {
      background: linear-gradient(135deg, rgba(255, 59, 154, 0.28), rgba(106, 61, 255, 0.34));
      border-color: rgba(255, 59, 154, 0.55);
      color: #ffffff;
    }

    .ai-sing-status {
      padding: 9px 12px;
      border-radius: 12px;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(255, 255, 255, 0.1);
      font-size: 13px;
      color: rgba(246, 243, 255, 0.85);
      line-height: 1.4;
    }
    .ai-sing-status.is-error {
      border-color: rgba(255, 92, 122, 0.55);
      background: rgba(255, 59, 92, 0.12);
      color: #ffb4c2;
    }
    .ai-sing-status.is-busy {
      border-color: rgba(255, 59, 154, 0.5);
      background: rgba(255, 59, 154, 0.12);
      color: #ffd0e8;
    }
  `;
  document.head.appendChild(style);
}

export function mountAiTab(
  container: HTMLElement,
  ctx: RemoteContext
): { update(state: StudioStatePayload): void; destroy(): void } {
  ensureAiTabStyles();

  let currentState: StudioStatePayload | null = ctx.getState();
  let selectedVoice: SingVoice = "female";
  let editBeforeSend = false;
  let localAiBusy = false;
  let localSingBusy = false;
  let lastResponseText = "";
  let singProgressText = "";
  let singErrorText = "";
  let destroyed = false;

  const root = document.createElement("div");
  root.className = "ai-tab";

  // ── 1. AI Controls Bar ───────────────────────────────────────────────────────
  const controlsBar = document.createElement("div");
  controlsBar.className = "ai-controls-bar";

  const backendBtn = document.createElement("button");
  backendBtn.type = "button";
  backendBtn.className = "ai-pill-btn is-accent-cyan";
  backendBtn.dataset.testid = "backend-toggle";

  const backendKicker = document.createElement("span");
  backendKicker.className = "ai-pill-kicker";
  backendKicker.textContent = "AI Backend";
  const backendValue = document.createElement("span");
  backendValue.className = "ai-pill-value";
  const backendSub = document.createElement("span");
  backendSub.className = "ai-pill-sub";
  backendBtn.append(backendKicker, backendValue, backendSub);

  const modeBtn = document.createElement("button");
  modeBtn.type = "button";
  modeBtn.className = "ai-pill-btn is-accent-magenta";
  modeBtn.dataset.testid = "mode-toggle";

  const modeKicker = document.createElement("span");
  modeKicker.className = "ai-pill-kicker";
  modeKicker.textContent = "Edit Mode";
  const modeValue = document.createElement("span");
  modeValue.className = "ai-pill-value";
  const modeSub = document.createElement("span");
  modeSub.className = "ai-pill-sub";
  modeBtn.append(modeKicker, modeValue, modeSub);

  controlsBar.append(backendBtn, modeBtn);

  // ── 2. Voice Prompt Card ─────────────────────────────────────────────────────
  const voiceCard = document.createElement("section");
  voiceCard.className = "ai-card";

  const voiceHeader = document.createElement("div");
  voiceHeader.className = "ai-card-header";
  const voiceTitle = document.createElement("h3");
  voiceTitle.className = "ai-card-title";
  voiceTitle.textContent = "Voice Prompt";

  const editToggleLabel = document.createElement("label");
  editToggleLabel.className = "ai-edit-toggle";
  const editToggleInput = document.createElement("input");
  editToggleInput.type = "checkbox";
  editToggleInput.checked = editBeforeSend;
  const editToggleText = document.createElement("span");
  editToggleText.textContent = "Edit before send";
  editToggleLabel.append(editToggleInput, editToggleText);
  voiceHeader.append(voiceTitle, editToggleLabel);

  const voiceBtn = document.createElement("button");
  voiceBtn.type = "button";
  voiceBtn.className = "ai-voice-btn";
  voiceBtn.dataset.testid = "voice-prompt-btn";
  const voiceBtnIcon = document.createElement("span");
  voiceBtnIcon.setAttribute("aria-hidden", "true");
  voiceBtnIcon.textContent = "🎙";
  const voiceBtnLabel = document.createElement("span");
  voiceBtnLabel.textContent = "Tap to Speak";
  voiceBtn.append(voiceBtnIcon, voiceBtnLabel);

  const interimBox = document.createElement("div");
  interimBox.className = "ai-interim-box is-empty";
  interimBox.setAttribute("aria-live", "polite");
  interimBox.textContent = "Tap to speak a vibe, instrument change, or section command.";

  voiceCard.append(voiceHeader, voiceBtn, interimBox);

  // ── 3. Text Prompt Card ──────────────────────────────────────────────────────
  const textCard = document.createElement("section");
  textCard.className = "ai-card";

  const textHeader = document.createElement("div");
  textHeader.className = "ai-card-header";
  const textTitle = document.createElement("h3");
  textTitle.className = "ai-card-title";
  textTitle.textContent = "Text Prompt";
  textHeader.append(textTitle);

  const promptTextarea = document.createElement("textarea");
  promptTextarea.className = "ai-textarea";
  promptTextarea.rows = 3;
  promptTextarea.placeholder = "Describe a vibe, instrument, drop, or arrangement change…";
  promptTextarea.setAttribute("aria-label", "AI music prompt");

  const sendPromptBtn = document.createElement("button");
  sendPromptBtn.type = "button";
  sendPromptBtn.className = "ai-primary-btn";
  sendPromptBtn.dataset.testid = "send-prompt-btn";
  const sendSpinner = document.createElement("span");
  sendSpinner.className = "ai-spinner";
  sendSpinner.hidden = true;
  const sendBtnLabel = document.createElement("span");
  sendBtnLabel.textContent = "Send Prompt";
  sendPromptBtn.append(sendSpinner, sendBtnLabel);

  const chipsGrid = document.createElement("div");
  chipsGrid.className = "ai-chips-grid";
  const chipButtons: HTMLButtonElement[] = [];
  for (const chipText of QUICK_VIBE_CHIPS) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "ai-chip-btn";
    chip.textContent = chipText;
    chip.addEventListener("click", () => {
      void sendVibePrompt(chipText);
    });
    chipButtons.push(chip);
    chipsGrid.append(chip);
  }

  const responseBox = document.createElement("div");
  responseBox.className = "ai-response-box";
  responseBox.hidden = true;
  const responseKicker = document.createElement("span");
  responseKicker.className = "ai-response-kicker";
  responseKicker.textContent = "Last AI Response";
  const responseTextEl = document.createElement("div");
  responseBox.append(responseKicker, responseTextEl);

  textCard.append(textHeader, promptTextarea, sendPromptBtn, chipsGrid, responseBox);

  // ── 4. Sing (Local Voice) Card ───────────────────────────────────────────────
  const singCard = document.createElement("section");
  singCard.className = "ai-card";

  const singHeader = document.createElement("div");
  singHeader.className = "ai-card-header";
  const singTitle = document.createElement("h3");
  singTitle.className = "ai-card-title";
  singTitle.textContent = "Sing (Local Voice)";
  singHeader.append(singTitle);

  const lyricsTextarea = document.createElement("textarea");
  lyricsTextarea.className = "ai-textarea";
  lyricsTextarea.rows = 3;
  lyricsTextarea.placeholder = "Type lyrics for SoulX-Singer to sing in key…";
  lyricsTextarea.setAttribute("aria-label", "Lyrics to sing");

  const voiceSeg = document.createElement("div");
  voiceSeg.className = "ai-segmented";
  voiceSeg.setAttribute("role", "group");
  voiceSeg.setAttribute("aria-label", "Singer voice");

  const femaleBtn = document.createElement("button");
  femaleBtn.type = "button";
  femaleBtn.className = "ai-seg-btn is-active";
  femaleBtn.textContent = "Female";
  femaleBtn.setAttribute("aria-pressed", "true");

  const maleBtn = document.createElement("button");
  maleBtn.type = "button";
  maleBtn.className = "ai-seg-btn";
  maleBtn.textContent = "Male";
  maleBtn.setAttribute("aria-pressed", "false");

  voiceSeg.append(femaleBtn, maleBtn);

  const hintInput = document.createElement("input");
  hintInput.type = "text";
  hintInput.className = "ai-input";
  hintInput.placeholder = "Optional style or melody hint (e.g. soulful chorus, soaring)";
  hintInput.setAttribute("aria-label", "Singing style or melody hint");

  const singBtn = document.createElement("button");
  singBtn.type = "button";
  singBtn.className = "ai-sing-btn";
  singBtn.dataset.testid = "sing-lyrics-btn";
  const singSpinner = document.createElement("span");
  singSpinner.className = "ai-spinner";
  singSpinner.hidden = true;
  const singBtnLabel = document.createElement("span");
  singBtnLabel.textContent = "Sing Lyrics";
  singBtn.append(singSpinner, singBtnLabel);

  const singStatusEl = document.createElement("div");
  singStatusEl.className = "ai-sing-status";
  singStatusEl.hidden = true;
  singStatusEl.setAttribute("aria-live", "polite");

  singCard.append(singHeader, lyricsTextarea, voiceSeg, hintInput, singBtn, singStatusEl);

  root.append(controlsBar, voiceCard, textCard, singCard);
  container.replaceChildren(root);

  // ── Helper Renderers ─────────────────────────────────────────────────────────
  function setInterimDisplay(text: string, variant: "empty" | "active" | "error"): void {
    interimBox.textContent = text;
    interimBox.classList.toggle("is-empty", variant === "empty");
    interimBox.classList.toggle("is-error", variant === "error");
  }

  function updateVoiceButtonUI(vState: VoicePrompterState, vMode: VoicePrompterMode | null): void {
    voiceBtn.classList.toggle("is-listening", vState === "listening");
    voiceBtn.classList.toggle("is-transcribing", vState === "transcribing");
    voiceBtn.setAttribute("aria-pressed", String(vState === "listening"));
    voiceBtn.disabled = vState === "transcribing";

    if (vState === "listening") {
      voiceBtnIcon.textContent = "⏹";
      voiceBtnLabel.textContent =
        vMode === "whisper-fallback" ? "Listening (Whisper)… Tap to Send" : "Listening… Tap to Stop";
    } else if (vState === "transcribing") {
      voiceBtnIcon.textContent = "⏳";
      voiceBtnLabel.textContent = "Transcribing…";
    } else {
      voiceBtnIcon.textContent = "🎙";
      voiceBtnLabel.textContent = "Tap to Speak";
    }
  }

  function renderVoiceSelection(): void {
    const isFemale = selectedVoice === "female";
    femaleBtn.classList.toggle("is-active", isFemale);
    femaleBtn.setAttribute("aria-pressed", String(isFemale));
    maleBtn.classList.toggle("is-active", !isFemale);
    maleBtn.setAttribute("aria-pressed", String(!isFemale));
  }

  function renderState(): void {
    const st = currentState;

    const backendInfo = formatBackendDisplay({
      backend: st?.backend,
      agyQuotaPct: st?.agyQuotaPct,
      agyAvailable: st?.agyAvailable,
    });
    backendValue.textContent = backendInfo.label;
    backendSub.textContent = backendInfo.sublabel;

    const modeInfo = formatAiModeDisplay(st?.aiMode);
    modeValue.textContent = modeInfo.label;
    modeSub.textContent = modeInfo.description;

    const aiBusy = Boolean(st?.aiBusy) || localAiBusy;
    sendSpinner.hidden = !aiBusy;
    sendBtnLabel.textContent = aiBusy ? "Cooking…" : "Send Prompt";
    sendPromptBtn.disabled = aiBusy;
    for (const chip of chipButtons) {
      chip.disabled = aiBusy;
    }

    const summaryText = (st?.transcript?.trim() || lastResponseText || "").trim();
    if (summaryText) {
      responseBox.hidden = false;
      responseTextEl.textContent = summaryText;
    } else {
      responseBox.hidden = true;
    }

    const singBusy = Boolean(st?.singBusy) || localSingBusy;
    singSpinner.hidden = !singBusy;
    singBtnLabel.textContent = singBusy ? "Rendering Vocals…" : "Sing Lyrics";
    singBtn.disabled = singBusy;

    if (singErrorText) {
      singStatusEl.hidden = false;
      singStatusEl.className = "ai-sing-status is-error";
      singStatusEl.textContent = singErrorText;
    } else if (singBusy) {
      singStatusEl.hidden = false;
      singStatusEl.className = "ai-sing-status is-busy";
      singStatusEl.textContent =
        singProgressText || "Synthesizing local vocals with SoulX-Singer (~3–8s)…";
    } else if (singProgressText) {
      singStatusEl.hidden = false;
      singStatusEl.className = "ai-sing-status";
      singStatusEl.textContent = singProgressText;
    } else if (st?.lastVocal) {
      singStatusEl.hidden = false;
      singStatusEl.className = "ai-sing-status";
      singStatusEl.textContent = `Last vocal: ${st.lastVocal}`;
    } else {
      singStatusEl.hidden = true;
    }
  }

  // ── Actions ──────────────────────────────────────────────────────────────────
  async function sendVibePrompt(rawText: string): Promise<void> {
    const formatted = formatVibeCommandPayload(rawText);
    if (!formatted.ok) {
      ctx.showToast(formatted.error, "warn");
      return;
    }
    ctx.haptic(15);
    localAiBusy = true;
    renderState();
    try {
      const ack = await ctx.transport.sendCommand("vibe", formatted.value, {
        timeoutMs: 30_000,
        onProgress: (progressAck) => {
          if (progressAck.message && !destroyed) {
            lastResponseText = progressAck.message;
            renderState();
          }
        },
      });
      if (destroyed) return;
      if (ack.status === "ok") {
        lastResponseText = ack.message || `Applied: "${formatted.value}"`;
        ctx.showToast(ack.message || "Prompt sent", "ok");
      } else {
        ctx.showToast(ack.message || "Prompt failed", "error");
      }
    } catch (err) {
      if (!destroyed) {
        const msg = err instanceof Error ? err.message : "Failed to send prompt";
        ctx.showToast(msg, "error");
      }
    } finally {
      localAiBusy = false;
      if (!destroyed) renderState();
    }
  }

  async function handleToggleBackend(): Promise<void> {
    ctx.haptic(15);
    try {
      const ack = await ctx.transport.sendCommand("toggle-backend");
      if (destroyed) return;
      if (ack.status === "ok") {
        ctx.showToast(ack.message || "Switched AI backend", "ok");
      } else {
        ctx.showToast(ack.message || "Could not switch AI backend", "warn");
      }
    } catch (err) {
      if (!destroyed) {
        ctx.showToast(err instanceof Error ? err.message : "Backend toggle failed", "error");
      }
    }
  }

  async function handleToggleAiMode(): Promise<void> {
    ctx.haptic(15);
    try {
      const ack = await ctx.transport.sendCommand("toggle-ai-mode");
      if (destroyed) return;
      if (ack.status === "ok") {
        ctx.showToast(ack.message || "Switched AI mode", "ok");
      } else {
        ctx.showToast(ack.message || "Could not switch AI mode", "warn");
      }
    } catch (err) {
      if (!destroyed) {
        ctx.showToast(err instanceof Error ? err.message : "Mode toggle failed", "error");
      }
    }
  }

  async function handleSingLyrics(): Promise<void> {
    singErrorText = "";
    const validated = validateAndFormatSingPayload({
      lyrics: lyricsTextarea.value,
      voice: selectedVoice,
      hint: hintInput.value,
    });
    if (!validated.ok) {
      singErrorText = validated.error;
      renderState();
      ctx.showToast(validated.error, "warn");
      return;
    }

    ctx.haptic([20, 30, 20]);
    localSingBusy = true;
    singProgressText = "Sending lyrics to local SoulX-Singer…";
    renderState();

    try {
      const ack = await ctx.transport.sendCommand("sing", validated.payload, {
        timeoutMs: SING_TIMEOUT_MS,
        onProgress: (progressAck) => {
          if (destroyed) return;
          if (progressAck.message) {
            singProgressText = progressAck.message;
            renderState();
          }
        },
      });
      if (destroyed) return;
      if (ack.status === "ok") {
        singProgressText = ack.message || "Vocals rendered & layered into track!";
        singErrorText = "";
        ctx.showToast(singProgressText, "ok");
      } else {
        singErrorText = ack.message || "Singing render failed.";
        singProgressText = "";
        ctx.showToast(singErrorText, "error");
      }
    } catch (err) {
      if (!destroyed) {
        singErrorText = err instanceof Error ? err.message : "Singing request timed out.";
        singProgressText = "";
        ctx.showToast(singErrorText, "error");
      }
    } finally {
      localSingBusy = false;
      if (!destroyed) renderState();
    }
  }

  // ── VoicePrompter Wiring ─────────────────────────────────────────────────────
  const prompter: VoicePrompter = createVoicePrompter({
    onStateChange: (vState, vMode) => {
      if (destroyed) return;
      updateVoiceButtonUI(vState, vMode);
      if (vState === "listening") {
        setInterimDisplay(
          vMode === "whisper-fallback"
            ? "Recording audio for local Whisper… Tap again to stop."
            : "Listening…",
          "active"
        );
      }
    },
    onInterim: (text) => {
      if (destroyed) return;
      setInterimDisplay(text, "active");
    },
    onFinal: (transcript) => {
      if (destroyed) return;
      setInterimDisplay(`"${transcript}"`, "active");
      if (editBeforeSend) {
        promptTextarea.value = transcript;
        promptTextarea.focus();
        ctx.showToast("Transcript ready to edit", "info");
      } else {
        promptTextarea.value = transcript;
        void sendVibePrompt(transcript);
      }
    },
    onError: (message) => {
      if (destroyed) return;
      setInterimDisplay(message, "error");
      ctx.showToast(message, "warn");
    },
  });

  // ── Event Listeners ──────────────────────────────────────────────────────────
  backendBtn.addEventListener("click", () => {
    void handleToggleBackend();
  });

  modeBtn.addEventListener("click", () => {
    void handleToggleAiMode();
  });

  editToggleInput.addEventListener("change", () => {
    editBeforeSend = editToggleInput.checked;
  });

  voiceBtn.addEventListener("click", () => {
    ctx.haptic(20);
    if (prompter.isListening()) {
      prompter.stop();
    } else if (prompter.getState() === "idle") {
      void prompter.start();
    }
  });

  sendPromptBtn.addEventListener("click", () => {
    const text = promptTextarea.value;
    void sendVibePrompt(text).then(() => {
      if (!destroyed && text.trim()) {
        promptTextarea.value = "";
      }
    });
  });

  femaleBtn.addEventListener("click", () => {
    selectedVoice = "female";
    ctx.haptic(10);
    renderVoiceSelection();
  });

  maleBtn.addEventListener("click", () => {
    selectedVoice = "male";
    ctx.haptic(10);
    renderVoiceSelection();
  });

  singBtn.addEventListener("click", () => {
    void handleSingLyrics();
  });

  const offAck = ctx.transport.onAck((ack: CommandAck) => {
    if (destroyed) return;
    if (ack.cmd === "sing") {
      if (ack.status === "progress" || ack.status === "received") {
        if (ack.message) {
          singProgressText = ack.message;
          singErrorText = "";
          renderState();
        }
      } else if (ack.status === "error" && ack.message) {
        singErrorText = ack.message;
        renderState();
      }
    }
  });

  renderVoiceSelection();
  renderState();

  return {
    update(state: StudioStatePayload): void {
      if (destroyed) return;
      currentState = state;
      renderState();
    },
    destroy(): void {
      destroyed = true;
      offAck();
      prompter.destroy();
      container.replaceChildren();
    },
  };
}
