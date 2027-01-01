import { midiClip, midiWeightedClip, type WeightedMidiEvent } from "./midiInput";

// The master bus guards its own contexts against close() after initialization.
const closeMicContext = globalThis.AudioContext?.prototype.close;
const roots: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
const scales: Record<string, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10], mixolydian: [0, 2, 4, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10], lydian: [0, 2, 4, 6, 7, 9, 11],
  locrian: [0, 1, 3, 5, 6, 8, 10], "harmonic minor": [0, 2, 3, 5, 7, 8, 11],
  "minor pentatonic": [0, 3, 5, 7, 10], "major pentatonic": [0, 2, 4, 7, 9],
};

function parseKeyScale(key: string): { root: number; scale: number[] } | null {
  const match = key.trim().replace("♭", "b").replace("♯", "#").match(/^([a-g])([#b]?)\s*(.*)$/i);
  if (!match) return null;
  const root = (roots[match[1]!.toLowerCase()]! + (match[2] === "#" ? 1 : match[2] ? -1 : 0) + 12) % 12;
  const mode = match[3]!.toLowerCase();
  const scale =
    (Object.hasOwn(scales, mode) ? scales[mode] : undefined) ??
    (/^(m|min|minor|aeolian)$/.test(mode) ? scales.minor! : scales.major!);
  return { root, scale };
}

export function quantizePitch(hz: number, key: string): number | null {
  if (!(hz > 0 && Number.isFinite(hz))) return null;
  const midi = 69 + 12 * Math.log2(hz / 440);
  const parsed = parseKeyScale(key);
  if (!parsed) return Math.round(midi);
  const { root, scale } = parsed;
  let best = Infinity;
  for (let note = Math.floor(midi) - 3; note <= midi + 3; note++) {
    if (scale.includes((note - root + 120) % 12) && Math.abs(note - midi) < Math.abs(best - midi)) best = note;
  }
  return best;
}

/**
 * Estimates one global tuning offset (in semitones, in [-0.5, 0.5]) for a take
 * circularly so offsets near ±0.5 semitones don't wrap and cancel out.
 * Minimizes Huber-weighted wrapped distance sum(huber(wrap(m - o))).
 */
export function estimateGlobalTuningOffset(rawMidis: number[]): number {
  if (rawMidis.length < 3) return 0;

  const mseAt = (o: number): number => {
    let loss = 0;
    for (let j = 0; j < rawMidis.length; j++) {
      const diff = rawMidis[j]! - o;
      const w = diff - Math.round(diff);
      loss += w * w;
    }
    return loss / rawMidis.length;
  };

  // Coarse circular search over [-0.5, 0.5) with a mild zero-prior so symmetric/bimodal
  // jitter around 0 (e.g. ±0.27) stays at 0 instead of flipping to ±0.5.
  const steps = 200; // 0.005 semitone (0.5 cent) grid
  const zeroPrior = 0.07;
  let bestOffset = 0;
  let bestScore = Infinity;
  for (let i = 0; i < steps; i++) {
    const o = -0.5 + i / steps;
    const score = mseAt(o) + zeroPrior * o * o;
    if (
      score < bestScore - 1e-12 ||
      (Math.abs(score - bestScore) <= 1e-12 && Math.abs(o) < Math.abs(bestOffset))
    ) {
      bestScore = score;
      bestOffset = o;
    }
  }

  // Refine locally without shrinkage bias once a non-zero offset basin is selected
  if (Math.abs(bestOffset) > 0.02) {
    const lo = Math.max(-0.5, bestOffset - 0.1);
    const hi = Math.min(0.5, bestOffset + 0.1);
    let refined = bestOffset;
    let refinedLoss = mseAt(bestOffset);
    for (let o = lo; o <= hi + 1e-9; o += 0.005) {
      const clamped = Math.max(-0.5, Math.min(0.5, o));
      const loss = mseAt(clamped);
      if (loss < refinedLoss - 1e-12) {
        refinedLoss = loss;
        refined = clamped;
      }
    }
    bestOffset = refined;
  }

  return Math.max(-0.5, Math.min(0.5, bestOffset));
}

/**
 * Picks the nearest chromatic semitone for an offset-corrected continuous MIDI pitch,
 * snapping to the nearest note of `key` only when that scale note is within ~40 cents
 * and no farther than the nearest chromatic semitone (or on an exact half-semitone tie).
 */
export function snapMelodyPitch(correctedMidi: number, key: string): number {
  const nearestChromatic = Math.round(correctedMidi);
  const chromaticDist = Math.abs(correctedMidi - nearestChromatic);
  const parsed = parseKeyScale(key);
  if (!parsed) return nearestChromatic;

  const { root, scale } = parsed;
  let nearestScale = nearestChromatic;
  let bestScaleDist = Infinity;
  const base = Math.floor(correctedMidi);
  for (let note = base - 2; note <= base + 3; note++) {
    if (scale.includes((note - root + 120) % 12)) {
      const dist = Math.abs(note - correctedMidi);
      if (dist < bestScaleDist) {
        bestScaleDist = dist;
        nearestScale = note;
      }
    }
  }

  if (bestScaleDist <= 0.40 && bestScaleDist <= chromaticDist + 1e-9) {
    return nearestScale;
  }
  if (Math.abs(chromaticDist - 0.5) <= 0.01 && bestScaleDist <= 0.51) {
    return nearestScale;
  }
  return nearestChromatic;
}

/**
 * Converts per-segment continuous MIDI pitches into discrete MIDI notes:
 * 1. Estimates and removes one robust global tuning offset.
 * 2. Picks nearest chromatic semitone with conservative key snapping.
 * 3. Runs a light consecutive-note consistency pass without changing contour.
 */
export function resolveMelodyPitches(rawMidis: number[], key: string): number[] {
  if (rawMidis.length === 0) return [];
  const offset = estimateGlobalTuningOffset(rawMidis);
  const corrected = rawMidis.map((m) => m - offset);
  const notes = corrected.map((m) => snapMelodyPitch(m, key));

  for (let i = 0; i < corrected.length - 1; i++) {
    const diff = corrected[i + 1]! - corrected[i]!;
    const absDiff = Math.abs(diff);

    if (absDiff <= 0.40 && notes[i]! !== notes[i + 1]!) {
      const unified = snapMelodyPitch((corrected[i]! + corrected[i + 1]!) / 2, key);
      notes[i] = unified;
      notes[i + 1] = unified;
    } else if (absDiff >= 0.90 && notes[i]! === notes[i + 1]!) {
      const shared = notes[i]!;
      const errA = Math.abs(corrected[i]! - shared);
      const errB = Math.abs(corrected[i + 1]! - shared);
      if (diff > 0) {
        if (errA > errB) notes[i] = shared - 1;
        else notes[i + 1] = shared + 1;
      } else {
        if (errA > errB) notes[i] = shared + 1;
        else notes[i + 1] = shared - 1;
      }
    }
  }

  return notes;
}

/**
 * Lightweight 1-pole DC blocker + low-pass vocal formant pre-filter (75 Hz - 1100 Hz)
 * so quiet/breathy humming rejects breath hiss (>1.2 kHz) and room/speaker rumble (<75 Hz).
 */
function prefilterVocal(samples: Float32Array, rate: number): Float32Array {
  const out = new Float32Array(samples.length);
  const hpAlpha = 1 / (1 + (2 * Math.PI * 75) / rate);
  const lpAlpha = (2 * Math.PI * 1100) / (rate + 2 * Math.PI * 1100);
  let prevIn = 0;
  let hpOut = 0;
  let lpOut = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i]!;
    hpOut = hpAlpha * (hpOut + x - prevIn);
    prevIn = x;
    lpOut = lpOut + lpAlpha * (hpOut - lpOut);
    out[i] = lpOut;
  }
  return out;
}

/**
 * YIN pitch detector (CMNDF + parabolic interpolation) tuned for quiet/breathy human humming.
 * Handles much lower SNR and breathy harmonics than raw autocorrelation without octave jumps.
 */
export function pitchHz(samples: Float32Array, rate: number, minRms = 0.0035): number {
  const n = samples.length;
  let sumSq = 0;
  for (let i = 0; i < n; i++) sumSq += samples[i]! * samples[i]!;
  const rms = Math.sqrt(sumSq / Math.max(1, n));
  if (rms < minRms) return 0;

  const x = prefilterVocal(samples, rate);
  const half = Math.floor(n / 2);
  const minLag = Math.max(2, Math.floor(rate / 1100));
  const maxLag = Math.min(half - 2, Math.floor(rate / 65));
  if (maxLag <= minLag + 2) return 0;

  const diff = new Float32Array(maxLag + 1);
  for (let tau = 1; tau <= maxLag; tau++) {
    let d = 0;
    for (let i = 0; i < half; i += 2) {
      const delta = x[i]! - x[i + tau]!;
      d += delta * delta;
    }
    diff[tau] = d;
  }

  // Cumulative Mean Normalized Difference Function (CMNDF)
  const cmndf = new Float32Array(maxLag + 1);
  cmndf[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= maxLag; tau++) {
    running += diff[tau]!;
    cmndf[tau] = running > 1e-12 ? (diff[tau]! * tau) / running : 1;
  }

  // Find first valley below YIN threshold (0.20 catches quiet/breathy voice reliably)
  const threshold = 0.20;
  let bestTau = -1;
  for (let tau = minLag; tau < maxLag; tau++) {
    if (cmndf[tau]! < threshold) {
      while (tau + 1 < maxLag && cmndf[tau + 1]! < cmndf[tau]!) tau++;
      bestTau = tau;
      break;
    }
  }
  // Fallback: global minimum if still reasonably periodic (< 0.28)
  if (bestTau < 0) {
    let minVal = 0.28;
    for (let tau = minLag; tau < maxLag; tau++) {
      if (cmndf[tau]! < minVal) {
        minVal = cmndf[tau]!;
        bestTau = tau;
      }
    }
  }
  if (bestTau < minLag) return 0;

  // Subharmonic / octave-down guard: if half-lag or third-lag also has a genuine
  // periodicity valley, prefer the shorter lag (true fundamental) over an octave-down error.
  for (const div of [2, 3]) {
    const center = Math.round(bestTau / div);
    if (center < minLag + 1) continue;
    const lo = Math.max(minLag, center - 3);
    const hi = Math.min(maxLag - 1, center + 3);
    let bestC = lo;
    for (let t = lo + 1; t <= hi; t++) {
      if (cmndf[t]! < cmndf[bestC]!) bestC = t;
    }
    if (
      cmndf[bestC]! < 0.28 &&
      cmndf[bestC]! <= cmndf[bestTau]! + 0.14 &&
      cmndf[bestC]! <= (cmndf[bestC - 1] ?? 1) &&
      cmndf[bestC]! <= (cmndf[bestC + 1] ?? 1)
    ) {
      bestTau = bestC;
      break;
    }
  }

  // Parabolic interpolation around bestTau for sub-sample frequency accuracy
  const s0 = cmndf[bestTau - 1] ?? cmndf[bestTau]!;
  const s1 = cmndf[bestTau]!;
  const s2 = cmndf[bestTau + 1] ?? cmndf[bestTau]!;
  const denom = 2 * (s0 - 2 * s1 + s2);
  const shift = Math.abs(denom) > 1e-9 ? (s0 - s2) / denom : 0;
  const refinedTau = bestTau + Math.max(-0.5, Math.min(0.5, shift));
  return refinedTau > 0 ? rate / refinedTau : 0;
}

/**
 * Median-votes all detected MIDI notes per 16th-note step and suppresses isolated
 * single-step octave spikes (>10 semitone jumps that immediately revert).
 */
export function stabilizeHumGrid(
  stepVotes: Map<number, number[]>,
  totalSteps = 16
): Array<{ step: number; note: number }> {
  const entries: Array<{ step: number; note: number }> = [];
  for (let step = 0; step < totalSteps; step++) {
    const votes = stepVotes.get(step);
    if (!votes || votes.length === 0) continue;
    const sorted = [...votes].sort((a, b) => a - b);
    entries.push({ step, note: sorted[Math.floor(sorted.length / 2)]! });
  }
  // Reject isolated 1-step octave glitches
  for (let i = 1; i < entries.length - 1; i++) {
    const prev = entries[i - 1]!.note;
    const cur = entries[i]!.note;
    const next = entries[i + 1]!.note;
    if (Math.abs(cur - prev) >= 10 && Math.abs(cur - next) >= 10 && Math.abs(prev - next) <= 5) {
      entries[i]!.note = Math.round((prev + next) / 2);
    }
  }
  return entries;
}

export interface BeatClassifyFeatures {
  /** Hit decay duration in milliseconds (time for post-peak energy to fall below ~22% of peak). */
  decayMs?: number;
  /** Fraction of spectral power below 350 Hz (captures snare body even when <180 Hz is high-passed). */
  lowMidFraction?: number;
  /** Fraction of spectral power at or above 5500 Hz (dominant in hi-hats). */
  highFraction?: number;
}

export function classifyBeat(
  centroidHz: number,
  lowFraction: number,
  zcr = 0,
  features?: BeatClassifyFeatures
): "bd" | "sd" | "hh" {
  if (centroidHz < 360 || (lowFraction >= 0.44 && centroidHz <= 1100)) return "bd";

  if (features) {
    const decayMs = features.decayMs;
    const lowMid = features.lowMidFraction ?? lowFraction;
    const highFrac = features.highFraction;
    const isShort = decayMs !== undefined && decayMs <= 58;
    const isSnareLikeDecay = decayMs !== undefined && decayMs >= 65;
    const hasBody = lowMid >= 0.12;
    const hfDominated = highFrac !== undefined ? highFrac >= 0.50 : centroidHz >= 6200;

    // Clear hi-hat: high centroid (>= 6200 Hz) and short or strongly HF-dominated without body
    if (centroidHz >= 6200 && (!isSnareLikeDecay || (!hasBody && hfDominated))) {
      return "hh";
    }
    // Moderately bright hi-hat (e.g. 22.05 kHz phone capture): must be short, bodyless, and HF-heavy
    if (centroidHz >= 5000 && isShort && !hasBody && (highFrac === undefined || highFrac >= 0.38)) {
      return "hh";
    }
    // High-ZCR crisp hat with short decay and negligible low-mid body
    if (
      zcr > 0.28 &&
      !hasBody &&
      (decayMs === undefined || isShort) &&
      (highFrac === undefined || highFrac >= 0.40)
    ) {
      return "hh";
    }
    return "sd";
  }

  // Fallback when called without offline decay/band features (live capture / direct unit calls):
  // Threshold raised above bright studio snare centroids (~3.5-5.5 kHz) so real hats (> ~6 kHz) stay "hh".
  if (centroidHz > 5600 || (zcr > 0.26 && lowFraction < 0.14)) return "hh";
  return "sd";
}

function zeroCrossingRate(samples: Float32Array): number {
  let crossings = 0;
  for (let i = 1; i < samples.length; i++) {
    if ((samples[i]! >= 0) !== (samples[i - 1]! >= 0)) crossings++;
  }
  return crossings / Math.max(1, samples.length - 1);
}

function drumHit(spectrum: Float32Array, binHz: number, zcr: number): "bd" | "sd" | "hh" {
  let power = 1e-12;
  let weighted = 0;
  let low = 0;
  for (let i = 0; i < spectrum.length; i++) {
    const energy = 10 ** (spectrum[i]! / 10);
    const freq = i * binHz;
    power += energy;
    weighted += energy * freq;
    if (freq < 240) low += energy;
  }
  return classifyBeat(weighted / power, low / power, zcr);
}

/**
 * Minimal in-place radix-2 FFT (power-of-two N) returning magnitude spectrum in linear scale.
 * Dependency-free for browser offline beatbox analysis.
 */
function fftMagnitudes(frame: Float32Array): Float32Array {
  const n = frame.length;
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  // Hann window
  for (let i = 0; i < n; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    re[i] = frame[i]! * w;
  }
  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenR = Math.cos(ang);
    const wlenI = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wR = 1;
      let wI = 0;
      const half = len >> 1;
      for (let j = 0; j < half; j++) {
        const uR = re[i + j]!;
        const uI = im[i + j]!;
        const vR = re[i + j + half]! * wR - im[i + j + half]! * wI;
        const vI = re[i + j + half]! * wI + im[i + j + half]! * wR;
        re[i + j] = uR + vR;
        im[i + j] = uI + vI;
        re[i + j + half] = uR - vR;
        im[i + j + half] = uI - vI;
        const nextR = wR * wlenR - wI * wlenI;
        wI = wR * wlenI + wI * wlenR;
        wR = nextR;
      }
    }
  }
  const bins = n >> 1;
  const mag = new Float32Array(bins);
  for (let i = 0; i < bins; i++) {
    mag[i] = Math.hypot(re[i]!, im[i]!);
  }
  return mag;
}

