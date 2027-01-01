import { findDrumBank, getKitBank, resolveDrumKit, resolveInstrumentExact } from "../audio/instruments";
import type { DrumKitDefinition, InstrumentDefinition } from "../audio/instruments/types";

export type InstrumentRole = "chords" | "melody" | "auto";

export interface InstrumentPhrase {
  inst: InstrumentDefinition;
  role: InstrumentRole;
  /** True when the user only said "bass", without naming a kind of bass. */
  generic: boolean;
}

const ARTICLES = "(?:(?:a|an|the|some|my|that)\\s+)*";
const POLITE_RE = /^(?:(?:please|ok|okay|hey|now|then|can you|could you|let's|lets)[\s,]+)+/;
const TAIL_RE =
  /\s+(?:please|now|instead|too|as well|on top|in the background|(?:to|in|into|over)\s+(?:it|this|(?:the|my)\s+(?:song|track|mix|beat)))$/;
const ROLE_RE =
  /\s+(melody|melodies|line|lines|solo|riff|lead|hook|topline|part|layer|track|sounds?|chords?|stabs?|pads?|comping|strumming)$/;
const CHORD_ROLE_RE = /^(?:chord|stab|pad|comping|strumming)/;
const NEUTRAL_ROLE_RE = /^(?:part|layer|track|sound)/;
const NEUTRAL_ADJECTIVE_RE = /^(?:real|nice|simple|live|sampled|little|cool)\s+/;

const ADD_RE = new RegExp(
  `^(?:\\+\\s*|(?:add(?:\\s+in)?|bring\\s+in|give\\s+(?:me|us)|play|layer(?:\\s+in)?|throw\\s+in|put\\s+in|i\\s+want)\\s+)${ARTICLES}(.+)$`
);
const SWAP_TARGET_RE = new RegExp(
  `^(?:switch|change|swap|turn|replace|make)\\s+${ARTICLES}(.+?)\\s+(?:(?:out\\s+)?(?:to|into|for|with)|(?=an?\\s))\\s*${ARTICLES}(.+)$`
);
const SWAP_RE = new RegExp(`^(?:(?:switch|change|swap|go)\\s+(?:it\\s+)?(?:over\\s+)?to|use)\\s+${ARTICLES}(.+)$`);
const REMOVE_RE = new RegExp(`^(?:remove|drop|cut|delete|lose|take\\s+out|get\\s+rid\\s+of)\\s+${ARTICLES}(.+)$`);

function clean(text: string): string {
  return text.replace(POLITE_RE, "").replace(TAIL_RE, "").trim();
}

/** Resolves "tenor sax melody" or "real cello"; anything it does not fully understand returns null. */
export function parseInstrumentPhrase(phrase: string): InstrumentPhrase | null {
  let name = phrase.trim().replace(/\bbasslines?\b/g, "bass line");
  let role: InstrumentRole = "auto";
  for (;;) {
    const inst = name === "lead" ? null : resolveInstrumentExact(name);
    if (inst) return inst.family === "drums" ? null : { inst, role, generic: name === "bass" };
    const roleMatch = name.match(ROLE_RE);
    if (roleMatch) {
      if (!NEUTRAL_ROLE_RE.test(roleMatch[1]!)) role = CHORD_ROLE_RE.test(roleMatch[1]!) ? "chords" : "melody";
      name = name.slice(0, -roleMatch[0].length);
      continue;
    }
    if (!NEUTRAL_ADJECTIVE_RE.test(name)) return null;
    name = name.replace(NEUTRAL_ADJECTIVE_RE, "");
  }
}

export function parseAddInstrument(text: string): InstrumentPhrase | null {
  const phrase = clean(text).match(ADD_RE)?.[1];
  return phrase ? parseInstrumentPhrase(phrase) : null;
}

export function parseSwapInstrument(text: string): (InstrumentPhrase & { target: string | null }) | null {
  const t = clean(text);
  const direct = t.match(SWAP_RE)?.[1];
  if (direct) {
    const parsed = parseInstrumentPhrase(direct);
    return parsed && { ...parsed, target: null };
  }
  const match = t.match(SWAP_TARGET_RE);
  const parsed = match ? parseInstrumentPhrase(match[2]!) : null;
  return parsed && { ...parsed, target: match![1]! };
}

export function parseRemoveInstrument(text: string): InstrumentPhrase | null {
  const phrase = clean(text).match(REMOVE_RE)?.[1];
  return phrase ? parseInstrumentPhrase(phrase) : null;
}

// ─── Drum kits ────────────────────────────────────────────────────────────────

const DRUM_TARGET = "(?:drums?|drum\\s+kit|kit|beat)";
const KIT_TARGET_RE = new RegExp(
  `^(?:(?:switch|change|swap|turn)\\s+${ARTICLES}${DRUM_TARGET}\\s+(?:to|into|for)|make\\s+${ARTICLES}${DRUM_TARGET}(?:\\s+sound)?(?:\\s+like)?)\\s+${ARTICLES}(.+)$`
);
const KIT_WORD_RE = /\b(?:drums?|kit|brushes|808s?|909s?)\b/;
const KIT_FILLER_RE = /\b(?:drums?|kit|beat|groove|sounds?|machine|set)\b/g;

export function parseKitSwitch(text: string): DrumKitDefinition | null {
  const t = clean(text);
  const targeted = t.match(KIT_TARGET_RE)?.[1];
  const phrase = targeted ?? t.match(SWAP_RE)?.[1] ?? t.match(ADD_RE)?.[1];
  if (!phrase || !(targeted || KIT_WORD_RE.test(phrase))) return null;
  if (!phrase.replace(KIT_FILLER_RE, "").trim()) return null;
  return resolveDrumKit(phrase);
}

const PIECE_ALIASES: Record<string, string> = { "808oh": "oh", rim: "rs" };
const PIECES = new Set(["bd", "sd", "hh", "oh", "cp", "rs", "cr", "rd", "lt", "mt", "ht", "perc"]);
const SOUND_CALL_RE = /\b(s|sound)\(\s*(["'`])([^"'`]*)\2/g;

function drumPiece(token: string): string | null {
  const piece = PIECE_ALIASES[token] ?? token;
  return PIECES.has(piece) ? piece : (findDrumBank(token)?.piece ?? null);
}

/** Plays the same drum pattern on another kit. */
export function swapKitSounds(pattern: string, kit: DrumKitDefinition): string {
  return pattern.replace(
    SOUND_CALL_RE,
    (_m, fn: string, quote: string, sounds: string) =>
      `${fn}(${quote}${sounds.replace(/\w+/g, (token) => {
        const piece = drumPiece(token);
        return (piece && getKitBank(kit, piece)) ?? token;
      })}${quote}`
  );
}

function soundTokens(pattern: string): string[] {
  return [...pattern.matchAll(SOUND_CALL_RE)].flatMap((m) => m[3]!.match(/\w+/g) ?? []);
}

export function hasDrumSounds(pattern: string): boolean {
  return soundTokens(pattern).some((token) => drumPiece(token) !== null);
}

export function findKitInPatterns(patterns: string[]): DrumKitDefinition | null {
  for (const token of patterns.flatMap(soundTokens)) {
    const found = findDrumBank(token);
    if (found) return found.kit;
  }
  return null;
}
