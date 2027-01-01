import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import type { Pass } from "three/examples/jsm/postprocessing/Pass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { FXAAShader } from "three/examples/jsm/shaders/FXAAShader.js";
import type { QualityTierConfig } from "./quality";

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

export interface PixelSize {
  width: number;
  height: number;
}

/** Physical backing size; CSS sizes may be fractional under OS display scaling. */
export function computeBackingSize(
  cssWidth: number,
  cssHeight: number,
  pixelRatio: number
): PixelSize {
  return {
    width: Math.max(1, Math.round(cssWidth * pixelRatio)),
    height: Math.max(1, Math.round(cssHeight * pixelRatio)),
  };
}

export function resolvePixelRatio(devicePixelRatio: number, maxPixelRatio: number): number {
  const dpr =
    Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.min(dpr, maxPixelRatio);
}

// ---------------------------------------------------------------------------
// MSAA support
// ---------------------------------------------------------------------------

/** Largest supported sample count that does not exceed the request (0 = no MSAA). */
export function resolveMsaaSamples(
  requested: number,
  supported: readonly number[]
): number {
  let best = 0;
  for (const s of supported) {
    if (s > 1 && s <= requested && s > best) best = s;
  }
  return best;
}

interface HdrTargetSupport {
  type: THREE.TextureDataType;
  samples: number[];
}

function detectHdrTargetSupport(renderer: THREE.WebGLRenderer): HdrTargetSupport {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const isWebGL2 = typeof gl.getInternalformatParameter === "function";
  const hdr =
    isWebGL2 &&
    (renderer.extensions.has("EXT_color_buffer_float") ||
      renderer.extensions.has("EXT_color_buffer_half_float"));
  if (!isWebGL2) return { type: THREE.UnsignedByteType, samples: [] };

  const counts = gl.getInternalformatParameter(
    gl.RENDERBUFFER,
    hdr ? gl.RGBA16F : gl.RGBA8,
    gl.SAMPLES
  ) as Int32Array | null;
  return {
    type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
    samples: counts ? Array.from(counts) : [],
  };
}

// ---------------------------------------------------------------------------
// Dynamic resolution scaling
// ---------------------------------------------------------------------------

export interface DynamicResolutionOptions {
  minScale?: number;
  maxScale?: number;
  steps?: number;
  scaleDownMs?: number;
  scaleUpMs?: number;
  downHoldMs?: number;
  upHoldMs?: number;
  maxUpHoldMs?: number;
  cooldownMs?: number;
  warmupMs?: number;
  emaAlpha?: number;
  maxSampleMs?: number;
}

/**
 * Hysteresis-stabilized render scale. Moves one small step at a time, and doubles the
 * wait before the next scale-up whenever the previous one had to be undone.
 */
export class DynamicResolutionScaler {
  private readonly maxScale: number;
  private readonly steps: number;
  private readonly scaleDownMs: number;
  private readonly scaleUpMs: number;
  private readonly downHoldMs: number;
  private readonly baseUpHoldMs: number;
  private readonly maxUpHoldMs: number;
  private readonly cooldownMs: number;
  private readonly warmupMs: number;
  private readonly emaAlpha: number;
  private readonly maxSampleMs: number;

  private minScale: number;
  private level = 0;
  private ema: number | null = null;
  private highMs = 0;
  private lowMs = 0;
  private settleMs: number;
  private upHoldMs: number;
  private sinceUpMs = Infinity;

  constructor(opts: DynamicResolutionOptions = {}) {
    this.minScale = opts.minScale ?? 0.78;
    this.maxScale = opts.maxScale ?? 1;
    this.steps = opts.steps ?? 4;
    this.scaleDownMs = opts.scaleDownMs ?? 15.5;
    this.scaleUpMs = opts.scaleUpMs ?? 13;
    this.downHoldMs = opts.downHoldMs ?? 450;
    this.baseUpHoldMs = opts.upHoldMs ?? 2500;
    this.maxUpHoldMs = opts.maxUpHoldMs ?? 40_000;
    this.cooldownMs = opts.cooldownMs ?? 500;
    this.warmupMs = opts.warmupMs ?? 1000;
    this.emaAlpha = opts.emaAlpha ?? 0.14;
    this.maxSampleMs = opts.maxSampleMs ?? 120;
    this.settleMs = this.warmupMs;
    this.upHoldMs = this.baseUpHoldMs;
  }

  public getScale(): number {
    const range = this.maxScale - this.minScale;
    return this.maxScale - (range * this.level) / this.steps;
  }

  /** Returns to full resolution, e.g. after a tier change or window resize. */
  public reset(minScale = this.minScale): void {
    this.minScale = minScale;
    this.level = 0;
    this.upHoldMs = this.baseUpHoldMs;
    this.sinceUpMs = Infinity;
    this.settle(this.warmupMs);
  }

