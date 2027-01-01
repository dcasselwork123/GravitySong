export type VisualQualityMode = "auto" | "low" | "medium" | "high";
export type QualityTier = "low" | "medium" | "high";

export interface QualityTierConfig {
  tier: QualityTier;
  /** Cap on devicePixelRatio for the canvas backing store. */
  maxPixelRatio: number;
  /** Requested MSAA samples for the scene target (0 = FXAA instead). */
  msaaSamples: number;
  /** Lower bound for dynamic resolution scaling. */
  minRenderScale: number;
  useBloom: boolean;
  bloomScale: number;
  useVolumetricShafts: boolean;
  useVolumetricFogLayer: boolean;
  volumetricShaftCount: number;
  fbmOctaves: number;
  usePmremEnv: boolean;
  particleCount: number;
  /** Final display-space neon grading pass. */
  useColorGrading: boolean;
  /** Key-light shadow map resolution; 0 disables shadows. */
  shadowMapSize: number;
  useRimLight: boolean;
  /** Sky nebula fBM octaves (0 = off; the aurora needs 3+) */
  nebulaOctaves: number;
  starLayers: number;
  /** Dust noise octaves inside light shafts (2+ also adds motes) */
  beamNoiseOctaves: number;
  useFogDrift: boolean;
  usePlanarReflection: boolean;
  planarReflectionScale: number;
}

export interface QualityStats {
  mode: VisualQualityMode;
  activeTier: QualityTier;
  fps: number;
  frameMs: number;
  /** Smoothed GPU time per frame; absent when timer queries are unsupported. */
  gpuMs?: number;
  /** Draw calls in the last rendered frame, post-processing included. */
  drawCalls?: number;
}

export const VISUAL_QUALITY_STORAGE_KEY = "disco_visual_quality_v1";

export const QUALITY_TIER_CONFIGS: Record<QualityTier, QualityTierConfig> = {
  high: {
    tier: "high",
    maxPixelRatio: 2.0,
    msaaSamples: 4,
    minRenderScale: 0.78,
    useBloom: true,
    bloomScale: 1.0,
    useVolumetricShafts: true,
    useVolumetricFogLayer: true,
    volumetricShaftCount: 12,
    fbmOctaves: 5,
    usePmremEnv: true,
    particleCount: 650,
    useColorGrading: true,
    shadowMapSize: 2048,
    useRimLight: true,
    nebulaOctaves: 4,
    starLayers: 2,
    beamNoiseOctaves: 2,
    useFogDrift: true,
    usePlanarReflection: true,
    planarReflectionScale: 0.5,
  },
  medium: {
    tier: "medium",
    maxPixelRatio: 1.35,
    msaaSamples: 2,
    minRenderScale: 0.78,
    useBloom: true,
    bloomScale: 0.75,
    useVolumetricShafts: true,
    useVolumetricFogLayer: false,
    volumetricShaftCount: 6,
    fbmOctaves: 3,
    usePmremEnv: true,
    particleCount: 380,
    useColorGrading: true,
    shadowMapSize: 1024,
    useRimLight: true,
    nebulaOctaves: 3,
    starLayers: 2,
    beamNoiseOctaves: 1,
    useFogDrift: true,
    usePlanarReflection: false,
    planarReflectionScale: 0,
  },
  low: {
    tier: "low",
    maxPixelRatio: 1.0,
    msaaSamples: 0,
    minRenderScale: 0.78,
    useBloom: false,
    bloomScale: 0,
    useVolumetricShafts: false,
    useVolumetricFogLayer: false,
    volumetricShaftCount: 0,
    fbmOctaves: 2,
    usePmremEnv: false,
    particleCount: 180,
    useColorGrading: false,
    shadowMapSize: 0,
    useRimLight: false,
    nebulaOctaves: 0,
    starLayers: 1,
    beamNoiseOctaves: 0,
    useFogDrift: false,
    usePlanarReflection: false,
    planarReflectionScale: 0,
  },
};

export const QUALITY_MODE_CYCLE: readonly VisualQualityMode[] = [
  "auto",
  "high",
  "medium",
  "low",
];

export function isVisualQualityMode(value: unknown): value is VisualQualityMode {
  return value === "auto" || value === "high" || value === "medium" || value === "low";
}

export function loadVisualQualityMode(): VisualQualityMode {
  try {
    const raw = localStorage.getItem(VISUAL_QUALITY_STORAGE_KEY);
    if (isVisualQualityMode(raw)) return raw;
  } catch {
    // ignore storage errors
  }
  return "auto";
}

