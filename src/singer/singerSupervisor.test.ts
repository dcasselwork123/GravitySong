import { describe, expect, it } from "vitest";
import {
  classifySingFailure,
  computeRenderTimeoutMs,
  createAbandonedPidTracker,
  evaluateSingerHealth,
  formatSingErrorForHud,
  formatSingPendingHudStatus,
  formatSingSuccessForHud,
  HUD_SINGER_CPU_NOTICE,
  HUD_SINGER_NOT_INSTALLED,
  HUD_SINGER_RESTART_FAILED,
  HUD_SINGER_RESTARTING,
  isRawAbortOrTimeoutMessage,
  SINGER_CLIENT_TIMEOUT_MS,
  SINGER_COLD_GPU_BASE_TIMEOUT_MS,
  SINGER_STARTUP_TIMEOUT_MS,
  SINGER_WARM_CPU_BASE_TIMEOUT_MS,
  SINGER_WARM_GPU_BASE_TIMEOUT_MS,
} from "./singerSupervisor";

describe("computeRenderTimeoutMs", () => {
  it("returns ~25s for warm short GPU renders and ~60s for cold GPU renders", () => {
    expect(
      computeRenderTimeoutMs({ device: "cuda", warm: true, bars: 2, syllableCount: 8 })
    ).toBe(SINGER_WARM_GPU_BASE_TIMEOUT_MS);

    expect(
      computeRenderTimeoutMs({ device: "cuda", warm: false, bars: 2, syllableCount: 8 })
    ).toBe(SINGER_COLD_GPU_BASE_TIMEOUT_MS);
  });

  it("scales upward with longer bars and higher syllable count, with sensible caps", () => {
    const shortWarm = computeRenderTimeoutMs({
      device: "cuda",
      warm: true,
      bars: 1,
      syllableCount: 4,
    });
    const longWarm = computeRenderTimeoutMs({
      device: "cuda",
      warm: true,
      bars: 8,
      syllableCount: 48,
    });
    expect(longWarm).toBeGreaterThan(shortWarm);
    expect(longWarm).toBeLessThanOrEqual(55_000);
  });

  it("allows significantly more time for CPU renders than GPU renders", () => {
    const gpuWarm = computeRenderTimeoutMs({
      device: "cuda",
      warm: true,
      bars: 2,
      syllableCount: 10,
    });
    const cpuWarm = computeRenderTimeoutMs({
      device: "cpu",
      warm: true,
      bars: 2,
      syllableCount: 10,
    });
    expect(cpuWarm).toBe(SINGER_WARM_CPU_BASE_TIMEOUT_MS);
    expect(cpuWarm).toBeGreaterThan(gpuWarm * 2);
  });

  it("keeps client timeout large enough for freeze + restart + retry", () => {
    const worstWarmGpu = computeRenderTimeoutMs({
      device: "cuda",
      warm: true,
      bars: 4,
      syllableCount: 24,
    });
    expect(SINGER_CLIENT_TIMEOUT_MS).toBeGreaterThan(
      worstWarmGpu + SINGER_STARTUP_TIMEOUT_MS + worstWarmGpu
    );
  });
});

describe("evaluateSingerHealth", () => {
  it("treats idle or normal in-progress renders as healthy", () => {
    expect(
      evaluateSingerHealth({ ok: true, busy: false, renderingForMs: 0 }, 25_000)
    ).toEqual({ healthy: true, frozen: false });

    expect(
      evaluateSingerHealth({ ok: true, busy: true, renderingForMs: 5_000 }, 25_000)
    ).toEqual({ healthy: true, frozen: false });
  });

  it("flags a render stuck longer than maxRenderMs as frozen even when /health answers ok", () => {
    expect(
      evaluateSingerHealth({ ok: true, busy: true, renderingForMs: 26_500 }, 25_000)
    ).toEqual({ healthy: false, frozen: true, reason: "render_stuck" });
  });

  it("flags null or ok:false as unhealthy", () => {
    expect(evaluateSingerHealth(null, 25_000)).toEqual({
      healthy: false,
      frozen: false,
      reason: "unhealthy",
    });
    expect(evaluateSingerHealth({ ok: false }, 25_000)).toEqual({
      healthy: false,
      frozen: false,
      reason: "unhealthy",
    });
  });
});

