export type AiBackend = "claude" | "antigravity";

const BACKEND_KEY = "disco_ai_backend_v1";

export function loadBackend(): AiBackend {
  try {
    const v = localStorage.getItem(BACKEND_KEY);
    if (v === "antigravity") return "antigravity";
  } catch {
    // ignore storage errors
  }
  return "claude";
}

export function saveBackend(backend: AiBackend): void {
  try {
    localStorage.setItem(BACKEND_KEY, backend);
  } catch {
    // ignore storage errors
  }
}
