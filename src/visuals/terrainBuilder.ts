import * as THREE from "three";
import type { QualityTier } from "./quality";

export interface TerrainTierPreset {
  segmentsX: number;
  segmentsZ: number;
  /** Extra shading-only octaves layered on top of QualityTierConfig.fbmOctaves. */
  detailOctaves: number;
  ridgeLayers: number;
}

export const TERRAIN_TIER_PRESETS: Record<QualityTier, TerrainTierPreset> = {
  high: { segmentsX: 160, segmentsZ: 140, detailOctaves: 2, ridgeLayers: 3 },
  medium: { segmentsX: 108, segmentsZ: 96, detailOctaves: 1, ridgeLayers: 2 },
  low: { segmentsX: 64, segmentsZ: 56, detailOctaves: 0, ridgeLayers: 1 },
};

const TERRAIN_HALF_WIDTH = 100;
const TERRAIN_NEAR_Z = 50;
const TERRAIN_FAR_Z = -80;

const FIELD_FREQ = 0.075;
const SCROLL_SPEED = 3.8;
/** Multiple of twice the 256-cell lattice period, so wrapping is seamless in every octave and the half-rate warp. */
const SCROLL_PERIOD = 512;

/** Scroll offset in noise-field units, wrapped on the CPU so GPU float precision never degrades in long sessions. */
export function terrainScroll(timeSeconds: number): number {
  return (timeSeconds * SCROLL_SPEED * FIELD_FREQ) % SCROLL_PERIOD;
}

/** Ridged erosion field with exact derivatives. Octaves fade out as they approach the sampling footprint. */
export const TERRAIN_NOISE_GLSL = /* glsl */ `
vec2 latticeGradient(ivec2 c) {
  uvec2 q = uvec2(c & 255);
  uint h = (q.x * 1597334677u) ^ (q.y * 3812015801u);
  h = (h ^ (h >> 15)) * 2246822519u;
  h = (h ^ (h >> 13)) * 3266489917u;
  h ^= h >> 16;
  return vec2(float(h & 65535u), float(h >> 16)) / 32767.5 - 1.0;
}

// Quintic gradient noise: x = value, yz = exact gradient.
vec3 gradientNoise(vec2 x) {
  vec2 cell = floor(x);
  ivec2 i = ivec2(cell);
  vec2 f = x - cell;
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  vec2 ga = latticeGradient(i);
  vec2 gb = latticeGradient(i + ivec2(1, 0));
  vec2 gc = latticeGradient(i + ivec2(0, 1));
  vec2 gd = latticeGradient(i + ivec2(1, 1));
  float va = dot(ga, f);
  float vb = dot(gb, f - vec2(1.0, 0.0));
  float vc = dot(gc, f - vec2(0.0, 1.0));
  float vd = dot(gd, f - vec2(1.0, 1.0));
  float k = va - vb - vc + vd;
  return vec3(
    va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * k,
    ga + u.x * (gb - ga) + u.y * (gc - ga) + u.x * u.y * (ga - gb - gc + gd) +
      du * (u.yx * k + vec2(vb, vc) - va)
  );
}
`;

