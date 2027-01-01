/**
 * Pure supervisor logic for the local SoulX-Singer server:
 * - Adaptive render & startup timeouts (GPU vs CPU, cold vs warm, score length)
 * - Real health/freeze evaluation from /health busy + renderingForMs
 * - Failure classification & single-retry restart decisions
 * - Abandoned zombie PID tracking
 * - Friendly Studio HUD message mapping (never exposes raw abort/timeout text)
 *
 * Zero Node/browser globals so Vite middleware, browser studio, and Vitest share it directly.
 */

export const SINGER_STARTUP_TIMEOUT_MS = 65_000;
export const SINGER_WARM_GPU_BASE_TIMEOUT_MS = 25_000;
export const SINGER_COLD_GPU_BASE_TIMEOUT_MS = 60_000;
export const SINGER_WARM_CPU_BASE_TIMEOUT_MS = 55_000;
export const SINGER_COLD_CPU_BASE_TIMEOUT_MS = 85_000;

/**
 * Client-side fetch timeout for POST /api/sing.
 * Sized to cover an initial render freeze/timeout + kill/respawn cold start + one retry.
 */
export const SINGER_CLIENT_TIMEOUT_MS = 180_000;

export interface RenderTimeoutInput {
  device?: string | null;
  warm?: boolean;
  bars?: number;
  syllableCount?: number;
}

export function computeRenderTimeoutMs(input: RenderTimeoutInput = {}): number {
  const isCpu = input.device === "cpu";
  const isWarm = input.warm !== false;
  const bars = Math.max(1, Math.min(8, Math.round(input.bars ?? 2)));
  const syllables = Math.max(1, Math.min(64, Math.round(input.syllableCount ?? 8)));

  const extraBars = Math.max(0, bars - 2);
  const extraSyllables = Math.max(0, syllables - 12);

  if (isCpu) {
    const base = isWarm ? SINGER_WARM_CPU_BASE_TIMEOUT_MS : SINGER_COLD_CPU_BASE_TIMEOUT_MS;
    const scaled = base + extraBars * 6_000 + extraSyllables * 700;
    return Math.min(isWarm ? 110_000 : 120_000, scaled);
  }

  const base = isWarm ? SINGER_WARM_GPU_BASE_TIMEOUT_MS : SINGER_COLD_GPU_BASE_TIMEOUT_MS;
  const scaled = base + extraBars * 3_000 + extraSyllables * 350;
  return Math.min(isWarm ? 55_000 : 90_000, scaled);
}

export interface SingerHealthSnapshot {
  ok?: boolean;
  device?: string;
  gpuName?: string | null;
  modelLoaded?: boolean;
  busy?: boolean;
  renderingForMs?: number;
  queued?: number;
  restarting?: boolean;
}

export interface HealthEvaluation {
  healthy: boolean;
  frozen: boolean;
  reason?: "unhealthy" | "render_stuck";
}

export function evaluateSingerHealth(
  health: SingerHealthSnapshot | null | undefined,
  maxRenderMs: number
): HealthEvaluation {
  if (!health || health.ok === false) {
    return { healthy: false, frozen: false, reason: "unhealthy" };
  }
  if (
    health.busy === true &&
    typeof health.renderingForMs === "number" &&
    Number.isFinite(health.renderingForMs) &&
    health.renderingForMs > maxRenderMs
  ) {
    return { healthy: false, frozen: true, reason: "render_stuck" };
  }
  return { healthy: true, frozen: false };
}

export type SingFailureReason =
  | "not_installed"
  | "validation_error"
  | "timeout"
  | "connection_error"
  | "server_error"
  | "unknown";

export interface SingFailureInput {
  attempt: number;
  status?: number;
  error?: unknown;
  timedOut?: boolean;
  notInstalled?: boolean;
}

export interface SingFailureDecision {
  shouldRestart: boolean;
  shouldRetry: boolean;
  reason: SingFailureReason;
}

const TIMEOUT_PATTERN =
  /\b(?:timeout|timed?\s*out|aborted|abort\s*error|timeouterror|aborterror|etimedout)\b/i;

const CONNECTION_PATTERN =
  /\b(?:fetch failed|econnrefused|econnreset|epipe|enotfound|socket hang up|und_err_socket|und_err_headers_timeout|und_err_body_timeout|network\s*error|failed to fetch|connection refused|connection reset)\b/i;

function extractErrorDetails(error: unknown): { name: string; message: string } {
  if (!error) return { name: "", message: "" };
  if (typeof error === "string") return { name: "", message: error };
  if (typeof error === "object") {
    const rec = error as {
      name?: unknown;
      message?: unknown;
      code?: unknown;
      cause?: unknown;
    };
    const name = typeof rec.name === "string" ? rec.name : "";
    const parts: string[] = [];
    if (typeof rec.message === "string" && rec.message) parts.push(rec.message);
    if (typeof rec.code === "string" && rec.code) parts.push(rec.code);
    if (rec.cause) {
      const nested = extractErrorDetails(rec.cause);
      if (nested.name) parts.push(nested.name);
      if (nested.message) parts.push(nested.message);
    }
    return { name, message: parts.join(" ") };
  }
  return { name: "", message: String(error) };
}

export function isRawAbortOrTimeoutMessage(message: string | undefined | null): boolean {
  if (!message) return false;
  return TIMEOUT_PATTERN.test(message) || CONNECTION_PATTERN.test(message);
}

