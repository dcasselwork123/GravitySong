import type { StudioStatusEvent } from "./protocol";

export type RelayRole = "studio" | "tv" | "remote";

export interface SseWriter {
  write(chunk: string): boolean;
  end(): void;
}

export interface RelayClient {
  readonly role: RelayRole;
  readonly clientId?: string;
  readonly writer: SseWriter;
}

export interface RelaySendResult {
  ok: true;
  delivered: boolean;
  studioOnline: boolean;
  queued: boolean;
}

export interface RelayStatusSnapshot {
  ok: true;
  studioOnline: boolean;
  studioSessionId: string | null;
  remoteCount: number;
  tvCount: number;
}

export interface RelayServerOptions {
  maxBufferedCommands?: number;
  commandTtlMs?: number;
  now?: () => number;
  createSessionId?: () => string;
  onAutoWakeStudio?: () => boolean;
}

export interface RelayServer {
  connectClient(role: RelayRole, writer: SseWriter, clientId?: string): RelayClient;
  disconnectClient(client: RelayClient): void;
  pingClient(client: RelayClient): boolean;
  handleSend(msg: Record<string, unknown>): RelaySendResult;
  getStatus(): RelayStatusSnapshot;
  getBufferedCommandCount(): number;
}

interface BufferedCommand {
  cmdId: string;
  payload: Record<string, unknown>;
  enqueuedAt: number;
}

const DEFAULT_MAX_BUFFERED_COMMANDS = 30;
const DEFAULT_COMMAND_TTL_MS = 20_000;

function defaultCreateSessionId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `studio-${Date.now().toString(36)}-${rand}`;
}

