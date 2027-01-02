import type { GeminiLiveCodeResponse, SessionState } from "../types/session";
import { type StudioRig } from "../composer/actions";
import {
  literalPromptHint,
  selectActionSystemPrompt,
  selectProducerSystemPrompt,
} from "../composer/literalMode";
import { loadAiMode } from "../state/aiMode";
import {
  LAYER_NAMING_PROMPT_RULE,
  extractLayerNamesFromCode,
  formatActiveLayersLine,
} from "./schema";

export { extractLayerNamesFromCode };

export interface ClaudeHealthStatus {
  available: boolean;
  binary: string | null;
}

export async function checkClaudeCli(): Promise<ClaudeHealthStatus> {
  try {
    const res = await fetch("/api/claude/health", {
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return { available: false, binary: null };
    const data = (await res.json()) as { available?: boolean; binary?: string | null };
    return {
      available: Boolean(data.available),
      binary: data.binary ?? null,
    };
  } catch {
    return { available: false, binary: null };
  }
}

export async function promptClaudeCli(
  prompt: string,
  state: SessionState
): Promise<{ response: GeminiLiveCodeResponse; latencyMs: number }> {
  const activeLayers = extractLayerNamesFromCode(state.strudelCode);
  const activeLayersLine = formatActiveLayersLine(state.strudelCode);
  const compactState = {
    songTitle: state.songTitle,
    genre: state.genre,
    key: state.key,
    bpm: state.bpm,
    sections: state.sections,
    sampleUrls: state.sampleUrls,
    ...(activeLayers.length > 0 ? { activeLayers } : {}),
    strudelCode: state.strudelCode,
    visuals: state.visuals,
    revision: state.revision,
  };

  const aiMode = loadAiMode();
  const basePrompt = literalPromptHint(prompt, aiMode);
  const promptWithContext = activeLayersLine
    ? `${activeLayersLine}\n${basePrompt}`
    : basePrompt;
  const res = await fetch("/api/claude/prompt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt: promptWithContext,
      state: compactState,
      systemPrompt: selectProducerSystemPrompt(aiMode),
      mode: "full",
    }),
    signal: AbortSignal.timeout(95_000),
  });

  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    response?: GeminiLiveCodeResponse;
    latencyMs?: number;
  };

  if (!res.ok || !data.ok || !data.response) {
    throw new Error(data.error || `Claude CLI request failed (${res.status})`);
  }

  return {
    response: data.response,
    latencyMs: data.latencyMs ?? 0,
  };
}

// ─── Action path: Sonnet (medium effort) with compact JSON schema ─────────────

export interface ActionsApiResponse {
  actions: Array<Record<string, unknown>>;
  summary: string;
  latencyMs: number;
  hasFallback: boolean;
}

export async function promptClaudeActions(
  prompt: string,
  state: SessionState,
  rig: StudioRig
): Promise<ActionsApiResponse> {
  const activeLayers = extractLayerNamesFromCode(state.strudelCode);
  const activeLayersLine = formatActiveLayersLine(state.strudelCode);
  const compactRig = {
    style: rig.style,
    key: rig.key,
    bpm: rig.bpm,
    chords: rig.chords,
    tracks: Object.keys(rig.tracks),
    ...(activeLayers.length > 0 ? { activeLayers } : {}),
    archetype: rig.archetype,
  };

  const aiMode = loadAiMode();
  const basePrompt = literalPromptHint(prompt, aiMode);
  const promptWithContext = activeLayersLine
    ? `${activeLayersLine}\n${basePrompt}`
    : basePrompt;
  const res = await fetch("/api/claude/prompt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt: promptWithContext,
      state: compactRig,
      systemPrompt: `${selectActionSystemPrompt(aiMode)}\n\n${LAYER_NAMING_PROMPT_RULE}`,
      mode: "action",
    }),
    signal: AbortSignal.timeout(30_000),
  });

  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    response?: { actions?: unknown; summary?: string };
    latencyMs?: number;
  };

  if (!res.ok || !data.ok || !data.response) {
    throw new Error(data.error || `Claude action request failed (${res.status})`);
  }

  const actions = Array.isArray(data.response.actions)
    ? (data.response.actions as Array<Record<string, unknown>>)
    : [];
  const hasFallback = actions.some((a) => a["action"] === "fallback_full_code");

  return {
    actions,
    summary: typeof data.response.summary === "string" ? data.response.summary : "",
    latencyMs: data.latencyMs ?? 0,
    hasFallback,
  };
}

