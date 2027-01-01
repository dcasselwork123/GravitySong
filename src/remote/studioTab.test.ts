import { describe, expect, it } from "vitest";
import type { StreamEvent } from "../types/session";
import {
  createDefaultStudioState,
  type CommandAck,
  type HudMirrorEvent,
} from "./protocol";
import {
  StatusFeedStore,
  classifyAckSeverity,
  classifyHudSeverity,
  classifyStreamEventSeverity,
  formatFeedEntryLine,
  formatFeedTimestamp,
} from "./statusFeed";
import { CodeEditorSyncModel } from "./tabs/studioTab";

describe("StatusFeedStore", () => {
  it("enforces bounded ring buffer of 40 items by default and evicts oldest entries", () => {
    const store = new StatusFeedStore();
    expect(store.maxItems).toBe(40);

    for (let i = 1; i <= 55; i += 1) {
      store.pushHudStatus({
        type: "hud-status",
        message: `msg-${i}`,
        level: "info",
        at: 1_700_000_000_000 + i * 1000,
      });
    }

    expect(store.size).toBe(40);
    const entries = store.getEntries();
    expect(entries[0]?.message).toBe("msg-16");
    expect(entries[entries.length - 1]?.message).toBe("msg-55");

    const newestFirst = store.getEntriesNewestFirst();
    expect(newestFirst[0]?.message).toBe("msg-55");
    expect(newestFirst[newestFirst.length - 1]?.message).toBe("msg-16");
  });

  it("supports custom ring buffer capacity", () => {
    const store = new StatusFeedStore(3);
    for (let i = 1; i <= 5; i += 1) {
      store.pushAck({
        type: "cmd-ack",
        cmdId: `c-${i}`,
        cmd: "undo",
        status: "ok",
        at: 1000 * i,
      });
    }
    expect(store.size).toBe(3);
    expect(store.getEntries().map((e) => e.id)).toEqual([
      "ack-3",
      "ack-4",
      "ack-5",
    ]);
  });

  it("tracks unread errors across HUD statuses, acks, and stream events", () => {
    const store = new StatusFeedStore();
    expect(store.hasUnreadErrors()).toBe(false);
    expect(store.getUnreadErrorCount()).toBe(0);

    store.pushHudStatus({
      type: "hud-status",
      message: "Audio started",
      level: "info",
      at: 1000,
    });
    expect(store.getUnreadErrorCount()).toBe(0);

    store.pushHudStatus({
      type: "hud-status",
      message: "Synth syntax error",
      level: "error",
      at: 2000,
    });
    expect(store.hasUnreadErrors()).toBe(true);
    expect(store.getUnreadErrorCount()).toBe(1);

    store.pushAck({
      type: "cmd-ack",
      cmdId: "cmd-1",
      cmd: "eval-code",
      status: "error",
      message: "Unexpected token",
      at: 3000,
    });
    expect(store.getUnreadErrorCount()).toBe(2);

    const errEvent: StreamEvent = {
      t: "12.0s",
      event: "system.info",
      source: "system",
      transcript: "Connection failed",
    };
    store.pushStreamEvent(errEvent, 4000);
    expect(store.getUnreadErrorCount()).toBe(3);

    store.markErrorsRead();
    expect(store.hasUnreadErrors()).toBe(false);
    expect(store.getUnreadErrorCount()).toBe(0);
  });

  it("deduplicates repeated StreamEvents and status messages from studio state sync", () => {
    const store = new StatusFeedStore();
    const state = createDefaultStudioState();
    state.statusMessage = "Playing at 124 BPM";
    state.statusLevel = "info";
    state.recentEvents = [
      {
        t: "4.20s",
        event: "audio.swap",
        source: "local",
        transcript: "Swapped bassline",
      },
    ];

    const firstAdded = store.syncFromStudioState(state, 5000);
    expect(firstAdded).toBe(2);
    expect(store.size).toBe(2);
    expect(store.getLatestHudStatus()?.message).toBe("Playing at 124 BPM");

    const secondAdded = store.syncFromStudioState(state, 6000);
    expect(secondAdded).toBe(0);
    expect(store.size).toBe(2);

    store.clear();
    expect(store.size).toBe(0);
    expect(store.getUnreadErrorCount()).toBe(0);
  });

  it("formats timestamps, feed lines, and classifies severities cleanly", () => {
    const ts = new Date(2026, 0, 1, 9, 5, 7).getTime();
    expect(formatFeedTimestamp(ts)).toBe("09:05:07");

    const hud: HudMirrorEvent = {
      type: "hud-status",
      message: "Low FPS warning",
      level: "warn",
      at: ts,
    };
    expect(classifyHudSeverity(hud.level)).toBe("warn");

    const okAck: CommandAck = {
      type: "cmd-ack",
      cmdId: "a1",
      cmd: "set-world",
      status: "ok",
      at: ts,
    };
    expect(classifyAckSeverity(okAck)).toBe("ok");
    expect(
      classifyAckSeverity({ ...okAck, status: "progress" })
    ).toBe("info");
    expect(
      classifyAckSeverity({ ...okAck, status: "error" })
    ).toBe("error");

    expect(
      classifyStreamEventSeverity({
        t: "1.0s",
        event: "visual.swap",
        source: "gemini",
        transcript: "Neon tunnel active",
      })
    ).toBe("ok");

    const store = new StatusFeedStore();
    const entry = store.pushAck({
      ...okAck,
      message: "Applied",
    });
    expect(formatFeedEntryLine(entry)).toBe(
      "[09:05:07] [CMD] set-world -> OK — Applied"
    );
  });
});