export interface AnalyzedClipResult {
  clip: string;
  bpm: number;
  bars: 1 | 2 | 4 | 8;
  noteCount: number;
}

/**
 * Trims leading and trailing silence using a 10ms RMS envelope.
 */
export function trimSilence(samples: Float32Array, sampleRate: number, relThreshold = 0.02): Float32Array {
  if (samples.length === 0 || sampleRate <= 0) return new Float32Array(0);
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]!);
    if (a > peak) peak = a;
  }
  if (peak < 0.004) return new Float32Array(0);

  const win = Math.max(64, Math.round(sampleRate * 0.01));
  const silRms = Math.max(0.0035, peak * relThreshold);

  let firstStart = -1;
  let lastEnd = -1;
  for (let start = 0; start < samples.length; start += win) {
    const end = Math.min(samples.length, start + win);
    let sumSq = 0;
    for (let i = start; i < end; i++) sumSq += samples[i]! * samples[i]!;
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    if (rms >= silRms) {
      if (firstStart < 0) firstStart = start;
      lastEnd = end;
    }
  }
  if (firstStart < 0 || lastEnd <= firstStart) return new Float32Array(0);
  return samples.subarray(firstStart, lastEnd);
}

/**
 * Rounds a take duration in seconds up to 1, 2, 4, or 8 bars (capped at 8),
 * with a small tail tolerance so a 1-bar take doesn't accidentally spill into 2 bars.
 */
