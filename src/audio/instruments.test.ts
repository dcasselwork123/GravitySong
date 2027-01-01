import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  DRUM_KITS,
  INSTRUMENTS,
  POPULAR_RECORD_INSTRUMENTS,
  applyInstrument,
  buildInstrumentChain,
  buildInstrumentPromptCatalog,
  clampMidiToRange,
  clampNotePatternToInstrument,
  getAllSampleMapUrls,
  getInstrument,
  getKitBank,
  getRecordPickerInstruments,
  resolveDrumKit,
  resolveInstrument,
} from "./instruments";
import { aliasMissingBanks, registerInstrumentMaps } from "./instrumentLoader";

describe("instrument registry — natural-language resolution", () => {
  it.each([
    ["tenor sax", "tenor_sax"],
    ["saxophone", "tenor_sax"],
    ["sax", "tenor_sax"],
    ["slap bass", "slap_bass"],
    ["rhodes", "rhodes"],
    ["electric piano", "rhodes"],
    ["piano", "grand_piano"],
    ["grand piano", "grand_piano"],
    ["horns", "brass_section"],
    ["brass", "brass_section"],
    ["strings", "strings_ensemble"],
    ["cello", "cello"],
    ["flute", "flute"],
    ["marimba", "marimba"],
    ["choir", "choir_aahs"],
    ["upright bass", "upright_bass"],
    ["double bass", "upright_bass"],
    ["nylon guitar", "nylon_guitar"],
    ["classical guitar", "nylon_guitar"],
    ["electric guitar", "clean_guitar"],
    ["clean guitar", "clean_guitar"],
    ["distorted guitar", "distorted_guitar"],
    ["electric bass", "electric_bass"],
    ["bass", "electric_bass"],
    ["808", "bass_808"],
    ["808 bass", "bass_808"],
    ["brass section", "brass_section"],
    ["trumpet", "trumpet"],
    ["violin", "violin"],
    ["vibraphone", "vibraphone"],
    ["vibes", "vibraphone"],
    ["hammond", "hammond_organ"],
    ["organ", "hammond_organ"],
  ])("resolves %j -> %s", (query, expectedId) => {
    const inst = resolveInstrument(query);
    expect(inst).not.toBeNull();
    expect(inst!.id).toBe(expectedId);
  });

  it("handles punctuation, plurals, and mixed case cleanly", () => {
    expect(resolveInstrument("Tenor Saxophones")?.id).toBe("tenor_sax");
    expect(resolveInstrument("Fender Rhodes!")?.id).toBe("rhodes");
    expect(resolveInstrument("12-String Guitar")?.id).toBe("twelve_string_guitar");
  });

  it("returns null for empty or purely generic noise", () => {
    expect(resolveInstrument("")).toBeNull();
    expect(resolveInstrument("   ")).toBeNull();
    expect(resolveInstrument("something warm and clean")).toBeNull();
  });

  it("ensures all instrument ids are unique across the registry", () => {
    const ids = INSTRUMENTS.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("instrument registry — drum kit resolution", () => {
  it.each([
    ["acoustic kit", "acoustic"],
    ["real drums", "acoustic"],
    ["live drums", "acoustic"],
    ["808", "kit_808"],
    ["808 kit", "kit_808"],
    ["808 drums", "kit_808"],
    ["909", "kit_909"],
    ["TR-909", "kit_909"],
    ["jazz brushes", "jazz_brushes"],
    ["brushes", "jazz_brushes"],
    ["lofi", "lofi"],
    ["lo-fi drums", "lofi"],
  ])("resolves %j -> %s", (query, expectedId) => {
    const kit = resolveDrumKit(query);
    expect(kit).not.toBeNull();
    expect(kit!.id).toBe(expectedId);
  });

  it("substitutes closest piece when a kit omits a piece", () => {
    const jazz = resolveDrumKit("jazz brushes")!;
    // jazz_brushes maps cp -> jazz_rs (rimshot) explicitly
    expect(getKitBank(jazz, "cp")).toBe(jazz.pieces.rs);
    expect(getKitBank(jazz, "bd")).toBe(jazz.pieces.bd);
    // When a kit omits cp entirely, getKitBank falls back to sd
    const { cp: _omitCp, ...withoutCp } = jazz.pieces;
    expect(getKitBank({ ...jazz, pieces: withoutCp }, "cp")).toBe(jazz.pieces.sd);
  });
});

describe("instrument registry — octave range clamping", () => {
  it("preserves pitch class while clamping MIDI notes into range", () => {
    // Tenor sax range: [44, 76]
    const range: [number, number] = [44, 76];
    for (const midi of [24, 31, 43, 44, 60, 76, 77, 88, 108]) {
      const clamped = clampMidiToRange(midi, range);
      expect(clamped).toBeGreaterThanOrEqual(range[0]);
      expect(clamped).toBeLessThanOrEqual(range[1]);
      expect(((clamped % 12) + 12) % 12).toBe(((midi % 12) + 12) % 12);
    }
  });

  it("transposes a mini-notation phrase cleanly into instrument range", () => {
    const bass = getInstrument("electric_bass")!; // [28, 67]
    const clampedHigh = clampNotePatternToInstrument("c5 e5 g5", bass);
    expect(clampedHigh).toBe("c4 e4 g4");

    const flute = getInstrument("flute")!; // [60, 96]
    const clampedLow = clampNotePatternToInstrument("c2 e2 g2", flute);
    expect(clampedLow).toBe("c4 e4 g4");

    // Preserves mini-notation modifiers and rests
    const withMod = clampNotePatternToInstrument("c2*2 ~ g2/2", flute);
    expect(withMod).toBe("c4*2 ~ g4/2");
  });
});

describe("instrument registry — realism chain builder", () => {
  it("builds family-appropriate defaults for woodwinds and basses", () => {
    const sax = getInstrument("tenor_sax")!;
    const saxChain = buildInstrumentChain(sax);
    expect(saxChain).toContain('.s("tenor_sax")');
    expect(saxChain).toContain(".attack(0.005)");
    expect(saxChain).toContain(".release(0.16)");
    expect(saxChain).toContain(".room(0.25)");

    const bass = getInstrument("slap_bass")!;
    const bassChain = buildInstrumentChain(bass, { gainScale: 0.5 });
    expect(bassChain).toContain('.s("slap_bass")');
    expect(bassChain).toContain(".gain(0.34)");
  });

  it("applies articulation overrides and humanization when requested", () => {
    const violin = getInstrument("violin")!;
    const pizz = buildInstrumentChain(violin, { articulation: "pizzicato", humanize: true });
    expect(pizz).toContain('.s("strings_pizzicato")');
    expect(pizz).toContain(".attack(0.001)");
    expect(pizz).toContain(".velocity(rand.range(");
    expect(pizz).toContain(".nudge(rand.range(");

    const trumpet = getInstrument("trumpet")!;
    const stacc = buildInstrumentChain(trumpet, { articulation: "staccato" });
    expect(stacc).toContain('.s("trumpet_staccato")');
    expect(stacc).toContain(".clip(0.5)");
  });

  it("applyInstrument clamps notes and avoids duplicating existing controls", () => {
    const flute = getInstrument("flute")!;
    const applied = applyInstrument('note("c2 e2 g2").room(0.75)', flute);
    expect(applied).toContain('note("c4 e4 g4")');
    expect(applied).toContain('.s("flute")');
    expect(applied).toContain(".room(0.75)");
    expect(applied.match(/\.room\(/g)?.length).toBe(1);
  });
});

describe("instrument registry — sample maps, prompt catalog & picker", () => {
  it("returns unique sample map URLs for all families", () => {
    const urls = getAllSampleMapUrls();
    expect(urls.length).toBeGreaterThanOrEqual(9);
    expect(new Set(urls).size).toBe(urls.length);
    expect(urls).toContain("/samples/lib/keys/strudel.json");
    expect(urls).toContain("/samples/lib/woodwinds/strudel.json");
    expect(urls).toContain("/samples/lib/drums/strudel.json");
  });

  it("builds a compact prompt catalog including families and drum kits", () => {
    const catalog = buildInstrumentPromptCatalog();
    expect(catalog).toContain("grand_piano");
    expect(catalog).toContain("tenor_sax");
    expect(catalog).toContain("slap_bass");
    expect(catalog).toContain("strings_ensemble");
    expect(catalog).toContain("drum kits:");
    expect(catalog).toContain("acoustic=");
    expect(DRUM_KITS.length).toBeGreaterThanOrEqual(5);
  });

  it("returns top 12 popular instruments and categorized families for record picker", () => {
    const picker = getRecordPickerInstruments();
    expect(picker.popular.length).toBe(POPULAR_RECORD_INSTRUMENTS.length);
    expect(picker.popular.length).toBe(12);
    expect(picker.families.length).toBeGreaterThanOrEqual(8);
    expect(picker.families.some((f) => f.family === "drums")).toBe(false);
  });
});

describe("instrumentLoader — lazy map registration and missing-bank fallbacks", () => {
  it("continues gracefully when some family strudel.json maps are missing", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const registered: Record<string, unknown>[] = [];
    const loaded = await registerInstrumentMaps({
      samples: async (map) => {
        registered.push(map);
      },
      hasSound: () => false,
      soundAlias: () => {},
      fetchJson: async (url) => {
        if (url.includes("/keys/")) return { _base: "/samples/lib/keys/", grand_piano: {} };
        throw new Error("HTTP 404");
      },
    });
    warnSpy.mockRestore();
    expect(loaded).toEqual(["/samples/lib/keys/strudel.json"]);
    expect(registered.length).toBe(1);
  });

  it("aliases missing banks to fallback sounds without overwriting loaded banks", () => {
    const loaded = new Set(["grand_piano", "triangle", "sawtooth", "gtr", "supersaw", "sine", "perc", "bd", "sd", "hh", "808oh"]);
    const aliases = new Map<string, string>();
    aliasMissingBanks({
      samples: async () => {},
      hasSound: (name) => loaded.has(name),
      soundAlias: (orig, alias) => aliases.set(alias, orig),
    });
    expect(aliases.has("grand_piano")).toBe(false);
    expect(aliases.get("tenor_sax")).toBe("triangle");
    expect(aliases.get("slap_bass")).toBe("sawtooth");
    expect(aliases.get("acoustic_bd")).toBe("bd");
  });
});

function collectSamplePaths(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(collectSamplePaths);
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).flatMap(collectSamplePaths);
  }
  return [];
}

describe("on-disk strudel.json validation", () => {
  const libDir = resolve(process.cwd(), "public", "samples", "lib");
  const hasLib = existsSync(libDir);

  it.skipIf(!hasLib)("every mapped audio file in public/samples/lib/*/strudel.json exists and is non-empty", () => {
    const families = readdirSync(libDir, { withFileTypes: true }).filter((d) => d.isDirectory());
    let checkedManifests = 0;
    for (const fam of families) {
      const manifestPath = join(libDir, fam.name, "strudel.json");
      if (!existsSync(manifestPath)) continue;
      checkedManifests++;
      const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
      const baseDir = join(libDir, fam.name);
      for (const [bank, entry] of Object.entries(parsed)) {
        if (bank === "_base") continue;
        const relPaths = collectSamplePaths(entry);
        expect(relPaths.length, `${fam.name}/${bank} should map at least one file`).toBeGreaterThan(0);
        for (const rel of relPaths) {
          const full = join(baseDir, rel);
          expect(existsSync(full), `Missing audio file ${full}`).toBe(true);
          expect(statSync(full).size, `Empty/corrupt audio file ${full}`).toBeGreaterThan(1024);
        }
      }
    }
    expect(checkedManifests).toBeGreaterThan(0);
  });
});
