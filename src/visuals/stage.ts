import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import type { AudioMeterSnapshot } from "../audio/engine";
import type { SceneArchetype, VisualConfig } from "../types/session";
import { AaPipeline } from "./aaPipeline";
import { LightingRig, configureRendererColor, enableLitShadows } from "./lightingRig";
import { ArchetypeCenterpieces } from "./arenaCenterpieces";
import { ArenaGeometryLibrary, damp } from "./arenaGeometry";
import {
  applyAtmosphereTier,
  createAtmosphereUniforms,
  createBeamGeometry,
  horizonFogColor,
  updateAtmosphere,
} from "./atmosphere";
import {
  AudioEnvelopeFollower,
  ColorGradingPass,
  dampFactor,
  harmonizeNeonPalette,
  softLimit,
} from "./colorGrading";
import {
  GpuFrameTimer,
  InstancedBatch,
  enableInstancedEmissive,
  warmUpShaders,
} from "./perfOptimizer";
import {
  QUALITY_TIER_CONFIGS,
  QualityController,
  loadVisualQualityMode,
  saveVisualQualityMode,
  type QualityStats,
  type QualityTier,
  type VisualQualityMode,
} from "./quality";
import { ReflectiveFloor, updateWaveLighting, type ArchLightSource } from "./reflectiveFloor";
import {
  createAtmosphericSkyMaterial,
  createErosionTerrainMaterial,
  createVolumetricBeamMaterial,
  createVolumetricFogPlaneMaterial,
  createWaveShaderMaterial,
} from "./shaders";
import { TerrainRig } from "./terrainBuilder";
import { WorldTypographyRig, type LiveTypographyInput } from "./worldTypography";

export interface VisualEvalResult {
  ok: boolean;
  rolledBack: boolean;
  error?: string;
}

export interface LiveWorldContext {
  THREE: typeof THREE;
  group: THREE.Group;
  camera: THREE.PerspectiveCamera;
  scene: THREE.Scene;
  colors: [THREE.Color, THREE.Color, THREE.Color];
  geo: <T extends THREE.BufferGeometry>(g: T) => T;
  mat: <T extends THREE.Material>(m: T) => T;
}

type WorldUpdateFn = (
  t: number,
  meter: AudioMeterSnapshot,
  pulse: number
) => void;

export interface StageController {
  mount(canvas: HTMLCanvasElement, initialConfig: VisualConfig): void;
  updateVisuals(nextConfig: VisualConfig): void;
  setLiveTypography(data: LiveTypographyInput): void;
  evaluateVisualCode(code: string): VisualEvalResult;
  setAudioMeter(snapshot: AudioMeterSnapshot): void;
  triggerTransitionPulse(intensity?: number): void;
  setQualityMode(mode: VisualQualityMode): void;
  getQualityStats(): QualityStats;
  setBroadcastActive(active: boolean): void;
  dispose(): void;
}

interface CustomWorldHandle {
  group: THREE.Group;
  update: WorldUpdateFn;
  geos: THREE.BufferGeometry[];
  mats: THREE.Material[];
  code: string;
}

interface VolumetricBeamEntry {
  pivot: THREE.Group;
  mat: THREE.ShaderMaterial;
  side: "left" | "right";
  index: number;
  baseRoll: number;
  basePitch: number;
}

interface SaberPillarEntry {
  x: number;
  z: number;
  height: number;
  bandIndex: number;
  side: "left" | "right";
}

const BEAT_SABER_DEFAULT_PALETTE: [string, string, string] = [
  "#ff1e56",
  "#00d4ff",
  "#7b2dff",
];

const MAX_PARTICLES = 650;
const ARCH_COUNT = 5;
const ARCH_SPACING = 10.5;

