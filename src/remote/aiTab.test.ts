import { describe, expect, it } from "vitest";
import {
  formatAiModeDisplay,
  formatBackendDisplay,
  formatVibeCommandPayload,
  QUICK_VIBE_CHIPS,
  SING_TIMEOUT_MS,
  validateAndFormatSingPayload,
} from "./tabs/aiTab";
import { extractTranscriptText } from "./voicePrompt";

describe("aiTab backend and mode display helpers", () => {
  it("formats Antigravity backend with quota percentage", () => {
    const info = formatBackendDisplay({
      backend: "antigravity",
      agyQuotaPct: 84.6,
      agyAvailable: true,
    });
    expect(info.isAntigravity).toBe(true);
    expect(info.label).toBe("Antigravity (85%)");
    expect(info.quotaBadge).toBe("85%");
    expect(info.sublabel).toBe("OAuth quota");
    expect(info.label.toLowerCase()).not.toContain("gemini");
  });

  it("formats Antigravity backend without quota percentage and clamps out-of-range values", () => {
    const withoutQuota = formatBackendDisplay({
      backend: "antigravity",
      agyAvailable: false,
    });
    expect(withoutQuota.label).toBe("Antigravity");
    expect(withoutQuota.quotaBadge).toBeNull();
    expect(withoutQuota.sublabel).toBe("OAuth offline");

    const clampedHigh = formatBackendDisplay({
      backend: "antigravity",
      agyQuotaPct: 140,
    });
    expect(clampedHigh.label).toBe("Antigravity (100%)");

    const clampedLow = formatBackendDisplay({
      backend: "antigravity",
      agyQuotaPct: -5,
    });
    expect(clampedLow.label).toBe("Antigravity (0%)");
  });

  it("formats Claude backend and defaults unknown/undefined backend to Claude", () => {
    const claude = formatBackendDisplay({ backend: "claude" });
    expect(claude.isAntigravity).toBe(false);
    expect(claude.label).toBe("Claude");
    expect(claude.quotaBadge).toBeNull();
    expect(claude.sublabel).toBe("Subscription CLI");

    const fallback = formatBackendDisplay({});
    expect(fallback.isAntigravity).toBe(false);
    expect(fallback.label).toBe("Claude");
  });

  it("formats Direct (Fast) vs Creative (AI) modes", () => {
    const direct = formatAiModeDisplay("literal");
    expect(direct.label).toBe("Direct (Fast)");
    expect(direct.isCreative).toBe(false);

    const creative = formatAiModeDisplay("creative");
    expect(creative.label).toBe("Creative (AI)");
    expect(creative.isCreative).toBe(true);

    const defaultMode = formatAiModeDisplay(undefined);
    expect(defaultMode.label).toBe("Direct (Fast)");
    expect(defaultMode.isCreative).toBe(false);
  });
});

describe("aiTab command payload formatting and validation", () => {
  it("formats non-empty vibe prompts and rejects empty prompts", () => {
    expect(formatVibeCommandPayload("  Add tenor sax  ")).toEqual({
      ok: true,
      value: "Add tenor sax",
    });

    const empty = formatVibeCommandPayload("   \n\t  ");
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.error.length).toBeGreaterThan(0);
    }
  });

  it("exposes all 8 required quick vibe action chips", () => {
    expect(QUICK_VIBE_CHIPS).toEqual([
      "Funky bassline",
      "Add tenor sax",
      "Build tension",
      "Drop it",
      "Strip to drums",
      "Chill breakdown",
      "Switch to 808s",
      "More energy",
    ]);
  });

  it("uses 45000ms timeout for local SoulX-Singer rendering", () => {
    expect(SING_TIMEOUT_MS).toBe(45_000);
  });

  it("rejects empty or whitespace-only lyrics for sing command", () => {
    const emptyRes = validateAndFormatSingPayload({
      lyrics: "",
      voice: "female",
      hint: "soulful",
    });
    expect(emptyRes.ok).toBe(false);
    if (!emptyRes.ok) {
      expect(emptyRes.error).toMatch(/lyrics/i);
    }

    const whitespaceRes = validateAndFormatSingPayload({
      lyrics: "   \n  ",
      voice: "male",
    });
    expect(whitespaceRes.ok).toBe(false);
  });

  it("formats valid sing command payloads with trimmed lyrics, voice, and optional hint", () => {
    const female = validateAndFormatSingPayload({
      lyrics: "  Dancing under neon skies  ",
      voice: "female",
      hint: "  soaring disco chorus  ",
    });
    expect(female).toEqual({
      ok: true,
      payload: {
        lyrics: "Dancing under neon skies",
        voice: "female",
        hint: "soaring disco chorus",
      },
    });

    const maleNoHint = validateAndFormatSingPayload({
      lyrics: "Midnight groove",
      voice: "male",
    });
    expect(maleNoHint).toEqual({
      ok: true,
      payload: {
        lyrics: "Midnight groove",
        voice: "male",
        hint: "",
      },
    });
  });
});

describe("voicePrompt transcript extraction", () => {
  it("extracts transcript text from Whisper JSON shapes and strings", () => {
    expect(extractTranscriptText({ text: "  Drop the bass  " })).toBe("Drop the bass");
    expect(extractTranscriptText({ transcript: "Add 808s" })).toBe("Add 808s");
    expect(extractTranscriptText("  More energy ")).toBe("More energy");
    expect(extractTranscriptText({ ok: false })).toBe("");
    expect(extractTranscriptText(null)).toBe("");
    expect(extractTranscriptText(42)).toBe("");
  });
});
