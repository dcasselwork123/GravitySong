import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import type { AudioMeterSnapshot } from "../audio/engine";
import type { SceneArchetype, VisualConfig } from "../types/session";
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
  type InstancedBatchOptions,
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
import {
  createAtmosphericSkyMaterial,
  createErosionTerrainMaterial,
  createVolumetricBeamMaterial,
  createVolumetricFogPlaneMaterial,
  createWaveShaderMaterial,
} from "./shaders";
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

interface TunnelRingEntry {
  z: number;
  rotation: number;
}

interface MonolithEntry {
  batch: InstancedBatch;
  slot: number;
  x: number;
  z: number;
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
  let composer: EffectComposer | null = null;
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

  // Beat Saber environment root (ALWAYS visible) & legacy archetype centerpiece root
  let envRoot: THREE.Group | null = null;
  let archetypeRoot: THREE.Group | null = null;
  let keyLight: THREE.PointLight | null = null;
  let rimLight: THREE.PointLight | null = null;
  let fillLight: THREE.PointLight | null = null;
  let ambientLight: THREE.AmbientLight | null = null;

  // Beat Saber shaders & arena objects
  let skyMat: THREE.ShaderMaterial | null = null;
  let erosionMat: THREE.ShaderMaterial | null = null;
  let waveMat: THREE.ShaderMaterial | null = null;
  let volumetricFogMat: THREE.ShaderMaterial | null = null;
  let volumetricFogMesh: THREE.Mesh | null = null;
  let volumetricBeams: VolumetricBeamEntry[] = [];
  let saberPillars: SaberPillarEntry[] = [];
  let saberCoreBatch: InstancedBatch | null = null;
  let archRig: THREE.Group | null = null;
  let archNeonSides: InstancedBatch | null = null;
  let archNeonTops: InstancedBatch | null = null;
  let leftRailMat: THREE.MeshStandardMaterial | null = null;
  let rightRailMat: THREE.MeshStandardMaterial | null = null;
  let runwayMat: THREE.MeshPhysicalMaterial | null = null;

  // Archetype centerpiece objects
  let discoGroup: THREE.Group | null = null;
  let discoBall: THREE.Mesh | null = null;
  let discoRings: THREE.Mesh[] = [];

  let tunnelGroup: THREE.Group | null = null;
  let tunnelRingBatch: InstancedBatch | null = null;
  let tunnelRings: TunnelRingEntry[] = [];

  let horizonGroup: THREE.Group | null = null;
  let horizonSun: THREE.Mesh | null = null;

  let gridGroup: THREE.Group | null = null;
  let monoliths: MonolithEntry[] = [];

  let loungeGroup: THREE.Group | null = null;
  let loungeOrbs: THREE.Mesh[] = [];

  let particles: THREE.Points | null = null;
  let particleGeo: THREE.BufferGeometry | null = null;

  const disposableGeos: THREE.BufferGeometry[] = [];
  const disposableMats: THREE.Material[] = [];
  const instancedBatches: InstancedBatch[] = [];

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

