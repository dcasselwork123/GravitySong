import * as THREE from "three";
import type { QualityTier } from "./quality";

/* -------------------------------------------------------------------------- */
/* Procedural texture synthesis (pure CPU, tileable, deterministic)           */
/* -------------------------------------------------------------------------- */

/** World units covered by one repeat of each tileable texture. */
export const STEEL_TILE_UNITS = 1.6;
export const DECK_TILE_UNITS = 3.1;

const STEEL_SIZE = 512;
const DECK_SIZE = 1024;
const MIRROR_WIDTH = 1024;
const MIRROR_HEIGHT = 512;
const MICRO_SIZE = 256;

const MIRROR_ROWS = 30;
// Facet tilts are only a few degrees, so they are stored amplified (8-bit would band) and undone by normalScale.
const MIRROR_TILT_GAIN = 5;

export interface PixelMap {
  width: number;
  height: number;
  data: Uint8Array;
}

/** `orm` packs AO in R, roughness in G and metalness in B, matching the channels three.js samples. */
export interface SurfaceMaps {
  normal: PixelMap;
  orm: PixelMap;
}

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(a: number, b: number, v: number): number {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

function toByte(v: number): number {
  return Math.round(clamp(v, 0, 1) * 255);
}

/** Value noise in [0,1] that wraps seamlessly over u,v in [0,1). */
function createTileableNoise(
  rng: () => number,
  cols: number,
  rows: number
): (u: number, v: number) => number {
  const lattice = Float32Array.from({ length: cols * rows }, rng);
  return (u, v) => {
    const x = u * cols;
    const y = v * rows;
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const fx = x - xi;
    const fy = y - yi;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const x0 = xi % cols;
    const x1 = (xi + 1) % cols;
    const r0 = (yi % rows) * cols;
    const r1 = ((yi + 1) % rows) * cols;
    const top = lattice[r0 + x0]! * (1 - sx) + lattice[r0 + x1]! * sx;
    const bottom = lattice[r1 + x0]! * (1 - sx) + lattice[r1 + x1]! * sx;
    return top * (1 - sy) + bottom * sy;
  };
}

function writeNormal(
  data: Uint8Array,
  offset: number,
  x: number,
  y: number,
  z: number
): void {
  data[offset] = toByte(x * 0.5 + 0.5);
  data[offset + 1] = toByte(y * 0.5 + 0.5);
  data[offset + 2] = toByte(z * 0.5 + 0.5);
  data[offset + 3] = 255;
}

function writeOrm(
  data: Uint8Array,
  offset: number,
  ao: number,
  roughness: number,
  metalness: number
): void {
  data[offset] = toByte(ao);
  data[offset + 1] = toByte(roughness);
  data[offset + 2] = toByte(metalness);
  data[offset + 3] = 255;
}

/** Wrapping central-difference normals; row 0 is v = 0, so +row is +V (OpenGL green-up). */
function normalMapFromHeight(height: Float32Array, size: number, strength: number): PixelMap {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const up = ((y + 1) % size) * size;
    const down = ((y + size - 1) % size) * size;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const dx = height[row + ((x + 1) % size)]! - height[row + ((x + size - 1) % size)]!;
      const dy = height[up + x]! - height[down + x]!;
      const nx = -dx * strength;
      const ny = -dy * strength;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      writeNormal(data, (row + x) * 4, nx * inv, ny * inv, inv);
    }
  }
  return { width: size, height: size, data };
}

