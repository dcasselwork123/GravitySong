import * as THREE from "three";
import type { QualityTierConfig } from "./quality";

// AgX desaturates the crimson/cyan neon to pastel at these emissive levels; ACES keeps it vivid.
export const STAGE_TONE_MAPPING: THREE.ToneMapping = THREE.ACESFilmicToneMapping;

export const EXPOSURE = { base: 0.82, min: 0.72, max: 0.88 } as const;

/** World-space volume that casts and receives key-light shadows (runway, arches, sabers, centerpiece). */
export const SHADOW_BOUNDS = new THREE.Box3(
  new THREE.Vector3(-7, -3.7, -40),
  new THREE.Vector3(7, 5.6, 7)
);

const KEY_TARGET = new THREE.Vector3(0, -3.3, -12);
// Side-on and slightly behind: long shadows rake across the runway and the glint stays off camera.
const KEY_DIRECTION = new THREE.Vector3(-0.72, 0.66, -0.2).normalize();
const KEY_DISTANCE = 40;

const KEY_INTENSITY = 11;
const SIDE_CANDELA = 54;
const RIM_CANDELA = 650;
const BOUNCE_CANDELA = 9;
const HEMISPHERE_INTENSITY = 0.35;
/** Extra hemisphere light on tiers without the PMREM environment. */
const NO_ENV_HEMISPHERE_SCALE = 2.2;

const WHITE = new THREE.Color(0xffffff);

export interface LightingFrame {
  /** Seconds. */
  time: number;
  low: number;
  mid: number;
  high: number;
  energy: number;
  kick: number;
  /** Transition / typography impulse, 0..1.6. */
  pulse: number;
  intensity: number;
  colors: readonly [THREE.Color, THREE.Color, THREE.Color];
}

export type LightingTier = Pick<
  QualityTierConfig,
  "shadowMapSize" | "useRimLight" | "usePmremEnv"
>;

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

export function configureRendererColor(renderer: THREE.WebGLRenderer): void {
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = STAGE_TONE_MAPPING;
  renderer.toneMappingExposure = EXPOSURE.base;
}

/** Kicks lift exposure slightly; sustained loudness lowers it to offset the brighter neon and lights. */
export function exposureTarget(energy: number, kick: number, pulse: number): number {
  const target =
    EXPOSURE.base + clamp01(kick) * 0.05 + clamp01(pulse) * 0.04 - clamp01(energy) * 0.09;
  return Math.min(EXPOSURE.max, Math.max(EXPOSURE.min, target));
}

/** Frame-rate independent smoothing with a fast rise and a slow fall. */
export function smoothExposure(current: number, target: number, dt: number): number {
  const tau = target > current ? 0.07 : 0.28;
  return current + (target - current) * (1 - Math.exp(-Math.max(0, dt) / tau));
}

/** Fits a directional light's orthographic shadow camera tightly around a world-space box. */
export function fitShadowCamera(light: THREE.DirectionalLight, bounds: THREE.Box3): void {
  const cam = light.shadow.camera;
  // Aligns the shadow map with the corridor; the default Y-up would waste texels on a diagonal.
  cam.up.set(0, 0, -1);
  cam.position.copy(light.position);
  cam.lookAt(light.target.position);
  cam.updateMatrixWorld(true);

  const view = bounds.clone().applyMatrix4(cam.matrixWorldInverse);
  cam.left = view.min.x;
  cam.right = view.max.x;
  cam.bottom = view.min.y;
  cam.top = view.max.y;
  cam.near = Math.max(0.1, -view.max.z - 1);
  cam.far = -view.min.z + 1;
  cam.updateProjectionMatrix();
}

/** Lets opaque, lit meshes cast and receive shadows; glowing, additive and shader meshes are skipped. */
export function enableLitShadows(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats: THREE.Material[] = Array.isArray(obj.material) ? obj.material : [obj.material];
    const lit = mats.every(
      (m) => m instanceof THREE.MeshStandardMaterial && !m.transparent && !m.wireframe
    );
    if (lit) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
}

export class LightingRig {
  public readonly group = new THREE.Group();
  public readonly hemisphere = new THREE.HemisphereLight(0xffffff, 0xffffff, HEMISPHERE_INTENSITY);
  public readonly key = new THREE.DirectionalLight(0xffffff, KEY_INTENSITY);
  public readonly left = new THREE.PointLight(0xffffff, SIDE_CANDELA, 58, 2);
  public readonly right = new THREE.PointLight(0xffffff, SIDE_CANDELA, 58, 2);
  public readonly rim = new THREE.SpotLight(0xffffff, RIM_CANDELA, 40, 0.5, 0.85, 2);
  public readonly bounce = new THREE.PointLight(0xffffff, BOUNCE_CANDELA, 40, 2);

