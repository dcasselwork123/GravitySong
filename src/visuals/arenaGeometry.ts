import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { DECK_TILE_UNITS, STEEL_TILE_UNITS, applyWorldScaleUVs } from "./pbrMaterials";
import { InstancedBatch } from "./perfOptimizer";
import type { QualityTier } from "./quality";

export interface ArenaDetail {
  bevelSegments: number;
  cornerSegments: number;
  ringSegments: number;
  tubeSegments: number;
  sphereSegments: number;
  ballRows: number;
}

export const ARENA_DETAIL: Record<QualityTier, ArenaDetail> = {
  high: {
    bevelSegments: 4,
    cornerSegments: 4,
    ringSegments: 144,
    tubeSegments: 14,
    sphereSegments: 64,
    ballRows: 30,
  },
  medium: {
    bevelSegments: 2,
    cornerSegments: 2,
    ringSegments: 96,
    tubeSegments: 10,
    sphereSegments: 40,
    ballRows: 22,
  },
  low: {
    bevelSegments: 1,
    cornerSegments: 1,
    ringSegments: 48,
    tubeSegments: 6,
    sphereSegments: 24,
    ballRows: 14,
  },
};

// ---------------------------------------------------------------------------
// Frame-rate independent animation curves
// ---------------------------------------------------------------------------

export function damp(current: number, target: number, rate: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-rate * dt));
}

/** Fast attack, exponential release follower for beat-driven values. */
export class BeatEnvelope {
  public value = 0;

  constructor(
    private readonly attackRate = 48,
    private readonly releaseRate = 7
  ) {}

  public update(target: number, dt: number): number {
    const rate = target > this.value ? this.attackRate : this.releaseRate;
    this.value = damp(this.value, target, rate, dt);
    return this.value;
  }
}

/** Slightly underdamped spring, sub-stepped so long frames stay stable. */
export class SpringScalar {
  public velocity = 0;

  constructor(
    public value = 0,
    private readonly stiffness = 150,
    private readonly damping = 18
  ) {}

  public update(target: number, dt: number): number {
    const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      this.velocity +=
        ((target - this.value) * this.stiffness - this.velocity * this.damping) * h;
      this.value += this.velocity * h;
    }
    return this.value;
  }
}

// ---------------------------------------------------------------------------
// Profile + extrusion primitives
// ---------------------------------------------------------------------------

/**
 * Area-weighted normals, smoothed only across edges below the crease angle.
 * Area weighting keeps large flat panels flat while the small bevel facets roll smoothly.
 */
export function applyCreasedNormals(
  geo: THREE.BufferGeometry,
  creaseAngle = 0.62
): THREE.BufferGeometry {
  const pos = geo.getAttribute("position");
  const faceCount = pos.count / 3;
  const faceNormals: THREE.Vector3[] = [];
  const unitNormals: THREE.Vector3[] = [];
  const facesAt = new Map<string, number[]>();
  const keys: string[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();

  for (let f = 0; f < faceCount; f++) {
    a.fromBufferAttribute(pos, f * 3);
    b.fromBufferAttribute(pos, f * 3 + 1);
    c.fromBufferAttribute(pos, f * 3 + 2);
    const n = b.clone().sub(a).cross(c.clone().sub(a));
    faceNormals.push(n);
    unitNormals.push(n.clone().normalize());
    for (const v of [a, b, c]) {
      const key = `${Math.round(v.x * 1e4)},${Math.round(v.y * 1e4)},${Math.round(v.z * 1e4)}`;
      keys.push(key);
      const faces = facesAt.get(key);
      if (faces) faces.push(f);
      else facesAt.set(key, [f]);
    }
  }

  const cosCrease = Math.cos(creaseAngle);
  const normals = new Float32Array(pos.count * 3);
  const sum = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const own = unitNormals[Math.floor(i / 3)]!;
    sum.set(0, 0, 0);
    for (const f of facesAt.get(keys[i]!)!) {
      if (own.dot(unitNormals[f]!) >= cosCrease) sum.add(faceNormals[f]!);
    }
    if (sum.lengthSq() === 0) sum.set(0, 1, 0);
    sum.normalize().toArray(normals, i * 3);
  }
  geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  return geo;
}

