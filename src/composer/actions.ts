import {
  applyInstrument,
  buildInstrumentChain,
  buildInstrumentPromptCatalog,
  getKitBank,
  resolveInstrument,
  resolveInstrumentExact,
  stripTone,
} from "../audio/instruments";
import type { DrumKitDefinition, InstrumentDefinition } from "../audio/instruments/types";
import type { GeminiLiveCodeResponse, SceneArchetype, SessionState, VisualConfig } from "../types/session";
import {
  findKitInPatterns,
  hasDrumSounds,
  parseAddInstrument,
  parseKitSwitch,
  parseRemoveInstrument,
  parseSwapInstrument,
  swapKitSounds,
  type InstrumentRole,
} from "./instrumentCommands";
import { DEFAULT_BPM, DEFAULT_KEY } from "./layers";
import { isRecordedTrackName, recordedTrackLayerName, tryRecordedTrackEdit } from "./recordedTracks";
import { parseSingVoice } from "./singScore";

// ─── StudioRig ────────────────────────────────────────────────────────────────

export type TrackName =
  | "drums" | "snare" | "hats" | "bass" | "chords" | "organ"
  | "tambourine" | "arp" | "lead" | "topline"
  | "vocal" | "melody" | "beatbox";

export interface StudioRig {
  style: string;
  key: string;
  bpm: number;
  chords: string[];
  archetype: SceneArchetype;
  tracks: Partial<Record<TrackName | string, string>>;
  customCode?: string;
}

export function defaultRig(): StudioRig {
  return {
    style: "blank canvas",
    key: DEFAULT_KEY,
    bpm: DEFAULT_BPM,
    chords: ["C", "Am", "F", "G"],
    archetype: "disco_ball",
    tracks: {},
  };
}

// ─── Genre Presets (migrated from LOCAL_GENRE_PATCHES with full musical vibe) ─

interface GenrePreset {
  rig: StudioRig;
  visuals: Partial<VisualConfig>;
  intent: { action: string; genre: string; key: string; bpm: number; detail: string };
}

const GENRE_PRESETS: Record<string, GenrePreset> = {
  disco: {
    rig: {
      style: "nu-disco", key: "D minor", bpm: 122,
      chords: ["Dm7", "G9", "Cmaj7", "Am7"],
      archetype: "disco_ball",
      tracks: {
        drums: `s("bd*4").gain(0.9)`,
        snare: `s("~ [sd,cp] ~ [sd,cp]").gain(0.75).room(0.2)`,
        hats: `s("[~ hh]*4").gain(0.55).swing(4)`,
        bass: `note("d2 ~ d3 d2 f2 ~ g2 a2").s("sawtooth").lpf(720).lpq(4).decay(0.18).sustain(0.35).gain(0.62)`,
        chords: `note("<[d3,f3,a3,c4] [d3,f3,a3,c4] [g3,b3,d4,f4] [c3,e3,g3,b3]>").s("triangle").struct("~ x ~ x").lpf(2200).room(0.45).delay(0.2).gain(0.45)`,
      },
    },
    visuals: { archetype: "disco_ball", palette: ["#ff3b9a", "#ffb84d", "#6a3dff"], intensity: 1.0, bloom: 1.0, cameraSpeed: 0.55 },
    intent: { action: "compose.set_genre", genre: "nu-disco", key: "D minor", bpm: 122, detail: "4-on-the-floor disco groove + octave bass + Dm7-G9-Cmaj7 stabs" },
  },
  dnb: {
    rig: {
      style: "liquid dnb", key: "F minor", bpm: 172,
      chords: ["Fm9", "Eb9", "Db9", "Cm9"],
      archetype: "neon_tunnel",
      tracks: {
        drums: `s("bd ~ ~ ~ ~ ~ bd ~, ~ ~ sd ~ ~ ~ ~ [sd ~]").gain(0.88)`,
        hats: `s("hh*8").gain(0.42).pan(sine.range(0.3,0.7))`,
        bass: `note("<f1 eb1 db1 c1>").s("sawtooth").lpf(280).lpq(3).gain(0.72)`,
        chords: `note("<[f3,ab3,c4,eb4,g4] [eb3,g3,bb3,d4] [db3,f3,ab3,c4] [c3,eb3,g3,bb3]>").s("triangle").lpf(1600).room(0.65).delay(0.3).gain(0.42)`,
      },
    },
    visuals: { archetype: "neon_tunnel", palette: ["#00f5d4", "#3a86ff", "#8338ec"], intensity: 1.2, bloom: 1.15, cameraSpeed: 1.15 },
    intent: { action: "compose.set_genre", genre: "liquid dnb", key: "F minor", bpm: 172, detail: "172 BPM rolling breakbeat + deep Reese sub + dreamy minor9 pads" },
  },
  phonk: {
    rig: {
      style: "memphis phonk", key: "C# minor", bpm: 132,
      chords: ["C#m", "E", "D#", "B"],
      archetype: "wireframe_grid",
      tracks: {
        drums: `s("bd ~ ~ bd ~ ~ bd ~").gain(0.95)`,
        snare: `s("~ ~ cp ~ ~ ~ cp ~").gain(0.8).room(0.25)`,
        hats: `s("hh*8").gain(0.45)`,
        bass: `note("cs2 ~ cs2 ~ e2 ~ ds2 ~").s("sawtooth").lpf(340).gain(0.75)`,
        lead: `note("cs5 e5 ds5 b4 cs5 ~ gs4 b4").s("square").lpf(2400).decay(0.14).sustain(0.1).room(0.35).gain(0.4)`,
      },
    },
    visuals: { archetype: "wireframe_grid", palette: ["#ff0055", "#7b2cbf", "#ff9e00"], intensity: 1.25, bloom: 1.1, cameraSpeed: 0.85 },
    intent: { action: "compose.set_genre", genre: "memphis phonk", key: "C# minor", bpm: 132, detail: "Distorted 808 knock + cowbell-style metallic lead + dark sub" },
  },
  house: {
    rig: {
      style: "deep house", key: "A minor", bpm: 124,
      chords: ["Am9", "Fmaj7", "Dm9", "Em7"],
      archetype: "velvet_lounge",
      tracks: {
        drums: `s("bd*4").gain(0.9)`,
        snare: `s("~ cp ~ cp").gain(0.7).room(0.35)`,
        hats: `s("[~ 808oh]*4").gain(0.45)`,
        bass: `note("a1 ~ a2 ~ g1 ~ e2 g2").s("sawtooth").lpf(420).decay(0.22).sustain(0.3).gain(0.68)`,
        chords: `note("<[a3,c4,e4,g4,b4] [f3,a3,c4,e4] [d3,f3,a3,c4] [e3,g3,b3,d4]>").s("triangle").struct("x ~ ~ x ~ ~ x ~").lpf(1500).room(0.55).delay(0.35).gain(0.44)`,
      },
    },
    visuals: { archetype: "velvet_lounge", palette: ["#ff6b6b", "#4ecdc4", "#5e60ce"], intensity: 0.9, bloom: 0.9, cameraSpeed: 0.5 },
    intent: { action: "compose.set_genre", genre: "deep house", key: "A minor", bpm: 124, detail: "Warm 124 BPM club kick + offbeat hat + lush Am9 chord stabs" },
  },
  synthwave: {
    rig: {
      style: "synthwave", key: "E minor", bpm: 108,
      chords: ["Em7", "Cmaj7", "G9", "Dmaj7"],
      archetype: "liquid_horizon",
      tracks: {
        drums: `s("bd ~ ~ ~ bd ~ ~ ~").gain(0.88)`,
        snare: `s("~ ~ sd ~ ~ ~ sd ~").room(0.55).gain(0.78)`,
        bass: `note("<e2 c2 g1 d2>*8").s("sawtooth").lpf(900).lpq(3).decay(0.15).sustain(0.3).gain(0.62)`,
        arp: `note("e4 g4 b4 d5 b4 g4 e4 b3").s("triangle").lpf(2800).delay(0.4).room(0.5).gain(0.42)`,
      },
    },
    visuals: { archetype: "liquid_horizon", palette: ["#ff007f", "#00e5ff", "#4c1d95"], intensity: 1.0, bloom: 1.1, cameraSpeed: 0.4 },
    intent: { action: "compose.set_genre", genre: "synthwave", key: "E minor", bpm: 108, detail: "Driving 8th-note analog bass + gated snare + retro horizon arp" },
  },
  ambient: {
    rig: {
      style: "cosmic ambient", key: "C major", bpm: 82,
      chords: ["Cmaj9", "Am9", "Fmaj9", "G9"],
      archetype: "cosmic_nebula",
      tracks: {
        chords: `note("<[c3,e3,g3,b3,d4] [a2,c3,e3,g3,b3] [f2,a2,c3,e3,g3] [g2,b2,d3,f3,a3]>").s("triangle").lpf(1200).room(0.85).delay(0.45).gain(0.48)`,
        arp: `note("g4 ~ b4 d5 ~ e5 ~ b4").s("sine").room(0.8).delay(0.5).gain(0.34)`,
      },
    },
    visuals: { archetype: "cosmic_nebula", palette: ["#38bdf8", "#a855f7", "#f472b6"], intensity: 0.7, bloom: 1.2, cameraSpeed: 0.25 },
    intent: { action: "compose.set_genre", genre: "cosmic ambient", key: "C major", bpm: 82, detail: "Floating maj9 shimmer pads + gentle crystalline bell arps" },
  },
  afrobeats: {
    rig: {
      style: "afrobeats", key: "G minor", bpm: 106,
      chords: ["Gm7", "Eb9", "Cm7", "Dm7"],
      archetype: "velvet_lounge",
      tracks: {
        drums: `s("bd ~ ~ bd ~ ~ bd ~").gain(0.88)`,
        snare: `s("~ ~ rs ~ ~ rs ~ ~").gain(0.75).swing(4)`,
        hats: `s("hh*8").gain(0.35).swing(4)`,
        bass: `note("g2 ~ ~ g2 ~ d2 ~ f2").s("sine").decay(0.25).sustain(0.3).gain(0.75)`,
        chords: `note("<[g3,bb3,d4,f4] [eb3,g3,bb3,d4] [c3,eb3,g3,bb3] [d3,f3,a3,c4]>").s("triangle").struct("x ~ ~ x ~ x ~ ~").lpf(1900).room(0.4).gain(0.44)`,
      },
    },
    visuals: { archetype: "velvet_lounge", palette: ["#ff9f1c", "#e71d36", "#2ec4b6"], intensity: 0.95, bloom: 0.9, cameraSpeed: 0.5 },
    intent: { action: "compose.set_genre", genre: "afrobeats", key: "G minor", bpm: 106, detail: "Syncopated log-drum bounce + rimshot groove + warm pluck chords" },
  },
};

