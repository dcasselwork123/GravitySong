import * as THREE from "three";
import type { QualityTierConfig } from "./quality";

/** World-space height of the stage floor; height fog is densest here. */
export const ATMOSPHERE_FLOOR_Y = -3.6;

/** Cone dimensions shared by the beam geometry and its analytic shader profile. */
export const BEAM_LENGTH = 28;
export const BEAM_RADIUS = 1.7;

/**
 * Uniforms shared BY REFERENCE between every atmosphere-aware material, so a single
 * updateAtmosphere() call per frame keeps sky, terrain, waves, fog and beams in sync.
 */
export interface AtmosphereUniforms {
  [name: string]: THREE.IUniform;
  uAtmoTime: THREE.IUniform<number>;
  uAtmoColA: THREE.IUniform<THREE.Color>;
  uAtmoColB: THREE.IUniform<THREE.Color>;
  uAtmoColC: THREE.IUniform<THREE.Color>;
  uAtmoSunDir: THREE.IUniform<THREE.Vector3>;
  /** (mid, high, energy, kick) */
  uAtmoAudio: THREE.IUniform<THREE.Vector4>;
  uAtmoPulse: THREE.IUniform<number>;
  uAtmoFogDensity: THREE.IUniform<number>;
  uAtmoFogDrift: THREE.IUniform<number>;
  uAtmoNebulaOctaves: THREE.IUniform<number>;
  uAtmoStarLayers: THREE.IUniform<number>;
  uAtmoBeamOctaves: THREE.IUniform<number>;
}

export interface AtmosphereFrame {
  time: number;
  colorA: THREE.Color;
  colorB: THREE.Color;
  colorC: THREE.Color;
  mid: number;
  high: number;
  energy: number;
  kick: number;
  pulse: number;
  fogDensity: number;
}

export type AtmosphereTierConfig = Pick<
  QualityTierConfig,
  "nebulaOctaves" | "starLayers" | "beamNoiseOctaves" | "useFogDrift"
>;

export function createAtmosphereUniforms(
  colorA: THREE.Color,
  colorB: THREE.Color,
  colorC: THREE.Color
): AtmosphereUniforms {
  return {
    uAtmoTime: { value: 0 },
    uAtmoColA: { value: colorA.clone() },
    uAtmoColB: { value: colorB.clone() },
    uAtmoColC: { value: colorC.clone() },
    uAtmoSunDir: { value: new THREE.Vector3(0, 0.11, -1).normalize() },
    uAtmoAudio: { value: new THREE.Vector4() },
    uAtmoPulse: { value: 0 },
    uAtmoFogDensity: { value: 0.014 },
    uAtmoFogDrift: { value: 1 },
    uAtmoNebulaOctaves: { value: 4 },
    uAtmoStarLayers: { value: 2 },
    uAtmoBeamOctaves: { value: 2 },
  };
}

export function applyAtmosphereTier(
  u: AtmosphereUniforms,
  cfg: AtmosphereTierConfig
): void {
  u.uAtmoNebulaOctaves.value = cfg.nebulaOctaves;
  u.uAtmoStarLayers.value = cfg.starLayers;
  u.uAtmoBeamOctaves.value = cfg.beamNoiseOctaves;
  u.uAtmoFogDrift.value = cfg.useFogDrift ? 1 : 0;
}

export function updateAtmosphere(u: AtmosphereUniforms, f: AtmosphereFrame): void {
  u.uAtmoTime.value = f.time;
  u.uAtmoColA.value.copy(f.colorA);
  u.uAtmoColB.value.copy(f.colorB);
  u.uAtmoColC.value.copy(f.colorC);
  u.uAtmoSunDir.value.set(Math.sin(f.time * 0.14) * 0.16, 0.11, -1).normalize();
  u.uAtmoAudio.value.set(f.mid, f.high, f.energy, f.kick);
  u.uAtmoPulse.value = f.pulse;
  u.uAtmoFogDensity.value = f.fogDensity;
}

/**
 * CPU mirror of atmoMistColor() straight down the corridor, for THREE.Fog so built-in
 * PBR materials melt into the same horizon. Keep in sync with the GLSL below.
 */
export function horizonFogColor(
  u: AtmosphereUniforms,
  target: THREE.Color
): THREE.Color {
  const a = u.uAtmoColA.value;
  const b = u.uAtmoColB.value;
  const c = u.uAtmoColC.value;
  const audio = u.uAtmoAudio.value;
  const level = 0.85 + audio.z * 0.3 + audio.w * 0.12;
  return target.setRGB(
    0.01 + ((a.r + b.r) * 0.0375 + c.r * 0.04) * level,
    0.011 + ((a.g + b.g) * 0.0375 + c.g * 0.04) * level,
    0.026 + ((a.b + b.b) * 0.0375 + c.b * 0.04) * level
  );
}

