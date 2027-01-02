import {
  SCENE_ARCHETYPES,
  type CompactSessionPayload,
  type GeminiLiveCodeResponse,
  type HexPalette,
  type SavedSectionsFrameSnapshot,
  type SceneArchetype,
  type SessionState,
  type SceneSnapshot,
  type SessionFrame,
  type SongSection,
  type VisualConfig,
} from "../types/session";

export const DEFAULT_BPM = 80;
export const DEFAULT_KEY = "C major";

const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function clampFinite(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function normalizeHex(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!HEX_COLOR_RE.test(trimmed)) return fallback;
  if (trimmed.length === 4) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return trimmed.toLowerCase();
}

function normalizePalette(raw: unknown, fallback: HexPalette): HexPalette {
  if (!Array.isArray(raw) || raw.length < 3) {
    return [fallback[0], fallback[1], fallback[2]];
  }
  return [
    normalizeHex(raw[0], fallback[0]),
    normalizeHex(raw[1], fallback[1]),
    normalizeHex(raw[2], fallback[2]),
  ];
}

function isSceneArchetype(value: unknown): value is SceneArchetype {
  return (
    typeof value === "string" &&
    (SCENE_ARCHETYPES as readonly string[]).includes(value)
  );
}

/** Rewrites unavailable sample names to loaded equivalents, only inside s("...")/sound("...") string args. */
function fixSampleAliases(code: string): string {
  return code.replace(/(\b(?:s|sound)\s*\(\s*)(["'`])([\s\S]*?)\2/g, (_m, prefix: string, q: string, inner: string) => {
    const fixed = inner
      .replace(/\boh\b/g, "808oh")
      .replace(/\brim\b/g, "rs")
      .replace(/\bguitar\b/g, "gtr")
      .replace(/\bpiano\b/g, "triangle")
      .replace(/\brhodes\b/g, "triangle")
      .replace(/\brhodey\b/g, "triangle");
    return `${prefix}${q}${fixed}${q}`;
  });
}

/** Strips accidental markdown fences from LLM-generated JS code, and fixes sample aliases. */
export function sanitizeLiveCode(raw: string): string {
  return fixSampleAliases(
    raw
      .trim()
      .replace(/^```[a-zA-Z0-9_-]*\s*/u, "")
      .replace(/\s*```$/u, "")
      .trim()
  );
}

export const sanitizeStrudelCode = sanitizeLiveCode;

function normalizeSections(raw: unknown): SongSection[] {
  if (!Array.isArray(raw)) return [];
  const out: SongSection[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Partial<SongSection>;
    const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim().toUpperCase() : "";
    const bars =
      typeof obj.bars === "number" && Number.isFinite(obj.bars)
        ? Math.min(64, Math.max(1, Math.round(obj.bars)))
        : 4;
    if (name) {
      out.push({
        name: name.slice(0, 16),
        bars,
        color: typeof obj.color === "string" && HEX_COLOR_RE.test(obj.color.trim()) ? obj.color.trim() : undefined,
      });
    }
  }
  return out;
}

export function createBlankSessionState(): SessionState {
  return {
    scenes: ["intro", "verse", "drop", "breakdown"].map(name => ({ name })),
    queuedScene: null,
    undoStack: [],
    redoStack: [],
    sessionId: `session-${Date.now().toString(36)}`,
    songTitle: "Untitled Jam",
    genre: "blank canvas",
    key: DEFAULT_KEY,
    bpm: DEFAULT_BPM,
    sections: [],
    lyrics: [],
    sampleUrls: [],
    strudelCode: "",
    visualCode: "",
    visuals: {
      archetype: "disco_ball",
      palette: ["#ff1e56", "#00d4ff", "#7b2dff"],
      intensity: 0.85,
      bloom: 0.9,
      cameraSpeed: 0.45,
      fogDensity: 0.022,
    },
    revision: 0,
    visualRevision: 0,
    lastSummary: "Blank canvas — talk, hum, or type any genre & 3D world to start cooking.",
  };
}

export function mergeVisualConfig(
  current: VisualConfig,
  patch?: Partial<VisualConfig>
): VisualConfig {
  if (!patch) {
    return {
      ...current,
      palette: [current.palette[0], current.palette[1], current.palette[2]],
    };
  }
  return {
    archetype: isSceneArchetype(patch.archetype) ? patch.archetype : current.archetype,
    palette: normalizePalette(patch.palette, current.palette),
    intensity: clampFinite(patch.intensity, current.intensity, 0.1, 1.5),
    bloom: clampFinite(patch.bloom, current.bloom, 0, 1.5),
    cameraSpeed: clampFinite(patch.cameraSpeed, current.cameraSpeed, 0, 2),
    fogDensity: clampFinite(patch.fogDensity, current.fogDensity, 0.004, 0.08),
  };
}

export function applyLiveCodeResponse(
  state: SessionState,
  response: GeminiLiveCodeResponse,
  remember = true
): SessionState {
  const isNoop = response.intent.action === "system.noop";
  const isClear = response.intent.action === "compose.clear";
  const cleanedAudio = isClear ? "" : sanitizeLiveCode(response.strudelCode);
  const hasNewVisualCode =
    !isNoop && !isClear && typeof response.visualCode === "string" && response.visualCode.trim().length > 0;
  const cleanedVisual = hasNewVisualCode
    ? sanitizeLiveCode(response.visualCode ?? "")
    : isClear
    ? ""
    : state.visualCode;

  const nextBpm = Math.round(
    clampFinite(response.bpm ?? response.intent.bpm, isClear ? DEFAULT_BPM : state.bpm, 60, 200)
  );
  const nextGenre =
    (response.genre ?? response.intent.genre)?.trim() ||
    (isClear ? "blank canvas" : state.genre);
  const nextKey =
    (response.key ?? response.intent.key)?.trim() ||
    (isClear ? DEFAULT_KEY : state.key);
  const nextTitle =
    response.songTitle?.trim() ||
    (isClear ? "Untitled Jam" : state.songTitle);
  const nextSections = isClear
    ? []
    : response.sections !== undefined
    ? normalizeSections(response.sections)
    : state.sections;
  const nextLyrics = isClear
    ? []
    : Array.isArray(response.lyrics)
    ? response.lyrics.filter((l): l is string => typeof l === "string" && l.trim().length > 0)
    : state.lyrics ?? [];
  const nextSampleUrls = isClear
    ? []
    : Array.isArray(response.sampleUrls)
    ? response.sampleUrls.filter((u): u is string => typeof u === "string" && u.trim().length > 0)
    : state.sampleUrls;

  const mergedVisuals = mergeVisualConfig(state.visuals, response.visuals);
  if (hasNewVisualCode) {
    mergedVisuals.archetype = "custom_live";
  }

  const audioChanged =
    !isNoop &&
    (cleanedAudio !== state.strudelCode || nextBpm !== state.bpm || nextKey !== state.key);
  const visualChanged =
    (hasNewVisualCode && cleanedVisual !== state.visualCode) || isClear;

  return {
    ...(remember && !isNoop ? checkpoint(state) : state),
    restoredSectionsStore: null,
    songTitle: nextTitle,
    genre: nextGenre,
    key: nextKey,
    bpm: nextBpm,
    sections: nextSections,
    lyrics: nextLyrics,
    sampleUrls: nextSampleUrls,
    strudelCode: isNoop ? state.strudelCode : cleanedAudio,
    visualCode: cleanedVisual,
    visuals: mergedVisuals,
    revision: audioChanged ? state.revision + 1 : state.revision,
    visualRevision: visualChanged ? state.visualRevision + 1 : state.visualRevision,
    lastSummary: response.intent.detail?.trim() || response.transcript || state.lastSummary,
  };
}

export function compactSessionPayload(state: SessionState): CompactSessionPayload {
  return {
    songTitle: state.songTitle,
    genre: state.genre,
    key: state.key,
    bpm: state.bpm,
    sections: state.sections,
    strudelCode: state.strudelCode,
    visualCode: state.visualCode,
    visuals: state.visuals,
  };
}

// All changes replace immutable values. Frames never contain other history or pending work.
export function snapshot(state: SessionState): SceneSnapshot {
  return { ...compactSessionPayload(state), lyrics: state.lyrics, sampleUrls: state.sampleUrls };
}

function cloneSectionsSnapshot(
  store?: SavedSectionsFrameSnapshot
): SavedSectionsFrameSnapshot | undefined {
  if (!store) return undefined;
  return {
    sections: store.sections.slice(),
    activeSectionId: store.activeSectionId,
    queuedSectionId: store.queuedSectionId,
    playAll: store.playAll,
    playAllBars: store.playAllBars,
  };
}

function frame(state: SessionState, sectionsStore?: SavedSectionsFrameSnapshot): SessionFrame {
  const cloned = cloneSectionsSnapshot(sectionsStore);
  return cloned
    ? { live: snapshot(state), scenes: state.scenes, sectionsStore: cloned }
    : { live: snapshot(state), scenes: state.scenes };
}

function checkpoint(
  state: SessionState,
  sectionsStore?: SavedSectionsFrameSnapshot
): SessionState {
  return {
    ...state,
    undoStack: [...state.undoStack.slice(-19), frame(state, sectionsStore)],
    redoStack: [],
    queuedScene: null,
    restoredSectionsStore: null,
  };
}

export function resetToNewSong(
  state: SessionState,
  currentSectionsStore?: SavedSectionsFrameSnapshot
): SessionState {
  const blank = createBlankSessionState();
  return {
    ...checkpoint(state, currentSectionsStore),
    scenes: blank.scenes,
    queuedScene: null,
    songTitle: blank.songTitle,
    genre: blank.genre,
    key: DEFAULT_KEY,
    bpm: DEFAULT_BPM,
    sections: [],
    lyrics: [],
    sampleUrls: [],
    strudelCode: "",
    visualCode: "",
    visuals: blank.visuals,
    revision: state.revision + 1,
    visualRevision: state.visualRevision + 1,
    lastSummary: "Started a new song (C major · 80 BPM)",
    restoredSectionsStore: null,
  };
}

export function saveScene(state: SessionState, label: string): SessionState {
  const name = label.trim().toLowerCase();
  if (!name) return state;
  const scenes = state.scenes.slice();
  const index = /^\d+$/.test(name) && scenes[Number(name) - 1]
    ? Number(name) - 1 : scenes.findIndex(slot => slot.name === name);
  scenes[index < 0 ? scenes.length : index] = { name: scenes[index]?.name ?? name, snapshot: snapshot(state) };
  return { ...checkpoint(state), scenes, queuedScene: state.queuedScene };
}

export function queueScene(state: SessionState, label: string): SessionState {
  const name = label.trim().toLowerCase();
  const slot = /^\d+$/.test(name) ? state.scenes[Number(name) - 1] : state.scenes.find(s => s.name === name);
  return slot?.snapshot ? { ...state, queuedScene: slot } : state;
}

function restore(
  state: SessionState,
  live: SceneSnapshot,
  lastSummary: string,
  restoredSectionsStore: SavedSectionsFrameSnapshot | null = null
): SessionState {
  return {
    ...state,
    ...live,
    lastSummary,
    queuedScene: null,
    restoredSectionsStore,
    revision:
      state.revision +
      Number(
        state.strudelCode !== live.strudelCode ||
          state.bpm !== live.bpm ||
          state.key !== live.key
      ),
    visualRevision: state.visualRevision + Number(state.visualCode !== live.visualCode),
  };
}

export function commitScene(state: SessionState): SessionState {
  const slot = state.queuedScene;
  return slot?.snapshot ? restore(checkpoint(state), slot.snapshot, slot.name) : state;
}

export function travelHistory(
  state: SessionState,
  direction: "undo" | "redo",
  currentSectionsStore?: SavedSectionsFrameSnapshot
): SessionState {
  const undo = direction === "undo";
  const target = (undo ? state.undoStack : state.redoStack).at(-1);
  if (!target) return state;
  return restore(
    {
      ...state,
      scenes: target.scenes,
      undoStack: undo ? state.undoStack.slice(0, -1) : [...state.undoStack, frame(state, currentSectionsStore)],
      redoStack: undo ? [...state.redoStack, frame(state, currentSectionsStore)] : state.redoStack.slice(0, -1),
    },
    target.live,
    direction,
    cloneSectionsSnapshot(target.sectionsStore) ?? null
  );
}
