import type {
  PhoneVisualMode,
  StudioStatePayload,
  StudioTelemetryEvent,
} from "./protocol";
import type { HexPalette } from "../types/session";

export type VisualViewSize = "mini" | "compact" | "expanded";

export interface LightVisualsOptions {
  initialMode?: PhoneVisualMode;
  initialSize?: VisualViewSize;
  onModeChange?: (mode: PhoneVisualMode) => void;
}

export interface LightVisualsController {
  updateState(state: StudioStatePayload): void;
  pushTelemetry(ev: StudioTelemetryEvent): void;
  setMode(mode: PhoneVisualMode): void;
  getMode(): PhoneVisualMode;
  setSize(size: VisualViewSize): void;
  getSize(): VisualViewSize;
  attachAnalyser(analyser: AnalyserNode | null): void;
  destroy(): void;
}

export interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface ParsedPalette {
  readonly c1: RgbColor;
  readonly c2: RgbColor;
  readonly c3: RgbColor;
  readonly hex: HexPalette;
}

export interface RenderBudget {
  readonly maxFps: number;
  readonly frameIntervalMs: number;
  readonly maxDpr: number;
  readonly effectiveDpr: number;
  readonly maxParticles: number;
}

export interface BeatPhaseResult {
  readonly beatPhase: number;
  readonly beatIndex: number;
  readonly beatInBar: number;
  readonly pulse: number;
}

export const SPECTRUM_BAR_COUNT = 16;
export const MAX_PARTICLES = 24;

export const VISUAL_SIZE_HEIGHTS: Readonly<Record<VisualViewSize, number>> = {
  mini: 40,
  compact: 96,
  expanded: 190,
};

const DEFAULT_PALETTE_HEX: HexPalette = ["#ff3b9a", "#00e5ff", "#6a3dff"];
const DEFAULT_C1: RgbColor = { r: 255, g: 59, b: 154 };
const DEFAULT_C2: RgbColor = { r: 0, g: 229, b: 255 };
const DEFAULT_C3: RgbColor = { r: 106, g: 61, b: 255 };

const TELEMETRY_STALE_MS = 650;
const MIN_BPM = 40;
const MAX_BPM = 240;
const DEFAULT_BPM = 120;
const TWO_PI = Math.PI * 2;

export function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

export function clampBpm(bpm: number): number {
  if (!Number.isFinite(bpm) || bpm <= 0) return DEFAULT_BPM;
  if (bpm < MIN_BPM) return MIN_BPM;
  if (bpm > MAX_BPM) return MAX_BPM;
  return bpm;
}

export function parseHexColor(
  hex: string | undefined | null,
  fallback: RgbColor = DEFAULT_C1
): RgbColor {
  if (typeof hex !== "string") return fallback;
  const trimmed = hex.trim();
  const clean = trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;

  if (clean.length === 3) {
    const r = Number.parseInt(clean.charAt(0) + clean.charAt(0), 16);
    const g = Number.parseInt(clean.charAt(1) + clean.charAt(1), 16);
    const b = Number.parseInt(clean.charAt(2) + clean.charAt(2), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return fallback;
    return { r, g, b };
  }

  if (clean.length === 6 || clean.length === 8) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return fallback;
    return { r, g, b };
  }

  return fallback;
}

export function parsePalette(
  palette?: readonly string[] | null
): ParsedPalette {
  const raw0 = palette && palette.length > 0 ? palette[0] : undefined;
  const raw1 = palette && palette.length > 1 ? palette[1] : undefined;
  const raw2 = palette && palette.length > 2 ? palette[2] : undefined;

  const c1 = parseHexColor(raw0, DEFAULT_C1);
  const c2 = parseHexColor(raw1, DEFAULT_C2);
  const c3 = parseHexColor(raw2, DEFAULT_C3);

  const hex0 =
    typeof raw0 === "string" && raw0.trim().length > 0
      ? raw0.trim()
      : DEFAULT_PALETTE_HEX[0];
  const hex1 =
    typeof raw1 === "string" && raw1.trim().length > 0
      ? raw1.trim()
      : DEFAULT_PALETTE_HEX[1];
  const hex2 =
    typeof raw2 === "string" && raw2.trim().length > 0
      ? raw2.trim()
      : DEFAULT_PALETTE_HEX[2];

  return {
    c1,
    c2,
    c3,
    hex: [hex0, hex1, hex2],
  };
}

export function rgbaString(color: RgbColor, alpha: number): string {
  const a = clamp01(alpha);
  const roundedAlpha = Math.round(a * 1000) / 1000;
  return `rgba(${color.r}, ${color.g}, ${color.b}, ${roundedAlpha})`;
}

