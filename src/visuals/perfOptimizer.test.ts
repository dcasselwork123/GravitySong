import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { GpuFrameTimer, InstancedBatch, warmUpShaders } from "./perfOptimizer";

describe("InstancedBatch", () => {
  it("writes per-instance transforms and HDR colors into one mesh", () => {
    const parent = new THREE.Group();
    const batch = new InstancedBatch(
      new THREE.BoxGeometry(),
      new THREE.MeshBasicMaterial(),
      3,
      { dynamic: true }
    );
    parent.add(batch.mesh);
    batch.setTransform(1, 2, 3, 4, 0, 1, 5, 1);
    batch.setColor(1, new THREE.Color(1, 0.5, 0), 2);

    const matrix = new THREE.Matrix4();
    batch.mesh.getMatrixAt(1, matrix);
    expect(new THREE.Vector3().setFromMatrixPosition(matrix).toArray()).toEqual([2, 3, 4]);
    expect(new THREE.Vector3().setFromMatrixScale(matrix).y).toBeCloseTo(5);

    const color = new THREE.Color();
    batch.mesh.getColorAt(1, color);
    expect(color.toArray()).toEqual([2, 1, 0]);
    expect(batch.mesh.frustumCulled).toBe(false);

    batch.dispose();
    expect(parent.children).toHaveLength(0);
  });
});

describe("warmUpShaders", () => {
  it("compiles each variant and restores state even when compile throws", () => {
    const scene = new THREE.Scene();
    const environment = new THREE.Texture();
    scene.environment = environment;
    const target = new THREE.WebGLRenderTarget(1, 1);
    let current: THREE.WebGLRenderTarget | null = null;
    const seen: unknown[] = [];
    const renderer = {
      getRenderTarget: () => current,
      setRenderTarget: (next: THREE.WebGLRenderTarget | null) => {
        current = next;
      },
      compile: () => {
        seen.push([current, scene.environment]);
        if (seen.length === 2) throw new Error("boom");
      },
    } as unknown as THREE.WebGLRenderer;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    warmUpShaders(renderer, scene, new THREE.Camera(), [
      { target: null, environment: null },
      { target, environment },
    ]);

    expect(seen).toEqual([
      [null, null],
      [target, environment],
    ]);
    expect(current).toBeNull();
    expect(scene.environment).toBe(environment);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe("GpuFrameTimer", () => {
  function createFakeGl(hasExtension = true) {
    const state = { ready: false, disjoint: false, lost: false, live: 0, begun: 0 };
    const gl = {
      QUERY_RESULT_AVAILABLE: 1,
      QUERY_RESULT: 2,
      isContextLost: () => state.lost,
      getExtension: () =>
        hasExtension ? { TIME_ELAPSED_EXT: 10, GPU_DISJOINT_EXT: 11 } : null,
      createQuery: () => {
        state.live++;
        return {};
      },
      deleteQuery: () => {
        state.live--;
      },
      beginQuery: () => {
        state.begun++;
      },
      endQuery: () => {},
      getParameter: () => state.disjoint,
      getQueryParameter: (_query: unknown, name: number) =>
        name === 1 ? state.ready : 4_500_000,
    } as unknown as WebGL2RenderingContext;
    return { gl, state };
  }

  function frame(timer: GpuFrameTimer): void {
    timer.begin();
    timer.end();
  }

  it("is inert when the extension is unavailable", () => {
    const { gl, state } = createFakeGl(false);
    const timer = new GpuFrameTimer(gl);
    frame(timer);
    expect(timer.available).toBe(false);
    expect(timer.poll()).toBeNull();
    expect(state.begun).toBe(0);
  });

  it("reports milliseconds once results are ready and frees the query", () => {
    const { gl, state } = createFakeGl();
    const timer = new GpuFrameTimer(gl, 1);
    frame(timer);
    expect(timer.poll()).toBeNull();
    state.ready = true;
    expect(timer.poll()).toBeCloseTo(4.5);
    expect(state.live).toBe(0);
  });

  it("caps in-flight queries and discards disjoint samples", () => {
    const { gl, state } = createFakeGl();
    const timer = new GpuFrameTimer(gl, 1);
    for (let i = 0; i < 20; i++) frame(timer);
    expect(state.begun).toBe(4);
    state.ready = true;
    state.disjoint = true;
    expect(timer.poll()).toBeNull();
    expect(state.live).toBe(0);
  });

  it("resumes sampling after a context loss and restore", () => {
    const { gl, state } = createFakeGl();
    const timer = new GpuFrameTimer(gl, 1);
    frame(timer);
    state.lost = true;
    frame(timer);
    state.lost = false;
    state.ready = true;
    frame(timer);
    expect(timer.poll()).toBeCloseTo(4.5);
  });
});
