/**
 * Pure TypeScript singing score builder, English lyric syllabifier,
 * key/scale parser, and request validator for local SoulX-Singer synthesis.
 * Zero Node/browser globals so Vitest and Vite middleware can share it directly.
 */

export type SingVoice = "female" | "male";

export interface SingSyllable {
  text: string;
  pitch: number;
  durationSec: number;
  phoneme?: string;
}

export interface SingScoreInput {
  lyrics: string;
  voice?: SingVoice;
  key: string;
  bpm: number;
  bars?: number;
}

export interface SingScore {
  lyrics: string;
  voice: SingVoice;
  key: string;
  bpm: number;
  bars: number;
  syllables: SingSyllable[];
  cacheKey: string;
}

export interface ParsedKeyScale {
  rootPc: number;
  isMinor: boolean;
  intervals: number[];
}

export interface ValidatedSingRequest {
  lyrics: string;
  voice: SingVoice;
  key: string;
  bpm: number;
  bars: number;
  syllables: SingSyllable[];
  addReverb: boolean;
  cacheKey: string;
}

export type ValidateSingResult =
  | { ok: true; data: ValidatedSingRequest }
  | { ok: false; error: string };

const MAJOR_INTERVALS = [0, 2, 4, 5, 7, 9, 11];
const MINOR_INTERVALS = [0, 2, 3, 5, 7, 8, 10];

const KEY_ROOT_PCS: Record<string, number> = {
  c: 0,
  "c#": 1,
  cs: 1,
  db: 1,
  d: 2,
  "d#": 3,
  ds: 3,
  eb: 3,
  e: 4,
  fb: 4,
  "e#": 5,
  f: 5,
  "f#": 6,
  fs: 6,
  gb: 6,
  g: 7,
  "g#": 8,
  gs: 8,
  ab: 8,
  a: 9,
  "a#": 10,
  as: 10,
  bb: 10,
  b: 11,
  cb: 11,
  "b#": 0,
};

const SYLLABLE_DICT: Record<string, string[]> = {
  happen: ["hap", "pen"],
  happening: ["hap", "pen", "ing"],
  forever: ["for", "ev", "er"],
  together: ["to", "geth", "er"],
  tonight: ["to", "night"],
  tomorrow: ["to", "mor", "row"],
  today: ["to", "day"],
  every: ["ev", "ery"],
  everything: ["ev", "ery", "thing"],
  everyone: ["ev", "ery", "one"],
  everybody: ["ev", "ery", "bo", "dy"],
  never: ["nev", "er"],
  ever: ["ev", "er"],
  over: ["o", "ver"],
  under: ["un", "der"],
  baby: ["ba", "by"],
  body: ["bo", "dy"],
  party: ["par", "ty"],
  music: ["mu", "sic"],
  rhythm: ["rhy", "thm"],
  feeling: ["feel", "ing"],
  dancing: ["dan", "cing"],
  moving: ["mov", "ing"],
  living: ["liv", "ing"],
  loving: ["lov", "ing"],
  shining: ["shi", "ning"],
  electric: ["e", "lec", "tric"],
  midnight: ["mid", "night"],
  sunshine: ["sun", "shine"],
  heartbeat: ["heart", "beat"],
  away: ["a", "way"],
  alive: ["a", "live"],
  alone: ["a", "lone"],
  around: ["a", "round"],
  again: ["a", "gain"],
  heaven: ["hea", "ven"],
  people: ["peo", "ple"],
  little: ["lit", "tle"],
  beautiful: ["beau", "ti", "ful"],
  wonderful: ["won", "der", "ful"],
  remember: ["re", "mem", "ber"],
  believe: ["be", "lieve"],
  control: ["con", "trol"],
  higher: ["high", "er"],
  fire: ["fi", "re"],
  desire: ["de", "si", "re"],
  energy: ["en", "er", "gy"],
  melody: ["mel", "o", "dy"],
  paradise: ["par", "a", "dise"],
  ready: ["rea", "dy"],
  steady: ["stea", "dy"],
  disco: ["dis", "co"],
  stereo: ["ste", "re", "o"],
  radio: ["ra", "di", "o"],
  neon: ["ne", "on"],
  shadow: ["sha", "dow"],
  summer: ["sum", "mer"],
  winter: ["win", "ter"],
  whisper: ["whis", "per"],
  thunder: ["thun", "der"],
  magic: ["ma", "gic"],
  cosmic: ["cos", "mic"],
  waiting: ["wait", "ing"],
  falling: ["fall", "ing"],
  calling: ["call", "ing"],
  running: ["run", "ning"],
  coming: ["com", "ing"],
  going: ["go", "ing"],
  holding: ["hold", "ing"],
  burning: ["burn", "ing"],
  turning: ["turn", "ing"],
  flying: ["fly", "ing"],
  crying: ["cry", "ing"],
  trying: ["try", "ing"],
};

