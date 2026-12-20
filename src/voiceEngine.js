// Voice command recognition (Web Speech API) + Hum/Sing pitch detection (autocorrelation)

import { freqToMidi, midiToName, quantizeMidiToKey } from "./musicTheory.js";

export class VoiceCommandController {
  constructor({ onTranscript, onInterim, onStatus, onError }) {
    this.onTranscript = onTranscript;
    this.onInterim = onInterim;
    this.onStatus = onStatus;
    this.onError = onError;
    this.recognition = null;
    this.listening = false;
    this.shouldRestart = false;
  }

  isSupported() {
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  start() {
    if (!this.isSupported()) {
      this.onError("Speech recognition is not supported in this browser (try Chrome or Edge). Use the prompt box or chips instead!");
      return false;
    }
    if (this.listening) return true;

    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    this.recognition = new SR();
    // iOS Safari handles single-utterance restart much more reliably than continuous=true
    this.recognition.continuous = !isIOS;
    this.recognition.interimResults = true;
    this.recognition.lang = "en-US";

    this.shouldRestart = true;

    this.recognition.onstart = () => {
      this.listening = true;
      this.onStatus(true);
    };

    this.recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const text = res[0].transcript.trim();
        if (res.isFinal) {
          if (text) this.onTranscript(text);
        } else {
          interim += text + " ";
        }
      }
      if (interim && this.onInterim) this.onInterim(interim.trim());
    };

    this.recognition.onerror = (ev) => {
      if (ev.error === "no-speech" || ev.error === "aborted") return;
      if (ev.error === "not-allowed" || ev.error === "service-not-allowed") {
        this.shouldRestart = false;
        this.onError("Microphone permission denied. Allow mic access in your browser to use voice control.");
      } else {
        this.onError(`Voice error: ${ev.error}`);
      }
    };

    this.recognition.onend = () => {
      this.listening = false;
      if (this.shouldRestart) {
        setTimeout(() => {
          if (!this.shouldRestart) return;
          try {
            this.recognition.start();
          } catch {
            this.shouldRestart = false;
            this.onStatus(false);
          }
        }, isIOS ? 220 : 60);
      } else {
        this.onStatus(false);
      }
    };

    try {
      this.recognition.start();
      return true;
    } catch (err) {
      this.onError(`Could not start mic: ${err.message}`);
      return false;
    }
  }

  stop() {
    this.shouldRestart = false;
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch {
        // ignore
      }
    }
    this.listening = false;
    this.onStatus(false);
  }

  toggle() {
    if (this.listening) {
      this.stop();
      return false;
    }
    return this.start();
  }
}

// Fast normalized autocorrelation pitch detector (ACF2+)
function detectPitch(buf, sampleRate) {
  const size = buf.length;
  let rms = 0;
  for (let i = 0; i < size; i++) {
    rms += buf[i] * buf[i];
  }
  rms = Math.sqrt(rms / size);
  if (rms < 0.018) return -1;

  // Trim quiet edges
  let r1 = 0;
  let r2 = size - 1;
  const threshold = 0.2;
  for (let i = 0; i < size / 2; i++) {
    if (Math.abs(buf[i]) < threshold) { r1 = i; break; }
  }
  for (let i = 1; i < size / 2; i++) {
    if (Math.abs(buf[size - i]) < threshold) { r2 = size - i; break; }
  }
  const trimmed = buf.slice(r1, r2);
  const tSize = trimmed.length;
  if (tSize < 64) return -1;

  const c = new Float32Array(tSize);
  for (let i = 0; i < tSize; i++) {
    let sum = 0;
    for (let j = 0; j < tSize - i; j++) {
      sum += trimmed[j] * trimmed[j + i];
    }
    c[i] = sum;
  }

  let d = 0;
  while (d + 1 < tSize && c[d] > c[d + 1]) d++;

  let maxVal = -1;
  let maxPos = -1;
  for (let i = d; i < tSize; i++) {
    if (c[i] > maxVal) {
      maxVal = c[i];
      maxPos = i;
    }
  }
  if (maxPos <= 0) return -1;

  // Parabolic interpolation for smooth frequency precision
  const x1 = maxPos > 0 ? c[maxPos - 1] : c[maxPos];
  const x2 = c[maxPos];
  const x3 = maxPos + 1 < tSize ? c[maxPos + 1] : c[maxPos];
  const a = (x1 + x3 - 2 * x2) / 2;
  const b = (x3 - x1) / 2;
  const T0 = a ? maxPos - b / (2 * a) : maxPos;

  const freq = sampleRate / T0;
  if (freq < 75 || freq > 1050) return -1;
  return freq;
}

export class HumRecorder {
  constructor({ getKey, getBpm, onFrame, onComplete, onError }) {
    this.getKey = getKey;
    this.getBpm = getBpm;
    this.onFrame = onFrame;
    this.onComplete = onComplete;
    this.onError = onError;

    this.active = false;
    this.stream = null;
    this.ctx = null;
    this.analyser = null;
    this.rafId = null;
    this.startTime = 0;
    this.samples = [];
    this.buf = new Float32Array(2048);
  }

  async start(durationSec = 4.0) {
    if (this.active) return;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      this.onError("Microphone access denied. Enable mic access or click the Jam Keys to play a melody!");
      return;
    }

    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC();
    const source = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    source.connect(this.analyser);

    this.active = true;
    this.samples = [];
    this.startTime = performance.now();
    this.durationSec = durationSec;

    const loop = () => {
      if (!this.active) return;
      const elapsed = (performance.now() - this.startTime) / 1000;
      this.analyser.getFloatTimeDomainData(this.buf);
      const freq = detectPitch(this.buf, this.ctx.sampleRate);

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
        this.onFrame({ elapsed, duration: this.durationSec, freq, noteName, cents, sampleCount: this.samples.length });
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
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }

    // Quantize hummed samples to a 32-step (2-bar) melody grid in the current key
    const key = this.getKey();
    const bpm = this.getBpm();
    const stepDur = 60 / bpm / 4;
    const bins = new Map();

    for (const s of this.samples) {
      const step = Math.floor(s.t / stepDur) % 32;
      if (!bins.has(step)) bins.set(step, []);
      bins.get(step).push(s.midi);
    }

    const rawNotes = [];
    const sortedSteps = Array.from(bins.keys()).sort((a, b) => a - b);
    for (const step of sortedSteps) {
      const arr = bins.get(step);
      if (arr.length < 2) continue;
      arr.sort((a, b) => a - b);
      const median = arr[Math.floor(arr.length / 2)];
      let qMidi = quantizeMidiToKey(median, key);
      // Lift bassy hums into a nice synth lead octave
      while (qMidi < 60) qMidi += 12;
      while (qMidi > 84) qMidi -= 12;
      rawNotes.push({ step, midi: qMidi, name: midiToName(qMidi), lenSteps: 2 });
    }

    // Merge consecutive identical notes into sustained steps
    const notes = [];
    for (const n of rawNotes) {
      const prev = notes[notes.length - 1];
      if (prev && prev.midi === n.midi && n.step <= prev.step + prev.lenSteps + 1) {
        prev.lenSteps = Math.min(8, n.step - prev.step + 2);
      } else {
        notes.push({ ...n });
      }
    }

    if (this.onComplete) this.onComplete(notes);
  }
}
