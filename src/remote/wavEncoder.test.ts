import { describe, expect, it } from "vitest";
import {
  computeRms,
  concatFloat32Chunks,
  downsampleMono,
  encodeMonoWav,
  normalizePeak,
  trimSilence,
} from "./wavEncoder";

function readAscii(view: DataView, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

describe("wavEncoder", () => {
  it("writes a valid 16-bit mono RIFF/WAVE header and sample rate", () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
    const buf = encodeMonoWav(samples, 22050);

    expect(buf.byteLength).toBe(44 + samples.length * 2);

    const view = new DataView(buf);
    expect(readAscii(view, 0, 4)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(36 + samples.length * 2);
    expect(readAscii(view, 8, 4)).toBe("WAVE");

    expect(readAscii(view, 12, 4)).toBe("fmt ");
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(22050);
    expect(view.getUint32(28, true)).toBe(22050 * 2); // byteRate
    expect(view.getUint16(32, true)).toBe(2); // blockAlign
    expect(view.getUint16(34, true)).toBe(16); // bitsPerSample

    expect(readAscii(view, 36, 4)).toBe("data");
    expect(view.getUint32(40, true)).toBe(samples.length * 2);
  });

  it("encodes PCM16 values accurately and clamps out-of-range / non-finite samples", () => {
    const samples = new Float32Array([0, 1, -1, 1.8, -2.5, 0.5, -0.5, Number.NaN, Number.POSITIVE_INFINITY]);
    const buf = encodeMonoWav(samples, 44100);
    const view = new DataView(buf);

    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(32767);
    expect(view.getInt16(48, true)).toBe(-32768);
    expect(view.getInt16(50, true)).toBe(32767);
    expect(view.getInt16(52, true)).toBe(-32768);
    expect(view.getInt16(54, true)).toBe(16384);
    expect(view.getInt16(56, true)).toBe(-16384);
    expect(view.getInt16(58, true)).toBe(0);
    expect(view.getInt16(60, true)).toBe(0);
  });

  it("handles empty sample buffers cleanly", () => {
    const buf = encodeMonoWav(new Float32Array(0), 22050);
    expect(buf.byteLength).toBe(44);
    const view = new DataView(buf);
    expect(view.getUint32(4, true)).toBe(36);
    expect(view.getUint32(40, true)).toBe(0);
  });

  it("downsamples 48kHz to 22050Hz while preserving duration and pitch of a 440Hz sine wave", () => {
    const fromRate = 48000;
    const toRate = 22050;
    const durationSec = 0.5;
    const freq = 440;
    const input = new Float32Array(Math.round(fromRate * durationSec));
    for (let i = 0; i < input.length; i++) {
      input[i] = Math.sin((2 * Math.PI * freq * i) / fromRate);
    }

    const down = downsampleMono(input, fromRate, toRate);
    expect(down.length).toBe(Math.round(toRate * durationSec));

    // Estimate frequency via positive-going zero crossings
    let crossings = 0;
    for (let i = 1; i < down.length; i++) {
      if ((down[i - 1] ?? 0) <= 0 && (down[i] ?? 0) > 0) {
        crossings++;
      }
    }
    const measuredFreq = crossings / durationSec;
    expect(Math.abs(measuredFreq - freq)).toBeLessThan(4);
  });

  it("returns a copy without upsampling when target rate >= source rate", () => {
    const input = new Float32Array([0.1, 0.2, 0.3, 0.4]);
    const same = downsampleMono(input, 22050, 22050);
    const higher = downsampleMono(input, 22050, 48000);

    expect(Array.from(same)).toEqual(Array.from(input));
    expect(Array.from(higher)).toEqual(Array.from(input));
    expect(same).not.toBe(input);
  });

  it("computes RMS accurately", () => {
    expect(computeRms(new Float32Array(0))).toBe(0);
    expect(computeRms(new Float32Array([0, 0, 0]))).toBe(0);
    expect(computeRms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5, 5);
  });

  it("trims leading and trailing silence while keeping padding", () => {
    const sr = 1000;
    const input = new Float32Array(1000);
    // Active region from 400ms to 600ms
    for (let i = 400; i < 600; i++) {
      input[i] = 0.4;
    }

    const trimmed = trimSilence(input, sr, { threshold: 0.01, padMs: 50, minDurationSec: 0.1 });
    // Expected: [350, 650) -> 300 samples
    expect(trimmed.length).toBe(300);
    expect(trimmed[0]).toBe(0);
    expect(trimmed[100]).toBeCloseTo(0.4, 5);
  });

  it("normalizes quiet signals gently and attenuates clipping signals", () => {
    const quiet = new Float32Array([0.05, -0.1, 0.025]);
    const boosted = normalizePeak(quiet, { targetPeak: 0.8, maxGain: 6 });
    // Peak 0.1 * maxGain(6) = 0.6 (capped by maxGain)
    expect(boosted[1]).toBeCloseTo(-0.6, 5);
    expect(boosted[0]).toBeCloseTo(0.3, 5);

    const loud = new Float32Array([1.5, -0.75]);
    const tamed = normalizePeak(loud, { targetPeak: 0.9 });
    expect(tamed[0]).toBeCloseTo(0.9, 5);
    expect(tamed[1]).toBeCloseTo(-0.45, 5);
  });

  it("concatenates float chunks cleanly", () => {
    const out = concatFloat32Chunks([
      new Float32Array([1, 2]),
      new Float32Array([]),
      new Float32Array([3, 4, 5]),
    ]);
    expect(Array.from(out)).toEqual([1, 2, 3, 4, 5]);
  });
});