  /** Drops timing history but keeps the current scale, e.g. after the tab was hidden. */
  public clearHistory(): void {
    this.settle(this.warmupMs);
  }

  /**
   * @param loadMs frame cost: GPU time, or the frame interval when GPU time is unavailable
   * @param dtMs wall time since the previous sample
   * @param refreshMs display interval; pass only when loadMs is a vsync-locked frame interval
   * @returns true if the scale changed
   */
  public record(loadMs: number, dtMs: number, refreshMs = 0): boolean {
    if (!Number.isFinite(loadMs) || loadMs <= 0) return false;
    if (!Number.isFinite(dtMs) || dtMs <= 0) return false;
    if (loadMs > this.maxSampleMs || dtMs > this.maxSampleMs) return false;

    this.sinceUpMs += dtMs;
    if (this.settleMs > 0) {
      this.settleMs -= dtMs;
      return false;
    }

    this.ema =
      this.ema === null ? loadMs : this.ema + (loadMs - this.ema) * this.emaAlpha;

    // A healthy vsync-locked 60Hz frame lasts 16.7ms, so never ask for less than the display allows.
    const downMs = Math.max(this.scaleDownMs, refreshMs * 1.12);
    const upMs = Math.max(this.scaleUpMs, refreshMs * 1.04);

    if (this.ema > downMs) {
      this.lowMs = 0;
      this.highMs += dtMs;
      if (this.highMs >= this.downHoldMs && this.level < this.steps) {
        const undoesRecentUp = this.sinceUpMs < this.baseUpHoldMs * 2;
        this.upHoldMs = undoesRecentUp
          ? Math.min(this.maxUpHoldMs, this.upHoldMs * 2)
          : this.baseUpHoldMs;
        this.level++;
        this.settle(this.cooldownMs);
        return true;
      }
    } else if (this.ema < upMs) {
      this.highMs = 0;
      this.lowMs += dtMs;
      if (this.lowMs >= this.upHoldMs && this.level > 0) {
        this.level--;
        this.sinceUpMs = 0;
        this.settle(this.cooldownMs);
        return true;
      }
    } else {
      this.highMs = 0;
      this.lowMs = 0;
    }
    return false;
  }

  private settle(ms: number): void {
    this.settleMs = ms;
    this.ema = null;
    this.highMs = 0;
    this.lowMs = 0;
  }
}

/** Estimates the display interval from the fastest recent frames, capped at 60Hz. */
export class RefreshIntervalEstimator {
  private static readonly WINDOW = 90;
  private static readonly MAX_MS = 1000 / 60;
  private readonly samples: number[] = [];
  private cursor = 0;
  private estimate = RefreshIntervalEstimator.MAX_MS;

  public record(dtMs: number): number {
    if (!Number.isFinite(dtMs) || dtMs <= 0) return this.estimate;
    this.samples[this.cursor] = dtMs;
    this.cursor = (this.cursor + 1) % RefreshIntervalEstimator.WINDOW;
    if (this.cursor % 30 === 0) {
      const sorted = [...this.samples].sort((a, b) => a - b);
      const p10 = sorted[Math.floor(sorted.length * 0.1)]!;
      this.estimate = Math.min(RefreshIntervalEstimator.MAX_MS, p10);
    }
    return this.estimate;
  }
}

// ---------------------------------------------------------------------------
// GPU timing
// ---------------------------------------------------------------------------

interface DisjointTimerQueryExt {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
}

const MAX_PENDING_QUERIES = 4;

/** Non-blocking GPU frame timer. Results arrive a few frames late. */
class GpuFrameTimer {
  private readonly ext: DisjointTimerQueryExt | null;
  private readonly pending: WebGLQuery[] = [];
  private readonly free: WebGLQuery[] = [];
  private active = false;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.ext =
      typeof gl.createQuery === "function"
        ? (gl.getExtension(
            "EXT_disjoint_timer_query_webgl2"
          ) as DisjointTimerQueryExt | null)
        : null;
  }

  public get supported(): boolean {
    return this.ext !== null;
  }

  public begin(): void {
    if (!this.ext || this.pending.length >= MAX_PENDING_QUERIES) return;
    const query = this.free.pop() ?? this.gl.createQuery();
    if (!query) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, query);
    this.pending.push(query);
    this.active = true;
  }

  public end(): void {
    if (!this.ext || !this.active) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.active = false;
  }

  /** Newest finished measurement in ms, or null when none is ready. */
  public poll(): number | null {
    if (!this.ext || this.pending.length === 0) return null;
    const { gl } = this;
    const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT) as boolean;
    let latest: number | null = null;
    while (this.pending.length > 0) {
      const query = this.pending[0]!;
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) break;
      const ns = gl.getQueryParameter(query, gl.QUERY_RESULT) as number;
      this.pending.shift();
      this.free.push(query);
      if (!disjoint && ns > 0) latest = ns / 1e6;
    }
    return latest;
  }

  public dispose(): void {
    this.end();
    for (const q of [...this.pending, ...this.free]) this.gl.deleteQuery(q);
    this.pending.length = 0;
    this.free.length = 0;
  }
}

