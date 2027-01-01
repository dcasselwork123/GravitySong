import { DRUM_KIT_CATALOG, INSTRUMENT_CATALOG } from "./instruments/catalog";
import type {
  DrumKitDefinition,
  InstrumentDefaults,
  InstrumentDefinition,
  InstrumentFamily,
} from "./instruments/types";

export type * from "./instruments/types";

export const INSTRUMENTS: readonly InstrumentDefinition[] = INSTRUMENT_CATALOG;
export const DRUM_KITS: readonly DrumKitDefinition[] = DRUM_KIT_CATALOG;

export const FAMILY_LABELS: Record<InstrumentFamily, string> = {
  keys: "Keys",
  guitars: "Guitars",
  basses: "Basses",
  woodwinds: "Woodwinds",
  brass: "Brass",
  strings: "Strings",
  "mallets-world": "Mallets & World",
  drums: "Drums",
  "synths-choir": "Synths & Choir",
};
const FAMILY_ORDER = Object.keys(FAMILY_LABELS) as InstrumentFamily[];

const byId = new Map(INSTRUMENTS.map((inst) => [inst.id, inst]));

export function getInstrument(id: string): InstrumentDefinition | null {
  return byId.get(id) ?? null;
}

// ─── Name resolution ──────────────────────────────────────────────────────────

/** Generic names that must always reach the same bank, whatever synonyms the families declare. */
const PREFERRED_NAMES: Record<string, string> = {
  piano: "grand_piano",
  keys: "grand_piano",
  "electric piano": "rhodes",
  organ: "hammond_organ",
  guitar: "clean_guitar",
  "electric guitar": "clean_guitar",
  bass: "electric_bass",
  "bass guitar": "electric_bass",
  "808 bass": "bass_808",
  sax: "tenor_sax",
  saxophone: "tenor_sax",
  horn: "brass_section",
  horns: "brass_section",
  brass: "brass_section",
  strings: "strings_ensemble",
  choir: "choir_aahs",
  pad: "synth_pad_warm",
  synth: "synth_lead",
  lead: "synth_lead",
};