// ─── SpeechTranscriber ────────────────────────────────────────────────────────

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike extends Event {
  readonly resultIndex: number;
  readonly results: {
    readonly length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike extends Event {
  readonly error: string;
}

interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export interface SpeechTranscriberCallbacks {
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onActiveChange: (active: boolean) => void;
  onError: (message: string) => void;
}

export interface SpeechTranscriber {
  startContinuous(): void;
  stopContinuous(): void;
  startOnce(): void;
  stopOnce(): void;
  isContinuousActive(): boolean;
  isListening(): boolean;
}

export function createSpeechTranscriber(
  callbacks: SpeechTranscriberCallbacks
): SpeechTranscriber {
  let recognition: SpeechRecognitionLike | null = null;
  let continuousMode = false;
  let onceMode = false;
  let listening = false;
  let onceBuffer = "";
  let lastInterim = ""; // Goal (g): track latest interim for onend recovery
  let restartTimer: number | null = null;

  function clearRestartTimer(): void {
    if (restartTimer !== null) {
      window.clearTimeout(restartTimer);
      restartTimer = null;
    }
  }

  function ensureInstance(): SpeechRecognitionLike | null {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return null;
    const rec = new Ctor();
    rec.lang = "en-US";
    rec.interimResults = true;
    rec.continuous = continuousMode;

    rec.onstart = () => {
      listening = true;
      callbacks.onActiveChange(true);
    };

    rec.onresult = (ev) => {
      let interim = "";
      for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
        const result = ev.results[i];
        const text = result?.[0]?.transcript?.trim() ?? "";
        if (!result || !text) continue;
        if (result.isFinal) {
          if (onceMode) {
            onceBuffer = `${onceBuffer} ${text}`.trim();
          } else {
            callbacks.onFinal(text);
          }
          // Clear lastInterim since this result is now final
          lastInterim = "";
        } else {
          interim = `${interim} ${text}`.trim();
        }
      }
      if (interim) {
        // Goal (g): track the latest interim for use if recognition ends early
        lastInterim = interim;
        callbacks.onInterim(onceMode && onceBuffer ? `${onceBuffer} ${interim}` : interim);
      }
    };

    rec.onerror = (ev) => {
      if (ev.error === "no-speech" || ev.error === "aborted") return;
      if (ev.error === "not-allowed" || ev.error === "service-not-allowed") {
        continuousMode = false;
        onceMode = false;
        callbacks.onError("Microphone permission denied in browser.");
        return;
      }
      callbacks.onError(`Speech recognition error: ${ev.error}`);
    };

    rec.onend = () => {
      listening = false;
      recognition = null;
      if (onceMode) {
        // Goal (g): combine onceBuffer + lastInterim so clipped words aren't lost
        const combined = [onceBuffer, lastInterim].filter(Boolean).join(" ").trim();
        onceBuffer = "";
        lastInterim = "";
        onceMode = false;
        callbacks.onActiveChange(false);
        if (combined) callbacks.onFinal(combined);
        return;
      }
      if (continuousMode) {
        clearRestartTimer();
        restartTimer = window.setTimeout(() => {
          if (continuousMode && !recognition) {
            launch();
          }
        }, 250);
      } else {
        callbacks.onActiveChange(false);
      }
    };

    return rec;
  }

  function launch(): void {
    if (recognition) return;
    const rec = ensureInstance();
    if (!rec) {
      continuousMode = false;
      onceMode = false;
      callbacks.onError("Browser SpeechRecognition API unavailable.");
      return;
    }
    recognition = rec;
    try {
      rec.start();
    } catch (err) {
      recognition = null;
      if (!continuousMode) {
        onceMode = false;
        callbacks.onActiveChange(false);
      }
      callbacks.onError(err instanceof Error ? err.message : String(err));
    }
  }

  return {
    startContinuous() {
      clearRestartTimer();
      onceMode = false;
      onceBuffer = "";
      lastInterim = "";
      continuousMode = true;
      launch();
    },
    stopContinuous() {
      continuousMode = false;
      clearRestartTimer();
      try {
        recognition?.stop();
      } catch {
        // ignore
      }
      callbacks.onActiveChange(false);
    },
    startOnce() {
      if (continuousMode) return;
      clearRestartTimer();
      onceBuffer = "";
      lastInterim = "";
      onceMode = true;
      launch();
    },
    stopOnce() {
      if (!onceMode) return;
      try {
        recognition?.stop();
      } catch {
        // ignore
      }
    },
    isContinuousActive: () => continuousMode,
    isListening: () => listening,
  };
}
