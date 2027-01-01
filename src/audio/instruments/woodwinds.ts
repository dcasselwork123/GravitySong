import type { InstrumentDefinition } from "./types";

const SAMPLE_MAP_URL = "/samples/lib/woodwinds/strudel.json";

export const WOODWINDS_INSTRUMENTS: InstrumentDefinition[] = [
  {
    id: "tenor_sax",
    name: "Tenor Saxophone",
    family: "woodwinds",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "sax", "saxophone", "saxaphone", "tenor sax", "tenor saxophone", "tenor", "sax solo", "sax lead",
      "sax riff", "real sax", "jazz sax", "smooth sax", "smooth jazz sax", "soulful sax", "warm sax",
      "sexy sax", "sultry sax", "smoky sax", "late night sax", "80s sax", "careless whisper sax",
      "blues sax", "r&b sax", "rock sax", "disco sax", "house sax", "b flat tenor sax", "bb tenor sax",
    ],
    midiRange: [44, 76],
    defaults: {
      gain: 0.62, attack: 0.005, release: 0.16, room: 0.25, roomsize: 2.5, lpf: 9000, hpf: 80,
      clip: 1, humanizeVelocity: 0.1, humanizeTiming: 0.01,
    },
    articulations: {
      soft: { bankId: "tenor_sax_soft", gain: 0.5, attack: 0.012, release: 0.22, lpf: 7000 },
      vibrato: { bankId: "tenor_sax_vibrato", release: 0.22 },
      staccato: { bankId: "tenor_sax_staccato", release: 0.08, room: 0.18 },
    },
    description: "Warm, soulful chromatic tenor sax. The default for any plain \"sax\" request.",
  },
  {
    id: "alto_sax",
    name: "Alto Saxophone",
    family: "woodwinds",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "alto sax", "alto saxophone", "alto", "bright sax", "pop sax", "funk sax", "funky sax", "bebop sax",
      "expressive sax", "high sax", "e flat alto sax", "eb alto sax", "bossa sax", "lo-fi sax", "lofi sax",
    ],
    midiRange: [49, 81],
    defaults: {
      gain: 0.58, attack: 0.005, release: 0.14, room: 0.25, roomsize: 2.5, lpf: 11000, hpf: 110,
      clip: 1, humanizeVelocity: 0.1, humanizeTiming: 0.01,
    },
    articulations: {
      soft: { bankId: "alto_sax_soft", gain: 0.47, attack: 0.012, release: 0.2, lpf: 8000 },
    },
    description: "Bright, expressive alto sax for jazz, funk and pop leads.",
  },
  {
    id: "baritone_sax",
    name: "Baritone Saxophone",
    family: "woodwinds",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "bari sax", "baritone sax", "baritone saxophone", "bari", "bari saxophone", "barry sax", "low sax",
      "deep sax", "bass sax", "big sax", "fat sax", "gritty sax", "honking sax", "sax bass", "sax bassline",
      "e flat baritone sax", "eb baritone sax",
    ],
    midiRange: [36, 69],
    defaults: {
      gain: 0.65, attack: 0.003, release: 0.1, room: 0.15, roomsize: 2, lpf: 8000, hpf: 45,
      clip: 1, humanizeVelocity: 0.08, humanizeTiming: 0.008,
    },
    articulations: {
      soft: { bankId: "baritone_sax_soft", gain: 0.55, attack: 0.01, release: 0.18, lpf: 6000 },
    },
    description: "Deep, punchy low sax for riffs, horn stabs and bass lines.",
  },
  {
    id: "soprano_sax",
    name: "Soprano Saxophone",
    family: "woodwinds",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "soprano sax", "soprano saxophone", "sweet sax", "straight sax", "kenny g", "kenny g sax",
      "elevator sax", "new age sax", "highest sax", "b flat soprano sax", "bb soprano sax",
    ],
    midiRange: [56, 88],
    defaults: {
      gain: 0.52, attack: 0.008, release: 0.18, room: 0.35, roomsize: 3, lpf: 11000, hpf: 150,
      clip: 1, humanizeVelocity: 0.09, humanizeTiming: 0.01,
    },
    articulations: {
      soft: { bankId: "soprano_sax_soft", gain: 0.43, attack: 0.015, release: 0.24, lpf: 8500 },
    },
    description: "Sweet, singing high sax for smooth melodies.",
  },
  {
    id: "flute",
    name: "Concert Flute",
    family: "woodwinds",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "flute", "flutes", "concert flute", "real flute", "orchestral flute", "classical flute", "jazz flute",
      "transverse flute", "silver flute", "western flute", "airy flute", "breathy flute", "flute solo",
      "flute melody", "flute lead", "trap flute", "disco flute",
    ],
    midiRange: [60, 96],
    defaults: {
      gain: 0.52, attack: 0.01, release: 0.2, room: 0.35, roomsize: 3, lpf: 12000, hpf: 180,
      clip: 1, humanizeVelocity: 0.1, humanizeTiming: 0.01,
    },
    articulations: {
      expressive: { bankId: "flute_expressive", attack: 0.02, release: 0.3, room: 0.4 },
      staccato: { bankId: "flute_staccato", attack: 0.002, release: 0.1, room: 0.25 },
    },
    description: "Airy concert flute with natural vibrato.",
  },
  {
    id: "clarinet",
    name: "Bb Clarinet",
    family: "woodwinds",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "clarinet", "clarinets", "clarinette", "bb clarinet", "b flat clarinet", "orchestral clarinet",
      "jazz clarinet", "swing clarinet", "klezmer clarinet", "dixieland clarinet", "woody clarinet",
      "licorice stick", "woodwind", "woodwinds",
    ],
    midiRange: [50, 91],
    defaults: {
      gain: 0.55, attack: 0.01, release: 0.18, room: 0.3, roomsize: 3, lpf: 9000, hpf: 100,
      clip: 1, humanizeVelocity: 0.08, humanizeTiming: 0.01,
    },
    articulations: {
      staccato: { bankId: "clarinet_staccato", attack: 0.002, release: 0.08, room: 0.22 },
    },
    description: "Warm, round clarinet from dark chalumeau to clear high register.",
  },
  {
    id: "oboe",
    name: "Oboe",
    family: "woodwinds",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "oboe", "oboes", "hautbois", "orchestral oboe", "classical oboe", "reedy oboe", "double reed",
      "nasal woodwind", "plaintive oboe", "pastoral oboe", "oboe solo", "oboe melody",
    ],
    midiRange: [58, 91],
    defaults: {
      gain: 0.48, attack: 0.008, release: 0.18, room: 0.35, roomsize: 3.5, lpf: 10000, hpf: 160,
      clip: 1, humanizeVelocity: 0.08, humanizeTiming: 0.01,
    },
    articulations: {
      straight: { bankId: "oboe_straight" },
      staccato: { bankId: "oboe_staccato", attack: 0.002, release: 0.08, room: 0.25 },
    },
    description: "Reedy, plaintive orchestral oboe with vibrato.",
  },
  {
    id: "bassoon",
    name: "Bassoon",
    family: "woodwinds",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "bassoon", "bassoons", "fagott", "fagotto", "orchestral bassoon", "classical bassoon", "low woodwind",
      "low reed", "comic bassoon", "grandpa bassoon", "bassoon bass", "bassoon solo",
    ],
    midiRange: [34, 75],
    defaults: {
      gain: 0.6, attack: 0.008, release: 0.16, room: 0.3, roomsize: 3, lpf: 7500, hpf: 45,
      clip: 1, humanizeVelocity: 0.08, humanizeTiming: 0.01,
    },
    articulations: {
      vibrato: { bankId: "bassoon_vibrato", release: 0.24 },
      staccato: { bankId: "bassoon_staccato", attack: 0.002, release: 0.08, room: 0.22 },
    },
    description: "Rich, characterful low double reed.",
  },
  {
    id: "piccolo",
    name: "Piccolo",
    family: "woodwinds",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "piccolo", "piccolos", "piccolo flute", "ottavino", "tiny flute", "small flute", "high flute",
      "marching piccolo", "fife", "military flute",
    ],
    midiRange: [74, 108],
    defaults: {
      gain: 0.36, attack: 0.006, release: 0.15, room: 0.35, roomsize: 3, lpf: 14000, hpf: 400,
      clip: 1, humanizeVelocity: 0.08, humanizeTiming: 0.008,
    },
    articulations: {
      staccato: { bankId: "piccolo_staccato", attack: 0.002, release: 0.08, room: 0.25 },
    },
    description: "Brilliant, piercing piccolo for sparkle on top of a mix.",
  },
  {
    id: "pan_flute",
    name: "Pan Flute",
    family: "woodwinds",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "pan flute", "panflute", "pan pipes", "panpipes", "pan pipe", "zampona", "siku", "antara", "nai",
      "syrinx", "andean flute", "peruvian flute", "zamfir",
    ],
    midiRange: [60, 96],
    defaults: {
      gain: 0.5, attack: 0.008, release: 0.25, room: 0.45, roomsize: 4, lpf: 10000, hpf: 180,
      clip: 1, humanizeVelocity: 0.1, humanizeTiming: 0.012,
    },
    description: "Breathy pan pipes for dreamy and Andean-style melodies.",
  },
  {
    id: "recorder",
    name: "Alto Recorder",
    family: "woodwinds",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "recorder", "recorders", "alto recorder", "treble recorder", "baroque recorder", "baroque flute",
      "blockflute", "block flute", "blockflöte", "medieval flute", "renaissance flute", "wooden flute",
    ],
    midiRange: [65, 88],
    defaults: {
      gain: 0.5, attack: 0.006, release: 0.15, room: 0.35, roomsize: 3, lpf: 11000, hpf: 200,
      clip: 1, humanizeVelocity: 0.06, humanizeTiming: 0.01,
    },
    articulations: {
      staccato: { bankId: "recorder_staccato", attack: 0.002, release: 0.08, room: 0.25 },
    },
    description: "Woody baroque alto recorder with gentle vibrato.",
  },
  {
    id: "soprano_recorder",
    name: "Soprano Recorder",
    family: "woodwinds",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: ["soprano recorder", "descant recorder", "school recorder", "high recorder"],
    midiRange: [72, 96],
    defaults: {
      gain: 0.42, attack: 0.006, release: 0.14, room: 0.35, roomsize: 3, lpf: 12000, hpf: 300,
      clip: 1, humanizeVelocity: 0.06, humanizeTiming: 0.01,
    },
    description: "Bright, pure baroque soprano recorder.",
  },
  {
    id: "tenor_recorder",
    name: "Tenor Recorder",
    family: "woodwinds",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: ["tenor recorder", "mellow recorder", "low recorder"],
    midiRange: [60, 83],
    defaults: {
      gain: 0.52, attack: 0.008, release: 0.18, room: 0.35, roomsize: 3, lpf: 9000, hpf: 150,
      clip: 1, humanizeVelocity: 0.06, humanizeTiming: 0.01,
    },
    description: "Mellow baroque tenor recorder.",
  },
  {
    id: "bass_recorder",
    name: "Bass Recorder",
    family: "woodwinds",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: ["bass recorder", "deep recorder", "hollow flute", "dark flute"],
    midiRange: [53, 76],
    defaults: {
      gain: 0.58, attack: 0.008, release: 0.2, room: 0.35, roomsize: 3, lpf: 8000, hpf: 100,
      clip: 1, humanizeVelocity: 0.06, humanizeTiming: 0.01,
    },
    description: "Dark, hollow baroque bass recorder.",
  },
];
