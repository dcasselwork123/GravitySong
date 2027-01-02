import { describe, expect, it } from "vitest";
import {
  DEFAULT_BPM,
  DEFAULT_KEY,
  compileLayersForPlayback,
  deleteLayer,
  deriveLayerName,
  ensureLayerLabels,
  findLayerByQuery,
  getEffectiveLayerGain,
  parseLayers,
  renameLayer,
  serializeLayers,
  setLayerVolume,
  toRemoteLayerSummaries,
  toggleLayerMute,
  toggleLayerSolo,
  type SongLayer,
} from "./layers";

describe("layers constants", () => {
  it("exports default blank song constants", () => {
    expect(DEFAULT_BPM).toBe(80);
    expect(DEFAULT_KEY).toBe("C major");
  });
});

describe("parseLayers", () => {
  it("returns empty array for empty or whitespace code", () => {
    expect(parseLayers("")).toEqual([]);
    expect(parseLayers("   \n\t  ")).toEqual([]);
    expect(parseLayers("setcpm(120/4)\n")).toEqual([]);
  });

  it("parses a single top-level pattern without stack()", () => {
    const code = `setcpm(124/4)\ns("bd*4").gain(0.9)`;
    const layers = parseLayers(code);
    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({
      id: "kick",
      name: "kick",
      code: `s("bd*4").gain(0.9)`,
      volume: 1,
      muted: false,
      solo: false,
    });
  });

  it("parses an unlabeled stack() with auto-derived names", () => {
    const code = `setcpm(120/4)
stack(
  s("bd sd [~ bd] sd").gain(0.85),
  note("c2 g1 a1 f1").s("sawtooth").lpf(400),
  note("<[c3,e3,g3] [f3,a3,c4]>").s("triangle").room(0.4),
  note("c4 e4 g4 b4").s("tenor_sax").room(0.5)
)`;
    const layers = parseLayers(code);
    expect(layers.map((l) => l.name)).toEqual(["drums", "bass", "chords", "sax"]);
    expect(layers.map((l) => l.id)).toEqual(["drums", "bass", "chords", "sax"]);
  });

  it("parses @layer headers with volume, muted, and solo tags", () => {
    const code = `setcpm(118/4)
stack(
  // @layer drums [vol:0.75]
  s("bd sd"),
  // @layer sub bass [vol:1.25] [muted]
  note("c1 g1").s("sine"),
  // @layer sax melody [solo]
  note("c4 d4 e4").s("tenor_sax")
)`;
    const layers = parseLayers(code);
    expect(layers).toHaveLength(3);
    expect(layers[0]).toMatchObject({
      id: "drums",
      name: "drums",
      volume: 0.75,
      muted: false,
      solo: false,
    });
    expect(layers[1]).toMatchObject({
      id: "sub-bass",
      name: "sub bass",
      volume: 1.25,
      muted: true,
      solo: false,
    });
    expect(layers[2]).toMatchObject({
      id: "sax-melody",
      name: "sax melody",
      volume: 1,
      muted: false,
      solo: true,
    });
  });

  it("clamps volume tags to 0..1.5", () => {
    const code = `stack(
  // @layer a [vol:2.8]
  s("bd"),
  // @layer b [vol:-0.5]
  s("sd")
)`;
    const layers = parseLayers(code);
    expect(layers[0]!.volume).toBe(1.5);
    expect(layers[1]!.volume).toBe(0);
  });

  it("handles multiline nested expressions, arrows, brackets, and comments inside strings", () => {
    const code = `setcpm(128/4)
const scale = "c:minor"
stack(
  // @layer groove
  stack(
    s("bd*4, ~ sd ~ sd"),
    s("hh*8")
  )
    .every(4, x => x.fast(2))
    .gain(0.85),
  // @layer weird string
  s("bd // not a comment, /* still string */")
    .note("[c3,e3,g3]")
    .room(0.3)
)`;
    const layers = parseLayers(code);
    expect(layers).toHaveLength(2);
    expect(layers[0]!.name).toBe("groove");
    expect(layers[0]!.code).toContain(`.every(4, x => x.fast(2))`);
    expect(layers[1]!.name).toBe("weird string");
    expect(layers[1]!.code).toContain(`s("bd // not a comment, /* still string */")`);
  });

  it("parses recorded disco-rec blocks with @layer above or inside markers", () => {
    const code = `setcpm(110/4)
stack(
  // @layer vocal take 1 [vol:0.90]
  // disco-rec:vocal begin
  s("vocal:0").loopAt(4).gain(0.85),
  // disco-rec:vocal end
  // disco-rec:melody begin
  // @layer hummed sax
  note("c4 e4 g4").s("tenor_sax"),
  // disco-rec:melody end
  // disco-rec:beatbox begin
  stack(s("bd*4"), s("~ sd ~ sd"))
  // disco-rec:beatbox end
)`;
    const layers = parseLayers(code);
    expect(layers).toHaveLength(3);

    expect(layers[0]).toMatchObject({
      id: "vocal-take-1",
      name: "vocal take 1",
      volume: 0.9,
      isRecorded: true,
      recordedKind: "vocal",
      code: `s("vocal:0").loopAt(4).gain(0.85)`,
    });

    expect(layers[1]).toMatchObject({
      id: "hummed-sax",
      name: "hummed sax",
      isRecorded: true,
      recordedKind: "melody",
      code: `note("c4 e4 g4").s("tenor_sax")`,
    });

    expect(layers[2]).toMatchObject({
      id: "drum-take-1",
      name: "drum take 1",
      isRecorded: true,
      recordedKind: "beatbox",
      code: `stack(s("bd*4"), s("~ sd ~ sd"))`,
    });
  });

  it("deduplicates IDs when explicit names collide", () => {
    const code = `stack(
  // @layer bass
  note("c2").s("sawtooth"),
  // @layer bass
  note("c1").s("sine")
)`;
    const layers = parseLayers(code);
    expect(layers.map((l) => l.id)).toEqual(["bass", "bass-2"]);
  });
});

