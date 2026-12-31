import type { GeminiLiveCodeResponse, SessionState } from "../types/session";
import { COMPACT_ACTION_SYSTEM_PROMPT, type StudioRig } from "../composer/actions";
import { HELIUM_PRODUCER_SYSTEM_PROMPT } from "./schema";

export interface AntigravityHealthStatus {
  available: boolean;
  binary: string | null;
  quotaPct?: number;
}

export async function checkAntigravityCli(): Promise<AntigravityHealthStatus> {
  try {
    const res = await fetch("/api/antigravity/health", {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return { available: false, binary: null };
    const data = (await res.json()) as {
      available?: boolean;
      binary?: string | null;
      quotaPct?: number;
    };
    return {
      available: Boolean(data.available),
      binary: data.binary ?? null,
      quotaPct: typeof data.quotaPct === "number" ? data.quotaPct : undefined,
    };
  } catch {
    return { available: false, binary: null };
  }
}

export interface AntigravityActionsResponse {
  actions: Array<Record<string, unknown>>;
  summary: string;
  latencyMs: number;
  hasFallback: boolean;
}

export async function promptAntigravityActions(
  prompt: string,
  _state: SessionState,
  rig: StudioRig
): Promise<AntigravityActionsResponse> {
  const compactRig = {
    style: rig.style,
    key: rig.key,
    bpm: rig.bpm,
    chords: rig.chords,
    tracks: Object.keys(rig.tracks),
    archetype: rig.archetype,
  };

  const res = await fetch("/api/antigravity/prompt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt,
      state: compactRig,
      systemPrompt: COMPACT_ACTION_SYSTEM_PROMPT,
      mode: "action",
    }),
    signal: AbortSignal.timeout(35_000),
  });

  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    errorCode?: string;
    response?: { actions?: unknown; summary?: string };
    latencyMs?: number;
  };

  if (!res.ok || !data.ok || !data.response) {
    const msg = data.error ?? `Antigravity action request failed (${res.status})`;
    throw Object.assign(new Error(msg), { errorCode: data.errorCode ?? "bad_output" });
  }

  const actions = Array.isArray(data.response.actions)
    ? (data.response.actions as Array<Record<string, unknown>>)
    : [];
  const hasFallback = actions.some((a) => a["action"] === "fallback_full_code");

  return {
    actions,
    summary: typeof data.response.summary === "string" ? data.response.summary : "",
    latencyMs: data.latencyMs ?? 0,
    hasFallback,
  };
}

export async function promptAntigravityCli(
  prompt: string,
  state: SessionState
): Promise<{ response: GeminiLiveCodeResponse; latencyMs: number }> {
  const compactState = {
    songTitle: state.songTitle,
    genre: state.genre,
    key: state.key,
    bpm: state.bpm,
    sections: state.sections,
    sampleUrls: state.sampleUrls,
    strudelCode: state.strudelCode,
    visuals: state.visuals,
    revision: state.revision,
  };

  const res = await fetch("/api/antigravity/prompt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt,
      state: compactState,
      systemPrompt: HELIUM_PRODUCER_SYSTEM_PROMPT,
      mode: "full",
    }),
    signal: AbortSignal.timeout(100_000),
  });

  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    errorCode?: string;
    response?: GeminiLiveCodeResponse;
    latencyMs?: number;
  };

  if (!res.ok || !data.ok || !data.response) {
    const msg = data.error ?? `Antigravity request failed (${res.status})`;
    throw Object.assign(new Error(msg), { errorCode: data.errorCode ?? "bad_output" });
  }

  return {
    response: data.response,
    latencyMs: data.latencyMs ?? 0,
  };
}
