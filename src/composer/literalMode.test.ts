import { describe, expect, it } from "vitest";
import { COMPACT_ACTION_SYSTEM_PROMPT } from "./actions";
import { HELIUM_PRODUCER_SYSTEM_PROMPT } from "../gemini/schema";
import {
  LITERAL_ACTION_ADDENDUM,
  LITERAL_PRODUCER_ADDENDUM,
  ensureLiteralIntent,
  ensureLiteralLayerLabels,
  fixLiteralMiniNotation,
  isDrumAndBassLayersPhrase,
  literalGuard,
  literalPromptHint,
  sanitizeLiteralActions,
  selectActionSystemPrompt,
  selectProducerSystemPrompt,
  stripUnrequestedLiteralVisuals,
  wantsDrumAndBassGenre,
} from "./literalMode";
import { applyLiveCodeResponse, createBlankSessionState } from "../state/reducer";
import type { GeminiLiveCodeResponse } from "../types/session";

describe("literalMode prompt selection", () => {
  it("returns exact original constants in creative mode", () => {
    expect(selectActionSystemPrompt("creative")).toBe(COMPACT_ACTION_SYSTEM_PROMPT);
    expect(selectProducerSystemPrompt("creative")).toBe(HELIUM_PRODUCER_SYSTEM_PROMPT);
  });

  it("appends addenda in literal mode for both action and producer prompts", () => {
    expect(selectActionSystemPrompt("literal")).toBe(
      `${COMPACT_ACTION_SYSTEM_PROMPT}\n\n${LITERAL_ACTION_ADDENDUM}`
    );
    expect(selectProducerSystemPrompt("literal")).toBe(
      `${HELIUM_PRODUCER_SYSTEM_PROMPT}\n\n${LITERAL_PRODUCER_ADDENDUM}`
    );
  });
});

describe("drum and bass disambiguation", () => {
  it.each([
    "add a drum and bass line",
    "add drums and bass",
    "add a drum and bassline",
    "add drum & bass line",
    "layer drums and a bass line",
    "drum and bass line",
    "drums & bassline",
  ])("treats %j as two layers, not the DnB genre", (phrase) => {
    expect(wantsDrumAndBassGenre(phrase)).toBe(false);
    expect(isDrumAndBassLayersPhrase(phrase)).toBe(true);
  });

  it.each([
    "make it drum and bass",
    "turn it into dnb",
    "DnB at 174",
    "drum and bass track",
    "drum and bass tune",
    "liquid drum and bass",
    "switch to drum and bass",
    "drum and bass at 172 bpm",
    "drum and bass",
  ])("treats %j as a DnB genre request", (phrase) => {
    expect(wantsDrumAndBassGenre(phrase)).toBe(true);
    expect(isDrumAndBassLayersPhrase(phrase)).toBe(false);
  });

  it.each(["add a hi-hat", "make a chill beat", "add a bassline"])(
    "returns false for unrelated prompt %j",
    (phrase) => {
      expect(wantsDrumAndBassGenre(phrase)).toBe(false);
      expect(isDrumAndBassLayersPhrase(phrase)).toBe(false);
    }
  );

  it("appends clarification only in literal mode for layers phrases", () => {
    const prompt = "add a drum and bass line";
    expect(literalPromptHint(prompt, "creative")).toBe(prompt);
    expect(literalPromptHint(prompt, "literal")).toContain("two layers, not the drum and bass genre");
    expect(literalPromptHint("make it drum and bass", "literal")).toBe("make it drum and bass");
    expect(literalPromptHint("add a clap", "literal")).toBe("add a clap");
  });
});

