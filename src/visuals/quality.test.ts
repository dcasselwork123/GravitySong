import { describe, expect, it } from "vitest";
import {
  QUALITY_TIER_CONFIGS,
  QualityController,
  cycleVisualQualityMode,
  formatQualityButtonLabel,
} from "./quality";

function feedFrames(
  ctrl: QualityController,
  dtMs: number,
  totalMs: number
): number {
  let changes = 0;
  let elapsed = 0;
  while (elapsed < totalMs) {
    if (ctrl.recordFrame(dtMs)) changes++;
    elapsed += dtMs;
  }
  return changes;
}

describe("Visual QualityController & tier budgets", () => {
  it("defines progressive GPU budgets across high, medium, and low tiers", () => {
    const { high, medium, low } = QUALITY_TIER_CONFIGS;

    expect(high.maxPixelRatio).toBeCloseTo(2.0, 2);
    expect(medium.maxPixelRatio).toBeCloseTo(1.35, 2);
    expect(low.maxPixelRatio).toBeCloseTo(1.0, 2);

    expect([high.msaaSamples, medium.msaaSamples, low.msaaSamples]).toEqual([4, 2, 0]);
    for (const cfg of [high, medium, low]) {
      expect(cfg.minRenderScale).toBeCloseTo(0.78, 2);
    }

    expect(high.useBloom).toBe(true);
    expect(high.bloomScale).toBe(1.0);
    expect(medium.useBloom).toBe(true);
    expect(medium.bloomScale).toBe(0.75);
    expect(low.useBloom).toBe(false);
    expect(low.bloomScale).toBe(0);

    expect(high.useVolumetricShafts).toBe(true);
    expect(high.useVolumetricFogLayer).toBe(true);
    expect(medium.useVolumetricShafts).toBe(true);
    expect(medium.useVolumetricFogLayer).toBe(false);
    expect(low.useVolumetricShafts).toBe(false);
    expect(low.useVolumetricFogLayer).toBe(false);

    expect(high.fbmOctaves).toBeGreaterThan(medium.fbmOctaves);
    expect(medium.fbmOctaves).toBeGreaterThan(low.fbmOctaves);

    expect(high.usePmremEnv).toBe(true);
    expect(medium.usePmremEnv).toBe(true);
    expect(low.usePmremEnv).toBe(false);

    expect(high.shadowMapSize).toBe(2048);
    expect(medium.shadowMapSize).toBe(1024);
    expect(low.shadowMapSize).toBe(0);
    expect(low.useRimLight).toBe(false);
    expect(high.nebulaOctaves).toBeGreaterThan(medium.nebulaOctaves);
    expect(medium.nebulaOctaves).toBeGreaterThan(low.nebulaOctaves);
    expect(high.beamNoiseOctaves).toBeGreaterThan(medium.beamNoiseOctaves);
    expect(medium.beamNoiseOctaves).toBeGreaterThan(low.beamNoiseOctaves);
    expect(low.starLayers).toBeGreaterThanOrEqual(1);
    expect(low.useFogDrift).toBe(false);
    expect(high.usePlanarReflection).toBe(true);
    expect(high.planarReflectionScale).toBe(0.5);
    expect(medium.usePlanarReflection).toBe(false);
    expect(low.usePlanarReflection).toBe(false);
  });

  it("steps down from high -> medium -> low on sustained >24ms frame times", () => {
    const ctrl = new QualityController({ initialMode: "auto", initialTier: "high" });
    expect(ctrl.getActiveTier()).toBe("high");

    // Feed 32ms (~31fps) frames for ~2.2s (enough for EMA to cross 24ms and hold 1.5s)
    const firstChanges = feedFrames(ctrl, 32, 2200);
    expect(firstChanges).toBe(1);
    expect(ctrl.getActiveTier()).toBe("medium");

    // Continue heavy load past cooldown (1.5s) + stepDownHold (1.5s) -> drops to low
    const secondChanges = feedFrames(ctrl, 34, 3400);
    expect(secondChanges).toBe(1);
    expect(ctrl.getActiveTier()).toBe("low");

    // Stays clamped at low even under continued heavy load
    const thirdChanges = feedFrames(ctrl, 40, 3500);
    expect(thirdChanges).toBe(0);
    expect(ctrl.getActiveTier()).toBe("low");
  });

  it("steps back up from low -> medium -> high on sustained <13ms frame times", () => {
    const ctrl = new QualityController({ initialMode: "auto", initialTier: "low" });
    expect(ctrl.getActiveTier()).toBe("low");

    // Feed 9ms (~111fps) frames for ~4.8s -> steps up to medium
    const firstUp = feedFrames(ctrl, 9, 4800);
    expect(firstUp).toBe(1);
    expect(ctrl.getActiveTier()).toBe("medium");

    // Continue fast frames past cooldown (1.5s) + stepUpHold (4s) -> steps up to high
    const secondUp = feedFrames(ctrl, 9, 6000);
    expect(secondUp).toBe(1);
    expect(ctrl.getActiveTier()).toBe("high");

    // Stays clamped at high
    expect(feedFrames(ctrl, 8, 6000)).toBe(0);
    expect(ctrl.getActiveTier()).toBe("high");
  });

  it("prevents oscillation via deadband hysteresis, cooldown, and outlier clamping", () => {
    const ctrl = new QualityController({ initialMode: "auto", initialTier: "high" });

    // Brief 600ms spike (< 1500ms hold) followed by normal 16.6ms frames should NOT step down
    feedFrames(ctrl, 34, 600);
    feedFrames(ctrl, 16.6, 1500);
    expect(ctrl.getActiveTier()).toBe("high");

    // Huge tab-resume pause deltas (>120ms) are ignored
    for (let i = 0; i < 20; i++) {
      expect(ctrl.recordFrame(500)).toBe(false);
    }
    expect(ctrl.getActiveTier()).toBe("high");

    // Deadband [13ms, 24ms] never triggers a tier switch
    feedFrames(ctrl, 18, 8000);
    expect(ctrl.getActiveTier()).toBe("high");
  });

  it("respects manual quality modes and cycles Auto -> High -> Medium -> Low", () => {
    const ctrl = new QualityController({ initialMode: "high" });
    expect(ctrl.getActiveTier()).toBe("high");

    // Manual mode ignores heavy frames
    feedFrames(ctrl, 40, 5000);
    expect(ctrl.getActiveTier()).toBe("high");

    expect(ctrl.setMode("medium")).toBe(true);
    expect(ctrl.getActiveTier()).toBe("medium");
    expect(ctrl.getTierConfig().bloomScale).toBe(0.75);

    expect(cycleVisualQualityMode("auto")).toBe("high");
    expect(cycleVisualQualityMode("high")).toBe("medium");
    expect(cycleVisualQualityMode("medium")).toBe("low");
    expect(cycleVisualQualityMode("low")).toBe("auto");

    expect(formatQualityButtonLabel("auto", "high")).toBe("GFX: Auto (High)");
    expect(formatQualityButtonLabel("auto", "medium")).toBe("GFX: Auto (Med)");
    expect(formatQualityButtonLabel("low", "low")).toBe("GFX: Low");
  });

  it("resets activeTier to high and clears EMA/hysteresis when switching to auto", () => {
    const ctrl = new QualityController({ initialMode: "low" });
    expect(ctrl.getActiveTier()).toBe("low");

    // Accumulate heavy frame times while in manual low mode
    feedFrames(ctrl, 42, 3000);
    expect(ctrl.getStats().frameMs).toBeGreaterThan(35);

    // Cycling Low -> Auto should immediately start at High with reset EMA/hysteresis
    expect(ctrl.setMode("auto")).toBe(true);
    expect(ctrl.getMode()).toBe("auto");
    expect(ctrl.getActiveTier()).toBe("high");
    expect(ctrl.getStats().frameMs).toBeCloseTo(16.7, 1);

    // Normal 16ms frames should stay at High without stepping down
    expect(feedFrames(ctrl, 16, 3000)).toBe(0);
    expect(ctrl.getActiveTier()).toBe("high");

    // Only sustained heavy load should step down from High -> Medium
    expect(feedFrames(ctrl, 32, 2200)).toBe(1);
    expect(ctrl.getActiveTier()).toBe("medium");
  });
});

