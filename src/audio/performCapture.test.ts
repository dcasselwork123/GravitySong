import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  analyzeBeatboxTake,
  analyzeHumBuffer,
  analyzeHumTake,
  classifyBeat,
  estimateBpmFromOnsets,
  estimateGlobalTuningOffset,
  resolveMelodyPitches,
  snapBarsToPowerOfTwo,
} from "./performCapture";
import { isValidPerformClip } from "./clipValidator";
import { buildBeatboxTrackPattern, buildInstrumentTrackPattern, isBlankSongCanvas } from "../composer/recordedTracks";
import { DRUM_KITS } from "./instruments";
import { swapKitSounds } from "../composer/instrumentCommands";
import { encodeMonoWav } from "../remote/wavEncoder";

const SR = 48000;

function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

interface SynthNoteSpec {
  midi: number;
  startSec: number;
  durationSec: number;
  amp?: number;
}

/**
 * Synthesizes 48 kHz mono audio with fundamental + 2nd harmonic sine tones
 * and smooth 4ms attack/release ramps.
 */
function synthNotes(notes: SynthNoteSpec[], totalSec: number, sr = SR): Float32Array {
  const buf = new Float32Array(Math.ceil(totalSec * sr));
  const rampSamples = Math.max(1, Math.round(sr * 0.004));
  for (const n of notes) {
    const hz = midiToHz(n.midi);
    const amp = n.amp ?? 0.35;
    const i0 = Math.max(0, Math.round(n.startSec * sr));
    const len = Math.max(1, Math.round(n.durationSec * sr));
    const i1 = Math.min(buf.length, i0 + len);
    for (let i = i0; i < i1; i++) {
      const local = i - i0;
      const fromEnd = i1 - 1 - i;
      const env = Math.min(1, local / rampSamples, fromEnd / rampSamples);
      const t = local / sr;
      buf[i]! += amp * env * (Math.sin(2 * Math.PI * hz * t) + 0.25 * Math.sin(2 * Math.PI * 2 * hz * t));
    }
  }
  return buf;
}

const PRIVATE_VOICE_DIR = resolve(__dirname, "../../test-fixtures-private");
const TRACKED_FIXTURE_DIR = resolve(__dirname, "fixtures");

/** Prefer the gitignored private folder; fall back to src/audio/fixtures if a local copy is still there. */
function voiceFixturePath(filename: string): string | null {
  for (const dir of [PRIVATE_VOICE_DIR, TRACKED_FIXTURE_DIR]) {
    const p = resolve(dir, filename);
    if (existsSync(p)) return p;
  }
  return null;
}

function hasVoiceFixture(filename: string): boolean {
  return voiceFixturePath(filename) !== null;
}

const SANDMAN_FIXTURES = [
  "voice-sandman-take1.wav",
  "voice-sandman-take2.wav",
  "voice-sandman-take3.wav",
] as const;

/** Decodes a 16-bit PCM WAV file and returns its left channel normalized to [-1, 1]. */
function loadWavLeftChannel(filename: string): { samples: Float32Array; sampleRate: number } {
  const path = voiceFixturePath(filename);
  if (!path) throw new Error("Missing voice fixture " + filename);
  const buf = readFileSync(path);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let sampleRate = 48000;
  let numChannels = 1;
  let dataOffset = 44;
  let dataSize = buf.byteLength - 44;

  let offset = 12;
  while (offset + 8 <= buf.byteLength) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = view.getUint32(offset + 4, true);
    if (id === "fmt ") {
      numChannels = view.getUint16(offset + 10, true);
      sampleRate = view.getUint32(offset + 12, true);
    } else if (id === "data") {
      dataOffset = offset + 8;
      dataSize = size;
      break;
    }
    offset += 8 + size + (size % 2);
  }

  const totalFrames = Math.floor(dataSize / (2 * numChannels));
  const samples = new Float32Array(totalFrames);
  for (let i = 0; i < totalFrames; i++) {
    samples[i] = view.getInt16(dataOffset + i * 2 * numChannels, true) / 32768;
  }
  return { samples, sampleRate };
}

/** Parses non-rest note events with their 16th-step onset and duration from a Strudel `note("...")` clip. */
function extractNoteEvents(clip: string): Array<{ midi: number; startStep: number; durationSteps: number }> {
  const m = clip.match(/^note\("([^"]+)"\)/);
  if (!m) return [];
  const events: Array<{ midi: number; startStep: number; durationSteps: number }> = [];
  let step = 0;
  for (const tok of m[1]!.split(/\s+/).filter(Boolean)) {
    const wMatch = tok.match(/@(\d+)$/);
    const dur = wMatch ? Number(wMatch[1]) : 1;
    if (!tok.startsWith("~")) {
      events.push({ midi: Number(tok.split("@")[0]), startStep: step, durationSteps: dur });
    }
    step += dur;
  }
  return events;
}

/** Parses non-rest note tokens from a Strudel `note("...")` clip. */
function extractNoteTokens(clip: string): string[] {
  const m = clip.match(/^note\("([^"]+)"\)/);
  if (!m) return [];
  return m[1]!.split(/\s+/).filter((tok) => tok !== "~" && tok.length > 0);
}

/** Computes total Strudel mini-notation weight sum inside `note("...")`. */
function totalTokenWeight(clip: string): number {
  const m = clip.match(/^note\("([^"]+)"\)/);
  if (!m) return 0;
  return m[1]!.split(/\s+/).reduce((acc, tok) => {
    const w = tok.match(/@(\d+)$/);
    return acc + (w ? Number(w[1]) : 1);
  }, 0);
}

