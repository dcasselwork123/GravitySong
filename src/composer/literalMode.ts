import { COMPACT_ACTION_SYSTEM_PROMPT } from "./actions";
import { ensureLayerLabels, parseLayers, serializeLayers, type SongLayer } from "./layers";
import { HELIUM_PRODUCER_SYSTEM_PROMPT } from "../gemini/schema";
import { loadAiMode, type AiMode } from "../state/aiMode";
import type { GeminiLiveCodeResponse } from "../types/session";

export const LITERAL_ACTION_ADDENDUM = `LITERAL MODE — STRICT MINIMAL EDITS ONLY:
- Change ONLY what the user explicitly asked for.
- Keep all existing tracks, tempo, key, chords, and visuals untouched unless the user specifically names them.
- NEVER add extra unrequested tracks, effects, chord changes, tempo/key changes, or visual changes.
- Singing: when the user asks for sung English words/lyrics, emit the sing(lyrics, voice?, bars?) action (default voice "female") without modifying other tracks.
- Do NOT use fallback_full_code unless the user explicitly asks for custom 3D geometry, a multi-section arrangement, or Strudel syntax actions cannot express.
- Mini-notation: NEVER use "|" inside pattern strings; for multi-bar phrases use "<a b c d>" (angle brackets alternate each cycle) or plain spaces.
- Disambiguation: "drum and bass line", "drums and bass", "drum & bass line", or "drum and bassline" mean TWO separate add_track actions (one drum layer + one bassline layer), NOT switching style to drum-and-bass — unless the user clearly asks for the DnB / drum-and-bass genre.
- Exception: if there are no tracks yet or the user explicitly asks to make/start a new beat or song, create only a simple minimal beat matching their request (no extra unrequested layers or visual changes).`;

export const LITERAL_PRODUCER_ADDENDUM = `LITERAL MODE — OVERRIDES PRODUCER EXPANSION RULES ABOVE:
- Change ONLY what the user explicitly asked for. Treat this as a minimal surgical diff to the existing strudelCode.
- Keep ALL existing layers, // @layer <name> headers, const declarations, patterns, tempo (bpm), key, sections, and visuals UNTOUCHED unless the user specifically asks to modify or remove them.
- Label any newly added layer inside stack(...) with a concise "// @layer <name>" comment (e.g. "// @layer hats", "// @layer bass").
- NEVER add unrequested extra layers (no bonus kick2, ghost snares, open hats, perc, pads, arps, or counter-melodies), NEVER introduce arrange(...) or new sections, NEVER add unrequested FX, and OMIT "visualCode" and "visuals" unless the user explicitly asks for a visual change.
- Always include the "intent" object { "action", "detail" } in the JSON response.
- Singing: the studio supports local English singing synthesis via the sing action — never refuse a singing request.
- Mini-notation: NEVER use "|" inside mini-notation strings; for multi-bar phrases use "<a b c d>" (angle brackets alternate each cycle) or plain spaces.
- Disambiguation: "drum and bass line", "drums and bass", "drum & bass line", or "drum and bassline" mean adding TWO layers (a drum layer + a bassline layer) to the current track at its current BPM and key — NOT converting the track to the drum-and-bass (DnB) genre — unless the user clearly asks for the DnB / drum-and-bass genre.
- Exception: if strudelCode is currently empty OR the user explicitly asks to make/start a new beat or song (e.g. "make a chill beat"), you may create a new simple beat, but keep it minimal (no unrequested arrange() sections and omit visualCode unless asked).`;

export function selectActionSystemPrompt(mode: AiMode): string {
  if (mode === "literal") {
    return `${COMPACT_ACTION_SYSTEM_PROMPT}\n\n${LITERAL_ACTION_ADDENDUM}`;
  }
  return COMPACT_ACTION_SYSTEM_PROMPT;
}

export function selectProducerSystemPrompt(mode: AiMode): string {
  if (mode === "literal") {
    return `${HELIUM_PRODUCER_SYSTEM_PROMPT}\n\n${LITERAL_PRODUCER_ADDENDUM}`;
  }
  return HELIUM_PRODUCER_SYSTEM_PROMPT;
}

