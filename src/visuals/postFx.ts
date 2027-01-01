import * as THREE from "three";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import type { QualityTier } from "./quality";

export interface PostFxProfile {
  /** Whether CinematicPostPass runs at all. */
  enabled: boolean;
  /** Chromatic aberration + anamorphic streak (extra texture taps). */
  lens: boolean;
  vignette: number;
  /** Grain/dither amplitude in 8-bit output steps. */
  grainLsb: number;
}

export const POST_FX_PROFILES: Record<QualityTier, PostFxProfile> = {
  high: { enabled: true, lens: true, vignette: 0.3, grainLsb: 1.25 },
  medium: { enabled: true, lens: false, vignette: 0.26, grainLsb: 1 },
  low: { enabled: false, lens: false, vignette: 0, grainLsb: 0 },
};

export interface PostFxAudio {
  /** User-facing bloom scalar from VisualConfig. */
  bloom: number;
  energy: number;
  low: number;
  kick: number;
  pulse: number;
}

export const BLOOM_THRESHOLD = 0.9;
export const BLOOM_KNEE = 0.35;
export const BLOOM_MAX_STRENGTH = 0.42;

/** Chromatic aberration at the screen corner, as a fraction of the screen. */
export const ABERRATION_REST = 0.0005;
export const ABERRATION_MAX = 0.0022;

export function computeBloomStrength(a: PostFxAudio): number {
  const user = THREE.MathUtils.clamp(a.bloom, 0.2, 1.25);
  const base = 0.12 + ((user - 0.2) / 1.05) * 0.15;
  return Math.min(
    BLOOM_MAX_STRENGTH,
    base + a.energy * 0.04 + a.kick * 0.07 + a.pulse * 0.05
  );
}

export function computeAberration(a: PostFxAudio): number {
  // Only strong, bass-heavy hits register; light kicks stay at rest
  const hit = THREE.MathUtils.smoothstep(a.kick * (0.45 + a.low * 0.55), 0.35, 1);
  return Math.min(ABERRATION_MAX, ABERRATION_REST + hit * 0.0012 + a.pulse * 0.0004);
}

export function computeStreak(a: PostFxAudio): number {
  return Math.min(0.2, 0.08 + a.energy * 0.04 + a.kick * 0.05 + a.pulse * 0.03);
}

/** Frame-rate independent follow with a fast attack and slow release. */
export function followEnvelope(current: number, target: number, dt: number): number {
  const rate = target > current ? 28 : 7;
  return current + (target - current) * (1 - Math.exp(-rate * dt));
}

// Stock UnrealBloomPass thresholds on Rec.709 luminance, where saturated red and
// violet neon never pass but plain white text does. Peak channel treats every hue alike.
const PEAK_HIGH_PASS_FRAGMENT = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform float luminosityThreshold;
  uniform float smoothWidth;
  varying vec2 vUv;

  void main() {
    // Ceiling stops tiny specular fireflies from flickering through the blur chain
    vec3 c = clamp(texture2D(tDiffuse, vUv).rgb, vec3(0.0), vec3(4.0));
    float peak = max(c.r, max(c.g, c.b));
    float mask = smoothstep(luminosityThreshold, luminosityThreshold + smoothWidth, peak);
    gl_FragColor = vec4(c * mask, mask);
  }
