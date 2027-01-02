import { isValidPerformClip } from "../audio/clipValidator";
import {
  applyInstrument,
  buildInstrumentChain,
  clampNotePatternToInstrument,
  getInstrument,
  resolveInstrument,
  resolveInstrumentExact,
  stripTone,
} from "../audio/instruments";
import type { InstrumentDefinition } from "../audio/instruments/types";
import type { GeminiLiveCodeResponse } from "../types/session";
import type { StudioRig } from "./actions";

export const RECORDED_TRACK_NAMES = ["vocal", "melody", "beatbox"] as const;
export type SungTrackName = `sung-${number}`;
export type RecordedTrackName = (typeof RECORDED_TRACK_NAMES)[number] | SungTrackName;

const SUNG_TRACK_NAME_RE = /^sung-\d+$/;

export function isSungTrackName(name: string): name is SungTrackName {
  return SUNG_TRACK_NAME_RE.test(name);
}

export const RECORDED_INSTRUMENTS = ["synth", "bass", "sax", "keys", "gtr"] as const;
export type ClassicRecordedInstrument = (typeof RECORDED_INSTRUMENTS)[number];
export type RecordedInstrument = ClassicRecordedInstrument | (string & {});

export type VocalPitchMode = "original" | "deeper" | "higher";

export const CLASSIC_RECORDED_INSTRUMENT_MAP: Record<ClassicRecordedInstrument, string> = {
  synth: "synth_lead",
  bass: "electric_bass",
  sax: "tenor_sax",
  keys: "grand_piano",
  gtr: "clean_guitar",
};

export const RECORDED_INSTRUMENT_LABELS: Record<ClassicRecordedInstrument, string> = {
  synth: "Synth",
  bass: "Bass",
  sax: "Sax",
  keys: "Keys",
  gtr: "Guitar",
};

export function isRecordedTrackName(name: string): name is RecordedTrackName {
  return (RECORDED_TRACK_NAMES as readonly string[]).includes(name) || isSungTrackName(name);
}

/**
 * Returns the human-friendly `// @layer <name>` label for a recorded track key.
 */
export function recordedTrackLayerName(name: RecordedTrackName): string {
  if (name === "vocal") return "vocal take 1";
  if (name === "melody") return "instrument take 1";
  if (name === "beatbox") return "drum take 1";
  if (isSungTrackName(name)) {
    const num = Number(name.slice(5));
    return Number.isFinite(num) && num > 1 ? `vocals ${num}` : "vocals";
  }
  return name;
}

export function resolveRecordedInstrument(value: string): InstrumentDefinition | null {
  const key = value.trim().toLowerCase();
  if (!key) return null;
  const mappedId = (CLASSIC_RECORDED_INSTRUMENT_MAP as Record<string, string | undefined>)[key];
  if (mappedId) return getInstrument(mappedId);
  const direct = getInstrument(key) ?? resolveInstrumentExact(key);
  return direct && direct.family !== "drums" ? direct : null;
}

export function isRecordedInstrument(value: string): value is RecordedInstrument {
  return (RECORDED_INSTRUMENTS as readonly string[]).includes(value) || resolveRecordedInstrument(value) !== null;
}

/**
 * Computes whole-bar loop length from take duration and BPM (minimum 1 bar, max 32).
 */
export function computeWholeBars(durationSec: number, bpm: number): number {
  const safeBpm = Number.isFinite(bpm) && bpm > 0 ? Math.min(220, Math.max(40, bpm)) : 122;
  const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 1;
  const barSec = 240 / safeBpm;
  return Math.max(1, Math.min(32, Math.round(safeDur / barSec)));
}

/**
 * Builds a looping Strudel vocal layer matched to whole bars.
 */
export function buildVocalTrackPattern(
  index: number,
  durationSec: number,
  bpm: number,
  pitch: VocalPitchMode = "original"
): { pattern: string; bars: number } {
  const safeIdx = Math.max(0, Math.floor(Number.isFinite(index) ? index : 0));
  const bars = computeWholeBars(durationSec, bpm);
  const speedPart =
    pitch === "deeper" ? ".speed(0.85)" : pitch === "higher" ? ".speed(1.18)" : "";
  const pattern = `s("vocal:${safeIdx}").loopAt(${bars})${speedPart}.hpf(180).room(0.35).gain(0.85)`;
  return { pattern, bars };
}

