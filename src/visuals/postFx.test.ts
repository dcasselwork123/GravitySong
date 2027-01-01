import { describe, expect, it } from "vitest";
import {
  ABERRATION_MAX,
  ABERRATION_REST,
  BLOOM_KNEE,
  BLOOM_MAX_STRENGTH,
  BLOOM_THRESHOLD,
  POST_FX_PROFILES,
  PostFxStack,
  computeAberration,
  computeBloomStrength,
  computeStreak,
  followEnvelope,
  type PostFxAudio,
} from "./postFx";

const SILENT: PostFxAudio = { bloom: 0.9, energy: 0, low: 0, kick: 0, pulse: 0 };
const DROP: PostFxAudio = { bloom: 1.25, energy: 1, low: 1, kick: 1, pulse: 1.6 };

describe("post-fx audio response", () => {
  it("breathes bloom with the beat but never exceeds the cap", () => {
    const rest = computeBloomStrength(SILENT);
    expect(computeBloomStrength({ ...SILENT, kick: 1 })).toBeGreaterThan(rest);
    expect(computeBloomStrength(DROP)).toBeLessThanOrEqual(BLOOM_MAX_STRENGTH);
    expect(computeBloomStrength({ ...DROP, bloom: 50 })).toBeLessThanOrEqual(
      BLOOM_MAX_STRENGTH
    );
  });

  it("honours the user bloom setting", () => {
    expect(computeBloomStrength({ ...SILENT, bloom: 0.2 })).toBeLessThan(
      computeBloomStrength({ ...SILENT, bloom: 1.2 })
    );
  });

  it("keeps aberration at rest for light kicks and pulses on bass hits", () => {
    expect(computeAberration(SILENT)).toBe(ABERRATION_REST);
    expect(computeAberration({ ...SILENT, kick: 0.5 })).toBe(ABERRATION_REST);
    expect(computeAberration({ ...SILENT, kick: 1, low: 1 })).toBeGreaterThan(
      ABERRATION_REST * 2
    );
    expect(computeAberration(DROP)).toBeLessThanOrEqual(ABERRATION_MAX);
  });

  it("keeps the anamorphic streak a hint", () => {
    expect(computeStreak(SILENT)).toBeGreaterThan(0);
    expect(computeStreak(DROP)).toBeLessThanOrEqual(0.2);
  });

  it("follows with fast attack, slow release, and no frame-rate dependence", () => {
    const attack = followEnvelope(0, 1, 1 / 60);
    const release = 1 - followEnvelope(1, 0, 1 / 60);
    expect(attack).toBeGreaterThan(release);

    const halfStep = followEnvelope(followEnvelope(0, 1, 1 / 120), 1, 1 / 120);
    expect(halfStep).toBeCloseTo(attack, 6);
  });
});

describe("PostFxStack tiers", () => {
  it("defines full, light, and bypassed profiles", () => {
    expect(POST_FX_PROFILES.high).toMatchObject({ enabled: true, lens: true });
    expect(POST_FX_PROFILES.medium).toMatchObject({ enabled: true, lens: false });
    expect(POST_FX_PROFILES.low.enabled).toBe(false);
  });

  it("switches the cinematic pass per tier and recompiles only on change", () => {
    const fx = new PostFxStack(1280, 720);
    const { material } = fx.cinematicPass;

    fx.applyTier("high", 16 / 9);
    const version = material.version;
    expect(fx.cinematicPass.enabled).toBe(true);
    expect(material.defines.LENS).toBe(1);

    fx.applyTier("high", 16 / 9);
    expect(material.version).toBe(version);

    fx.applyTier("medium", 16 / 9);
    expect(fx.cinematicPass.enabled).toBe(true);
    expect(material.defines.LENS).toBe(0);
    expect(material.version).toBe(version + 1);

    fx.applyTier("low", 16 / 9);
    expect(fx.cinematicPass.enabled).toBe(false);
    fx.dispose();
  });

  it("keeps the calibrated threshold and settles after a long frame gap", () => {
    const fx = new PostFxStack(1280, 720);
    expect(fx.bloomPass.threshold).toBe(BLOOM_THRESHOLD);
    expect(fx.bloomPass.materialHighPassFilter.uniforms.smoothWidth!.value).toBe(BLOOM_KNEE);

    fx.update(0, 0.85, SILENT);
    fx.update(30, 0.85, DROP);
    expect(fx.bloomPass.strength).toBeLessThanOrEqual(BLOOM_MAX_STRENGTH);
    for (let i = 1; i <= 300; i++) fx.update(30 + i / 60, 0.85, SILENT);
    expect(fx.bloomPass.strength).toBeCloseTo(computeBloomStrength(SILENT), 4);
    fx.dispose();
  });
});
