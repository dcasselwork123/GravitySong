import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandAck, RemoteContext } from "../protocol";
import {
  VOLUME_THROTTLE_MS,
  clampLayerVolume,
  computeLayerVisualState,
  createThrottledVolumeSender,
  formatLayersHeaderTitle,
  formatVolumePercent,
  mountLayersSection,
  sanitizeLayerName,
  sliderPercentToVolume,
  volumeToSliderPercent,
  type RemoteLayerItem,
} from "./layersSection";

// ─── Minimal Mock DOM for Node Vitest Environment ────────────────────────────

class MockClassList {
  private readonly set = new Set<string>();

  constructor(private readonly onChange: (value: string) => void) {}

  setFromString(raw: string): void {
    this.set.clear();
    for (const token of raw.split(/\s+/u)) {
      if (token) this.set.add(token);
    }
    this.sync();
  }

  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t);
    this.sync();
  }

  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
    this.sync();
  }

  toggle(token: string, force?: boolean): boolean {
    if (force === true) {
      this.set.add(token);
    } else if (force === false) {
      this.set.delete(token);
    } else if (this.set.has(token)) {
      this.set.delete(token);
    } else {
      this.set.add(token);
    }
    this.sync();
    return this.set.has(token);
  }

  contains(token: string): boolean {
    return this.set.has(token);
  }

  private sync(): void {
    this.onChange(Array.from(this.set).join(" "));
  }
}

type Listener = (ev: unknown) => void;

class MockElement {
  readonly tagName: string;
  id = "";
  type = "";
  title = "";
  value = "";
  min = "";
  max = "";
  step = "";
  maxLength = 0;
  autocomplete = "";
  textContent = "";
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  parentNode: MockElement | null = null;
  readonly children: MockElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, Set<Listener>>();
  focused = false;
  selected = false;