export function snapBarsToPowerOfTwo(durationSec: number, bpm: number): 1 | 2 | 4 | 8 {
  const safeBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : 122;
  const barSec = 240 / safeBpm;
  const rawBars = Math.max(0, durationSec) / barSec;
  if (rawBars <= 1.08) return 1;
  if (rawBars <= 2.08) return 2;
  if (rawBars <= 4.08) return 4;
  return 8;
}

/**
 * Computes the optimal small global phase shift (in 16th-note steps, bounded to [-0.49, 0.49])
 * via circular mean so a slightly early/late first note doesn't shift the whole phrase off-grid.
 */
function estimateGridPhaseSteps(onsetTimesSec: number[], stepSec: number): number {
  if (onsetTimesSec.length === 0 || !(stepSec > 0)) return 0;
  let sumSin = 0;
  let sumCos = 0;
  for (let i = 0; i < onsetTimesSec.length; i++) {
    const angle = 2 * Math.PI * (onsetTimesSec[i]! / stepSec);
    sumSin += Math.sin(angle);
    sumCos += Math.cos(angle);
  }
  if (Math.hypot(sumSin, sumCos) < 1e-9) return 0;
  const phase = Math.atan2(sumSin, sumCos) / (2 * Math.PI);
  return Math.max(-0.49, Math.min(0.49, phase));
}

/**
 * Estimates a clean, predictable BPM in [75, 145] from inter-onset intervals
 * by scoring 16th-note grid fit (normalized in fractions of a step, with optimal phase)
 * alongside a mild preference for [80, 140] BPM, even musical subdivisions, and the
 * natural IOI-derived tempo so it avoids 3/2x, 2x, or 0.5x octave/hemiola errors.
 * Falls back to `fallbackBpm` if fewer than 3 onsets are present.
 */
