import { encodeStereoWav } from "../export/dawExport";
import {
  beginMicCapture,
  endMicCapture,
  ensurePlayAndRecord,
  formatMicCaptureError,
  isAudioSessionCategoryError,
} from "./audioSession";

export type VoicePrompterMode = "speech-recognition" | "whisper-fallback";
export type VoicePrompterState = "idle" | "listening" | "transcribing";

export interface VoicePrompterCallbacks {
  onStateChange?: (state: VoicePrompterState, mode: VoicePrompterMode | null) => void;
  onInterim?: (text: string) => void;
  onFinal: (text: string, mode: VoicePrompterMode) => void;
  onError?: (message: string) => void;
}

export interface VoicePrompterOptions {
  lang?: string;
  transcribeUrl?: string;
  maxFallbackDurationMs?: number;
  transcribeTimeoutMs?: number;
}

export interface VoicePrompter {
  start(): Promise<void>;
  stop(): void;
  cancel(): void;
  isListening(): boolean;
  getState(): VoicePrompterState;
  getMode(): VoicePrompterMode | null;
  destroy(): void;
}

interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionEventLike extends Event {
  readonly resultIndex: number;
  readonly results: {
    readonly length: number;
    readonly [index: number]: SpeechRecognitionResultLike | undefined;
  };
}

interface SpeechRecognitionErrorEventLike extends Event {
  readonly error: string;
  readonly message?: string;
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

const FALLBACK_ERROR_CODES = new Set(["not-allowed", "service-not-allowed"]);

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export function extractTranscriptText(payload: unknown): string {
  if (typeof payload === "string") {
    return payload.trim();
  }
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    if (typeof record.text === "string") {
      return record.text.trim();
    }
    if (typeof record.transcript === "string") {
      return record.transcript.trim();
    }
  }
  return "";
}

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "";
  }
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return "";
}

async function encodeBlobToWavBytes(blob: Blob): Promise<ArrayBuffer> {
  const rawBuffer = await blob.arrayBuffer();
  const OfflineCtx =
    typeof OfflineAudioContext !== "undefined"
      ? OfflineAudioContext
      : (globalThis as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
          .webkitOfflineAudioContext;

  if (!OfflineCtx) {
    return rawBuffer;
  }

  try {
    const decoder = new OfflineCtx(1, 1, 16000);
    const audioBuffer = await decoder.decodeAudioData(rawBuffer.slice(0));
    const channel0 = audioBuffer.getChannelData(0);
    const channel1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : channel0;
    const wav = encodeStereoWav([channel0], [channel1], audioBuffer.sampleRate);
    return wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) as ArrayBuffer;
  } catch {
    return rawBuffer;
  }
}

function describeSpeechError(code: string): string {
  switch (code) {
    case "no-speech":
      return "No speech detected. Tap to try again.";
    case "audio-capture":
      return "No microphone found. Check mic permissions or type your prompt.";
    case "network":
      return "Speech service network error. Try again or type your prompt.";
    case "language-not-supported":
      return "Selected speech language is not supported on this device.";
    default:
      return `Voice input failed (${code}). Try again or type your prompt.`;
  }
}