  function addBatch(
    parent: THREE.Object3D,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    count: number,
    opts?: InstancedBatchOptions
  ): InstancedBatch {
    const batch = new InstancedBatch(geometry, material, count, opts);
    parent.add(batch.mesh);
    instancedBatches.push(batch);
    return batch;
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

    if (renderer) {
      const dpr = Math.min(window.devicePixelRatio || 1, cfg.maxPixelRatio);
      renderer.setPixelRatio(dpr);
      const w = window.innerWidth;
      const h = window.innerHeight;
      renderer.setSize(w, h, false);
      if (composer) {
        composer.setPixelRatio(dpr);
        composer.setSize(w, h);
      }
      if (bloomPass && cfg.useBloom) {
        const bw = Math.max(64, Math.floor(w * cfg.bloomScale));
        const bh = Math.max(64, Math.floor(h * cfg.bloomScale));
        bloomPass.resolution.set(bw, bh);
        bloomPass.setSize(bw, bh);
      }
    }

    if (scene) {
      scene.environment =
        cfg.usePmremEnv && envRenderTarget ? envRenderTarget.texture : null;
    }

    if (erosionMat?.uniforms.uOctaves) {
      erosionMat.uniforms.uOctaves.value = cfg.fbmOctaves;
    }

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

    if (!usingCustom) {
      if (discoGroup) {
        discoGroup.visible =
          archetype === "disco_ball" || archetype === "cosmic_nebula";
      }
      if (tunnelGroup) tunnelGroup.visible = archetype === "neon_tunnel";
      if (horizonGroup) horizonGroup.visible = archetype === "liquid_horizon";
      if (gridGroup) gridGroup.visible = archetype === "wireframe_grid";
      if (loungeGroup) loungeGroup.visible = archetype === "velvet_lounge";
    }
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

    ambientLight = new THREE.AmbientLight("#140d28", 0.35);
    scene.add(ambientLight);

    // Beat Saber dual-side key & rim lights (crimson left, cyan right, subtle UV underfill)
    keyLight = new THREE.PointLight(c0, 22, 58, 1.5);
    keyLight.position.set(-9, 6.5, 4);
    scene.add(keyLight);

    rimLight = new THREE.PointLight(c1, 22, 58, 1.5);
    rimLight.position.set(9, 6.5, 4);
    scene.add(rimLight);

    fillLight = new THREE.PointLight(c2, 12, 52, 1.6);
    fillLight.position.set(0, 2.5, -18);
    scene.add(fillLight);

    envRoot = new THREE.Group();
    scene.add(envRoot);

    archetypeRoot = new THREE.Group();
    scene.add(archetypeRoot);

    // A) ATMOSPHERIC SCATTERING SKY DOME (Rayleigh + Mie + Aurora + Stars)
    const skyGeo = trackGeo(new THREE.SphereGeometry(145, 32, 20));
    skyMat = trackMat(createAtmosphericSkyMaterial(c0, c1, c2));
    const skyDome = new THREE.Mesh(skyGeo, skyMat);
    envRoot.add(skyDome);

    // B) EROSION-NOISE FLANKING CANYON / MOUNTAIN TERRAIN
    const terrainGeo = trackGeo(new THREE.PlaneGeometry(132, 118, 92, 80));
    terrainGeo.rotateX(-Math.PI / 2);
    erosionMat = trackMat(createErosionTerrainMaterial(c0, c1, c2));
    const terrainMesh = new THREE.Mesh(terrainGeo, erosionMat);
    terrainMesh.position.set(0, -3.65, -28);
    envRoot.add(terrainMesh);

    // C) REFLECTIVE NEON ENERGY WAVE SURFACE (Multi-directional waves + beat shockwaves)
    const waveGeo = trackGeo(new THREE.PlaneGeometry(88, 86, 68, 68));
    waveGeo.rotateX(-Math.PI / 2);
    waveMat = trackMat(createWaveShaderMaterial(c0, c1, c2));
    const waveSurface = new THREE.Mesh(waveGeo, waveMat);
    waveSurface.position.set(0, -3.48, -12);
    envRoot.add(waveSurface);

    // D) PBR BEAT SABER STAGE ARCHITECTURE (Dark obsidian glossy runway, neon rails, arches, 24-band saber pillars)
    const runwayGeo = trackGeo(new THREE.BoxGeometry(6.2, 0.24, 68));
    runwayMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0x06060d,
        metalness: 0.92,
        roughness: 0.14,
        clearcoat: 1.0,
        clearcoatRoughness: 0.1,
        envMapIntensity: 0.42,
        emissive: c2,
        emissiveIntensity: 0.04,
      })
    );
    const runwayMesh = new THREE.Mesh(runwayGeo, runwayMat);
    runwayMesh.position.set(0, -3.44, -22);
    envRoot.add(runwayMesh);

    // Flanking glowing Beat Saber neon rails (left red, right electric cyan)
    const railGeo = trackGeo(new THREE.BoxGeometry(0.14, 0.18, 68));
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
    const leftRail = new THREE.Mesh(railGeo, leftRailMat);
    leftRail.position.set(-3.16, -3.28, -22);
    envRoot.add(leftRail);

    const rightRail = new THREE.Mesh(railGeo, rightRailMat);
    rightRail.position.set(3.16, -3.28, -22);
    envRoot.add(rightRail);

    // Framing PBR Metallic Monolith Arches receding down the corridor
    const archMetalMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x090812,
        metalness: 0.92,
        roughness: 0.2,
        envMapIntensity: 0.42,
      })
    );
    const archPillarGeo = trackGeo(new THREE.BoxGeometry(0.55, 8.6, 0.55));
    const archBeamGeo = trackGeo(new THREE.BoxGeometry(11.6, 0.5, 0.55));
    const archNeonSideGeo = trackGeo(new THREE.BoxGeometry(0.11, 8.2, 0.14));
    const archNeonTopGeo = trackGeo(new THREE.BoxGeometry(10.8, 0.11, 0.14));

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
    const archColumns = addBatch(archRig, archPillarGeo, archMetalMat, ARCH_COUNT * 2);
    const archBeams = addBatch(archRig, archBeamGeo, archMetalMat, ARCH_COUNT);
    archNeonSides = addBatch(archRig, archNeonSideGeo, archNeonMat, ARCH_COUNT * 2);
    archNeonTops = addBatch(archRig, archNeonTopGeo, archNeonMat, ARCH_COUNT);

    for (let i = 0; i < ARCH_COUNT; i++) {
      const z = -5 - i * ARCH_SPACING;
      const color = i % 2 === 0 ? c0 : c1;
      archColumns.setTransform(i * 2, -5.6, 0.8, z, -0.09);
      archColumns.setTransform(i * 2 + 1, 5.6, 0.8, z, 0.09);
      archBeams.setTransform(i, 0, 5.05, z);
      archNeonSides.setTransform(i * 2, -5.25, 0.8, z + 0.28, -0.09);
      archNeonSides.setTransform(i * 2 + 1, 5.25, 0.8, z + 0.28, 0.09);
      archNeonTops.setTransform(i, 0, 4.74, z + 0.28);
      archNeonSides.setColor(i * 2, color, 1.25);
      archNeonSides.setColor(i * 2 + 1, color, 1.25);
      archNeonTops.setColor(i, color, 1.25);
    }

    // 24 Beat Saber FFT Light-Bar Pillars flanking the corridor (12 left red, 12 right cyan)
    saberPillars = [];
    const saberBaseGeo = trackGeo(new THREE.BoxGeometry(0.42, 0.28, 0.42));
    const saberCoreGeo = trackGeo(new THREE.BoxGeometry(0.16, 1.0, 0.16));
    saberCoreGeo.translate(0, 0.5, 0); // scale upward cleanly from base

    const saberCoreMat = trackMat(
      enableInstancedEmissive(
        new THREE.MeshStandardMaterial({
          color: 0x14141f,
          metalness: 0.5,
          roughness: 0.18,
        })
      )
    );
    const saberBases = addBatch(envRoot, saberBaseGeo, archMetalMat, 24);
    saberCoreBatch = addBatch(envRoot, saberCoreGeo, saberCoreMat, 24, { dynamic: true });

    for (let i = 0; i < 24; i++) {
      const side: "left" | "right" = i % 2 === 0 ? "left" : "right";
      const rank = Math.floor(i / 2); // 0..11 along corridor
      const x = side === "left" ? -4.15 - (rank % 2) * 0.45 : 4.15 + (rank % 2) * 0.45;
      const z = 4.5 - rank * 3.8;

      const height = 1.4;
      saberBases.setTransform(i, x, -3.32, z);
      saberCoreBatch.setTransform(i, x, -3.18, z, 0, 1, height, 1);
      saberCoreBatch.setColor(i, side === "left" ? c0 : c1, 1.35);
      saberPillars.push({ x, z, height, bandIndex: i, side });
    }

    // E) VOLUMETRIC LIGHTING: Sleek Flanking Laser Beam Cones + Subtle Volumetric Fog Plane
    volumetricBeams = [];
    const beamGeo = trackGeo(new THREE.ConeGeometry(1.15, 28, 20, 1, true));
    // Shift cone so emitter apex sits at pivot origin and projects downward along flanks
    beamGeo.translate(0, -14.0, 0);

    for (let i = 0; i < 12; i++) {
      const side: "left" | "right" = i % 2 === 0 ? "left" : "right";
      const pairIdx = Math.floor(i / 2);
      const pivot = new THREE.Group();
      const x = side === "left" ? -8.2 - pairIdx * 1.45 : 8.2 + pairIdx * 1.45;
      const y = 8.2 + (pairIdx % 2) * 1.6;
      const z = -3.0 - pairIdx * 7.8;
      pivot.position.set(x, y, z);

      const bMat = trackMat(createVolumetricBeamMaterial(side === "left" ? c0 : c1));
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
    const fogPlaneGeo = trackGeo(new THREE.PlaneGeometry(82, 38));
    volumetricFogMat = trackMat(createVolumetricFogPlaneMaterial(c0, c1, c2));
    volumetricFogMesh = new THREE.Mesh(fogPlaneGeo, volumetricFogMat);
    volumetricFogMesh.position.set(0, 7.2, -56);
    envRoot.add(volumetricFogMesh);

    // 1. DISCO BALL / NEBULA FOCAL CENTERPIECE (PBR chrome + neon orbital rings)
    discoGroup = new THREE.Group();
    const ballGeo = trackGeo(new THREE.IcosahedronGeometry(1.75, 3));
    const ballMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0x1c1c2e,
        metalness: 0.96,
        roughness: 0.08,
        clearcoat: 1.0,
        envMapIntensity: 0.5,
        flatShading: true,
        emissive: c2,
        emissiveIntensity: 0.18,
      })
    );
    discoBall = new THREE.Mesh(ballGeo, ballMat);
    discoBall.position.set(0, 1.35, -3.5);
    discoGroup.add(discoBall);

    discoRings = [];
    for (let i = 0; i < 3; i++) {
      const rGeo = trackGeo(new THREE.TorusGeometry(2.65 + i * 0.78, 0.042, 12, 84));
      const rMat = trackMat(
        new THREE.MeshBasicMaterial({
          color: i === 0 ? c0 : i === 1 ? c1 : c2,
          transparent: true,
          opacity: 0.75,
          blending: THREE.AdditiveBlending,
        })
      );
      const ring = new THREE.Mesh(rGeo, rMat);
      ring.position.set(0, 1.35, -3.5);
      ring.rotation.x = Math.PI * 0.35 + i * 0.4;
      ring.rotation.y = i * 0.7;
      discoGroup.add(ring);
      discoRings.push(ring);
    }
    archetypeRoot.add(discoGroup);

    // 2. NEON TUNNEL FOCAL RINGS
    tunnelGroup = new THREE.Group();
    tunnelRings = [];
    const tRingGeo = trackGeo(new THREE.TorusGeometry(4.8, 0.075, 10, 48));
    const tunnelMat = trackMat(
      new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        // Instances are not depth-sorted, so depth writes would hide rings drawn later
        depthWrite: false,
      })
    );
    tunnelRingBatch = addBatch(tunnelGroup, tRingGeo, tunnelMat, 16, { dynamic: true });
    for (let i = 0; i < 16; i++) {
      const ring = { z: -i * 3.4 + 4, rotation: i * 0.25 };
      tunnelRingBatch.setTransform(i, 0, 1, ring.z, ring.rotation);
      tunnelRingBatch.setColor(i, i % 2 === 0 ? c0 : c1);
      tunnelRings.push(ring);
    }
    archetypeRoot.add(tunnelGroup);

    // 3. LIQUID HORIZON SUN
    horizonGroup = new THREE.Group();
    const sunGeo = trackGeo(new THREE.SphereGeometry(4.4, 32, 32));
    const sunMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: c0,
        transparent: true,
        opacity: 0.9,
      })
    );
    horizonSun = new THREE.Mesh(sunGeo, sunMat);
    horizonSun.position.set(0, 3.6, -34);
    horizonGroup.add(horizonSun);
    archetypeRoot.add(horizonGroup);

    // 4. WIREFRAME MONOLITHS
    gridGroup = new THREE.Group();
    monoliths = [];
    const boxGeo = trackGeo(new THREE.BoxGeometry(0.95, 1, 0.95));
    const monolithMat = (wireframe: boolean) =>
      trackMat(
        enableInstancedEmissive(
          new THREE.MeshStandardMaterial({
            color: 0x100820,
            wireframe,
            metalness: 0.88,
            roughness: 0.18,
          })
        )
      );
    const wireBatch = addBatch(gridGroup, boxGeo, monolithMat(true), 6, { dynamic: true });
    const solidBatch = addBatch(gridGroup, boxGeo, monolithMat(false), 10, { dynamic: true });
    let wireSlot = 0;
    let solidSlot = 0;
    for (let i = 0; i < 16; i++) {
      const isWire = i % 3 === 0;
      const batch = isWire ? wireBatch : solidBatch;
      const slot = isWire ? wireSlot++ : solidSlot++;
      const angle = (i / 16) * Math.PI * 2;
      const radius = 6.2 + (i % 2) * 2.2;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius - 6;
      batch.setTransform(slot, x, -2.6, z);
      batch.setColor(slot, i % 2 === 0 ? c0 : c1, 1.05);
      monoliths.push({ batch, slot, x, z });
    }
    archetypeRoot.add(gridGroup);

    // 5. VELVET LOUNGE ORBS
    loungeGroup = new THREE.Group();
    loungeOrbs = [];
    const orbGeo = trackGeo(new THREE.SphereGeometry(0.85, 24, 24));
    for (let i = 0; i < 10; i++) {
      const mat = trackMat(
        new THREE.MeshPhysicalMaterial({
          color: i % 3 === 0 ? c0 : i % 3 === 1 ? c1 : c2,
          emissive: i % 2 === 0 ? c0 : c1,
          emissiveIntensity: 0.55,
          roughness: 0.1,
          metalness: 0.45,
          clearcoat: 1.0,
          transparent: true,
          opacity: 0.88,
        })
      );
      const orb = new THREE.Mesh(orbGeo, mat);
      const angle = (i / 10) * Math.PI * 2;
      orb.position.set(
        Math.cos(angle) * 5.2,
        1.2 + Math.sin(i * 1.3) * 1.8,
        Math.sin(angle) * 4.5 - 4
      );
      loungeGroup.add(orb);
      loungeOrbs.push(orb);
    }
    archetypeRoot.add(loungeGroup);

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
        target: cfg.useBloom && composer ? composer.renderTarget1 : null,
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
    if (!renderer || !scene || !camera) return;
    const cfg = quality.getTierConfig();

    if (useLightweight || !cfg.useBloom || !composer) {
      // Skip EffectComposer / bloom and volumetric layers when lightweight
      if (useLightweight) {
        if (volumetricFogMesh) volumetricFogMesh.visible = false;
        for (const b of volumetricBeams) b.pivot.visible = false;
      }
      renderer.render(scene, camera);
      if (useLightweight) {
        // Restore visibility according to active tier for next visible frame
        if (volumetricFogMesh) volumetricFogMesh.visible = cfg.useVolumetricFogLayer;
        volumetricBeams.forEach((entry, idx) => {
          entry.pivot.visible =
            cfg.useVolumetricShafts && idx < cfg.volumetricShaftCount;
        });
      }
    } else {
      composer.render();
    }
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

    renderer.toneMappingExposure = Math.min(
      0.94,
      0.85 + kick * 0.05 * intensity + combinedPulse * 0.04
    );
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

    // Dynamic dual-color Beat Saber lighting (moderate intensities for rich reflections without whiteout)
    const lightBoost = softLimit(
      1 + kick * 0.55 * intensity + combinedPulse * 0.45,
      1.4,
      2
    );
    if (keyLight) {
      keyLight.color.copy(c0);
      keyLight.intensity = 18 * lightBoost;
      keyLight.position.x = -8.5 + Math.sin(t * 0.5) * 1.8;
      keyLight.position.z = 3.5 + Math.cos(t * 0.5) * 3.0;
    }
    if (rimLight) {
      rimLight.color.copy(c1);
      rimLight.intensity = 18 * (1 + high * 0.5 + mid * 0.25 + combinedPulse * 0.4);
      rimLight.position.x = 8.5 - Math.sin(t * 0.5) * 1.8;
      rimLight.position.z = 3.5 - Math.cos(t * 0.5) * 3.0;
    }
    if (fillLight) {
      fillLight.color.copy(c2);
      fillLight.intensity = 11 * (1 + low * 0.5 + typoFb.impulse * 0.35);
    }

    // Always animate the persistent Beat Saber environment (sky, erosion canyon, waves, PBR stage, volumetric lasers)
    // Update Atmospheric Scattering Sky Dome uniforms
    if (skyMat) {
      skyMat.uniforms.uTime!.value = t;
      (skyMat.uniforms.uColorA!.value as THREE.Color).copy(c0);
      (skyMat.uniforms.uColorB!.value as THREE.Color).copy(c1);
      (skyMat.uniforms.uColorC!.value as THREE.Color).copy(c2);
      skyMat.uniforms.uEnergy!.value = energy;
      skyMat.uniforms.uMid!.value = mid;
      skyMat.uniforms.uHigh!.value = high;
      skyMat.uniforms.uKick!.value = kick;
      skyMat.uniforms.uPulse!.value = combinedPulse;
    }

    // Update Erosion-Noise Canyon Terrain uniforms
    if (erosionMat) {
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
      if (scene.fog instanceof THREE.FogExp2) {
        erosionMat.uniforms.uFogDensity!.value = scene.fog.density;
      }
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

    if (archRig && archNeonSides && archNeonTops) {
      archRig.position.z = (t * (4.5 + (meter.bpm / 120) * 3.5)) % ARCH_SPACING;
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
        archNeonSides.setColor(i * 2, color, glow);
        archNeonSides.setColor(i * 2 + 1, color, glow);
        archNeonTops.setColor(i, color, glow);
      }
    }

    // Update 24-band Beat Saber FFT Light-Bar Pillars (1.1–1.8 emissive range for crisp neon)
    const saberFollow = dampFactor(26, dt);
    for (let i = 0; i < saberPillars.length; i++) {
      const p = saberPillars[i]!;
      const bandVal = meter.bands[p.bandIndex] ?? 0;
      const idleWave = 0.18 + 0.12 * Math.sin(t * 2.4 + i * 0.45);
      const val = Math.max(idleWave, bandVal);
      const targetH = 0.8 + val * (5.6 * intensity) + kick * 0.85;
      p.height += (targetH - p.height) * saberFollow;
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
        beam.mat.uniforms.uTime!.value = t;
        const reactive = isRed
          ? 0.12 + kick * 0.16 + low * 0.04
          : 0.12 + high * 0.14 + mid * 0.06;
        beam.mat.uniforms.uIntensity!.value = Math.min(
          0.32,
          reactive + combinedPulse * 0.06
        );
      }

      if (volumetricFogMesh?.visible && volumetricFogMat) {
        volumetricFogMat.uniforms.uTime!.value = t;
        (volumetricFogMat.uniforms.uColorA!.value as THREE.Color).copy(c0);
        (volumetricFogMat.uniforms.uColorB!.value as THREE.Color).copy(c1);
        (volumetricFogMat.uniforms.uColorC!.value as THREE.Color).copy(c2);
        volumetricFogMat.uniforms.uEnergy!.value = energy;
        volumetricFogMat.uniforms.uMid!.value = mid;
        volumetricFogMat.uniforms.uKick!.value = kick;
        volumetricFogMat.uniforms.uPulse!.value = combinedPulse;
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

    // Archetype focal animations
    if (discoBall && discoGroup?.visible) {
      const isNebula = targetConfig.archetype === "cosmic_nebula";
      discoBall.rotation.y = t * (0.48 + energy * 0.95);
      discoBall.rotation.x = Math.sin(t * 0.35) * 0.2;
      const scale =
        (isNebula ? 0.68 : 1) + kick * 0.16 * intensity + transitionPulse * 0.22;
      discoBall.scale.setScalar(scale);
      const bMat = discoBall.material as THREE.MeshPhysicalMaterial;
      bMat.emissive.copy(c2);
      bMat.emissiveIntensity = 0.18 + energy * 0.38 + transitionPulse * 0.4;

      discoRings.forEach((ring, i) => {
        ring.rotation.z = t * (0.28 + i * 0.14) * (i % 2 === 0 ? 1 : -1);
        ring.rotation.x = Math.PI * 0.35 + Math.sin(t * 0.5 + i) * 0.4;
        ring.scale.setScalar(1 + mid * 0.22 + kick * 0.1);
        const rMat = ring.material as THREE.MeshBasicMaterial;
        rMat.color.copy(i === 0 ? c0 : i === 1 ? c1 : c2);
        rMat.opacity = 0.42 + energy * 0.52;
      });
    }

    if (tunnelGroup?.visible && tunnelRingBatch) {
      const frames60 = dt * 60;
      const speed = (0.28 + (meter.bpm / 120) * 0.25 + kick * 0.45) * frames60;
      const ringScale = 1 + kick * 0.14;
      for (let i = 0; i < tunnelRings.length; i++) {
        const ring = tunnelRings[i]!;
        ring.z += speed;
        if (ring.z > 8) ring.z -= 16 * 3.4;
        ring.rotation += 0.008 * frames60 * (i % 2 === 0 ? 1 : -1);
        tunnelRingBatch.setTransform(i, 0, 1, ring.z, ring.rotation, ringScale);
        tunnelRingBatch.setColor(i, i % 2 === 0 ? c0 : c1);
      }
    }

    if (horizonGroup?.visible && horizonSun) {
      horizonSun.scale.setScalar(1 + kick * 0.22 + combinedPulse * 0.12);
      (horizonSun.material as THREE.MeshBasicMaterial).color.copy(c0);
    }

    if (gridGroup?.visible) {
      monoliths.forEach(({ batch, slot, x, z }, i) => {
        const band = i % 3 === 0 ? low : i % 3 === 1 ? mid : high;
        const h = Math.max(
          0.5,
          1.2 + band * 7.2 * intensity + Math.sin(t * 2 + i) * 0.4
        );
        batch.setTransform(slot, x, -3.4 + h * 0.5, z, 0, 1, h, 1);
        batch.setColor(slot, i % 2 === 0 ? c0 : c1, 0.55 + band * 1.5);
      });
    }

    if (loungeGroup?.visible) {
      loungeOrbs.forEach((orb, i) => {
        const angle = (i / loungeOrbs.length) * Math.PI * 2 + t * 0.24;
        const r = 4.6 + Math.sin(t * 0.7 + i) * 1.2 + kick * 0.75;
        orb.position.set(
          Math.cos(angle) * r,
          1.1 + Math.sin(t * 0.9 + i * 1.3) * 1.8,
          Math.sin(angle) * r - 4
        );
        orb.scale.setScalar(0.85 + mid * 0.55 + kick * 0.25);
        const mat = orb.material as THREE.MeshPhysicalMaterial;
        mat.color.copy(i % 3 === 0 ? c0 : i % 3 === 1 ? c1 : c2);
        mat.emissive.copy(i % 2 === 0 ? c0 : c1);
      });
    }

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
        antialias: true,
        preserveDrawingBuffer: true,
        powerPreference: "high-performance",
      });
      renderer.setPixelRatio(
        Math.min(window.devicePixelRatio || 1, quality.getTierConfig().maxPixelRatio)
      );
      renderer.setSize(window.innerWidth, window.innerHeight, false);
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 0.85;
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

        // ACESFilmicToneMapping + UnrealBloomPass + OutputPass for crisp Beat Saber neon contrast
        composer = new EffectComposer(renderer);
        composer.addPass(new RenderPass(scene, camera));
        bloomPass = new UnrealBloomPass(
          new THREE.Vector2(window.innerWidth, window.innerHeight),
          0.28,
          0.32,
          0.75
        );
        composer.addPass(bloomPass);
        composer.addPass(new OutputPass());
        gradingPass = new ColorGradingPass();
        composer.addPass(gradingPass);
        applyQualityTier(true);

        // Pay shader compile/link and upload costs here rather than in the first animated frames
        warmUpActiveTier(true);
        renderFrame(false);
      }

      (window as unknown as Record<string, unknown>).__discoStage = {
        setQuality: setQualityMode,
        getStats: getQualityStats,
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
      gradingPass?.dispose();
      gradingPass = null;
      composer?.dispose();
      composer = null;
      bloomPass = null;
      envRenderTarget?.dispose();
      envRenderTarget = null;
      pmremGenerator?.dispose();
      pmremGenerator = null;
      for (const b of instancedBatches) b.dispose();
      instancedBatches.length = 0;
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
