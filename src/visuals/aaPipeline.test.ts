import * as THREE from "three";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { describe, expect, it, vi } from "vitest";
import {
  AaPipeline,
  DynamicResolutionScaler,
  RefreshIntervalEstimator,
  computeBackingSize,
  createFxaaShader,
  resolveMsaaSamples,
  resolvePixelRatio,
} from "./aaPipeline";
import { ColorGradingPass } from "./colorGrading";
import { QUALITY_TIER_CONFIGS } from "./quality";

function feed(
  scaler: DynamicResolutionScaler,
  loadMs: number | ((scale: number) => number),
  totalMs: number,
  refreshMs = 0
): number[] {
  const scales: number[] = [];
  const dt = 1000 / 60;
  for (let elapsed = 0; elapsed < totalMs; elapsed += dt) {
    const load = typeof loadMs === "number" ? loadMs : loadMs(scaler.getScale());
    if (scaler.record(load, dt, refreshMs)) scales.push(scaler.getScale());
  }
  return scales;
}

describe("resolution helpers", () => {
  it("caps the device pixel ratio and tolerates invalid values", () => {
    expect(resolvePixelRatio(3, 2)).toBe(2);
    expect(resolvePixelRatio(1.25, 2)).toBe(1.25);
    expect(resolvePixelRatio(0, 2)).toBe(1);
    expect(resolvePixelRatio(NaN, 2)).toBe(1);
  });

  it("matches physical pixels for fractional CSS sizes", () => {
    expect(computeBackingSize(2560 / 1.5, 1440 / 1.5, 1.5)).toEqual({
      width: 2560,
      height: 1440,
    });
    expect(computeBackingSize(0, 0, 1)).toEqual({ width: 1, height: 1 });
  });

  it("picks the best supported MSAA sample count", () => {
    expect(resolveMsaaSamples(4, [8, 4, 2])).toBe(4);
    expect(resolveMsaaSamples(4, [2])).toBe(2);
    expect(resolveMsaaSamples(2, [8, 4])).toBe(0);
    expect(resolveMsaaSamples(0, [8, 4, 2])).toBe(0);
    expect(resolveMsaaSamples(4, [])).toBe(0);
  });

  it("overrides FXAA subpixel blending", () => {
    expect(createFxaaShader(0.25).fragmentShader).toContain("_SubpixelBlending = 0.25;");
  });
});

describe("DynamicResolutionScaler", () => {
  it("stays at 1.0x with headroom and inside the deadband", () => {
    const scaler = new DynamicResolutionScaler();
    expect(feed(scaler, 8, 10_000)).toEqual([]);
    expect(feed(scaler, 14.5, 10_000)).toEqual([]);
    expect(scaler.getScale()).toBe(1);
  });

  it("steps down gradually and clamps at the minimum", () => {
    const scaler = new DynamicResolutionScaler();
    const scales = [1, ...feed(scaler, 22, 10_000)];
    expect(scales).toHaveLength(5);
    for (let i = 1; i < scales.length; i++) {
      expect(scales[i - 1]! - scales[i]!).toBeCloseTo(0.055, 5);
    }
    expect(scaler.getScale()).toBeCloseTo(0.78, 5);
  });

  it("recovers to exactly 1.0x when load drops", () => {
    const scaler = new DynamicResolutionScaler();
    feed(scaler, 22, 10_000);
    feed(scaler, 9, 20_000);
    expect(scaler.getScale()).toBe(1);
  });

  it("settles without oscillating when cost follows pixel count", () => {
    for (const fullResMs of [16, 17, 18, 19, 20, 22, 25]) {
      const scaler = new DynamicResolutionScaler();
      const cost = (scale: number): number => fullResMs * scale * scale;
      feed(scaler, cost, 10_000);
      expect(feed(scaler, cost, 30_000)).toEqual([]);
      expect(cost(scaler.getScale())).toBeLessThanOrEqual(15.5);
    }
  });

  it("ignores short spikes, stalls, and invalid samples", () => {
    const scaler = new DynamicResolutionScaler();
    feed(scaler, 10, 2000);
    feed(scaler, 30, 200);
    feed(scaler, 10, 2000);
    for (let i = 0; i < 50; i++) scaler.record(500, 500);
    scaler.record(NaN, 16);
    scaler.record(16, 0);
    expect(scaler.getScale()).toBe(1);
  });

  it("does not mistake vsync-locked 60Hz frames for overload", () => {
    const scaler = new DynamicResolutionScaler();
    expect(feed(scaler, 1000 / 60, 20_000, 1000 / 60)).toEqual([]);
    feed(scaler, 25, 10_000, 1000 / 60);
    expect(scaler.getScale()).toBeCloseTo(0.78, 5);
    feed(scaler, 1000 / 60, 20_000, 1000 / 60);
    expect(scaler.getScale()).toBe(1);
  });

  it("backs off when scale-ups keep failing", () => {
    const scaler = new DynamicResolutionScaler();
    const vsyncCost = (scale: number): number => (scale > 0.95 ? 33 : 1000 / 60);
    const firstMinute = feed(scaler, vsyncCost, 60_000, 1000 / 60).length;
    const secondMinute = feed(scaler, vsyncCost, 60_000, 1000 / 60).length;
    expect(secondMinute).toBeLessThan(firstMinute);
    expect(secondMinute).toBeLessThanOrEqual(4);
  });

  it("returns to full scale on reset", () => {
    const scaler = new DynamicResolutionScaler();
    feed(scaler, 22, 10_000);
    scaler.reset();
    expect(scaler.getScale()).toBe(1);
  });
});

