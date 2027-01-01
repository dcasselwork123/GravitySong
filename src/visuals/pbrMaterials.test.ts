import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  PbrMaterialKit,
  StudioEnvironmentScene,
  applyWorldScaleUVs,
  createNeonGlowMaterial,
  createNeonMaterial,
  driveNeon,
  driveNeonGlow,
  neonIntensity,
  synthesizeBrushedSteel,
  synthesizeHexDeck,
  synthesizeMicroFacetNormal,
  synthesizeMirrorBall,
  type PixelMap,
} from "./pbrMaterials";
import { BLOOM_KNEE, BLOOM_THRESHOLD } from "./postFx";

function channelRange(map: PixelMap, channel: number): { min: number; max: number } {
  let min = 255;
  let max = 0;
  for (let i = channel; i < map.data.length; i += 4) {
    min = Math.min(min, map.data[i]!);
    max = Math.max(max, map.data[i]!);
  }
  return { min, max };
}

/** Largest jump across the wrap border relative to the largest interior jump; about 1 means seamless. */
function wrapDiscontinuity(map: PixelMap, channel: number): number {
  const at = (x: number, y: number) => map.data[(y * map.width + x) * 4 + channel]!;
  let border = 0;
  let interior = 0;
  for (let y = 0; y < map.height; y++) {
    border = Math.max(border, Math.abs(at(0, y) - at(map.width - 1, y)));
    for (let x = 1; x < map.width; x++) {
      interior = Math.max(interior, Math.abs(at(x, y) - at(x - 1, y)));
    }
  }
  return border / Math.max(1, interior);
}

describe("procedural PBR textures", () => {
  it("synthesizes deterministic, correctly sized maps", () => {
    const a = synthesizeBrushedSteel(64);
    const b = synthesizeBrushedSteel(64);
    expect(a.normal.data).toEqual(b.normal.data);
    expect(a.orm.data.length).toBe(64 * 64 * 4);
    expect(synthesizeMirrorBall(128, 64).normal.data.length).toBe(128 * 64 * 4);
  });

  it("varies roughness and AO so reflections break up, while staying fully metallic", () => {
    for (const maps of [synthesizeBrushedSteel(256), synthesizeHexDeck(256)]) {
      const ao = channelRange(maps.orm, 0);
      const roughness = channelRange(maps.orm, 1);
      expect(ao.max).toBeGreaterThan(240);
      expect(ao.min).toBeLessThan(160);
      expect(roughness.max - roughness.min).toBeGreaterThan(60);
      expect(roughness.min).toBeGreaterThan(10);
      expect(channelRange(maps.orm, 2).min).toBe(255);
    }
  });

  it("keeps normals outward facing and centred on flat", () => {
    for (const map of [
      synthesizeBrushedSteel(128).normal,
      synthesizeHexDeck(128).normal,
      synthesizeMicroFacetNormal(64),
    ]) {
      expect(channelRange(map, 2).min).toBeGreaterThan(127);
      let sum = 0;
      for (let i = 0; i < map.data.length; i += 4) sum += map.data[i]!;
      expect(Math.abs(sum / (map.data.length / 4) - 127.5)).toBeLessThan(4);
    }
  });

  it("tiles without a visible jump at the wrap border", () => {
    expect(wrapDiscontinuity(synthesizeBrushedSteel(256).orm, 1)).toBeLessThan(1.15);
    expect(wrapDiscontinuity(synthesizeHexDeck(256).orm, 1)).toBeLessThan(1.15);
    expect(wrapDiscontinuity(synthesizeMicroFacetNormal(128), 0)).toBeLessThan(1.15);
  });
});

describe("applyWorldScaleUVs", () => {
  it("gives every box the same texel density with V along the grain", () => {
    const geo = applyWorldScaleUVs(new THREE.BoxGeometry(2, 8, 2), 2, "y");
    const pos = geo.getAttribute("position");
    const normal = geo.getAttribute("normal");
    const uv = geo.getAttribute("uv");
    for (let i = 0; i < pos.count; i++) {
      if (Math.abs(normal.getY(i)) > 0.5) continue;
      expect(uv.getY(i)).toBeCloseTo(pos.getY(i) / 2 + 0.5, 5);
      const across = Math.abs(normal.getX(i)) > 0.5 ? pos.getZ(i) : pos.getX(i);
      expect(uv.getX(i)).toBeCloseTo(across / 2 + 0.5, 5);
    }
    geo.dispose();
  });
});