export const TERRAIN_FIELD_GLSL = /* glsl */ `
#define TERRAIN_FREQ ${FIELD_FREQ}

struct TerrainSample {
  float height;
  vec2 grad;
  float canyon;
  float ridge;
  float gully;
  float crestDist;
  float spurDist;
  float veinDist;
};

// The integer similarity matrix (scale sqrt(5), 26.6 deg) keeps the wrapped lattice seamless per octave.
const mat2 OCTAVE_STEP = mat2(2.0, 1.0, -1.0, 2.0);

void erosionField(vec2 p, int octaves, float footprint, inout TerrainSample s) {
  vec3 w1 = gradientNoise(p * 0.5 + vec2(1.7, 9.2));
  vec3 w2 = gradientNoise(p * 0.5 + vec2(8.3, 2.8));
  vec2 x = p + 1.2 * vec2(w1.x, w2.x);
  mat2 jac = mat2(
    1.0 + 0.6 * w1.y, 0.6 * w2.y,
    0.6 * w1.z, 1.0 + 0.6 * w2.z
  );

  float amp = 0.55;
  float scale = 1.0;
  float weight = 1.0;
  vec2 dWeight = vec2(0.0);

  for (int i = 0; i < 8; i++) {
    if (i >= octaves) break;
    float cells = footprint * scale;
    float fade = 1.0 - smoothstep(0.3, 0.85, cells);
    if (fade <= 0.0) break;

    vec3 n = gradientNoise(x);
    vec2 dn = n.yz * jac;
    float soft = 0.03 + cells * 0.5;
    float a = sqrt(n.x * n.x + soft * soft);
    float r = max(0.0, 1.0 - 1.7 * a);
    float ridge = r * r * weight;
    vec2 dRidge = (-3.4 * r * weight * n.x / a) * dn + r * r * dWeight;

    // Octaves 2 and 4 carve drainage gullies; the others build ridges.
    bool carve = i == 2 || i == 4;
    float gain = amp * fade * (carve ? -0.9 : 1.0);
    s.height += ridge * gain;
    s.grad += dRidge * gain;
    if (carve) s.gully += ridge * fade * 0.6;
    else s.ridge += ridge * amp * fade;

    float lineDist = abs(n.x) / max(length(dn), 0.12 * scale);
    if (i == 0) s.crestDist = lineDist;
    else if (i == 1) s.spurDist = lineDist;
    else if (i == 2) s.veinDist = lineDist;

    float decay = exp(-2.2 * ridge);
    weight = 0.15 + 0.85 * (1.0 - decay);
    dWeight = 1.87 * decay * dRidge;

    x = OCTAVE_STEP * x + vec2(0.37, 0.71);
    jac = OCTAVE_STEP * jac;
    scale *= 2.23607;
    amp *= i < 2 ? 0.46 : 0.36;
  }
}

// smoothstep with derivative in y
vec2 smoothstepD(float a, float b, float v) {
  float t = clamp((v - a) / (b - a), 0.0, 1.0);
  return vec2(t * t * (3.0 - 2.0 * t), 6.0 * t * (1.0 - t) / (b - a));
}

// xz and footprint are in world units; grad is returned as world-space dh/dx, dh/dz.
TerrainSample sampleTerrain(vec2 xz, float scroll, float audioAmp, int octaves, float footprint) {
  TerrainSample s = TerrainSample(0.0, vec2(0.0), 0.0, 0.0, 0.0, 1e3, 1e3, 1e3);

  // Central runway corridor stays carved open
  vec2 canyon = smoothstepD(4.6, 13.5, abs(xz.x));
  s.canyon = canyon.x;
  if (canyon.x <= 0.0) {
    s.height = -1.4;
    return s;
  }

  erosionField(xz * TERRAIN_FREQ - vec2(0.0, scroll), octaves, footprint * TERRAIN_FREQ, s);

  // Range climbs into the distance, then sinks below the horizon before the mesh ends
  vec2 rise = smoothstepD(6.0, 52.0, -xz.y);
  vec2 sink = smoothstepD(56.0, 77.0, -xz.y);
  float relief = 13.2 * audioAmp;
  float body = s.height * relief + rise.x * 5.8;
  vec2 dBody = s.grad * relief * TERRAIN_FREQ + vec2(0.0, -rise.y * 5.8);
  float keep = 1.0 - sink.x;

  s.height = body * canyon.x * keep - (1.0 - canyon.x) * 1.4 - sink.x * 2.0;
  s.grad = dBody * canyon.x * keep;
  s.grad.x += (body * keep + 1.4) * canyon.y * sign(xz.x);
  s.grad.y += (body * canyon.x + 2.0) * sink.y;
  return s;
}
`;

/** Horizon haze matching the sky dome's low-altitude gradient. Needs uColorA/B/C, uEnergy and uKick. */
export const TERRAIN_HAZE_GLSL = /* glsl */ `
vec3 horizonHaze(vec3 dir) {
  float horizon = pow(1.0 - min(abs(dir.y), 1.0), 3.4);
  vec3 tint = mix(uColorA, uColorB, smoothstep(-0.65, 0.65, dir.x));
  vec3 mid = mix(uColorC * 0.10, uColorB * 0.09, smoothstep(-0.5, 0.6, dir.x));
  float sun = pow(max(dot(dir, vec3(0.0, 0.109, -0.994)), 0.0), 24.0);
  vec3 col = mid * horizon + tint * horizon * 0.32 * (0.58 + uEnergy * 0.42 + uKick * 0.26);
  return min(col + mix(uColorA, uColorB, 0.5) * sun * 0.07, vec3(0.55));
}
`;

