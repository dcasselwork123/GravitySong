import type { InstrumentDefinition } from "./types";

const SAMPLE_MAP_URL = "/samples/lib/brass/strudel.json";

export const BRASS_INSTRUMENTS: InstrumentDefinition[] = [
  {
    id: "brass_section",
    name: "Brass Section",
    family: "brass",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "brass section", "brass", "horns", "horn section", "the horns", "full brass", "brass ensemble section",
      "funk horns", "funk brass", "disco horns", "disco brass", "soul horns", "motown horns", "ska horns",
      "pop brass", "big band brass", "big band", "brass hits", "horn hits", "tutti brass",
    ],
    midiRange: [34, 86],
    defaults: {
      gain: 0.75, attack: 0.005, release: 0.12, room: 0.2, roomsize: 2.5, hpf: 70, lpf: 11000, clip: 1,
      humanizeVelocity: 0.08, humanizeTiming: 0.006,
    },
    articulations: {
      sustain: { clip: 1, release: 0.2 },
      staccato: { bankId: "brass_stabs", clip: 0.5, release: 0.08 },
      stab: { bankId: "brass_stabs", clip: 0.6, release: 0.08 },
      swell: { bankId: "brass_ensemble", attack: 0.6, release: 0.5, room: 0.4 },
    },
    description: "Punchy full horn section for funk, disco and pop lines.",
  },
  {
    id: "brass_ensemble",
    name: "Cinematic Brass Ensemble",
    family: "brass",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "brass ensemble", "cinematic brass", "orchestral brass", "epic brass", "film brass", "movie brass",
      "symphonic brass", "brass choir", "brass swell", "brass swells", "brass pad", "trailer brass",
      "heroic brass", "fanfare", "brass fanfare", "low brass",
    ],
    midiRange: [34, 86],
    defaults: {
      gain: 0.75, attack: 0.02, release: 0.35, room: 0.4, roomsize: 5, hpf: 45, clip: 1,
      humanizeVelocity: 0.06, humanizeTiming: 0.008,
    },
    articulations: {
      swell: { attack: 0.6, release: 0.5 },
      staccato: { bankId: "brass_stabs", clip: 0.5, release: 0.1 },
    },
    description: "Unison mix of solo tuba, trombone, French horn and trumpet recordings, panned across the stage.",
  },
  {
    id: "brass_stabs",
    name: "Brass Stabs",
    family: "brass",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "brass stabs", "brass stab", "horn stabs", "horn stab", "staccato brass", "staccato horns", "short brass",
      "punchy brass", "punchy horns", "brass punches", "horn punches", "funk stabs", "disco stabs",
    ],
    midiRange: [34, 86],
    defaults: {
      gain: 0.8, attack: 0.001, release: 0.1, room: 0.18, roomsize: 2, hpf: 60, clip: 1,
      humanizeVelocity: 0.08, humanizeTiming: 0.004,
    },
    description: "Short, tight unison hits mixed from solo staccato tuba, trombone, horn and trumpet recordings.",
  },
  {
    id: "trumpet",
    name: "Trumpet",
    family: "brass",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "trumpet", "solo trumpet", "bright trumpet", "orchestral trumpet", "classical trumpet", "jazz trumpet",
      "open trumpet", "lead trumpet", "b flat trumpet", "bb trumpet", "mariachi trumpet", "latin trumpet",
      "cornet", "bugle", "trumpets",
    ],
    midiRange: [52, 86],
    defaults: {
      gain: 0.7, attack: 0.005, release: 0.12, room: 0.22, roomsize: 3, hpf: 120, clip: 1,
      humanizeVelocity: 0.08, humanizeTiming: 0.008,
    },
    articulations: {
      sustain: { clip: 1, release: 0.15 },
      vibrato: { bankId: "trumpet_vibrato" },
      staccato: { bankId: "trumpet_staccato", clip: 0.5, release: 0.08 },
      soft: { bankId: "trumpet_soft", gain: 0.6 },
      harmon: { bankId: "muted_trumpet" },
      muted: { bankId: "muted_trumpet" },
      straight_mute: { bankId: "straight_mute_trumpet" },
    },
    description: "Bright, loud solo trumpet sustains.",
  },
  {
    id: "trumpet_vibrato",
    name: "Trumpet (Vibrato)",
    family: "brass",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "trumpet vibrato", "vibrato trumpet", "expressive trumpet", "lyrical trumpet", "singing trumpet",
      "romantic trumpet", "trumpet solo",
    ],
    midiRange: [52, 86],
    defaults: {
      gain: 0.7, attack: 0.008, release: 0.18, room: 0.28, roomsize: 3, hpf: 120, clip: 1,
      humanizeVelocity: 0.08, humanizeTiming: 0.01,
    },
    description: "Solo trumpet sustains played with natural vibrato, for ballads and melodies.",
  },
  {
    id: "trumpet_staccato",
    name: "Trumpet (Staccato)",
    family: "brass",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "trumpet staccato", "staccato trumpet", "short trumpet", "trumpet stab", "trumpet stabs", "trumpet hits",
      "tongued trumpet",
    ],
    midiRange: [52, 86],
    defaults: {
      gain: 0.75, attack: 0.001, release: 0.08, room: 0.18, roomsize: 2, hpf: 120, clip: 1,
      humanizeVelocity: 0.1, humanizeTiming: 0.005,
    },
    description: "Short tongued trumpet notes for fast lines and hits.",
  },
  {
    id: "trumpet_soft",
    name: "Soft Mellow Trumpet",
    family: "brass",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "soft trumpet", "mellow trumpet", "quiet trumpet", "warm trumpet", "dark trumpet", "gentle trumpet",
      "flugelhorn", "flugel horn", "flugel", "fluegelhorn", "flügelhorn", "chet baker",
    ],
    midiRange: [52, 84],
    defaults: {
      gain: 0.65, attack: 0.015, release: 0.2, room: 0.3, roomsize: 3, hpf: 100, lpf: 3500, clip: 1,
      humanizeVelocity: 0.07, humanizeTiming: 0.012,
    },
    description: "Quietly played trumpet, low-passed for warmth. Stands in for flugelhorn; it is not a flugelhorn recording.",
  },
  {
    id: "muted_trumpet",
    name: "Muted Trumpet (Harmon)",
    family: "brass",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "muted trumpet", "trumpet muted", "harmon mute", "harmon trumpet", "harmon muted trumpet", "miles davis",
      "miles davis trumpet", "miles trumpet", "cool jazz trumpet", "smoky trumpet", "noir trumpet",
      "wah mute trumpet", "jazz muted trumpet", "mute trumpet",
    ],
    midiRange: [54, 84],
    defaults: {
      gain: 0.65, attack: 0.005, release: 0.15, room: 0.3, roomsize: 3, hpf: 180, clip: 1,
      humanizeVelocity: 0.08, humanizeTiming: 0.012,
    },
    articulations: {
      harmon: {},
      straight: { bankId: "straight_mute_trumpet" },
    },
    description: "Trumpet with a Harmon mute: thin, buzzy and intimate.",
  },
  {
    id: "straight_mute_trumpet",
    name: "Muted Trumpet (Straight Mute)",
    family: "brass",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "straight mute trumpet", "straight mute", "straight muted trumpet", "orchestral muted trumpet",
      "big band muted trumpet", "nasal trumpet", "con sordino trumpet", "trumpet con sordino",
    ],
    midiRange: [54, 84],
    defaults: {
      gain: 0.65, attack: 0.005, release: 0.12, room: 0.25, roomsize: 3, hpf: 150, clip: 1,
      humanizeVelocity: 0.08, humanizeTiming: 0.008,
    },
    description: "Trumpet with a straight mute: pinched, metallic and penetrating.",
  },
  {
    id: "trombone",
    name: "Trombone",
    family: "brass",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "trombone", "tenor trombone", "solo trombone", "jazz trombone", "orchestral trombone", "slide trombone",
      "bone", "bones", "trombones", "bass trombone", "trom",
    ],
    midiRange: [32, 70],
    defaults: {
      gain: 0.75, attack: 0.005, release: 0.15, room: 0.22, roomsize: 3, hpf: 45, clip: 1,
      humanizeVelocity: 0.08, humanizeTiming: 0.01,
    },
    articulations: {
      sustain: { clip: 1, release: 0.18 },
      vibrato: { bankId: "trombone_vibrato", release: 0.25 },
      staccato: { bankId: "trombone_staccato", clip: 0.5, release: 0.08 },
    },
    description: "Warm, bold tenor trombone sustains.",
  },
  {
    id: "trombone_vibrato",
    name: "Trombone (Vibrato)",
    family: "brass",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "trombone vibrato", "vibrato trombone", "expressive trombone", "lyrical trombone", "ballad trombone",
      "smooth trombone", "trombone swell",
    ],
    midiRange: [38, 68],
    defaults: {
      gain: 0.75, attack: 0.005, release: 0.25, room: 0.3, roomsize: 3, hpf: 60, clip: 1,
      humanizeVelocity: 0.06, humanizeTiming: 0.01,
    },
    description: "Trombone notes that swell in over roughly half a second with vibrato. Best for long notes.",
  },
  {
    id: "trombone_staccato",
    name: "Trombone (Staccato)",
    family: "brass",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "trombone staccato", "staccato trombone", "short trombone", "trombone stab", "trombone stabs",
      "trombone hits",
    ],
    midiRange: [32, 70],
    defaults: {
      gain: 0.75, attack: 0.001, release: 0.1, room: 0.18, roomsize: 2, hpf: 45, clip: 1,
      humanizeVelocity: 0.1, humanizeTiming: 0.006,
    },
    description: "Short, hard-tongued trombone notes.",
  },
  {
    id: "french_horn",
    name: "French Horn",
    family: "brass",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "french horn", "french horns", "horn in f", "f horn", "orchestral horn", "solo horn", "heroic horn",
      "cinematic horn", "epic horn", "hunting horn", "horn", "waldhorn",
    ],
    midiRange: [31, 79],
    defaults: {
      gain: 0.75, attack: 0.008, release: 0.25, room: 0.38, roomsize: 5, hpf: 45, clip: 1,
      humanizeVelocity: 0.07, humanizeTiming: 0.01,
    },
    articulations: {
      sustain: { clip: 1, release: 0.3 },
      staccato: { bankId: "french_horn_staccato", clip: 0.5, release: 0.12 },
      muted: { bankId: "french_horn_muted" },
      swell: { attack: 0.5, release: 0.5 },
    },
    description: "Heroic, rounded French horn sustains for cinematic themes.",
  },
  {
    id: "french_horn_muted",
    name: "French Horn (Muted)",
    family: "brass",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "muted french horn", "french horn muted", "muted horn", "stopped horn", "distant horn",
      "horn con sordino",
    ],
    midiRange: [43, 79],
    defaults: {
      gain: 0.7, attack: 0.005, release: 0.2, room: 0.35, roomsize: 4, hpf: 80, clip: 1,
      humanizeVelocity: 0.07, humanizeTiming: 0.01,
    },
    description: "French horn with a mute: veiled, slightly buzzy and distant.",
  },
  {
    id: "french_horn_staccato",
    name: "French Horn (Staccato)",
    family: "brass",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "french horn staccato", "staccato french horn", "staccato horn", "short french horn", "french horn stab",
      "french horn stabs",
    ],
    midiRange: [31, 79],
    defaults: {
      gain: 0.75, attack: 0.001, release: 0.12, room: 0.3, roomsize: 4, hpf: 45, clip: 1,
      humanizeVelocity: 0.1, humanizeTiming: 0.006,
    },
    description: "Short French horn notes for rhythmic orchestral figures.",
  },
  {
    id: "tuba",
    name: "Tuba",
    family: "brass",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "tuba", "bass tuba", "solo tuba", "orchestral tuba", "deep brass", "brass bass", "sousaphone",
      "new orleans tuba", "oompah", "oom pah", "polka bass", "euphonium", "baritone horn",
    ],
    midiRange: [26, 65],
    defaults: {
      gain: 0.9, attack: 0.005, release: 0.15, room: 0.18, roomsize: 3, hpf: 28, clip: 1,
      humanizeVelocity: 0.07, humanizeTiming: 0.008,
    },
    articulations: {
      sustain: { clip: 1, release: 0.18 },
      staccato: { bankId: "tuba_staccato", clip: 0.6, release: 0.1 },
    },
    description: "Deep, round tuba sustains for bass foundations.",
  },
  {
    id: "tuba_staccato",
    name: "Tuba (Staccato)",
    family: "brass",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "tuba staccato", "staccato tuba", "short tuba", "tuba stab", "tuba stabs", "tuba bassline",
      "marching tuba", "second line tuba",
    ],
    midiRange: [30, 65],
    defaults: {
      gain: 0.85, attack: 0.001, release: 0.1, room: 0.15, roomsize: 2, hpf: 30, clip: 1,
      humanizeVelocity: 0.1, humanizeTiming: 0.005,
    },
    description: "Short tuba notes for oom-pah and brass-band bass lines.",
  },
  {
    id: "synth_brass",
    name: "Synth Brass",
    family: "brass",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "synth brass", "synthetic brass", "analog brass", "warm analog brass", "80s brass", "eighties brass",
      "retro brass", "synth horns", "electronic brass", "synthwave brass",
    ],
    midiRange: [27, 92],
    defaults: {
      gain: 0.6, attack: 0.01, release: 0.25, room: 0.25, roomsize: 3, lpf: 7000, hpf: 40, clip: 1,
      humanizeVelocity: 0.04, humanizeTiming: 0.003,
    },
    description: "Software-synth brass patch for 80s and synthwave parts; not an acoustic recording.",
  },
];