/**
 * Builds a looping Strudel pattern for a locally synthesized SoulX-Singer vocal track.
 */
export function buildSungTrackPattern(index: number, bars: number): string {
  const safeIdx = Math.max(0, Math.floor(Number.isFinite(index) ? index : 0));
  const safeBars = Math.min(8, Math.max(1, Math.round(Number.isFinite(bars) ? bars : 1)));
  return `s("sung:${safeIdx}").loopAt(${safeBars}).gain(0.95).room(0.2)`;
}

/**
 * Returns true when the current Strudel code & rig represent a blank canvas with no active layers.
 */
export function isBlankSongCanvas(code: string, trackCount = 0): boolean {
  if (trackCount > 0) return false;
  const stripped = code
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\bset(?:cpm|cps)\s*\([^)]*\)\s*;?/gi, "")
    .replace(/\bsilence\s*;?/gi, "")
    .trim();
  return stripped.length === 0;
}

/**
 * Maps a validated hum/MIDI note clip to a named melody track using real sampled instruments.
 */
export function buildInstrumentTrackPattern(
  clip: string,
  instrument: RecordedInstrument = "synth"
): string {
  if (!isValidPerformClip(clip)) return "";
  const m = clip.match(/^note\("([^"]+)"\)/);
  if (!m) return "";
  const notes = m[1]!;
  const slowMatch = clip.match(/\.slow\(([1-8])\)$/);
  const slowBars = slowMatch ? Number(slowMatch[1]) : 1;
  const slowPart = slowBars > 1 ? `.slow(${slowBars})` : "";
  const inst = resolveRecordedInstrument(instrument) ?? getInstrument("synth_lead");
  if (inst) {
    const clamped = clampNotePatternToInstrument(notes, inst);
    return `note("${clamped}")${buildInstrumentChain(inst)}${slowPart}`;
  }
  return `note("${notes}").s("synth_lead").room(0.3).gain(0.62)${slowPart}`;
}

/**
 * Validates and returns a beatbox drum pattern for the named "beatbox" track.
 */
export function buildBeatboxTrackPattern(clip: string): string {
  if (!isValidPerformClip(clip)) return "";
  const trimmed = clip.trim();
  if (!trimmed.startsWith("stack(s(")) return "";
  return trimmed;
}

// ─── Marked Block Helpers (// disco-rec:<name> begin ... end) ─────────────────

function markerBlockRegex(name?: RecordedTrackName): RegExp {
  const group = name ? name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : "(vocal|melody|beatbox|sung-\\d+)";
  return new RegExp(
    `([ \\t]*)\\/\\/\\s*disco-rec:${group}\\s+begin\\r?\\n([\\s\\S]*?)\\r?\\n[ \\t]*\\/\\/\\s*disco-rec:${
      name ? name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : "\\2"
    }\\s+end`,
    "g"
  );
}

function unwrapMarkedBody(body: string): string {
  const trimmed = body.trim().replace(/,\s*$/, "").trim();
  const allMatch = trimmed.match(/^all\(\s*p\s*=>\s*stack\(\s*p\s*,\s*([\s\S]+)\)\s*\)$/);
  return allMatch ? allMatch[1]!.trim() : trimmed;
}

/**
 * Detects all marked recorded tracks present in a Strudel code string.
 */
export function extractMarkedRecordedTracks(
  code: string
): Partial<Record<RecordedTrackName, string>> {
  const out: Partial<Record<RecordedTrackName, string>> = {};
  if (!code) return out;
  const re = markerBlockRegex();
  let match: RegExpExecArray | null;
  while ((match = re.exec(code)) !== null) {
    const name = match[2] as RecordedTrackName;
    const body = match[3] ?? "";
    const expr = unwrapMarkedBody(body);
    if (expr) out[name] = expr;
  }
  return out;
}

/**
 * Inserts or updates a marked recorded track block in arbitrary Strudel code.
 */
