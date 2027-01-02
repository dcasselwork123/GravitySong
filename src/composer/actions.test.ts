import { describe, expect, it } from "vitest";
import {
  COMPACT_ACTION_SYSTEM_PROMPT,
  applyComposerActions,
  compileRigToStrudel,
  defaultRig,
  extractSingActions,
  parseSingAction,
  tryLocalFastCommand,
  type ComposerAction,
  type StudioRig,
} from "./actions";
import { createBlankSessionState } from "../state/reducer";
import { parseLayers } from "./layers";

const state = createBlankSessionState();

describe("compileRigToStrudel", () => {
  it("produces setcpm + stack from track map", () => {
    const rig: StudioRig = {
      style: "test", key: "C major", bpm: 128, chords: ["C", "Am"],
      archetype: "disco_ball",
      tracks: { drums: `s("bd*4").gain(0.9)`, bass: `note("c2").s("sawtooth")` },
    };
    const code = compileRigToStrudel(rig);
    expect(code).toContain("setcpm(128/4)");
    expect(code).toContain("stack(");
    expect(code).toContain(`s("bd*4").gain(0.9)`);
    expect(code).toContain(`note("c2").s("sawtooth")`);
  });

  it("returns empty string when no tracks", () => {
    const rig = defaultRig();
    rig.tracks = {};
    expect(compileRigToStrudel(rig)).toBe("");
  });

  it("returns customCode verbatim when set, preserving existing @layer labels", () => {
    const rig = defaultRig();
    rig.customCode = "setcpm(130/4)\ns('bd*4')";
    expect(compileRigToStrudel(rig)).toBe("setcpm(130/4)\ns('bd*4')");

    const labeled = `setcpm(110/4)\nstack(\n  // @layer drums [vol:0.75]\n  s("bd*4"),\n  // @layer bass [muted]\n  note("c2").s("sawtooth")\n)`;
    rig.customCode = labeled;
    expect(compileRigToStrudel(rig)).toBe(labeled);
  });

  it("defaults to blank canvas in C major at 80 BPM", () => {
    expect(defaultRig()).toEqual({
      style: "blank canvas",
      key: "C major",
      bpm: 80,
      chords: ["C", "Am", "F", "G"],
      archetype: "disco_ball",
      tracks: {},
    });
  });

  it("emits // @layer labels that round-trip cleanly with parseLayers", () => {
    const rig: StudioRig = {
      ...defaultRig(),
      bpm: 112,
      tracks: {
        drums: `s("bd*4").gain(0.9)`,
        bass: `note("c2 g1").s("electric_bass")`,
        chords: `note("<[c3,e3,g3]>").s("rhodes")`,
        vocal: `s("vocal:0").loopAt(2).hpf(180).room(0.35).gain(0.85)`,
        melody: `note("c4 e4 g4").s("tenor_sax")`,
        beatbox: `stack(s("bd*4"), s("~ sd ~ sd"))`,
        "sung-1": `s("sung:0").loopAt(2).gain(0.95).room(0.2)`,
      },
    };
    const code = compileRigToStrudel(rig);
    expect(code).toContain("// @layer drums");
    expect(code).toContain("// @layer bass");
    expect(code).toContain("// @layer chords");
    expect(code).toContain("// @layer vocal take 1\n  // disco-rec:vocal begin");
    expect(code).toContain("// @layer instrument take 1\n  // disco-rec:melody begin");
    expect(code).toContain("// @layer drum take 1\n  // disco-rec:beatbox begin");
    expect(code).toContain("// @layer vocals\n  // disco-rec:sung-1 begin");

    const parsed = parseLayers(code);
    expect(parsed.map((l) => l.name)).toEqual([
      "drums",
      "bass",
      "chords",
      "vocal take 1",
      "instrument take 1",
      "drum take 1",
      "vocals",
    ]);
    expect(parsed[3]).toMatchObject({ isRecorded: true, recordedKind: "vocal" });
    expect(parsed[4]).toMatchObject({ isRecorded: true, recordedKind: "melody" });
    expect(parsed[5]).toMatchObject({ isRecorded: true, recordedKind: "beatbox" });
    expect(parsed[6]).toMatchObject({ isRecorded: true, recordedKind: "vocal" });
  });
});

