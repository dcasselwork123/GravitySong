import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  EXPOSURE,
  LightingRig,
  SHADOW_BOUNDS,
  STAGE_TONE_MAPPING,
  configureRendererColor,
  enableLitShadows,
  exposureTarget,
  smoothExposure,
  type LightingFrame,
} from "./lightingRig";
import { QUALITY_TIER_CONFIGS } from "./quality";

function fakeRenderer(): THREE.WebGLRenderer {
  return { shadowMap: { enabled: false, type: THREE.BasicShadowMap } } as THREE.WebGLRenderer;
}

function frame(overrides: Partial<LightingFrame> = {}): LightingFrame {
  return {
    time: 0,
    low: 0,
    mid: 0,
    high: 0,
    energy: 0,
    kick: 0,
    pulse: 0,
    intensity: 0.85,
    colors: [new THREE.Color("#ff1e56"), new THREE.Color("#00d4ff"), new THREE.Color("#7b2dff")],
    ...overrides,
  };
}

describe("color management & exposure", () => {
  it("configures sRGB output and the stage tone mapping", () => {
    const renderer = fakeRenderer();
    configureRendererColor(renderer);
    expect(renderer.outputColorSpace).toBe(THREE.SRGBColorSpace);
    expect(renderer.toneMapping).toBe(STAGE_TONE_MAPPING);
    expect(renderer.toneMappingExposure).toBe(EXPOSURE.base);
  });

  it("keeps the exposure target in range, including for bad meter values", () => {
    for (const energy of [0, 0.5, 1, 9, NaN]) {
      for (const kick of [0, 1, 9, NaN]) {
        for (const pulse of [0, 1.6, NaN]) {
          const e = exposureTarget(energy, kick, pulse);
          expect(e).toBeGreaterThanOrEqual(EXPOSURE.min);
          expect(e).toBeLessThanOrEqual(EXPOSURE.max);
        }
      }
    }
    expect(exposureTarget(0, 1, 0)).toBeGreaterThan(exposureTarget(0, 0, 0));
    expect(exposureTarget(1, 0, 0)).toBeLessThan(exposureTarget(0, 0, 0));
  });

  it("smooths exposure identically at 60 and 120 fps without overshoot", () => {
    let at60 = 0.7;
    let at120 = 0.7;
    for (let i = 0; i < 6; i++) at60 = smoothExposure(at60, 0.9, 1 / 60);
    for (let i = 0; i < 12; i++) at120 = smoothExposure(at120, 0.9, 1 / 120);
    expect(at60).toBeCloseTo(at120, 8);
    expect(at60).toBeGreaterThan(0.7);
    expect(at60).toBeLessThan(0.9);
  });
});

describe("LightingRig", () => {
  it("fits every corner of the stage volume inside the shadow frustum", () => {
    const rig = new LightingRig();
    const cam = rig.key.shadow.camera;
    rig.group.updateMatrixWorld(true);
    rig.key.shadow.updateMatrices(rig.key);
    const { min, max } = SHADOW_BOUNDS;
    for (const x of [min.x, max.x]) {
      for (const y of [min.y, max.y]) {
        for (const z of [min.z, max.z]) {
          const p = new THREE.Vector3(x, y, z).project(cam);
          expect(Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z))).toBeLessThanOrEqual(1.0001);
        }
      }
    }
    expect(cam.near).toBeGreaterThan(0);
  });

  it("applies shadow settings per tier and frees the old map on resize", () => {
    const rig = new LightingRig();
    const renderer = fakeRenderer();
    const shadow = rig.key.shadow;

    rig.applyTier(renderer, QUALITY_TIER_CONFIGS.high);
    expect(renderer.shadowMap.enabled).toBe(true);
    expect(renderer.shadowMap.type).toBe(THREE.PCFSoftShadowMap);
    expect(shadow.mapSize.x).toBe(2048);
    const highNormalBias = shadow.normalBias;

    const map = new THREE.WebGLRenderTarget(1, 1);
    const dispose = vi.spyOn(map, "dispose");
    shadow.map = map;
    rig.applyTier(renderer, QUALITY_TIER_CONFIGS.high);
    expect(dispose).not.toHaveBeenCalled();

    rig.applyTier(renderer, QUALITY_TIER_CONFIGS.medium);
    expect(dispose).toHaveBeenCalledOnce();
    expect(shadow.map).toBeNull();
    expect(shadow.mapSize.x).toBe(1024);
    expect(shadow.normalBias).toBeCloseTo(highNormalBias * 2, 6);

    rig.applyTier(renderer, QUALITY_TIER_CONFIGS.low);
    expect(renderer.shadowMap.enabled).toBe(false);
    expect(rig.key.castShadow).toBe(false);
    expect(rig.rim.visible).toBe(false);
  });

  it("uses inverse-square decay and keeps the key light fixed", () => {
    const rig = new LightingRig();
    for (const light of [rig.left, rig.right, rig.rim, rig.bounce]) expect(light.decay).toBe(2);
    const keyPos = rig.key.position.clone();
    for (let i = 0; i < 240; i++) {
      const exposure = rig.update(frame({ time: i / 60, energy: 1, kick: (i % 30) / 30, pulse: 1 }));
      expect(exposure).toBeGreaterThanOrEqual(EXPOSURE.min);
      expect(exposure).toBeLessThanOrEqual(EXPOSURE.max);
    }
    expect(rig.key.position.equals(keyPos)).toBe(true);
  });

  it("detaches from the scene on dispose", () => {
    const scene = new THREE.Scene();
    const rig = new LightingRig();
    scene.add(rig.group);
    rig.dispose();
    expect(scene.children).toHaveLength(0);
  });
});

describe("enableLitShadows", () => {
  it("marks opaque lit meshes only", () => {
    const geo = new THREE.BoxGeometry();
    const lit = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
    const neon = new THREE.Mesh(geo, new THREE.MeshBasicMaterial());
    const glass = new THREE.Mesh(geo, new THREE.MeshPhysicalMaterial({ transparent: true }));
    const shader = new THREE.Mesh(geo, new THREE.ShaderMaterial());
    const root = new THREE.Group().add(lit, neon, glass, shader);
    enableLitShadows(root);
    expect([lit, neon, glass, shader].map((m) => m.castShadow)).toEqual([true, false, false, false]);
    expect(lit.receiveShadow).toBe(true);
  });
});
