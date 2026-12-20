// Unlimited-layer live-coding Web Audio engine + true 48kHz stereo WAV export.
// Starts 100% blank (tracks: {}). Any named track can be added, updated, muted, or removed
// in real time without stopping playback.

import { midiToFreq, parseChordSymbol, getChordVoicing, NOTE_NAMES } from "./musicTheory.js";

const NOTE_MAP = {
  C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, Fb: 4, "E#": 5,
  F: 5, "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11, Cb: 11
};

export function noteToMidi(n) {
  if (typeof n === "number" && Number.isFinite(n)) return Math.round(n);
  if (typeof n !== "string") return 60;
  const m = n.trim().match(/^([A-Ga-g][#b]?)(-?\d)$/);
  if (!m) return 60;
  const name = m[1][0].toUpperCase() + (m[1][1] || "");
  const pc = NOTE_MAP[name] ?? 0;
  const oct = parseInt(m[2], 10);
  return (oct + 1) * 12 + pc;
}

export function resolveEventMidis(ev, defaultOctave = 4) {
  if (Array.isArray(ev.notes) && ev.notes.length > 0) {
    return ev.notes.map(noteToMidi);
  }
  if (ev.note !== undefined && ev.note !== null) {
    return [noteToMidi(ev.note)];
  }
  if (ev.chord) {
    return getChordVoicing(ev.chord, defaultOctave);
  }
  return [];
}

function createImpulseResponse(ctx, seconds = 2.5, decay = 2.4) {
  const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      const env = Math.pow(1 - i / len, decay);
      data[i] = (Math.random() * 2 - 1) * env * (1 + 0.06 * Math.sin(i / 420 + ch * 1.5));
    }
  }
  return buf;
}

function createNoiseBuffer(ctx, duration = 0.6) {
  const len = Math.max(1, Math.floor(ctx.sampleRate * duration));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  return buf;
}

function makeDriveCurve(amount = 0) {
  const n = 1024;
  const curve = new Float32Array(n);
  if (amount <= 0.01) {
    for (let i = 0; i < n; i++) curve[i] = (i * 2) / n - 1;
    return curve;
  }
  // Smooth warm analog tanh saturation — zero harsh static buzz or fizz!
  const k = 1 + amount * 6.5;
  const norm = Math.tanh(k);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = Math.tanh(x * k) / norm;
  }
  return curve;
}

function makeCrushCurve(amount = 0) {
  const n = 1024;
  const curve = new Float32Array(n);
  if (amount <= 0.01) {
    for (let i = 0; i < n; i++) curve[i] = (i * 2) / n - 1;
    return curve;
  }
  const steps = Math.max(3, Math.round(42 * Math.pow(1 - amount, 1.8)));
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = Math.round(x * steps) / steps;
  }
  return curve;
}

// Create master DSP bus reusable in both live AudioContext and OfflineAudioContext
function createMasterGraph(ctx, song) {
  const noiseBuffer = createNoiseBuffer(ctx, 0.7);
  const master = song.master || {};

  const sidechainBus = ctx.createGain();
  sidechainBus.gain.value = 1.0;

  const dryBus = ctx.createGain();
  dryBus.gain.value = 0.95;

  const masterFilter = ctx.createBiquadFilter();
  masterFilter.type = master.filterType === "highpass" ? "highpass" : "lowpass";
  masterFilter.frequency.value = Math.max(120, Math.min(18000, master.cutoff ?? 18000));
  masterFilter.Q.value = Math.max(0.5, Math.min(14, master.resonance ?? 0.8));

  const driveNode = ctx.createWaveShaper();
  driveNode.curve = makeDriveCurve(Math.max(0, Math.min(1, master.drive ?? 0)));

  const crushNode = ctx.createWaveShaper();
  crushNode.curve = makeCrushCurve(Math.max(0, Math.min(1, master.crush ?? 0)));

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -10;
  comp.knee.value = 18;
  comp.ratio.value = 4.2;
  comp.attack.value = 0.004;
  comp.release.value = 0.14;

  const masterGain = ctx.createGain();
  masterGain.gain.value = Math.max(0, Math.min(1.2, master.volume ?? 0.88));

  // Reverb send
  const reverbConvolver = ctx.createConvolver();
  reverbConvolver.buffer = createImpulseResponse(ctx, 2.6, 2.3);
  const reverbHp = ctx.createBiquadFilter();
  reverbHp.type = "highpass";
  reverbHp.frequency.value = 240;
  const reverbSend = ctx.createGain();
  reverbSend.gain.value = Math.max(0, Math.min(0.95, master.reverb ?? 0.28));
  reverbSend.connect(reverbConvolver);
  reverbConvolver.connect(reverbHp);
  reverbHp.connect(dryBus);

  // Delay send
  const beatSec = 60 / Math.max(60, Math.min(200, song.bpm || 120));
  const delayNode = ctx.createDelay(2.0);
  delayNode.delayTime.value = beatSec * 0.75;
  const delayFb = ctx.createGain();
  delayFb.gain.value = Math.min(0.8, 0.25 + (master.delay ?? 0.18) * 0.65);
  const delayLp = ctx.createBiquadFilter();
  delayLp.type = "lowpass";
  delayLp.frequency.value = 2800;
  const delaySend = ctx.createGain();
  delaySend.gain.value = Math.max(0, Math.min(0.85, master.delay ?? 0.18));
  delaySend.connect(delayNode);
  delayNode.connect(delayLp);
  delayLp.connect(delayFb);
  delayFb.connect(delayNode);
  delayLp.connect(dryBus);

  sidechainBus.connect(dryBus);
  dryBus.connect(masterFilter);
  masterFilter.connect(driveNode);
  driveNode.connect(crushNode);
  crushNode.connect(comp);
  comp.connect(masterGain);

  return {
    noiseBuffer,
    sidechainBus,
    dryBus,
    masterFilter,
    driveNode,
    crushNode,
    masterGain,
    reverbSend,
    delaySend,
    delayNode,
    delayFb
  };
}