export function estimateBpmFromOnsets(onsetTimesSec: number[], fallbackBpm: number): number {
  const safeFallback = Number.isFinite(fallbackBpm) && fallbackBpm > 0
    ? Math.round(Math.min(180, Math.max(60, fallbackBpm)))
    : 122;
  if (onsetTimesSec.length < 3) return safeFallback;

  const iois: number[] = [];
  for (let i = 1; i < onsetTimesSec.length; i++) {
    const dt = onsetTimesSec[i]! - onsetTimesSec[i - 1]!;
    if (dt >= 0.08 && dt <= 2.0) iois.push(dt);
  }
  if (iois.length < 2) return safeFallback;

  iois.sort((a, b) => a - b);
  const medianIoi = iois[Math.floor(iois.length / 2)]!;
  let naturalBpm = 60 / medianIoi;
  while (naturalBpm < 75) naturalBpm *= 2;
  while (naturalBpm > 145) naturalBpm /= 2;

  let bestBpm = Math.round(Math.min(145, Math.max(75, naturalBpm)));
  let bestScore = Infinity;

  for (let bpm = 75; bpm <= 145; bpm++) {
    const stepSec = 15 / bpm;
    const phase = estimateGridPhaseSteps(onsetTimesSec, stepSec);

    let sumSqErr = 0;
    for (let i = 0; i < onsetTimesSec.length; i++) {
      const pos = onsetTimesSec[i]! / stepSec - phase;
      const err = pos - Math.round(pos);
      sumSqErr += err * err;
    }
    const mse = sumSqErr / onsetTimesSec.length;

    // Penalize tempi where a dominant majority of IOIs map to odd >=3 subdivisions
    // (e.g. 3/2x hemiola turning an even-eighth phrase into all dotted-eighths),
    // while allowing genuine mixed/dotted rhythms where only some IOIs are dotted.
    let oddLongCount = 0;
    for (let i = 0; i < iois.length; i++) {
      const s = Math.max(1, Math.round(iois[i]! / stepSec));
      if (s === 3 || s === 5 || s === 7) oddLongCount++;
    }
    const oddSubdivPenalty = oddLongCount / iois.length >= 0.6 ? 0.025 : 0;

    // Mild preference for [80, 140] BPM
    let rangePenalty = 0;
    if (bpm < 80) rangePenalty = (80 - bpm) * 0.002;
    else if (bpm > 140) rangePenalty = (bpm - 140) * 0.002;

    // Mild prior toward the natural power-of-2 IOI-derived tempo
    const priorPenalty = 0.015 * Math.abs(Math.log2(bpm / naturalBpm));

    const score = mse + oddSubdivPenalty + rangePenalty + priorPenalty;
    if (score < bestScore) {
      bestScore = score;
      bestBpm = bpm;
    }
  }

  return bestBpm;
}

function windowRms(samples: Float32Array, start: number, end: number): number {
  const s = Math.max(0, start);
  const e = Math.min(samples.length, end);
  if (e <= s) return 0;
  let sumSq = 0;
  for (let i = s; i < e; i++) sumSq += samples[i]! * samples[i]!;
  return Math.sqrt(sumSq / (e - s));
}