describe("RefreshIntervalEstimator", () => {
  it("finds the display interval and never exceeds 60Hz", () => {
    const fast = new RefreshIntervalEstimator();
    for (let i = 0; i < 90; i++) fast.record(i % 3 === 0 ? 13.9 : 6.94);
    expect(fast.record(6.94)).toBeCloseTo(6.94, 2);

    const overloaded = new RefreshIntervalEstimator();
    for (let i = 0; i < 90; i++) overloaded.record(33);
    expect(overloaded.record(33)).toBeCloseTo(1000 / 60, 3);
  });
});

function createFakeRenderer(samples: number[]) {
  let pixelRatio = 1;
  const gl = {
    RENDERBUFFER: 1,
    RGBA16F: 2,
    RGBA8: 3,
    SAMPLES: 4,
    getInternalformatParameter: () => Int32Array.from(samples),
  };
  const setDrawingBufferSize = vi.fn((_w: number, _h: number, ratio: number) => {
    pixelRatio = ratio;
  });
  const renderer = {
    getContext: () => gl,
    getPixelRatio: () => pixelRatio,
    extensions: { has: () => true },
    setDrawingBufferSize,
  };
  return {
    renderer: renderer as unknown as THREE.WebGLRenderer,
    setDrawingBufferSize,
  };
}

describe("AaPipeline", () => {
  const { high, medium, low } = QUALITY_TIER_CONFIGS;

  function createPipeline(samples = [8, 4, 2]) {
    const fake = createFakeRenderer(samples);
    const pipeline = new AaPipeline(
      fake.renderer,
      new THREE.Scene(),
      new THREE.PerspectiveCamera()
    );
    return { ...fake, pipeline };
  }

  it("applies MSAA per tier to the HDR scene target only", () => {
    const { pipeline } = createPipeline();
    for (const [cfg, expected] of [[high, 4], [medium, 2], [low, 0]] as const) {
      pipeline.configure(cfg, 1280, 720, 1);
      expect(pipeline.getStats().msaaSamples).toBe(expected);
      expect(pipeline.composer.renderTarget1.samples).toBe(0);
    }
    expect(pipeline.composer.renderTarget2.texture.type).toBe(THREE.HalfFloatType);
  });

  it("runs FXAA only when MSAA is inactive", () => {
    for (const samples of [[4, 2], []]) {
      const { pipeline } = createPipeline(samples);
      pipeline.configure(high, 1280, 720, 1);
      expect(pipeline.composer.passes.at(-1)!.enabled).toBe(samples.length === 0);
      pipeline.configure(low, 1280, 720, 1);
      expect(pipeline.composer.passes.at(-1)!.enabled).toBe(true);
    }
  });

  it("keeps HDR effects before tone mapping and display effects last", () => {
    const { pipeline } = createPipeline();
    const grading = new ColorGradingPass();
    const bloom = new UnrealBloomPass(new THREE.Vector2(64, 64), 0.3, 0.3, 0.75);
    pipeline.addDisplayPass(grading);
    pipeline.setBloomPass(bloom);
    const { passes } = pipeline.composer;
    const output = passes.findIndex((p) => p instanceof OutputPass);
    expect(passes.filter((p) => p instanceof OutputPass)).toHaveLength(1);
    expect(passes.indexOf(bloom)).toBe(output - 1);
    expect(passes.at(-1)).toBe(grading);
  });

  it("scales from GPU time rather than frame intervals when a timer exists", () => {
    const { pipeline } = createPipeline();
    pipeline.configure(high, 1280, 720, 1);
    for (let i = 0; i < 400; i++) pipeline.recordFrame(30, i % 4 === 0 ? 5 : null, true);
    expect(pipeline.getStats()).toMatchObject({ renderScale: 1, gpuMs: 5 });
  });

  it("scales internal targets under load without resizing the canvas", () => {
    const { pipeline, setDrawingBufferSize } = createPipeline();
    pipeline.configure(high, 1280, 720, 2);
    expect(pipeline.composer.renderTarget2.width).toBe(2560);
    for (let i = 0; i < 400; i++) pipeline.recordFrame(30);
    const stats = pipeline.getStats();
    expect(stats.renderScale).toBeCloseTo(0.78, 5);
    expect([stats.width, stats.height]).toEqual([2560, 1440]);
    expect(pipeline.composer.renderTarget1.width).toBe(stats.renderWidth);
    expect(pipeline.composer.renderTarget2.width).toBe(Math.round(2560 * 0.78));
    expect(setDrawingBufferSize).toHaveBeenCalledTimes(1);

    pipeline.configure(high, 1000, 700, 2);
    expect(pipeline.getStats().renderScale).toBe(1);
    expect(pipeline.composer.renderTarget2.width).toBe(2000);
  });

  it("disposes every target and pass", () => {
    const { pipeline } = createPipeline();
    const bloom = new UnrealBloomPass(new THREE.Vector2(64, 64), 0.3, 0.3, 0.75);
    pipeline.setBloomPass(bloom);
    pipeline.configure(high, 1280, 720, 1);

    const disposed = vi.fn();
    pipeline.composer.renderTarget1.addEventListener("dispose", disposed);
    pipeline.composer.renderTarget2.addEventListener("dispose", disposed);
    const passSpies = pipeline.composer.passes.map((p) => vi.spyOn(p, "dispose"));
    pipeline.dispose();

    expect(disposed).toHaveBeenCalledTimes(2);
    for (const spy of passSpies) expect(spy).toHaveBeenCalledTimes(1);
  });
});