describe("deriveLayerName", () => {
  it("names drum patterns accurately", () => {
    expect(deriveLayerName(`s("bd*4")`, [])).toBe("kick");
    expect(deriveLayerName(`s("~ sd ~ cp")`, [])).toBe("snare");
    expect(deriveLayerName(`s("hh*8, ~ oh ~ oh")`, [])).toBe("hats");
    expect(deriveLayerName(`s("bd sd [~ bd] sd").bank("RolandTR808")`, [])).toBe("drums");
    expect(deriveLayerName(`stack(s("bd*4"), s("~ sd ~ sd"), s("hh*8"))`, [])).toBe("drums");
  });

  it("names melodic instruments, bass, chords, and vocals", () => {
    expect(deriveLayerName(`note("c2 g1 a1 f1").s("sawtooth")`, [])).toBe("bass");
    expect(deriveLayerName(`note("c2 g1").s("electric_bass")`, [])).toBe("bass");
    expect(deriveLayerName(`note("<[c3,e3,g3] [f3,a3,c4]>").s("sawtooth")`, [])).toBe("chords");
    expect(deriveLayerName(`note("c4 e4 g4").s("tenor_sax")`, [])).toBe("sax");
    expect(deriveLayerName(`note("c4 e4 g4").s("grand_piano")`, [])).toBe("piano");
    expect(deriveLayerName(`note("c4 e4 g4").s("rhodes")`, [])).toBe("rhodes");
    expect(deriveLayerName(`note("c4 e4 g4").s("clean_guitar")`, [])).toBe("guitar");
    expect(deriveLayerName(`s("sung:0").loopAt(4)`, [])).toBe("vocals");
    expect(deriveLayerName(`s("sing_chorus").loopAt(4)`, [])).toBe("vocals");
  });

  it("names recorded takes and increments duplicates", () => {
    expect(deriveLayerName(`// disco-rec:vocal begin\ns("vocal:0")\n// disco-rec:vocal end`, [])).toBe(
      "vocal take 1"
    );
    expect(
      deriveLayerName(`// disco-rec:vocal begin\ns("vocal:1")\n// disco-rec:vocal end`, [
        "vocal take 1",
      ])
    ).toBe("vocal take 2");
    expect(deriveLayerName(`// disco-rec:melody begin\nnote("c4")`, [])).toBe("instrument take 1");
    expect(deriveLayerName(`// disco-rec:beatbox begin\nstack(s("bd"))`, [])).toBe("drum take 1");
  });

  it("deduplicates duplicate names case-insensitively and supports hints", () => {
    expect(deriveLayerName(`s("bd*4")`, ["kick"])).toBe("kick 2");
    expect(deriveLayerName(`s("bd*4")`, ["Kick", "kick 2"])).toBe("kick 3");
    expect(deriveLayerName(`note("c4 e4").s("triangle")`, [])).toBe("layer 1");
    expect(deriveLayerName(`note("c4 e4").s("triangle")`, ["layer 1"])).toBe("layer 2");
    expect(deriveLayerName(`note("c4").s("sine")`, ["lead"], "lead")).toBe("lead 2");
  });
});

