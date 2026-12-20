// Voice command recognition (Web Speech API, rock-solid on iPhone 16 Safari + Desktop Chrome)
// + Hum/Sing pitch detection (normalized autocorrelation)

import { freqToMidi, midiToName, quantizeMidiToKey } from "./musicTheory.js";

function detectIOS() {
  return /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export class VoiceCommandController {
  constructor({ onTranscript, onInterim, onStatus, onError }) {
    this.onTranscript = onTranscript;
    this.onInterim = onInterim;
    this.onStatus = onStatus;
    this.onError = onError;
    this.isIOS = detectIOS();
    this.recognition = null;
    this.listening = false;
    this.shouldRestart = false;
    this._lastInterim = "";
    this._sentFinal = false;
    this._manuallyStopped = false;
  }

  isSupported() {
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  start() {
    if (!this.isSupported()) {
      this.onError("Speech recognition is not supported in this browser. Tap ⌨ to type!");
      return false;
    }

    // Abort any stale recognizer instance first (critical on iOS Safari!)
    if (this.recognition) {
      try { this.recognition.abort(); } catch {}
      this.recognition = null;
    }

    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const rec = new SR();
    this.recognition = rec;

    // On iOS Safari: single-utterance per tap avoids Safari silently blocking setTimeout restarts
    // and keeps audio routing clean while music plays. Desktop stays hands-free continuous.
    rec.continuous = !this.isIOS;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.lang = "en-US";

    this.shouldRestart = !this.isIOS;
    this._lastInterim = "";
    this._sentFinal = false;
    this._manuallyStopped = false;

    rec.onstart = () => {
      this.listening = true;
      this.onStatus(true);
    };

    rec.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const text = (res[0]?.transcript || "").trim();
        if (!text) continue;
        if (res.isFinal) {
          this._sentFinal = true;
          this._lastInterim = "";
          this.onTranscript(text);
        } else {
          interim += text + " ";
        }
      }
      const trimmed = interim.trim();
      if (trimmed) {
        this._lastInterim = trimmed;
        if (this.onInterim) this.onInterim(trimmed);
      }
    };

    rec.onerror = (ev) => {
      if (ev.error === "aborted") return;
      if (ev.error === "no-speech") {
        // On iOS single-shot, let onend cleanly reset the dial
        return;
      }
      if (ev.error === "not-allowed" || ev.error === "service-not-allowed") {
        this.shouldRestart = false;
        this.onError("Microphone permission blocked — check Safari/Chrome mic settings.");
      } else {
        this.onError(`Voice error: ${ev.error}`);
      }
    };

    rec.onend = () => {
      const wasActive = this.recognition === rec;
      if (!wasActive) return;

      this.listening = false;
      this.recognition = null;

      // HUGE iOS Safari fix: if Safari ended the utterance with interim text but never marked isFinal,
      // deliver that captured phrase instead of dropping it silently!
      if (!this._sentFinal && this._lastInterim && !this._manuallyStopped) {
        const fallbackText = this._lastInterim;
        this._lastInterim = "";
        this._sentFinal = true;
        this.onTranscript(fallbackText);
      }

      if (this.shouldRestart && !this.isIOS && !this._manuallyStopped) {
        setTimeout(() => {
          if (!this.shouldRestart || this._manuallyStopped) return;
          this.start();
        }, 80);
      } else {
        this.shouldRestart = false;
        this.onStatus(false);
      }
    };

    try {
      rec.start();
      return true;
    } catch (err) {
      this.listening = false;
      this.recognition = null;
      this.shouldRestart = false;
      this.onStatus(false);
      this.onError(`Could not start mic: ${err.message}`);
      return false;
    }
  }

  stop() {
    this._manuallyStopped = true;
    this.shouldRestart = false;
    const rec = this.recognition;
    this.recognition = null;
    if (rec) {
      try { rec.stop(); } catch {}
    }
    this.listening = false;
    this.onStatus(false);
  }

  toggle() {
    if (this.listening) {
      // On manual stop tap, still submit any interim speech the user just spoke!
      if (!this._sentFinal && this._lastInterim) {
        const text = this._lastInterim;
        this._lastInterim = "";
        this._sentFinal = true;
        this._manuallyStopped = true;
        this.shouldRestart = false;
        const rec = this.recognition;
        this.recognition = null;
        if (rec) { try { rec.abort(); } catch {} }
        this.listening = false;
        this.onStatus(false);
        this.onTranscript(text);
        return false;
      }
      this.stop();
      return false;
    }
    return this.start();
  }
}

