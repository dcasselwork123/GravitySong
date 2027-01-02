import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDefaultStudioState,
  type CommandAck,
  type RemoteContext,
  type RemoteLayerSummary,
} from "../protocol";
import type {
  WebRtcListenController,
  WebRtcListenStatus,
} from "../webrtcListen";
import { mountPlayTab } from "./playTab";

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
  placeholder = "";
  min = "";
  max = "";
  step = "";
  maxLength = 0;
  autocomplete = "";
  disabled = false;
  textContent = "";
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  parentNode: MockElement | null = null;
  readonly children: MockElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, Set<Listener>>();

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

  get innerHTML(): string {
    return "";
  }

  set innerHTML(_val: string) {
    while (this.children.length > 0) {
      const child = this.children.pop()!;
      child.parentNode = null;
    }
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

  dispatch(type: string, ev: Record<string, unknown> = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) {
      fn({ target: this, preventDefault: () => {}, ...ev });
    }
  }

  focus(): void {}
  select(): void {}

  findAll(predicate: (el: MockElement) => boolean): MockElement[] {
    const result: MockElement[] = [];
    const walk = (node: MockElement): void => {
      if (predicate(node)) result.push(node);
      for (const child of node.children) walk(child);
    };
    walk(this);
    return result;
  }

  findOne(predicate: (el: MockElement) => boolean): MockElement | null {
    return this.findAll(predicate)[0] ?? null;
  }
}

function createMockDocument() {
  const head = new MockElement("head");
  const body = new MockElement("body");
  return {
    head,
    body,
    createElement(tag: string) {
      return new MockElement(tag);
    },
    getElementById(id: string) {
      return head.findOne((el) => el.id === id) ?? body.findOne((el) => el.id === id);
    },
  };
}

function createMockContext(sendImpl?: (cmd: string, value?: unknown) => Promise<CommandAck>) {
  const commands: Array<{ cmd: string; value?: unknown }> = [];
  const toasts: Array<{ message: string; level?: string }> = [];
  const sendCommand = vi.fn(async (cmd: string, value?: unknown): Promise<CommandAck> => {
    commands.push({ cmd, value });
    if (sendImpl) return sendImpl(cmd, value);
    return { type: "cmd-ack", cmdId: "1", cmd, status: "ok", at: Date.now() };
  });

  const ctx: RemoteContext = {
    transport: {
      connect: vi.fn(),
      disconnect: vi.fn(),
      reconnectNow: vi.fn(),
      getSnapshot: () => ({
        status: "connected",
        studioOnline: true,
        clientId: "test",
        rttMs: 10,
        pendingCount: 0,
        lastError: null,
      }),
      sendCommand,
      postRaw: vi.fn(async () => true),
      onState: () => () => {},
      onTelemetry: () => () => {},
      onHudStatus: () => () => {},
      onAck: () => () => {},
      onConnection: () => () => {},
      onRtcSignal: () => () => {},
    },
    getState: () => createDefaultStudioState(),
    setTab: vi.fn(),
    showToast: (message, level) => {
      toasts.push({ message, level });
    },
    haptic: vi.fn(),
    getVisualMode: () => "light",
    setVisualMode: vi.fn(),
  };

  return { ctx, commands, toasts, sendCommand };
}

function createMockListenController(): WebRtcListenController {
  const videoEl = new MockElement("video") as unknown as HTMLVideoElement;
  const audioEl = new MockElement("audio") as unknown as HTMLAudioElement;
  const status: WebRtcListenStatus = {
    phase: "idle",
    active: false,
    message: "",
    airplayAvailable: false,
    airplayWireless: false,
    hasVideo: false,
  };
  return {
    getVideoElement: () => videoEl,
    getAudioElement: () => audioEl,
    getAnalyserNode: () => null,
    getStatus: () => status,
    onStatusChange: () => () => {},
    start: vi.fn(),
    stop: vi.fn(),
    toggle: vi.fn(),
    resumeAudio: vi.fn(),
    showAirPlayPicker: () => ({ ok: false, reason: "Not available" }),
    destroy: vi.fn(),
  };
}

describe("playTab wiring (New song + Layers)", () => {
  const origDocument = globalThis.document;
  const origWindow = globalThis.window;

  beforeEach(() => {
    const doc = createMockDocument();
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (origDocument !== undefined) globalThis.document = origDocument;
    if (origWindow !== undefined) globalThis.window = origWindow;
  });

  it("renders New button in transport secondary row, sends new-song, and resets layers section", async () => {
    const container = new MockElement("div");
    const { ctx, commands } = createMockContext();
    const tab = mountPlayTab(
      container as unknown as HTMLElement,
      ctx,
      createMockListenController()
    );

    const newBtn = container.findOne((el) => el.classList.contains("btn-new"));
    expect(newBtn).not.toBeNull();
    expect(newBtn?.textContent).toContain("New");

    // Minimize the layers card first
    const toggleBtn = container.findOne((el) => el.classList.contains("remote-layers-toggle"));
    const layersCard = container.findOne((el) => el.classList.contains("layers-card"));
    expect(toggleBtn).not.toBeNull();
    expect(layersCard).not.toBeNull();

    toggleBtn!.dispatch("click");
    expect(layersCard!.classList.contains("is-minimized")).toBe(true);

    // Clicking New should send "new-song" and un-minimize layers card
    newBtn!.dispatch("click");
    await Promise.resolve();

    expect(commands).toContainEqual({ cmd: "new-song", value: undefined });
    expect(layersCard!.classList.contains("is-minimized")).toBe(false);

    tab.destroy();
  });

  it("updates mounted layersSection from state.layers and resets on fresh blank canvas transition", () => {
    const container = new MockElement("div");
    const { ctx } = createMockContext();
    const tab = mountPlayTab(
      container as unknown as HTMLElement,
      ctx,
      createMockListenController()
    );

    const layers: RemoteLayerSummary[] = [
      { id: "drums", name: "Drums", volume: 0.9, muted: false, solo: false },
      { id: "bass", name: "Bass", volume: 0.75, muted: false, solo: false },
    ];

    tab.update({
      ...createDefaultStudioState(),
      genre: "House",
      layers,
    });

    const strips = container.findAll((el) => el.classList.contains("remote-layer-strip"));
    expect(strips).toHaveLength(2);

    // Minimize the layers card while song has layers
    const toggleBtn = container.findOne((el) => el.classList.contains("remote-layers-toggle"))!;
    const layersCard = container.findOne((el) => el.classList.contains("layers-card"))!;
    toggleBtn.dispatch("click");
    expect(layersCard.classList.contains("is-minimized")).toBe(true);

    // Transition to fresh blank canvas -> should resetForFreshSong() (un-minimize)
    tab.update({
      ...createDefaultStudioState(),
      genre: "blank canvas",
      layers: [],
    });

    expect(layersCard.classList.contains("is-minimized")).toBe(false);
    expect(container.findAll((el) => el.classList.contains("remote-layer-strip"))).toHaveLength(0);

    // Minimize again on blank canvas; repeated blank canvas state updates should NOT re-open it
    toggleBtn.dispatch("click");
    expect(layersCard.classList.contains("is-minimized")).toBe(true);

    tab.update({
      ...createDefaultStudioState(),
      genre: "blank canvas",
      layers: [],
    });
    expect(layersCard.classList.contains("is-minimized")).toBe(true);

    tab.destroy();
  });
});
