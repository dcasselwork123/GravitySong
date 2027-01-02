import { describe, expect, it } from "vitest";
import {
  matchLayerByName,
  parseLayerVoiceCommand,
  type LayerRef,
} from "./layerCommands";

const SAMPLE_LAYERS: LayerRef[] = [
  { id: "drums", name: "drums", volume: 1.0, muted: false, solo: false },
  { id: "bass", name: "bass", volume: 1.0, muted: false, solo: false },
  { id: "hats", name: "hats", volume: 0.8, muted: false, solo: false },
  { id: "synth", name: "synth", volume: 0.9, muted: false, solo: false },
  { id: "sax-melody", name: "sax melody", volume: 0.85, muted: false, solo: false },
  { id: "piano", name: "piano", volume: 0.75, muted: false, solo: false },
  { id: "vocal-take-1", name: "vocal take 1", volume: 1.0, muted: false, solo: false },
];

describe("matchLayerByName", () => {
  it("matches by exact id first, then exact name", () => {
    const layers: LayerRef[] = [
      { id: "bass-2", name: "sub bass", volume: 1, muted: false, solo: false },
      { id: "sub", name: "bass-2", volume: 1, muted: false, solo: false },
    ];
    expect(matchLayerByName(layers, "bass-2")?.id).toBe("bass-2");
    expect(matchLayerByName(layers, "sub bass")?.id).toBe("bass-2");
  });

  it("strips leading articles and trailing filler words", () => {
    expect(matchLayerByName(SAMPLE_LAYERS, "the bass")?.id).toBe("bass");
    expect(matchLayerByName(SAMPLE_LAYERS, "my drums track")?.id).toBe("drums");
    expect(matchLayerByName(SAMPLE_LAYERS, "that piano layer")?.id).toBe("piano");
    expect(matchLayerByName(SAMPLE_LAYERS, "the synth part")?.id).toBe("synth");
    expect(matchLayerByName(SAMPLE_LAYERS, "the vocal take 1 channel")?.id).toBe("vocal-take-1");
  });

  it("matches via startsWith, word-boundary token, and shortest substring", () => {
    const layers: LayerRef[] = [
      { id: "tenor-sax-lead", name: "tenor sax lead", volume: 1, muted: false, solo: false },
      { id: "tenor-sax", name: "tenor sax", volume: 1, muted: false, solo: false },
      { id: "vocal-take-1", name: "vocal take 1", volume: 1, muted: false, solo: false },
    ];
    expect(matchLayerByName(layers, "vocal take")?.id).toBe("vocal-take-1");
    // Word-boundary token match prefers shortest name ("tenor sax" over "tenor sax lead")
    expect(matchLayerByName(layers, "sax")?.id).toBe("tenor-sax");
    // Substring match prefers shortest name
    expect(matchLayerByName(layers, "nor")?.id).toBe("tenor-sax");
  });

  it("resolves common musical synonyms when no direct match exists", () => {
    expect(matchLayerByName(SAMPLE_LAYERS, "the beat")?.id).toBe("drums");
    expect(matchLayerByName(SAMPLE_LAYERS, "percussion")?.id).toBe("drums");
    expect(matchLayerByName(SAMPLE_LAYERS, "voice")?.id).toBe("vocal-take-1");
    expect(matchLayerByName(SAMPLE_LAYERS, "singing")?.id).toBe("vocal-take-1");
    expect(matchLayerByName(SAMPLE_LAYERS, "vocals")?.id).toBe("vocal-take-1");
    expect(matchLayerByName(SAMPLE_LAYERS, "hi-hats")?.id).toBe("hats");
    expect(matchLayerByName(SAMPLE_LAYERS, "hihats")?.id).toBe("hats");
  });

  it("prefers an exact layer named after a synonym over the synonym target", () => {
    const layers: LayerRef[] = [
      { id: "drums", name: "drums", volume: 1, muted: false, solo: false },
      { id: "beat", name: "beat", volume: 1, muted: false, solo: false },
    ];
    expect(matchLayerByName(layers, "beat")?.id).toBe("beat");
  });

  it("returns null for empty queries, unknown layers, or extra unmatched words", () => {
    expect(matchLayerByName(SAMPLE_LAYERS, "")).toBeNull();
    expect(matchLayerByName(SAMPLE_LAYERS, "reverb")).toBeNull();
    expect(matchLayerByName(SAMPLE_LAYERS, "piano jazz improvisation")).toBeNull();
    expect(matchLayerByName([], "bass")).toBeNull();
  });
});

