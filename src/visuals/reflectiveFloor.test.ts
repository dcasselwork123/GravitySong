import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { QUALITY_TIER_CONFIGS } from "./quality";
import {
  PlanarReflection,
  ReflectiveFloor,
  WAVE_GRID_CELLS_PER_UNIT,
  gridScrollPhase,
  updateWaveLighting,
} from "./reflectiveFloor";
import { createWaveShaderMaterial } from "./shaders";

const DECK_Y = -3.312;

function stageCamera(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(58, 16 / 9, 0.1, 260);
  camera.position.set(2.1, 2.3, 11.8);
  camera.lookAt(0.4, 0.75, -14);
  camera.updateMatrixWorld();
  return camera;
}

function fakeRenderer(render: (scene: THREE.Scene, camera: THREE.Camera) => void) {
  const calls = { render: vi.fn(render), setRenderTarget: vi.fn() };
  const renderer = {
    xr: { enabled: true },
    shadowMap: { autoUpdate: true },
    autoClear: true,
    state: { buffers: { depth: { setMask: vi.fn() } } },
    getDrawingBufferSize: (v: THREE.Vector2) => v.set(2560, 1440),
    getRenderTarget: () => null,
    clear: vi.fn(),
    ...calls,
  };
  return { renderer: renderer as unknown as THREE.WebGLRenderer, calls };
}

function makeFloor(hidden: THREE.Object3D[] = []): ReflectiveFloor {
  return new ReflectiveFloor({
    width: 6.2,
    length: 68,
    position: new THREE.Vector3(0, DECK_Y, -22),
    hiddenInReflection: hidden,
  });
}

describe("PlanarReflection camera", () => {
  const farEdge: [THREE.Vector3, THREE.Vector3] = [
    new THREE.Vector3(-3.1, DECK_Y, -56),
    new THREE.Vector3(3.1, DECK_Y, -56),
  ];

  it("projects an object and its mirror image onto the same reflection texel", () => {
    const source = stageCamera();
    const mirror = new PlanarReflection(DECK_Y, farEdge);
    expect(mirror.updateCamera(source)).toBe(true);

    const object = new THREE.Vector3(-1.5, 2, -12);
    const eye = source.position;
    const image = new THREE.Vector3(object.x, 2 * DECK_Y - object.y, object.z);
    const s = (DECK_Y - eye.y) / (image.y - eye.y);
    const deckPoint = eye.clone().lerp(image, s);

    const deckUv = deckPoint.applyMatrix4(mirror.textureMatrix);
    const objectUv = object.clone().applyMatrix4(mirror.textureMatrix);
    expect(deckUv.x).toBeCloseTo(objectUv.x, 5);
    expect(deckUv.y).toBeCloseTo(objectUv.y, 5);
  });

  it("clips geometry below the deck but keeps geometry above it", () => {
    const mirror = new PlanarReflection(DECK_Y, farEdge);
    mirror.updateCamera(stageCamera());
    const depth = (y: number) => new THREE.Vector3(0, y, -12).project(mirror.camera).z;
    expect(depth(DECK_Y - 0.3)).toBeLessThan(-1);
    expect(depth(DECK_Y + 0.3)).toBeGreaterThan(-1);
  });

  it("reports no reflection when the camera is below the deck", () => {
    const camera = stageCamera();
    camera.position.y = DECK_Y - 1;
    expect(new PlanarReflection(DECK_Y, farEdge).updateCamera(camera)).toBe(false);
  });
});