/** Brushed carbon steel: streaks run along V, with a recessed panel seam on the tile border. */
export function synthesizeBrushedSteel(size = STEEL_SIZE): SurfaceMaps {
  const rng = createRng(0x57ee1);
  const coarse = createTileableNoise(rng, 48, 2);
  const medium = createTileableNoise(rng, 128, 4);
  const fine = createTileableNoise(rng, 256, 7);
  const smudge = createTileableNoise(rng, 5, 5);

  const height = new Float32Array(size * size);
  const orm = new Uint8Array(size * size * 4);
  const seamHalfWidth = 0.006;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const edgeV = Math.min(v, 1 - v);
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = y * size + x;
      const streak = coarse(u, v) * 0.35 + medium(u, v) * 0.35 + fine(u, v) * 0.3;
      const edge = Math.min(u, 1 - u, edgeV);
      const groove = 1 - smoothstep(seamHalfWidth * 0.4, seamHalfWidth, edge);
      const seamShade = 1 - smoothstep(seamHalfWidth, seamHalfWidth * 5, edge);

      height[i] = streak * 0.5 - groove * 1.4;
      const roughness =
        0.2 + streak * 0.18 + (smudge(u, v) - 0.5) * 0.14 + groove * 0.35;
      writeOrm(orm, i * 4, 1 - seamShade * 0.35 - groove * 0.4, roughness, 1);
    }
  }
  return {
    normal: normalMapFromHeight(height, size, 1.5),
    orm: { width: size, height: size, data: orm },
  };
}

/** Hexagonal obsidian deck plating: each cell has its own polish level, split by fine grooves. */
export function synthesizeHexDeck(size = DECK_SIZE): SurfaceMaps {
  const rng = createRng(0xdec4);
  // 7 columns by 4 double-rows is within 1% of regular hexagons on a square tile.
  const cols = 7;
  const rows = 4;
  const root3 = Math.sqrt(3);
  const idCols = cols * 2;
  const idRows = rows * 2;
  const cellPolish = Float32Array.from({ length: idCols * idRows }, () => {
    const pick = rng();
    return pick > 0.88 ? 0.44 + rng() * 0.1 : 0.17 + pick * 0.17;
  });
  const grain = createTileableNoise(rng, 256, 256);
  const wear = createTileableNoise(rng, 9, 9);

  const height = new Float32Array(size * size);
  const orm = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const py = v * rows * root3;
    const edgeV = Math.min(v, 1 - v);
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const px = u * cols;
      const i = y * size + x;

      // Nearest centre of the two interleaved rectangular lattices that make up a hex grid.
      const ax = px - Math.round(px);
      const ay = py - Math.round(py / root3) * root3;
      const bx = px - (Math.floor(px) + 0.5);
      const by = py - (Math.floor(py / root3) + 0.5) * root3;
      const useA = ax * ax + ay * ay < bx * bx + by * by;
      const gx = useA ? ax : bx;
      const gy = useA ? ay : by;
      const hexEdge =
        0.5 - Math.max(Math.abs(gx), Math.abs(gx) * 0.5 + Math.abs(gy) * (root3 / 2));

      const idX = Math.round((px - gx) * 2) % idCols;
      const idY = Math.round(((py - gy) / root3) * 2) % idRows;
      const polish = cellPolish[idY * idCols + idX]!;

      const groove = 1 - smoothstep(0.012, 0.035, hexEdge);
      const edge = Math.min(u, 1 - u, edgeV);
      const seam = 1 - smoothstep(0.0018, 0.0042, edge);
      const seamShade = 1 - smoothstep(0.004, 0.02, edge);
      const g = grain(u, v);

      height[i] = g * 0.05 - groove * 0.5 - seam * 1.3;
      const roughness =
        polish + (wear(u, v) - 0.5) * 0.12 + (g - 0.5) * 0.04 + groove * 0.28 + seam * 0.4;
      writeOrm(
        orm,
        i * 4,
        1 - groove * 0.25 - seamShade * 0.25 - seam * 0.4,
        roughness,
        1
      );
    }
  }
  return {
    normal: normalMapFromHeight(height, size, 1.6),
    orm: { width: size, height: size, data: orm },
  };
}

/**
 * Mirror-ball map for a UV sphere. Every latitude row gets its own tile count so tiles stay square,
 * and the normal cancels sphere curvature inside each tile so it reflects like a flat mirror.
 */