const ONSET_CLUSTERS = new Set([
  "bl", "br", "ch", "cl", "cr", "dr", "fl", "fr", "gh", "gl", "gr",
  "ph", "pl", "pr", "sc", "sh", "sk", "sl", "sm", "sn", "sp", "st",
  "sw", "th", "tr", "tw", "wh", "wr",
]);

function isVowelChar(ch: string): boolean {
  return "aeiouy".includes(ch);
}

function syllabifyWord(word: string): string[] {
  const clean = word.toLowerCase().replace(/^'+|'+$/g, "");
  if (!clean) return [];

  // Dictionary lookup first
  const dictHit = SYLLABLE_DICT[clean];
  if (dictHit) return [...dictHit];

  // Contractions like don't, I'm, we're, can't, let's -> keep as single syllable if short
  if (clean.includes("'") && clean.length <= 6) {
    return [clean];
  }

  if (clean.length <= 3) {
    return [clean];
  }

  // Find vowel groups
  const groups: Array<{ start: number; end: number }> = [];
  let i = 0;
  while (i < clean.length) {
    if (isVowelChar(clean[i]!)) {
      const start = i;
      while (i < clean.length && isVowelChar(clean[i]!)) i += 1;
      groups.push({ start, end: i });
    } else {
      i += 1;
    }
  }

  if (groups.length <= 1) {
    return [clean];
  }

  // Drop trailing silent 'e' group unless it's consonant + "le" (e.g. "table", "simple")
  const lastGroup = groups[groups.length - 1]!;
  if (
    groups.length > 1 &&
    lastGroup.end === clean.length &&
    clean.slice(lastGroup.start, lastGroup.end) === "e"
  ) {
    const beforeE = clean[lastGroup.start - 1] ?? "";
    const beforeBeforeE = clean[lastGroup.start - 2] ?? "";
    const isConsonantLe =
      beforeE === "l" &&
      beforeBeforeE !== "" &&
      !isVowelChar(beforeBeforeE);
    if (!isConsonantLe) {
      groups.pop();
    }
  }

  if (groups.length <= 1) {
    return [clean];
  }

  const parts: string[] = [];
  let cursor = 0;
  for (let g = 0; g < groups.length - 1; g += 1) {
    const curr = groups[g]!;
    const next = groups[g + 1]!;
    const consStart = curr.end;
    const consEnd = next.start;
    const consLen = consEnd - consStart;

    let splitAt: number;
    if (consLen === 0) {
      splitAt = consStart;
    } else if (consLen === 1) {
      // Single consonant usually starts the next syllable (V-CV)
      splitAt = consStart;
    } else if (consLen === 2) {
      const pair = clean.slice(consStart, consEnd);
      splitAt = ONSET_CLUSTERS.has(pair) ? consStart : consStart + 1;
    } else {
      const lastTwo = clean.slice(consEnd - 2, consEnd);
      splitAt = ONSET_CLUSTERS.has(lastTwo) ? consEnd - 2 : consStart + 1;
    }

    const piece = clean.slice(cursor, splitAt);
    if (piece) parts.push(piece);
    cursor = splitAt;
  }

  const tail = clean.slice(cursor);
  if (tail) parts.push(tail);
  return parts.length > 0 ? parts : [clean];
}

