import * as THREE from "three";
import {
  TERRAIN_FIELD_GLSL,
  TERRAIN_HAZE_GLSL,
  TERRAIN_NOISE_GLSL,
  enableOpaquePassBlending,
} from "./terrainBuilder";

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
 * 2. Erosion Canyon / Mountain Terrain Shader (per-pixel analytic normals, GGX obsidian, neon crests)
 */
export function createErosionTerrainMaterial(
  colorA: THREE.Color,
  colorB: THREE.Color,
  colorC: THREE.Color
): THREE.ShaderMaterial {
  const material = new THREE.ShaderMaterial({
    uniforms: {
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
      uFogColor: { value: new THREE.Color("#04030c") },
      uFogDensity: { value: 0.014 },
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
      uniform vec3 uFogColor;
      uniform float uFogDensity;

      varying vec3 vWorldPos;
      varying vec2 vFieldPos;
      varying float vAudioAmp;

      ${TERRAIN_NOISE_GLSL}
      ${TERRAIN_FIELD_GLSL}
      ${TERRAIN_HAZE_GLSL}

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
        lit += horizonHaze(R) * (f0 + (1.0 - f0) * fresnel * (1.0 - rough)) * step(0.0, R.y) * 1.4;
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

        // Aerial perspective: near fog matches the stage, far fog becomes the sky's own horizon glow
        float fogDepth = dist * uFogDensity;
        float valleyMist = (1.0 - smoothstep(-1.0, 7.0, s.height)) * smoothstep(25.0, 85.0, dist) * 0.45;
        float visibility = exp(-fogDepth * fogDepth) * (1.0 - valleyMist);
        vec3 fogCol = mix(uFogColor, horizonHaze(-V), smoothstep(12.0, 75.0, dist));
        col = mix(fogCol, col, visibility);

        // Dissolve into the sky before the mesh runs out
        float alpha = (1.0 - smoothstep(56.0, 75.0, -vFieldPos.y)) *
          (1.0 - smoothstep(74.0, 97.0, abs(vFieldPos.x)));
        gl_FragColor = vec4(col, alpha);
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
        float alpha = smoothstep(58.0, 16.0, dist) * 0.92;
        gl_FragColor = vec4(col, alpha);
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
