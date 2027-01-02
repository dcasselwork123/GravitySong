import { describe, expect, it } from "vitest";
import { parseSingAction } from "./actions";
import { parseLayers } from "./layers";
import {
  buildSingScore,
  buildSungLayerBlock,
  formatSungLayerHeader,
  parseKeyScale,
  parseSingVoice,
  splitLyricsIntoSyllables,
  validateSingRequest,
  VOICE_TESSITURA,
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

describe("voice gender parsing", () => {
  const maleAliases = ["man", "male", "guy", "boy", "baritone", "tenor"];
  const femaleAliases = ["woman", "female", "girl", "lady", "soprano", "alto"];

  it("maps male and female aliases in parseSingVoice", () => {
    for (const alias of maleAliases) {
      expect(parseSingVoice(alias)).toBe("male");
      expect(parseSingVoice(alias.toUpperCase())).toBe("male");
    }
    for (const alias of femaleAliases) {
      expect(parseSingVoice(alias)).toBe("female");
      expect(parseSingVoice(alias.toUpperCase())).toBe("female");
    }
    expect(parseSingVoice("robot")).toBeNull();
    expect(parseSingVoice("../female")).toBeNull();
    expect(parseSingVoice("")).toBeNull();
  });

  it("maps male and female aliases in actions.ts parseSingAction", () => {
    for (const alias of maleAliases) {
      const parsed = parseSingAction({ action: "sing", lyrics: "hold on", voice: alias });
      expect(parsed?.voice).toBe("male");
    }
    for (const alias of femaleAliases) {
      const parsed = parseSingAction({ action: "sing", lyrics: "hold on", voice: alias });
      expect(parsed?.voice).toBe("female");
    }
  });

  it("maps male and female aliases in validateSingRequest", () => {
    for (const alias of maleAliases) {
      const res = validateSingRequest({ lyrics: "hold on", voice: alias, bpm: 120 });
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.data.voice).toBe("male");
    }
    for (const alias of femaleAliases) {
      const res = validateSingRequest({ lyrics: "hold on", voice: alias, bpm: 120 });
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.data.voice).toBe("female");
    }
  });
});

