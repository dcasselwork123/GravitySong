import { describe, expect, it } from "vitest";
import {
  buildSingScore,
  parseKeyScale,
  splitLyricsIntoSyllables,
  validateSingRequest,
} from "./singScore";

describe("splitLyricsIntoSyllables", () => {
  it("splits English phrases into singable syllables", () => {
    expect(splitLyricsIntoSyllables("make it happen")).toEqual(["make", "it", "hap", "pen"]);
    expect(splitLyricsIntoSyllables("forever")).toEqual(["for", "ev", "er"]);
    expect(splitLyricsIntoSyllables("tonight together")).toEqual(["to", "night", "to", "geth", "er"]);
  });

  it("strips punctuation and handles contractions and extra whitespace", () => {
    expect(splitLyricsIntoSyllables("  Don't stop, make it happen!  ")).toEqual([
      "don't",
      "stop",
      "make",
      "it",
      "hap",
      "pen",
    ]);
    expect(splitLyricsIntoSyllables("...???")).toEqual([]);
  });
});

describe("parseKeyScale", () => {
  it("parses minor and major keys with sharps and flats", () => {
    expect(parseKeyScale("D minor")).toEqual({
      rootPc: 2,
      isMinor: true,
      intervals: [0, 2, 3, 5, 7, 8, 10],
    });
    expect(parseKeyScale("Dm").rootPc).toBe(2);
    expect(parseKeyScale("Dm").isMinor).toBe(true);

    expect(parseKeyScale("A minor")).toEqual({
      rootPc: 9,
      isMinor: true,
      intervals: [0, 2, 3, 5, 7, 8, 10],
    });
    expect(parseKeyScale("Am").isMinor).toBe(true);

    expect(parseKeyScale("C major")).toEqual({
      rootPc: 0,
      isMinor: false,
      intervals: [0, 2, 4, 5, 7, 9, 11],
    });
    expect(parseKeyScale("C").isMinor).toBe(false);

    expect(parseKeyScale("F# minor")).toMatchObject({ rootPc: 6, isMinor: true });
    expect(parseKeyScale("Bb major")).toMatchObject({ rootPc: 10, isMinor: false });
  });

  it("defaults to A minor for unparseable keys", () => {
    expect(parseKeyScale("")).toMatchObject({ rootPc: 9, isMinor: true });
    expect(parseKeyScale("not a key")).toMatchObject({ rootPc: 9, isMinor: true });
  });
});

