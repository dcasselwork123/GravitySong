// Music theory utilities: note names, MIDI math, chord parsing, voicings, scales

export const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

const NOTE_TO_SEMITONE = {
  C: 0, "C#": 1, Db: 1, DB: 1,
  D: 2, "D#": 3, Eb: 3, EB: 3,
  E: 4, Fb: 4, "E#": 5,
  F: 5, "F#": 6, Gb: 6, GB: 6,
  G: 7, "G#": 8, Ab: 8, AB: 8,
  A: 9, "A#": 10, Bb: 10, BB: 10,
  B: 11, Cb: 11, "B#": 0
};

export const CHORD_INTERVALS = {
  "": [0, 4, 7],
  maj: [0, 4, 7],
  m: [0, 3, 7],
  min: [0, 3, 7],
  maj7: [0, 4, 7, 11],
  m7: [0, 3, 7, 10],
  min7: [0, 3, 7, 10],
  "7": [0, 4, 7, 10],
  dom7: [0, 4, 7, 10],
  m9: [0, 3, 7, 10, 14],
  maj9: [0, 4, 7, 11, 14],
  "9": [0, 4, 7, 10, 14],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  dim: [0, 3, 6],
  dim7: [0, 3, 6, 9],
  m7b5: [0, 3, 6, 10],
  aug: [0, 4, 8],
  "6": [0, 4, 7, 9],
  m6: [0, 3, 7, 9],
  add9: [0, 4, 7, 14]
};

