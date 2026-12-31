import { describe, expect, it } from "vitest";
import { classifyAgyError, parseAgyQuota } from "./antigravityUtils";

describe("classifyAgyError", () => {
  it("returns 'timeout' when timedOut=true regardless of output", () => {
    expect(classifyAgyError("quota exceeded", "", true)).toBe("timeout");
    expect(classifyAgyError("not signed in", "", true)).toBe("timeout");
  });

  it("returns 'not_signed_in' on auth-related output", () => {
    expect(classifyAgyError("", "Please sign in to continue", false)).toBe("not_signed_in");
    expect(classifyAgyError("not logged in", "", false)).toBe("not_signed_in");
    expect(classifyAgyError("Authentication required", "", false)).toBe("not_signed_in");
    expect(classifyAgyError("token expired", "", false)).toBe("not_signed_in");
  });

  it("returns 'quota' on quota / rate-limit messages", () => {
    expect(classifyAgyError("", "quota exceeded for this week", false)).toBe("quota");
    expect(classifyAgyError("Weekly limit reached", "", false)).toBe("quota");
    expect(classifyAgyError("rate limit hit", "", false)).toBe("quota");
    expect(classifyAgyError("too many requests", "", false)).toBe("quota");
  });

  it("does not treat the agy help text (mentions 'clear saved credentials') as a sign-in failure", () => {
    expect(classifyAgyError("", "invalid value for flag -print-timeout\n  logout  Sign out and clear saved credentials", false)).toBe("bad_output");
  });

  it("returns 'bad_output' as default", () => {
    expect(classifyAgyError("unexpected garbage", "some stderr", false)).toBe("bad_output");
    expect(classifyAgyError("", "", false)).toBe("bad_output");
  });

  it("checks both stdout and stderr", () => {
    expect(classifyAgyError("", "Weekly limit remaining 0%", false)).toBe("quota");
    expect(classifyAgyError("", "login required", false)).toBe("not_signed_in");
  });
});

describe("parseAgyQuota", () => {
  it("parses 'Weekly Limit Remaining XX%' format", () => {
    expect(parseAgyQuota("Gemini Models  Weekly Limit Remaining  98%")).toBe(98);
    expect(parseAgyQuota("Weekly Limit Remaining 0%")).toBe(0);
  });

  it("parses fallback 'remaining: XX%' format", () => {
    expect(parseAgyQuota("quota remaining: 72%")).toBe(72);
    expect(parseAgyQuota("Remaining  45%")).toBe(45);
  });

  it("returns undefined when no quota line present", () => {
    expect(parseAgyQuota("some unrelated text")).toBeUndefined();
    expect(parseAgyQuota("")).toBeUndefined();
  });
});
