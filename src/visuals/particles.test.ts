import { describe, expect, it } from "vitest";
import { BurstRing, MAX_PARTICLES, ParticleSystem, createParticleAttributes } from "./particles";
import { QUALITY_TIER_CONFIGS } from "./quality";

describe("particle attributes", () => {
  it("varies size, phase, and colour per particle", () => {
    const { position, seed, bokeh } = createParticleAttributes(400);
    expect(position).toHaveLength(1200);
    const radii = new Set<number>();
    for (let i = 0; i < 400; i++) {
      radii.add(seed[i * 4 + 1]!);
      expect(seed[i * 4 + 1]).toBeGreaterThan(0);
      expect(seed[i * 4 + 3]).toBe(i % 4);
    }
    expect(radii.size).toBeGreaterThan(300);
    const bokehCount = bokeh.reduce((a, b) => a + b, 0);
    expect(bokehCount).toBeLessThan(100);
  });
});

describe("BurstRing", () => {
  it("fires once per onset and cycles slots", () => {
    const ring = new BurstRing();
    expect(ring.update(0.016, 0.9, 0, 1)).toBe(true);
    expect(ring.ages.x).toBe(0);
    expect(ring.strengths.x).toBeCloseTo(0.9);

    let kick = 0.9;
    for (let i = 0; i < 20; i++) {
      kick *= 0.86;
      expect(ring.update(0.016, kick, 0, 1)).toBe(false);
    }
    expect(ring.update(0.016, 0.8, 0, 1)).toBe(true);
    expect(ring.ages.y).toBe(0);
    expect(ring.ages.x).toBeGreaterThan(0.3);
  });

  it("also fires on transition pulses", () => {
    const ring = new BurstRing();
    ring.update(0.016, 0, 0, 1);
    expect(ring.update(0.016, 0, 1, 1)).toBe(true);
    expect(ring.update(0.016, 0, 0.92, 1)).toBe(false);
  });
});

describe("ParticleSystem", () => {
  it("honours every tier's particle budget", () => {
    const system = new ParticleSystem();
    for (const cfg of Object.values(QUALITY_TIER_CONFIGS)) {
      system.setCount(cfg.particleCount);
      expect(system.points.geometry.drawRange.count).toBe(cfg.particleCount);
    }
    system.setCount(99_999);
    expect(system.points.geometry.drawRange.count).toBe(MAX_PARTICLES);
    system.dispose();
  });
});