describe("ensureLayerLabels & serializeLayers", () => {
  it("returns empty string for blank input", () => {
    expect(ensureLayerLabels("")).toBe("");
    expect(ensureLayerLabels("   \n  ")).toBe("");
    expect(serializeLayers([])).toBe("");
  });

  it("is idempotent on unlabeled, labeled, multiline, and recorded code", () => {
    const samples = [
      `setcpm(120/4)\ns("bd sd")`,
      `setcpm(124/4)\nstack(\n  s("bd*4"),\n  note("c2 g1")\n    .s("sawtooth")\n    .lpf(500)\n)`,
      `setcpm(95/4)\nstack(\n  // @layer vocal take 1 [vol:0.85]\n  // disco-rec:vocal begin\n  s("vocal:0").loopAt(4),\n  // disco-rec:vocal end\n  // @layer chords [muted]\n  note("[c3,e3,g3]").s("piano")\n)`,
    ];

    for (const src of samples) {
      const once = ensureLayerLabels(src);
      const twice = ensureLayerLabels(once);
      expect(twice).toBe(once);
    }
  });

  it("applies optional hints only to unlabeled layers", () => {
    const code = `setcpm(120/4)
stack(
  // @layer my drums
  s("bd sd"),
  note("c4 e4").s("triangle")
)`;
    const labeled = ensureLayerLabels(code, { 0: "ignored hint", 1: "sparkle arp" });
    const layers = parseLayers(labeled);
    expect(layers[0]!.name).toBe("my drums");
    expect(layers[1]!.name).toBe("sparkle arp");
  });

  it("serializes with default BPM 80 when no existingCode or bpm provided", () => {
    const layers: SongLayer[] = [
      { id: "kick", name: "kick", code: `s("bd*4")`, volume: 1, muted: false, solo: false },
    ];
    const out = serializeLayers(layers);
    expect(out).toBe(`setcpm(80/4)\nstack(\n  // @layer kick\n  s("bd*4")\n)`);
  });

  it("omits default mixer tags and includes non-default ones", () => {
    const layers: SongLayer[] = [
      { id: "a", name: "a", code: `s("bd")`, volume: 1.0, muted: false, solo: false },
      { id: "b", name: "b", code: `s("sd")`, volume: 0.65, muted: true, solo: true },
    ];
    const out = serializeLayers(layers, 128);
    expect(out).toContain(`setcpm(128/4)`);
    expect(out).toContain(`// @layer a\n`);
    expect(out).not.toContain(`// @layer a [`);
    expect(out).toContain(`// @layer b [vol:0.65] [muted] [solo]\n`);
    // Round-trip parse matches
    const reparsed = parseLayers(out);
    expect(reparsed).toEqual(layers);
  });
});