describe("QualityController GPU telemetry", () => {
  function feedGpuFrames(
    ctrl: QualityController,
    dtMs: number,
    gpuMs: number,
    totalMs: number
  ): number {
    let changes = 0;
    for (let elapsed = 0; elapsed < totalMs; elapsed += dtMs) {
      ctrl.recordGpuTime(gpuMs);
      if (ctrl.recordFrame(dtMs)) changes++;
    }
    return changes;
  }

  it("enables color grading on high and medium only", () => {
    expect(QUALITY_TIER_CONFIGS.high.useColorGrading).toBe(true);
    expect(QUALITY_TIER_CONFIGS.medium.useColorGrading).toBe(true);
    expect(QUALITY_TIER_CONFIGS.low.useColorGrading).toBe(false);
  });

  it("omits optional stats until they are measured", () => {
    const ctrl = new QualityController();
    expect(ctrl.getStats()).not.toHaveProperty("gpuMs");
    expect(ctrl.getStats()).not.toHaveProperty("drawCalls");

    ctrl.recordGpuTime(NaN);
    expect(ctrl.getStats().gpuMs).toBeUndefined();
    ctrl.recordGpuTime(4.25);
    ctrl.recordDrawCalls(42);
    expect(ctrl.getStats()).toMatchObject({ gpuMs: 4.25, drawCalls: 42, fps: 60 });
  });

  it("recovers on a vsynced display only when the GPU has headroom", () => {
    const idle = new QualityController({ initialTier: "medium" });
    expect(feedGpuFrames(idle, 16.67, 3, 5000)).toBe(1);
    expect(idle.getActiveTier()).toBe("high");

    const pal = new QualityController({ initialTier: "medium" });
    expect(feedGpuFrames(pal, 20, 3, 5000)).toBe(1);

    const busy = new QualityController({ initialTier: "medium" });
    expect(feedGpuFrames(busy, 16.67, 10, 10000)).toBe(0);
  });

  it("steps down when GPU time alone breaks the 60 fps budget", () => {
    const ctrl = new QualityController({ initialTier: "high" });
    expect(feedGpuFrames(ctrl, 21, 20, 2500)).toBe(1);
    expect(ctrl.getActiveTier()).toBe("medium");
    expect(ctrl.getStats().gpuMs).toBeDefined();
  });

  it("waits longer before degrading when the GPU is not the bottleneck", () => {
    const ctrl = new QualityController({ initialTier: "high" });
    expect(feedGpuFrames(ctrl, 32, 3, 3000)).toBe(0);
    expect(feedGpuFrames(ctrl, 32, 3, 3000)).toBe(1);
  });

  it("backs off step-ups after one fails", () => {
    const ctrl = new QualityController({ initialTier: "medium" });
    expect(feedFrames(ctrl, 9, 4800)).toBe(1);
    expect(feedFrames(ctrl, 32, 4000)).toBe(1);
    expect(ctrl.getActiveTier()).toBe("medium");
    // 1.5s cooldown + 4s hold would normally be enough to step up again
    expect(feedFrames(ctrl, 9, 7000)).toBe(0);
    expect(feedFrames(ctrl, 9, 4000)).toBe(1);
  });
});
