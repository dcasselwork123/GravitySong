import type {
  DrumKitDefinition,
  InstrumentDefaults,
  InstrumentDefinition,
  InstrumentFamily,
} from "./types";

// SWARM_MERGE_IMPORTS: import the nine family modules here, e.g.
//   import { KEYS_INSTRUMENTS } from "./keys";
//   import { DRUM_KITS, DRUMS_INSTRUMENTS } from "./drums";

// SWARM_MERGE_IMPORTS: list the imported *_INSTRUMENTS arrays here. A listed family replaces its built-in entries.
const FAMILY_MODULES: readonly (readonly InstrumentDefinition[])[] = [];

// SWARM_MERGE_IMPORTS: set to DRUM_KITS. A non-empty list replaces the built-in kits.
const KIT_MODULE: readonly DrumKitDefinition[] = [];

type BuiltinRow = [
  id: string,
  name: string,
  midiRange: [number, number],
  synonyms: string[],
  defaults?: InstrumentDefaults,
  articulations?: InstrumentDefinition["articulations"],
];

function family(id: InstrumentFamily, rows: BuiltinRow[]): InstrumentDefinition[] {
  return rows.map(([bank, name, midiRange, synonyms, defaults = {}, articulations]) => ({
    id: bank,
    name,
    family: id,
    sampleMapUrl: `/samples/lib/${id}/strudel.json`,
    synonyms,
    midiRange,
    defaults,
    ...(articulations ? { articulations } : {}),
  }));
}

const PIZZICATO = { pizzicato: { bankId: "strings_pizzicato", attack: 0.002, release: 0.3 } };

