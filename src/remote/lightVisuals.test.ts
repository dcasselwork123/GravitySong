import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_PARTICLES,
  SPECTRUM_BAR_COUNT,
  VISUAL_SIZE_HEIGHTS,
  buildTargetSpectrum,
  clamp01,
  clampBpm,
  computeBeatPhase,
  createLightVisuals,
  formatWorldLabel,
  getRenderBudget,
  getSizeHeightPx,
  nextVisualSize,
  parseHexColor,
  parsePalette,
  rgbaString,
  sampleAnalyserToSpectrum,
  selectActiveLyric,
  smoothSpectrumInPlace,
} from "./lightVisuals";
import { createDefaultStudioState } from "./protocol";

describe("palette parsing helpers", () => {
  it("parses 6-digit, 3-digit, 8-digit, and hashless hex strings", () => {
    expect(parseHexColor("#ff3b9a")).toEqual({ r: 255, g: 59, b: 154 });
    expect(parseHexColor("#0ef")).toEqual({ r: 0, g: 238, b: 255 });
    expect(parseHexColor("6a3dff80")).toEqual({ r: 106, g: 61, b: 255 });
    expect(parseHexColor("  #102030  ")).toEqual({ r: 16, g: 32, b: 48 });
  });

  it("falls back safely on invalid hex input", () => {
    const fallback = { r: 10, g: 20, b: 30 };
    expect(parseHexColor("not-a-color", fallback)).toEqual(fallback);
    expect(parseHexColor("#zzzzzz", fallback)).toEqual(fallback);
    expect(parseHexColor("", fallback)).toEqual(fallback);
    expect(parseHexColor(undefined, fallback)).toEqual(fallback);
  });

  it("parses full and partial studio palettes with defaults", () => {
    const parsed = parsePalette(["#112233", "#445566", "#778899"]);
    expect(parsed.c1).toEqual({ r: 17, g: 34, b: 51 });
    expect(parsed.c2).toEqual({ r: 68, g: 85, b: 102 });
    expect(parsed.c3).toEqual({ r: 119, g: 136, b: 153 });
    expect(parsed.hex).toEqual(["#112233", "#445566", "#778899"]);

    const partial = parsePalette(["#00ff00"]);
    expect(partial.c1).toEqual({ r: 0, g: 255, b: 0 });
    expect(partial.c2).toEqual({ r: 0, g: 229, b: 255 });
    expect(partial.c3).toEqual({ r: 106, g: 61, b: 255 });

    const fallback = parsePalette(null);
    expect(fallback.hex).toEqual(["#ff3b9a", "#00e5ff", "#6a3dff"]);
  });

  it("formats rgbaString with clamped alpha", () => {
    expect(rgbaString({ r: 12, g: 34, b: 56 }, 0.5)).toBe("rgba(12, 34, 56, 0.5)");
    expect(rgbaString({ r: 12, g: 34, b: 56 }, 2.5)).toBe("rgba(12, 34, 56, 1)");
    expect(rgbaString({ r: 12, g: 34, b: 56 }, -0.3)).toBe("rgba(12, 34, 56, 0)");
  });
});

describe("DPR, FPS budget, and view size helpers", () => {
  it("caps FPS at 30 and DPR at 1.5 in light mode", () => {
    const highDpr = getRenderBudget("light", 3);
    expect(highDpr.maxFps).toBe(30);
    expect(highDpr.frameIntervalMs).toBeCloseTo(1000 / 30, 5);
    expect(highDpr.maxDpr).toBe(1.5);
    expect(highDpr.effectiveDpr).toBe(1.5);
    expect(highDpr.maxParticles).toBe(MAX_PARTICLES);
    expect(highDpr.maxParticles).toBeLessThanOrEqual(24);

    const lowDpr = getRenderBudget("light", 1.25);
    expect(lowDpr.effectiveDpr).toBe(1.25);
  });

  it("caps FPS at 15 and DPR at 1.0 in minimal mode", () => {
    const highDpr = getRenderBudget("minimal", 3);
    expect(highDpr.maxFps).toBe(15);
    expect(highDpr.frameIntervalMs).toBeCloseTo(1000 / 15, 5);
    expect(highDpr.maxDpr).toBe(1.0);
    expect(highDpr.effectiveDpr).toBe(1.0);
    expect(highDpr.maxParticles).toBe(0);

    const subDpr = getRenderBudget("minimal", 0.75);
    expect(subDpr.effectiveDpr).toBe(0.75);
  });

  it("handles invalid DPR gracefully", () => {
    expect(getRenderBudget("light", 0).effectiveDpr).toBe(1);
    expect(getRenderBudget("light", Number.NaN).effectiveDpr).toBe(1);
    expect(getRenderBudget("minimal", -2).effectiveDpr).toBe(1);
  });

  it("returns exact size heights and cycles sizes cleanly", () => {
    expect(VISUAL_SIZE_HEIGHTS).toEqual({ mini: 40, compact: 96, expanded: 190 });
    expect(getSizeHeightPx("mini")).toBe(40);
    expect(getSizeHeightPx("compact")).toBe(96);
    expect(getSizeHeightPx("expanded")).toBe(190);

    expect(nextVisualSize("mini")).toBe("compact");
    expect(nextVisualSize("compact")).toBe("expanded");
    expect(nextVisualSize("expanded")).toBe("mini");
  });
});

