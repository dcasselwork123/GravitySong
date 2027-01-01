const MIDI_STEP = "(?:~|\\d{1,3}|\\[\\d{1,3}(?:,\\d{1,3})*\\])(?:@\\d{1,3})?";
const SLOW_SUFFIX = "(?:\\.slow\\([1-8]\\))?";
const MIDI_CLIP_RE = new RegExp(
  `^note\\("${MIDI_STEP}(?: ${MIDI_STEP})*"\\)\\.s\\("sawtooth"\\)\\.gain\\(0\\.24\\)${SLOW_SUFFIX}$`
);

const NOTE_STEP = "(?:~|[a-g](?:#|b)?-?\\d)(?:@\\d{1,3})?";
const PHONE_HUM_CLIP_RE = new RegExp(
  `^note\\("${NOTE_STEP}(?: ${NOTE_STEP})*"\\)\\.s\\("sawtooth"\\)\\.lpf\\(1800\\)\\.room\\(0\\.28\\)\\.gain\\(0\\.68\\)${SLOW_SUFFIX}$`
);

const DRUM_STEP = "(?:bd|sd|hh|~)";
const DRUM_LAYER = `s\\("${DRUM_STEP}(?: ${DRUM_STEP})*"\\)`;
const BEATBOX_CLIP_RE = new RegExp(
  `^stack\\(${DRUM_LAYER}, ${DRUM_LAYER}, ${DRUM_LAYER}\\)\\.gain\\(0\\.7[25]\\)${SLOW_SUFFIX}$`
);

/**
 * Allowlist validator for perform/MIDI/phone clips before interpolation into Strudel code.
 * Accepts ONLY the exact shapes emitted by midiClip(), performCapture.ts, and scripts/analyze-perform.py.
 */
export function isValidPerformClip(clip: string): boolean {
  if (typeof clip !== "string" || clip.length === 0 || clip.length > 4096) return false;
  return MIDI_CLIP_RE.test(clip) || PHONE_HUM_CLIP_RE.test(clip) || BEATBOX_CLIP_RE.test(clip);
}