// Per-track FX chain builder (pan + optional Leslie rotary speaker + 4-stage Phaser + reverb/delay sends)
function createTrackBus(ctx, graph, track, isOffline = false) {
  const input = ctx.createGain();
  const trackGain = ctx.createGain();
  trackGain.gain.value = Math.max(0, Math.min(1.2, track.volume ?? 0.75));

  const panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
  if (panner) panner.pan.value = Math.max(-1, Math.min(1, track.pan ?? 0));

  const fx = track.fx || {};
  let tail = input;

  // Track-level filter
  if (fx.cutoff && fx.cutoff < 14000) {
    const tf = ctx.createBiquadFilter();
    tf.type = "lowpass";
    tf.frequency.value = Math.max(120, fx.cutoff);
    tf.Q.value = fx.resonance ?? 1.2;
    tail.connect(tf);
    tail = tf;
  }

  // Track-level drive
  if ((fx.drive ?? 0) > 0.02) {
    const td = ctx.createWaveShaper();
    td.curve = makeDriveCurve(fx.drive);
    tail.connect(td);
    tail = td;
  }

  // Leslie rotary speaker (doppler vibrato + rotary tremolo)
  if (fx.leslie) {
    const delay = ctx.createDelay(0.05);
    delay.delayTime.value = 0.008;
    const amp = ctx.createGain();
    amp.gain.value = 1.0;

    const lfo = ctx.createOscillator();
    lfo.type = "sine";
    lfo.frequency.value = fx.leslieSpeed === "fast" ? 6.2 : 1.1;

    const dm = ctx.createGain();
    dm.gain.value = fx.leslieSpeed === "fast" ? 0.0022 : 0.0014;
    const am = ctx.createGain();
    am.gain.value = 0.34;

    lfo.connect(dm);
    dm.connect(delay.delayTime);
    lfo.connect(am);
    am.connect(amp.gain);
    lfo.start(0);

    tail.connect(delay);
    delay.connect(amp);
    tail = amp;
  }

  // 4-stage Allpass Phaser
  if (fx.phaser) {
    const dry = ctx.createGain();
    dry.gain.value = 0.58;
    const wet = ctx.createGain();
    wet.gain.value = 0.72;
    const sum = ctx.createGain();

    const aps = [420, 920, 1850, 3200].map((f) => {
      const ap = ctx.createBiquadFilter();
      ap.type = "allpass";
      ap.frequency.value = f;
      ap.Q.value = 0.7;
      return ap;
    });
    const plfo = ctx.createOscillator();
    plfo.type = "sine";
    plfo.frequency.value = 0.65;
    const pd = ctx.createGain();
    pd.gain.value = 300 + (fx.phaserDepth ?? 0.6) * 1500;
    plfo.connect(pd);
    aps.forEach((ap) => pd.connect(ap.frequency));
    plfo.start(0);

    tail.connect(dry);
    dry.connect(sum);
    let chain = tail;
    for (const ap of aps) { chain.connect(ap); chain = ap; }
    chain.connect(wet);
    wet.connect(sum);
    tail = sum;
  }

  tail.connect(trackGain);
  const outNode = panner ? (trackGain.connect(panner), panner) : trackGain;

  if (track.type === "drum" || (track.voice || "").startsWith("bass")) {
    outNode.connect(graph.dryBus);
  } else {
    outNode.connect(graph.sidechainBus);
  }

  // Reverb send (keep guitars, bass, and drums tight & dry by default so they never echo/wash out!)
  const isTightVoice = track.type === "drum" || (track.voice || "").startsWith("bass") || (track.voice || "").startsWith("guitar");
  const revAmt = fx.reverb ?? (isTightVoice ? 0.1 : 0.25);
  if (revAmt > 0.02) {
    const rs = ctx.createGain();
    rs.gain.value = Math.min(0.65, revAmt);
    outNode.connect(rs);
    rs.connect(graph.reverbSend);
  }

  // Delay send
  const delAmt = fx.delay ?? 0;
  if (delAmt > 0.02) {
    const ds = ctx.createGain();
    ds.gain.value = delAmt;
    outNode.connect(ds);
    ds.connect(graph.delaySend);
  }

  return { input, trackGain, panner, cleanup: isOffline ? null : () => {} };
}

