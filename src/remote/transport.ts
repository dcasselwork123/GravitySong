import type {
  CommandAck,
  CommandAckStatus,
  ConnectionStatus,
  HudMirrorEvent,
  RemoteCommandEnvelope,
  RemoteCommandName,
  RemoteTransportClient,
  SendCommandOptions,
  StudioStatePayload,
  StudioTelemetryEvent,
  TransportSnapshot,
} from "./protocol";

export interface EventSourceLike {
  readonly readyState: number;
  onopen: ((ev: Event) => void) | null;
  onmessage: ((ev: MessageEvent<string>) => void) | null;
  onerror: ((ev: Event) => void) | null;
  close(): void;
}

export type EventSourceConstructor = new (url: string) => EventSourceLike;

export type FetchLike = (
  input: string,
  init?: RequestInit
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface WindowLike {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface DocumentLike {
  readonly hidden: boolean;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface RemoteTransportOptions {
  baseUrl?: string;
  clientId?: string;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  heartbeatTimeoutMs?: number;
  defaultCommandTimeoutMs?: number;
  defaultRetries?: number;
  networkRetryDelayMs?: number;
  EventSourceCtor?: EventSourceConstructor;
  fetchFn?: FetchLike;
  storage?: StorageLike | null;
  windowTarget?: WindowLike | null;
  documentTarget?: DocumentLike | null;
  now?: () => number;
  createId?: () => string;
}

interface PendingCommand {
  readonly cmdId: string;
  readonly cmd: string;
  lastAttemptSentAt: number;
  receivedAcked: boolean;
  settled: boolean;
  attemptTimer: ReturnType<typeof setTimeout> | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  resetAttemptTimer: () => void;
  onProgress?: (ack: CommandAck) => void;
  resolve: (ack: CommandAck) => void;
  reject: (err: Error) => void;
}

const CLIENT_ID_STORAGE_KEY = "disco-remote-client-id";
const DEFAULT_INITIAL_BACKOFF_MS = 500;
const DEFAULT_MAX_BACKOFF_MS = 8_000;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 25_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 8_000;
const DEFAULT_RETRIES = 2;
const DEFAULT_NETWORK_RETRY_DELAY_MS = 250;

function defaultCreateId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `id-${Date.now().toString(36)}-${rand}`;
}

function resolveClientId(
  explicitId: string | undefined,
  storage: StorageLike | null,
  createId: () => string
): string {
  if (explicitId && explicitId.trim().length > 0) {
    return explicitId.trim();
  }
  if (storage) {
    try {
      const existing = storage.getItem(CLIENT_ID_STORAGE_KEY);
      if (existing && existing.trim().length > 0) {
        return existing.trim();
      }
      const generated = createId();
      storage.setItem(CLIENT_ID_STORAGE_KEY, generated);
      return generated;
    } catch {
      // Ignore storage quota/privacy errors and fall back to memory-only ID
    }
  }
  return createId();
}

function isCommandAckStatus(value: unknown): value is CommandAckStatus {
  return (
    value === "received" ||
    value === "progress" ||
    value === "ok" ||
    value === "error"
  );
}

function isRtcSignalType(type: string): boolean {
  return (
    type.startsWith("phone-") ||
    type === "offer" ||
    type === "answer" ||
    type === "ice"
  );
}

export function createRemoteTransport(
  options: RemoteTransportOptions = {}
): RemoteTransportClient {
  const baseUrl = (options.baseUrl ?? "").replace(/\/+$/u, "");
  const initialBackoffMs = options.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS;
  const maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
  const heartbeatTimeoutMs =
    options.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
  const defaultCommandTimeoutMs =
    options.defaultCommandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  const defaultRetries = options.defaultRetries ?? DEFAULT_RETRIES;
  const networkRetryDelayMs =
    options.networkRetryDelayMs ?? DEFAULT_NETWORK_RETRY_DELAY_MS;
  const now = options.now ?? (() => Date.now());
  const createId = options.createId ?? defaultCreateId;

  const storage: StorageLike | null =
    options.storage !== undefined
      ? options.storage
      : typeof globalThis.sessionStorage !== "undefined"
        ? globalThis.sessionStorage
        : null;

  const windowTarget: WindowLike | null =
    options.windowTarget !== undefined
      ? options.windowTarget
      : typeof globalThis.window !== "undefined"
        ? globalThis.window
        : null;

  const documentTarget: DocumentLike | null =
    options.documentTarget !== undefined
      ? options.documentTarget
      : typeof globalThis.document !== "undefined"
        ? globalThis.document
        : null;

  const EventSourceCtor: EventSourceConstructor | null =
    options.EventSourceCtor ??
    (typeof globalThis.EventSource !== "undefined"
      ? (globalThis.EventSource as unknown as EventSourceConstructor)
      : null);

  const fetchFn: FetchLike =
    options.fetchFn ??
    ((input, init) => globalThis.fetch(input, init));

  const clientId = resolveClientId(options.clientId, storage, createId);

  let active = false;
  let status: ConnectionStatus = "disconnected";
  let studioOnline = false;
  let rttMs: number | null = null;
  let lastError: string | null = null;
  let backoffMs = initialBackoffMs;
  let lastActivityAt = now();

  let eventSource: EventSourceLike | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let watchdogTimer: ReturnType<typeof setInterval> | null = null;

  const pending = new Map<string, PendingCommand>();

  const stateListeners = new Set<(state: StudioStatePayload) => void>();
  const telemetryListeners = new Set<(ev: StudioTelemetryEvent) => void>();
  const hudStatusListeners = new Set<(ev: HudMirrorEvent) => void>();
  const ackListeners = new Set<(ack: CommandAck) => void>();
  const connectionListeners = new Set<(snap: TransportSnapshot) => void>();
  const rtcSignalListeners = new Set<(msg: Record<string, unknown>) => void>();

  function getSnapshot(): TransportSnapshot {
    return {
      status,
      studioOnline,
      clientId,
      rttMs,
      pendingCount: pending.size,
      lastError,
    };
  }

  function emitConnection(): void {
    const snap = getSnapshot();
    for (const cb of connectionListeners) {
      try {
        cb(snap);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  function clearReconnectTimer(): void {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function stopWatchdog(): void {
    if (watchdogTimer !== null) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
  }

  function closeEventSource(): void {
    if (eventSource) {
      const es = eventSource;
      eventSource = null;
      es.onopen = null;
      es.onmessage = null;
      es.onerror = null;
      try {
        es.close();
      } catch {
        // ignore
      }
    }
  }

  function startWatchdog(): void {
    stopWatchdog();
    const checkIntervalMs = Math.max(1_000, Math.min(5_000, Math.floor(heartbeatTimeoutMs / 2)));
    watchdogTimer = setInterval(() => {
      if (!active || !eventSource) {
        stopWatchdog();
        return;
      }
      if (now() - lastActivityAt > heartbeatTimeoutMs) {
        handleConnectionLoss("SSE heartbeat timeout");
      }
    }, checkIntervalMs);
  }

  function handleConnectionLoss(reason: string): void {
    if (!active) return;
    closeEventSource();
    stopWatchdog();
    clearReconnectTimer();

    lastError = reason;
    status = "reconnecting";
    emitConnection();

    const delay = backoffMs;
    backoffMs = Math.min(maxBackoffMs, backoffMs * 2);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (active) {
        openEventSource();
      }
    }, delay);
  }

  function settlePending(entry: PendingCommand): void {
    if (entry.attemptTimer !== null) {
      clearTimeout(entry.attemptTimer);
      entry.attemptTimer = null;
    }
    if (entry.retryTimer !== null) {
      clearTimeout(entry.retryTimer);
      entry.retryTimer = null;
    }
    entry.settled = true;
    pending.delete(entry.cmdId);
  }

  function handleIncomingAck(msg: Record<string, unknown>): void {
    if (typeof msg.cmdId !== "string" || !isCommandAckStatus(msg.status)) {
      return;
    }
    if (
      typeof msg.clientId === "string" &&
      msg.clientId.length > 0 &&
      msg.clientId !== clientId
    ) {
      return;
    }

    const ack: CommandAck = {
      type: "cmd-ack",
      cmdId: msg.cmdId,
      status: msg.status,
      at: typeof msg.at === "number" ? msg.at : now(),
      ...(typeof msg.clientId === "string" ? { clientId: msg.clientId } : {}),
      ...(typeof msg.cmd === "string" ? { cmd: msg.cmd } : {}),
      ...(typeof msg.message === "string" ? { message: msg.message } : {}),
      ...(msg.data && typeof msg.data === "object" && !Array.isArray(msg.data)
        ? { data: msg.data as Record<string, unknown> }
        : {}),
    };

    for (const cb of ackListeners) {
      try {
        cb(ack);
      } catch {
        // isolate subscriber errors
      }
    }

    const entry = pending.get(ack.cmdId);
    if (!entry || entry.settled) return;

    if (ack.status === "received" || ack.status === "progress") {
      entry.resetAttemptTimer();
      if (ack.status === "received" && !entry.receivedAcked) {
        entry.receivedAcked = true;
        rttMs = Math.max(0, now() - entry.lastAttemptSentAt);
        lastError = null;
        emitConnection();
      }
      try {
        entry.onProgress?.(ack);
      } catch {
        // isolate subscriber errors
      }
      return;
    }

    // Final ack ("ok" or "error"): do NOT overwrite rttMs here because
    // long-running commands (take analysis, AI prompts, singing) would inflate
    // the displayed network latency.
    lastError = null;
    settlePending(entry);
    emitConnection();
    entry.resolve(ack);
  }

  function handleMessage(rawData: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return;
    }
    const msg = parsed as Record<string, unknown>;
    const type = typeof msg.type === "string" ? msg.type : "";

    if (type === "ping") {
      return;
    }

    if (type === "connected") {
      backoffMs = initialBackoffMs;
      lastError = null;
      const nextStatus: ConnectionStatus = studioOnline
        ? "connected"
        : "studio-offline";
      if (status !== nextStatus) {
        status = nextStatus;
        emitConnection();
      }
      return;
    }

    if (type === "studio-status") {
      const nextOnline = Boolean(msg.online);
      const nextStatus: ConnectionStatus = nextOnline
        ? "connected"
        : "studio-offline";
      const changed =
        studioOnline !== nextOnline ||
        status !== nextStatus ||
        lastError !== null;
      studioOnline = nextOnline;
      status = nextStatus;
      lastError = null;
      if (changed) {
        emitConnection();
      }
      return;
    }

    if (type === "studio-state") {
      if (!studioOnline || status !== "connected" || lastError !== null) {
        studioOnline = true;
        status = "connected";
        lastError = null;
        emitConnection();
      }
      const state = msg as unknown as StudioStatePayload;
      for (const cb of stateListeners) {
        try {
          cb(state);
        } catch {
          // isolate subscriber errors
        }
      }
      return;
    }

    if (type === "studio-telemetry") {
      const ev = msg as unknown as StudioTelemetryEvent;
      for (const cb of telemetryListeners) {
        try {
          cb(ev);
        } catch {
          // isolate subscriber errors
        }
      }
      return;
    }

    if (type === "hud-status") {
      const ev = msg as unknown as HudMirrorEvent;
      for (const cb of hudStatusListeners) {
        try {
          cb(ev);
        } catch {
          // isolate subscriber errors
        }
      }
      return;
    }

    if (type === "cmd-ack") {
      handleIncomingAck(msg);
      return;
    }

    if (type && isRtcSignalType(type)) {
      if (
        typeof msg.clientId === "string" &&
        msg.clientId.length > 0 &&
        msg.clientId !== clientId
      ) {
        return;
      }
      for (const cb of rtcSignalListeners) {
        try {
          cb(msg);
        } catch {
          // isolate subscriber errors
        }
      }
    }
  }

  function openEventSource(): void {
    if (!active) return;
    closeEventSource();
    clearReconnectTimer();

    if (!EventSourceCtor) {
      lastError = "EventSource is not available in this environment";
      status = "disconnected";
      emitConnection();
      return;
    }

    const url = `${baseUrl}/api/rtc/events?role=remote&clientId=${encodeURIComponent(clientId)}`;
    const es = new EventSourceCtor(url);
    eventSource = es;
    lastActivityAt = now();
    startWatchdog();

    es.onopen = () => {
      if (es !== eventSource || !active) return;
      lastActivityAt = now();
      backoffMs = initialBackoffMs;
      lastError = null;
      status = studioOnline ? "connected" : "studio-offline";
      emitConnection();
    };

    es.onmessage = (ev) => {
      if (es !== eventSource || !active) return;
      lastActivityAt = now();
      if (typeof ev.data === "string") {
        handleMessage(ev.data);
      }
    };

    es.onerror = () => {
      if (es !== eventSource || !active) return;
      handleConnectionLoss("SSE connection error");
    };
  }

  const onWindowOnline = (): void => {
    if (!active) return;
    reconnectNow();
  };

  const onVisibilityChange = (): void => {
    if (!active) return;
    if (documentTarget && !documentTarget.hidden) {
      reconnectNow();
    }
  };

  function connect(): void {
    if (active) return;
    active = true;
    backoffMs = initialBackoffMs;
    lastError = null;
    status = "reconnecting";

    windowTarget?.addEventListener("online", onWindowOnline);
    documentTarget?.addEventListener("visibilitychange", onVisibilityChange);

    emitConnection();
    openEventSource();
  }

  function disconnect(): void {
    if (!active && status === "disconnected") return;
    active = false;

    windowTarget?.removeEventListener("online", onWindowOnline);
    documentTarget?.removeEventListener("visibilitychange", onVisibilityChange);

    clearReconnectTimer();
    stopWatchdog();
    closeEventSource();

    for (const entry of Array.from(pending.values())) {
      settlePending(entry);
      entry.reject(new Error("Transport disconnected"));
    }

    studioOnline = false;
    status = "disconnected";
    emitConnection();
  }

  function reconnectNow(): void {
    if (!active) {
      connect();
      return;
    }
    clearReconnectTimer();
    backoffMs = initialBackoffMs;
    status = "reconnecting";
    emitConnection();
    openEventSource();
  }

  async function postRaw(payload: Record<string, unknown>): Promise<boolean> {
    try {
      const res = await fetchFn(`${baseUrl}/api/rtc/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  function sendCommand(
    cmd: RemoteCommandName | string,
    value?: unknown,
    opts?: SendCommandOptions
  ): Promise<CommandAck> {
    const cmdId = createId();
    const maxRetries = Math.max(0, opts?.retries ?? defaultRetries);
    const timeoutMs = Math.max(50, opts?.timeoutMs ?? defaultCommandTimeoutMs);

    return new Promise<CommandAck>((resolve, reject) => {
      let attempt = 0;

      const entry: PendingCommand = {
        cmdId,
        cmd,
        lastAttemptSentAt: now(),
        receivedAcked: false,
        settled: false,
        attemptTimer: null,
        retryTimer: null,
        resetAttemptTimer: () => {
          armAttemptTimeout();
        },
        onProgress: opts?.onProgress,
        resolve,
        reject,
      };

      function failCommand(message: string): void {
        if (entry.settled) return;
        lastError = message;
        settlePending(entry);
        emitConnection();
        reject(new Error(message));
      }

      function armAttemptTimeout(): void {
        if (entry.attemptTimer !== null) {
          clearTimeout(entry.attemptTimer);
          entry.attemptTimer = null;
        }
        entry.attemptTimer = setTimeout(() => {
          entry.attemptTimer = null;
          if (entry.settled) return;
          if (attempt < maxRetries) {
            attempt += 1;
            void dispatchAttempt();
          } else {
            failCommand(
              `Command "${cmd}" timed out after ${maxRetries + 1} attempt(s)`
            );
          }
        }, timeoutMs);
      }

      async function dispatchAttempt(): Promise<void> {
        if (entry.settled) return;
        entry.lastAttemptSentAt = now();
        entry.receivedAcked = false;
        armAttemptTimeout();

        const envelope: RemoteCommandEnvelope = {
          to: "studio",
          type: "remote-cmd",
          cmd,
          cmdId,
          clientId,
          sentAt: entry.lastAttemptSentAt,
          ...(value !== undefined ? { value } : {}),
          ...(opts?.bars !== undefined ? { bars: opts.bars } : {}),
          ...(opts?.countInBars !== undefined
            ? { countInBars: opts.countInBars }
            : {}),
        };

        try {
          const res = await fetchFn(`${baseUrl}/api/rtc/send`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(envelope),
          });
          if (entry.settled) return;
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
        } catch (err) {
          if (entry.settled) return;
          if (entry.attemptTimer !== null) {
            clearTimeout(entry.attemptTimer);
            entry.attemptTimer = null;
          }
          const detail =
            err instanceof Error ? err.message : "Network request failed";
          if (attempt < maxRetries) {
            attempt += 1;
            entry.retryTimer = setTimeout(() => {
              entry.retryTimer = null;
              if (!entry.settled) {
                void dispatchAttempt();
              }
            }, networkRetryDelayMs);
          } else {
            failCommand(`Command "${cmd}" failed: ${detail}`);
          }
        }
      }

      pending.set(cmdId, entry);
      emitConnection();
      void dispatchAttempt();
    });
  }

  return {
    connect,
    disconnect,
    reconnectNow,
    getSnapshot,
    sendCommand,
    postRaw,
    onState(cb) {
      stateListeners.add(cb);
      return () => {
        stateListeners.delete(cb);
      };
    },
    onTelemetry(cb) {
      telemetryListeners.add(cb);
      return () => {
        telemetryListeners.delete(cb);
      };
    },
    onHudStatus(cb) {
      hudStatusListeners.add(cb);
      return () => {
        hudStatusListeners.delete(cb);
      };
    },
    onAck(cb) {
      ackListeners.add(cb);
      return () => {
        ackListeners.delete(cb);
      };
    },
    onConnection(cb) {
      connectionListeners.add(cb);
      return () => {
        connectionListeners.delete(cb);
      };
    },
    onRtcSignal(cb) {
      rtcSignalListeners.add(cb);
      return () => {
        rtcSignalListeners.delete(cb);
      };
    },
  };
}
