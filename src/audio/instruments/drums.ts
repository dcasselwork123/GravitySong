import type { DrumKitDefinition, InstrumentDefaults, InstrumentDefinition } from "./types";

const SAMPLE_MAP_URL = "/samples/lib/drums/strudel.json";

// Strudel plays unpitched banks at their recorded pitch on c2 (36); beyond this range repitching sounds unnatural.
const REPITCH_RANGE: [number, number] = [24, 60];

type Piece = "bd" | "sd" | "hh" | "oh" | "cp" | "rs" | "cr" | "rd" | "lt" | "mt" | "ht" | "perc" | "swirl";

interface PieceInfo {
  name: string;
  words: string[];
  defaults: InstrumentDefaults;
}

const PIECES: Record<Piece, PieceInfo> = {
  bd: {
    name: "Kick",
    words: ["kick", "kick drum", "bass drum", "bassdrum", "bd", "foot drum"],
    defaults: { gain: 1, room: 0 },
  },
  sd: {
    name: "Snare",
    words: ["snare", "snare drum", "sd", "backbeat"],
    defaults: { gain: 0.9 },
  },
  hh: {
    name: "Closed Hi-Hat",
    words: ["hi-hat", "hihat", "hi hat", "hat", "hats", "hh", "closed hat", "closed hi-hat", "closed hihat"],
    defaults: { gain: 0.55, hpf: 200 },
  },
  oh: {
    name: "Open Hi-Hat",
    words: ["open hat", "open hi-hat", "open hihat", "open hi hat", "oh"],
    defaults: { gain: 0.5, hpf: 200 },
  },
  cp: {
    name: "Clap",
    words: ["clap", "claps", "hand clap", "handclap", "handclaps", "cp"],
    defaults: { gain: 0.75 },
  },
  rs: {
    name: "Rimshot",
    words: ["rim", "rimshot", "rim shot", "side stick", "sidestick", "cross stick", "cross-stick", "rs"],
    defaults: { gain: 0.7 },
  },
  cr: {
    name: "Crash Cymbal",
    words: ["crash", "crash cymbal", "cymbal", "cymbal crash", "cr"],
    defaults: { gain: 0.55, hpf: 150 },
  },
  rd: {
    name: "Ride Cymbal",
    words: ["ride", "ride cymbal", "rd"],
    defaults: { gain: 0.5, hpf: 150 },
  },
  lt: {
    name: "Low Tom",
    words: ["low tom", "floor tom", "lo tom", "lt"],
    defaults: { gain: 0.8 },
  },
  mt: {
    name: "Mid Tom",
    words: ["mid tom", "middle tom", "medium tom", "mt"],
    defaults: { gain: 0.8 },
  },
  ht: {
    name: "High Tom",
    words: ["high tom", "hi tom", "rack tom", "ht"],
    defaults: { gain: 0.8 },
  },
  perc: {
    name: "Percussion",
    words: ["perc", "percussion"],
    defaults: { gain: 0.6 },
  },
  swirl: {
    name: "Brush Swirl",
    words: ["swirl", "sweep", "stir", "snare swirl", "snare sweep"],
    defaults: { gain: 0.6 },
  },
};

interface BankInfo {
  description: string;
  name?: string;
  synonyms?: string[];
  defaults?: InstrumentDefaults;
}

interface KitInfo {
  id: string;
  name: string;
  bankPrefix: string;
  /** Words a user puts in front of a piece name, e.g. "808" in "808 kick". */
  qualifiers: string[];
  synonyms: string[];
  defaults: InstrumentDefaults;
  banks: Partial<Record<Piece, BankInfo>>;
  /** Stand-ins for canonical pieces this kit has no recording of. */
  substitutes?: Partial<Record<Piece, Piece>>;
}

