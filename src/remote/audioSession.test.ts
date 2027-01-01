import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhoneAudioCapturer } from "./audioCapture";
import {
  beginMicCapture,
  endMicCapture,
  formatMicCaptureError,
  isAudioSessionCategoryError,
  isMicCaptureActive,
  requestPlaybackSession,
  resetAudioSessionStateForTests,
  setListenActive,
} from "./audioSession";
import { createVoicePrompter } from "./voicePrompt";
import { createWebRtcListenController } from "./webrtcListen";
import type { RemoteTransportClient } from "./protocol";

interface MockAudioSession {
  type: string;
}

function makeFakeStream(): MediaStream {
  const stop = vi.fn();
  return {
    getTracks: () => [{ stop } as unknown as MediaStreamTrack],
    getAudioTracks: () => [{ stop } as unknown as MediaStreamTrack],
  } as unknown as MediaStream;
}

class FakeAudioContext {
  state: AudioContextState = "suspended";
  sampleRate = 48000;
  destination = {} as AudioDestinationNode;

  resume = vi.fn(async () => {
    this.state = "running";
  });

  close = vi.fn(async () => {
    this.state = "closed";
  });

  createMediaStreamSource = vi.fn(() => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
  }));

  createScriptProcessor = vi.fn(() => ({
    onaudioprocess: null as ((ev: AudioProcessingEvent) => void) | null,
    connect: vi.fn(),
    disconnect: vi.fn(),
  }));

  createGain = vi.fn(() => ({
    gain: { value: 1 },
    connect: vi.fn(),
    disconnect: vi.fn(),
  }));
}

