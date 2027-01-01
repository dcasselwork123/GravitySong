import * as THREE from "three";
import {
  ANALYTIC_GRID_GLSL,
  MAX_ARCH_LIGHTS,
  WAVE_GRID_CELLS_PER_UNIT,
} from "./reflectiveFloor";

/**
 * Shared GLSL hash + 2D value noise + domain-warped hydraulic erosion fBM snippet.
 */
const EROSION_NOISE_GLSL = /* glsl */ `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// Multi-octave domain-warped ridged erosion noise.
// Returns vec2(height, ridgeCrest) where ridgeCrest highlights hydraulic gullies/ridges.
vec2 erosionFbm(vec2 p, int octaves) {
  // Domain warp for organic geological flow
  vec2 warp = vec2(
    vnoise(p * 0.45 + vec2(1.7, 9.2)),
    vnoise(p * 0.45 + vec2(8.3, 2.8))
  );
  vec2 q = p + (warp - 0.5) * 1.45;

  float sum = 0.0;
  float ridgeSum = 0.0;
  float amp = 0.55;
  float freq = 1.0;
  float weight = 1.0;

  // Rotation matrix between octaves to eliminate grid artifacts
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);

  for (int i = 0; i < 5; i++) {
    if (i >= octaves) break;
    float n = vnoise(q * freq);
    // Ridged multifractal / hydraulic gully shaping
    float ridge = 1.0 - abs(n * 2.0 - 1.0);
    ridge = ridge * ridge * weight;
    weight = clamp(ridge * 1.85, 0.15, 1.0);

    sum += ridge * amp;
    ridgeSum += ridge * amp * float(i + 1) * 0.35;

    q = rot * q;
    freq *= 2.07;
    amp *= 0.48;
  }

  return vec2(sum, ridgeSum);
}
`;

/**
 * 1. Atmospheric Scattering Sky Dome (Rayleigh + Mie + Horizon Glow + Starfield)
 */