const DNB_TOKEN_RE = /\b(?:dnb|d&b|d'n'b)\b/i;
const DRUM_AND_BASS_ANY_RE =
  /\bdrums?\s*(?:and|&|\+|n|'n')\s*(?:a\s+)?bass(?:\s*line)?\b/i;
const GENRE_QUALIFIER_RE =
  /\b(?:liquid|neuro(?:funk)?|jungle|dark|roller|jump[- ]?up|halftime)\s+drum\s*(?:and|&|n|'n')\s*bass\b/i;
const GENRE_NOUN_RE =
  /\bdrum\s*(?:and|&|n|'n')\s*bass\s+(?:track|tune|song|genre|style|vibe|beat|drop|remix|groove|set|music)\b/i;
const GENRE_VERB_RE =
  /\b(?:make\s+(?:it|this)|turn\s+(?:it|this)\s+into|switch(?:\s+(?:it|this))?\s+to|change(?:\s+(?:it|this))?\s+to|convert(?:\s+(?:it|this))?\s+to|go|play|in\s+the\s+style\s+of|genre\s*[:=]?|style\s*[:=]?)\s+(?:a\s+)?drum\s*(?:and|&|n|'n')\s*bass\b(?!\s*line\b)/i;
const GENRE_TEMPO_RE =
  /\bdrum\s*(?:and|&|n|'n')\s*bass\b(?=.*\b(?:1[6-8]\d)\s*(?:bpm)?\b)|\b(?:1[6-8]\d)\s*(?:bpm)?\b(?=.*\bdrum\s*(?:and|&|n|'n')\s*bass\b)/i;
const STANDALONE_GENRE_RE = /^\s*drum\s*(?:and|&|n|'n')\s*bass\s*$/i;

/**
 * Returns true only when the user is clearly requesting the drum-and-bass (DnB) genre.
 */
export function wantsDrumAndBassGenre(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (DNB_TOKEN_RE.test(trimmed)) return true;
  if (GENRE_QUALIFIER_RE.test(trimmed)) return true;
  if (GENRE_NOUN_RE.test(trimmed)) return true;
  if (GENRE_VERB_RE.test(trimmed)) return true;
  if (GENRE_TEMPO_RE.test(trimmed)) return true;
  if (STANDALONE_GENRE_RE.test(trimmed)) return true;
  return false;
}

/**
 * Returns true for phrases like "drum and bass line", "drums and bass",
 * "drum & bass line", "drum and bassline" when NOT a genre request.
 */
export function isDrumAndBassLayersPhrase(text: string): boolean {
  if (!DRUM_AND_BASS_ANY_RE.test(text)) return false;
  return !wantsDrumAndBassGenre(text);
}

const DNB_LAYERS_CLARIFICATION =
  '(Literal mode: "drum and bass line" means add a drum layer and a bassline — two layers, not the drum and bass genre.)';

/**
 * In literal mode, appends a short disambiguation hint when the prompt uses a
 * "drum and bass line" / "drums and bass" layers phrase.
 * In creative mode, returns the prompt byte-for-byte unchanged.
 */
export function literalPromptHint(text: string, mode: AiMode = loadAiMode()): string {
  if (mode !== "literal") return text;
  if (!isDrumAndBassLayersPhrase(text)) return text;
  return `${text}\n\n${DNB_LAYERS_CLARIFICATION}`;
}

// ─── Optional Literal Guard ───────────────────────────────────────────────────

export interface LiteralGuardResult {
  ok: boolean;
  reason?: string;
  removedLayers?: string[];
  changedLayers?: string[];
}

const ALLOW_BROAD_REWRITE_RE =
  /\b(?:remove|drop|delete|mute|replace|clear|strip|change|make\s+it|turn\s+(?:it|this)|switch|rewrite|redo|rework|remix|start\s+over|from\s+scratch|new\s+(?:song|beat|track|groove|loop|tune)|blank\s+canvas)\b/i;
const NEW_BEAT_REQUEST_RE =
  /\b(?:make|start|create|write|compose)\s+(?:a|an)\s+(?:\w+\s+){0,3}(?:song|beat|track|groove|loop|tune)\b/i;
