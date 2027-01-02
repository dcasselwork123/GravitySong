import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HELIUM_PRODUCER_SYSTEM_PROMPT,
  LAYER_NAMING_PROMPT_RULE,
  extractLayerNamesFromCode,
  formatActiveLayersLine,
} from "./schema";
import {
  buildGeminiSessionContext,
  parseLocalDemoCommand,
} from "./client";
import { promptClaudeActions, promptClaudeCli } from "./claudeBridge";
import { promptAntigravityActions, promptAntigravityCli } from "./antigravityBridge";
import { createBlankSessionState } from "../state/reducer";
import type { StudioRig } from "../composer/actions";

const SAMPLE_LAYERED_CODE = `setcpm(120/4)
stack(
  // @layer drums
  s("bd*4").gain(0.9),
  // @layer bass [muted]
  note("c2 g2").s("sawtooth").gain(0.6),
  // @layer sax melody [vol:0.80]
  note("c4 e4 g4").s("tenor_sax").gain(0.5)
)`;

function makeTestRig(): StudioRig {
  return {
    style: "disco",
    key: "C major",
    bpm: 120,
    chords: ["Cmaj7", "Am7"],
    tracks: { drums: {}, bass: {} } as unknown as StudioRig["tracks"],
    archetype: "disco_ball",
  } as StudioRig;
}

describe("layer prompt rules & extraction", () => {
  it("documents // @layer rules in HELIUM_PRODUCER_SYSTEM_PROMPT and LAYER_NAMING_PROMPT_RULE", () => {
    for (const prompt of [HELIUM_PRODUCER_SYSTEM_PROMPT, LAYER_NAMING_PROMPT_RULE]) {
      expect(prompt).toContain("// @layer <name>");
      expect(prompt).toContain("[vol:...]");
      expect(prompt).toContain("[muted]");
      expect(prompt).toContain("[solo]");
    }
  });

  it("extracts layer names including mixer tags from strudelCode", () => {
    expect(extractLayerNamesFromCode(SAMPLE_LAYERED_CODE)).toEqual([
      "drums",
      "bass [muted]",
      "sax melody [vol:0.80]",
    ]);
    expect(formatActiveLayersLine(SAMPLE_LAYERED_CODE)).toBe(
      "Active layers: drums, bass [muted], sax melody [vol:0.80]"
    );
    expect(extractLayerNamesFromCode("")).toEqual([]);
    expect(formatActiveLayersLine("setcpm(120/4)\ns('bd*4')")).toBe("");
  });
});

describe("client local demo presets & context", () => {
  it("includes // @layer headers in all LOCAL_GENRE_PATCHES", () => {
    const state = createBlankSessionState();
    for (const trigger of ["disco", "liquid dnb", "phonk", "deep house", "synthwave", "ambient", "afrobeats"]) {
      const res = parseLocalDemoCommand(trigger, state);
      const layers = extractLayerNamesFromCode(res.strudelCode);
      expect(layers.length, `expected @layer headers for ${trigger}`).toBeGreaterThanOrEqual(2);
    }
  });

  it("resets clear / clear all / new song / start over / blank canvas to 80 BPM C major Untitled Jam", () => {
    const state = createBlankSessionState();
    for (const cmd of ["clear", "clear all", "new song", "start over", "blank canvas"]) {
      const res = parseLocalDemoCommand(cmd, state);
      expect(res.bpm, cmd).toBe(80);
      expect(res.key, cmd).toBe("C major");
      expect(res.genre, cmd).toBe("blank canvas");
      expect(res.songTitle, cmd).toBe("Untitled Jam");
      expect(res.strudelCode, cmd).toBe("");
    }
  });

  it("includes Active layers line in Gemini session context when layers exist", () => {
    const state = { ...createBlankSessionState(), strudelCode: SAMPLE_LAYERED_CODE };
    const ctx = buildGeminiSessionContext(state);
    expect(ctx).toContain("CURRENT_SESSION_JSON:");
    expect(ctx).toContain("Active layers: drums, bass [muted], sax melody [vol:0.80]");
  });
});

describe("Claude and Antigravity bridge payloads", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends active layers and layer rules in promptClaudeCli and promptClaudeActions", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        capturedBodies.push(body);
        const isAction = body.mode === "action";
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            latencyMs: 5,
            response: isAction
              ? { actions: [], summary: "ok" }
              : { transcript: "test", intent: { action: "edit" }, strudelCode: SAMPLE_LAYERED_CODE },
          }),
        };
      })
    );

    const state = { ...createBlankSessionState(), strudelCode: SAMPLE_LAYERED_CODE };
    await promptClaudeCli("make the sax melody jazzier", state);
    await promptClaudeActions("make the sax melody jazzier", state, makeTestRig());

    expect(capturedBodies).toHaveLength(2);
    for (const body of capturedBodies) {
      expect(String(body.systemPrompt)).toContain("// @layer <name>");
      expect(String(body.prompt)).toContain(
        "Active layers: drums, bass [muted], sax melody [vol:0.80]"
      );
      expect((body.state as { activeLayers?: string[] }).activeLayers).toEqual([
        "drums",
        "bass [muted]",
        "sax melody [vol:0.80]",
      ]);
    }
  });

  it("sends active layers and layer rules in promptAntigravityCli and promptAntigravityActions", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        capturedBodies.push(body);
        const isAction = body.mode === "action";
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            latencyMs: 5,
            response: isAction
              ? { actions: [], summary: "ok" }
              : { transcript: "test", intent: { action: "edit" }, strudelCode: SAMPLE_LAYERED_CODE },
          }),
        };
      })
    );

    const state = { ...createBlankSessionState(), strudelCode: SAMPLE_LAYERED_CODE };
    await promptAntigravityCli("change the bass", state);
    await promptAntigravityActions("change the bass", state, makeTestRig());

    expect(capturedBodies).toHaveLength(2);
    for (const body of capturedBodies) {
      expect(String(body.systemPrompt)).toContain("// @layer <name>");
      expect(String(body.prompt)).toContain(
        "Active layers: drums, bass [muted], sax melody [vol:0.80]"
      );
      expect((body.state as { activeLayers?: string[] }).activeLayers).toEqual([
        "drums",
        "bass [muted]",
        "sax melody [vol:0.80]",
      ]);
    }
  });
});