/** Rounded-rectangle outline, optionally with a recessed slot cut into the +Y face. */
export function channelProfile(
  width: number,
  height: number,
  corner: number,
  cornerSegments: number,
  slot?: { width: number; depth: number }
): THREE.Vector2[] {
  const hw = width / 2;
  const hh = height / 2;
  const points: THREE.Vector2[] = [];
  const addCorner = (cx: number, cy: number, start: number): void => {
    for (let i = 0; i <= cornerSegments; i++) {
      const a = start + (i / cornerSegments) * (Math.PI / 2);
      points.push(new THREE.Vector2(cx + Math.cos(a) * corner, cy + Math.sin(a) * corner));
    }
  };
  addCorner(hw - corner, -hh + corner, -Math.PI / 2);
  addCorner(hw - corner, hh - corner, 0);
  if (slot) {
    const sw = slot.width / 2;
    points.push(
      new THREE.Vector2(sw, hh),
      new THREE.Vector2(sw, hh - slot.depth),
      new THREE.Vector2(-sw, hh - slot.depth),
      new THREE.Vector2(-sw, hh)
    );
  }
  addCorner(-hw + corner, hh - corner, Math.PI / 2);
  addCorner(-hw + corner, -hh + corner, Math.PI);
  return points;
}

/** Extrudes an outline along Z, centred, with beveled ends inside the requested length. */
function extrudeOutline(
  outline: THREE.Vector2[],
  length: number,
  bevel: number,
  bevelSegments: number,
  hole?: THREE.Vector2[]
): THREE.BufferGeometry {
  const shape = new THREE.Shape(outline);
  if (hole) shape.holes.push(new THREE.Path(hole));
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: length - bevel * 2,
    steps: 1,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: -bevel,
    bevelSegments,
  });
  geo.translate(0, 0, -length / 2 + bevel);
  geo.clearGroups();
  return applyWorldScaleUVs(applyCreasedNormals(geo), STEEL_TILE_UNITS, "z");
}

export function createBeveledBox(
  width: number,
  height: number,
  depth: number,
  bevel: number,
  detail: ArenaDetail
): THREE.BufferGeometry {
  return extrudeOutline(
    channelProfile(width, height, bevel, detail.cornerSegments),
    depth,
    bevel,
    detail.bevelSegments
  );
}

/**
 * Outline of a regular polygon with rounded corners, sized by apothem.
 * cornerRadius === apothem yields a true circle.
 */
export function roundedPolygon(
  sides: number,
  apothem: number,
  cornerRadius: number,
  totalSegments: number
): THREE.Vector2[] {
  const half = Math.PI / sides;
  const perCorner = Math.max(2, Math.round(totalSegments / sides));
  const centerDist = (apothem - cornerRadius) / Math.cos(half);
  const isCircle = centerDist < 1e-6;
  const points: THREE.Vector2[] = [];
  for (let s = 0; s < sides; s++) {
    const mid = (s / sides) * Math.PI * 2;
    const last = isCircle ? perCorner - 1 : perCorner;
    for (let i = 0; i <= last; i++) {
      const a = mid - half + (i / perCorner) * half * 2;
      points.push(
        new THREE.Vector2(
          Math.cos(mid) * centerDist + Math.cos(a) * cornerRadius,
          Math.sin(mid) * centerDist + Math.sin(a) * cornerRadius
        )
      );
    }
  }
  return points;
}

/** Beveled ring between two apothems; corners stay concentric so the band width is constant. */
export function createGateRing(
  shape: "hex" | "circle",
  inner: number,
  outer: number,
  depth: number,
  bevel: number,
  detail: ArenaDetail
): THREE.BufferGeometry {
  const cornerOf = (apothem: number): number =>
    shape === "circle" ? apothem : apothem - 2.9;
  const outline = (apothem: number): THREE.Vector2[] =>
    roundedPolygon(6, apothem, cornerOf(apothem), detail.ringSegments);
  return extrudeOutline(outline(outer), depth, bevel, detail.bevelSegments, outline(inner));
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const flat = parts.map((part) => {
    if (!part.index) return part;
    const expanded = part.toNonIndexed();
    part.dispose();
    return expanded;
  });
  const merged = mergeGeometries(flat);
  for (const part of flat) part.dispose();
  return merged;
}

// ---------------------------------------------------------------------------
// Arena structures
// ---------------------------------------------------------------------------

const ARCH_SLOT = { width: 0.2, depth: 0.12 };

function onArchMembers(
  make: (length: number) => THREE.BufferGeometry,
  columnLength: number,
  beamLength: number
): THREE.BufferGeometry {
  const column = (side: -1 | 1): THREE.BufferGeometry =>
    make(columnLength)
      .rotateX(Math.PI / 2)
      .rotateZ(side * 0.09)
      .translate(side * 5.6, 0.8, 0);
  const beam = make(beamLength)
    .rotateX(Math.PI / 2)
    .rotateZ(Math.PI / 2)
    .translate(0, 5.05, 0);
  return merge([column(-1), column(1), beam]);
}