describe("calibrated neon", () => {
  const hues = ["#ff1e56", "#00d4ff", "#7b2dff", "#ffcc00", "#00ff66"];

  it("pushes every hue past the bloom knee at nominal drive", () => {
    for (const hex of hues) {
      const color = new THREE.Color(hex);
      const intensity = neonIntensity(color, 1.35, true);
      expect(intensity).toBeGreaterThan(1);
      const peak = Math.max(color.r, color.g, color.b) * intensity;
      expect(peak).toBeGreaterThanOrEqual(BLOOM_THRESHOLD + BLOOM_KNEE);
    }
  });

  it("grows with drive but stays bounded, even for black", () => {
    const red = new THREE.Color("#ff1e56");
    expect(neonIntensity(red, 1.8, true)).toBeGreaterThan(neonIntensity(red, 1.1, true));
    expect(neonIntensity(new THREE.Color(0, 0, 0), 1.8, true)).toBeLessThanOrEqual(6);
  });

  it("stays in display range without HDR so hues never clip", () => {
    for (const hex of hues) {
      const color = new THREE.Color(hex);
      const peak = Math.max(color.r, color.g, color.b) * neonIntensity(color, 1.8, false);
      expect(peak).toBeLessThanOrEqual(1.0001);
    }
  });

  it("drives emitters in place with tone mapping disabled", () => {
    const cyan = new THREE.Color("#00d4ff");
    const tube = createNeonMaterial(new THREE.Color("#ff1e56"));
    const glow = createNeonGlowMaterial(cyan, 0.8);
    expect(tube.toneMapped).toBe(false);
    expect(glow.toneMapped).toBe(false);

    driveNeon(tube, cyan, 1.5, true);
    expect(tube.emissive.equals(cyan)).toBe(true);
    expect(tube.emissiveIntensity).toBeCloseTo(neonIntensity(cyan, 1.5, true));

    driveNeonGlow(glow, cyan, 1.5, true);
    expect(glow.color.b).toBeCloseTo(cyan.b * neonIntensity(cyan, 1.5, true));
  });
});

describe("StudioEnvironmentScene", () => {
  it("contains HDR emitters that follow the palette", () => {
    const env = new StudioEnvironmentScene();
    const peakRed = () => {
      let peak = 0;
      env.traverse((o) => {
        if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshBasicMaterial) {
          peak = Math.max(peak, o.material.color.r);
        }
      });
      return peak;
    };
    const black = new THREE.Color(0, 0, 0);
    env.setPalette(new THREE.Color("#ff0000"), black, black);
    const red = peakRed();
    expect(red).toBeGreaterThan(5);
    env.setPalette(new THREE.Color("#0000ff"), black, black);
    expect(peakRed()).toBeLessThan(red);
    env.dispose();
  });
});

describe("PbrMaterialKit", () => {
  it("adds detail on high, trims it on medium and strips it on low, in place", () => {
    const kit = new PbrMaterialKit(null);
    const steel = kit.createSurface("steel");
    const deck = kit.createSurface("deck");
    const ball = kit.createSurface("mirrorBall");

    kit.applyTier("high", true);
    expect(steel.normalMap).not.toBeNull();
    expect(steel.roughnessMap).toBe(steel.aoMap);
    expect(steel.anisotropy).toBeGreaterThan(0);
    expect(deck.clearcoat).toBeGreaterThan(0);
    expect(deck.clearcoatRoughnessMap).not.toBeNull();
    expect(deck.normalMap?.generateMipmaps).toBe(true);
    const highNormal = steel.normalMap;

    kit.applyTier("medium", true);
    expect(steel.normalMap).toBe(highNormal);
    expect(steel.anisotropy).toBe(0);
    expect(deck.clearcoat).toBeGreaterThan(0);
    expect(deck.clearcoatRoughnessMap).toBeNull();

    kit.applyTier("low", false);
    for (const m of [steel, deck, ball]) {
      expect(m.normalMap).toBeNull();
      expect(m.roughnessMap).toBeNull();
      expect(m.aoMap).toBeNull();
      expect(m.envMap).toBeNull();
      expect(m.clearcoat).toBe(0);
      expect(m.anisotropy).toBe(0);
    }
    expect(ball.flatShading).toBe(true);

    kit.applyTier("high", true);
    expect(steel.normalMap).toBe(highNormal);
    expect(ball.flatShading).toBe(false);
    kit.dispose();
  });

  it("preserves caller-supplied colours and emissive across tier changes", () => {
    const kit = new PbrMaterialKit(null);
    const pink = new THREE.Color("#ff1e56");
    const orb = kit.createSurface("orb", { color: pink, emissive: pink });
    kit.applyTier("high", true);
    kit.applyTier("low", false);
    expect(orb.color.equals(pink)).toBe(true);
    expect(orb.emissive.equals(pink)).toBe(true);
    kit.dispose();
  });

  it("keeps adopted metals visible without an environment and leaves disposal to the caller", () => {
    const kit = new PbrMaterialKit(null);
    const metal = kit.adopt(new THREE.MeshStandardMaterial({ metalness: 1 }));
    let disposed = false;
    metal.addEventListener("dispose", () => (disposed = true));
    kit.applyTier("low", false);
    expect(metal.metalness).toBeLessThan(0.6);
    kit.applyTier("high", true);
    expect(metal.metalness).toBe(1);
    kit.dispose();
    expect(disposed).toBe(false);
    metal.dispose();
  });

  it("disposes every texture and material it created", () => {
    const kit = new PbrMaterialKit(null);
    const surfaces = (["deck", "steel", "mirrorBall", "orb", "monolith"] as const).map((k) =>
      kit.createSurface(k)
    );
    kit.applyTier("high", true);
    const textures = new Set<THREE.Texture>();
    for (const m of surfaces) {
      for (const t of [m.normalMap, m.roughnessMap]) if (t) textures.add(t);
    }
    expect(textures.size).toBe(7);

    let disposed = 0;
    for (const m of surfaces) m.addEventListener("dispose", () => disposed++);
    for (const t of textures) t.addEventListener("dispose", () => disposed++);
    kit.dispose();
    expect(disposed).toBe(surfaces.length + textures.size);
  });
});
