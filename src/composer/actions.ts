import type { GeminiLiveCodeResponse, SceneArchetype, SessionState, VisualConfig } from "../types/session";

// ─── StudioRig ────────────────────────────────────────────────────────────────

export type TrackName =
  | "drums" | "snare" | "hats" | "bass" | "chords" | "organ"
  | "tambourine" | "arp" | "lead" | "topline";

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
    style: "nu-disco",
    key: "D minor",
    bpm: 122,
    chords: ["Dm7", "G9", "Cmaj7", "Am7"],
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

function presetToResponse(key: string, text: string): { response: GeminiLiveCodeResponse; newRig: StudioRig } {
  const p = GENRE_PRESETS[key]!;
  const strudelCode = compileRigToStrudel(p.rig);
  return {
    response: {
      transcript: text,
    intent: p.intent,
    genre: p.rig.style,
    key: p.rig.key,
    bpm: p.rig.bpm,
    strudelCode,
      visuals: p.visuals,
    },
    newRig: { ...p.rig, tracks: { ...p.rig.tracks }, chords: [...p.rig.chords] },
  };
}

// ─── Compile StudioRig → Strudel code ─────────────────────────────────────────

export function compileRigToStrudel(rig: StudioRig): string {
  if (rig.customCode) return rig.customCode;
  const parts: string[] = [];
  for (const pattern of Object.values(rig.tracks)) {
    if (pattern && pattern.trim()) parts.push(`  ${pattern.trim()}`);
  }
  if (parts.length === 0) return "";
  return `setcpm(${rig.bpm}/4)\nstack(\n${parts.join(",\n")}\n)`;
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

function normalizeTrackPattern(_track: string, pattern: string): string {
  const trimmed = pattern.trim();
  if (STRUDEL_EXPR_RE.test(trimmed)) return trimmed;
  // Bare mini-notation: wrap in s("...") — commas inside are valid parallel layers
  return `s("${trimmed.replace(/"/g, '\\"')}")`;
}

function organPattern(chords: string[], octave = 3): string {
  const voicing = chordsToStrudelPattern(chords, octave);
  return `${voicing}.s("triangle").struct("x ~ x ~").lpf(2200).lpq(2).room(0.6).delay(0.25).gain(0.42)`;
}

function bassPattern(key: string): string {
  const root = key.split(" ")[0]?.toLowerCase().replace("#", "#") ?? "c";
  return `note("${root}2 ~ ${root}2 ~ ${root}2 ~ ${root}2 ~").s("sawtooth").lpf(500).lpq(3).decay(0.2).sustain(0.35).gain(0.65)`;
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

  // ── Genre switches ──
  const genreKey = matchGenre(t);
  if (genreKey) return presetToResponse(genreKey, text);

  // ── Visual archetype switches ──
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

  // ── Layer removes ──
  const removeTrack = matchRemoveTrack(t);
  if (removeTrack) {
    const newTracks = { ...rig.tracks };
    delete newTracks[removeTrack];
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

  // ── Layer adds / changes ──
  const addResult = matchAddLayer(t, rig);
  if (addResult) return addResult;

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

function matchGenre(t: string): string | null {
  if (/\bnu[- ]?disco\b/.test(t) || /\bdisco\b/.test(t) || /\bfunk\b/.test(t)) return "disco";
  if (/\bdnb\b/.test(t) || /\bdrum.and.bass\b/.test(t) || /\bliquid.dnb\b/.test(t) || /\bliquid\b/.test(t)) return "dnb";
  if (/\bphonk\b/.test(t) || /\bmemphis\b/.test(t)) return "phonk";
  if (/\bdeep.house\b/.test(t) || /\bhouse\b/.test(t)) return "house";
  if (/\bsynthwave\b/.test(t) || /\b80s\b/.test(t) || /\bretro\b/.test(t)) return "synthwave";
  if (/\bambient\b/.test(t) || /\bcosmic.ambient\b/.test(t)) return "ambient";
  if (/\bafrobeats\b/.test(t) || /\bamapiano\b/.test(t) || /\bafro\b/.test(t)) return "afrobeats";
  return null;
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
  const m = t.match(/\b(?:remove|drop|cut)\s+(?:the\s+)?(tambourine|arp(?:eggiator)?|organ|bass|drums?|chords?|hats?|topline|lead|snare)\b/);
  if (!m) return null;
  const name = m[1]!;
  if (/arp/.test(name)) return "arp";
  if (/tambourine/.test(name)) return "tambourine";
  if (/drum/.test(name)) return "drums";
  if (/hat/.test(name)) return "hats";
  if (/snare/.test(name)) return "snare";
  return name;
}

function matchAddLayer(
  t: string,
  rig: StudioRig
): { response: GeminiLiveCodeResponse; newRig: StudioRig } | null {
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
  | { action: "fallback_full_code"; reason?: string };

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
          r = { ...preset.rig, tracks: { ...preset.rig.tracks } };
        } else {
          r.style = act.style;
        }
        if (act.bpm) r.bpm = Math.min(200, Math.max(60, act.bpm));
        if (act.key) r.key = act.key;
        intentParts.push(`style: ${act.style}`);
        break;
      }
      case "set_progression": {
        r.chords = act.chords;
        if (r.tracks.chords) {
          r.tracks.chords = `${chordsToStrudelPattern(act.chords)}.s("triangle").lpf(1800).room(0.5).delay(0.2).gain(0.44)`;
        }
        if (r.tracks.organ) {
          r.tracks.organ = organPattern(act.chords);
        }
        intentParts.push(`chords: ${act.chords.join(" ")}`);
        break;
      }
      case "set_instrument": {
        r.tracks[act.track] = buildInstrumentPattern(act.track, act.patch, act.effects, r);
        intentParts.push(`${act.track}: ${act.patch}`);
        break;
      }
      case "add_track": {
        const rawPat = act.pattern;
        const pattern = rawPat
          ? normalizeTrackPattern(act.track, rawPat)
          : buildInstrumentPattern(act.track, act.patch ?? "sawtooth", act.effects, r);
        r.tracks[act.track] = pattern;
        intentParts.push(`+${act.track}`);
        break;
      }
      case "remove_track": {
        delete r.tracks[act.track];
        intentParts.push(`-${act.track}`);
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
    return buildDrumPattern(track, patch, effects);
  }

  const fx = effects ?? [];
  let base: string;

  switch (patch.toLowerCase()) {
    case "tambourine":
    case "shaker":
      base = `s("perc*8").swing(4).gain(0.42)`;
      break;
    case "organ":
      base = `${chordsToStrudelPattern(rig.chords)}.s("triangle").struct("x ~ x ~").lpf(2200).lpq(2)`;
      break;
    case "rhodes":
      base = `${chordsToStrudelPattern(rig.chords)}.s("rhodey").lpf(2000).room(0.4).gain(0.44)`;
      break;
    case "piano":
      base = `${chordsToStrudelPattern(rig.chords)}.s("piano").lpf(3000).room(0.35).gain(0.42)`;
      break;
    case "bass":
      base = bassPattern(rig.key);
      break;
    case "pad":
      base = `${chordsToStrudelPattern(rig.chords)}.s("supersaw").lpf(800).room(0.7).delay(0.4).gain(0.38)`;
      break;
    case "sax":
      base = `${chordsToStrudelPattern(rig.chords)}.s("sax").room(0.5).gain(0.45)`;
      break;
    case "guitar":
      base = `${chordsToStrudelPattern(rig.chords)}.s("guitar").lpf(2400).room(0.3).gain(0.42)`;
      break;
    default:
      base = `${chordsToStrudelPattern(rig.chords)}.s("${patch}").lpf(2000).room(0.45).gain(0.42)`;
  }

  if (fx.includes("leslie") || fx.includes("phaser")) base += ".lpq(3).delay(0.12)";
  if (fx.includes("reverb")) base += ".room(0.65)";
  if (fx.includes("delay")) base += ".delay(0.3)";
  if (fx.includes("lpf") || fx.includes("filter")) base += ".lpf(1200)";
  if (fx.includes("swing")) base += ".swing(4)";
  if (fx.includes("distortion")) base += ".distort(0.4)";

  return base;
}

// ─── COMPACT_ACTION_SYSTEM_PROMPT ─────────────────────────────────────────────

export const COMPACT_ACTION_SYSTEM_PROMPT = "Live music studio JSON controller. Return ONLY: {\"actions\":[...],\"summary\":\"short\"}\nActions: set_style(style,bpm?,key?), set_progression(chords[],bars?), set_instrument(track,patch,effects?[]), add_track(track,patch?,pattern?,effects?[]), remove_track(track), set_tempo(bpm?,delta?), set_key(key), set_visuals(archetype?,palette?,intensity?,bloom?,cameraSpeed?), transcribe_hum(track?,notes[],patch?), fallback_full_code(reason?)\nPatches: sawtooth triangle square sine supersaw organ rhodes piano guitar bass pad sax tambourine shaker\nEffects: leslie phaser reverb delay lpf swing distortion\nArchetypes: disco_ball neon_tunnel liquid_horizon cosmic_nebula wireframe_grid velvet_lounge\nUse fallback_full_code ONLY for custom 3D Three.js geometry, full multi-section songs, or custom Strudel syntax actions cannot express.\nDrum add_track: set pattern to full Strudel expr: s(\"bd*4\") kick, s(\"~ sd ~ sd\") snare, s(\"hh*8\") hats, s(\"~ cp ~ cp\") clap. Use 808oh not oh, rs not rim.\nExample: {\"actions\":[{\"action\":\"add_track\",\"track\":\"tambourine\",\"patch\":\"tambourine\",\"effects\":[\"swing\"]}],\"summary\":\"Added tambourine\"}";