describe("literalGuard", () => {
  const prevConstCode = `setcpm(120/4)
const kick = s("bd*4").gain(0.9);
const bass = note("c2 ~ g1 ~").s("bass").gain(0.7);
const chord = note("<[c3,e3,g3] [f3,a3,c4]>").s("triangle").gain(0.4);
stack(kick, bass, chord)`;

  it("allows adding new layers while keeping existing const layers intact", () => {
    const nextCode = `setcpm(120/4)
const kick = s("bd*4").gain(0.9);
const bass = note("c2 ~ g1 ~").s("bass").gain(0.7);
const chord = note("<[c3,e3,g3] [f3,a3,c4]>").s("triangle").gain(0.4);
const clap = s("~ cp ~ cp").gain(0.6);
stack(kick, bass, chord, clap)`;
    expect(literalGuard(prevConstCode, nextCode, "add a clap").ok).toBe(true);
  });

  it("blocks when an existing const layer is rewritten on an additive request", () => {
    const nextCode = `setcpm(120/4)
const kick = s("bd*4").gain(0.9);
const bass = note("d2 a1 d2 f1").s("sawtooth").gain(0.8);
const chord = note("<[c3,e3,g3] [f3,a3,c4]>").s("triangle").gain(0.4);
const newDrum = s("~ sd ~ sd").gain(0.7);
stack(kick, bass, chord, newDrum)`;
    const res = literalGuard(prevConstCode, nextCode, "add a drum and bass line");
    expect(res.ok).toBe(false);
    expect(res.changedLayers).toContain("bass");
  });

  it("blocks when an existing const layer is removed on an additive request", () => {
    const nextCode = `setcpm(120/4)
const kick = s("bd*4").gain(0.9);
const bass = note("c2 ~ g1 ~").s("bass").gain(0.7);
const clap = s("~ cp ~ cp").gain(0.6);
stack(kick, bass, clap)`;
    const res = literalGuard(prevConstCode, nextCode, "add a clap");
    expect(res.ok).toBe(false);
    expect(res.removedLayers).toContain("chord");
  });

  it("allows rewrites and removals when the user asks to remove/change/replace/make a new beat", () => {
    const minimal = `setcpm(90/4)\nconst kick = s("bd ~ ~ ~").gain(0.8);\nstack(kick)`;
    expect(literalGuard(prevConstCode, minimal, "remove the bass and chords").ok).toBe(true);
    expect(literalGuard(prevConstCode, minimal, "change the bass").ok).toBe(true);
    expect(literalGuard(prevConstCode, minimal, "make a chill beat").ok).toBe(true);
    expect(literalGuard(prevConstCode, minimal, "turn it into dnb").ok).toBe(true);
  });

  it("allows tweaking a named layer while still blocking unmentioned layer rewrites", () => {
    const tweakedChord = `setcpm(120/4)
const kick = s("bd*4").gain(0.9);
const bass = note("c2 ~ g1 ~").s("bass").gain(0.7);
const chord = note("<[c3,e3,g3] [f3,a3,c4]>").s("triangle").room(0.7).gain(0.4);
stack(kick, bass, chord)`;
    expect(literalGuard(prevConstCode, tweakedChord, "more reverb on the chords").ok).toBe(true);

    const tweakedChordAndBass = `setcpm(120/4)
const kick = s("bd*4").gain(0.9);
const bass = note("f2 c2").s("sawtooth").gain(0.7);
const chord = note("<[c3,e3,g3] [f3,a3,c4]>").s("triangle").room(0.7).gain(0.4);
stack(kick, bass, chord)`;
    const res = literalGuard(prevConstCode, tweakedChordAndBass, "more reverb on the chords");
    expect(res.ok).toBe(false);
    expect(res.changedLayers).toContain("bass");
  });

  it("guards stack(...) layers when there are no const declarations", () => {
    const prevStack = `setcpm(120/4)
stack(
  s("bd*4").gain(0.85),
  note("c2 g1").s("bass").gain(0.65)
)`;
    const goodNext = `setcpm(120/4)
stack(
  s("bd*4").gain(0.85),
  note("c2 g1").s("bass").gain(0.65),
  s("hh*8").gain(0.35)
)`;
    const badNext = `setcpm(120/4)
stack(
  s("bd*4").gain(0.85),
  note("d2 a1").s("sawtooth").gain(0.7),
  s("hh*8").gain(0.35)
)`;
    expect(literalGuard(prevStack, goodNext, "add hi-hats").ok).toBe(true);
    expect(literalGuard(prevStack, badNext, "add hi-hats").ok).toBe(false);
  });

  it("allows anything when there is no previous code", () => {
    expect(literalGuard("", 'setcpm(90/4)\ns("bd*4")', "add a kick").ok).toBe(true);
  });
});

