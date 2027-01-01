import * as THREE from "three";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";

const MAX_STEP_SECONDS = 0.1;

/** Frame-rate independent lerp factor: `x += (target - x) * dampFactor(rate, dt)`. */
export function dampFactor(ratePerSecond: number, dtSeconds: number): number {
  return 1 - Math.exp(-ratePerSecond * Math.max(0, dtSeconds));
}

/** Linear up to `knee`, then eases asymptotically toward `max` instead of hard-clipping. */
export function softLimit(value: number, knee: number, max: number): number {
  if (value <= knee) return value;
  const range = max - knee;
  return knee + range * (1 - Math.exp(-(value - knee) / range));
}

/** Critically damped spring with separate attack/release speeds, clamped to 0..1. */
export class SpringEnvelope {
  public value = 0;
  private velocity = 0;

  constructor(
    private readonly attackOmega: number,
    private readonly releaseOmega: number
  ) {}

  public update(target: number, dtSeconds: number): number {
    const goal = Number.isFinite(target) ? THREE.MathUtils.clamp(target, 0, 1) : 0;
    const dt = THREE.MathUtils.clamp(dtSeconds, 0, MAX_STEP_SECONDS);
    const omega = goal > this.value ? this.attackOmega : this.releaseOmega;

    // Closed-form solution: stable at any frame time, unlike Euler integration.
    const offset = this.value - goal;
    const drive = this.velocity + omega * offset;
    const decay = Math.exp(-omega * dt);
    const next = goal + (offset + drive * dt) * decay;
    this.velocity = (this.velocity - drive * omega * dt) * decay;

    this.value = THREE.MathUtils.clamp(next, 0, 1);
    if (this.value !== next) this.velocity = 0;
    return this.value;
  }
}

export interface AudioLevels {
  low: number;
  mid: number;
  high: number;
  energy: number;
  kickPulse: number;
}

/** Turns raw FFT levels into musical envelopes: punchy attacks with smooth releases. */
export class AudioEnvelopeFollower {
  public readonly levels: AudioLevels = {
    low: 0,
    mid: 0,
    high: 0,
    energy: 0,
    kickPulse: 0,
  };

  private readonly low = new SpringEnvelope(60, 11);
  private readonly mid = new SpringEnvelope(42, 9);
  private readonly high = new SpringEnvelope(55, 14);
  private readonly energy = new SpringEnvelope(20, 6);
  private readonly kick = new SpringEnvelope(120, 16);

  public update(input: AudioLevels, dtSeconds: number): AudioLevels {
    const out = this.levels;
    out.low = this.low.update(input.low, dtSeconds);
    out.mid = this.mid.update(input.mid, dtSeconds);
    out.high = this.high.update(input.high, dtSeconds);
    out.energy = this.energy.update(input.energy, dtSeconds);
    out.kickPulse = this.kick.update(input.kickPulse, dtSeconds);
    return out;
  }
}

const NEUTRAL_CHROMA = 0.1;
const SATURATION_LIFT = 0.4;
const NEON_LIGHTNESS_MIN = 0.42;
const NEON_LIGHTNESS_MAX = 0.62;
const LIGHTNESS_PULL = 0.7;
const MIN_PRIMARY_HUE_GAP = 40 / 360;
const MAX_HUE_SHIFT = 14 / 360;

function isNeutral(color: THREE.Color): boolean {
  const { r, g, b } = color.clone().convertLinearToSRGB();
  return Math.max(r, g, b) - Math.min(r, g, b) < NEUTRAL_CHROMA;
}

/**
 * Nudges a palette toward saturated neon in place. Greys, black and white are left alone,
 * and hues move by at most 14 degrees so requested colors stay recognizable.
 */
export function harmonizeNeonPalette(
  primaryA: THREE.Color,
  primaryB: THREE.Color,
  accent: THREE.Color
): void {
  const neutralA = isNeutral(primaryA);
  const neutralB = isNeutral(primaryB);

  let shiftA = 0;
  let shiftB = 0;
  if (!neutralA && !neutralB) {
    const hueA = primaryA.getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace).h;
    const hueB = primaryB.getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace).h;
    const gap = THREE.MathUtils.euclideanModulo(hueB - hueA + 0.5, 1) - 0.5;
    const missing = MIN_PRIMARY_HUE_GAP - Math.abs(gap);
    if (missing > 0) {
      const shift = Math.min(MAX_HUE_SHIFT, missing / 2) * (gap < 0 ? -1 : 1);
      shiftA = -shift;
      shiftB = shift;
    }
  }

  if (!neutralA) neonize(primaryA, shiftA);
  if (!neutralB) neonize(primaryB, shiftB);
  if (!isNeutral(accent)) neonize(accent, 0);
}

function neonize(color: THREE.Color, hueShift: number): void {
  const hsl = color.getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace);
  const targetL = THREE.MathUtils.clamp(hsl.l, NEON_LIGHTNESS_MIN, NEON_LIGHTNESS_MAX);
  color.setHSL(
    THREE.MathUtils.euclideanModulo(hsl.h + hueShift, 1),
    hsl.s + (1 - hsl.s) * SATURATION_LIFT,
    hsl.l + (targetL - hsl.l) * LIGHTNESS_PULL,
    THREE.SRGBColorSpace
  );
}

const ColorGradingShader = {
  name: "NeonColorGradingShader",
  uniforms: {
    tDiffuse: { value: null },
    uContrast: { value: 0.22 },
    uVibrance: { value: 0.2 },
    uShadowTint: { value: new THREE.Color(0.9, 0.93, 1.08) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uContrast;
    uniform float uVibrance;
    uniform vec3 uShadowTint;
    varying vec2 vUv;

    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      vec3 col = clamp(texel.rgb, 0.0, 1.0);

      // Filmic S-curve: sinks shadows to obsidian and lifts neon without clipping
      col = mix(col, col * col * (3.0 - 2.0 * col), uContrast);

      // Vibrance: boosts muted tones most so saturated neon never goes out of gamut
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      float chroma = max(col.r, max(col.g, col.b)) - min(col.r, min(col.g, col.b));
      col = mix(vec3(luma), col, 1.0 + uVibrance * (1.0 - chroma));

      // Cool multiplicative shadow tint keeps true black at black
      col *= mix(uShadowTint, vec3(1.0), smoothstep(0.0, 0.3, luma));

      // Interleaved gradient noise dither hides 8-bit banding in dark fog gradients
      float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      col += (ign - 0.5) / 255.0;

      gl_FragColor = vec4(clamp(col, 0.0, 1.0), texel.a);
    }
  `,
};

/** Display-space grading pass. Must run after OutputPass (tone-mapped sRGB input). */
export class ColorGradingPass extends ShaderPass {
  constructor() {
    super(ColorGradingShader);
  }

  public setAudio(levels: AudioLevels): void {
    this.uniforms.uContrast!.value = 0.2 + levels.low * 0.05 + levels.kickPulse * 0.05;
    this.uniforms.uVibrance!.value = 0.18 + levels.energy * 0.12;
  }
}