const KITS: KitInfo[] = [
  {
    id: "acoustic",
    name: "Acoustic Studio Kit",
    bankPrefix: "acoustic",
    qualifiers: ["acoustic", "studio", "live", "real", "rock"],
    synonyms: [
      "acoustic", "acoustic kit", "acoustic drums", "acoustic drum kit", "studio kit", "studio drums", "live drums",
      "live kit", "real drums", "real drum kit", "rock kit", "rock drums", "drum set", "drumset", "drummer",
      "natural drums", "organic drums", "salamander", "salamander drumkit",
    ],
    defaults: { room: 0.12, roomsize: 2, humanizeVelocity: 0.1, humanizeTiming: 0.006 },
    banks: {
      bd: { description: "18-inch birch kick. :0-5 hard, :6-11 medium, :12-16 soft." },
      sd: {
        description: "14x5 birch stave snare. :0-5 hard, :6-11 medium-hard, :12-17 medium, :18-21 ghost notes.",
        synonyms: ["ghost note", "ghost notes", "ghost snare"],
      },
      hh: { description: "14-inch hi-hat, closed. :0-9 hard, :10-19 soft." },
      oh: { description: "14-inch hi-hat, open. :0-4 hard, :5-9 medium, :10-14 soft." },
      rs: { description: "Snare side stick, ten round-robins." },
      cr: { description: "18-inch crash (:0-5), 20-inch thin crash (:6-9), soft 18-inch crash (:10-13)." },
      rd: { description: "20-inch medium ride. :0-7 medium, :8-11 hard." },
      lt: { description: "14-inch floor tom. :0-5 hard, :6-11 medium, :12-15 soft." },
      mt: { description: "12-inch rack tom tuned down three semitones. :0-5 hard, :6-9 medium, :10-13 soft." },
      ht: { description: "12-inch rack tom. :0-5 hard, :6-11 medium, :12-15 soft." },
      cp: { description: "Real recorded hand claps. :0-5 loud, :6-9 soft." },
      perc: {
        name: "Cowbell",
        description: "Real cowbell. :0-5 hard, :6-9 medium.",
        synonyms: ["acoustic cowbell", "real cowbell", "cowbell", "cow bell"],
      },
    },
  },
  {
    id: "kit_808",
    name: "Roland TR-808",
    bankPrefix: "kit808",
    qualifiers: ["808", "tr-808", "tr808", "trap"],
    synonyms: [
      "808", "808s", "808 kit", "808 drums", "808 drum machine", "tr-808", "tr808", "tr 808", "roland 808",
      "roland tr-808", "eight-oh-eight", "eight oh eight", "trap kit", "trap drums", "electro kit", "miami bass kit",
      "old school hip hop drums", "analog drum machine",
    ],
    defaults: { room: 0, humanizeVelocity: 0.02, humanizeTiming: 0 },
    banks: {
      bd: {
        description: "TR-808 kick at five tone settings, each with five decays. :0 medium, :2 and :7 long booms, :4 short thud.",
        synonyms: ["808 boom", "808 sub", "sub kick", "boomy kick", "long 808"],
      },
      sd: { description: "TR-808 snare across 25 tone and snappy settings." },
      hh: { description: "TR-808 closed hat (:0), plus two TR-8 recreations (:1-2).", synonyms: ["trap hats", "808 ticks"] },
      oh: { description: "TR-808 open hat at five decay settings." },
      cp: { description: "TR-808 clap (:0), plus two TR-8 recreations (:1-2)." },
      rs: { description: "TR-808 rimshot (:0), plus a TR-8 recreation (:1)." },
      cr: { description: "TR-808 cymbal across 25 tone and decay settings." },
      lt: { description: "TR-808 low tom at five tunings." },
      mt: { description: "TR-808 mid tom at five tunings." },
      ht: { description: "TR-808 high tom at five tunings." },
      perc: {
        description: ":0 cowbell, :1 claves, :2 maracas, :3 high conga, :4 mid conga, :5 low conga.",
        synonyms: ["808 cowbell", "808 clave", "808 claves", "808 maracas", "808 shaker", "808 conga", "808 congas"],
      },
    },
    substitutes: { rd: "cr" },
  },
  {
    id: "kit_909",
    name: "Roland TR-909",
    bankPrefix: "kit909",
    qualifiers: ["909", "tr-909", "tr909", "techno", "house"],
    synonyms: [
      "909", "909s", "909 kit", "909 drums", "909 drum machine", "tr-909", "tr909", "tr 909", "roland 909",
      "roland tr-909", "nine-oh-nine", "nine oh nine", "techno kit", "techno drums", "house kit", "house drums",
      "rave drums", "trance drums", "club drums", "four on the floor drums",
    ],
    defaults: { room: 0, humanizeVelocity: 0.02, humanizeTiming: 0 },
    banks: {
      bd: {
        description: "TR-909 kick, three settings (:0-2) and three with extra attack (:3-5).",
        synonyms: ["four on the floor kick", "punchy techno kick"],
      },
      sd: { description: "TR-909 snare, three settings (:0-2) and two with extra attack (:3-4)." },
      hh: { description: "TR-909 closed hat, normal and short." },
      oh: { description: "TR-909 open hat, normal and short.", synonyms: ["offbeat hat", "off-beat hat"] },
      cp: { description: "TR-909 clap, normal and long." },
      rs: { description: "TR-909 rimshot." },
      cr: { description: "TR-909 crash, normal and short." },
      rd: { description: "TR-909 ride, normal and short." },
      lt: { description: "TR-909 low tom, normal, short and long." },
      mt: { description: "TR-909 mid tom, normal, short and long." },
      ht: { description: "TR-909 high tom, normal, short and long." },
      perc: {
        description: "Companion 707/727 voices: :0 tambourine, :1 cabasa, :2 low agogo, :3 high agogo.",
        synonyms: ["707 tambourine", "727 cabasa", "727 agogo", "techno tambourine", "house tambourine"],
      },
    },
  },
  {
    id: "jazz_brushes",
    name: "Jazz Brush Kit",
    bankPrefix: "jazz",
    qualifiers: ["jazz", "brush", "brushed", "brushes", "soft"],
    synonyms: [
      "jazz", "jazz kit", "jazz drums", "jazz drum kit", "brushes", "brush kit", "brushed drums", "brushed kit",
      "jazz brushes", "jazz brush kit", "soft drums", "swing drums", "swing kit", "ballad drums", "lounge drums",
      "bossa drums", "coffee shop drums", "bebop drums",
    ],
    defaults: { room: 0.2, roomsize: 2.5, humanizeVelocity: 0.14, humanizeTiming: 0.01 },
    banks: {
      bd: {
        description: "Undamped 24-inch kick, mellow and round. :0-3 medium, :4-7 soft, :8-11 very soft.",
        synonyms: ["feathered kick", "mellow kick"],
        defaults: { gain: 0.8 },
      },
      sd: {
        description: "14-inch snare tapped with brushes. :0-3 firm, :4-7 medium, :8-11 soft.",
        synonyms: ["snare with brushes", "brush tap"],
      },
      hh: { description: "Closed hi-hat with brushes. :0-3 firm, :4-7 medium, :8-11 soft." },
      oh: { description: "Open hi-hat with brushes. :0-3 medium, :4-7 soft." },
      rs: { description: "Snare cross-stick. :0-3 medium, :4-7 soft.", synonyms: ["bossa rim", "bossa cross stick"] },
      cr: { description: "17-inch crash with brushes. :0-3 firm, :4-7 soft." },
      rd: {
        description: "22-inch ride. :0-2 stick, :3-5 softer stick, :6-9 brushes.",
        synonyms: ["swing ride", "spang-a-lang", "ding ding-a-ding"],
      },
      lt: { description: "18-inch tom with brushes. :0-3 firm, :4-7 soft." },
      mt: { description: "15-inch tom with brushes. :0-3 firm, :4-7 soft." },
      ht: { description: "14-inch tom with brushes. :0-3 firm, :4-7 soft." },
      perc: {
        name: "Foot Hi-Hat",
        description: "Hi-hat closed with the pedal, for beats 2 and 4. :0-3 firm, :4-7 soft.",
        synonyms: ["foot hat", "foot hi-hat", "pedal hat", "pedal hi-hat", "hi-hat chick", "hat chick"],
      },
      swirl: {
        description: "Sustained brush circles on the snare, up to six seconds each, in four styles (two takes each).",
        synonyms: ["brush loop", "circular brushes"],
      },
    },
    substitutes: { cp: "rs" },
  },
  {
    id: "lofi",
    name: "Lo-Fi / Boom-Bap Kit",
    bankPrefix: "lofi",
    qualifiers: ["lofi", "lo-fi", "lo fi", "boom bap", "dusty", "vintage"],
    synonyms: [
      "lofi", "lo-fi", "lo fi", "lofi kit", "lo-fi kit", "lofi drums", "lo-fi drums", "boom bap", "boom-bap",
      "boombap", "boom bap kit", "boom bap drums", "dusty drums", "dusty kit", "vintage drums", "vintage kit",
      "hip hop drums", "hip-hop drums", "hip hop kit", "chillhop drums", "study beats drums", "sampled breaks",
      "sp-1200 drums", "mpc drums", "crunchy drums",
    ],
    defaults: { room: 0.08, roomsize: 1.5, lpf: 9000, humanizeVelocity: 0.12, humanizeTiming: 0.012 },
    banks: {
      bd: { description: "Warm kick with sampler grit. :0-3 hard, :4-7 softer, :8-11 hard with snare rattle." },
      sd: { description: "Cracking dusty snare, ordered hardest (:0) to softest (:9)." },
      hh: { description: "Dusty closed hat. :0-3 hard, :4-7 soft." },
      oh: { description: "Dusty open hat. :0-2 hard, :3-5 medium, :6-8 soft." },
      cp: { description: "Real claps through sampler grit. :0-5 hand claps, :6-9 finger claps." },
      rs: { description: "Dusty cross-stick, ordered hardest (:0) to softest (:6)." },
      cr: { description: "Dark crash. :0-3 hard, :4-7 softer." },
      rd: { description: "Dark ride. :0-3 hard, :4-7 softer." },
      lt: { description: "Dusty low tom, ordered hardest (:0) to softest (:6)." },
      ht: { description: "Dusty high tom, ordered hardest (:0) to softest (:6)." },
      perc: {
        description: ":0-3 shaker, :4-7 tambourine.",
        synonyms: ["lofi shaker", "lo-fi shaker", "dusty shaker", "lofi tambourine", "lo-fi tambourine"],
      },
    },
    substitutes: { mt: "ht" },
  },
];