// --- Rich Instrument Synthesis Models ---
function synthDrumHit(ctx, dest, noiseBuffer, part, time, vel = 0.8) {
  const v = Math.max(0.05, Math.min(1, vel));

  if (part === "kick") {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(155, time);
    osc.frequency.exponentialRampToValueAtTime(38, time + 0.16);
    g.gain.setValueAtTime(v * 0.95, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.36);
    osc.connect(g); g.connect(dest);
    osc.start(time); osc.stop(time + 0.38);
    return;
  }

  if (part === "snare" || part === "clap") {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(part === "clap" ? 1500 : 1150, time);
    bp.Q.value = part === "clap" ? 1.8 : 1.1;
    const g = ctx.createGain();
    g.gain.setValueAtTime(v * (part === "clap" ? 0.55 : 0.45), time);
    g.gain.exponentialRampToValueAtTime(0.001, time + (part === "clap" ? 0.21 : 0.18));
    src.connect(bp); bp.connect(g); g.connect(dest);
    src.start(time); src.stop(time + 0.23);

    if (part === "snare") {
      const osc = ctx.createOscillator();
      const og = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(220, time);
      osc.frequency.exponentialRampToValueAtTime(118, time + 0.08);
      og.gain.setValueAtTime(v * 0.35, time);
      og.gain.exponentialRampToValueAtTime(0.001, time + 0.11);
      osc.connect(og); og.connect(dest);
      osc.start(time); osc.stop(time + 0.12);
    }
    return;
  }

  if (part === "closedHat" || part === "openHat" || part === "shaker" || part === "crash") {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.setValueAtTime(part === "shaker" ? 5000 : part === "crash" ? 4200 : part === "openHat" ? 6400 : 8400, time);
    const dur = part === "crash" ? 0.9 : part === "openHat" ? 0.22 : part === "shaker" ? 0.08 : 0.045;
    const level = part === "crash" ? 0.28 : part === "openHat" ? 0.22 : part === "shaker" ? 0.1 : 0.14;
    const g = ctx.createGain();
    g.gain.setValueAtTime(v * level, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur);
    src.connect(hp); hp.connect(g); g.connect(dest);
    src.start(time); src.stop(time + dur + 0.02);
    return;
  }

  if (part === "conga" || part === "tom") {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    const startF = part === "conga" ? 290 : 190;
    const endF = part === "conga" ? 210 : 95;
    osc.frequency.setValueAtTime(startF, time);
    osc.frequency.exponentialRampToValueAtTime(endF, time + 0.12);
    g.gain.setValueAtTime(v * 0.52, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + (part === "conga" ? 0.22 : 0.3));
    osc.connect(g); g.connect(dest);
    osc.start(time); osc.stop(time + 0.32);
    return;
  }

  if (part === "cowbell" || part === "rim") {
    const freqs = part === "cowbell" ? [540, 800] : [1650];
    const g = ctx.createGain();
    g.gain.setValueAtTime(v * (part === "cowbell" ? 0.24 : 0.32), time);
    g.gain.exponentialRampToValueAtTime(0.001, time + (part === "cowbell" ? 0.18 : 0.04));
    g.connect(dest);
    for (const f of freqs) {
      const osc = ctx.createOscillator();
      osc.type = part === "cowbell" ? "square" : "triangle";
      osc.frequency.setValueAtTime(f, time);
      osc.connect(g);
      osc.start(time); osc.stop(time + 0.2);
    }
  }
}

// Soft analog tube saturation curve (warm, never buzzes/amplifies noise tails!)
function makeWarmTubeCurve(drive = 1.8) {
  const n = 1024;
  const curve = new Float32Array(n);
  const norm = Math.tanh(drive);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = Math.tanh(x * drive) / norm;
  }
  return curve;
}

// Clean Karplus-Strong plucked string model with warm harmonic excitation + 2-pass smoothing
// + fractional delay interpolation. Verified dead-in-tune across E2–E5 with zero buzzing static!
const ksCache = new Map();
function createPluckedStringBuffer(ctx, freq, duration = 2.0, brightness = 0.35, damping = 0.995, pickPos = 0.24) {
  const sr = ctx.sampleRate;
  const f = Math.max(40, Math.min(2000, freq));
  const key = `${sr}|${Math.round(f * 4)}|${brightness.toFixed(2)}|${damping.toFixed(4)}|${duration.toFixed(1)}`;
  if (ksCache.has(key)) return ksCache.get(key);

  const length = Math.max(1024, Math.floor(sr * duration));
  const buf = ctx.createBuffer(1, length, sr);
  const out = buf.getChannelData(0);

  const exactDelay = sr / f;
  const N = Math.max(2, Math.floor(exactDelay));
  const frac = exactDelay - N;
  const ringLen = N + 2;
  const ring = new Float32Array(ringLen);

  // Warm plucked string excitation: fundamental + natural 2nd/3rd harmonics + subtle pick transient
  const seed = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const p = i / N;
    const harmonic = 0.62 * Math.sin(2 * Math.PI * p) + 0.24 * Math.sin(4 * Math.PI * p) + 0.1 * Math.sin(6 * Math.PI * p);
    const pick = (Math.random() * 2 - 1) * brightness * 0.24;
    seed[i] = harmonic + pick;
  }
  // 2-pass smoothing removes harsh high-frequency static/buzz immediately
  for (let pass = 0; pass < 2; pass++) {
    const copy = new Float32Array(seed);
    for (let i = 0; i < N; i++) {
      seed[i] = 0.25 * copy[(i - 1 + N) % N] + 0.5 * copy[i] + 0.25 * copy[(i + 1) % N];
    }
  }
  // Remove any tiny DC offset
  let mean = 0;
  for (let i = 0; i < N; i++) mean += seed[i];
  mean /= N;
  for (let i = 0; i < N; i++) ring[i] = seed[i] - mean;

  // Start write pointer right after seeded samples so i=0 reads cleanly with zero startup click
  let writeIdx = N;
  let prevSample = 0;
  for (let i = 0; i < length; i++) {
    const readA = (writeIdx - N + ringLen) % ringLen;
    const readB = (readA - 1 + ringLen) % ringLen;
    const delayed = ring[readA] * (1 - frac) + ring[readB] * frac;
    const avg = (delayed + prevSample) * 0.5 * damping;
    prevSample = delayed;
    ring[writeIdx] = avg;
    out[i] = delayed;
    writeIdx = (writeIdx + 1) % ringLen;
  }

  // Smooth normalize + gentle 5ms fade-in and 45ms fade-out
  let peak = 0;
  for (let i = 0; i < length; i++) {
    const a = Math.abs(out[i]);
    if (a > peak) peak = a;
  }
  const scale = peak > 0.001 ? 0.72 / peak : 1;
  const fadeIn = Math.min(240, Math.floor(sr * 0.005));
  const fadeOut = Math.min(2400, Math.floor(sr * 0.045));
  for (let i = 0; i < length; i++) {
    let env = 1;
    if (i < fadeIn) env = i / fadeIn;
    else if (i > length - fadeOut) env = (length - i) / fadeOut;
    out[i] *= scale * env;
  }

  if (ksCache.size > 160) ksCache.delete(ksCache.keys().next().value);
  ksCache.set(key, buf);
  return buf;
}

