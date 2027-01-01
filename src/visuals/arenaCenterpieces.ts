import * as THREE from "three";
import type { SceneArchetype } from "../types/session";
import {
  SpringScalar,
  damp,
  type ArenaGeometryKey,
  type ArenaGeometryLibrary,
} from "./arenaGeometry";
import {
  createNeonGlowMaterial,
  driveNeonGlow,
  neonIntensity,
  type PbrMaterialKit,
} from "./pbrMaterials";
import type { InstancedBatch } from "./perfOptimizer";

export type Palette = readonly [THREE.Color, THREE.Color, THREE.Color];

export interface CenterpieceFrame {
  t: number;
  dt: number;
  kick: number;
  low: number;
  mid: number;
  high: number;
  energy: number;
  intensity: number;
  pulse: number;
  bpm: number;
  /** Whether the scene renders into a float target, so glows may exceed 1. */
  hdr: boolean;
}

const GATE_COUNT = 16;
const GATE_SPACING = 3.4;
const GATE_NEAR_Z = 8;
const PILLAR_COUNT = 16;
const ORB_COUNT = 10;
const SUN_RADIUS = 6.4;
const SUN_QUAD_SCALE = 2.2;

interface Gyro {
  group: THREE.Group;
  glowMat: THREE.MeshBasicMaterial;
}

interface Gate {
  frames: InstancedBatch;
  cores: InstancedBatch;
  slot: number;
  z: number;
  rotation: number;
}

function createMirrorTileMaterial(shimmer: { value: number }, time: { value: number }) {
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xb4b8cc,
    metalness: 1,
    roughness: 0.1,
    clearcoat: 1,
    clearcoatRoughness: 0.05,
    envMapIntensity: 1.1,
    vertexColors: true,
    emissiveIntensity: 0.06,
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uShimmer = shimmer;
    shader.uniforms.uTime = time;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aTile;\nvarying float vTile;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvTile = aTile;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform float uShimmer;\nuniform float uTime;\nvarying float vTile;"
      )
      .replace(
        "#include <emissivemap_fragment>",
        /* glsl */ `#include <emissivemap_fragment>
        float glint = pow(0.5 + 0.5 * sin(uTime * (1.2 + vTile * 2.4) + vTile * 80.0), 22.0);
        totalEmissiveRadiance *= vColor;
        totalEmissiveRadiance += emissive * glint * uShimmer * smoothstep(0.4, 1.0, vColor.r);`
      );
  };
  mat.customProgramCacheKey = () => "arena-mirror-tiles";
  return mat;
}

/** Thin-shell glass: clear when viewed face-on, opaque and iridescent toward the silhouette. */
function createGlassMaterial(): THREE.MeshPhysicalMaterial {
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    metalness: 0.15,
    roughness: 0.05,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
    iridescence: 1,
    iridescenceIOR: 1.45,
    envMapIntensity: 1.2,
    transparent: true,
    depthWrite: false,
  });
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <opaque_fragment>",
      /* glsl */ `
      float glassRim = pow(1.0 - clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0), 2.4);
      outgoingLight += diffuseColor.rgb * glassRim * 0.55;
      diffuseColor.a = mix(0.14, 0.85, glassRim);
      #include <opaque_fragment>`
    );
  };
  mat.customProgramCacheKey = () => "arena-glass-orb";
  return mat;
}

