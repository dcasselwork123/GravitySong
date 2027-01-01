import { afterEach, describe, expect, it, vi } from "vitest";
import { loadAiMode, saveAiMode } from "./aiMode";

describe("aiMode", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("defaults to 'creative' when localStorage is empty", () => {
    vi.stubGlobal("localStorage", {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
    });
    expect(loadAiMode()).toBe("creative");
  });

  it("returns 'literal' when 'literal' is stored", () => {
    vi.stubGlobal("localStorage", {
      getItem: vi.fn(() => "literal"),
      setItem: vi.fn(),
    });
    expect(loadAiMode()).toBe("literal");
  });

  it("falls back to 'creative' for invalid stored values", () => {
    vi.stubGlobal("localStorage", {
      getItem: vi.fn(() => "turbo"),
      setItem: vi.fn(),
    });
    expect(loadAiMode()).toBe("creative");
  });

  it("persists mode under disco_ai_mode_v1", () => {
    const setItem = vi.fn();
    vi.stubGlobal("localStorage", { getItem: vi.fn(), setItem });
    saveAiMode("literal");
    expect(setItem).toHaveBeenCalledWith("disco_ai_mode_v1", "literal");
    saveAiMode("creative");
    expect(setItem).toHaveBeenCalledWith("disco_ai_mode_v1", "creative");
  });

  it("swallows localStorage errors gracefully", () => {
    vi.stubGlobal("localStorage", {
      getItem: vi.fn(() => {
        throw new Error("SecurityError");
      }),
      setItem: vi.fn(() => {
        throw new Error("QuotaExceeded");
      }),
    });
    expect(() => loadAiMode()).not.toThrow();
    expect(() => saveAiMode("literal")).not.toThrow();
    expect(loadAiMode()).toBe("creative");
  });
});