export function createStageController(): StageController {
  let renderer: THREE.WebGLRenderer | null = null;
  let pipeline: AaPipeline | null = null;
  let bloomPass: UnrealBloomPass | null = null;
  let gradingPass: ColorGradingPass | null = null;
  let gpuTimer: GpuFrameTimer | null = null;
  let pmremGenerator: THREE.PMREMGenerator | null = null;
  let envRenderTarget: THREE.WebGLRenderTarget | null = null;
  let typographyRig: WorldTypographyRig | null = null;
  let pendingTypography: LiveTypographyInput | null = null;
  let scene: THREE.Scene | null = null;
  let camera: THREE.PerspectiveCamera | null = null;
  let rafId = 0;
  let disposed = false;

  const quality = new QualityController({
    initialMode: loadVisualQualityMode(),
    initialTier: "high",
  });
  let lastAppliedTier: QualityTier | null = null;
  let lastFrameMs = 0;
  let lastHiddenRenderMs = 0;
  let lastAnimateMs = 0;
  let broadcastActive = false;

  // Smoothly morphed continuous visual scalars (zero snapping on edits!)
  let currentIntensity = 0.85;
  let currentBloom = 0.9;
  let currentCameraSpeed = 0.45;

  let targetConfig: VisualConfig = {
    archetype: "disco_ball",
    palette: [...BEAT_SABER_DEFAULT_PALETTE],
    intensity: 0.85,
    bloom: 0.9,
    cameraSpeed: 0.45,
    fogDensity: 0.014,
  };

  let meter: AudioMeterSnapshot = {
    low: 0,
    mid: 0,
    high: 0,
    energy: 0,
    kickPulse: 0,
    beatPhase: 0,
    beatIndex: 0,
    currentBar: 0,
    bands: new Array<number>(24).fill(0),
    isPlaying: false,
    isDucked: false,
    isRecording: false,
    recordingSeconds: 0,
    bpm: 122,
  };

  const audioEnvelope = new AudioEnvelopeFollower();

  let transitionPulse = 0;

  // Smoothly lerped Beat Saber palette colors
  const c0 = new THREE.Color(BEAT_SABER_DEFAULT_PALETTE[0]);
  const c1 = new THREE.Color(BEAT_SABER_DEFAULT_PALETTE[1]);
  const c2 = new THREE.Color(BEAT_SABER_DEFAULT_PALETTE[2]);
  const t0 = new THREE.Color(BEAT_SABER_DEFAULT_PALETTE[0]);
  const t1 = new THREE.Color(BEAT_SABER_DEFAULT_PALETTE[1]);
  const t2 = new THREE.Color(BEAT_SABER_DEFAULT_PALETTE[2]);

  // Shared by reference across sky, terrain, waves, fog curtain & beams
  const atmosphere = createAtmosphereUniforms(c0, c1, c2);

  // Beat Saber environment root (ALWAYS visible) & legacy archetype centerpiece root
  let envRoot: THREE.Group | null = null;
  let archetypeRoot: THREE.Group | null = null;
  let lightingRig: LightingRig | null = null;

  // Beat Saber shaders & arena objects
  let erosionMat: THREE.ShaderMaterial | null = null;
  let terrainRig: TerrainRig | null = null;
  let waveMat: THREE.ShaderMaterial | null = null;
  let volumetricFogMesh: THREE.Mesh | null = null;
  let volumetricBeams: VolumetricBeamEntry[] = [];
  let saberPillars: SaberPillarEntry[] = [];
  let saberCoreBatch: InstancedBatch | null = null;
  let archRig: THREE.Group | null = null;
  let archNeonBatch: InstancedBatch | null = null;
  // Integrated so tempo changes never teleport the arches
  let archTravel = 0;
  const archLights: ArchLightSource[] = Array.from({ length: ARCH_COUNT }, () => ({
    color: new THREE.Color(),
    intensity: 0,
    z: 0,
  }));
  let leftRailMat: THREE.MeshStandardMaterial | null = null;
  let rightRailMat: THREE.MeshStandardMaterial | null = null;
  let runwayMat: THREE.MeshPhysicalMaterial | null = null;
  let reflectiveFloor: ReflectiveFloor | null = null;

  // Tier-aware beveled geometry + archetype centerpieces (arenaGeometry.ts / arenaCenterpieces.ts)
  let arenaGeo: ArenaGeometryLibrary | null = null;
  let centerpieces: ArchetypeCenterpieces | null = null;


  let particles: THREE.Points | null = null;
  let particleGeo: THREE.BufferGeometry | null = null;

  const disposableGeos: THREE.BufferGeometry[] = [];
  const disposableMats: THREE.Material[] = [];

  // On-the-fly custom world state
  let activeCustom: CustomWorldHandle | null = null;

  function trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    disposableGeos.push(g);
    return g;
  }

  function trackMat<T extends THREE.Material>(m: T): T {
    disposableMats.push(m);
    return m;
  }

  function collectReferencedTextures(mats: THREE.Material[]): Set<THREE.Texture> {
    const out = new Set<THREE.Texture>();
    for (const m of mats) {
      for (const val of Object.values(m as unknown as Record<string, unknown>)) {
        if (val instanceof THREE.Texture) out.add(val);
      }
    }
    return out;
  }

  function disposeCustomMaterials(mats: THREE.Material[]): void {
    const protectedTextures = collectReferencedTextures(disposableMats);
    if (activeCustom && activeCustom.mats !== mats) {
      for (const tex of collectReferencedTextures(activeCustom.mats)) {
        protectedTextures.add(tex);
      }
    }
    if (scene?.environment instanceof THREE.Texture) {
      protectedTextures.add(scene.environment);
    }
    if (scene?.background instanceof THREE.Texture) {
      protectedTextures.add(scene.background);
    }
    const ownedTextures = collectReferencedTextures(mats);
    for (const tex of ownedTextures) {
      if (!protectedTextures.has(tex)) tex.dispose();
    }
    for (const m of mats) m.dispose();
  }

  function disposeCustomWorld(handle: CustomWorldHandle | null): void {
    if (!handle) return;
    if (scene && handle.group.parent === scene) {
      scene.remove(handle.group);
    }
    for (const g of handle.geos) g.dispose();
    disposeCustomMaterials(handle.mats);
    handle.geos.length = 0;
    handle.mats.length = 0;
  }

  function applyQualityTier(force = false): void {
    const cfg = quality.getTierConfig();
    if (!force && lastAppliedTier === cfg.tier) return;
    lastAppliedTier = cfg.tier;
    gpuTimer?.discardPending();
    if (gradingPass) gradingPass.enabled = cfg.useColorGrading;

    if (renderer) lightingRig?.applyTier(renderer, cfg);
    if (renderer && pipeline) {
      // innerWidth/innerHeight are rounded, which costs a pixel (and blurs) under OS display scaling
      const rect = renderer.domElement.getBoundingClientRect();
      pipeline.configure(
        cfg,
        rect.width || window.innerWidth,
        rect.height || window.innerHeight,
        window.devicePixelRatio
      );
      reflectiveFloor?.applyQuality(renderer, cfg);
    }

    if (scene) {
      scene.environment =
        cfg.usePmremEnv && envRenderTarget ? envRenderTarget.texture : null;
    }

    applyAtmosphereTier(atmosphere, cfg);
    terrainRig?.applyTier(cfg.tier, cfg.fbmOctaves);

    arenaGeo?.setTier(cfg.tier);

    if (volumetricFogMesh) {
      volumetricFogMesh.visible = cfg.useVolumetricFogLayer;
    }

    volumetricBeams.forEach((entry, idx) => {
      entry.pivot.visible =
        cfg.useVolumetricShafts && idx < cfg.volumetricShaftCount;
    });

    if (particleGeo) {
      particleGeo.setDrawRange(0, Math.min(MAX_PARTICLES, cfg.particleCount));
    }
  }

  function setArchetypeVisibility(archetype: SceneArchetype): void {
    const usingCustom = activeCustom !== null && archetype === "custom_live";
    if (envRoot) envRoot.visible = true;
    if (archetypeRoot) archetypeRoot.visible = !usingCustom;
    if (activeCustom) activeCustom.group.visible = usingCustom;

    if (!usingCustom) centerpieces?.setArchetype(archetype);
  }

  function buildScene(): void {
    scene = new THREE.Scene();
    scene.background = new THREE.Color("#04030c");
    scene.fog = new THREE.FogExp2("#04030c", 0.014);

    camera = new THREE.PerspectiveCamera(
      58,
      window.innerWidth / window.innerHeight,
      0.1,
      260
    );
    camera.position.set(0, 2.3, 12.2);

    // Procedural PMREM PBR Environment kept restrained so obsidian gunmetal catches crisp neon reflections
    if (renderer) {
      pmremGenerator = new THREE.PMREMGenerator(renderer);
      pmremGenerator.compileEquirectangularShader();
      const envScene = new RoomEnvironment();
      envRenderTarget = pmremGenerator.fromScene(envScene, 0.04);
      envScene.dispose();
      scene.environment = envRenderTarget.texture;
      scene.environmentIntensity = 0.4;
    }

    lightingRig = new LightingRig();
    scene.add(lightingRig.group);

    envRoot = new THREE.Group();
    scene.add(envRoot);

    archetypeRoot = new THREE.Group();
    scene.add(archetypeRoot);

    const arena = new ArenaGeometryLibrary(quality.getTierConfig().tier);
    arenaGeo = arena;

    // A) ATMOSPHERIC SCATTERING SKY DOME (Rayleigh + Mie + Aurora + Stars)
    const skyGeo = trackGeo(new THREE.SphereGeometry(145, 32, 20));
    const skyDome = new THREE.Mesh(
      skyGeo,
      trackMat(createAtmosphericSkyMaterial(atmosphere))
    );
    skyDome.frustumCulled = false;
    // After the arena opaques for early-z, but before the ridges and terrain that blend over it
    skyDome.renderOrder = 0.5;
    envRoot.add(skyDome);

    // B) EROSION-NOISE FLANKING CANYON / MOUNTAIN TERRAIN
    erosionMat = trackMat(createErosionTerrainMaterial(c0, c1, c2, atmosphere));
    terrainRig = new TerrainRig(erosionMat);
    envRoot.add(terrainRig.group);

    // C) REFLECTIVE NEON ENERGY WAVE SURFACE (Multi-directional waves + beat shockwaves)
    const waveGeo = trackGeo(new THREE.PlaneGeometry(88, 86, 128, 128));
    waveGeo.rotateX(-Math.PI / 2);
    waveMat = trackMat(createWaveShaderMaterial(c0, c1, c2, atmosphere));
    const waveSurface = new THREE.Mesh(waveGeo, waveMat);
    waveSurface.position.set(0, -3.48, -12);
    envRoot.add(waveSurface);

    // D) PBR BEAT SABER STAGE ARCHITECTURE (Dark obsidian glossy runway, neon rails, arches, 24-band saber pillars)
    runwayMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        // Partly dielectric: a pure black metal has no diffuse term, so key shadows would not show
        color: 0x2a2a3e,
        metalness: 0.45,
        roughness: 0.34,
        clearcoat: 1.0,
        clearcoatRoughness: 0.1,
        envMapIntensity: 0.3,
        emissive: c2,
        emissiveIntensity: 0.04,
      })
    );
    const runwayMesh = arena.mesh("runway", runwayMat);
    runwayMesh.position.set(0, -3.44, -22);
    envRoot.add(runwayMesh);

    // Flanking glowing Beat Saber neon rails (left red, right electric cyan)
    leftRailMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x12050d,
        metalness: 0.85,
        roughness: 0.16,
        emissive: c0,
        emissiveIntensity: 1.35,
      })
    );
    rightRailMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x05121a,
        metalness: 0.85,
        roughness: 0.16,
        emissive: c1,
        emissiveIntensity: 1.35,
      })
    );
    const leftRail = arena.mesh("railNeon", leftRailMat);
    leftRail.position.set(-3.16, -3.245, -22);
    envRoot.add(leftRail);

    const rightRail = arena.mesh("railNeon", rightRailMat);
    rightRail.position.set(3.16, -3.245, -22);
    envRoot.add(rightRail);

    // Framing PBR Metallic Monolith Arches receding down the corridor
    const archMetalMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x2a2a3a,
        metalness: 0.7,
        roughness: 0.34,
        envMapIntensity: 0.42,
      })
    );
    const trimMetalMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x777d94,
        metalness: 0.95,
        roughness: 0.24,
        envMapIntensity: 0.6,
      })
    );

    // Rail neon sits recessed in beveled metal housings
    for (const x of [-3.16, 3.16]) {
      const housing = arena.mesh("railHousing", trimMetalMat);
      housing.position.set(x, -3.3, -22);
      envRoot.add(housing);
    }

    const archNeonMat = trackMat(
      enableInstancedEmissive(
        new THREE.MeshStandardMaterial({
          color: 0x0c0c14,
          metalness: 0.7,
          roughness: 0.2,
        })
      )
    );

    // Arches scroll in lockstep, so moving the rig animates them without matrix uploads
    archRig = new THREE.Group();
    envRoot.add(archRig);
    const archFrames = arena.batch("archFrame", archMetalMat, ARCH_COUNT);
    const archTrims = arena.batch("archTrim", trimMetalMat, ARCH_COUNT);
    archNeonBatch = arena.batch("archNeon", archNeonMat, ARCH_COUNT);
    archRig.add(archFrames.mesh, archTrims.mesh, archNeonBatch.mesh);
    for (let i = 0; i < ARCH_COUNT; i++) {
      const z = -5 - i * ARCH_SPACING;
      archFrames.setTransform(i, 0, 0, z);
      archTrims.setTransform(i, 0, 0, z);
      archNeonBatch.setTransform(i, 0, 0, z);
      archNeonBatch.setColor(i, i % 2 === 0 ? c0 : c1, 1.25);
    }

    // 24 Beat Saber FFT Light-Bar Pillars flanking the corridor (12 left red, 12 right cyan)
    saberPillars = [];
    const saberBases = arena.batch("saberBase", archMetalMat, 24);
    const saberCollars = arena.batch("saberCollar", trimMetalMat, 24);

    const saberCoreMat = trackMat(
      enableInstancedEmissive(
        new THREE.MeshStandardMaterial({
          color: 0x14141f,
          metalness: 0.5,
          roughness: 0.18,
        })
      )
    );
    saberCoreBatch = arena.batch("saberCore", saberCoreMat, 24);
    envRoot.add(saberBases.mesh, saberCollars.mesh, saberCoreBatch.mesh);

    for (let i = 0; i < 24; i++) {
      const side: "left" | "right" = i % 2 === 0 ? "left" : "right";
      const rank = Math.floor(i / 2); // 0..11 along corridor
      const x = side === "left" ? -4.15 - (rank % 2) * 0.45 : 4.15 + (rank % 2) * 0.45;
      const z = 4.5 - rank * 3.8;

      const height = 1.4;
      saberBases.setTransform(i, x, -3.32, z);
      saberCollars.setTransform(i, x, -3.15, z);
      saberCoreBatch.setTransform(i, x, -3.18, z, 0, 1, height, 1);
      saberCoreBatch.setColor(i, side === "left" ? c0 : c1, 1.35);
      saberPillars.push({ x, z, height, bandIndex: i, side });
    }

    // E) VOLUMETRIC LIGHTING: Sleek Flanking Laser Beam Cones + Subtle Volumetric Fog Plane
    volumetricBeams = [];
    const beamGeo = trackGeo(createBeamGeometry());

    for (let i = 0; i < 12; i++) {
      const side: "left" | "right" = i % 2 === 0 ? "left" : "right";
      const pairIdx = Math.floor(i / 2);
      const pivot = new THREE.Group();
      const x = side === "left" ? -8.2 - pairIdx * 1.45 : 8.2 + pairIdx * 1.45;
      const y = 8.2 + (pairIdx % 2) * 1.6;
      const z = -3.0 - pairIdx * 7.8;
      pivot.position.set(x, y, z);

      const bMat = trackMat(
        createVolumetricBeamMaterial(atmosphere, side === "left" ? c0 : c1)
      );
      const cone = new THREE.Mesh(beamGeo, bMat);
      pivot.add(cone);

      // Keep beams spaced along left & right flanks so they never pile up into a white center blob
      const baseRoll =
        side === "left"
          ? 0.18 + (pairIdx % 3) * 0.08
          : -(0.18 + (pairIdx % 3) * 0.08);
      const basePitch = 0.16 + (pairIdx % 3) * 0.10;
      pivot.rotation.z = baseRoll;
      pivot.rotation.x = basePitch;

      envRoot.add(pivot);
      volumetricBeams.push({
        pivot,
        mat: bMat,
        side,
        index: pairIdx,
        baseRoll,
        basePitch,
      });
    }

    // Distant volumetric fog & radial god-ray backdrop plane (High tier)
    const fogPlaneGeo = trackGeo(new THREE.PlaneGeometry(150, 46));
    volumetricFogMesh = new THREE.Mesh(
      fogPlaneGeo,
      trackMat(createVolumetricFogPlaneMaterial(atmosphere))
    );
    volumetricFogMesh.position.set(0, 12, -57);
    envRoot.add(volumetricFogMesh);

    // ARCHETYPE CENTERPIECES (disco ball, speed gates, synth sun, equalizer pillars, glass orbs)
    centerpieces = new ArchetypeCenterpieces(arena, [c0, c1, c2]);
    archetypeRoot.add(centerpieces.group);

    enableLitShadows(envRoot);
    enableLitShadows(archetypeRoot);

    // GLOBAL NEON SPARK PARTICLES (drawRange scaled by quality tier)
    particleGeo = trackGeo(new THREE.BufferGeometry());
    const positions = new Float32Array(MAX_PARTICLES * 3);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const r = 6 + Math.random() * 28;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = Math.abs(r * Math.cos(phi) * 0.55) - 1.5;
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta) - 10;
    }
    particleGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const pMat = trackMat(
      new THREE.PointsMaterial({
        color: c1,
        size: 0.13,
        transparent: true,
        opacity: 0.82,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    particles = new THREE.Points(particleGeo, pMat);
    envRoot.add(particles);

    // Glass layer just above the runway's top face (y = -3.32): analytic lane grid + High-tier reflection
    reflectiveFloor = new ReflectiveFloor({
      width: 6.2,
      length: 68,
      position: new THREE.Vector3(0, -3.312, -22),
      hiddenInReflection: [
        runwayMesh,
        waveSurface,
        terrainRig.group,
        volumetricFogMesh,
        particles,
        ...volumetricBeams.map((b) => b.pivot),
      ],
    });
    envRoot.add(reflectiveFloor.mesh);

    setArchetypeVisibility(targetConfig.archetype);
    applyQualityTier(true);
  }

  function evaluateVisualCode(code: string): VisualEvalResult {
    const trimmed = code.trim();
    if (!scene || !camera) {
      return { ok: false, rolledBack: false, error: "3D Stage not mounted yet." };
    }

    if (!trimmed) {
      disposeCustomWorld(activeCustom);
      activeCustom = null;
      if (targetConfig.archetype === "custom_live") {
        targetConfig.archetype = "disco_ball";
      }
      setArchetypeVisibility(targetConfig.archetype);
      return { ok: true, rolledBack: false };
    }

    const candidateGroup = new THREE.Group();
    const candidateGeos: THREE.BufferGeometry[] = [];
    const candidateMats: THREE.Material[] = [];

    const ctx: LiveWorldContext = {
      THREE,
      group: candidateGroup,
      camera,
      scene,
      colors: [c0.clone(), c1.clone(), c2.clone()],
      geo: <T extends THREE.BufferGeometry>(g: T): T => {
        candidateGeos.push(g);
        return g;
      },
      mat: <T extends THREE.Material>(m: T): T => {
        candidateMats.push(m);
        return m;
      },
    };

    try {
      const factory = new Function("ctx", `"use strict";\n${trimmed}`) as (
        c: LiveWorldContext
      ) => unknown;
      const maybeUpdate = factory(ctx);
      const updateFn: WorldUpdateFn =
        typeof maybeUpdate === "function" ? (maybeUpdate as WorldUpdateFn) : () => {};

      // Dry-run 1 frame before swapping so runtime errors never kill the TV
      updateFn(0, meter, 0);

      // Swap cleanly
      const prev = activeCustom;
      enableLitShadows(candidateGroup);
      scene.add(candidateGroup);
      activeCustom = {
        group: candidateGroup,
        update: updateFn,
        geos: candidateGeos,
        mats: candidateMats,
        code: trimmed,
      };
      disposeCustomWorld(prev);
      targetConfig.archetype = "custom_live";
      setArchetypeVisibility("custom_live");
      warmUpActiveTier();
      return { ok: true, rolledBack: false };
    } catch (err) {
      for (const g of candidateGeos) g.dispose();
      disposeCustomMaterials(candidateMats);
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, rolledBack: true, error: message };
    }
  }

  function handleResize(): void {
    if (!renderer || !camera) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    applyQualityTier(true);
  }

  function handleVisibilityChange(): void {
    if (!document.hidden) {
      // Reset frame delta tracking on tab focus so QualityController never sees a false spike
      lastFrameMs = performance.now();
      pipeline?.clearTimingHistory();
      applyQualityTier(true);
    }
  }

  /** With `allTiers`, also compiles the other tiers' render paths, ending on the active one. */
  function warmUpActiveTier(allTiers = false): void {
    if (!renderer || !scene || !camera) return;
    const active = quality.getTierConfig();
    const configs = allTiers
      ? [...Object.values(QUALITY_TIER_CONFIGS).filter((c) => c !== active), active]
      : [active];
    warmUpShaders(
      renderer,
      scene,
      camera,
      configs.map((cfg) => ({
        target: pipeline?.composer.renderTarget2 ?? null,
        environment: cfg.usePmremEnv ? (envRenderTarget?.texture ?? null) : null,
      }))
    );
  }

  function renderFrame(useLightweight: boolean): void {
    if (!renderer) return;
    renderer.info.reset();
    gpuTimer?.begin();
    try {
      drawFrame(useLightweight);
    } finally {
      gpuTimer?.end();
    }
    quality.recordDrawCalls(renderer.info.render.calls);
  }

  function drawFrame(useLightweight: boolean): void {
    if (!pipeline || !renderer || !scene || !camera) return;
    reflectiveFloor?.renderReflection(renderer, scene, camera, !useLightweight);
    if (!useLightweight) {
      pipeline.render();
      return;
    }

    // Skip bloom and volumetric layers when lightweight
    const cfg = quality.getTierConfig();
    if (volumetricFogMesh) volumetricFogMesh.visible = false;
    for (const b of volumetricBeams) b.pivot.visible = false;
    pipeline.render({ skipBloom: true });
    // Restore visibility according to active tier for next visible frame
    if (volumetricFogMesh) volumetricFogMesh.visible = cfg.useVolumetricFogLayer;
    volumetricBeams.forEach((entry, idx) => {
      entry.pivot.visible =
        cfg.useVolumetricShafts && idx < cfg.volumetricShaftCount;
    });
  }

  function animate(nowMs: number): void {
    if (disposed || !renderer || !scene || !camera) return;
    rafId = requestAnimationFrame(animate);

    const isHidden = typeof document !== "undefined" && document.hidden;
    if (isHidden) {
      if (!broadcastActive) {
        // Tab hidden and no broadcast active: pause heavy rendering completely
        lastFrameMs = nowMs;
        return;
      }
      // Tab hidden + broadcast active: throttle lightweight frames (~15fps)
      if (nowMs - lastHiddenRenderMs < 64) return;
      lastHiddenRenderMs = nowMs;
    } else {
      if (lastFrameMs > 0) {
        const dtMs = nowMs - lastFrameMs;
        const gpuMs = gpuTimer?.poll() ?? null;
        if (gpuMs !== null) quality.recordGpuTime(gpuMs);
        const tierChanged = quality.recordFrame(dtMs);
        if (tierChanged) {
          applyQualityTier();
        }
        pipeline?.recordFrame(dtMs, gpuMs, gpuTimer?.available);
      }
      lastFrameMs = nowMs;
    }

    const t = nowMs * 0.001;
    const dt = Math.min(0.1, Math.max(0, (nowMs - lastAnimateMs) / 1000));
    lastAnimateMs = nowMs;
    const levels = audioEnvelope.update(meter, dt);
    const { energy, low, mid, high, kickPulse: kick } = levels;
    gradingPass?.setAudio(levels);

    // Continuously morph intensity, bloom, cameraSpeed, fog, and palette
    const morph = dampFactor(3.1, dt);
    currentIntensity += (targetConfig.intensity - currentIntensity) * morph;
    currentBloom += (targetConfig.bloom - currentBloom) * morph;
    currentCameraSpeed += (targetConfig.cameraSpeed - currentCameraSpeed) * morph;
    const intensity = currentIntensity;

    c0.lerp(t0, morph);
    c1.lerp(t1, morph);
    c2.lerp(t2, morph);
    transitionPulse *= 1 - dampFactor(5, dt);

    // Update 3D spatial typography INSIDE the morphing world & feed impulse back
    const typoFb = typographyRig
      ? typographyRig.update(t, meter, camera, c0, c1, transitionPulse)
      : { impulse: 0, anchor: new THREE.Vector3(), isHype: false };
    const combinedPulse = Math.min(1.6, transitionPulse + typoFb.impulse * 0.55);

    if (lightingRig) {
      renderer.toneMappingExposure = lightingRig.update({
        time: t,
        low,
        mid,
        high,
        energy,
        kick,
        pulse: combinedPulse,
        intensity,
        colors: [c0, c1, c2],
      });
    }
    if (bloomPass) {
      const bloomFactor = Math.min(1.25, Math.max(0.2, currentBloom));
      bloomPass.strength = Math.min(
        0.48,
        0.28 +
          Math.max(0, bloomFactor - 0.5) * 0.06 +
          energy * 0.05 +
          kick * 0.08 +
          combinedPulse * 0.06
      );
      bloomPass.threshold = 0.75;
      bloomPass.radius = 0.32;
    }

    const targetFog = Math.min(0.018, Math.max(0.011, targetConfig.fogDensity || 0.014));
    if (scene.fog instanceof THREE.FogExp2) {
      scene.fog.density += (targetFog - scene.fog.density) * 0.04;
    }

    // Always animate the persistent Beat Saber environment (sky, erosion canyon, waves, PBR stage, volumetric lasers)
    // One update drives every atmosphere-aware material (sky, terrain & wave fog, mist, beams)
    updateAtmosphere(atmosphere, {
      time: t,
      colorA: c0,
      colorB: c1,
      colorC: c2,
      mid,
      high,
      energy,
      kick,
      pulse: combinedPulse,
      fogDensity: scene.fog instanceof THREE.FogExp2 ? scene.fog.density : targetFog,
    });
    if (scene.fog instanceof THREE.FogExp2) {
      horizonFogColor(atmosphere, scene.fog.color);
    }

    // Update Erosion-Noise Canyon Terrain uniforms
    if (erosionMat) {
      terrainRig?.update(t);
      erosionMat.uniforms.uTime!.value = t;
      (erosionMat.uniforms.uColorA!.value as THREE.Color).copy(c0);
      (erosionMat.uniforms.uColorB!.value as THREE.Color).copy(c1);
      (erosionMat.uniforms.uColorC!.value as THREE.Color).copy(c2);
      erosionMat.uniforms.uLow!.value = low;
      erosionMat.uniforms.uMid!.value = mid;
      erosionMat.uniforms.uHigh!.value = high;
      erosionMat.uniforms.uEnergy!.value = energy;
      erosionMat.uniforms.uKick!.value = kick;
      erosionMat.uniforms.uPulse!.value = combinedPulse;
    }

    // Update Reflective Neon Energy Wave Surface uniforms
    if (waveMat) {
      waveMat.uniforms.uTime!.value = t;
      (waveMat.uniforms.uColorA!.value as THREE.Color).copy(c0);
      (waveMat.uniforms.uColorB!.value as THREE.Color).copy(c1);
      (waveMat.uniforms.uColorC!.value as THREE.Color).copy(c2);
      waveMat.uniforms.uLow!.value = low;
      waveMat.uniforms.uMid!.value = mid;
      waveMat.uniforms.uHigh!.value = high;
      waveMat.uniforms.uEnergy!.value = energy;
      waveMat.uniforms.uKick!.value = kick;
      waveMat.uniforms.uBeatPhase!.value = meter.beatPhase;
      waveMat.uniforms.uPulse!.value = combinedPulse;
    }

    // Update PBR Beat Saber Runway, Rails & Arches
    if (runwayMat) {
      runwayMat.emissive.copy(c2);
      runwayMat.emissiveIntensity = 0.04 + energy * 0.06 + combinedPulse * 0.06;
    }
    if (leftRailMat) {
      leftRailMat.emissive.copy(c0);
      leftRailMat.emissiveIntensity = softLimit(
        1.15 + kick * 0.45 + combinedPulse * 0.25,
        1.5,
        1.8
      );
    }
    if (rightRailMat) {
      rightRailMat.emissive.copy(c1);
      rightRailMat.emissiveIntensity = softLimit(
        1.15 + high * 0.4 + mid * 0.2 + combinedPulse * 0.25,
        1.5,
        1.8
      );
    }

    archTravel = (archTravel + dt * (4.5 + (meter.bpm / 120) * 3.5)) % ARCH_SPACING;
    if (archRig && archNeonBatch) {
      archRig.position.z = archTravel;
      for (let i = 0; i < ARCH_COUNT; i++) {
        const isLeftCol = (i + meter.beatIndex) % 2 === 0;
        const color = isLeftCol ? c0 : c1;
        const glow = softLimit(
          1.05 +
            (isLeftCol ? kick * 0.45 : high * 0.4 + mid * 0.2) +
            combinedPulse * 0.25,
          1.45,
          1.75
        );
        archNeonBatch.setColor(i, color, glow);
        const light = archLights[i]!;
        light.color.copy(color);
        light.intensity = glow;
        light.z = archRig.position.z - 5 - i * ARCH_SPACING + 0.24;
      }
    }

    // Reflective floor: needs this frame's light and arch positions
    if (waveMat) {
      updateWaveLighting(
        waveMat,
        t,
        lightingRig?.left ?? null,
        lightingRig?.right ?? null,
        archLights
      );
    }
    reflectiveFloor?.update({
      t,
      colorA: c0,
      colorB: c1,
      low,
      kick,
      pulse: combinedPulse,
      fogDensity: scene.fog instanceof THREE.FogExp2 ? scene.fog.density : 0.014,
    });

    // Update 24-band Beat Saber FFT Light-Bar Pillars (1.1–1.8 emissive range for crisp neon)
    for (let i = 0; i < saberPillars.length; i++) {
      const p = saberPillars[i]!;
      const bandVal = meter.bands[p.bandIndex] ?? 0;
      const idleWave = 0.18 + 0.12 * Math.sin(t * 2.4 + i * 0.45);
      const val = Math.max(idleWave, bandVal);
      const targetH = 0.8 + val * (5.6 * intensity) + kick * 0.85;
      p.height = damp(p.height, targetH, targetH > p.height ? 30 : 9, dt);
      saberCoreBatch?.setTransform(i, p.x, -3.18, p.z, 0, 1, p.height, 1);
      const glow = 1.1 + val * 0.52 + (p.side === "left" ? kick * 0.22 : high * 0.22);
      saberCoreBatch?.setColor(
        i,
        p.side === "left" ? c0 : c1,
        softLimit(glow, 1.5, 1.8)
      );
    }

    // Update Sweeping Volumetric Laser Beams (skip work when hidden)
    if (!isHidden) {
      const beatSwing = Math.sin(meter.beatPhase * Math.PI * 2 + t * 0.9);
      for (const beam of volumetricBeams) {
        if (!beam.pivot.visible) continue;
        const dir = beam.side === "left" ? 1 : -1;
        beam.pivot.rotation.z =
          beam.baseRoll +
          Math.sin(t * (0.75 + beam.index * 0.12) + beam.index) * 0.20 * dir +
          beatSwing * 0.08 * dir;
        beam.pivot.rotation.x =
          beam.basePitch + Math.cos(t * 0.55 + beam.index * 0.9) * 0.18;

        const isRed = beam.side === "left";
        (beam.mat.uniforms.uColor!.value as THREE.Color).copy(isRed ? c0 : c1);
        const reactive = isRed
          ? 0.12 + kick * 0.16 + low * 0.04
          : 0.12 + high * 0.14 + mid * 0.06;
        beam.mat.uniforms.uIntensity!.value = Math.min(
          0.32,
          reactive + combinedPulse * 0.06
        );
      }
    }

    if (particles) {
      particles.rotation.y = t * (0.05 + energy * 0.16);
      particles.rotation.x = Math.sin(t * 0.12) * 0.12;
      const pMat = particles.material as THREE.PointsMaterial;
      pMat.color.copy(c1);
      pMat.size =
        (targetConfig.archetype === "cosmic_nebula" ? 0.22 : 0.13) +
        high * 0.14 +
        transitionPulse * 0.12;
    }

    // If a live-generated custom Three.js centerpiece is active, run it cleanly layered inside the Beat Saber world
    if (activeCustom && targetConfig.archetype === "custom_live") {
      try {
        activeCustom.update(t, meter, combinedPulse);
      } catch (err) {
        console.warn(
          "[Stage] Custom world threw during frame — rolling back to built-in:",
          err
        );
        disposeCustomWorld(activeCustom);
        activeCustom = null;
        targetConfig.archetype = "disco_ball";
        setArchetypeVisibility("disco_ball");
      }
      renderFrame(isHidden);
      return;
    }

    // Camera choreography: immersive Beat Saber perspective corridor sway
    const orbitSpeed = 0.16 + currentCameraSpeed * 0.28;
    if (targetConfig.archetype === "neon_tunnel") {
      camera.position.x = Math.sin(t * orbitSpeed) * 1.5;
      camera.position.y = 1.6 + Math.cos(t * orbitSpeed * 0.8) * 0.9;
      camera.position.z = 10.4 - kick * 0.85;
      camera.lookAt(0, 0.8, -28);
    } else {
      camera.position.x = Math.sin(t * orbitSpeed * 0.85) * 3.2;
      camera.position.y = 1.95 + Math.sin(t * 0.42) * 0.65 + high * 0.35;
      camera.position.z = 11.8 - kick * 0.65 - energy * 0.6;
      camera.lookAt(Math.sin(t * 0.2) * 0.6, 0.75, -14);
    }

    centerpieces?.update({
      t,
      dt,
      kick,
      low,
      mid,
      high,
      energy,
      intensity,
      pulse: combinedPulse,
      bpm: meter.bpm,
    });

    renderFrame(isHidden);
  }

  function setQualityMode(mode: VisualQualityMode): void {
    saveVisualQualityMode(mode);
    quality.setMode(mode);
    applyQualityTier(true);
  }

  function getQualityStats(): QualityStats {
    return quality.getStats();
  }

  function setBroadcastActive(active: boolean): void {
    broadcastActive = active;
  }

  return {
    mount(canvas: HTMLCanvasElement, initialConfig: VisualConfig) {
      disposed = false;
      targetConfig = { ...initialConfig };
      currentIntensity = initialConfig.intensity;
      currentBloom = initialConfig.bloom;
      currentCameraSpeed = initialConfig.cameraSpeed;
      t0.set(initialConfig.palette[0]);
      t1.set(initialConfig.palette[1]);
      t2.set(initialConfig.palette[2]);
      harmonizeNeonPalette(t0, t1, t2);
      c0.copy(t0);
      c1.copy(t1);
      c2.copy(t2);

      renderer = new THREE.WebGLRenderer({
        canvas,
        // AaPipeline anti-aliases offscreen; the canvas only receives a fullscreen quad
        antialias: false,
        preserveDrawingBuffer: true,
        powerPreference: "high-performance",
      });
      configureRendererColor(renderer);
      // Accumulate draw calls across all composer passes; renderFrame() resets per frame
      renderer.info.autoReset = false;
      gpuTimer = new GpuFrameTimer(renderer.getContext() as WebGL2RenderingContext);

      buildScene();
      if (scene && camera) {
        typographyRig = new WorldTypographyRig();
        scene.add(typographyRig.group);
        if (pendingTypography) {
          typographyRig.setData(pendingTypography);
        }

        // MSAA scene + UnrealBloomPass + ACES OutputPass for crisp Beat Saber neon contrast
        pipeline = new AaPipeline(renderer, scene, camera);
        bloomPass = new UnrealBloomPass(
          new THREE.Vector2(window.innerWidth, window.innerHeight),
          0.28,
          0.32,
          0.75
        );
        pipeline.setBloomPass(bloomPass);
        gradingPass = new ColorGradingPass();
        pipeline.addDisplayPass(gradingPass);
        applyQualityTier(true);

        // Pay shader compile/link and upload costs here rather than in the first animated frames
        warmUpActiveTier(true);
        renderFrame(false);
      }

      (window as unknown as Record<string, unknown>).__discoStage = {
        setQuality: setQualityMode,
        getStats: getQualityStats,
        getRenderStats: () => pipeline?.getStats() ?? null,
      };

      window.addEventListener("resize", handleResize);
      document.addEventListener("visibilitychange", handleVisibilityChange);
      lastFrameMs = performance.now();
      lastAnimateMs = lastFrameMs;
      rafId = requestAnimationFrame(animate);
    },

    updateVisuals(nextConfig: VisualConfig) {
      const paletteChanged =
        nextConfig.palette[0] !== targetConfig.palette[0] ||
        nextConfig.palette[1] !== targetConfig.palette[1] ||
        nextConfig.archetype !== targetConfig.archetype;
      targetConfig = {
        ...nextConfig,
        palette: [nextConfig.palette[0], nextConfig.palette[1], nextConfig.palette[2]],
      };
      t0.set(nextConfig.palette[0]);
      t1.set(nextConfig.palette[1]);
      t2.set(nextConfig.palette[2]);
      harmonizeNeonPalette(t0, t1, t2);
      setArchetypeVisibility(nextConfig.archetype);
      if (paletteChanged) {
        transitionPulse = Math.min(1.5, Math.max(transitionPulse, 0.95));
        typographyRig?.triggerMorphImpulse(0.9);
      }
    },

    setLiveTypography(data: LiveTypographyInput) {
      pendingTypography = data;
      typographyRig?.setData(data);
    },

    evaluateVisualCode,

    setAudioMeter(snapshot: AudioMeterSnapshot) {
      meter = snapshot;
    },

    triggerTransitionPulse(intensity = 1) {
      transitionPulse = Math.min(1.5, Math.max(transitionPulse, intensity));
      typographyRig?.triggerMorphImpulse(intensity * 0.8);
    },

    setQualityMode,
    getQualityStats,
    setBroadcastActive,

    dispose() {
      disposed = true;
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", handleResize);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      delete (window as unknown as Record<string, unknown>).__discoStage;
      disposeCustomWorld(activeCustom);
      activeCustom = null;
      typographyRig?.dispose();
      typographyRig = null;
      gpuTimer?.dispose();
      gpuTimer = null;
      lightingRig?.dispose();
      lightingRig = null;
      pipeline?.dispose();
      pipeline = null;
      gradingPass = null;
      reflectiveFloor?.dispose();
      reflectiveFloor = null;
      bloomPass = null;
      envRenderTarget?.dispose();
      envRenderTarget = null;
      pmremGenerator?.dispose();
      pmremGenerator = null;
      terrainRig?.dispose();
      terrainRig = null;
      centerpieces?.dispose();
      centerpieces = null;
      arenaGeo?.dispose();
      arenaGeo = null;
      for (const g of disposableGeos) g.dispose();
      for (const m of disposableMats) m.dispose();
      disposableGeos.length = 0;
      disposableMats.length = 0;
      renderer?.dispose();
      renderer = null;
      scene = null;
      camera = null;
    },
  };
}