describe("getEffectiveLayerGain & compileLayersForPlayback", () => {
  const mk = (id: string, volume = 1, muted = false, solo = false): SongLayer => ({
    id,
    name: id,
    code: `s("${id}")`,
    volume,
    muted,
    solo,
  });

  it("handles normal volume, mute, single solo, multi-solo, and muted+solo precedence", () => {
    const a = mk("a", 0.8, false, false);
    const b = mk("b", 1.2, true, false);
    const c = mk("c", 0.6, false, false);
    expect(getEffectiveLayerGain(a, [a, b, c])).toBe(0.8);
    expect(getEffectiveLayerGain(b, [a, b, c])).toBe(0);
    expect(getEffectiveLayerGain(c, [a, b, c])).toBe(0.6);

    // Single solo
    const s1 = mk("a", 0.9, false, true);
    const s2 = mk("b", 1.0, false, false);
    expect(getEffectiveLayerGain(s1, [s1, s2])).toBe(0.9);
    expect(getEffectiveLayerGain(s2, [s1, s2])).toBe(0);

    // Multi-solo
    const m1 = mk("a", 0.7, false, true);
    const m2 = mk("b", 1.1, false, true);
    const m3 = mk("c", 1.0, false, false);
    expect(getEffectiveLayerGain(m1, [m1, m2, m3])).toBe(0.7);
    expect(getEffectiveLayerGain(m2, [m1, m2, m3])).toBe(1.1);
    expect(getEffectiveLayerGain(m3, [m1, m2, m3])).toBe(0);

    // Muted + solo precedence: muted wins -> 0
    const ms = mk("a", 0.9, true, true);
    const other = mk("b", 1.0, false, false);
    expect(getEffectiveLayerGain(ms, [ms, other])).toBe(0);
    expect(getEffectiveLayerGain(other, [ms, other])).toBe(0);
  });

  it("returns unchanged code when all layers are at unity gain and unmuted", () => {
    const code = `setcpm(120/4)\nstack(\n  // @layer drums\n  s("bd sd"),\n  // @layer bass\n  note("c2 g1").s("bass")\n)`;
    expect(compileLayersForPlayback(code)).toBe(code);
    expect(compileLayersForPlayback("")).toBe("");
  });

  it("compiles muted layers to silence and scaled layers with .postgain()", () => {
    const code = `setcpm(122/4)
stack(
  // @layer drums [vol:0.75]
  s("bd sd"),
  // @layer bass [muted]
  note("c2 g1").s("bass"),
  // @layer piano
  note("c4 e4 g4").s("piano")
)`;
    const compiled = compileLayersForPlayback(code);
    expect(compiled).toContain(`setcpm(122/4)`);
    expect(compiled).toContain(`(s("bd sd")).postgain(0.750),`);
    expect(compiled).toContain(`  silence,`);
    expect(compiled).toContain(`  note("c4 e4 g4").s("piano")`);
    expect(compiled).not.toContain(`note("c4 e4 g4").s("piano")).postgain`);
  });

  it("compiles soloed layers by silencing non-solo layers", () => {
    const code = `setcpm(120/4)
stack(
  // @layer drums
  s("bd sd"),
  // @layer sax [vol:1.20] [solo]
  note("c4 e4 g4").s("tenor_sax")
)`;
    const compiled = compileLayersForPlayback(code);
    expect(compiled).toContain(`  silence,`);
    expect(compiled).toContain(`(note("c4 e4 g4").s("tenor_sax")).postgain(1.200)`);
  });
});