// ---------------------------------------------------------------------------
// Post-process AA
// ---------------------------------------------------------------------------

/** FXAA with adjustable subpixel blending; the stock value of 1.0 visibly softens text. */
export function createFxaaShader(subpixelBlending: number): typeof FXAAShader {
  return {
    ...FXAAShader,
    fragmentShader: FXAAShader.fragmentShader.replace(
      /float _SubpixelBlending = [\d.]+;/,
      `float _SubpixelBlending = ${subpixelBlending.toFixed(2)};`
    ),
  };
}

const FXAA_SUBPIXEL_WITH_MSAA = 0.25;
const FXAA_SUBPIXEL_ONLY = 0.75;

// ---------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------

export interface AaPipelineStats {
  width: number;
  height: number;
  renderWidth: number;
  renderHeight: number;
  renderScale: number;
  msaaSamples: number;
  gpuMs: number | null;
}

/** Frames without any GPU timing result before falling back to frame intervals. */
const GPU_TIMER_GRACE_FRAMES = 120;

/**
 * Scene (MSAA, HDR) -> effect passes -> OutputPass -> FXAA -> canvas.
 *
 * The canvas always keeps its full backing resolution. Dynamic resolution only resizes the
 * internal targets, and the last pass upscales, so canvas consumers never see a resize.
 */
export class AaPipeline {
  public readonly composer: EffectComposer;

  private readonly sceneTarget: THREE.WebGLRenderTarget;
  private readonly outputPass = new OutputPass();
  private readonly fxaaSoft: ShaderPass;
  private readonly fxaaStrong: ShaderPass;
  private readonly support: HdrTargetSupport;
  private readonly timer: GpuFrameTimer;
  private readonly refresh = new RefreshIntervalEstimator();
  private readonly scaler = new DynamicResolutionScaler();