export function synthesizeMirrorBall(
  width = MIRROR_WIDTH,
  height = MIRROR_HEIGHT
): SurfaceMaps {
  const rng = createRng(0xba11);
  const normal = new Uint8Array(width * height * 4);
  const orm = new Uint8Array(width * height * 4);
  const rowAngle = Math.PI / MIRROR_ROWS;
  const maxTilt = 0.035;

  const rows = Array.from({ length: MIRROR_ROWS }, (_, r) => {
    const latitude = (r + 0.5) * rowAngle - Math.PI / 2;
    const count = Math.max(4, Math.round(MIRROR_ROWS * 2 * Math.cos(latitude)));
    return {
      count,
      tiltX: Float32Array.from({ length: count }, () => (rng() - 0.5) * 2 * maxTilt),
      tiltY: Float32Array.from({ length: count }, () => (rng() - 0.5) * 2 * maxTilt),
      polish: Float32Array.from({ length: count }, () => 0.07 + rng() * 0.07),
    };
  });

  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    const rowPos = v * MIRROR_ROWS;
    const r = Math.min(MIRROR_ROWS - 1, Math.floor(rowPos));
    const row = rows[r]!;
    const fv = rowPos - r - 0.5;
    const cosLat = Math.max(0.05, Math.cos((v - 0.5) * Math.PI));
    // three.js normalises tangent frames by the longer axis, which shrinks the other on a 2:1 sphere UV.
    const scaleX = Math.max(1, 2 * cosLat);
    const scaleY = Math.max(1, 1 / (2 * cosLat));
    const tileAngleX = ((Math.PI * 2) / row.count) * cosLat;

    for (let x = 0; x < width; x++) {
      const tilePos = ((x + 0.5) / width) * row.count;
      const c = Math.min(row.count - 1, Math.floor(tilePos));
      const fu = tilePos - c - 0.5;
      const edge = Math.min(0.5 - Math.abs(fu), 0.5 - Math.abs(fv));
      const grout = 1 - smoothstep(0.035, 0.085, edge);
      const o = (y * width + x) * 4;

      const nx = (row.tiltX[c]! - fu * tileAngleX) * scaleX * MIRROR_TILT_GAIN;
      const ny = (row.tiltY[c]! - fv * rowAngle) * scaleY * MIRROR_TILT_GAIN;
      writeNormal(normal, o, nx, ny, 1);
      writeOrm(orm, o, 1 - grout * 0.85, row.polish[c]! + grout * 0.6, 1);
    }
  }
  return {
    normal: { width, height, data: normal },
    orm: { width, height, data: orm },
  };
}

/** Fine metallic-flake normals: a jittered cellular pattern where each flake has its own tilt. */
export function synthesizeMicroFacetNormal(size = MICRO_SIZE): PixelMap {
  const rng = createRng(0xface7);
  const cells = 40;
  const count = cells * cells;
  const jitterX = Float32Array.from({ length: count }, rng);
  const jitterY = Float32Array.from({ length: count }, rng);
  const tiltX = Float32Array.from({ length: count }, () => rng() * 2 - 1);
  const tiltY = Float32Array.from({ length: count }, () => rng() * 2 - 1);
  const data = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const py = (y / size) * cells;
    const cy = Math.floor(py);
    for (let x = 0; x < size; x++) {
      const px = (x / size) * cells;
      const cx = Math.floor(px);
      let best = Infinity;
      let bestId = 0;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const id = ((cy + oy + cells) % cells) * cells + ((cx + ox + cells) % cells);
          const dx = cx + ox + jitterX[id]! - px;
          const dy = cy + oy + jitterY[id]! - py;
          const d = dx * dx + dy * dy;
          if (d < best) {
            best = d;
            bestId = id;
          }
        }
      }
      const nx = tiltX[bestId]! * 0.5;
      const ny = tiltY[bestId]! * 0.5;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      writeNormal(data, (y * size + x) * 4, nx * inv, ny * inv, inv);
    }
  }
  return { width: size, height: size, data };
}