/** Synthwave sun and corona on one quad; analytic edges stay sharp at any resolution. */
export function createSynthSunMaterial(
  colorA: THREE.Color,
  colorC: THREE.Color
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uBeat: { value: 0 },
      uColorA: { value: colorA.clone() },
      uColorC: { value: colorC.clone() },
    },
    vertexShader: /* glsl */ `
      varying vec2 vPos;
      void main() {
        vPos = position.xy * ${SUN_QUAD_SCALE.toFixed(1)};
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uBeat;
      uniform vec3 uColorA;
      uniform vec3 uColorC;
      varying vec2 vPos;

      void main() {
        float r = length(vPos);
        float edge = fwidth(r);
        float disc = 1.0 - smoothstep(1.0 - edge, 1.0 + edge, r);

        // Scanline gaps open from the middle of the disc and widen toward the bottom
        float depth = clamp((0.28 - vPos.y) / 1.28, 0.0, 1.0);
        float coord = (0.28 - vPos.y) * 6.5;
        float aa = fwidth(coord);
        float gapHalf = mix(0.04, 0.34, depth);
        float d = abs(fract(coord - uTime * 0.22) - 0.5);
        float gap = (1.0 - smoothstep(gapHalf - aa, gapHalf + aa, d)) * smoothstep(0.0, 0.08, depth);
        float body = disc * (1.0 - gap);

        vec3 top = mix(uColorA, vec3(1.0, 0.80, 0.34), 0.62);
        vec3 bottom = mix(uColorA, uColorC, 0.45);
        vec3 sun = mix(bottom, top, smoothstep(-0.85, 0.8, vPos.y)) * (1.0 + uBeat * 0.2);
        sun += uColorA * smoothstep(0.86, 1.0, r) * 0.25;

        float halo = exp(-max(r - 1.0, 0.0) * 3.4) * (1.0 - smoothstep(1.15, ${SUN_QUAD_SCALE.toFixed(1)}, r));
        vec3 corona = mix(uColorC, uColorA, halo) * halo * (0.34 + uBeat * 0.16) * (1.0 - body);
        // Sub-LSB noise hides 8-bit banding in the wide, dim falloff
        corona += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0 * halo;

        gl_FragColor = vec4(max(sun * body + corona, 0.0), body);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

/** Builds and animates the focal centerpiece for every built-in archetype. */
export class ArchetypeCenterpieces {
  public readonly group = new THREE.Group();

  private readonly materials: THREE.Material[] = [];
  private readonly frameMat: THREE.MeshPhysicalMaterial;

  private readonly discoGroup = new THREE.Group();
  private readonly ball: THREE.Mesh;
  private readonly ballMat: THREE.MeshPhysicalMaterial;
  private readonly shimmer = { value: 0.6 };
  private readonly shimmerTime = { value: 0 };
  private readonly gyros: Gyro[] = [];
  private ballAngle = 0;
  private isNebula = false;

  private readonly tunnelGroup = new THREE.Group();
  private readonly gates: Gate[] = [];

  private readonly horizonGroup = new THREE.Group();
  private readonly sun: THREE.Mesh;
  private readonly sunMat: THREE.ShaderMaterial;

  private readonly gridGroup = new THREE.Group();
  private readonly pillarBodies: THREE.InstancedMesh;
  private readonly pillarChannels: THREE.InstancedMesh;
  private readonly pillarCaps: THREE.InstancedMesh;
  private readonly pillarTrims: THREE.InstancedMesh;
  private readonly pillarSprings: SpringScalar[] = [];
  private readonly pillarGlow: number[] = [];

  private readonly loungeGroup = new THREE.Group();
  private readonly orbShells: THREE.InstancedMesh;
  private readonly orbCores: THREE.InstancedMesh;
  private readonly ribbons: THREE.Mesh[] = [];

  private readonly matrix = new THREE.Matrix4();
  private readonly color = new THREE.Color();

  constructor(
    private readonly library: ArenaGeometryLibrary,
    kit: PbrMaterialKit,
    private readonly palette: Palette
  ) {
    this.frameMat = kit.createSurface("steel", { color: 0x777d94 });

    this.ballMat = kit.adopt(
      this.track(createMirrorTileMaterial(this.shimmer, this.shimmerTime))
    );
    this.ball = library.mesh("mirrorBall", this.ballMat);
    this.buildDisco();

    this.buildTunnel();

    this.sunMat = this.track(createSynthSunMaterial(palette[0], palette[2]));
    this.sun = library.mesh("sunQuad", this.sunMat);
    this.sun.position.set(0, 4.8, -34);
    this.horizonGroup.add(this.sun);

    const pillarGlowMat = this.glowMaterial();
    this.pillarBodies = library.instanced(
      "pillarBody",
      kit.createSurface("monolith"),
      PILLAR_COUNT
    );
    this.pillarChannels = library.instanced("pillarChannel", pillarGlowMat, PILLAR_COUNT);
    this.pillarCaps = library.instanced("pillarCap", this.frameMat, PILLAR_COUNT);
    this.pillarTrims = library.instanced("pillarTrim", pillarGlowMat, PILLAR_COUNT);
    this.gridGroup.add(
      this.pillarBodies,
      this.pillarChannels,
      this.pillarCaps,
      this.pillarTrims
    );
    for (let i = 0; i < PILLAR_COUNT; i++) {
      this.pillarSprings.push(new SpringScalar(1.2));
      this.pillarGlow.push(0);
    }

    this.orbCores = library.instanced("orbCore", this.glowMaterial(), ORB_COUNT);
    this.orbShells = library.instanced(
      "orbShell",
      kit.adopt(this.track(createGlassMaterial())),
      ORB_COUNT
    );
    this.orbShells.renderOrder = 1;
    this.loungeGroup.add(this.orbCores, this.orbShells);
    this.buildRibbons();

    // Instance colours must exist before the first compile or the shader omits them.
    for (const mesh of [this.pillarChannels, this.pillarTrims, this.orbCores, this.orbShells]) {
      for (let i = 0; i < mesh.count; i++) mesh.setColorAt(i, palette[i % 2]!);
    }

    this.group.add(
      this.discoGroup,
      this.tunnelGroup,
      this.horizonGroup,
      this.gridGroup,
      this.loungeGroup
    );
  }

  public setArchetype(archetype: SceneArchetype): void {
    this.isNebula = archetype === "cosmic_nebula";
    this.discoGroup.visible = archetype === "disco_ball" || this.isNebula;
    this.tunnelGroup.visible = archetype === "neon_tunnel";
    this.horizonGroup.visible = archetype === "liquid_horizon";
    this.gridGroup.visible = archetype === "wireframe_grid";
    this.loungeGroup.visible = archetype === "velvet_lounge";
  }

  public update(frame: CenterpieceFrame): void {
    if (this.discoGroup.visible) this.updateDisco(frame);
    if (this.tunnelGroup.visible) this.updateTunnel(frame);
    if (this.horizonGroup.visible) this.updateHorizon(frame);
    if (this.gridGroup.visible) this.updateGrid(frame);
    if (this.loungeGroup.visible) this.updateLounge(frame);
  }

  /** Geometries and lit surfaces belong to the shared library and kit, and are released there. */
  public dispose(): void {
    for (const mat of this.materials) mat.dispose();
    this.materials.length = 0;
    this.group.removeFromParent();
    this.group.clear();
  }

  private track<T extends THREE.Material>(mat: T): T {
    this.materials.push(mat);
    return mat;
  }

  private glowMaterial(): THREE.MeshBasicMaterial {
    return this.track(new THREE.MeshBasicMaterial({ toneMapped: false }));
  }

  private buildDisco(): void {
    this.discoGroup.position.set(0, 1.35, -3.5);
    this.discoGroup.add(this.ball);
    for (let i = 0; i < 3; i++) {
      const group = new THREE.Group();
      const glowMat = this.glowMaterial();
      group.add(
        this.library.mesh(`gyroFrame${i}` as ArenaGeometryKey, this.frameMat),
        this.library.mesh(`gyroGlow${i}` as ArenaGeometryKey, glowMat)
      );
      group.rotation.set(Math.PI * 0.35 + i * 0.4, i * 0.7, 0);
      this.discoGroup.add(group);
      this.gyros.push({ group, glowMat });
    }
  }

  private buildTunnel(): void {
    const glowMat = this.glowMaterial();
    const shapes = (["gateHex", "gateCircle"] as const).map((shape) => ({
      frames: this.library.batch(`${shape}Frame`, this.frameMat, GATE_COUNT / 2),
      cores: this.library.batch(`${shape}Core`, glowMat, GATE_COUNT / 2),
    }));
    for (const { frames, cores } of shapes) this.tunnelGroup.add(frames.mesh, cores.mesh);
    for (let i = 0; i < GATE_COUNT; i++) {
      const gate: Gate = {
        ...shapes[i % 2]!,
        slot: Math.floor(i / 2),
        z: -i * GATE_SPACING + 4,
        rotation: i * 0.25,
      };
      gate.cores.setColor(gate.slot, this.palette[i % 2]!);
      this.gates.push(gate);
    }
  }

  private buildRibbons(): void {
    for (let i = 0; i < 3; i++) {
      const mat = this.track(createNeonGlowMaterial(this.palette[i]!, 0.7));
      mat.vertexColors = true;
      mat.side = THREE.DoubleSide;
      mat.depthWrite = false;
      const ribbon = this.library.mesh(`ribbon${i}` as ArenaGeometryKey, mat);
      ribbon.position.set(0, 1.1, -4);
      this.loungeGroup.add(ribbon);
      this.ribbons.push(ribbon);
    }
  }

  private updateDisco(f: CenterpieceFrame): void {
    this.ballAngle += f.dt * (0.32 + f.energy * 0.5);
    this.ball.rotation.set(Math.sin(f.t * 0.35) * 0.14, this.ballAngle, 0);
    this.ball.scale.setScalar(
      (this.isNebula ? 0.68 : 1) + f.kick * 0.07 * f.intensity + f.pulse * 0.1
    );
    this.ballMat.emissive.copy(this.palette[2]).lerp(this.palette[1], 0.35);
    this.ballMat.emissiveIntensity = 0.06 + f.energy * 0.1 + f.pulse * 0.15;
    this.shimmer.value = 3.5 + f.high * 4 + f.kick * 2.5;
    this.shimmerTime.value = f.t;

    this.gyros.forEach(({ group, glowMat }, i) => {
      group.rotation.z = f.t * (0.28 + i * 0.14) * (i % 2 === 0 ? 1 : -1);
      group.rotation.x = Math.PI * 0.35 + i * 0.4 + Math.sin(f.t * 0.5 + i) * 0.4;
      group.scale.setScalar(1 + f.mid * 0.08 + f.kick * 0.05);
      driveNeonGlow(glowMat, this.palette[i]!, 1 + f.energy * 0.45 + f.kick * 0.3, f.hdr);
    });
  }

  private updateTunnel(f: CenterpieceFrame): void {
    const length = GATE_COUNT * GATE_SPACING;
    const travel = (16.8 + (f.bpm / 120) * 15 + f.kick * 14) * f.dt;
    this.gates.forEach((gate, i) => {
      gate.z += travel;
      if (gate.z > GATE_NEAR_Z) gate.z -= length;
      gate.rotation += 0.48 * f.dt * (i % 2 === 0 ? 1 : -1);
      // Gates grow in at the far end instead of popping into view after recycling.
      const appear = THREE.MathUtils.smoothstep(
        gate.z,
        GATE_NEAR_Z - length,
        GATE_NEAR_Z - length + 9
      );
      const scale = Math.max(0.001, appear) * (1 + f.kick * 0.05);
      gate.frames.setTransform(gate.slot, 0, 1, gate.z, gate.rotation, scale);
      gate.cores.setTransform(gate.slot, 0, 1, gate.z, gate.rotation, scale);
      const color = this.palette[i % 2]!;
      const drive = 1.1 + f.kick * 0.55 + f.high * 0.2;
      gate.cores.setColor(gate.slot, color, neonIntensity(color, drive, f.hdr));
    });
  }

  private updateHorizon(f: CenterpieceFrame): void {
    this.sun.scale.setScalar(
      SUN_RADIUS * SUN_QUAD_SCALE * (1 + f.kick * 0.06 + f.pulse * 0.05)
    );
    this.sunMat.uniforms.uTime!.value = f.t;
    this.sunMat.uniforms.uBeat!.value = Math.min(1, f.kick * 0.8 + f.pulse * 0.4);
    (this.sunMat.uniforms.uColorA!.value as THREE.Color).copy(this.palette[0]);
    (this.sunMat.uniforms.uColorC!.value as THREE.Color).copy(this.palette[2]);
  }

  private updateGrid(f: CenterpieceFrame): void {
    const floorY = -3.4;
    for (let i = 0; i < PILLAR_COUNT; i++) {
      const band = i % 3 === 0 ? f.low : i % 3 === 1 ? f.mid : f.high;
      const target = 1.2 + band * 7.2 * f.intensity + Math.sin(f.t * 1.4 + i) * 0.3;
      const height = Math.max(0.5, this.pillarSprings[i]!.update(target, f.dt));
      const angle = (i / PILLAR_COUNT) * Math.PI * 2;
      const radius = 6.2 + (i % 2) * 2.2;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius - 6;

      this.matrix.makeScale(1, height, 1).setPosition(x, floorY, z);
      this.pillarBodies.setMatrixAt(i, this.matrix);
      this.pillarChannels.setMatrixAt(i, this.matrix);
      this.matrix.makeTranslation(x, floorY + height, z);
      this.pillarCaps.setMatrixAt(i, this.matrix);
      this.pillarTrims.setMatrixAt(i, this.matrix);

      this.pillarGlow[i] = damp(this.pillarGlow[i]!, band, band > this.pillarGlow[i]! ? 30 : 6, f.dt);
      const glow = this.palette[i % 2]!;
      this.color
        .copy(glow)
        .multiplyScalar(neonIntensity(glow, 0.85 + this.pillarGlow[i]! * 0.9, f.hdr));
      this.pillarChannels.setColorAt(i, this.color);
      this.pillarTrims.setColorAt(i, this.color);
    }
    for (const mesh of [this.pillarBodies, this.pillarChannels, this.pillarCaps, this.pillarTrims]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  private updateLounge(f: CenterpieceFrame): void {
    for (let i = 0; i < ORB_COUNT; i++) {
      const angle = (i / ORB_COUNT) * Math.PI * 2 + f.t * 0.24;
      const r = 4.6 + Math.sin(f.t * 0.7 + i) * 1.2 + f.kick * 0.3;
      const scale = 0.85 + f.mid * 0.3 + f.kick * 0.1;
      const x = Math.cos(angle) * r;
      const y = 1.1 + Math.sin(f.t * 0.9 + i * 1.3) * 1.8;
      const z = Math.sin(angle) * r - 4;
      this.matrix.makeScale(scale, scale, scale).setPosition(x, y, z);
      this.orbShells.setMatrixAt(i, this.matrix);
      this.orbCores.setMatrixAt(i, this.matrix);
      this.orbShells.setColorAt(i, this.palette[i % 3]!);
      const core = this.palette[i % 2]!;
      this.color
        .copy(core)
        .multiplyScalar(neonIntensity(core, 1 + f.energy * 0.4 + f.kick * 0.4, f.hdr));
      this.orbCores.setColorAt(i, this.color);
    }
    for (const mesh of [this.orbShells, this.orbCores]) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    }
    this.ribbons.forEach((ribbon, i) => {
      const dir = i % 2 === 0 ? 1 : -1;
      ribbon.rotation.set(
        0.18 * dir + Math.sin(f.t * 0.3 + i) * 0.12,
        f.t * (0.35 - i * 0.07) * dir,
        Math.cos(f.t * 0.24 + i * 2) * 0.14
      );
      driveNeonGlow(
        ribbon.material as THREE.MeshBasicMaterial,
        this.palette[i]!,
        0.8 + f.mid * 0.5,
        f.hdr
      );
    });
  }
}