export function createAtmosphericSkyMaterial(
  colorA: THREE.Color,
  colorB: THREE.Color,
  colorC: THREE.Color
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uColorA: { value: colorA.clone() },
      uColorB: { value: colorB.clone() },
      uColorC: { value: colorC.clone() },
      uEnergy: { value: 0 },
      uMid: { value: 0 },
      uHigh: { value: 0 },
      uKick: { value: 0 },
      uPulse: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uColorA;
      uniform vec3 uColorB;
      uniform vec3 uColorC;
      uniform float uEnergy;
      uniform float uMid;
      uniform float uHigh;
      uniform float uKick;
      uniform float uPulse;
      varying vec3 vWorldDir;

      float starHash(vec2 p) {
        p = fract(p * vec2(234.34, 435.345));
        p += dot(p, p + 34.23);
        return fract(p.x * p.y);
      }

      void main() {
        vec3 dir = normalize(vWorldDir);
        float horizon = pow(1.0 - clamp(abs(dir.y), 0.0, 1.0), 3.4);
        float upperHorizon = pow(1.0 - clamp(max(dir.y, 0.0), 0.0, 1.0), 2.1);

        // Rayleigh scattering: pitch-dark cosmic indigo zenith to rich, moody horizon
        vec3 zenithCol = vec3(0.01, 0.01, 0.03);
        vec3 midSkyCol = mix(uColorC * 0.10, uColorB * 0.09, smoothstep(-0.5, 0.6, dir.x));
        vec3 rayleigh = mix(zenithCol, midSkyCol, upperHorizon);

        // Dual-side Beat Saber horizon split (left crimson, right electric cyan) kept deeply saturated
        float sideMix = smoothstep(-0.65, 0.65, dir.x);
        vec3 horizonTint = mix(uColorA, uColorB, sideMix);
        rayleigh += horizonTint * horizon * 0.32 * (0.58 + uEnergy * 0.42 + uKick * 0.26);

        // Mie forward scattering halo behind the corridor vanishing point (-Z) — restrained, zero whiteout
        vec3 sunDir = normalize(vec3(sin(uTime * 0.14) * 0.16, 0.11 + uMid * 0.04, -1.0));
        float cosTheta = max(dot(dir, sunDir), 0.0);
        float g = 0.78;
        float miePhase = (1.0 - g * g) / pow(max(1.0 + g * g - 2.0 * g * cosTheta, 0.02), 1.5);
        float coreDisc = smoothstep(0.992, 0.9985, cosTheta);
        vec3 mieCol = mix(uColorA, uColorB, 0.5 + 0.5 * sin(uTime * 0.35));
        vec3 mie = mieCol * (miePhase * 0.016 * (0.8 + uMid * 0.55 + uHigh * 0.35 + uPulse * 0.40));
        mie += mix(uColorA, uColorB, 0.5) * coreDisc * 0.22 * (0.75 + uKick * 0.65);

        // Subtle colorful atmospheric aurora ribbon
        float band = sin(dir.x * 5.0 + uTime * 0.45) * cos(dir.z * 3.0 - uTime * 0.25);
        float aurora = smoothstep(0.14, 0.48, dir.y) * smoothstep(0.75, 0.35, dir.y) * max(0.0, band);
        vec3 auroraCol = mix(uColorB, uColorC, 0.5) * aurora * (0.12 + uHigh * 0.16);

        // Crisp twinkling stars near zenith
        vec2 starUv = floor(dir.xz / max(0.25, dir.y + 0.35) * 95.0);
        float s = starHash(starUv);
        float starMask = smoothstep(0.992, 1.0, s) * smoothstep(0.12, 0.55, dir.y);
        float twinkle = 0.6 + 0.4 * sin(uTime * 3.2 + s * 62.0);
        vec3 stars = vec3(0.82, 0.90, 1.0) * starMask * twinkle * (0.65 + uHigh * 0.45);

        // Darken below horizon smoothly and clamp sky brightness so center never washes out
        float belowMask = smoothstep(-0.18, 0.03, dir.y);
        vec3 col = (rayleigh + mie + auroraCol + stars) * mix(0.18, 1.0, belowMask);
        col = min(col, vec3(0.55));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/**
 * 2. Erosion-Noise Canyon / Mountain Terrain Shader (fBM + domain warp + ridged gullies + neon contours)
 */
export function createErosionTerrainMaterial(
  colorA: THREE.Color,
  colorB: THREE.Color,
  colorC: THREE.Color
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: false,
    uniforms: {
      uTime: { value: 0 },
      uOctaves: { value: 5 },
      uColorA: { value: colorA.clone() },
      uColorB: { value: colorB.clone() },
      uColorC: { value: colorC.clone() },
      uLow: { value: 0 },
      uMid: { value: 0 },
      uHigh: { value: 0 },
      uEnergy: { value: 0 },
      uKick: { value: 0 },
      uPulse: { value: 0 },
      uFogColor: { value: new THREE.Color("#04030c") },
      uFogDensity: { value: 0.014 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform int uOctaves;
      uniform float uLow;
      uniform float uEnergy;
      uniform float uKick;
      uniform float uPulse;

      varying vec3 vWorldPos;
      varying vec3 vNormalDir;
      varying float vElev;
      varying float vRidge;
      varying float vSlope;
      varying float vCanyonMask;

      ${EROSION_NOISE_GLSL}

      float terrainHeight(vec2 xz, out float ridgeOut, out float canyonOut) {
        // Keep central Beat Saber runway corridor carved open while framing camera cleanly
        float distFromCenter = abs(xz.x);
        canyonOut = smoothstep(4.6, 13.5, distFromCenter);

        // Scroll slowly toward viewer for exhilarating forward motion
        vec2 p = vec2(xz.x * 0.075, (xz.y - uTime * 3.8) * 0.075);
        vec2 er = erosionFbm(p, uOctaves);
        ridgeOut = er.y;

        float audioAmp = 1.0 + uLow * 0.62 + uKick * 0.38 + uPulse * 0.25;
        float h = (er.x * 13.2 * canyonOut * audioAmp) - (1.0 - canyonOut) * 1.4;
        // Rise slightly into distant mountain peaks
        float farBoost = smoothstep(-6.0, -68.0, xz.y) * 5.8 * canyonOut;
        return h + farBoost;
      }

      void main() {
        vec3 pos = position;
        float ridge = 0.0;
        float canyon = 0.0;
        float h = terrainHeight(pos.xz, ridge, canyon);

        // Finite difference for slope & PBR-like directional normal
        float rDx = 0.0, cDx = 0.0, rDz = 0.0, cDz = 0.0;
        float hx = terrainHeight(pos.xz + vec2(0.85, 0.0), rDx, cDx);
        float hz = terrainHeight(pos.xz + vec2(0.0, 0.85), rDz, cDz);
        float slope = clamp(length(vec2(hx - h, hz - h)) * 0.55, 0.0, 1.0);
        vec3 n = normalize(vec3(h - hx, 0.85, h - hz));

        pos.y += h;
        vec4 worldPosition = modelMatrix * vec4(pos, 1.0);
        vWorldPos = worldPosition.xyz;
        vNormalDir = normalize(mat3(modelMatrix) * n);
        vElev = h;
        vRidge = ridge;
        vSlope = slope;
        vCanyonMask = canyon;

        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uColorA;
      uniform vec3 uColorB;
      uniform vec3 uColorC;
      uniform float uLow;
      uniform float uHigh;
      uniform float uEnergy;
      uniform float uKick;
      uniform float uPulse;
      uniform vec3 uFogColor;
      uniform float uFogDensity;

      varying vec3 vWorldPos;
      varying vec3 vNormalDir;
      varying float vElev;
      varying float vRidge;
      varying float vSlope;
      varying float vCanyonMask;

      void main() {
        // Beat Saber left/right color split: hot crimson-red on left, electric cyan on right
        float sideMix = smoothstep(-14.0, 14.0, vWorldPos.x);
        vec3 sideNeon = mix(uColorA, uColorB, sideMix);

        // Very dark obsidian/slate rock body with subtle PBR-like directional rim shading
        vec3 N = normalize(vNormalDir);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 rimLightDir = normalize(vec3(-sign(vWorldPos.x) * 0.6, 0.55, 0.55));
        float ndl = max(dot(N, rimLightDir), 0.0);
        float fresnelRim = pow(1.0 - max(dot(N, V), 0.0), 3.2);
        vec3 baseRock = vec3(0.025, 0.025, 0.05) * (0.75 + ndl * 0.65) +
          sideNeon * fresnelRim * 0.14 * vCanyonMask;

        // Razor-sharp glowing topographic contour lines along elevation
        float contourPhase = fract(vElev * 0.55);
        float contourLine = smoothstep(0.075, 0.0, contourPhase) + smoothstep(0.925, 1.0, contourPhase);
        contourLine *= vCanyonMask;

        // Hydraulic erosion ridge & gully neon veins
        float ridgeGlow = smoothstep(0.32, 0.90, vRidge) * vCanyonMask;
        float slopeHighlight = pow(vSlope, 1.8) * vCanyonMask;

        // Animated energy pulse sweeping outward from center
        float scan = 0.5 + 0.5 * sin(vWorldPos.z * 0.22 + uTime * 3.2 - vElev * 0.4);
        float neonBoost = 0.80 + uLow * 0.42 + uKick * 0.45 + uPulse * 0.28;

        vec3 emissive =
          sideNeon * (contourLine * 0.98 * neonBoost + ridgeGlow * 0.78 * (0.70 + scan * 0.45) * neonBoost) +
          uColorC * (slopeHighlight * 0.22 * (0.7 + uEnergy * 0.45)) +
          mix(uColorA, uColorB, 1.0 - sideMix) * (ridgeGlow * uHigh * 0.18);

        vec3 col = baseRock + min(emissive, vec3(1.25));

        // Exponential distance fog fading ridges into deep dark obsidian depth
        float dist = length(cameraPosition - vWorldPos);
        float fogFactor = 1.0 - exp(-pow(dist * uFogDensity, 2.0));
        vec3 fogTint = mix(uFogColor, sideNeon * 0.08 + uColorC * 0.05, 0.25);
        col = mix(col, fogTint, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/**
 * Gerstner wave field shared by both wave shader stages, so per-pixel normals match the displaced mesh.
 */
const WAVE_FIELD_GLSL = /* glsl */ `
uniform float uTime;
uniform float uLow;
uniform float uEnergy;
uniform float uKick;
uniform float uBeatPhase;
uniform float uPulse;

void gerstner(vec2 p, vec2 dir, float k, float speed, float a, float steep,
              inout vec3 disp, inout vec2 slope, inout float pinch) {
  float th = k * dot(dir, p) + speed * uTime;
  float s = sin(th);
  float c = cos(th);
  disp += vec3(steep * a * dir.x * c, a * s, steep * a * dir.y * c);
  slope += dir * (a * k * c);
  pinch += steep * a * k * s;
}

// Displacement at rest position p, with its analytic surface slope and beat ripple strength.
vec3 waveField(vec2 p, out vec2 slope, out float pinch, out float shock) {
  vec3 disp = vec3(0.0);
  slope = vec2(0.0);
  pinch = 0.0;
  gerstner(p, vec2(0.846, 0.534), 0.449, 2.1, 0.300, 0.75, disp, slope, pinch);
  gerstner(p, vec2(0.526, -0.850), 0.494, 1.7, 0.300, 0.75, disp, slope, pinch);
  gerstner(p, vec2(0.707, 0.707), 0.778, -2.8, 0.150, 0.60, disp, slope, pinch);
  gerstner(p, vec2(0.0, 1.0), 0.650, 3.4, 0.105, 0.60, disp, slope, pinch);
  gerstner(p, vec2(-0.898, 0.440), 1.050, 2.3, 0.055, 0.50, disp, slope, pinch);

  // Calm under the runway deck so crests never break through it, swelling outside the rails
  float e = clamp((abs(p.x) - 3.0) / 3.2, 0.0, 1.0);
  float rail = e * e * (3.0 - 2.0 * e);
  float dRail = 6.0 * e * (1.0 - e) / 3.2 * sign(p.x);

  float drive = 0.28 + uLow * 0.75 + uEnergy * 0.42;
  float amp = drive * mix(0.05, 1.25, rail);
  slope = slope * amp + vec2(disp.y * drive * 1.20 * dRail, 0.0);
  disp *= amp;
  pinch *= amp;

  // Beat ripple packet; its envelope reaches zero at the phase wrap so the ring never pops
  float phase = fract(uBeatPhase);
  float env = smoothstep(0.0, 0.10, phase) * (1.0 - smoothstep(0.70, 1.0, phase));
  vec2 rel = p - vec2(0.0, -8.0);
  float r = max(length(rel), 1e-3);
  float d = r - (phase * 28.0 + 2.0);
  float packet = exp(-0.13 * d * d);
  float strength = env * (0.45 + uKick * 1.35 + uPulse * 0.9);
  float shockMask = mix(0.04, 1.0, rail);
  float ripple = 0.50 * strength * packet * cos(1.3 * d);
  float dRipple = 0.50 * strength * packet * (-0.26 * d * cos(1.3 * d) - 1.3 * sin(1.3 * d));
  disp.y += ripple * shockMask;
  slope += (rel / r) * dRipple * shockMask + vec2(ripple * 0.96 * dRail, 0.0);
  shock = strength * packet;
  return disp;
}
`;

/**
 * 3. Liquid-Glass Neon Wave Surface
 * Gerstner swell + analytic normals + Schlick sky/arch reflections + GGX glints + alias-free neon grid
 */
export function createWaveShaderMaterial(
  colorA: THREE.Color,
  colorB: THREE.Color,
  colorC: THREE.Color
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: true,
    uniforms: {
      uTime: { value: 0 },
      uColorA: { value: colorA.clone() },
      uColorB: { value: colorB.clone() },
      uColorC: { value: colorC.clone() },
      uLow: { value: 0 },
      uMid: { value: 0 },
      uHigh: { value: 0 },
      uEnergy: { value: 0 },
      uKick: { value: 0 },
      uBeatPhase: { value: 0 },
      uPulse: { value: 0 },
      // Driven by updateWaveLighting() in reflectiveFloor.ts
      uGridScroll: { value: 0 },
      uKeyPos: { value: new THREE.Vector3(-9, 6.5, 4) },
      uRimPos: { value: new THREE.Vector3(9, 6.5, 4) },
      uArchLights: {
        value: Array.from({ length: MAX_ARCH_LIGHTS }, () => new THREE.Vector4()),
      },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec2 vRest;

      ${WAVE_FIELD_GLSL}

      void main() {
        vec2 slope;
        float pinch;
        float shock;
        vec3 disp = waveField(position.xz, slope, pinch, shock);
        vec4 wp = modelMatrix * vec4(position + disp, 1.0);
        vWorldPos = wp.xyz;
        vRest = position.xz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColorA;
      uniform vec3 uColorB;
      uniform vec3 uColorC;
      uniform float uMid;
      uniform float uHigh;
      uniform float uGridScroll;
      uniform vec3 uKeyPos;
      uniform vec3 uRimPos;
      uniform vec4 uArchLights[${MAX_ARCH_LIGHTS}]; // rgb = neon radiance, w = world z

      varying vec3 vWorldPos;
      varying vec2 vRest;

      ${WAVE_FIELD_GLSL}
      ${ANALYTIC_GRID_GLSL}

      // Fine ripple that only perturbs the normal. Slope the pixel cannot resolve becomes roughness.
      void microRipple(vec2 dir, float k, float speed, float s, float footprint,
                       inout vec2 slope, inout float variance) {
        float keep = 1.0 - smoothstep(0.8, 2.6, footprint * k);
        slope += dir * (s * keep * cos(k * dot(dir, vRest) + speed * uTime));
        variance += 0.5 * s * s * (1.0 - keep * keep);
      }

      // Palette-matched approximation of the sky dome along a reflected ray
      vec3 skyRadiance(vec3 dir) {
        float up = 1.0 - clamp(dir.y, 0.0, 1.0);
        vec3 tint = mix(uColorA, uColorB, smoothstep(-0.65, 0.65, dir.x));
        vec3 col = mix(vec3(0.01, 0.01, 0.03), uColorC * 0.10 + tint * 0.04, up * up);
        col += tint * (up * up * up) * 0.34 * (0.60 + uEnergy * 0.42 + uKick * 0.26);
        float halo = pow(max(dot(dir, vec3(0.0, 0.109, -0.994)), 0.0), 24.0);
        return col + mix(uColorA, uColorB, 0.5) * halo * (0.14 + uMid * 0.10);
      }

      float ggxGlint(vec3 N, vec3 V, vec3 lightPos, float a2) {
        vec3 toL = lightPos - vWorldPos;
        float d2 = dot(toL, toL);
        vec3 L = toL / sqrt(d2);
        vec3 H = normalize(L + V);
        float nh = max(dot(N, H), 0.0);
        float den = nh * nh * (a2 - 1.0) + 1.0;
        float f = 0.04 + 0.96 * pow(1.0 - max(dot(V, H), 0.0), 5.0);
        return min(a2 / (den * den) * f * 0.5, 4.0) * max(dot(N, L), 0.0) * 260.0 / (260.0 + d2);
      }

      // Reflected arch neon: intersects the ray with each arch plane and measures distance to its tubes
      vec3 archReflection(vec3 R, float spread) {
        vec3 sum = vec3(0.0);
        float rz = min(R.z, -1e-3);
        for (int i = 0; i < ${MAX_ARCH_LIGHTS}; i++) {
          float t = (uArchLights[i].w - vWorldPos.z) / rz;
          vec2 hit = vWorldPos.xy + R.xy * t;
          float ax = abs(hit.x);
          float h = hit.y - 0.8;
          vec2 dTop = vec2(hit.y - 4.74, max(ax - 5.4, 0.0));
          vec2 dSide = vec2(ax - 5.25 + h * 0.09, max(abs(h) - 4.1, 0.0));
          float w = 0.10 + max(t, 0.0) * spread;
          float w2 = w * w;
          float glow = (exp(-dot(dTop, dTop) / w2) + exp(-dot(dSide, dSide) / w2)) * (0.10 / w);
          sum += uArchLights[i].rgb * glow * step(0.0, t);
        }
        return sum * smoothstep(0.0, 0.15, -R.z);
      }

      void main() {
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec2 slope;
        float pinch;
        float shock;
        float waveH = waveField(vRest, slope, pinch, shock).y;

        float footprint = max(length(dFdx(vRest)), length(dFdy(vRest)));
        float variance = 0.0;
        float micro = 0.030 + uHigh * 0.022 + uLow * 0.014;
        microRipple(vec2(0.819, 0.574), 2.7, 3.1, micro, footprint, slope, variance);
        microRipple(vec2(-0.470, 0.883), 3.9, -3.7, micro * 0.85, footprint, slope, variance);
        microRipple(vec2(0.970, -0.243), 5.8, 4.6, micro * 0.65, footprint, slope, variance);
        vec3 N = normalize(vec3(-slope.x, max(1.0 - pinch, 0.3), -slope.y));

        // Specular AA: widen the lobe by the normal variation inside this pixel
        vec3 dnx = dFdx(N);
        vec3 dny = dFdy(N);
        variance += min(0.35 * (dot(dnx, dnx) + dot(dny, dny)), 0.12);
        float a2 = 0.0064 + variance;

        float nv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = 0.04 + 0.96 * pow(1.0 - nv, 5.0);
        vec3 R = reflect(-V, N);
        R.y = abs(R.y);

        // Beat Saber left/right color split
        float sideMix = smoothstep(-9.0, 9.0, vWorldPos.x);
        vec3 sideCol = mix(uColorA, uColorB, sideMix);

        vec2 gridUv = vec2(vWorldPos.x, vRest.y) * ${WAVE_GRID_CELLS_PER_UNIT.toFixed(2)};
        vec2 scroll = vec2(0.0, uGridScroll);
        float core = analyticGrid(gridUv, scroll, vec2(0.030));
        float halo = analyticGrid(gridUv, scroll, vec2(0.15));
        vec3 gridCol = mix(sideCol, uColorC, 0.18) * (core * 0.72 + halo * 0.075) *
          (0.85 + uKick * 0.40 + uMid * 0.25);

        // Glass body: dark absorption with light scattering through raised crests
        vec3 body = vec3(0.008, 0.011, 0.026);
        body += sideCol * smoothstep(0.05, 0.85, waveH) * (0.10 + uEnergy * 0.14);
        body += mix(uColorA, uColorB, 1.0 - sideMix) * shock * (0.14 + uKick * 0.16);

        vec3 refl = skyRadiance(R) * 1.25;
        refl += archReflection(R, 0.03 + 1.6 * sqrt(variance)) * 1.5;

        vec3 glint = uColorA * ggxGlint(N, V, uKeyPos, a2) * (1.0 + uKick * 0.6);
        glint += uColorB * ggxGlint(N, V, uRimPos, a2) * (1.0 + uHigh * 0.6);

        vec3 col = (body + gridCol) * (1.0 - fresnel) + refl * fresnel + glint;
        // Hue-preserving ceiling keeps peaks saturated instead of clipping to white
        col *= min(1.0, 1.25 / max(max(col.r, max(col.g, col.b)), 1e-3));

        float dist = length(vWorldPos.xz - vec2(0.0, -10.0));
        float alpha = (1.0 - smoothstep(16.0, 58.0, dist)) * mix(0.93, 1.0, fresnel);
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

/**
 * 4. Volumetric Light Shaft / Laser Beam Material (Additive Fresnel-softened god ray cone)
 */
export function createVolumetricBeamMaterial(color: THREE.Color): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: color.clone() },
      uIntensity: { value: 0.16 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPos.xyz;
        vNormalView = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uColor;
      uniform float uIntensity;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;

      void main() {
        vec3 viewDir = normalize(vViewPos);
        // Sleek cylindrical Fresnel falloff so beam edges stay crisp yet volumetric
        float edge = pow(abs(dot(normalize(vNormalView), viewDir)), 2.1);
        // Fade from emitter tip (vUv.y = 1) down along beam length (vUv.y = 0)
        float lengthwise = smoothstep(0.0, 0.30, vUv.y) * smoothstep(1.0, 0.78, vUv.y);
        float coreBeam = pow(edge, 3.5) * 0.65;
        float shimmer = 0.90 + 0.10 * sin(vUv.y * 18.0 - uTime * 5.0);

        float alpha = clamp((edge * 0.45 + coreBeam) * lengthwise * shimmer * uIntensity, 0.0, 0.34);
        vec3 col = uColor * (0.95 + coreBeam * 0.35);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * 5. Distant Raymarched-Style Volumetric Fog & God-Ray Backdrop Plane
 * Rendered behind the stage archways on High quality tier.
 */
export function createVolumetricFogPlaneMaterial(
  colorA: THREE.Color,
  colorB: THREE.Color,
  colorC: THREE.Color
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uColorA: { value: colorA.clone() },
      uColorB: { value: colorB.clone() },
      uColorC: { value: colorC.clone() },
      uEnergy: { value: 0 },
      uMid: { value: 0 },
      uKick: { value: 0 },
      uPulse: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uColorA;
      uniform vec3 uColorB;
      uniform vec3 uColorC;
      uniform float uEnergy;
      uniform float uMid;
      uniform float uKick;
      uniform float uPulse;
      varying vec2 vUv;

      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        p.x *= 1.85;

        // Radial volumetric god-ray shafts emanating from horizon center
        vec2 center = vec2(sin(uTime * 0.25) * 0.14, -0.18);
        vec2 d = p - center;
        float r = length(d);
        float ang = atan(d.y, d.x);

        float rays1 = pow(0.5 + 0.5 * sin(ang * 9.0 + uTime * 0.7), 3.0);
        float rays2 = pow(0.5 + 0.5 * sin(ang * 15.0 - uTime * 0.5), 4.0);
        // Hollow out center singularity so there is zero white core
        float centerHollow = smoothstep(0.06, 0.44, r);
        float rayPattern = (rays1 * 0.65 + rays2 * 0.45) * exp(-r * 1.25) * centerHollow;

        // Subtle drifting volumetric fog haze near horizon
        float haze = exp(-pow((vUv.y - 0.36) * 3.8, 2.0)) *
          (0.65 + 0.35 * sin(p.x * 2.8 + uTime * 0.45) * cos(p.x * 1.5 - uTime * 0.3));

        float sideMix = smoothstep(-0.9, 0.9, p.x);
        vec3 rayCol = mix(uColorA, uColorB, sideMix);
        vec3 fogCol = mix(uColorC, rayCol, 0.55);

        float boost = min(0.14, 0.08 + uEnergy * 0.025 + uMid * 0.015 + uKick * 0.025 + uPulse * 0.015);
        vec3 col = min(rayCol * rayPattern * 0.95 + fogCol * haze * 0.32, vec3(1.0));

        // Soft vignette so edges of plane never show seams
        float vig = smoothstep(1.0, 0.18, max(abs(vUv.x * 2.0 - 1.0), abs(vUv.y * 2.0 - 1.0)));
        float alpha = clamp(boost * vig, 0.0, 0.14);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}