const BUILTIN_INSTRUMENTS: InstrumentDefinition[] = [
  ...family("keys", [
    ["grand_piano", "Grand Piano", [21, 108], ["piano", "acoustic piano", "concert piano", "keys", "keyboard"]],
    ["upright_piano", "Upright Piano", [21, 108], ["honky tonk piano", "old piano", "felt piano"]],
    ["rhodes", "Rhodes Electric Piano", [28, 100], ["electric piano", "e piano", "rhodey", "fender rhodes"]],
    ["wurlitzer", "Wurlitzer", [33, 96], ["wurli", "wurly"]],
    ["hammond_organ", "Hammond Organ", [36, 96], ["organ", "hammond", "leslie organ", "b3 organ"], { gain: 0.5 }],
    ["pipe_organ", "Pipe Organ", [36, 96], ["church organ", "cathedral organ"], { gain: 0.5, room: 0.6 }],
    ["clavinet", "Clavinet", [29, 88], ["clav", "funky clav"]],
    ["harpsichord", "Harpsichord", [29, 89], ["cembalo"]],
    ["celesta", "Celesta", [60, 108], ["celeste", "music box"]],
  ]),
  ...family("guitars", [
    ["nylon_guitar", "Nylon Guitar", [40, 84], ["classical guitar", "spanish guitar", "nylon string guitar", "flamenco guitar"]],
    ["acoustic_guitar", "Acoustic Guitar", [40, 86], ["steel string guitar", "steel guitar", "folk guitar", "strummed guitar"]],
    ["clean_guitar", "Clean Electric Guitar", [40, 88], ["electric guitar", "guitar", "gtr", "clean electric guitar", "funk guitar"]],
    ["jazz_guitar", "Jazz Guitar", [40, 86], ["hollow body guitar", "archtop guitar"]],
    ["crunch_guitar", "Crunch Guitar", [40, 88], ["overdriven guitar", "rock guitar", "overdrive guitar"], { gain: 0.5 }],
    ["distorted_guitar", "Distorted Guitar", [40, 88], ["distortion guitar", "metal guitar", "heavy guitar"], { gain: 0.45 }],
    ["muted_guitar", "Muted Guitar", [40, 84], ["palm muted guitar", "palm mute guitar"]],
    ["twelve_string_guitar", "12-String Guitar", [40, 86], ["12 string guitar", "twelve string"]],
  ]),
  ...family("basses", [
    ["upright_bass", "Upright Bass", [28, 67], ["double bass", "acoustic bass", "jazz bass", "standup bass", "walking bass"]],
    ["electric_bass", "Electric Bass", [28, 67], ["bass", "bass guitar", "fingered bass", "finger bass", "bassline"]],
    ["picked_bass", "Picked Bass", [28, 67], ["pick bass", "rock bass"]],
    ["slap_bass", "Slap Bass", [28, 67], ["slapped bass", "funk bass", "pop bass", "slap"]],
    ["fretless_bass", "Fretless Bass", [28, 67], ["fretless"]],
    ["bass_808", "808 Bass", [24, 60], ["808 sub", "sub bass", "trap bass"]],
    ["synth_bass", "Synth Bass", [24, 67], ["analog bass", "moog bass", "moog"]],
    ["acid_bass", "Acid Bass", [24, 72], ["303", "tb 303", "303 bass"]],
  ]),
  ...family("woodwinds", [
    ["tenor_sax", "Tenor Saxophone", [44, 76], ["tenor", "sax", "saxophone"]],
    ["alto_sax", "Alto Saxophone", [49, 81], ["alto"]],
    ["baritone_sax", "Baritone Saxophone", [36, 69], ["bari sax", "bari"]],
    ["soprano_sax", "Soprano Saxophone", [56, 88], ["smooth jazz sax"]],
    ["flute", "Flute", [60, 96], ["concert flute"]],
    ["clarinet", "Clarinet", [50, 91], ["licorice stick"]],
    ["oboe", "Oboe", [58, 91], ["english horn"]],
    ["bassoon", "Bassoon", [34, 75], ["fagott"]],
    ["piccolo", "Piccolo", [74, 108], ["piccolo flute"]],
    ["pan_flute", "Pan Flute", [60, 96], ["panpipes", "pan pipes"]],
  ]),
  ...family("brass", [
    ["trumpet", "Trumpet", [54, 86], ["solo trumpet"]],
    ["muted_trumpet", "Muted Trumpet", [54, 84], ["harmon mute trumpet", "mute trumpet"]],
    ["trombone", "Trombone", [40, 72], ["slide trombone"]],
    ["french_horn", "French Horn", [41, 77], ["orchestral horn"]],
    ["tuba", "Tuba", [28, 58], ["sousaphone"]],
    ["brass_section", "Brass Section", [40, 84], ["horns", "horn", "brass", "horn section", "brass ensemble", "horn stabs", "brass stabs"]],
    ["synth_brass", "Synth Brass", [36, 84], ["80s brass", "analog brass"]],
  ]),
  ...family("strings", [
    ["violin", "Violin", [55, 96], ["fiddle", "solo violin"], {}, PIZZICATO],
    ["viola", "Viola", [48, 84], ["solo viola"], {}, PIZZICATO],
    ["cello", "Cello", [36, 76], ["solo cello", "violoncello"], {}, PIZZICATO],
    ["contrabass", "Contrabass", [28, 60], ["orchestral bass", "bowed bass", "arco bass"], {}, PIZZICATO],
    ["strings_ensemble", "String Ensemble", [36, 91], ["strings", "string section", "orchestra", "orchestral strings", "string quartet"], {}, PIZZICATO],
    ["strings_pizzicato", "Pizzicato Strings", [36, 91], ["pizzicato", "pizz", "plucked strings"], { attack: 0.002, release: 0.3 }],
    ["strings_tremolo", "Tremolo Strings", [36, 91], ["trem strings"]],
    ["harp", "Harp", [24, 103], ["orchestral harp", "concert harp"], { attack: 0.002, release: 0.8 }],
  ]),
  ...family("mallets-world", [
    ["marimba", "Marimba", [45, 96], ["mallets"]],
    ["vibraphone", "Vibraphone", [53, 89], ["vibes"]],
    ["xylophone", "Xylophone", [65, 108], ["xylo"]],
    ["glockenspiel", "Glockenspiel", [67, 108], ["glock", "bells", "orchestra bells"]],
    ["tubular_bells", "Tubular Bells", [60, 77], ["chimes", "church bells"]],
    ["timpani", "Timpani", [36, 60], ["kettle drums", "kettledrum"]],
    ["kalimba", "Kalimba", [55, 88], ["thumb piano", "mbira"]],
    ["steel_drums", "Steel Drums", [55, 88], ["steel pan", "steelpan"]],
    ["sitar", "Sitar", [48, 79], ["indian sitar"]],
    ["koto", "Koto", [45, 84], ["japanese koto"]],
    ["banjo", "Banjo", [48, 84], ["bluegrass banjo"]],
    ["accordion", "Accordion", [41, 89], ["squeezebox", "bandoneon"]],
  ]),
  ...family("synths-choir", [
    ["choir_aahs", "Choir Aahs", [43, 84], ["choir", "aahs", "gospel choir", "vocal choir"]],
    ["choir_oohs", "Choir Oohs", [43, 84], ["oohs"]],
    ["synth_pad_warm", "Warm Synth Pad", [36, 96], ["warm pad", "pad", "synth pad", "analog pad"]],
    ["synth_pad_glass", "Glass Synth Pad", [36, 96], ["glass pad", "glassy pad"]],
    ["synth_lead", "Synth Lead", [36, 96], ["lead synth", "synth", "synthesizer", "lead"]],
    ["synth_pluck", "Synth Pluck", [36, 96], ["pluck", "plucked synth"], { attack: 0.002, release: 0.25 }],
    ["synth_bell", "Synth Bell", [48, 103], ["fm bell"], { attack: 0.002, release: 1 }],
    ["synth_arp", "Synth Arp", [36, 96], ["arp synth", "arpeggiator synth"], { attack: 0.002, release: 0.2 }],
  ]),
];