export function upsertMarkedRecordedTrack(
  code: string,
  name: RecordedTrackName,
  pattern: string,
  bpm: number
): string {
  const re = markerBlockRegex(name);
  if (re.test(code)) {
    return code.replace(markerBlockRegex(name), (_full, indent: string, body: string) => {
      const trimmedBody = body.trim();
      const isAllWrapped = /^all\(\s*p\s*=>\s*stack\(\s*p\s*,/.test(trimmedBody);
      const hasTrailingComma = /,\s*$/.test(trimmedBody);
      const nextLine = isAllWrapped
        ? `${indent}all(p => stack(p, ${pattern}))`
        : `${indent}${pattern}${hasTrailingComma ? "," : ""}`;
      return `${indent}// disco-rec:${name} begin\n${nextLine}\n${indent}// disco-rec:${name} end`;
    });
  }

  const trimmed = code.trim();
  const layerHeader = `// @layer ${recordedTrackLayerName(name)}`;
  if (!trimmed) {
    return `setcpm(${bpm}/4)\n${layerHeader}\n// disco-rec:${name} begin\n${pattern}\n// disco-rec:${name} end`;
  }

  const block = `${layerHeader}\n// disco-rec:${name} begin\nall(p => stack(p, ${pattern}))\n// disco-rec:${name} end`;
  const setcpmMatch = trimmed.match(/^set(?:cpm|cps)\s*\([^)]*\)\s*;?\s*/i);
  if (setcpmMatch) {
    const header = setcpmMatch[0].trimEnd();
    const rest = trimmed.slice(setcpmMatch[0].length).trimStart();
    return rest
      ? `${header}\n${block}\n${rest}`
      : `${header}\n${layerHeader}\n// disco-rec:${name} begin\n${pattern}\n// disco-rec:${name} end`;
  }
  return `${block}\n${trimmed}`;
}

/**
 * Removes a marked recorded track block from Strudel code and tidies up syntax.
 */
export function removeMarkedRecordedTrack(code: string, name: RecordedTrackName): string {
  if (!code) return "";
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const removeRe = new RegExp(
    `(?:[ \\t]*\\/\\/\\s*@layer[^\\r\\n]*\\r?\\n)?[ \\t]*\\/\\/\\s*disco-rec:${escaped}\\s+begin\\r?\\n[\\s\\S]*?\\r?\\n[ \\t]*\\/\\/\\s*disco-rec:${escaped}\\s+end\\r?\\n?`,
    "g"
  );
  let next = code.replace(removeRe, "");
  // Clean up dangling comma before closing paren of stack(...)
  next = next.replace(/,(\s*\))/g, "$1");
  // Remove empty stack()
  next = next.replace(/\bstack\(\s*\)/g, "");
  next = next.replace(/\n{3,}/g, "\n\n").trim();
  // If only setcpm(...) remains with no playable pattern, return empty string
  if (/^set(?:cpm|cps)\s*\([^)]*\)$/i.test(next)) {
    return "";
  }
  return next;
}

/**
 * Adds or replaces a recorded track in StudioRig (works in both rig mode and customCode mode).
 */
export function addRecordedTrackToRig(
  rig: StudioRig,
  name: RecordedTrackName,
  pattern: string
): StudioRig {
  const nextTracks = { ...rig.tracks, [name]: pattern };
  if (rig.customCode) {
    return {
      ...rig,
      tracks: nextTracks,
      customCode: upsertMarkedRecordedTrack(rig.customCode, name, pattern, rig.bpm),
    };
  }
  return {
    ...rig,
    tracks: nextTracks,
  };
}

/**
 * Removes a recorded track from StudioRig (works in both rig mode and customCode mode).
 */
export function removeRecordedTrackFromRig(rig: StudioRig, name: RecordedTrackName): StudioRig {
  const nextTracks = { ...rig.tracks };
  delete nextTracks[name];
  if (rig.customCode) {
    const nextCode = removeMarkedRecordedTrack(rig.customCode, name);
    return {
      ...rig,
      tracks: nextTracks,
      customCode: nextCode || undefined,
    };
  }
  return {
    ...rig,
    tracks: nextTracks,
  };
}

// ─── Full-Code AI Response Preservation ───────────────────────────────────────

