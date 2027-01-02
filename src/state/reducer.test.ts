import { describe, expect, it } from "vitest";
import {
  DEFAULT_BPM,
  DEFAULT_KEY,
  applyLiveCodeResponse,
  compactSessionPayload,
  createBlankSessionState,
  queueScene,
  resetToNewSong,
  sanitizeStrudelCode,
  saveScene,
  travelHistory,
} from "./reducer";
import type { SavedSectionsFrameSnapshot } from "../types/session";
import { estimateUsageUsd, normalizeAudioMimeType } from "../gemini/schema";

describe("Infinite-genre SessionState reducer", () => {
  it("starts as a clean blank canvas in C major at 80 BPM with zero canned song or custom world", () => {
    const state = createBlankSessionState();
    expect(DEFAULT_BPM).toBe(80);
    expect(DEFAULT_KEY).toBe("C major");
    expect(state.bpm).toBe(80);
    expect(state.key).toBe("C major");
    expect(state.genre).toBe("blank canvas");
    expect(state.songTitle).toBe("Untitled Jam");
    expect(state.strudelCode).toBe("");
    expect(state.visualCode).toBe("");
    expect(state.sections).toEqual([]);
    expect(state.lyrics).toEqual([]);
    expect(state.sampleUrls).toEqual([]);
    expect(state.revision).toBe(0);
    expect(state.visualRevision).toBe(0);
  });

  it("applies live Strudel code, on-the-fly visualCode, and arbitrary genre cleanly", () => {
    const initial = createBlankSessionState();
    const next = applyLiveCodeResponse(initial, {
      transcript: "Give me a 172 BPM liquid dnb roller inside a floating neon cathedral",
      intent: {
        action: "compose.set_genre",
        genre: "liquid dnb",
        bpm: 172,
        detail: "Fast breakbeat + sub bass + live-generated neon cathedral",
      },
      strudelCode: '```js\nsetcpm(172/4)\nstack(s("bd ~ ~ ~ ~ ~ bd ~"))\n```',
      visualCode: "```js\nreturn (t, meter) => {};\n```",
      visuals: {
        palette: ["#0af", "#ff00aa", "#112233"],
        intensity: 1.2,
      },
    });

    expect(next.genre).toBe("liquid dnb");
    expect(next.bpm).toBe(172);
    expect(next.revision).toBe(1);
    expect(next.visualRevision).toBe(1);
    expect(next.strudelCode).toBe('setcpm(172/4)\nstack(s("bd ~ ~ ~ ~ ~ bd ~"))');
    expect(next.visualCode).toBe("return (t, meter) => {};");
    expect(next.visuals.archetype).toBe("custom_live");
    expect(next.visuals.palette).toEqual(["#00aaff", "#ff00aa", "#112233"]);
  });

  it("preserves existing custom visualCode on audio-only tweaks", () => {
    const withWorld = applyLiveCodeResponse(createBlankSessionState(), {
      transcript: "build a chrome lotus",
      intent: { action: "visuals.generate_world" },
      strudelCode: 's("bd*4")',
      visualCode: "return (t) => {};",
    });

    const audioOnly = applyLiveCodeResponse(withWorld, {
      transcript: "make it 130 bpm",
      intent: { action: "compose.set_tempo", bpm: 130 },
      strudelCode: 'setcpm(130/4)\ns("bd*4")',
    });

    expect(audioOnly.visualCode).toBe("return (t) => {};");
    expect(audioOnly.visualRevision).toBe(1);
    expect(audioOnly.revision).toBe(2);
  });

  it("ignores invalid visual archetypes, NaN tempos, and bad hex colors safely", () => {
    const initial = createBlankSessionState();
    const next = applyLiveCodeResponse(initial, {
      transcript: "weird response",
      intent: { action: "compose.update" },
      bpm: Number.NaN,
      strudelCode: 's("bd*4")',
      visuals: {
        archetype: "not_a_real_scene" as never,
        palette: ["bad", "nope", "zzz"] as never,
        bloom: 999,
      },
    });

    expect(next.bpm).toBe(DEFAULT_BPM);
    expect(next.visuals.archetype).toBe("disco_ball");
    expect(next.visuals.palette).toEqual(initial.visuals.palette);
    expect(next.visuals.bloom).toBe(1.5);
  });

  it("strips code fences, builds compact payload, normalizes MIME, and bills thoughts tokens", () => {
    expect(sanitizeStrudelCode("```javascript\nstack(s('bd'))\n```")).toBe("stack(s('bd'))");
    const payload = compactSessionPayload(createBlankSessionState());
    expect("sessionId" in payload).toBe(false);
    expect("visualCode" in payload).toBe(true);
    expect(normalizeAudioMimeType("audio/webm;codecs=opus")).toBe("audio/webm");
    expect(estimateUsageUsd(1_000_000, 500_000, 500_000)).toBeCloseTo(5.0, 5);
  });
});