describe("performCapture hum/instrument transcription", () => {
  it("transcribes 8 eighth notes at 120 BPM into exactly 8 events without doubling", () => {
    // 120 BPM -> 1 bar = 2.0s, 1 eighth note = 0.25s (0.21s sounding + 0.04s gap)
    // Add leading & trailing silence to test trimming too
    const pitches = [60, 62, 64, 65, 67, 69, 71, 72]; // C major scale
    const specs: SynthNoteSpec[] = pitches.map((midi, i) => ({
      midi,
      startSec: 0.3 + i * 0.25,
      durationSec: 0.21,
    }));
    const audio = synthNotes(specs, 2.8);
    const clip = analyzeHumBuffer(audio, SR, 120, "C major");

    expect(isValidPerformClip(clip)).toBe(true);
    expect(clip).not.toContain(".slow(");
    const tokens = extractNoteTokens(clip);
    expect(tokens).toHaveLength(8);
    expect(tokens.map((t) => Number(t.split("@")[0]))).toEqual(pitches);
    expect(totalTokenWeight(clip)).toBe(16);
  });

  it("transcribes 4 eighth notes at 120 BPM into 4 events in a 1-bar pattern", () => {
    const pitches = [60, 64, 67, 72];
    const specs: SynthNoteSpec[] = pitches.map((midi, i) => ({
      midi,
      startSec: 0.2 + i * 0.25,
      durationSec: 0.21,
    }));
    const audio = synthNotes(specs, 1.6);
    const clip = analyzeHumBuffer(audio, SR, 120, "C major");

    expect(isValidPerformClip(clip)).toBe(true);
    expect(clip).not.toContain(".slow(");
    const tokens = extractNoteTokens(clip);
    expect(tokens).toHaveLength(4);
    expect(tokens.map((t) => Number(t.split("@")[0]))).toEqual(pitches);
    expect(totalTokenWeight(clip)).toBe(16);
  });

  it("merges held notes into single weighted events (e.g. @4, @6) instead of retriggering", () => {
    // At 120 BPM (1 step = 0.125s):
    // Note 1: 60 held for 0.72s (~6 steps -> 60@6)
    // Note 2: 64 held for 0.48s (~4 steps -> 64@4)
    // Note 3: 67 held for 0.48s (~4 steps -> 67@4)
    const audio = synthNotes(
      [
        { midi: 60, startSec: 0.1, durationSec: 0.72 },
        { midi: 64, startSec: 0.85, durationSec: 0.48 },
        { midi: 67, startSec: 1.35, durationSec: 0.48 },
      ],
      2.2
    );
    const clip = analyzeHumBuffer(audio, SR, 120, "C major");

    expect(isValidPerformClip(clip)).toBe(true);
    const tokens = extractNoteTokens(clip);
    expect(tokens).toHaveLength(3);
    expect(tokens[0]).toMatch(/^60@[56]$/);
    expect(tokens[1]).toMatch(/^64@[34]$/);
    expect(tokens[2]).toMatch(/^67@[34]$/);
    expect(totalTokenWeight(clip)).toBe(16);
  });

  it("produces a 2-bar pattern with .slow(2) and no folding for a 2-bar take", () => {
    // 120 BPM -> 2 bars = 4.0s. 8 quarter notes (0.5s each) across 2 bars.
    const pitches = [60, 62, 64, 65, 67, 69, 71, 72];
    const specs: SynthNoteSpec[] = pitches.map((midi, i) => ({
      midi,
      startSec: 0.15 + i * 0.5,
      durationSec: 0.44,
    }));
    const audio = synthNotes(specs, 4.4);
    const result = analyzeHumTake(audio, SR, 120, "C major");

    expect(result.bars).toBe(2);
    expect(result.clip).toMatch(/\.slow\(2\)$/);
    expect(isValidPerformClip(result.clip)).toBe(true);
    const tokens = extractNoteTokens(result.clip);
    expect(tokens).toHaveLength(8);
    expect(tokens.map((t) => Number(t.split("@")[0]))).toEqual(pitches);
    expect(totalTokenWeight(result.clip)).toBe(32);

    // buildInstrumentTrackPattern must preserve .slow(2)
    const track = buildInstrumentTrackPattern(result.clip, "synth");
    expect(track).toMatch(/\.slow\(2\)$/);
  });

  it("keeps re-struck same pitch as separate events (both with short gaps and with RMS dip)", () => {
    // Case A: short 30ms silence gaps between 4 repeated C4 quarter notes
    const gapAudio = synthNotes(
      [
        { midi: 60, startSec: 0.1, durationSec: 0.47 },
        { midi: 60, startSec: 0.6, durationSec: 0.47 },
        { midi: 60, startSec: 1.1, durationSec: 0.47 },
        { midi: 60, startSec: 1.6, durationSec: 0.47 },
      ],
      2.2
    );
    const gapClip = analyzeHumBuffer(gapAudio, SR, 120, "C major");
    expect(isValidPerformClip(gapClip)).toBe(true);
    const gapTokens = extractNoteTokens(gapClip);
    expect(gapTokens).toHaveLength(4);
    expect(gapTokens.every((t) => t.startsWith("60"))).toBe(true);

    // Case B: continuous C4 tone with brief 35ms energy dips to 20% amplitude (no full silence)
    const totalSec = 2.0;
    const dipBuf = new Float32Array(Math.ceil(totalSec * SR));
    const hz = midiToHz(60);
    const dipCenters = [0.5, 1.0, 1.5];
    for (let i = 0; i < dipBuf.length; i++) {
      const t = i / SR;
      let env = 0.35;
      for (const c of dipCenters) {
        if (Math.abs(t - c) < 0.02) {
          env = 0.06;
        }
      }
      dipBuf[i] = env * (Math.sin(2 * Math.PI * hz * t) + 0.25 * Math.sin(2 * Math.PI * 2 * hz * t));
    }
    const dipClip = analyzeHumBuffer(dipBuf, SR, 120, "C major");
    expect(isValidPerformClip(dipClip)).toBe(true);
    const dipTokens = extractNoteTokens(dipClip);
    expect(dipTokens).toHaveLength(4);
    expect(dipTokens.every((t) => t.startsWith("60"))).toBe(true);
  });

  it("does not wrap a note near the end of a bar onto step 0", () => {
    // 1 bar at 120 BPM = 2.0s. Note 1 at t=0.0s (C4=60), Note 2 at t=1.92s (G4=67, right at end of bar).
    // Old bug: 1.92s / 2.0s * 16 = 15.36 -> near 16 -> wrapped onto step 0, overwriting C4!
    const audio = synthNotes(
      [
        { midi: 60, startSec: 0.0, durationSec: 0.22 },
        { midi: 67, startSec: 1.9, durationSec: 0.14 },
      ],
      2.1
    );
    const clip = analyzeHumBuffer(audio, SR, 120, "C major");
    expect(isValidPerformClip(clip)).toBe(true);
    const tokens = extractNoteTokens(clip);
    expect(tokens).toHaveLength(2);
    // First token must still be 60, NOT overwritten by 67!
    expect(tokens[0]).toMatch(/^60(@\d+)?$/);
    expect(tokens[1]).toMatch(/^67(@\d+)?$/);
  });

  it("estimates fresh-song tempo from inter-onset intervals and detects blank canvas", () => {
    expect(isBlankSongCanvas("")).toBe(true);
    expect(isBlankSongCanvas("silence")).toBe(true);
    expect(isBlankSongCanvas("setcpm(122/4)\nsilence")).toBe(true);
    expect(isBlankSongCanvas('setcpm(120/4)\ns("bd*4")')).toBe(false);
    expect(isBlankSongCanvas("", 1)).toBe(false);

    // 8 eighth notes played at 90 BPM (IOI = 0.333s) while stale song BPM is 140
    const pitches = [60, 62, 64, 65, 67, 69, 71, 72];
    const ioi = 60 / 90 / 2; // 0.3333s
    const specs: SynthNoteSpec[] = pitches.map((midi, i) => ({
      midi,
      startSec: 0.1 + i * ioi,
      durationSec: ioi - 0.04,
    }));
    const audio = synthNotes(specs, 0.2 + 8 * ioi);
    const fresh = analyzeHumTake(audio, SR, 140, "C major", { estimateTempo: true });

    expect(fresh.bpm).toBeGreaterThanOrEqual(85);
    expect(fresh.bpm).toBeLessThanOrEqual(95);
    expect(fresh.bars).toBe(1);
    expect(extractNoteTokens(fresh.clip)).toHaveLength(8);

    // Clamping sanity
    expect(estimateBpmFromOnsets([0, 0.5, 1.0, 1.5], 122)).toBe(120);
    expect(snapBarsToPowerOfTwo(1.9, 120)).toBe(1);
    expect(snapBarsToPowerOfTwo(2.5, 120)).toBe(2);
    expect(snapBarsToPowerOfTwo(5.5, 120)).toBe(4);
    expect(snapBarsToPowerOfTwo(18.0, 120)).toBe(8);
  });

  it("produces a 2-bar beatbox clip with .slow(2) and 32 steps per layer without folding", () => {
    // 4 kick thumps spaced 0.9s apart -> spans 2.7s (> 1 bar at 120 BPM) -> 2 bars
    const buf = new Float32Array(Math.ceil(3.2 * SR));
    const hitTimes = [0.1, 1.0, 1.9, 2.8];
    for (const t0 of hitTimes) {
      const start = Math.round(t0 * SR);
      for (let i = 0; i < 4000 && start + i < buf.length; i++) {
        const env = Math.exp(-i / 900);
        buf[start + i]! += 0.65 * env * Math.sin((2 * Math.PI * 85 * i) / SR);
      }
    }
    const res = analyzeBeatboxTake(buf, SR, 120);
    expect(res.bars).toBe(2);
    expect(res.clip).toMatch(/\.slow\(2\)$/);
    expect(isValidPerformClip(res.clip)).toBe(true);
    const firstLayer = res.clip.match(/s\("([^"]+)"\)/);
    expect(firstLayer).not.toBeNull();
    expect(firstLayer![1]!.split(" ")).toHaveLength(32);
  });

  it("splits deliberate legato pitch changes inside a continuously voiced phrase", () => {
    // 4 continuous quarter notes (0.5s each) at 120 BPM with zero silence gap
    const pitches = [60, 64, 67, 72];
    const totalSec = 2.0;
    const buf = new Float32Array(Math.ceil(totalSec * SR));
    let phase = 0;
    for (let i = 0; i < buf.length; i++) {
      const idx = Math.min(3, Math.floor((i / SR) / 0.5));
      const hz = midiToHz(pitches[idx]!);
      phase += (2 * Math.PI * hz) / SR;
      buf[i] = 0.35 * (Math.sin(phase) + 0.25 * Math.sin(2 * phase));
    }
    const clip = analyzeHumBuffer(buf, SR, 120, "C major");
    expect(isValidPerformClip(clip)).toBe(true);
    const tokens = extractNoteTokens(clip);
    expect(tokens).toHaveLength(4);
    expect(tokens.map((t) => Number(t.split("@")[0]))).toEqual(pitches);
  });

  it("applies global tuning offset correction for a consistently sharp or flat singer", () => {
    // Consistently +38 cents sharp across 4 notes, with note 3 slightly sharper (+54 cents)
    // Without global offset correction, note 3 (64.54) would round to 65 instead of 64.
    const rawPitches = [60.38, 62.38, 64.54, 67.36];
    const offset = estimateGlobalTuningOffset(rawPitches);
    expect(offset).toBeGreaterThanOrEqual(0.36);
    expect(offset).toBeLessThanOrEqual(0.43);

    const specs: SynthNoteSpec[] = rawPitches.map((midi, i) => ({
      midi,
      startSec: 0.1 + i * 0.25,
      durationSec: 0.21,
    }));
    const audio = synthNotes(specs, 1.4);
    const clip = analyzeHumBuffer(audio, SR, 120, "C major");

    expect(isValidPerformClip(clip)).toBe(true);
    const pitches = extractNoteTokens(clip).map((t) => Number(t.split("@")[0]));
    expect(pitches).toEqual([60, 62, 64, 67]);
  });

  it("keeps chromatic notes outside the song key instead of pulling them onto scale tones", () => {
    // C major does NOT contain F#4 (66) or Ab4 (68); even sung slightly off-key (±15 cents),
    // they must stay chromatic rather than snapping to F4/G4/A4.
    const sung = [60.0, 66.15, 68.0 - 0.15, 72.0];
    const specs: SynthNoteSpec[] = sung.map((midi, i) => ({
      midi,
      startSec: 0.1 + i * 0.25,
      durationSec: 0.21,
    }));
    const audio = synthNotes(specs, 1.4);
    const clip = analyzeHumBuffer(audio, SR, 120, "C major");

    expect(isValidPerformClip(clip)).toBe(true);
    const pitches = extractNoteTokens(clip).map((t) => Number(t.split("@")[0]));
    expect(pitches).toEqual([60, 66, 68, 72]);
  });

  it("snaps slightly off-key notes to the intended semitone and keeps consecutive interval consistency", () => {
    // Notes off by ±25-30 cents around C4, D4, E4, G4 snap cleanly to [60, 62, 64, 67]
    const sung = [60.25, 61.72, 64.28, 66.75];
    const specs: SynthNoteSpec[] = sung.map((midi, i) => ({
      midi,
      startSec: 0.1 + i * 0.25,
      durationSec: 0.21,
    }));
    const audio = synthNotes(specs, 1.4);
    const clip = analyzeHumBuffer(audio, SR, 120, "C major");

    expect(isValidPerformClip(clip)).toBe(true);
    const pitches = extractNoteTokens(clip).map((t) => Number(t.split("@")[0]));
    expect(pitches).toEqual([60, 62, 64, 67]);

    // Consecutive notes within 40 cents across a .5 boundary unify to the same MIDI note
    expect(resolveMelodyPitches([60.0, 64.35, 64.60, 67.0], "C major")).toEqual([60, 64, 64, 67]);
    // Consecutive notes differing by >= 0.90 semitones keep their semitone difference
    expect(resolveMelodyPitches([58.0, 60.52, 61.45, 67.0], "C major")).toEqual([58, 60, 61, 67]);
  });

  it("does not split a single held note due to slow pitch drift or vibrato", () => {
    // One 0.7s held note with gentle ±0.5 semitone vibrato and a 1.9-semitone slow linear drift
    const totalSec = 0.9;
    const buf = new Float32Array(Math.ceil(totalSec * SR));
    let phase = 0;
    const i0 = Math.round(0.1 * SR);
    const i1 = Math.round(0.8 * SR);
    for (let i = i0; i < i1; i++) {
      const u = (i - i0) / (i1 - i0);
      const midi = 60 + 1.9 * u + 0.35 * Math.sin(2 * Math.PI * 5.5 * (i / SR));
      const hz = midiToHz(midi);
      phase += (2 * Math.PI * hz) / SR;
      buf[i] = 0.35 * (Math.sin(phase) + 0.25 * Math.sin(2 * phase));
    }
    const clip = analyzeHumBuffer(buf, SR, 120, "C major");
    expect(isValidPerformClip(clip)).toBe(true);
    expect(extractNoteTokens(clip)).toHaveLength(1);
  });

  it.skipIf(!hasVoiceFixture("voice-melody-13notes.wav"))("transcribes real voice fixture voice-melody-13notes.wav faithfully across C minor, G minor and C major", () => {
    const { samples, sampleRate } = loadWavLeftChannel("voice-melody-13notes.wav");
    const expectedPitches = [45, 48, 53, 56, 54, 51, 48, 45, 46, 50, 55, 57, 57];

    for (const key of ["C minor", "G minor", "C major"]) {
      const res = analyzeHumTake(samples, sampleRate, 104, key, { estimateTempo: true });

      expect(isValidPerformClip(res.clip)).toBe(true);
      expect(res.bpm).toBeGreaterThanOrEqual(95);
      expect(res.bpm).toBeLessThanOrEqual(115);
      expect(res.bars).toBe(2);
      expect(res.clip).toMatch(/\.slow\(2\)$/);

      // No spurious rest between note 1 and note 2
      expect(res.clip).toMatch(/^note\("45@2 48@2 /);

      const tokens = extractNoteTokens(res.clip);
      expect(tokens).toHaveLength(13);
      expect(totalTokenWeight(res.clip)).toBe(32);

      // Most notes should have sustained @N weights rather than staccato 1-step blips
      const weightedCount = tokens.filter((t) => /@[2-9]/.test(t)).length;
      expect(weightedCount).toBeGreaterThanOrEqual(11);

      const actualPitches = tokens.map((t) => Number(t.split("@")[0]));
      expect(actualPitches).toEqual(expectedPitches);
    }
  });

  it.skipIf(!hasVoiceFixture("voice-melody-take1.wav"))("transcribes real voice fixture voice-melody-take1.wav without dropped notes or octave errors across keys", () => {
    const { samples, sampleRate } = loadWavLeftChannel("voice-melody-take1.wav");
    const expectedContour = [46, 49, 52, 57, 54, 52, 49, 46, 47, 51, 54, 58, 56];

    for (const key of ["C minor", "G minor", "C major"]) {
      const res = analyzeHumTake(samples, sampleRate, 128, key);

      expect(isValidPerformClip(res.clip)).toBe(true);
      expect(res.bars).toBe(2);
      expect(res.clip).toMatch(/\.slow\(2\)$/);

      const tokens = extractNoteTokens(res.clip);
      expect(tokens).toHaveLength(13);
      expect(totalTokenWeight(res.clip)).toBe(32);

      const actualPitches = tokens.map((t) => Number(t.split("@")[0]));
      // No spurious low octave-error notes like MIDI 38
      expect(Math.min(...actualPitches)).toBeGreaterThanOrEqual(43);

      for (let i = 0; i < expectedContour.length; i++) {
        expect(Math.abs(actualPitches[i]! - expectedContour[i]!)).toBeLessThanOrEqual(1);
      }
    }
  });

  it("estimates global tuning offset circularly near +/-40 cents where linear median wraps and fails", () => {
    // Singer +40 cents sharp on average, with half the notes drifting past +50c (wrapping to -0.4x in linear space)
    const sharpMidis = [46.40, 51.45, 53.55, 58.58, 55.42, 53.52, 49.56, 46.38, 48.44, 52.48];
    const sharpOffset = estimateGlobalTuningOffset(sharpMidis);
    expect(sharpOffset).toBeGreaterThanOrEqual(0.35);
    expect(sharpOffset).toBeLessThanOrEqual(0.49);
    expect(resolveMelodyPitches(sharpMidis, "C major")).toEqual([46, 51, 53, 58, 55, 53, 49, 46, 48, 52]);

    // Symmetric case: singer -40 cents flat with half the notes drifting past -50c (wrapping to +0.4x)
    const flatMidis = [60 - 0.40, 62 - 0.45, 64 - 0.55, 67 - 0.58, 69 - 0.42, 72 - 0.54];
    const flatOffset = estimateGlobalTuningOffset(flatMidis);
    expect(flatOffset).toBeLessThanOrEqual(-0.35);
    expect(flatOffset).toBeGreaterThanOrEqual(-0.49);
    expect(resolveMelodyPitches(flatMidis, "C major")).toEqual([60, 62, 64, 67, 69, 72]);
  });

  it("preserves mixed/dotted rhythms (quarter + dotted eighth + sixteenth + eighth at ~100 BPM) without flattening to @2", () => {
    // 100 BPM -> 16th step = 0.15s, 1 bar = 2.40s
    // Rhythm: quarter (@4: 0.00-0.60), dotted eighth (@3: 0.60-1.05), sixteenth (@1: 1.05-1.20),
    //         eighth (@2: 1.20-1.50), quarter (@4: 1.50-2.10), eighth (@2: 2.10-2.40)
    const step = 15 / 100; // 0.15s
    const pattern: Array<{ midi: number; startStep: number; durSteps: number }> = [
      { midi: 60, startStep: 0, durSteps: 4 },
      { midi: 62, startStep: 4, durSteps: 3 },
      { midi: 64, startStep: 7, durSteps: 1 },
      { midi: 65, startStep: 8, durSteps: 2 },
      { midi: 67, startStep: 10, durSteps: 4 },
      { midi: 72, startStep: 14, durSteps: 2 },
    ];
    const specs: SynthNoteSpec[] = pattern.map((p) => ({
      midi: p.midi,
      startSec: 0.15 + p.startStep * step,
      durationSec: p.durSteps * step - 0.03,
    }));
    const audio = synthNotes(specs, 2.75);
    const res = analyzeHumTake(audio, SR, 122, "C major", { estimateTempo: true });

    expect(isValidPerformClip(res.clip)).toBe(true);
    expect(res.bpm).toBeGreaterThanOrEqual(95);
    expect(res.bpm).toBeLessThanOrEqual(105);
    expect(res.bars).toBe(1);

    const events = extractNoteEvents(res.clip);
    expect(events).toHaveLength(6);
    expect(events.map((e) => e.midi)).toEqual(pattern.map((p) => p.midi));
    expect(events.map((e) => e.durationSteps)).toEqual([4, 3, 1, 2, 4, 2]);
  });

  it.skipIf(!SANDMAN_FIXTURES.every(hasVoiceFixture))("transcribes all 3 real Mr. Sandman takes accurately and consistently from a blank song", () => {
    const cases = [
      {
        file: "voice-sandman-take1.wav",
        expectedCount: 13,
        groundTruth: [46, 51, 53, 58, 55, 53, 49, 46, 48, 52, 55, 58, 57],
      },
      {
        file: "voice-sandman-take2.wav",
        expectedCount: 13,
        groundTruth: [45, 49, 53, 56, 54, 52, 49, 45, 47, 51, 54, 57, 56],
      },
      {
        file: "voice-sandman-take3.wav",
        expectedCount: 12,
        groundTruth: [47, 52, 57, 54, 51, 47, 45, 47, 50, 53, 58, 56],
      },
    ];

    const contours: number[][] = [];

    for (const tc of cases) {
      const { samples, sampleRate } = loadWavLeftChannel(tc.file);
      const res = analyzeHumTake(samples, sampleRate, 122, "C major", { estimateTempo: true });

      expect(isValidPerformClip(res.clip)).toBe(true);
      expect(res.bpm).toBeGreaterThanOrEqual(80);
      expect(res.bpm).toBeLessThanOrEqual(120);
      expect(res.bars).toBe(2);
      expect(res.clip).toMatch(/\.slow\(2\)$/);

      const events = extractNoteEvents(res.clip);
      expect(events).toHaveLength(tc.expectedCount);
      expect(res.noteCount).toBe(tc.expectedCount);
      expect(totalTokenWeight(res.clip)).toBe(32);

      // Pitches match ground truth within at most ±1 semitone
      for (let i = 0; i < tc.groundTruth.length; i++) {
        expect(Math.abs(events[i]!.midi - tc.groundTruth[i]!)).toBeLessThanOrEqual(1);
      }

      // Onset step positions within ±1 sixteenth of the even-eighth grid (0, 2, 4, ...)
      // and no collapsed 16th-note glitch on note 2
      for (let i = 0; i < events.length; i++) {
        expect(Math.abs(events[i]!.startStep - i * 2)).toBeLessThanOrEqual(1);
      }
      expect(events[1]!.durationSteps).toBeGreaterThanOrEqual(2);
      // Final held eighth note gets @2 rather than collapsing to @1
      expect(events[events.length - 1]!.durationSteps).toBeGreaterThanOrEqual(2);

      // Contour sign sequence (+1 rise, -1 fall, 0 repeat)
      const signs: number[] = [];
      for (let i = 1; i < events.length; i++) {
        signs.push(Math.sign(events[i]!.midi - events[i - 1]!.midi));
      }
      contours.push(signs);
    }

    // Consistency across takes: take1 and take2 share the exact 13-note rise-fall-rise contour
    expect(contours[0]).toEqual([1, 1, 1, -1, -1, -1, -1, 1, 1, 1, 1, -1]);
    expect(contours[1]).toEqual(contours[0]);
    // take3 matches the 12-note suffix contour (starting from note 2 of the arpeggio)
    expect(contours[2]).toEqual(contours[0]!.slice(1));
  });
});

/** Deterministic LCG PRNG for reproducible synthetic beatbox tests. */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return (state / 0xffffffff) * 2 - 1;
  };
}