export const SCALES = {
  minor: [0, 2, 3, 5, 7, 8, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  pentatonic_minor: [0, 3, 5, 7, 10]
};

export const STYLE_PRESETS = {
  disco: {
    bpm: 122,
    swing: 0.08,
    palette: { primary: "#ff4fd8", secondary: "#2cf2ff", accent: "#ffbe4f", bg: "#1c0418" },
    defaultProgression: [
      { symbol: "Dm7", bars: 2 },
      { symbol: "Fmaj7", bars: 1 },
      { symbol: "G", bars: 1 }
    ],
    key: "D minor",
    drums: {
      kick:      [1,0,0,0, 1,0,0,0, 1,0,0,0, 1,0,0,0],
      snare:     [0,0,0,0, 1,0,0,0, 0,0,0,0, 1,0,0,0],
      openHat:   [0,0,1,0, 0,0,1,0, 0,0,1,0, 0,0,1,0],
      closedHat: [1,1,0,1, 1,1,0,1, 1,1,0,1, 1,1,1,1]
    },
    chordPattern: [1,0,0,1, 0,0,1,0, 0,0,1,0, 0,1,0,0],
    bassPattern: [
      { off: 0, vel: 0.9 }, null, { off: 12, vel: 0.72 }, null,
      { off: 0, vel: 0.8 }, null, { off: 12, vel: 0.68 }, null,
      { off: 0, vel: 0.9 }, null, { off: 7, vel: 0.75 }, { off: 10, vel: 0.55 },
      { off: 12, vel: 0.78 }, null, { off: 7, vel: 0.6 }, null
    ]
  },
  funk: {
    bpm: 112,
    swing: 0.16,
    palette: { primary: "#ff8c2e", secondary: "#24f0c8", accent: "#ffe04a", bg: "#1a0b05" },
    defaultProgression: [
      { symbol: "Em7", bars: 2 },
      { symbol: "A7", bars: 1 },
      { symbol: "Dmaj7", bars: 1 }
    ],
    key: "E minor",
    drums: {
      kick:      [1,0,0,0, 0,0,1,0, 1,0,0,1, 0,0,0,0],
      snare:     [0,0,0,0, 1,0,0,0, 0,0,0,0, 1,0,0,1],
      openHat:   [0,0,0,1, 0,0,1,0, 0,0,0,1, 0,0,1,0],
      closedHat: [1,1,1,0, 1,1,0,1, 1,1,1,0, 1,1,0,1]
    },
    chordPattern: [1,0,0,0, 0,1,0,1, 0,0,1,0, 0,1,0,0],
    bassPattern: [
      { off: 0, vel: 0.95 }, null, null, { off: 12, vel: 0.7 },
      null, { off: 7, vel: 0.6 }, { off: 10, vel: 0.72 }, null,
      { off: 0, vel: 0.85 }, null, { off: 12, vel: 0.7 }, null,
      { off: 7, vel: 0.65 }, { off: 5, vel: 0.55 }, null, { off: 3, vel: 0.6 }
    ]
  },
  synthwave: {
    bpm: 108,
    swing: 0.0,
    palette: { primary: "#b55cff", secondary: "#29e8ff", accent: "#ff3b9a", bg: "#0d0420" },
    defaultProgression: [
      { symbol: "Am7", bars: 1 },
      { symbol: "Fmaj7", bars: 1 },
      { symbol: "C", bars: 1 },
      { symbol: "G", bars: 1 }
    ],
    key: "A minor",
    drums: {
      kick:      [1,0,0,0, 0,0,0,0, 1,0,1,0, 0,0,0,0],
      snare:     [0,0,0,0, 1,0,0,0, 0,0,0,0, 1,0,0,0],
      openHat:   [0,0,0,0, 0,0,1,0, 0,0,0,0, 0,0,1,0],
      closedHat: [1,0,1,0, 1,0,1,0, 1,0,1,0, 1,0,1,0]
    },
    chordPattern: [1,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0,0],
    bassPattern: [
      { off: 0, vel: 0.85 }, null, { off: 0, vel: 0.65 }, null,
      { off: 0, vel: 0.75 }, null, { off: 0, vel: 0.6 }, null,
      { off: 0, vel: 0.85 }, null, { off: 7, vel: 0.68 }, null,
      { off: 0, vel: 0.72 }, null, { off: 12, vel: 0.6 }, null
    ]
  },
  house: {
    bpm: 126,
    swing: 0.05,
    palette: { primary: "#29f5a8", secondary: "#ff4fd8", accent: "#50c4ff", bg: "#041614" },
    defaultProgression: [
      { symbol: "Cm7", bars: 2 },
      { symbol: "Abmaj7", bars: 1 },
      { symbol: "Bb", bars: 1 }
    ],
    key: "C minor",
    drums: {
      kick:      [1,0,0,0, 1,0,0,0, 1,0,0,0, 1,0,0,0],
      snare:     [0,0,0,0, 1,0,0,0, 0,0,0,0, 1,0,0,0],
      openHat:   [0,0,1,0, 0,0,1,0, 0,0,1,0, 0,0,1,0],
      closedHat: [1,0,1,0, 1,0,1,0, 1,0,1,0, 1,0,1,0]
    },
    chordPattern: [1,0,0,1, 0,0,1,0, 0,0,0,1, 0,0,1,0],
    bassPattern: [
      null, null, { off: 0, vel: 0.85 }, null,
      null, null, { off: 12, vel: 0.7 }, null,
      null, null, { off: 0, vel: 0.85 }, null,
      null, { off: 7, vel: 0.65 }, { off: 0, vel: 0.6 }, null
    ]
  },
  chill: {
    bpm: 92,
    swing: 0.12,
    palette: { primary: "#7ab8ff", secondary: "#f09eff", accent: "#ffe1a6", bg: "#081020" },
    defaultProgression: [
      { symbol: "Fmaj7", bars: 2 },
      { symbol: "Em7", bars: 1 },
      { symbol: "Dm7", bars: 1 }
    ],
    key: "F major",
    drums: {
      kick:      [1,0,0,0, 0,0,0,0, 1,0,0,0, 0,0,1,0],
      snare:     [0,0,0,0, 0,0,0,0, 0,0,0,0, 1,0,0,0],
      openHat:   [0,0,0,0, 0,0,1,0, 0,0,0,0, 0,0,0,0],
      closedHat: [1,0,1,0, 1,0,1,0, 1,0,1,0, 1,0,1,0]
    },
    chordPattern: [1,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0,0],
    bassPattern: [
      { off: 0, vel: 0.72 }, null, null, null,
      null, null, { off: 7, vel: 0.5 }, null,
      { off: 0, vel: 0.68 }, null, null, null,
      null, null, { off: 12, vel: 0.48 }, null
    ]
  },
  trap: {
    bpm: 138,
    swing: 0.04,
    palette: { primary: "#ff3b6b", secondary: "#a855ff", accent: "#ffc43b", bg: "#14040c" },
    defaultProgression: [
      { symbol: "Cm7", bars: 2 },
      { symbol: "Abmaj7", bars: 1 },
      { symbol: "G7", bars: 1 }
    ],
    key: "C minor",
    drums: {
      kick:      [1,0,0,0, 0,0,0,1, 0,0,1,0, 0,0,0,0],
      snare:     [0,0,0,0, 0,0,0,0, 1,0,0,0, 0,0,0,0],
      openHat:   [0,0,0,0, 0,0,1,0, 0,0,0,0, 0,0,0,0],
      closedHat: [1,1,1,1, 1,1,1,1, 1,1,1,1, 1,1,1,1]
    },
    chordPattern: [1,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0,0],
    bassPattern: [
      { off: 0, vel: 0.95 }, null, null, null,
      null, null, null, { off: 0, vel: 0.8 },
      null, null, { off: 12, vel: 0.85 }, null,
      null, null, { off: -2, vel: 0.65 }, null
    ]
  }
};

export const MOOD_PROGRESSIONS = {
  happy: [
    { key: "C major", chords: [{ symbol: "C", bars: 1 }, { symbol: "G", bars: 1 }, { symbol: "Am7", bars: 1 }, { symbol: "Fmaj7", bars: 1 }] },
    { key: "G major", chords: [{ symbol: "Gmaj7", bars: 1 }, { symbol: "Em7", bars: 1 }, { symbol: "Cmaj7", bars: 1 }, { symbol: "D", bars: 1 }] }
  ],
  sad: [
    { key: "A minor", chords: [{ symbol: "Am7", bars: 1 }, { symbol: "Fmaj7", bars: 1 }, { symbol: "Dm7", bars: 1 }, { symbol: "Em7", bars: 1 }] },
    { key: "D minor", chords: [{ symbol: "Dm7", bars: 2 }, { symbol: "Bbmaj7", bars: 1 }, { symbol: "Gm7", bars: 1 }] }
  ],
  dark: [
    { key: "C minor", chords: [{ symbol: "Cm7", bars: 2 }, { symbol: "Abmaj7", bars: 1 }, { symbol: "G7", bars: 1 }] },
    { key: "E minor", chords: [{ symbol: "Em", bars: 2 }, { symbol: "C", bars: 1 }, { symbol: "B7", bars: 1 }] }
  ],
  jazzy: [
    { key: "F major", chords: [{ symbol: "Gm9", bars: 1 }, { symbol: "C9", bars: 1 }, { symbol: "Fmaj9", bars: 2 }] },
    { key: "D minor", chords: [{ symbol: "Em7b5", bars: 1 }, { symbol: "A7", bars: 1 }, { symbol: "Dm9", bars: 2 }] }
  ],
  epic: [
    { key: "D minor", chords: [{ symbol: "Dm", bars: 1 }, { symbol: "Bbmaj7", bars: 1 }, { symbol: "F", bars: 1 }, { symbol: "C", bars: 1 }] },
    { key: "A minor", chords: [{ symbol: "Am", bars: 1 }, { symbol: "F", bars: 1 }, { symbol: "C", bars: 1 }, { symbol: "G", bars: 1 }] }
  ],
  disco: [
    { key: "D minor", chords: [{ symbol: "Dm7", bars: 2 }, { symbol: "Fmaj7", bars: 1 }, { symbol: "G", bars: 1 }] },
    { key: "G minor", chords: [{ symbol: "Gm7", bars: 1 }, { symbol: "C7", bars: 1 }, { symbol: "Fmaj7", bars: 1 }, { symbol: "D7", bars: 1 }] }
  ],
  weird: [
    { key: "C# minor", chords: [{ symbol: "C#m7", bars: 1 }, { symbol: "Gdim", bars: 1 }, { symbol: "Fmaj7", bars: 1 }, { symbol: "Baug", bars: 1 }] },
    { key: "F# minor", chords: [{ symbol: "F#m7b5", bars: 1 }, { symbol: "C7", bars: 1 }, { symbol: "Bmaj7", bars: 1 }, { symbol: "Ddim7", bars: 1 }] }
  ]
};

export function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function freqToMidi(freq) {
  return 69 + 12 * Math.log2(freq / 440);
}

export function midiToName(midi) {
  const rounded = Math.round(midi);
  const name = NOTE_NAMES[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  return `${name}${octave}`;
}

export function parseKeyString(keyStr = "D minor") {
  const m = String(keyStr).trim().match(/^([A-Ga-g][#b]?)\s*(minor|major|dorian|min|maj|m)?/i);
  if (!m) return { root: 2, mode: "minor", label: "D minor" };
  const rawRoot = m[1][0].toUpperCase() + (m[1][1] || "");
  const root = NOTE_TO_SEMITONE[rawRoot] ?? 2;
  const rawMode = (m[2] || "minor").toLowerCase();
  const mode = rawMode.startsWith("maj") ? "major" : rawMode === "dorian" ? "dorian" : "minor";
  return { root, mode, label: `${NOTE_NAMES[root]} ${mode}` };
}

export function getScaleMidiNotes(keyStr, minMidi = 48, maxMidi = 84) {
  const { root, mode } = parseKeyString(keyStr);
  const intervals = SCALES[mode] || SCALES.minor;
  const out = [];
  for (let m = minMidi; m <= maxMidi; m++) {
    const pc = ((m - root) % 12 + 12) % 12;
    if (intervals.includes(pc)) out.push(m);
  }
  return out;
}

export function quantizeMidiToKey(midi, keyStr = "D minor") {
  const { root, mode } = parseKeyString(keyStr);
  const intervals = SCALES[mode] || SCALES.minor;
  const rounded = Math.round(midi);
  let best = rounded;
  let bestDist = 999;
  for (let offset = -2; offset <= 2; offset++) {
    const candidate = rounded + offset;
    const pc = ((candidate - root) % 12 + 12) % 12;
    if (intervals.includes(pc) && Math.abs(offset) < bestDist) {
      best = candidate;
      bestDist = Math.abs(offset);
    }
  }
  return best;
}

export function parseChordSymbol(symbol) {
  const s = String(symbol || "Dm7").trim();
  const m = s.match(/^([A-Ga-g][#b]?)(maj9|maj7|maj|min7|min|m7b5|m9|m7|m6|m|dim7|dim|aug|sus4|sus2|add9|dom7|9|7|6)?$/i);
  if (!m) {
    return { symbol: "Dm7", root: 2, quality: "m7", intervals: CHORD_INTERVALS.m7 };
  }
  const rawRoot = m[1][0].toUpperCase() + (m[1][1] || "");
  const root = NOTE_TO_SEMITONE[rawRoot] ?? 2;
  const rawQ = (m[2] || "").toLowerCase();
  const normalizedQ =
    rawQ === "min7" ? "m7" :
    rawQ === "min" ? "m" :
    rawQ === "dom7" ? "7" :
    rawQ === "maj" ? "" : rawQ;
  const intervals = CHORD_INTERVALS[rawQ] || CHORD_INTERVALS[normalizedQ] || CHORD_INTERVALS[""];
  const display = `${NOTE_NAMES[root]}${normalizedQ}`;
  return { symbol: display, root, quality: normalizedQ, intervals };
}

export function getChordVoicing(symbol, baseOctave = 4) {
  const { root, intervals } = parseChordSymbol(symbol);
  const base = (baseOctave + 1) * 12 + root;
  // Compact disco-friendly drop/inversion voicing around C4–G5
  return intervals.map((iv) => {
    let n = base + iv;
    if (n > 74) n -= 12;
    if (n < 53) n += 12;
    return n;
  }).sort((a, b) => a - b);
}

export function getChordBassRoot(symbol, octave = 2) {
  const { root } = parseChordSymbol(symbol);
  let midi = (octave + 1) * 12 + root;
  if (midi > 47) midi -= 12;
  if (midi < 33) midi += 12;
  return midi;
}

export function inferKeyFromProgression(progression) {
  if (!progression || !progression.length) return "D minor";
  const first = parseChordSymbol(progression[0].symbol);
  const isMinor = first.quality.startsWith("m") && first.quality !== "maj7" && first.quality !== "maj9";
  return `${NOTE_NAMES[first.root]} ${isMinor ? "minor" : "major"}`;
}
