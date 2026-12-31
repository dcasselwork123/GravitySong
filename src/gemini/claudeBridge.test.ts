import { describe, expect, it, vi, afterEach } from "vitest";
import { createSpeechTranscriber } from "./claudeBridge";

describe("createSpeechTranscriber interim preservation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("emits unfinalized interim transcript when push-to-talk ends early", () => {
    let instance: Record<string, unknown> = {};
    class FakeSpeechRecognition extends EventTarget {
      continuous = false;
      interimResults = false;
      lang = "en-US";
      onresult: ((ev: unknown) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      onstart: (() => void) | null = null;
      constructor() {
        super();
        instance = this as unknown as Record<string, unknown>;
      }
      start() {
        this.onstart?.();
      }
      stop() {
        this.onend?.();
      }
      abort() {
        this.onend?.();
      }
    }

    vi.stubGlobal("window", {
      SpeechRecognition: FakeSpeechRecognition,
      setTimeout,
      clearTimeout,
    });

    const finals: string[] = [];
    const interims: string[] = [];
    const transcriber = createSpeechTranscriber({
      onInterim: (t) => interims.push(t),
      onFinal: (t) => finals.push(t),
      onActiveChange: () => {},
      onError: () => {},
    });

    transcriber.startOnce();
    const rec = instance as unknown as FakeSpeechRecognition;
    rec.onresult?.({
      resultIndex: 0,
      results: {
        length: 1,
        0: { isFinal: false, length: 1, 0: { transcript: "add tambourine" } },
      },
    });
    expect(interims).toEqual(["add tambourine"]);

    // Release push-to-talk before browser marks result final
    transcriber.stopOnce();
    expect(finals).toEqual(["add tambourine"]);
  });
});
