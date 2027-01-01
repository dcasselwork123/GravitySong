import * as THREE from "three";

export const MAX_PARTICLES = 650;

/** World-space box the field wraps inside; the camera sits near z = 12 looking down -Z. */
const FIELD_MIN = new THREE.Vector3(-25, -3, -48);
const FIELD_SIZE = new THREE.Vector3(50, 17, 62);

const BURST_SLOTS = 4;
const IDLE_BURST_AGE = 100;
const MAX_STEP_SECONDS = 0.1;

export interface ParticleFrame {
  /** Seconds, monotonic. */
  time: number;
  energy: number;
  high: number;
  kick: number;
  /** Transition / typography impulse, 0..1.6. */
  pulse: number;
  /** Scene intensity scalar applied to beat bursts. */
  intensity: number;
  fogDensity: number;
  /** Global size multiplier (1 = default). */
  sizeScale: number;
  colors: readonly [THREE.Color, THREE.Color, THREE.Color];
}

export interface ParticleAttributes {
  position: Float32Array;
  /** x = phase, y = world radius, z = palette position 0..1, w = burst slot. */
  seed: Float32Array;
  /** 1 for large out-of-focus bokeh discs, 0 for sharp sparks. */
  bokeh: Float32Array;
}

export function createParticleAttributes(
  count: number,
  random: () => number = Math.random
): ParticleAttributes {
  const position = new Float32Array(count * 3);
  const seed = new Float32Array(count * 4);
  const bokeh = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    position[i * 3] = random() * FIELD_SIZE.x;
    position[i * 3 + 1] = random() * FIELD_SIZE.y;
    position[i * 3 + 2] = random() * FIELD_SIZE.z;

    const isBokeh = random() < 0.08;
    const r = random();
    seed[i * 4] = random();
    // Squared distribution: mostly fine dust, a few larger embers
    seed[i * 4 + 1] = isBokeh ? 0.3 + r * 0.3 : 0.07 + r * r * 0.15;
    seed[i * 4 + 2] = random();
    seed[i * 4 + 3] = i % BURST_SLOTS;
    bokeh[i] = isBokeh ? 1 : 0;
  }
  return { position, seed, bokeh };
}

/**
 * Detects beat onsets and cycles them through a small ring, so each new burst
 * lifts a different quarter of the particles while older bursts settle.
 */
export class BurstRing {
  public readonly ages = new THREE.Vector4().setScalar(IDLE_BURST_AGE);
  public readonly strengths = new THREE.Vector4();
  private slot = 0;
  private sinceLast = IDLE_BURST_AGE;
  private prevKick = 0;
  private prevPulse = 0;

  public update(dt: number, kick: number, pulse: number, intensity: number): boolean {
    this.ages.addScalar(dt);
    this.sinceLast += dt;

    const kickOnset = kick > 0.4 && kick - this.prevKick > 0.15;
    const pulseOnset = pulse - this.prevPulse > 0.35;
    this.prevKick = kick;
    this.prevPulse = pulse;
    if ((!kickOnset && !pulseOnset) || this.sinceLast < 0.18) return false;

    const strength = Math.min(1.5, Math.max(kick * intensity, pulseOnset ? pulse : 0));
    this.ages.setComponent(this.slot, 0);
    this.strengths.setComponent(this.slot, strength);
    this.slot = (this.slot + 1) % BURST_SLOTS;
    this.sinceLast = 0;
    return true;
  }
}

const PARTICLE_VERTEX = /* glsl */ `
  attribute vec4 aSeed;
  attribute float aBokeh;

  uniform float uTime;
  uniform float uTravel;
  uniform float uEnergy;
  uniform float uHigh;
  uniform float uSizeScale;
  uniform float uTargetHeight;
  uniform float uFogDensity;
  uniform vec3 uFieldMin;
  uniform vec3 uFieldSize;
  uniform vec4 uBurstAges;
  uniform vec4 uBurstStrengths;
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform vec3 uColorC;

  varying vec3 vColor;
  varying float vAlpha;
  varying float vBokeh;
  varying float vSparkle;

  // ABC flow: divergence-free like curl noise, without any texture or noise lookups
  vec3 abcFlow(vec3 p) {
    return vec3(
      sin(p.z) + cos(p.y),
      sin(p.x) + cos(p.z),
      sin(p.y) + cos(p.x)
    );
  }

  void main() {
    float phase = aSeed.x * 6.2831853;

    vec3 cell = position;
    cell.y += uTime * (0.10 + aSeed.x * 0.16);
    cell.z += uTravel * (0.7 + aSeed.z * 0.6);
    cell = mod(cell, uFieldSize);
    // Fade at the wrap seams so particles never pop
    vec3 edge = smoothstep(vec3(0.0), vec3(0.08), cell / uFieldSize)
              * smoothstep(vec3(0.0), vec3(0.08), 1.0 - cell / uFieldSize);
    vec3 p = uFieldMin + cell;

    p += abcFlow(p * 0.21 + uTime * 0.13) * 0.75;
    p += abcFlow(p.yzx * 0.63 - uTime * 0.21 + phase) * 0.22;

    vec4 slot = vec4(equal(ivec4(int(aSeed.w + 0.5)), ivec4(0, 1, 2, 3)));
    float burstAge = dot(slot, uBurstAges);
    float burst = dot(slot, uBurstStrengths);
    // Starts and ends at zero, so recycling a slot does not snap positions
    float lift = (1.0 - exp(-6.0 * burstAge)) * exp(-2.2 * burstAge);
    p.y += burst * lift * (1.6 + aSeed.x * 3.0);
    float sparkle = burst * exp(-3.6 * burstAge) * (1.0 - aBokeh);

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float depth = max(-mv.z, 0.001);

    float worldRadius = aSeed.y * uSizeScale * (1.0 + uHigh * 0.3 + sparkle * 0.55);
    float px = worldRadius * projectionMatrix[1][1] * uTargetHeight / depth;
    // Sub-pixel sprites shimmer: hold a minimum footprint and trade it for opacity
    float minPx = 2.5;
    float coverage = min(1.0, (px * px) / (minPx * minPx));
    gl_PointSize = clamp(px, minPx, uTargetHeight * 0.075);

    float nearFade = smoothstep(0.8, mix(3.0, 6.0, aBokeh), depth);
    float fogDepth = uFogDensity * depth;
    float farFade = exp(-fogDepth * fogDepth) * (1.0 - smoothstep(36.0, 56.0, depth));
    float twinkle = 0.72 + 0.28 * sin(uTime * (1.1 + aSeed.z * 2.6) + phase);

    vAlpha = coverage * nearFade * farFade * edge.x * edge.y * edge.z * twinkle
           * mix(0.72, 0.13, aBokeh) * (0.85 + uEnergy * 0.3);
    vec3 tint = mix(uColorA, uColorB, smoothstep(0.28, 0.52, aSeed.z));
    vColor = mix(tint, uColorC, smoothstep(0.72, 0.92, aSeed.z));
    vBokeh = aBokeh;
    vSparkle = sparkle;

    if (vAlpha < 0.003) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  }
`;