/* -------------------------------------------------------------------------- */
/* Geometry helper                                                            */
/* -------------------------------------------------------------------------- */

type Axis = "x" | "y" | "z";

/**
 * Re-projects UVs of an axis-aligned mesh to world scale so texel density is uniform on any box size.
 * V follows `grain` (the brushing direction) wherever the face contains that axis.
 */
export function applyWorldScaleUVs<T extends THREE.BufferGeometry>(
  geometry: T,
  unitsPerTile: number,
  grain: Axis
): T {
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  const uv = new Float32Array(position.count * 2);

  for (let i = 0; i < position.count; i++) {
    const p = { x: position.getX(i), y: position.getY(i), z: position.getZ(i) };
    const ax = Math.abs(normal.getX(i));
    const ay = Math.abs(normal.getY(i));
    const az = Math.abs(normal.getZ(i));
    const facing: Axis = ax >= ay && ax >= az ? "x" : ay >= az ? "y" : "z";
    const plane = (["x", "y", "z"] as const).filter((a) => a !== facing);
    const vAxis = plane.includes(grain) ? grain : plane[1]!;
    const uAxis = plane[0] === vAxis ? plane[1]! : plane[0]!;
    uv[i * 2] = p[uAxis] / unitsPerTile + 0.5;
    uv[i * 2 + 1] = p[vAxis] / unitsPerTile + 0.5;
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return geometry;
}

/* -------------------------------------------------------------------------- */
/* Calibrated neon                                                            */
/* -------------------------------------------------------------------------- */

const NEON_NOMINAL_DRIVE = 1.35;
const NEON_MAX_INTENSITY = 6;

/**
 * Converts an artistic drive (about 1.0 idle to 1.8 peak) into an emissive multiplier.
 *
 * Bloom thresholds on the peak channel, so HDR output is normalised by it and every hue crosses the
 * threshold together. An 8-bit target clips above 1, so output there stays within [0,1] to preserve hue.
 */
export function neonIntensity(color: THREE.Color, drive: number, hdr: boolean): number {
  const peak = Math.max(color.r, color.g, color.b, 0.001);
  if (!hdr) return Math.min(1, 0.55 + drive * 0.25) / Math.max(peak, 0.5);
  return clamp(drive / peak, 1.05, NEON_MAX_INTENSITY);
}

/** Lit neon tube/strip housing. Animate it with `driveNeon`. */
export function createNeonMaterial(color: THREE.Color): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: 0x050508,
    metalness: 0,
    roughness: 0.35,
    emissive: color,
    emissiveIntensity: neonIntensity(color, NEON_NOMINAL_DRIVE, true),
    toneMapped: false,
  });
}

/** Unlit additive neon ring. Animate it with `driveNeonGlow`. */
export function createNeonGlowMaterial(
  color: THREE.Color,
  opacity: number
): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
}

export function driveNeon(
  material: THREE.MeshStandardMaterial,
  color: THREE.Color,
  drive: number,
  hdr: boolean
): void {
  material.emissive.copy(color);
  material.emissiveIntensity = neonIntensity(color, drive, hdr);
}

export function driveNeonGlow(
  material: THREE.MeshBasicMaterial,
  color: THREE.Color,
  drive: number,
  hdr: boolean
): void {
  material.color.copy(color).multiplyScalar(neonIntensity(color, drive, hdr));
}

/* -------------------------------------------------------------------------- */
/* Studio environment                                                         */
/* -------------------------------------------------------------------------- */

type EnvTint = "neutral" | "a" | "b" | "c";

interface EnvEmitter {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  tint: EnvTint;
  radiance: number;
}

