import { describe, expect, it, vi } from "vitest";
import { createRelayServer, type SseWriter } from "./relayServer";

interface FakeWriter extends SseWriter {
  chunks: string[];
  events: Array<Record<string, unknown>>;
  ended: boolean;
  failWrites: boolean;
}

function createFakeWriter(): FakeWriter {
  const writer: FakeWriter = {
    chunks: [],
    events: [],
    ended: false,
    failWrites: false,
    write(chunk: string): boolean {
      if (writer.ended || writer.failWrites) return false;
      writer.chunks.push(chunk);
      if (chunk.startsWith("data: ")) {
        const jsonStr = chunk.slice("data: ".length).trim();
        writer.events.push(JSON.parse(jsonStr) as Record<string, unknown>);
      }
      return true;
    },
    end(): void {
      writer.ended = true;
    },
  };
  return writer;
}

describe("createRelayServer", () => {
  it("immediately sends studio-status to connecting remotes and broadcasts on studio join, reload, and disconnect", () => {
    let clock = 1000;
    let seq = 0;
    const relay = createRelayServer({
      now: () => clock,
      createSessionId: () => `session-${++seq}`,
    });

    // Connect remote while studio is offline
    const remote1 = createFakeWriter();
    relay.connectClient("remote", remote1, "phone-a");

    expect(remote1.events).toEqual([
      { type: "connected", role: "remote", clientId: "phone-a" },
      { type: "studio-status", online: false, remoteCount: 1, at: 1000 },
    ]);
    expect(relay.getStatus()).toEqual({
      ok: true,
      studioOnline: false,
      studioSessionId: null,
      remoteCount: 1,
      tvCount: 0,
    });

    // Studio connects -> remote receives studio-status online with session-1
    clock = 2000;
    const studio1 = createFakeWriter();
    const studioClient1 = relay.connectClient("studio", studio1);

    expect(remote1.events[2]).toEqual({
      type: "studio-status",
      online: true,
      studioSessionId: "session-1",
      remoteCount: 1,
      at: 2000,
    });

    // Studio reloads (new studio connects before old studio closes)
    clock = 3000;
    const studio2 = createFakeWriter();
    const studioClient2 = relay.connectClient("studio", studio2);

    expect(studio1.ended).toBe(true);
    expect(remote1.events[3]).toEqual({
      type: "studio-status",
      online: true,
      studioSessionId: "session-2",
      remoteCount: 1,
      at: 3000,
    });

    // Late close event from evicted studio1 must NOT mark studio offline
    clock = 3500;
    relay.disconnectClient(studioClient1);
    expect(relay.getStatus().studioOnline).toBe(true);
    expect(relay.getStatus().studioSessionId).toBe("session-2");
    expect(remote1.events).toHaveLength(4);

    // Active studio2 disconnects -> remotes notified studio is offline
    clock = 4000;
    relay.disconnectClient(studioClient2);
    expect(remote1.events[4]).toEqual({
      type: "studio-status",
      online: false,
      remoteCount: 1,
      at: 4000,
    });
    expect(relay.getStatus().studioOnline).toBe(false);
    expect(relay.getStatus().studioSessionId).toBeNull();
  });

  it("buffers remote-cmd while studio is offline and flushes unexpired commands on reconnect", () => {
    let clock = 10_000;
    const relay = createRelayServer({
      now: () => clock,
      commandTtlMs: 20_000,
      maxBufferedCommands: 30,
      createSessionId: () => "sess-1",
    });

    // Send cmd-1 at t=10_000 (will expire before studio connects at t=35_000)
    const r1 = relay.handleSend({
      to: "studio",
      type: "remote-cmd",
      cmd: "toggle-play",
      cmdId: "cmd-expired",
      clientId: "phone-a",
      sentAt: clock,
    });
    expect(r1).toEqual({
      ok: true,
      delivered: false,
      studioOnline: false,
      queued: true,
    });

    // Non remote-cmd is NOT buffered
    const rNonCmd = relay.handleSend({
      to: "studio",
      type: "phone-listen",
      listenerId: "phone-a",
    });
    expect(rNonCmd).toEqual({
      ok: true,
      delivered: false,
      studioOnline: false,
      queued: false,
    });

    // Send cmd-2 and cmd-3 at t=25_000 (still valid at t=35_000)
    clock = 25_000;
    const r2 = relay.handleSend({
      to: "studio",
      type: "remote-cmd",
      cmd: "set-bpm",
      value: 128,
      cmdId: "cmd-2",
      clientId: "phone-a",
      sentAt: clock,
    });
    const r3 = relay.handleSend({
      to: "studio",
      type: "remote-cmd",
      cmd: "vibe",
      value: "funky",
      cmdId: "cmd-3",
      clientId: "phone-b",
      sentAt: clock,
    });
    expect(r2.queued).toBe(true);
    expect(r3.queued).toBe(true);

    // Studio reconnects at t=35_000 -> cmd-expired is dropped (>20s old), cmd-2 & cmd-3 are flushed in order
    clock = 35_000;
    const studio = createFakeWriter();
    relay.connectClient("studio", studio);

    const flushedCmdIds = studio.events
      .filter((e) => e.type === "remote-cmd")
      .map((e) => e.cmdId);
    expect(flushedCmdIds).toEqual(["cmd-2", "cmd-3"]);
    expect(relay.getBufferedCommandCount()).toBe(0);

    // Subsequent command while studio is online delivers immediately
    const rOnline = relay.handleSend({
      to: "studio",
      type: "remote-cmd",
      cmd: "undo",
      cmdId: "cmd-4",
      clientId: "phone-a",
      sentAt: clock,
    });
    expect(rOnline).toEqual({
      ok: true,
      delivered: true,
      studioOnline: true,
      queued: false,
    });
    expect(studio.events.at(-1)?.cmdId).toBe("cmd-4");
  });

  it("caps buffered commands at maxBufferedCommands (ring buffer) and deduplicates retries by cmdId", () => {
    const relay = createRelayServer({
      maxBufferedCommands: 3,
      commandTtlMs: 20_000,
    });

    for (let i = 1; i <= 5; i += 1) {
      relay.handleSend({
        to: "studio",
        type: "remote-cmd",
        cmd: "bpm-delta",
        value: i,
        cmdId: `cmd-${i}`,
      });
    }
    // Retry cmd-4 should deduplicate rather than push out cmd-3
    relay.handleSend({
      to: "studio",
      type: "remote-cmd",
      cmd: "bpm-delta",
      value: 4,
      cmdId: "cmd-4",
    });

    expect(relay.getBufferedCommandCount()).toBe(3);

    const studio = createFakeWriter();
    relay.connectClient("studio", studio);
    const flushed = studio.events
      .filter((e) => e.type === "remote-cmd")
      .map((e) => e.cmdId);
    expect(flushed).toEqual(["cmd-3", "cmd-5", "cmd-4"]);
  });

  it("supports multiple phones simultaneously and delivers targeted acks/signals to matching clientId only", () => {
    const relay = createRelayServer();
    const phoneA = createFakeWriter();
    const phoneB = createFakeWriter();

    relay.connectClient("remote", phoneA, "phone-a");
    relay.connectClient("remote", phoneB, "phone-b");
    expect(relay.getStatus().remoteCount).toBe(2);

    // Clear initial connect events
    phoneA.events.length = 0;
    phoneB.events.length = 0;

    // Targeted cmd-ack for phone-a -> only phone-a receives it
    const ackRes = relay.handleSend({
      to: "remote",
      type: "cmd-ack",
      cmdId: "c1",
      clientId: "phone-a",
      status: "ok",
      at: 500,
    });
    expect(ackRes.delivered).toBe(true);
    expect(phoneA.events).toHaveLength(1);
    expect(phoneA.events[0]?.cmdId).toBe("c1");
    expect(phoneB.events).toHaveLength(0);

    // Broadcast studio-state (no clientId) -> both phones receive it
    relay.handleSend({
      to: "remote",
      type: "studio-state",
      songTitle: "Midnight Disco",
    });
    expect(phoneA.events).toHaveLength(2);
    expect(phoneB.events).toHaveLength(1);
    expect(phoneB.events[0]?.songTitle).toBe("Midnight Disco");

    // Unknown clientId falls back to broadcasting to all remotes
    relay.handleSend({
      to: "remote",
      type: "phone-offer",
      clientId: "unknown-client",
      sdp: { type: "offer", sdp: "v=0" },
    });
    expect(phoneA.events).toHaveLength(3);
    expect(phoneB.events).toHaveLength(2);
  });

  it("preserves TV signaling (peer-joined, peer-left, auto-wake)", () => {
    const autoWake = vi.fn(() => true);
    const relay = createRelayServer({ onAutoWakeStudio: autoWake });

    // TV connects while studio is offline -> triggers auto-wake
    const tv = createFakeWriter();
    const tvClient = relay.connectClient("tv", tv);
    expect(autoWake).toHaveBeenCalledTimes(1);
    expect(tv.events[1]).toMatchObject({
      type: "progress",
      percent: 32,
      message: "Waking GPU Studio automatically...",
    });
    expect(relay.getStatus().tvCount).toBe(1);

    // Studio connects -> TV receives peer-joined
    const studio = createFakeWriter();
    const studioClient = relay.connectClient("studio", studio);
    expect(tv.events.at(-1)).toEqual({ type: "peer-joined", role: "studio" });

    // Studio disconnects -> TV receives peer-left
    relay.disconnectClient(studioClient);
    expect(tv.events.at(-1)).toEqual({ type: "peer-left", role: "studio" });

    // Studio reconnects, then TV disconnects -> Studio receives peer-left
    const studio2 = createFakeWriter();
    relay.connectClient("studio", studio2);
    relay.disconnectClient(tvClient);
    expect(studio2.events.at(-1)).toEqual({ type: "peer-left", role: "tv" });
  });

  it("sends JSON ping events to remotes and cleans up dead clients on failed ping", () => {
    let clock = 5000;
    const relay = createRelayServer({ now: () => clock });
    const remote = createFakeWriter();
    const studio = createFakeWriter();

    const remoteClient = relay.connectClient("remote", remote, "p1");
    const studioClient = relay.connectClient("studio", studio);

    expect(relay.pingClient(remoteClient)).toBe(true);
    expect(remote.events.at(-1)).toEqual({ type: "ping", at: 5000 });

    // Simulate dead studio socket on ping -> notifies remote that studio went offline
    studio.failWrites = true;
    clock = 6000;
    expect(relay.pingClient(studioClient)).toBe(false);
    expect(relay.getStatus().studioOnline).toBe(false);
    expect(remote.events.at(-1)).toEqual({
      type: "studio-status",
      online: false,
      remoteCount: 1,
      at: 6000,
    });
  });
});