describe("beat phase math", () => {
  it("clamps BPM to sensible bounds", () => {
    expect(clampBpm(128)).toBe(128);
    expect(clampBpm(10)).toBe(40);
    expect(clampBpm(999)).toBe(240);
    expect(clampBpm(0)).toBe(120);
    expect(clampBpm(Number.NaN)).toBe(120);
  });

  it("returns stationary zero pulse when not playing", () => {
    const res = computeBeatPhase(5000, 120, 1000, 7, false);
    expect(res.beatPhase).toBe(0);
    expect(res.beatIndex).toBe(7);
    expect(res.beatInBar).toBe(3);
    expect(res.pulse).toBe(0);
  });

  it("advances beat phase, beat index, beatInBar, and decaying pulse when playing", () => {
    // 120 BPM = 500 ms per beat
    const atBeat0 = computeBeatPhase(1000, 120, 1000, 0, true);
    expect(atBeat0.beatPhase).toBeCloseTo(0, 6);
    expect(atBeat0.beatIndex).toBe(0);
    expect(atBeat0.beatInBar).toBe(0);
    expect(atBeat0.pulse).toBeCloseTo(1, 6);

    const midBeat = computeBeatPhase(1250, 120, 1000, 0, true);
    expect(midBeat.beatPhase).toBeCloseTo(0.5, 6);
    expect(midBeat.beatIndex).toBe(0);
    expect(midBeat.pulse).toBeGreaterThan(0);
    expect(midBeat.pulse).toBeLessThan(0.25);

    const atBeat5 = computeBeatPhase(3500, 120, 1000, 0, true);
    expect(atBeat5.beatIndex).toBe(5);
    expect(atBeat5.beatInBar).toBe(1);
    expect(atBeat5.beatPhase).toBeCloseTo(0, 6);
    expect(atBeat5.pulse).toBeCloseTo(1, 6);
  });

  it("handles timestamps earlier than anchor without negative values", () => {
    const res = computeBeatPhase(500, 120, 1000, 2, true);
    expect(res.beatIndex).toBe(2);
    expect(res.beatPhase).toBe(0);
    expect(res.pulse).toBe(1);
  });
});

describe("spectrum synthesis, analyser sampling, and smoothing", () => {
  it("builds a 16-bar target spectrum reflecting bass/mid/high energy", () => {
    const out = new Float32Array(SPECTRUM_BAR_COUNT);
    buildTargetSpectrum(out, 0.95, 0.1, 0.05, 0.1, 0.8, true);

    for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
      expect(out[i]).toBeGreaterThanOrEqual(0);
      expect(out[i]).toBeLessThanOrEqual(1);
    }
    const lowAvg = ((out[0] ?? 0) + (out[1] ?? 0) + (out[2] ?? 0)) / 3;
    const highAvg = ((out[13] ?? 0) + (out[14] ?? 0) + (out[15] ?? 0)) / 3;
    expect(lowAvg).toBeGreaterThan(highAvg);
  });

  it("settles to a calm idle floor when stopped and silent", () => {
    const out = new Float32Array(SPECTRUM_BAR_COUNT);
    buildTargetSpectrum(out, 0, 0, 0, 0, 0, false);
    for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
      expect(out[i]).toBeCloseTo(0.04, 5);
    }
  });

  it("maps WebAudio AnalyserNode frequency bins into 16 normalized bars", () => {
    const bins = new Uint8Array(128);
    bins.fill(255, 0, 16); // heavy bass
    bins.fill(128, 16, 64); // moderate mids
    bins.fill(0, 64, 128); // silent highs

    const out = new Float32Array(SPECTRUM_BAR_COUNT);
    sampleAnalyserToSpectrum(bins, out);

    expect(out[0]).toBeGreaterThan(0.9);
    expect(out[SPECTRUM_BAR_COUNT - 1]).toBe(0);
    for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
      expect(out[i]).toBeGreaterThanOrEqual(0);
      expect(out[i]).toBeLessThanOrEqual(1);
    }

    // Empty bins zero out
    sampleAnalyserToSpectrum(new Uint8Array(0), out);
    expect(out[0]).toBe(0);
  });

  it("smooths spectrum in place with faster attack than release", () => {
    const current = new Float32Array([0.0, 1.0]);
    const target = new Float32Array([1.0, 0.0]);
    smoothSpectrumInPlace(current, target, 0.5, 0.1);

    expect(current[0]).toBeCloseTo(0.5, 5); // rose by 0.5
    expect(current[1]).toBeCloseTo(0.9, 5); // fell by 0.1
    expect(clamp01(1.5)).toBe(1);
    expect(clamp01(-0.2)).toBe(0);
  });
});