function createArchFrame(d: ArenaDetail): THREE.BufferGeometry {
  return onArchMembers(
    (length) =>
      extrudeOutline(
        channelProfile(0.56, 0.56, 0.09, d.cornerSegments, ARCH_SLOT),
        length,
        0.03,
        d.bevelSegments
      ),
    8.6,
    11.6
  );
}

function createArchNeon(d: ArenaDetail): THREE.BufferGeometry {
  return onArchMembers(
    (length) => createBeveledBox(0.14, 0.08, length, 0.025, d).translate(0, 0.2, 0),
    8.3,
    10.7
  );
}

function createArchTrim(d: ArenaDetail): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const side of [-1, 1] as const) {
    for (const y of [-3.5, -0.4, 2.7]) {
      parts.push(
        createBeveledBox(0.7, 0.16, 0.7, 0.04, d)
          .translate(0, y, 0)
          .rotateZ(side * 0.09)
          .translate(side * 5.6, 0.8, 0)
      );
    }
    parts.push(createBeveledBox(0.9, 0.72, 0.72, 0.08, d).translate(side * 5.28, 5.05, 0));
    parts.push(createBeveledBox(0.14, 0.64, 0.64, 0.04, d).translate(side * 1.9, 5.05, 0));
  }
  return merge(parts);
}

/** Lat/long mirror tiles with beveled edges over a dark core; aTile holds a per-tile seed. */
export function createMirrorBallGeometry(radius: number, rows: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const seeds: number[] = [];
  const onSphere = (lat: number, lon: number): THREE.Vector3 =>
    new THREE.Vector3(
      Math.cos(lat) * Math.cos(lon),
      Math.sin(lat),
      -Math.cos(lat) * Math.sin(lon)
    ).multiplyScalar(radius);

  const quad = (
    corners: [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3],
    normal: THREE.Vector3,
    shade: number,
    seed: number
  ): void => {
    const [a, b, c, d] = corners;
    for (const v of [a, b, c, a, c, d]) {
      positions.push(v.x, v.y, v.z);
      normals.push(normal.x, normal.y, normal.z);
      colors.push(shade, shade, shade);
      seeds.push(seed);
    }
  };

  const step = Math.PI / rows;
  for (let row = 0; row < rows; row++) {
    const lat0 = -Math.PI / 2 + row * step;
    const lat1 = lat0 + step;
    const cols = Math.max(6, Math.round((Math.PI * 2 * Math.cos(lat0 + step / 2)) / step));
    for (let col = 0; col < cols; col++) {
      const lon0 = (col / cols) * Math.PI * 2;
      const lon1 = ((col + 1) / cols) * Math.PI * 2;
      const corners = [
        onSphere(lat0, lon0),
        onSphere(lat0, lon1),
        onSphere(lat1, lon1),
        onSphere(lat1, lon0),
      ];
      const center = corners
        .reduce((acc, v) => acc.add(v), new THREE.Vector3())
        .multiplyScalar(0.25);
      const outward = center.clone().normalize();
      const scaled = (k: number, lift: number): THREE.Vector3[] =>
        corners.map((v) => v.clone().lerp(center, 1 - k).addScaledVector(outward, lift));
      const top = scaled(0.84, 0);
      const base = scaled(0.97, -radius * 0.014);

      const hash = Math.sin(row * 127.1 + col * 311.7) * 43758.5453;
      const seed = hash - Math.floor(hash);
      // Hand-set tiles are never perfectly aligned; a slight tilt makes reflections glitter.
      const tilted = outward
        .clone()
        .add(
          new THREE.Vector3(
            Math.sin(seed * 41),
            Math.sin(seed * 67),
            Math.sin(seed * 97)
          ).multiplyScalar(0.035)
        )
        .normalize();
      quad([top[0]!, top[1]!, top[2]!, top[3]!], tilted, 1, seed);

      for (let e = 0; e < 4; e++) {
        const n = (e + 1) % 4;
        const edge = base[n]!.clone().sub(base[e]!);
        if (edge.lengthSq() < 1e-8) continue;
        const normal = edge.cross(top[e]!.clone().sub(base[e]!)).normalize();
        quad([base[e]!, base[n]!, top[n]!, top[e]!], normal, 0.45, seed);
      }
    }
  }

  const core = new THREE.SphereGeometry(radius * 0.97, rows * 2, rows).toNonIndexed();
  positions.push(...core.getAttribute("position").array);
  normals.push(...core.getAttribute("normal").array);
  for (let i = 0; i < core.getAttribute("position").count; i++) {
    colors.push(0.03, 0.03, 0.04);
    seeds.push(0);
  }
  core.dispose();

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute("aTile", new THREE.Float32BufferAttribute(seeds, 1));
  return geo;
}

