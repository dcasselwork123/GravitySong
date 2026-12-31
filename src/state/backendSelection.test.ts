import { describe, expect, it, afterEach, vi } from "vitest";
import { loadBackend, saveBackend } from "./backendSelection";

describe("backendSelection", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("defaults to 'claude' when localStorage is empty", () => {
    vi.stubGlobal("localStorage", {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
    });
    expect(loadBackend()).toBe("claude");
  });

  it("returns 'antigravity' when that value is stored", () => {
    vi.stubGlobal("localStorage", {
      getItem: vi.fn(() => "antigravity"),
      setItem: vi.fn(),
    });
    expect(loadBackend()).toBe("antigravity");
  });

  it("ignores unknown stored values and returns 'claude'", () => {
    vi.stubGlobal("localStorage", {
      getItem: vi.fn(() => "openai"),
      setItem: vi.fn(),
    });
    expect(loadBackend()).toBe("claude");
  });

  it("persists 'antigravity' via saveBackend", () => {
    const setItem = vi.fn();
    vi.stubGlobal("localStorage", { getItem: vi.fn(), setItem });
    saveBackend("antigravity");
    expect(setItem).toHaveBeenCalledWith("disco_ai_backend_v1", "antigravity");
  });

  it("persists 'claude' via saveBackend", () => {
    const setItem = vi.fn();
    vi.stubGlobal("localStorage", { getItem: vi.fn(), setItem });
    saveBackend("claude");
    expect(setItem).toHaveBeenCalledWith("disco_ai_backend_v1", "claude");
  });

  it("swallows localStorage errors gracefully", () => {
    vi.stubGlobal("localStorage", {
      getItem: vi.fn(() => { throw new Error("SecurityError"); }),
      setItem: vi.fn(() => { throw new Error("QuotaExceeded"); }),
    });
    expect(() => loadBackend()).not.toThrow();
    expect(() => saveBackend("antigravity")).not.toThrow();
    expect(loadBackend()).toBe("claude");
  });
});
