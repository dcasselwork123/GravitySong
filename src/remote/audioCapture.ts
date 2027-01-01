import {
  beginMicCapture,
  endMicCapture,
  ensurePlayAndRecord,
  formatMicCaptureError,
  isAudioSessionCategoryError,
} from "./audioSession";
import {
  DEFAULT_TAKE_SAMPLE_RATE,
  computeRms,
  concatFloat32Chunks,
  downsampleMono,
  encodeMonoWav,
  normalizePeak,
  trimSilence,
} from "./wavEncoder";

export interface CapturedAudioResult {
  wavBlob: Blob;
  durationSec: number;
  sampleRate: number;
}

export interface UploadedTake {
  index: number;
  manifestUrl: string;
  filename: string;
}

export interface PhoneAudioCapturerOptions {
  /** Called periodically while recording with instantaneous RMS amplitude [0..1]. */
  onLevel?: (rms: number) => void;
  /** Target mono sample rate for the encoded WAV (default 22050 Hz). */
  targetSampleRate?: number;
  /** Whether to gently trim leading/trailing silence (default true). */
  trimSilence?: boolean;
  /** Whether to gently normalize peak amplitude (default true). */
  normalize?: boolean;
}

type AudioContextCtor = new (contextOptions?: AudioContextOptions) => AudioContext;

function getAudioContextCtor(): AudioContextCtor | null {
  const win = globalThis as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function isPermissionDeniedError(err: unknown): boolean {
  const name =
    err instanceof Error
      ? err.name
      : typeof err === "object" && err !== null && "name" in err
        ? String((err as { name?: unknown }).name ?? "")
        : "";
  return name === "NotAllowedError" || name === "PermissionDeniedError";
}

async function getUserMediaWithSessionRetry(
  constraints: MediaStreamConstraints
): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia(constraints);
  } catch (err) {
    if (isAudioSessionCategoryError(err)) {
      ensurePlayAndRecord();
      return await navigator.mediaDevices.getUserMedia(constraints);
    }
    throw err;
  }
}

async function requestMicStream(): Promise<MediaStream> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error(
      "Microphone capture requires HTTPS (secure context). Open the remote via Tailscale HTTPS."
    );
  }
  try {
    return await getUserMediaWithSessionRetry({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
  } catch (err) {
    if (isPermissionDeniedError(err) || isAudioSessionCategoryError(err)) {
      throw formatMicCaptureError(err);
    }
    try {
      return await getUserMediaWithSessionRetry({ audio: true });
    } catch (fallbackErr) {
      throw formatMicCaptureError(fallbackErr);
    }
  }
}

function pickSupportedRecorderMime(): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return undefined;
  }
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4;codecs=mp4a.40.2",
    "audio/mp4",
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return undefined;
}

/**
 * Reliable mobile + desktop microphone capturer.
 * Primary path: AudioContext + ScriptProcessorNode (raw Float32 PCM, works reliably on iOS Safari
 * and Chrome without codec/MP4 decoding glitches).
 * Fallback path: MediaRecorder + AudioContext.decodeAudioData.
 */
export class PhoneAudioCapturer {
  private readonly opts: PhoneAudioCapturerOptions;
  private recording = false;
  private micSessionHeld = false;
  private startMs = 0;
  private mode: "pcm" | "recorder" | null = null;

  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private muteGain: GainNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private meterRafId: number | null = null;

  private pcmChunks: Float32Array[] = [];
  private sampleRate = 48000;

  private mediaRecorder: MediaRecorder | null = null;
  private recordedBlobs: Blob[] = [];
  private recorderStopPromise: Promise<Blob> | null = null;

  constructor(opts: PhoneAudioCapturerOptions = {}) {
    this.opts = opts;
  }

  isRecording(): boolean {
    return this.recording;
  }

  getDurationSec(): number {
    if (!this.recording) return 0;
    return Math.max(0, (performance.now() - this.startMs) / 1000);
  }

  private acquireMicSession(): void {
    if (!this.micSessionHeld) {
      this.micSessionHeld = true;
      beginMicCapture();
    } else {
      ensurePlayAndRecord();
    }
  }

  private releaseMicSession(): void {
    if (this.micSessionHeld) {
      this.micSessionHeld = false;
      endMicCapture();
    }
  }

  async start(): Promise<void> {
    if (this.recording) return;

    // Must run synchronously inside the user-gesture handler before any await.
    this.acquireMicSession();
    this.cleanup(false);

    let stream: MediaStream;
    try {
      stream = await requestMicStream();
    } catch (err) {
      this.cleanup(true);
      throw err;
    }
    this.stream = stream;

    const AudioCtxCtor = getAudioContextCtor();
    if (AudioCtxCtor) {
      try {
        await this.startPcmCapture(stream, AudioCtxCtor);
        this.mode = "pcm";
        this.recording = true;
        this.startMs = performance.now();
        return;
      } catch {
        this.teardownAudioGraph();
      }
    }

    if (typeof MediaRecorder !== "undefined") {
      try {
        this.startMediaRecorderFallback(stream, AudioCtxCtor);
        this.mode = "recorder";
        this.recording = true;
        this.startMs = performance.now();
        return;
      } catch (err) {
        this.cleanup(true);
        throw formatMicCaptureError(err);
      }
    }

    this.cleanup(true);
    throw new Error("This browser does not support Web Audio or MediaRecorder capture.");
  }