/**
 * Shared atmosphere GLSL. Fragment shaders that include it can call:
 *   atmoRadiance(dir)            smooth sky colour (no stars/nebula) along a view direction
 *   atmoFogAmount(worldPos)      0..1 distance + height fog between the camera and a point
 *   atmoEdgeFade(xz, c, half)    1 inside a ground plane, 0 before its border
 * Fogging with mix(col, atmoRadiance(viewDir), atmoFogAmount(pos)) matches the sky exactly.
 */
export const ATMOSPHERE_GLSL = /* glsl */ `
uniform float uAtmoTime;
uniform vec3 uAtmoColA;
uniform vec3 uAtmoColB;
uniform vec3 uAtmoColC;
uniform vec3 uAtmoSunDir;
uniform vec4 uAtmoAudio;
uniform float uAtmoPulse;
uniform float uAtmoFogDensity;
uniform float uAtmoFogDrift;

const float ATMO_FLOOR_Y = ${ATMOSPHERE_FLOOR_Y.toFixed(2)};

float atmoHash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

vec3 atmoHash33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}

float atmoNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(atmoHash13(i), atmoHash13(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(atmoHash13(i + vec3(0.0, 1.0, 0.0)), atmoHash13(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(atmoHash13(i + vec3(0.0, 0.0, 1.0)), atmoHash13(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(atmoHash13(i + vec3(0.0, 1.0, 1.0)), atmoHash13(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}

// Normalised so dropping octaves on lower tiers never shifts overall brightness
float atmoFbm(vec3 p, int octaves) {
  float sum = 0.0;
  float amp = 0.5;
  float total = 0.0001;
  for (int i = 0; i < 5; i++) {
    if (i >= octaves) break;
    sum += atmoNoise(p) * amp;
    total += amp;
    p = p.yzx * 2.03 + 17.3;
    amp *= 0.5;
  }
  return sum / total;
}

vec3 atmoSideColor(float x) {
  return mix(uAtmoColA, uAtmoColB, smoothstep(-0.7, 0.7, x));
}

vec3 atmoMistColor(float x) {
  float level = 0.85 + uAtmoAudio.z * 0.3 + uAtmoAudio.w * 0.12;
  return vec3(0.010, 0.011, 0.026) +
    (atmoSideColor(x) * 0.075 + uAtmoColC * 0.04) * level;
}

vec3 atmoRadiance(vec3 dir) {
  float y = max(dir.y, 0.0);
  float mu = dot(dir, uAtmoSunDir);
  float airmass = 1.0 / (y + 0.065);
  float audio = 0.8 + uAtmoAudio.z * 0.3 + uAtmoAudio.w * 0.14 + uAtmoPulse * 0.12;
  vec3 side = atmoSideColor(dir.x);

  // Rayleigh: wavelength-dependent optical depth gives the indigo zenith -> pale horizon ramp
  const vec3 betaR = vec3(0.020, 0.047, 0.115);
  vec3 inscatter = 1.0 - exp(-betaR * airmass);
  float phaseR = 0.75 * (1.0 + mu * mu);
  vec3 night = mix(vec3(0.09, 0.11, 0.20), uAtmoColC * 0.20, 0.45);
  vec3 col = vec3(0.006, 0.007, 0.018) + inscatter * night * phaseR;

  // Low sun: its light crosses a long air path, so only warm wavelengths survive
  vec3 warm = exp(-betaR * 13.0);
  float toSun = pow(0.5 + 0.5 * mu, 6.0);
  vec3 twilight = mix(side, side * 0.45 + warm * 0.55, toSun * 0.65);
  col += twilight * (exp(-y * 6.5) * (0.045 + 0.13 * toSun) + exp(-y * 2.2) * 0.022) * audio;

  // Mie: Henyey-Greenstein forward lobe, thickest in the low haze
  const float g = 0.78;
  float hg = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * mu, 1.5);
  float haze = 1.0 - exp(-0.22 * airmass);
  vec3 mieCol = mix(mix(uAtmoColA, uAtmoColB, 0.5), warm, 0.45);
  col += mieCol * hg * haze * 0.009 * (audio + uAtmoAudio.x * 0.25);

  // Dense ground mist swallows the horizon line and everything beneath it
  float mist = exp(-max(dir.y + 0.015, 0.0) * 15.0);
  vec3 mistCol = atmoMistColor(dir.x) + mieCol * hg * 0.004 * audio;
  col = mix(col, mistCol, mist * 0.72);

  return min(col, vec3(0.6));
}

// Exp2 distance fog plus the closed-form integral of an exponential height layer
float atmoFogAmount(vec3 wp) {
  const float falloff = 0.34;
  vec3 ray = wp - cameraPosition;
  float dist = length(ray);
  float distTerm = dist * uAtmoFogDensity;
  distTerm *= distTerm;

  float kd = clamp(falloff * ray.y, -30.0, 30.0);
  float integral = abs(kd) > 0.001 ? (1.0 - exp(-kd)) / kd : 1.0 - 0.5 * kd;
  float camDensity = exp(-falloff * max(cameraPosition.y - ATMO_FLOOR_Y, 0.0));
  float layer = uAtmoFogDensity * 1.7 * camDensity * integral * dist;
  if (uAtmoFogDrift > 0.5) {
    float n = atmoNoise(vec3(wp.x * 0.09 + uAtmoTime * 0.11, wp.z * 0.09, uAtmoTime * 0.07));
    layer *= 0.55 + 0.9 * n;
  }
  return 1.0 - exp(-distTerm - layer);
}

float atmoEdgeFade(vec2 xz, vec2 center, vec2 halfSize) {
  vec2 e = abs(xz - center) / halfSize;
  return 1.0 - smoothstep(0.72, 0.985, max(e.x, e.y));
}

// Interleaved-gradient dither worth ~1 LSB at the final 8-bit output
vec3 atmoDither(vec3 col) {
  float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  #ifdef TONE_MAPPING
    return col + n / 255.0;
  #else
    // Linear HDR target: pre-scale by the inverse slope of the later ACES + sRGB curve
    return max(col + n * (0.001 + col * 0.012), 0.0);
  #endif
}
`;

