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
 * 3. Reflective Neon Energy Wave Surface Shader
 * Multi-directional traveling waves + radial beat-pulse shockwaves + perspective neon grid + Fresnel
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
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uLow;
      uniform float uEnergy;
      uniform float uKick;
      uniform float uBeatPhase;
      uniform float uPulse;

      varying vec3 vWorldPos;
      varying vec3 vNormalDir;
      varying float vWaveH;
      varying float vShock;

      float calcWave(vec2 p, out float shockOut) {
        // Multi-directional traveling waves
        float w1 = sin(p.x * 0.38 + p.y * 0.24 + uTime * 2.1);
        float w2 = cos(p.x * 0.26 - p.y * 0.42 + uTime * 1.7);
        float w3 = sin((p.x + p.y) * 0.55 - uTime * 2.8) * 0.5;
        float w4 = cos(p.y * 0.65 + uTime * 3.4) * 0.35;

        // Radial beat-pulse shockwave expanding from stage focal point
        float r = length(p - vec2(0.0, -8.0));
        float waveFront = fract(uBeatPhase) * 28.0 + 2.0;
        float shockRing = exp(-pow((r - waveFront) * 0.42, 2.0)) * (0.45 + uKick * 1.35 + uPulse * 0.9);
        shockOut = shockRing;

        // Keep center runway subtle while waves swell strongly outside rails
        float railFade = smoothstep(2.4, 5.6, abs(p.x));
        float amp = (0.28 + uLow * 0.75 + uEnergy * 0.42) * mix(0.30, 1.25, railFade);
        return (w1 + w2 + w3 + w4) * 0.30 * amp + shockRing * 0.58;
      }

      void main() {
        vec3 pos = position;
        float shock = 0.0;
        float h = calcWave(pos.xz, shock);

        float sDx = 0.0, sDz = 0.0;
        float hx = calcWave(pos.xz + vec2(0.35, 0.0), sDx);
        float hz = calcWave(pos.xz + vec2(0.0, 0.35), sDz);
        vec3 n = normalize(vec3(h - hx, 0.35, h - hz));

        pos.y += h;
        vec4 wp = modelMatrix * vec4(pos, 1.0);
        vWorldPos = wp.xyz;
        vNormalDir = normalize(mat3(modelMatrix) * n);
        vWaveH = h;
        vShock = shock;

        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      ${ATMOSPHERE_GLSL}
      uniform float uTime;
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
      varying vec3 vNormalDir;
      varying float vWaveH;
      varying float vShock;

      void main() {
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 N = normalize(vNormalDir);
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.2);

        // Beat Saber left/right color split
        float sideMix = smoothstep(-9.0, 9.0, vWorldPos.x);
        vec3 sideCol = mix(uColorA, uColorB, sideMix);

        // Scrolling neon perspective grid
        vec2 gridUv = vec2(vWorldPos.x * 0.65, (vWorldPos.z + uTime * 7.5) * 0.65);
        vec2 cell = abs(fract(gridUv - 0.5) - 0.5) / max(fwidth(gridUv), vec2(0.002));
        float line = 1.0 - min(min(cell.x, cell.y), 1.0);
        float gridGlow = smoothstep(0.0, 1.0, line);

        // Specular wave crest reflections
        vec3 lightDir = normalize(vec3(0.0, 0.55, -1.0));
        vec3 H = normalize(lightDir + V);
        float spec = pow(max(dot(N, H), 0.0), 42.0);

        vec3 baseWater = vec3(0.015, 0.02, 0.045);
        vec3 waveCrest = sideCol * smoothstep(0.08, 0.58, vWaveH) * (0.42 + uEnergy * 0.35);
        vec3 gridCol = mix(sideCol, uColorC, 0.18) * gridGlow * (0.68 + uKick * 0.32 + uMid * 0.22);
        vec3 shockCol = mix(uColorA, uColorB, 1.0 - sideMix) * vShock * (0.65 + uKick * 0.42 + uPulse * 0.30);
        vec3 rimCol = sideCol * fresnel * (0.38 + uHigh * 0.28);
        vec3 specCol = sideCol * spec * (0.48 + uMid * 0.35);

        vec3 emissive = min(waveCrest + gridCol + shockCol + rimCol + specCol, vec3(0.95));
        vec3 col = baseWater + emissive;

        // Smooth distance alpha fade into horizon
        float dist = length(vWorldPos.xz - vec2(0.0, -10.0));
        float alpha = (1.0 - smoothstep(16.0, 58.0, dist)) * 0.92;
        alpha *= atmoEdgeFade(vWorldPos.xz, vec2(0.0, -12.0), vec2(44.0, 43.0));
        col = mix(col, atmoRadiance(-V), atmoFogAmount(vWorldPos));
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}