describe("CodeEditorSyncModel", () => {
  it("auto-updates textarea when clean and unfocused", () => {
    const model = new CodeEditorSyncModel('setcpm(120/4)\ns("bd")');
    const res = model.onStudioCode('setcpm(128/4)\ns("bd*4")');

    expect(res.shouldUpdateTextarea).toBe(true);
    expect(res.nextValue).toBe('setcpm(128/4)\ns("bd*4")');
    expect(res.showSyncButton).toBe(false);
    expect(model.getSnapshot().dirty).toBe(false);
  });

  it("does not overwrite textarea while focused and surfaces Sync from Studio if studio changed", () => {
    const model = new CodeEditorSyncModel('s("bd")');
    model.onFocus();

    const res = model.onStudioCode('s("bd sd")');
    expect(res.shouldUpdateTextarea).toBe(false);
    expect(res.nextValue).toBe('s("bd")');
    expect(res.showSyncButton).toBe(true);
    expect(model.getSnapshot().studioChangedWhileDirty).toBe(true);
  });

  it("protects unsaved dirty edits even after blur until user clicks Sync from Studio", () => {
    const model = new CodeEditorSyncModel('s("bd")');
    model.onFocus();
    const edit = model.onUserInput('s("bd hh")');
    expect(edit.dirty).toBe(true);
    expect(edit.showSyncButton).toBe(false);

    model.onBlur();

    const studioPush = model.onStudioCode('s("bd cp")');
    expect(studioPush.shouldUpdateTextarea).toBe(false);
    expect(studioPush.nextValue).toBe('s("bd hh")');
    expect(studioPush.showSyncButton).toBe(true);

    const synced = model.syncFromStudio();
    expect(synced.nextValue).toBe('s("bd cp")');
    expect(synced.dirty).toBe(false);
    expect(synced.showSyncButton).toBe(false);
  });

  it("clears dirty and sync flags when user edits match studio or after markApplied", () => {
    const model = new CodeEditorSyncModel('s("bd")');
    model.onUserInput('s("bd*2")');
    model.onStudioCode('s("bd*4")');
    expect(model.getSnapshot().studioChangedWhileDirty).toBe(true);

    // User types the exact same code as studio
    const matched = model.onUserInput('s("bd*4")');
    expect(matched.dirty).toBe(false);
    expect(matched.showSyncButton).toBe(false);

    // User edits again and applies to studio
    model.onUserInput('s("bd*8")');
    expect(model.getSnapshot().dirty).toBe(true);
    model.markApplied('s("bd*8")');
    expect(model.getSnapshot()).toEqual({
      studioCode: 's("bd*8")',
      draftCode: 's("bd*8")',
      dirty: false,
      focused: false,
      studioChangedWhileDirty: false,
    });
  });
});
