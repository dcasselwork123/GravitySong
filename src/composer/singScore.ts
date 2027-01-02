/**
 * Pure TypeScript singing score builder, English lyric syllabifier,
 * key/scale parser, and request validator for local SoulX-Singer synthesis.
 * Zero Node/browser globals so Vitest and Vite middleware can share it directly.
 */

export type SingVoice = "female" | "male";
export type SingStyle = "pop" | "intimate" | "warm" | "rock" | "dry";

const VALID_SING_STYLES = new Set<SingStyle>(["pop", "intimate", "warm", "rock", "dry"]);

export interface SingSyllable {
  text: string;
  pitch: number;
  durationSec: number;
  phoneme?: string;
  word?: string;
  wordSyllableIndex?: number;
  wordSyllableCount?: number;
  stress?: 0 | 1 | 2;
  noteType?: 1 | 2 | 3;
  isBreath?: boolean;
  vibrato?: number;
}

export interface SingScoreInput {
  lyrics: string;
  voice?: SingVoice;
  key: string;
  bpm: number;
  bars?: number;
  style?: SingStyle;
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
  style: SingStyle;
  cacheKey: string;
}

export type ValidateSingResult =
  | { ok: true; data: ValidatedSingRequest }
  | { ok: false; error: string };

export const VOICE_TESSITURA = {
  female: { min: 58, max: 74, sweetMin: 62, sweetMax: 71 },
  male: { min: 46, max: 62, sweetMin: 50, sweetMax: 59 },
} as const;

const MALE_VOICE_ALIASES = new Set([
  "man",
  "male",
  "guy",
  "boy",
  "baritone",
  "tenor",
]);

const FEMALE_VOICE_ALIASES = new Set([
  "woman",
  "female",
  "girl",
  "lady",
  "soprano",
  "alto",
]);

const CLEAN_VOICE_RE = /^[a-z]+(?:[\s-]+[a-z]+)*$/i;

/**
 * Parses a voice gender/register string into "female" or "male".
 * Returns null for unrecognized or unsafe values (e.g. path traversal).
 */
export function parseSingVoice(raw: unknown): SingVoice | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || !CLEAN_VOICE_RE.test(trimmed)) return null;

  if (FEMALE_VOICE_ALIASES.has(trimmed)) return "female";
  if (MALE_VOICE_ALIASES.has(trimmed)) return "male";

  const tokens = trimmed.split(/[\s-]+/).filter(Boolean);
  let hasFemale = false;
  let hasMale = false;
  for (const tok of tokens) {
    if (FEMALE_VOICE_ALIASES.has(tok)) hasFemale = true;
    if (MALE_VOICE_ALIASES.has(tok)) hasMale = true;
  }
  if (hasFemale && !hasMale) return "female";
  if (hasMale && !hasFemale) return "male";
  return null;
}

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
  mister: ["mis", "ter"],
  sandman: ["sand", "man"],
};

/** Primary stressed syllable index for multi-syllable words that are not initial-stressed. */
const PRIMARY_STRESS_INDEX: Record<string, number> = {
  forever: 1,
  together: 1,
  tonight: 1,
  tomorrow: 1,
  today: 1,
  electric: 1,
  away: 1,
  alive: 1,
  alone: 1,
  around: 1,
  again: 1,
  remember: 1,
  believe: 1,
  control: 1,
  desire: 1,
  about: 1,
  above: 1,
  across: 1,
  ahead: 1,
  along: 1,
  among: 1,
  before: 1,
  behind: 1,
  below: 1,
  beneath: 1,
  beside: 1,
  between: 1,
  beyond: 1,
  because: 1,
  become: 1,
  begin: 1,
  forget: 1,
  forgive: 1,
  inside: 1,
  outside: 1,
  without: 1,
  within: 1,
  until: 1,
  upon: 1,
};