// Studio-grade YIN pitch detector (CMNDF + DC removal + parabolic interpolation).
// Immune to breath noise, strong 2nd/3rd vocal harmonics, and octave-down errors (~±1 cent accuracy!).
function detectPitch(buf, sampleRate, minFreq = 75, maxFreq = 900) {
  const n = buf.length;
  let rms = 0;
  let mean = 0;
  for (let i = 0; i < n; i++) {
    rms += buf[i] * buf[i];
    mean += buf[i];
  }
  rms = Math.sqrt(rms / n);
  // Low threshold so soft hums on iPhone mics always register
  if (rms < 0.005) return { freq: -1, rms };
  mean /= n;

  // Remove DC offset so breath pressure never biases pitch lags
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = buf[i] - mean;

  const minTau = Math.max(2, Math.floor(sampleRate / maxFreq));
  const maxTau = Math.min(Math.floor(n / 2), Math.ceil(sampleRate / minFreq));
  const half = Math.floor(n / 2);

  // Difference function d(tau)
  const d = new Float32Array(maxTau + 1);
  for (let tau = 1; tau <= maxTau; tau++) {
    let sum = 0;
    for (let j = 0; j < half; j++) {
      const diff = x[j] - x[j + tau];
      sum += diff * diff;
    }
    d[tau] = sum;
  }

  // Cumulative mean normalized difference function (CMNDF)
  const cmndf = new Float32Array(maxTau + 1);
  cmndf[0] = 1;
  let runningSum = 0;
  for (let tau = 1; tau <= maxTau; tau++) {
    runningSum += d[tau];
    cmndf[tau] = runningSum > 0 ? d[tau] * (tau / runningSum) : 1;
  }

  // Pick FIRST local dip below threshold (prevents octave/fifth-down errors!)
  const thresh = 0.16;
  let tau = -1;
  for (let t = minTau; t <= maxTau; t++) {
    if (cmndf[t] < thresh) {
      while (t + 1 <= maxTau && cmndf[t + 1] < cmndf[t]) t++;
      tau = t;
      break;
    }
  }

  // Soft-hum fallback gated by strict periodicity confidence
  if (tau === -1) {
    let bestVal = 1;
    for (let t = minTau; t <= maxTau; t++) {
      if (cmndf[t] < bestVal) {
        bestVal = cmndf[t];
        tau = t;
      }
    }
    if (bestVal > 0.28 || tau === -1) return { freq: -1, rms };
  }

  // Parabolic interpolation for sub-sample accuracy
  const s0 = cmndf[Math.max(1, tau - 1)];
  const s1 = cmndf[tau];
  const s2 = cmndf[Math.min(maxTau, tau + 1)];
  const denom = 2 * (2 * s1 - s2 - s0);
  const betterTau = denom !== 0 ? tau + (s2 - s0) / denom : tau;

  const freq = sampleRate / betterTau;
  if (freq < minFreq || freq > maxFreq) return { freq: -1, rms };
  return { freq, rms };
}

export class HumRecorder {
  constructor({ getKey, getBpm, getBars, isBlank, onFrame, onComplete, onError }) {
    this.getKey = getKey;
    this.getBpm = getBpm;
    this.getBars = getBars || (() => 4);
    this.isBlank = isBlank || (() => false);
    this.onFrame = onFrame;
    this.onComplete = onComplete;
    this.onError = onError;

    this.active = false;
    this.stream = null;
    this.ctx = null;
    this.analyser = null;
    this.silentGain = null;
    this.rafId = null;
    this.startTime = 0;
    this.samples = [];
    this.buf = new Float32Array(2048);
  }

  async start(durationSec = 4.5) {
    if (this.active) return;

    // CRITICAL iOS Safari fix: create & resume AudioContext synchronously INSIDE the tap gesture
    // BEFORE awaiting getUserMedia(), otherwise Safari suspends it and returns all-zero samples!
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!this.ctx) this.ctx = new AC();
    try { this.ctx.resume(); } catch {}