const DRUMS_URL = "/samples/lib/drums/strudel.json";

function kit(id: string, name: string, prefix: string, pieces: string, synonyms: string[]): DrumKitDefinition {
  return {
    id,
    name,
    synonyms,
    sampleMapUrl: DRUMS_URL,
    pieces: Object.fromEntries(pieces.split(" ").map((piece) => [piece, `${prefix}_${piece}`])),
  };
}

const BUILTIN_KITS: DrumKitDefinition[] = [
  kit("acoustic", "Acoustic Kit", "acoustic", "bd sd hh oh cp rs cr rd lt mt ht perc", [
    "acoustic drums", "real drums", "real kit", "live drums", "studio drums", "rock drums", "drums", "drum kit",
  ]),
  kit("kit_808", "TR-808", "kit808", "bd sd hh oh cp rs cr lt mt ht perc", ["808", "808 drums", "trap drums"]),
  kit("kit_909", "TR-909", "kit909", "bd sd hh oh cp rs cr rd lt mt ht perc", ["909", "909 drums", "techno drums"]),
  kit("jazz_brushes", "Jazz Brushes", "jazz", "bd sd hh oh rs cr rd lt mt ht perc", [
    "brushes", "brushed drums", "jazz kit", "jazz drums",
  ]),
  kit("lofi", "Lo-Fi Kit", "lofi", "bd sd hh oh cp rs cr perc", ["lo fi", "lofi drums", "dusty drums", "boom bap drums"]),
];

const PIECE_NAMES: Record<string, string> = {
  bd: "Kick", sd: "Snare", hh: "Closed Hat", oh: "Open Hat", cp: "Clap", rs: "Rimshot",
  cr: "Crash", rd: "Ride", lt: "Low Tom", mt: "Mid Tom", ht: "High Tom", perc: "Percussion",
};

function kitInstruments(kits: readonly DrumKitDefinition[]): InstrumentDefinition[] {
  return kits.flatMap((k) =>
    Object.entries(k.pieces).map(([piece, bank]) => ({
      id: bank,
      name: `${k.name} ${PIECE_NAMES[piece] ?? piece}`,
      family: "drums" as const,
      sampleMapUrl: k.sampleMapUrl,
      synonyms: [],
      midiRange: [36, 36] as [number, number],
      isPercussion: true,
      defaults: {},
    }))
  );
}

export const DRUM_KIT_CATALOG: readonly DrumKitDefinition[] = KIT_MODULE.length > 0 ? KIT_MODULE : BUILTIN_KITS;

const merged = FAMILY_MODULES.flat();
const mergedFamilies = new Set(merged.map((inst) => inst.family));

export const INSTRUMENT_CATALOG: readonly InstrumentDefinition[] = [
  ...merged,
  ...[...BUILTIN_INSTRUMENTS, ...kitInstruments(DRUM_KIT_CATALOG)].filter((inst) => !mergedFamilies.has(inst.family)),
];
