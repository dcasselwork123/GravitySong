export type InstrumentFamily =
  | "keys"
  | "guitars"
  | "basses"
  | "woodwinds"
  | "brass"
  | "strings"
  | "mallets-world"
  | "drums"
  | "synths-choir";

export interface InstrumentDefaults {
  gain?: number;
  attack?: number;
  release?: number;
  room?: number;
  roomsize?: number;
  lpf?: number;
  hpf?: number;
  clip?: number;
  pan?: number;
  humanizeVelocity?: number;
  humanizeTiming?: number;
}

export interface InstrumentDefinition {
  id: string; // Strudel sound bank name (snake_case, unique across registry)
  name: string; // Human display name, e.g. "Tenor Saxophone"
  family: InstrumentFamily;
  sampleMapUrl?: string; // e.g. "/samples/lib/woodwinds/strudel.json"
  synonyms: string[]; // lowercase natural-language names & aliases
  midiRange: [number, number]; // [minMidi, maxMidi]
  isPercussion?: boolean;
  synthFallback?: string; // only for pure synth presets
  defaults: InstrumentDefaults;
  articulations?: Record<string, Partial<InstrumentDefaults> & { bankId?: string }>;
  description?: string;
}

export interface DrumKitDefinition {
  id: string;
  name: string;
  synonyms: string[];
  sampleMapUrl: string;
  pieces: Record<string, string>; // canonical piece (bd, sd, hh, oh, cp, rs, cr, rd, lt, mt, ht, perc) -> bank id
}
