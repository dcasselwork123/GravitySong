import { describe, expect, it } from "vitest";
import {
  DRUM_KITS,
  FAMILY_LABELS,
  INSTRUMENTS,
  POPULAR_RECORD_INSTRUMENTS,
  type InstrumentFamily,
} from "../audio/instruments";
import {
  FAMILY_FILTER_OPTIONS,
  filterDrumKits,
  filterInstruments,
  formatInstrumentCount,
} from "./tabs/soundsTab";

const ALL_FAMILIES = Object.keys(FAMILY_LABELS) as InstrumentFamily[];

describe("soundsTab — catalog & filter options", () => {
  it("exposes all 166 sampled instruments and all 5 drum kits from the registry", () => {
    expect(INSTRUMENTS).toHaveLength(166);
    expect(DRUM_KITS).toHaveLength(5);
    expect(ALL_FAMILIES).toHaveLength(9);
  });

  it("includes Popular, All, and all 9 families in FAMILY_FILTER_OPTIONS", () => {
    expect(FAMILY_FILTER_OPTIONS).toHaveLength(11);
    expect(FAMILY_FILTER_OPTIONS[0]).toEqual({ id: "popular", label: "Popular" });
    expect(FAMILY_FILTER_OPTIONS[1]).toEqual({ id: "all", label: "All" });
    for (const family of ALL_FAMILIES) {
      expect(FAMILY_FILTER_OPTIONS).toContainEqual({
        id: family,
        label: FAMILY_LABELS[family],
      });
    }
  });

  it("formats instrument count badge labels cleanly", () => {
    expect(formatInstrumentCount(166)).toBe("166 instruments");
    expect(formatInstrumentCount(1)).toBe("1 instrument");
    expect(formatInstrumentCount(0)).toBe("0 instruments");
  });
});

describe("soundsTab — filterInstruments across all 166 instruments", () => {
  it("returns all 166 instruments for empty query and 'all' family", () => {
    const all = filterInstruments("", "all");
    expect(all).toHaveLength(166);
    expect(filterInstruments("   ", "all")).toHaveLength(166);
  });

  it("partitions all 166 instruments cleanly across the 9 families", () => {
    const seenIds = new Set<string>();
    for (const family of ALL_FAMILIES) {
      const group = filterInstruments("", family);
      expect(group.length).toBeGreaterThan(0);
      for (const inst of group) {
        expect(inst.family).toBe(family);
        expect(seenIds.has(inst.id)).toBe(false);
        seenIds.add(inst.id);
      }
    }
    expect(seenIds.size).toBe(166);
  });

  it("returns all popular instruments in POPULAR_RECORD_INSTRUMENTS order", () => {
    const popular = filterInstruments("", "popular");
    expect(popular.map((inst) => inst.id)).toEqual([...POPULAR_RECORD_INSTRUMENTS]);
  });

  it("filters within the popular list when a query is provided", () => {
    const popularSax = filterInstruments("SAX", "popular");
    expect(popularSax.map((inst) => inst.id)).toEqual(["tenor_sax"]);

    const popularGuitars = filterInstruments("guitar", "popular");
    expect(popularGuitars.map((inst) => inst.id)).toEqual([
      "clean_guitar",
      "nylon_guitar",
      "electric_bass",
    ]);
  });

  it("finds every single one of the 166 instruments by id, name, family, and every alias (case-insensitive)", () => {
    for (const inst of INSTRUMENTS) {
      const byId = filterInstruments(inst.id.toUpperCase(), "all");
      expect(byId.some((item) => item.id === inst.id)).toBe(true);

      const byName = filterInstruments(inst.name.toUpperCase(), "all");
      expect(byName.some((item) => item.id === inst.id)).toBe(true);

      const byFamilyKey = filterInstruments(inst.family.toUpperCase(), "all");
      expect(byFamilyKey.some((item) => item.id === inst.id)).toBe(true);

      const byFamilyLabel = filterInstruments(FAMILY_LABELS[inst.family].toLowerCase(), "all");
      expect(byFamilyLabel.some((item) => item.id === inst.id)).toBe(true);

      const withinFamily = filterInstruments(inst.name.toLowerCase(), inst.family);
      expect(withinFamily.some((item) => item.id === inst.id)).toBe(true);

      for (const alias of inst.synonyms) {
        const byAlias = filterInstruments(alias.toUpperCase(), "all");
        expect(byAlias.some((item) => item.id === inst.id)).toBe(true);
      }
    }
  });

  it("supports multi-word queries and returns empty array for non-matching queries", () => {
    const rhodes = filterInstruments("  Fender   RHODES ", "all");
    expect(rhodes.some((inst) => inst.id === "rhodes")).toBe(true);

    const kit808Kick = filterInstruments("tr-808 kick", "drums");
    expect(kit808Kick.some((inst) => inst.id === "kit808_bd")).toBe(true);

    expect(filterInstruments("nonexistent-xyz-999", "all")).toEqual([]);
    expect(filterInstruments("tenor_sax", "brass")).toEqual([]);
  });
});

describe("soundsTab — all 5 drum kits searchable/filterable", () => {
  it("returns all 5 drum kits when query is empty", () => {
    const kits = filterDrumKits("");
    expect(kits.map((k) => k.id)).toEqual([
      "acoustic",
      "kit_808",
      "kit_909",
      "jazz_brushes",
      "lofi",
    ]);
  });

  it("finds every single drum kit by id, name, and every alias (case-insensitive)", () => {
    for (const kit of DRUM_KITS) {
      expect(filterDrumKits(kit.id.toUpperCase()).some((k) => k.id === kit.id)).toBe(true);
      expect(filterDrumKits(kit.name.toUpperCase()).some((k) => k.id === kit.id)).toBe(true);

      for (const alias of kit.synonyms) {
        expect(filterDrumKits(alias.toUpperCase()).some((k) => k.id === kit.id)).toBe(true);
      }
    }
  });

  it("returns empty array when no drum kit matches", () => {
    expect(filterDrumKits("bagpipes-only-xyz")).toEqual([]);
  });
});