function encodeSseEvent(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

export function createRelayServer(options: RelayServerOptions = {}): RelayServer {
  const maxBuffered = options.maxBufferedCommands ?? DEFAULT_MAX_BUFFERED_COMMANDS;
  const commandTtlMs = options.commandTtlMs ?? DEFAULT_COMMAND_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const createSessionId = options.createSessionId ?? defaultCreateSessionId;
  const onAutoWakeStudio = options.onAutoWakeStudio;

  const clients = new Set<RelayClient>();
  const bufferedCommands: BufferedCommand[] = [];
  let studioSessionId: string | null = null;

  function hasRole(role: RelayRole): boolean {
    for (const c of clients) {
      if (c.role === role) return true;
    }
    return false;
  }

  function countRole(role: RelayRole): number {
    let count = 0;
    for (const c of clients) {
      if (c.role === role) count += 1;
    }
    return count;
  }

  function safeWrite(writer: SseWriter, chunk: string): boolean {
    try {
      return writer.write(chunk);
    } catch {
      return false;
    }
  }

  function makeStudioStatusEvent(): StudioStatusEvent {
    const online = hasRole("studio");
    const ev: StudioStatusEvent = {
      type: "studio-status",
      online,
      remoteCount: countRole("remote"),
      at: now(),
    };
    if (online && studioSessionId) {
      ev.studioSessionId = studioSessionId;
    }
    return ev;
  }

  function broadcastToRole(targetRole: RelayRole, payload: unknown): number {
    const line = encodeSseEvent(payload);
    let delivered = 0;
    const dead: RelayClient[] = [];
    for (const c of clients) {
      if (c.role !== targetRole) continue;
      if (safeWrite(c.writer, line)) {
        delivered += 1;
      } else {
        dead.push(c);
      }
    }
    for (const d of dead) {
      disconnectClient(d);
    }
    return delivered;
  }

  function pruneExpiredCommands(): void {
    const cutoff = now() - commandTtlMs;
    while (bufferedCommands.length > 0) {
      const first = bufferedCommands[0];
      if (first && first.enqueuedAt < cutoff) {
        bufferedCommands.shift();
      } else {
        break;
      }
    }
  }

  function enqueueCommand(cmdId: string, payload: Record<string, unknown>): void {
    pruneExpiredCommands();
    const existingIdx = bufferedCommands.findIndex((item) => item.cmdId === cmdId);
    if (existingIdx !== -1) {
      bufferedCommands.splice(existingIdx, 1);
    }
    while (bufferedCommands.length >= maxBuffered) {
      bufferedCommands.shift();
    }
    bufferedCommands.push({
      cmdId,
      payload,
      enqueuedAt: now(),
    });
  }

  function flushBufferedCommandsToStudio(studioClient: RelayClient): void {
    pruneExpiredCommands();
    if (bufferedCommands.length === 0) return;

    while (bufferedCommands.length > 0) {
      const item = bufferedCommands[0];
      if (!item) break;
      const ok = safeWrite(studioClient.writer, encodeSseEvent(item.payload));
      if (!ok) {
        disconnectClient(studioClient);
        return;
      }
      bufferedCommands.shift();
    }
  }

  function disconnectClient(client: RelayClient): void {
    const wasPresent = clients.delete(client);
    if (!wasPresent) return;

    if (client.role === "studio" && !hasRole("studio")) {
      studioSessionId = null;
      broadcastToRole("remote", makeStudioStatusEvent());
      broadcastToRole("tv", { type: "peer-left", role: "studio" });
    } else if (client.role === "tv" && !hasRole("tv")) {
      broadcastToRole("studio", { type: "peer-left", role: "tv" });
    }
  }

  function connectClient(role: RelayRole, writer: SseWriter, clientId?: string): RelayClient {
    const normalizedId =
      typeof clientId === "string" && clientId.trim().length > 0 ? clientId.trim() : undefined;

    safeWrite(
      writer,
      encodeSseEvent(
        normalizedId
          ? { type: "connected", role, clientId: normalizedId }
          : { type: "connected", role }
      )
    );

    // Evict stale duplicate studio/tv clients so two studio tabs never race
    // WebRTC offers against the TV. Multiple phone remotes coexist freely;
    // only a remote reconnecting with the exact same clientId replaces its old socket.
    if (role !== "remote") {
      for (const existing of Array.from(clients)) {
        if (existing.role === role) {
          clients.delete(existing);
          try {
            existing.writer.end();
          } catch {
            // ignore
          }
        }
      }
    } else if (normalizedId) {
      for (const existing of Array.from(clients)) {
        if (existing.role === "remote" && existing.clientId === normalizedId) {
          clients.delete(existing);
          try {
            existing.writer.end();
          } catch {
            // ignore
          }
        }
      }
    }

    const client: RelayClient = normalizedId
      ? { role, clientId: normalizedId, writer }
      : { role, writer };
    clients.add(client);

    if (role === "studio") {
      studioSessionId = createSessionId();
      broadcastToRole("remote", makeStudioStatusEvent());
      broadcastToRole("tv", { type: "peer-joined", role: "studio" });
      flushBufferedCommandsToStudio(client);
    } else if (role === "tv") {
      if (hasRole("studio")) {
        safeWrite(
          writer,
          encodeSseEvent({
            type: "progress",
            percent: 45,
            message: "Studio Host online — locking 720p30 HD stream...",
          })
        );
      } else {
        const woke = onAutoWakeStudio ? onAutoWakeStudio() : false;
        safeWrite(
          writer,
          encodeSseEvent({
            type: "progress",
            percent: 32,
            message: woke
              ? "Waking GPU Studio automatically..."
              : "Waiting for Studio Host (http://localhost:5173)...",
          })
        );
      }
      broadcastToRole("studio", { type: "peer-joined", role: "tv" });
    } else if (role === "remote") {
      safeWrite(writer, encodeSseEvent(makeStudioStatusEvent()));
      broadcastToRole(
        "studio",
        normalizedId ? { type: "remote-joined", clientId: normalizedId } : { type: "remote-joined" }
      );
    }

    return client;
  }

  function pingClient(client: RelayClient): boolean {
    if (!clients.has(client)) return false;
    const chunk =
      client.role === "remote"
        ? encodeSseEvent({ type: "ping", at: now() })
        : ": ping\n\n";
    if (!safeWrite(client.writer, chunk)) {
      disconnectClient(client);
      return false;
    }
    return true;
  }

  function handleSend(msg: Record<string, unknown>): RelaySendResult {
    const to = msg.to;

    if (to === "studio") {
      if (hasRole("studio")) {
        const delivered = broadcastToRole("studio", msg);
        if (delivered > 0) {
          return {
            ok: true,
            delivered: true,
            studioOnline: true,
            queued: false,
          };
        }
      }

      // Studio is offline (or just died on write)
      if (
        msg.type === "remote-cmd" &&
        typeof msg.cmdId === "string" &&
        msg.cmdId.trim().length > 0
      ) {
        enqueueCommand(msg.cmdId.trim(), msg);
        return {
          ok: true,
          delivered: false,
          studioOnline: false,
          queued: true,
        };
      }

      return {
        ok: true,
        delivered: false,
        studioOnline: false,
        queued: false,
      };
    }

    if (to === "remote") {
      const targetClientId =
        typeof msg.clientId === "string" && msg.clientId.trim().length > 0
          ? msg.clientId.trim()
          : undefined;

      const line = encodeSseEvent(msg);
      let delivered = 0;

      if (targetClientId) {
        const matched: RelayClient[] = [];
        for (const c of clients) {
          if (c.role === "remote" && c.clientId === targetClientId) {
            matched.push(c);
          }
        }
        if (matched.length > 0) {
          const dead: RelayClient[] = [];
          for (const c of matched) {
            if (safeWrite(c.writer, line)) {
              delivered += 1;
            } else {
              dead.push(c);
            }
          }
          for (const d of dead) {
            disconnectClient(d);
          }
          return {
            ok: true,
            delivered: delivered > 0,
            studioOnline: hasRole("studio"),
            queued: false,
          };
        }
      }

      delivered = broadcastToRole("remote", msg);
      return {
        ok: true,
        delivered: delivered > 0,
        studioOnline: hasRole("studio"),
        queued: false,
      };
    }

    if (to === "tv") {
      const delivered = broadcastToRole("tv", msg);
      return {
        ok: true,
        delivered: delivered > 0,
        studioOnline: hasRole("studio"),
        queued: false,
      };
    }

    return {
      ok: true,
      delivered: false,
      studioOnline: hasRole("studio"),
      queued: false,
    };
  }

  function getStatus(): RelayStatusSnapshot {
    return {
      ok: true,
      studioOnline: hasRole("studio"),
      studioSessionId,
      remoteCount: countRole("remote"),
      tvCount: countRole("tv"),
    };
  }

  function getBufferedCommandCount(): number {
    pruneExpiredCommands();
    return bufferedCommands.length;
  }

  return {
    connectClient,
    disconnectClient,
    pingClient,
    handleSend,
    getStatus,
    getBufferedCommandCount,
  };
}