function medianNumber(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

interface PitchFrame {
  timeSec: number;
  localRms: number;
  midi: number | null;
}

/**
 * Splits a continuously voiced region only on deliberate legato pitch changes
 * where both the preceding pitch and the new pitch are stable for >= ~85ms,
 * while ignoring slow pitch drift, attack scoops, vibrato, and falling release tails.
 */
function splitLegatoRegion(
  frames: PitchFrame[],
  startIdx: number,
  endIdx: number,
  hopSec: number
): Array<{ startIdx: number; endIdx: number }> {
  const minHold = Math.max(4, Math.ceil(0.085 / hopSec));
  if (endIdx - startIdx + 1 < minHold * 2) {
    return [{ startIdx, endIdx }];
  }

  let regionPeakRms = 0;
  for (let k = startIdx; k <= endIdx; k++) {
    if (frames[k]!.localRms > regionPeakRms) regionPeakRms = frames[k]!.localRms;
  }
  const preWin = Math.max(3, Math.round(0.055 / hopSec));

  const result: Array<{ startIdx: number; endIdx: number }> = [];
  let curStart = startIdx;

  while (endIdx - curStart + 1 >= minHold * 2) {
    const skip = Math.min(Math.floor(minHold / 2), Math.round(0.04 / hopSec));
    let splitAt = -1;

    for (let i = curStart + minHold; i <= endIdx - minHold + 1; i++) {
      const refSlice: number[] = [];
      for (let k = curStart + skip; k < i; k++) {
        const m = frames[k]!.midi;
        if (m !== null) refSlice.push(m);
      }
      if (refSlice.length === 0) continue;
      const refMidi = medianNumber(refSlice);

      const nextSlice: number[] = [];
      const nextRms: number[] = [];
      for (let k = i; k < i + minHold; k++) {
        const m = frames[k]!.midi;
        if (m !== null) {
          nextSlice.push(m);
          nextRms.push(frames[k]!.localRms);
        }
      }
      if (nextSlice.length < minHold) continue;
      // Ignore quiet falling release tails at the end of a note
      if (regionPeakRms > 0 && medianNumber(nextRms) < regionPeakRms * 0.25) continue;

      const nextMed = medianNumber(nextSlice);
      if (Math.abs(nextMed - refMidi) < 1.8) continue;

      // Require a genuine local transition (rejects slow gradual pitch drift)
      const preSlice: number[] = [];
      for (let k = Math.max(curStart, i - preWin); k < i; k++) {
        const m = frames[k]!.midi;
        if (m !== null) preSlice.push(m);
      }
      if (preSlice.length === 0) continue;
      const preMed = medianNumber(preSlice);
      if (Math.abs(nextMed - preMed) < 1.2) continue;

      let stable = true;
      for (const m of nextSlice) {
        if (Math.abs(m - nextMed) > 0.65 || Math.abs(m - refMidi) < 1.2) {
          stable = false;
          break;
        }
      }
      if (stable) {
        splitAt = i;
        break;
      }
    }

    if (splitAt < 0) break;
    result.push({ startIdx: curStart, endIdx: splitAt - 1 });
    curStart = splitAt;
  }

  result.push({ startIdx: curStart, endIdx });
  return result;
}

/**
 * Offline hum/instrument-to-MIDI-clip analyzer operating on a single captured PCM buffer.
 * Supports multi-bar takes (1/2/4/8 bars, no % 16 wrap), onset/gap-based note segmentation
 * with stable-middle pitch estimation, Strudel `@N` note weights, and optional tempo estimation.
 */
export function analyzeHumTake(
  samples: Float32Array,
  sampleRate: number,
  bpm: number,
  key: string,
  options?: { estimateTempo?: boolean }
): AnalyzedClipResult {
  const safeBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : 122;
  const empty: AnalyzedClipResult = { clip: "", bpm: safeBpm, bars: 1, noteCount: 0 };
  if (samples.length === 0 || sampleRate <= 0) return empty;

  const trimmed = trimSilence(samples, sampleRate);
  if (trimmed.length === 0) return empty;

  const frameSize = sampleRate >= 32000 ? 2048 : 1024;
  const hop = frameSize >> 2;
  const hopSec = hop / sampleRate;
  const rmsWin = Math.max(64, Math.round(sampleRate * 0.01));

  let buf = trimmed;
  if (buf.length < frameSize) {
    const padded = new Float32Array(frameSize);
    padded.set(trimmed, 0);
    buf = padded;
  }

  // Pass 1: compute local RMS envelope and robust offline noise floor
  // (immune to loud unvoiced consonant bursts that would poison a causal floor tracker).
  const starts: number[] = [];
  const localRmsList: number[] = [];
  for (let start = 0; start + frameSize <= buf.length; start += hop) {
    const center = start + (frameSize >> 1);
    starts.push(start);
    localRmsList.push(windowRms(buf, center - (rmsWin >> 1), center + (rmsWin >> 1)));
  }
  if (starts.length === 0) return empty;

  const sortedRms = [...localRmsList].sort((a, b) => a - b);
  const p15 = sortedRms[Math.floor(sortedRms.length * 0.15)] ?? 0;
  const p90 = sortedRms[Math.floor(sortedRms.length * 0.90)] ?? 0;
  const minRms = Math.max(0.0035, Math.min(p15 * 2.2, p90 * 0.08));

  // Pass 2: continuous YIN pitch per frame
  const frames: PitchFrame[] = [];
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i]!;
    const center = start + (frameSize >> 1);
    const localRms = localRmsList[i]!;
    let midi: number | null = null;
    if (localRms >= minRms) {
      const hz = pitchHz(buf.subarray(start, start + frameSize), sampleRate, minRms);
      if (hz > 0 && Number.isFinite(hz)) {
        midi = 69 + 12 * Math.log2(hz / 440);
      }
    }
    frames.push({ timeSec: center / sampleRate, localRms, midi });
  }

  // Smooth isolated 1-frame pitch glitches (never fill real silence gaps)
  for (let i = 1; i < frames.length - 1; i++) {
    const prev = frames[i - 1]!.midi;
    const cur = frames[i]!.midi;
    const next = frames[i + 1]!.midi;
    if (prev !== null && cur !== null && next !== null) {
      if (Math.abs(cur - prev) >= 5 && Math.abs(cur - next) >= 5 && Math.abs(prev - next) <= 2.5) {
        frames[i]!.midi = (prev + next) / 2;
      }
    } else if (prev !== null && cur === null && next !== null) {
      const neighborRms = (frames[i - 1]!.localRms + frames[i + 1]!.localRms) / 2;
      if (frames[i]!.localRms >= neighborRms * 0.65 && Math.abs(prev - next) <= 2.0) {
        frames[i]!.midi = (prev + next) / 2;
      }
    }
  }

  // Primary segmentation: split ONLY on unvoiced gaps or clear RMS dip-then-rise re-articulations
  // (NOT on per-frame pitch drift/scoops).
  const voicedRegions: Array<{ startIdx: number; endIdx: number }> = [];
  let active: {
    startIdx: number;
    endIdx: number;
    peakRms: number;
    minRmsSincePeak: number;
    minIdxSincePeak: number;
    lastOnsetSec: number;
  } | null = null;

  const flushActive = (overrideEndIdx?: number) => {
    if (!active) return;
    const endIdx = overrideEndIdx !== undefined ? Math.max(active.startIdx, overrideEndIdx) : active.endIdx;
    voicedRegions.push({ startIdx: active.startIdx, endIdx });
    active = null;
  };

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]!;
    if (f.midi === null) {
      flushActive();
      continue;
    }
    if (!active) {
      active = {
        startIdx: i,
        endIdx: i,
        peakRms: f.localRms,
        minRmsSincePeak: f.localRms,
        minIdxSincePeak: i,
        lastOnsetSec: f.timeSec,
      };
      continue;
    }

    // Check for genuine dip-then-rise re-articulation (strict enough to ignore consonant plosive decay)
    const hadDip = active.minRmsSincePeak < active.peakRms * 0.45;
    const roseAfterDip =
      f.localRms > active.minRmsSincePeak * 1.8 && f.localRms > active.peakRms * 0.55;
    const refractoryOk = f.timeSec - active.lastOnsetSec >= 0.08;
    if (hadDip && roseAfterDip && refractoryOk) {
      flushActive(Math.max(active.startIdx, active.minIdxSincePeak - 1));
      active = {
        startIdx: i,
        endIdx: i,
        peakRms: f.localRms,
        minRmsSincePeak: f.localRms,
        minIdxSincePeak: i,
        lastOnsetSec: f.timeSec,
      };
      continue;
    }

    active.endIdx = i;
    if (f.localRms < active.minRmsSincePeak) {
      active.minRmsSincePeak = f.localRms;
      active.minIdxSincePeak = i;
    }
    if (!hadDip && f.localRms > active.peakRms) {
      active.peakRms = f.localRms;
      active.minRmsSincePeak = f.localRms;
      active.minIdxSincePeak = i;
    }
  }
  flushActive();

  if (voicedRegions.length === 0) return empty;

  // Secondary segmentation: split continuously voiced regions on deliberate legato pitch changes
  const splitRegions: Array<{ startIdx: number; endIdx: number }> = [];
  for (const reg of voicedRegions) {
    splitRegions.push(...splitLegatoRegion(frames, reg.startIdx, reg.endIdx, hopSec));
  }

  // Drop very short segments (< ~55ms) such as consonant bursts or brief transition glitches
  const minSegFrames = Math.max(2, Math.round(0.055 / hopSec));
  const filtered = splitRegions.filter((s) => s.endIdx - s.startIdx + 1 >= minSegFrames);
  const kept = filtered.length > 0 ? filtered : splitRegions;

  // Collect ONE core median continuous MIDI pitch per segment (skipping attack scoop & release tail),
  // then resolve all pitches together using global tuning offset + chromatic-first conservative snap.
  const t0 = frames[kept[0]!.startIdx]!.timeSec;
  const rawSegments: Array<{
    medMidi: number;
    startIdx: number;
    endIdx: number;
    startSec: number;
    endSec: number;
  }> = [];

  for (const seg of kept) {
    const len = seg.endIdx - seg.startIdx + 1;
    const skipStart = Math.min(Math.floor(len * 0.25), Math.round(0.045 / hopSec));
    const skipEnd = Math.min(Math.floor(len * 0.2), Math.round(0.03 / hopSec));
    const coreStart = seg.startIdx + skipStart;
    const coreEnd = Math.max(coreStart, seg.endIdx - skipEnd);

    const coreMidis: number[] = [];
    for (let k = coreStart; k <= coreEnd; k++) {
      const m = frames[k]!.midi;
      if (m !== null) coreMidis.push(m);
    }
    if (coreMidis.length === 0) continue;

    rawSegments.push({
      medMidi: medianNumber(coreMidis),
      startIdx: seg.startIdx,
      endIdx: seg.endIdx,
      startSec: Math.max(0, frames[seg.startIdx]!.timeSec - t0),
      endSec: Math.max(hopSec, frames[seg.endIdx]!.timeSec - t0 + hopSec),
    });
  }

  if (rawSegments.length === 0) return empty;

  const resolvedNotes = resolveMelodyPitches(
    rawSegments.map((s) => s.medMidi),
    key
  );
  const timedEvents = rawSegments.map((seg, i) => ({
    note: resolvedNotes[i]!,
    startIdx: seg.startIdx,
    endIdx: seg.endIdx,
    startSec: seg.startSec,
    endSec: seg.endSec,
  }));

  const effectiveBpm = options?.estimateTempo
    ? estimateBpmFromOnsets(
        timedEvents.map((e) => e.startSec),
        safeBpm
      )
    : safeBpm;

  const takeDurationSec = Math.max(
    trimmed.length / sampleRate - t0,
    timedEvents[timedEvents.length - 1]!.endSec
  );
  const bars = snapBarsToPowerOfTwo(takeDurationSec, effectiveBpm);
  const totalSteps = bars * 16;
  const barSec = 240 / effectiveBpm;
  const stepSec = barSec / 16;

  // Map onsets to 16th steps with optimal small global phase shift (no bar-end wrap, no overlap)
  const phaseSteps = estimateGridPhaseSteps(
    timedEvents.map((e) => e.startSec),
    stepSec
  );
  const placed: Array<{
    note: number;
    startStep: number;
    startIdx: number;
    endIdx: number;
    startSec: number;
    endSec: number;
  }> = [];
  for (const ev of timedEvents) {
    let startStep = Math.round(ev.startSec / stepSec - phaseSteps);
    if (startStep < 0) startStep = 0;

    const prev = placed[placed.length - 1];
    if (startStep >= totalSteps) {
      if (!prev || prev.startStep < totalSteps - 1) {
        startStep = totalSteps - 1;
      } else {
        continue;
      }
    }

    if (prev && startStep <= prev.startStep) {
      startStep = prev.startStep + 1;
      if (startStep >= totalSteps) continue;
    }

    placed.push({
      note: ev.note,
      startStep,
      startIdx: ev.startIdx,
      endIdx: ev.endIdx,
      startSec: ev.startSec,
      endSec: ev.endSec,
    });
  }

  // Compute @N durations: sustain across short vocal articulation/breath gaps (silent gap < 1 step),
  // preserve rests for genuine musical gaps.
  const quantized: WeightedMidiEvent[] = [];
  for (let i = 0; i < placed.length; i++) {
    const cur = placed[i]!;
    const next = placed[i + 1];
    const availableSteps = next
      ? Math.max(1, next.startStep - cur.startStep)
      : Math.max(1, totalSteps - cur.startStep);

    let durSteps: number;
    if (next) {
      let silentFrames = 0;
      for (let k = cur.endIdx + 1; k < next.startIdx; k++) {
        if (frames[k]!.localRms < minRms) silentFrames++;
      }
      const silentGapSec = silentFrames * hopSec;
      if (silentGapSec < stepSec) {
        durSteps = availableSteps;
      } else {
        const compensatedDurSec = cur.endSec - cur.startSec + 0.06;
        durSteps = Math.max(1, Math.min(availableSteps, Math.round(compensatedDurSec / stepSec)));
      }
    } else {
      const tailEndSec = Math.min(trimmed.length / sampleRate - t0, cur.endSec + 0.12);
      const compensatedDurSec = Math.max(cur.endSec - cur.startSec + 0.06, tailEndSec - cur.startSec);
      durSteps = Math.max(1, Math.min(availableSteps, Math.round(compensatedDurSec / stepSec)));
    }
    quantized.push({ note: cur.note, startStep: cur.startStep, durationSteps: durSteps });
  }

  const clip = midiWeightedClip(quantized, bars);
  return { clip, bpm: effectiveBpm, bars, noteCount: quantized.length };
}