export const GYRO_RADII = [2.65, 3.43, 4.21] as const;

function createGyroGlow(radius: number, d: ArenaDetail): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    new THREE.TorusGeometry(radius - 0.04, 0.046, d.tubeSegments, d.ringSegments),
  ];
  const pips = 12;
  for (let i = 0; i < pips; i++) {
    const a = (i / pips) * Math.PI * 2;
    parts.push(
      new THREE.SphereGeometry(i % 3 === 0 ? 0.075 : 0.05, d.tubeSegments, d.tubeSegments).translate(
        Math.cos(a) * radius,
        Math.sin(a) * radius,
        0
      )
    );
  }
  return merge(parts);
}

/** Closed twisting ribbon with a bright streak tapering around the loop (in vertex colour). */
export function createRibbonGeometry(
  radius: number,
  width: number,
  segments: number
): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const glow = 0.04 + 0.96 * Math.pow(0.5 + 0.5 * Math.cos(a), 2);
    for (const s of [-0.5, 0.5]) {
      const r = radius + Math.sin(a) * width * s;
      positions.push(
        Math.cos(a) * r,
        Math.sin(a * 2) * 0.35 + Math.cos(a) * width * s,
        Math.sin(a) * r
      );
      colors.push(glow, glow, glow);
    }
    if (i < segments) {
      const k = i * 2;
      indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  return geo;
}

/** Column of unit height standing on y=0 so it can be scaled vertically without moving its foot. */
function unitColumn(outline: THREE.Vector2[]): THREE.BufferGeometry {
  return extrudeOutline(outline, 1, 0, 1).rotateX(Math.PI / 2).translate(0, 0.5, 0);
}

const BUILDERS = {
  runway: (d: ArenaDetail) =>
    applyWorldScaleUVs(createBeveledBox(6.2, 0.24, 68, 0.05, d), DECK_TILE_UNITS, "z"),
  railHousing: (d: ArenaDetail) =>
    extrudeOutline(
      channelProfile(0.32, 0.22, 0.045, d.cornerSegments, { width: 0.2, depth: 0.07 }),
      68,
      0.02,
      d.bevelSegments
    ),
  railNeon: (d: ArenaDetail) => createBeveledBox(0.17, 0.07, 67.8, 0.025, d),
  archFrame: createArchFrame,
  archNeon: createArchNeon,
  archTrim: createArchTrim,
  saberBase: (d: ArenaDetail) => createBeveledBox(0.46, 0.28, 0.46, 0.06, d),
  saberCollar: (d: ArenaDetail) =>
    createGateRing("circle", 0.1, 0.17, 0.08, 0.015, {
      ...d,
      ringSegments: Math.max(18, Math.round(d.ringSegments / 4)),
    }).rotateX(Math.PI / 2),
  saberCore: (d: ArenaDetail) =>
    new THREE.CylinderGeometry(0.075, 0.075, 1, d.tubeSegments * 2).translate(0, 0.5, 0),

  mirrorBall: (d: ArenaDetail) => createMirrorBallGeometry(1.75, d.ballRows),
  gyroFrame0: (d: ArenaDetail) =>
    createGateRing("circle", GYRO_RADII[0] - 0.035, GYRO_RADII[0] + 0.035, 0.07, 0.015, d),
  gyroFrame1: (d: ArenaDetail) =>
    createGateRing("circle", GYRO_RADII[1] - 0.035, GYRO_RADII[1] + 0.035, 0.07, 0.015, d),
  gyroFrame2: (d: ArenaDetail) =>
    createGateRing("circle", GYRO_RADII[2] - 0.035, GYRO_RADII[2] + 0.035, 0.07, 0.015, d),
  gyroGlow0: (d: ArenaDetail) => createGyroGlow(GYRO_RADII[0], d),
  gyroGlow1: (d: ArenaDetail) => createGyroGlow(GYRO_RADII[1], d),
  gyroGlow2: (d: ArenaDetail) => createGyroGlow(GYRO_RADII[2], d),

  gateHexFrame: (d: ArenaDetail) => createGateRing("hex", 4.42, 4.72, 0.4, 0.06, d),
  gateHexCore: (d: ArenaDetail) => createGateRing("hex", 4.32, 4.43, 0.2, 0.03, d),
  gateCircleFrame: (d: ArenaDetail) => createGateRing("circle", 4.62, 4.92, 0.4, 0.06, d),
  gateCircleCore: (d: ArenaDetail) => createGateRing("circle", 4.52, 4.63, 0.2, 0.03, d),

  sunQuad: () => new THREE.PlaneGeometry(2, 2),

  pillarBody: (d: ArenaDetail) =>
    unitColumn(channelProfile(0.95, 0.95, 0.12, d.cornerSegments, { width: 0.16, depth: 0.1 })),
  pillarChannel: (d: ArenaDetail) =>
    unitColumn(channelProfile(0.1, 0.06, 0.02, d.cornerSegments)).translate(0, 0, 0.415),
  pillarCap: (d: ArenaDetail) =>
    createBeveledBox(1.06, 0.2, 1.06, 0.07, d).translate(0, 0.19, 0),
  pillarTrim: (d: ArenaDetail) =>
    createBeveledBox(1.01, 0.1, 1.01, 0.04, d).translate(0, 0.05, 0),

  orbShell: (d: ArenaDetail) =>
    new THREE.SphereGeometry(0.85, d.sphereSegments, Math.round(d.sphereSegments * 0.7)),
  orbCore: (d: ArenaDetail) =>
    new THREE.SphereGeometry(0.3, d.sphereSegments / 2, d.sphereSegments / 2),
  ribbon0: (d: ArenaDetail) => createRibbonGeometry(4.1, 0.16, d.ringSegments),
  ribbon1: (d: ArenaDetail) => createRibbonGeometry(5.3, 0.13, d.ringSegments),
  ribbon2: (d: ArenaDetail) => createRibbonGeometry(6.5, 0.1, d.ringSegments),
} satisfies Record<string, (d: ArenaDetail) => THREE.BufferGeometry>;