describe("audioSession & PhoneAudioCapturer iOS Safari compatibility", () => {
  const originalNavigator = globalThis.navigator;
  const originalAudioContext = globalThis.AudioContext;
  const originalWindow = globalThis.window;

  let audioSession: MockAudioSession;
  let getUserMediaMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetAudioSessionStateForTests();
    audioSession = { type: "playback" };
    getUserMediaMock = vi.fn(async () => makeFakeStream());

    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      writable: true,
      value: {
        audioSession,
        mediaDevices: {
          getUserMedia: getUserMediaMock,
        },
      },
    });
    Object.defineProperty(globalThis, "AudioContext", {
      configurable: true,
      writable: true,
      value: FakeAudioContext,
    });
  });

  afterEach(() => {
    resetAudioSessionStateForTests();
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      writable: true,
      value: originalNavigator,
    });
    Object.defineProperty(globalThis, "AudioContext", {
      configurable: true,
      writable: true,
      value: originalAudioContext,
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: originalWindow,
    });
    vi.restoreAllMocks();
  });

  it("sets navigator.audioSession.type to 'play-and-record' synchronously BEFORE getUserMedia and restores to 'auto' after cancel/stop when not listening", async () => {
    let typeDuringGetUserMedia: string | undefined;
    getUserMediaMock.mockImplementation(async () => {
      typeDuringGetUserMedia = audioSession.type;
      return makeFakeStream();
    });

    const capturer = new PhoneAudioCapturer();
    // Calling start() synchronously switches audioSession.type before any await resolves
    const startPromise = capturer.start();
    expect(audioSession.type).toBe("play-and-record");
    expect(isMicCaptureActive()).toBe(true);

    await startPromise;
    expect(typeDuringGetUserMedia).toBe("play-and-record");
    expect(capturer.isRecording()).toBe(true);

    capturer.cancel();
    expect(isMicCaptureActive()).toBe(false);
    expect(audioSession.type).toBe("auto");
  });

  it("restores navigator.audioSession.type to 'playback' when Listen-on-Phone is active", async () => {
    setListenActive(true);
    audioSession.type = "playback";

    const capturer = new PhoneAudioCapturer();
    await capturer.start();
    expect(audioSession.type).toBe("play-and-record");

    capturer.destroy();
    expect(isMicCaptureActive()).toBe(false);
    expect(audioSession.type).toBe("playback");
  });

  it("prevents webrtcListen playback session requests from overriding 'play-and-record' during mic capture", async () => {
    const capturer = new PhoneAudioCapturer();
    await capturer.start();
    expect(audioSession.type).toBe("play-and-record");

    // Simulate webrtcListen unlockAudioElement / resumeAudio calling requestPlaybackSession()
    expect(requestPlaybackSession()).toBe(false);
    expect(audioSession.type).toBe("play-and-record");

    // Even if Listen-on-Phone becomes active while recording, playback is deferred until mic ends
    setListenActive(true);
    expect(requestPlaybackSession()).toBe(false);
    expect(audioSession.type).toBe("play-and-record");

    capturer.cancel();
    expect(audioSession.type).toBe("playback");

    // Once capture ends, requestPlaybackSession works again
    expect(requestPlaybackSession()).toBe(true);
    expect(audioSession.type).toBe("playback");
  });

  it("retries getUserMedia once after setting 'play-and-record' when iOS throws AudioSession category error", async () => {
    let attempts = 0;
    const typesObserved: string[] = [];
    getUserMediaMock.mockImplementation(async () => {
      attempts += 1;
      typesObserved.push(audioSession.type);
      if (attempts === 1) {
        // Simulate iOS reverting category or rejecting first attempt
        audioSession.type = "playback";
        const err = new Error("AudioSession category is not compatible with audio capture.");
        err.name = "InvalidStateError";
        throw err;
      }
      return makeFakeStream();
    });

    const capturer = new PhoneAudioCapturer();
    await capturer.start();

    expect(attempts).toBe(2);
    expect(typesObserved).toEqual(["play-and-record", "play-and-record"]);
    expect(capturer.isRecording()).toBe(true);

    capturer.destroy();
    expect(audioSession.type).toBe("auto");
  });

  it("restores audioSession and throws a friendly error if getUserMedia fails twice with AudioSession error", async () => {
    const categoryErr = new Error("AudioSession category is not compatible with audio capture.");
    categoryErr.name = "InvalidStateError";
    getUserMediaMock.mockRejectedValue(categoryErr);

    const capturer = new PhoneAudioCapturer();
    await expect(capturer.start()).rejects.toThrow(/tap record again/i);
    expect(isMicCaptureActive()).toBe(false);
    expect(audioSession.type).toBe("auto");
  });

  it("maps AudioSession, NotAllowedError, NotReadableError, and NotFoundError to friendly retryable messages", () => {
    const sessionErr = new Error("AudioSession category is not compatible with audio capture.");
    expect(isAudioSessionCategoryError(sessionErr)).toBe(true);
    expect(formatMicCaptureError(sessionErr).message).toMatch(/tap record again/i);

    const deniedErr = new Error("denied");
    deniedErr.name = "NotAllowedError";
    expect(formatMicCaptureError(deniedErr).message).toMatch(/permission denied.*tap record again/i);

    const busyErr = new Error("busy");
    busyErr.name = "NotReadableError";
    expect(formatMicCaptureError(busyErr).message).toMatch(/busy.*tap record again/i);

    const notFoundErr = new Error("missing");
    notFoundErr.name = "NotFoundError";
    expect(formatMicCaptureError(notFoundErr).message).toMatch(/no microphone found.*tap record again/i);
  });

  it("switches audioSession to 'play-and-record' for Web Speech recognition and restores when it ends", async () => {
    let typeAtRecStart: string | undefined;
    let activeRec: FakeSpeechRec | null = null;

    class FakeSpeechRec extends EventTarget {
      continuous = false;
      interimResults = false;
      lang = "en-US";
      onstart: (() => void) | null = null;
      onresult: ((ev: unknown) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      onend: (() => void) | null = null;

      start(): void {
        activeRec = this;
        typeAtRecStart = audioSession.type;
        this.onstart?.();
      }
      stop(): void {
        this.onend?.();
      }
      abort(): void {
        this.onend?.();
      }
    }

    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: { webkitSpeechRecognition: FakeSpeechRec },
    });

    const prompter = createVoicePrompter({ onFinal: vi.fn() });
    await prompter.start();

    expect(typeAtRecStart).toBe("play-and-record");
    expect(audioSession.type).toBe("play-and-record");
    expect(activeRec).not.toBeNull();

    prompter.stop();
    expect(audioSession.type).toBe("auto");
    expect(isMicCaptureActive()).toBe(false);
  });

  it("handles nested beginMicCapture / endMicCapture cleanly", () => {
    setListenActive(false);
    audioSession.type = "playback";

    beginMicCapture();
    beginMicCapture();
    expect(audioSession.type).toBe("play-and-record");
    endMicCapture();
    expect(isMicCaptureActive()).toBe(true);
    expect(audioSession.type).toBe("play-and-record");
    endMicCapture();
    expect(isMicCaptureActive()).toBe(false);
    expect(audioSession.type).toBe("auto");
  });

  it("webrtcListen controller does not force 'playback' during active mic capture and restores 'playback' when capture ends", async () => {
    const origDocument = globalThis.document;
    const origMediaStream = globalThis.MediaStream;
    const origRtcPeerConnection = globalThis.RTCPeerConnection;

    const fakeMediaEl = () => ({
      setAttribute: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      remove: vi.fn(),
      play: vi.fn(async () => {}),
      pause: vi.fn(),
      style: { display: "" },
      muted: false,
      autoplay: false,
      controls: false,
      srcObject: null as unknown,
      className: "",
    });

    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: {
        createElement: vi.fn(() => fakeMediaEl()),
        body: { appendChild: vi.fn() },
      },
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
      },
    });
    Object.defineProperty(globalThis, "MediaStream", {
      configurable: true,
      writable: true,
      value: class FakeMediaStream {
        addTrack = vi.fn();
        getAudioTracks = () => [];
      },
    });
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      configurable: true,
      writable: true,
      value: class FakeRTCPeerConnection {
        ontrack: unknown = null;
        onicecandidate: unknown = null;
        onconnectionstatechange: unknown = null;
        connectionState = "new";
        close = vi.fn();
      },
    });

    const fakeTransport = {
      postRaw: vi.fn(async () => true),
      onRtcSignal: vi.fn(() => () => {}),
      onConnection: vi.fn(() => () => {}),
    } as unknown as RemoteTransportClient;

    try {
      const listen = createWebRtcListenController(fakeTransport);
      const capturer = new PhoneAudioCapturer();

      // Start mic capture first -> audioSession becomes "play-and-record"
      await capturer.start();
      expect(audioSession.type).toBe("play-and-record");

      // Starting Listen-on-Phone or resuming audio MUST NOT force "playback" during capture
      listen.start();
      expect(audioSession.type).toBe("play-and-record");
      listen.resumeAudio();
      expect(audioSession.type).toBe("play-and-record");

      // Stopping mic capture restores "playback" because Listen-on-Phone is active
      capturer.cancel();
      expect(audioSession.type).toBe("playback");

      // Stopping Listen-on-Phone releases "playback" back to "auto"
      listen.destroy();
      expect(audioSession.type).toBe("auto");
    } finally {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        writable: true,
        value: origDocument,
      });
      Object.defineProperty(globalThis, "MediaStream", {
        configurable: true,
        writable: true,
        value: origMediaStream,
      });
      Object.defineProperty(globalThis, "RTCPeerConnection", {
        configurable: true,
        writable: true,
        value: origRtcPeerConnection,
      });
    }
  });
});