  private exposure: number = EXPOSURE.base;
  private lastTime: number | null = null;
  private hemisphereScale = 1;

  constructor() {
    this.key.position.copy(KEY_TARGET).addScaledVector(KEY_DIRECTION, KEY_DISTANCE);
    this.key.target.position.copy(KEY_TARGET);
    fitShadowCamera(this.key, SHADOW_BOUNDS);

    // Off-axis so its mirror reflection lands outside the runway.
    this.rim.position.set(12, 9, -13);
    this.rim.target.position.set(0, 1.35, -3.5);
    this.bounce.position.set(0, 0.5, 7.5);

    this.group.add(
      this.hemisphere,
      this.key,
      this.key.target,
      this.left,
      this.right,
      this.rim,
      this.rim.target,
      this.bounce
    );
  }

  public applyTier(renderer: THREE.WebGLRenderer, tier: LightingTier): void {
    const size = tier.shadowMapSize;
    const shadow = this.key.shadow;

    renderer.shadowMap.enabled = size > 0;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.key.castShadow = size > 0;

    if (shadow.map && shadow.mapSize.x !== size) {
      shadow.map.dispose();
      shadow.map = null;
    }
    if (size > 0) {
      shadow.mapSize.set(size, size);
      const cam = shadow.camera;
      const texel = Math.max(cam.right - cam.left, cam.top - cam.bottom) / size;
      // Offsetting by about 1.5 texels along the normal stops acne without detaching shadows.
      shadow.normalBias = texel * 1.5;
      shadow.bias = -0.0003;
    }

    this.rim.visible = tier.useRimLight;
    this.hemisphereScale = tier.usePmremEnv ? 1 : NO_ENV_HEMISPHERE_SCALE;
  }

  /** Animates the lights and returns the smoothed tone-mapping exposure for this frame. */
  public update(f: LightingFrame): number {
    const [c0, c1, c2] = f.colors;
    const t = f.time;

    this.hemisphere.color.copy(c2).lerp(c1, 0.35);
    this.hemisphere.groundColor.copy(c2).lerp(c0, 0.35).multiplyScalar(0.45);
    this.hemisphere.intensity = HEMISPHERE_INTENSITY * this.hemisphereScale * (1 + f.energy * 0.2);

    // The key never moves, so its shadow edges stay stable instead of crawling.
    this.key.color.copy(WHITE).lerp(c1, 0.22);
    this.key.intensity = KEY_INTENSITY * (1 + f.kick * 0.18 * f.intensity + f.pulse * 0.12);

    const sway = Math.sin(t * 0.5) * 1.8;
    const drift = Math.cos(t * 0.5) * 3.0;
    this.left.color.copy(c0);
    this.left.position.set(-8.5 + sway, 6.5, 3.5 + drift);
    this.left.intensity = SIDE_CANDELA * (1 + f.kick * 0.55 * f.intensity + f.pulse * 0.45);
    this.right.color.copy(c1);
    this.right.position.set(8.5 - sway, 6.5, 3.5 - drift);
    this.right.intensity = SIDE_CANDELA * (1 + f.high * 0.5 + f.mid * 0.25 + f.pulse * 0.4);

    this.rim.color.copy(c1).lerp(WHITE, 0.4);
    this.rim.intensity = RIM_CANDELA * (1 + f.high * 0.3 + f.pulse * 0.25);

    this.bounce.color.copy(c2).lerp(WHITE, 0.15);
    this.bounce.intensity = BOUNCE_CANDELA * (1 + f.low * 0.5 + f.pulse * 0.2);

    const dt = this.lastTime === null ? 0 : Math.min(0.1, Math.max(0, t - this.lastTime));
    this.lastTime = t;
    this.exposure = smoothExposure(
      this.exposure,
      exposureTarget(f.energy, f.kick, f.pulse),
      dt
    );
    return this.exposure;
  }

  public dispose(): void {
    this.group.removeFromParent();
    this.key.dispose();
    this.rim.dispose();
    this.left.dispose();
    this.right.dispose();
    this.bounce.dispose();
    this.hemisphere.dispose();
  }
}
