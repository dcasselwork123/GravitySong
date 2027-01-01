import * as THREE from "three";
import type { QualityTierConfig } from "./quality";

/**
 * Derivative-filtered "pristine" grid (after Ben Golus). Lines never get thinner than a pixel; they
 * fade by true coverage instead, and converge to the average grid brightness once cells go sub-pixel.
 * `scroll` is kept out of the derivatives so a large offset cannot add float noise to them.
 */
export const ANALYTIC_GRID_GLSL = /* glsl */ `
float analyticGrid(vec2 uv, vec2 scroll, vec2 lineWidth) {
  vec2 dx = dFdx(uv);
  vec2 dy = dFdy(uv);
  vec2 deriv = max(vec2(length(vec2(dx.x, dy.x)), length(vec2(dx.y, dy.y))), vec2(1e-5));
  vec2 drawWidth = clamp(lineWidth, deriv, vec2(0.5));
  vec2 aa = deriv * 1.5;
  vec2 tri = 1.0 - abs(fract(uv + scroll) * 2.0 - 1.0);
  vec2 g = 1.0 - smoothstep(drawWidth - aa, drawWidth + aa, tri);
  g *= clamp(lineWidth / drawWidth, 0.0, 1.0);
  g = mix(g, lineWidth, clamp(deriv * 2.0 - 1.0, 0.0, 1.0));
  return mix(g.x, 1.0, g.y);
}
`;

export const MAX_ARCH_LIGHTS = 5;
export const WAVE_GRID_CELLS_PER_UNIT = 0.65;
const GRID_SCROLL_SPEED = 7.5;

const DECK_LANES = 4;
const DECK_GRID_Z = 0.5;
const MAX_REFLECTION_HEIGHT = 720;
const CLIP_BIAS = 0.003;

/** Grid phase wrapped on the CPU so it stays precise over hours-long sessions. */
export function gridScrollPhase(t: number, cellsPerUnit: number): number {
  return (t * GRID_SCROLL_SPEED * cellsPerUnit) % 1;
}

export interface ArchLightSource {
  group: THREE.Object3D;
  neonMat: THREE.MeshStandardMaterial;
}

/** Feeds live stage light positions to the wave shader for its analytic glints and arch reflections. */
export function updateWaveLighting(
  waveMat: THREE.ShaderMaterial,
  t: number,
  keyLight: THREE.PointLight | null,
  rimLight: THREE.PointLight | null,
  arches: readonly ArchLightSource[]
): void {
  const u = waveMat.uniforms;
  u.uGridScroll!.value = gridScrollPhase(t, WAVE_GRID_CELLS_PER_UNIT);
  if (keyLight) (u.uKeyPos!.value as THREE.Vector3).copy(keyLight.position);
  if (rimLight) (u.uRimPos!.value as THREE.Vector3).copy(rimLight.position);
  const slots = u.uArchLights!.value as THREE.Vector4[];
  for (let i = 0; i < slots.length; i++) {
    const arch = arches[i];
    if (!arch) {
      slots[i]!.set(0, 0, 0, 0);
      continue;
    }
    const { emissive, emissiveIntensity } = arch.neonMat;
    slots[i]!.set(
      emissive.r * emissiveIntensity,
      emissive.g * emissiveIntensity,
      emissive.b * emissiveIntensity,
      arch.group.position.z
    );
  }
}

/**
 * Half-res mirrored render of the scene about a horizontal plane.
 * Runs as an explicit pass rather than from onBeforeRender, so composer passes cannot re-trigger it.
 */
export class PlanarReflection {
  public readonly camera = new THREE.PerspectiveCamera();
  public readonly textureMatrix = new THREE.Matrix4();

  private target: THREE.WebGLRenderTarget | null = null;
  private readonly rotation = new THREE.Matrix4();
  private readonly look = new THREE.Vector3();
  private readonly corner = new THREE.Vector3();
  private readonly plane = new THREE.Plane();
  private readonly clipPlane = new THREE.Vector4();
  private readonly q = new THREE.Vector4();
  private readonly bufferSize = new THREE.Vector2();

