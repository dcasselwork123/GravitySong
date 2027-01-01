import { describe, expect, it } from "vitest";
import {
  analyzeBeatboxTake,
  analyzeHumBuffer,
  analyzeHumTake,
  estimateBpmFromOnsets,
  snapBarsToPowerOfTwo,
} from "./performCapture";
import { isValidPerformClip } from "./clipValidator";
import { buildInstrumentTrackPattern, isBlankSongCanvas } from "../composer/recordedTracks";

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
});