function promptAsksToRemoveTrack(prompt: string, name: RecordedTrackName): boolean {
  const t = prompt.toLowerCase();
  if (/\b(?:clear|reset|blank\s+canvas|start\s+over)\b/.test(t)) return true;
  const removeVerb = /\b(?:remove|drop|cut|delete|mute|kill|stop|get\s+rid\s+of|no\s+more|without)\b/.test(t);
  if (!removeVerb) return false;
  if (name === "vocal" || isSungTrackName(name)) return /\b(?:vocals?|voice|singing|sung|singer)\b/.test(t);
  if (name === "melody") return /\b(?:melody|hum(?:med)?|recorded\s+instrument)\b/.test(t);
  if (name === "beatbox") return /\b(?:beatbox|recorded\s+drums?)\b/.test(t);
  return false;
}

/**
 * Re-attaches marked recorded tracks if a full-code AI response accidentally dropped them
 * and the user did not ask to remove them or clear the session.
 */
export function preserveRecordedTracksInResponse(
  prevCode: string,
  prevRig: StudioRig,
  response: GeminiLiveCodeResponse,
  userPrompt: string
): GeminiLiveCodeResponse {
  if (response.intent.action === "compose.clear") return response;
  if (!response.strudelCode || !response.strudelCode.trim()) return response;

  const existing: Partial<Record<RecordedTrackName, string>> = {
    ...extractMarkedRecordedTracks(prevCode),
  };
  for (const [name, pat] of Object.entries(prevRig.tracks)) {
    if (pat && isRecordedTrackName(name) && !existing[name]) {
      existing[name] = pat;
    }
  }

  const presentNames = Object.keys(existing) as RecordedTrackName[];
  if (presentNames.length === 0) return response;

  const alreadyMarked = extractMarkedRecordedTracks(response.strudelCode);
  let nextCode = response.strudelCode;
  let preservedVocal = false;

  for (const name of presentNames) {
    const pattern = existing[name];
    if (!pattern) continue;
    if (alreadyMarked[name]) continue;
    if (promptAsksToRemoveTrack(userPrompt, name)) continue;
    // If AI kept vocal:N or sung:N inline without markers, don't duplicate it
    if (name === "vocal" && /\bvocal:\d+\b/.test(nextCode)) continue;
    if (isSungTrackName(name) && /\bsung:\d+\b/.test(nextCode)) continue;
    nextCode = upsertMarkedRecordedTrack(nextCode, name, pattern, response.bpm ?? prevRig.bpm);
    if (name === "vocal" || isSungTrackName(name)) preservedVocal = true;
  }

  if (nextCode === response.strudelCode) return response;

  const nextSampleUrls =
    preservedVocal && Array.isArray(response.sampleUrls)
      ? Array.from(new Set([...response.sampleUrls, "/samples/vocals/strudel.json"]))
      : response.sampleUrls;

  return {
    ...response,
    strudelCode: nextCode,
    sampleUrls: nextSampleUrls,
  };
}

// ─── Local Follow-Up Edits (works in BOTH rig mode and customCode mode) ───────

function resolveRecordedTracksMap(rig: StudioRig): Partial<Record<RecordedTrackName, string>> {
  const fromCode = rig.customCode ? extractMarkedRecordedTracks(rig.customCode) : {};
  const merged: Partial<Record<RecordedTrackName, string>> = { ...fromCode };
  for (const [name, pat] of Object.entries(rig.tracks)) {
    if (pat && isRecordedTrackName(name) && !merged[name]) {
      merged[name] = pat;
    }
  }
  return merged;
}

function adjustPatternGain(pattern: string, factor: number): string {
  if (/\.gain\(\s*([0-9.]+)\s*\)/.test(pattern)) {
    return pattern.replace(/\.gain\(\s*([0-9.]+)\s*\)/, (_m, n: string) => {
      const next = Math.min(1.2, Math.max(0.1, parseFloat(n) * factor));
      return `.gain(${Number(next.toFixed(2))})`;
    });
  }
  return `${pattern}.gain(${factor < 1 ? 0.5 : 0.95})`;
}

