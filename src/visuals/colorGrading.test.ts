import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  AudioEnvelopeFollower,
  ColorGradingPass,
  SpringEnvelope,
  dampFactor,
  harmonizeNeonPalette,
  softLimit,
} from "./colorGrading";

function hslOf(color: THREE.Color): THREE.HSL {
  return color.getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace);
}

function hueGapDegrees(a: THREE.Color, b: THREE.Color): number {
  const gap = Math.abs(hslOf(a).h - hslOf(b).h);
  return Math.min(gap, 1 - gap) * 360;
}

describe("harmonizeNeonPalette", () => {
  it("keeps the hues of an already complementary palette", () => {
    const a = new THREE.Color("#ff1e56");
    const b = new THREE.Color("#00d4ff");
    const c = new THREE.Color("#7b2dff");
    harmonizeNeonPalette(a, b, c);
    expect(hueGapDegrees(a, new THREE.Color("#ff1e56"))).toBeLessThan(0.5);
    expect(hueGapDegrees(b, new THREE.Color("#00d4ff"))).toBeLessThan(0.5);
    expect(hueGapDegrees(c, new THREE.Color("#7b2dff"))).toBeLessThan(0.5);
  });

  it("lifts muted and dark colors toward saturated neon", () => {
    const muted = new THREE.Color("#7a5a62");
    const dark = new THREE.Color("#0a2a50");
    const before = { muted: hslOf(muted), dark: hslOf(dark) };
    harmonizeNeonPalette(muted, dark, new THREE.Color("#7b2dff"));
    expect(hslOf(muted).s).toBeGreaterThan(before.muted.s);
    expect(hslOf(dark).l).toBeGreaterThan(before.dark.l);
  });

  it("separates near-identical primaries by a bounded hue shift", () => {
    const a = new THREE.Color("#2060ff");
    const b = new THREE.Color("#2060ff");
    harmonizeNeonPalette(a, b, new THREE.Color("#7b2dff"));
    expect(hueGapDegrees(a, b)).toBeGreaterThan(20);
    expect(hueGapDegrees(a, new THREE.Color("#2060ff"))).toBeLessThanOrEqual(14.5);
    expect(hueGapDegrees(b, new THREE.Color("#2060ff"))).toBeLessThanOrEqual(14.5);
  });

  it("leaves neutral colors untouched", () => {
    const white = new THREE.Color("#ffffff");
    const black = new THREE.Color("#000000");
    const grey = new THREE.Color("#808080");
    harmonizeNeonPalette(white, black, grey);
    expect(white.getHexString()).toBe("ffffff");
    expect(black.getHexString()).toBe("000000");
    expect(grey.getHexString()).toBe("808080");
  });
});

describe("audio envelopes", () => {
  function run(env: SpringEnvelope, target: number, seconds: number, fps: number): number {
    const frames = Math.round(seconds * fps);
    for (let i = 0; i < frames; i++) env.update(target, 1 / fps);
    return env.value;
  }

  it("attacks faster than it releases", () => {
    const env = new SpringEnvelope(60, 10);
    expect(run(env, 1, 0.1, 60)).toBeGreaterThan(0.95);
    expect(run(env, 0, 0.1, 60)).toBeGreaterThan(0.5);
    expect(run(env, 0, 1, 60)).toBeLessThan(0.01);
  });

  it("follows the same curve at 30, 60 and 144 fps", () => {
    const at60 = run(new SpringEnvelope(20, 6), 0.8, 0.1, 60);
    expect(run(new SpringEnvelope(20, 6), 0.8, 0.1, 30)).toBeCloseTo(at60, 5);
    expect(run(new SpringEnvelope(20, 6), 0.8, 0.5, 144)).toBeCloseTo(
      run(new SpringEnvelope(20, 6), 0.8, 0.5, 60),
      5
    );
  });

  it("stays within 0..1 for stalls, out-of-range and non-finite input", () => {
    const env = new SpringEnvelope(120, 16);
    for (const [target, dt] of [
      [5, 10],
      [-3, 0.016],
      [NaN, 0.016],
      [1, 0],
      [0, 0.1],
    ] as const) {
      const value = env.update(target, dt);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  });

  it("smooths a one-frame spike while tracking sustained levels", () => {
    const follower = new AudioEnvelopeFollower();
    const silent = { low: 0, mid: 0, high: 0, energy: 0, kickPulse: 0 };
    follower.update({ ...silent, mid: 1 }, 1 / 60);
    expect(follower.levels.mid).toBeLessThan(0.5);

    const loud = { low: 0.9, mid: 0.6, high: 0.4, energy: 0.7, kickPulse: 1 };
    for (let i = 0; i < 90; i++) follower.update(loud, 1 / 60);
    expect(follower.levels.low).toBeCloseTo(0.9, 2);
    expect(follower.levels.mid).toBeCloseTo(0.6, 2);
    expect(follower.levels.high).toBeCloseTo(0.4, 2);
    expect(follower.levels.energy).toBeCloseTo(0.7, 2);
    expect(follower.levels.kickPulse).toBeCloseTo(1, 2);
  });
});

describe("response curves", () => {
  it("softLimit is linear below the knee and never exceeds max", () => {
    expect(softLimit(1.2, 1.5, 1.8)).toBe(1.2);
    expect(softLimit(1.6, 1.5, 1.8)).toBeGreaterThan(1.5);
    expect(softLimit(1.6, 1.5, 1.8)).toBeLessThan(1.6);
    expect(softLimit(50, 1.5, 1.8)).toBeLessThanOrEqual(1.8);
  });

  it("dampFactor composes across frame rates", () => {
    const oneStep = 1 - dampFactor(3, 1 / 30);
    const twoSteps = (1 - dampFactor(3, 1 / 60)) ** 2;
    expect(twoSteps).toBeCloseTo(oneStep, 10);
    expect(dampFactor(3, 0)).toBe(0);
  });
});

describe("ColorGradingPass", () => {
  it("drives grading uniforms from audio levels per instance", () => {
    const pass = new ColorGradingPass();
    const other = new ColorGradingPass();
    pass.setAudio({ low: 1, mid: 0, high: 0, energy: 1, kickPulse: 1 });
    other.setAudio({ low: 0, mid: 0, high: 0, energy: 0, kickPulse: 0 });
    expect(pass.uniforms.uContrast!.value).toBeCloseTo(0.3);
    expect(pass.uniforms.uVibrance!.value).toBeCloseTo(0.3);
    expect(other.uniforms.uContrast!.value).toBeCloseTo(0.2);
    pass.dispose();
    other.dispose();
  });
});
