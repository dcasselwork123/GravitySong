export type AiMode = "creative" | "literal";

const AI_MODE_KEY = "disco_ai_mode_v1";

export function loadAiMode(): AiMode {
  try {
    const v = localStorage.getItem(AI_MODE_KEY);
    if (v === "literal") return "literal";
  } catch {
    // ignore storage errors
  }
  return "creative";
}

export function saveAiMode(mode: AiMode): void {
  try {
    localStorage.setItem(AI_MODE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}
