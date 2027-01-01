export type VisualQualityMode = "auto" | "low" | "medium" | "high";
export type QualityTier = "low" | "medium" | "high";

export interface QualityTierConfig {
  tier: QualityTier;
  maxPixelRatio: number;
  useBloom: boolean;
  bloomScale: number;
  useVolumetricShafts: boolean;
  useVolumetricFogLayer: boolean;
  volumetricShaftCount: number;
  fbmOctaves: number;
  usePmremEnv: boolean;
  particleCount: number;
  /** Sky nebula fBM octaves (0 = off; the aurora needs 3+) */
  nebulaOctaves: number;
  starLayers: number;
  /** Dust noise octaves inside light shafts (2+ also adds motes) */
  beamNoiseOctaves: number;
  useFogDrift: boolean;
}

export interface QualityStats {
  mode: VisualQualityMode;
  activeTier: QualityTier;
  fps: number;
  frameMs: number;
}

export const VISUAL_QUALITY_STORAGE_KEY = "disco_visual_quality_v1";

export const QUALITY_TIER_CONFIGS: Record<QualityTier, QualityTierConfig> = {
  high: {
    tier: "high",
    maxPixelRatio: 1.5,
    useBloom: true,
    bloomScale: 1.0,
    useVolumetricShafts: true,
    useVolumetricFogLayer: true,
    volumetricShaftCount: 12,
    fbmOctaves: 5,
    usePmremEnv: true,
    particleCount: 650,
    nebulaOctaves: 4,
    starLayers: 2,
    beamNoiseOctaves: 2,
    useFogDrift: true,
  },
  medium: {
    tier: "medium",
    maxPixelRatio: 1.15,
    useBloom: true,
    bloomScale: 0.75,
    useVolumetricShafts: true,
    useVolumetricFogLayer: false,
    volumetricShaftCount: 6,
    fbmOctaves: 3,
    usePmremEnv: true,
    particleCount: 380,
    nebulaOctaves: 3,
    starLayers: 2,
    beamNoiseOctaves: 1,
    useFogDrift: true,
  },
  low: {
    tier: "low",
    maxPixelRatio: 0.85,
    useBloom: false,
    bloomScale: 0,
    useVolumetricShafts: false,
    useVolumetricFogLayer: false,
    volumetricShaftCount: 0,
    fbmOctaves: 2,
    usePmremEnv: false,
    particleCount: 180,
    nebulaOctaves: 0,
    starLayers: 1,
    beamNoiseOctaves: 0,
    useFogDrift: false,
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
}

export class QualityController {
  private mode: VisualQualityMode;
  private activeTier: QualityTier;
  private emaFrameMs = 16.67;
  private highLoadMs = 0;
  private lowLoadMs = 0;
  private cooldownRemainingMs = 0;

  private readonly emaAlpha: number;
  private readonly stepDownThresholdMs: number;
  private readonly stepDownHoldMs: number;
  private readonly stepUpThresholdMs: number;
  private readonly stepUpHoldMs: number;
  private readonly cooldownMs: number;
  private readonly maxSampleDtMs: number;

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
  }

  public setMode(mode: VisualQualityMode): boolean {
    const prevTier = this.activeTier;
    this.mode = mode;
    this.highLoadMs = 0;
    this.lowLoadMs = 0;
    this.cooldownRemainingMs = 0;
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
    return {
      mode: this.mode,
      activeTier: this.activeTier,
      fps: Math.round(1000 / safeMs),
      frameMs: Math.round(safeMs * 10) / 10,
    };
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

    if (this.cooldownRemainingMs > 0) {
      this.cooldownRemainingMs = Math.max(0, this.cooldownRemainingMs - dtMs);
      return false;
    }

    if (this.emaFrameMs > this.stepDownThresholdMs) {
      this.highLoadMs += dtMs;
      this.lowLoadMs = 0;
      if (this.highLoadMs >= this.stepDownHoldMs) {
        const next = this.stepDown(this.activeTier);
        this.highLoadMs = 0;
        if (next !== this.activeTier) {
          this.activeTier = next;
          this.cooldownRemainingMs = this.cooldownMs;
          return true;
        }
      }
    } else if (this.emaFrameMs < this.stepUpThresholdMs) {
      this.lowLoadMs += dtMs;
      this.highLoadMs = 0;
      if (this.lowLoadMs >= this.stepUpHoldMs) {
        const next = this.stepUp(this.activeTier);
        this.lowLoadMs = 0;
        if (next !== this.activeTier) {
          this.activeTier = next;
          this.cooldownRemainingMs = this.cooldownMs;
          return true;
        }
      }
    } else {
      // Deadband [13ms, 24ms]: reset accumulators for hysteresis stability
      this.highLoadMs = 0;
      this.lowLoadMs = 0;
    }

    return false;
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