describe("sanitizeLiveCode — sample alias rewriting", () => {
  it("rewrites oh to 808oh inside s() string args", () => {
    expect(sanitizeStrudelCode(`s("[~ oh]*4").gain(0.45)`)).toBe(`s("[~ 808oh]*4").gain(0.45)`);
  });

  it("rewrites rim to rs inside s() string args", () => {
    expect(sanitizeStrudelCode(`s("~ ~ rim ~ ~ rim ~ ~")`)).toBe(`s("~ ~ rs ~ ~ rs ~ ~")`);
  });

  it("does NOT rewrite oh or rim outside sound strings", () => {
    const code = `const oh = 1; const rim = 2;`;
    expect(sanitizeStrudelCode(code)).toBe(code);
  });

  it("does NOT rewrite 808oh (already correct)", () => {
    const code = `s("~ 808oh ~ 808oh").gain(0.45)`;
    expect(sanitizeStrudelCode(code)).toBe(code);
  });

  it("rewrites oh and rim in sound() calls too", () => {
    expect(sanitizeStrudelCode(`sound("oh rim bd")`)).toBe(`sound("808oh rs bd")`);
  });

  it("handles multiple s() calls in one code block", () => {
    const code = `stack(\n  s("bd*4"),\n  s("~ oh ~ oh"),\n  s("~ ~ rim ~")\n)`;
    const result = sanitizeStrudelCode(code);
    expect(result).toContain("808oh");
    expect(result).toContain("rs");
    expect(result).not.toMatch(/\boh\b/);
    expect(result).not.toMatch(/\brim\b/);
  });

  it("maps guitar to gtr and piano/rhodes/rhodey to triangle inside s()/sound()", () => {
    expect(sanitizeStrudelCode(`note("c3 e3").s("guitar")`)).toBe(`note("c3 e3").s("gtr")`);
    expect(sanitizeStrudelCode(`note("c3 e3").s("piano")`)).toBe(`note("c3 e3").s("triangle")`);
    expect(sanitizeStrudelCode(`note("c3 e3").sound("rhodes")`)).toBe(`note("c3 e3").sound("triangle")`);
    expect(sanitizeStrudelCode(`note("c3 e3").s("rhodey")`)).toBe(`note("c3 e3").s("triangle")`);
  });

  it("does NOT rewrite guitar/piano/rhodes/rhodey outside s()/sound() string args", () => {
    const code = `const guitar = "rhodes"; const piano = "rhodey";`;
    expect(sanitizeStrudelCode(code)).toBe(code);
  });
});