/** Dark studio with HDR softboxes, palette-tinted neon strips and a horizon bounce, captured into the PMREM. */
export class StudioEnvironmentScene extends THREE.Scene {
  private readonly emitters: EnvEmitter[] = [];
  private readonly panelGeometry = new THREE.PlaneGeometry(1, 1);
  private readonly domeGeometry = new THREE.SphereGeometry(40, 48, 32);
  private readonly domeMaterial = new THREE.MeshBasicMaterial({
    side: THREE.BackSide,
    vertexColors: true,
  });

  constructor() {
    super();
    this.domeGeometry.setAttribute(
      "color",
      new THREE.BufferAttribute(
        new Float32Array(this.domeGeometry.getAttribute("position").count * 3),
        3
      )
    );
    this.add(new THREE.Mesh(this.domeGeometry, this.domeMaterial));

    // Overhead softboxes give the deck and clearcoat broad, clean highlights.
    this.addPanel([0, 9, -6], [7, 2.6], "neutral", 3.6);
    this.addPanel([0, 9, 5], [7, 2.6], "neutral", 2.6);

    // Ceiling strips run down the corridor so the deck shows converging reflections.
    for (const side of [-1, 1]) {
      const tint: EnvTint = side < 0 ? "a" : "b";
      this.addPanel([side * 3.2, 7, -4], [0.28, 26], "neutral", 7);
      this.addPanel([side * 7, 6, -4], [0.45, 26], tint, 9);

      for (let i = 0; i < 5; i++) {
        this.addPanel([side * 11, 2.2, -12 + i * 6], [0.5, 8], tint, 10);
      }
      this.addPanel([side * 6, 2.5, 12], [0.5, 8], tint, 9);
      this.addPanel([side * 2, 3.5, 12], [0.3, 5], "neutral", 5);
    }
    this.addPanel([0, 0.9, -15], [18, 0.35], "c", 6);
  }

  /** Width/height are laid out so overhead panels extend along Z and wall panels along Y. */
  private addPanel(
    position: [number, number, number],
    size: [number, number],
    tint: EnvTint,
    radiance: number
  ): void {
    const mesh = new THREE.Mesh(
      this.panelGeometry,
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
    );
    const [x, y, z] = position;
    mesh.position.set(x, y, z);
    mesh.scale.set(size[0], size[1], 1);
    if (y > 5) mesh.rotation.x = Math.PI / 2;
    else if (Math.abs(x) > 10) mesh.rotation.y = Math.PI / 2;
    this.add(mesh);
    this.emitters.push({ mesh, tint, radiance });
  }

  public setPalette(a: THREE.Color, b: THREE.Color, c: THREE.Color): void {
    const tints: Record<EnvTint, THREE.Color> = {
      neutral: new THREE.Color(0.86, 0.93, 1),
      a: studioTint(a),
      b: studioTint(b),
      c: studioTint(c),
    };
    for (const e of this.emitters) {
      e.mesh.material.color.copy(tints[e.tint]).multiplyScalar(e.radiance);
    }

    const position = this.domeGeometry.getAttribute("position");
    const colors = this.domeGeometry.getAttribute("color");
    const ground = new THREE.Color(0.012, 0.012, 0.02);
    const zenith = new THREE.Color(0.03, 0.032, 0.055);
    const out = new THREE.Color();
    const horizon = new THREE.Color();
    for (let i = 0; i < position.count; i++) {
      const dirX = position.getX(i) / 40;
      const dirY = position.getY(i) / 40;
      horizon.copy(tints.a).lerp(tints.b, smoothstep(-0.7, 0.7, dirX));
      horizon.lerp(tints.c, 0.3);
      const glow = Math.exp(-Math.pow(dirY / (dirY > 0 ? 0.28 : 0.4), 2)) * 0.38;
      out.copy(ground).lerp(zenith, smoothstep(-0.1, 0.5, dirY));
      colors.setXYZ(
        i,
        out.r + horizon.r * glow,
        out.g + horizon.g * glow,
        out.b + horizon.b * glow
      );
    }
    colors.needsUpdate = true;
  }