/**
 * Splits English lyrics into singable syllables.
 * Strips punctuation, handles whitespace/hyphens/contractions.
 */
export function splitLyricsIntoSyllables(lyrics: string): string[] {
  if (!lyrics || typeof lyrics !== "string") return [];
  const normalized = lyrics
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/-/g, " ")
    .replace(/[^a-zA-Z'\s]/g, " ")
    .trim();
  if (!normalized) return [];

  const words = normalized.split(/\s+/).filter(Boolean);
  const syllables: string[] = [];
  for (const word of words) {
    syllables.push(...syllabifyWord(word));
  }
  return syllables;
}

/**
 * Parses a key signature string like "D minor", "Dm", "A minor", "C major",
 * "C", "F# minor", "Bb major". Defaults to A minor if unparseable.
 */
export function parseKeyScale(key: string): ParsedKeyScale {
  if (!key || typeof key !== "string") {
    return { rootPc: 9, isMinor: true, intervals: [...MINOR_INTERVALS] };
  }
  const trimmed = key.trim();
  const m = trimmed.match(/^([A-Ga-g][#bs]?)(?:\s*(.*))?$/);
  if (!m) {
    return { rootPc: 9, isMinor: true, intervals: [...MINOR_INTERVALS] };
  }

  const rootToken = m[1]!.toLowerCase();
  const rootPc = KEY_ROOT_PCS[rootToken];
  if (rootPc === undefined) {
    return { rootPc: 9, isMinor: true, intervals: [...MINOR_INTERVALS] };
  }

  const rest = (m[2] ?? "").trim().toLowerCase();
  let isMinor = false;
  if (!rest) {
    isMinor = false;
  } else if (/^(?:m(?!aj)|min|minor|aeolian|dorian|phrygian)\b/.test(rest)) {
    isMinor = true;
  } else if (/^(?:maj|major|ionian|mixolydian|lydian)\b/.test(rest)) {
    isMinor = false;
  } else {
    isMinor = rest.startsWith("m");
  }

  return {
    rootPc,
    isMinor,
    intervals: isMinor ? [...MINOR_INTERVALS] : [...MAJOR_INTERVALS],
  };
}

/**
 * Chooses a tonic MIDI note so the melody contour (5th..octave above tonic)
 * lands naturally in the female (MIDI 64..76) or male (MIDI 52..64) register.
 */
function pickBaseTonicMidi(rootPc: number, voice: SingVoice): number {
  const targetFifth = voice === "male" ? 57 : 69; // A3 for male, A4 for female
  const targetTonic = targetFifth - 7;
  // Find octave n where (n * 12 + rootPc) is closest to targetTonic
  let best = 48 + rootPc;
  let bestDist = Infinity;
  for (let oct = 2; oct <= 6; oct += 1) {
    const candidate = oct * 12 + rootPc;
    const dist = Math.abs(candidate - targetTonic);
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

const MINOR_CONTOUR = [7, 10, 12, 7, 10, 12, 10, 7];
const MAJOR_CONTOUR = [7, 9, 12, 7, 9, 12, 11, 12];

function clampBpm(bpm: number): number {
  if (!Number.isFinite(bpm)) return 122;
  return Math.min(240, Math.max(40, bpm));
}

function clampBars(bars: number): number {
  if (!Number.isFinite(bars)) return 1;
  return Math.min(8, Math.max(1, Math.round(bars)));
}

/**
 * Builds a deterministic cache key from normalized singing parameters.
 */
export function buildSingCacheKey(params: {
  lyrics: string;
  voice: SingVoice;
  key: string;
  bpm: number;
  bars: number;
}): string {
  const normLyrics = params.lyrics.trim().toLowerCase().replace(/\s+/g, " ");
  const normKey = params.key.trim().toLowerCase().replace(/\s+/g, " ");
  const normBpm = Math.round(clampBpm(params.bpm) * 10) / 10;
  const normBars = clampBars(params.bars);
  return `sing|${params.voice}|${normKey}|${normBpm}|${normBars}|${normLyrics}`;
}

/**
 * Builds a musical singing score (syllables with pitches and beat-locked durations)
 * from English lyrics, voice, key, BPM, and optional bar count.
 */
export function buildSingScore(input: SingScoreInput): SingScore {
  const voice: SingVoice = input.voice === "male" ? "male" : "female";
  const bpm = clampBpm(input.bpm);
  const scale = parseKeyScale(input.key);
  const rawSyllables = splitLyricsIntoSyllables(input.lyrics);
  const sylTexts = rawSyllables.length > 0 ? rawSyllables : ["la"];

  const beatSec = 60 / bpm;
  let bars: number;
  let beatsPerSyllable: number;

  if (input.bars !== undefined && Number.isFinite(input.bars)) {
    bars = clampBars(input.bars);
    const totalBeats = bars * 4;
    if (sylTexts.length <= totalBeats) {
      beatsPerSyllable = 1; // 1 quarter-note beat per syllable
    } else if (sylTexts.length <= totalBeats * 2) {
      beatsPerSyllable = 0.5; // 8th notes to fit inside requested bars
    } else {
      beatsPerSyllable = Math.max(0.25, totalBeats / sylTexts.length);
    }
  } else {
    // Auto-compute bars: 1 beat per syllable by default; if > 32 syllables (8 bars), use 8th notes
    if (sylTexts.length <= 32) {
      beatsPerSyllable = 1;
      bars = clampBars(Math.ceil(sylTexts.length / 4));
    } else {
      beatsPerSyllable = 0.5;
      bars = clampBars(Math.ceil((sylTexts.length * 0.5) / 4));
    }
  }

  const durationSec = Number((beatsPerSyllable * beatSec).toFixed(4));
  const baseTonic = pickBaseTonicMidi(scale.rootPc, voice);
  const contour = scale.isMinor ? MINOR_CONTOUR : MAJOR_CONTOUR;
  const minPitch = voice === "male" ? 52 : 64;
  const maxPitch = voice === "male" ? 64 : 76;

  const syllables: SingSyllable[] = sylTexts.map((text, idx) => {
    const semitoneOffset = contour[idx % contour.length]!;
    let pitch = baseTonic + semitoneOffset;
    while (pitch < minPitch) pitch += 12;
    while (pitch > maxPitch) pitch -= 12;
    return {
      text,
      pitch,
      durationSec,
    };
  });

  const normalizedLyrics = input.lyrics.trim();
  const normalizedKey = input.key.trim() || "A minor";
  const cacheKey = buildSingCacheKey({
    lyrics: normalizedLyrics,
    voice,
    key: normalizedKey,
    bpm,
    bars,
  });

  return {
    lyrics: normalizedLyrics,
    voice,
    key: normalizedKey,
    bpm,
    bars,
    syllables,
    cacheKey,
  };
}

/**
 * Pure request validator shared between Vite /api/sing middleware and Vitest tests.
 * Rejects empty/too-long lyrics, invalid voice, bad bpm/bars, or malformed syllables.
 */
export function validateSingRequest(body: unknown): ValidateSingResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }
  const obj = body as Record<string, unknown>;

  if (typeof obj.lyrics !== "string") {
    return { ok: false, error: "Missing or invalid lyrics string" };
  }
  const lyrics = obj.lyrics.trim();
  if (!lyrics) {
    return { ok: false, error: "Lyrics cannot be empty" };
  }
  if (lyrics.length > 240) {
    return { ok: false, error: "Lyrics too long (max 240 characters)" };
  }

  let voice: SingVoice = "female";
  if (obj.voice !== undefined) {
    if (obj.voice !== "female" && obj.voice !== "male") {
      return { ok: false, error: 'Invalid voice (expected "female" or "male")' };
    }
    voice = obj.voice;
  }

  let bpm = 122;
  if (obj.bpm !== undefined) {
    if (typeof obj.bpm !== "number" || !Number.isFinite(obj.bpm) || obj.bpm < 40 || obj.bpm > 240) {
      return { ok: false, error: "Invalid bpm (expected number between 40 and 240)" };
    }
    bpm = obj.bpm;
  }

  let bars: number | undefined;
  if (obj.bars !== undefined) {
    if (
      typeof obj.bars !== "number" ||
      !Number.isFinite(obj.bars) ||
      !Number.isInteger(obj.bars) ||
      obj.bars < 1 ||
      obj.bars > 8
    ) {
      return { ok: false, error: "Invalid bars (expected integer between 1 and 8)" };
    }
    bars = obj.bars;
  }

  let key = "A minor";
  if (obj.key !== undefined) {
    if (typeof obj.key !== "string" || obj.key.trim().length === 0 || obj.key.length > 32) {
      return { ok: false, error: "Invalid key string" };
    }
    key = obj.key.trim();
  }

  let addReverb = true;
  if (obj.addReverb !== undefined) {
    if (typeof obj.addReverb !== "boolean") {
      return { ok: false, error: "Invalid addReverb (expected boolean)" };
    }
    addReverb = obj.addReverb;
  }

  let syllables: SingSyllable[];
  let resolvedBars: number;

  if (obj.syllables !== undefined) {
    if (!Array.isArray(obj.syllables) || obj.syllables.length === 0 || obj.syllables.length > 64) {
      return { ok: false, error: "Invalid syllables (expected non-empty array of 1..64 items)" };
    }
    const validated: SingSyllable[] = [];
    for (let i = 0; i < obj.syllables.length; i += 1) {
      const item = obj.syllables[i];
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return { ok: false, error: `Invalid syllable at index ${i}` };
      }
      const s = item as Record<string, unknown>;
      if (typeof s.text !== "string" || !s.text.trim() || s.text.length > 48) {
        return { ok: false, error: `Invalid syllable text at index ${i}` };
      }
      if (typeof s.pitch !== "number" || !Number.isFinite(s.pitch) || s.pitch < 36 || s.pitch > 88) {
        return { ok: false, error: `Invalid syllable pitch at index ${i} (expected 36..88)` };
      }
      if (
        typeof s.durationSec !== "number" ||
        !Number.isFinite(s.durationSec) ||
        s.durationSec < 0.05 ||
        s.durationSec > 8
      ) {
        return { ok: false, error: `Invalid syllable durationSec at index ${i} (expected 0.05..8)` };
      }
      if (s.phoneme !== undefined && (typeof s.phoneme !== "string" || s.phoneme.length > 64)) {
        return { ok: false, error: `Invalid syllable phoneme at index ${i}` };
      }
      validated.push({
        text: s.text.trim(),
        pitch: Math.round(s.pitch),
        durationSec: s.durationSec,
        ...(s.phoneme !== undefined ? { phoneme: s.phoneme.trim() } : {}),
      });
    }
    syllables = validated;
    resolvedBars = bars ?? clampBars(Math.ceil(validated.length / 4));
  } else {
    const score = buildSingScore({ lyrics, voice, key, bpm, bars });
    syllables = score.syllables;
    resolvedBars = score.bars;
  }

  const cacheKey = buildSingCacheKey({
    lyrics,
    voice,
    key,
    bpm,
    bars: resolvedBars,
  });

  return {
    ok: true,
    data: {
      lyrics,
      voice,
      key,
      bpm,
      bars: resolvedBars,
      syllables,
      addReverb,
      cacheKey,
    },
  };
}