const ARTICULATIONS: Partial<Record<Piece, Record<string, Piece>>> = {
  hh: { open: "oh" },
  oh: { closed: "hh" },
  sd: { rimshot: "rs", swirl: "swirl" },
};

const CANONICAL_PIECES: Piece[] = ["bd", "sd", "hh", "oh", "cp", "rs", "cr", "rd", "lt", "mt", "ht", "perc"];

function articulationsFor(kit: KitInfo, piece: Piece): InstrumentDefinition["articulations"] {
  const available = Object.entries(ARTICULATIONS[piece] ?? {}).filter(([, target]) => kit.banks[target]);
  if (available.length === 0) return undefined;
  return Object.fromEntries(available.map(([name, target]) => [name, { bankId: `${kit.bankPrefix}_${target}` }]));
}

function defineBank(kit: KitInfo, piece: Piece, bank: BankInfo): InstrumentDefinition {
  const id = `${kit.bankPrefix}_${piece}`;
  const info = PIECES[piece];
  const qualified = kit.qualifiers.flatMap((qualifier) => info.words.map((word) => `${qualifier} ${word}`));
  const articulations = articulationsFor(kit, piece);
  return {
    id,
    name: `${kit.name} ${bank.name ?? info.name}`,
    family: "drums",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [...new Set([...(bank.synonyms ?? []), ...qualified])],
    midiRange: REPITCH_RANGE,
    isPercussion: true,
    defaults: { attack: 0, release: 0.05, ...kit.defaults, ...info.defaults, ...bank.defaults },
    ...(articulations ? { articulations } : {}),
    description: bank.description,
  };
}

export const DRUMS_INSTRUMENTS: InstrumentDefinition[] = KITS.flatMap((kit) =>
  (Object.entries(kit.banks) as [Piece, BankInfo][]).map(([piece, bank]) => defineBank(kit, piece, bank)),
);

export const DRUM_KITS: DrumKitDefinition[] = KITS.map((kit) => ({
  id: kit.id,
  name: kit.name,
  synonyms: kit.synonyms,
  sampleMapUrl: SAMPLE_MAP_URL,
  pieces: Object.fromEntries(
    CANONICAL_PIECES.map((piece) => [piece, `${kit.bankPrefix}_${kit.substitutes?.[piece] ?? piece}`]),
  ),
}));