/**
 * Offline hum-to-MIDI-clip analyzer operating on a single already-captured PCM buffer.
 */
export function analyzeHumBuffer(
  samples: Float32Array,
  sampleRate: number,
  bpm: number,
  key: string
): string {
  return analyzeHumTake(samples, sampleRate, bpm, key).clip;
}

/**
 * Offline beatbox-to-drum-clip analyzer with silence trimming, multi-bar support (1/2/4/8),
 * no % 16 wrap, and optional fresh-song tempo estimation.
 */
export function analyzeBeatboxTake(
  samples: Float32Array,
  sampleRate: number,
  bpm: number,
  options?: { estimateTempo?: boolean }
): AnalyzedClipResult {
  const safeBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : 122;
  const empty: AnalyzedClipResult = { clip: "", bpm: safeBpm, bars: 1, noteCount: 0 };
  if (sampleRate <= 0) return empty;
  const frameSize = sampleRate >= 32000 ? 1024 : 512;
  const hop = frameSize >> 2;
  if (samples.length < frameSize) return empty;

  const trimmed = trimSilence(samples, sampleRate, 0.008);
  if (trimmed.length === 0) return empty;

  let buf = trimmed;
  if (buf.length < frameSize) {
    const padded = new Float32Array(frameSize);
    padded.set(trimmed, 0);
    buf = padded;
  }

  const binHz = sampleRate / frameSize;
  const hopSec = hop / sampleRate;
  const hfStartBin = Math.max(1, Math.floor(3500 / binHz));
  const hannParsevalDenom = frameSize * frameSize * 0.375;

  // Pass 1: per-frame RMS, magnitude spectrum, and onset strength (broadband + high-frequency band)
  const frameStarts: number[] = [];
  const rmsArr: number[] = [];
  const hfRmsArr: number[] = [];
  const odfArr: number[] = [];
  const hfOdfArr: number[] = [];
  const mags: Float32Array[] = [];
  const prevDb = new Float32Array(frameSize >> 1);
  let prevRms = 0;
  let prevHfRms = 0;
  let globalPeakRms = 0;
  let globalPeakHfRms = 0;

  for (let start = 0; start + frameSize <= buf.length; start += hop) {
    const slice = buf.subarray(start, start + frameSize);
    let sumSq = 0;
    for (let i = 0; i < frameSize; i++) sumSq += slice[i]! * slice[i]!;
    const rms = Math.sqrt(sumSq / frameSize);
    if (rms > globalPeakRms) globalPeakRms = rms;

    const mag = fftMagnitudes(slice);
    let flux = 0;
    let hfFlux = 0;
    let hfPower = 0;
    const hfBinCount = Math.max(1, mag.length - hfStartBin);
    for (let i = 1; i < mag.length; i++) {
      const db = Math.max(0, 20 * Math.log10(mag[i]! + 1e-6) + 100) / 100;
      const d = db - prevDb[i]!;
      if (d > 0) {
        flux += d;
        if (i >= hfStartBin) hfFlux += d;
      }
      if (i >= hfStartBin) hfPower += mag[i]! * mag[i]!;
      prevDb[i] = db;
    }
    flux /= mag.length;
    hfFlux /= hfBinCount;

    const hfRms = Math.sqrt((2 * hfPower) / hannParsevalDenom);
    if (hfRms > globalPeakHfRms) globalPeakHfRms = hfRms;

    const rmsRise = Math.max(0, rms - prevRms);
    const hfRmsRise = Math.max(0, hfRms - prevHfRms);
    prevRms = rms;
    prevHfRms = hfRms;

    frameStarts.push(start);
    rmsArr.push(rms);
    hfRmsArr.push(hfRms);
    mags.push(mag);
    // Combine spectral flux (sensitive to hi-hats/consonants) with positive RMS rise (kicks/snares)
    odfArr.push(flux + rmsRise * 0.6);
    hfOdfArr.push(hfFlux + hfRmsRise * 0.6);
  }

  if (frameStarts.length === 0 || globalPeakRms < 0.008) return empty;

  // Pass 2: dual-path local-maximum peak picking (broadband + HF band for hats on kick tails)
  const localHalfWin = Math.max(4, Math.round(0.12 / hopSec));
  const minRefractorySec = 0.075;
  const minHitRms = Math.max(0.01, globalPeakRms * 0.045);
  const minHfHitRms = Math.max(0.005, globalPeakHfRms * 0.08, globalPeakRms * 0.012);
  const maxDecayFrames = Math.max(4, Math.ceil(0.22 / hopSec));

  const measureDecayMs = (envArr: number[], peakFrame: number): number => {
    const peakVal = envArr[peakFrame]!;
    if (!(peakVal > 0)) return 0;
    const dropThresh = peakVal * 0.22;
    const endIdx = Math.min(envArr.length - 1, peakFrame + maxDecayFrames);
    let lastAbove = peakFrame;
    for (let k = peakFrame + 1; k <= endIdx; k++) {
      const curVal = envArr[k]!;
      if (curVal < dropThresh) break;
      // Stop early if a distinct subsequent onset starts rising sharply
      if (k >= peakFrame + 3 && curVal > envArr[k - 1]! * 1.45 && curVal > peakVal * 0.35) {
        break;
      }
      lastAbove = k;
    }
    return (lastAbove - peakFrame + 1) * hopSec * 1000;
  };

  const rawHits: Array<{ timeSec: number; hit: "bd" | "sd" | "hh" }> = [];
  let lastHitSec = -1;

  for (let f = 0; f < odfArr.length; f++) {
    const cur = odfArr[f]!;
    const prev = f > 0 ? odfArr[f - 1]! : 0;
    const next = f + 1 < odfArr.length ? odfArr[f + 1]! : 0;
    const isPeak = cur >= prev && (f === odfArr.length - 1 || cur > next);

    const hfCur = hfOdfArr[f]!;
    const hfPrev = f > 0 ? hfOdfArr[f - 1]! : 0;
    const hfNext = f + 1 < hfOdfArr.length ? hfOdfArr[f + 1]! : 0;
    const isHfPeak = hfCur >= hfPrev && (f === hfOdfArr.length - 1 || hfCur > hfNext);

    if (!isPeak && !isHfPeak) continue;

    // Adaptive local mean in surrounding window (zero-padded outside trimmed audio boundaries)
    const lo = Math.max(0, f - localHalfWin);
    const hi = Math.min(odfArr.length - 1, f + localHalfWin);
    let sum = 0;
    let hfSum = 0;
    for (let k = lo; k <= hi; k++) {
      sum += odfArr[k]!;
      hfSum += hfOdfArr[k]!;
    }
    const winLen = localHalfWin * 2 + 1;
    const localMean = sum / winLen;
    const localHfMean = hfSum / winLen;

    const bodyEnd = Math.min(rmsArr.length - 1, f + 2);

    // Path A: broadband onset
    let broadbandOk = false;
    let bestFrame = f;
    let bestRms = rmsArr[f]!;
    if (isPeak && cur > Math.max(0.018, localMean * 1.9)) {
      for (let k = f + 1; k <= bodyEnd; k++) {
        if (rmsArr[k]! > bestRms) {
          bestRms = rmsArr[k]!;
          bestFrame = k;
        }
      }
      if (bestRms >= minHitRms) {
        if (f === 0) {
          broadbandOk = true;
        } else {
          // Reject decaying tail bumps (e.g. kick pitch sweep or release edge): a true broadband
          // onset must rise above the immediately preceding frame energy.
          const preRms = Math.min(rmsArr[f - 1]!, f > 1 ? rmsArr[f - 2]! : rmsArr[f - 1]!);
          if (bestRms > preRms * 1.35) broadbandOk = true;
        }
      }
    }

    // Path B: high-frequency-band onset (catches hi-hats sitting on a kick's low-frequency decay tail
    // without triggering on kick tails, which have negligible energy >= 3.5 kHz)
    let bestHfFrame = f;
    let bestHfRms = hfRmsArr[f]!;
    for (let k = f + 1; k <= bodyEnd; k++) {
      if (hfRmsArr[k]! > bestHfRms) {
        bestHfRms = hfRmsArr[k]!;
        bestHfFrame = k;
      }
    }
    const preRmsAtF = f > 0 ? Math.min(rmsArr[f - 1]!, f > 1 ? rmsArr[f - 2]! : rmsArr[f - 1]!) : 0;
    const preHfRmsAtF = f > 0 ? Math.min(hfRmsArr[f - 1]!, f > 1 ? hfRmsArr[f - 2]! : hfRmsArr[f - 1]!) : 0;
    const hfJump =
      bestHfRms >= minHfHitRms &&
      (f === 0 || (bestHfRms > preHfRmsAtF * 2.4 && bestHfRms - preHfRmsAtF >= minHfHitRms * 0.6));
    const hfOk = isHfPeak && hfCur > Math.max(0.025, localHfMean * 2.3) && hfJump;

    if (!broadbandOk && !hfOk) continue;

    const nowSec = frameStarts[f]! / sampleRate;
    if (lastHitSec >= 0 && nowSec - lastHitSec < minRefractorySec) continue;

    // Detect when a high-frequency transient (e.g. hi-hat) lands on top of a decaying low-frequency kick tail:
    // either broadband RMS didn't rise enough on its own, or significant low-frequency tail energy was already present.
    const onTail =
      f > 0 &&
      (!broadbandOk || (hfJump && preRmsAtF >= bestRms * 0.22 && preHfRmsAtF < preRmsAtF * 0.25));
    const useFrame = onTail ? bestHfFrame : bestFrame;
    const mag = mags[useFrame]!;
    const preMag = onTail ? mags[Math.max(0, f - 2)]! : null;
    const bodyStart = frameStarts[useFrame]!;
    const bodySlice = buf.subarray(bodyStart, bodyStart + frameSize);

    let power = 1e-12;
    let weighted = 0;
    let low180 = 0;
    let low350 = 0;
    let high5500 = 0;
    for (let i = 0; i < mag.length; i++) {
      const rawPow = mag[i]! * mag[i]!;
      const energy = preMag ? Math.max(0, rawPow - preMag[i]! * preMag[i]!) : rawPow;
      const freq = i * binHz;
      power += energy;
      weighted += energy * freq;
      if (freq < 180) low180 += energy;
      if (freq < 350) low350 += energy;
      if (freq >= 5500) high5500 += energy;
    }

    // Fallback to raw spectrum if pre-frame subtraction cancelled everything
    if (preMag && power <= 1e-10) {
      power = 1e-12;
      weighted = 0;
      low180 = 0;
      low350 = 0;
      high5500 = 0;
      for (let i = 0; i < mag.length; i++) {
        const energy = mag[i]! * mag[i]!;
        const freq = i * binHz;
        power += energy;
        weighted += energy * freq;
        if (freq < 180) low180 += energy;
        if (freq < 350) low350 += energy;
        if (freq >= 5500) high5500 += energy;
      }
    }

    const decayMs = measureDecayMs(onTail ? hfRmsArr : rmsArr, useFrame);
    // Normalize ZCR to 48 kHz equivalent so thresholds work identically at 22.05 kHz and 48 kHz
    const normZcr = zeroCrossingRate(bodySlice) * (sampleRate / 48000);
    const hit = classifyBeat(weighted / power, low180 / power, normZcr, {
      decayMs,
      lowMidFraction: low350 / power,
      highFraction: high5500 / power,
    });
    rawHits.push({ timeSec: nowSec, hit });
    lastHitSec = nowSec;
  }

  if (rawHits.length === 0) return empty;

  const t0 = rawHits[0]!.timeSec;
  const relHits = rawHits.map((h) => ({ timeSec: Math.max(0, h.timeSec - t0), hit: h.hit }));
  const effectiveBpm = options?.estimateTempo
    ? estimateBpmFromOnsets(
        relHits.map((h) => h.timeSec),
        safeBpm
      )
    : safeBpm;

  const takeDurationSec = Math.max(
    trimmed.length / sampleRate - t0,
    relHits[relHits.length - 1]!.timeSec
  );
  const bars = snapBarsToPowerOfTwo(takeDurationSec, effectiveBpm);
  const totalSteps = bars * 16;
  const barSec = 240 / effectiveBpm;
  const stepSec = barSec / 16;
  const phaseSteps = estimateGridPhaseSteps(
    relHits.map((h) => h.timeSec),
    stepSec
  );

  const drumGrid = new Map<number, Set<string>>();
  for (const h of relHits) {
    const rawStep = Math.round(h.timeSec / stepSec - phaseSteps);
    const step = Math.max(0, Math.min(totalSteps - 1, rawStep));
    const set = drumGrid.get(step) ?? new Set<string>();
    set.add(h.hit);
    drumGrid.set(step, set);
  }

  const drums = ["bd", "sd", "hh"].map((sound) => {
    const steps = Array.from({ length: totalSteps }, (_, i) => (drumGrid.get(i)?.has(sound) ? sound : "~"));
    return `s("${steps.join(" ")}")`;
  });
  const slowSuffix = bars > 1 ? `.slow(${bars})` : "";
  const clip = `stack(${drums.join(", ")}).gain(0.72)${slowSuffix}`;
  return { clip, bpm: effectiveBpm, bars, noteCount: relHits.length };
}

