import type { InstrumentDefinition } from "./types";

const SAMPLE_MAP_URL = "/samples/lib/mallets-world/strudel.json";

export const MALLETS_WORLD_INSTRUMENTS: InstrumentDefinition[] = [
  {
    id: "marimba",
    name: "Concert Marimba",
    family: "mallets-world",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "marimba", "marimbas", "concert marimba", "rosewood marimba", "wooden marimba", "marimba pluck",
      "wood mallets", "wooden mallets", "warm mallets", "mallets", "mallet", "tropical mallets", "wooden bars",
    ],
    midiRange: [36, 96],
    defaults: {
      gain: 0.75, attack: 0.001, release: 0.6, room: 0.25, roomsize: 3, lpf: 9000,
      clip: 4, humanizeVelocity: 0.1, humanizeTiming: 0.006,
    },
    articulations: {
      soft: { bankId: "marimba_soft", gain: 0.65, lpf: 6000 },
      hard: { bankId: "marimba", gain: 0.85, lpf: 14000 },
      muted: { clip: 0.5, release: 0.08, room: 0.1 },
    },
    description: "Five-octave concert marimba with warm, round rosewood bars.",
  },
  {
    id: "vibraphone",
    name: "Jazz Vibraphone",
    family: "mallets-world",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "vibraphone", "vibraphones", "vibes", "jazz vibes", "vibraharp", "jazz vibraphone", "metallic shimmer",
      "metal mallets", "milt jackson vibes", "lounge vibes", "dreamy vibraphone", "soft vibes",
    ],
    midiRange: [53, 89],
    defaults: {
      gain: 0.5, attack: 0.001, release: 1.2, room: 0.35, roomsize: 4, lpf: 12000,
      clip: 4, humanizeVelocity: 0.1, humanizeTiming: 0.008,
    },
    articulations: {
      soft: { bankId: "vibraphone", gain: 0.42, lpf: 7000 },
      hard: { bankId: "vibraphone_hard", gain: 0.6, lpf: 15000 },
      bowed: { bankId: "vibraphone_bowed", gain: 0.55, attack: 0.02, release: 2, room: 0.5, clip: 1 },
      muted: { clip: 0.6, release: 0.1, room: 0.15 },
    },
    description: "Three-octave vibraphone with soft mallets; hard-mallet and bowed articulations included.",
  },
  {
    id: "xylophone",
    name: "Xylophone",
    family: "mallets-world",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "xylophone", "xylophones", "xylo", "bright xylophone", "orchestral xylophone", "concert xylophone",
      "skeleton bones", "cartoon xylophone", "bony mallets", "bright mallets", "woody xylophone",
    ],
    midiRange: [65, 108],
    defaults: {
      gain: 0.7, attack: 0.001, release: 0.3, room: 0.2, roomsize: 2.5, lpf: 16000,
      clip: 4, humanizeVelocity: 0.1, humanizeTiming: 0.005,
    },
    articulations: {
      soft: { bankId: "xylophone_soft", gain: 0.6, lpf: 9000 },
      hard: { bankId: "xylophone", gain: 0.8 },
    },
    description: "Bright, dry orchestral xylophone struck with hard mallets.",
  },
  {
    id: "glockenspiel",
    name: "Glockenspiel",
    family: "mallets-world",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "glockenspiel", "glock", "glocken", "bells", "orchestra bells", "orchestral bells", "concert bells",
      "twinkle bells", "twinkly bells", "sparkle bells", "sparkly bells", "music box bells", "lullaby bells",
      "little bells", "tiny bells", "christmas bells",
    ],
    midiRange: [77, 108],
    defaults: {
      gain: 0.45, attack: 0.001, release: 1.5, room: 0.35, roomsize: 4, hpf: 300,
      clip: 6, humanizeVelocity: 0.08, humanizeTiming: 0.005,
    },
    articulations: {
      soft: { gain: 0.32, lpf: 9000 },
      muted: { clip: 0.5, release: 0.1 },
    },
    description: "Sparkling steel-bar glockenspiel, notated here at sounding pitch (F5 to C8).",
  },
  {
    id: "tubular_bells",
    name: "Tubular Bells",
    family: "mallets-world",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "tubular bells", "tubular bell", "tubular_bells", "chimes", "orchestral chimes", "concert chimes",
      "church bells", "church bell", "cathedral bells", "wedding bells", "tower bells", "clock tower",
      "big bells", "exorcist bells",
    ],
    midiRange: [60, 79],
    defaults: {
      gain: 0.5, attack: 0.001, release: 3, room: 0.5, roomsize: 6,
      clip: 8, humanizeVelocity: 0.06, humanizeTiming: 0.008,
    },
    articulations: {
      soft: { gain: 0.35, lpf: 5000 },
      damped: { clip: 1, release: 0.25 },
    },
    description: "Orchestral chimes with a long, church-like ring, sampled from C4 to F5.",
  },
  {
    id: "hand_chimes",
    name: "Hand Chimes",
    family: "mallets-world",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "hand chimes", "hand chime", "hand_chimes", "handchimes", "choir chimes", "handbells", "hand bells",
      "soft bells", "pure bells", "mellow bells", "gentle chimes", "warm bells",
    ],
    midiRange: [58, 98],
    defaults: {
      gain: 0.45, attack: 0.002, release: 1.5, room: 0.4, roomsize: 5,
      clip: 4, humanizeVelocity: 0.08, humanizeTiming: 0.01,
    },
    description: "Mellow aluminium hand chimes with a pure, almost sine-like sustain.",
  },
  {
    id: "timpani",
    name: "Orchestral Timpani",
    family: "mallets-world",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "timpani", "timpanis", "tympani", "timps", "kettledrum", "kettledrums", "kettle drum", "kettle drums",
      "orchestral drums", "cinematic timpani", "epic drums", "orchestral boom", "thunder drums",
    ],
    midiRange: [38, 60],
    defaults: {
      gain: 0.85, attack: 0.001, release: 1.2, room: 0.4, roomsize: 5, lpf: 9000,
      clip: 4, humanizeVelocity: 0.08, humanizeTiming: 0.008,
    },
    articulations: {
      soft: { bankId: "timpani_soft", gain: 0.7, lpf: 4000 },
      hard: { bankId: "timpani", gain: 0.95 },
      roll: { bankId: "timpani_roll", gain: 0.75, attack: 0.03, release: 0.8, clip: 1 },
      damped: { clip: 0.6, release: 0.12 },
    },
    description: "Concert kettledrums tuned across two octaves, with soft hits and sustained rolls.",
  },
  {
    id: "kalimba",
    name: "Kalimba",
    family: "mallets-world",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "kalimba", "kalimbas", "thumb piano", "thumb pianos", "african kalimba", "african thumb piano",
      "kenyan kalimba", "sansula", "finger piano", "plucky kalimba", "lofi kalimba", "lo-fi kalimba",
    ],
    midiRange: [55, 86],
    defaults: {
      gain: 0.7, attack: 0.001, release: 0.8, room: 0.3, roomsize: 3, lpf: 11000,
      clip: 4, humanizeVelocity: 0.12, humanizeTiming: 0.01,
    },
    articulations: {
      soft: { gain: 0.55, lpf: 4500 },
      muted: { clip: 0.5, release: 0.08 },
    },
    description: "Kenyan kalimba with plucked metal tines, retuned to equal temperament.",
  },
  {
    id: "mbira",
    name: "Mbira dzaVadzimu",
    family: "mallets-world",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "mbira", "mbiras", "mbira dzavadzimu", "zimbabwean mbira", "zimbabwe mbira", "shona mbira", "nyamaropa",
      "likembe", "buzzy kalimba", "deep kalimba", "bass kalimba", "low thumb piano",
    ],
    midiRange: [49, 88],
    defaults: {
      gain: 0.7, attack: 0.001, release: 0.8, room: 0.25, roomsize: 3, lpf: 11000,
      clip: 4, humanizeVelocity: 0.12, humanizeTiming: 0.01,
    },
    description: "Zimbabwean mbira with a deep, earthy low register, retuned to equal temperament.",
  },
  {
    id: "balafon",
    name: "Balafon",
    family: "mallets-world",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "balafon", "balafons", "balaphone", "bala", "african xylophone", "west african xylophone", "gourd xylophone",
      "ethnic xylophone", "african marimba", "african mallets", "tribal mallets",
    ],
    midiRange: [56, 94],
    defaults: {
      gain: 0.75, attack: 0.001, release: 0.3, room: 0.2, roomsize: 2.5, lpf: 12000,
      clip: 4, humanizeVelocity: 0.14, humanizeTiming: 0.01,
    },
    articulations: {
      hard: { bankId: "balafon_hard", gain: 0.8, lpf: 16000 },
      soft: { gain: 0.6, lpf: 5000 },
    },
    description: "West African balafon played with traditional mallets; short, woody and percussive.",
  },
  {
    id: "steel_drums",
    name: "Steel Drums",
    family: "mallets-world",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "steel drums", "steel drum", "steel_drums", "steeldrum", "steeldrums", "steelpan", "steel pan", "steelpans",
      "steel pans", "pan drum", "tenor pan", "caribbean drums", "caribbean steel drums", "trinidad steel drum",
      "calypso drums", "soca pans", "island drums", "tropical drums", "beach drums",
    ],
    midiRange: [57, 86],
    defaults: {
      gain: 0.6, attack: 0.001, release: 0.6, room: 0.3, roomsize: 3, lpf: 13000,
      clip: 3, humanizeVelocity: 0.12, humanizeTiming: 0.008,
    },
    articulations: {
      soft: { bankId: "steel_drums_soft", gain: 0.5, lpf: 8000 },
      hard: { bankId: "steel_drums", gain: 0.7, lpf: 16000 },
    },
    description: "Handmade Trinidadian C tenor pan, sampled on every semitone from C4 to B5.",
  },
  {
    id: "sitar",
    name: "Indian Sitar",
    family: "mallets-world",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "sitar", "sitars", "indian sitar", "hindustani sitar", "raga sitar", "ravi shankar sitar", "bollywood sitar",
      "psychedelic sitar", "indian strings", "indian lute", "twangy sitar", "raga",
    ],
    midiRange: [48, 91],
    defaults: {
      gain: 0.6, attack: 0.002, release: 0.8, room: 0.3, roomsize: 3.5, lpf: 9000,
      clip: 2, humanizeVelocity: 0.12, humanizeTiming: 0.012,
    },
    articulations: {
      muted: { clip: 0.5, release: 0.08, lpf: 5000 },
    },
    description: "Plucked Indian sitar with its characteristic buzzing bridge.",
  },
  {
    id: "koto",
    name: "Japanese Koto",
    family: "mallets-world",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "koto", "kotos", "japanese koto", "japanese zither", "japanese harp", "japanese strings", "zither",
      "samurai strings", "zen koto", "sakura koto", "asian harp", "plucked zither",
    ],
    midiRange: [36, 88],
    defaults: {
      gain: 0.6, attack: 0.001, release: 0.8, room: 0.35, roomsize: 4, lpf: 11000,
      clip: 3, humanizeVelocity: 0.12, humanizeTiming: 0.012,
    },
    articulations: {
      soft: { gain: 0.48, lpf: 4500 },
      muted: { clip: 0.5, release: 0.08 },
    },
    description: "Plucked Japanese koto with a clear attack and quick, delicate decay.",
  },
  {
    id: "dan_tranh",
    name: "Dan Tranh",
    family: "mallets-world",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "dan tranh", "dan_tranh", "đàn tranh", "vietnamese zither", "vietnamese harp", "vietnamese koto", "guzheng",
      "gu zheng", "chinese zither", "chinese harp", "gayageum",
    ],
    midiRange: [45, 86],
    defaults: {
      gain: 0.65, attack: 0.001, release: 1, room: 0.35, roomsize: 4, lpf: 13000,
      clip: 4, humanizeVelocity: 0.12, humanizeTiming: 0.012,
    },
    description: "Steel-strung Vietnamese zither, a close relative of the guzheng and koto.",
  },
  {
    id: "banjo",
    name: "Acoustic Banjo",
    family: "mallets-world",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "banjo", "banjos", "acoustic banjo", "bluegrass banjo", "five string banjo", "5 string banjo",
      "5-string banjo", "country banjo", "folk banjo", "hillbilly banjo", "clawhammer banjo", "twangy banjo",
    ],
    midiRange: [48, 86],
    defaults: {
      gain: 0.65, attack: 0.001, release: 0.3, room: 0.15, roomsize: 2, lpf: 11000, hpf: 100,
      clip: 2, humanizeVelocity: 0.14, humanizeTiming: 0.01,
    },
    articulations: {
      muted: { clip: 0.4, release: 0.05, lpf: 5000 },
    },
    description: "Plucked bluegrass banjo with a snappy, twangy attack.",
  },
  {
    id: "accordion",
    name: "Button Accordion",
    family: "mallets-world",
    sampleMapUrl: SAMPLE_MAP_URL,
    synonyms: [
      "accordion", "accordions", "accordian", "button accordion", "squeezebox", "squeeze box", "french accordion",
      "parisian accordion", "musette", "musette accordion", "polka accordion", "tejano accordion",
      "norteno accordion", "cumbia accordion", "zydeco accordion", "vallenato accordion", "hohner accordion",
    ],
    midiRange: [45, 84],
    defaults: {
      gain: 0.45, attack: 0.02, release: 0.12, room: 0.25, roomsize: 3, lpf: 10000,
      clip: 1, humanizeVelocity: 0.08, humanizeTiming: 0.01,
    },
    articulations: {
      staccato: { attack: 0.005, release: 0.05, clip: 0.5 },
      soft: { gain: 0.32, attack: 0.06, release: 0.25, lpf: 5000 },
    },
    description: "Hohner button accordion with natural musette detuning between its reeds.",
  },
];