export function createVoicePrompter(
  callbacks: VoicePrompterCallbacks,
  options: VoicePrompterOptions = {}
): VoicePrompter {
  const lang = options.lang ?? "en-US";
  const transcribeUrl = options.transcribeUrl ?? "/api/couch/transcribe";
  const maxFallbackDurationMs = options.maxFallbackDurationMs ?? 12_000;
  const transcribeTimeoutMs = options.transcribeTimeoutMs ?? 10_000;

  let state: VoicePrompterState = "idle";
  let mode: VoicePrompterMode | null = null;
  let cancelled = false;
  let fallingBack = false;

  let recognition: SpeechRecognitionLike | null = null;
  let finalBuffer = "";
  let lastInterim = "";

  let mediaStream: MediaStream | null = null;
  let mediaRecorder: MediaRecorder | null = null;
  let recordedChunks: Blob[] = [];
  let maxDurationTimer: ReturnType<typeof setTimeout> | null = null;
  let transcribeAbort: AbortController | null = null;
  let micSessionHeld = false;

  function acquireMicSession(): void {
    if (!micSessionHeld) {
      micSessionHeld = true;
      beginMicCapture();
    } else {
      ensurePlayAndRecord();
    }
  }

  function releaseMicSession(): void {
    if (micSessionHeld) {
      micSessionHeld = false;
      endMicCapture();
    }
  }

  function setState(nextState: VoicePrompterState, nextMode: VoicePrompterMode | null): void {
    state = nextState;
    mode = nextMode;
    callbacks.onStateChange?.(state, mode);
  }

  function clearFallbackTimer(): void {
    if (maxDurationTimer !== null) {
      clearTimeout(maxDurationTimer);
      maxDurationTimer = null;
    }
  }

  function releaseMediaStream(): void {
    if (mediaStream) {
      for (const track of mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore track stop errors
        }
      }
      mediaStream = null;
    }
  }

  function cleanupRecognition(): void {
    if (!recognition) return;
    recognition.onstart = null;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
    recognition = null;
  }

  async function transcribeAudioBlob(blob: Blob): Promise<void> {
    if (cancelled) return;
    setState("transcribing", "whisper-fallback");
    callbacks.onInterim?.("Transcribing with local Whisper…");

    const controller = new AbortController();
    transcribeAbort = controller;
    const timeoutId = setTimeout(() => controller.abort(), transcribeTimeoutMs);

    try {
      const wavBody = await encodeBlobToWavBytes(blob);
      if (cancelled) return;

      const response = await fetch(transcribeUrl, {
        method: "POST",
        headers: { "Content-Type": "audio/wav" },
        body: wavBody,
        signal: controller.signal,
      });

      let payload: unknown = null;
      const contentType = response.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        payload = await response.json();
      } else {
        const textBody = await response.text();
        try {
          payload = JSON.parse(textBody);
        } catch {
          payload = textBody;
        }
      }

      if (cancelled) return;

      if (!response.ok) {
        const serverErr =
          payload && typeof payload === "object" && typeof (payload as { error?: unknown }).error === "string"
            ? (payload as { error: string }).error
            : `Transcription failed (HTTP ${response.status})`;
        setState("idle", null);
        callbacks.onError?.(
          response.status === 502
            ? "Local Whisper server is offline. Use browser voice or type your prompt."
            : serverErr
        );
        return;
      }

      const transcript = extractTranscriptText(payload);
      setState("idle", null);
      if (!transcript) {
        callbacks.onError?.("Couldn't catch any words. Tap to try again.");
        return;
      }
      callbacks.onFinal(transcript, "whisper-fallback");
    } catch (err) {
      if (cancelled) return;
      setState("idle", null);
      if (err instanceof Error && err.name === "AbortError") {
        callbacks.onError?.("Transcription timed out. Try a shorter clip or type your prompt.");
      } else {
        callbacks.onError?.(
          "Could not reach local transcription service. Type your prompt instead."
        );
      }
    } finally {
      clearTimeout(timeoutId);
      if (transcribeAbort === controller) {
        transcribeAbort = null;
      }
    }
  }

  async function startWhisperFallback(): Promise<void> {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function" ||
      typeof MediaRecorder === "undefined"
    ) {
      releaseMicSession();
      setState("idle", null);
      callbacks.onError?.(
        "Voice recording is unavailable in this browser context (HTTPS required on phone)."
      );
      return;
    }

    // Must run synchronously before getUserMedia inside the user gesture.
    acquireMicSession();

    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (err) {
        if (isAudioSessionCategoryError(err)) {
          ensurePlayAndRecord();
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } else {
          throw err;
        }
      }
      if (cancelled) {
        for (const track of stream.getTracks()) track.stop();
        releaseMicSession();
        return;
      }
      mediaStream = stream;
      recordedChunks = [];

      const mimeType = pickRecorderMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      mediaRecorder = recorder;

      recorder.ondataavailable = (ev: BlobEvent) => {
        if (ev.data && ev.data.size > 0) {
          recordedChunks.push(ev.data);
        }
      };

      recorder.onerror = () => {
        clearFallbackTimer();
        releaseMediaStream();
        releaseMicSession();
        mediaRecorder = null;
        if (!cancelled) {
          setState("idle", null);
          callbacks.onError?.("Microphone recording error. Try again or type your prompt.");
        }
      };

      recorder.onstop = () => {
        clearFallbackTimer();
        releaseMediaStream();
        releaseMicSession();
        mediaRecorder = null;
        const chunks = recordedChunks;
        recordedChunks = [];
        if (cancelled) {
          setState("idle", null);
          return;
        }
        if (chunks.length === 0) {
          setState("idle", null);
          callbacks.onError?.("No audio captured. Tap and speak clearly.");
          return;
        }
        const blob = new Blob(chunks, { type: mimeType || "audio/webm" });
        void transcribeAudioBlob(blob);
      };

      recorder.start(250);
      setState("listening", "whisper-fallback");
      callbacks.onInterim?.("Recording voice clip… Tap again to send");

      maxDurationTimer = setTimeout(() => {
        if (mediaRecorder && mediaRecorder.state === "recording") {
          mediaRecorder.stop();
        }
      }, maxFallbackDurationMs);
    } catch (err) {
      releaseMediaStream();
      releaseMicSession();
      mediaRecorder = null;
      setState("idle", null);
      callbacks.onError?.(formatMicCaptureError(err).message);
    }
  }

  function startSpeechRecognition(Ctor: SpeechRecognitionCtor): void {
    finalBuffer = "";
    lastInterim = "";
    fallingBack = false;

    const rec = new Ctor();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false;
    recognition = rec;

    rec.onstart = () => {
      if (cancelled) return;
      setState("listening", "speech-recognition");
    };

    rec.onresult = (ev: SpeechRecognitionEventLike) => {
      if (cancelled) return;
      let interim = "";
      let finals = "";
      for (let i = 0; i < ev.results.length; i++) {
        const res = ev.results[i];
        const alt = res?.[0];
        if (!res || !alt) continue;
        if (res.isFinal) {
          finals += alt.transcript + " ";
        } else {
          interim += alt.transcript;
        }
      }
      if (finals.trim()) {
        finalBuffer = finals.trim();
      }
      const combined = [finalBuffer, interim.trim()].filter(Boolean).join(" ").trim();
      lastInterim = combined;
      if (combined) {
        callbacks.onInterim?.(combined);
      }
    };

    rec.onerror = (ev: SpeechRecognitionErrorEventLike) => {
      if (cancelled) return;
      if (ev.error === "aborted") {
        cleanupRecognition();
        releaseMicSession();
        setState("idle", null);
        return;
      }
      if (FALLBACK_ERROR_CODES.has(ev.error)) {
        fallingBack = true;
        cleanupRecognition();
        try {
          rec.abort();
        } catch {
          // ignore abort errors
        }
        void startWhisperFallback();
        return;
      }
      cleanupRecognition();
      releaseMicSession();
      setState("idle", null);
      callbacks.onError?.(describeSpeechError(ev.error));
    };

    rec.onend = () => {
      cleanupRecognition();
      if (cancelled || fallingBack) return;
      releaseMicSession();
      const transcript = (finalBuffer || lastInterim).trim();
      setState("idle", null);
      if (transcript) {
        callbacks.onFinal(transcript, "speech-recognition");
      }
    };

    try {
      // Must switch iOS AudioSession to play-and-record before starting SpeechRecognition.
      acquireMicSession();
      setState("listening", "speech-recognition");
      rec.start();
    } catch {
      cleanupRecognition();
      fallingBack = true;
      void startWhisperFallback();
    }
  }

  return {
    async start(): Promise<void> {
      if (state !== "idle") return;
      cancelled = false;
      fallingBack = false;
      const Ctor = getSpeechRecognitionCtor();
      if (Ctor) {
        startSpeechRecognition(Ctor);
      } else {
        await startWhisperFallback();
      }
    },

    stop(): void {
      if (state === "idle") return;
      if (mode === "speech-recognition" && recognition) {
        try {
          recognition.stop();
        } catch {
          cleanupRecognition();
          releaseMicSession();
          setState("idle", null);
        }
        return;
      }
      if (mode === "whisper-fallback" && mediaRecorder) {
        clearFallbackTimer();
        if (mediaRecorder.state === "recording") {
          try {
            mediaRecorder.stop();
          } catch {
            releaseMediaStream();
            releaseMicSession();
            mediaRecorder = null;
            setState("idle", null);
          }
        }
      }
    },

    cancel(): void {
      cancelled = true;
      fallingBack = false;
      clearFallbackTimer();
      if (transcribeAbort) {
        transcribeAbort.abort();
        transcribeAbort = null;
      }
      if (recognition) {
        const rec = recognition;
        cleanupRecognition();
        try {
          rec.abort();
        } catch {
          // ignore
        }
      }
      if (mediaRecorder) {
        const mr = mediaRecorder;
        mediaRecorder = null;
        mr.ondataavailable = null;
        mr.onerror = null;
        mr.onstop = null;
        if (mr.state === "recording") {
          try {
            mr.stop();
          } catch {
            // ignore
          }
        }
      }
      recordedChunks = [];
      releaseMediaStream();
      releaseMicSession();
      if (state !== "idle") {
        setState("idle", null);
      }
    },

    isListening(): boolean {
      return state === "listening";
    },

    getState(): VoicePrompterState {
      return state;
    },

    getMode(): VoicePrompterMode | null {
      return mode;
    },

    destroy(): void {
      this.cancel();
    },
  };
}