`;

function createBloomPass(width: number, height: number): UnrealBloomPass {
  const pass = new UnrealBloomPass(
    new THREE.Vector2(width, height),
    0.24,
    0.45,
    BLOOM_THRESHOLD
  );
  pass.materialHighPassFilter.fragmentShader = PEAK_HIGH_PASS_FRAGMENT;
  pass.materialHighPassFilter.uniforms.smoothWidth!.value = BLOOM_KNEE;
  return pass;
}

const CINEMATIC_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const CINEMATIC_FRAGMENT = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform float uAspect;
  uniform float uVignette;
  uniform float uGrainLsb;
  uniform float uExposure;
  uniform uint uFrame;
  #if LENS == 1
    uniform sampler2D tStreak;
    uniform float uAberration;
    uniform float uStreak;
  #endif
  varying vec2 vUv;

  // Integer hash: no precision loss or visible patterns at large pixel coordinates
  float hash(ivec2 p) {
    uvec3 v = uvec3(uvec2(p + 16), uFrame) * 1664525u + 1013904223u;
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    v ^= v >> 16u;
    v.x += v.y * v.z;
    return float(v.x >> 8u) * (1.0 / 16777216.0);
  }

  // White noise minus its neighbourhood leaves mostly high frequencies (blue-ish),
  // which the eye reads as smooth rather than speckled
  float blueNoise(ivec2 p) {
    float around = hash(p + ivec2(1, 0)) + hash(p - ivec2(1, 0))
                 + hash(p + ivec2(0, 1)) + hash(p - ivec2(0, 1));
    return hash(p) - around * 0.25;
  }

  // Approximates OutputPass (ACES + gamma) to find how far linear light must move
  // to shift the final 8-bit output by one step
  vec3 displayCurve(vec3 c) {
    vec3 v = c * uExposure / 0.6;
    vec3 a = (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081);
    return pow(max(a, vec3(0.0)), vec3(1.0 / 2.2));
  }

  void main() {
    vec2 centered = vUv - 0.5;

    #if LENS == 1
      vec2 shift = centered * dot(centered, centered) * 2.828 * uAberration;
      vec3 color = vec3(
        texture2D(tDiffuse, vUv + shift).r,
        texture2D(tDiffuse, vUv).g,
        texture2D(tDiffuse, vUv - shift).b
      );

      // tStreak is already blurred horizontally, so sparse taps merge into one smooth line
      vec3 streak = texture2D(tStreak, vUv).rgb;
      float weightSum = 1.0;
      for (int i = 1; i <= 4; i++) {
        float x = float(i);
        float w = exp(-0.5 * x);
        vec2 o = vec2(x * 0.024, 0.0);
        streak += (texture2D(tStreak, vUv + o).rgb + texture2D(tStreak, vUv - o).rgb) * w;
        weightSum += 2.0 * w;
      }
      color += streak / weightSum * vec3(0.82, 0.94, 1.15) * uStreak;
    #else
      vec3 color = texture2D(tDiffuse, vUv).rgb;
    #endif

    vec2 lensPos = centered * vec2(mix(1.0, uAspect, 0.45), 1.0);
    float falloff = smoothstep(0.3, 1.0, length(lensPos));
    color *= 1.0 - uVignette * falloff;

    color = max(color, vec3(0.0));
    vec3 delta = color * 0.02 + 0.0005;
    vec3 slope = (displayCurve(color + delta) - displayCurve(color)) / delta;
    vec3 linearStep = min((1.0 / 255.0) / max(slope, vec3(0.02)), vec3(0.004) + color * 0.05);
    color += blueNoise(ivec2(gl_FragCoord.xy)) * uGrainLsb * linearStep;

    gl_FragColor = vec4(max(color, vec3(0.0)), 1.0);
  }
`;

function createCinematicPass(streakSource: THREE.Texture): ShaderPass {
  const pass = new ShaderPass(
    new THREE.ShaderMaterial({
      name: "CinematicPostPass",
      defines: { LENS: 1 },
      uniforms: {
        tDiffuse: { value: null },
        tStreak: { value: streakSource },
        uAspect: { value: 16 / 9 },
        uVignette: { value: 0 },
        uGrainLsb: { value: 0 },
        uExposure: { value: 1 },
        uFrame: { value: 0 },
        uAberration: { value: ABERRATION_REST },
        uStreak: { value: 0 },
      },
      vertexShader: CINEMATIC_VERTEX,
      fragmentShader: CINEMATIC_FRAGMENT,
      depthTest: false,
      depthWrite: false,
    })
  );
  return pass;
}

/**
 * Bloom + CinematicPostPass. Add `bloomPass` then `cinematicPass` to the composer,
 * directly before OutputPass (both work in linear HDR).
 */
export class PostFxStack {
  public readonly bloomPass: UnrealBloomPass;
  public readonly cinematicPass: ShaderPass;
  private aberration = ABERRATION_REST;
  private lastTime: number | null = null;
  private frame = 0;

  constructor(width: number, height: number) {
    this.bloomPass = createBloomPass(width, height);
    // Mip 2 after only its horizontal blur: wide but vertically thin, i.e. anamorphic
    const streakSource = this.bloomPass.renderTargetsHorizontal[2]!.texture;
    this.cinematicPass = createCinematicPass(streakSource);
  }

  public applyTier(tier: QualityTier, aspect: number): void {
    const profile = POST_FX_PROFILES[tier];
    const { material, uniforms } = this.cinematicPass;
    this.cinematicPass.enabled = profile.enabled;
    uniforms.uAspect!.value = aspect;
    uniforms.uVignette!.value = profile.vignette;
    uniforms.uGrainLsb!.value = profile.grainLsb;

    const lens = profile.lens ? 1 : 0;
    if (material.defines.LENS !== lens) {
      material.defines.LENS = lens;
      material.needsUpdate = true;
    }
  }

  public update(time: number, exposure: number, audio: PostFxAudio): void {
    const dt =
      this.lastTime === null ? 0 : Math.min(0.1, Math.max(0, time - this.lastTime));
    this.lastTime = time;

    this.bloomPass.strength = followEnvelope(
      this.bloomPass.strength,
      computeBloomStrength(audio),
      dt
    );
    this.aberration = followEnvelope(this.aberration, computeAberration(audio), dt);

    const u = this.cinematicPass.uniforms;
    u.uAberration!.value = this.aberration;
    u.uStreak!.value = computeStreak(audio);
    u.uExposure!.value = exposure;
    this.frame = (this.frame + 1) % 4096;
    u.uFrame!.value = this.frame;
  }

  /** EffectComposer.dispose() does not dispose its passes, so the owner must call this. */
  public dispose(): void {
    this.bloomPass.materialHighPassFilter.dispose();
    this.bloomPass.dispose();
    this.cinematicPass.dispose();
  }
}