  public dispose(): void {
    for (const e of this.emitters) e.mesh.material.dispose();
    this.panelGeometry.dispose();
    this.domeGeometry.dispose();
    this.domeMaterial.dispose();
  }
}

/** Brightness-normalised palette colour with a little white, like a gelled studio light. */
function studioTint(color: THREE.Color): THREE.Color {
  const peak = Math.max(color.r, color.g, color.b, 0.05);
  return color
    .clone()
    .multiplyScalar(1 / peak)
    .lerp(new THREE.Color(1, 1, 1), 0.12);
}

/* -------------------------------------------------------------------------- */
/* Tiered physical surfaces                                                   */
/* -------------------------------------------------------------------------- */

export type PbrSurface = "deck" | "steel" | "mirrorBall" | "orb" | "monolith";

type TextureKey =
  | "steelNormal"
  | "steelOrm"
  | "deckNormal"
  | "deckOrm"
  | "mirrorNormal"
  | "mirrorOrm"
  | "microNormal";

interface SurfaceRecipe {
  color: THREE.ColorRepresentation;
  metalness: number;
  /** Multiplies the roughness map when one is present. */
  roughness: number;
  envMapIntensity: number;
  normal: TextureKey;
  orm?: TextureKey;
  normalScale: number;
  clearcoat: number;
  clearcoatRoughness: number;
  /** High tier only: stretches highlights across the brushing direction. */
  anisotropy: number;
  /** Map-free, environment-free look for the Low tier. */
  low: {
    color: THREE.ColorRepresentation;
    metalness: number;
    roughness: number;
    flatShading: boolean;
  };
}

interface SurfaceEntry {
  material: THREE.MeshPhysicalMaterial;
  recipe: SurfaceRecipe;
  /** The caller animates the base colour, so tier changes must leave it alone. */
  callerColor: boolean;
}

/** Without an environment a near-pure metal has nothing to reflect and renders black. */
const NO_ENV_MAX_METALNESS = 0.55;

const SURFACE_RECIPES: Record<PbrSurface, SurfaceRecipe> = {
  deck: {
    // Partly dielectric: a pure black metal has no diffuse term, so key shadows would not show
    color: 0x2a2a3e,
    metalness: 0.45,
    roughness: 1,
    envMapIntensity: 0.3,
    normal: "deckNormal",
    orm: "deckOrm",
    normalScale: 0.55,
    clearcoat: 0.6,
    clearcoatRoughness: 0.4,
    anisotropy: 0,
    low: { color: 0x1e1e2e, metalness: 0.35, roughness: 0.34, flatShading: false },
  },
  steel: {
    color: 0x343643,
    metalness: 0.8,
    roughness: 1,
    envMapIntensity: 0.9,
    normal: "steelNormal",
    orm: "steelOrm",
    normalScale: 0.35,
    clearcoat: 0.35,
    clearcoatRoughness: 0.12,
    anisotropy: 0.55,
    low: { color: 0x12121c, metalness: 0.7, roughness: 0.35, flatShading: false },
  },
  mirrorBall: {
    color: 0xc9cede,
    metalness: 1,
    roughness: 1,
    envMapIntensity: 0.85,
    normal: "mirrorNormal",
    orm: "mirrorOrm",
    normalScale: 1 / MIRROR_TILT_GAIN,
    clearcoat: 0,
    clearcoatRoughness: 0,
    anisotropy: 0,
    low: { color: 0x4a4a62, metalness: 0.75, roughness: 0.25, flatShading: true },
  },
  orb: {
    color: 0xffffff,
    metalness: 0.45,
    roughness: 0.28,
    envMapIntensity: 0.7,
    normal: "microNormal",
    normalScale: 0.22,
    clearcoat: 1,
    clearcoatRoughness: 0.04,
    anisotropy: 0,
    low: { color: 0xffffff, metalness: 0.3, roughness: 0.2, flatShading: false },
  },
  monolith: {
    color: 0x1a1428,
    metalness: 0.9,
    roughness: 1,
    envMapIntensity: 0.6,
    normal: "steelNormal",
    orm: "steelOrm",
    normalScale: 0.35,
    clearcoat: 0.5,
    clearcoatRoughness: 0.1,
    anisotropy: 0,
    low: { color: 0x100820, metalness: 0.7, roughness: 0.25, flatShading: false },
  },
};

