import { BASSES_INSTRUMENTS } from "./basses";
import { BRASS_INSTRUMENTS } from "./brass";
import { DRUM_KITS, DRUMS_INSTRUMENTS } from "./drums";
import { GUITARS_INSTRUMENTS } from "./guitars";
import { KEYS_INSTRUMENTS } from "./keys";
import { MALLETS_WORLD_INSTRUMENTS } from "./mallets-world";
import { STRINGS_INSTRUMENTS } from "./strings";
import { SYNTHS_CHOIR_INSTRUMENTS } from "./synths-choir";
import type { DrumKitDefinition, InstrumentDefinition } from "./types";
import { WOODWINDS_INSTRUMENTS } from "./woodwinds";

export const DRUM_KIT_CATALOG: readonly DrumKitDefinition[] = DRUM_KITS;

export const INSTRUMENT_CATALOG: readonly InstrumentDefinition[] = [
  ...KEYS_INSTRUMENTS,
  ...GUITARS_INSTRUMENTS,
  ...BASSES_INSTRUMENTS,
  ...WOODWINDS_INSTRUMENTS,
  ...BRASS_INSTRUMENTS,
  ...STRINGS_INSTRUMENTS,
  ...MALLETS_WORLD_INSTRUMENTS,
  ...DRUMS_INSTRUMENTS,
  ...SYNTHS_CHOIR_INSTRUMENTS,
];