  constructor(
    private readonly planeY: number,
    private readonly farEdge: readonly [THREE.Vector3, THREE.Vector3]
  ) {}

  public get texture(): THREE.Texture | null {
    return this.target?.texture ?? null;
  }

  public resize(renderer: THREE.WebGLRenderer, scale: number): void {
    renderer.getDrawingBufferSize(this.bufferSize);
    const s = Math.min(scale, MAX_REFLECTION_HEIGHT / Math.max(1, this.bufferSize.y));
    const w = Math.max(1, Math.floor(this.bufferSize.x * s));
    const h = Math.max(1, Math.floor(this.bufferSize.y * s));
    if (this.target) {
      this.target.setSize(w, h);
      return;
    }
    this.target = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      samples: 4,
    });
    this.target.texture.name = "ReflectiveFloor.planar";
    this.target.scissorTest = true;
  }

  /** Mirrors `source` about the plane. Returns false when it is below the plane and sees no reflection. */
  public updateCamera(source: THREE.PerspectiveCamera): boolean {
    source.updateMatrixWorld();
    const cam = this.camera;
    cam.position.setFromMatrixPosition(source.matrixWorld);
    if (cam.position.y <= this.planeY + source.near) return false;

    this.rotation.extractRotation(source.matrixWorld);
    this.look.set(0, 0, -1).applyMatrix4(this.rotation).add(cam.position);
    this.look.y = 2 * this.planeY - this.look.y;
    cam.position.y = 2 * this.planeY - cam.position.y;
    cam.up.set(0, 1, 0).applyMatrix4(this.rotation);
    cam.up.y = -cam.up.y;
    cam.lookAt(this.look);
    cam.near = source.near;
    cam.far = source.far;
    cam.updateMatrixWorld();
    cam.projectionMatrix.copy(source.projectionMatrix);

    this.textureMatrix
      .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(cam.projectionMatrix)
      .multiply(cam.matrixWorldInverse);

    this.applyObliqueNearPlane();
    return true;
  }

  public render(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    source: THREE.PerspectiveCamera,
    hidden: readonly THREE.Object3D[]
  ): boolean {
    const target = this.target;
    if (!target || !this.updateCamera(source)) return false;
    target.scissor.set(0, 0, target.width, this.scissorHeight(source, target.height));

    const prevTarget = renderer.getRenderTarget();
    const prevXr = renderer.xr.enabled;
    const prevShadowUpdate = renderer.shadowMap.autoUpdate;
    const prevVisible = hidden.map((o) => o.visible);
    for (const o of hidden) o.visible = false;
    try {
      renderer.xr.enabled = false;
      renderer.shadowMap.autoUpdate = false;
      renderer.setRenderTarget(target);
      // Clearing depth requires depthMask on; a previous pass may have left it off
      renderer.state.buffers.depth.setMask(true);
      if (!renderer.autoClear) renderer.clear();
      renderer.render(scene, this.camera);
    } finally {
      hidden.forEach((o, i) => {
        o.visible = prevVisible[i]!;
      });
      renderer.xr.enabled = prevXr;
      renderer.shadowMap.autoUpdate = prevShadowUpdate;
      renderer.setRenderTarget(prevTarget);
    }
    return true;
  }

  public dispose(): void {
    this.target?.dispose();
    this.target = null;
  }

  /** The deck never rises above its far edge on screen, so rows above that are never sampled. */
  private scissorHeight(source: THREE.PerspectiveCamera, height: number): number {
    let top = -1;
    for (const edge of this.farEdge) {
      this.corner.copy(edge).applyMatrix4(source.matrixWorldInverse);
      if (this.corner.z > -source.near) return height;
      top = Math.max(top, this.corner.applyMatrix4(source.projectionMatrix).y);
    }
    const rows = Math.ceil((top * 0.5 + 0.5) * height + height * 0.03);
    return Math.min(height, Math.max(1, rows));
  }

  /** Lengyel oblique near plane: clips geometry beneath the deck out of the mirrored view. */
  private applyObliqueNearPlane(): void {
    const proj = this.camera.projectionMatrix;
    this.plane.normal.set(0, 1, 0);
    this.plane.constant = -this.planeY;
    this.plane.applyMatrix4(this.camera.matrixWorldInverse);
    const { normal, constant } = this.plane;
    this.clipPlane.set(normal.x, normal.y, normal.z, constant);

    const e = proj.elements;
    this.q.set(
      (Math.sign(this.clipPlane.x) + e[8]!) / e[0]!,
      (Math.sign(this.clipPlane.y) + e[9]!) / e[5]!,
      -1,
      (1 + e[10]!) / e[14]!
    );
    this.clipPlane.multiplyScalar(2 / this.clipPlane.dot(this.q));
    e[2] = this.clipPlane.x;
    e[6] = this.clipPlane.y;
    e[10] = this.clipPlane.z + 1 - CLIP_BIAS;
    e[14] = this.clipPlane.w;
    this.camera.projectionMatrixInverse.copy(proj).invert();
  }
}