/** Common English unstressed function words (sung lighter and shorter). */
const UNSTRESSED_WORDS = new Set([
  "a",
  "an",
  "the",
  "to",
  "in",
  "of",
  "on",
  "at",
  "by",
  "for",
  "from",
  "with",
  "me",
  "my",
  "it",
  "its",
  "is",
  "am",
  "are",
  "was",
  "be",
  "and",
  "or",
  "but",
  "so",
  "as",
  "if",
  "that",
  "this",
  "us",
  "we",
  "he",
  "she",
  "they",
  "them",
  "you",
  "your",
  "her",
  "his",
  "our",
  "up",
  "out",
  "off",
]);

/** Preferred words to breathe right before when splitting long unpunctuated lines. */
const CLAUSE_BREAK_WORDS = new Set([
  "and",
  "but",
  "or",
  "so",
  "when",
  "while",
  "where",
  "then",
  "that",
  "because",
  "cause",
  "until",
  "before",
  "after",
  "if",
  "though",
]);

const UNSTRESSED_PREFIX_RE = /^(?:a|be|con|de|e|for|re|to|un)$/;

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
  style?: SingStyle;
}): string {
  const normLyrics = params.lyrics.trim().toLowerCase().replace(/\s+/g, " ");
  const normKey = params.key.trim().toLowerCase().replace(/\s+/g, " ");
  const normBpm = Math.round(clampBpm(params.bpm) * 10) / 10;
  const normBars = clampBars(params.bars);
  const normStyle = params.style && VALID_SING_STYLES.has(params.style) ? params.style : "pop";
  return `sing-v3|${params.voice}|${normStyle}|${normKey}|${normBpm}|${normBars}|${normLyrics}`;
}

interface WordToken {
  word: string;
  syllables: string[];
  punctBreakAfter: boolean;
}

interface DraftSyllable {
  text: string;
  word: string;
  wordSyllableIndex: number;
  wordSyllableCount: number;
  stress: 0 | 1 | 2;
  isFunctionWord: boolean;
  isPhraseFinal: boolean;
  isLineFinal: boolean;
}

function tokenizeLyricsWithClauses(lyrics: string): WordToken[] {
  if (!lyrics || typeof lyrics !== "string") return [];
  const normalized = lyrics
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\r\n]+/g, " , ")
    .replace(/[—–]/g, " , ")
    .replace(/-/g, " ")
    .trim();
  if (!normalized) return [];

  const rawTokens = normalized.split(/\s+/).filter(Boolean);
  const words: WordToken[] = [];

  for (const raw of rawTokens) {
    const hasBreakPunct = /[,;:.!?]$/.test(raw);
    const cleaned = raw.replace(/[^a-zA-Z']/g, "").toLowerCase().replace(/^'+|'+$/g, "");
    if (!cleaned) {
      // Standalone punctuation mark attaches a break to the previous word
      if (/[,;:.!?]/.test(raw) && words.length > 0) {
        words[words.length - 1]!.punctBreakAfter = true;
      }
      continue;
    }
    const syls = syllabifyWord(cleaned);
    if (syls.length === 0) continue;
    words.push({
      word: cleaned,
      syllables: syls,
      punctBreakAfter: hasBreakPunct,
    });
  }

  return words;
}

function countClauseSyllables(words: WordToken[]): number {
  let total = 0;
  for (const w of words) total += w.syllables.length;
  return total;
}

/**
 * Splits a long unpunctuated clause (6+ syllables) into balanced breath phrases
 * at natural word boundaries (preferring conjunctions or the midpoint).
 */
function splitLongClause(clause: WordToken[]): WordToken[][] {
  const totalSyls = countClauseSyllables(clause);
  if (totalSyls < 6 || clause.length < 2) return [clause];

  const target = totalSyls / 2;
  let bestSplit = -1;
  let bestScore = Infinity;
  let acc = 0;

  for (let i = 0; i < clause.length - 1; i += 1) {
    acc += clause[i]!.syllables.length;
    const right = totalSyls - acc;
    if (acc < 2 || right < 2) continue;

    let score = Math.abs(acc - target);
    const nextWord = clause[i + 1]!.word;
    if (CLAUSE_BREAK_WORDS.has(nextWord)) {
      score -= 0.9;
    }
    if (UNSTRESSED_WORDS.has(clause[i]!.word)) {
      // Avoid ending a breath phrase on an unstressed function word like "the" or "a"
      score += 1.5;
    }
    if (score < bestScore) {
      bestScore = score;
      bestSplit = i + 1;
    }
  }

  if (bestSplit <= 0) return [clause];

  const leftPart = clause.slice(0, bestSplit);
  const rightPart = clause.slice(bestSplit);
  return [...splitLongClause(leftPart), ...splitLongClause(rightPart)];
}

function segmentIntoPhrases(words: WordToken[]): WordToken[][] {
  if (words.length === 0) return [];

  // First split on explicit punctuation/newline clause boundaries
  const explicitClauses: WordToken[][] = [];
  let current: WordToken[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i]!;
    current.push(w);
    if (w.punctBreakAfter && i < words.length - 1) {
      explicitClauses.push(current);
      current = [];
    }
  }
  if (current.length > 0) explicitClauses.push(current);

  // Then subdivide any clause that still has 6+ syllables
  const phrases: WordToken[][] = [];
  for (const clause of explicitClauses) {
    phrases.push(...splitLongClause(clause));
  }
  return phrases;
}