  private async startPcmCapture(
    stream: MediaStream,
    AudioCtxCtor: AudioContextCtor
  ): Promise<void> {
    const ctx = new AudioCtxCtor();
    this.audioCtx = ctx;
    if (ctx.state === "suspended") {
      await ctx.resume();
    }

    if (typeof ctx.createScriptProcessor !== "function") {
      throw new Error("ScriptProcessorNode unavailable");
    }

    this.sampleRate = ctx.sampleRate || 48000;
    this.pcmChunks = [];

    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    const muteGain = ctx.createGain();
    muteGain.gain.value = 0;

    processor.onaudioprocess = (ev: AudioProcessingEvent) => {
      if (!this.recording) return;
      const input = ev.inputBuffer.getChannelData(0);
      const copy = new Float32Array(input.length);
      copy.set(input);
      this.pcmChunks.push(copy);

      if (this.opts.onLevel) {
        this.opts.onLevel(computeRms(copy));
      }
    };

    source.connect(processor);
    processor.connect(muteGain);
    muteGain.connect(ctx.destination);

    this.sourceNode = source;
    this.processorNode = processor;
    this.muteGain = muteGain;
  }

  private startMediaRecorderFallback(
    stream: MediaStream,
    AudioCtxCtor: AudioContextCtor | null
  ): void {
    const mimeType = pickSupportedRecorderMime();
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    this.mediaRecorder = recorder;
    this.recordedBlobs = [];

    recorder.ondataavailable = (ev: BlobEvent) => {
      if (ev.data && ev.data.size > 0) {
        this.recordedBlobs.push(ev.data);
      }
    };

    this.recorderStopPromise = new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => {
        const type = recorder.mimeType || mimeType || "audio/webm";
        resolve(new Blob(this.recordedBlobs, { type }));
      };
      recorder.onerror = () => {
        reject(new Error("MediaRecorder encountered an error while recording."));
      };
    });

    if (AudioCtxCtor && this.opts.onLevel) {
      try {
        const ctx = new AudioCtxCtor();
        this.audioCtx = ctx;
        if (ctx.state === "suspended") {
          void ctx.resume().catch(() => {});
        }
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        source.connect(analyser);
        this.sourceNode = source;
        this.analyserNode = analyser;
        const buf = new Float32Array(analyser.fftSize);
        const tick = () => {
          if (!this.recording || !this.analyserNode) return;
          this.analyserNode.getFloatTimeDomainData(buf);
          this.opts.onLevel?.(computeRms(buf));
          this.meterRafId = requestAnimationFrame(tick);
        };
        this.meterRafId = requestAnimationFrame(tick);
      } catch {
        // Level meter is optional in fallback mode
      }
    }

    recorder.start(250);
  }

  async stop(): Promise<CapturedAudioResult> {
    if (!this.recording) {
      throw new Error("Recorder is not active.");
    }
    this.recording = false;
    const elapsedSec = Math.max(0.1, (performance.now() - this.startMs) / 1000);
    const activeMode = this.mode;

    let monoSamples: Float32Array;
    let sourceRate: number;

    if (activeMode === "pcm") {
      const chunks = this.pcmChunks;
      sourceRate = this.sampleRate;
      this.pcmChunks = [];
      this.cleanup();

      if (chunks.length === 0) {
        throw new Error("No audio was captured. Check microphone permissions and try again.");
      }
      monoSamples = concatFloat32Chunks(chunks);
    } else if (activeMode === "recorder" && this.mediaRecorder && this.recorderStopPromise) {
      const recorder = this.mediaRecorder;
      const stopPromise = this.recorderStopPromise;
      if (recorder.state !== "inactive") {
        recorder.stop();
      }
      const rawBlob = await stopPromise;
      this.cleanup();

      const decoded = await decodeBlobToMono(rawBlob);
      monoSamples = decoded.samples;
      sourceRate = decoded.sampleRate;
    } else {
      this.cleanup();
      throw new Error("No active recording mode found.");
    }

    this.opts.onLevel?.(0);

    const targetRate = this.opts.targetSampleRate ?? DEFAULT_TAKE_SAMPLE_RATE;
    let processed = downsampleMono(monoSamples, sourceRate, targetRate);
    const finalRate = targetRate < sourceRate ? targetRate : sourceRate;

    if (this.opts.trimSilence !== false) {
      processed = trimSilence(processed, finalRate);
    }
    if (this.opts.normalize !== false) {
      processed = normalizePeak(processed);
    }

    if (processed.length === 0) {
      throw new Error("Recorded audio was empty.");
    }

    const durationSec = Math.max(0.1, processed.length / finalRate || elapsedSec);
    const wavBuffer = encodeMonoWav(processed, finalRate);
    const wavBlob = new Blob([wavBuffer], { type: "audio/wav" });

    return {
      wavBlob,
      durationSec,
      sampleRate: finalRate,
    };
  }

  cancel(): void {
    this.recording = false;
    if (this.mediaRecorder && this.mediaRecorder.state !== "inactive") {
      try {
        this.mediaRecorder.stop();
      } catch {
        // ignore
      }
    }
    this.pcmChunks = [];
    this.recordedBlobs = [];
    this.cleanup();
    this.opts.onLevel?.(0);
  }

  destroy(): void {
    this.cancel();
  }

  private teardownAudioGraph(): void {
    if (this.meterRafId !== null) {
      cancelAnimationFrame(this.meterRafId);
      this.meterRafId = null;
    }
    try {
      if (this.processorNode) {
        this.processorNode.onaudioprocess = null;
        this.processorNode.disconnect();
      }
      this.sourceNode?.disconnect();
      this.analyserNode?.disconnect();
      this.muteGain?.disconnect();
    } catch {
      // ignore disconnect errors
    }
    if (this.audioCtx && this.audioCtx.state !== "closed") {
      void this.audioCtx.close().catch(() => {});
    }
    this.sourceNode = null;
    this.processorNode = null;
    this.analyserNode = null;
    this.muteGain = null;
    this.audioCtx = null;
  }

  private cleanup(releaseSession = true): void {
    this.teardownAudioGraph();
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
    }
    this.stream = null;
    this.mediaRecorder = null;
    this.recorderStopPromise = null;
    this.mode = null;
    if (releaseSession) {
      this.releaseMicSession();
    }
  }
}