  private bloomPass: Pass | null = null;
  private bloomEnabled = true;
  private bloomSize: PixelSize = { width: 1, height: 1 };
  private backing: PixelSize = { width: 1, height: 1 };
  private renderSize: PixelSize = { width: 1, height: 1 };
  private tier: QualityTierConfig["tier"] | null = null;
  private framesWithoutGpuTime = 0;
  private msSinceGpuSample = 0;
  private gpuMs: number | null = null;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    camera: THREE.Camera
  ) {
    this.support = detectHdrTargetSupport(renderer);
    this.timer = new GpuFrameTimer(renderer.getContext() as WebGL2RenderingContext);

    const postTarget = new THREE.WebGLRenderTarget(1, 1, {
      type: this.support.type,
      depthBuffer: false,
    });
    postTarget.texture.name = "AaPipeline.post";
    this.sceneTarget = new THREE.WebGLRenderTarget(1, 1, {
      type: this.support.type,
      resolveDepthBuffer: false,
    });
    this.sceneTarget.texture.name = "AaPipeline.scene";

    this.composer = new EffectComposer(renderer, postTarget);
    // Only the scene needs MSAA and depth; EffectComposer would otherwise pay for both twice.
    this.composer.renderTarget2.dispose();
    this.composer.renderTarget2 = this.sceneTarget;
    // Sizes are passed in physical pixels.
    this.composer.setPixelRatio(1);

    this.fxaaSoft = new ShaderPass(createFxaaShader(FXAA_SUBPIXEL_WITH_MSAA));
    this.fxaaStrong = new ShaderPass(createFxaaShader(FXAA_SUBPIXEL_ONLY));
    this.composer.addPass(new RenderPass(scene, camera));
    this.composer.addPass(this.outputPass);
    this.composer.addPass(this.fxaaSoft);
    this.composer.addPass(this.fxaaStrong);
  }

  /** Inserts a linear-HDR effect before tone mapping. The pipeline disposes it. */
  public addEffectPass(pass: Pass): void {
    this.composer.insertPass(pass, this.composer.passes.indexOf(this.outputPass));
  }

  /** Adds the bloom pass, whose size and enabled state follow the quality tier. */
  public setBloomPass(pass: Pass): void {
    this.bloomPass = pass;
    this.addEffectPass(pass);
  }

  public configure(
    cfg: QualityTierConfig,
    cssWidth: number,
    cssHeight: number,
    devicePixelRatio: number
  ): void {
    const pixelRatio = resolvePixelRatio(devicePixelRatio, cfg.maxPixelRatio);
    const backing = computeBackingSize(cssWidth, cssHeight, pixelRatio);
    const sizeChanged =
      backing.width !== this.backing.width || backing.height !== this.backing.height;

    if (sizeChanged || this.renderer.getPixelRatio() !== pixelRatio) {
      // The epsilon keeps three's floor(size * ratio) from losing a pixel to rounding error.
      this.renderer.setDrawingBufferSize(
        (backing.width + 0.01) / pixelRatio,
        (backing.height + 0.01) / pixelRatio,
        pixelRatio
      );
    }
    this.backing = backing;

    const samples = resolveMsaaSamples(cfg.msaaSamples, this.support.samples);
    if (samples !== this.sceneTarget.samples) {
      this.sceneTarget.dispose();
      this.sceneTarget.samples = samples;
    }
    this.fxaaSoft.enabled = samples > 0;
    this.fxaaStrong.enabled = samples === 0;

    this.bloomEnabled = cfg.useBloom;
    // Bloom kernels are sized in texels, so a CSS-relative size keeps the glow radius constant
    // across display densities and dynamic resolution steps.
    this.bloomSize = {
      width: Math.max(64, Math.floor(cssWidth * cfg.bloomScale)),
      height: Math.max(64, Math.floor(cssHeight * cfg.bloomScale)),
    };

    if (sizeChanged || this.tier !== cfg.tier) {
      this.tier = cfg.tier;
      this.scaler.reset(cfg.minRenderScale);
    }
    this.applyRenderSize();
  }

  /** Feeds one visible frame to the dynamic resolution scaler. */
  public recordFrame(dtMs: number): void {
    const refreshMs = this.refresh.record(dtMs);
    this.msSinceGpuSample += dtMs;

    const gpuMs = this.timer.poll();
    let changed = false;
    if (gpuMs !== null) {
      this.gpuMs = gpuMs;
      this.framesWithoutGpuTime = 0;
      changed = this.scaler.record(gpuMs, this.msSinceGpuSample);
      this.msSinceGpuSample = 0;
    } else if (
      !this.timer.supported ||
      ++this.framesWithoutGpuTime > GPU_TIMER_GRACE_FRAMES
    ) {
      this.gpuMs = null;
      changed = this.scaler.record(dtMs, dtMs, refreshMs);
    }
    if (changed) this.applyRenderSize();
  }

  public clearTimingHistory(): void {
    this.msSinceGpuSample = 0;
    this.scaler.clearHistory();
  }

  public render(opts: { skipBloom?: boolean } = {}): void {
    if (this.bloomPass) {
      this.bloomPass.enabled = this.bloomEnabled && !opts.skipBloom;
    }
    // Passes swap buffers, so pin the scene to the MSAA target at the start of every frame.
    this.composer.readBuffer = this.sceneTarget;
    this.composer.writeBuffer = this.composer.renderTarget1;

    const restorePoints = this.scalePointSizes();
    this.timer.begin();
    try {
      this.composer.render();
    } finally {
      this.timer.end();
      restorePoints();
    }
  }

  public getStats(): AaPipelineStats {
    return {
      width: this.backing.width,
      height: this.backing.height,
      renderWidth: this.renderSize.width,
      renderHeight: this.renderSize.height,
      renderScale: this.scaler.getScale(),
      msaaSamples: this.sceneTarget.samples,
      gpuMs: this.gpuMs,
    };
  }

  public dispose(): void {
    this.timer.dispose();
    for (const pass of this.composer.passes) pass.dispose();
    this.composer.passes.length = 0;
    this.composer.dispose();
    this.bloomPass = null;
  }

  private applyRenderSize(): void {
    const scale = this.scaler.getScale();
    const next = computeBackingSize(this.backing.width, this.backing.height, scale);
    this.renderSize = next;
    // Render targets free their old GPU storage when their size changes.
    this.composer.setSize(next.width, next.height);
    this.bloomPass?.setSize(this.bloomSize.width, this.bloomSize.height);
    for (const pass of [this.fxaaSoft, this.fxaaStrong]) {
      (pass.uniforms.resolution!.value as THREE.Vector2).set(
        1 / next.width,
        1 / next.height
      );
    }
  }

  /** three sizes points for the canvas, so compensate when the scene renders smaller than it. */
  private scalePointSizes(): () => void {
    const scale = this.scaler.getScale();
    if (scale === 1) return () => {};
    const original = new Map<THREE.PointsMaterial, number>();
    this.scene.traverseVisible((obj) => {
      if (!(obj instanceof THREE.Points)) return;
      const mats: THREE.Material[] = Array.isArray(obj.material)
        ? obj.material
        : [obj.material];
      for (const mat of mats) {
        if (mat instanceof THREE.PointsMaterial && !original.has(mat)) {
          original.set(mat, mat.size);
          mat.size *= scale;
        }
      }
    });
    return () => {
      for (const [mat, size] of original) mat.size = size;
    };
  }
}