export function getRenderBudget(
  mode: PhoneVisualMode,
  devicePixelRatio = 1
): RenderBudget {
  const safeDpr =
    Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
      ? devicePixelRatio
      : 1;

  if (mode === "minimal") {
    const maxFps = 15;
    const maxDpr = 1.0;
    return {
      maxFps,
      frameIntervalMs: 1000 / maxFps,
      maxDpr,
      effectiveDpr: Math.min(safeDpr, maxDpr),
      maxParticles: 0,
    };
  }

  const maxFps = 30;
  const maxDpr = 1.5;
  return {
    maxFps,
    frameIntervalMs: 1000 / maxFps,
    maxDpr,
    effectiveDpr: Math.min(safeDpr, maxDpr),
    maxParticles: MAX_PARTICLES,
  };
}

export function getSizeHeightPx(size: VisualViewSize): number {
  return VISUAL_SIZE_HEIGHTS[size];
}

export function nextVisualSize(size: VisualViewSize): VisualViewSize {
  switch (size) {
    case "mini":
      return "compact";
    case "compact":
      return "expanded";
    case "expanded":
      return "mini";
  }
}

export function computeBeatPhase(
  nowMs: number,
  bpm: number,
  anchorMs: number,
  anchorBeatIndex: number,
  isPlaying: boolean
): BeatPhaseResult {
  const baseBeat =
    Number.isFinite(anchorBeatIndex) && anchorBeatIndex >= 0
      ? Math.floor(anchorBeatIndex)
      : 0;

  if (!isPlaying) {
    return {
      beatPhase: 0,
      beatIndex: baseBeat,
      beatInBar: baseBeat % 4,
      pulse: 0,
    };
  }

  const safeBpm = clampBpm(bpm);
  const elapsedMs = Math.max(0, nowMs - anchorMs);
  const elapsedBeats = (elapsedMs / 1000) * (safeBpm / 60);
  const wholeBeats = Math.floor(elapsedBeats);
  const beatPhase = elapsedBeats - wholeBeats;
  const beatIndex = baseBeat + wholeBeats;
  const beatInBar = ((beatIndex % 4) + 4) % 4;
  const pulse = Math.pow(1 - beatPhase, 2.6);

  return {
    beatPhase,
    beatIndex,
    beatInBar,
    pulse,
  };
}

export function buildTargetSpectrum(
  out: Float32Array,
  bass: number,
  mid: number,
  high: number,
  beatPhase: number,
  beatPulse: number,
  isPlaying: boolean
): void {
  const count = out.length;
  if (count === 0) return;

  const b = clamp01(bass);
  const m = clamp01(mid);
  const h = clamp01(high);
  const pulse = clamp01(beatPulse);

  if (!isPlaying && b <= 0.001 && m <= 0.001 && h <= 0.001) {
    for (let i = 0; i < count; i++) {
      out[i] = 0.04;
    }
    return;
  }

  const denom = count > 1 ? count - 1 : 1;
  for (let i = 0; i < count; i++) {
    const t = i / denom; // 0 = sub-bass, 0.5 = mid, 1 = air/high
    let bandEnergy: number;
    if (t < 0.35) {
      const k = t / 0.35;
      bandEnergy = b * (1 - k * 0.35) + m * (k * 0.35);
    } else if (t < 0.72) {
      const k = (t - 0.35) / 0.37;
      bandEnergy = m * (1 - Math.abs(k - 0.5) * 0.3) + b * (1 - k) * 0.25 + h * k * 0.25;
    } else {
      const k = (t - 0.72) / 0.28;
      bandEnergy = h * (0.75 + k * 0.25) + m * (1 - k) * 0.3;
    }

    const wave =
      0.5 + 0.5 * Math.sin(beatPhase * TWO_PI * 2 + i * 0.65);
    const kickLift = (1 - t * 0.7) * pulse * 0.32;
    const motion = isPlaying ? 0.06 + wave * 0.14 : 0.04;
    out[i] = clamp01(motion + bandEnergy * 0.85 + kickLift);
  }
}

export function sampleAnalyserToSpectrum(
  analyserBins: Uint8Array,
  out: Float32Array
): void {
  const barCount = out.length;
  const binCount = analyserBins.length;
  if (barCount === 0) return;

  if (binCount === 0) {
    for (let i = 0; i < barCount; i++) {
      out[i] = 0;
    }
    return;
  }

  // Perceptual log-spaced bin grouping covering ~20Hz..14kHz (first 75% of bins)
  const usableBins = Math.max(barCount, Math.floor(binCount * 0.75));
  let prevEnd = 0;

  for (let i = 0; i < barCount; i++) {
    const frac = (i + 1) / barCount;
    const curved = Math.pow(frac, 1.55);
    let end = Math.max(prevEnd + 1, Math.round(curved * usableBins));
    if (end > binCount) end = binCount;

    let sum = 0;
    let count = 0;
    for (let j = prevEnd; j < end; j++) {
      sum += analyserBins[j] ?? 0;
      count++;
    }

    const avg = count > 0 ? sum / (count * 255) : 0;
    // Slight high-frequency tilt compensation so upper bars remain lively
    const tilt = 1 + (i / barCount) * 0.25;
    out[i] = clamp01(avg * tilt);
    prevEnd = end;
    if (prevEnd >= binCount) prevEnd = binCount - 1;
  }
}

