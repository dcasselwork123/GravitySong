import { describe, expect, it, vi } from "vitest";
import {
  EMPTY_LAYERS_HINT,
  LayersPanelState,
  clampLayerVolume,
  computeLayerStripViewModels,
  createLayersPanel,
  formatVolumePercent,
  resolveRenameCommit,
  sliderPercentToVolume,
  volumeToSliderPercent,
  type LayerStripItem,
  type LayersPanelCallbacks,
} from "./layersPanel";

// ---------------------------------------------------------------------------
// Minimal zero-dependency mock DOM for testing createLayersPanel in Node
// ---------------------------------------------------------------------------

class MockClassList {
  private set = new Set<string>();

  setFromString(value: string): void {
    this.set.clear();
    for (const part of value.split(/\s+/)) {
      if (part) this.set.add(part);
    }
  }

  toString(): string {
    return Array.from(this.set).join(" ");
  }

  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t);
  }

  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
  }

  contains(token: string): boolean {
    return this.set.has(token);
  }

  toggle(token: string, force?: boolean): boolean {
    const shouldHave = force !== undefined ? Boolean(force) : !this.set.has(token);
    if (shouldHave) this.set.add(token);
    else this.set.delete(token);
    return shouldHave;
  }
}

type MockListener = (event: Record<string, unknown>) => void;

class MockElement {
  readonly tagName: string;
  readonly ownerDoc: MockDocument;
  id = "";
  type = "";
  min = "";
  max = "";
  step = "";
  value = "";
  title = "";
  hidden = false;
  textContent: string | null = "";
  parentNode: MockElement | null = null;
  children: MockElement[] = [];
  readonly classList = new MockClassList();
  private attrs = new Map<string, string>();
  private listeners = new Map<string, Set<MockListener>>();

  constructor(tagName: string, ownerDoc: MockDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDoc = ownerDoc;
  }

  get className(): string {
    return this.classList.toString();
  }

  set className(val: string) {
    this.classList.setFromString(val);
  }

  setAttribute(name: string, value: string): void {
    if (name === "id") this.id = value;
    if (name === "class") this.className = value;
    this.attrs.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    if (name === "id" && this.id) return this.id;
    return this.attrs.has(name) ? this.attrs.get(name)! : null;
  }

  appendChild(child: MockElement): MockElement {
    return this.insertBefore(child, null);
  }

  insertBefore(child: MockElement, refNode: MockElement | null): MockElement {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    if (!refNode) {
      this.children.push(child);
    } else {
      const idx = this.children.indexOf(refNode);
      if (idx === -1) this.children.push(child);
      else this.children.splice(idx, 0, child);
    }
    return child;
  }

