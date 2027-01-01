import * as THREE from "three";
import { ATMOSPHERE_GLSL, type AtmosphereUniforms } from "./atmosphere";
import {
  TERRAIN_FIELD_GLSL,
  TERRAIN_NOISE_GLSL,
  enableOpaquePassBlending,
} from "./terrainBuilder";

// Each shader ends with the tonemapping/colorspace chunks: they are no-ops inside EffectComposer
// (OutputPass handles it) and keep direct-to-canvas rendering color-correct.

// 1. Sky dome, 4. volumetric beams and 5. fog curtain live in ./atmosphere
export {
  createAtmosphericSkyMaterial,
  createVolumetricBeamMaterial,
  createVolumetricFogPlaneMaterial,
} from "./atmosphere";
import {
  ANALYTIC_GRID_GLSL,
  MAX_ARCH_LIGHTS,
  WAVE_GRID_CELLS_PER_UNIT,
} from "./reflectiveFloor";

/**
 * 2. Erosion Canyon / Mountain Terrain Shader (per-pixel analytic normals, GGX obsidian, neon crests)
 */
export function createErosionTerrainMaterial(
  colorA: THREE.Color,
  colorB: THREE.Color,
  colorC: THREE.Color,
  atmosphere: AtmosphereUniforms
): THREE.ShaderMaterial {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      ...atmosphere,
      uTime: { value: 0 },
      uScroll: { value: 0 },
      uRowStep: { value: 1 },
      uOctaves: { value: 5 },
      uDetailOctaves: { value: 0 },
      uColorA: { value: colorA.clone() },
      uColorB: { value: colorB.clone() },
      uColorC: { value: colorC.clone() },
      uLow: { value: 0 },
      uMid: { value: 0 },
      uHigh: { value: 0 },
      uEnergy: { value: 0 },
      uKick: { value: 0 },
      uPulse: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute float aCellSize;
      uniform float uScroll;
      uniform float uRowStep;
      uniform int uOctaves;
      uniform float uLow;
      uniform float uKick;
      uniform float uPulse;

      varying vec3 vWorldPos;
      varying vec2 vFieldPos;
      varying float vAudioAmp;

      ${TERRAIN_NOISE_GLSL}
      ${TERRAIN_FIELD_GLSL}

      void main() {
        vec3 pos = position;
        // Rows ride along with the scrolling field so ridges translate rigidly instead of swimming
        pos.z += mod(uScroll / TERRAIN_FREQ, uRowStep);

        vAudioAmp = 1.0 + uLow * 0.62 + uKick * 0.38 + uPulse * 0.25;
        pos.y += sampleTerrain(pos.xz, uScroll, vAudioAmp, uOctaves, aCellSize).height;

        vFieldPos = pos.xz;
        vec4 worldPosition = modelMatrix * vec4(pos, 1.0);
        vWorldPos = worldPosition.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      ${ATMOSPHERE_GLSL}
      uniform float uTime;
      uniform float uScroll;
      uniform int uOctaves;
      uniform int uDetailOctaves;
      uniform vec3 uColorA;
      uniform vec3 uColorB;
      uniform vec3 uColorC;
      uniform float uLow;
      uniform float uMid;
      uniform float uHigh;
      uniform float uEnergy;
      uniform float uKick;
      uniform float uPulse;

      varying vec3 vWorldPos;
      varying vec2 vFieldPos;
      varying float vAudioAmp;

      ${TERRAIN_NOISE_GLSL}
      ${TERRAIN_FIELD_GLSL}

      vec3 ggx(vec3 N, vec3 V, vec3 L, float rough, vec3 f0) {
        vec3 H = normalize(L + V);
        float nl = max(dot(N, L), 0.0);
        float nv = max(dot(N, V), 0.0) + 1e-3;
        float nh = max(dot(N, H), 0.0);
        float a2 = rough * rough * rough * rough;
        float d = nh * nh * (a2 - 1.0) + 1.0;
        float vis = 0.5 / (nl * sqrt(nv * nv * (1.0 - a2) + a2) + nv * sqrt(nl * nl * (1.0 - a2) + a2) + 1e-4);
        vec3 F = f0 + (1.0 - f0) * pow(1.0 - max(dot(V, H), 0.0), 5.0);
        return F * (a2 / (3.14159 * d * d + 1e-5) * vis * nl);
      }

      // Constant world-width line that dims instead of aliasing once thinner than a pixel
      float neonLine(float dist, float width, float pixel) {
        float w = max(width, pixel * 1.25);
        return (1.0 - smoothstep(0.0, w, dist)) * (width / w);
      }

      void main() {
        float pixel = max(length(dFdx(vFieldPos)), length(dFdy(vFieldPos)));
        TerrainSample s = sampleTerrain(vFieldPos, uScroll, vAudioAmp, uOctaves + uDetailOctaves, pixel);

        vec3 N = normalize(vec3(-s.grad.x, 1.0, -s.grad.y));
        vec3 toCam = cameraPosition - vWorldPos;
        float dist = length(toCam);
        vec3 V = toCam / dist;

        float sideMix = smoothstep(-14.0, 14.0, vWorldPos.x);
        vec3 sideNeon = mix(uColorA, uColorB, sideMix);

        // Obsidian valleys, matte volcanic flanks, wet metallic sheen on steep facets
        float altitude = smoothstep(0.5, 11.0, s.height);
        float steep = smoothstep(0.25, 0.72, 1.0 - N.y);
        float wet = max(steep * 0.75, 0.55 - 0.55 * smoothstep(0.0, 2.6, s.height));
        wet = max(wet, clamp(s.gully, 0.0, 1.0) * 0.7);
        vec3 albedo = mix(vec3(0.008, 0.008, 0.014), vec3(0.050, 0.047, 0.066), altitude);
        albedo *= 1.0 - wet * 0.35;
        vec3 f0 = mix(vec3(0.04), vec3(0.15, 0.15, 0.19), wet);
        float rough = mix(0.74, 0.34, wet);

        // Widen highlights by sub-pixel normal variance so steep detail never sparkles
        vec3 dNx = dFdx(N);
        vec3 dNy = dFdy(N);
        rough = sqrt(sqrt(min(1.0, rough * rough * rough * rough + min(dot(dNx, dNx) + dot(dNy, dNy), 0.36) * 0.5)));

        float occlusion = mix(0.35, 1.0, smoothstep(0.05, 0.6, s.ridge)) *
          (1.0 - 0.45 * clamp(s.gully, 0.0, 1.0));

        // Corridor neon from the runway side, cool backlight from the horizon
        vec3 stageDir = normalize(vec3(-vWorldPos.x / (abs(vWorldPos.x) + 4.0) * 0.8, 0.5, 0.45));
        vec3 backDir = normalize(vec3(0.0, 0.42, -1.0));
        vec3 stageLight = (sideNeon * 1.5 + 0.35) * (1.0 + uKick * 0.35 + uPulse * 0.2);
        vec3 backLight = mix(uColorC, mix(uColorB, uColorA, sideMix), 0.35) * 1.3 + 0.12;

        vec3 lit = albedo * (stageLight * max(dot(N, stageDir), 0.0) +
          backLight * max(dot(N, backDir), 0.0) +
          (uColorC * 0.45 + 0.18) * (0.5 + 0.5 * N.y));
        lit += ggx(N, V, stageDir, rough, f0) * stageLight * 0.9;
        lit += ggx(N, V, backDir, rough, f0) * backLight * 0.9;

        // Sky reflected in wet rock
        vec3 R = reflect(-V, N);
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 5.0);
        lit += atmoRadiance(R) * (f0 + (1.0 - f0) * fresnel * (1.0 - rough)) * step(0.0, R.y) * 1.4;
        lit *= occlusion;

        // Razor-thin crest filaments with a soft halo on the surrounding ridge
        float fieldPixel = pixel * TERRAIN_FREQ;
        float crestMask = s.canyon * smoothstep(1.2, 5.0, s.height);
        float crest = neonLine(s.crestDist, 0.0085, fieldPixel);
        float spur = neonLine(s.spurDist, 0.0050, fieldPixel) * smoothstep(0.38, 0.75, s.ridge);
        float halo = exp(-s.crestDist * 26.0);
        float scan = 0.5 + 0.5 * sin(vWorldPos.z * 0.22 + uTime * 3.2 - s.height * 0.4);
        float neonBoost = 0.80 + uLow * 0.42 + uKick * 0.45 + uPulse * 0.28;
        vec3 emissive = sideNeon * crestMask * neonBoost *
          (crest * (0.85 + scan * 0.35) + spur * 0.38 + halo * 0.12);

        // Topographic contours, faded before they get denser than the pixel grid
        float contour = s.height * 0.55;
        float contourPx = max(fwidth(contour), 1e-4);
        float contourLine = 1.0 - smoothstep(0.0, max(0.022, contourPx * 1.25), abs(fract(contour - 0.5) - 0.5));
        contourLine *= s.canyon * (1.0 - smoothstep(0.10, 0.32, contourPx));
        float surge = pow(0.5 + 0.5 * sin(s.height * 0.75 - uTime * 2.6), 4.0);
        emissive += sideNeon * contourLine * (0.10 + surge * (0.10 + uLow * 0.50 + uKick * 0.35));

        // Energy veins running down the gullies on the bass
        float vein = neonLine(s.veinDist, 0.0040, fieldPixel) * smoothstep(0.15, 0.55, s.gully) * s.canyon;
        emissive += mix(uColorC, sideNeon, 0.35) * vein * (0.05 + surge * 0.12 + uLow * 0.60 + uKick * 0.35);
        emissive += mix(uColorA, uColorB, 1.0 - sideMix) * halo * crestMask * uHigh * 0.10;

        vec3 col = lit + min(emissive, vec3(1.25));

        // Fog resolves to the sky radiance along the view ray, so the far range meets the horizon seamlessly
        float valleyMist = (1.0 - smoothstep(-1.0, 7.0, s.height)) * smoothstep(25.0, 85.0, dist) * 0.45;
        float visibility = (1.0 - atmoFogAmount(vWorldPos)) * (1.0 - valleyMist);
        col = mix(atmoRadiance(-V), col, visibility);

        // Dissolve into the sky before the mesh runs out
        float alpha = (1.0 - smoothstep(56.0, 75.0, -vFieldPos.y)) *
          (1.0 - smoothstep(74.0, 97.0, abs(vFieldPos.x)));
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        gl_FragColor.rgb = atmoDither(gl_FragColor.rgb);
      }
    `,
  });
  enableOpaquePassBlending(material);
  return material;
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
  colorC: THREE.Color,
  atmosphere: AtmosphereUniforms
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: true,
    uniforms: {
      ...atmosphere,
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
      ${ATMOSPHERE_GLSL}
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
          vec2 dTop = vec2(hit.y - 5.05, max(ax - 5.35, 0.0));
          vec2 dSide = vec2(ax - 5.6 + h * 0.09, max(abs(h) - 4.15, 0.0));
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

        vec3 refl = atmoRadiance(R) * 1.25;
        refl += archReflection(R, 0.03 + 1.6 * sqrt(variance)) * 1.5;

        vec3 glint = uColorA * ggxGlint(N, V, uKeyPos, a2) * (1.0 + uKick * 0.6);
        glint += uColorB * ggxGlint(N, V, uRimPos, a2) * (1.0 + uHigh * 0.6);

        vec3 col = (body + gridCol) * (1.0 - fresnel) + refl * fresnel + glint;
        // Hue-preserving ceiling keeps peaks saturated instead of clipping to white
        col *= min(1.0, 1.25 / max(max(col.r, max(col.g, col.b)), 1e-3));

        float dist = length(vWorldPos.xz - vec2(0.0, -10.0));
        float alpha = (1.0 - smoothstep(16.0, 58.0, dist)) * mix(0.93, 1.0, fresnel);
        alpha *= atmoEdgeFade(vWorldPos.xz, vec2(0.0, -12.0), vec2(44.0, 43.0));
        col = mix(col, atmoRadiance(-V), atmoFogAmount(vWorldPos));
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}