describe("parseLayerVoiceCommand — new song / clear all", () => {
  it.each([
    "clear all",
    "clear everything",
    "clear",
    "blank canvas",
    "start over",
    "start fresh",
    "new song",
    "fresh song",
    "reset song",
    "reset everything",
    "wipe everything",
    "Hey, can you please start over!",
    "Go ahead and clear all.",
  ])("parses %j as new-song even when layers is empty", (phrase) => {
    expect(parseLayerVoiceCommand(phrase, [])).toEqual({ kind: "new-song" });
    expect(parseLayerVoiceCommand(phrase, SAMPLE_LAYERS)).toEqual({ kind: "new-song" });
  });

  it("does NOT match 'clear the bass' or 'clear drums' as new-song", () => {
    expect(parseLayerVoiceCommand("clear the bass", SAMPLE_LAYERS)).toEqual({
      kind: "delete",
      layerId: "bass",
      layerName: "bass",
    });
    expect(parseLayerVoiceCommand("clear drums", SAMPLE_LAYERS)).toEqual({
      kind: "delete",
      layerId: "drums",
      layerName: "drums",
    });
  });
});

describe("parseLayerVoiceCommand — mute & unmute", () => {
  it.each([
    ["cut the bass", "bass", "bass"],
    ["cut bass", "bass", "bass"],
    ["mute the drums", "drums", "drums"],
    ["drop the hats", "hats", "hats"],
    ["kill the synth", "synth", "synth"],
    ["silence the sax", "sax-melody", "sax melody"],
    ["turn off the piano", "piano", "piano"],
    ["turn the piano off", "piano", "piano"],
    ["take out the bass", "bass", "bass"],
    ["Please mute the beat!", "drums", "drums"],
  ])("parses mute phrase %j", (phrase, layerId, layerName) => {
    expect(parseLayerVoiceCommand(phrase, SAMPLE_LAYERS)).toEqual({
      kind: "mute",
      layerId,
      layerName,
      muted: true,
    });
  });

  it.each([
    ["bring the drums back", "drums", "drums"],
    ["bring back the drums", "drums", "drums"],
    ["unmute the drums", "drums", "drums"],
    ["turn the bass back on", "bass", "bass"],
    ["turn on the bass", "bass", "bass"],
    ["restore the sax", "sax-melody", "sax melody"],
    ["put the drums back in", "drums", "drums"],
    ["Can you bring the drums back, please?", "drums", "drums"],
  ])("parses unmute phrase %j", (phrase, layerId, layerName) => {
    expect(parseLayerVoiceCommand(phrase, SAMPLE_LAYERS)).toEqual({
      kind: "mute",
      layerId,
      layerName,
      muted: false,
    });
  });
});

describe("parseLayerVoiceCommand — solo & unsolo", () => {
  it.each([
    ["solo the piano", "piano", "piano"],
    ["only the vocals", "vocal-take-1", "vocal take 1"],
    ["just the bass", "bass", "bass"],
    ["isolate the drums", "drums", "drums"],
    ["please just the bass", "bass", "bass"],
  ])("parses solo phrase %j", (phrase, layerId, layerName) => {
    expect(parseLayerVoiceCommand(phrase, SAMPLE_LAYERS)).toEqual({
      kind: "solo",
      layerId,
      layerName,
      solo: true,
    });
  });

  it.each([
    ["unsolo the piano", "piano", "piano"],
    ["unsolo piano", "piano", "piano"],
  ])("parses single-layer unsolo phrase %j", (phrase, layerId, layerName) => {
    expect(parseLayerVoiceCommand(phrase, SAMPLE_LAYERS)).toEqual({
      kind: "solo",
      layerId,
      layerName,
      solo: false,
    });
  });

  it.each([
    "unsolo all",
    "unsolo everything",
    "clear solo",
    "unsolo",
    "please clear solo",
  ])("parses %j as unsolo-all", (phrase) => {
    expect(parseLayerVoiceCommand(phrase, SAMPLE_LAYERS)).toEqual({ kind: "unsolo-all" });
    expect(parseLayerVoiceCommand(phrase, [])).toEqual({ kind: "unsolo-all" });
  });
});