/** Tone-maps only when drawing straight to the canvas (Low tier / hidden broadcast). */
const OUTPUT_GLSL = /* glsl */ `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

/**
 * Scattering sky dome: Rayleigh + Mie base, anti-aliased stars, nebula veil and aurora.
 * Locked to the camera at the far plane; draw it last among opaques for early-z rejection.
 */
export function createAtmosphericSkyMaterial(
  atmosphere: AtmosphereUniforms
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: atmosphere,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
        gl_Position.z = gl_Position.w;
      }
    `,
    fragmentShader: /* glsl */ `
      ${ATMOSPHERE_GLSL}
      uniform int uAtmoNebulaOctaves;
      uniform int uAtmoStarLayers;
      varying vec3 vDir;

      // One jittered star per cube-face cell. Radius never drops below the pixel footprint and
      // brightness is scaled by area instead, so sub-pixel stars dim rather than alias.
      vec3 starLayer(vec3 dir, float px, float cells, float density, float size, float seed) {
        vec3 a = abs(dir);
        vec3 q;
        float face;
        if (a.z >= a.x && a.z >= a.y) { q = vec3(dir.xy / a.z, 0.0); face = dir.z > 0.0 ? 1.0 : 2.0; }
        else if (a.x >= a.y) { q = vec3(dir.zy / a.x, 1.0); face = dir.x > 0.0 ? 3.0 : 4.0; }
        else { q = vec3(dir.xz / a.y, 2.0); face = dir.y > 0.0 ? 5.0 : 6.0; }

        vec2 id = floor(q.xy * cells);
        vec3 h = atmoHash33(vec3(id + 211.0, face * 19.0 + seed));
        vec3 h2 = atmoHash33(vec3(id + 97.0, face * 31.0 + seed + 7.0));
        if (h2.x > density) return vec3(0.0);

        vec2 s = (id + 0.2 + 0.6 * h.xy) / cells;
        float sgn = mod(face, 2.0) > 0.5 ? 1.0 : -1.0;
        vec3 starDir = q.z < 0.5 ? vec3(s, sgn) : q.z < 1.5 ? vec3(sgn, s.y, s.x) : vec3(s.x, sgn, s.y);
        float d = distance(normalize(starDir), dir);

        float mag = 0.12 + 0.88 * h.z * h.z * h.z;
        float radius = size * (0.7 + 0.6 * mag);
        float r = max(radius, px * 0.75);
        float coverage = (radius * radius) / (r * r);
        float glow = exp(-(d * d) / (r * r));
        float twinkle = 0.78 + 0.22 * sin(uAtmoTime * (1.1 + 2.6 * h2.y) + h2.z * 6.2831);
        vec3 tint = mix(vec3(0.62, 0.76, 1.0), vec3(1.0, 0.86, 0.70), h2.y * h2.y);
        return tint * glow * coverage * mag * twinkle;
      }

      void main() {
        vec3 dir = normalize(vDir);
        // Derivatives must be taken outside the non-uniform branch below
        float px = 0.7071 * length(fwidth(dir));
        vec3 col = atmoRadiance(dir);

        float mid = uAtmoAudio.x;
        float high = uAtmoAudio.y;
        float upper = smoothstep(0.05, 0.34, dir.y);

        if (upper > 0.0) {
          float veil = 0.0;
          if (uAtmoNebulaOctaves > 0) {
            vec3 p = dir * vec3(2.6, 4.2, 2.6) + vec3(uAtmoTime * 0.012, 0.0, uAtmoTime * 0.007);
            float warp = atmoNoise(p * 0.8 + 4.7);
            p += (warp - 0.5) * vec3(1.7, 1.1, -1.5);
            float f = atmoFbm(p, uAtmoNebulaOctaves);
            veil = smoothstep(0.40, 0.78, f);
            float filament = 1.0 - abs(f * 2.0 - 1.0);
            filament = pow(filament, 9.0);
            vec3 nebCol = mix(uAtmoColC, atmoSideColor(dir.x * 1.4), smoothstep(0.3, 0.7, warp));
            col += nebCol * (veil * 0.16 + filament * 0.045) * upper *
              (0.75 + mid * 0.45 + high * 0.20);
          }

          // Aurora curtain: sampled on the normalised azimuth circle, so there is no wrap seam
          if (uAtmoNebulaOctaves > 2) {
            vec2 az = dir.xz / max(length(dir.xz), 0.001);
            float sway = atmoNoise(vec3(az * 2.1, uAtmoTime * 0.05));
            float base = 0.15 + 0.17 * sway;
            float rays = atmoNoise(vec3(az * 26.0 + sway * 3.0, uAtmoTime * 0.22));
            float above = dir.y - base;
            float curtain = smoothstep(-0.025, 0.03, above) * exp(-max(above, 0.0) * (11.0 - 5.0 * rays));
            float patches = smoothstep(0.38, 0.72, atmoNoise(vec3(az * 1.7 + 9.0, uAtmoTime * 0.035)));
            vec3 auroraCol = mix(uAtmoColB, uAtmoColC, clamp(above * 5.0, 0.0, 1.0));
            col += auroraCol * curtain * patches * (0.35 + 0.65 * rays) *
              (0.10 + high * 0.09 + mid * 0.04);
          }

          float starVis = smoothstep(0.06, 0.28, dir.y) * (1.0 - veil * 0.45) * (0.9 + high * 0.25);
          vec3 stars = starLayer(dir, px, 26.0, 0.42, 0.00115, 3.0) * 1.5;
          if (uAtmoStarLayers > 1) stars += starLayer(dir, px, 68.0, 0.55, 0.00070, 41.0) * 0.75;
          col += stars * starVis;
        }

        gl_FragColor = vec4(col, 1.0);
        ${OUTPUT_GLSL}
        gl_FragColor.rgb = atmoDither(gl_FragColor.rgb);
      }
    `,
  });
}