export function smoothSpectrumInPlace(
  current: Float32Array,
  target: Float32Array,
  attack = 0.42,
  release = 0.16
): void {
  const len = Math.min(current.length, target.length);
  const a = clamp01(attack);
  const r = clamp01(release);

  for (let i = 0; i < len; i++) {
    const prev = current[i] ?? 0;
    const next = clamp01(target[i] ?? 0);
    const factor = next >= prev ? a : r;
    current[i] = clamp01(prev + (next - prev) * factor);
  }
}

export function selectActiveLyric(
  lyrics: readonly string[] | undefined,
  beatIndex: number
): string {
  if (!lyrics || lyrics.length === 0) return "";

  let nonEmptyCount = 0;
  for (let i = 0; i < lyrics.length; i++) {
    const line = lyrics[i];
    if (typeof line === "string" && line.trim().length > 0) {
      nonEmptyCount++;
    }
  }
  if (nonEmptyCount === 0) return "";

  const safeBeat =
    Number.isFinite(beatIndex) && beatIndex >= 0 ? Math.floor(beatIndex) : 0;
  const targetSlot = Math.floor(safeBeat / 4) % nonEmptyCount;

  let seen = 0;
  for (let i = 0; i < lyrics.length; i++) {
    const line = lyrics[i];
    if (typeof line === "string") {
      const trimmed = line.trim();
      if (trimmed.length > 0) {
        if (seen === targetSlot) return trimmed;
        seen++;
      }
    }
  }

  return "";
}

export function formatWorldLabel(world: string | undefined): string {
  if (typeof world !== "string") return "STUDIO";
  const cleaned = world.trim().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  if (cleaned.length === 0) return "STUDIO";
  return cleaned.toUpperCase();
}

interface SparkParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  phase: number;
  colorSlot: 0 | 1 | 2;
}

interface PaletteStyles {
  bgTop: string;
  bgMid: string;
  bgBot: string;
  c1Full: string;
  c1Soft: string;
  c1Glow: string;
  c2Full: string;
  c2Soft: string;
  c2Glow: string;
  c3Full: string;
  c3Soft: string;
  gridStroke: string;
  particleColors: readonly [string, string, string];
}

function buildPaletteStyles(p: ParsedPalette): PaletteStyles {
  const dark1: RgbColor = {
    r: Math.round(p.c1.r * 0.14 + 7),
    g: Math.round(p.c1.g * 0.14 + 6),
    b: Math.round(p.c1.b * 0.14 + 14),
  };
  const dark2: RgbColor = {
    r: Math.round(p.c3.r * 0.18 + 6),
    g: Math.round(p.c3.g * 0.18 + 5),
    b: Math.round(p.c3.b * 0.18 + 16),
  };
  const dark3: RgbColor = {
    r: Math.round(p.c2.r * 0.12 + 5),
    g: Math.round(p.c2.g * 0.12 + 6),
    b: Math.round(p.c2.b * 0.12 + 12),
  };

  return {
    bgTop: rgbaString(dark2, 1),
    bgMid: rgbaString(dark1, 1),
    bgBot: rgbaString(dark3, 1),
    c1Full: rgbaString(p.c1, 0.95),
    c1Soft: rgbaString(p.c1, 0.38),
    c1Glow: rgbaString(p.c1, 0.18),
    c2Full: rgbaString(p.c2, 0.95),
    c2Soft: rgbaString(p.c2, 0.42),
    c2Glow: rgbaString(p.c2, 0.2),
    c3Full: rgbaString(p.c3, 0.92),
    c3Soft: rgbaString(p.c3, 0.35),
    gridStroke: rgbaString(p.c2, 0.16),
    particleColors: [
      rgbaString(p.c1, 0.85),
      rgbaString(p.c2, 0.85),
      rgbaString(p.c3, 0.85),
    ],
  };
}