const PARTICLE_FRAGMENT = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  varying float vBokeh;
  varying float vSparkle;

  void main() {
    float r = length(gl_PointCoord - 0.5) * 2.0;
    if (r >= 1.0) discard;

    // Both profiles reach exactly zero at r = 1, so no square edge can show
    float rim = 1.0 - r * r;
    float halo = rim * rim * exp(-3.2 * r * r) * 0.55;
    float core = exp(-34.0 * r * r);
    float disc = (1.0 - smoothstep(0.72, 1.0, r)) * (0.6 + 0.4 * smoothstep(0.25, 0.8, r));

    float shape = mix(halo + core, disc, vBokeh);
    float heat = core * (1.0 - vBokeh);
    vec3 color = mix(vColor, vec3(1.0), heat * 0.6);
    color *= 1.0 + heat * 0.55 + vSparkle * 0.9;

    gl_FragColor = vec4(color, shape * vAlpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export class ParticleSystem {
  public readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly bursts = new BurstRing();
  private lastTime: number | null = null;

  constructor() {
    const attrs = createParticleAttributes(MAX_PARTICLES);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(attrs.position, 3));
    geometry.setAttribute("aSeed", new THREE.BufferAttribute(attrs.seed, 4));
    geometry.setAttribute("aBokeh", new THREE.BufferAttribute(attrs.bokeh, 1));

    const material = new THREE.ShaderMaterial({
      name: "SoftGlowParticles",
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uTravel: { value: 0 },
        uEnergy: { value: 0 },
        uHigh: { value: 0 },
        uSizeScale: { value: 1 },
        uTargetHeight: { value: 1080 },
        uFogDensity: { value: 0.014 },
        uFieldMin: { value: FIELD_MIN },
        uFieldSize: { value: FIELD_SIZE },
        uBurstAges: { value: this.bursts.ages },
        uBurstStrengths: { value: this.bursts.strengths },
        uColorA: { value: new THREE.Color() },
        uColorB: { value: new THREE.Color() },
        uColorC: { value: new THREE.Color() },
      },
      vertexShader: PARTICLE_VERTEX,
      fragmentShader: PARTICLE_FRAGMENT,
    });

    this.points = new THREE.Points(geometry, material);
    // Positions are displaced on the GPU, so the CPU bounding sphere is meaningless
    this.points.frustumCulled = false;

    // Reading the live target keeps sprite size right at any DPR, bloom path or supersampling
    const bufferSize = new THREE.Vector2();
    this.points.onBeforeRender = (renderer) => {
      const target = renderer.getRenderTarget();
      material.uniforms.uTargetHeight!.value = target
        ? target.height
        : renderer.getDrawingBufferSize(bufferSize).y;
      material.uniformsNeedUpdate = true;
    };
  }

  public setCount(count: number): void {
    this.points.geometry.setDrawRange(0, Math.min(MAX_PARTICLES, Math.max(0, count)));
  }

  public update(frame: ParticleFrame): void {
    const dt =
      this.lastTime === null
        ? 0
        : Math.min(MAX_STEP_SECONDS, Math.max(0, frame.time - this.lastTime));
    this.lastTime = frame.time;
    this.bursts.update(dt, frame.kick, frame.pulse, frame.intensity);

    const u = this.points.material.uniforms;
    u.uTime!.value = frame.time;
    // Integrated rather than time * speed, so energy changes never teleport the field
    u.uTravel!.value += dt * (0.5 + frame.energy * 2.2);
    u.uEnergy!.value = frame.energy;
    u.uHigh!.value = frame.high;
    u.uSizeScale!.value = frame.sizeScale;
    u.uFogDensity!.value = frame.fogDensity;
    (u.uColorA!.value as THREE.Color).copy(frame.colors[0]);
    (u.uColorB!.value as THREE.Color).copy(frame.colors[1]);
    (u.uColorC!.value as THREE.Color).copy(frame.colors[2]);
  }

  public dispose(): void {
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