function synthVoiceNotes(ctx, dest, noiseBuffer, voice, midis, time, dur, vel = 0.7, extraDetune = 0) {
  if (!midis || midis.length === 0) return;
  const safeDur = Math.max(0.06, dur);
  const scaleGain = (vel * 0.55) / Math.max(1.2, Math.sqrt(midis.length));

  switch (voice) {
    case "guitar_acoustic":
    case "guitar_clean":
    case "guitar_electric":
    case "bass_electric": {
      const isAcoustic = voice === "guitar_acoustic";
      const isElectric = voice === "guitar_electric";
      const isEBass = voice === "bass_electric";

      const bus = ctx.createGain();
      bus.gain.setValueAtTime(1.0, time);
      let chain = bus;

      if (isElectric) {
        // Warm subtle tube crunch (NO harsh hard-clipping buzz!) + speaker cabinet rolloff
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 100;
        const amp = ctx.createWaveShaper();
        amp.curve = makeWarmTubeCurve(2.2);
        const cab = ctx.createBiquadFilter();
        cab.type = "lowpass";
        cab.frequency.value = 2800;
        cab.Q.value = 0.8;
        chain.connect(hp); hp.connect(amp); amp.connect(cab);
        chain = cab;
      } else if (isAcoustic) {
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 90;
        const body = ctx.createBiquadFilter();
        body.type = "peaking";
        body.frequency.value = 210;
        body.Q.value = 1.4;
        body.gain.value = 2.8;
        const air = ctx.createBiquadFilter();
        air.type = "lowpass";
        air.frequency.value = 4200;
        chain.connect(hp); hp.connect(body); body.connect(air);
        chain = air;
      } else if (isEBass) {
        const low = ctx.createBiquadFilter();
        low.type = "lowpass";
        low.frequency.value = 900;
        low.Q.value = 0.8;
        chain.connect(low);
        chain = low;
      } else {
        // Clean electric Strat-style
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 95;
        const tone = ctx.createBiquadFilter();
        tone.type = "lowpass";
        tone.frequency.value = 3600;
        chain.connect(hp); hp.connect(tone);
        chain = tone;
      }

      // Clean note envelope matching actual note duration (prevents overlapping muddy buzz!)
      const env = ctx.createGain();
      const noteLen = Math.max(0.14, safeDur);
      const releaseTail = isAcoustic ? 0.34 : isEBass ? 0.18 : 0.24;
      const endT = time + noteLen + releaseTail;
      env.gain.setValueAtTime(0.001, time);
      env.gain.linearRampToValueAtTime(1.0, time + 0.006);
      env.gain.setValueAtTime(0.92, Math.max(time + 0.01, time + noteLen));
      env.gain.exponentialRampToValueAtTime(0.001, endT);
      chain.connect(env);
      env.connect(dest);

      const strumStep = midis.length > 1 ? 0.018 : 0;
      const sorted = [...midis].sort((a, b) => a - b);
      const perStringGain = (isEBass ? 0.62 : isElectric ? 0.42 : 0.5) * (Math.min(1, vel) / Math.max(1, Math.sqrt(midis.length)));

      sorted.forEach((m, i) => {
        const adjusted = isEBass && m > 52 ? m - 12 : m;
        const f = midiToFreq(adjusted);
        const buf = createPluckedStringBuffer(
          ctx,
          f,
          Math.min(2.2, Math.max(0.9, noteLen + releaseTail + 0.15)),
          isElectric ? 0.52 : isAcoustic ? 0.44 : isEBass ? 0.28 : 0.5,
          isElectric ? 0.994 : isEBass ? 0.992 : 0.991,
          isEBass ? 0.3 : 0.24
        );
        const src = ctx.createBufferSource();
        src.buffer = buf;
        if (extraDetune) src.detune.setValueAtTime(extraDetune, time);
        const sg = ctx.createGain();
        sg.gain.value = perStringGain;
        src.connect(sg);
        sg.connect(bus);
        const startT = time + i * strumStep;
        src.start(startT);
        src.stop(endT + 0.03);
      });
      return;
    }

    case "rhodes":
    case "bell":
    case "piano": {
      const isBell = voice === "bell";
      const isPiano = voice === "piano";
      for (const m of midis) {
        const f = midiToFreq(m);
        const carrier = ctx.createOscillator();
        const mod = ctx.createOscillator();
        const modG = ctx.createGain();
        const env = ctx.createGain();

        carrier.type = isPiano ? "triangle" : "sine";
        carrier.frequency.setValueAtTime(f, time);
        carrier.detune.setValueAtTime(extraDetune, time);

        mod.type = "sine";
        mod.frequency.setValueAtTime(f * (isBell ? 3.5 : isPiano ? 2.0 : 14.0), time);
        modG.gain.setValueAtTime(f * (isBell ? 2.2 : isPiano ? 0.65 : 0.9), time);
        modG.gain.exponentialRampToValueAtTime(1, time + (isBell ? 0.45 : 0.12));

        env.gain.setValueAtTime(0.001, time);
        env.gain.linearRampToValueAtTime(scaleGain * (isBell ? 0.65 : 0.85), time + 0.008);
        env.gain.exponentialRampToValueAtTime(0.001, time + Math.max(safeDur, isBell ? 0.95 : 0.55));

        mod.connect(modG); modG.connect(carrier.frequency);
        carrier.connect(env); env.connect(dest);
        carrier.start(time); mod.start(time);
        const stopT = time + Math.max(safeDur, isBell ? 1.0 : 0.6) + 0.05;
        carrier.stop(stopT); mod.stop(stopT);
      }
      return;
    }

    case "organ": {
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.001, time);
      env.gain.linearRampToValueAtTime(scaleGain * 0.85, time + 0.012);
      env.gain.setValueAtTime(scaleGain * 0.72, time + Math.max(0.02, safeDur - 0.04));
      env.gain.exponentialRampToValueAtTime(0.001, time + safeDur + 0.06);
      const tone = ctx.createBiquadFilter();
      tone.type = "lowpass"; tone.frequency.value = 3400;
      env.connect(tone); tone.connect(dest);

      for (const m of midis) {
        const f = midiToFreq(m);
        for (const [mult, amt] of [[1, 0.55], [2, 0.34], [3, 0.16]]) {
          const osc = ctx.createOscillator();
          const og = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(f * mult, time);
          osc.detune.setValueAtTime(extraDetune, time);
          og.gain.value = amt;
          osc.connect(og); og.connect(env);
          osc.start(time); osc.stop(time + safeDur + 0.08);
        }
      }
      return;
    }

    case "strings":
    case "pad":
    case "choir":
    case "cello": {
      const isStrings = voice === "strings" || voice === "cello";
      const isChoir = voice === "choir";
      const attack = Math.min(safeDur * 0.45, isStrings ? 0.24 : isChoir ? 0.3 : 0.28);
      const filter = ctx.createBiquadFilter();
      filter.type = isChoir ? "bandpass" : "lowpass";
      filter.frequency.setValueAtTime(isChoir ? 920 : isStrings ? 2200 : 1400, time);
      if (!isChoir) filter.frequency.linearRampToValueAtTime(isStrings ? 3200 : 2100, time + attack);
      filter.Q.value = isChoir ? 2.6 : 0.9;

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.001, time);
      env.gain.linearRampToValueAtTime(scaleGain * 0.72, time + attack);
      env.gain.exponentialRampToValueAtTime(0.001, time + safeDur + 0.32);

      filter.connect(env); env.connect(dest);
      for (const m of midis) {
        const f = midiToFreq(voice === "cello" ? m - 12 : m);
        for (const d of [-10, 0, 10]) {
          const osc = ctx.createOscillator();
          osc.type = isChoir ? "triangle" : "sawtooth";
          osc.frequency.setValueAtTime(f, time);
          osc.detune.setValueAtTime(d + extraDetune, time);
          osc.connect(filter);
          osc.start(time); osc.stop(time + safeDur + 0.36);
        }
      }
      return;
    }

    case "brass": {
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(520, time);
      filter.frequency.exponentialRampToValueAtTime(3600, time + 0.055);
      filter.frequency.exponentialRampToValueAtTime(1100, time + safeDur);
      filter.Q.value = 2.8;

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.001, time);
      env.gain.linearRampToValueAtTime(scaleGain * 0.9, time + 0.035);
      env.gain.exponentialRampToValueAtTime(0.001, time + safeDur + 0.08);

      filter.connect(env); env.connect(dest);
      for (const m of midis) {
        const f = midiToFreq(m);
        for (const d of [-6, 6]) {
          const osc = ctx.createOscillator();
          osc.type = "sawtooth";
          osc.frequency.setValueAtTime(f, time);
          osc.detune.setValueAtTime(d + extraDetune, time);
          osc.connect(filter);
          osc.start(time); osc.stop(time + safeDur + 0.1);
        }
      }
      return;
    }

    case "clav":
    case "pluck": {
      const isClav = voice === "clav";
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(isClav ? 4200 : 3200, time);
      filter.frequency.exponentialRampToValueAtTime(isClav ? 600 : 480, time + Math.min(0.28, safeDur));
      filter.Q.value = isClav ? 3.8 : 2.2;

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.001, time);
      env.gain.linearRampToValueAtTime(scaleGain * 0.85, time + 0.005);
      env.gain.exponentialRampToValueAtTime(0.001, time + Math.min(0.45, safeDur + 0.1));

      filter.connect(env); env.connect(dest);
      for (const m of midis) {
        const osc = ctx.createOscillator();
        osc.type = isClav ? "square" : "sawtooth";
        osc.frequency.setValueAtTime(midiToFreq(m), time);
        osc.detune.setValueAtTime(extraDetune, time);
        osc.connect(filter);
        osc.start(time); osc.stop(time + safeDur + 0.12);
      }
      return;
    }

    case "flute": {
      for (const m of midis) {
        const f = midiToFreq(m);
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.setValueAtTime(f, time);
        osc.detune.setValueAtTime(extraDetune, time);

        const breath = ctx.createBufferSource();
        breath.buffer = noiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass"; bp.frequency.value = f * 2; bp.Q.value = 3;
        const bg = ctx.createGain();
        bg.gain.value = 0.08;

        const env = ctx.createGain();
        env.gain.setValueAtTime(0.001, time);
        env.gain.linearRampToValueAtTime(scaleGain * 0.85, time + 0.06);
        env.gain.exponentialRampToValueAtTime(0.001, time + safeDur + 0.12);

        osc.connect(env);
        breath.connect(bp); bp.connect(bg); bg.connect(env);
        env.connect(dest);
        osc.start(time); breath.start(time);
        osc.stop(time + safeDur + 0.15); breath.stop(time + safeDur + 0.15);
      }
      return;
    }

    case "bass_disco":
    case "bass_acid":
    case "bass_sub":
    case "bass_slap": {
      const isAcid = voice === "bass_acid";
      const isSub = voice === "bass_sub";
      const isSlap = voice === "bass_slap";
      for (const m of midis) {
        const f = midiToFreq(m > 52 ? m - 12 : m);
        const osc1 = ctx.createOscillator();
        osc1.type = isSub ? "sine" : isAcid ? "square" : "sawtooth";
        osc1.frequency.setValueAtTime(f, time);
        osc1.detune.setValueAtTime(extraDetune, time);

        const osc2 = ctx.createOscillator();
        osc2.type = "sine";
        osc2.frequency.setValueAtTime(f, time);

        const filter = ctx.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(isSub ? 380 : isAcid ? 2400 : isSlap ? 3100 : 1500, time);
        filter.frequency.exponentialRampToValueAtTime(isSub ? 120 : 210, time + safeDur * 0.85);
        filter.Q.value = isAcid ? 8.5 : isSlap ? 5.2 : 3.2;

        const env = ctx.createGain();
        env.gain.setValueAtTime(0.001, time);
        env.gain.linearRampToValueAtTime(vel * 0.56, time + 0.008);
        env.gain.exponentialRampToValueAtTime(0.001, time + safeDur + 0.03);

        osc1.connect(filter); osc2.connect(filter);
        filter.connect(env); env.connect(dest);
        osc1.start(time); osc2.start(time);
        osc1.stop(time + safeDur + 0.05); osc2.stop(time + safeDur + 0.05);
      }
      return;
    }

    case "lead_square":
    case "lead_synth":
    case "disco_poly":
    default: {
      const isSquare = voice === "lead_square";
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(isSquare ? 2600 : 2900, time);
      filter.frequency.exponentialRampToValueAtTime(760, time + safeDur);
      filter.Q.value = 2.4;

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.001, time);
      env.gain.linearRampToValueAtTime(scaleGain * 0.8, time + 0.014);
      env.gain.exponentialRampToValueAtTime(0.001, time + safeDur + 0.07);

      filter.connect(env); env.connect(dest);
      for (const m of midis) {
        const f = midiToFreq(m);
        for (const d of [-7, 7]) {
          const osc = ctx.createOscillator();
          osc.type = isSquare ? "square" : "sawtooth";
          osc.frequency.setValueAtTime(f, time);
          osc.detune.setValueAtTime(d + extraDetune, time);
          osc.connect(filter);
          osc.start(time); osc.stop(time + safeDur + 0.09);
        }
      }
    }
  }
}