describe("tryLocalFastCommand — genre switches", () => {
  it("returns disco preset on 'disco'", () => {
    const rig = defaultRig();
    const result = tryLocalFastCommand("disco", state, rig);
    expect(result).not.toBeNull();
    expect(result!.response.strudelCode).toContain("setcpm(122/4)");
    expect(result!.response.strudelCode).toContain("bd*4");
    expect(result!.newRig.style).toBe("nu-disco");
    expect(result!.newRig.bpm).toBe(122);
  });

  it("returns dnb preset on 'liquid dnb'", () => {
    const rig = defaultRig();
    const result = tryLocalFastCommand("liquid dnb", state, rig);
    expect(result).not.toBeNull();
    expect(result!.response.strudelCode).toContain("setcpm(172/4)");
    expect(result!.newRig.bpm).toBe(172);
  });

  it("returns house preset on 'house'", () => {
    const result = tryLocalFastCommand("house", state, defaultRig());
    expect(result).not.toBeNull();
    expect(result!.newRig.style).toBe("deep house");
    expect(result!.newRig.bpm).toBe(124);
  });

  it("returns afrobeats preset on 'amapiano'", () => {
    const result = tryLocalFastCommand("amapiano", state, defaultRig());
    expect(result).not.toBeNull();
    expect(result!.newRig.style).toBe("afrobeats");
  });

  it("returns null for unrecognized commands", () => {
    const result = tryLocalFastCommand("make something complex with custom three.js", state, defaultRig());
    expect(result).toBeNull();
  });
});

describe("tryLocalFastCommand — layer commands", () => {
  it("adds tambourine track on 'tambourine'", () => {
    const rig = defaultRig();
    rig.tracks.drums = `s("bd*4").gain(0.9)`;
    const result = tryLocalFastCommand("tambourine", state, rig);
    expect(result).not.toBeNull();
    expect("tambourine" in result!.newRig.tracks).toBe(true);
    expect(result!.response.strudelCode).toContain("perc");
  });

  it("adds tambourine on 'add tambourine'", () => {
    const result = tryLocalFastCommand("add tambourine", state, defaultRig());
    expect(result).not.toBeNull();
    expect("tambourine" in result!.newRig.tracks).toBe(true);
  });

  it("switches chords to organ on 'organ sound'", () => {
    const rig = defaultRig();
    rig.tracks.chords = `note("<[d3,f3,a3]>").s("triangle")`;
    const result = tryLocalFastCommand("organ sound", state, rig);
    expect(result).not.toBeNull();
    expect("organ" in result!.newRig.tracks).toBe(true);
    expect("chords" in result!.newRig.tracks).toBe(false);
  });

  it("adds arp on 'more sparkle'", () => {
    const result = tryLocalFastCommand("more sparkle", state, defaultRig());
    expect(result).not.toBeNull();
    expect("arp" in result!.newRig.tracks).toBe(true);
  });

  it("adds drums on 'four on the floor'", () => {
    const rig = defaultRig();
    const result = tryLocalFastCommand("four on the floor", state, rig);
    expect(result).not.toBeNull();
    expect("drums" in result!.newRig.tracks).toBe(true);
  });

  it("adds hats on 'open hats'", () => {
    const result = tryLocalFastCommand("open hats", state, defaultRig());
    expect(result).not.toBeNull();
    expect("hats" in result!.newRig.tracks).toBe(true);
  });

  it("removes tambourine on 'remove tambourine'", () => {
    const rig = defaultRig();
    rig.tracks.tambourine = tambourinePatternForTest();
    const result = tryLocalFastCommand("remove tambourine", state, rig);
    expect(result).not.toBeNull();
    expect("tambourine" in result!.newRig.tracks).toBe(false);
  });

  it("removes arp on 'drop arp'", () => {
    const rig = defaultRig();
    rig.tracks.arp = `note("c4 e4").s("square")`;
    const result = tryLocalFastCommand("drop arp", state, rig);
    expect(result).not.toBeNull();
    expect("arp" in result!.newRig.tracks).toBe(false);
  });
});