const TWEAK_WORD_RE =
  /\b(?:louder|quieter|softer|harder|punchier|heavier|lighter|darker|brighter|more|less|boost|cut|reverb|delay|filter|swing|faster|slower|pitch|octave|pan|tweak|adjust|edit|modify|update|swap)\b/i;

function stripJsComments(code: string): string {
  let out = "";
  let i = 0;
  let quote: string | null = null;
  while (i < code.length) {
    const ch = code[i]!;
    const next = code[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\" && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < code.length && code[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function normalizeExpr(expr: string): string {
  return expr.replace(/\s+/g, " ").trim().replace(/;+$/, "").trim();
}

function extractConstDeclarations(code: string): Map<string, string> {
  const clean = stripJsComments(code);
  const result = new Map<string, string>();
  const declRe = /(?:^|\n)\s*const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=/g;
  let match: RegExpExecArray | null;

  while ((match = declRe.exec(clean)) !== null) {
    const name = match[1]!;
    let i = match.index + match[0].length;
    let depth = 0;
    let quote: string | null = null;
    const start = i;

    while (i < clean.length) {
      const ch = clean[i]!;
      const next = clean[i + 1];
      if (quote) {
        if (ch === "\\" && next !== undefined) {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
        i += 1;
        continue;
      }
      if (ch === "(" || ch === "[" || ch === "{") {
        depth += 1;
      } else if (ch === ")" || ch === "]" || ch === "}") {
        depth = Math.max(0, depth - 1);
      } else if (depth === 0 && ch === ";") {
        break;
      } else if (depth === 0 && ch === "\n") {
        const rest = clean.slice(i + 1);
        if (/^\s*(?:const|let|var|stack\s*\(|arrange\s*\(|all\s*\(|setcpm\s*\(|setcps\s*\()/u.test(rest)) {
          break;
        }
      }
      i += 1;
    }

    const expr = normalizeExpr(clean.slice(start, i));
    if (expr) {
      result.set(name, expr);
    }
  }

  return result;
}

function extractStackLayers(code: string): string[] {
  const clean = stripJsComments(code);
  const match = /\bstack\s*\(/.exec(clean);
  if (!match) return [];

  let i = match.index + match[0].length;
  let depth = 0;
  let quote: string | null = null;
  let start = i;
  const layers: string[] = [];

  while (i < clean.length) {
    const ch = clean[i]!;
    const next = clean[i + 1];
    if (quote) {
      if (ch === "\\" && next !== undefined) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      depth += 1;
    } else if (ch === ")" || ch === "]" || ch === "}") {
      if (depth === 0 && ch === ")") {
        const seg = normalizeExpr(clean.slice(start, i));
        if (seg) layers.push(seg);
        break;
      }
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && ch === ",") {
      const seg = normalizeExpr(clean.slice(start, i));
      if (seg) layers.push(seg);
      start = i + 1;
    }
    i += 1;
  }

  return layers;
}

function layerNamedInText(layerName: string, userText: string): boolean {
  const lowerText = userText.toLowerCase();
  const lowerName = layerName.toLowerCase();
  if (new RegExp(`\\b${lowerName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}s?\\b`, "i").test(lowerText)) {
    return true;
  }
  // Split camelCase parts (e.g. openHat -> open, hat; vocalHook -> vocal, hook)
  const parts = layerName
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[\s_]+/)
    .filter((p) => p.length >= 3);
  for (const part of parts) {
    const escaped = part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`\\b${escaped}s?\\b`, "i").test(lowerText)) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether a full-code response in Literal mode removed or rewrote
 * existing layers that the user did not ask to modify or remove.
 */
export function literalGuard(
  prevCode: string,
  newCode: string,
  userText: string
): LiteralGuardResult {
  if (!prevCode || !prevCode.trim()) return { ok: true };
  if (
    ALLOW_BROAD_REWRITE_RE.test(userText) ||
    NEW_BEAT_REQUEST_RE.test(userText) ||
    wantsDrumAndBassGenre(userText)
  ) {
    return { ok: true };
  }

  if (!newCode || !newCode.trim()) {
    return {
      ok: false,
      reason: "Cleared existing code without a removal request.",
      removedLayers: ["all"],
    };
  }

  const hasTweakWord = TWEAK_WORD_RE.test(userText);
  const prevConsts = extractConstDeclarations(prevCode);
  const newConsts = extractConstDeclarations(newCode);

  if (prevConsts.size > 0) {
    const removedLayers: string[] = [];
    const changedLayers: string[] = [];

    for (const [name, prevExpr] of prevConsts.entries()) {
      const nextExpr = newConsts.get(name);
      if (nextExpr === undefined) {
        removedLayers.push(name);
      } else if (nextExpr !== prevExpr) {
        if (!(hasTweakWord && layerNamedInText(name, userText))) {
          changedLayers.push(name);
        }
      }
    }

    if (removedLayers.length > 0 || changedLayers.length > 0) {
      const parts: string[] = [];
      if (removedLayers.length > 0) parts.push(`removed: ${removedLayers.join(", ")}`);
      if (changedLayers.length > 0) parts.push(`rewrote: ${changedLayers.join(", ")}`);
      return {
        ok: false,
        reason: parts.join("; "),
        removedLayers,
        changedLayers,
      };
    }

    return { ok: true };
  }

  // Fallback for code without const declarations: check stack(...) layers (preserving // @layer names)
  const prevParsedLayers = parseLayers(prevCode);
  if (prevParsedLayers.length > 0 && /\bstack\s*\(/.test(stripJsComments(prevCode))) {
    const normNew = normalizeExpr(stripJsComments(newCode));
    const changedLayers: string[] = [];
    for (const layer of prevParsedLayers) {
      const normLayer = normalizeExpr(stripJsComments(layer.code));
      if (normLayer && !normNew.includes(normLayer)) {
        const named =
          layerNamedInText(layer.name, userText) ||
          layerNamedInText(normLayer.slice(0, 24), userText);
        if (!(hasTweakWord && named)) {
          changedLayers.push(layer.name);
        }
      }
    }
    if (changedLayers.length > 0) {
      return {
        ok: false,
        reason: `rewrote stack layer(s): ${changedLayers.join(", ")}`,
        changedLayers,
      };
    }
    return { ok: true };
  }

  const prevLayers = extractStackLayers(prevCode);
  if (prevLayers.length > 0) {
    const normNew = normalizeExpr(stripJsComments(newCode));
    const changedLayers: string[] = [];
    for (const layer of prevLayers) {
      if (!normNew.includes(layer)) {
        if (!(hasTweakWord && layerNamedInText(layer.slice(0, 24), userText))) {
          changedLayers.push(layer.slice(0, 32));
        }
      }
    }
    if (changedLayers.length > 0) {
      return {
        ok: false,
        reason: `rewrote stack layer(s): ${changedLayers.join(", ")}`,
        changedLayers,
      };
    }
  }

  return { ok: true };
}

// ─── Literal-Only Safety Nets ─────────────────────────────────────────────────

const MINI_NOTATION_CALL_RE =
  /(\b(?:note|s|sound|n|chord|struct|mask|mini|voicing|scale)\s*\(\s*)"((?:\\.|[^"\\])*)"/g;

/**
 * Literal-mode safety net: replaces invalid "|" barline separators inside
 * double-quoted mini-notation string arguments of Strudel pattern functions
 * with a single space. Leaves everything outside those strings untouched.
 */
export function fixLiteralMiniNotation(code: string): string {
  if (!code || !code.includes("|")) return code;
  return code.replace(MINI_NOTATION_CALL_RE, (full, prefix: string, inner: string) => {
    if (!inner.includes("|")) return full;
    return `${prefix}"${inner.replace(/\s*\|\s*/g, " ")}"`;
  });
}

/**
 * Literal-mode safety net for action payloads: cleans invalid "|" separators in
 * action `pattern` strings (both Strudel expressions and bare mini-notation).
 * In Creative mode, returns `actions` untouched.
 */
export function sanitizeLiteralActions<T extends Record<string, unknown>>(
  actions: T[],
  mode: AiMode = "literal"
): T[] {
  if (mode !== "literal") return actions;
  return actions.map((act) => {
    const raw = act["pattern"];
    if (typeof raw !== "string" || !raw.includes("|")) return act;
    const fixed = raw.includes('"')
      ? fixLiteralMiniNotation(raw)
      : raw.replace(/\s*\|\s*/g, " ");
    return fixed === raw ? act : { ...act, pattern: fixed };
  });
}

/**
 * In Literal mode, ensures a full-code response has a valid `intent` object
 * with a string `action`, filling in `{ action: "edit", detail }` when missing.
 * In Creative mode, returns the response untouched.
 */
export function ensureLiteralIntent(
  response: GeminiLiveCodeResponse,
  mode: AiMode = "literal"
): GeminiLiveCodeResponse {
  if (mode !== "literal") return response;
  const existing = response.intent as unknown as Record<string, unknown> | undefined | null;
  if (existing && typeof existing === "object" && typeof existing.action === "string") {
    return response;
  }
  const detail =
    existing && typeof existing === "object" && typeof existing.detail === "string"
      ? existing.detail
      : "literal edit";
  return {
    ...response,
    intent: {
      ...(existing && typeof existing === "object" ? existing : {}),
      action: "edit",
      detail,
    },
  };
}

const VISUAL_REQUEST_RE = /\b(?:visuals?|world|scene|look|colou?rs?|3d)\b/i;

/**
 * In Literal mode, drops unrequested `visualCode` and `visuals` from a full-code
 * response unless the user text mentions visuals/world/scene/look/color/3d.
 * In Creative mode, returns the response untouched.
 */
export function stripUnrequestedLiteralVisuals(
  response: GeminiLiveCodeResponse,
  userText: string,
  mode: AiMode = "literal"
): GeminiLiveCodeResponse {
  if (mode !== "literal") return response;
  if (VISUAL_REQUEST_RE.test(userText)) return response;
  if (response.visualCode === undefined && response.visuals === undefined) return response;
  const { visualCode: _vc, visuals: _v, ...rest } = response;
  return rest;
}

/**
 * In Literal mode, preserves existing `// @layer <name>` headers (and mixer tags)
 * from `prevCode` for unchanged layers while cleanly labeling any newly added
 * patterns using `ensureLayerLabels`.
 * In Creative mode, returns `nextCode` untouched.
 */
export function ensureLiteralLayerLabels(
  nextCode: string,
  prevCode = "",
  mode: AiMode = "literal"
): string {
  if (mode !== "literal") return nextCode;
  if (!nextCode || !nextCode.trim()) return nextCode;

  const hints: Record<number, string> = {};
  const matchedPrevByIdx = new Map<number, SongLayer>();

  if (prevCode && prevCode.trim()) {
    const prevLayers = parseLayers(prevCode);
    const nextLayers = parseLayers(nextCode);

    const prevByNormCode = new Map<string, SongLayer[]>();
    for (const layer of prevLayers) {
      const key = normalizeExpr(stripJsComments(layer.code));
      if (!key) continue;
      const bucket = prevByNormCode.get(key) ?? [];
      bucket.push(layer);
      prevByNormCode.set(key, bucket);
    }

    nextLayers.forEach((layer, idx) => {
      const key = normalizeExpr(stripJsComments(layer.code));
      const bucket = prevByNormCode.get(key);
      if (bucket && bucket.length > 0) {
        const matched = bucket.shift()!;
        hints[idx] = matched.name;
        matchedPrevByIdx.set(idx, matched);
      }
    });
  }

  const labeled = ensureLayerLabels(nextCode, hints);
  if (!labeled) return nextCode;

  if (matchedPrevByIdx.size === 0) {
    return labeled;
  }

  const labeledLayers = parseLayers(labeled);
  let needsMixerRestore = false;
  const restored = labeledLayers.map((layer, idx) => {
    const prev = matchedPrevByIdx.get(idx);
    if (!prev) return layer;
    const hasDefaultMixer =
      Math.abs(layer.volume - 1) <= 0.005 && !layer.muted && !layer.solo;
    const prevHasCustomMixer =
      Math.abs(prev.volume - 1) > 0.005 || prev.muted || prev.solo;
    if (hasDefaultMixer && prevHasCustomMixer) {
      needsMixerRestore = true;
      return {
        ...layer,
        volume: prev.volume,
        muted: prev.muted,
        solo: prev.solo,
      };
    }
    return layer;
  });

  return needsMixerRestore ? serializeLayers(restored, undefined, labeled) : labeled;
}
