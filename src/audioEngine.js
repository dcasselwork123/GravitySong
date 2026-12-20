// Programmable Web Audio synth + full DSP FX engine
// Supports custom step patterns, per-drum mutes, distortion/drive, bitcrusher,
// master resonant filter, sidechain ducking, detune/warble, transpose, humanize,
// Leslie rotary speaker, 4-stage phaser, shimmer reverb, and tempo delay.

import { midiToFreq, getChordVoicing, getChordBassRoot, getScaleMidiNotes, STYLE_PRESETS } from "./musicTheory.js";

function createImpulseResponse(ctx, seconds = 2.4, decay = 2.8) {
  const length = Math.floor(ctx.sampleRate * seconds);
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      const env = Math.pow(1 - i / length, decay);
      const shimmer = 1 + 0.08 * Math.sin(i / 400 + ch * 1.4);
      data[i] = (Math.random() * 2 - 1) * env * shimmer;
    }
  }
  return impulse;
}

function createNoiseBuffer(ctx, duration = 0.5) {
  const length = Math.floor(ctx.sampleRate * duration);
  const buf = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  return buf;
}

// Smooth overdrive / fuzz waveshaper curve
function makeDriveCurve(amount = 0) {
  const n = 2048;
  const curve = new Float32Array(n);
  if (amount <= 0.01) {
    for (let i = 0; i < n; i++) curve[i] = (i * 2) / n - 1;
    return curve;
  }
  const k = 2 + amount * 85;
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  return curve;
}

// Staircase bitcrusher waveshaper curve (zero-latency, works everywhere offline)
function makeCrushCurve(amount = 0) {
  const n = 2048;
  const curve = new Float32Array(n);
  if (amount <= 0.01) {
    for (let i = 0; i < n; i++) curve[i] = (i * 2) / n - 1;
    return curve;
  }
  // Steps drop from ~40 down to 3 (ultra crunchy / broken)
  const steps = Math.max(3, Math.round(42 * Math.pow(1 - amount, 1.8)));
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = Math.round(x * steps) / steps;
  }
  return curve;
}

export class DiscoAudioEngine {
  constructor(getState, onStep) {
    this.getState = getState;
    this.onStep = onStep;
    this.ctx = null;
    this.isPlaying = false;
    this.timerId = null;
    this.current16th = 0;
    this.nextNoteTime = 0;
    this.lookaheadMs = 25;
    this.scheduleAheadSec = 0.12;

    this.meters = {
      poly_synth: 0,
      organ: 0,
      bass: 0,
      drums: 0,
      lead: 0,
      kickPulse: 0,
      chordPulse: 0,
      leadPulse: 0
    };

    // Cached curve params so we don't rebuild buffers unnecessarily
    this._lastDrive = -1;
    this._lastCrush = -1;

    // Nodes
    this.masterBus = null;
    this.sidechainBus = null;
    this.masterFilter = null;
    this.driveNode = null;
    this.crushNode = null;
    this.masterGain = null;
    this.analyser = null;
    this.reverbSend = null;
    this.delaySend = null;
    this.delayNode = null;
    this.delayFeedback = null;
    this.channelGains = {};
    this.organInput = null;
    this.leslieLfo = null;
    this.leslieGainMod = null;
    this.leslieDelayMod = null;
    this.phaserLfo = null;
    this.phaserDepthGain = null;
    this.phaserWet = null;
    this.phaserDry = null;
    this.noiseBuffer = null;

    this.freqData = new Uint8Array(128);
    this.timeData = new Uint8Array(128);
  }