async function decodeBlobToMono(blob: Blob): Promise<{ samples: Float32Array; sampleRate: number }> {
  const AudioCtxCtor = getAudioContextCtor();
  if (!AudioCtxCtor) {
    throw new Error("AudioContext unavailable for decoding recorded audio.");
  }
  const arrayBuffer = await blob.arrayBuffer();
  const ctx = new AudioCtxCtor();
  try {
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const numChannels = audioBuffer.numberOfChannels;
    const length = audioBuffer.length;
    if (numChannels <= 1) {
      return {
        samples: new Float32Array(audioBuffer.getChannelData(0)),
        sampleRate: audioBuffer.sampleRate,
      };
    }
    const mixed = new Float32Array(length);
    for (let ch = 0; ch < numChannels; ch++) {
      const data = audioBuffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        mixed[i] = (mixed[i] ?? 0) + (data[i] ?? 0) / numChannels;
      }
    }
    return { samples: mixed, sampleRate: audioBuffer.sampleRate };
  } finally {
    if (ctx.state !== "closed") {
      void ctx.close().catch(() => {});
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Uploads a mono 16-bit WAV take to `/api/vocals/save` with automatic retries
 * and clear error messages.
 */
export async function uploadTakeWav(wavBlob: Blob, retries = 2): Promise<UploadedTake> {
  if (wavBlob.size <= 44) {
    throw new Error("Recorded WAV is empty. Try recording a longer take.");
  }

  const maxAttempts = Math.max(1, retries + 1);
  let lastError: Error = new Error("Upload failed.");

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch("/api/vocals/save", {
        method: "POST",
        headers: { "Content-Type": "audio/wav" },
        body: wavBlob,
      });

      if (!res.ok) {
        let serverMsg = "";
        try {
          const errJson = (await res.json()) as { error?: unknown };
          if (typeof errJson.error === "string" && errJson.error.trim()) {
            serverMsg = `: ${errJson.error.trim()}`;
          }
        } catch {
          // ignore non-JSON error body
        }
        const httpErr = new Error(`Upload failed (HTTP ${res.status}${serverMsg})`);
        // Only retry on 5xx / 429 / 408
        if (res.status >= 500 || res.status === 429 || res.status === 408) {
          throw httpErr;
        }
        throw Object.assign(httpErr, { fatal: true });
      }

      const data = (await res.json()) as {
        ok?: unknown;
        index?: unknown;
        filename?: unknown;
        manifestUrl?: unknown;
        error?: unknown;
      };

      if (
        data.ok !== true ||
        typeof data.index !== "number" ||
        typeof data.filename !== "string" ||
        typeof data.manifestUrl !== "string"
      ) {
        const msg =
          typeof data.error === "string" && data.error.trim()
            ? data.error.trim()
            : "Studio returned an unexpected response when saving take.";
        throw new Error(msg);
      }

      return {
        index: data.index,
        filename: data.filename,
        manifestUrl: data.manifestUrl,
      };
    } catch (err) {
      const isFatal =
        typeof err === "object" &&
        err !== null &&
        "fatal" in err &&
        (err as { fatal?: boolean }).fatal === true;
      lastError =
        err instanceof Error
          ? err
          : new Error(`Network error uploading take: ${String(err)}`);

      if (isFatal || attempt >= maxAttempts) {
        break;
      }
      await delay(350 * attempt);
    }
  }

  throw new Error(
    `Could not upload take to Studio (${lastError.message}). Check Tailscale connection and retry.`
  );
}