describe("fixLiteralMiniNotation", () => {
  it("replaces pipe separators inside note(...) and other pattern function strings with a single space", () => {
    const input =
      'const sax = note("<c5 ~ eb5 ~ f5 ~ ab5 ~ | ~ eb5 ~ db5 c5 ~ bb4 ~ | db5 ~ ~ eb5 ~ f5 ~ ~ | c5 ~ ~ ~ eb5 ~ db5 ~>").s("sax").gain(0.5);';
    const expected =
      'const sax = note("<c5 ~ eb5 ~ f5 ~ ab5 ~ ~ eb5 ~ db5 c5 ~ bb4 ~ db5 ~ ~ eb5 ~ f5 ~ ~ c5 ~ ~ ~ eb5 ~ db5 ~>").s("sax").gain(0.5);';
    expect(fixLiteralMiniNotation(input)).toBe(expected);

    expect(fixLiteralMiniNotation('s("bd ~ | sd ~").gain(0.8)')).toBe('s("bd ~ sd ~").gain(0.8)');
    expect(fixLiteralMiniNotation('chord("Cm7|Fm7").voicing()')).toBe('chord("Cm7 Fm7").voicing()');
  });

  it("leaves code without pipes byte-for-byte unchanged", () => {
    const clean = 'setcpm(90/4)\nconst kick = s("bd*4").gain(0.9);\nconst sax = note("<c5 eb5> <f5 ab5>").s("sax");';
    expect(fixLiteralMiniNotation(clean)).toBe(clean);
  });

  it("leaves pipes outside pattern function strings untouched", () => {
    const code = 'const a = x || y;\nconst mask = 1 | 2;\nconst label = "chill | jazz";\nconst sax = note("c5 eb5").s("sax");';
    expect(fixLiteralMiniNotation(code)).toBe(code);
  });

  it("sanitizes action pattern strings only in literal mode", () => {
    const actions = [
      { action: "add_track", track: "sax", pattern: 'note("c5 ~ | eb5 ~").s("sax")' },
      { action: "add_track", track: "lead", pattern: "c5 ~ | eb5 ~" },
    ];
    expect(sanitizeLiteralActions(actions, "creative")).toBe(actions);
    expect(sanitizeLiteralActions(actions, "literal")).toEqual([
      { action: "add_track", track: "sax", pattern: 'note("c5 ~ eb5 ~").s("sax")' },
      { action: "add_track", track: "lead", pattern: "c5 ~ eb5 ~" },
    ]);
  });
});

describe("stripUnrequestedLiteralVisuals", () => {
  const baseResponse: GeminiLiveCodeResponse = {
    transcript: "make a chill beat",
    intent: { action: "compose.new" },
    strudelCode: 'setcpm(85/4)\ns("bd ~ sd ~")',
    visualCode: "return (t) => {};",
    visuals: { archetype: "cosmic_nebula", palette: ["#111", "#222", "#333"] },
  };

  it("drops visualCode and visuals in literal mode when user did not ask for visuals", () => {
    const stripped = stripUnrequestedLiteralVisuals(baseResponse, "make a chill beat", "literal");
    expect(stripped.visualCode).toBeUndefined();
    expect(stripped.visuals).toBeUndefined();
    expect(stripped.strudelCode).toBe(baseResponse.strudelCode);
  });

  it.each([
    "make the visuals neon blue",
    "change the 3D world to a desert",
    "new scene with gold lanterns",
    "make it look darker",
    "switch the color palette to purple",
    "warm colours",
    "add a visual pulse",
  ])("keeps visualCode and visuals in literal mode when user mentions visuals (%j)", (prompt) => {
    const kept = stripUnrequestedLiteralVisuals(baseResponse, prompt, "literal");
    expect(kept).toBe(baseResponse);
  });

  it("leaves response untouched in creative mode", () => {
    const kept = stripUnrequestedLiteralVisuals(baseResponse, "make a chill beat", "creative");
    expect(kept).toBe(baseResponse);
  });
});

describe("ensureLiteralIntent", () => {
  it("fills in default intent when intent is missing in literal mode", () => {
    const raw = {
      transcript: "add a drum and bass line",
      songTitle: "Chill Beat",
      strudelCode: 'setcpm(85/4)\ns("bd ~ sd ~")',
      visuals: { palette: ["#00ff00", "#112233", "#445566"], intensity: 1.2 },
    } as unknown as GeminiLiveCodeResponse;

    const fixed = ensureLiteralIntent(raw, "literal");
    expect(fixed.intent).toEqual({ action: "edit", detail: "literal edit" });
  });

  it("fills in action while preserving existing detail when intent.action is not a string", () => {
    const raw = {
      transcript: "add a drum and bass line",
      intent: { detail: "added drum2 and bassline2" },
      strudelCode: 'setcpm(85/4)\ns("bd ~ sd ~")',
    } as unknown as GeminiLiveCodeResponse;

    const fixed = ensureLiteralIntent(raw, "literal");
    expect(fixed.intent).toEqual({ action: "edit", detail: "added drum2 and bassline2" });
  });

  it("returns response untouched when intent.action is already a string", () => {
    const raw: GeminiLiveCodeResponse = {
      transcript: "add a clap",
      intent: { action: "compose.add_track", detail: "Added clap" },
      strudelCode: 'setcpm(85/4)\ns("bd ~ sd ~")',
    };

    expect(ensureLiteralIntent(raw, "literal")).toBe(raw);
  });

  it("leaves response untouched in creative mode", () => {
    const raw = {
      transcript: "add a drum and bass line",
      strudelCode: 'setcpm(85/4)\ns("bd ~ sd ~")',
    } as unknown as GeminiLiveCodeResponse;

    expect(ensureLiteralIntent(raw, "creative")).toBe(raw);
  });

  it("prevents missing-intent crashes and preserves existing palette when combined with stripUnrequestedLiteralVisuals", () => {
    const prev = createBlankSessionState();
    const raw = {
      transcript: "add a drum and bass line",
      songTitle: "Chill Beat",
      genre: "chill",
      key: "Cm",
      bpm: 85,
      strudelCode: 'setcpm(85/4)\ns("bd ~ sd ~")',
      visuals: { palette: ["#00ff00", "#112233", "#445566"], intensity: 1.3 },
    } as unknown as GeminiLiveCodeResponse;

    const sanitized = stripUnrequestedLiteralVisuals(
      ensureLiteralIntent(raw, "literal"),
      "add a drum and bass line",
      "literal"
    );
    expect(sanitized.intent).toEqual({ action: "edit", detail: "literal edit" });
    expect(sanitized.visuals).toBeUndefined();

    const next = applyLiveCodeResponse(prev, sanitized);
    expect(next.visuals.palette).toEqual(prev.visuals.palette);
    expect(next.visuals.intensity).toBe(prev.visuals.intensity);
  });
});