export function classifySingFailure(input: SingFailureInput): SingFailureDecision {
  if (input.notInstalled) {
    return { shouldRestart: false, shouldRetry: false, reason: "not_installed" };
  }

  if (typeof input.status === "number") {
    if (input.status >= 400 && input.status < 500) {
      return { shouldRestart: false, shouldRetry: false, reason: "validation_error" };
    }
    if (input.status === 502 || input.status === 503 || input.status === 504) {
      return {
        shouldRestart: true,
        shouldRetry: input.attempt === 0,
        reason: input.status === 504 ? "timeout" : "connection_error",
      };
    }
    if (input.status >= 500) {
      return { shouldRestart: false, shouldRetry: false, reason: "server_error" };
    }
  }

  const { name, message } = extractErrorDetails(input.error);
  const isTimeout =
    input.timedOut === true ||
    name === "TimeoutError" ||
    name === "AbortError" ||
    TIMEOUT_PATTERN.test(message);

  if (isTimeout) {
    return {
      shouldRestart: true,
      shouldRetry: input.attempt === 0,
      reason: "timeout",
    };
  }

  const isConnection = CONNECTION_PATTERN.test(message);
  if (isConnection) {
    return {
      shouldRestart: true,
      shouldRetry: input.attempt === 0,
      reason: "connection_error",
    };
  }

  return { shouldRestart: false, shouldRetry: false, reason: "unknown" };
}

export interface AbandonedPidTracker {
  add(pid: number): void;
  remove(pid: number): void;
  has(pid: number): boolean;
  list(): number[];
  size(): number;
}

export function createAbandonedPidTracker(maxTracked = 32): AbandonedPidTracker {
  const pids = new Set<number>();
  return {
    add(pid: number) {
      if (!Number.isInteger(pid) || pid <= 0) return;
      pids.add(pid);
      while (pids.size > maxTracked) {
        const oldest = pids.values().next().value;
        if (oldest === undefined) break;
        pids.delete(oldest);
      }
    },
    remove(pid: number) {
      pids.delete(pid);
    },
    has(pid: number) {
      return pids.has(pid);
    },
    list() {
      return Array.from(pids);
    },
    size() {
      return pids.size;
    },
  };
}

// ---------------------------------------------------------------------------
// Studio HUD Message Mapping
// ---------------------------------------------------------------------------

export const HUD_SINGER_RESTARTING = "Singer restarting…";
export const HUD_SINGER_RESTART_FAILED = "Singing failed (singer restarted, try again)";
export const HUD_SINGER_NOT_INSTALLED =
  "Local singing engine not installed. Run tools/singer/setup.ps1 inside the project folder.";
export const HUD_SINGER_CPU_NOTICE =
  "Singer is running on CPU (no CUDA GPU) — renders will take longer.";

export interface SingHudErrorInput {
  status?: number;
  error?: string;
  notInstalled?: boolean;
  restarted?: boolean;
  code?: string;
  networkError?: boolean;
}

export function formatSingErrorForHud(input: SingHudErrorInput): string {
  if (input.notInstalled) {
    return HUD_SINGER_NOT_INSTALLED;
  }

  if (
    input.restarted ||
    input.code === "SINGER_RESTART_FAILED" ||
    input.code === "SINGER_TIMEOUT"
  ) {
    return HUD_SINGER_RESTART_FAILED;
  }

  const rawError = typeof input.error === "string" ? input.error.trim() : "";

  if (input.networkError || isRawAbortOrTimeoutMessage(rawError)) {
    return HUD_SINGER_RESTART_FAILED;
  }

  if (rawError) {
    if (
      typeof input.status === "number" &&
      input.status >= 400 &&
      input.status < 500
    ) {
      return rawError;
    }
    if (/^(?:singing|local singing|singer)\b/i.test(rawError)) {
      return rawError;
    }
    return `Singing failed: ${rawError}`;
  }

  if (typeof input.status === "number" && input.status >= 500) {
    return HUD_SINGER_RESTART_FAILED;
  }

  return "Singing failed (try again)";
}

export interface SingHudSuccessInput {
  lyrics: string;
  voice: string;
  bars: number;
  device?: string;
  renderMs?: number;
  cached?: boolean;
  restarted?: boolean;
  cpuNotifiedAlready: boolean;
}

export interface SingHudSuccessFormatted {
  statusMsg: string;
  toastSubtitle: string;
  cpuNotice?: string;
}

export function formatSingSuccessForHud(
  input: SingHudSuccessInput
): SingHudSuccessFormatted {
  const isGpu = input.device === "cuda";
  const deviceLabel = isGpu ? "GPU" : "CPU";
  const baseTiming = input.cached
    ? "cached"
    : `${((input.renderMs ?? 0) / 1000).toFixed(1)}s on ${deviceLabel}`;
  const timingLabel = input.restarted ? `${baseTiming}, after restart` : baseTiming;

  const statusMsg = `Sung: '${input.lyrics}' (${input.voice}, ${timingLabel})`;
  const toastSubtitle = `${input.voice} · ${timingLabel} · ${input.bars} bar${
    input.bars === 1 ? "" : "s"
  }`;

  const cpuNotice =
    !isGpu && !input.cached && !input.cpuNotifiedAlready
      ? HUD_SINGER_CPU_NOTICE
      : undefined;

  return {
    statusMsg,
    toastSubtitle,
    ...(cpuNotice ? { cpuNotice } : {}),
  };
}

export function formatSingPendingHudStatus(
  health: Pick<SingerHealthSnapshot, "restarting" | "busy" | "modelLoaded"> | null | undefined
): string | null {
  if (health?.restarting) {
    return HUD_SINGER_RESTARTING;
  }
  return null;
}
