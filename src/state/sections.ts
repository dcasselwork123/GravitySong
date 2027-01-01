import type { StudioRig } from "../composer/actions";
import type { SessionState, VisualConfig } from "../types/session";

export const SECTIONS_STORAGE_KEY = "disco:sections:v1";
export const DEFAULT_PLAY_ALL_BARS = 8;

export interface SectionSnapshotData {
  strudelCode: string;
  bpm: number;
  key: string;
  genre: string;
  songTitle: string;
  visualCode: string;
  visuals: VisualConfig;
  sampleUrls: string[];
  lyrics?: string[];
  rig: StudioRig;
}

export interface SavedSection {
  id: string;
  name: string;
  snapshot: SectionSnapshotData;
  updatedAt: number;
}

export interface SectionsStoreState {
  sections: SavedSection[];
  activeSectionId: string | null;
  queuedSectionId: string | null;
  playAll: boolean;
  playAllBars: number;
}

export interface RemoteSectionSummary {
  id: string;
  name: string;
}

export interface RemoteSectionsPayload {
  songSections: RemoteSectionSummary[];
  activeSectionId: string | null;
  queuedSectionId: string | null;
}

export type SectionOp = "save" | "new" | "goto" | "rename" | "delete";

export interface ParsedSectionCommand {
  action: "section";
  op: SectionOp;
  name?: string;
}

const DEFAULT_STRUCTURE_ORDER = [
  "Intro",
  "Verse",
  "Chorus",
  "Verse 2",
  "Bridge",
  "Outro",
];

const KNOWN_SECTION_WORDS = new Set([
  "intro",
  "verse",
  "pre-chorus",
  "prechorus",
  "chorus",
  "hook",
  "bridge",
  "drop",
  "breakdown",
  "build",
  "buildup",
  "build-up",
  "outro",
  "solo",
  "interlude",
  "refrain",
  "coda",
  "part",
  "section",
]);

function cloneVisuals(v: VisualConfig): VisualConfig {
  return {
    ...v,
    palette: [v.palette[0], v.palette[1], v.palette[2]],
  };
}

export function cloneRig(rig: StudioRig): StudioRig {
  return {
    style: rig.style,
    key: rig.key,
    bpm: rig.bpm,
    chords: [...rig.chords],
    archetype: rig.archetype,
    tracks: { ...rig.tracks },
    ...(rig.customCode !== undefined ? { customCode: rig.customCode } : {}),
  };
}

export function cloneSectionSnapshot(snap: SectionSnapshotData): SectionSnapshotData {
  return {
    strudelCode: snap.strudelCode,
    bpm: snap.bpm,
    key: snap.key,
    genre: snap.genre,
    songTitle: snap.songTitle,
    visualCode: snap.visualCode,
    visuals: cloneVisuals(snap.visuals),
    sampleUrls: [...snap.sampleUrls],
    ...(snap.lyrics ? { lyrics: [...snap.lyrics] } : {}),
    rig: cloneRig(snap.rig),
  };
}

export function captureSectionSnapshot(
  state: SessionState,
  rig: StudioRig
): SectionSnapshotData {
  return cloneSectionSnapshot({
    strudelCode: state.strudelCode,
    bpm: state.bpm,
    key: state.key,
    genre: state.genre,
    songTitle: state.songTitle,
    visualCode: state.visualCode,
    visuals: state.visuals,
    sampleUrls: state.sampleUrls,
    lyrics: state.lyrics,
    rig,
  });
}