interface SyntheticBeatboxHit {
  kind: "bd" | "sd" | "hh";
  step: number;
}

interface SyntheticBeatboxOptions {
  /** Use studio-captured snare (bright 3-5 kHz noise + weak 230 Hz body, centroid ~4000-4500 Hz, ~140 ms decay). */
  studioSnare?: boolean;
  /** Longer resonant kick decay tail (~300 ms) so offbeat hats sit on the kick's decay tail. */
  longKickTail?: boolean;
  /** Include only kicks (for verifying no double-triggers on long kick tails). */
  kicksOnly?: boolean;
}

/**
 * Synthesizes a realistic 2-bar beatbox WAV buffer at 120 BPM (mono PCM):
 * - Kick: downward pitch sweep ~120 -> 45 Hz with fast (or long resonant) decay
 * - Snare: ~120 ms noise burst with mid-body tone (~200 Hz), or brighter studio-like snare (~3-5 kHz, centroid ~4000 Hz)
 * - Hi-hat: ~30 ms high-passed noise click
 */
function synthesizeBeatboxWav(
  sampleRate: number,
  bpm = 120,
  bars = 2,
  options: SyntheticBeatboxOptions = {}
): { wavBuffer: ArrayBuffer; samples: Float32Array; expectedHits: SyntheticBeatboxHit[] } {
  const rng = createRng(0x5eed1234);
  const barSec = 240 / bpm;
  const stepSec = barSec / 16;
  const leadInSec = 0.08;
  const totalSec = leadInSec + bars * barSec + 0.2;
  const buf = new Float32Array(Math.ceil(totalSec * sampleRate));

  const expectedHits: SyntheticBeatboxHit[] = [];
  for (let bar = 0; bar < bars; bar++) {
    const base = bar * 16;
    // Kick on beats 1 and 3
    expectedHits.push({ kind: "bd", step: base + 0 });
    expectedHits.push({ kind: "bd", step: base + 8 });
    if (!options.kicksOnly) {
      // Snare on beats 2 and 4
      expectedHits.push({ kind: "sd", step: base + 4 });
      expectedHits.push({ kind: "sd", step: base + 12 });
      // Hi-hat on offbeat eighths (beats 1&, 2&, 3&, 4&)
      expectedHits.push({ kind: "hh", step: base + 2 });
      expectedHits.push({ kind: "hh", step: base + 6 });
      expectedHits.push({ kind: "hh", step: base + 10 });
      expectedHits.push({ kind: "hh", step: base + 14 });
    }
  }
  expectedHits.sort((a, b) => a.step - b.step);

  for (const hit of expectedHits) {
    const startIdx = Math.round((leadInSec + hit.step * stepSec) * sampleRate);
    if (hit.kind === "bd") {
      // Kick: downward pitch sweep 120 -> 45 Hz
      const len = Math.round((options.longKickTail ? 0.34 : 0.11) * sampleRate);
      const decayTau = options.longKickTail ? 0.12 : 0.035;
      let phase = 0;
      for (let i = 0; i < len && startIdx + i < buf.length; i++) {
        const t = i / sampleRate;
        const freq = 45 + 75 * Math.exp(-t / 0.025);
        phase += (2 * Math.PI * freq) / sampleRate;
        const env = Math.min(1, i / (0.002 * sampleRate)) * Math.exp(-t / decayTau);
        buf[startIdx + i]! += 0.85 * env * Math.sin(phase);
      }
    } else if (hit.kind === "sd") {
      if (options.studioSnare) {
        // Studio PC mic path (AEC/NS/HPF): <180 Hz stripped, noise concentrated ~3-5 kHz,
        // weak 240 Hz low-mid body, ~140 ms snare decay, centroid ~4000-4500 Hz
        const len = Math.round(0.145 * sampleRate);
        let hp1Prev = 0;
        let hp1Out = 0;
        let hp2Prev = 0;
        let hp2Out = 0;
        let lp1 = 0;
        let lp2 = 0;
        const hpAlpha = 1 / (1 + (2 * Math.PI * 3000) / sampleRate);
        const lpAlpha = (2 * Math.PI * 5600) / (sampleRate + 2 * Math.PI * 5600);
        for (let i = 0; i < len && startIdx + i < buf.length; i++) {
          const t = i / sampleRate;
          const white = rng();
          hp1Out = hpAlpha * (hp1Out + white - hp1Prev);
          hp1Prev = white;
          hp2Out = hpAlpha * (hp2Out + hp1Out - hp2Prev);
          hp2Prev = hp1Out;
          lp1 = lp1 + lpAlpha * (hp2Out - lp1);
          lp2 = lp2 + lpAlpha * (lp1 - lp2);
          const noiseEnv = Math.min(1, i / (0.002 * sampleRate)) * Math.exp(-t / 0.055);
          const bodyEnv = Math.min(1, i / (0.002 * sampleRate)) * Math.exp(-t / 0.04);
          const body = Math.sin(2 * Math.PI * 240 * t);
          buf[startIdx + i]! += 1.5 * noiseEnv * lp2 + 0.12 * bodyEnv * body;
        }
      } else {
        // Snare: ~120ms noise burst (band-limited around 1-3.5 kHz) + 210 Hz body tone
        const len = Math.round(0.12 * sampleRate);
        let lp = 0;
        let hpPrevIn = 0;
        let hpOut = 0;
        const lpAlpha = (2 * Math.PI * 2800) / (sampleRate + 2 * Math.PI * 2800);
        const hpAlpha = 1 / (1 + (2 * Math.PI * 400) / sampleRate);
        for (let i = 0; i < len && startIdx + i < buf.length; i++) {
          const t = i / sampleRate;
          const white = rng();
          hpOut = hpAlpha * (hpOut + white - hpPrevIn);
          hpPrevIn = white;
          lp = lp + lpAlpha * (hpOut - lp);
          const noiseEnv = Math.min(1, i / (0.002 * sampleRate)) * Math.exp(-t / 0.045);
          const bodyEnv = Math.min(1, i / (0.002 * sampleRate)) * Math.exp(-t / 0.03);
          const body = Math.sin(2 * Math.PI * 210 * t);
          buf[startIdx + i]! += 0.65 * noiseEnv * lp + 0.42 * bodyEnv * body;
        }
      }
    } else {
      // Hi-hat: ~30ms high-passed noise click (> 5.5 kHz, or > 7 kHz for studio 48 kHz)
      const len = Math.round(0.032 * sampleRate);
      let prev1 = 0;
      let hp1 = 0;
      let prev2 = 0;
      let hp2 = 0;
      const cutoff = options.studioSnare ? 7000 : 5500;
      const hpAlpha = 1 / (1 + (2 * Math.PI * cutoff) / sampleRate);
      const hatGain = options.longKickTail ? 0.35 : 0.5;
      for (let i = 0; i < len && startIdx + i < buf.length; i++) {
        const t = i / sampleRate;
        const white = rng();
        hp1 = hpAlpha * (hp1 + white - prev1);
        prev1 = white;
        hp2 = hpAlpha * (hp2 + hp1 - prev2);
        prev2 = hp1;
        const env = Math.min(1, i / (0.001 * sampleRate)) * Math.exp(-t / 0.011);
        buf[startIdx + i]! += hatGain * env * hp2;
      }
    }
  }

  const wavBuffer = encodeMonoWav(buf, sampleRate);
  // Decode back from 16-bit PCM WAV just like Studio does after phone upload
  const view = new DataView(wavBuffer);
  const decoded = new Float32Array((wavBuffer.byteLength - 44) / 2);
  for (let i = 0; i < decoded.length; i++) {
    decoded[i] = view.getInt16(44 + i * 2, true) / 32768;
  }
  return { wavBuffer, samples: decoded, expectedHits };
}