describe("buildSingScore", () => {
  it("defaults to female voice in comfortable tessitura (MIDI 58..74) for D minor", () => {
    const score = buildSingScore({
      lyrics: "make it happen",
      key: "D minor",
      bpm: 174,
    });
    expect(score.voice).toBe("female");
    expect(score.bars).toBe(1);
    const sung = score.syllables.filter((s) => !s.isBreath);
    expect(sung.map((s) => s.text)).toEqual(["make", "it", "hap", "pen"]);
    for (const s of sung) {
      expect(s.pitch).toBeGreaterThanOrEqual(VOICE_TESSITURA.female.min);
      expect(s.pitch).toBeLessThanOrEqual(VOICE_TESSITURA.female.max);
    }
  });

  it("places male voice in comfortable tessitura (MIDI 46..62) for D minor", () => {
    const score = buildSingScore({
      lyrics: "make it happen",
      voice: "male",
      key: "D minor",
      bpm: 174,
    });
    expect(score.voice).toBe("male");
    const sung = score.syllables.filter((s) => !s.isBreath);
    for (const s of sung) {
      expect(s.pitch).toBeGreaterThanOrEqual(VOICE_TESSITURA.male.min);
      expect(s.pitch).toBeLessThanOrEqual(VOICE_TESSITURA.male.max);
    }
  });

  it("stays in scale and comfortable tessitura for male and female across Am, C, F, G, Dm", () => {
    const keys = ["Am", "C", "F", "G", "Dm"];
    const voices = ["female", "male"] as const;

    for (const key of keys) {
      const scale = parseKeyScale(key);
      for (const voice of voices) {
        const tess = VOICE_TESSITURA[voice];
        const score = buildSingScore({
          lyrics: "mister sandman, bring me a dream",
          voice,
          key,
          bpm: 120,
        });
        const sung = score.syllables.filter((s) => !s.isBreath);
        expect(sung.length).toBeGreaterThan(0);

        let sumPitch = 0;
        for (const s of sung) {
          expect(s.pitch).toBeGreaterThanOrEqual(tess.min);
          expect(s.pitch).toBeLessThanOrEqual(tess.max);
          const rel = (((s.pitch - scale.rootPc) % 12) + 12) % 12;
          expect(scale.intervals).toContain(rel);
          sumPitch += s.pitch;
        }
        const avgPitch = sumPitch / sung.length;
        expect(avgPitch).toBeGreaterThanOrEqual(tess.sweetMin);
        expect(avgPitch).toBeLessThanOrEqual(tess.sweetMax);
      }
    }
  });

  it("keeps female 'mister sandman' in C major comfortable and unstrained", () => {
    const score = buildSingScore({
      lyrics: "mister sandman",
      voice: "female",
      key: "C major",
      bpm: 120,
    });
    const sung = score.syllables.filter((s) => !s.isBreath);
    const maxPitch = Math.max(...sung.map((s) => s.pitch));
    expect(maxPitch).toBeLessThanOrEqual(VOICE_TESSITURA.female.sweetMax);
    expect(maxPitch).toBeLessThan(71); // below B4 strain
  });

  it("lengthens stressed and phrase-final syllables while shortening unstressed function words", () => {
    const score = buildSingScore({
      lyrics: "shine on me now",
      key: "A minor",
      bpm: 120,
    });
    const sung = score.syllables.filter((s) => !s.isBreath);
    const shine = sung.find((s) => s.word === "shine")!;
    const on = sung.find((s) => s.word === "on")!;
    const me = sung.find((s) => s.word === "me")!;
    const nowParts = sung.filter((s) => s.word === "now");
    const nowTotalDur = nowParts.reduce((acc, s) => acc + s.durationSec, 0);

    expect(on.stress).toBe(0);
    expect(me.stress).toBe(0);
    expect(shine.stress).toBeGreaterThanOrEqual(1);
    expect(shine.durationSec).toBeGreaterThan(on.durationSec);
    expect(shine.durationSec).toBeGreaterThan(me.durationSec);
    expect(nowTotalDur).toBeGreaterThan(shine.durationSec);
  });

  it("sets vibrato hint on held stressed notes >= 0.35s and 0 on short or unstressed notes", () => {
    const score = buildSingScore({
      lyrics: "shine on me now",
      key: "A minor",
      bpm: 110,
    });
    for (const s of score.syllables) {
      expect(s.vibrato).toBeDefined();
      expect(s.vibrato!).toBeGreaterThanOrEqual(0);
      expect(s.vibrato!).toBeLessThanOrEqual(1);
      if (s.isBreath || s.stress === 0 || s.durationSec < 0.35) {
        expect(s.vibrato).toBe(0);
      } else {
        expect(s.vibrato!).toBeGreaterThan(0);
      }
    }
    expect(score.syllables.some((s) => (s.vibrato ?? 0) > 0)).toBe(true);
  });

  it("inserts breath pauses at comma/clause boundaries and on long 6+ syllable lines", () => {
    const commaScore = buildSingScore({
      lyrics: "don't stop, make it happen",
      key: "D minor",
      bpm: 120,
    });
    const commaBreaths = commaScore.syllables.filter((s) => s.isBreath);
    expect(commaBreaths.length).toBeGreaterThanOrEqual(1);
    for (const b of commaBreaths) {
      expect(b.text).toBe("<SP>");
      expect(b.pitch).toBe(0);
      expect(b.noteType).toBe(1);
      expect(b.durationSec).toBeGreaterThanOrEqual(0.14);
      expect(b.durationSec).toBeLessThanOrEqual(0.24);
    }

    const longUnpunctuated = buildSingScore({
      lyrics: "dance in the neon light until the morning comes",
      key: "A minor",
      bpm: 120,
    });
    const longBreaths = longUnpunctuated.syllables.filter((s) => s.isBreath);
    expect(longBreaths.length).toBeGreaterThanOrEqual(1);
    for (const b of longBreaths) {
      expect(b.text).toBe("<SP>");
      expect(b.pitch).toBe(0);
      expect(b.noteType).toBe(1);
      expect(b.durationSec).toBeGreaterThanOrEqual(0.14);
      expect(b.durationSec).toBeLessThanOrEqual(0.24);
    }

    // Short 4-syllable hook without punctuation should not insert a breath
    const shortScore = buildSingScore({
      lyrics: "make it happen",
      key: "D minor",
      bpm: 124,
    });
    expect(shortScore.syllables.filter((s) => s.isBreath)).toHaveLength(0);
  });

  it("adds melisma/slur (noteType: 3) on held expressive phrase endings", () => {
    const score = buildSingScore({
      lyrics: "shine on me now",
      key: "C major",
      bpm: 110,
    });
    const slurs = score.syllables.filter((s) => s.noteType === 3);
    expect(slurs.length).toBeGreaterThanOrEqual(1);
    for (const slur of slurs) {
      expect(slur.isBreath).toBe(false);
      expect(slur.pitch).toBeGreaterThanOrEqual(VOICE_TESSITURA.female.min);
      expect(slur.pitch).toBeLessThanOrEqual(VOICE_TESSITURA.female.max);
    }
  });

  it("preserves original word, wordSyllableIndex, and wordSyllableCount metadata", () => {
    const score = buildSingScore({
      lyrics: "forever together tonight",
      key: "A minor",
      bpm: 124,
    });
    const sung = score.syllables.filter((s) => !s.isBreath && s.noteType !== 3);
    const foreverSyls = sung.filter((s) => s.word === "forever");
    expect(foreverSyls.map((s) => s.text)).toEqual(["for", "ev", "er"]);
    expect(foreverSyls.map((s) => s.wordSyllableIndex)).toEqual([0, 1, 2]);
    expect(foreverSyls.every((s) => s.wordSyllableCount === 3)).toBe(true);

    const togetherSyls = sung.filter((s) => s.word === "together");
    expect(togetherSyls.map((s) => s.text)).toEqual(["to", "geth", "er"]);
    expect(togetherSyls.map((s) => s.wordSyllableIndex)).toEqual([0, 1, 2]);
    expect(togetherSyls.every((s) => s.wordSyllableCount === 3)).toBe(true);

    const tonightSyls = sung.filter((s) => s.word === "tonight");
    expect(tonightSyls.map((s) => s.text)).toEqual(["to", "night"]);
    expect(tonightSyls.map((s) => s.wordSyllableIndex)).toEqual([0, 1]);
    expect(tonightSyls.every((s) => s.wordSyllableCount === 2)).toBe(true);
  });

  it("fits many syllables cleanly within requested bar count", () => {
    const score = buildSingScore({
      lyrics: "one two three four five six",
      key: "D minor",
      bpm: 120,
      bars: 1,
    });
    expect(score.bars).toBe(1);
    const totalSec = score.syllables.reduce((acc, s) => acc + s.durationSec, 0);
    // 1 bar at 120 BPM = 2.0s
    expect(totalSec).toBeLessThanOrEqual(2.05);
    expect(score.syllables.filter((s) => s.isBreath).length).toBeGreaterThanOrEqual(1);
  });

  it("produces deterministic v2 cacheKey for normalized identical inputs and differentiates style", () => {
    const a = buildSingScore({ lyrics: "Make  it  happen", voice: "female", key: "D minor", bpm: 122 });
    const b = buildSingScore({ lyrics: "make it happen", key: "d  minor", bpm: 122, bars: 1, style: "pop" });
    const c = buildSingScore({ lyrics: "make it happen", voice: "male", key: "D minor", bpm: 122 });
    const d = buildSingScore({ lyrics: "make it happen", voice: "female", key: "D minor", bpm: 122, style: "rock" });
    expect(a.cacheKey.startsWith("sing-v3|")).toBe(true);
    expect(a.cacheKey).toBe(b.cacheKey);
    expect(a.cacheKey).not.toBe(c.cacheKey);
    expect(a.cacheKey).not.toBe(d.cacheKey);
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
      expect(res.data.syllables.filter((s) => !s.isBreath)).toHaveLength(4);
      expect(res.data.addReverb).toBe(true);
      expect(res.data.style).toBe("pop");
    }
    const styled = validateSingRequest({
      lyrics: "make it happen",
      style: "Rock",
      bpm: 120,
    });
    expect(styled.ok).toBe(true);
    if (styled.ok) {
      expect(styled.data.style).toBe("rock");
    }
    expect(validateSingRequest({ lyrics: "make it happen", style: "invalid-style", bpm: 120 }).ok).toBe(false);
  });

  it("accepts custom syllables with breath items and optional expressive metadata", () => {
    const res = validateSingRequest({
      lyrics: "hold on, dream",
      voice: "tenor",
      bpm: 120,
      syllables: [
        {
          text: "hold",
          pitch: 55,
          durationSec: 0.45,
          word: "hold",
          wordSyllableIndex: 0,
          wordSyllableCount: 1,
          stress: 1,
          noteType: 2,
          isBreath: false,
          vibrato: 0.4,
        },
        {
          text: "<SP>",
          pitch: 0,
          durationSec: 0.18,
          noteType: 1,
          isBreath: true,
          stress: 0,
          vibrato: 0,
        },
        {
          text: "dream",
          pitch: 57,
          durationSec: 0.5,
          word: "dream",
          wordSyllableIndex: 0,
          wordSyllableCount: 1,
          stress: 2,
          noteType: 3,
          isBreath: false,
          vibrato: 0.65,
        },
      ],
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.voice).toBe("male");
      expect(res.data.syllables).toHaveLength(3);
      expect(res.data.syllables[1]).toMatchObject({
        text: "<SP>",
        pitch: 0,
        noteType: 1,
        isBreath: true,
      });
      expect(res.data.syllables[2]).toMatchObject({
        word: "dream",
        noteType: 3,
        vibrato: 0.65,
      });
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

describe("sung vocal layer headers", () => {
  it("formats // @layer vocals headers and round-trips with parseLayers", () => {
    expect(formatSungLayerHeader(1)).toBe("// @layer vocals");
    expect(formatSungLayerHeader(2)).toBe("// @layer vocals 2");

    const block = buildSungLayerBlock(0, 2, 1);
    expect(block).toContain("// @layer vocals\n// disco-rec:sung-1 begin");
    expect(block).toContain('s("sung:0").loopAt(2).gain(0.95).room(0.2)');

    const layers = parseLayers(`setcpm(80/4)\n${block}`);
    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({
      id: "vocals",
      name: "vocals",
      isRecorded: true,
      recordedKind: "vocal",
    });
  });
});
