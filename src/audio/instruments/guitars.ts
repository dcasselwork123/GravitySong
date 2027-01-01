import type { InstrumentDefinition } from "./types";

const SAMPLE_MAP_URL = "/samples/lib/guitars/strudel.json";

export const GUITARS_INSTRUMENTS: InstrumentDefinition[] = [
  {
    id: "nylon_guitar",
    name: "Nylon-String Classical Guitar",
    family: "guitars",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "nylon guitar", "nylon string guitar", "nylon-string guitar", "nylon strings", "nylon",
      "classical guitar", "spanish guitar", "flamenco guitar", "flamenco", "bossa nova guitar",
      "bossa guitar", "latin guitar", "fingerpicked guitar", "fingerstyle guitar", "finger picked guitar",
      "gut string guitar", "soft acoustic guitar", "warm acoustic guitar", "romantic guitar",
      "acoustic guitar nylon", "gm acoustic guitar nylon",
    ],
    midiRange: [31, 84],
    defaults: {
      gain: 0.75, attack: 0.001, release: 0.4, room: 0.22, roomsize: 2.5, lpf: 11000, clip: 1.6,
      humanizeVelocity: 0.1, humanizeTiming: 0.008,
    },
    articulations: {
      fingerpicked: { clip: 1.8, release: 0.5 },
      staccato: { clip: 0.4, release: 0.06 },
      warm: { lpf: 4000, gain: 0.85 },
    },
    description: "Real Spanish classical guitar, sampled nearly every semitone. Warm and round for fingerpicking, bossa and ballads.",
  },
  {
    id: "acoustic_guitar",
    name: "Steel-String Acoustic Guitar",
    family: "guitars",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "acoustic guitar", "acoustic", "guitar", "steel guitar acoustic", "steel string guitar", "steel-string guitar",
      "steel string acoustic", "steel acoustic guitar", "folk guitar", "country guitar", "campfire guitar",
      "strummed guitar", "strumming guitar", "dreadnought", "dreadnought guitar", "western guitar",
      "singer songwriter guitar", "unplugged guitar", "bluegrass guitar", "flatpicked guitar",
      "acoustic guitar steel", "gm acoustic guitar steel",
    ],
    midiRange: [40, 84],
    defaults: {
      gain: 0.65, attack: 0.001, release: 0.35, room: 0.18, roomsize: 2, hpf: 70, clip: 1.5,
      humanizeVelocity: 0.1, humanizeTiming: 0.008,
    },
    articulations: {
      strummed: { clip: 1.8, gain: 0.55, humanizeTiming: 0.012 },
      staccato: { clip: 0.4, release: 0.05 },
      soft: { gain: 0.5, lpf: 6000 },
    },
    description: "Real Seagull steel-string acoustic, sampled chromatically. Bright and woody for strums, folk picking and pop.",
  },
  {
    id: "clean_guitar",
    name: "Clean Electric Guitar",
    family: "guitars",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "clean guitar", "clean electric guitar", "electric guitar", "electric guitar clean", "clean electric",
      "strat", "stratocaster", "strat guitar", "tele", "telecaster", "tele guitar", "fender guitar", "fender",
      "single coil guitar", "twangy guitar", "twang guitar", "surf guitar", "indie guitar", "chorus guitar",
      "disco guitar", "pop guitar", "rnb guitar", "r&b guitar", "neo soul guitar", "sparkly guitar",
      "gm electric guitar clean",
    ],
    midiRange: [36, 86],
    defaults: {
      gain: 0.7, attack: 0.001, release: 0.25, room: 0.18, roomsize: 2, hpf: 70, clip: 1.1,
      humanizeVelocity: 0.08, humanizeTiming: 0.006,
    },
    articulations: {
      soft: { bankId: "clean_guitar_soft", gain: 0.5 },
      staccato: { clip: 0.35, release: 0.04 },
      muted: { bankId: "muted_guitar", gain: 1.1, clip: 1, release: 0.05 },
      ambient: { clip: 2, release: 0.8, room: 0.55, roomsize: 6 },
    },
    description: "Real Fender electric (bridge pickup) through a clean amp, with a softer-picked layer. Bright single-coil tone for funk, pop and indie.",
  },
  {
    id: "jazz_guitar",
    name: "Hollowbody Jazz Guitar",
    family: "guitars",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "jazz guitar", "jazz electric guitar", "hollowbody guitar", "hollow body guitar", "hollowbody", "hollow body",
      "archtop", "archtop guitar", "jazzy guitar", "mellow guitar", "smooth jazz guitar", "bebop guitar",
      "swing guitar", "jazz box", "jazzbox", "wes montgomery guitar", "lofi guitar", "lo-fi guitar",
      "warm electric guitar", "electric guitar jazz", "gm electric guitar jazz",
    ],
    midiRange: [37, 86],
    defaults: {
      gain: 1.3, attack: 0.001, release: 0.25, room: 0.2, roomsize: 2.5, lpf: 4500, clip: 1.1,
      humanizeVelocity: 0.1, humanizeTiming: 0.01,
    },
    articulations: {
      soft: { bankId: "jazz_guitar_soft", gain: 1 },
      comping: { clip: 0.6, release: 0.1, gain: 1.1 },
      staccato: { clip: 0.35, release: 0.05 },
      bright: { lpf: 9000 },
    },
    description: "Real archtop recorded from its magnetic pickup, with a softer-picked layer. Dark, rounded tone for jazz, soul and lo-fi.",
  },
  {
    id: "crunch_guitar",
    name: "Crunch Rock Guitar",
    family: "guitars",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "crunch guitar", "crunchy guitar", "overdriven guitar", "overdrive guitar", "overdrive", "crunch",
      "rock guitar", "classic rock guitar", "blues guitar", "blues rock guitar", "driven guitar", "dirty guitar",
      "gritty guitar", "garage rock guitar", "punk guitar", "tube amp guitar", "breakup guitar", "hard rock guitar",
      "gm overdriven guitar",
    ],
    midiRange: [36, 86],
    defaults: {
      gain: 0.5, attack: 0.001, release: 0.12, room: 0.14, roomsize: 2, hpf: 80, lpf: 9000, clip: 1,
      humanizeVelocity: 0.06, humanizeTiming: 0.006,
    },
    articulations: {
      soft: { bankId: "crunch_guitar_soft", gain: 0.4 },
      staccato: { clip: 0.35, release: 0.03 },
      sustained: { clip: 1.5, release: 0.3 },
    },
    description: "Real Fender electric through an overdriven amp, with a softer-picked layer. Gritty tone for rock and blues riffs.",
  },
  {
    id: "distorted_guitar",
    name: "Heavy Distorted Guitar",
    family: "guitars",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "distorted guitar", "distortion guitar", "heavy guitar", "heavy metal guitar", "metal guitar", "metal",
      "high gain guitar", "high-gain guitar", "fuzz guitar", "fuzzy guitar", "grunge guitar", "power chord guitar",
      "power chords", "shred guitar", "lead guitar", "rock lead guitar", "guitar solo", "screaming guitar",
      "djent guitar", "thrash guitar", "distorted electric guitar", "gm distortion guitar",
    ],
    midiRange: [36, 86],
    defaults: {
      gain: 0.5, attack: 0.001, release: 0.1, room: 0.12, roomsize: 2, hpf: 80, lpf: 8000, clip: 1,
      humanizeVelocity: 0.04, humanizeTiming: 0.005,
    },
    articulations: {
      chug: { clip: 0.3, release: 0.03, lpf: 4500, room: 0.05 },
      staccato: { clip: 0.35, release: 0.03 },
      lead: { clip: 1.1, release: 0.25, room: 0.3, roomsize: 4 },
    },
    description: "Real Fender electric through a saturated high-gain amp. Thick, sustaining tone for power chords and leads.",
  },
  {
    id: "muted_guitar",
    name: "Muted Funk Guitar",
    family: "guitars",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "muted guitar", "palm muted guitar", "palm-muted guitar", "palm mute", "palm mute guitar", "muted electric guitar",
      "funk guitar", "funky guitar", "chicken scratch guitar", "scratch guitar", "staccato guitar", "plucky guitar",
      "choked guitar", "nile rodgers guitar", "chic guitar", "disco funk guitar", "rhythm guitar", "chop guitar",
      "electric guitar muted", "gm electric guitar muted",
    ],
    midiRange: [40, 86],
    defaults: {
      gain: 1.3, attack: 0.001, release: 0.05, room: 0.08, roomsize: 1.5, hpf: 100, clip: 1,
      humanizeVelocity: 0.14, humanizeTiming: 0.004,
    },
    articulations: {
      tight: { clip: 0.5, release: 0.02 },
      palm: { lpf: 2500, gain: 1.5 },
      open: { bankId: "clean_guitar", gain: 0.7, clip: 1.1, release: 0.25 },
    },
    description: "Real Hofner Club hollowbody played staccato, sampled every semitone. Short, choked notes for funk, disco and palm-mute style parts.",
  },
  {
    id: "twelve_string_guitar",
    name: "12-String Acoustic Guitar",
    family: "guitars",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "twelve string guitar", "twelve-string guitar", "12 string guitar", "12-string guitar", "12 string",
      "12-string", "twelve string", "12 string acoustic", "12-string acoustic guitar", "twelve string acoustic",
      "jangly guitar", "jangle guitar", "shimmering guitar", "shimmery guitar", "bright acoustic guitar",
      "byrds guitar", "octave guitar",
    ],
    midiRange: [40, 79],
    defaults: {
      gain: 0.8, attack: 0.001, release: 0.45, room: 0.24, roomsize: 3, hpf: 80, clip: 1.7,
      humanizeVelocity: 0.08, humanizeTiming: 0.008,
    },
    articulations: {
      strummed: { clip: 2, gain: 0.65, humanizeTiming: 0.012 },
      staccato: { clip: 0.4, release: 0.06 },
    },
    description: "12-string voicing assembled from real steel-string recordings: octave pairs on the low strings, unison pairs on the high ones. Jangly and wide.",
  },
];