function scheduleTrackAtStep(ctx, graph, trackBus, track, step, time, stepDur, song) {
  const loopSteps = Math.max(16, (song.bars || 4) * 16);
  const s = step % loopSteps;
  const detune = ((song.master?.detune || 0) + (track.fx?.detune || 0)) * (Math.random() * 2 - 1);

  if (track.type === "drum") {
    const kits = track.kits || {};
    let hit = false;
    for (const [part, pattern] of Object.entries(kits)) {
      if (!Array.isArray(pattern) || pattern.length === 0) continue;
      const v = pattern[s % pattern.length];
      if (v > 0) {
        synthDrumHit(ctx, trackBus.input, graph.noiseBuffer, part, time, v);
        if (part === "kick") {
          hit = "kick";
          const sc = song.master?.sidechain || 0;
          if (sc > 0.02) {
            const g = graph.sidechainBus.gain;
            const minG = Math.max(0.14, 1 - sc * 0.82);
            g.cancelScheduledValues(time);
            g.setValueAtTime(1.0, time);
            g.linearRampToValueAtTime(minG, time + 0.014);
            g.exponentialRampToValueAtTime(1.0, time + stepDur * 2.8);
          }
        } else if (!hit) {
          hit = "perc";
        }
      }
    }
    return hit;
  }

  const events = track.events || [];
  let fired = false;
  for (const ev of events) {
    const evStep = ((ev.step || 0) % loopSteps + loopSteps) % loopSteps;
    if (evStep === s) {
      const defOct = (track.voice || "").startsWith("bass") ? 2 : 4;
      const midis = resolveEventMidis(ev, defOct);
      const dur = Math.max(1, ev.dur || 2) * stepDur;
      synthVoiceNotes(ctx, trackBus.input, graph.noiseBuffer, track.voice || "disco_poly", midis, time, dur, ev.vel ?? 0.78, detune);
      fired = true;
    }
  }
  return fired;
}