describe("tryLocalFastCommand — visual switches", () => {
  it("switches to neon tunnel on 'neon tunnel'", () => {
    const result = tryLocalFastCommand("neon tunnel", state, defaultRig());
    expect(result).not.toBeNull();
    expect(result!.newRig.archetype).toBe("neon_tunnel");
    expect(result!.response.visuals?.archetype).toBe("neon_tunnel");
  });

  it("switches to cosmic nebula on 'cosmic nebula'", () => {
    const result = tryLocalFastCommand("cosmic nebula", state, defaultRig());
    expect(result).not.toBeNull();
    expect(result!.newRig.archetype).toBe("cosmic_nebula");
  });
});

describe("applyComposerActions", () => {
  it("applies set_style action to change genre", () => {
    const actions: ComposerAction[] = [{ action: "set_style", style: "liquid dnb", bpm: 174 }];
    const { response, newRig, needsFullCode } = applyComposerActions(actions, state, defaultRig());
    expect(needsFullCode).toBe(false);
    expect(newRig.bpm).toBe(174);
    expect(response.bpm).toBe(174);
  });

  it("applies add_track action", () => {
    const actions: ComposerAction[] = [{ action: "add_track", track: "tambourine", patch: "tambourine", effects: ["swing"] }];
    const { newRig, needsFullCode } = applyComposerActions(actions, state, defaultRig());
    expect(needsFullCode).toBe(false);
    expect("tambourine" in newRig.tracks).toBe(true);
  });

  it("applies remove_track action", () => {
    const rig = defaultRig();
    rig.tracks.arp = `note("c4 e4").s("square")`;
    const actions: ComposerAction[] = [{ action: "remove_track", track: "arp" }];
    const { newRig } = applyComposerActions(actions, state, rig);
    expect("arp" in newRig.tracks).toBe(false);
  });

  it("applies set_tempo action with absolute bpm", () => {
    const actions: ComposerAction[] = [{ action: "set_tempo", bpm: 150 }];
    const { newRig, response } = applyComposerActions(actions, state, defaultRig());
    expect(newRig.bpm).toBe(150);
    expect(response.bpm).toBe(150);
    expect(response.strudelCode).toContain("setcpm(150/4)");
  });

  it("applies set_tempo action with delta", () => {
    const rig = defaultRig(); // bpm = 80
    const actions: ComposerAction[] = [{ action: "set_tempo", delta: 10 }];
    const { newRig } = applyComposerActions(actions, state, rig);
    expect(newRig.bpm).toBe(90);
  });

  it("applies set_visuals action", () => {
    const actions: ComposerAction[] = [{ action: "set_visuals", archetype: "neon_tunnel" }];
    const { newRig, response } = applyComposerActions(actions, state, defaultRig());
    expect(newRig.archetype).toBe("neon_tunnel");
    expect(response.visuals?.archetype).toBe("neon_tunnel");
  });

  it("flags needsFullCode when fallback_full_code action present", () => {
    const actions: ComposerAction[] = [{ action: "fallback_full_code", reason: "needs custom Three.js" }];
    const { needsFullCode } = applyComposerActions(actions, state, defaultRig());
    expect(needsFullCode).toBe(true);
  });

  it("compiles valid Strudel code after multiple actions", () => {
    const actions: ComposerAction[] = [
      { action: "set_tempo", bpm: 130 },
      { action: "add_track", track: "drums", patch: "sawtooth" },
      { action: "set_key", key: "F minor" },
    ];
    const { response, newRig } = applyComposerActions(actions, state, defaultRig());
    expect(newRig.bpm).toBe(130);
    expect(newRig.key).toBe("F minor");
    expect(response.strudelCode).toContain("setcpm(130/4)");
  });
});