function presetToResponse(
  key: string,
  text: string,
  bpmOverride?: number
): { response: GeminiLiveCodeResponse; newRig: StudioRig } {
  const p = GENRE_PRESETS[key]!;
  const bpm =
    bpmOverride !== undefined
      ? Math.min(200, Math.max(60, Math.round(bpmOverride)))
      : p.rig.bpm;
  const newRig: StudioRig = {
    ...p.rig,
    bpm,
    tracks: { ...p.rig.tracks },
    chords: [...p.rig.chords],
    customCode: undefined,
  };
  const strudelCode = compileRigToStrudel(newRig);
  return {
    response: {
      transcript: text,
      intent: { ...p.intent, bpm },
      genre: newRig.style,
      key: newRig.key,
      bpm,
      strudelCode,
      visuals: p.visuals,
    },
    newRig,
  };
}

// ─── Compile StudioRig → Strudel code ─────────────────────────────────────────

export function compileRigToStrudel(rig: StudioRig): string {
  if (rig.customCode) return rig.customCode;
  const entries = Object.entries(rig.tracks).filter(([, pattern]) => Boolean(pattern && pattern.trim()));
  if (entries.length === 0) return "";
  const lines: string[] = [];
  entries.forEach(([name, pattern], idx) => {
    const comma = idx < entries.length - 1 ? "," : "";
    const trimmed = pattern!.trim();
    if (isRecordedTrackName(name)) {
      lines.push(`  // @layer ${recordedTrackLayerName(name)}`);
      lines.push(`  // disco-rec:${name} begin`);
      lines.push(`  ${trimmed}${comma}`);
      lines.push(`  // disco-rec:${name} end`);
    } else {
      lines.push(`  // @layer ${name}`);
      lines.push(`  ${trimmed}${comma}`);
    }
  });
  return `setcpm(${rig.bpm}/4)\nstack(\n${lines.join("\n")}\n)`;
}

// ─── Chord symbol → Strudel note array ────────────────────────────────────────

const NOTE_PCS: Record<string, number> = {
  c: 0, "c#": 1, db: 1, d: 2, "d#": 3, eb: 3, e: 4, f: 5,
  "f#": 6, gb: 6, g: 7, "g#": 8, ab: 8, a: 9, "a#": 10, bb: 10, b: 11,
  cs: 1, ds: 3, fs: 6, gs: 8, as: 10, bs: 0, cb: 11,
};
const PC_NAMES = ["c", "c#", "d", "d#", "e", "f", "f#", "g", "g#", "a", "a#", "b"];