function makeSectionId(): string {
  return `sec_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function formatSectionName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/^(?:the|a|an)\s+/i, "")
    .replace(/\s+/g, " ")
    .slice(0, 28);
  if (!cleaned) return "";
  return cleaned
    .split(" ")
    .map((word) => {
      if (!word) return "";
      if (/^\d+$/.test(word)) return word;
      return word
        .split("-")
        .map((part) => (part ? part[0]!.toUpperCase() + part.slice(1).toLowerCase() : ""))
        .join("-");
    })
    .join(" ");
}

function deduplicateName(
  candidate: string,
  existingNames: string[]
): string {
  const lowerSet = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  if (!lowerSet.has(candidate.toLowerCase())) return candidate;

  const base = candidate.replace(/\s+\d+$/, "").trim() || candidate;
  let num = 2;
  while (lowerSet.has(`${base} ${num}`.toLowerCase())) {
    num += 1;
  }
  return `${base} ${num}`;
}

export function inferNextSectionName(
  existingNames: string[],
  preferredName?: string
): string {
  const formatted = preferredName ? formatSectionName(preferredName) : "";
  if (formatted) {
    return deduplicateName(formatted, existingNames);
  }
  const lowerSet = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  for (const suggested of DEFAULT_STRUCTURE_ORDER) {
    if (!lowerSet.has(suggested.toLowerCase())) {
      return suggested;
    }
  }
  return deduplicateName(`Section ${existingNames.length + 1}`, existingNames);
}

export function createEmptySectionsState(): SectionsStoreState {
  return {
    sections: [],
    activeSectionId: null,
    queuedSectionId: null,
    playAll: false,
    playAllBars: DEFAULT_PLAY_ALL_BARS,
  };
}

export function loadSectionsState(
  storage: Pick<Storage, "getItem"> | null = typeof localStorage !== "undefined" ? localStorage : null
): SectionsStoreState {
  if (!storage) return createEmptySectionsState();
  try {
    const raw = storage.getItem(SECTIONS_STORAGE_KEY);
    if (!raw) return createEmptySectionsState();
    const parsed = JSON.parse(raw) as Partial<SectionsStoreState>;
    if (!parsed || !Array.isArray(parsed.sections)) return createEmptySectionsState();

    const validSections: SavedSection[] = [];
    for (const item of parsed.sections) {
      if (
        !item ||
        typeof item !== "object" ||
        typeof item.id !== "string" ||
        typeof item.name !== "string" ||
        !item.snapshot ||
        typeof item.snapshot !== "object"
      ) {
        continue;
      }
      const snap = item.snapshot as Partial<SectionSnapshotData>;
      if (typeof snap.strudelCode !== "string" || typeof snap.bpm !== "number") {
        continue;
      }
      const visuals: VisualConfig =
        snap.visuals &&
        typeof snap.visuals === "object" &&
        Array.isArray(snap.visuals.palette) &&
        snap.visuals.palette.length >= 3
          ? cloneVisuals(snap.visuals)
          : {
              archetype: "disco_ball",
              palette: ["#ff1e56", "#00d4ff", "#7b2dff"],
              intensity: 0.85,
              bloom: 0.9,
              cameraSpeed: 0.45,
              fogDensity: 0.022,
            };
      const rig: StudioRig =
        snap.rig && typeof snap.rig === "object"
          ? cloneRig({
              style: typeof snap.rig.style === "string" ? snap.rig.style : snap.genre || "nu-disco",
              key: typeof snap.rig.key === "string" ? snap.rig.key : snap.key || "D minor",
              bpm: typeof snap.rig.bpm === "number" ? snap.rig.bpm : snap.bpm,
              chords: Array.isArray(snap.rig.chords) ? snap.rig.chords : [],
              archetype: snap.rig.archetype ?? visuals.archetype,
              tracks:
                snap.rig.tracks && typeof snap.rig.tracks === "object"
                  ? snap.rig.tracks
                  : {},
              customCode:
                typeof snap.rig.customCode === "string" ? snap.rig.customCode : undefined,
            })
          : {
              style: snap.genre || "nu-disco",
              key: snap.key || "D minor",
              bpm: snap.bpm,
              chords: [],
              archetype: visuals.archetype,
              tracks: {},
              customCode: snap.strudelCode || undefined,
            };

      validSections.push({
        id: item.id,
        name: item.name.trim() || `Section ${validSections.length + 1}`,
        updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : Date.now(),
        snapshot: {
          strudelCode: snap.strudelCode,
          bpm: snap.bpm,
          key: typeof snap.key === "string" ? snap.key : "D minor",
          genre: typeof snap.genre === "string" ? snap.genre : "blank canvas",
          songTitle: typeof snap.songTitle === "string" ? snap.songTitle : "Untitled Jam",
          visualCode: typeof snap.visualCode === "string" ? snap.visualCode : "",
          visuals,
          sampleUrls: Array.isArray(snap.sampleUrls)
            ? snap.sampleUrls.filter((u): u is string => typeof u === "string")
            : [],
          ...(Array.isArray(snap.lyrics)
            ? { lyrics: snap.lyrics.filter((l): l is string => typeof l === "string") }
            : {}),
          rig,
        },
      });
    }

    const activeId =
      typeof parsed.activeSectionId === "string" &&
      validSections.some((s) => s.id === parsed.activeSectionId)
        ? parsed.activeSectionId
        : validSections[0]?.id ?? null;

    return {
      sections: validSections,
      activeSectionId: activeId,
      queuedSectionId: null,
      playAll: Boolean(parsed.playAll),
      playAllBars:
        typeof parsed.playAllBars === "number" && parsed.playAllBars >= 1 && parsed.playAllBars <= 64
          ? Math.round(parsed.playAllBars)
          : DEFAULT_PLAY_ALL_BARS,
    };
  } catch {
    return createEmptySectionsState();
  }
}

export function saveSectionsState(
  store: SectionsStoreState,
  storage: Pick<Storage, "setItem"> | null = typeof localStorage !== "undefined" ? localStorage : null
): void {
  if (!storage) return;
  try {
    storage.setItem(
      SECTIONS_STORAGE_KEY,
      JSON.stringify({
        sections: store.sections,
        activeSectionId: store.activeSectionId,
        playAll: store.playAll,
        playAllBars: store.playAllBars,
      })
    );
  } catch {
    // ignore storage quota/availability errors
  }
}

export function findSection(
  store: SectionsStoreState,
  target: string
): SavedSection | null {
  const trimmed = target.trim();
  if (!trimmed) return null;

  // 1. Exact ID match
  const byId = store.sections.find((s) => s.id === trimmed);
  if (byId) return byId;

  const cleaned = trimmed
    .toLowerCase()
    .replace(/^(?:the|a|an)\s+/, "")
    .replace(/[.!?]+$/, "")
    .trim();

  // 2. Exact case-insensitive name match
  const exact = store.sections.find((s) => s.name.toLowerCase() === cleaned);
  if (exact) return exact;

  // 3. "section N" or plain number "1" (1-based index)
  const numMatch = cleaned.match(/^(?:section\s+)?(\d+|one|two|three|four|five|six|seven|eight|nine|ten)$/);
  if (numMatch) {
    const words = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
    const tok = numMatch[1]!;
    const idx = /^\d+$/.test(tok) ? Number(tok) - 1 : words.indexOf(tok);
    if (idx >= 0 && idx < store.sections.length) {
      return store.sections[idx] ?? null;
    }
  }

  // 4. Prefix / base name match (e.g. "verse" -> "Verse 1", "break" -> "Breakdown")
  const prefix = store.sections.find((s) => s.name.toLowerCase().startsWith(cleaned));
  if (prefix) return prefix;

  return null;
}

/**
 * Snapshots the current song state into the active section (or creates one if none exists)
 * with an optional name.
 */
export function saveSection(
  store: SectionsStoreState,
  currentSnapshot: SectionSnapshotData,
  name?: string
): { store: SectionsStoreState; section: SavedSection } {
  const now = Date.now();
  const snap = cloneSectionSnapshot(currentSnapshot);
  const activeIdx = store.activeSectionId
    ? store.sections.findIndex((s) => s.id === store.activeSectionId)
    : -1;

  if (activeIdx >= 0) {
    const existing = store.sections[activeIdx]!;
    const otherNames = store.sections
      .filter((_, idx) => idx !== activeIdx)
      .map((s) => s.name);
    const nextName = name
      ? inferNextSectionName(otherNames, name)
      : existing.name;
    const updated: SavedSection = {
      ...existing,
      name: nextName,
      snapshot: snap,
      updatedAt: now,
    };
    const sections = store.sections.slice();
    sections[activeIdx] = updated;
    return {
      store: { ...store, sections, activeSectionId: updated.id },
      section: updated,
    };
  }

  const existingNames = store.sections.map((s) => s.name);
  const created: SavedSection = {
    id: makeSectionId(),
    name: inferNextSectionName(existingNames, name),
    snapshot: snap,
    updatedAt: now,
  };
  return {
    store: {
      ...store,
      sections: [...store.sections, created],
      activeSectionId: created.id,
    },
    section: created,
  };
}

/**
 * Creates a new working section starting as a COPY of the active/current snapshot
 * so the groove carries over, and activates it.
 */
export function createNewSection(
  store: SectionsStoreState,
  currentSnapshot: SectionSnapshotData,
  name?: string
): { store: SectionsStoreState; section: SavedSection } {
  // Auto-save current snapshot into the active section first if one exists
  let baseStore = store;
  if (store.activeSectionId) {
    baseStore = updateActiveSection(store, currentSnapshot);
  }
  const existingNames = baseStore.sections.map((s) => s.name);
  const created: SavedSection = {
    id: makeSectionId(),
    name: inferNextSectionName(existingNames, name),
    snapshot: cloneSectionSnapshot(currentSnapshot),
    updatedAt: Date.now(),
  };
  return {
    store: {
      ...baseStore,
      sections: [...baseStore.sections, created],
      activeSectionId: created.id,
      queuedSectionId: null,
    },
    section: created,
  };
}

/**
 * Voice/action "done with this section" flow:
 * 1) Snapshots the current song state as the named section (e.g. "Chorus")
 * 2) Immediately creates and activates a new working section as a COPY of it.
 */
export function saveSectionAndStartNext(
  store: SectionsStoreState,
  currentSnapshot: SectionSnapshotData,
  name?: string
): {
  store: SectionsStoreState;
  savedSection: SavedSection;
  nextSection: SavedSection;
} {
  const saved = saveSection(store, currentSnapshot, name);
  const next = createNewSection(saved.store, currentSnapshot);
  return {
    store: next.store,
    savedSection: saved.section,
    nextSection: next.section,
  };
}

/**
 * Auto-saves edits into the currently active section.
 * If no section exists yet and strudelCode is non-empty, creates the initial section.
 */
export function updateActiveSection(
  store: SectionsStoreState,
  currentSnapshot: SectionSnapshotData
): SectionsStoreState {
  const snap = cloneSectionSnapshot(currentSnapshot);
  if (!store.activeSectionId) {
    if (!snap.strudelCode.trim()) return store;
    return saveSection(store, snap).store;
  }
  const idx = store.sections.findIndex((s) => s.id === store.activeSectionId);
  if (idx < 0) return store;
  const sections = store.sections.slice();
  sections[idx] = {
    ...sections[idx]!,
    snapshot: snap,
    updatedAt: Date.now(),
  };
  return { ...store, sections };
}

export function gotoSection(
  store: SectionsStoreState,
  target: string
): { store: SectionsStoreState; section: SavedSection | null } {
  const found = findSection(store, target);
  if (!found) return { store, section: null };
  return {
    store: {
      ...store,
      activeSectionId: found.id,
      queuedSectionId: null,
    },
    section: found,
  };
}

export function setQueuedSection(
  store: SectionsStoreState,
  sectionId: string | null
): SectionsStoreState {
  if (sectionId !== null && !store.sections.some((s) => s.id === sectionId)) {
    return store;
  }
  return { ...store, queuedSectionId: sectionId };
}

export function commitQueuedSection(
  store: SectionsStoreState
): { store: SectionsStoreState; section: SavedSection | null } {
  if (!store.queuedSectionId) return { store, section: null };
  const found = store.sections.find((s) => s.id === store.queuedSectionId) ?? null;
  if (!found) return { store: { ...store, queuedSectionId: null }, section: null };
  return {
    store: {
      ...store,
      activeSectionId: found.id,
      queuedSectionId: null,
    },
    section: found,
  };
}

export function renameSection(
  store: SectionsStoreState,
  idOrName: string | null,
  newName: string
): { store: SectionsStoreState; section: SavedSection | null } {
  const formatted = formatSectionName(newName);
  if (!formatted) return { store, section: null };

  const target = idOrName
    ? findSection(store, idOrName)
    : store.activeSectionId
    ? store.sections.find((s) => s.id === store.activeSectionId) ?? null
    : null;
  if (!target) return { store, section: null };

  const idx = store.sections.findIndex((s) => s.id === target.id);
  if (idx < 0) return { store, section: null };

  const otherNames = store.sections
    .filter((_, i) => i !== idx)
    .map((s) => s.name);
  const uniqueName = deduplicateName(formatted, otherNames);

  const updated: SavedSection = {
    ...target,
    name: uniqueName,
    updatedAt: Date.now(),
  };
  const sections = store.sections.slice();
  sections[idx] = updated;
  return { store: { ...store, sections }, section: updated };
}

export function deleteSection(
  store: SectionsStoreState,
  idOrName: string | null
): { store: SectionsStoreState; deleted: SavedSection | null } {
  const target = idOrName
    ? findSection(store, idOrName)
    : store.activeSectionId
    ? store.sections.find((s) => s.id === store.activeSectionId) ?? null
    : null;
  if (!target) return { store, deleted: null };

  const idx = store.sections.findIndex((s) => s.id === target.id);
  if (idx < 0) return { store, deleted: null };

  const sections = store.sections.filter((s) => s.id !== target.id);
  let nextActive = store.activeSectionId;
  if (nextActive === target.id) {
    nextActive = sections[Math.max(0, idx - 1)]?.id ?? sections[0]?.id ?? null;
  }
  const nextQueued = store.queuedSectionId === target.id ? null : store.queuedSectionId;

  return {
    store: {
      ...store,
      sections,
      activeSectionId: nextActive,
      queuedSectionId: nextQueued,
      playAll: sections.length < 2 ? false : store.playAll,
    },
    deleted: target,
  };
}

export function resetSections(
  storage: Pick<Storage, "setItem"> | null = typeof localStorage !== "undefined" ? localStorage : null
): SectionsStoreState {
  const empty = createEmptySectionsState();
  saveSectionsState(empty, storage);
  return empty;
}

export function togglePlayAll(store: SectionsStoreState): SectionsStoreState {
  if (store.sections.length < 2) {
    return { ...store, playAll: false };
  }
  return { ...store, playAll: !store.playAll };
}

export function getNextPlayAllSection(store: SectionsStoreState): SavedSection | null {
  if (store.sections.length < 2) return null;
  const idx = store.activeSectionId
    ? store.sections.findIndex((s) => s.id === store.activeSectionId)
    : -1;
  const nextIdx = idx < 0 ? 0 : (idx + 1) % store.sections.length;
  return store.sections[nextIdx] ?? null;
}

export function buildRemoteSectionsPayload(
  store: SectionsStoreState
): RemoteSectionsPayload {
  return {
    songSections: store.sections.map((s) => ({ id: s.id, name: s.name })),
    activeSectionId: store.activeSectionId,
    queuedSectionId: store.queuedSectionId,
  };
}

// ─── Pure Bar-Quantized Switch Delay Calculation ──────────────────────────────

/**
 * Computes milliseconds until the next bar boundary given current wall-clock time,
 * the timestamp of a known bar start, BPM, and beats per bar (default 4).
 */
export function computeNextBarDelayMs(
  nowMs: number,
  barStartMs: number,
  bpm: number,
  beatsPerBar = 4
): number {
  const safeBpm = Number.isFinite(bpm) ? Math.min(300, Math.max(20, bpm)) : 120;
  const safeBeats = Number.isFinite(beatsPerBar) && beatsPerBar >= 1 ? beatsPerBar : 4;
  const barDurationMs = (60_000 / safeBpm) * safeBeats;

  if (!Number.isFinite(nowMs) || !Number.isFinite(barStartMs)) {
    return Math.round(barDurationMs);
  }

  const elapsed = nowMs - barStartMs;
  if (elapsed < 0) {
    return Math.round(-elapsed);
  }
  const intoBar = elapsed % barDurationMs;
  if (intoBar === 0) return 0;
  return Math.round(barDurationMs - intoBar);
}

// ─── Local Fast-Path Voice / Text Command Parser ──────────────────────────────

function cleanCapturedName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/^(?:the|a|an)\s+/i, "")
    .replace(/^(?:section\s+)(?=[a-z])/i, "")
    .replace(/[.!?,]+$/, "")
    .trim();
  return cleaned || undefined;
}

function isKnownOrExistingSectionName(
  candidate: string,
  existingSectionNames: string[]
): boolean {
  const lower = candidate.toLowerCase().trim();
  if (!lower) return false;
  if (/^section\s+\d+$/.test(lower) || /^section\s+(?:one|two|three|four|five|six|seven|eight|nine|ten)$/.test(lower)) {
    return true;
  }
  const firstWord = lower.split(/\s+/)[0] ?? "";
  if (KNOWN_SECTION_WORDS.has(lower) || KNOWN_SECTION_WORDS.has(firstWord)) {
    // Guard against phrases like "bridge the gap" or "drop the bass" (more than 3 words)
    if (lower.split(/\s+/).length <= 3) return true;
  }
  return existingSectionNames.some((n) => {
    const nl = n.toLowerCase().trim();
    return nl === lower || nl.startsWith(lower);
  });
}

/**
 * Local fast-path parser for song section voice & text commands (0ms, no AI round-trip).
 */
export function parseSectionFastCommand(
  text: string,
  existingSectionNames: string[] = []
): ParsedSectionCommand | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const norm = trimmed
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[.!?]+$/, "")
    .trim();

  // ── 1. Saving & moving on ──
  // "done with this section, call it chorus" / "ok i'm done with this section" / "finished with this section"
  const doneMatch = norm.match(
    /^(?:ok(?:ay)?\s*,?\s*)?(?:i[' ]?m\s+|we[' ]?re\s+)?(?:done|finished)\s+with\s+(?:this|the)\s+section(?:\s*[,;-]?\s*(?:call\s+(?:it|this)|name\s+(?:it|this)|save\s+(?:it\s+)?as|mark\s+(?:it\s+)?as)\s+(.+))?$/
  );
  if (doneMatch) {
    const name = cleanCapturedName(doneMatch[1]);
    return name ? { action: "section", op: "save", name } : { action: "section", op: "save" };
  }

  // "save this as the verse" / "save this section as chorus" / "mark this as bridge"
  const saveAsMatch = norm.match(
    /^(?:ok(?:ay)?\s*,?\s*)?(?:save|mark|store|keep)\s+(?:this(?:\s+section)?|section)\s+as\s+(.+)$/
  );
  if (saveAsMatch) {
    const name = cleanCapturedName(saveAsMatch[1]);
    if (name) return { action: "section", op: "save", name };
  }

  // "call this section intro" / "call this the chorus"
  const callThisMatch = norm.match(
    /^(?:ok(?:ay)?\s*,?\s*)?(?:call|name)\s+this(?:\s+section)?\s+(.+)$/
  );
  if (callThisMatch) {
    const name = cleanCapturedName(callThisMatch[1]);
    if (name && (norm.includes("section") || isKnownOrExistingSectionName(name, existingSectionNames))) {
      return { action: "section", op: "save", name };
    }
  }

  // "that's the chorus" / "this is the bridge"
  const thatsMatch = norm.match(
    /^(?:ok(?:ay)?\s*,?\s*)?(?:that'?s|this\s+is)\s+(?:the\s+)?(.+)$/
  );
  if (thatsMatch) {
    const name = cleanCapturedName(thatsMatch[1]);
    if (name && isKnownOrExistingSectionName(name, existingSectionNames)) {
      return { action: "section", op: "save", name };
    }
  }

  // ── 2. New section ──
  // "next section", "new section", "new section called bridge", "start a new section called outro"
  const newSecMatch = norm.match(
    /^(?:(?:start|create|add|make|open|begin)\s+(?:a\s+)?)?(?:next|new)\s+section(?:\s+(?:called|named|as)\s+(.+))?$/
  );
  if (newSecMatch) {
    const name = cleanCapturedName(newSecMatch[1]);
    return name ? { action: "section", op: "new", name } : { action: "section", op: "new" };
  }

  // ── 3. Rename section ──
  // "rename this section to chorus" / "rename section to bridge"
  const renameMatch = norm.match(
    /^rename\s+(?:this\s+)?section\s+(?:to|as)\s+(.+)$/
  );
  if (renameMatch) {
    const name = cleanCapturedName(renameMatch[1]);
    if (name) return { action: "section", op: "rename", name };
  }

  // ── 4. Delete section ──
  // "delete section bridge" / "delete this section" / "remove section intro"
  const deleteThisMatch = norm.match(/^(?:delete|remove)\s+this\s+section$/);
  if (deleteThisMatch) {
    return { action: "section", op: "delete" };
  }
  const deleteNamedMatch = norm.match(/^(?:delete|remove)\s+(?:the\s+)?section\s+(.+)$/);
  if (deleteNamedMatch) {
    const name = cleanCapturedName(deleteNamedMatch[1]);
    if (name) return { action: "section", op: "delete", name };
  }

  // ── 5. Switch / Goto section ──
  // "go to the chorus", "play the verse", "switch to bridge", "jump to section 1"
  const gotoExplicitSection = norm.match(
    /^(?:go\s+to|jump\s+to|switch\s+to|play)\s+(?:the\s+)?(section\s+.+)$/
  );
  if (gotoExplicitSection) {
    const name = gotoExplicitSection[1]!.trim();
    return { action: "section", op: "goto", name };
  }

  const gotoMatch = norm.match(
    /^(?:go\s+to|jump\s+to|switch\s+to|play)\s+(?:the\s+)?(.+)$/
  );
  if (gotoMatch) {
    const rawTarget = gotoMatch[1]!.trim();
    const cleaned = cleanCapturedName(rawTarget);
    if (cleaned && isKnownOrExistingSectionName(cleaned, existingSectionNames)) {
      return { action: "section", op: "goto", name: cleaned };
    }
  }

  return null;
}