function wordPrimaryStressIndex(word: string, syllables: string[]): number {
  if (syllables.length <= 1) return 0;
  const dictStress = PRIMARY_STRESS_INDEX[word];
  if (dictStress !== undefined && dictStress < syllables.length) {
    return dictStress;
  }
  if (UNSTRESSED_PREFIX_RE.test(syllables[0]!)) {
    return 1;
  }
  return 0;
}

function buildDraftPhrase(phraseWords: WordToken[], isLastPhrase: boolean): DraftSyllable[] {
  const drafts: DraftSyllable[] = [];
  for (const wt of phraseWords) {
    const count = wt.syllables.length;
    const isFunc = count === 1 && UNSTRESSED_WORDS.has(wt.word);
    const primaryIdx = wordPrimaryStressIndex(wt.word, wt.syllables);

    for (let idx = 0; idx < count; idx += 1) {
      const stress: 0 | 1 | 2 = isFunc
        ? 0
        : count === 1
          ? 1
          : idx === primaryIdx
            ? 1
            : 0;
      drafts.push({
        text: wt.syllables[idx]!,
        word: wt.word,
        wordSyllableIndex: idx,
        wordSyllableCount: count,
        stress,
        isFunctionWord: isFunc,
        isPhraseFinal: false,
        isLineFinal: false,
      });
    }
  }

  if (drafts.length === 0) return drafts;

  const last = drafts[drafts.length - 1]!;
  last.isPhraseFinal = true;
  last.isLineFinal = isLastPhrase;

  // Pick a phrase peak (stress = 2) near the upper-middle / expressive climax of the phrase
  const stressedIndices: number[] = [];
  for (let i = 0; i < drafts.length; i += 1) {
    if (drafts[i]!.stress === 1) stressedIndices.push(i);
  }
  if (stressedIndices.length > 0) {
    const idealPos = (drafts.length - 1) * 0.65;
    let peakIdx = stressedIndices[0]!;
    let bestDist = Infinity;
    for (const idx of stressedIndices) {
      const dist = Math.abs(idx - idealPos);
      if (dist < bestDist) {
        bestDist = dist;
        peakIdx = idx;
      }
    }
    drafts[peakIdx]!.stress = 2;
  } else {
    // All function words: elevate phrase-final syllable so the phrase has a landing point
    last.stress = 2;
  }

  return drafts;
}

interface ScaleEntry {
  midi: number;
  degree: number; // 0..6 in scale.intervals
}

function buildVoiceScaleNotes(scale: ParsedKeyScale, voice: SingVoice): ScaleEntry[] {
  const { min, max } = VOICE_TESSITURA[voice];
  const entries: ScaleEntry[] = [];
  for (let midi = min; midi <= max; midi += 1) {
    const rel = (((midi - scale.rootPc) % 12) + 12) % 12;
    const degree = scale.intervals.indexOf(rel);
    if (degree !== -1) {
      entries.push({ midi, degree });
    }
  }
  return entries;
}