describe("lyric selection and world label formatting", () => {
  it("cycles non-empty lyric lines every 4 beats", () => {
    const lyrics = ["  ", "Midnight chrome", "", "Dance on the floor"];
    expect(selectActiveLyric(lyrics, 0)).toBe("Midnight chrome");
    expect(selectActiveLyric(lyrics, 3)).toBe("Midnight chrome");
    expect(selectActiveLyric(lyrics, 4)).toBe("Dance on the floor");
    expect(selectActiveLyric(lyrics, 8)).toBe("Midnight chrome");
    expect(selectActiveLyric([], 0)).toBe("");
    expect(selectActiveLyric(["   "], 2)).toBe("");
    expect(selectActiveLyric(undefined, 0)).toBe("");
  });

  it("formats world archetype labels cleanly", () => {
    expect(formatWorldLabel("disco_ball")).toBe("DISCO BALL");
    expect(formatWorldLabel("neon-tunnel")).toBe("NEON TUNNEL");
    expect(formatWorldLabel("  ")).toBe("STUDIO");
    expect(formatWorldLabel(undefined)).toBe("STUDIO");
  });
});

// Lightweight DOM & Canvas mock for testing createLightVisuals in Vitest node env
interface FakeElement {
  tagName: string;
  className: string;
  style: Record<string, string>;
  textContent: string;
  title: string;
  type: string;
  clientWidth: number;
  clientHeight: number;
  width: number;
  height: number;
  parentNode: FakeElement | null;
  children: FakeElement[];
  attributes: Record<string, string>;
  listeners: Record<string, Array<() => void>>;
  appendChild(child: FakeElement): FakeElement;
  removeChild(child: FakeElement): FakeElement;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  addEventListener(type: string, cb: () => void): void;
  removeEventListener(type: string, cb: () => void): void;
  click(): void;
  getContext(id: string): Record<string, unknown> | null;
}

function createFakeContext2D(): Record<string, unknown> {
  const gradient = { addColorStop: vi.fn() };
  return {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    shadowColor: "",
    shadowBlur: 0,
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    createLinearGradient: vi.fn(() => gradient),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 6 })),
  };
}