export interface ReflectiveFloorOptions {
  width: number;
  length: number;
  /** Centre of the deck's top surface. */
  position: THREE.Vector3;
  /** Objects skipped in the mirrored pass (the floor itself and costly or invisible layers). */
  hiddenInReflection: readonly THREE.Object3D[];
}

export interface ReflectiveFloorFrame {
  t: number;
  colorA: THREE.Color;
  colorB: THREE.Color;
  low: number;
  kick: number;
  pulse: number;
  fogDensity: number;
}

/**
 * Additive glass layer over the obsidian runway: analytic lane grid on every tier, plus the planar
 * reflection on tiers that enable it. Additive, so it does not depend on transparent draw order.
 */
export class ReflectiveFloor {
  public readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly reflection: PlanarReflection;
  private readonly hidden: readonly THREE.Object3D[];
  private reflectionEnabled = false;

  constructor(opts: ReflectiveFloorOptions) {
    const { width, length, position } = opts;
    const farZ = position.z - length / 2;
    this.reflection = new PlanarReflection(position.y, [
      new THREE.Vector3(position.x - width / 2, position.y, farZ),
      new THREE.Vector3(position.x + width / 2, position.y, farZ),
    ]);

    const geometry = new THREE.PlaneGeometry(width, length);
    geometry.rotateX(-Math.PI / 2);
    this.mesh = new THREE.Mesh(
      geometry,
      createDeckMaterial(width, this.reflection.textureMatrix)
    );
    this.mesh.name = "ReflectiveFloor";
    this.mesh.position.copy(position);
    this.hidden = [this.mesh, ...opts.hiddenInReflection];
  }

  /** Call after the renderer has been sized. Frees the reflection target on tiers that do not use it. */
  public applyQuality(renderer: THREE.WebGLRenderer, cfg: QualityTierConfig): void {
    this.reflectionEnabled = cfg.usePlanarReflection;
    if (this.reflectionEnabled) {
      this.reflection.resize(renderer, cfg.planarReflectionScale);
    } else {
      this.reflection.dispose();
    }
    this.setReflectionActive(false);
  }

  public update(frame: ReflectiveFloorFrame): void {
    const u = this.mesh.material.uniforms;
    u.uTime!.value = frame.t;
    u.uGridScroll!.value = gridScrollPhase(frame.t, DECK_GRID_Z);
    (u.uColorA!.value as THREE.Color).copy(frame.colorA);
    (u.uColorB!.value as THREE.Color).copy(frame.colorB);
    u.uLow!.value = frame.low;
    u.uKick!.value = frame.kick;
    u.uPulse!.value = frame.pulse;
    u.uFogDensity!.value = frame.fogDensity;
  }

  /** Call once per frame before the main render. `allow` is false for lightweight background frames. */
  public renderReflection(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    allow: boolean
  ): void {
    const rendered =
      allow &&
      this.reflectionEnabled &&
      this.reflection.render(renderer, scene, camera, this.hidden);
    this.setReflectionActive(rendered);
  }

  public dispose(): void {
    this.reflectionEnabled = false;
    this.setReflectionActive(false);
    this.reflection.dispose();
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }

  private setReflectionActive(active: boolean): void {
    const u = this.mesh.material.uniforms;
    u.uReflectionOn!.value = active ? 1 : 0;
    u.tReflection!.value = active ? this.reflection.texture : null;
  }
}

function createDeckMaterial(
  width: number,
  textureMatrix: THREE.Matrix4
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      tReflection: { value: null },
      uReflectionOn: { value: 0 },
      uTextureMatrix: { value: textureMatrix },
      uHalfWidth: { value: width / 2 },
      uTime: { value: 0 },
      uGridScroll: { value: 0 },
      uColorA: { value: new THREE.Color() },
      uColorB: { value: new THREE.Color() },
      uLow: { value: 0 },
      uKick: { value: 0 },
      uPulse: { value: 0 },
      uFogDensity: { value: 0.014 },
    },
    vertexShader: /* glsl */ `
      uniform mat4 uTextureMatrix;
      varying vec3 vWorldPos;
      varying vec2 vLocal;
      varying vec4 vReflUv;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vLocal = position.xz;
        vReflUv = uTextureMatrix * wp;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tReflection;
      uniform float uReflectionOn;
      uniform float uHalfWidth;
      uniform float uTime;
      uniform float uGridScroll;
      uniform vec3 uColorA;
      uniform vec3 uColorB;
      uniform float uLow;
      uniform float uKick;
      uniform float uPulse;
      uniform float uFogDensity;
      varying vec3 vWorldPos;
      varying vec2 vLocal;
      varying vec4 vReflUv;

      ${ANALYTIC_GRID_GLSL}

      void main() {
        vec3 toCam = cameraPosition - vWorldPos;
        float dist = length(toCam);
        vec3 V = toCam / dist;
        float fresnel = pow(1.0 - clamp(V.y, 0.0, 1.0), 5.0);

        float lateral = vLocal.x / uHalfWidth;
        vec3 sideCol = mix(uColorA, uColorB, smoothstep(-0.8, 0.8, lateral));

        vec2 gridUv = vec2((lateral * 0.5 + 0.5) * ${DECK_LANES.toFixed(1)}, vLocal.y * ${DECK_GRID_Z.toFixed(2)});
        vec2 scroll = vec2(0.0, uGridScroll);
        float core = analyticGrid(gridUv, scroll, vec2(0.018, 0.022));
        float halo = analyticGrid(gridUv, scroll, vec2(0.10, 0.12));
        float gridGlow = core * 0.34 + halo * 0.045;
        vec3 col = sideCol * gridGlow * (0.75 + uKick * 0.55 + uPulse * 0.25);

        if (uReflectionOn > 0.5) {
          vec2 uv = vReflUv.xy / vReflUv.w;
          // Liquid-glass wobble, scaled by distance so it stays constant in world space
          vec2 ripple = vec2(
            sin(vLocal.y * 1.9 + uTime * 1.6) + 0.5 * sin(vLocal.y * 3.7 - vLocal.x * 2.1 - uTime * 2.3),
            cos(vLocal.x * 2.3 - uTime * 1.3 + vLocal.y * 0.8)
          );
          uv += ripple * (0.007 + uLow * 0.008 + uKick * 0.006) / max(dist * 0.35, 1.0);

          // Five taps approximate the satin roughness of the obsidian
          vec2 r = vec2(0.0011, 0.0030);
          vec3 refl = textureLod(tReflection, uv, 0.0).rgb * 0.32;
          refl += textureLod(tReflection, uv + r * vec2(0.9, 0.4), 0.0).rgb * 0.17;
          refl += textureLod(tReflection, uv + r * vec2(-0.4, 0.9), 0.0).rgb * 0.17;
          refl += textureLod(tReflection, uv + r * vec2(-0.9, -0.4), 0.0).rgb * 0.17;
          refl += textureLod(tReflection, uv + r * vec2(0.4, -0.9), 0.0).rgb * 0.17;
          col += min(refl, vec3(2.0)) * mix(0.18, 0.28, fresnel);
        }

        float fogAmount = dist * uFogDensity;
        float edge = 1.0 - smoothstep(0.97, 1.0, abs(lateral));
        gl_FragColor = vec4(col * exp(-fogAmount * fogAmount) * edge, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}