describe("ReflectiveFloor quality tiers", () => {
  it("renders the mirrored pass once per frame on High only", () => {
    const { renderer, calls } = fakeRenderer(() => {});
    const floor = makeFloor();
    const scene = new THREE.Scene();
    const camera = stageCamera();
    const uniforms = floor.mesh.material.uniforms;

    floor.applyQuality(renderer, QUALITY_TIER_CONFIGS.high);
    floor.renderReflection(renderer, scene, camera, true);
    expect(calls.render).toHaveBeenCalledTimes(1);
    expect(uniforms.uReflectionOn!.value).toBe(1);
    expect(uniforms.tReflection!.value).toBeInstanceOf(THREE.Texture);

    floor.renderReflection(renderer, scene, camera, false);
    expect(uniforms.uReflectionOn!.value).toBe(0);

    for (const tier of ["medium", "low"] as const) {
      floor.applyQuality(renderer, QUALITY_TIER_CONFIGS[tier]);
      floor.renderReflection(renderer, scene, camera, true);
      expect(uniforms.uReflectionOn!.value).toBe(0);
      expect(uniforms.tReflection!.value).toBeNull();
    }
    expect(calls.render).toHaveBeenCalledTimes(1);
  });

  it("hides the floor during the pass and restores all state even if rendering throws", () => {
    const wave = new THREE.Object3D();
    const alreadyHidden = new THREE.Object3D();
    alreadyHidden.visible = false;
    const floor = makeFloor([wave, alreadyHidden]);
    const { renderer, calls } = fakeRenderer(() => {
      expect(floor.mesh.visible).toBe(false);
      expect(wave.visible).toBe(false);
      throw new Error("context lost");
    });
    floor.applyQuality(renderer, QUALITY_TIER_CONFIGS.high);

    expect(() =>
      floor.renderReflection(renderer, new THREE.Scene(), stageCamera(), true)
    ).toThrow("context lost");
    expect(floor.mesh.visible).toBe(true);
    expect(wave.visible).toBe(true);
    expect(alreadyHidden.visible).toBe(false);
    expect(renderer.xr.enabled).toBe(true);
    expect(renderer.shadowMap.autoUpdate).toBe(true);
    expect(calls.setRenderTarget).toHaveBeenLastCalledWith(null);
  });

  it("disposes its render target, geometry and material", () => {
    const { renderer } = fakeRenderer(() => {});
    const floor = makeFloor();
    floor.applyQuality(renderer, QUALITY_TIER_CONFIGS.high);
    floor.renderReflection(renderer, new THREE.Scene(), stageCamera(), true);
    const texture = floor.mesh.material.uniforms.tReflection!.value as THREE.Texture & {
      renderTarget: THREE.WebGLRenderTarget;
    };
    const onDispose = vi.fn();
    texture.renderTarget.addEventListener("dispose", onDispose);
    floor.mesh.geometry.addEventListener("dispose", onDispose);
    floor.mesh.material.addEventListener("dispose", onDispose);
    floor.dispose();
    expect(onDispose).toHaveBeenCalledTimes(3);
  });
});

describe("wave lighting", () => {
  it("keeps the grid phase wrapped and continuous over long sessions", () => {
    const t = 36_000;
    const phase = gridScrollPhase(t, WAVE_GRID_CELLS_PER_UNIT);
    expect(phase).toBeGreaterThanOrEqual(0);
    expect(phase).toBeLessThan(1);
    const step = gridScrollPhase(t + 0.01, WAVE_GRID_CELLS_PER_UNIT) - phase;
    expect((step + 1) % 1).toBeCloseTo(0.01 * 7.5 * WAVE_GRID_CELLS_PER_UNIT, 6);
  });

  it("feeds arch radiance and position, blanking unused slots", () => {
    const c = new THREE.Color(1, 0, 0);
    const mat = createWaveShaderMaterial(c, c, c);
    const group = new THREE.Group();
    group.position.z = -15.5;
    const neonMat = new THREE.MeshStandardMaterial({ emissive: c, emissiveIntensity: 1.5 });
    updateWaveLighting(mat, 1, null, null, [{ group, neonMat }]);
    const slots = mat.uniforms.uArchLights!.value as THREE.Vector4[];
    expect(slots[0]!.toArray()).toEqual([1.5, 0, 0, -15.5]);
    expect(slots[1]!.toArray()).toEqual([0, 0, 0, 0]);
  });
});