export type ArenaGeometryKey = keyof typeof BUILDERS;
export const ARENA_GEOMETRY_KEYS = Object.keys(BUILDERS) as ArenaGeometryKey[];

/**
 * Owns every arena geometry. Meshes bind by key, so a quality tier change swaps
 * geometry in place; built tiers stay cached so auto-scaling never rebuilds them.
 */
export class ArenaGeometryLibrary {
  private readonly cache = new Map<string, THREE.BufferGeometry>();
  private readonly bindings: Array<{ mesh: THREE.Mesh; key: ArenaGeometryKey }> = [];

  constructor(private tier: QualityTier) {}

  public get(key: ArenaGeometryKey): THREE.BufferGeometry {
    const id = `${this.tier}:${key}`;
    let geo = this.cache.get(id);
    if (!geo) {
      geo = BUILDERS[key](ARENA_DETAIL[this.tier]);
      this.cache.set(id, geo);
    }
    return geo;
  }

  public mesh(key: ArenaGeometryKey, material: THREE.Material): THREE.Mesh {
    return this.bind(new THREE.Mesh(this.get(key), material), key);
  }

  public instanced(
    key: ArenaGeometryKey,
    material: THREE.Material,
    count: number
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(this.get(key), material, count);
    // Instances move every frame, which would invalidate the cached bounding sphere.
    mesh.frustumCulled = false;
    return this.bind(mesh, key);
  }

  /** Like `instanced`, with per-instance writes. Call `setColor` on glowing batches before the first compile. */
  public batch(key: ArenaGeometryKey, material: THREE.Material, count: number): InstancedBatch {
    const batch = new InstancedBatch(this.get(key), material, count, { dynamic: true });
    this.bind(batch.mesh, key);
    return batch;
  }

  public setTier(tier: QualityTier): void {
    if (tier === this.tier) return;
    this.tier = tier;
    for (const { mesh, key } of this.bindings) mesh.geometry = this.get(key);
  }

  public dispose(): void {
    for (const geo of this.cache.values()) geo.dispose();
    for (const { mesh } of this.bindings) {
      if (mesh instanceof THREE.InstancedMesh) mesh.dispose();
    }
    this.cache.clear();
    this.bindings.length = 0;
  }

  private bind<T extends THREE.Mesh>(mesh: T, key: ArenaGeometryKey): T {
    this.bindings.push({ mesh, key });
    return mesh;
  }
}
