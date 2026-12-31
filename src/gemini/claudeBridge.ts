import type { GeminiLiveCodeResponse, SessionState } from "../types/session";
import { HELIUM_PRODUCER_SYSTEM_PROMPT } from "./schema";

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
  const compactState = {
    songTitle: state.songTitle,
    genre: state.genre,
    key: state.key,
    bpm: state.bpm,
    sections: state.sections,
    sampleUrls: state.sampleUrls,
    strudelCode: state.strudelCode,
    visuals: state.visuals,
    revision: state.revision,
  };

  const res = await fetch("/api/claude/prompt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt,
      state: compactState,
      systemPrompt: HELIUM_PRODUCER_SYSTEM_PROMPT,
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
        } else {
          interim = `${interim} ${text}`.trim();
        }
      }
      if (interim) {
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
        const spoken = onceBuffer.trim();
        onceBuffer = "";
        onceMode = false;
        callbacks.onActiveChange(false);
        if (spoken) callbacks.onFinal(spoken);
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