function parseBeatboxLayers(clip: string): { bd: number[]; sd: number[]; hh: number[] } {
  const layers = [...clip.matchAll(/s\("([^"]+)"\)/g)].map((m) => m[1]!.split(/\s+/));
  const stepsFor = (arr: string[] | undefined, token: string): number[] =>
    (arr ?? []).flatMap((tok, idx) => (tok === token ? [idx] : []));
  return {
    bd: stepsFor(layers[0], "bd"),
    sd: stepsFor(layers[1], "sd"),
    hh: stepsFor(layers[2], "hh"),
  };
}

describe("performCapture synthetic beatbox WAV analysis and kit swapping", () => {
  it("classifies kicks, snares, and hi-hats accurately on a 2-bar 120 BPM synthetic beatbox WAV (22050 Hz phone rate) and applies TR-909 kit", () => {
    const { samples, expectedHits } = synthesizeBeatboxWav(22050, 120, 2);
    const res = analyzeBeatboxTake(samples, 22050, 120);

    expect(isValidPerformClip(res.clip)).toBe(true);
    expect(res.bars).toBe(2);
    expect(res.clip).toMatch(/\.slow\(2\)$/);

    const parsed = parseBeatboxLayers(res.clip);
    const expectedBd = expectedHits.filter((h) => h.kind === "bd").map((h) => h.step);
    const expectedSd = expectedHits.filter((h) => h.kind === "sd").map((h) => h.step);
    const expectedHh = expectedHits.filter((h) => h.kind === "hh").map((h) => h.step);

    // Log counts for diagnostics during test runs
    expect(parsed.bd).toEqual(expectedBd);
    expect(parsed.sd).toEqual(expectedSd);
    expect(parsed.hh).toEqual(expectedHh);

    // Verify phone Drums pipeline: buildBeatboxTrackPattern -> swapKitSounds(TR-909)
    const trackPattern = buildBeatboxTrackPattern(res.clip);
    expect(trackPattern).toBe(res.clip);

    const kit909 = DRUM_KITS.find((k) => k.id === "kit_909")!;
    expect(kit909).toBeDefined();
    const swapped = swapKitSounds(trackPattern, kit909);
    expect(swapped).toContain("kit909_bd");
    expect(swapped).toContain("kit909_sd");
    expect(swapped).toContain("kit909_hh");
    expect(swapped).not.toMatch(/\b(?:bd|sd|hh)\b/);
    expect(swapped).toMatch(/\.gain\(0\.72\)\.slow\(2\)$/);
  });

  it("also classifies synthetic beatbox WAV accurately at 48000 Hz studio PC rate", () => {
    const { samples, expectedHits } = synthesizeBeatboxWav(48000, 120, 2);
    const res = analyzeBeatboxTake(samples, 48000, 120);

    expect(isValidPerformClip(res.clip)).toBe(true);
    expect(res.bars).toBe(2);

    const parsed = parseBeatboxLayers(res.clip);
    expect(parsed.bd).toEqual(expectedHits.filter((h) => h.kind === "bd").map((h) => h.step));
    expect(parsed.sd).toEqual(expectedHits.filter((h) => h.kind === "sd").map((h) => h.step));
    expect(parsed.hh).toEqual(expectedHits.filter((h) => h.kind === "hh").map((h) => h.step));
  });

  it("classifies brighter studio-captured snares (3-5 kHz noise + weak low body, centroid ~4000 Hz) as sd, not hh", () => {
    const { samples, expectedHits } = synthesizeBeatboxWav(48000, 120, 2, { studioSnare: true });
    const res = analyzeBeatboxTake(samples, 48000, 120, { estimateTempo: true });

    expect(isValidPerformClip(res.clip)).toBe(true);
    expect(res.bars).toBe(2);

    const parsed = parseBeatboxLayers(res.clip);
    expect(parsed.bd).toEqual(expectedHits.filter((h) => h.kind === "bd").map((h) => h.step));
    expect(parsed.sd).toEqual(expectedHits.filter((h) => h.kind === "sd").map((h) => h.step));
    expect(parsed.hh).toEqual(expectedHits.filter((h) => h.kind === "hh").map((h) => h.step));
  });

  it("detects phone hi-hats played during a kick's decay tail without adding double triggers on kick tails", () => {
    const { samples, expectedHits } = synthesizeBeatboxWav(22050, 120, 2, { longKickTail: true });
    const res = analyzeBeatboxTake(samples, 22050, 120, { estimateTempo: true });

    expect(isValidPerformClip(res.clip)).toBe(true);
    expect(res.bars).toBe(2);

    const parsed = parseBeatboxLayers(res.clip);
    expect(parsed.bd).toEqual(expectedHits.filter((h) => h.kind === "bd").map((h) => h.step));
    expect(parsed.sd).toEqual(expectedHits.filter((h) => h.kind === "sd").map((h) => h.step));
    expect(parsed.hh).toEqual(expectedHits.filter((h) => h.kind === "hh").map((h) => h.step));

    // Verify long kick tails alone do NOT produce spurious double-triggers
    const kicksOnly = synthesizeBeatboxWav(22050, 120, 2, { longKickTail: true, kicksOnly: true });
    const kicksRes = analyzeBeatboxTake(kicksOnly.samples, 22050, 120);
    const kicksParsed = parseBeatboxLayers(kicksRes.clip);
    expect(kicksParsed.bd).toEqual([0, 8, 16, 24]);
    expect(kicksParsed.sd).toEqual([]);
    expect(kicksParsed.hh).toEqual([]);
  });

  it("classifyBeat separates bright studio snares from short hi-hats using decay and band ratios", () => {
    // Studio-captured snare (centroid ~3700-4750 Hz, low<180 ~0.02-0.03, lowMid<350 ~0.27-0.32, zcr ~0.16-0.20, decay ~120ms)
    expect(
      classifyBeat(4250, 0.025, 0.18, { decayMs: 120, lowMidFraction: 0.29, highFraction: 0.22 })
    ).toBe("sd");
    // Very bright snare with weak body (centroid ~5200 Hz, snare-like decay ~110ms)
    expect(
      classifyBeat(5200, 0.02, 0.21, { decayMs: 110, lowMidFraction: 0.08, highFraction: 0.34 })
    ).toBe("sd");
    // Phone hi-hat (centroid ~7500-8100 Hz, short ~35ms)
    expect(
      classifyBeat(7800, 0.0, 0.32, { decayMs: 35, lowMidFraction: 0.01, highFraction: 0.85 })
    ).toBe("hh");
    // Studio hi-hat (centroid ~9000-10000 Hz, short ~35ms)
    expect(
      classifyBeat(9400, 0.0, 0.38, { decayMs: 35, lowMidFraction: 0.0, highFraction: 0.92 })
    ).toBe("hh");
    // Kick
    expect(
      classifyBeat(180, 0.78, 0.02, { decayMs: 90, lowMidFraction: 0.92, highFraction: 0.0 })
    ).toBe("bd");
  });
});
