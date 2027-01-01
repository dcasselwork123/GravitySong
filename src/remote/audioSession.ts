export type SafariAudioSessionType =
  | "auto"
  | "playback"
  | "transient"
  | "transient-solo"
  | "ambient"
  | "play-and-record";

export interface SafariAudioSession {
  type: string;
}

interface NavigatorWithAudioSession extends Navigator {
  audioSession?: SafariAudioSession;
}

let micCaptureCount = 0;
let listenActive = false;
let previousType: string | null = null;

function getAudioSession(): SafariAudioSession | null {
  if (typeof navigator === "undefined") return null;
  const session = (navigator as NavigatorWithAudioSession).audioSession;
  if (!session || typeof session !== "object") return null;
  return session;
}

function setAudioSessionType(nextType: SafariAudioSessionType): boolean {
  const session = getAudioSession();
  if (!session) return false;
  try {
    session.type = nextType;
    return true;
  } catch {
    return false;
  }
}

/**
 * Synchronously switches iOS Safari's AudioSession (16.4+) to "play-and-record"
 * before calling getUserMedia or SpeechRecognition inside a user-gesture handler.
 */
export function beginMicCapture(): void {
  const session = getAudioSession();
  if (micCaptureCount === 0) {
    previousType = session && typeof session.type === "string" ? session.type : null;
  }
  micCaptureCount += 1;
  setAudioSessionType("play-and-record");
}

/**
 * Synchronously re-asserts "play-and-record" on retry if iOS rejected getUserMedia
 * due to an incompatible AudioSession category.
 */
export function ensurePlayAndRecord(): boolean {
  return setAudioSessionType("play-and-record");
}

/**
 * Releases a mic capture hold and restores the iOS AudioSession category:
 * "playback" only if Listen-on-Phone is currently active, otherwise "auto".
 */
export function endMicCapture(): void {
  if (micCaptureCount > 0) {
    micCaptureCount -= 1;
  }
  if (micCaptureCount === 0) {
    const restoreType: SafariAudioSessionType = listenActive ? "playback" : "auto";
    setAudioSessionType(restoreType);
    previousType = null;
  }
}

/**
 * Registers whether WebRTC Listen-on-Phone playback is currently active.
 * If listening stops while no mic capture is active, releases "playback" back to "auto".
 */
export function setListenActive(active: boolean): void {
  listenActive = active;
  if (!active && micCaptureCount === 0) {
    const session = getAudioSession();
    if (session && session.type === "playback") {
      setAudioSessionType("auto");
    }
  }
}

/**
 * Requests the "playback" audio session category for Listen-on-Phone.
 * Refuses to switch to "playback" while a mic capture is in progress.
 */
export function requestPlaybackSession(): boolean {
  if (micCaptureCount > 0) return false;
  return setAudioSessionType("playback");
}

export function isMicCaptureActive(): boolean {
  return micCaptureCount > 0;
}

export function isListenActive(): boolean {
  return listenActive;
}

export function getPreviousAudioSessionType(): string | null {
  return previousType;
}

function getErrorNameAndMessage(err: unknown): { name: string; message: string } {
  if (err instanceof Error) {
    return { name: err.name || "", message: err.message || "" };
  }
  if (typeof err === "object" && err !== null) {
    const rec = err as { name?: unknown; message?: unknown };
    return {
      name: typeof rec.name === "string" ? rec.name : "",
      message: typeof rec.message === "string" ? rec.message : String(err),
    };
  }
  return { name: "", message: String(err) };
}

/**
 * Detects iOS Safari's AudioSession category incompatibility errors
 * (e.g. InvalidStateError or "AudioSession category is not compatible with audio capture").
 */
export function isAudioSessionCategoryError(err: unknown): boolean {
  const { name, message } = getErrorNameAndMessage(err);
  if (name === "InvalidStateError") return true;
  return /audiosession|category/i.test(message);
}

/**
 * Maps browser/iOS microphone errors to clear, actionable messages.
 */
export function formatMicCaptureError(err: unknown): Error {
  const { name } = getErrorNameAndMessage(err);
  if (isAudioSessionCategoryError(err)) {
    return new Error(
      "Audio session blocked microphone capture on this device. Tap Record again to retry."
    );
  }
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return new Error(
      "Microphone permission denied. Allow mic access in browser settings, then tap Record again."
    );
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return new Error(
      "No microphone found on this device. Check your mic connection and tap Record again."
    );
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return new Error(
      "Microphone is busy in another app or audio session. Close other audio apps and tap Record again."
    );
  }
  if (err instanceof Error) return err;
  return new Error(String(err));
}

/** Test-only helper to reset module-level session registry state between cases. */
export function resetAudioSessionStateForTests(): void {
  micCaptureCount = 0;
  listenActive = false;
  previousType = null;
}