  removeChild(child: MockElement): MockElement {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  addEventListener(type: string, listener: MockListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: MockListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, extra: Record<string, unknown> = {}): void {
    const event = {
      type,
      target: this,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      ...extra,
    };
    const handlers = Array.from(this.listeners.get(type) ?? []);
    for (const h of handlers) {
      h(event);
    }
  }

  focus(): void {
    this.ownerDoc.activeElement = this;
  }

  blur(): void {
    if (this.ownerDoc.activeElement === this) {
      this.ownerDoc.activeElement = null;
    }
    this.dispatch("blur");
  }

  select(): void {
    // no-op in mock
  }

  findAll(predicate: (el: MockElement) => boolean): MockElement[] {
    const results: MockElement[] = [];
    const visit = (node: MockElement) => {
      if (predicate(node)) results.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return results;
  }

  findOne(predicate: (el: MockElement) => boolean): MockElement | null {
    return this.findAll(predicate)[0] ?? null;
  }
}

class MockDocument {
  readonly head: MockElement;
  readonly body: MockElement;
  activeElement: MockElement | null = null;

  constructor() {
    this.head = new MockElement("head", this);
    this.body = new MockElement("body", this);
  }

  createElement(tag: string): MockElement {
    return new MockElement(tag, this);
  }

  getElementById(id: string): MockElement | null {
    return (
      this.head.findOne((el) => el.id === id) ??
      this.body.findOne((el) => el.id === id)
    );
  }
}

function makeCallbacks(): {
  callbacks: LayersPanelCallbacks;
  spies: {
    onSetVolume: ReturnType<typeof vi.fn>;
    onToggleMute: ReturnType<typeof vi.fn>;
    onToggleSolo: ReturnType<typeof vi.fn>;
    onRename: ReturnType<typeof vi.fn>;
    onDelete: ReturnType<typeof vi.fn>;
  };
} {
  const spies = {
    onSetVolume: vi.fn(),
    onToggleMute: vi.fn(),
    onToggleSolo: vi.fn(),
    onRename: vi.fn(),
    onDelete: vi.fn(),
  };
  return { callbacks: spies, spies };
}

// ---------------------------------------------------------------------------
// Pure helper & state tests
// ---------------------------------------------------------------------------

describe("layersPanel pure helpers", () => {
  it("clamps and formats layer volumes between 0 and 1.5", () => {
    expect(clampLayerVolume(-0.4)).toBe(0);
    expect(clampLayerVolume(0.8)).toBe(0.8);
    expect(clampLayerVolume(2.4)).toBe(1.5);
    expect(clampLayerVolume(Number.NaN)).toBe(1);

    expect(volumeToSliderPercent(0)).toBe(0);
    expect(volumeToSliderPercent(1)).toBe(100);
    expect(volumeToSliderPercent(1.5)).toBe(150);
    expect(formatVolumePercent(0.82)).toBe("82%");

    expect(sliderPercentToVolume(80)).toBe(0.8);
    expect(sliderPercentToVolume(150)).toBe(1.5);
    expect(sliderPercentToVolume(220)).toBe(1.5);
    expect(sliderPercentToVolume(-10)).toBe(0);
  });

  it("validates inline rename commits", () => {
    expect(resolveRenameCommit("drums", "  percussion  ")).toBe("percussion");
    expect(resolveRenameCommit("drums", "drums")).toBeNull();
    expect(resolveRenameCommit("drums", "   ")).toBeNull();
    expect(resolveRenameCommit("drums", "")).toBeNull();
  });

  it("computes strip view-models including solo dimming", () => {
    const layers: LayerStripItem[] = [
      { id: "drums", name: "drums", volume: 1.0, muted: false, solo: true },
      { id: "bass", name: "bass", volume: 0.75, muted: true, solo: false },
      { id: "keys", name: "keys", volume: 1.25, muted: false, solo: false },
    ];

    const vms = computeLayerStripViewModels(layers);
    expect(vms).toHaveLength(3);

    expect(vms[0]).toMatchObject({
      id: "drums",
      sliderValue: 100,
      percentLabel: "100%",
      isMuted: false,
      isSolo: true,
      isDimmed: false,
      deleteAriaLabel: "Delete drums",
    });

    expect(vms[1]).toMatchObject({
      id: "bass",
      sliderValue: 75,
      percentLabel: "75%",
      isMuted: true,
      isSolo: false,
      isDimmed: true,
      deleteAriaLabel: "Delete bass",
    });

    expect(vms[2]).toMatchObject({
      id: "keys",
      sliderValue: 125,
      percentLabel: "125%",
      isMuted: false,
      isSolo: false,
      isDimmed: true,
    });
  });
});

describe("LayersPanelState", () => {
  it("starts open by default and tracks user minimize preference", () => {
    const state = new LayersPanelState();
    expect(state.isMinimized()).toBe(false);
    expect(state.isUserMinimized()).toBe(false);

    expect(state.toggleByUser()).toBe(true);
    expect(state.isMinimized()).toBe(true);
    expect(state.isUserMinimized()).toBe(true);

    // Respects user minimize even when transitioning 0 -> >0
    const res = state.onLayersUpdated(2);
    expect(res.minimized).toBe(true);
    expect(res.autoExpanded).toBe(false);
  });

  it("auto-expands on 0 -> >0 transition when not user-minimized and resets for fresh song", () => {
    const state = new LayersPanelState();
    state.setMinimized(true, false);
    expect(state.isMinimized()).toBe(true);
    expect(state.isUserMinimized()).toBe(false);

    const res = state.onLayersUpdated(1);
    expect(res.autoExpanded).toBe(true);
    expect(res.minimized).toBe(false);

    // User minimizes, then fresh song resets everything back to open
    state.toggleByUser();
    expect(state.isMinimized()).toBe(true);
    expect(state.isUserMinimized()).toBe(true);

    state.resetForFreshSong();
    expect(state.isMinimized()).toBe(false);
    expect(state.isUserMinimized()).toBe(false);
    expect(state.getLayerCount()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// DOM controller integration tests
// ---------------------------------------------------------------------------

describe("createLayersPanel DOM behavior", () => {
  it("renders open by default with empty-state hint and LAYERS (0)", () => {
    const doc = new MockDocument();
    const { callbacks } = makeCallbacks();
    const panel = createLayersPanel(callbacks, doc as unknown as Document);
    const root = panel.element as unknown as MockElement;
    doc.body.appendChild(root);

    expect(panel.isMinimized()).toBe(false);
    expect(root.classList.contains("is-minimized")).toBe(false);

    const countEl = root.findOne((el) => el.getAttribute("data-layers-count") !== null);
    expect(countEl?.textContent).toBe("(0)");

    const toggleBtn = root.findOne((el) => el.getAttribute("data-layers-toggle") !== null);
    expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");
    expect(toggleBtn?.textContent).toBe("−");

    const emptyHint = root.findOne((el) => el.classList.contains("layers-empty-hint"));
    expect(emptyHint?.hidden).toBe(false);
    expect(emptyHint?.textContent).toBe(EMPTY_LAYERS_HINT);

    // Clicking toggle minimizes
    toggleBtn?.dispatch("click");
    expect(panel.isMinimized()).toBe(true);
    expect(root.classList.contains("is-minimized")).toBe(true);
    expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
    expect(toggleBtn?.textContent).toBe("+");

    // resetForFreshSong re-opens
    panel.resetForFreshSong();
    expect(panel.isMinimized()).toBe(false);
    expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");
  });

  it("spawns layer strips with correct controls, classes, and callbacks", () => {
    const doc = new MockDocument();
    const { callbacks, spies } = makeCallbacks();
    const panel = createLayersPanel(callbacks, doc as unknown as Document);
    const root = panel.element as unknown as MockElement;
    doc.body.appendChild(root);

    panel.update([
      { id: "drums", name: "drums", volume: 0.85, muted: false, solo: true },
      { id: "bass", name: "bass", volume: 1.0, muted: true, solo: false },
    ]);

    const countEl = root.findOne((el) => el.getAttribute("data-layers-count") !== null);
    expect(countEl?.textContent).toBe("(2)");

    const emptyHint = root.findOne((el) => el.classList.contains("layers-empty-hint"));
    expect(emptyHint?.hidden).toBe(true);

    const strips = root.findAll((el) => el.classList.contains("layer-strip"));
    expect(strips).toHaveLength(2);

    const drumsStrip = strips[0]!;
    const bassStrip = strips[1]!;

    expect(drumsStrip.getAttribute("data-layer-id")).toBe("drums");
    expect(drumsStrip.classList.contains("is-solo")).toBe(true);
    expect(drumsStrip.classList.contains("is-muted")).toBe(false);
    expect(drumsStrip.classList.contains("is-dimmed")).toBe(false);

    expect(bassStrip.getAttribute("data-layer-id")).toBe("bass");
    expect(bassStrip.classList.contains("is-muted")).toBe(true);
    expect(bassStrip.classList.contains("is-solo")).toBe(false);
    expect(bassStrip.classList.contains("is-dimmed")).toBe(true);

    // Check slider + pct
    const drumsSlider = drumsStrip.findOne((el) => el.classList.contains("layer-vol-slider"))!;
    const drumsPct = drumsStrip.findOne((el) => el.classList.contains("layer-vol-pct"))!;
    expect(drumsSlider.min).toBe("0");
    expect(drumsSlider.max).toBe("150");
    expect(drumsSlider.step).toBe("1");
    expect(drumsSlider.value).toBe("85");
    expect(drumsPct.textContent).toBe("85%");

    // Drag slider
    drumsSlider.value = "120";
    drumsSlider.dispatch("input");
    expect(drumsPct.textContent).toBe("120%");
    expect(spies.onSetVolume).toHaveBeenCalledWith("drums", 1.2);

    // Mute, Solo, Delete buttons
    const bassMute = bassStrip.findOne((el) => el.classList.contains("layer-btn-mute"))!;
    const drumsSolo = drumsStrip.findOne((el) => el.classList.contains("layer-btn-solo"))!;
    const bassDelete = bassStrip.findOne((el) => el.classList.contains("layer-btn-delete"))!;

    expect(bassMute.classList.contains("active")).toBe(true);
    expect(bassMute.getAttribute("aria-pressed")).toBe("true");
    expect(drumsSolo.classList.contains("active")).toBe(true);
    expect(drumsSolo.getAttribute("aria-pressed")).toBe("true");
    expect(bassDelete.getAttribute("aria-label")).toBe("Delete bass");

    bassMute.dispatch("click");
    drumsSolo.dispatch("click");
    bassDelete.dispatch("click");

    expect(spies.onToggleMute).toHaveBeenCalledWith("bass");
    expect(spies.onToggleSolo).toHaveBeenCalledWith("drums");
    expect(spies.onDelete).toHaveBeenCalledWith("bass");
  });

  it("updates strips in-place without clobbering an active volume slider drag or focus", () => {
    const doc = new MockDocument();
    const { callbacks } = makeCallbacks();
    const panel = createLayersPanel(callbacks, doc as unknown as Document);
    const root = panel.element as unknown as MockElement;
    doc.body.appendChild(root);

    panel.update([{ id: "bass", name: "bass", volume: 1.0, muted: false, solo: false }]);

    const stripBefore = root.findOne((el) => el.getAttribute("data-layer-id") === "bass")!;
    const slider = stripBefore.findOne((el) => el.classList.contains("layer-vol-slider"))!;
    const pct = stripBefore.findOne((el) => el.classList.contains("layer-vol-pct"))!;

    // User focuses & starts dragging slider to 65%
    slider.focus();
    slider.dispatch("pointerdown");
    slider.value = "65";
    slider.dispatch("input");

    // External update arrives with stale volume 1.0
    panel.update([{ id: "bass", name: "bass", volume: 1.0, muted: false, solo: false }]);

    const stripAfter = root.findOne((el) => el.getAttribute("data-layer-id") === "bass")!;
    expect(stripAfter).toBe(stripBefore); // same DOM node reused in-place
    expect(slider.value).toBe("65");
    expect(pct.textContent).toBe("65%");

    // Once user finishes drag & blurs, subsequent updates apply normally
    slider.dispatch("pointerup");
    slider.blur();
    panel.update([{ id: "bass", name: "bass", volume: 0.9, muted: false, solo: false }]);
    expect(slider.value).toBe("90");
    expect(pct.textContent).toBe("90%");
  });

  it("supports inline renaming with Enter, Escape, blur, and protects active edit during update()", () => {
    const doc = new MockDocument();
    const { callbacks, spies } = makeCallbacks();
    const panel = createLayersPanel(callbacks, doc as unknown as Document);
    const root = panel.element as unknown as MockElement;
    doc.body.appendChild(root);

    panel.update([{ id: "lead", name: "lead", volume: 1.0, muted: false, solo: false }]);
    const strip = root.findOne((el) => el.getAttribute("data-layer-id") === "lead")!;
    const nameBtn = strip.findOne((el) => el.classList.contains("layer-name-btn"))!;

    // 1. Click to edit, type new text, update() arrives mid-edit -> must not clobber input
    nameBtn.dispatch("click");
    const input = strip.findOne((el) => el.classList.contains("layer-name-input"))!;
    expect(input).not.toBeNull();
    expect(input.value).toBe("lead");
    expect(nameBtn.hidden).toBe(true);

    input.value = "sax melody";
    panel.update([{ id: "lead", name: "lead", volume: 0.8, muted: false, solo: false }]);
    expect(strip.findOne((el) => el.classList.contains("layer-name-input"))).toBe(input);
    expect(input.value).toBe("sax melody");

    // Press Enter to commit; subsequent blur should not double-commit
    input.dispatch("keydown", { key: "Enter" });
    input.dispatch("blur");
    expect(spies.onRename).toHaveBeenCalledTimes(1);
    expect(spies.onRename).toHaveBeenCalledWith("lead", "sax melody");
    expect(nameBtn.hidden).toBe(false);
    expect(nameBtn.textContent).toBe("sax melody");

    // 2. Escape cancels without calling onRename
    nameBtn.dispatch("click");
    const input2 = strip.findOne((el) => el.classList.contains("layer-name-input"))!;
    input2.value = "discarded name";
    input2.dispatch("keydown", { key: "Escape" });
    expect(spies.onRename).toHaveBeenCalledTimes(1);
    expect(nameBtn.textContent).toBe("sax melody");

    // 3. Blur commits non-empty changed name
    nameBtn.dispatch("click");
    const input3 = strip.findOne((el) => el.classList.contains("layer-name-input"))!;
    input3.value = "  brass lead  ";
    input3.dispatch("blur");
    expect(spies.onRename).toHaveBeenCalledTimes(2);
    expect(spies.onRename).toHaveBeenLastCalledWith("lead", "brass lead");
  });

  it("removes deleted strips and cleans up on destroy()", () => {
    const doc = new MockDocument();
    const { callbacks } = makeCallbacks();
    const panel = createLayersPanel(callbacks, doc as unknown as Document);
    const root = panel.element as unknown as MockElement;
    doc.body.appendChild(root);

    panel.update([
      { id: "a", name: "drums", volume: 1, muted: false, solo: false },
      { id: "b", name: "bass", volume: 1, muted: false, solo: false },
    ]);
    const bassNode = root.findOne((el) => el.getAttribute("data-layer-id") === "b")!;

    panel.update([{ id: "b", name: "bass", volume: 1, muted: false, solo: false }]);
    const strips = root.findAll((el) => el.classList.contains("layer-strip"));
    expect(strips).toHaveLength(1);
    expect(strips[0]).toBe(bassNode);

    panel.destroy();
    expect(root.parentNode).toBeNull();
  });
});