  ensureContext() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.buildGraph();
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume();
    }
  }

  buildGraph() {
    const ctx = this.ctx;
    this.noiseBuffer = createNoiseBuffer(ctx, 0.5);

    // Sub-bus for sidechain ducking (chords, organ, lead)
    this.sidechainBus = ctx.createGain();
    this.sidechainBus.gain.value = 1.0;

    // Master pre-FX bus
    this.masterBus = ctx.createGain();
    this.masterBus.gain.value = 0.95;

    // Master resonant filter (underwater / muffled / bright / radio)
    this.masterFilter = ctx.createBiquadFilter();
    this.masterFilter.type = "lowpass";
    this.masterFilter.frequency.value = 18000;
    this.masterFilter.Q.value = 0.8;

    // Drive / distortion
    this.driveNode = ctx.createWaveShaper();
    this.driveNode.curve = makeDriveCurve(0);
    this.driveNode.oversample = "2x";

    // Bitcrusher / lo-fi quantization
    this.crushNode = ctx.createWaveShaper();
    this.crushNode.curve = makeCrushCurve(0);

    // Dynamics compressor
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -10;
    compressor.knee.value = 18;
    compressor.ratio.value = 4.5;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.14;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = 0.85;

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.78;
    this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
    this.timeData = new Uint8Array(this.analyser.frequencyBinCount);

    // Route: sidechainBus -> masterBus -> masterFilter -> drive -> crush -> compressor -> masterGain -> analyser -> out
    this.sidechainBus.connect(this.masterBus);
    this.masterBus.connect(this.masterFilter);
    this.masterFilter.connect(this.driveNode);
    this.driveNode.connect(this.crushNode);
    this.crushNode.connect(compressor);
    compressor.connect(this.masterGain);
    this.masterGain.connect(this.analyser);
    this.analyser.connect(ctx.destination);

    // Shimmer Reverb bus
    const reverbConvolver = ctx.createConvolver();
    reverbConvolver.buffer = createImpulseResponse(ctx, 2.5, 2.4);
    const reverbHighpass = ctx.createBiquadFilter();
    reverbHighpass.type = "highpass";
    reverbHighpass.frequency.value = 240;
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0.3;
    this.reverbSend.connect(reverbConvolver);
    reverbConvolver.connect(reverbHighpass);
    reverbHighpass.connect(this.masterBus);

    // Tempo-synced Delay bus
    this.delayNode = ctx.createDelay(2.0);
    this.delayNode.delayTime.value = 0.36;
    this.delayFeedback = ctx.createGain();
    this.delayFeedback.gain.value = 0.38;
    const delayFilter = ctx.createBiquadFilter();
    delayFilter.type = "lowpass";
    delayFilter.frequency.value = 2600;
    this.delaySend = ctx.createGain();
    this.delaySend.gain.value = 0.2;

    this.delaySend.connect(this.delayNode);
    this.delayNode.connect(delayFilter);
    delayFilter.connect(this.delayFeedback);
    this.delayFeedback.connect(this.delayNode);
    delayFilter.connect(this.masterBus);

    // Channel gains (sidechain chords, organ, lead; drums/bass go straight to masterBus)
    for (const ch of ["poly_synth", "organ", "bass", "drums", "lead"]) {
      const g = ctx.createGain();
      g.gain.value = 0.7;
      if (ch === "poly_synth" || ch === "organ" || ch === "lead") {
        g.connect(this.sidechainBus);
        g.connect(this.reverbSend);
      } else {
        g.connect(this.masterBus);
      }
      if (ch === "lead" || ch === "organ") {
        g.connect(this.delaySend);
      }
      this.channelGains[ch] = g;
    }

    // Organ FX chain: organInput -> Leslie -> 4-stage Phaser -> organGain
    this.organInput = ctx.createGain();

    const leslieDelay = ctx.createDelay(0.05);
    leslieDelay.delayTime.value = 0.008;
    const leslieAmp = ctx.createGain();
    leslieAmp.gain.value = 1.0;

    this.leslieLfo = ctx.createOscillator();
    this.leslieLfo.type = "sine";
    this.leslieLfo.frequency.value = 0.85;
    this.leslieDelayMod = ctx.createGain();
    this.leslieDelayMod.gain.value = 0;
    this.leslieGainMod = ctx.createGain();
    this.leslieGainMod.gain.value = 0;

    this.leslieLfo.connect(this.leslieDelayMod);
    this.leslieDelayMod.connect(leslieDelay.delayTime);
    this.leslieLfo.connect(this.leslieGainMod);
    this.leslieGainMod.connect(leslieAmp.gain);
    this.leslieLfo.start();

    this.organInput.connect(leslieDelay);
    leslieDelay.connect(leslieAmp);

    // 4-Stage Allpass Phaser
    this.phaserDry = ctx.createGain();
    this.phaserDry.gain.value = 1.0;
    this.phaserWet = ctx.createGain();
    this.phaserWet.gain.value = 0.0;

    const allpasses = [420, 920, 1850, 3200].map((freq) => {
      const ap = ctx.createBiquadFilter();
      ap.type = "allpass";
      ap.frequency.value = freq;
      ap.Q.value = 0.7;
      return ap;
    });

    this.phaserLfo = ctx.createOscillator();
    this.phaserLfo.type = "sine";
    this.phaserLfo.frequency.value = 0.65;
    this.phaserDepthGain = ctx.createGain();
    this.phaserDepthGain.gain.value = 950;
    this.phaserLfo.connect(this.phaserDepthGain);
    for (const ap of allpasses) {
      this.phaserDepthGain.connect(ap.frequency);
    }
    this.phaserLfo.start();

    leslieAmp.connect(this.phaserDry);
    this.phaserDry.connect(this.channelGains.organ);

    let chain = leslieAmp;
    for (const ap of allpasses) {
      chain.connect(ap);
      chain = ap;
    }
    chain.connect(this.phaserWet);
    this.phaserWet.connect(this.channelGains.organ);

    this.syncMixerAndFx();
  }

  syncMixerAndFx() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const state = this.getState();
    const anySolo = Object.values(state.mixer).some((m) => m.solo);

    for (const [ch, cfg] of Object.entries(state.mixer)) {
      const g = this.channelGains[ch];
      if (!g) continue;
      const audible = cfg.enabled && !cfg.muted && (!anySolo || cfg.solo);
      g.gain.setTargetAtTime(audible ? cfg.volume : 0, now, 0.03);
    }

    const fx = state.fx;
    this.reverbSend.gain.setTargetAtTime(fx.reverb ?? 0.3, now, 0.04);
    this.delaySend.gain.setTargetAtTime(fx.delay ?? 0.2, now, 0.04);
    this.delayFeedback.gain.setTargetAtTime(Math.min(0.82, 0.28 + (fx.delay ?? 0.2) * 0.65), now, 0.06);

    const beatSec = 60 / state.bpm;
    this.delayNode.delayTime.setTargetAtTime(beatSec * 0.75, now, 0.08);

    // Master filter
    const cutoff = Math.max(120, Math.min(18000, fx.masterCutoff ?? 18000));
    const q = Math.max(0.5, Math.min(16, fx.masterResonance ?? 0.8));
    this.masterFilter.type = fx.masterFilterType === "highpass" ? "highpass" : "lowpass";
    this.masterFilter.frequency.setTargetAtTime(cutoff, now, 0.05);
    this.masterFilter.Q.setTargetAtTime(q, now, 0.05);

    // Drive / distortion curve
    const drive = Math.max(0, Math.min(1, fx.drive ?? 0));
    if (Math.abs(drive - this._lastDrive) > 0.01) {
      this.driveNode.curve = makeDriveCurve(drive);
      this._lastDrive = drive;
    }

    // Bitcrush curve
    const crush = Math.max(0, Math.min(1, fx.crush ?? 0));
    if (Math.abs(crush - this._lastCrush) > 0.01) {
      this.crushNode.curve = makeCrushCurve(crush);
      this._lastCrush = crush;
    }

    // Master volume
    const masterVol = Math.max(0, Math.min(1.2, state.masterVolume ?? 0.85));
    this.masterGain.gain.setTargetAtTime(masterVol, now, 0.04);

    // Leslie
    const leslieRate = fx.leslieSpeed === "fast" ? 6.2 : 1.1;
    this.leslieLfo.frequency.setTargetAtTime(leslieRate, now, 0.12);
    this.leslieDelayMod.gain.setTargetAtTime(fx.leslie ? (fx.leslieSpeed === "fast" ? 0.0022 : 0.0014) : 0, now, 0.08);
    this.leslieGainMod.gain.setTargetAtTime(fx.leslie ? 0.34 : 0, now, 0.08);

    // Phaser
    this.phaserWet.gain.setTargetAtTime(fx.phaser ? 0.72 : 0, now, 0.05);
    this.phaserDry.gain.setTargetAtTime(fx.phaser ? 0.58 : 1.0, now, 0.05);
    this.phaserDepthGain.gain.setTargetAtTime(fx.phaser ? 300 + (fx.phaserDepth ?? 0.6) * 1600 : 0, now, 0.06);
  }

  start() {
    this.ensureContext();
    if (this.isPlaying) return;
    this.isPlaying = true;
    this.nextNoteTime = this.ctx.currentTime + 0.05;
    this.timerId = setInterval(() => this.scheduler(), this.lookaheadMs);
  }

  stop() {
    this.isPlaying = false;
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  resetPosition() {
    this.current16th = 0;
  }

  scheduler() {
    while (this.isPlaying && this.nextNoteTime < this.ctx.currentTime + this.scheduleAheadSec) {
      const state = this.getState();
      const beatDur = 60 / state.bpm;
      const stepDur = beatDur / 4;
      const swingOffset = (this.current16th % 2 === 1) ? stepDur * state.swing : 0;
      const humanJitter = (state.humanize || 0) > 0
        ? (Math.random() - 0.5) * stepDur * state.humanize * 0.42
        : 0;

      this.scheduleStep(this.current16th, Math.max(this.ctx.currentTime, this.nextNoteTime + swingOffset + humanJitter), stepDur, state);

      this.nextNoteTime += stepDur;
      this.current16th++;
    }
  }

  getProgressionAtStep(step, progression) {
    if (!progression || progression.length === 0) {
      return { chordIndex: 0, symbol: "Dm7", stepInChord: step % 16, totalSteps: 16 };
    }
    const totalProgSteps = progression.reduce((acc, c) => acc + Math.max(1, c.bars || 1) * 16, 0);
    let pos = step % totalProgSteps;
    for (let i = 0; i < progression.length; i++) {
      const len = Math.max(1, progression[i].bars || 1) * 16;
      if (pos < len) {
        return { chordIndex: i, symbol: progression[i].symbol, stepInChord: pos, totalSteps: len };
      }
      pos -= len;
    }
    return { chordIndex: 0, symbol: progression[0].symbol, stepInChord: 0, totalSteps: 16 };
  }

  getDetuneCents(state) {
    const base = state.fx.detune || 0;
    if (base <= 0) return 0;
    return (Math.random() - 0.5) * base * 2;
  }

  scheduleStep(step, time, stepDur, state) {
    const stepInBar = step % 16;
    const bar = Math.floor(step / 16) + 1;
    const beat = Math.floor(stepInBar / 4) + 1;
    const { chordIndex, symbol, stepInChord } = this.getProgressionAtStep(step, state.progression);
    const transpose = state.transpose || 0;
    const voicing = getChordVoicing(symbol, 4).map((m) => m + transpose);
    const bassRoot = getChordBassRoot(symbol, 2) + transpose;
    const preset = STYLE_PRESETS[state.style] || STYLE_PRESETS.disco;
    const patterns = state.patterns || {};

    // 1. Drums (individually controllable + editable 16-step grids!)
    if (state.mixer.drums.enabled && !state.mixer.drums.muted) {
      const drumParts = state.drumParts || { kick: true, snare: true, openHat: true, closedHat: true };
      const drums = patterns.drums || preset.drums;

      if (drumParts.kick !== false && drums.kick?.[stepInBar]) {
        this.playKick(time, state.fx.drive || 0);
        this.triggerSidechain(time, stepDur, state.fx.sidechain || 0);
        this.scheduleMeter("drums", 1.0, time);
        this.scheduleMeter("kickPulse", 1.0, time);
      }
      if (drumParts.snare !== false && drums.snare?.[stepInBar]) {
        this.playClap(time, state.style === "disco" || state.style === "house");
        this.scheduleMeter("drums", 0.85, time);
      }
      if (drumParts.openHat !== false && drums.openHat?.[stepInBar]) {
        this.playHat(time, true, 0.22);
      } else if (drumParts.closedHat !== false && drums.closedHat?.[stepInBar]) {
        this.playHat(time, false, stepInBar % 4 === 0 ? 0.14 : 0.085);
      }
    }

    // 2. Poly Synth / Chords
    if (state.mixer.poly_synth.enabled && !state.mixer.poly_synth.muted) {
      const chordPattern = patterns.chordPattern || preset.chordPattern;
      if (chordPattern[stepInBar] || stepInChord === 0) {
        const sustain = state.style === "synthwave" || state.style === "chill" || state.style === "trap";
        const dur = sustain ? stepDur * 15 : stepDur * 2.1;
        const vel = stepInBar === 0 ? 0.34 : 0.22;
        const wave = state.synth?.polyWave || (state.style === "chill" ? "triangle" : "sawtooth");
        this.playPolyChord(voicing, time, dur, vel, wave, this.getDetuneCents(state));
        this.scheduleMeter("poly_synth", stepInBar === 0 ? 0.95 : 0.65, time);
        this.scheduleMeter("chordPulse", stepInBar === 0 ? 1.0 : 0.6, time);
      }
    }

    // 3. Organ (with Leslie + Phaser)
    if (state.mixer.organ.enabled && !state.mixer.organ.muted) {
      const organPattern = patterns.organPattern || (state.style === "funk" ? [1,0,1,0, 0,0,1,0, 0,1,0,0, 0,0,1,0] : [1,0,0,1, 0,0,1,0, 0,0,1,0, 1,0,0,0]);
      if (organPattern[stepInBar]) {
        const dur = stepInBar === 0 ? stepDur * 4.5 : stepDur * 2.0;
        this.playOrganChord(voicing, time, dur, stepInBar === 0 ? 0.32 : 0.22, this.getDetuneCents(state));
        this.scheduleMeter("organ", 0.85, time);
      }
    }

    // 4. Bass
    if (state.mixer.bass.enabled && !state.mixer.bass.muted) {
      const bassPattern = patterns.bassPattern || preset.bassPattern;
      const hit = bassPattern[stepInBar];
      if (hit) {
        const wave = state.synth?.bassWave || "sawtooth";
        this.playBass(bassRoot + (hit.off || 0), time, stepDur * (hit.len || 1.45), hit.vel || 0.8, wave, this.getDetuneCents(state));
        this.scheduleMeter("bass", hit.vel || 0.8, time);
      }
    }

    // 5. Lead (User hummed/recorded melody OR generative arp/lead)
    if (state.mixer.lead.enabled && !state.mixer.lead.muted) {
      const customLoop = state.leadNotes || [];
      if (customLoop.length > 0) {
        const loopStep = step % 32;
        for (const n of customLoop) {
          if (n.step === loopStep) {
            const wave = state.synth?.leadWave || "sawtooth";
            this.playLeadNote(n.midi + transpose, time, (n.lenSteps || 2) * stepDur, 0.36, wave, this.getDetuneCents(state));
            this.scheduleMeter("lead", 0.95, time);
            this.scheduleMeter("leadPulse", 1.0, time);
          }
        }
      } else if (state.autoLead) {
        const arpMode = state.synth?.arpMode || "disco";
        const arpSteps =
          arpMode === "chaos" ? [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15] :
          arpMode === "sparse" ? [0, 6, 12] :
          [0, 2, 4, 6, 7, 10, 12, 14];
        if (arpSteps.includes(stepInBar)) {
          const scale = getScaleMidiNotes(state.key, 67, 86).map((m) => m + transpose);
          let note;
          if (arpMode === "random" || arpMode === "chaos") {
            note = scale[Math.floor(Math.random() * scale.length)] || (voicing[0] + 12);
          } else if (arpMode === "up") {
            note = voicing[stepInBar % voicing.length] + 12;
          } else if (arpMode === "down") {
            note = voicing[(voicing.length - 1) - (stepInBar % voicing.length)] + 12;
          } else {
            note = voicing[(stepInBar + chordIndex * 2 + Math.floor(step / 16)) % Math.max(1, voicing.length)] + 12;
          }
          const wave = state.synth?.leadWave || "sawtooth";
          this.playLeadNote(note, time, stepDur * (arpMode === "chaos" ? 0.85 : 1.6), arpMode === "chaos" ? 0.25 : 0.22, wave, this.getDetuneCents(state));
          this.scheduleMeter("lead", 0.72, time);
          this.scheduleMeter("leadPulse", 0.7, time);
        }
      }
    }

    const delayMs = Math.max(0, (time - this.ctx.currentTime) * 1000);
    setTimeout(() => {
      if (this.onStep) {
        this.onStep({ step, bar, beat, chordIndex, chordSymbol: symbol });
      }
    }, delayMs);
  }

  triggerSidechain(time, stepDur, amount) {
    if (amount <= 0.01 || !this.sidechainBus) return;
    const g = this.sidechainBus.gain;
    const minGain = Math.max(0.12, 1 - amount * 0.85);
    g.cancelScheduledValues(time);
    g.setValueAtTime(1.0, time);
    g.linearRampToValueAtTime(minGain, time + 0.015);
    g.exponentialRampToValueAtTime(1.0, time + stepDur * 2.8);
  }

  scheduleMeter(key, val, time) {
    const delayMs = Math.max(0, (time - this.ctx.currentTime) * 1000);
    setTimeout(() => {
      this.meters[key] = Math.max(this.meters[key] || 0, val);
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

  // --- Instruments ---

  playKick(time, drive = 0) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(150 + drive * 40, time);
    osc.frequency.exponentialRampToValueAtTime(40, time + 0.14);

    gain.gain.setValueAtTime(0.95, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.34);

    osc.connect(gain);
    gain.connect(this.channelGains.drums);
    osc.start(time);
    osc.stop(time + 0.36);
  }

  playClap(time, discoLayer = true) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(discoLayer ? 1350 : 1100, time);
    bp.Q.value = 1.4;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.5, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.18);

    src.connect(bp);
    bp.connect(gain);
    gain.connect(this.channelGains.drums);
    src.start(time);
    src.stop(time + 0.2);

    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(210, time);
    osc.frequency.exponentialRampToValueAtTime(120, time + 0.08);
    og.gain.setValueAtTime(0.28, time);
    og.gain.exponentialRampToValueAtTime(0.001, time + 0.1);
    osc.connect(og);
    og.connect(this.channelGains.drums);
    osc.start(time);
    osc.stop(time + 0.11);
  }

  playHat(time, open = false, level = 0.15) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.setValueAtTime(open ? 6200 : 8200, time);

    const gain = ctx.createGain();
    const dur = open ? 0.19 : 0.045;
    gain.gain.setValueAtTime(level, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

    src.connect(hp);
    hp.connect(gain);
    gain.connect(this.channelGains.drums);
    src.start(time);
    src.stop(time + dur + 0.01);
  }

  playPolyChord(midis, time, duration, velocity = 0.28, wave = "sawtooth", extraDetune = 0) {
    const ctx = this.ctx;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(2700, time);
    filter.frequency.exponentialRampToValueAtTime(720, time + duration);
    filter.Q.value = 2.4;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, time);
    env.gain.linearRampToValueAtTime(velocity / Math.max(2, midis.length * 0.6), time + 0.018);
    env.gain.exponentialRampToValueAtTime(0.001, time + duration);

    filter.connect(env);
    env.connect(this.channelGains.poly_synth);

    for (const midi of midis) {
      const freq = midiToFreq(midi);
      for (const detune of [-7, 7]) {
        const osc = ctx.createOscillator();
        osc.type = wave;
        osc.frequency.setValueAtTime(freq, time);
        osc.detune.setValueAtTime(detune + extraDetune, time);
        osc.connect(filter);
        osc.start(time);
        osc.stop(time + duration + 0.03);
      }
    }
  }

  playOrganChord(midis, time, duration, velocity = 0.28, extraDetune = 0) {
    const ctx = this.ctx;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, time);
    env.gain.linearRampToValueAtTime(velocity / Math.max(2, midis.length), time + 0.01);
    env.gain.setValueAtTime(velocity * 0.85 / Math.max(2, midis.length), time + Math.max(0.02, duration - 0.05));
    env.gain.exponentialRampToValueAtTime(0.001, time + duration + 0.05);

    const tone = ctx.createBiquadFilter();
    tone.type = "lowpass";
    tone.frequency.value = 3400;

    env.connect(tone);
    tone.connect(this.organInput);

    const drawbars = [
      { mult: 1, gain: 0.55 },
      { mult: 2, gain: 0.34 },
      { mult: 3, gain: 0.16 }
    ];
    for (const midi of midis) {
      const base = midiToFreq(midi);
      for (const d of drawbars) {
        const osc = ctx.createOscillator();
        const og = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(base * d.mult, time);
        osc.detune.setValueAtTime(extraDetune, time);
        og.gain.value = d.gain;
        osc.connect(og);
        og.connect(env);
        osc.start(time);
        osc.stop(time + duration + 0.07);
      }
    }
  }

  playBass(midi, time, duration, velocity = 0.8, wave = "sawtooth", extraDetune = 0) {
    const ctx = this.ctx;
    const freq = midiToFreq(midi);

    const osc1 = ctx.createOscillator();
    osc1.type = wave;
    osc1.frequency.setValueAtTime(freq, time);
    osc1.detune.setValueAtTime(extraDetune, time);

    const osc2 = ctx.createOscillator();
    osc2.type = "sine";
    osc2.frequency.setValueAtTime(freq, time);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(wave === "square" ? 1850 : 1400, time);
    filter.frequency.exponentialRampToValueAtTime(220, time + duration * 0.85);
    filter.Q.value = wave === "square" ? 6.5 : 4.2;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, time);
    env.gain.linearRampToValueAtTime(velocity * 0.5, time + 0.01);
    env.gain.exponentialRampToValueAtTime(0.001, time + duration);

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(env);
    env.connect(this.channelGains.bass);

    osc1.start(time);
    osc2.start(time);
    osc1.stop(time + duration + 0.02);
    osc2.stop(time + duration + 0.02);
  }

  playLeadNote(midi, time, duration, velocity = 0.32, wave = "sawtooth", extraDetune = 0) {
    const ctx = this.ctx;
    const freq = midiToFreq(midi);

    const osc1 = ctx.createOscillator();
    osc1.type = "triangle";
    osc1.frequency.setValueAtTime(freq, time);
    osc1.detune.setValueAtTime(extraDetune, time);

    const osc2 = ctx.createOscillator();
    osc2.type = wave;
    osc2.frequency.setValueAtTime(freq * 1.004, time);
    osc2.detune.setValueAtTime(extraDetune * 1.2, time);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(3200, time);
    filter.frequency.exponentialRampToValueAtTime(980, time + duration);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, time);
    env.gain.linearRampToValueAtTime(velocity * 0.55, time + 0.015);
    env.gain.exponentialRampToValueAtTime(0.001, time + duration + 0.08);

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(env);
    env.connect(this.channelGains.lead);

    osc1.start(time);
    osc2.start(time);
    osc1.stop(time + duration + 0.1);
    osc2.stop(time + duration + 0.1);
  }

  auditionNote(midi) {
    this.ensureContext();
    const state = this.getState();
    this.playLeadNote(midi + (state.transpose || 0), this.ctx.currentTime, 0.32, 0.42, state.synth?.leadWave || "sawtooth", this.getDetuneCents(state));
    this.meters.lead = 0.9;
    this.meters.leadPulse = 0.95;
  }
}