export function saveVisualQualityMode(mode: VisualQualityMode): void {
  try {
    localStorage.setItem(VISUAL_QUALITY_STORAGE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

export function cycleVisualQualityMode(current: VisualQualityMode): VisualQualityMode {
  const idx = QUALITY_MODE_CYCLE.indexOf(current);
  return QUALITY_MODE_CYCLE[(idx + 1) % QUALITY_MODE_CYCLE.length] ?? "auto";
}

function capitalizeTier(tier: QualityTier): string {
  if (tier === "high") return "High";
  if (tier === "medium") return "Med";
  return "Low";
}

export function formatQualityButtonLabel(
  mode: VisualQualityMode,
  activeTier: QualityTier
): string {
  if (mode === "auto") {
    return `GFX: Auto (${capitalizeTier(activeTier)})`;
  }
  return `GFX: ${capitalizeTier(mode)}`;
}

export interface QualityControllerOptions {
  initialMode?: VisualQualityMode;
  initialTier?: QualityTier;
  emaAlpha?: number;
  stepDownThresholdMs?: number;
  stepDownHoldMs?: number;
  stepUpThresholdMs?: number;
  stepUpHoldMs?: number;
  cooldownMs?: number;
  maxSampleDtMs?: number;
  gpuOverloadMs?: number;
  gpuHeadroomMs?: number;
}

/** Longest frame time still treated as vsync-capped; covers 50 Hz TVs and ~56 Hz panels. */
const VSYNC_TOLERANCE_MS = 20.5;
/** A step-up undone within this window counts as a failed attempt. */
const FAILED_STEP_UP_WINDOW_MS = 20000;
const STABLE_STEP_UP_MS = 60000;
const MAX_STEP_UP_BACKOFF = 8;
/** Extra patience before degrading when GPU time shows shading is not the bottleneck. */
const CPU_BOUND_HOLD_SCALE = 3;

export class QualityController {
  private mode: VisualQualityMode;
  private activeTier: QualityTier;
  private emaFrameMs = 16.67;
  private highLoadMs = 0;
  private lowLoadMs = 0;
  private cooldownRemainingMs = 0;
  private emaGpuMs: number | undefined;
  private drawCalls: number | undefined;
  private sinceStepUpMs = Infinity;
  private stepUpBackoff = 1;

  private readonly emaAlpha: number;
  private readonly stepDownThresholdMs: number;
  private readonly stepDownHoldMs: number;
  private readonly stepUpThresholdMs: number;
  private readonly stepUpHoldMs: number;
  private readonly cooldownMs: number;
  private readonly maxSampleDtMs: number;
  private readonly gpuOverloadMs: number;
  private readonly gpuHeadroomMs: number;

  constructor(opts: QualityControllerOptions = {}) {
    this.mode = opts.initialMode ?? "auto";
    this.activeTier =
      this.mode === "auto" ? (opts.initialTier ?? "high") : this.mode;
    this.emaAlpha = opts.emaAlpha ?? 0.14;
    this.stepDownThresholdMs = opts.stepDownThresholdMs ?? 24;
    this.stepDownHoldMs = opts.stepDownHoldMs ?? 1500;
    this.stepUpThresholdMs = opts.stepUpThresholdMs ?? 13;
    this.stepUpHoldMs = opts.stepUpHoldMs ?? 4000;
    this.cooldownMs = opts.cooldownMs ?? 1500;
    this.maxSampleDtMs = opts.maxSampleDtMs ?? 120;
    this.gpuOverloadMs = opts.gpuOverloadMs ?? 16.5;
    this.gpuHeadroomMs = opts.gpuHeadroomMs ?? 6;
  }

  public setMode(mode: VisualQualityMode): boolean {
    const prevTier = this.activeTier;
    this.mode = mode;
    this.highLoadMs = 0;
    this.lowLoadMs = 0;
    this.cooldownRemainingMs = 0;
    this.emaGpuMs = undefined;
    this.sinceStepUpMs = Infinity;
    this.stepUpBackoff = 1;
    if (mode === "auto") {
      this.activeTier = "high";
      this.emaFrameMs = 16.67;
    } else {
      this.activeTier = mode;
    }
    return this.activeTier !== prevTier;
  }

  public getMode(): VisualQualityMode {
    return this.mode;
  }

  public getActiveTier(): QualityTier {
    return this.activeTier;
  }

  public getTierConfig(): QualityTierConfig {
    return QUALITY_TIER_CONFIGS[this.activeTier];
  }

  public getStats(): QualityStats {
    const safeMs = Math.max(0.5, this.emaFrameMs);
    const stats: QualityStats = {
      mode: this.mode,
      activeTier: this.activeTier,
      fps: Math.round(1000 / safeMs),
      frameMs: Math.round(safeMs * 10) / 10,
    };
    if (this.emaGpuMs !== undefined) {
      stats.gpuMs = Math.round(this.emaGpuMs * 100) / 100;
    }
    if (this.drawCalls !== undefined) stats.drawCalls = this.drawCalls;
    return stats;
  }

  /** Feeds a measured GPU frame time. Without samples, scaling uses frame time alone. */
  public recordGpuTime(gpuMs: number): void {
    if (!Number.isFinite(gpuMs) || gpuMs <= 0) return;
    this.emaGpuMs =
      this.emaGpuMs === undefined
        ? gpuMs
        : this.emaGpuMs * (1 - this.emaAlpha) + gpuMs * this.emaAlpha;
  }

  public recordDrawCalls(count: number): void {
    this.drawCalls = count;
  }

  /**
   * Records a frame delta in milliseconds and updates auto-scaling tier.
   * Returns true if the active quality tier changed.
   */
  public recordFrame(dtMs: number): boolean {
    if (!Number.isFinite(dtMs) || dtMs <= 0) return false;
    // Ignore huge pauses (e.g. tab resume or debugger pause) so they never cause false step-downs
    if (dtMs > this.maxSampleDtMs) return false;

    this.emaFrameMs =
      this.emaFrameMs * (1 - this.emaAlpha) + dtMs * this.emaAlpha;

    if (this.mode !== "auto") {
      return false;
    }

    this.sinceStepUpMs += dtMs;
    if (this.sinceStepUpMs > STABLE_STEP_UP_MS) this.stepUpBackoff = 1;

    if (this.cooldownRemainingMs > 0) {
      this.cooldownRemainingMs = Math.max(0, this.cooldownRemainingMs - dtMs);
      return false;
    }

    if (this.isOverloaded()) {
      this.highLoadMs += dtMs;
      this.lowLoadMs = 0;
      if (this.highLoadMs >= this.requiredStepDownHoldMs()) {
        const next = this.stepDown(this.activeTier);
        this.highLoadMs = 0;
        if (next !== this.activeTier) {
          if (this.sinceStepUpMs < FAILED_STEP_UP_WINDOW_MS) {
            this.stepUpBackoff = Math.min(MAX_STEP_UP_BACKOFF, this.stepUpBackoff * 2);
          }
          this.changeTier(next);
          return true;
        }
      }
    } else if (this.hasHeadroom()) {
      this.lowLoadMs += dtMs;
      this.highLoadMs = 0;
      if (this.lowLoadMs >= this.stepUpHoldMs * this.stepUpBackoff) {
        const next = this.stepUp(this.activeTier);
        this.lowLoadMs = 0;
        if (next !== this.activeTier) {
          this.changeTier(next);
          this.sinceStepUpMs = 0;
          return true;
        }
      }
    } else {
      // Deadband: reset accumulators for hysteresis stability
      this.highLoadMs = 0;
      this.lowLoadMs = 0;
    }

    return false;
  }

  private isOverloaded(): boolean {
    if (this.emaFrameMs > this.stepDownThresholdMs) return true;
    return (
      this.emaGpuMs !== undefined &&
      this.emaGpuMs > this.gpuOverloadMs &&
      this.emaFrameMs > VSYNC_TOLERANCE_MS
    );
  }

  private hasHeadroom(): boolean {
    if (this.emaGpuMs === undefined) return this.emaFrameMs < this.stepUpThresholdMs;
    // Vsync pins frame time at 16.7ms on 60 Hz displays, so only GPU time reveals headroom there
    return (
      this.emaGpuMs < this.gpuHeadroomMs && this.emaFrameMs < VSYNC_TOLERANCE_MS
    );
  }

  private requiredStepDownHoldMs(): number {
    const gpuIsIdle =
      this.emaGpuMs !== undefined && this.emaGpuMs < this.gpuOverloadMs / 2;
    return gpuIsIdle ? this.stepDownHoldMs * CPU_BOUND_HOLD_SCALE : this.stepDownHoldMs;
  }

  private changeTier(next: QualityTier): void {
    this.activeTier = next;
    this.cooldownRemainingMs = this.cooldownMs;
    this.emaGpuMs = undefined;
  }

  private stepDown(tier: QualityTier): QualityTier {
    if (tier === "high") return "medium";
    if (tier === "medium") return "low";
    return "low";
  }

  private stepUp(tier: QualityTier): QualityTier {
    if (tier === "low") return "medium";
    if (tier === "medium") return "high";
    return "high";
  }
}
