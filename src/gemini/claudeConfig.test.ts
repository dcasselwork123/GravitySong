import { describe, expect, it } from "vitest";
import {
  DEFAULT_CLAUDE_EFFORT,
  DEFAULT_CLAUDE_MODEL,
  resolveClaudeConfig,
} from "./claudeConfig";

describe("resolveClaudeConfig", () => {
  it("defaults to sonnet with medium effort", () => {
    expect(DEFAULT_CLAUDE_MODEL).toBe("sonnet");
    expect(DEFAULT_CLAUDE_EFFORT).toBe("medium");
    expect(resolveClaudeConfig({}, {})).toEqual({
      model: "sonnet",
      effort: "medium",
    });
  });

  it("supports env overrides", () => {
    expect(
      resolveClaudeConfig({}, { DISCO_CLAUDE_MODEL: "claude-sonnet-4-6", DISCO_CLAUDE_EFFORT: "high" })
    ).toEqual({
      model: "claude-sonnet-4-6",
      effort: "high",
    });
  });

  it("prefers explicit valid request overrides over env and rejects invalid values", () => {
    expect(
      resolveClaudeConfig(
        { model: "opus", effort: "low" },
        { DISCO_CLAUDE_MODEL: "haiku", DISCO_CLAUDE_EFFORT: "max" }
      )
    ).toEqual({
      model: "opus",
      effort: "low",
    });

    expect(
      resolveClaudeConfig({ model: "not-a-model", effort: "turbo" }, {})
    ).toEqual({
      model: "sonnet",
      effort: "medium",
    });
  });
});