describe("buildSingScore", () => {
  it("defaults to female voice in the A4 register (MIDI 64..76) for D minor", () => {
    const score = buildSingScore({
      lyrics: "make it happen",
      key: "D minor",
      bpm: 174,
    });
    expect(score.voice).toBe("female");
    expect(score.bars).toBe(1);
    expect(score.syllables.map((s) => s.text)).toEqual(["make", "it", "hap", "pen"]);
    expect(score.syllables.map((s) => s.pitch)).toEqual([69, 72, 74, 69]);
    for (const s of score.syllables) {
      expect(s.pitch).toBeGreaterThanOrEqual(64);
      expect(s.pitch).toBeLessThanOrEqual(76);
      expect(s.durationSec).toBeCloseTo(60 / 174, 3);
    }
  });

  it("places male voice an octave lower (MIDI 52..64) for D minor", () => {
    const score = buildSingScore({
      lyrics: "make it happen",
      voice: "male",
      key: "D minor",
      bpm: 174,
    });
    expect(score.voice).toBe("male");
    expect(score.syllables.map((s) => s.pitch)).toEqual([57, 60, 62, 57]);
    for (const s of score.syllables) {
      expect(s.pitch).toBeGreaterThanOrEqual(52);
      expect(s.pitch).toBeLessThanOrEqual(64);
    }
  });

  it("stays in scale and register for A minor and C major", () => {
    const am = buildSingScore({ lyrics: "feel the night now", key: "A minor", bpm: 124 });
    const amScale = parseKeyScale("A minor");
    for (const s of am.syllables) {
      expect(s.pitch).toBeGreaterThanOrEqual(64);
      expect(s.pitch).toBeLessThanOrEqual(76);
      const rel = (((s.pitch - amScale.rootPc) % 12) + 12) % 12;
      expect(amScale.intervals).toContain(rel);
    }

    const cmaj = buildSingScore({ lyrics: "shine on me now", key: "C major", bpm: 120 });
    const cmScale = parseKeyScale("C major");
    for (const s of cmaj.syllables) {
      expect(s.pitch).toBeGreaterThanOrEqual(64);
      expect(s.pitch).toBeLessThanOrEqual(76);
      const rel = (((s.pitch - cmScale.rootPc) % 12) + 12) % 12;
      expect(cmScale.intervals).toContain(rel);
    }
  });

  it("uses 8th notes when many syllables must fit into requested bars", () => {
    const score = buildSingScore({
      lyrics: "one two three four five six",
      key: "D minor",
      bpm: 120,
      bars: 1,
    });
    expect(score.bars).toBe(1);
    expect(score.syllables).toHaveLength(6);
    // 8th note at 120 BPM = 0.25s
    expect(score.syllables[0]!.durationSec).toBeCloseTo(0.25, 3);
  });

  it("produces deterministic cacheKey for normalized identical inputs", () => {
    const a = buildSingScore({ lyrics: "Make  it  happen", voice: "female", key: "D minor", bpm: 122 });
    const b = buildSingScore({ lyrics: "make it happen", key: "d  minor", bpm: 122, bars: 1 });
    const c = buildSingScore({ lyrics: "make it happen", voice: "male", key: "D minor", bpm: 122 });
    expect(a.cacheKey).toBe(b.cacheKey);
    expect(a.cacheKey).not.toBe(c.cacheKey);
  });
});

describe("validateSingRequest", () => {
  it("accepts valid request with lyrics and builds syllables when omitted", () => {
    const res = validateSingRequest({
      lyrics: "make it happen",
      voice: "female",
      key: "D minor",
      bpm: 174,
      bars: 1,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.voice).toBe("female");
      expect(res.data.bars).toBe(1);
      expect(res.data.syllables).toHaveLength(4);
      expect(res.data.addReverb).toBe(true);
    }
  });

  it("rejects empty or overly long lyrics", () => {
    expect(validateSingRequest({ lyrics: "   ", bpm: 122 }).ok).toBe(false);
    expect(validateSingRequest({ lyrics: "a".repeat(241), bpm: 122 }).ok).toBe(false);
    expect(validateSingRequest(null).ok).toBe(false);
  });

  it("rejects invalid voice, bpm, bars, and malformed syllables", () => {
    expect(validateSingRequest({ lyrics: "hello", voice: "robot", bpm: 122 }).ok).toBe(false);
    expect(validateSingRequest({ lyrics: "hello", voice: "../female", bpm: 122 }).ok).toBe(false);
    expect(validateSingRequest({ lyrics: "hello", bpm: 10 }).ok).toBe(false);
    expect(validateSingRequest({ lyrics: "hello", bpm: 400 }).ok).toBe(false);
    expect(validateSingRequest({ lyrics: "hello", bpm: 122, bars: 0 }).ok).toBe(false);
    expect(validateSingRequest({ lyrics: "hello", bpm: 122, bars: 9 }).ok).toBe(false);
    expect(validateSingRequest({ lyrics: "hello", bpm: 122, bars: 1.5 }).ok).toBe(false);
    expect(
      validateSingRequest({
        lyrics: "hello",
        bpm: 122,
        syllables: [{ text: "hel", pitch: 200, durationSec: 0.4 }],
      }).ok
    ).toBe(false);
    expect(
      validateSingRequest({
        lyrics: "hello",
        bpm: 122,
        syllables: [],
      }).ok
    ).toBe(false);
  });
});