function adjustPatternRoom(pattern: string, delta: number): string {
  if (/\.room\(\s*([0-9.]+)\s*\)/.test(pattern)) {
    return pattern.replace(/\.room\(\s*([0-9.]+)\s*\)/, (_m, n: string) => {
      const next = Math.min(0.95, Math.max(0, parseFloat(n) + delta));
      return `.room(${Number(next.toFixed(2))})`;
    });
  }
  return delta > 0 ? `${pattern}.room(0.55)` : pattern;
}

function adjustPatternDelay(pattern: string, delta: number): string {
  if (/\.delay\(\s*([0-9.]+)\s*\)/.test(pattern)) {
    return pattern.replace(/\.delay\(\s*([0-9.]+)\s*\)/, (_m, n: string) => {
      const next = Math.min(0.7, Math.max(0, parseFloat(n) + delta));
      return `.delay(${Number(next.toFixed(2))})`;
    });
  }
  return delta > 0 ? `${pattern}.delay(0.3)` : pattern;
}

const RAW_WAVEFORM_ALIASES = new Set(["sawtooth", "triangle", "square", "sine", "supersaw"]);

function resolveMelodyTargetSound(targetKey: string): { inst?: InstrumentDefinition; rawWave?: string; label: string } | null {
  const key = targetKey.trim().toLowerCase();
  if (!key) return null;
  if (key === "saw") return { rawWave: "sawtooth", label: "sawtooth" };
  if (RAW_WAVEFORM_ALIASES.has(key)) return { rawWave: key, label: key };
  const inst = resolveRecordedInstrument(key) ?? resolveInstrument(key);
  if (inst && inst.family !== "drums") {
    return { inst, label: inst.name };
  }
  return null;
}