function pickHomeScaleIndex(scaleNotes: ScaleEntry[], voice: SingVoice): number {
  const { sweetMin, sweetMax } = VOICE_TESSITURA[voice];
  // Prefer tonic (0), 3rd (2), or 5th (4) in the lower-middle of the sweet spot
  // so upward vocal arches stay comfortably inside [sweetMin, sweetMax].
  const idealHome = sweetMin + (sweetMax - sweetMin) * 0.32;
  const chordDegrees = new Set([0, 2, 4]);

  let bestIdx = Math.floor(scaleNotes.length / 2);
  let bestScore = Infinity;

  for (let i = 0; i < scaleNotes.length; i += 1) {
    const note = scaleNotes[i]!;
    let score = Math.abs(note.midi - idealHome);
    if (note.midi < sweetMin || note.midi > sweetMax - 2) {
      score += 6;
    }
    if (!chordDegrees.has(note.degree)) {
      score += 4;
    } else if (note.degree === 0) {
      score -= 0.75; // Slight preference for tonic
    }
    if (score < bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function assignPhrasePitches(
  phrase: DraftSyllable[],
  scaleNotes: ScaleEntry[],
  homeIdx: number,
  voice: SingVoice,
  phraseIndex: number,
  isLastPhrase: boolean
): number[] {
  const n = phrase.length;
  if (n === 0 || scaleNotes.length === 0) return [];

  const { sweetMin, sweetMax } = VOICE_TESSITURA[voice];

  // Determine sweet-spot index bounds within scaleNotes
  let sweetLowIdx = 0;
  let sweetHighIdx = scaleNotes.length - 1;
  for (let i = 0; i < scaleNotes.length; i += 1) {
    if (scaleNotes[i]!.midi >= sweetMin) {
      sweetLowIdx = i;
      break;
    }
  }
  for (let i = scaleNotes.length - 1; i >= 0; i -= 1) {
    if (scaleNotes[i]!.midi <= sweetMax) {
      sweetHighIdx = i;
      break;
    }
  }

  const clampSweet = (idx: number): number =>
    Math.min(sweetHighIdx, Math.max(sweetLowIdx, idx));
  const clampAll = (idx: number): number =>
    Math.min(scaleNotes.length - 1, Math.max(0, idx));

  // Find phrase peak position
  let peakPos = phrase.findIndex((s) => s.stress === 2);
  if (peakPos < 0) peakPos = Math.floor((n - 1) * 0.6);

  // Subtle phrase-to-phrase melodic variation (alternating arch heights)
  const phraseLift = phraseIndex % 2 === 1 ? 1 : 0;
  const startIdx = clampSweet(
    phrase[0]!.stress === 0 ? homeIdx - 1 : homeIdx + phraseLift
  );
  const peakTargetIdx = clampSweet(homeIdx + (n >= 5 ? 3 : 2) + phraseLift);
  const endTargetIdx = isLastPhrase
    ? clampSweet(homeIdx)
    : clampSweet(homeIdx + 1);

  const indices: number[] = [];
  for (let i = 0; i < n; i += 1) {
    let targetIdx: number;
    if (n === 1) {
      targetIdx = endTargetIdx;
    } else if (i === peakPos) {
      targetIdx = peakTargetIdx;
    } else if (i === n - 1) {
      targetIdx = endTargetIdx;
    } else if (i < peakPos) {
      const ratio = peakPos > 0 ? i / peakPos : 0;
      targetIdx = Math.round(startIdx + (peakTargetIdx - startIdx) * ratio);
    } else {
      const span = n - 1 - peakPos;
      const ratio = span > 0 ? (i - peakPos) / span : 1;
      targetIdx = Math.round(peakTargetIdx + (endTargetIdx - peakTargetIdx) * ratio);
    }

    // Avoid flat 3-in-a-row monotony by nudging a middle note by 1 scale step
    if (
      i >= 2 &&
      indices[i - 1] === targetIdx &&
      indices[i - 2] === targetIdx
    ) {
      const nudge = targetIdx < sweetHighIdx ? 1 : -1;
      targetIdx = clampSweet(targetIdx + nudge);
    }

    indices.push(clampAll(targetIdx));
  }

  return indices;
}

function computeVibrato(stress: 0 | 1 | 2, durationSec: number, isBreath: boolean): number {
  if (isBreath || stress === 0 || durationSec < 0.35) return 0;
  const durFactor = Math.min(1, (durationSec - 0.35) / 0.65);
  const stressBonus = stress === 2 ? 0.15 : 0;
  return Number(Math.min(1, 0.3 + durFactor * 0.55 + stressBonus).toFixed(2));
}

function computeSyllableWeight(syl: DraftSyllable): number {
  let weight: number;
  if (syl.isFunctionWord) {
    weight = 0.58;
  } else if (syl.stress === 2) {
    weight = 1.35;
  } else if (syl.stress === 1) {
    weight = 1.15;
  } else {
    weight = 0.78;
  }

  if (syl.isLineFinal) {
    weight *= 1.55;
  } else if (syl.isPhraseFinal) {
    weight *= 1.42;
  }
  return weight;
}

/**
 * Builds a musical, expressive singing score (syllables with in-scale pitches,
 * stress-weighted durations, natural breath pauses, optional melisma slurs,
 * and word metadata) from English lyrics, voice, key, BPM, and optional bar count.
 */
export function buildSingScore(input: SingScoreInput): SingScore {
  const voice: SingVoice = parseSingVoice(input.voice) ?? "female";
  const bpm = clampBpm(input.bpm);
  const scale = parseKeyScale(input.key);

  const wordTokens = tokenizeLyricsWithClauses(input.lyrics);
  const phrases =
    wordTokens.length > 0
      ? segmentIntoPhrases(wordTokens)
      : [[{ word: "la", syllables: ["la"], punctBreakAfter: false }]];

  const draftPhrases = phrases.map((p, pIdx) =>
    buildDraftPhrase(p, pIdx === phrases.length - 1)
  );
  const totalSungSyllables = draftPhrases.reduce((sum, p) => sum + p.length, 0);

  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;

  let bars: number;
  let baseBeatsPerSyllable: number;
  if (input.bars !== undefined && Number.isFinite(input.bars)) {
    bars = clampBars(input.bars);
    const totalBeats = bars * 4;
    if (totalSungSyllables <= totalBeats) {
      baseBeatsPerSyllable = 1;
    } else if (totalSungSyllables <= totalBeats * 2) {
      baseBeatsPerSyllable = 0.5;
    } else {
      baseBeatsPerSyllable = Math.max(0.25, totalBeats / totalSungSyllables);
    }
  } else {
    if (totalSungSyllables <= 32) {
      baseBeatsPerSyllable = 1;
      bars = clampBars(Math.ceil(totalSungSyllables / 4));
    } else {
      baseBeatsPerSyllable = 0.5;
      bars = clampBars(Math.ceil((totalSungSyllables * 0.5) / 4));
    }
  }

  const breathCount = Math.max(0, draftPhrases.length - 1);
  const breathDurationSec = Number(
    Math.min(0.24, Math.max(0.14, beatSec * 0.38)).toFixed(4)
  );
  const totalBreathSec = breathCount * breathDurationSec;

  const maxWindowSec = bars * barSec * 0.95;
  const naturalTotalSec =
    totalSungSyllables * baseBeatsPerSyllable * beatSec + totalBreathSec;
  const targetTotalSec = Math.min(maxWindowSec, naturalTotalSec);
  const targetSungSec = Math.max(
    totalSungSyllables * 0.1,
    targetTotalSec - totalBreathSec
  );

  const totalWeight = draftPhrases.reduce(
    (sum, phrase) =>
      sum + phrase.reduce((pSum, syl) => pSum + computeSyllableWeight(syl), 0),
    0
  );
  const secPerWeight = totalWeight > 0 ? targetSungSec / totalWeight : beatSec;

  const scaleNotes = buildVoiceScaleNotes(scale, voice);
  const homeIdx = pickHomeScaleIndex(scaleNotes, voice);

  const syllables: SingSyllable[] = [];

  for (let pIdx = 0; pIdx < draftPhrases.length; pIdx += 1) {
    const phrase = draftPhrases[pIdx]!;
    const isLastPhrase = pIdx === draftPhrases.length - 1;
    const pitchIndices = assignPhrasePitches(
      phrase,
      scaleNotes,
      homeIdx,
      voice,
      pIdx,
      isLastPhrase
    );

    // Compute raw durations for this phrase
    const phraseDurs = phrase.map((syl) => {
      const rawDur = computeSyllableWeight(syl) * secPerWeight;
      return Number(Math.min(2.2, Math.max(0.1, rawDur)).toFixed(4));
    });

    // Choose at most 1 expressive syllable per phrase for a gentle 2-note melisma/slur
    // when it is stressed and held >= 0.45s (preferring phrase-final or phrase peak).
    let melismaIdx = -1;
    let bestMelismaScore = -1;
    for (let i = 0; i < phrase.length; i += 1) {
      const syl = phrase[i]!;
      const dur = phraseDurs[i]!;
      if (syl.stress >= 1 && dur >= 0.45) {
        const score =
          dur + (syl.isPhraseFinal ? 0.5 : 0) + (syl.stress === 2 ? 0.35 : 0);
        if (score > bestMelismaScore) {
          bestMelismaScore = score;
          melismaIdx = i;
        }
      }
    }

    for (let i = 0; i < phrase.length; i += 1) {
      const syl = phrase[i]!;
      const dur = phraseDurs[i]!;
      const scaleIdx = pitchIndices[i] ?? homeIdx;
      const pitch = scaleNotes[scaleIdx]?.midi ?? (voice === "male" ? 55 : 67);

      if (i === melismaIdx) {
        const d1 = Number((dur * 0.6).toFixed(4));
        const d2 = Number((dur - d1).toFixed(4));
        // Gentle 1-scale-step melisma movement (warm downward step from peak or phrase end)
        const slurScaleIdx =
          scaleIdx > 0
            ? scaleIdx - 1
            : Math.min(scaleNotes.length - 1, scaleIdx + 1);
        const slurPitch = scaleNotes[slurScaleIdx]?.midi ?? pitch;

        syllables.push({
          text: syl.text,
          pitch,
          durationSec: d1,
          word: syl.word,
          wordSyllableIndex: syl.wordSyllableIndex,
          wordSyllableCount: syl.wordSyllableCount,
          stress: syl.stress,
          noteType: 2,
          isBreath: false,
          vibrato: computeVibrato(syl.stress, d1, false),
        });
        syllables.push({
          text: syl.text,
          pitch: slurPitch,
          durationSec: d2,
          word: syl.word,
          wordSyllableIndex: syl.wordSyllableIndex,
          wordSyllableCount: syl.wordSyllableCount,
          stress: syl.stress,
          noteType: 3,
          isBreath: false,
          vibrato: computeVibrato(syl.stress, d2, false),
        });
      } else {
        syllables.push({
          text: syl.text,
          pitch,
          durationSec: dur,
          word: syl.word,
          wordSyllableIndex: syl.wordSyllableIndex,
          wordSyllableCount: syl.wordSyllableCount,
          stress: syl.stress,
          noteType: 2,
          isBreath: false,
          vibrato: computeVibrato(syl.stress, dur, false),
        });
      }
    }

    // Insert natural breath rest between phrases
    if (!isLastPhrase) {
      syllables.push({
        text: "<SP>",
        pitch: 0,
        durationSec: breathDurationSec,
        stress: 0,
        noteType: 1,
        isBreath: true,
        vibrato: 0,
      });
    }
  }

  const normalizedLyrics = input.lyrics.trim();
  const normalizedKey = input.key.trim() || "A minor";
  const cacheKey = buildSingCacheKey({
    lyrics: normalizedLyrics,
    voice,
    key: normalizedKey,
    bpm,
    bars,
    style: input.style,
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
    const parsedVoice = parseSingVoice(obj.voice);
    if (!parsedVoice) {
      return { ok: false, error: 'Invalid voice (expected "female" or "male")' };
    }
    voice = parsedVoice;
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

  let style: SingStyle = "pop";
  if (obj.style !== undefined) {
    if (typeof obj.style !== "string") {
      return { ok: false, error: "Invalid style (expected string)" };
    }
    const normStyle = obj.style.trim().toLowerCase() as SingStyle;
    if (!VALID_SING_STYLES.has(normStyle)) {
      return {
        ok: false,
        error: 'Invalid style (expected "pop", "intimate", "warm", "rock", or "dry")',
      };
    }
    style = normStyle;
  }

  let syllables: SingSyllable[];
  let resolvedBars: number;

  if (obj.syllables !== undefined) {
    if (!Array.isArray(obj.syllables) || obj.syllables.length === 0 || obj.syllables.length > 128) {
      return { ok: false, error: "Invalid syllables (expected non-empty array of 1..128 items)" };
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
      const trimmedText = s.text.trim();
      const isBreath = s.isBreath === true || s.noteType === 1 || trimmedText === "<SP>";

      if (typeof s.pitch !== "number" || !Number.isFinite(s.pitch)) {
        return { ok: false, error: `Invalid syllable pitch at index ${i}` };
      }
      if (isBreath) {
        if (s.pitch !== 0) {
          return { ok: false, error: `Invalid breath pitch at index ${i} (expected 0)` };
        }
      } else if (s.pitch < 36 || s.pitch > 88) {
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

      const outSyl: SingSyllable = {
        text: trimmedText,
        pitch: Math.round(s.pitch),
        durationSec: s.durationSec,
        ...(s.phoneme !== undefined ? { phoneme: s.phoneme.trim() } : {}),
      };

      if (typeof s.word === "string" && s.word.trim() && s.word.length <= 48) {
        outSyl.word = s.word.trim();
      }
      if (
        typeof s.wordSyllableIndex === "number" &&
        Number.isInteger(s.wordSyllableIndex) &&
        s.wordSyllableIndex >= 0
      ) {
        outSyl.wordSyllableIndex = s.wordSyllableIndex;
      }
      if (
        typeof s.wordSyllableCount === "number" &&
        Number.isInteger(s.wordSyllableCount) &&
        s.wordSyllableCount >= 1
      ) {
        outSyl.wordSyllableCount = s.wordSyllableCount;
      }
      if (s.stress === 0 || s.stress === 1 || s.stress === 2) {
        outSyl.stress = s.stress;
      }
      if (s.noteType === 1 || s.noteType === 2 || s.noteType === 3) {
        outSyl.noteType = s.noteType;
      }
      if (typeof s.isBreath === "boolean") {
        outSyl.isBreath = s.isBreath;
      }
      if (
        typeof s.vibrato === "number" &&
        Number.isFinite(s.vibrato) &&
        s.vibrato >= 0 &&
        s.vibrato <= 1
      ) {
        outSyl.vibrato = s.vibrato;
      }

      validated.push(outSyl);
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
    style,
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
      style,
      cacheKey,
    },
  };
}

/**
 * Formats a `// @layer` header for a synthesized SoulX-Singer vocal layer.
 */
export function formatSungLayerHeader(trackNumber = 1): string {
  const safeNum = Number.isFinite(trackNumber) && trackNumber > 1 ? Math.floor(trackNumber) : 1;
  return safeNum > 1 ? `// @layer vocals ${safeNum}` : "// @layer vocals";
}

/**
 * Builds a complete `// @layer` + `// disco-rec:sung-N` Strudel block for a synthesized vocal take.
 */
export function buildSungLayerBlock(sampleIndex: number, bars: number, trackNumber = 1): string {
  const safeIdx = Math.max(0, Math.floor(Number.isFinite(sampleIndex) ? sampleIndex : 0));
  const safeBars = clampBars(bars);
  const safeTrack = Math.max(1, Math.floor(Number.isFinite(trackNumber) ? trackNumber : 1));
  const header = formatSungLayerHeader(safeTrack);
  const pattern = `s("sung:${safeIdx}").loopAt(${safeBars}).gain(0.95).room(0.2)`;
  return `${header}\n// disco-rec:sung-${safeTrack} begin\n${pattern}\n// disco-rec:sung-${safeTrack} end`;
}
