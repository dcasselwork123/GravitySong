import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { ArchetypeCenterpieces, type CenterpieceFrame } from "./arenaCenterpieces";
import {
  ARENA_DETAIL,
  ARENA_GEOMETRY_KEYS,
  ArenaGeometryLibrary,
  BeatEnvelope,
  SpringScalar,
  createBeveledBox,
  createMirrorBallGeometry,
  roundedPolygon,
} from "./arenaGeometry";
import { PbrMaterialKit } from "./pbrMaterials";
import type { QualityTier } from "./quality";

const TIERS: QualityTier[] = ["low", "medium", "high"];

function triangles(geo: THREE.BufferGeometry): number {
  return (geo.index?.count ?? geo.getAttribute("position").count) / 3;
}

function size(geo: THREE.BufferGeometry): THREE.Vector3 {
  geo.computeBoundingBox();
  return geo.boundingBox!.getSize(new THREE.Vector3());
}

const FRAME: CenterpieceFrame = {
  t: 1,
  dt: 1 / 60,
  kick: 0.8,
  low: 0.7,
  mid: 0.5,
  high: 0.4,
  energy: 0.6,
  intensity: 0.85,
  pulse: 0.2,
  bpm: 122,
  hdr: true,
};

describe("arena geometry", () => {
  it.each(TIERS)("builds finite geometry with unit normals for every key on %s", (tier) => {
    const library = new ArenaGeometryLibrary(tier);
    for (const key of ARENA_GEOMETRY_KEYS) {
      const geo = library.get(key);
      const pos = geo.getAttribute("position").array;
      expect(pos.length, key).toBeGreaterThan(0);
      expect(pos.every(Number.isFinite), key).toBe(true);
      const normal = geo.getAttribute("normal");
      if (!normal) continue;
      const n = new THREE.Vector3();
      let worst = 0;
      for (let i = 0; i < normal.count; i++) {
        worst = Math.max(worst, Math.abs(n.fromBufferAttribute(normal, i).length() - 1));
      }
      expect(worst, key).toBeLessThan(1e-3);
    }
    library.dispose();
  });

  it("spends more triangles on higher tiers and stays inside the vertex budget", () => {
    const totals = TIERS.map((tier) => {
      const library = new ArenaGeometryLibrary(tier);
      const total = ARENA_GEOMETRY_KEYS.reduce((sum, key) => sum + triangles(library.get(key)), 0);
      library.dispose();
      return total;
    });
    expect(totals[0]).toBeLessThan(totals[1]!);
    expect(totals[1]).toBeLessThan(totals[2]!);
    expect(totals[2]).toBeLessThan(150_000);
  });

  it("keeps bevels inside the requested box dimensions", () => {
    const s = size(createBeveledBox(2, 1, 3, 0.1, ARENA_DETAIL.high));
    expect(s.x).toBeCloseTo(2, 4);
    expect(s.y).toBeCloseTo(1, 4);
    expect(s.z).toBeCloseTo(3, 4);
  });

  it("produces a true circle when the corner radius equals the apothem", () => {
    for (const p of roundedPolygon(6, 3, 3, 48)) expect(p.length()).toBeCloseTo(3, 6);
  });

  it("winds mirror-ball faces outward", () => {
    const pos = createMirrorBallGeometry(1, 10).getAttribute("position");
    const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    for (let i = 0; i < pos.count; i += 3) {
      a.fromBufferAttribute(pos, i);
      b.fromBufferAttribute(pos, i + 1);
      c.fromBufferAttribute(pos, i + 2);
      const face = b.clone().sub(a).cross(c.clone().sub(a));
      expect(face.dot(a)).toBeGreaterThan(-1e-6);
    }
  });
});

describe("ArenaGeometryLibrary", () => {
  it("swaps bound meshes between cached tiers and disposes everything", () => {
    const library = new ArenaGeometryLibrary("high");
    const mat = new THREE.MeshBasicMaterial();
    const mesh = library.mesh("archFrame", mat);
    const high = mesh.geometry;
    library.setTier("low");
    const low = mesh.geometry;
    expect(low).not.toBe(high);
    library.setTier("high");
    expect(mesh.geometry).toBe(high);

    const disposed = vi.fn();
    high.addEventListener("dispose", disposed);
    low.addEventListener("dispose", disposed);
    library.dispose();
    expect(disposed).toHaveBeenCalledTimes(2);
  });
});

describe("animation curves", () => {
  it("attacks fast, releases monotonically, and is frame-rate independent", () => {
    const env = new BeatEnvelope();
    for (let i = 0; i < 4; i++) env.update(1, 1 / 60);
    expect(env.value).toBeGreaterThan(0.9);
    const peak = env.value;
    env.update(0, 1 / 60);
    expect(env.value).toBeGreaterThan(peak * 0.8);

    const coarse = new BeatEnvelope();
    const fine = new BeatEnvelope();
    coarse.update(1, 1 / 30);
    fine.update(1, 1 / 60);
    fine.update(1, 1 / 60);
    expect(fine.value).toBeCloseTo(coarse.value, 6);
  });

  it("settles springs and stays stable through long frames", () => {
    const spring = new SpringScalar(0);
    let peak = 0;
    for (let i = 0; i < 60; i++) peak = Math.max(peak, spring.update(5, 0.1));
    expect(spring.value).toBeCloseTo(5, 3);
    expect(peak).toBeLessThan(6);
  });
});

describe("ArchetypeCenterpieces", () => {
  it("shows exactly one centerpiece per archetype and animates it with finite transforms", () => {
    const library = new ArenaGeometryLibrary("low");
    const palette = [
      new THREE.Color("#ff1e56"),
      new THREE.Color("#00d4ff"),
      new THREE.Color("#7b2dff"),
    ] as const;
    const kit = new PbrMaterialKit(null);
    const pieces = new ArchetypeCenterpieces(library, kit, palette);
    kit.applyTier("low", false);
    for (const archetype of [
      "disco_ball",
      "cosmic_nebula",
      "neon_tunnel",
      "liquid_horizon",
      "wireframe_grid",
      "velvet_lounge",
    ] as const) {
      pieces.setArchetype(archetype);
      expect(pieces.group.children.filter((c) => c.visible)).toHaveLength(1);
      for (let i = 0; i < 120; i++) pieces.update({ ...FRAME, t: i / 60 });
      pieces.group.updateMatrixWorld(true);
      pieces.group.traverse((o) => {
        expect(o.matrixWorld.elements.every(Number.isFinite)).toBe(true);
        if (o instanceof THREE.InstancedMesh) {
          expect(o.instanceMatrix.array.every(Number.isFinite)).toBe(true);
        }
      });
    }
    pieces.dispose();
    expect(pieces.group.children).toHaveLength(0);
    kit.dispose();
    library.dispose();
  });
});