describe("compose.clear, resetToNewSong, and full-song undo/redo", () => {
  it("compose.clear resets bpm to 80, key to C major, and clears code, visuals, sections, lyrics, and sampleUrls", () => {
    const populated = applyLiveCodeResponse(createBlankSessionState(), {
      transcript: "make a 132 bpm F minor house track",
      intent: { action: "compose.set_genre", genre: "house", bpm: 132, key: "F minor" },
      songTitle: "Midnight Pulse",
      genre: "house",
      key: "F minor",
      bpm: 132,
      sections: [{ name: "INTRO", bars: 4 }, { name: "DROP", bars: 8 }],
      lyrics: ["dance into the night"],
      sampleUrls: ["/samples/vocals/strudel.json"],
      strudelCode: 'setcpm(132/4)\nstack(\n  // @layer drums\n  s("bd*4")\n)',
      visualCode: "return (t) => {};",
    });

    const cleared = applyLiveCodeResponse(populated, {
      transcript: "clear everything",
      intent: { action: "compose.clear", detail: "Cleared canvas" },
      strudelCode: "",
    });

    expect(cleared.bpm).toBe(DEFAULT_BPM);
    expect(cleared.key).toBe(DEFAULT_KEY);
    expect(cleared.genre).toBe("blank canvas");
    expect(cleared.songTitle).toBe("Untitled Jam");
    expect(cleared.sections).toEqual([]);
    expect(cleared.lyrics).toEqual([]);
    expect(cleared.sampleUrls).toEqual([]);
    expect(cleared.strudelCode).toBe("");
    expect(cleared.visualCode).toBe("");
    expect(cleared.revision).toBe(populated.revision + 1);
    expect(cleared.visualRevision).toBe(populated.visualRevision + 1);
  });

  it("compose.clear bumps revision even when only key changed from a non-default key", () => {
    const withKeyOnly = applyLiveCodeResponse(createBlankSessionState(), {
      transcript: "switch to D minor",
      intent: { action: "compose.set_key", key: "D minor" },
      key: "D minor",
      strudelCode: "",
    });
    expect(withKeyOnly.key).toBe("D minor");
    expect(withKeyOnly.revision).toBe(1);

    const cleared = applyLiveCodeResponse(withKeyOnly, {
      transcript: "clear",
      intent: { action: "compose.clear" },
      strudelCode: "",
    });
    expect(cleared.key).toBe(DEFAULT_KEY);
    expect(cleared.bpm).toBe(DEFAULT_BPM);
    expect(cleared.revision).toBe(withKeyOnly.revision + 1);
  });

  it("resetToNewSong resets everything and checkpoints full previous state + sectionsStore onto undoStack", () => {
    let song = applyLiveCodeResponse(createBlankSessionState(), {
      transcript: "funky groove",
      intent: { action: "compose.set_genre", genre: "funk", bpm: 116, key: "E minor" },
      songTitle: "Chrome Funk",
      genre: "funk",
      key: "E minor",
      bpm: 116,
      sections: [{ name: "VERSE", bars: 8 }],
      lyrics: ["keep on moving"],
      sampleUrls: ["/samples/vocals/strudel.json"],
      strudelCode: 'setcpm(116/4)\nstack(\n  // @layer drums\n  s("bd*4"),\n  // @layer bass\n  note("e2 ~ g2 a2").s("sawtooth")\n)',
      visualCode: "return (t) => {};",
    });
    song = saveScene(song, "verse");
    song = queueScene(song, "verse");

    const savedSections: SavedSectionsFrameSnapshot = {
      sections: [
        { id: "sec_1", name: "Verse", updatedAt: 1000, snapshot: { strudelCode: song.strudelCode, bpm: 116 } },
        { id: "sec_2", name: "Chorus", updatedAt: 2000, snapshot: { strudelCode: 's("bd*4")', bpm: 116 } },
      ],
      activeSectionId: "sec_1",
      queuedSectionId: null,
      playAll: true,
      playAllBars: 8,
    };

    const fresh = resetToNewSong(song, savedSections);

    expect(fresh.bpm).toBe(80);
    expect(fresh.key).toBe("C major");
    expect(fresh.genre).toBe("blank canvas");
    expect(fresh.songTitle).toBe("Untitled Jam");
    expect(fresh.strudelCode).toBe("");
    expect(fresh.visualCode).toBe("");
    expect(fresh.sections).toEqual([]);
    expect(fresh.lyrics).toEqual([]);
    expect(fresh.sampleUrls).toEqual([]);
    expect(fresh.queuedScene).toBeNull();
    expect(fresh.scenes.every((slot) => slot.snapshot === undefined)).toBe(true);
    expect(fresh.redoStack).toEqual([]);
    expect(fresh.revision).toBe(song.revision + 1);
    expect(fresh.visualRevision).toBe(song.visualRevision + 1);
    expect(fresh.lastSummary).toBe("Started a new song (C major · 80 BPM)");
    expect(fresh.restoredSectionsStore).toBeNull();

    const topFrame = fresh.undoStack.at(-1);
    expect(topFrame).toBeDefined();
    expect(topFrame?.live.strudelCode).toBe(song.strudelCode);
    expect(topFrame?.live.bpm).toBe(116);
    expect(topFrame?.live.key).toBe("E minor");
    expect(topFrame?.scenes).toEqual(song.scenes);
    expect(topFrame?.sectionsStore).toEqual(savedSections);
  });

  it("travelHistory undo restores full previous song + sectionsStore in one step, and redo returns to fresh song", () => {
    const layeredCode =
      'setcpm(126/4)\nstack(\n  // @layer drums\n  s("bd*4"),\n  // @layer bass [vol:0.80]\n  note("a1 c2 e2 g2").s("sawtooth")\n)';
    let song = applyLiveCodeResponse(createBlankSessionState(), {
      transcript: "disco banger",
      intent: { action: "compose.set_genre", genre: "nu-disco", bpm: 126, key: "A minor" },
      songTitle: "Starlight Boogie",
      genre: "nu-disco",
      key: "A minor",
      bpm: 126,
      sections: [{ name: "INTRO", bars: 4 }, { name: "CHORUS", bars: 8 }],
      lyrics: ["under the mirrorball"],
      sampleUrls: ["/samples/vocals/strudel.json"],
      strudelCode: layeredCode,
      visualCode: "return (t) => {};",
    });
    song = saveScene(song, "intro");

    const populatedSections: SavedSectionsFrameSnapshot = {
      sections: [{ id: "sec_intro", name: "Intro", updatedAt: 100, snapshot: { strudelCode: layeredCode, bpm: 126 } }],
      activeSectionId: "sec_intro",
      queuedSectionId: null,
      playAll: false,
      playAllBars: 8,
    };
    const emptySections: SavedSectionsFrameSnapshot = {
      sections: [],
      activeSectionId: null,
      queuedSectionId: null,
      playAll: false,
      playAllBars: 8,
    };

    const fresh = resetToNewSong(song, populatedSections);

    // Undo restores the entire previous song + saved sections in one step
    const undone = travelHistory(fresh, "undo", emptySections);
    expect(undone.strudelCode).toBe(layeredCode);
    expect(undone.bpm).toBe(126);
    expect(undone.key).toBe("A minor");
    expect(undone.genre).toBe("nu-disco");
    expect(undone.songTitle).toBe("Starlight Boogie");
    expect(undone.sections).toEqual(song.sections);
    expect(undone.lyrics).toEqual(["under the mirrorball"]);
    expect(undone.sampleUrls).toEqual(["/samples/vocals/strudel.json"]);
    expect(undone.visualCode).toBe("return (t) => {};");
    expect(undone.scenes.find((s) => s.name === "intro")?.snapshot?.strudelCode).toBe(layeredCode);
    expect(undone.restoredSectionsStore).toEqual(populatedSections);
    expect(undone.redoStack.at(-1)?.sectionsStore).toEqual(emptySections);

    // Redo returns to the fresh C major / 80 BPM song and its empty sections store
    const redone = travelHistory(undone, "redo", populatedSections);
    expect(redone.strudelCode).toBe("");
    expect(redone.bpm).toBe(80);
    expect(redone.key).toBe("C major");
    expect(redone.genre).toBe("blank canvas");
    expect(redone.songTitle).toBe("Untitled Jam");
    expect(redone.sections).toEqual([]);
    expect(redone.scenes.every((s) => s.snapshot === undefined)).toBe(true);
    expect(redone.restoredSectionsStore).toEqual(emptySections);
    expect(redone.undoStack.at(-1)?.sectionsStore).toEqual(populatedSections);
  });

  it("travelHistory remains backward compatible when called without currentSectionsStore", () => {
    const first = applyLiveCodeResponse(createBlankSessionState(), {
      transcript: "kick",
      intent: { action: "compose.update", bpm: 110 },
      bpm: 110,
      strudelCode: 's("bd*4")',
    });
    const undone = travelHistory(first, "undo");
    expect(undone.strudelCode).toBe("");
    expect(undone.bpm).toBe(DEFAULT_BPM);
    expect(undone.key).toBe(DEFAULT_KEY);
    expect(undone.restoredSectionsStore).toBeNull();
  });
});
