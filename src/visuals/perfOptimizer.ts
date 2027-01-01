import * as THREE from "three";

/**
 * Makes a lit material read its per-instance color as HDR emissive radiance instead of
 * tinting the diffuse albedo, so one draw call can hold many independently glowing bars.
 */
export function enableInstancedEmissive<T extends THREE.MeshStandardMaterial>(mat: T): T {
  mat.emissive.set(0xffffff);
  mat.emissiveIntensity = 1;
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <color_fragment>", "")
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        #ifdef USE_COLOR
          totalEmissiveRadiance *= vColor;
        #endif`
      );
  };
  mat.customProgramCacheKey = () => "instanced-emissive";
  return mat;
}

export interface InstancedBatchOptions {
  /** Instances move after creation: streams matrices and skips (stale) batch culling bounds. */
  dynamic?: boolean;
}

/** Fixed-size THREE.InstancedMesh with allocation-free per-instance transform/color writes. */
export class InstancedBatch {
  public readonly mesh: THREE.InstancedMesh;
  public readonly count: number;

  private static readonly matrix = new THREE.Matrix4();
  private static readonly position = new THREE.Vector3();
  private static readonly quaternion = new THREE.Quaternion();
  private static readonly scale = new THREE.Vector3();
  private static readonly color = new THREE.Color();
  private static readonly zAxis = new THREE.Vector3(0, 0, 1);

  constructor(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    count: number,
    opts: InstancedBatchOptions = {}
  ) {
    this.count = count;
    this.mesh = new THREE.InstancedMesh(geometry, material, count);
    if (opts.dynamic) {
      this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.mesh.frustumCulled = false;
    }
  }

  public setTransform(
    index: number,
    x: number,
    y: number,
    z: number,
    rotationZ = 0,
    scaleX = 1,
    scaleY = scaleX,
    scaleZ = scaleX
  ): void {
    const { matrix, position, quaternion, scale, zAxis } = InstancedBatch;
    position.set(x, y, z);
    quaternion.setFromAxisAngle(zAxis, rotationZ);
    scale.set(scaleX, scaleY, scaleZ);
    this.mesh.setMatrixAt(index, matrix.compose(position, quaternion, scale));
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public setColor(index: number, color: THREE.Color, intensity = 1): void {
    this.mesh.setColorAt(
      index,
      InstancedBatch.color.copy(color).multiplyScalar(intensity)
    );
    const attr = this.mesh.instanceColor!;
    attr.setUsage(THREE.DynamicDrawUsage);
    attr.needsUpdate = true;
  }

  /** Frees the per-instance GPU buffers. Geometry and material belong to the caller. */
  public dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.dispose();
  }
}

export interface ShaderWarmupVariant {
  /** Render target the scene pass draws into, or null for the canvas. */
  target: THREE.WebGLRenderTarget | null;
  environment: THREE.Texture | null;
}

/**
 * Compiles every scene material (hidden archetypes included) for each variant.
 * Tone mapping, output color space and env maps are baked into the program, so each
 * render path needs its own compile. The last variant should be the active one.
 */
export function warmUpShaders(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  variants: readonly ShaderWarmupVariant[]
): void {
  const prevTarget = renderer.getRenderTarget();
  const prevEnvironment = scene.environment;
  try {
    for (const variant of variants) {
      renderer.setRenderTarget(variant.target);
      scene.environment = variant.environment;
      renderer.compile(scene, camera);
    }
  } catch (err) {
    console.warn("[Stage] Shader warmup failed; shaders will compile on first use:", err);
  } finally {
    scene.environment = prevEnvironment;
    renderer.setRenderTarget(prevTarget);
  }
}

interface DisjointTimerQueryExt {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
}

const MAX_PENDING_QUERIES = 4;

/**
 * Non-blocking GPU frame timer over EXT_disjoint_timer_query_webgl2.
 * Every method is a no-op when the browser does not expose the extension.
 */
export class GpuFrameTimer {
  private ext: DisjointTimerQueryExt | null;
  private pending: WebGLQuery[] = [];
  private active: WebGLQuery | null = null;
  private frame = 0;
  private contextLost = false;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly sampleEveryFrames = 4
  ) {
    this.ext = this.loadExtension();
  }

  public get available(): boolean {
    return this.ext !== null;
  }

  public begin(): void {
    if (this.gl.isContextLost()) {
      this.contextLost = true;
      this.pending.length = 0;
      this.active = null;
      return;
    }
    if (this.contextLost) {
      // Extensions must be re-requested after a context restore.
      this.contextLost = false;
      this.ext = this.loadExtension();
    }
    if (!this.ext || this.active) return;
    if (this.frame++ % this.sampleEveryFrames !== 0) return;
    if (this.pending.length >= MAX_PENDING_QUERIES) return;
    const query = this.gl.createQuery();
    if (!query) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, query);
    this.active = query;
  }

  public end(): void {
    if (!this.ext || !this.active) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push(this.active);
    this.active = null;
  }

  /** Returns the newest finished GPU time in ms, or null when none is ready. */
  public poll(): number | null {
    if (!this.ext || this.pending.length === 0) return null;
    const { gl } = this;
    if (gl.getParameter(this.ext.GPU_DISJOINT_EXT)) {
      this.discardPending();
      return null;
    }
    let latest: number | null = null;
    while (
      this.pending.length > 0 &&
      gl.getQueryParameter(this.pending[0]!, gl.QUERY_RESULT_AVAILABLE)
    ) {
      const query = this.pending.shift()!;
      latest = Number(gl.getQueryParameter(query, gl.QUERY_RESULT)) / 1e6;
      gl.deleteQuery(query);
    }
    return latest;
  }

  /** Drops in-flight samples, e.g. after a tier or resolution change. */
  public discardPending(): void {
    for (const query of this.pending) this.gl.deleteQuery(query);
    this.pending.length = 0;
  }

  public dispose(): void {
    this.end();
    this.discardPending();
    this.ext = null;
  }

  private loadExtension(): DisjointTimerQueryExt | null {
    return this.gl.getExtension(
      "EXT_disjoint_timer_query_webgl2"
    ) as DisjointTimerQueryExt | null;
  }
}