/**
 * Offline beatbox-to-drum-clip analyzer operating on a single already-captured PCM buffer.
 */
export function analyzeBeatboxBuffer(
  samples: Float32Array,
  sampleRate: number,
  bpm: number
): string {
  return analyzeBeatboxTake(samples, sampleRate, bpm).clip;
}

export function beginCapture(
  hum: boolean,
  key: string,
  position: () => number,
  status: (msg: string) => void,
  emit: (clip: string) => void
) {
  let closed = false;
  let stream: MediaStream | undefined;
  let ctx: AudioContext | undefined;
  let frame = 0;
  const humVotes = new Map<number, number[]>();
  const drumGrid = new Map<number, Set<string>>();

  function finish() {
    if (closed) return;
    closed = true;
    cancelAnimationFrame(frame);
    stream?.getTracks().forEach((track) => track.stop());
    if (ctx) void closeMicContext?.call(ctx);
    if (hum) {
      const stabilized = stabilizeHumGrid(humVotes);
      if (!stabilized.length) return emit("");
      return emit(midiClip(stabilized));
    }
    if (!drumGrid.size) return emit("");
    const drums = ["bd", "sd", "hh"].map((sound) => {
      const steps = Array.from({ length: 16 }, (_, i) => (drumGrid.get(i)?.has(sound) ? sound : "~"));
      return `s("${steps.join(" ")}")`;
    });
    emit(`stack(${drums.join(", ")}).gain(0.72)`);
  }

  async function listen() {
    ctx = new AudioContext();
    await ctx.resume();
    if (closed) return;
    // echoCancellation: true strips TV/speaker bleed so couch humming works without headphones!
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, autoGainControl: true, noiseSuppression: !hum },
    });
    if (closed) return stream.getTracks().forEach((track) => track.stop());
    const analyser = ctx.createAnalyser();
    analyser.fftSize = hum ? 2048 : 1024;
    analyser.smoothingTimeConstant = 0;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const spectrum = new Float32Array(analyser.frequencyBinCount);
    const prevMag = new Float32Array(analyser.frequencyBinCount);
    const rate = ctx.sampleRate;
    let floor = 0.004;
    let fluxFloor = 0.05;
    let lastHit = -1;
    status(hum ? "Hum now (YIN quiet-voice lock) · release H to loop" : "Beatbox now (flux onset lock) · release B to loop");

    function tick() {
      analyser.getFloatTimeDomainData(samples);
      const step = ((Math.round(position() * 16) % 16) + 16) % 16;
      const rms = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
      if (hum) {
        const minRms = Math.max(0.0035, floor * 1.65);
        const hz = pitchHz(samples, rate, minRms);
        const note = quantizePitch(hz, key);
        if (note !== null) {
          const arr = humVotes.get(step) ?? [];
          arr.push(note);
          humVotes.set(step, arr);
        } else {
          floor += (rms - floor) * 0.08;
        }
      } else {
        analyser.getFloatFrequencyData(spectrum);
        // Half-wave rectified spectral flux catches soft "t"/"k" consonant attacks too
        let flux = 0;
        for (let i = 1; i < spectrum.length; i++) {
          const mag = Math.max(0, spectrum[i]! + 100) / 100;
          const d = mag - prevMag[i]!;
          if (d > 0) flux += d;
          prevMag[i] = mag;
        }
        flux /= spectrum.length;
        const now = ctx!.currentTime;
        const onsetHit = (rms > Math.max(0.012, floor * 1.85) || flux > Math.max(0.015, fluxFloor * 2.1));
        if (onsetHit && now - lastHit > 0.062) {
          const hit = drumHit(spectrum, rate / analyser.fftSize, zeroCrossingRate(samples));
          const set = drumGrid.get(step) ?? new Set<string>();
          set.add(hit);
          drumGrid.set(step, set);
          lastHit = now;
        }
        floor += (rms - floor) * 0.18;
        fluxFloor += (flux - fluxFloor) * 0.18;
      }
      frame = requestAnimationFrame(tick);
    }
    tick();
  }

  void listen().catch(() => {
    if (closed) return;
    finish();
    status("Mic unavailable on HTTP/browser. Use Phone Remote Capture or MIDI (M).");
  });
  return finish;
}