interface PbrTierProfile {
  detailed: boolean;
  maxTextureAnisotropy: number;
  brushedAnisotropy: boolean;
  /** Breaks up the coat reflection too; the second lobe already costs, so Medium keeps it uniform. */
  clearcoatMap: boolean;
}

export const PBR_TIER_PROFILES: Record<QualityTier, PbrTierProfile> = {
  high: {
    detailed: true,
    maxTextureAnisotropy: 16,
    brushedAnisotropy: true,
    clearcoatMap: true,
  },
  medium: {
    detailed: true,
    maxTextureAnisotropy: 4,
    brushedAnisotropy: false,
    clearcoatMap: false,
  },
  low: {
    detailed: false,
    maxTextureAnisotropy: 1,
    brushedAnisotropy: false,
    clearcoatMap: false,
  },
};

/**
 * Owns the stage's procedural textures, studio environment and tiered PBR surfaces.
 * Materials are retuned in place on tier changes, so callers can hold on to them.
 */
export class PbrMaterialKit {
  private readonly surfaces: SurfaceEntry[] = [];
  private readonly adopted: Array<{ material: THREE.MeshStandardMaterial; metalness: number }> = [];
  private readonly textures = new Map<TextureKey, THREE.DataTexture>();
  private readonly maxAnisotropy: number;

  private pmrem: THREE.PMREMGenerator | null = null;
  private envScene: StudioEnvironmentScene | null = null;
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private envDirty = true;
  private envEnabled = false;
  private readonly palette = [new THREE.Color(), new THREE.Color(), new THREE.Color()] as const;

  constructor(private readonly renderer: THREE.WebGLRenderer | null) {
    this.maxAnisotropy = renderer?.capabilities.getMaxAnisotropy() ?? 1;
  }

  /** PMREM for `scene.environment`, or null when the active tier does not use one. */
  public get environment(): THREE.Texture | null {
    return this.envEnabled ? (this.envTarget?.texture ?? null) : null;
  }

  /** Surfaces are untextured until the next `applyTier`. */
  public createSurface(
    kind: PbrSurface,
    overrides: THREE.MeshPhysicalMaterialParameters = {}
  ): THREE.MeshPhysicalMaterial {
    const recipe = SURFACE_RECIPES[kind];
    const material = new THREE.MeshPhysicalMaterial({ color: recipe.color, ...overrides });
    this.surfaces.push({ material, recipe, callerColor: overrides.color !== undefined });
    return material;
  }

  /** Keeps a caller-owned material's environment in sync. The caller still disposes it. */
  public adopt<T extends THREE.MeshStandardMaterial>(material: T): T {
    this.adopted.push({ material, metalness: material.metalness });
    return material;
  }

  public setPalette(a: THREE.Color, b: THREE.Color, c: THREE.Color): void {
    const [pa, pb, pc] = this.palette;
    if (pa.equals(a) && pb.equals(b) && pc.equals(c)) return;
    pa.copy(a);
    pb.copy(b);
    pc.copy(c);
    this.envDirty = true;
    this.syncEnvironment();
  }

  public applyTier(tier: QualityTier, useEnvironment: boolean): void {
    const profile = PBR_TIER_PROFILES[tier];
    this.envEnabled = useEnvironment;
    const resolve = profile.detailed ? (key: TextureKey) => this.texture(key) : null;
    for (const entry of this.surfaces) configureSurface(entry, profile, resolve);
    if (resolve) {
      const anisotropy = Math.min(this.maxAnisotropy, profile.maxTextureAnisotropy);
      for (const texture of this.textures.values()) {
        if (texture.anisotropy === anisotropy) continue;
        texture.anisotropy = anisotropy;
        texture.needsUpdate = true;
      }
    }
    this.syncEnvironment();
  }

