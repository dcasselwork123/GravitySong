import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandAck, TransportSnapshot } from "./protocol";
import {
  createRemoteTransport,
  type DocumentLike,
  type EventSourceLike,
  type FetchLike,
  type StorageLike,
  type WindowLike,
} from "./transport";

class FakeEventSource implements EventSourceLike {
  static instances: FakeEventSource[] = [];

  readonly url: string;
  readyState = 0;
  closed = false;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent<string>) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  emitOpen(): void {
    this.readyState = 1;
    this.onopen?.({} as Event);
  }

  emitMessage(payload: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent<string>);
  }

  emitError(): void {
    this.onerror?.({} as Event);
  }

  close(): void {
    this.closed = true;
    this.readyState = 2;
  }
}

function createFakeStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

function createFakeEventTarget(): WindowLike & { emit(type: string): void } {
  const listeners = new Map<string, Set<() => void>>();
  return {
    addEventListener(type, listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    emit(type) {
      for (const fn of listeners.get(type) ?? []) {
        fn();
      }
    },
  };
}

function createFakeDocument(): DocumentLike & {
  hidden: boolean;
  emit(type: string): void;
} {
  const target = createFakeEventTarget();
  return {
    hidden: false,
    addEventListener: target.addEventListener,
    removeEventListener: target.removeEventListener,
    emit: target.emit,
  };
}

describe("createRemoteTransport", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeEventSource.instances = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("persists a stable per-tab clientId and connects with role=remote&clientId", () => {
    const storage = createFakeStorage();
    let seq = 0;

    const t1 = createRemoteTransport({
      storage,
      createId: () => `tab-id-${++seq}`,
      EventSourceCtor: FakeEventSource,
      windowTarget: null,
      documentTarget: null,
    });
    const t2 = createRemoteTransport({
      storage,
      createId: () => `tab-id-${++seq}`,
      EventSourceCtor: FakeEventSource,
      windowTarget: null,
      documentTarget: null,
    });

    expect(t1.getSnapshot().clientId).toBe("tab-id-1");
    expect(t2.getSnapshot().clientId).toBe("tab-id-1");

    t1.connect();
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.instances[0]?.url).toBe(
      "/api/rtc/events?role=remote&clientId=tab-id-1"
    );
    t1.disconnect();
  });

  it("tracks disconnect, reconnecting, studio-offline, and connected state transitions", () => {
    const snapshots: TransportSnapshot[] = [];
    const transport = createRemoteTransport({
      clientId: "phone-1",
      EventSourceCtor: FakeEventSource,
      windowTarget: null,
      documentTarget: null,
    });
    transport.onConnection((s) => snapshots.push(s));

    expect(transport.getSnapshot().status).toBe("disconnected");

    transport.connect();
    expect(transport.getSnapshot().status).toBe("reconnecting");

    const es1 = FakeEventSource.instances[0]!;
    es1.emitOpen();
    expect(transport.getSnapshot().status).toBe("studio-offline");
    expect(transport.getSnapshot().studioOnline).toBe(false);

    es1.emitMessage({
      type: "studio-status",
      online: true,
      studioSessionId: "sess-1",
      remoteCount: 1,
      at: Date.now(),
    });
    expect(transport.getSnapshot().status).toBe("connected");
    expect(transport.getSnapshot().studioOnline).toBe(true);

    // Studio reloads / goes offline
    es1.emitMessage({
      type: "studio-status",
      online: false,
      remoteCount: 1,
      at: Date.now(),
    });
    expect(transport.getSnapshot().status).toBe("studio-offline");
    expect(transport.getSnapshot().studioOnline).toBe(false);

    // Manual disconnect
    transport.disconnect();
    expect(es1.closed).toBe(true);
    expect(transport.getSnapshot().status).toBe("disconnected");
    expect(snapshots.map((s) => s.status)).toEqual([
      "reconnecting",
      "studio-offline",
      "connected",
      "studio-offline",
      "disconnected",
    ]);
  });

  it("uses exponential backoff (500ms -> 1s -> 2s -> 4s -> 8s) and reconnects immediately on online / visibilitychange", () => {
    const win = createFakeEventTarget();
    const doc = createFakeDocument();

    const transport = createRemoteTransport({
      clientId: "phone-2",
      EventSourceCtor: FakeEventSource,
      windowTarget: win,
      documentTarget: doc,
    });

    transport.connect();
    expect(FakeEventSource.instances).toHaveLength(1);

    // Error 1 -> 500ms backoff
    FakeEventSource.instances[0]!.emitError();
    expect(transport.getSnapshot().status).toBe("reconnecting");
    vi.advanceTimersByTime(499);
    expect(FakeEventSource.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeEventSource.instances).toHaveLength(2);

    // Error 2 -> 1000ms backoff
    FakeEventSource.instances[1]!.emitError();
    vi.advanceTimersByTime(999);
    expect(FakeEventSource.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeEventSource.instances).toHaveLength(3);

    // Error 3 -> 2000ms backoff
    FakeEventSource.instances[2]!.emitError();
    vi.advanceTimersByTime(2000);
    expect(FakeEventSource.instances).toHaveLength(4);

    // Error 4 -> 4000ms backoff
    FakeEventSource.instances[3]!.emitError();
    vi.advanceTimersByTime(4000);
    expect(FakeEventSource.instances).toHaveLength(5);

    // Error 5 -> 8000ms backoff (capped)
    FakeEventSource.instances[4]!.emitError();
    vi.advanceTimersByTime(7999);
    expect(FakeEventSource.instances).toHaveLength(5);
    vi.advanceTimersByTime(1);
    expect(FakeEventSource.instances).toHaveLength(6);

    // Error 6 -> still capped at 8000ms, but window "online" reconnects immediately!
    FakeEventSource.instances[5]!.emitError();
    win.emit("online");
    expect(FakeEventSource.instances).toHaveLength(7);

    // Returning from phone sleep (visibilitychange with hidden=false) reconnects immediately
    doc.hidden = false;
    doc.emit("visibilitychange");
    expect(FakeEventSource.instances).toHaveLength(8);

    transport.disconnect();
  });

  it("triggers reconnect when SSE heartbeat watchdog exceeds 25s of silence", () => {
    const transport = createRemoteTransport({
      clientId: "phone-watchdog",
      EventSourceCtor: FakeEventSource,
      windowTarget: null,
      documentTarget: null,
      heartbeatTimeoutMs: 25_000,
    });

    transport.connect();
    const es1 = FakeEventSource.instances[0]!;
    es1.emitOpen();
    es1.emitMessage({ type: "studio-status", online: true, at: Date.now() });

    // Ping at 15s keeps connection alive
    vi.advanceTimersByTime(15_000);
    es1.emitMessage({ type: "ping", at: Date.now() });
    vi.advanceTimersByTime(15_000);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(es1.closed).toBe(false);

    // Now go silent for >25s -> watchdog closes and schedules reconnect
    vi.advanceTimersByTime(16_000);
    expect(es1.closed).toBe(true);
    expect(transport.getSnapshot().status).toBe("reconnecting");

    vi.advanceTimersByTime(500);
    expect(FakeEventSource.instances).toHaveLength(2);

    transport.disconnect();
  });

  it("resolves sendCommand on matching cmd-ack, invokes onProgress, measures RTT, and tracks pendingCount", async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    const fetchFn: FetchLike = async (_url, init) => {
      sentBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, delivered: true, studioOnline: true, queued: false }),
      };
    };

    const transport = createRemoteTransport({
      clientId: "phone-ack",
      createId: () => "cmd-101",
      EventSourceCtor: FakeEventSource,
      fetchFn,
      windowTarget: null,
      documentTarget: null,
    });

    transport.connect();
    const es = FakeEventSource.instances[0]!;
    es.emitOpen();

    const progressAcks: CommandAck[] = [];
    const promise = transport.sendCommand("vibe", "dreamy", {
      onProgress: (ack) => progressAcks.push(ack),
    });

    expect(transport.getSnapshot().pendingCount).toBe(1);
    await vi.advanceTimersByTimeAsync(10);
    expect(sentBodies[0]).toMatchObject({
      to: "studio",
      type: "remote-cmd",
      cmd: "vibe",
      value: "dreamy",
      cmdId: "cmd-101",
      clientId: "phone-ack",
    });

    // Studio sends immediate "received" ack -> measures real network RTT
    vi.advanceTimersByTime(15);
    es.emitMessage({
      type: "cmd-ack",
      cmdId: "cmd-101",
      clientId: "phone-ack",
      status: "received",
      at: Date.now(),
    });
    expect(transport.getSnapshot().rttMs).toBe(25);
    expect(transport.getSnapshot().pendingCount).toBe(1);

    // Progress ack should NOT resolve or overwrite RTT
    vi.advanceTimersByTime(400);
    es.emitMessage({
      type: "cmd-ack",
      cmdId: "cmd-101",
      clientId: "phone-ack",
      status: "progress",
      message: "Composing...",
      at: Date.now(),
    });
    expect(progressAcks).toHaveLength(2);
    expect(progressAcks[1]?.status).toBe("progress");
    expect(transport.getSnapshot().pendingCount).toBe(1);
    expect(transport.getSnapshot().rttMs).toBe(25);

    // Ack for a different clientId must be ignored
    es.emitMessage({
      type: "cmd-ack",
      cmdId: "cmd-101",
      clientId: "other-phone",
      status: "ok",
      at: Date.now(),
    });
    expect(transport.getSnapshot().pendingCount).toBe(1);

    // Matching final ack arriving seconds later resolves WITHOUT inflating RTT
    vi.advanceTimersByTime(5200);
    es.emitMessage({
      type: "cmd-ack",
      cmdId: "cmd-101",
      clientId: "phone-ack",
      status: "ok",
      message: "Done",
      at: Date.now(),
    });

    const result = await promise;
    expect(result.status).toBe("ok");
    expect(result.message).toBe("Done");
    expect(transport.getSnapshot().pendingCount).toBe(0);
    expect(transport.getSnapshot().rttMs).toBe(25);

    transport.disconnect();
  });

  it("ignores final ok/error acks for RTT when no received ack arrived", async () => {
    const fetchFn: FetchLike = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, delivered: true, studioOnline: true, queued: false }),
    });

    const transport = createRemoteTransport({
      clientId: "phone-final-only",
      createId: () => "cmd-slow",
      EventSourceCtor: FakeEventSource,
      fetchFn,
      windowTarget: null,
      documentTarget: null,
    });

    transport.connect();
    const es = FakeEventSource.instances[0]!;
    es.emitOpen();

    const promise = transport.sendCommand("add-recorded-drums", { index: 0 }, { timeoutMs: 10_000 });
    await vi.advanceTimersByTimeAsync(5245);
    es.emitMessage({
      type: "cmd-ack",
      cmdId: "cmd-slow",
      clientId: "phone-final-only",
      status: "ok",
      at: Date.now(),
    });

    const result = await promise;
    expect(result.status).toBe("ok");
    expect(transport.getSnapshot().rttMs).toBeNull();

    transport.disconnect();
  });

  it("retries sendCommand on ack timeout and network failure, then resolves when ack arrives", async () => {
    let fetchCalls = 0;
    const fetchFn: FetchLike = async () => {
      fetchCalls += 1;
      if (fetchCalls === 1) {
        throw new Error("offline");
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, delivered: false, studioOnline: false, queued: true }),
      };
    };

    const transport = createRemoteTransport({
      clientId: "phone-retry",
      createId: () => "cmd-retry-1",
      EventSourceCtor: FakeEventSource,
      fetchFn,
      networkRetryDelayMs: 200,
      windowTarget: null,
      documentTarget: null,
    });

    transport.connect();
    const es = FakeEventSource.instances[0]!;
    es.emitOpen();

    const promise = transport.sendCommand("toggle-play", undefined, {
      timeoutMs: 1000,
      retries: 2,
    });

    // Attempt 1 fails with network error -> retries after 200ms
    await vi.advanceTimersByTimeAsync(250);
    expect(fetchCalls).toBe(2);

    // Attempt 2 times out after 1000ms -> triggers attempt 3
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchCalls).toBe(3);

    // Ack arrives during attempt 3
    es.emitMessage({
      type: "cmd-ack",
      cmdId: "cmd-retry-1",
      clientId: "phone-retry",
      status: "ok",
      at: Date.now(),
    });

    const ack = await promise;
    expect(ack.status).toBe("ok");
    expect(transport.getSnapshot().pendingCount).toBe(0);

    transport.disconnect();
  });

  it("routes studio-state, studio-telemetry, hud-status, and WebRTC signals to subscribers", () => {
    const transport = createRemoteTransport({
      clientId: "phone-sub",
      EventSourceCtor: FakeEventSource,
      windowTarget: null,
      documentTarget: null,
    });

    const states: string[] = [];
    const telemetries: number[] = [];
    const huds: string[] = [];
    const rtcTypes: string[] = [];

    const unsubState = transport.onState((s) => states.push(s.songTitle));
    transport.onTelemetry((t) => telemetries.push(t.beatIndex));
    transport.onHudStatus((h) => huds.push(h.message));
    transport.onRtcSignal((m) => rtcTypes.push(String(m.type)));

    transport.connect();
    const es = FakeEventSource.instances[0]!;
    es.emitOpen();

    es.emitMessage({ type: "studio-state", songTitle: "Neon Pulse" });
    es.emitMessage({
      type: "studio-telemetry",
      beatIndex: 3,
      isPlaying: true,
      rms: 0.4,
      bass: 0.5,
      mid: 0.3,
      high: 0.2,
      bpm: 124,
      at: Date.now(),
    });
    es.emitMessage({
      type: "hud-status",
      message: "Saved chorus",
      level: "info",
      at: Date.now(),
    });
    es.emitMessage({
      type: "phone-offer",
      clientId: "phone-sub",
      sdp: { type: "offer", sdp: "v=0" },
    });
    // WebRTC signal for another phone is ignored
    es.emitMessage({
      type: "phone-ice",
      clientId: "other-phone",
      candidate: {},
    });

    unsubState();
    es.emitMessage({ type: "studio-state", songTitle: "Ignored After Unsub" });

    expect(states).toEqual(["Neon Pulse"]);
    expect(telemetries).toEqual([3]);
    expect(huds).toEqual(["Saved chorus"]);
    expect(rtcTypes).toEqual(["phone-offer"]);

    transport.disconnect();
  });
});
