import { describe, expect, it } from "vitest";
import {
  applyLiveCodeResponse,
  compactSessionPayload,
  createBlankSessionState,
  sanitizeStrudelCode,
} from "./reducer";
import { estimateUsageUsd, normalizeAudioMimeType } from "../gemini/schema";

describe("Infinite-genre SessionState reducer", () => {
  it("starts as a clean blank canvas with zero canned song or custom world", () => {
    const state = createBlankSessionState();
    expect(state.strudelCode).toBe("");
    expect(state.visualCode).toBe("");
    expect(state.revision).toBe(0);
    expect(state.visualRevision).toBe(0);
  });

  it("applies live Strudel code, on-the-fly visualCode, and arbitrary genre cleanly", () => {
    const initial = createBlankSessionState();
    const next = applyLiveCodeResponse(initial, {
      transcript: "Give me a 172 BPM liquid dnb roller inside a floating neon cathedral",
      intent: {
        action: "compose.set_genre",
        genre: "liquid dnb",
        bpm: 172,
        detail: "Fast breakbeat + sub bass + live-generated neon cathedral",
      },
      strudelCode: '```js\nsetcpm(172/4)\nstack(s("bd ~ ~ ~ ~ ~ bd ~"))\n```',
      visualCode: "```js\nreturn (t, meter) => {};\n```",
      visuals: {
        palette: ["#0af", "#ff00aa", "#112233"],
        intensity: 1.2,
      },
    });

    expect(next.genre).toBe("liquid dnb");
    expect(next.bpm).toBe(172);
    expect(next.revision).toBe(1);
    expect(next.visualRevision).toBe(1);
    expect(next.strudelCode).toBe('setcpm(172/4)\nstack(s("bd ~ ~ ~ ~ ~ bd ~"))');
    expect(next.visualCode).toBe("return (t, meter) => {};");
    expect(next.visuals.archetype).toBe("custom_live");
    expect(next.visuals.palette).toEqual(["#00aaff", "#ff00aa", "#112233"]);
  });

  it("preserves existing custom visualCode on audio-only tweaks", () => {
    const withWorld = applyLiveCodeResponse(createBlankSessionState(), {
      transcript: "build a chrome lotus",
      intent: { action: "visuals.generate_world" },
      strudelCode: 's("bd*4")',
      visualCode: "return (t) => {};",
    });

    const audioOnly = applyLiveCodeResponse(withWorld, {
      transcript: "make it 130 bpm",
      intent: { action: "compose.set_tempo", bpm: 130 },
      strudelCode: 'setcpm(130/4)\ns("bd*4")',
    });

    expect(audioOnly.visualCode).toBe("return (t) => {};");
    expect(audioOnly.visualRevision).toBe(1);
    expect(audioOnly.revision).toBe(2);
  });

  it("ignores invalid visual archetypes, NaN tempos, and bad hex colors safely", () => {
    const initial = createBlankSessionState();
    const next = applyLiveCodeResponse(initial, {
      transcript: "weird response",
      intent: { action: "compose.update" },
      bpm: Number.NaN,
      strudelCode: 's("bd*4")',
      visuals: {
        archetype: "not_a_real_scene" as never,
        palette: ["bad", "nope", "zzz"] as never,
        bloom: 999,
      },
    });

    expect(next.bpm).toBe(122);
    expect(next.visuals.archetype).toBe("disco_ball");
    expect(next.visuals.palette).toEqual(initial.visuals.palette);
    expect(next.visuals.bloom).toBe(1.5);
  });

  it("strips code fences, builds compact payload, normalizes MIME, and bills thoughts tokens", () => {
    expect(sanitizeStrudelCode("```javascript\nstack(s('bd'))\n```")).toBe("stack(s('bd'))");
    const payload = compactSessionPayload(createBlankSessionState());
    expect("sessionId" in payload).toBe(false);
    expect("visualCode" in payload).toBe(true);
    expect(normalizeAudioMimeType("audio/webm;codecs=opus")).toBe("audio/webm");
    expect(estimateUsageUsd(1_000_000, 500_000, 500_000)).toBeCloseTo(5.0, 5);
  });
});

describe("sanitizeLiveCode — sample alias rewriting", () => {
  it("rewrites oh to 808oh inside s() string args", () => {
    expect(sanitizeStrudelCode(`s("[~ oh]*4").gain(0.45)`)).toBe(`s("[~ 808oh]*4").gain(0.45)`);
  });

  it("rewrites rim to rs inside s() string args", () => {
    expect(sanitizeStrudelCode(`s("~ ~ rim ~ ~ rim ~ ~")`)).toBe(`s("~ ~ rs ~ ~ rs ~ ~")`);
  });

  it("does NOT rewrite oh or rim outside sound strings", () => {
    const code = `const oh = 1; const rim = 2;`;
    expect(sanitizeStrudelCode(code)).toBe(code);
  });

  it("does NOT rewrite 808oh (already correct)", () => {
    const code = `s("~ 808oh ~ 808oh").gain(0.45)`;
    expect(sanitizeStrudelCode(code)).toBe(code);
  });

  it("rewrites oh and rim in sound() calls too", () => {
    expect(sanitizeStrudelCode(`sound("oh rim bd")`)).toBe(`sound("808oh rs bd")`);
  });

  it("handles multiple s() calls in one code block", () => {
    const code = `stack(\n  s("bd*4"),\n  s("~ oh ~ oh"),\n  s("~ ~ rim ~")\n)`;
    const result = sanitizeStrudelCode(code);
    expect(result).toContain("808oh");
    expect(result).toContain("rs");
    expect(result).not.toMatch(/\boh\b/);
    expect(result).not.toMatch(/\brim\b/);
  });

  it("maps guitar to gtr and piano/rhodes/rhodey to triangle inside s()/sound()", () => {
    expect(sanitizeStrudelCode(`note("c3 e3").s("guitar")`)).toBe(`note("c3 e3").s("gtr")`);
    expect(sanitizeStrudelCode(`note("c3 e3").s("piano")`)).toBe(`note("c3 e3").s("triangle")`);
    expect(sanitizeStrudelCode(`note("c3 e3").sound("rhodes")`)).toBe(`note("c3 e3").sound("triangle")`);
    expect(sanitizeStrudelCode(`note("c3 e3").s("rhodey")`)).toBe(`note("c3 e3").s("triangle")`);
  });

  it("does NOT rewrite guitar/piano/rhodes/rhodey outside s()/sound() string args", () => {
    const code = `const guitar = "rhodes"; const piano = "rhodey";`;
    expect(sanitizeStrudelCode(code)).toBe(code);
  });
});