describe("classifySingFailure", () => {
  it("restarts and retries once on AbortSignal timeout", () => {
    const timeoutErr = Object.assign(
      new Error("The operation was aborted due to timeout"),
      { name: "TimeoutError" }
    );

    expect(classifySingFailure({ attempt: 0, error: timeoutErr })).toEqual({
      shouldRestart: true,
      shouldRetry: true,
      reason: "timeout",
    });

    expect(classifySingFailure({ attempt: 1, error: timeoutErr })).toEqual({
      shouldRestart: true,
      shouldRetry: false,
      reason: "timeout",
    });
  });

  it("restarts and retries once on connection errors including nested cause", () => {
    const connErr = Object.assign(new TypeError("fetch failed"), {
      cause: { code: "ECONNREFUSED", message: "connect ECONNREFUSED 127.0.0.1:8799" },
    });

    expect(classifySingFailure({ attempt: 0, error: connErr })).toEqual({
      shouldRestart: true,
      shouldRetry: true,
      reason: "connection_error",
    });

    expect(classifySingFailure({ attempt: 1, error: connErr })).toEqual({
      shouldRestart: true,
      shouldRetry: false,
      reason: "connection_error",
    });
  });

  it("restarts and retries once on 502/503/504 upstream statuses", () => {
    expect(classifySingFailure({ attempt: 0, status: 502 })).toEqual({
      shouldRestart: true,
      shouldRetry: true,
      reason: "connection_error",
    });
    expect(classifySingFailure({ attempt: 0, status: 504 })).toEqual({
      shouldRestart: true,
      shouldRetry: true,
      reason: "timeout",
    });
    expect(classifySingFailure({ attempt: 1, status: 502 })).toEqual({
      shouldRestart: true,
      shouldRetry: false,
      reason: "connection_error",
    });
  });

  it("never restarts or retries on validation errors, not-installed, or 500 errors", () => {
    expect(classifySingFailure({ attempt: 0, status: 400 })).toEqual({
      shouldRestart: false,
      shouldRetry: false,
      reason: "validation_error",
    });
    expect(classifySingFailure({ attempt: 0, notInstalled: true })).toEqual({
      shouldRestart: false,
      shouldRetry: false,
      reason: "not_installed",
    });
    expect(classifySingFailure({ attempt: 0, status: 500 })).toEqual({
      shouldRestart: false,
      shouldRetry: false,
      reason: "server_error",
    });
  });
});

describe("createAbandonedPidTracker", () => {
  it("tracks, deduplicates, removes, and bounds abandoned PIDs", () => {
    const tracker = createAbandonedPidTracker(2);
    tracker.add(-1);
    tracker.add(0);
    tracker.add(101);
    tracker.add(101);
    tracker.add(202);
    expect(tracker.list()).toEqual([101, 202]);

    tracker.add(303);
    expect(tracker.list()).toEqual([202, 303]);
    expect(tracker.has(101)).toBe(false);

    tracker.remove(202);
    expect(tracker.list()).toEqual([303]);
    expect(tracker.size()).toBe(1);
  });
});

describe("Studio HUD message mapping", () => {
  it("never exposes raw abort or timeout messages", () => {
    expect(isRawAbortOrTimeoutMessage("The operation was aborted due to timeout")).toBe(true);
    expect(
      formatSingErrorForHud({
        status: 502,
        error: "The operation was aborted due to timeout",
      })
    ).toBe(HUD_SINGER_RESTART_FAILED);

    expect(
      formatSingErrorForHud({
        error: "AbortError: signal timed out",
        networkError: true,
      })
    ).toBe(HUD_SINGER_RESTART_FAILED);

    expect(
      formatSingErrorForHud({
        status: 502,
        restarted: true,
        code: "SINGER_RESTART_FAILED",
        error: "anything",
      })
    ).toBe(HUD_SINGER_RESTART_FAILED);
  });

  it("preserves not-installed and 4xx validation messages", () => {
    expect(formatSingErrorForHud({ status: 503, notInstalled: true })).toBe(
      HUD_SINGER_NOT_INSTALLED
    );
    expect(
      formatSingErrorForHud({ status: 400, error: "Invalid voice name" })
    ).toBe("Invalid voice name");
  });

  it("shows 'Singer restarting…' while health reports restarting", () => {
    expect(formatSingPendingHudStatus({ restarting: true })).toBe(HUD_SINGER_RESTARTING);
    expect(formatSingPendingHudStatus({ restarting: false, busy: true })).toBeNull();
    expect(formatSingPendingHudStatus(null)).toBeNull();
  });

  it("mentions restart on recovered success and emits CPU fallback notice only once", () => {
    const recoveredGpu = formatSingSuccessForHud({
      lyrics: "light it up",
      voice: "female",
      bars: 2,
      device: "cuda",
      renderMs: 4800,
      cached: false,
      restarted: true,
      cpuNotifiedAlready: false,
    });
    expect(recoveredGpu.statusMsg).toBe("Sung: 'light it up' (female, 4.8s on GPU, after restart)");
    expect(recoveredGpu.toastSubtitle).toBe("female · 4.8s on GPU, after restart · 2 bars");
    expect(recoveredGpu.cpuNotice).toBeUndefined();

    const firstCpu = formatSingSuccessForHud({
      lyrics: "feel the beat",
      voice: "male",
      bars: 1,
      device: "cpu",
      renderMs: 18500,
      cached: false,
      restarted: false,
      cpuNotifiedAlready: false,
    });
    expect(firstCpu.cpuNotice).toBe(HUD_SINGER_CPU_NOTICE);
    expect(firstCpu.toastSubtitle).toBe("male · 18.5s on CPU · 1 bar");

    const secondCpu = formatSingSuccessForHud({
      lyrics: "feel the beat again",
      voice: "male",
      bars: 1,
      device: "cpu",
      renderMs: 17200,
      cached: false,
      restarted: false,
      cpuNotifiedAlready: true,
    });
    expect(secondCpu.cpuNotice).toBeUndefined();
  });
});