describe("parseLayerVoiceCommand — volume", () => {
  it.each([
    ["turn the sax down", "sax-melody", "sax melody", 0.6],
    ["turn down the sax", "sax-melody", "sax melody", 0.6],
    ["sax down", "sax-melody", "sax melody", 0.6],
    ["lower the drums", "drums", "drums", 0.75],
    ["make the bass quieter", "bass", "bass", 0.75],
    ["bass quieter", "bass", "bass", 0.75],
    ["softer piano", "piano", "piano", 0.5],
    ["turn the sax way down", "sax-melody", "sax melody", 0.45],
    ["make the bass a lot quieter", "bass", "bass", 0.6],
  ])("parses relative volume down %j -> %s", (phrase, layerId, layerName, volume) => {
    expect(parseLayerVoiceCommand(phrase, SAMPLE_LAYERS)).toEqual({
      kind: "set-volume",
      layerId,
      layerName,
      volume,
    });
  });

  it("floors relative volume down at 0.1", () => {
    const quietLayers: LayerRef[] = [
      { id: "sax", name: "sax", volume: 0.2, muted: false, solo: false },
    ];
    expect(parseLayerVoiceCommand("turn the sax down", quietLayers)).toEqual({
      kind: "set-volume",
      layerId: "sax",
      layerName: "sax",
      volume: 0.1,
    });
  });

  it.each([
    ["turn the drums up", "drums", "drums", 1.25],
    ["turn up the drums", "drums", "drums", 1.25],
    ["drums up", "drums", "drums", 1.25],
    ["boost the bass", "bass", "bass", 1.25],
    ["make the vocals louder", "vocal-take-1", "vocal take 1", 1.25],
    ["vocals louder", "vocal-take-1", "vocal take 1", 1.25],
    ["turn the drums way up", "drums", "drums", 1.4],
    ["make the piano a lot louder", "piano", "piano", 1.15],
  ])("parses relative volume up %j -> %s", (phrase, layerId, layerName, volume) => {
    expect(parseLayerVoiceCommand(phrase, SAMPLE_LAYERS)).toEqual({
      kind: "set-volume",
      layerId,
      layerName,
      volume,
    });
  });

  it("caps relative volume up at 1.5", () => {
    const loudLayers: LayerRef[] = [
      { id: "drums", name: "drums", volume: 1.4, muted: false, solo: false },
    ];
    expect(parseLayerVoiceCommand("turn the drums up", loudLayers)).toEqual({
      kind: "set-volume",
      layerId: "drums",
      layerName: "drums",
      volume: 1.5,
    });
  });

  it.each([
    ["set bass volume to 50%", "bass", "bass", 0.5],
    ["bass to 80%", "bass", "bass", 0.8],
    ["sax at 60 percent", "sax-melody", "sax melody", 0.6],
    ["bass at half", "bass", "bass", 0.5],
    ["drums full volume", "drums", "drums", 1.0],
    ["set drums volume to 150%", "drums", "drums", 1.5],
    ["set drums volume to 200%", "drums", "drums", 1.5],
    ["set bass to 0%", "bass", "bass", 0],
  ])("parses absolute volume %j -> %s", (phrase, layerId, layerName, volume) => {
    expect(parseLayerVoiceCommand(phrase, SAMPLE_LAYERS)).toEqual({
      kind: "set-volume",
      layerId,
      layerName,
      volume,
    });
  });
});

describe("parseLayerVoiceCommand — delete & rename", () => {
  it.each([
    ["delete the vocal take", "vocal-take-1", "vocal take 1"],
    ["remove the sax", "sax-melody", "sax melody"],
    ["get rid of the bass", "bass", "bass"],
    ["trash the hats", "hats", "hats"],
    ["delete bass", "bass", "bass"],
    ["Hey, go ahead and delete the vocal take.", "vocal-take-1", "vocal take 1"],
  ])("parses delete phrase %j", (phrase, layerId, layerName) => {
    expect(parseLayerVoiceCommand(phrase, SAMPLE_LAYERS)).toEqual({
      kind: "delete",
      layerId,
      layerName,
    });
  });

  it.each([
    ["rename bass to sub bass", "bass", "bass", "sub bass"],
    ["rename the sax to tenor sax", "sax-melody", "sax melody", "tenor sax"],
    ["call the bass sub bass", "bass", "bass", "sub bass"],
    ["call vocal take 1 lead vox", "vocal-take-1", "vocal take 1", "lead vox"],
  ])("parses rename phrase %j", (phrase, layerId, layerName, newName) => {
    expect(parseLayerVoiceCommand(phrase, SAMPLE_LAYERS)).toEqual({
      kind: "rename",
      layerId,
      layerName,
      newName,
    });
  });
});

describe("parseLayerVoiceCommand — negative tests (do not hijack composition prompts)", () => {
  it.each([
    "",
    "   ",
    "add a funky bassline",
    "make the bass funkier",
    "change the drums to jazz",
    "cut the tempo in half",
    "turn up the reverb",
    "solo piano jazz improvisation",
    "give me a dark late-night Afrobeats song",
    "call it chorus",
    "mute the trumpet",
    "delete the cello",
    "rename the cello to violin",
    "turn the delay down",
  ])("returns null for %j", (phrase) => {
    expect(parseLayerVoiceCommand(phrase, SAMPLE_LAYERS)).toBeNull();
  });
});
