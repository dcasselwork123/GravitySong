import * as THREE from "three";

// Each shader ends with the tonemapping/colorspace chunks: they are no-ops inside EffectComposer
// (OutputPass handles it) and keep the direct-to-canvas Low tier color-correct.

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
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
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
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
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
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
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
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}