describe("literalMode // @layer preservation and defaults", () => {
  it("contains no hardcoded 122 BPM or D minor defaults in literal addenda", () => {
    expect(LITERAL_ACTION_ADDENDUM).not.toMatch(/\b122\b|D minor/i);
    expect(LITERAL_PRODUCER_ADDENDUM).not.toMatch(/\b122\b|D minor/i);
    expect(LITERAL_PRODUCER_ADDENDUM).toContain("// @layer");
  });

  it("recognizes // @layer names in literalGuard when tweaking or rewriting stack layers", () => {
    const prev = `setcpm(80/4)
stack(
  // @layer punchy kick
  s("bd*4").gain(0.85),
  // @layer velvet keys
  note("<[c3,e3,g3] [f3,a3,c4]>").s("rhodes").gain(0.45)
)`;
    const tweakedKeys = `setcpm(80/4)
stack(
  // @layer punchy kick
  s("bd*4").gain(0.85),
  // @layer velvet keys
  note("<[c3,e3,g3] [f3,a3,c4]>").s("rhodes").room(0.6).gain(0.45)
)`;
    expect(literalGuard(prev, tweakedKeys, "more reverb on the velvet keys").ok).toBe(true);

    const tweakedBoth = `setcpm(80/4)
stack(
  // @layer punchy kick
  s("bd*8").gain(0.95),
  // @layer velvet keys
  note("<[c3,e3,g3] [f3,a3,c4]>").s("rhodes").room(0.6).gain(0.45)
)`;
    const res = literalGuard(prev, tweakedBoth, "more reverb on the velvet keys");
    expect(res.ok).toBe(false);
    expect(res.changedLayers).toContain("punchy kick");
  });

  it("preserves existing // @layer headers and mixer tags while labeling newly added patterns", () => {
    const prev = `setcpm(80/4)
stack(
  // @layer velvet keys [vol:0.80]
  note("<[c3,e3,g3] [f3,a3,c4]>").s("rhodes").gain(0.45),
  // @layer deep sub [muted]
  note("c2 ~ g1 ~").s("sine").gain(0.7)
)`;
    // Simulate a literal edit that dropped existing @layer comments and added hi-hats
    const rawNext = `setcpm(80/4)
stack(
  note("<[c3,e3,g3] [f3,a3,c4]>").s("rhodes").gain(0.45),
  note("c2 ~ g1 ~").s("sine").gain(0.7),
  s("hh*8").gain(0.35)
)`;

    const labeled = ensureLiteralLayerLabels(rawNext, prev, "literal");
    expect(labeled).toContain("// @layer velvet keys [vol:0.80]");
    expect(labeled).toContain("// @layer deep sub [muted]");
    expect(labeled).toContain("// @layer hats");
    expect(labeled).toContain("setcpm(80/4)");
  });

  it("cleanly labels newly created patterns on a blank 80 BPM / C major canvas", () => {
    const raw = `setcpm(80/4)\ns("bd*4").gain(0.85)`;
    const labeled = ensureLiteralLayerLabels(raw, "", "literal");
    expect(labeled).toContain("setcpm(80/4)");
    expect(labeled).toContain("// @layer kick");
    expect(labeled).not.toContain("122");
  });

  it("leaves code untouched in creative mode", () => {
    const raw = `setcpm(80/4)\ns("bd*4")`;
    expect(ensureLiteralLayerLabels(raw, "", "creative")).toBe(raw);
  });
});