describe("applyComposerActions — bare mini-notation wrapping", () => {
  it("wraps a bare mini-notation pattern in s()", () => {
    const actions: ComposerAction[] = [
      { action: "add_track", track: "drums", pattern: "bd*4, ~ sd ~ sd, [~ hh]*4" },
    ];
    const { newRig } = applyComposerActions(actions, state, defaultRig());
    const pat = newRig.tracks["drums"] ?? "";
    expect(pat).toMatch(/^s\("/);
    expect(pat).toContain("bd*4, ~ sd ~ sd, [~ hh]*4");
  });

  it("leaves an already-valid Strudel expression untouched", () => {
    const expr = `s("bd*4").gain(0.9)`;
    const actions: ComposerAction[] = [
      { action: "add_track", track: "drums", pattern: expr },
    ];
    const { newRig } = applyComposerActions(actions, state, defaultRig());
    expect(newRig.tracks["drums"]).toBe(expr);
  });

  it("compiles wrapped pattern into valid-looking Strudel stack code", () => {
    const actions: ComposerAction[] = [
      { action: "add_track", track: "drums", pattern: "bd*4" },
      { action: "set_tempo", bpm: 120 },
    ];
    const { response } = applyComposerActions(actions, state, defaultRig());
    expect(response.strudelCode).toContain(`s("bd*4")`);
    expect(response.strudelCode).toContain("stack(");
  });
});

describe("applyComposerActions — drum track detection", () => {
  it("produces a bd pattern for track 'kick' with patch 'sine' (not a chord stab)", () => {
    const actions: ComposerAction[] = [
      { action: "add_track", track: "kick", patch: "sine" },
    ];
    const { newRig } = applyComposerActions(actions, state, defaultRig());
    const pat = newRig.tracks["kick"] ?? "";
    expect(pat).toMatch(/s\("bd\*4"\)/);
    expect(pat).not.toContain("note(");
  });

  it("produces a snare pattern for track 'snare' with patch 'tambourine'", () => {
    const actions: ComposerAction[] = [
      { action: "add_track", track: "snare", patch: "tambourine" },
    ];
    const { newRig } = applyComposerActions(actions, state, defaultRig());
    const pat = newRig.tracks["snare"] ?? "";
    expect(pat).toContain("sd");
  });

  it("produces a hats pattern for track 'hats' with patch 'shaker'", () => {
    const actions: ComposerAction[] = [
      { action: "add_track", track: "hats", patch: "shaker" },
    ];
    const { newRig } = applyComposerActions(actions, state, defaultRig());
    const pat = newRig.tracks["hats"] ?? "";
    expect(pat).toMatch(/s\("hh\*8"\)/);
  });

  it("produces a drum pattern when patch itself is a drum sound (bd)", () => {
    const actions: ComposerAction[] = [
      { action: "add_track", track: "beat", patch: "bd" },
    ];
    const { newRig } = applyComposerActions(actions, state, defaultRig());
    const pat = newRig.tracks["beat"] ?? "";
    expect(pat).toMatch(/s\("bd/);
  });

  it("applies swing effect to drum pattern when requested", () => {
    const actions: ComposerAction[] = [
      { action: "add_track", track: "drums", patch: "bd", effects: ["swing"] },
    ];
    const { newRig } = applyComposerActions(actions, state, defaultRig());
    expect(newRig.tracks["drums"]).toContain(".swing(4)");
  });
});

describe("COMPACT_ACTION_SYSTEM_PROMPT", () => {
  it("stays compact while including real sampled instrument banks", () => {
    expect(COMPACT_ACTION_SYSTEM_PROMPT.length).toBeLessThan(3500);
    expect(COMPACT_ACTION_SYSTEM_PROMPT).toContain("USE REAL SAMPLED INSTRUMENTS BY DEFAULT");
    expect(COMPACT_ACTION_SYSTEM_PROMPT).toContain("grand_piano");
    expect(COMPACT_ACTION_SYSTEM_PROMPT).toContain("tenor_sax");
    expect(COMPACT_ACTION_SYSTEM_PROMPT).toContain("slap_bass");
    expect(COMPACT_ACTION_SYSTEM_PROMPT).toContain("strings_ensemble");
    expect(COMPACT_ACTION_SYSTEM_PROMPT).toContain("acoustic=");
  });

  it("lists all required action names", () => {
    const required = ["set_style", "set_progression", "set_instrument", "add_track", "remove_track", "set_tempo", "set_key", "set_visuals", "transcribe_hum", "sing", "fallback_full_code"];
    for (const name of required) {
      expect(COMPACT_ACTION_SYSTEM_PROMPT).toContain(name);
    }
  });
});

describe("sing action parsing and validation", () => {
  it("defaults voice to female and trims lyrics", () => {
    expect(parseSingAction({ action: "sing", lyrics: "  make it happen  " })).toEqual({
      action: "sing",
      lyrics: "make it happen",
      voice: "female",
    });
  });

  it("supports explicit male voice and clamps bars to 1..8", () => {
    expect(parseSingAction({ action: "sing", lyrics: "feel the bass", voice: "male", bars: 2 })).toEqual({
      action: "sing",
      lyrics: "feel the bass",
      voice: "male",
      bars: 2,
    });
    expect(parseSingAction({ action: "sing", lyrics: "hold on", bars: 20 })?.bars).toBe(8);
    expect(parseSingAction({ action: "sing", lyrics: "hold on", bars: 0 })?.bars).toBe(1);
  });

  it("rejects empty or invalid lyrics and non-sing actions", () => {
    expect(parseSingAction({ action: "sing", lyrics: "   " })).toBeNull();
    expect(parseSingAction({ action: "sing" })).toBeNull();
    expect(parseSingAction({ action: "add_track", track: "drums" })).toBeNull();
    expect(extractSingActions([
      { action: "sing", lyrics: "" },
      { action: "sing", lyrics: "shine on", voice: "male" },
      { action: "set_tempo", bpm: 128 },
    ])).toEqual([{ action: "sing", lyrics: "shine on", voice: "male" }]);
  });
});

describe("normalizeTrackPattern, aliases, and set_progression preservation", () => {
  it("appends patch sound and effects when add_track provides a note() pattern", () => {
    const actions: ComposerAction[] = [
      {
        action: "add_track",
        track: "melody",
        patch: "supersaw",
        pattern: `note("b4 d5 f#5")`,
        effects: ["reverb", "delay"],
      },
    ];
    const { newRig } = applyComposerActions(actions, state, defaultRig());
    expect(newRig.tracks.melody).toBe(`note("b4 d5 f#5").s("supersaw").room(0.45).delay(0.25)`);
  });

  it("wraps bare pitch tokens in note() and maps rhodes/guitar/pad to real sampled instruments", () => {
    const { newRig } = applyComposerActions(
      [
        { action: "add_track", track: "chords", patch: "rhodes", pattern: "b3 d4 f#4", effects: ["reverb"] },
        { action: "add_track", track: "lead", patch: "guitar", pattern: "b4 d5", effects: ["leslie"] },
        { action: "add_track", track: "pad", patch: "pad", pattern: "b2 f#3", effects: ["lpf", "delay"] },
      ],
      state,
      defaultRig()
    );
    expect(newRig.tracks.chords).toBe(`note("b3 d4 f#4").s("rhodes").room(0.45)`);
    expect(newRig.tracks.lead).toBe(`note("b4 d5").s("clean_guitar").lpq(3).delay(0.12)`);
    expect(newRig.tracks.pad).toBe(`note("b2 f#3").s("synth_pad_warm").lpf(1200).delay(0.25)`);
  });

  it("appends effects to drum patterns without duplicating existing fx", () => {
    const { newRig } = applyComposerActions(
      [
        {
          action: "add_track",
          track: "drums",
          patch: "bd",
          pattern: `s("bd*4").room(0.2)`,
          effects: ["reverb", "swing", "distortion"],
        },
      ],
      state,
      defaultRig()
    );
    expect(newRig.tracks.drums).toBe(`s("bd*4").room(0.2).swing(4).distort(0.4)`);
  });

  it("canonicalizes hi-hat and bass aliases and removes alias groups", () => {
    const step1 = applyComposerActions(
      [
        { action: "add_track", track: "hihats", patch: "hh" },
        { action: "add_track", track: "deep_bass", patch: "bass" },
      ],
      state,
      defaultRig()
    );
    expect(step1.newRig.tracks.hats).toBeDefined();
    expect(step1.newRig.tracks.bass).toBeDefined();
    expect(step1.newRig.tracks.hihats).toBeUndefined();
    expect(step1.newRig.tracks.deep_bass).toBeUndefined();

    const step2 = applyComposerActions(
      [{ action: "remove_track", track: "bassline" }],
      state,
      step1.newRig
    );
    expect(step2.newRig.tracks.bass).toBeUndefined();
    expect(step2.newRig.tracks.hats).toBeDefined();
  });

  it("preserves existing chord .s() sound on set_progression", () => {
    const rig = defaultRig();
    rig.tracks.chords = `note("<[d3,f3,a3]>").s("supersaw").lpf(1800)`;
    const { newRig } = applyComposerActions(
      [{ action: "set_progression", chords: ["Bm7", "Gmaj7", "Dmaj7", "A7"] }],
      state,
      rig
    );
    expect(newRig.tracks.chords).toContain(`.s("supersaw")`);
    expect(newRig.tracks.chords).not.toContain(`.s("triangle")`);
  });

  it("buildInstrumentPattern uses real sampled banks for guitar, rhodes, and piano", () => {
    const { newRig } = applyComposerActions(
      [
        { action: "add_track", track: "gtr_track", patch: "guitar" },
        { action: "add_track", track: "rhodes_track", patch: "rhodes" },
        { action: "add_track", track: "piano_track", patch: "piano" },
      ],
      state,
      defaultRig()
    );
    expect(newRig.tracks.gtr_track).toContain(`.s("clean_guitar")`);
    expect(newRig.tracks.rhodes_track).toContain(`.s("rhodes")`);
    expect(newRig.tracks.piano_track).toContain(`.s("grand_piano")`);
  });

  it("rewrites melodic s() pitch patterns to note().s(<patch>) and preserves trailing chain + effects", () => {
    const { newRig } = applyComposerActions(
      [
        { action: "add_track", track: "bass", patch: "bass", pattern: "s('b1 e1 a0 d1')" },
        {
          action: "add_track",
          track: "melody",
          patch: "sax",
          pattern: "s('b4 d5 e5 a4')",
          effects: ["reverb"],
        },
        { action: "add_track", track: "drums", patch: "bd", pattern: "s('bd*4')" },
      ],
      state,
      defaultRig()
    );
    expect(newRig.tracks.bass).toBe(`note('b1 e1 a0 d1').s("electric_bass")`);
    expect(newRig.tracks.melody).toBe(`note('b4 d5 e5 a4').s("tenor_sax").room(0.45)`);
    expect(newRig.tracks.drums).toBe(`s('bd*4')`);
  });
});

describe("tryLocalFastCommand — tightened guards & customCode", () => {
  it("returns null for compound prompts containing 'and'", () => {
    const rig = defaultRig();
    rig.tracks.bass = `note("d2").s("sawtooth")`;
    expect(tryLocalFastCommand("drop the bass and add a synth lead", state, rig)).toBeNull();
    expect(tryLocalFastCommand("drop the bass and bring in rhodes chords", state, rig)).toBeNull();
  });

  it("does not wipe the song when genre appears inside a layer-edit prompt", () => {
    const rig = defaultRig();
    rig.tracks.bass = `note("b1").s("sawtooth")`;
    expect(tryLocalFastCommand("add a funky drum beat", state, rig)).toBeNull();
    expect(tryLocalFastCommand("make the bass more disco", state, rig)).toBeNull();
    expect(tryLocalFastCommand("add a house hi-hat", state, rig)).toBeNull();
  });

  it("respects explicit BPM on genre switches", () => {
    const res1 = tryLocalFastCommand("change it to house at 124 bpm", state, defaultRig());
    expect(res1).not.toBeNull();
    expect(res1!.newRig.style).toBe("deep house");
    expect(res1!.newRig.bpm).toBe(124);
    expect(res1!.response.strudelCode).toContain("setcpm(124/4)");

    const res2 = tryLocalFastCommand("switch to disco 118 bpm", state, defaultRig());
    expect(res2).not.toBeNull();
    expect(res2!.newRig.style).toBe("nu-disco");
    expect(res2!.newRig.bpm).toBe(118);
  });

  it("does not fire matchAddLayer on organ/tambourine when removing/muting/replacing/quieting", () => {
    const rig = defaultRig();
    rig.tracks.organ = `note("c3").s("triangle")`;
    rig.tracks.tambourine = `s("perc*8")`;
    expect(tryLocalFastCommand("make the organ quieter", state, rig)).toBeNull();
    expect(tryLocalFastCommand("replace the organ", state, rig)).toBeNull();
    expect(tryLocalFastCommand("mute tambourine", state, rig)).toBeNull();
    expect(tryLocalFastCommand("make tambourine softer", state, rig)).toBeNull();
  });

  it("protects customCode from rig-only layer/FX edits while allowing genre switch to clear it", () => {
    const custom = `setcpm(126/4)\nnote("b1 d2 f#2").s("sawtooth")`;
    const rig: StudioRig = { ...defaultRig(), key: "B minor", bpm: 126, tracks: {}, customCode: custom };

    expect(tryLocalFastCommand("add tambourine", state, rig)).toBeNull();
    expect(tryLocalFastCommand("remove bass", state, rig)).toBeNull();
    expect(tryLocalFastCommand("more reverb", state, rig)).toBeNull();
    expect(tryLocalFastCommand("darker", state, rig)).toBeNull();

    const vis = tryLocalFastCommand("neon tunnel", state, rig);
    expect(vis).not.toBeNull();
    expect(vis!.newRig.customCode).toBe(custom);
    expect(vis!.newRig.archetype).toBe("neon_tunnel");

    const genre = tryLocalFastCommand("change to house at 128 bpm", state, rig);
    expect(genre).not.toBeNull();
    expect(genre!.newRig.customCode).toBeUndefined();
    expect(genre!.newRig.bpm).toBe(128);
  });

  it("clears customCode on applyComposerActions set_style", () => {
    const rig: StudioRig = { ...defaultRig(), customCode: `setcpm(120/4)\ns("bd*4")` };
    const { newRig } = applyComposerActions([{ action: "set_style", style: "house", bpm: 126 }], state, rig);
    expect(newRig.customCode).toBeUndefined();
    expect(newRig.bpm).toBe(126);
  });
});

describe("multi-step session replay", () => {
  it("preserves tracks, patch/effects, aliases, explicit BPM, and valid Strudel across 8 steps", () => {
    let rig = defaultRig();

    // 1. make beat
    const s1 = applyComposerActions([{ action: "add_track", track: "drums", patch: "bd", pattern: "bd*4" }], state, rig);
    rig = s1.newRig;
    expect(rig.tracks.drums).toBe(`s("bd*4")`);

    // 2. add bassline in B minor
    const s2 = applyComposerActions(
      [
        { action: "set_key", key: "B minor" },
        { action: "add_track", track: "bassline", patch: "bass", pattern: "b1 ~ b1 d2" },
      ],
      state,
      rig
    );
    rig = s2.newRig;
    expect(rig.key).toBe("B minor");
    expect(rig.tracks.drums).toBe(`s("bd*4")`);
    expect(rig.tracks.bass).toBe(`note("b1 ~ b1 d2").s("electric_bass")`);

    // 3. add melody with patch & effects
    const s3 = applyComposerActions(
      [
        {
          action: "add_track",
          track: "melody",
          patch: "supersaw",
          pattern: `note("b4 d5 f#5")`,
          effects: ["reverb", "delay"],
        },
      ],
      state,
      rig
    );
    rig = s3.newRig;
    expect(rig.tracks.drums).toBeDefined();
    expect(rig.tracks.bass).toBeDefined();
    expect(rig.tracks.melody).toBe(`note("b4 d5 f#5").s("supersaw").room(0.45).delay(0.25)`);

    // 4. make drums faster
    const s4 = applyComposerActions([{ action: "add_track", track: "drums", patch: "bd", pattern: `s("bd*8").gain(0.9)` }], state, rig);
    rig = s4.newRig;
    expect(rig.tracks.drums).toBe(`s("bd*8").gain(0.9)`);
    expect(rig.tracks.melody).toContain(".room(0.45)");

    // 5. add hi-hats (alias -> hats)
    const s5 = applyComposerActions([{ action: "add_track", track: "hh_fast", patch: "hh", effects: ["swing"] }], state, rig);
    rig = s5.newRig;
    expect(rig.tracks.hats).toContain(".swing(4)");
    expect(rig.tracks.hh_fast).toBeUndefined();

    // 6. remove bass via local fast command
    const s6 = tryLocalFastCommand("remove bass", state, rig);
    expect(s6).not.toBeNull();
    rig = s6!.newRig;
    expect(rig.tracks.bass).toBeUndefined();
    expect(rig.tracks.melody).toBeDefined();
    expect(rig.tracks.hats).toBeDefined();

    // 7. change to house at 128 bpm
    const s7 = tryLocalFastCommand("change to house at 128 bpm", state, rig);
    expect(s7).not.toBeNull();
    rig = s7!.newRig;
    expect(rig.style).toBe("deep house");
    expect(rig.bpm).toBe(128);
    expect(s7!.response.strudelCode).toContain("setcpm(128/4)");

    // 8. make it darker
    const beforeLpf = rig.tracks.chords?.match(/\.lpf\((\d+)\)/)?.[1];
    const s8 = tryLocalFastCommand("make it darker", state, rig);
    expect(s8).not.toBeNull();
    rig = s8!.newRig;
    const afterLpf = rig.tracks.chords?.match(/\.lpf\((\d+)\)/)?.[1];
    expect(Number(afterLpf)).toBeLessThan(Number(beforeLpf));
    expect(s8!.response.strudelCode).toContain("setcpm(128/4)");
    expect(s8!.response.strudelCode).toContain("stack(");
  });
});

describe("tryLocalFastCommand — real sampled instruments & drum kits", () => {
  it("handles +sax and add a tenor sax melody", () => {
    const r1 = tryLocalFastCommand("+sax", state, defaultRig());
    expect(r1).not.toBeNull();
    expect(r1!.response.strudelCode).toContain('.s("tenor_sax")');

    const r2 = tryLocalFastCommand("add a tenor sax melody", state, defaultRig());
    expect(r2).not.toBeNull();
    expect(r2!.response.strudelCode).toContain('.s("tenor_sax")');
    expect(r2!.response.strudelCode).toContain(".attack(0.005)");
  });

  it("handles add a slap bass line, add a cello line, and add rhodes chords", () => {
    const slap = tryLocalFastCommand("add a slap bass line", state, defaultRig());
    expect(slap).not.toBeNull();
    expect(slap!.newRig.tracks.bass).toContain('.s("slap_bass")');

    const cello = tryLocalFastCommand("add a cello line", state, defaultRig());
    expect(cello).not.toBeNull();
    expect(cello!.newRig.tracks.cello).toContain('.s("cello")');

    const rhodes = tryLocalFastCommand("add rhodes chords", state, defaultRig());
    expect(rhodes).not.toBeNull();
    expect(rhodes!.response.strudelCode).toContain('.s("rhodes")');
  });

  it("switches drum kits on 'switch to acoustic drums' and 'use jazz brushes'", () => {
    const rig = defaultRig();
    rig.tracks.drums = `s("bd*4").gain(0.9)`;
    rig.tracks.snare = `s("~ [sd,cp] ~ [sd,cp]").gain(0.75)`;
    rig.tracks.hats = `s("[~ hh]*4").gain(0.5)`;

    const acoustic = tryLocalFastCommand("switch to acoustic drums", state, rig);
    expect(acoustic).not.toBeNull();
    expect(acoustic!.newRig.tracks.drums).toContain("acoustic_bd");
    expect(acoustic!.newRig.tracks.snare).toContain("acoustic_sd");
    expect(acoustic!.newRig.tracks.hats).toContain("acoustic_hh");

    const brushes = tryLocalFastCommand("use jazz brushes", state, acoustic!.newRig);
    expect(brushes).not.toBeNull();
    expect(brushes!.newRig.tracks.drums).toContain("jazz_bd");
    expect(brushes!.newRig.tracks.snare).toContain("jazz_sd");
    expect(brushes!.newRig.tracks.hats).toContain("jazz_hh");
  });

  it("removes named real instruments with 'remove tenor sax'", () => {
    const added = tryLocalFastCommand("add a tenor sax melody", state, defaultRig())!;
    const removed = tryLocalFastCommand("remove tenor sax", state, added.newRig);
    expect(removed).not.toBeNull();
    expect(removed!.newRig.tracks.tenor_sax).toBeUndefined();
  });
});

function tambourinePatternForTest(): string {
  return `s("perc*8").swing(4).gain(0.42).delay(0.12)`;
}
