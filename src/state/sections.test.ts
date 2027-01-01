import { describe, expect, it } from "vitest";
import {
  COMPACT_ACTION_SYSTEM_PROMPT,
  defaultRig,
  extractSectionActions,
  parseSectionAction,
  type StudioRig,
} from "../composer/actions";
import { exportSessionToStrudelFile } from "../export/dawExport";
import { HELIUM_PRODUCER_SYSTEM_PROMPT } from "../gemini/schema";
import { createBlankSessionState } from "./reducer";
import {
  buildRemoteSectionsPayload,
  captureSectionSnapshot,
  commitQueuedSection,
  computeNextBarDelayMs,
  createEmptySectionsState,
  createNewSection,
  deleteSection,
  findSection,
  getNextPlayAllSection,
  gotoSection,
  inferNextSectionName,
  loadSectionsState,
  parseSectionFastCommand,
  renameSection,
  resetSections,
  saveSection,
  saveSectionAndStartNext,
  saveSectionsState,
  SECTIONS_STORAGE_KEY,
  setQueuedSection,
  togglePlayAll,
  updateActiveSection,
  type SectionSnapshotData,
} from "./sections";

function makeSnapshot(overrides: Partial<SectionSnapshotData> = {}): SectionSnapshotData {
  const rig: StudioRig = {
    ...defaultRig(),
    bpm: overrides.bpm ?? 124,
    key: overrides.key ?? "D minor",
    tracks: {
      drums: 's("bd*4").gain(0.9)',
      bass: 'note("d2 f2 g2 a2").s("sawtooth")',
      ...(overrides.rig?.tracks ?? {}),
    },
    ...(overrides.rig ?? {}),
  };
  return {
    strudelCode: overrides.strudelCode ?? 'setcpm(124/4)\nstack(\n  s("bd*4"),\n  note("d2 f2")\n)',
    bpm: overrides.bpm ?? 124,
    key: overrides.key ?? "D minor",
    genre: overrides.genre ?? "nu-disco",
    songTitle: overrides.songTitle ?? "Neon Jam",
    visualCode: overrides.visualCode ?? "",
    visuals: overrides.visuals ?? {
      archetype: "disco_ball",
      palette: ["#ff1e56", "#00d4ff", "#7b2dff"],
      intensity: 0.9,
      bloom: 0.9,
      cameraSpeed: 0.5,
      fogDensity: 0.02,
    },
    sampleUrls: overrides.sampleUrls ?? ["/samples/vocals/strudel.json"],
    lyrics: overrides.lyrics,
    rig,
  };
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("sections store", () => {
  it("saves sections, creates new sections as deep copies, and isolates edits", () => {
    const snap1 = makeSnapshot({ strudelCode: 'setcpm(122/4)\ns("bd*4")', bpm: 122 });
    const saved = saveSection(createEmptySectionsState(), snap1, "intro");
    expect(saved.section.name).toBe("Intro");
    expect(saved.store.sections).toHaveLength(1);
    expect(saved.store.activeSectionId).toBe(saved.section.id);

    // Create new section copies current groove
    const next = createNewSection(saved.store, snap1, "verse");
    expect(next.section.name).toBe("Verse");
    expect(next.store.sections).toHaveLength(2);
    expect(next.store.activeSectionId).toBe(next.section.id);
    expect(next.section.snapshot.strudelCode).toBe(snap1.strudelCode);
    expect(next.section.snapshot.sampleUrls).toEqual(["/samples/vocals/strudel.json"]);

    // Auto-save edit only modifies active section ("Verse"), not "Intro"
    const editedSnap = makeSnapshot({ strudelCode: 'setcpm(128/4)\ns("bd*4, hh*8")', bpm: 128 });
    const updated = updateActiveSection(next.store, editedSnap);
    expect(updated.sections[0]!.snapshot.bpm).toBe(122);
    expect(updated.sections[1]!.snapshot.bpm).toBe(128);
    expect(updated.sections[1]!.snapshot.strudelCode).toContain("hh*8");
  });

  it("saveSectionAndStartNext snapshots named section and activates a fresh copy", () => {
    const snap = makeSnapshot({ strudelCode: 'setcpm(120/4)\ns("bd*4, cp*2")', bpm: 120 });
    const res = saveSectionAndStartNext(createEmptySectionsState(), snap, "chorus");
    expect(res.savedSection.name).toBe("Chorus");
    expect(res.nextSection.name).toBe("Intro");
    expect(res.store.sections).toHaveLength(2);
    expect(res.store.activeSectionId).toBe(res.nextSection.id);
    expect(res.nextSection.snapshot.strudelCode).toBe(snap.strudelCode);
  });

  it("auto-names sections sensibly and deduplicates names with number suffixes", () => {
    expect(inferNextSectionName([])).toBe("Intro");
    expect(inferNextSectionName(["Intro"])).toBe("Verse");
    expect(inferNextSectionName(["Intro", "Verse"])).toBe("Chorus");
    expect(inferNextSectionName(["Verse"], "verse")).toBe("Verse 2");
    expect(inferNextSectionName(["Verse", "Verse 2"], "verse")).toBe("Verse 3");
  });

  it("switches via gotoSection and queued/commit transitions by id, name, or index", () => {
    let store = createEmptySectionsState();
    const s1 = saveSection(store, makeSnapshot({ bpm: 118 }), "Intro");
    store = s1.store;
    const s2 = createNewSection(store, makeSnapshot({ bpm: 126 }), "Chorus");
    store = s2.store;

    expect(findSection(store, "section 1")?.id).toBe(s1.section.id);
    expect(findSection(store, "the chorus")?.id).toBe(s2.section.id);

    const jumped = gotoSection(store, "intro");
    expect(jumped.section?.id).toBe(s1.section.id);
    expect(jumped.store.activeSectionId).toBe(s1.section.id);

    const queued = setQueuedSection(jumped.store, s2.section.id);
    expect(queued.queuedSectionId).toBe(s2.section.id);
    const committed = commitQueuedSection(queued);
    expect(committed.section?.id).toBe(s2.section.id);
    expect(committed.store.activeSectionId).toBe(s2.section.id);
    expect(committed.store.queuedSectionId).toBeNull();
  });

  it("renames and deletes sections cleanly", () => {
    let store = createEmptySectionsState();
    const s1 = saveSection(store, makeSnapshot(), "Intro");
    const s2 = createNewSection(s1.store, makeSnapshot(), "Bridge");
    store = s2.store;

    const renamed = renameSection(store, s2.section.id, "chorus");
    expect(renamed.section?.name).toBe("Chorus");
    store = renamed.store;

    const deleted = deleteSection(store, "chorus");
    expect(deleted.deleted?.name).toBe("Chorus");
    expect(deleted.store.sections).toHaveLength(1);
    expect(deleted.store.activeSectionId).toBe(s1.section.id);
  });

  it("persists to and loads from localStorage under disco:sections:v1 and resets on Blank Canvas", () => {
    const storage = createMemoryStorage();
    const dropSnap = makeSnapshot({ bpm: 130 });
    const s1 = saveSection(createEmptySectionsState(), dropSnap, "Drop");
    const s2 = createNewSection(s1.store, dropSnap, "Outro");
    const edited = updateActiveSection(s2.store, makeSnapshot({ bpm: 110 }));
    saveSectionsState(edited, storage);

    expect(storage.getItem(SECTIONS_STORAGE_KEY)).toBeTruthy();

    const loaded = loadSectionsState(storage);
    expect(loaded.sections).toHaveLength(2);
    expect(loaded.sections[0]!.name).toBe("Drop");
    expect(loaded.sections[0]!.snapshot.bpm).toBe(130);
    expect(loaded.sections[1]!.name).toBe("Outro");
    expect(loaded.sections[1]!.snapshot.bpm).toBe(110);
    expect(loaded.activeSectionId).toBe(s2.section.id);

    const cleared = resetSections(storage);
    expect(cleared.sections).toHaveLength(0);
    expect(cleared.activeSectionId).toBeNull();
    expect(loadSectionsState(storage).sections).toHaveLength(0);
  });

  it("captures full SessionState + StudioRig snapshots and supports Play All cycling", () => {
    const session = createBlankSessionState();
    session.strudelCode = 'setcpm(122/4)\ns("bd*4")';
    session.sampleUrls = ["/samples/vocals/strudel.json"];
    const rig = defaultRig();
    rig.tracks.vocal = 's("vocal:0").loopAt(4)';

    const snap = captureSectionSnapshot(session, rig);
    expect(snap.rig.tracks.vocal).toBe('s("vocal:0").loopAt(4)');
    expect(snap.sampleUrls).toEqual(["/samples/vocals/strudel.json"]);

    let store = saveSection(createEmptySectionsState(), snap, "Intro").store;
    // Play All requires >= 2 sections
    expect(togglePlayAll(store).playAll).toBe(false);

    store = createNewSection(store, snap, "Verse").store;
    store = togglePlayAll(store);
    expect(store.playAll).toBe(true);
    expect(getNextPlayAllSection(store)?.name).toBe("Intro");
  });
});

describe("parseSectionFastCommand", () => {
  const saveCases: Array<[string, string | undefined]> = [
    ["done with this section, call it chorus", "chorus"],
    ["ok i'm done with this section", undefined],
    ["save this as the verse", "verse"],
    ["that's the chorus", "chorus"],
    ["call this section intro", "intro"],
    ["mark this as bridge", "bridge"],
  ];

  it.each(saveCases)("parses save phrase: %s", (phrase, expectedName) => {
    const parsed = parseSectionFastCommand(phrase);
    expect(parsed).toEqual(
      expectedName
        ? { action: "section", op: "save", name: expectedName }
        : { action: "section", op: "save" }
    );
  });

  const newCases: Array<[string, string | undefined]> = [
    ["next section", undefined],
    ["new section", undefined],
    ["new section called bridge", "bridge"],
    ["start a new section called outro", "outro"],
  ];

  it.each(newCases)("parses new section phrase: %s", (phrase, expectedName) => {
    const parsed = parseSectionFastCommand(phrase);
    expect(parsed).toEqual(
      expectedName
        ? { action: "section", op: "new", name: expectedName }
        : { action: "section", op: "new" }
    );
  });

  const gotoCases: Array<[string, string]> = [
    ["go to the chorus", "chorus"],
    ["play the verse", "verse"],
    ["switch to bridge", "bridge"],
    ["jump to section 1", "section 1"],
  ];

  it.each(gotoCases)("parses switch phrase: %s", (phrase, expectedName) => {
    const parsed = parseSectionFastCommand(phrase);
    expect(parsed).toEqual({ action: "section", op: "goto", name: expectedName });
  });

  it("parses rename and delete phrases", () => {
    expect(parseSectionFastCommand("rename this section to chorus")).toEqual({
      action: "section",
      op: "rename",
      name: "chorus",
    });
    expect(parseSectionFastCommand("delete section bridge")).toEqual({
      action: "section",
      op: "delete",
      name: "bridge",
    });
    expect(parseSectionFastCommand("delete this section")).toEqual({
      action: "section",
      op: "delete",
    });
  });

  it("matches custom saved section names for goto without hijacking normal music prompts", () => {
    expect(parseSectionFastCommand("go to sunset groove", ["Sunset Groove"])).toEqual({
      action: "section",
      op: "goto",
      name: "sunset groove",
    });
    expect(parseSectionFastCommand("switch to afrobeats")).toBeNull();
    expect(parseSectionFastCommand("play a funky disco beat")).toBeNull();
    expect(parseSectionFastCommand("add a bassline")).toBeNull();
  });
});

describe("computeNextBarDelayMs", () => {
  it("computes remaining ms to next 4/4 bar boundary", () => {
    // At 120 BPM, 1 beat = 500ms, 1 bar (4 beats) = 2000ms
    expect(computeNextBarDelayMs(1000, 1000, 120, 4)).toBe(0);
    expect(computeNextBarDelayMs(1500, 1000, 120, 4)).toBe(1500);
    expect(computeNextBarDelayMs(2900, 1000, 120, 4)).toBe(100);
    expect(computeNextBarDelayMs(5500, 1000, 120, 4)).toBe(1500);
  });

  it("handles future barStartMs and custom beatsPerBar", () => {
    expect(computeNextBarDelayMs(800, 1000, 120, 4)).toBe(200);
    // 120 BPM in 3/4 -> bar = 1500ms
    expect(computeNextBarDelayMs(1500, 1000, 120, 3)).toBe(1000);
  });
});

describe("structured section action parsing & prompts", () => {
  it("validates structured section actions in actions.ts", () => {
    expect(parseSectionAction({ action: "section", op: "save", name: "Chorus" })).toEqual({
      action: "section",
      op: "save",
      name: "Chorus",
    });
    expect(parseSectionAction({ action: "section", op: "new" })).toEqual({
      action: "section",
      op: "new",
    });
    expect(parseSectionAction({ action: "section", op: "goto", name: "Verse" })).toEqual({
      action: "section",
      op: "goto",
      name: "Verse",
    });
    // goto and rename require a name
    expect(parseSectionAction({ action: "section", op: "goto" })).toBeNull();
    expect(parseSectionAction({ action: "section", op: "rename" })).toBeNull();
    expect(parseSectionAction({ action: "section", op: "invalid" })).toBeNull();

    const extracted = extractSectionActions([
      { action: "set_tempo", bpm: 128 },
      { action: "section", op: "save", name: "Drop" },
      { action: "section", op: "delete", name: "Intro" },
    ]);
    expect(extracted).toHaveLength(2);
    expect(extracted[0]!.op).toBe("save");
    expect(extracted[1]!.op).toBe("delete");
  });

  it("documents section action in both compact and producer system prompts", () => {
    expect(COMPACT_ACTION_SYSTEM_PROMPT).toContain("section(op,name?)");
    expect(HELIUM_PRODUCER_SYSTEM_PROMPT).toContain('"action": "section"');
  });
});

describe("remote signaling & .strudel export integration", () => {
  it("builds remote sections signaling payload with active and queued IDs", () => {
    const s1 = saveSection(createEmptySectionsState(), makeSnapshot(), "Intro");
    const s2 = createNewSection(s1.store, makeSnapshot(), "Chorus");
    const queued = setQueuedSection(s2.store, s1.section.id);

    const payload = buildRemoteSectionsPayload(queued);
    expect(payload).toEqual({
      songSections: [
        { id: s1.section.id, name: "Intro" },
        { id: s2.section.id, name: "Chorus" },
      ],
      activeSectionId: s2.section.id,
      queuedSectionId: s1.section.id,
    });
  });

  it("includes saved sections in .strudel export file", () => {
    const state = createBlankSessionState();
    state.songTitle = "Midnight Disco";
    state.strudelCode = 'setcpm(122/4)\ns("bd*4")';
    const s1 = saveSection(createEmptySectionsState(), makeSnapshot({ bpm: 122 }), "Intro");
    const s2 = createNewSection(s1.store, makeSnapshot({ bpm: 126 }), "Chorus");

    const exported = exportSessionToStrudelFile(state, s2.store.sections);
    expect(exported).toContain("Arrangement: Intro -> Chorus");
    expect(exported).toContain("SAVED SONG SECTIONS (2)");
    expect(exported).toContain("[SECTION: Intro]");
    expect(exported).toContain("[SECTION: Chorus]");
  });
});