function normalizeName(value: string): string {
  return value
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function singular(name: string): string {
  return name
    .split(" ")
    .map((word) => (word.length > 3 && /[^s]s$/.test(word) ? word.slice(0, -1) : word))
    .join(" ");
}

const exactNames = new Map<string, InstrumentDefinition>();
const singularNames = new Map<string, InstrumentDefinition>();

function indexName(name: string, inst: InstrumentDefinition): void {
  const key = normalizeName(name);
  if (!key) return;
  if (!exactNames.has(key)) exactNames.set(key, inst);
  const one = singular(key);
  if (!singularNames.has(one)) singularNames.set(one, inst);
}

for (const inst of INSTRUMENTS) indexName(inst.id, inst);
for (const [name, id] of Object.entries(PREFERRED_NAMES)) {
  const inst = byId.get(id);
  if (inst) indexName(name, inst);
}
for (const inst of INSTRUMENTS) indexName(inst.name, inst);
for (const inst of INSTRUMENTS) inst.synonyms.forEach((name) => indexName(name, inst));

const melodicNames = [...singularNames].filter(([, inst]) => inst.family !== "drums");

/** Words too generic to identify an instrument on their own. */
const GENERIC_WORDS = new Set([
  "a", "an", "the", "some", "acoustic", "electric", "real", "live", "solo", "section", "sound", "beat",
  "drum", "kit", "music", "string", "warm", "soft", "clean", "old", "pop", "rock", "funk", "jazz", "trap",
]);

/** Strict match: id, display name or synonym, ignoring case, punctuation and plurals. */
export function resolveInstrumentExact(query: string): InstrumentDefinition | null {
  const key = normalizeName(query);
  if (!key) return null;
  return exactNames.get(key) ?? singularNames.get(singular(key)) ?? null;
}

export function resolveInstrument(query: string): InstrumentDefinition | null {
  const exact = resolveInstrumentExact(query);
  if (exact) return exact;
  const key = singular(normalizeName(query));
  if (!key) return null;

  const shorterFirst = (a: [string, unknown], b: [string, unknown]) => a[0].length - b[0].length;

  const mentioned = melodicNames.filter(([name]) => ` ${key} `.includes(` ${name} `)).sort(shorterFirst);
  if (mentioned.length > 0) return mentioned[mentioned.length - 1]![1];

  const words = key.split(" ").filter((word) => !GENERIC_WORDS.has(word));
  if (words.length === 0) return null;
  const containing = melodicNames
    .filter(([name]) => words.every((word) => name.split(" ").includes(word)))
    .sort(shorterFirst);
  if (containing.length > 0) return containing[0]![1];

  const squashed = words.join("");
  if (squashed.length < 4) return null;
  const prefixed = melodicNames
    .filter(
      ([name]) =>
        name.replace(/ /g, "").startsWith(squashed) || name.split(" ").some((word) => word.startsWith(squashed))
    )
    .sort(shorterFirst);
  return prefixed[0]?.[1] ?? null;
}

const KIT_FILLER_RE =
  /\b(?:drums?|drummer|kits?|beat|groove|sounds?|machine|set|the|a|an|some|tr|roland)\b/g;
const PREFERRED_KITS: Record<string, string> = {
  acoustic: "acoustic",
  real: "acoustic",
  live: "acoustic",
  "808": "kit_808",
  "909": "kit_909",
  brush: "jazz_brushes",
  jazz: "jazz_brushes",
  "jazz brush": "jazz_brushes",
  lofi: "lofi",
  "lo fi": "lofi",
};

function kitKey(name: string): string {
  return singular(normalizeName(name).replace(KIT_FILLER_RE, " ").replace(/\s+/g, " ").trim());
}

const kitNames = new Map<string, DrumKitDefinition>();
for (const [name, id] of Object.entries(PREFERRED_KITS)) {
  const found = DRUM_KITS.find((k) => k.id === id);
  if (found) kitNames.set(name, found);
}
for (const k of DRUM_KITS) {
  for (const name of [k.id, k.name, ...k.synonyms]) {
    const key = kitKey(name);
    if (key && !kitNames.has(key)) kitNames.set(key, k);
  }
}

export function resolveDrumKit(query: string): DrumKitDefinition | null {
  const key = kitKey(query);
  if (key) return kitNames.get(key) ?? null;
  return /\b(?:drums?|kit)\b/i.test(query) ? (kitNames.get("acoustic") ?? DRUM_KITS[0] ?? null) : null;
}

/** Used when a kit does not ship a piece, closest sound first. */
const PIECE_SUBSTITUTES: Record<string, string[]> = {
  cp: ["sd"],
  rs: ["sd"],
  oh: ["hh"],
  cr: ["oh", "hh"],
  rd: ["cr", "hh"],
  lt: ["mt", "ht", "bd"],
  mt: ["lt", "ht", "sd"],
  ht: ["mt", "lt", "sd"],
  perc: ["rs", "hh"],
};

export function getKitBank(kit: DrumKitDefinition, piece: string): string | null {
  for (const candidate of [piece, ...(PIECE_SUBSTITUTES[piece] ?? [])]) {
    const bank = kit.pieces[candidate];
    if (bank) return bank;
  }
  return null;
}

export function findDrumBank(bank: string): { kit: DrumKitDefinition; piece: string } | null {
  for (const kit of DRUM_KITS) {
    for (const [piece, id] of Object.entries(kit.pieces)) {
      if (id === bank) return { kit, piece };
    }
  }
  return null;
}

// ─── Pitch range ──────────────────────────────────────────────────────────────

/** Moves a note by octaves into range. Ranges narrower than an octave yield the nearest octave. */
export function clampMidiToRange(midi: number, range: [number, number]): number {
  if (!Number.isFinite(midi)) return midi;
  const low = Math.min(...range);
  const high = Math.max(...range);
  if (midi >= low && midi <= high) return midi;
  const up = midi + 12 * Math.ceil((low - midi) / 12);
  if (up <= high) return midi < low ? up : midi - 12 * Math.ceil((midi - high) / 12);
  const down = up - 12;
  return up - high <= low - down ? up : down;
}

const PITCH_CLASSES: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

// Alternatives in order: mini-notation modifiers and euclids (left alone), note names, MIDI numbers.
const NOTE_TOKEN_RE =
  /([*/!@:%?]\s*-?[\d.]+|\([^()]*\))|(?<![\w#.])([a-g])([#bs]?)(-?\d)?(?![\w#.])|(?<![\w#.])(\d{1,3})(?![\w.])/gi;

function mapNotes(notes: string, move: (midi: number) => number): string {
  return notes.replace(
    NOTE_TOKEN_RE,
    (
      token: string,
      modifier: string | undefined,
      letter: string | undefined,
      accidental: string | undefined,
      octaveText: string | undefined,
      number: string | undefined
    ) => {
      if (modifier) return token;
      if (number) return String(move(Number(number)));
      const octave = octaveText ? Number(octaveText) : 3;
      const shift = accidental === "b" ? -1 : accidental ? 1 : 0;
      const midi = (octave + 1) * 12 + PITCH_CLASSES[letter!.toLowerCase()]! + shift;
      const octaves = (move(midi) - midi) / 12;
      return octaves === 0 ? token : `${letter}${accidental ?? ""}${octave + octaves}`;
    }
  );
}

/** Fits mini-notation notes into the instrument's range, moving the whole phrase together when possible. */
export function clampNotePatternToInstrument(noteStr: string, inst: InstrumentDefinition): string {
  const pitches: number[] = [];
  mapNotes(noteStr, (midi) => {
    pitches.push(midi);
    return midi;
  });
  if (pitches.length === 0) return noteStr;
  const [low, high] = inst.midiRange;
  const lowest = Math.min(...pitches);
  const highest = Math.max(...pitches);
  if (lowest >= low && highest <= high) return noteStr;
  const shift =
    lowest < low ? 12 * Math.ceil((low - lowest) / 12) : -12 * Math.ceil((highest - high) / 12);
  if (lowest + shift >= low && highest + shift <= high) return mapNotes(noteStr, (midi) => midi + shift);
  return mapNotes(noteStr, (midi) => clampMidiToRange(midi, inst.midiRange));
}

// ─── Realism chains ───────────────────────────────────────────────────────────

const FAMILY_DEFAULTS: Record<InstrumentFamily, InstrumentDefaults> = {
  keys: { gain: 0.62, release: 0.35, clip: 1, room: 0.22, humanizeVelocity: 0.12, humanizeTiming: 0.008 },
  guitars: { gain: 0.6, release: 0.3, clip: 1, room: 0.2, humanizeVelocity: 0.14, humanizeTiming: 0.01 },
  basses: { gain: 0.78, release: 0.12, clip: 0.95, room: 0.06, humanizeVelocity: 0.1, humanizeTiming: 0.006 },
  woodwinds: { gain: 0.78, attack: 0.03, release: 0.35, clip: 0.95, room: 0.28, humanizeVelocity: 0.12, humanizeTiming: 0.012 },
  brass: { gain: 0.66, attack: 0.02, release: 0.25, clip: 0.95, room: 0.3, humanizeVelocity: 0.12, humanizeTiming: 0.01 },
  strings: { gain: 0.58, attack: 0.08, release: 0.5, clip: 1, room: 0.4, humanizeVelocity: 0.1, humanizeTiming: 0.012 },
  "mallets-world": { gain: 0.68, room: 0.3, humanizeVelocity: 0.14, humanizeTiming: 0.008 },
  drums: { gain: 0.85, room: 0.1, humanizeVelocity: 0.15, humanizeTiming: 0.006 },
  "synths-choir": { gain: 0.5, attack: 0.05, release: 0.5, clip: 1, room: 0.4, humanizeVelocity: 0.06, humanizeTiming: 0.004 },
};

const COMMON_ARTICULATIONS: Record<string, InstrumentDefaults> = {
  staccato: { attack: 0.005, release: 0.08, clip: 0.35 },
  legato: { release: 0.5, clip: 1.05 },
  muted: { release: 0.06, clip: 0.4, lpf: 1400 },
  pizzicato: { attack: 0.002, release: 0.25, clip: 0.5 },
};

const CHAIN_CONTROLS = ["gain", "attack", "release", "clip", "room", "roomsize", "lpf", "hpf", "pan"] as const;
const MAX_TIMING_SECONDS = 0.03;

const round = (value: number): number => Number(value.toFixed(3));

export interface InstrumentChainOptions {
  articulation?: string;
  humanize?: boolean;
  gainScale?: number;
}

export function buildInstrumentChain(inst: InstrumentDefinition, opts: InstrumentChainOptions = {}): string {
  const articulation = opts.articulation?.trim().toLowerCase();
  const own = articulation ? inst.articulations?.[articulation] : undefined;
  const settings: InstrumentDefaults = {
    ...FAMILY_DEFAULTS[inst.family],
    ...inst.defaults,
    ...(articulation ? COMMON_ARTICULATIONS[articulation] : undefined),
    ...own,
  };
  settings.gain = (settings.gain ?? 0.6) * (opts.gainScale ?? 1);

  let chain = `.s("${own?.bankId ?? inst.id}")`;
  for (const control of CHAIN_CONTROLS) {
    const value = settings[control];
    if (value !== undefined) chain += `.${control}(${round(value)})`;
  }
  if (opts.humanize) {
    const velocity = Math.min(0.5, settings.humanizeVelocity ?? 0);
    const timing = Math.min(MAX_TIMING_SECONDS, settings.humanizeTiming ?? 0);
    if (velocity > 0) chain += `.velocity(rand.range(${round(1 - velocity)},1))`;
    if (timing > 0) chain += `.nudge(rand.range(0,${round(timing)}))`;
  }
  return chain;
}

const ARGS = "\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\)";
const CONTROL_RE = new RegExp(`\\.([a-z]+)${ARGS}`, "gi");
const TONE_CONTROL_RE = new RegExp(
  `\\.(?:lpf|lpq|hpf|hpq|attack|decay|sustain|release|clip|velocity|nudge|roomsize|s|sound)${ARGS}`,
  "g"
);

/** Removes sound selection and tone shaping, keeping notes, rhythm, level and effects. */
export function stripTone(pattern: string): string {
  return pattern.replace(TONE_CONTROL_RE, "");
}

/** Plays a note pattern on an instrument; controls already set in the pattern win over the defaults. */
export function applyInstrument(
  pattern: string,
  inst: InstrumentDefinition,
  opts: InstrumentChainOptions = {}
): string {
  const body = pattern
    .replace(/\.(?:s|sound)\(\s*(["'`])[^"'`]*\1\s*\)/g, "")
    .replace(
      /\bnote\(\s*(["'`])([^"'`]*)\1/g,
      (_m, quote: string, notes: string) => `note(${quote}${clampNotePatternToInstrument(notes, inst)}${quote}`
    );
  const present = new Set([...body.matchAll(CONTROL_RE)].map((m) => m[1]));
  const additions = [...buildInstrumentChain(inst, opts).matchAll(CONTROL_RE)]
    .filter((m) => !present.has(m[1]))
    .map((m) => m[0]);
  return body + additions.join("");
}

// ─── Sample maps & fallbacks ──────────────────────────────────────────────────

export function getAllSampleMapUrls(): string[] {
  const urls = [...INSTRUMENTS, ...DRUM_KITS].map((entry) => entry.sampleMapUrl);
  return [...new Set(urls.filter((url): url is string => Boolean(url)))];
}

const FAMILY_FALLBACKS: Record<InstrumentFamily, string> = {
  keys: "triangle",
  guitars: "gtr",
  basses: "sawtooth",
  woodwinds: "triangle",
  brass: "sawtooth",
  strings: "supersaw",
  "mallets-world": "sine",
  drums: "perc",
  "synths-choir": "supersaw",
};
const DIRT_PIECES: Record<string, string> = { oh: "808oh" };

/** Sounds from dirt-samples or the built-in synths that stand in for banks not installed locally. */
export function getBankFallbacks(): Map<string, string> {
  const fallbacks = new Map<string, string>();
  for (const inst of INSTRUMENTS) fallbacks.set(inst.id, inst.synthFallback ?? FAMILY_FALLBACKS[inst.family]);
  for (const kit of DRUM_KITS) {
    for (const [piece, bank] of Object.entries(kit.pieces)) fallbacks.set(bank, DIRT_PIECES[piece] ?? piece);
  }
  return fallbacks;
}

// ─── Prompt catalog & record picker ───────────────────────────────────────────

function kitPromptEntry(kit: DrumKitDefinition): string {
  const pieces = Object.entries(kit.pieces);
  const [firstPiece, firstBank] = pieces[0] ?? ["", ""];
  const prefix = firstBank.slice(0, firstBank.length - firstPiece.length);
  return pieces.every(([piece, bank]) => bank === prefix + piece)
    ? `${kit.id}=${prefix}{${pieces.map(([piece]) => piece).join(",")}}`
    : `${kit.id}=${pieces.map(([, bank]) => bank).join(",")}`;
}

export function buildInstrumentPromptCatalog(): string {
  const lines = FAMILY_ORDER.filter((family) => family !== "drums").map((family) => {
    const ids = INSTRUMENTS.filter((inst) => inst.family === family).map((inst) => inst.id);
    return ids.length > 0 ? `${family}: ${ids.join(" ")}` : "";
  });
  lines.push(`drum kits: ${DRUM_KITS.map(kitPromptEntry).join(" ")}`);
  return lines.filter(Boolean).join("\n");
}

export const POPULAR_RECORD_INSTRUMENTS: readonly string[] = [
  "grand_piano",
  "rhodes",
  "tenor_sax",
  "clean_guitar",
  "nylon_guitar",
  "electric_bass",
  "trumpet",
  "strings_ensemble",
  "cello",
  "flute",
  "marimba",
  "synth_lead",
];

export interface RecordPickerItem {
  id: string;
  name: string;
}

export interface RecordPickerInstruments {
  popular: RecordPickerItem[];
  families: { family: InstrumentFamily; label: string; instruments: RecordPickerItem[] }[];
}

export function getRecordPickerInstruments(): RecordPickerInstruments {
  const item = ({ id, name }: InstrumentDefinition): RecordPickerItem => ({ id, name });
  const melodic = INSTRUMENTS.filter((inst) => inst.family !== "drums");
  return {
    popular: POPULAR_RECORD_INSTRUMENTS.flatMap((id) => melodic.filter((inst) => inst.id === id).map(item)),
    families: FAMILY_ORDER.map((family) => ({
      family,
      label: FAMILY_LABELS[family],
      instruments: melodic.filter((inst) => inst.family === family).map(item),
    })).filter((group) => group.instruments.length > 0),
  };
}