/** Open cone whose apex (the emitter) sits at the origin, pointing down -Y. */
export function createBeamGeometry(): THREE.ConeGeometry {
  const geo = new THREE.ConeGeometry(BEAM_RADIUS, BEAM_LENGTH, 24, 1, true);
  geo.translate(0, -BEAM_LENGTH / 2, 0);
  return geo;
}

/**
 * Volumetric light shaft. Brightness comes from how deeply the view ray passes through the
 * cone (analytic, not from mesh normals), so it reaches zero before the silhouette.
 * Only back faces are drawn: half the overdraw, and still visible from inside the beam.
 */
export function createVolumetricBeamMaterial(
  atmosphere: AtmosphereUniforms,
  color: THREE.Color
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.BackSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      ...atmosphere,
      uColor: { value: color.clone() },
      uIntensity: { value: 0.16 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vLocalPos;
      varying vec3 vWorldPos;
      varying vec3 vLocalCam;
      void main() {
        vLocalPos = position;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        // Pivots only rotate and translate, so the transpose is the inverse rotation
        vLocalCam = transpose(mat3(modelMatrix)) * (cameraPosition - modelMatrix[3].xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      ${ATMOSPHERE_GLSL}
      uniform int uAtmoBeamOctaves;
      uniform vec3 uColor;
      uniform float uIntensity;
      varying vec3 vLocalPos;
      varying vec3 vWorldPos;
      varying vec3 vLocalCam;

      const float BEAM_LEN = ${BEAM_LENGTH.toFixed(1)};
      const float BEAM_RAD = ${BEAM_RADIUS.toFixed(2)};

      void main() {
        // Closest approach between the view ray and the beam axis (local Y)
        vec3 ray = vLocalPos - vLocalCam;
        float flatLen2 = max(dot(ray.xz, ray.xz), 0.0001);
        float t = clamp(-dot(vLocalCam.xz, ray.xz) / flatLen2, 0.0, 1.0);
        vec3 nearest = vLocalCam + ray * t;
        float s = clamp(-nearest.y / BEAM_LEN, 0.0, 1.0);

        float rel = length(nearest.xz) / max(BEAM_RAD * s, 0.02);
        float body = max(1.0 - rel * rel, 0.0);
        float profile = body * body * 0.75 + pow(body, 7.0) * 0.25;

        // Light spreads over a growing disc; both ends ease out to nothing
        float along = exp(-s * 1.5) * smoothstep(0.0, 0.09, s) * (1.0 - smoothstep(0.5, 0.96, s));

        vec3 wp = mix(cameraPosition, vWorldPos, t);
        float floorFade = smoothstep(ATMO_FLOOR_Y, ATMO_FLOOR_Y + 5.0, min(wp.y, vWorldPos.y));
        float camDist = distance(wp, cameraPosition);
        float distFade = smoothstep(0.8, 5.0, camDist) * exp(-camDist * 0.011);

        float dust = 1.0;
        if (uAtmoBeamOctaves > 0) {
          vec3 drift = vec3(uAtmoTime * 0.16, -uAtmoTime * 0.22, uAtmoTime * 0.09);
          dust = 0.45 + 1.1 * atmoFbm(wp * 0.62 + drift, uAtmoBeamOctaves);
          if (uAtmoBeamOctaves > 1) {
            float motes = atmoNoise(wp * 6.5 + drift * 2.4);
            dust += smoothstep(0.80, 0.97, motes) * 1.1 * exp(-camDist * 0.035);
          }
        }

        float density = profile * along * floorFade * distFade * dust * uIntensity * 3.2;
        vec3 col = mix(uColor, vec3(1.0), 0.10 * pow(body, 7.0));
        gl_FragColor = vec4(col, clamp(density, 0.0, 0.5));
        ${OUTPUT_GLSL}
      }
    `,
  });
}

/**
 * Distant mist curtain with crepuscular rays fanning out from the sky's sun glow.
 * Works in world space, so density follows real height above the stage floor.
 */
export function createVolumetricFogPlaneMaterial(
  atmosphere: AtmosphereUniforms
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: atmosphere,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      ${ATMOSPHERE_GLSL}
      varying vec2 vUv;
      varying vec3 vWorldPos;

      void main() {
        vec3 side = atmoSideColor(vWorldPos.x * 0.022);
        float h = vWorldPos.y - ATMO_FLOOR_Y;

        // Project the sun glow onto this plane so the rays and the sky always agree
        float toPlane = (vWorldPos.z - cameraPosition.z) / min(uAtmoSunDir.z, -0.1);
        vec2 sun = cameraPosition.xy + uAtmoSunDir.xy * toPlane;
        vec2 d = (vWorldPos.xy - sun) / 20.0;
        float r = length(d);
        vec2 ang = d / max(r, 0.001);
        float rays = atmoNoise(vec3(ang * 3.6, uAtmoTime * 0.10)) * 0.6 +
          atmoNoise(vec3(ang * 9.0 + 5.0, uAtmoTime * 0.16)) * 0.4;
        rays = smoothstep(0.42, 0.86, rays) * smoothstep(0.05, 0.55, r) * exp(-r * 1.15);

        float n = atmoFbm(vec3(vWorldPos.x * 0.075 + uAtmoTime * 0.10, vWorldPos.y * 0.15 - uAtmoTime * 0.03, uAtmoTime * 0.05), 3);
        float mist = exp(-max(h, 0.0) * 0.17) * smoothstep(-0.5, 5.0, h) * smoothstep(0.22, 0.80, n);

        float audio = 0.85 + uAtmoAudio.z * 0.3 + uAtmoAudio.x * 0.15 + uAtmoAudio.w * 0.2 + uAtmoPulse * 0.15;
        vec3 col = side * rays * 0.16 + mix(uAtmoColC, side, 0.55) * mist * 0.15;

        vec2 e = abs(vUv * 2.0 - 1.0);
        float vig = (1.0 - smoothstep(0.35, 1.0, e.x)) * (1.0 - smoothstep(0.45, 1.0, e.y));
        gl_FragColor = vec4(min(col * audio * vig, vec3(0.3)), 1.0);
        ${OUTPUT_GLSL}
      }
    `,
  });
}
