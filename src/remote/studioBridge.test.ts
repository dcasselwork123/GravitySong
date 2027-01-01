import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBlankSessionState } from "../state/reducer";
import {
  createCommandDeduplicator,
  createTvBroadcaster,
  type RemoteCommand,
} from "../stream/tvBroadcaster";

interface FetchCall {
  url: string;
  body: Record<string, unknown>;
}

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  emitOpen(): void {
    this.onopen?.({} as Event);
  }

  emitMessage(data: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent);
  }

  close(): void {
    this.closed = true;
  }
}

describe("createCommandDeduplicator", () => {
  it("records new cmdIds once and returns cached ack on duplicates", () => {
    const dedup = createCommandDeduplicator(250);

    const first = dedup.recordReceived("cmd-1", "phone-a", "toggle-play");
    expect(first.duplicate).toBe(false);
    expect(dedup.has("cmd-1")).toBe(true);
    expect(dedup.size()).toBe(1);

    // Duplicate before final ack returns the initial "received" ack
    const dupBeforeOk = dedup.recordReceived("cmd-1", "phone-a", "toggle-play");
    expect(dupBeforeOk.duplicate).toBe(true);
    expect(dupBeforeOk.cachedAck?.status).toBe("received");
    expect(dupBeforeOk.cachedAck?.cmdId).toBe("cmd-1");

    // Update with final "ok" ack
    dedup.updateAck({
      type: "cmd-ack",
      cmdId: "cmd-1",
      clientId: "phone-a",
      cmd: "toggle-play",
      status: "ok",
      message: "Resumed",
      at: 12345,
    });

    // Duplicate after final ack returns the cached "ok" ack
    const dupAfterOk = dedup.recordReceived("cmd-1", "phone-a", "toggle-play");
    expect(dupAfterOk.duplicate).toBe(true);
    expect(dupAfterOk.cachedAck?.status).toBe("ok");
    expect(dupAfterOk.cachedAck?.message).toBe("Resumed");
  });

  it("does not overwrite terminal ok/error ack with stale received/progress ack", () => {
    const dedup = createCommandDeduplicator(10);
    dedup.recordReceived("cmd-2", "phone-a", "sing");
    dedup.updateAck({
      type: "cmd-ack",
      cmdId: "cmd-2",
      status: "ok",
      message: "Done",
      at: 200,
    });
    dedup.updateAck({
      type: "cmd-ack",
      cmdId: "cmd-2",
      status: "progress",
      message: "Still rendering",
      at: 201,
    });

    expect(dedup.get("cmd-2")?.status).toBe("ok");
    expect(dedup.get("cmd-2")?.message).toBe("Done");
  });

  it("evicts least-recently-used cmdIds when exceeding maxSize (250)", () => {
    const dedup = createCommandDeduplicator(3);
    dedup.recordReceived("c1");
    dedup.recordReceived("c2");
    dedup.recordReceived("c3");
    // Touch c1 so c2 becomes oldest
    expect(dedup.get("c1")?.cmdId).toBe("c1");
    dedup.recordReceived("c4");

    expect(dedup.size()).toBe(3);
    expect(dedup.has("c2")).toBe(false);
    expect(dedup.has("c1")).toBe(true);
    expect(dedup.has("c3")).toBe(true);
    expect(dedup.has("c4")).toBe(true);
  });
});