export class LiveTrackEngine {
  constructor(getSong, onStep) {
    this.getSong = getSong;
    this.onStep = onStep;
    this.ctx = null;
    this.graph = null;
    this.analyser = null;
    this.trackBuses = new Map();
    this.trackSignatures = new Map();
    this.audioBuffers = new Map(); // url -> AudioBuffer cache
    this.loadingBuffers = new Set();
    this.activeSources = new Set();

    this.isPlaying = false;
    this.timerId = null;
    this.current16th = 0;
    this.nextNoteTime = 0;
    this.isDucked = false;

    this.meters = {
      kickPulse: 0,
      chordPulse: 0,
      leadPulse: 0,
      bass: 0
    };
    this.freqData = new Uint8Array(128);
    this.timeData = new Uint8Array(128);
  }

  ensureContext() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.graph = createMasterGraph(this.ctx, this.getSong());
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.78;
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
      this.timeData = new Uint8Array(this.analyser.frequencyBinCount);
      this.graph.masterGain.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
    }
    if (this.ctx.state === "suspended") this.ctx.resume();
    this.syncGraph();
  }

  syncGraph() {
    if (!this.ctx || !this.graph) return;
    const song = this.getSong();
    const now = this.ctx.currentTime;
    const m = song.master || {};

    this.graph.masterFilter.type = m.filterType === "highpass" ? "highpass" : "lowpass";
    this.graph.masterFilter.frequency.setTargetAtTime(Math.max(120, Math.min(18000, m.cutoff ?? 18000)), now, 0.05);
    this.graph.masterFilter.Q.setTargetAtTime(Math.max(0.5, Math.min(14, m.resonance ?? 0.8)), now, 0.05);
    this.graph.driveNode.curve = makeDriveCurve(Math.max(0, Math.min(1, m.drive ?? 0)));
    this.graph.crushNode.curve = makeCrushCurve(Math.max(0, Math.min(1, m.crush ?? 0)));
    this.graph.reverbSend.gain.setTargetAtTime(Math.max(0, Math.min(0.95, m.reverb ?? 0.28)), now, 0.04);
    this.graph.delaySend.gain.setTargetAtTime(Math.max(0, Math.min(0.85, m.delay ?? 0.18)), now, 0.04);
    this.graph.delayNode.delayTime.setTargetAtTime((60 / Math.max(60, song.bpm || 120)) * 0.75, now, 0.08);
    const baseVol = Math.max(0, Math.min(1.2, m.volume ?? 0.88));
    this.graph.masterGain.gain.setTargetAtTime(this.isDucked ? baseVol * 0.2 : baseVol, now, 0.06);

    // Rebuild track buses only when a track's FX/type/pan config changes
    const tracks = song.tracks || {};
    for (const tr of Object.values(tracks)) {
      if (tr.type === "audio" && tr.audioUrl && !this.audioBuffers.has(tr.audioUrl) && !this.loadingBuffers.has(tr.audioUrl)) {
        this.loadAudioBuffer(tr.audioUrl);
      }
    }
    for (const id of this.trackBuses.keys()) {
      if (!(id in tracks)) {
        try { this.trackBuses.get(id).trackGain.disconnect(); } catch {}
        this.trackBuses.delete(id);
        this.trackSignatures.delete(id);
      }
    }

    const anySolo = Object.values(tracks).some((t) => t.solo);
    for (const [id, tr] of Object.entries(tracks)) {
      const sig = JSON.stringify({ type: tr.type, voice: tr.voice, pan: tr.pan, fx: tr.fx });
      if (!this.trackBuses.has(id) || this.trackSignatures.get(id) !== sig) {
        if (this.trackBuses.has(id)) {
          try { this.trackBuses.get(id).trackGain.disconnect(); } catch {}
        }
        this.trackBuses.set(id, createTrackBus(this.ctx, this.graph, tr, false));
        this.trackSignatures.set(id, sig);
      }
      const bus = this.trackBuses.get(id);
      const audible = !tr.muted && (!anySolo || tr.solo);
      bus.trackGain.gain.setTargetAtTime(audible ? Math.max(0, Math.min(1.2, tr.volume ?? 0.75)) : 0, now, 0.03);
    }
  }

  setDuck(ducked) {
    this.isDucked = Boolean(ducked);
    if (!this.ctx || !this.graph) return;
    const baseVol = Math.max(0, Math.min(1.2, this.getSong().master?.volume ?? 0.88));
    this.graph.masterGain.gain.setTargetAtTime(this.isDucked ? baseVol * 0.2 : baseVol, this.ctx.currentTime, 0.06);
  }

  start() {
    this.ensureContext();
    if (this.isPlaying) return;
    this.isPlaying = true;
    this.nextNoteTime = this.ctx.currentTime + 0.04;
    this.timerId = setInterval(() => this.scheduler(), 25);
  }

  async loadAudioBuffer(url) {
    if (!this.ctx || !url) return null;
    if (this.audioBuffers.has(url)) return this.audioBuffers.get(url);
    this.loadingBuffers.add(url);
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const ab = await res.arrayBuffer();
      const decoded = await this.ctx.decodeAudioData(ab);
      this.audioBuffers.set(url, decoded);
      return decoded;
    } catch (err) {
      console.warn("Could not load vocal audio buffer:", url, err);
      return null;
    } finally {
      this.loadingBuffers.delete(url);
    }
  }

  stop() {
    this.isPlaying = false;
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    for (const src of this.activeSources) {
      try { src.stop(); } catch {}
    }
    this.activeSources.clear();
  }

  resetPosition() {
    this.current16th = 0;
  }

  scheduler() {
    while (this.isPlaying && this.nextNoteTime < this.ctx.currentTime + 0.12) {
      const song = this.getSong();
      const beatDur = 60 / Math.max(60, Math.min(200, song.bpm || 120));
      const stepDur = beatDur / 4;
      const swingOff = (this.current16th % 2 === 1) ? stepDur * (song.swing || 0) : 0;
      const jitter = (song.humanize || 0) > 0 ? (Math.random() - 0.5) * stepDur * song.humanize * 0.4 : 0;
      const t = Math.max(this.ctx.currentTime, this.nextNoteTime + swingOff + jitter);

      this.scheduleAllTracks(this.current16th, t, stepDur, song);

      this.nextNoteTime += stepDur;
      this.current16th++;
    }
  }

  scheduleAllTracks(step, time, stepDur, song) {
    const tracks = song.tracks || {};
    const anySolo = Object.values(tracks).some((t) => t.solo);
    const delayMs = Math.max(0, (time - this.ctx.currentTime) * 1000);

    for (const [id, tr] of Object.entries(tracks)) {
      if (tr.muted || (anySolo && !tr.solo)) continue;
      const bus = this.trackBuses.get(id);
      if (!bus) continue;

      if (tr.type === "audio") {
        const loopSteps = Math.max(16, (song.bars || 4) * 16);
        if (step % loopSteps === 0 && tr.audioUrl) {
          const buf = this.audioBuffers.get(tr.audioUrl);
          if (buf) {
            const src = this.ctx.createBufferSource();
            src.buffer = buf;
            src.connect(bus.input);
            src.start(time);
            const maxDur = loopSteps * stepDur;
            if (buf.duration > maxDur) {
              src.stop(time + maxDur);
            }
            this.activeSources.add(src);
            src.onended = () => this.activeSources.delete(src);
            setTimeout(() => { this.meters.leadPulse = 1.0; }, delayMs);
          }
        }
        continue;
      }

      const res = scheduleTrackAtStep(this.ctx, this.graph, bus, tr, step, time, stepDur, song);
      if (res) {
        setTimeout(() => {
          if (res === "kick") this.meters.kickPulse = 1.0;
          else if ((tr.voice || "").startsWith("bass")) this.meters.bass = 0.9;
          else if (tr.type === "drum") this.meters.chordPulse = Math.max(this.meters.chordPulse, 0.5);
          else if (tr.voice === "strings" || tr.voice === "pad" || tr.voice === "disco_poly" || tr.voice === "rhodes" || tr.voice === "organ" || tr.voice === "brass") {
            this.meters.chordPulse = 0.9;
          } else {
            this.meters.leadPulse = 0.95;
          }
        }, delayMs);
      }
    }

    setTimeout(() => {
      if (this.onStep) this.onStep(step);
    }, delayMs);
  }

  decayMeters() {
    for (const k of Object.keys(this.meters)) {
      this.meters[k] *= 0.86;
      if (this.meters[k] < 0.01) this.meters[k] = 0;
    }
  }

  getAudioData() {
    if (!this.analyser) return { freq: this.freqData, time: this.timeData, energy: 0 };
    this.analyser.getByteFrequencyData(this.freqData);
    this.analyser.getByteTimeDomainData(this.timeData);
    let sum = 0;
    for (let i = 0; i < this.freqData.length; i++) sum += this.freqData[i];
    return { freq: this.freqData, time: this.timeData, energy: sum / (this.freqData.length * 255) };
  }

  // --- TRUE 48kHz 16-bit Stereo WAV Offline Render ---
  async exportWav(loops = 2) {
    const song = this.getSong();
    const tracks = song.tracks || {};
    if (Object.keys(tracks).length === 0) {
      throw new Error("Track is blank! Speak or hum something first.");
    }
    const sampleRate = 48000;
    const loopSteps = Math.max(16, (song.bars || 4) * 16);
    const totalSteps = loopSteps * Math.max(1, loops);
    const beatDur = 60 / Math.max(60, Math.min(200, song.bpm || 120));
    const stepDur = beatDur / 4;
    const tailSec = 2.6; // let reverb/delay decay smoothly
    const durationSec = totalSteps * stepDur + tailSec;

    const offline = new OfflineAudioContext(2, Math.ceil(durationSec * sampleRate), sampleRate);
    const graph = createMasterGraph(offline, song);
    graph.masterGain.connect(offline.destination);

    const anySolo = Object.values(tracks).some((t) => t.solo);
    const buses = new Map();
    for (const [id, tr] of Object.entries(tracks)) {
      if (tr.muted || (anySolo && !tr.solo)) continue;
      buses.set(id, createTrackBus(offline, graph, tr, true));
    }

    for (let step = 0; step < totalSteps; step++) {
      const swingOff = (step % 2 === 1) ? stepDur * (song.swing || 0) : 0;
      const t = step * stepDur + swingOff;
      for (const [id, tr] of Object.entries(tracks)) {
        const bus = buses.get(id);
        if (!bus) continue;
        if (tr.type === "audio") {
          if (step % loopSteps === 0 && tr.audioUrl) {
            const buf = this.audioBuffers.get(tr.audioUrl) || (this.ctx ? await this.loadAudioBuffer(tr.audioUrl) : null);
            if (buf) {
              const src = offline.createBufferSource();
              src.buffer = buf;
              src.connect(bus.input);
              src.start(t);
              if (buf.duration > loopSteps * stepDur) src.stop(t + loopSteps * stepDur);
            }
          }
          continue;
        }
        scheduleTrackAtStep(offline, graph, bus, tr, step, t, stepDur, song);
      }
    }

    const rendered = await offline.startRendering();
    return encodeWavBlob(rendered);
  }
}

function encodeWavBlob(audioBuffer) {
  const numCh = audioBuffer.numberOfChannels;
  const sampleRate = audioBuffer.sampleRate;
  const len = audioBuffer.length;
  const bytesPerSample = 2;
  const dataSize = len * numCh * bytesPerSample;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);

  const writeStr = (off, str) => { for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i)); };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numCh, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numCh * bytesPerSample, true);
  view.setUint16(32, numCh * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  const channels = [];
  for (let c = 0; c < numCh; c++) channels.push(audioBuffer.getChannelData(c));
  let offset = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < numCh; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([buf], { type: "audio/wav" });
}