  public dispose(): void {
    for (const { material } of this.surfaces) material.dispose();
    this.surfaces.length = 0;
    this.adopted.length = 0;
    for (const texture of this.textures.values()) texture.dispose();
    this.textures.clear();
    this.envTarget?.dispose();
    this.envTarget = null;
    this.envScene?.dispose();
    this.envScene = null;
    this.pmrem?.dispose();
    this.pmrem = null;
    this.envEnabled = false;
    this.envDirty = true;
  }

  /** Textures are synthesized on first use, so unused surfaces cost nothing. */
  private texture(key: TextureKey): THREE.DataTexture {
    if (!this.textures.has(key)) {
      if (key === "microNormal") {
        const micro = createDataTexture(synthesizeMicroFacetNormal());
        micro.repeat.set(4, 2);
        this.textures.set(key, micro);
      } else if (key === "steelNormal" || key === "steelOrm") {
        this.addMaps("steelNormal", "steelOrm", synthesizeBrushedSteel());
      } else if (key === "deckNormal" || key === "deckOrm") {
        this.addMaps("deckNormal", "deckOrm", synthesizeHexDeck());
      } else {
        this.addMaps("mirrorNormal", "mirrorOrm", synthesizeMirrorBall());
      }
    }
    return this.textures.get(key)!;
  }

  private addMaps(normalKey: TextureKey, ormKey: TextureKey, maps: SurfaceMaps): void {
    this.textures.set(normalKey, createDataTexture(maps.normal));
    this.textures.set(ormKey, createDataTexture(maps.orm));
  }

  private syncEnvironment(): void {
    if (this.envEnabled && this.envDirty && this.renderer) {
      this.pmrem ??= new THREE.PMREMGenerator(this.renderer);
      this.envScene ??= new StudioEnvironmentScene();
      this.envScene.setPalette(...this.palette);
      const previous = this.envTarget;
      this.envTarget = this.pmrem.fromScene(this.envScene, 0.01);
      previous?.dispose();
      this.envDirty = false;
    }
    // three.js ignores material.envMapIntensity for scene.environment, so bind the map per material.
    const environment = this.environment;
    for (const { material } of this.surfaces) material.envMap = environment;
    for (const { material, metalness } of this.adopted) {
      material.envMap = environment;
      material.metalness = this.envEnabled ? metalness : Math.min(metalness, NO_ENV_MAX_METALNESS);
    }
  }
}

function createDataTexture(map: PixelMap): THREE.DataTexture {
  const texture = new THREE.DataTexture(map.data, map.width, map.height, THREE.RGBAFormat);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

function configureSurface(
  { material, recipe, callerColor }: SurfaceEntry,
  profile: PbrTierProfile,
  texture: ((key: TextureKey) => THREE.DataTexture) | null
): void {
  const look = texture ? recipe : recipe.low;
  const orm = texture && recipe.orm ? texture(recipe.orm) : null;

  if (!callerColor) material.color.set(look.color);
  material.metalness = look.metalness;
  material.roughness = look.roughness;
  material.flatShading = texture === null && recipe.low.flatShading;
  material.envMapIntensity = recipe.envMapIntensity;

  material.normalMap = texture ? texture(recipe.normal) : null;
  material.normalScale.setScalar(recipe.normalScale);
  material.roughnessMap = orm;
  material.aoMap = orm;

  material.clearcoat = texture ? recipe.clearcoat : 0;
  material.clearcoatRoughness = recipe.clearcoatRoughness;
  material.clearcoatRoughnessMap = profile.clearcoatMap && recipe.clearcoat > 0 ? orm : null;
  material.anisotropy = profile.brushedAnisotropy ? recipe.anisotropy : 0;
  material.needsUpdate = true;
}