function createFakeElement(tagName: string, ctx2d?: Record<string, unknown>): FakeElement {
  const el: FakeElement = {
    tagName: tagName.toUpperCase(),
    className: "",
    style: {},
    textContent: "",
    title: "",
    type: "",
    clientWidth: 360,
    clientHeight: 96,
    width: 0,
    height: 0,
    parentNode: null,
    children: [],
    attributes: {},
    listeners: {},
    appendChild(child: FakeElement) {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    removeChild(child: FakeElement) {
      const idx = el.children.indexOf(child);
      if (idx >= 0) el.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    setAttribute(name: string, value: string) {
      el.attributes[name] = value;
    },
    getAttribute(name: string) {
      return el.attributes[name] ?? null;
    },
    addEventListener(type: string, cb: () => void) {
      const list = el.listeners[type] ?? [];
      list.push(cb);
      el.listeners[type] = list;
    },
    removeEventListener(type: string, cb: () => void) {
      const list = el.listeners[type];
      if (!list) return;
      el.listeners[type] = list.filter((fn) => fn !== cb);
    },
    click() {
      const list = el.listeners.click ?? [];
      for (const fn of list) fn();
    },
    getContext(id: string) {
      return id === "2d" && el.tagName === "CANVAS" ? (ctx2d ?? null) : null;
    },
  };
  return el;
}

describe("createLightVisuals controller lifecycle", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("mounts canvas and controls, handles mode/size changes, telemetry, visibility, and destroy", () => {
    const ctx2d = createFakeContext2D();
    let hidden = false;
    const docListeners: Record<string, Array<() => void>> = {};
    let nextRafId = 1;
    const rafQueue = new Map<number, (ts: number) => void>();

    const fakeDoc = {
      get hidden() {
        return hidden;
      },
      createElement: (tag: string) => createFakeElement(tag, ctx2d),
      addEventListener: (type: string, cb: () => void) => {
        const list = docListeners[type] ?? [];
        list.push(cb);
        docListeners[type] = list;
      },
      removeEventListener: (type: string, cb: () => void) => {
        const list = docListeners[type];
        if (!list) return;
        docListeners[type] = list.filter((fn) => fn !== cb);
      },
    };

    const fakeWindow = {
      devicePixelRatio: 3,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };

    vi.stubGlobal("document", fakeDoc);
    vi.stubGlobal("window", fakeWindow);
    vi.stubGlobal("requestAnimationFrame", (cb: (ts: number) => void) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      rafQueue.delete(id);
    });

    const container = createFakeElement("div");
    const onModeChange = vi.fn();

    const ctrl = createLightVisuals(container as unknown as HTMLElement, {
      initialMode: "light",
      initialSize: "compact",
      onModeChange,
    });

    expect(ctrl.getMode()).toBe("light");
    expect(ctrl.getSize()).toBe("compact");
    expect(container.children.length).toBe(1);

    const wrapper = container.children[0]!;
    const canvas = wrapper.children[0]!;
    const controls = wrapper.children[1]!;
    const sizeBtn = controls.children[0]!;
    const modeBtn = controls.children[1]!;

    // DPR capped at 1.5 in light mode (360 * 1.5 = 540, 96 * 1.5 = 144)
    expect(canvas.width).toBe(540);
    expect(canvas.height).toBe(144);
    expect(wrapper.style.height).toBe("96px");

    // Push state & telemetry, then run a frame
    const state = createDefaultStudioState();
    state.isPlaying = true;
    state.bpm = 128;
    state.lyrics = ["Feel the bassline"];
    ctrl.updateState(state);
    ctrl.pushTelemetry({
      type: "studio-telemetry",
      beatIndex: 2,
      isPlaying: true,
      rms: 0.7,
      bass: 0.85,
      mid: 0.5,
      high: 0.4,
      bpm: 128,
      at: 100,
    });

    const flushFrame = (ts: number) => {
      const entries = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of entries) cb(ts);
    };

    flushFrame(100);
    expect(ctx2d.fillRect).toHaveBeenCalled();

    // Attach mock AnalyserNode and draw again
    const fakeAnalyser = {
      frequencyBinCount: 64,
      getByteFrequencyData: vi.fn((arr: Uint8Array) => {
        arr.fill(180);
      }),
    } as unknown as AnalyserNode;
    ctrl.attachAnalyser(fakeAnalyser);
    flushFrame(150);
    expect(fakeAnalyser.getByteFrequencyData).toHaveBeenCalled();
    ctrl.attachAnalyser(null);

    // Click size button -> expanded (190px)
    sizeBtn.click();
    expect(ctrl.getSize()).toBe("expanded");
    expect(wrapper.style.height).toBe("190px");

    // Click mode button -> minimal (DPR capped at 1.0)
    modeBtn.click();
    expect(ctrl.getMode()).toBe("minimal");
    expect(onModeChange).toHaveBeenCalledWith("minimal");
    expect(canvas.width).toBe(360);
    expect(canvas.height).toBe(190);

    // Draw a frame in minimal mode
    flushFrame(260);

    // Visibility hidden pauses rAF; visible resumes rAF
    hidden = true;
    for (const fn of docListeners.visibilitychange ?? []) fn();
    expect(rafQueue.size).toBe(0);

    hidden = false;
    for (const fn of docListeners.visibilitychange ?? []) fn();
    expect(rafQueue.size).toBe(1);

    // Destroy cleans up DOM and cancels rAF
    ctrl.destroy();
    expect(rafQueue.size).toBe(0);
    expect(container.children.length).toBe(0);
  });
});