function createInitialParticles(): SparkParticle[] {
  const list: SparkParticle[] = new Array<SparkParticle>(MAX_PARTICLES);
  for (let i = 0; i < MAX_PARTICLES; i++) {
    // Deterministic well-distributed seed values (no random jitter spikes)
    const u = ((i * 73 + 19) % 100) / 100;
    const v = ((i * 41 + 7) % 100) / 100;
    const slot = (i % 3) as 0 | 1 | 2;
    list[i] = {
      x: u,
      y: v,
      vx: ((i % 2 === 0 ? 1 : -1) * (0.012 + (i % 5) * 0.004)),
      vy: -(0.025 + (i % 4) * 0.012),
      size: 1.2 + (i % 4) * 0.65,
      alpha: 0.35 + (i % 5) * 0.12,
      phase: u * TWO_PI,
      colorSlot: slot,
    };
  }
  return list;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
): void {
  const r = Math.min(radius, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function sizeButtonLabel(size: VisualViewSize): string {
  switch (size) {
    case "mini":
      return "Mini";
    case "compact":
      return "Mid";
    case "expanded":
      return "Full";
  }
}

export function createLightVisuals(
  container: HTMLElement,
  opts?: LightVisualsOptions
): LightVisualsController {
  let mode: PhoneVisualMode = opts?.initialMode ?? "light";
  let size: VisualViewSize = opts?.initialSize ?? "compact";
  const onModeChange = opts?.onModeChange;

  let bpm = DEFAULT_BPM;
  let isPlaying = false;
  let worldLabel = "DISCO BALL";
  let lyrics: readonly string[] = [];
  let parsedPalette = parsePalette(DEFAULT_PALETTE_HEX);
  let paletteStyles = buildPaletteStyles(parsedPalette);

  // Beat clock & telemetry state
  let beatAnchorMs = typeof performance !== "undefined" ? performance.now() : 0;
  let beatAnchorIndex = 0;
  let lastTelemetryAt = -10_000;
  let telemetryRms = 0;
  let telemetryBass = 0;
  let telemetryMid = 0;
  let telemetryHigh = 0;

  // Smoothed energy scalars (no per-frame object allocations)
  let smoothEnergy = 0;
  let smoothBass = 0;
  let gridScroll = 0;

  // Pre-allocated typed arrays & fixed particle pool
  const spectrumCurrent = new Float32Array(SPECTRUM_BAR_COUNT);
  const spectrumTarget = new Float32Array(SPECTRUM_BAR_COUNT);
  const particles = createInitialParticles();

  let analyser: AnalyserNode | null = null;
  let analyserBins: Uint8Array<ArrayBuffer> | null = null;

  // DOM structure
  const wrapper = document.createElement("div");
  wrapper.className = "dlc-light-visuals";
  wrapper.style.position = "relative";
  wrapper.style.width = "100%";
  wrapper.style.height = `${getSizeHeightPx(size)}px`;
  wrapper.style.overflow = "hidden";
  wrapper.style.borderRadius = "12px";
  wrapper.style.userSelect = "none";
  wrapper.style.background = "#07060f";
  wrapper.style.transition = "height 180ms ease";

  const canvas = document.createElement("canvas");
  canvas.style.display = "block";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  wrapper.appendChild(canvas);

  const controls = document.createElement("div");
  controls.className = "dlc-light-visuals-controls";
  controls.style.position = "absolute";
  controls.style.top = "6px";
  controls.style.right = "6px";
  controls.style.display = "flex";
  controls.style.alignItems = "center";
  controls.style.gap = "4px";
  controls.style.zIndex = "2";

  const stylePillButton = (btn: HTMLButtonElement): void => {
    btn.type = "button";
    btn.style.appearance = "none";
    btn.style.border = "1px solid rgba(255,255,255,0.18)";
    btn.style.background = "rgba(10, 10, 20, 0.56)";
    btn.style.color = "rgba(255,255,255,0.88)";
    btn.style.fontSize = "10px";
    btn.style.fontWeight = "600";
    btn.style.letterSpacing = "0.03em";
    btn.style.lineHeight = "1.2";
    btn.style.padding = "3px 7px";
    btn.style.borderRadius = "999px";
    btn.style.cursor = "pointer";
    btn.style.backdropFilter = "blur(6px)";
  };

  const sizeBtn = document.createElement("button");
  stylePillButton(sizeBtn);
  sizeBtn.title = "Cycle visualizer height (Mini / Compact / Expanded)";

  const modeBtn = document.createElement("button");
  stylePillButton(modeBtn);
  modeBtn.title = "Toggle Light / Minimal visuals";

  const syncControlLabels = (): void => {
    sizeBtn.textContent = sizeButtonLabel(size);
    sizeBtn.setAttribute("aria-label", `Visualizer size: ${size}`);
    modeBtn.textContent = mode === "light" ? "Light" : "Min";
    modeBtn.setAttribute("aria-label", `Visual mode: ${mode}`);
  };
  syncControlLabels();

  controls.appendChild(sizeBtn);
  controls.appendChild(modeBtn);
  wrapper.appendChild(controls);
  container.appendChild(wrapper);

  const ctx = canvas.getContext("2d");

  let cssWidth = Math.max(1, wrapper.clientWidth || container.clientWidth || 320);
  let cssHeight = getSizeHeightPx(size);
  let budget = getRenderBudget(
    mode,
    typeof window !== "undefined" ? window.devicePixelRatio : 1
  );
  let gradientsDirty = true;
  let cachedBgGradient: CanvasGradient | null = null;
  let cachedBarGradient: CanvasGradient | null = null;

  let rafId = 0;
  let lastDrawTime = 0;
  let lastTickTime = 0;
  let destroyed = false;

  const resizeCanvas = (): void => {
    const dprSource =
      typeof window !== "undefined" ? window.devicePixelRatio : 1;
    budget = getRenderBudget(mode, dprSource);
    cssWidth = Math.max(
      1,
      wrapper.clientWidth || container.clientWidth || cssWidth || 320
    );
    cssHeight = Math.max(1, getSizeHeightPx(size));

    const targetW = Math.max(1, Math.round(cssWidth * budget.effectiveDpr));
    const targetH = Math.max(1, Math.round(cssHeight * budget.effectiveDpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      gradientsDirty = true;
    }
  };

  const ensureGradients = (g: CanvasRenderingContext2D): void => {
    if (!gradientsDirty && cachedBgGradient && cachedBarGradient) return;
    const bg = g.createLinearGradient(0, 0, cssWidth, cssHeight);
    bg.addColorStop(0, paletteStyles.bgTop);
    bg.addColorStop(0.52, paletteStyles.bgMid);
    bg.addColorStop(1, paletteStyles.bgBot);
    cachedBgGradient = bg;

    const bar = g.createLinearGradient(0, cssHeight, 0, cssHeight * 0.25);
    bar.addColorStop(0, paletteStyles.c3Full);
    bar.addColorStop(0.55, paletteStyles.c1Full);
    bar.addColorStop(1, paletteStyles.c2Full);
    cachedBarGradient = bar;
    gradientsDirty = false;
  };

  const drawLightMode = (
    g: CanvasRenderingContext2D,
    w: number,
    h: number,
    dtSec: number,
    beatPhase: number,
    beatIndex: number,
    beatPulse: number,
    energy: number,
    bass: number
  ): void => {
    // 1. Deep palette-tinted gradient backdrop
    ensureGradients(g);
    g.fillStyle = cachedBgGradient ?? paletteStyles.bgMid;
    g.fillRect(0, 0, w, h);

    // Subtle center ambient glow
    const cx = w * 0.5;
    const cy = h * 0.46;
    const glowR = Math.max(24, Math.min(w, h) * (0.42 + beatPulse * 0.14 + bass * 0.12));
    g.save();
    g.globalAlpha = 0.22 + beatPulse * 0.16;
    g.fillStyle = paletteStyles.c1Glow;
    g.beginPath();
    g.arc(cx, cy, glowR, 0, TWO_PI);
    g.fill();
    g.restore();

    // 2. Subtle perspective horizon grid scrolling with BPM
    if (h >= 72) {
      const horizonY = h * 0.56;
      const beatsPerSec = bpm / 60;
      if (isPlaying) {
        gridScroll = (gridScroll + dtSec * beatsPerSec * 0.5) % 1;
      }

      g.save();
      g.strokeStyle = paletteStyles.gridStroke;
      g.lineWidth = 1;

      // Horizontal perspective lines
      const hLines = 5;
      for (let i = 0; i < hLines; i++) {
        const depth = ((i + gridScroll) / hLines);
        const y = horizonY + Math.pow(depth, 1.7) * (h - horizonY);
        g.globalAlpha = 0.15 + depth * 0.45;
        g.beginPath();
        g.moveTo(0, y);
        g.lineTo(w, y);
        g.stroke();
      }

      // Converging vertical perspective lines
      const vLines = 8;
      g.globalAlpha = 0.28;
      for (let i = -vLines; i <= vLines; i++) {
        const topX = cx + i * (w * 0.055);
        const botX = cx + i * (w * 0.18);
        g.beginPath();
        g.moveTo(topX, horizonY);
        g.lineTo(botX, h);
        g.stroke();
      }
      g.restore();
    }

    // 3. Gentle floating spark particles (<= 24, mutated in place)
    const particleCount = budget.maxParticles;
    const speedScale = isPlaying ? 0.55 + energy * 1.45 : 0.22;
    g.save();
    for (let i = 0; i < particleCount; i++) {
      const p = particles[i];
      if (!p) continue;
      p.x += p.vx * dtSec * speedScale;
      p.y += p.vy * dtSec * speedScale;
      p.phase += dtSec * (1.2 + energy * 1.8);

      if (p.y < -0.05) {
        p.y = 1.05;
        p.x = ((p.x + 0.37) % 1 + 1) % 1;
      }
      if (p.x < -0.05) p.x = 1.05;
      if (p.x > 1.05) p.x = -0.05;

      const px = (p.x + Math.sin(p.phase) * 0.012) * w;
      const py = p.y * h;
      const radius = p.size * (0.85 + beatPulse * 0.35);

      g.globalAlpha = clamp01(p.alpha * (0.55 + beatPulse * 0.45));
      g.fillStyle = paletteStyles.particleColors[p.colorSlot];
      g.beginPath();
      g.arc(px, py, radius, 0, TWO_PI);
      g.fill();
    }
    g.restore();

    // 4. 16 glowing rounded spectrum bars
    const padX = h < 60 ? 10 : 14;
    const padBottom = h < 60 ? 5 : 8;
    const availW = Math.max(32, w - padX * 2);
    const gap = Math.max(2, Math.min(5, availW * 0.012));
    const barW = Math.max(2, (availW - gap * (SPECTRUM_BAR_COUNT - 1)) / SPECTRUM_BAR_COUNT);
    const maxBarH = h < 60 ? h * 0.62 : h * 0.56;

    g.save();
    g.fillStyle = cachedBarGradient ?? paletteStyles.c1Full;
    for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
      const level = spectrumCurrent[i] ?? 0;
      const barH = Math.max(3, level * maxBarH);
      const bx = padX + i * (barW + gap);
      const by = h - padBottom - barH;
      const radius = Math.min(barW * 0.45, 4);

      g.globalAlpha = 0.72 + level * 0.28;
      drawRoundedRectPath(g, bx, by, barW, barH, radius);
      g.fill();

      // Subtle glowing cap
      g.globalAlpha = 0.55 + level * 0.45;
      g.fillStyle = paletteStyles.c2Full;
      g.fillRect(bx, by, barW, Math.min(2, barH));
      g.fillStyle = cachedBarGradient ?? paletteStyles.c1Full;
    }
    g.restore();

    // 5. Pulsing center disco/beat ring
    const ringBase =
      h < 60 ? h * 0.27 : Math.min(w, h) * (size === "expanded" ? 0.22 : 0.25);
    const ringR = ringBase * (1 + beatPulse * 0.18 + bass * 0.12);
    const ringY = h < 60 ? h * 0.5 : h * 0.44;

    g.save();
    // Outer halo ring
    g.strokeStyle = paletteStyles.c2Soft;
    g.lineWidth = h < 60 ? 1.5 : 2.5;
    g.globalAlpha = 0.4 + beatPulse * 0.45;
    g.beginPath();
    g.arc(cx, ringY, ringR + 4 + beatPulse * 3, 0, TWO_PI);
    g.stroke();

    // Primary beat ring
    g.strokeStyle = paletteStyles.c1Full;
    g.lineWidth = h < 60 ? 2 : 3;
    g.globalAlpha = 0.75 + beatPulse * 0.25;
    g.beginPath();
    g.arc(cx, ringY, ringR, 0, TWO_PI);
    g.stroke();

    // Rotating arc accent synced to beatPhase
    const arcStart = beatPhase * TWO_PI - Math.PI * 0.5;
    g.strokeStyle = paletteStyles.c2Full;
    g.lineWidth = h < 60 ? 2 : 3;
    g.globalAlpha = 0.9;
    g.beginPath();
    g.arc(cx, ringY, ringR, arcStart, arcStart + Math.PI * (0.45 + energy * 0.65));
    g.stroke();
    g.restore();

    // 6. World badge & active lyric overlay
    if (h >= 40) {
      g.save();
      const badgeX = 8;
      const badgeY = 7;
      g.font = "600 9px system-ui, -apple-system, sans-serif";
      const labelText = worldLabel;
      const textW = Math.min(w * 0.42, g.measureText(labelText).width);
      const pillW = textW + 20;
      const pillH = 16;

      g.fillStyle = "rgba(8, 8, 18, 0.55)";
      drawRoundedRectPath(g, badgeX, badgeY, pillW, pillH, 8);
      g.fill();

      // Live indicator dot
      g.fillStyle = isPlaying ? paletteStyles.c2Full : "rgba(255,255,255,0.35)";
      g.beginPath();
      g.arc(badgeX + 8, badgeY + pillH * 0.5, 2.5, 0, TWO_PI);
      g.fill();

      g.fillStyle = "rgba(255,255,255,0.88)";
      g.textBaseline = "middle";
      g.textAlign = "left";
      g.fillText(labelText, badgeX + 15, badgeY + pillH * 0.5 + 0.5, textW);

      // Active lyric line (compact & expanded)
      if (h >= 84) {
        const activeLyric = selectActiveLyric(lyrics, beatIndex);
        if (activeLyric.length > 0) {
          g.font =
            h >= 150
              ? "600 13px system-ui, -apple-system, sans-serif"
              : "600 11px system-ui, -apple-system, sans-serif";
          g.textAlign = "center";
          g.textBaseline = "bottom";
          g.fillStyle = "rgba(255,255,255,0.92)";
          g.shadowColor = "rgba(0,0,0,0.75)";
          g.shadowBlur = 6;
          g.fillText(activeLyric, cx, h - 10, w - 24);
        }
      }
      g.restore();
    }
  };

  const drawMinimalMode = (
    g: CanvasRenderingContext2D,
    w: number,
    h: number,
    beatPhase: number,
    beatInBar: number,
    beatPulse: number,
    energy: number
  ): void => {
    // 1. Ultra-clean ambient gradient glow
    ensureGradients(g);
    g.fillStyle = cachedBgGradient ?? paletteStyles.bgMid;
    g.fillRect(0, 0, w, h);

    // Subtle breathing glow wash
    g.save();
    g.fillStyle = paletteStyles.c1Glow;
    g.globalAlpha = 0.14 + beatPulse * 0.16 + energy * 0.12;
    g.fillRect(0, 0, w, h);
    g.restore();

    // 2. Smooth horizontal energy ribbon
    const midY = h * 0.58;
    const amp = Math.max(2.5, h * (0.08 + energy * 0.22 + beatPulse * 0.08));
    const segments = 24;

    g.save();
    g.strokeStyle = paletteStyles.c2Full;
    g.lineWidth = 2;
    g.globalAlpha = 0.85;
    g.beginPath();
    for (let i = 0; i <= segments; i++) {
      const frac = i / segments;
      const x = frac * w;
      const env = Math.sin(frac * Math.PI);
      const y =
        midY +
        Math.sin(frac * TWO_PI * 2 + beatPhase * TWO_PI) * amp * env;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();

    // Secondary softer ribbon echo
    g.strokeStyle = paletteStyles.c1Soft;
    g.lineWidth = 1.5;
    g.globalAlpha = 0.65;
    g.beginPath();
    for (let i = 0; i <= segments; i++) {
      const frac = i / segments;
      const x = frac * w;
      const env = Math.sin(frac * Math.PI);
      const y =
        midY +
        Math.cos(frac * TWO_PI * 1.5 - beatPhase * TWO_PI) * amp * 0.65 * env;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
    g.restore();

    // 3. Thin 4-beat indicator dots (top-left)
    const dotStartX = 12;
    const dotY = h < 60 ? 13 : 16;
    const dotSpacing = 12;
    g.save();
    for (let i = 0; i < 4; i++) {
      const active = isPlaying && i === beatInBar;
      const radius = active ? 3.4 + beatPulse * 0.9 : 2.3;
      g.fillStyle = active ? paletteStyles.c1Full : "rgba(255,255,255,0.28)";
      g.globalAlpha = active ? 0.95 : 0.65;
      g.beginPath();
      g.arc(dotStartX + i * dotSpacing, dotY, radius, 0, TWO_PI);
      g.fill();
    }
    g.restore();
  };

  const renderFrame = (now: number): void => {
    rafId = 0;
    if (destroyed) return;
    if (typeof document !== "undefined" && document.hidden) return;

    rafId = requestAnimationFrame(renderFrame);

    if (lastDrawTime > 0 && now - lastDrawTime < budget.frameIntervalMs - 0.5) {
      return;
    }

    const dtSec =
      lastTickTime > 0 ? Math.min(0.1, Math.max(0.001, (now - lastTickTime) / 1000)) : 1 / budget.maxFps;
    lastDrawTime = now;
    lastTickTime = now;

    // Inline beat phase computation (zero allocations)
    const safeBpm = clampBpm(bpm);
    let beatPhase = 0;
    let beatIndex = beatAnchorIndex;
    let beatInBar = beatAnchorIndex % 4;
    let beatPulse = 0;

    if (isPlaying) {
      const elapsedMs = Math.max(0, now - beatAnchorMs);
      const elapsedBeats = (elapsedMs / 1000) * (safeBpm / 60);
      const whole = Math.floor(elapsedBeats);
      beatPhase = elapsedBeats - whole;
      beatIndex = beatAnchorIndex + whole;
      beatInBar = ((beatIndex % 4) + 4) % 4;
      beatPulse = Math.pow(1 - beatPhase, 2.6);
    }

    // Gather audio energy from AnalyserNode, live telemetry, or BPM fallback
    let bass = 0;
    let mid = 0;
    let high = 0;
    let rms = 0;

    if (analyser) {
      const binCount = analyser.frequencyBinCount;
      if (!analyserBins || analyserBins.length !== binCount) {
        analyserBins = new Uint8Array(binCount);
      }
      analyser.getByteFrequencyData(analyserBins);
      sampleAnalyserToSpectrum(analyserBins, spectrumTarget);

      // Compute bass/mid/high/rms from the 16 bars without allocations
      for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
        const v = spectrumTarget[i] ?? 0;
        rms += v;
        if (i < 4) bass += v;
        else if (i < 11) mid += v;
        else high += v;
      }
      rms /= SPECTRUM_BAR_COUNT;
      bass /= 4;
      mid /= 7;
      high /= 5;
    } else if (now - lastTelemetryAt <= TELEMETRY_STALE_MS) {
      bass = telemetryBass;
      mid = telemetryMid;
      high = telemetryHigh;
      rms = telemetryRms;
      buildTargetSpectrum(
        spectrumTarget,
        bass,
        mid,
        high,
        beatPhase,
        beatPulse,
        isPlaying
      );
    } else if (isPlaying) {
      // Sparse telemetry fallback: smooth BPM-synced energy so visuals stay alive
      bass = clamp01(0.28 + beatPulse * 0.62);
      mid = clamp01(0.24 + (0.5 + 0.5 * Math.sin(beatPhase * TWO_PI)) * 0.36);
      high = clamp01(0.18 + (0.5 + 0.5 * Math.cos(beatPhase * TWO_PI * 2)) * 0.28);
      rms = clamp01(bass * 0.45 + mid * 0.35 + high * 0.2);
      buildTargetSpectrum(
        spectrumTarget,
        bass,
        mid,
        high,
        beatPhase,
        beatPulse,
        true
      );
    } else {
      buildTargetSpectrum(spectrumTarget, 0, 0, 0, 0, 0, false);
    }

    smoothSpectrumInPlace(spectrumCurrent, spectrumTarget);
    smoothEnergy += (rms - smoothEnergy) * 0.25;
    smoothBass += (bass - smoothBass) * 0.32;

    if (!ctx) return;

    ctx.save();
    ctx.setTransform(budget.effectiveDpr, 0, 0, budget.effectiveDpr, 0, 0);

    if (mode === "minimal") {
      drawMinimalMode(
        ctx,
        cssWidth,
        cssHeight,
        beatPhase,
        beatInBar,
        beatPulse,
        smoothEnergy
      );
    } else {
      drawLightMode(
        ctx,
        cssWidth,
        cssHeight,
        dtSec,
        beatPhase,
        beatIndex,
        beatPulse,
        smoothEnergy,
        smoothBass
      );
    }

    ctx.restore();
  };

  const startLoop = (): void => {
    if (destroyed || rafId !== 0) return;
    if (typeof document !== "undefined" && document.hidden) return;
    if (typeof requestAnimationFrame !== "function") return;
    lastTickTime = 0;
    rafId = requestAnimationFrame(renderFrame);
  };

  const stopLoop = (): void => {
    if (rafId !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
    }
    rafId = 0;
  };

  const onVisibilityChange = (): void => {
    if (destroyed) return;
    if (typeof document !== "undefined" && document.hidden) {
      stopLoop();
    } else {
      startLoop();
    }
  };

  const onSizeClick = (): void => {
    controller.setSize(nextVisualSize(size));
  };

  const onModeClick = (): void => {
    controller.setMode(mode === "light" ? "minimal" : "light");
  };

  sizeBtn.addEventListener("click", onSizeClick);
  modeBtn.addEventListener("click", onModeClick);

  let resizeObserver: ResizeObserver | null = null;
  const onWindowResize = (): void => {
    resizeCanvas();
  };

  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => {
      resizeCanvas();
    });
    resizeObserver.observe(wrapper);
  } else if (typeof window !== "undefined") {
    window.addEventListener("resize", onWindowResize);
  }

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  const controller: LightVisualsController = {
    updateState(state: StudioStatePayload): void {
      if (destroyed) return;
      const now = typeof performance !== "undefined" ? performance.now() : 0;
      const wasPlaying = isPlaying;

      bpm = clampBpm(state.bpm);
      isPlaying = Boolean(state.isPlaying);
      if (!wasPlaying && isPlaying) {
        beatAnchorMs = now;
      }

      worldLabel = formatWorldLabel(state.world);
      lyrics = Array.isArray(state.lyrics) ? state.lyrics : [];

      if (Array.isArray(state.palette)) {
        const p0 = state.palette[0];
        const p1 = state.palette[1];
        const p2 = state.palette[2];
        if (
          p0 !== parsedPalette.hex[0] ||
          p1 !== parsedPalette.hex[1] ||
          p2 !== parsedPalette.hex[2]
        ) {
          parsedPalette = parsePalette(state.palette);
          paletteStyles = buildPaletteStyles(parsedPalette);
          gradientsDirty = true;
        }
      }
    },

    pushTelemetry(ev: StudioTelemetryEvent): void {
      if (destroyed) return;
      const now = typeof performance !== "undefined" ? performance.now() : ev.at;
      lastTelemetryAt = now;
      beatAnchorMs = now;
      beatAnchorIndex =
        Number.isFinite(ev.beatIndex) && ev.beatIndex >= 0
          ? Math.floor(ev.beatIndex)
          : 0;
      isPlaying = Boolean(ev.isPlaying);
      if (Number.isFinite(ev.bpm) && ev.bpm > 0) {
        bpm = clampBpm(ev.bpm);
      }
      telemetryRms = clamp01(ev.rms);
      telemetryBass = clamp01(ev.bass);
      telemetryMid = clamp01(ev.mid);
      telemetryHigh = clamp01(ev.high);
    },

    setMode(nextMode: PhoneVisualMode): void {
      if (destroyed) return;
      const changed = nextMode !== mode;
      mode = nextMode;
      syncControlLabels();
      resizeCanvas();
      if (changed && onModeChange) {
        onModeChange(mode);
      }
    },

    getMode(): PhoneVisualMode {
      return mode;
    },

    setSize(nextSize: VisualViewSize): void {
      if (destroyed) return;
      size = nextSize;
      wrapper.style.height = `${getSizeHeightPx(size)}px`;
      syncControlLabels();
      resizeCanvas();
    },

    getSize(): VisualViewSize {
      return size;
    },

    attachAnalyser(nextAnalyser: AnalyserNode | null): void {
      if (destroyed) return;
      analyser = nextAnalyser;
      if (nextAnalyser && nextAnalyser.frequencyBinCount > 0) {
        analyserBins = new Uint8Array(nextAnalyser.frequencyBinCount);
      } else {
        analyserBins = null;
      }
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      stopLoop();
      sizeBtn.removeEventListener("click", onSizeClick);
      modeBtn.removeEventListener("click", onModeClick);
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      } else if (typeof window !== "undefined") {
        window.removeEventListener("resize", onWindowResize);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      analyser = null;
      analyserBins = null;
      cachedBgGradient = null;
      cachedBarGradient = null;
      if (wrapper.parentNode === container) {
        container.removeChild(wrapper);
      }
    },
  };

  resizeCanvas();
  startLoop();

  return controller;
}
