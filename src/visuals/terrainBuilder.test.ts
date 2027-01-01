import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { createAtmosphereUniforms } from "./atmosphere";
import { QUALITY_TIER_CONFIGS, type QualityTier } from "./quality";
import { createErosionTerrainMaterial } from "./shaders";
import {
  TERRAIN_TIER_PRESETS,
  TerrainRig,
  createTerrainGeometry,
  terrainRowStep,
  terrainScroll,
} from "./terrainBuilder";

const TIERS: QualityTier[] = ["high", "medium", "low"];

describe("terrainBuilder", () => {
  it("scales mesh density and shading detail down by tier", () => {
    const { high, medium, low } = TERRAIN_TIER_PRESETS;
    expect([high.segmentsX, high.segmentsZ]).toEqual([160, 140]);
    expect([medium.segmentsX, medium.segmentsZ]).toEqual([108, 96]);
    expect([low.segmentsX, low.segmentsZ]).toEqual([64, 56]);
    expect(high.detailOctaves).toBeGreaterThan(medium.detailOctaves);
    expect(medium.detailOctaves).toBeGreaterThan(low.detailOctaves);
  });

  it.each(TIERS)("builds a valid upward-facing near-to-far grid for %s", (tier) => {
    const preset = TERRAIN_TIER_PRESETS[tier];
    const geometry = createTerrainGeometry(preset);
    const pos = geometry.getAttribute("position");
    const index = geometry.getIndex()!;
    expect(pos.count).toBe((preset.segmentsX + 1) * (preset.segmentsZ + 1));
    expect(index.count).toBe(preset.segmentsX * preset.segmentsZ * 6);

    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    let previousZ = Infinity;
    for (let i = 0; i < index.count; i += 3) {
      a.fromBufferAttribute(pos, index.getX(i));
      b.fromBufferAttribute(pos, index.getX(i + 1));
      c.fromBufferAttribute(pos, index.getX(i + 2));
      const nearZ = Math.max(a.z, b.z, c.z);
      if (b.sub(a).cross(c.sub(a)).y <= 0) throw new Error(`triangle ${i / 3} faces down`);
      if (nearZ > previousZ + 1e-4) throw new Error(`triangle ${i / 3} breaks depth order`);
      previousZ = nearZ;
    }
    geometry.dispose();
  });

  it("keeps the scroll offset bounded and continuous across its wrap", () => {
    const period = 512 / (3.8 * 0.075);
    expect(terrainScroll(0)).toBe(0);
    expect(terrainScroll(period * 7 + 10)).toBeCloseTo(terrainScroll(10), 6);
    expect(terrainScroll(1e6)).toBeLessThan(512);
  });

  it("applies fbmOctaves and the tier preset to the materials", () => {
    const color = new THREE.Color();
    const atmosphere = createAtmosphereUniforms(color, color, color);
    const material = createErosionTerrainMaterial(color, color, color, atmosphere);
    const rig = new TerrainRig(material);
    for (const tier of TIERS) {
      const { fbmOctaves } = QUALITY_TIER_CONFIGS[tier];
      rig.applyTier(tier, fbmOctaves);
      expect(material.uniforms.uOctaves!.value).toBe(fbmOctaves);
      expect(material.uniforms.uDetailOctaves!.value).toBe(
        TERRAIN_TIER_PRESETS[tier].detailOctaves
      );
      expect(material.uniforms.uRowStep!.value).toBe(
        terrainRowStep(TERRAIN_TIER_PRESETS[tier])
      );
    }
    rig.dispose();
    material.dispose();
  });
});