function changePatternSound(pattern: string, targetKey: string): { pattern: string; label: string } | null {
  const target = resolveMelodyTargetSound(targetKey);
  if (!target) return null;
  if (target.inst) {
    const slowMatch = pattern.match(/\.slow\(([1-8])\)/);
    const withoutSlow = slowMatch ? pattern.replace(/\.slow\([1-8]\)/g, "") : pattern;
    const base = applyInstrument(stripTone(withoutSlow), target.inst);
    return { pattern: slowMatch ? `${base}${slowMatch[0]}` : base, label: target.label };
  }
  const next = /\.(?:s|sound)\(\s*(["'`])[^"'`]+\1\s*\)/.test(pattern)
    ? pattern.replace(/\.(?:s|sound)\(\s*(["'`])[^"'`]+\1\s*\)/, `.s("${target.rawWave}")`)
    : `${pattern}.s("${target.rawWave}")`;
  return { pattern: next, label: target.label };
}

function findLatestSungTrack(
  active: Partial<Record<RecordedTrackName, string>>
): SungTrackName | null {
  const sungNames = Object.keys(active)
    .filter((k): k is SungTrackName => isSungTrackName(k))
    .sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)));
  return sungNames.length > 0 ? sungNames[sungNames.length - 1]! : null;
}

function detectTargetTrack(
  t: string,
  active: Partial<Record<RecordedTrackName, string>>
): RecordedTrackName | null {
  const latestSung = findLatestSungTrack(active);
  if (latestSung && /\b(?:singing|sung|singer)\b/.test(t)) return latestSung;
  if (active.vocal && /\b(?:vocals?|voice|singing)\b/.test(t)) return "vocal";
  if (latestSung && /\b(?:vocals?|voice)\b/.test(t)) return latestSung;
  if (active.melody && /\b(?:melody|hum(?:med)?|recorded\s+instrument|instrument)\b/.test(t)) return "melody";
  if (active.beatbox && /\b(?:beatbox|recorded\s+drums?)\b/.test(t)) return "beatbox";
  return null;
}

/**
 * Handles local follow-up edits for recorded tracks ("remove the vocal", "make the vocal quieter",
 * "add reverb to the vocal", "make it a sax", "make the melody a sax", etc.) BEFORE any AI call,
 * working identically in both rig mode and customCode mode.
 */
export function tryRecordedTrackEdit(
  text: string,
  rig: StudioRig,
  compileRig: (r: StudioRig) => string
): { response: GeminiLiveCodeResponse; newRig: StudioRig } | null {
  const active = resolveRecordedTracksMap(rig);
  if (Object.keys(active).length === 0) return null;

  const t = text.trim().toLowerCase().replace(/[.!?]+$/, "");
  if (/\sand\s/.test(t.replace(/\bdrum\s+and\s+bass\b/g, ""))) return null;

  const target = detectTargetTrack(t, active);

  // 1. Remove recorded track
  if (target && /\b(?:remove|drop|cut|delete|get\s+rid\s+of)\b/.test(t)) {
    const newRig = removeRecordedTrackFromRig(rig, target);
    const strudelCode = compileRig(newRig);
    return {
      response: {
        transcript: text,
        intent: { action: "compose.remove_track", detail: `Removed ${target}` },
        strudelCode,
        bpm: newRig.bpm,
        key: newRig.key,
      },
      newRig,
    };
  }

  // 2. Change instrument sound on melody ("make it a sax", "make the melody a cello", "change melody to guitar")
  if (active.melody) {
    const soundMatch = t.match(
      /\b(?:make|change|switch|turn)\s+(?:it|that|the\s+melody|melody|the\s+hum|hum|the\s+instrument|instrument)\s+(?:to\s+|into\s+)?(?:a\s+|an\s+)?([a-z0-9][a-z0-9\s-]{0,36})$/
    );
    if (soundMatch) {
      const soundKey = soundMatch[1]!.trim();
      const changed = changePatternSound(active.melody, soundKey);
      if (changed) {
        const newRig = addRecordedTrackToRig(rig, "melody", changed.pattern);
        return {
          response: {
            transcript: text,
            intent: { action: "compose.set_instrument", detail: `Changed melody to ${changed.label}` },
            strudelCode: compileRig(newRig),
            bpm: newRig.bpm,
            key: newRig.key,
          },
          newRig,
        };
      }
    }
  }

  if (!target) return null;
  const currentPattern = active[target]!;

  // 3. Volume: quieter / softer / turn down
  if (/\b(?:quieter|softer|lower|turn\s+down|reduce\s+volume|less\s+volume)\b/.test(t)) {
    const updated = adjustPatternGain(currentPattern, 0.7);
    const newRig = addRecordedTrackToRig(rig, target, updated);
    return {
      response: {
        transcript: text,
        intent: { action: "compose.fx", detail: `Turned ${target} down` },
        strudelCode: compileRig(newRig),
        bpm: newRig.bpm,
        key: newRig.key,
      },
      newRig,
    };
  }

  // 4. Volume: louder / boost / turn up
  if (/\b(?:louder|boost|turn\s+up|more\s+volume|raise)\b/.test(t)) {
    const updated = adjustPatternGain(currentPattern, 1.3);
    const newRig = addRecordedTrackToRig(rig, target, updated);
    return {
      response: {
        transcript: text,
        intent: { action: "compose.fx", detail: `Turned ${target} up` },
        strudelCode: compileRig(newRig),
        bpm: newRig.bpm,
        key: newRig.key,
      },
      newRig,
    };
  }

  // 5. Reverb
  if (/\b(?:reverb|room)\b/.test(t)) {
    const less = /\b(?:less|remove|dry|no|reduce)\b/.test(t);
    const updated = adjustPatternRoom(currentPattern, less ? -0.25 : 0.25);
    const newRig = addRecordedTrackToRig(rig, target, updated);
    return {
      response: {
        transcript: text,
        intent: { action: "compose.fx", detail: less ? `Less reverb on ${target}` : `Added reverb to ${target}` },
        strudelCode: compileRig(newRig),
        bpm: newRig.bpm,
        key: newRig.key,
      },
      newRig,
    };
  }

  // 6. Delay / echo
  if (/\b(?:delay|echo)\b/.test(t)) {
    const less = /\b(?:less|remove|no|reduce)\b/.test(t);
    const updated = adjustPatternDelay(currentPattern, less ? -0.2 : 0.2);
    const newRig = addRecordedTrackToRig(rig, target, updated);
    return {
      response: {
        transcript: text,
        intent: { action: "compose.fx", detail: less ? `Less delay on ${target}` : `Added delay to ${target}` },
        strudelCode: compileRig(newRig),
        bpm: newRig.bpm,
        key: newRig.key,
      },
      newRig,
    };
  }

  return null;
}