describe("createTvBroadcaster studio bridge", () => {
  const fetchCalls: FetchCall[] = [];
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origEventSource = globalThis.EventSource;
  const origFetch = globalThis.fetch;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;

  let fakeNowMs = 1000;
  let perfSpy: ReturnType<typeof vi.spyOn> | null = null;

  beforeEach(() => {
    fetchCalls.length = 0;
    FakeEventSource.instances = [];
    fakeNowMs = 1000;

    perfSpy = vi.spyOn(performance, "now").mockImplementation(() => fakeNowMs);

    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        fetchCalls.push({ url, body });
        return { ok: true, status: 200 } as Response;
      })
    );
    vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal("window", {
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });
    vi.stubGlobal("document", {
      hidden: false,
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => null,
      }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
  });

  afterEach(() => {
    perfSpy?.mockRestore();
    vi.unstubAllGlobals();
    if (origWindow !== undefined) globalThis.window = origWindow;
    if (origDocument !== undefined) globalThis.document = origDocument;
    if (origEventSource !== undefined) globalThis.EventSource = origEventSource;
    if (origFetch !== undefined) globalThis.fetch = origFetch;
    if (origRaf !== undefined) globalThis.requestAnimationFrame = origRaf;
    if (origCancelRaf !== undefined) globalThis.cancelAnimationFrame = origCancelRaf;
  });

  function setupBroadcaster(opts?: {
    onRemoteCommand?: (cmd: RemoteCommand) => void;
    getExtraRemoteState?: () => Record<string, unknown>;
  }) {
    const broadcaster = createTvBroadcaster({
      stageCanvas: { width: 1280, height: 720 } as HTMLCanvasElement,
      ensureAudioReady: async () => {},
      getAudioStream: () => null,
      getExtraRemoteState: opts?.getExtraRemoteState,
      onRemoteCommand: opts?.onRemoteCommand,
    });
    broadcaster.setSession(createBlankSessionState());
    broadcaster.start();
    const sse = FakeEventSource.instances[FakeEventSource.instances.length - 1]!;
    return { broadcaster, sse };
  }

  it("deduplicates retried remote-cmd by cmdId and re-sends cached ack without re-executing", () => {
    const received: RemoteCommand[] = [];
    const { broadcaster, sse } = setupBroadcaster({
      onRemoteCommand: (cmd) => {
        received.push(cmd);
        if (cmd.cmdId) {
          broadcaster.sendCommandAck({
            cmdId: cmd.cmdId,
            clientId: cmd.clientId,
            cmd: cmd.cmd,
            status: "ok",
            message: "Tempo set to 128",
            data: { bpm: 128 },
          });
        }
      },
    });

    fetchCalls.length = 0;

    // First delivery
    sse.emitMessage({
      type: "remote-cmd",
      cmd: "set-bpm",
      value: 128,
      cmdId: "retry-1",
      clientId: "phone-42",
      sentAt: 5000,
    });

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      cmd: "set-bpm",
      value: 128,
      cmdId: "retry-1",
      clientId: "phone-42",
      sentAt: 5000,
    });
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]!.body).toMatchObject({
      to: "remote",
      type: "cmd-ack",
      cmdId: "retry-1",
      status: "ok",
      message: "Tempo set to 128",
    });

    // Retried delivery with same cmdId — must NOT re-execute onRemoteCommand
    sse.emitMessage({
      type: "remote-cmd",
      cmd: "set-bpm",
      value: 128,
      cmdId: "retry-1",
      clientId: "phone-42",
      sentAt: 5000,
    });

    expect(received).toHaveLength(1);
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[1]!.body).toMatchObject({
      to: "remote",
      type: "cmd-ack",
      cmdId: "retry-1",
      status: "ok",
      message: "Tempo set to 128",
    });

    broadcaster.dispose();
  });

  it("merges getExtraRemoteState into studio-state on remote-joined and SSE reconnect", () => {
    const { broadcaster, sse } = setupBroadcaster({
      getExtraRemoteState: () => ({
        backend: "antigravity",
        aiMode: "literal",
        canUndo: true,
        canRedo: false,
        masterVolume: 0.9,
        settings: { provider: "subscription", autoDuck: true, sensitivity: 0.045 },
      }),
    });

    fetchCalls.length = 0;

    // SSE reconnect (open event)
    sse.emitOpen();
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]!.body).toMatchObject({
      to: "remote",
      type: "studio-state",
      backend: "antigravity",
      aiMode: "literal",
      canUndo: true,
      canRedo: false,
      masterVolume: 0.9,
    });

    // remote-joined event
    sse.emitMessage({ type: "remote-joined" });
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[1]!.body.type).toBe("studio-state");

    broadcaster.dispose();
  });

  it("gates and throttles telemetry (~10Hz) and mirrors HUD status when remote is active", () => {
    const { broadcaster, sse } = setupBroadcaster();
    fetchCalls.length = 0;

    // Before any remote joins, telemetry and hud-status are suppressed
    broadcaster.broadcastTelemetry({
      beatIndex: 0,
      isPlaying: true,
      rms: 0.5,
      bass: 0.6,
      mid: 0.4,
      high: 0.3,
      bpm: 122,
    });
    broadcaster.broadcastHudStatus("Hello", "info");
    expect(fetchCalls).toHaveLength(0);

    // Remote joins
    sse.emitMessage({ type: "remote-joined" });
    fetchCalls.length = 0;

    // HUD status now mirrors
    broadcaster.broadcastHudStatus("Live: disco @ 122 BPM", "info");
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]!.body).toMatchObject({
      to: "remote",
      type: "hud-status",
      message: "Live: disco @ 122 BPM",
      level: "info",
    });

    // Telemetry sends at t=1000, throttled at t=1050, sends again at t=1110
    broadcaster.broadcastTelemetry({
      beatIndex: 1,
      isPlaying: true,
      rms: 0.5,
      bass: 0.7,
      mid: 0.3,
      high: 0.2,
      bpm: 122,
    });
    fakeNowMs = 1050;
    broadcaster.broadcastTelemetry({
      beatIndex: 2,
      isPlaying: true,
      rms: 0.6,
      bass: 0.8,
      mid: 0.4,
      high: 0.3,
      bpm: 122,
    });
    fakeNowMs = 1110;
    broadcaster.broadcastTelemetry({
      beatIndex: 3,
      isPlaying: true,
      rms: 0.4,
      bass: 0.5,
      mid: 0.2,
      high: 0.1,
      bpm: 122,
    });

    const telemetryPosts = fetchCalls.filter((c) => c.body.type === "studio-telemetry");
    expect(telemetryPosts).toHaveLength(2);
    expect(telemetryPosts[0]!.body.beatIndex).toBe(1);
    expect(telemetryPosts[1]!.body.beatIndex).toBe(3);

    broadcaster.dispose();
  });
});
