/**
 * Pure TypeScript 16-bit mono PCM WAV encoder & lightweight audio prep helpers
 * for reliable mobile (iOS Safari / Chrome) take capture over Tailscale.
 */

export const DEFAULT_TAKE_SAMPLE_RATE = 22050;

/**
 * Concatenates multiple Float32Array PCM chunks into a single contiguous buffer.
 */
export function concatFloat32Chunks(chunks: readonly Float32Array[]): Float32Array {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.length;
  }
  const out = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Computes the root-mean-square (RMS) amplitude of a mono PCM buffer.
 * Returns 0 for empty buffers.
 */
export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i] ?? 0;
    if (Number.isFinite(v)) {
      sumSq += v * v;
    }
  }
  return Math.sqrt(sumSq / samples.length);
}

/**
 * Downsamples a mono Float32Array from `fromRate` to `toRate` using
 * fractional box-averaging (anti-aliased decimation) to preserve pitch
 * and transient accuracy while shrinking upload size.
 * If `toRate >= fromRate` or inputs are invalid, returns a copy of `samples`.
 */
export function downsampleMono(
  samples: Float32Array,
  fromRate: number,
  toRate: number
): Float32Array {
  if (samples.length === 0) return new Float32Array(0);
  if (
    !Number.isFinite(fromRate) ||
    !Number.isFinite(toRate) ||
    fromRate <= 0 ||
    toRate <= 0 ||
    toRate >= fromRate
  ) {
    return new Float32Array(samples);
  }

  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(outLength);

  for (let i = 0; i < outLength; i++) {
    const start = i * ratio;
    const end = Math.min((i + 1) * ratio, samples.length);
    if (start >= samples.length) {
      out[i] = 0;
      continue;
    }

    const firstIdx = Math.floor(start);
    const lastIdx = Math.min(samples.length - 1, Math.ceil(end) - 1);

    let weightedSum = 0;
    let totalWeight = 0;

    for (let idx = firstIdx; idx <= lastIdx; idx++) {
      const segStart = Math.max(start, idx);
      const segEnd = Math.min(end, idx + 1);
      const weight = segEnd - segStart;
      if (weight > 0) {
        const s = samples[idx] ?? 0;
        weightedSum += (Number.isFinite(s) ? s : 0) * weight;
        totalWeight += weight;
      }
    }

    out[i] = totalWeight > 0 ? weightedSum / totalWeight : 0;
  }

  return out;
}

export interface TrimSilenceOptions {
  /** Amplitude threshold below which samples count as silence (default 0.008). */
  threshold?: number;
  /** Padding kept before first and after last active sample in ms (default 80). */
  padMs?: number;
  /** Minimum preserved duration in seconds (default 0.25). */
  minDurationSec?: number;
}

/**
 * Gently trims leading and trailing silence while preserving natural attack/release padding.
 * If the entire clip is below threshold, returns a copy unchanged so callers never lose audio.
 */
export function trimSilence(
  samples: Float32Array,
  sampleRate: number,
  opts: TrimSilenceOptions = {}
): Float32Array {
  if (samples.length === 0) return new Float32Array(0);
  const threshold = opts.threshold ?? 0.008;
  const padMs = opts.padMs ?? 80;
  const minDurationSec = opts.minDurationSec ?? 0.25;

  let firstActive = -1;
  let lastActive = -1;

  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i] ?? 0);
    if (Number.isFinite(v) && v >= threshold) {
      if (firstActive === -1) firstActive = i;
      lastActive = i;
    }
  }

  if (firstActive === -1 || lastActive === -1) {
    return new Float32Array(samples);
  }

  const safeRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : DEFAULT_TAKE_SAMPLE_RATE;
  const padSamples = Math.round((padMs / 1000) * safeRate);
  let start = Math.max(0, firstActive - padSamples);
  let end = Math.min(samples.length, lastActive + 1 + padSamples);

  const minSamples = Math.min(samples.length, Math.round(minDurationSec * safeRate));
  if (end - start < minSamples) {
    const deficit = minSamples - (end - start);
    const addBefore = Math.min(start, Math.floor(deficit / 2));
    start -= addBefore;
    end = Math.min(samples.length, start + minSamples);
    start = Math.max(0, end - minSamples);
  }

  return samples.slice(start, end);
}

export interface NormalizePeakOptions {
  /** Target peak amplitude in (0, 1] (default 0.89, ~ -1 dBFS). */
  targetPeak?: number;
  /** Maximum boost multiplier to avoid raising noise floor excessively (default 6). */
  maxGain?: number;
  /** Floor below which audio is considered silence and left untouched (default 0.001). */
  minPeak?: number;
}

/**
 * Gently scales peak amplitude toward `targetPeak` while preserving internal dynamics
 * and capping boost gain so quiet noise isn't over-amplified.
 */
export function normalizePeak(
  samples: Float32Array,
  opts: NormalizePeakOptions = {}
): Float32Array {
  if (samples.length === 0) return new Float32Array(0);
  const targetPeak = Math.min(1, Math.max(0.05, opts.targetPeak ?? 0.89));
  const maxGain = Math.max(1, opts.maxGain ?? 6);
  const minPeak = opts.minPeak ?? 0.001;

  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i] ?? 0);
    if (Number.isFinite(v) && v > peak) {
      peak = v;
    }
  }

  if (peak < minPeak) {
    return new Float32Array(samples);
  }

  const gain = peak > targetPeak ? targetPeak / peak : Math.min(maxGain, targetPeak / peak);
  if (Math.abs(gain - 1) < 0.01) {
    return new Float32Array(samples);
  }

  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i] ?? 0;
    const scaled = Number.isFinite(v) ? v * gain : 0;
    out[i] = Math.max(-1, Math.min(1, scaled));
  }
  return out;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

/**
 * Encodes a mono Float32Array PCM signal into a standard 16-bit signed PCM WAV ArrayBuffer.
 */
export function encodeMonoWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const safeRate =
    Number.isFinite(sampleRate) && sampleRate > 0
      ? Math.round(sampleRate)
      : DEFAULT_TAKE_SAMPLE_RATE;

  const numChannels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = safeRate * blockAlign;
  const dataByteLength = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  // RIFF chunk descriptor
  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(view, 8, "WAVE");

  // fmt sub-chunk
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true); // PCM subchunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, safeRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);

  // data sub-chunk
  writeAscii(view, 36, "data");
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const raw = samples[i] ?? 0;
    const clamped = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
    const int16 =
      clamped < 0
        ? Math.max(-32768, Math.round(clamped * 32768))
        : Math.min(32767, Math.round(clamped * 32767));
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return buffer;
}