/**
 * Blends over the sky while staying in the opaque pass, so transparent stage layers still sort on top.
 */
export function enableOpaquePassBlending(material: THREE.ShaderMaterial): void {
  material.transparent = false;
  material.blending = THREE.CustomBlending;
  material.blendSrc = THREE.SrcAlphaFactor;
  material.blendDst = THREE.OneMinusSrcAlphaFactor;
  material.blendSrcAlpha = THREE.OneFactor;
  material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
}

/**
 * Terrain grid in the XZ plane: columns are denser near the corridor, and rows are indexed
 * near-to-far so early-Z rejects hidden ridges before the fragment shader runs.
 */
export function createTerrainGeometry(preset: TerrainTierPreset): THREE.BufferGeometry {
  const { segmentsX, segmentsZ } = preset;
  const cols = segmentsX + 1;
  const rows = segmentsZ + 1;
  const positions = new Float32Array(cols * rows * 3);
  const cellSizes = new Float32Array(cols * rows);
  const stepZ = terrainRowStep(preset);

  let v = 0;
  for (let j = 0; j < rows; j++) {
    const z = TERRAIN_NEAR_Z - j * stepZ;
    for (let i = 0; i < cols; i++) {
      const u = (i / segmentsX) * 2 - 1;
      positions[v * 3] = TERRAIN_HALF_WIDTH * (0.5 * u + 0.5 * u * u * u);
      positions[v * 3 + 2] = z;
      const stepX = ((TERRAIN_HALF_WIDTH * 2) / segmentsX) * (0.5 + 1.5 * u * u);
      cellSizes[v] = Math.max(stepX, stepZ);
      v++;
    }
  }

  const indices = new Uint16Array(segmentsX * segmentsZ * 6);
  let k = 0;
  for (let j = 0; j < segmentsZ; j++) {
    for (let i = 0; i < segmentsX; i++) {
      const a = j * cols + i;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices.set([a, b, c, b, d, c], k);
      k += 6;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aCellSize", new THREE.BufferAttribute(cellSizes, 1));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  return geometry;
}

export function terrainRowStep(preset: TerrainTierPreset): number {
  return (TERRAIN_NEAR_Z - TERRAIN_FAR_Z) / preset.segmentsZ;
}

/** Layered far mountain silhouettes, antialiased analytically in the fragment shader. */
function createDistantRidgeMaterial(
  shared: THREE.ShaderMaterial["uniforms"]
): THREE.ShaderMaterial {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uColorA: shared.uColorA!,
      uColorB: shared.uColorB!,
      uColorC: shared.uColorC!,
      uEnergy: shared.uEnergy!,
      uKick: shared.uKick!,
      uLow: shared.uLow!,
      uOctaves: shared.uOctaves!,
      uLayers: { value: 3 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColorA;
      uniform vec3 uColorB;
      uniform vec3 uColorC;
      uniform float uEnergy;
      uniform float uKick;
      uniform float uLow;
      uniform int uOctaves;
      uniform int uLayers;
      varying vec3 vWorldPos;

      ${TERRAIN_NOISE_GLSL}
      ${TERRAIN_HAZE_GLSL}

      float skyline(vec2 ring, float layer) {
        // Sampling on a circle keeps the panorama seamless through 360 degrees
        vec2 x = ring * (4.2 + layer * 1.1) + vec2(17.3, 5.9) * (layer + 1.0);
        float sum = 0.0;
        float amp = 0.6;
        float weight = 1.0;
        for (int i = 0; i < 4; i++) {
          if (i > uOctaves) break;
          float r = max(0.0, 1.0 - 1.7 * abs(gradientNoise(x).x));
          r *= r * weight;
          sum += r * amp;
          weight = 0.25 + 0.75 * r;
          x = mat2(2.0, 1.0, -1.0, 2.0) * x + vec2(0.37, 0.71);
          amp *= 0.42;
        }
        return sum;
      }

      void main() {
        vec3 dir = normalize(vWorldPos - cameraPosition);
        vec2 ring = normalize(vWorldPos.xz);
        vec3 haze = horizonHaze(dir);
        vec3 neon = mix(uColorA, uColorB, smoothstep(-0.5, 0.5, dir.x));
        vec3 rock = vec3(0.010, 0.010, 0.020) + uColorC * 0.012;

        // Premultiplied back-to-front composite
        vec4 acc = vec4(0.0);
        for (int i = 2; i >= 0; i--) {
          float layer = float(i);
          float top = 1.0 + layer * 3.2 + skyline(ring, layer) * (11.0 + layer * 2.5);
          float depth = top - vWorldPos.y;
          float px = max(fwidth(depth), 1e-4);
          if (i >= uLayers) continue;

          float cover = clamp(depth / px + 0.5, 0.0, 1.0);
          float mist = smoothstep(0.0, 11.0, depth);
          float rim = exp(-max(depth, 0.0) * 2.6);
          vec3 col = mix(rock, haze, clamp(0.34 + layer * 0.17 + mist * 0.5, 0.0, 1.0));
          col += neon * rim * (0.10 + uLow * 0.10 + uKick * 0.06) * (1.0 - layer * 0.25);
          float alpha = cover * smoothstep(-5.0, 2.0, vWorldPos.y);
          acc = vec4(col * alpha, alpha) + acc * (1.0 - alpha);
        }

        gl_FragColor = vec4(acc.rgb / max(acc.a, 1e-4), acc.a);
      }
    `,
  });
  enableOpaquePassBlending(material);
  return material;
}

/** Owns the terrain mesh, its per-tier geometry and the distant ridge panorama. */
export class TerrainRig {
  public readonly group = new THREE.Group();
  private readonly geometries = new Map<QualityTier, THREE.BufferGeometry>();
  private readonly terrain: THREE.Mesh;
  private readonly ridgeGeometry: THREE.CylinderGeometry;
  private readonly ridgeMaterial: THREE.ShaderMaterial;

  constructor(private readonly material: THREE.ShaderMaterial) {
    this.terrain = new THREE.Mesh(this.geometryFor("high"), material);
    this.terrain.position.set(0, -3.65, -28);
    this.terrain.frustumCulled = false;

    this.ridgeGeometry = new THREE.CylinderGeometry(130, 130, 36, 96, 1, true);
    this.ridgeMaterial = createDistantRidgeMaterial(material.uniforms);
    const ridges = new THREE.Mesh(this.ridgeGeometry, this.ridgeMaterial);
    ridges.position.y = 12;
    ridges.frustumCulled = false;

    // Both blend over the sky, so the sky dome must keep a renderOrder below 1.
    ridges.renderOrder = 1;
    this.terrain.renderOrder = 2;
    this.group.add(ridges, this.terrain);
  }

  public applyTier(tier: QualityTier, fbmOctaves: number): void {
    const preset = TERRAIN_TIER_PRESETS[tier];
    this.terrain.geometry = this.geometryFor(tier);
    this.material.uniforms.uOctaves!.value = fbmOctaves;
    this.material.uniforms.uDetailOctaves!.value = preset.detailOctaves;
    this.material.uniforms.uRowStep!.value = terrainRowStep(preset);
    this.ridgeMaterial.uniforms.uLayers!.value = preset.ridgeLayers;
  }

  public update(timeSeconds: number): void {
    this.material.uniforms.uScroll!.value = terrainScroll(timeSeconds);
  }

  public dispose(): void {
    for (const geometry of this.geometries.values()) geometry.dispose();
    this.geometries.clear();
    this.ridgeGeometry.dispose();
    this.ridgeMaterial.dispose();
  }

  private geometryFor(tier: QualityTier): THREE.BufferGeometry {
    let geometry = this.geometries.get(tier);
    if (!geometry) {
      geometry = createTerrainGeometry(TERRAIN_TIER_PRESETS[tier]);
      this.geometries.set(tier, geometry);
    }
    return geometry;
  }
}