describe("query & mutation helpers", () => {
  const baseCode = `setcpm(120/4)
stack(
  // @layer drums
  s("bd sd"),
  // @layer sax melody
  note("c4 e4 g4").s("tenor_sax"),
  // @layer vocal take 1
  // disco-rec:vocal begin
  s("vocal:0").loopAt(4)
  // disco-rec:vocal end
)`;

  it("findLayerByQuery matches by id, exact name, normalized name, prefix, and substring", () => {
    const layers = parseLayers(baseCode);
    expect(findLayerByQuery(layers, "sax-melody")?.id).toBe("sax-melody");
    expect(findLayerByQuery(layers, "DRUMS")?.id).toBe("drums");
    expect(findLayerByQuery(layers, "the drums track")?.id).toBe("drums");
    expect(findLayerByQuery(layers, "sax")?.id).toBe("sax-melody");
    expect(findLayerByQuery(layers, "vocal")?.id).toBe("vocal-take-1");
    expect(findLayerByQuery(layers, "melody")?.id).toBe("sax-melody");
    expect(findLayerByQuery(layers, "nonexistent")).toBeNull();
    expect(findLayerByQuery(layers, "   ")).toBeNull();
  });

  it("setLayerVolume updates and clamps volume", () => {
    const updated = setLayerVolume(baseCode, "sax", 0.6);
    const layers = parseLayers(updated);
    expect(layers.find((l) => l.id === "sax-melody")?.volume).toBe(0.6);
    expect(updated).toContain("// @layer sax melody [vol:0.60]");

    const reset = setLayerVolume(updated, "sax", 1.0);
    expect(reset).not.toContain("[vol:");
  });

  it("toggleLayerMute and toggleLayerSolo toggle or set explicit state", () => {
    const muted = toggleLayerMute(baseCode, "drums");
    expect(parseLayers(muted)[0]!.muted).toBe(true);
    const unmuted = toggleLayerMute(muted, "drums");
    expect(parseLayers(unmuted)[0]!.muted).toBe(false);
    const forcedMute = toggleLayerMute(unmuted, "drums", true);
    expect(parseLayers(forcedMute)[0]!.muted).toBe(true);

    const soloed = toggleLayerSolo(baseCode, "vocal");
    expect(parseLayers(soloed)[2]!.solo).toBe(true);
    const unsoloed = toggleLayerSolo(soloed, "vocal", false);
    expect(parseLayers(unsoloed)[2]!.solo).toBe(false);
  });

  it("renameLayer sanitizes, truncates, and deduplicates names", () => {
    const renamed = renameLayer(baseCode, "sax", "  lead [sax]\nline  ");
    expect(parseLayers(renamed)[1]!.name).toBe("lead sax line");

    const dupRenamed = renameLayer(baseCode, "sax", "drums");
    expect(parseLayers(dupRenamed)[1]!.name).toBe("drums 2");

    const longRenamed = renameLayer(
      baseCode,
      "sax",
      "this is a very long layer name that exceeds thirty two characters"
    );
    expect(parseLayers(longRenamed)[1]!.name.length).toBeLessThanOrEqual(32);
  });

  it("deleteLayer removes a layer and returns empty string when last layer is deleted", () => {
    const afterOne = deleteLayer(baseCode, "sax");
    expect(parseLayers(afterOne).map((l) => l.id)).toEqual(["drums", "vocal-take-1"]);

    const afterTwo = deleteLayer(afterOne, "vocal");
    expect(parseLayers(afterTwo).map((l) => l.id)).toEqual(["drums"]);

    const afterThree = deleteLayer(afterTwo, "drums");
    expect(afterThree).toBe("");
  });

  it("toRemoteLayerSummaries strips code and recorded metadata", () => {
    const layers = parseLayers(baseCode);
    const summaries = toRemoteLayerSummaries(layers);
    expect(summaries).toEqual([
      { id: "drums", name: "drums", volume: 1, muted: false, solo: false },
      { id: "sax-melody", name: "sax melody", volume: 1, muted: false, solo: false },
      { id: "vocal-take-1", name: "vocal take 1", volume: 1, muted: false, solo: false },
    ]);
  });
});
