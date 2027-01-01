import type { StreamEvent } from "../types/session";
import type {
  CommandAck,
  HudMirrorEvent,
  StudioStatePayload,
} from "./protocol";

export type FeedSeverity = "info" | "ok" | "warn" | "error";
export type FeedEntryKind = "hud" | "event" | "ack";

export interface FeedEntry {
  id: string;
  kind: FeedEntryKind;
  severity: FeedSeverity;
  message: string;
  detail?: string;
  at: number;
  formattedTime: string;
  sourceLabel: string;
}

export interface HudBannerState {
  message: string;
  level: "info" | "warn" | "error";
  at: number;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function formatFeedTimestamp(at: number): string {
  const safeAt = Number.isFinite(at) ? at : 0;
  const d = new Date(safeAt);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function classifyHudSeverity(level: HudMirrorEvent["level"]): FeedSeverity {
  switch (level) {
    case "error":
      return "error";
    case "warn":
      return "warn";
    case "info":
    default:
      return "info";
  }
}

export function classifyAckSeverity(ack: CommandAck): FeedSeverity {
  switch (ack.status) {
    case "error":
      return "error";
    case "ok":
      return "ok";
    case "received":
    case "progress":
    default:
      return "info";
  }
}

export function classifyStreamEventSeverity(ev: StreamEvent): FeedSeverity {
  const combined = `${ev.note ?? ""} ${ev.transcript}`.toLowerCase();
  if (
    combined.includes("error") ||
    combined.includes("failed") ||
    combined.includes("exception")
  ) {
    return "error";
  }
  if (combined.includes("warn") || combined.includes("fallback")) {
    return "warn";
  }
  if (ev.event === "audio.swap" || ev.event === "visual.swap") {
    return "ok";
  }
  return "info";
}

export function formatHudEntry(ev: HudMirrorEvent, id: string): FeedEntry {
  return {
    id,
    kind: "hud",
    severity: classifyHudSeverity(ev.level),
    message: ev.message.trim() || "(empty status)",
    at: ev.at,
    formattedTime: formatFeedTimestamp(ev.at),
    sourceLabel: "HUD",
  };
}

export function formatAckEntry(ack: CommandAck, id: string): FeedEntry {
  const cmdLabel = ack.cmd ? ack.cmd : ack.cmdId;
  const statusText = ack.status.toUpperCase();
  const detail = ack.message?.trim() ? ack.message.trim() : undefined;
  return {
    id,
    kind: "ack",
    severity: classifyAckSeverity(ack),
    message: `${cmdLabel} -> ${statusText}`,
    detail,
    at: ack.at,
    formattedTime: formatFeedTimestamp(ack.at),
    sourceLabel: "CMD",
  };
}

export function formatStreamEventEntry(
  ev: StreamEvent,
  id: string,
  at: number = Date.now()
): FeedEntry {
  const headline = ev.transcript.trim() || ev.note?.trim() || ev.event;
  const detailParts: string[] = [];
  if (ev.t) detailParts.push(ev.t);
  if (ev.intent?.action) detailParts.push(ev.intent.action);
  if (ev.note && ev.note.trim() && ev.note.trim() !== headline) {
    detailParts.push(ev.note.trim());
  }
  return {
    id,
    kind: "event",
    severity: classifyStreamEventSeverity(ev),
    message: headline,
    detail: detailParts.length > 0 ? detailParts.join(" · ") : undefined,
    at,
    formattedTime: formatFeedTimestamp(at),
    sourceLabel: ev.source.toUpperCase(),
  };
}

export function formatFeedEntryLine(entry: FeedEntry): string {
  const suffix = entry.detail ? ` — ${entry.detail}` : "";
  return `[${entry.formattedTime}] [${entry.sourceLabel}] ${entry.message}${suffix}`;
}

function streamEventKey(ev: StreamEvent): string {
  return `${ev.t}|${ev.event}|${ev.source}|${ev.transcript}|${ev.note ?? ""}`;
}

export class StatusFeedStore {
  static readonly DEFAULT_MAX_ITEMS = 40;

  readonly maxItems: number;
  private entries: FeedEntry[] = [];
  private unreadErrorCount = 0;
  private seq = 0;
  private latestHudStatus: HudBannerState | null = null;
  private seenEventKeys = new Set<string>();
  private lastStateStatusKey = "";

  constructor(maxItems: number = StatusFeedStore.DEFAULT_MAX_ITEMS) {
    this.maxItems = Math.max(1, Math.floor(maxItems));
  }

  get size(): number {
    return this.entries.length;
  }

  getEntries(): readonly FeedEntry[] {
    return this.entries.slice();
  }

  getEntriesNewestFirst(): readonly FeedEntry[] {
    return this.entries.slice().reverse();
  }

  getUnreadErrorCount(): number {
    return this.unreadErrorCount;
  }

  hasUnreadErrors(): boolean {
    return this.unreadErrorCount > 0;
  }

  markErrorsRead(): void {
    this.unreadErrorCount = 0;
  }

  getLatestHudStatus(): HudBannerState | null {
    return this.latestHudStatus ? { ...this.latestHudStatus } : null;
  }

  pushHudStatus(ev: HudMirrorEvent): FeedEntry {
    this.latestHudStatus = {
      message: ev.message,
      level: ev.level,
      at: ev.at,
    };
    this.lastStateStatusKey = `${ev.level}|${ev.message}`;
    const entry = formatHudEntry(ev, this.nextId("hud"));
    this.appendEntry(entry);
    return entry;
  }

  pushAck(ack: CommandAck): FeedEntry {
    const entry = formatAckEntry(ack, this.nextId("ack"));
    this.appendEntry(entry);
    return entry;
  }

  pushStreamEvent(ev: StreamEvent, now: number = Date.now()): FeedEntry | null {
    const key = streamEventKey(ev);
    if (this.seenEventKeys.has(key)) {
      return null;
    }
    this.rememberEventKey(key);
    const entry = formatStreamEventEntry(ev, this.nextId("ev"), now);
    this.appendEntry(entry);
    return entry;
  }

  syncFromStudioState(
    state: StudioStatePayload,
    now: number = Date.now()
  ): number {
    let added = 0;

    if (typeof state.statusMessage === "string" && state.statusMessage.trim()) {
      const level = state.statusLevel ?? "info";
      const statusKey = `${level}|${state.statusMessage}`;
      if (statusKey !== this.lastStateStatusKey) {
        this.pushHudStatus({
          type: "hud-status",
          message: state.statusMessage,
          level,
          at: now,
        });
        added += 1;
      }
    }

    if (Array.isArray(state.recentEvents)) {
      for (const ev of state.recentEvents) {
        if (this.pushStreamEvent(ev, now) !== null) {
          added += 1;
        }
      }
    }

    return added;
  }

  clear(): void {
    this.entries = [];
    this.unreadErrorCount = 0;
    this.seenEventKeys.clear();
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }

  private appendEntry(entry: FeedEntry): void {
    this.entries.push(entry);
    while (this.entries.length > this.maxItems) {
      this.entries.shift();
    }
    if (entry.severity === "error") {
      this.unreadErrorCount += 1;
    }
  }

  private rememberEventKey(key: string): void {
    this.seenEventKeys.add(key);
    const maxSeen = this.maxItems * 4;
    if (this.seenEventKeys.size > maxSeen) {
      const first = this.seenEventKeys.values().next().value;
      if (typeof first === "string") {
        this.seenEventKeys.delete(first);
      }
    }
  }
}