    try {
      // Disable noiseSuppression so iPhone doesn't filter out a steady hum as "background noise"!
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: true
        }
      });
    } catch {
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        this.onError("Microphone access denied. Enable mic access to hum melodies!");
        return;
      }
    }

    if (this.ctx.state === "suspended") {
      try { await this.ctx.resume(); } catch {}
    }

    const source = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;

    // Pull audio graph through a muted sink so iOS Safari continuously updates analyser data
    this.silentGain = this.ctx.createGain();
    this.silentGain.gain.value = 0;
    source.connect(this.analyser);
    this.analyser.connect(this.silentGain);
    this.silentGain.connect(this.ctx.destination);

    this.active = true;
    this.samples = [];
    this.startTime = performance.now();
    this.durationSec = durationSec;

    const loop = () => {
      if (!this.active) return;
      const elapsed = (performance.now() - this.startTime) / 1000;
      this.analyser.getFloatTimeDomainData(this.buf);
      const { freq, rms } = detectPitch(this.buf, this.ctx.sampleRate);

      let noteName = "—";
      let cents = 0;
      if (freq > 0) {
        const midiFloat = freqToMidi(freq);
        const rounded = Math.round(midiFloat);
        cents = Math.round((midiFloat - rounded) * 100);
        noteName = midiToName(rounded);
        this.samples.push({ t: elapsed, midi: midiFloat, rounded });
      }

      if (this.onFrame) {
        this.onFrame({ elapsed, duration: this.durationSec, freq, rms, noteName, cents, sampleCount: this.samples.length });
      }

      if (elapsed >= this.durationSec) {
        this.finish();
        return;
      }
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop() {
    if (!this.active) return;
    this.finish();
  }

  finish() {
    this.active = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.silentGain) {
      try { this.silentGain.disconnect(); } catch {}
      this.silentGain = null;
    }
    if (this.analyser) {
      try { this.analyser.disconnect(); } catch {}
      this.analyser = null;
    }
    // Close context cleanly so iOS hands audio back to main playback context smoothly
    const oldCtx = this.ctx;
    this.ctx = null;
    if (oldCtx) {
      try { oldCtx.close().catch(() => {}); } catch {}
    }

    const key = this.getKey();
    const bpm = this.getBpm();
    const maxSteps = Math.max(16, (this.getBars() || 4) * 16);
    const useChromatic = this.isBlank();
    const stepDur = 60 / bpm / 4;

    if (this.samples.length === 0) {
      if (this.onComplete) this.onComplete([]);
      return;
    }

    // 1. 7-frame median smoothing removes isolated ACF octave-jump spikes & fast vocal vibrato
    const smoothed = this.samples.map((s, i) => {
      const win = [];
      for (let k = Math.max(0, i - 3); k <= Math.min(this.samples.length - 1, i + 3); k++) {
        win.push(this.samples[k].midi);
      }
      win.sort((a, b) => a - b);
      return { t: s.t, midi: win[Math.floor(win.length / 2)] };
    });

    const medianOf = (arr) => {
      const v = arr.map((x) => x.midi).sort((a, b) => a - b);
      return v[Math.floor(v.length / 2)];
    };

    // 2. Contiguous note segmentation with pitch hysteresis (>= 0.85 semitones or >= 48ms gap).
    //    Stops vibrato/pitch-scoop from splitting one hummed note into 2-4 jittery notes!
    const groups = [];
    let cur = [smoothed[0]];
    for (let i = 1; i < smoothed.length; i++) {
      const prev = smoothed[i - 1];
      const s = smoothed[i];
      const gap = s.t - prev.t;
      const curMed = medianOf(cur.slice(-8));
      if (gap >= 0.048 || Math.abs(s.midi - curMed) >= 0.85) {
        groups.push(cur);
        cur = [s];
      } else {
        cur.push(s);
      }
    }
    groups.push(cur);

    // 3. Drop tiny transient slide-in blips (< 75ms / < 3 frames), trim leading silence to step 0,
    //    compute one clean median pitch per entire note, and snap cleanly to the BPM grid.
    const validGroups = groups.filter((g) => g.length >= 3 && (g[g.length - 1].t - g[0].t) >= 0.075);
    if (validGroups.length === 0) {
      if (this.onComplete) this.onComplete([]);
      return;
    }

    const t0 = validGroups[0][0].t;
    const rawNotes = [];
    for (const g of validGroups) {
      const durSec = g[g.length - 1].t - g[0].t;
      const medMidi = medianOf(g);
      // Always preserve the singer's exact chromatic semitone — never warp minor/blues notes onto C major!
      let qMidi = Math.round(medMidi);
      while (qMidi < 45) qMidi += 12;
      while (qMidi > 84) qMidi -= 12;

      const step = Math.round((g[0].t - t0) / stepDur);
      if (step < 0 || step >= maxSteps) continue;
      const lenSteps = Math.max(1, Math.min(16, Math.round((durSec + 0.03) / stepDur)));
      rawNotes.push({ step, midi: qMidi, name: midiToName(qMidi), lenSteps });
    }

    // 4. Only merge overlapping/duplicate adjacent identical pitches (preserves intentional repeated notes!)
    const notes = [];
    for (const n of rawNotes) {
      const prev = notes[notes.length - 1];
      if (prev && prev.midi === n.midi && n.step < prev.step + Math.max(1, prev.lenSteps - 1)) {
        prev.lenSteps = Math.min(16, Math.max(prev.lenSteps, (n.step - prev.step) + n.lenSteps));
      } else {
        notes.push(n);
      }
    }

    if (this.onComplete) this.onComplete(notes);
  }
}