  private _className = "";
  readonly classList: MockClassList;

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.classList = new MockClassList((val) => {
      this._className = val;
    });
  }

  get className(): string {
    return this._className;
  }

  set className(val: string) {
    this.classList.setFromString(val);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "id") this.id = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  append(...nodes: MockElement[]): void {
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  appendChild(node: MockElement): MockElement {
    if (node.parentNode) {
      node.remove();
    }
    node.parentNode = this;
    this.children.push(node);
    return node;
  }

  insertBefore(node: MockElement, refNode: MockElement | null): MockElement {
    if (node.parentNode) {
      node.remove();
    }
    node.parentNode = this;
    if (!refNode) {
      this.children.push(node);
      return node;
    }
    const idx = this.children.indexOf(refNode);
    if (idx === -1) {
      this.children.push(node);
    } else {
      this.children.splice(idx, 0, node);
    }
    return node;
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx !== -1) {
      this.parentNode.children.splice(idx, 1);
    }
    this.parentNode = null;
  }

  addEventListener(type: string, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(type: string, event: Record<string, unknown> = {}): void {
    const ev = {
      type,
      preventDefault: vi.fn(),
      ...event,
    };
    for (const fn of Array.from(this.listeners.get(type) ?? [])) {
      fn(ev);
    }
  }

  focus(): void {
    this.focused = true;
  }

  select(): void {
    this.selected = true;
  }

  querySelectorAll(selector: string): MockElement[] {
    const results: MockElement[] = [];
    const visit = (node: MockElement): void => {
      for (const child of node.children) {
        if (matchesSimpleSelector(child, selector)) {
          results.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return results;
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matchesSimpleSelector(el: MockElement, selector: string): boolean {
  const attrMatch = selector.match(/^(\.[\w-]+)?\[([\w-]+)="([^"]+)"\]$/u);
  if (attrMatch) {
    const cls = attrMatch[1];
    const attrName = attrMatch[2]!;
    const attrVal = attrMatch[3]!;
    if (cls && !el.classList.contains(cls.slice(1))) return false;
    return el.getAttribute(attrName) === attrVal;
  }
  if (selector.startsWith(".")) {
    return selector
      .slice(1)
      .split(".")
      .every((cls) => el.classList.contains(cls));
  }
  return el.tagName === selector.toUpperCase();
}

function installMockDocument(): { head: MockElement; restore: () => void } {
  const prevDoc = (globalThis as { document?: unknown }).document;
  const head = new MockElement("head");
  const mockDoc = {
    head,
    createElement(tag: string): MockElement {
      return new MockElement(tag);
    },
    getElementById(id: string): MockElement | null {
      return head.children.find((c) => c.id === id) ?? null;
    },
  };
  (globalThis as { document?: unknown }).document = mockDoc;
  return {
    head,
    restore: () => {
      (globalThis as { document?: unknown }).document = prevDoc;
    },
  };
}

interface MockCtxHarness {
  ctx: RemoteContext;
  sendCommand: ReturnType<typeof vi.fn>;
  showToast: ReturnType<typeof vi.fn>;
  haptic: ReturnType<typeof vi.fn>;
}

function createMockContext(
  ackImpl?: (cmd: string, value?: unknown) => Promise<CommandAck>
): MockCtxHarness {
  const sendCommand = vi.fn(
    ackImpl ??
      (async (cmd: string) => ({
        type: "cmd-ack" as const,
        cmdId: `cmd-${cmd}`,
        cmd,
        status: "ok" as const,
        at: Date.now(),
      }))
  );
  const showToast = vi.fn();
  const haptic = vi.fn();

  const ctx: RemoteContext = {
    transport: {
      connect: vi.fn(),
      disconnect: vi.fn(),
      reconnectNow: vi.fn(),
      getSnapshot: vi.fn(),
      sendCommand,
      postRaw: vi.fn(),
      onState: vi.fn(() => () => {}),
      onTelemetry: vi.fn(() => () => {}),
      onHudStatus: vi.fn(() => () => {}),
      onAck: vi.fn(() => () => {}),
      onConnection: vi.fn(() => () => {}),
      onRtcSignal: vi.fn(() => () => {}),
    },
    getState: () => null,
    setTab: vi.fn(),
    showToast,
    haptic,
    getVisualMode: () => "light",
    setVisualMode: vi.fn(),
  };

  return { ctx, sendCommand, showToast, haptic };
}

// ─── Pure Helper Tests ───────────────────────────────────────────────────────

describe("layersSection — pure helpers", () => {
  it("clamps and rounds layer volumes within 0..1.5", () => {
    expect(clampLayerVolume(-0.4)).toBe(0);
    expect(clampLayerVolume(0)).toBe(0);
    expect(clampLayerVolume(0.756)).toBe(0.76);
    expect(clampLayerVolume(1)).toBe(1);
    expect(clampLayerVolume(1.5)).toBe(1.5);
    expect(clampLayerVolume(2.8)).toBe(1.5);
    expect(clampLayerVolume(Number.NaN)).toBe(1);
    expect(clampLayerVolume(Number.POSITIVE_INFINITY)).toBe(1);
  });

  it("converts cleanly between volume (0..1.5) and slider percent (0..150)", () => {
    expect(volumeToSliderPercent(0)).toBe(0);
    expect(volumeToSliderPercent(0.8)).toBe(80);
    expect(volumeToSliderPercent(1.0)).toBe(100);
    expect(volumeToSliderPercent(1.5)).toBe(150);
    expect(volumeToSliderPercent(3.0)).toBe(150);

    expect(sliderPercentToVolume(0)).toBe(0);
    expect(sliderPercentToVolume(85)).toBe(0.85);
    expect(sliderPercentToVolume(100)).toBe(1);
    expect(sliderPercentToVolume(150)).toBe(1.5);
    expect(sliderPercentToVolume(200)).toBe(1.5);
    expect(sliderPercentToVolume(-10)).toBe(0);
    expect(sliderPercentToVolume(Number.NaN)).toBe(1);
  });

  it("formats volume percentages and header counts", () => {
    expect(formatVolumePercent(0)).toBe("0%");
    expect(formatVolumePercent(0.8)).toBe("80%");
    expect(formatVolumePercent(1.0)).toBe("100%");
    expect(formatVolumePercent(1.5)).toBe("150%");

    expect(formatLayersHeaderTitle(0)).toBe("Layers (0)");
    expect(formatLayersHeaderTitle(4)).toBe("Layers (4)");
    expect(formatLayersHeaderTitle(-2)).toBe("Layers (0)");
    expect(formatLayersHeaderTitle(Number.NaN)).toBe("Layers (0)");
  });

  it("sanitizes layer names by trimming, collapsing spaces, and capping length", () => {
    expect(sanitizeLayerName("  lead   synth  ")).toBe("lead synth");
    expect(sanitizeLayerName("   ")).toBe("");
    expect(sanitizeLayerName("a".repeat(60)).length).toBe(40);
  });

  it("computes muted, solo, and dimmed visual states accurately", () => {
    const layers: RemoteLayerItem[] = [
      { id: "drums", name: "drums", volume: 1, muted: false, solo: false },
      { id: "bass", name: "bass", volume: 0.9, muted: true, solo: false },
      { id: "lead", name: "lead", volume: 1.1, muted: false, solo: false },
    ];

    expect(computeLayerVisualState(layers[0]!, layers)).toEqual({
      isMuted: false,
      isSolo: false,
      isDimmed: false,
    });
    expect(computeLayerVisualState(layers[1]!, layers)).toEqual({
      isMuted: true,
      isSolo: false,
      isDimmed: false,
    });

    const withSolo: RemoteLayerItem[] = [
      { ...layers[0]!, solo: true },
      layers[1]!,
      layers[2]!,
    ];

    expect(computeLayerVisualState(withSolo[0]!, withSolo)).toEqual({
      isMuted: false,
      isSolo: true,
      isDimmed: false,
    });
    expect(computeLayerVisualState(withSolo[2]!, withSolo)).toEqual({
      isMuted: false,
      isSolo: false,
      isDimmed: true,
    });
  });
});

// ─── Throttled Volume Sender Tests ───────────────────────────────────────────

describe("layersSection — createThrottledVolumeSender", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends leading event immediately and throttles rapid pushes to ~80ms", () => {
    let clock = 1000;
    const sent: number[] = [];
    const sender = createThrottledVolumeSender(
      (v) => sent.push(v),
      VOLUME_THROTTLE_MS,
      () => clock
    );

    sender.push(0.8);
    expect(sent).toEqual([0.8]);

    clock += 20;
    sender.push(0.7);
    clock += 20;
    sender.push(0.6);
    expect(sent).toEqual([0.8]);

    clock += 40;
    vi.advanceTimersByTime(60);
    expect(sent).toEqual([0.8, 0.6]);
  });

  it("flush cancels pending throttle timer and always sends final value", () => {
    let clock = 2000;
    const sent: number[] = [];
    const sender = createThrottledVolumeSender(
      (v) => sent.push(v),
      VOLUME_THROTTLE_MS,
      () => clock
    );

    sender.push(0.9);
    clock += 15;
    sender.push(0.5);
    clock += 15;
    sender.flush(0.42);
    expect(sent).toEqual([0.9, 0.42]);

    vi.advanceTimersByTime(200);
    expect(sent).toEqual([0.9, 0.42]);
  });

  it("cancel prevents scheduled trailing send from firing", () => {
    let clock = 3000;
    const sent: number[] = [];
    const sender = createThrottledVolumeSender(
      (v) => sent.push(v),
      VOLUME_THROTTLE_MS,
      () => clock
    );

    sender.push(1.0);
    clock += 10;
    sender.push(0.3);
    sender.cancel();

    vi.advanceTimersByTime(200);
    expect(sent).toEqual([1.0]);
  });
});

// ─── DOM Mount & Interaction Tests ───────────────────────────────────────────

describe("layersSection — mountLayersSection DOM behavior", () => {
  let restoreDoc: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    restoreDoc = installMockDocument().restore;
  });

  afterEach(() => {
    vi.useRealTimers();
    restoreDoc();
  });

  it("mounts open by default with empty hint and supports minimize + resetForFreshSong", () => {
    const container = new MockElement("div");
    const { ctx } = createMockContext();
    const mounted = mountLayersSection(container as unknown as HTMLElement, ctx);

    const card = mounted.element as unknown as MockElement;
    expect(card.classList.contains("card")).toBe(true);
    expect(card.classList.contains("layers-card")).toBe(true);
    expect(card.classList.contains("is-minimized")).toBe(false);

    const title = card.querySelector(".section-label");
    expect(title?.textContent).toBe("Layers (0)");

    const emptyHint = card.querySelector(".remote-layers-empty");
    expect(emptyHint?.textContent).toContain("No layers yet");

    const toggleBtn = card.querySelector(".remote-layers-toggle");
    expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");

    // Minimize via button click
    toggleBtn?.dispatchEvent("click");
    expect(card.classList.contains("is-minimized")).toBe(true);
    expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");

    // Reset for fresh song re-opens panel
    mounted.resetForFreshSong();
    expect(card.classList.contains("is-minimized")).toBe(false);
    expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");

    mounted.destroy();
    expect(container.children).toHaveLength(0);
  });

  it("updates strips in-place keyed by id without interrupting slider drags or inline rename", () => {
    const container = new MockElement("div");
    const { ctx } = createMockContext();
    const mounted = mountLayersSection(container as unknown as HTMLElement, ctx);

    const initialLayers: RemoteLayerItem[] = [
      { id: "drums", name: "drums", volume: 1.0, muted: false, solo: false },
      { id: "bass", name: "bass", volume: 0.8, muted: false, solo: false },
    ];
    mounted.update(initialLayers);

    const card = mounted.element as unknown as MockElement;
    expect(card.querySelector(".section-label")?.textContent).toBe("Layers (2)");

    const drumsStripBefore = card.querySelector(
      '.remote-layer-strip[data-layer-id="drums"]'
    )!;
    const bassStripBefore = card.querySelector(
      '.remote-layer-strip[data-layer-id="bass"]'
    )!;
    expect(drumsStripBefore).not.toBeNull();
    expect(bassStripBefore).not.toBeNull();

    // Start dragging drums slider
    const drumsSlider = drumsStripBefore.querySelector(".remote-layer-slider")!;
    drumsSlider.dispatchEvent("pointerdown");
    drumsSlider.value = "45";
    drumsSlider.dispatchEvent("input");

    // Start inline rename on bass
    const bassNameBtn = bassStripBefore.querySelector(".remote-layer-name")!;
    bassNameBtn.dispatchEvent("click");
    const bassRenameInput = bassStripBefore.querySelector(
      ".remote-layer-rename-input"
    )!;
    bassRenameInput.value = "sub bass";

    // Incoming studio broadcast arrives mid-drag and mid-rename
    mounted.update([
      { id: "drums", name: "drums", volume: 1.0, muted: false, solo: false },
      { id: "bass", name: "bass", volume: 0.9, muted: false, solo: false },
    ]);

    const drumsStripAfter = card.querySelector(
      '.remote-layer-strip[data-layer-id="drums"]'
    )!;
    const bassStripAfter = card.querySelector(
      '.remote-layer-strip[data-layer-id="bass"]'
    )!;

    // Exact same DOM nodes reused in-place
    expect(drumsStripAfter).toBe(drumsStripBefore);
    expect(bassStripAfter).toBe(bassStripBefore);

    // Active drag & inline rename preserved
    expect(drumsSlider.value).toBe("45");
    expect(bassRenameInput.value).toBe("sub bass");
    expect(
      bassStripAfter
        .querySelector(".remote-layer-rename-form")
        ?.classList.contains("is-open")
    ).toBe(true);

    mounted.destroy();
  });

  it("sends relay commands for volume, mute, solo, rename, and delete with optimistic feedback", async () => {
    const container = new MockElement("div");
    const { ctx, sendCommand } = createMockContext();
    const mounted = mountLayersSection(container as unknown as HTMLElement, ctx);

    mounted.update([
      { id: "drums", name: "drums", volume: 1.0, muted: false, solo: false },
      { id: "bass", name: "bass", volume: 0.8, muted: false, solo: false },
    ]);

    const card = mounted.element as unknown as MockElement;
    const drumsStrip = card.querySelector(
      '.remote-layer-strip[data-layer-id="drums"]'
    )!;
    const bassStrip = card.querySelector(
      '.remote-layer-strip[data-layer-id="bass"]'
    )!;

    // Volume slider change
    const slider = drumsStrip.querySelector(".remote-layer-slider")!;
    slider.value = "125";
    slider.dispatchEvent("change");
    expect(sendCommand).toHaveBeenCalledWith("set-layer-volume", {
      id: "drums",
      volume: 1.25,
    });
    expect(drumsStrip.querySelector(".remote-layer-vol-pct")?.textContent).toBe(
      "125%"
    );

    // Mute button
    const muteBtn = drumsStrip.querySelector(".remote-layer-mute")!;
    muteBtn.dispatchEvent("click");
    expect(sendCommand).toHaveBeenCalledWith("toggle-layer-mute", {
      id: "drums",
    });
    expect(drumsStrip.classList.contains("is-muted")).toBe(true);

    // Solo button on drums dims bass optimistically
    const soloBtn = drumsStrip.querySelector(".remote-layer-solo")!;
    soloBtn.dispatchEvent("click");
    expect(sendCommand).toHaveBeenCalledWith("toggle-layer-solo", {
      id: "drums",
    });
    expect(drumsStrip.classList.contains("is-solo")).toBe(true);
    expect(bassStrip.classList.contains("is-dimmed")).toBe(true);

    // Rename bass
    const bassNameBtn = bassStrip.querySelector(".remote-layer-name")!;
    bassNameBtn.dispatchEvent("click");
    const bassRenameInput = bassStrip.querySelector(
      ".remote-layer-rename-input"
    )!;
    bassRenameInput.value = "funk bass";
    const bassRenameForm = bassStrip.querySelector(".remote-layer-rename-form")!;
    bassRenameForm.dispatchEvent("submit");
    expect(sendCommand).toHaveBeenCalledWith("rename-layer", {
      id: "bass",
      name: "funk bass",
    });
    expect(bassNameBtn.textContent).toBe("funk bass");

    // Delete bass
    const deleteBtn = bassStrip.querySelector(".remote-layer-delete")!;
    deleteBtn.dispatchEvent("click");
    expect(sendCommand).toHaveBeenCalledWith("delete-layer", {
      id: "bass",
    });
    expect(bassStrip.classList.contains("is-deleting")).toBe(true);

    mounted.destroy();
  });

  it("reverts optimistic mute state and shows error toast when studio rejects command", async () => {
    const container = new MockElement("div");
    const { ctx, showToast } = createMockContext(async (cmd) => ({
      type: "cmd-ack",
      cmdId: "err-1",
      cmd,
      status: "error",
      message: "Layer locked",
      at: Date.now(),
    }));
    const mounted = mountLayersSection(container as unknown as HTMLElement, ctx);

    mounted.update([
      { id: "drums", name: "drums", volume: 1.0, muted: false, solo: false },
    ]);

    const card = mounted.element as unknown as MockElement;
    const drumsStrip = card.querySelector(
      '.remote-layer-strip[data-layer-id="drums"]'
    )!;
    const muteBtn = drumsStrip.querySelector(".remote-layer-mute")!;

    muteBtn.dispatchEvent("click");
    expect(drumsStrip.classList.contains("is-muted")).toBe(true);

    await Promise.resolve();
    await Promise.resolve();

    expect(drumsStrip.classList.contains("is-muted")).toBe(false);
    expect(showToast).toHaveBeenCalledWith("Layer locked", "error");

    mounted.destroy();
  });
});
