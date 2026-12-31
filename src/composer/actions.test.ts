import { describe, expect, it } from "vitest";
import {
  COMPACT_ACTION_SYSTEM_PROMPT,
  applyComposerActions,
  compileRigToStrudel,
  defaultRig,
  tryLocalFastCommand,
  type ComposerAction,
  type StudioRig,
} from "./actions";
import { createBlankSessionState } from "../state/reducer";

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

  it("returns customCode verbatim when set", () => {
    const rig = defaultRig();
    rig.customCode = "setcpm(130/4)\ns('bd*4')";
    expect(compileRigToStrudel(rig)).toBe("setcpm(130/4)\ns('bd*4')");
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
    const rig = defaultRig(); // bpm = 122
    const actions: ComposerAction[] = [{ action: "set_tempo", delta: 10 }];
    const { newRig } = applyComposerActions(actions, state, rig);
    expect(newRig.bpm).toBe(132);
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
  it("is under 1.3 KB", () => {
    expect(COMPACT_ACTION_SYSTEM_PROMPT.length).toBeLessThan(1300);
  });

  it("lists all required action names", () => {
    const required = ["set_style", "set_progression", "set_instrument", "add_track", "remove_track", "set_tempo", "set_key", "set_visuals", "transcribe_hum", "fallback_full_code"];
    for (const name of required) {
      expect(COMPACT_ACTION_SYSTEM_PROMPT).toContain(name);
    }
  });
});

function tambourinePatternForTest(): string {
  return `s("perc*8").swing(4).gain(0.42).delay(0.12)`;
}