function chordToNotes(symbol: string, octave = 3): string[] {
  const m = symbol.match(/^([A-G][#bs]?)(.*)$/i);
  if (!m) return [];
  const rootStr = m[1]!.toLowerCase();
  const qual = m[2] ?? "";
  const rootPc = NOTE_PCS[rootStr] ?? 0;

  const ivs: number[] = [0];
  const isMinor = /^(m(?!aj)|min)/i.test(qual);
  ivs.push(isMinor ? 3 : 4); // third
  if (/dim/i.test(qual)) ivs.push(6);
  else if (/aug/i.test(qual)) ivs.push(8);
  else ivs.push(7); // fifth

  if (/maj7/i.test(qual)) ivs.push(11);
  else if (/[79]|11|13/.test(qual)) ivs.push(isMinor && !/dom/i.test(qual) ? 10 : 10);

  if (/9/.test(qual)) ivs.push(14);

  return ivs.map((iv) => {
    const pc = (rootPc + iv) % 12;
    const oct = octave + Math.floor((rootPc + iv) / 12);
    return `${PC_NAMES[pc]}${oct}`;
  });
}

function chordsToStrudelPattern(chords: string[], octave = 3): string {
  const voicings = chords.map((c) => {
    const notes = chordToNotes(c, octave);
    return notes.length > 0 ? `[${notes.join(",")}]` : `[c${octave},e${octave},g${octave}]`;
  });
  return `note("<${voicings.join(" ")}>")`;
}

// ─── Layer patterns ───────────────────────────────────────────────────────────

function tambourinePattern(): string {
  return `s("perc*8").swing(4).gain(0.42).delay(0.12)`;
}

// ─── Drum helpers ─────────────────────────────────────────────────────────────

const DRUM_TRACK_RE = /^(?:drums?|kick|bd|snare|sd|hi.?hats?|hats?|hihat|hh|808oh|open.?hat|oh|clap|cp|perc|rim|rs|toms?)$/i;
const DRUM_PATCH_RE = /^(?:bd|sd|hh|cp|808oh|oh|rim|rs|perc|tabla)$/i;

function isDrumTrack(track: string): boolean {
  return DRUM_TRACK_RE.test(track.trim());
}

function isDrumPatch(patch: string): boolean {
  return DRUM_PATCH_RE.test(patch.trim());
}

function buildDrumPattern(track: string, patch: string, effects: string[] | undefined): string {
  const t = `${track} ${patch}`.toLowerCase();
  let base: string;
  if (/\bkick\b|\bbd\b/.test(t)) base = `s("bd*4").gain(0.9)`;
  else if (/\bsnare\b|\bsd\b/.test(t)) base = `s("~ sd ~ sd").gain(0.75)`;
  else if (/\bhi.?hat\b|\bhats?\b|\bhh\b/.test(t)) base = `s("hh*8").gain(0.5)`;
  else if (/\bopen.?hat\b|\b808oh\b|\boh\b/.test(t)) base = `s("~ 808oh ~ 808oh").gain(0.45)`;
  else if (/\bclap\b|\bcp\b/.test(t)) base = `s("~ cp ~ cp").gain(0.6)`;
  else if (/\brim\b|\brs\b/.test(t)) base = `s("~ rs ~ rs").gain(0.55)`;
  else if (/\bperc\b/.test(t)) base = `s("perc*8").gain(0.42)`;
  else base = `s("bd*4").gain(0.9)`;
  const fx = effects ?? [];
  if (fx.includes("swing")) base += ".swing(4)";
  if (fx.includes("reverb")) base += ".room(0.35)";
  if (fx.includes("delay")) base += ".delay(0.2)";
  return base;
}

// Detect whether a pattern string is already a Strudel expression vs bare mini-notation
const STRUDEL_EXPR_RE = /^(?:s|sound|note|n|stack|setcpm|arrange)\s*\(|\.(?:gain|room|delay|lpf|hpf|swing|pan|every|struct|speed)\s*\(/;
const MUSICAL_NOTE_TOKEN_RE = /(?:^|[\s\[,<(])[a-g](?:#|b|s)?[0-8](?=$|[\s\],>*~:)])/i;
const LEADING_S_RE = /^(?:s|sound)\s*\(\s*(['"`])((?:(?!\1)[\s\S])*)\1\s*\)/;
const DRUM_SAMPLE_TOKEN_RE = /\b(?:bd|sd|hh|cp|808oh|rs|perc)\b/i;

const TRACK_ALIASES: Record<string, string> = {
  hihat: "hats",
  hihats: "hats",
  "hi-hat": "hats",
  "hi-hats": "hats",
  hh: "hats",
  hh_fast: "hats",
  hat: "hats",
  deep_bass: "bass",
  bassline: "bass",
  sub_bass: "bass",
  subbass: "bass",
  sub: "bass",
  drum: "drums",
  chord: "chords",
  arpeggiator: "arp",
};

const TRACK_REMOVE_GROUPS: Record<string, string[]> = {
  bass: ["bass", "deep_bass", "bassline", "sub_bass", "subbass", "sub"],
  hats: ["hats", "hihat", "hihats", "hi-hat", "hi-hats", "hh", "hh_fast", "hat"],
  drums: ["drums", "drum", "kick", "snare"],
  chords: ["chords", "chord"],
  arp: ["arp", "arpeggiator"],
};

function canonicalTrackName(track: string): string {
  const key = track.trim().toLowerCase().replace(/\s+/g, "_");
  return TRACK_ALIASES[key] ?? key;
}

function deleteTrackWithAliases(
  tracks: Partial<Record<TrackName | string, string>>,
  track: string
): void {
  const canonical = canonicalTrackName(track);
  const group = TRACK_REMOVE_GROUPS[canonical];
  if (group) {
    for (const k of group) delete tracks[k];
  }
  delete tracks[canonical];
  delete tracks[track];
}

const RAW_SYNTH_WAVEFORMS = new Set(["sawtooth", "triangle", "square", "sine", "supersaw"]);

function resolvePatchSound(patch?: string): string {
  const p = (patch ?? "").trim().toLowerCase();
  if (!p) return "grand_piano";
  if (RAW_SYNTH_WAVEFORMS.has(p)) return p;
  const inst = resolveInstrumentExact(p) ?? resolveInstrument(p);
  if (inst) return inst.id;
  return p;
}

function appendEffects(expr: string, effects: string[] | undefined): string {
  if (!effects || effects.length === 0) return expr;
  let out = expr;
  for (const raw of effects) {
    const fx = raw.trim().toLowerCase();
    switch (fx) {
      case "reverb":
        if (!/\.room\s*\(/.test(out)) out += ".room(0.45)";
        break;
      case "delay":
        if (!/\.delay\s*\(/.test(out)) out += ".delay(0.25)";
        break;
      case "lpf":
      case "filter":
        if (!/\.lpf\s*\(/.test(out)) out += ".lpf(1200)";
        break;
      case "swing":
        if (!/\.swing\s*\(/.test(out)) out += ".swing(4)";
        break;
      case "distortion":
        if (!/\.distort\s*\(/.test(out)) out += ".distort(0.4)";
        break;
      case "leslie":
      case "phaser":
        if (!/\.lpq\s*\(/.test(out)) out += ".lpq(3)";
        if (!/\.delay\s*\(/.test(out)) out += ".delay(0.12)";
        break;
    }
  }
  return out;
}

function normalizeTrackPattern(
  track: string,
  pattern: string,
  patch?: string,
  effects?: string[]
): string {
  const trimmed = pattern.trim();
  const isDrum = isDrumTrack(track) || (patch ? isDrumPatch(patch) : false);
  let expr: string;
  if (STRUDEL_EXPR_RE.test(trimmed)) {
    expr = trimmed;
    const leadingS = !isDrum ? expr.match(LEADING_S_RE) : null;
    if (
      leadingS &&
      MUSICAL_NOTE_TOKEN_RE.test(leadingS[2]!) &&
      !DRUM_SAMPLE_TOKEN_RE.test(leadingS[2]!)
    ) {
      const rest = expr.slice(leadingS[0].length);
      const sSuffix = /\.(?:s|sound)\s*\(/.test(rest) ? "" : `.s("${resolvePatchSound(patch)}")`;
      expr = `note(${leadingS[1]}${leadingS[2]}${leadingS[1]})${sSuffix}${rest}`;
    }
  } else {
    const escaped = trimmed.replace(/"/g, '\\"');
    if (!isDrum && MUSICAL_NOTE_TOKEN_RE.test(trimmed)) {
      expr = `note("${escaped}")`;
    } else {
      expr = `s("${escaped}")`;
    }
  }
  if (/^(?:note|n)\s*\(/.test(expr) && !/\.(?:s|sound)\s*\(/.test(expr)) {
    expr += `.s("${resolvePatchSound(patch)}")`;
  }
  return appendEffects(expr, effects);
}

function organPattern(chords: string[], octave = 3): string {
  const voicing = chordsToStrudelPattern(chords, octave);
  const inst = resolveInstrumentExact("hammond_organ");
  if (inst) {
    return `${voicing}.struct("x ~ x ~")${buildInstrumentChain(inst)}.lpq(2).delay(0.25)`;
  }
  return `${voicing}.s("hammond_organ").struct("x ~ x ~").lpf(2200).lpq(2).room(0.6).delay(0.25).gain(0.42)`;
}

function bassPattern(key: string, inst?: InstrumentDefinition | null): string {
  const root = key.split(" ")[0]?.toLowerCase() ?? "c";
  const resolved = inst ?? resolveInstrumentExact("electric_bass");
  const raw = `note("${root}2 ~ ${root}2 ~ ${root}2 ~ ${root}2 ~")`;
  if (resolved) {
    return applyInstrument(raw, resolved);
  }
  return `${raw}.s("electric_bass").gain(0.75)`;
}

function melodyPatternFromChords(chords: string[], inst: InstrumentDefinition, octave = 4): string {
  const chordNotes = chords.flatMap((c) => chordToNotes(c, octave)).slice(0, 8);
  const noteStr = chordNotes.length > 0 ? chordNotes.join(" ") : "c4 ~ e4 g4 a4 ~ g4 e4";
  return applyInstrument(`note("${noteStr}")`, inst);
}

function buildPatternForInstrument(
  inst: InstrumentDefinition,
  role: InstrumentRole,
  rig: StudioRig
): string {
  if (inst.family === "basses") {
    return bassPattern(rig.key, inst);
  }
  if (inst.id === "hammond_organ") {
    return organPattern(rig.chords);
  }
  const melodicByDefault =
    inst.family === "woodwinds" ||
    (inst.family === "brass" && inst.id !== "brass_section") ||
    inst.id === "violin" ||
    inst.id === "viola" ||
    inst.id === "cello" ||
    inst.id === "contrabass" ||
    inst.id === "synth_lead";
  if (role === "melody" || (role === "auto" && melodicByDefault)) {
    return melodyPatternFromChords(rig.chords, inst);
  }
  return applyInstrument(chordsToStrudelPattern(rig.chords), inst);
}

function buildFullKitTracks(kit: DrumKitDefinition): Record<string, string> {
  const bd = getKitBank(kit, "bd") ?? "bd";
  const sd = getKitBank(kit, "sd") ?? "sd";
  const hh = getKitBank(kit, "hh") ?? "hh";
  return {
    drums: `s("${bd}*4").gain(0.88)`,
    snare: `s("~ ${sd} ~ ${sd}").gain(0.75).room(0.18)`,
    hats: `s("[~ ${hh}]*4").gain(0.5).swing(4)`,
  };
}

function arpPattern(chords: string[], octave = 4): string {
  const notes = chords.flatMap((c) => chordToNotes(c, octave)).slice(0, 8);
  const noteStr = notes.join(" ");
  return `note("${noteStr}").s("square").lpf(2800).decay(0.1).delay(0.3).room(0.4).gain(0.35)`;
}

function drumsPattern(): string {
  return `s("bd*4").gain(0.9)`;
}

function hatsPattern(): string {
  return `s("[~ 808oh]*4").gain(0.48).swing(4)`;
}

// ─── tryLocalFastCommand ──────────────────────────────────────────────────────

export function tryLocalFastCommand(
  text: string,
  _state: SessionState,
  rig: StudioRig
): { response: GeminiLiveCodeResponse; newRig: StudioRig } | null {
  const t = text.trim().toLowerCase().replace(/[.!?]+$/, "");

  // ── Do not intercept compound prompts containing "and" ──
  if (/\sand\s/.test(t.replace(/\bdrum\s+and\s+bass\b/g, ""))) {
    return null;
  }

  // ── Genre switches (clears customCode) ──
  const genreMatch = matchGenre(t);
  if (genreMatch) return presetToResponse(genreMatch.genre, text, genreMatch.bpm);

  // ── Visual archetype switches (preserves customCode) ──
  const archetype = matchArchetype(t);
  if (archetype) {
    const newRig: StudioRig = { ...rig, archetype };
    return {
      response: {
        transcript: text,
        intent: { action: "visuals.morph", detail: `Switched 3D world to ${archetype}` },
        strudelCode: compileRigToStrudel(newRig),
        visuals: { archetype },
      },
      newRig,
    };
  }

  // ── Recorded track follow-up edits (work in BOTH rig mode and customCode mode) ──
  const recEdit = tryRecordedTrackEdit(text, rig, compileRigToStrudel);
  if (recEdit) return recEdit;

  // ── When customCode is set, do NOT run rig-only layer or FX edits ──
  if (rig.customCode) return null;

  // ── Drum kit switches (e.g. "switch to acoustic drums", "use jazz brushes") ──
  const kitSwitch = parseKitSwitch(t);
  if (kitSwitch) {
    const newTracks = { ...rig.tracks };
    let swappedAny = false;
    for (const [k, pat] of Object.entries(newTracks)) {
      if (pat && (isDrumTrack(k) || hasDrumSounds(pat))) {
        newTracks[k] = swapKitSounds(pat, kitSwitch);
        swappedAny = true;
      }
    }
    if (!swappedAny) {
      Object.assign(newTracks, buildFullKitTracks(kitSwitch));
    }
    const newRig: StudioRig = { ...rig, tracks: newTracks };
    return mkLayerResponse(text, "drums", `Switched drums to ${kitSwitch.name}`, newRig);
  }

  // ── Layer removes ──
  const removeTrack = matchRemoveTrack(t);
  if (removeTrack) {
    const newTracks = { ...rig.tracks };
    deleteTrackWithAliases(newTracks, removeTrack);
    const newRig: StudioRig = { ...rig, tracks: newTracks };
    const strudelCode = compileRigToStrudel(newRig);
    return {
      response: {
        transcript: text,
        intent: { action: "compose.remove_track", detail: `Removed ${removeTrack}` },
        strudelCode,
      },
      newRig,
    };
  }

  const removeInst = parseRemoveInstrument(t);
  if (removeInst) {
    const newTracks = { ...rig.tracks };
    const bankRe = new RegExp(`\\.(?:s|sound)\\(\\s*["'\`]${removeInst.inst.id}["'\`]\\s*\\)`);
    let removed = false;
    for (const [k, pat] of Object.entries(newTracks)) {
      if (k === removeInst.inst.id || (pat && bankRe.test(pat))) {
        delete newTracks[k];
        removed = true;
      }
    }
    if (removed) {
      const newRig: StudioRig = { ...rig, tracks: newTracks };
      return {
        response: {
          transcript: text,
          intent: { action: "compose.remove_track", detail: `Removed ${removeInst.inst.name}` },
          strudelCode: compileRigToStrudel(newRig),
        },
        newRig,
      };
    }
  }

  // ── Layer adds / changes ──
  const addResult = matchAddLayer(t, rig);
  if (addResult) return addResult;

  // ── Real instrument swap commands ("switch chords to rhodes", "use upright bass") ──
  const swapInst = parseSwapInstrument(t);
  if (swapInst) {
    const newTracks = { ...rig.tracks };
    let targetTrack: string | null = null;
    if (swapInst.target) {
      const canon = canonicalTrackName(swapInst.target);
      if (newTracks[canon]) {
        targetTrack = canon;
      } else {
        const targetInst = resolveInstrumentExact(swapInst.target);
        if (targetInst) {
          const bankRe = new RegExp(`\\.(?:s|sound)\\(\\s*["'\`]${targetInst.id}["'\`]\\s*\\)`);
          targetTrack =
            Object.entries(newTracks).find(([k, pat]) => k === targetInst.id || (pat && bankRe.test(pat)))?.[0] ??
            null;
        }
      }
    } else if (swapInst.inst.family === "basses" && newTracks.bass) {
      targetTrack = "bass";
    } else if (newTracks.chords && (swapInst.role === "chords" || swapInst.inst.family === "keys" || swapInst.inst.family === "guitars" || swapInst.inst.family === "strings")) {
      targetTrack = "chords";
    } else if (newTracks.melody || newTracks.lead || newTracks.topline) {
      targetTrack = newTracks.melody ? "melody" : newTracks.lead ? "lead" : "topline";
    }

    if (targetTrack && newTracks[targetTrack]) {
      newTracks[targetTrack] = applyInstrument(stripTone(newTracks[targetTrack]!), swapInst.inst);
    } else {
      const key = swapInst.inst.family === "basses" ? "bass" : swapInst.role === "chords" ? "chords" : swapInst.inst.id;
      newTracks[key] = buildPatternForInstrument(swapInst.inst, swapInst.role, rig);
    }
    const newRig: StudioRig = { ...rig, tracks: newTracks };
    return mkLayerResponse(text, targetTrack ?? swapInst.inst.id, `Switched to ${swapInst.inst.name}`, newRig);
  }

  // ── Real instrument add commands ("+sax", "add a tenor sax melody", "add a slap bass line", "add rhodes chords") ──
  const addInst = parseAddInstrument(t);
  if (addInst && !addInst.generic) {
    const trackKey =
      addInst.inst.family === "basses"
        ? "bass"
        : addInst.role === "chords" && !rig.tracks.chords
          ? "chords"
          : addInst.inst.id;
    const pattern = buildPatternForInstrument(addInst.inst, addInst.role, rig);
    const newRig: StudioRig = { ...rig, tracks: { ...rig.tracks, [trackKey]: pattern } };
    return mkLayerResponse(text, trackKey, `Added ${addInst.inst.name}`, newRig);
  }

  // ── Effects nudges ──
  if (/more reverb/i.test(t)) {
    const newRig = addReverbToRig(rig);
    return { response: { transcript: text, intent: { action: "compose.fx" }, strudelCode: compileRigToStrudel(newRig) }, newRig };
  }
  if (/more delay/i.test(t)) {
    const newRig = addDelayToRig(rig);
    return { response: { transcript: text, intent: { action: "compose.fx" }, strudelCode: compileRigToStrudel(newRig) }, newRig };
  }
  if (/brighter/i.test(t)) {
    const newRig = brightenRig(rig);
    return { response: { transcript: text, intent: { action: "compose.fx" }, strudelCode: compileRigToStrudel(newRig) }, newRig };
  }
  if (/darker/i.test(t)) {
    const newRig = darkenRig(rig);
    return { response: { transcript: text, intent: { action: "compose.fx" }, strudelCode: compileRigToStrudel(newRig) }, newRig };
  }

  return null;
}

const LAYER_NOUN_RE = /\b(?:drums?|beat|kick|snare|hi[- ]?hats?|hats?|hh|bass(?:line)?|melody|lead|chords?|pads?|organ|arp(?:eggiator)?|topline|synth|piano|rhodes|wurlitzer|clavinet|guitar|sax(?:ophone)?|trumpet|trombone|horns?|brass|strings?|violin|viola|cello|flute|clarinet|oboe|marimba|vibraphone|harp|sitar|banjo|choir|brushes|kit|vocals?|perc(?:ussion)?|tambourine)\b/;
const GENRE_SWITCH_VERB_RE = /\b(?:switch|change|turn|go|set|make|play|give\s+me|start|do|try|load|put\s+on|vibe)\b/;

function extractExplicitBpm(t: string): number | undefined {
  const m = t.match(/\b(?:at\s+)?(\d{2,3})\s*bpm\b/i) ?? t.match(/\b(?:at|@)\s*(\d{2,3})\b/);
  if (!m) return undefined;
  const val = parseInt(m[1]!, 10);
  return val >= 60 && val <= 200 ? val : undefined;
}

function matchGenre(t: string): { genre: string; bpm?: number } | null {
  const withoutDnb = t.replace(/\bdrum[\s.]+and[\s.]+bass\b/g, "");
  if (LAYER_NOUN_RE.test(withoutDnb)) return null;

  const bpm = extractExplicitBpm(t);
  const withoutBpm = t.replace(/\b(?:at\s+)?\d{2,3}\s*bpm\b/gi, "").replace(/\b(?:at|@)\s*\d{2,3}\b/g, "").trim();
  const wordCount = withoutBpm ? withoutBpm.split(/\s+/).length : 0;
  const hasSwitchIntent = GENRE_SWITCH_VERB_RE.test(withoutBpm) || (wordCount > 0 && wordCount <= 3);
  if (!hasSwitchIntent) return null;

  let genre: string | null = null;
  if (/\bnu[- ]?disco\b/.test(t) || /\bdisco\b/.test(t) || /\bfunk\b/.test(t)) genre = "disco";
  else if (/\bdnb\b/.test(t) || /\bdrum[\s.]+and[\s.]+bass\b/.test(t) || /\bliquid[\s.]+dnb\b/.test(t) || /\bliquid\b/.test(t)) genre = "dnb";
  else if (/\bphonk\b/.test(t) || /\bmemphis\b/.test(t)) genre = "phonk";
  else if (/\bdeep[\s.]+house\b/.test(t) || /\bhouse\b/.test(t)) genre = "house";
  else if (/\bsynthwave\b/.test(t) || /\b80s\b/.test(t) || /\bretro\b/.test(t)) genre = "synthwave";
  else if (/\bambient\b/.test(t) || /\bcosmic[\s.]+ambient\b/.test(t)) genre = "ambient";
  else if (/\bafrobeats\b/.test(t) || /\bamapiano\b/.test(t) || /\bafro\b/.test(t)) genre = "afrobeats";

  return genre ? { genre, bpm } : null;
}

function matchArchetype(t: string): SceneArchetype | null {
  if (/\bdisco.ball\b/.test(t)) return "disco_ball";
  if (/\bneon.tunnel\b/.test(t)) return "neon_tunnel";
  if (/\bcosmic.nebula\b/.test(t) || /\bnebula\b/.test(t)) return "cosmic_nebula";
  if (/\bliquid.horizon\b/.test(t) || /\bhorizon\b/.test(t)) return "liquid_horizon";
  if (/\bwireframe.grid\b/.test(t) || /\bgrid\b/.test(t)) return "wireframe_grid";
  if (/\bvelvet.lounge\b/.test(t) || /\blounge\b/.test(t)) return "velvet_lounge";
  return null;
}

function matchRemoveTrack(t: string): string | null {
  const m = t.match(/\b(?:remove|drop|cut)\s+(?:the\s+)?(tambourine|arp(?:eggiator)?|organ|deep[_ ]bass|sub[_ ]?bass|bass(?:line)?|drums?|chords?|hi[- ]?hats?|hats?|hh|topline|melody|lead|snare|kick)\b/);
  if (!m) return null;
  const name = m[1]!;
  if (/arp/.test(name)) return "arp";
  if (/tambourine/.test(name)) return "tambourine";
  if (/drum/.test(name)) return "drums";
  if (/hat|\bhh\b/.test(name)) return "hats";
  if (/bass/.test(name)) return "bass";
  if (/chord/.test(name)) return "chords";
  if (/snare/.test(name)) return "snare";
  return name;
}

function matchAddLayer(
  t: string,
  rig: StudioRig
): { response: GeminiLiveCodeResponse; newRig: StudioRig } | null {
  const blockAdd = /\b(?:remove|drop|cut|mute|quieter|softer|change|replace)\b/.test(t);

  if (!blockAdd) {
    // Tambourine
    if (/\b(add|bring in)\s+tambourine\b/.test(t) || /\btambourine\b/.test(t)) {
      const newRig: StudioRig = { ...rig, tracks: { ...rig.tracks, tambourine: tambourinePattern() } };
      return mkLayerResponse(t, "tambourine", "Added tambourine groove", newRig);
    }

    // Organ / Leslie
    if (/\borgan\b/.test(t) || /\bhammond\b/.test(t) || /\bleslie\b/.test(t) || /\bswitch.*chords.*organ\b/.test(t)) {
      const newTracks = { ...rig.tracks };
      delete newTracks["chords"];
      newTracks["organ"] = organPattern(rig.chords);
      const newRig: StudioRig = { ...rig, tracks: newTracks };
      return mkLayerResponse(t, "organ", "Switched to Leslie organ sound", newRig);
    }
  }

  // Bass
  if (/\b(add|bring in|more)\s+bass\b/.test(t)) {
    const hasBass = "bass" in rig.tracks;
    if (hasBass) {
      // Boost existing bass
      const newTracks = { ...rig.tracks };
      newTracks["bass"] = (newTracks["bass"] ?? "").replace(/\.gain\([^)]+\)/g, "").concat(".gain(0.82)");
      const newRig: StudioRig = { ...rig, tracks: newTracks };
      return mkLayerResponse(t, "bass", "Boosted bass", newRig);
    }
    const newRig: StudioRig = { ...rig, tracks: { ...rig.tracks, bass: bassPattern(rig.key) } };
    return mkLayerResponse(t, "bass", "Added bass layer", newRig);
  }

  // Arp / sparkle
  if (/\b(more sparkle|add arp(?:eggiator)?|sparkle)\b/.test(t) || /\badd.*arp\b/.test(t)) {
    const newRig: StudioRig = { ...rig, tracks: { ...rig.tracks, arp: arpPattern(rig.chords) } };
    return mkLayerResponse(t, "arp", "Added bright arpeggiator", newRig);
  }

  // Drums
  if (/\b(add drums?|four.on.the.floor)\b/.test(t)) {
    const newRig: StudioRig = { ...rig, tracks: { ...rig.tracks, drums: drumsPattern() } };
    return mkLayerResponse(t, "drums", "Added driving drums", newRig);
  }

  // Hats
  if (/\b(add hats?|open hats?)\b/.test(t)) {
    const newRig: StudioRig = { ...rig, tracks: { ...rig.tracks, hats: hatsPattern() } };
    return mkLayerResponse(t, "hats", "Added hi-hat groove", newRig);
  }

  return null;
}

function mkLayerResponse(
  text: string,
  _trackName: string,
  detail: string,
  newRig: StudioRig
): { response: GeminiLiveCodeResponse; newRig: StudioRig } {
  return {
    response: {
      transcript: text,
      intent: { action: "compose.add_layer", detail },
      strudelCode: compileRigToStrudel(newRig),
      bpm: newRig.bpm,
      key: newRig.key,
    },
    newRig,
  };
}

function addReverbToRig(rig: StudioRig): StudioRig {
  const newTracks: typeof rig.tracks = {};
  for (const [k, v] of Object.entries(rig.tracks)) {
    if (v) {
      newTracks[k] = v.includes(".room(") ? v.replace(/\.room\(([^)]+)\)/g, (_, n) => `.room(${Math.min(0.95, parseFloat(n) + 0.15).toFixed(2)})`) : v + ".room(0.5)";
    }
  }
  return { ...rig, tracks: newTracks };
}

function addDelayToRig(rig: StudioRig): StudioRig {
  const newTracks: typeof rig.tracks = {};
  for (const [k, v] of Object.entries(rig.tracks)) {
    if (v) {
      newTracks[k] = v.includes(".delay(") ? v.replace(/\.delay\(([^)]+)\)/g, (_, n) => `.delay(${Math.min(0.6, parseFloat(n) + 0.1).toFixed(2)})`) : v + ".delay(0.25)";
    }
  }
  return { ...rig, tracks: newTracks };
}

function brightenRig(rig: StudioRig): StudioRig {
  const newTracks: typeof rig.tracks = {};
  for (const [k, v] of Object.entries(rig.tracks)) {
    if (v) {
      newTracks[k] = v.replace(/\.lpf\((\d+)\)/g, (_, n) => `.lpf(${Math.min(8000, parseInt(n) + 800)})`);
    }
  }
  return { ...rig, tracks: newTracks };
}

function darkenRig(rig: StudioRig): StudioRig {
  const newTracks: typeof rig.tracks = {};
  for (const [k, v] of Object.entries(rig.tracks)) {
    if (v) {
      newTracks[k] = v.replace(/\.lpf\((\d+)\)/g, (_, n) => `.lpf(${Math.max(200, parseInt(n) - 500)})`);
    }
  }
  return { ...rig, tracks: newTracks };
}

// ─── Composer Actions (Goal b) ────────────────────────────────────────────────

export interface SingAction {
  action: "sing";
  lyrics: string;
  voice?: "female" | "male";
  bars?: number;
}

export type SectionActionOp = "save" | "new" | "goto" | "rename" | "delete";

export interface SectionAction {
  action: "section";
  op: SectionActionOp;
  name?: string;
}

export type ComposerAction =
  | { action: "set_style"; style: string; bpm?: number; key?: string }
  | { action: "set_progression"; chords: string[]; bars?: number }
  | { action: "set_instrument"; track: string; patch: string; effects?: string[] }
  | { action: "add_track"; track: string; patch?: string; pattern?: string; effects?: string[] }
  | { action: "remove_track"; track: string }
  | { action: "set_tempo"; bpm?: number; delta?: number }
  | { action: "set_key"; key: string }
  | { action: "set_visuals"; archetype?: SceneArchetype; palette?: [string, string, string]; intensity?: number; bloom?: number; cameraSpeed?: number }
  | { action: "transcribe_hum"; track?: string; notes: string[]; patch?: string }
  | SingAction
  | SectionAction
  | { action: "fallback_full_code"; reason?: string };

export type StudioAction = ComposerAction;

/**
 * Parses and validates a raw "sing" action object.
 * Defaults voice to "female", clamps bars to 1..8, trims lyrics, and rejects empty lyrics.
 */
export function parseSingAction(raw: unknown): SingAction | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.action !== "sing") return null;
  if (typeof obj.lyrics !== "string") return null;
  const lyrics = obj.lyrics.trim();
  if (!lyrics) return null;

  const voice: "female" | "male" = parseSingVoice(obj.voice) ?? "female";
  let bars: number | undefined;
  if (typeof obj.bars === "number" && Number.isFinite(obj.bars)) {
    bars = Math.min(8, Math.max(1, Math.round(obj.bars)));
  }

  return bars !== undefined
    ? { action: "sing", lyrics, voice, bars }
    : { action: "sing", lyrics, voice };
}

/**
 * Extracts validated SingAction items from a raw action array.
 */
export function extractSingActions(rawActions: unknown[]): SingAction[] {
  const out: SingAction[] = [];
  for (const item of rawActions) {
    const parsed = parseSingAction(item);
    if (parsed) out.push(parsed);
  }
  return out;
}

const VALID_SECTION_OPS = new Set<SectionActionOp>(["save", "new", "goto", "rename", "delete"]);

/**
 * Parses and validates a raw "section" action object:
 * { action: "section", op: "save" | "new" | "goto" | "rename" | "delete", name?: string }
 */
export function parseSectionAction(raw: unknown): SectionAction | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.action !== "section") return null;
  if (typeof obj.op !== "string") return null;
  const op = obj.op.trim().toLowerCase() as SectionActionOp;
  if (!VALID_SECTION_OPS.has(op)) return null;
  const rawName = typeof obj.name === "string" ? obj.name.trim() : "";
  if ((op === "goto" || op === "rename") && !rawName) return null;
  return rawName ? { action: "section", op, name: rawName } : { action: "section", op };
}

/**
 * Extracts validated SectionAction items from a raw action array.
 */
export function extractSectionActions(rawActions: unknown[]): SectionAction[] {
  const out: SectionAction[] = [];
  for (const item of rawActions) {
    const parsed = parseSectionAction(item);
    if (parsed) out.push(parsed);
  }
  return out;
}

export interface ActionsResponse {
  actions: ComposerAction[];
  summary: string;
}

export function applyComposerActions(
  actions: ComposerAction[],
  state: SessionState,
  rig: StudioRig
): { response: GeminiLiveCodeResponse; newRig: StudioRig; needsFullCode: boolean } {
  if (actions.some((a) => a.action === "fallback_full_code")) {
    return {
      response: { transcript: "", intent: { action: "compose.fallback" }, strudelCode: state.strudelCode },
      newRig: rig,
      needsFullCode: true,
    };
  }

  let r = { ...rig, tracks: { ...rig.tracks } };
  const intentParts: string[] = [];

  for (const act of actions) {
    switch (act.action) {
      case "set_style": {
        const preset = findPresetForStyle(act.style);
        if (preset) {
          r = { ...preset.rig, tracks: { ...preset.rig.tracks }, chords: [...preset.rig.chords], customCode: undefined };
        } else {
          r.style = act.style;
          r.customCode = undefined;
        }
        if (act.bpm) r.bpm = Math.min(200, Math.max(60, act.bpm));
        if (act.key) r.key = act.key;
        intentParts.push(`style: ${act.style}`);
        break;
      }
      case "set_progression": {
        r.chords = act.chords;
        if (r.tracks.chords) {
          const existingSound =
            r.tracks.chords.match(/\.(?:s|sound)\(\s*(["'`])([^"'`]+)\1\s*\)/)?.[2] ?? "triangle";
          r.tracks.chords = `${chordsToStrudelPattern(act.chords)}.s("${existingSound}").lpf(1800).room(0.5).delay(0.2).gain(0.44)`;
        }
        if (r.tracks.organ) {
          r.tracks.organ = organPattern(act.chords);
        }
        intentParts.push(`chords: ${act.chords.join(" ")}`);
        break;
      }
      case "set_instrument": {
        const track = canonicalTrackName(act.track);
        r.tracks[track] = buildInstrumentPattern(track, act.patch, act.effects, r);
        intentParts.push(`${track}: ${act.patch}`);
        break;
      }
      case "add_track": {
        const track = canonicalTrackName(act.track);
        const rawPat = act.pattern;
        const pattern = rawPat
          ? normalizeTrackPattern(track, rawPat, act.patch, act.effects)
          : buildInstrumentPattern(track, act.patch ?? "sawtooth", act.effects, r);
        r.tracks[track] = pattern;
        intentParts.push(`+${track}`);
        break;
      }
      case "remove_track": {
        const track = canonicalTrackName(act.track);
        deleteTrackWithAliases(r.tracks, track);
        intentParts.push(`-${track}`);
        break;
      }
      case "set_tempo": {
        const newBpm = act.bpm
          ? Math.min(200, Math.max(60, act.bpm))
          : Math.min(200, Math.max(60, r.bpm + (act.delta ?? 0)));
        r.bpm = newBpm;
        intentParts.push(`bpm: ${newBpm}`);
        break;
      }
      case "set_key": {
        r.key = act.key;
        intentParts.push(`key: ${act.key}`);
        break;
      }
      case "set_visuals": {
        if (act.archetype) r.archetype = act.archetype;
        intentParts.push("visuals updated");
        break;
      }
      case "transcribe_hum": {
        const trackName = act.track ?? "topline";
        const patch = act.patch ?? "triangle";
        const noteStr = act.notes.join(" ");
        r.tracks[trackName] = `note("${noteStr}").s("${patch}").room(0.4).delay(0.2).gain(0.38)`;
        intentParts.push(`hum→${trackName}`);
        break;
      }
      case "sing": {
        // Handled asynchronously by the client via /api/sing
        const parsedSing = parseSingAction(act);
        if (parsedSing) {
          intentParts.push(`sing: "${parsedSing.lyrics}"`);
        }
        break;
      }
      case "section": {
        // Handled by the studio sections controller
        const parsedSec = parseSectionAction(act);
        if (parsedSec) {
          intentParts.push(
            parsedSec.name ? `section ${parsedSec.op}: ${parsedSec.name}` : `section ${parsedSec.op}`
          );
        }
        break;
      }
    }
  }

  let strudelCode = compileRigToStrudel(r);
  if (!strudelCode && actions.some((a) => a.action === "set_tempo")) {
    strudelCode = state.strudelCode
      ? "setcpm(" + r.bpm + "/4)\n" + state.strudelCode.replace(/\bset(?:cpm|cps)\s*\([^)]*\)/gi, "").trim()
      : "setcpm(" + r.bpm + "/4)";
  }
  const visAct = actions.find((a): a is Extract<ComposerAction, { action: "set_visuals" }> => a.action === "set_visuals");

  const response: GeminiLiveCodeResponse = {
    transcript: intentParts.join(", "),
    intent: { action: "compose.action_patch", detail: intentParts.join(", ") },
    bpm: r.bpm,
    key: r.key,
    genre: r.style,
    strudelCode,
    visuals: visAct
      ? {
          archetype: visAct.archetype,
          palette: visAct.palette,
          intensity: visAct.intensity,
          bloom: visAct.bloom,
          cameraSpeed: visAct.cameraSpeed,
        }
      : undefined,
  };

  return { response, newRig: r, needsFullCode: false };
}

function findPresetForStyle(style: string): GenrePreset | null {
  const s = style.toLowerCase();
  if (/disco|funk/.test(s)) return GENRE_PRESETS.disco!;
  if (/dnb|drum.and.bass|liquid/.test(s)) return GENRE_PRESETS.dnb!;
  if (/phonk|memphis/.test(s)) return GENRE_PRESETS.phonk!;
  if (/house/.test(s)) return GENRE_PRESETS.house!;
  if (/synthwave|80s/.test(s)) return GENRE_PRESETS.synthwave!;
  if (/ambient/.test(s)) return GENRE_PRESETS.ambient!;
  if (/afro|amapiano/.test(s)) return GENRE_PRESETS.afrobeats!;
  return null;
}

function buildInstrumentPattern(
  track: string,
  patch: string,
  effects: string[] | undefined,
  rig: StudioRig
): string {
  if (isDrumTrack(track) || isDrumPatch(patch)) {
    const raw = buildDrumPattern(track, patch, effects);
    const activeKit = findKitInPatterns(Object.values(rig.tracks).filter((p): p is string => Boolean(p)));
    return activeKit ? swapKitSounds(raw, activeKit) : raw;
  }

  const fx = effects ?? [];
  const lower = patch.trim().toLowerCase();
  let base: string;

  if (lower === "tambourine" || lower === "shaker") {
    base = `s("perc*8").swing(4).gain(0.42)`;
  } else if (RAW_SYNTH_WAVEFORMS.has(lower)) {
    base = `${chordsToStrudelPattern(rig.chords)}.s("${lower}").lpf(2000).room(0.45).gain(0.42)`;
  } else {
    const inst = resolveInstrumentExact(lower) ?? resolveInstrument(lower);
    if (inst && inst.family !== "drums") {
      const role: InstrumentRole =
        track === "chords" ? "chords" : track === "melody" || track === "lead" || track === "topline" ? "melody" : "auto";
      base = buildPatternForInstrument(inst, role, rig);
    } else {
      base = `${chordsToStrudelPattern(rig.chords)}.s("${patch}").lpf(2000).room(0.45).gain(0.42)`;
    }
  }

  if (fx.includes("leslie") || fx.includes("phaser")) base += ".lpq(3).delay(0.12)";
  if (fx.includes("reverb") && !/\.room\(/.test(base)) base += ".room(0.65)";
  if (fx.includes("delay") && !/\.delay\(/.test(base)) base += ".delay(0.3)";
  if ((fx.includes("lpf") || fx.includes("filter")) && !/\.lpf\(/.test(base)) base += ".lpf(1200)";
  if (fx.includes("swing") && !/\.swing\(/.test(base)) base += ".swing(4)";
  if (fx.includes("distortion") && !/\.distort\(/.test(base)) base += ".distort(0.4)";

  return base;
}

// ─── COMPACT_ACTION_SYSTEM_PROMPT ─────────────────────────────────────────────

export const COMPACT_ACTION_SYSTEM_PROMPT = `Live music studio JSON controller. Return ONLY: {"actions":[...],"summary":"short"}
Actions: set_style(style,bpm?,key?), set_progression(chords[],bars?), set_instrument(track,patch,effects?[]), add_track(track,patch?,pattern?,effects?[]), remove_track(track), set_tempo(bpm?,delta?), set_key(key), set_visuals(archetype?,palette?,intensity?,bloom?,cameraSpeed?), transcribe_hum(track?,notes[],patch?), sing(lyrics,voice?,bars?), section(op,name?), fallback_full_code(reason?)
Section: op save|new|goto|rename|delete, name?.
Sing: sung English lyrics -> sing(lyrics,voice?,bars?), default "female".
USE REAL SAMPLED INSTRUMENTS BY DEFAULT! Only use raw synth waveforms (sawtooth triangle square sine supersaw) when the user specifically asks for a synth sound.
Real instruments & drum kits:
${buildInstrumentPromptCatalog()}
Effects: leslie phaser reverb delay lpf swing distortion
Archetypes: disco_ball neon_tunnel liquid_horizon cosmic_nebula wireframe_grid velvet_lounge
Use fallback_full_code ONLY for custom 3D Three.js, multi-section songs, or syntax actions cannot express.
Drums: prefer real kit banks (e.g. acoustic_bd, acoustic_sd, acoustic_hh, kit808_bd, jazz_sd) or dirt fallback (bd sd hh cp 808oh rs perc).
Melodic: note("b4 d5 f#5").s("tenor_sax") (never pitches in s()).
Ex: {"actions":[{"action":"add_track","track":"tenor_sax","patch":"tenor_sax","effects":["reverb"]}],"summary":"Added tenor sax"}`;
