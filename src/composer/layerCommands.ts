export interface LayerRef {
  id: string;
  name: string;
  volume: number;
  muted: boolean;
  solo: boolean;
}

export type LayerVoiceCommand =
  | { kind: "new-song" }
  | { kind: "mute"; layerId: string; layerName: string; muted: boolean }
  | { kind: "solo"; layerId: string; layerName: string; solo: boolean }
  | { kind: "unsolo-all" }
  | { kind: "set-volume"; layerId: string; layerName: string; volume: number }
  | { kind: "delete"; layerId: string; layerName: string }
  | { kind: "rename"; layerId: string; layerName: string; newName: string };

const LEADING_ARTICLE_RE = /^(?:(?:the|my|that|this)\s+)+/;
const TRAILING_FILLER_RE = /(?:\s+(?:track|layer|part|channel))+$/;

const POLITE_PREFIX_RE =
  /^(?:(?:please|can\s+you|could\s+you|would\s+you|hey|ok|okay|yo|um|uh|now|then|go\s+ahead(?:\s+and)?)[\s,]+)+/;
const POLITE_SUFFIX_RE = /(?:[\s,]+(?:please|right\s+now|now|for\s+me))+$/;

const LAYER_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  beat: ["drums", "drum"],
  percussion: ["drums", "perc", "drum"],
  perc: ["drums", "percussion"],
  drum: ["drums"],
  drums: ["drum", "beat"],
  voice: ["vocal", "vocals", "vox"],
  singing: ["vocal", "vocals", "vox"],
  vox: ["vocal", "vocals"],
  vocals: ["vocal", "vox"],
  vocal: ["vocals", "vox"],
  "hi hats": ["hats", "hihats", "hat"],
  hihats: ["hats", "hi hats", "hat"],
  "hi hat": ["hats", "hi hats", "hihats", "hat"],
  hihat: ["hats", "hi hats", "hihats", "hat"],
  hat: ["hats", "hi hats", "hihats"],
  hats: ["hi hats", "hihats", "hat"],
  saxophone: ["sax"],
  keys: ["piano", "rhodes"],
  keyboard: ["keys", "piano"],
  synthesizer: ["synth"],
  synths: ["synth"],
  bassline: ["bass"],
  pads: ["pad"],
  leads: ["lead"],
  guitars: ["guitar"],
  strings: ["string"],
};

const NEW_SONG_RE =
  /^(?:clear(?:\s+(?:all|everything|(?:the\s+)?(?:song|track|canvas)))?|blank\s+(?:canvas|song)|empty\s+canvas|start(?:\s+(?:over|fresh|from\s+scratch|(?:a\s+)?new\s+song))|from\s+scratch|(?:(?:make|create)\s+(?:a\s+)?)?(?:new|fresh)\s+song|reset(?:\s+(?:all|everything|(?:the\s+)?song))?|wipe(?:\s+(?:all|everything|(?:the\s+)?song))?)$/;

const UNSOLO_ALL_RE =
  /^(?:un-?solo(?:\s+(?:all|everything))?|clear\s+(?:all\s+)?solos?|(?:turn\s+off|disable|stop|exit)\s+solo)$/;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function normalizeLayerText(text: string): string {
  return text
    .toLowerCase()
    .replace(/['"`]/g, "")
    .replace(/[_-]+/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripLayerFillers(text: string): string {
  let s = normalizeLayerText(text);
  let prev = "";
  while (s !== prev) {
    prev = s;
    s = s.replace(LEADING_ARTICLE_RE, "").replace(TRAILING_FILLER_RE, "").trim();
  }
  return s;
}

function pickClosest(matches: readonly { layer: LayerRef; normName: string }[]): LayerRef | null {
  if (matches.length === 0) return null;
  let best = matches[0]!;
  for (let i = 1; i < matches.length; i++) {
    const candidate = matches[i]!;
    if (candidate.normName.length < best.normName.length) {
      best = candidate;
    }
  }
  return best.layer;
}

function matchSingleQuery(
  entries: readonly { layer: LayerRef; rawId: string; rawName: string; normName: string; tokens: ReadonlySet<string> }[],
  rawTrimmed: string,
  normQuery: string,
): LayerRef | null {
  if (!normQuery && !rawTrimmed) return null;

  // 1. Exact id
  for (const e of entries) {
    if (e.rawId === rawTrimmed) return e.layer;
  }

  // 2. Exact name
  for (const e of entries) {
    if (e.rawName === rawTrimmed) return e.layer;
  }

  if (!normQuery) return null;

  // 3. Exact normalized name
  for (const e of entries) {
    if (e.normName === normQuery) return e.layer;
  }

  if (normQuery.length < 2) return null;

  // 4. startsWith (prefer shortest name)
  const startsWithMatches = entries.filter((e) => e.normName.startsWith(normQuery));
  const startsWithBest = pickClosest(startsWithMatches);
  if (startsWithBest) return startsWithBest;

  // 5. Word-boundary token match (every query token appears as a whole word in layer name)
  const queryTokens = normQuery.split(" ");
  const tokenMatches = entries.filter((e) => queryTokens.every((tok) => e.tokens.has(tok)));
  const tokenBest = pickClosest(tokenMatches);
  if (tokenBest) return tokenBest;

  // 6. Substring match (prefer shortest/closest match)
  const substringMatches = entries.filter((e) => e.normName.includes(normQuery));
  return pickClosest(substringMatches);
}

/**
 * Resolves a spoken/typed layer query against existing layers.
 * Priority: exact id -> exact name -> exact normalized name -> startsWith ->
 * word-boundary token match -> substring match, with synonym fallback.
 */
export function matchLayerByName(layers: readonly LayerRef[], query: string): LayerRef | null {
  if (layers.length === 0) return null;

  const rawTrimmed = query.trim().toLowerCase().replace(/[.!?,;]+$/, "").trim();
  const normQuery = stripLayerFillers(rawTrimmed);
  if (!rawTrimmed && !normQuery) return null;

  const entries = layers.map((layer) => {
    const rawId = layer.id.trim().toLowerCase();
    const rawName = layer.name.trim().toLowerCase();
    const normName = stripLayerFillers(layer.name);
    const tokens = new Set(normName ? normName.split(" ") : []);
    return { layer, rawId, rawName, normName, tokens };
  });

  const direct = matchSingleQuery(entries, rawTrimmed, normQuery);
  if (direct) return direct;

  const synonyms = LAYER_SYNONYMS[normQuery];
  if (synonyms) {
    for (const syn of synonyms) {
      const match = matchSingleQuery(entries, syn, syn);
      if (match) return match;
    }
  }

  return null;
}

function cleanTranscript(transcript: string): string {
  let s = transcript
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.!?,;]+$/, "")
    .trim();

  let prev = "";
  while (s !== prev) {
    prev = s;
    s = s
      .replace(POLITE_PREFIX_RE, "")
      .replace(POLITE_SUFFIX_RE, "")
      .replace(/^[,;:\s]+|[,;:.!?]+$/g, "")
      .trim();
  }
  return s;
}

function stripVolumeTargetNoise(target: string): string {
  return target
    .replace(/^(?:the\s+)?volume\s+(?:of|on)\s+/, "")
    .replace(/\s+volume$/, "")
    .trim();
}

function parseAbsoluteVolumeValue(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;

  const pctMatch = s.match(/^(\d+(?:\.\d+)?)\s*(?:%|percent)$/);
  if (pctMatch) {
    const pct = Number(pctMatch[1]);
    if (!Number.isFinite(pct)) return null;
    return clamp(round2(pct / 100), 0, 1.5);
  }

  if (/^(?:zero|silent)$/.test(s)) return 0;
  if (/^(?:a\s+)?quarter(?:\s+volume)?$/.test(s)) return 0.25;
  if (/^(?:half(?:\s+volume)?|halfway|fifty)$/.test(s)) return 0.5;
  if (/^three\s+quarters(?:\s+volume)?$/.test(s)) return 0.75;
  if (/^(?:full(?:\s+volume)?|normal(?:\s+volume)?|default(?:\s+volume)?|unity)$/.test(s)) return 1.0;
  if (/^(?:max|maximum)(?:\s+volume)?$/.test(s)) return 1.5;

  const numMatch = s.match(/^(\d+(?:\.\d+)?)$/);
  if (numMatch) {
    const num = Number(numMatch[1]);
    if (!Number.isFinite(num)) return null;
    if (num <= 1.5) return clamp(round2(num), 0, 1.5);
    if (num <= 150) return clamp(round2(num / 100), 0, 1.5);
  }

  return null;
}

function parseRenameCommand(text: string, layers: readonly LayerRef[]): LayerVoiceCommand | null {
  const explicitMatch = text.match(/^(?:rename|call)\s+(.+?)\s+(?:to|as)\s+(.+)$/);
  if (explicitMatch) {
    const target = explicitMatch[1]!.trim();
    const newName = explicitMatch[2]!.replace(/^["']+|["']+$/g, "").trim();
    if (!newName) return null;
    const layer = matchLayerByName(layers, target);
    if (layer) {
      return { kind: "rename", layerId: layer.id, layerName: layer.name, newName };
    }
    return null;
  }

  const callMatch = text.match(/^call\s+(.+)$/);
  if (callMatch) {
    const words = callMatch[1]!.trim().split(/\s+/);
    // Try longest target prefix first so multi-word layer names win over partial matches.
    for (let split = words.length - 1; split >= 1; split--) {
      const target = words.slice(0, split).join(" ");
      const newName = words.slice(split).join(" ").replace(/^["']+|["']+$/g, "").trim();
      if (!newName) continue;
      const layer = matchLayerByName(layers, target);
      if (layer) {
        return { kind: "rename", layerId: layer.id, layerName: layer.name, newName };
      }
    }
  }

  return null;
}

function parseVolumeCommand(text: string, layers: readonly LayerRef[]): LayerVoiceCommand | null {
  // 1. Absolute volume
  const absPatterns: readonly RegExp[] = [
    /^set\s+(?:the\s+)?volume\s+(?:of|on)\s+(.+?)\s+(?:to|at)\s+(.+)$/,
    /^set\s+(.+?)\s+volume\s+(?:to|at)\s+(.+)$/,
    /^set\s+(.+?)\s+(?:to|at)\s+(.+)$/,
    /^put\s+(.+?)\s+(?:volume\s+)?(?:at|to)\s+(.+)$/,
    /^(.+?)\s+volume\s+(?:to|at)\s+(.+)$/,
    /^(.+?)\s+volume\s+(\d+(?:\.\d+)?\s*(?:%|percent)|full|half|max|maximum|zero)$/,
    /^(.+?)\s+(?:to|at)\s+(.+)$/,
    /^(.+?)\s+((?:full|half|max|maximum)\s+volume)$/,
  ];

  for (const re of absPatterns) {
    const m = text.match(re);
    if (!m) continue;
    const volume = parseAbsoluteVolumeValue(m[2]!);
    if (volume === null) continue;
    const layer = matchLayerByName(layers, stripVolumeTargetNoise(m[1]!));
    if (layer) {
      return { kind: "set-volume", layerId: layer.id, layerName: layer.name, volume };
    }
  }

  // 2. Relative down
  const downPatterns: readonly { re: RegExp; targetIdx: number; modIdx?: number }[] = [
    { re: /^(?:turn|bring|drop)\s+(.+?)\s+(way\s+|a\s+lot\s+|much\s+|far\s+|a\s+bit\s+|a\s+little\s+)?down$/, targetIdx: 1, modIdx: 2 },
    { re: /^(?:turn|bring)\s+(way\s+|a\s+lot\s+|much\s+|far\s+|a\s+bit\s+|a\s+little\s+)?down\s+(.+)$/, targetIdx: 2, modIdx: 1 },
    { re: /^lower\s+(.+?)(?:\s+(way\s+down|a\s+lot|much|a\s+bit|a\s+little))?$/, targetIdx: 1, modIdx: 2 },
    { re: /^make\s+(.+?)\s+(a\s+lot\s+|much\s+|way\s+|a\s+bit\s+|a\s+little\s+)?(?:quieter|softer|lower)$/, targetIdx: 1, modIdx: 2 },
    { re: /^(.+?)\s+(a\s+lot\s+|much\s+|way\s+|a\s+bit\s+|a\s+little\s+)?(?:quieter|softer|lower)$/, targetIdx: 1, modIdx: 2 },
    { re: /^(.+?)\s+(way\s+)?down$/, targetIdx: 1, modIdx: 2 },
    { re: /^(?:quieter|softer)\s+(.+)$/, targetIdx: 1 },
  ];

  for (const { re, targetIdx, modIdx } of downPatterns) {
    const m = text.match(re);
    if (!m) continue;
    const layer = matchLayerByName(layers, stripVolumeTargetNoise(m[targetIdx]!));
    if (!layer) continue;
    const mod = modIdx ? (m[modIdx] ?? "").trim() : "";
    const delta = /^(?:way|a\s+lot|much|far)/.test(mod) ? 0.4 : 0.25;
    return {
      kind: "set-volume",
      layerId: layer.id,
      layerName: layer.name,
      volume: Math.max(0.1, round2(layer.volume - delta)),
    };
  }

  // 3. Relative up
  const upPatterns: readonly { re: RegExp; targetIdx: number; modIdx?: number }[] = [
    { re: /^(?:turn|bring|pump|crank)\s+(.+?)\s+(way\s+|a\s+lot\s+|much\s+|a\s+bit\s+|a\s+little\s+)?up$/, targetIdx: 1, modIdx: 2 },
    { re: /^(?:turn|bring|pump|crank)\s+(way\s+|a\s+lot\s+|much\s+|a\s+bit\s+|a\s+little\s+)?up\s+(.+)$/, targetIdx: 2, modIdx: 1 },
    { re: /^(?:boost|raise)\s+(.+?)(?:\s+(way\s+up|a\s+lot|much|a\s+bit|a\s+little))?$/, targetIdx: 1, modIdx: 2 },
    { re: /^make\s+(.+?)\s+(a\s+lot\s+|much\s+|way\s+|a\s+bit\s+|a\s+little\s+)?(?:louder|higher)$/, targetIdx: 1, modIdx: 2 },
    { re: /^(.+?)\s+(a\s+lot\s+|much\s+|way\s+|a\s+bit\s+|a\s+little\s+)?(?:louder|higher)$/, targetIdx: 1, modIdx: 2 },
    { re: /^(.+?)\s+(way\s+)?up$/, targetIdx: 1, modIdx: 2 },
    { re: /^louder\s+(.+)$/, targetIdx: 1 },
  ];

  for (const { re, targetIdx, modIdx } of upPatterns) {
    const m = text.match(re);
    if (!m) continue;
    const layer = matchLayerByName(layers, stripVolumeTargetNoise(m[targetIdx]!));
    if (!layer) continue;
    const mod = modIdx ? (m[modIdx] ?? "").trim() : "";
    const delta = /^(?:way|a\s+lot|much)/.test(mod) ? 0.4 : 0.25;
    return {
      kind: "set-volume",
      layerId: layer.id,
      layerName: layer.name,
      volume: Math.min(1.5, round2(layer.volume + delta)),
    };
  }

  return null;
}

function parseDeleteCommand(text: string, layers: readonly LayerRef[]): LayerVoiceCommand | null {
  const m = text.match(/^(?:delete|remove|get\s+rid\s+of|trash|erase|clear|throw\s+away|dump|ditch)\s+(.+)$/);
  if (!m) return null;
  const layer = matchLayerByName(layers, m[1]!);
  if (!layer) return null;
  return { kind: "delete", layerId: layer.id, layerName: layer.name };
}

function parseUnmuteCommand(text: string, layers: readonly LayerRef[]): LayerVoiceCommand | null {
  const patterns: readonly RegExp[] = [
    /^un-?mute\s+(.+)$/,
    /^un-?silence\s+(.+)$/,
    /^bring\s+(.+?)\s+back(?:\s+in)?$/,
    /^bring\s+back\s+(.+)$/,
    /^(?:turn|switch)\s+(.+?)\s+(?:back\s+)?on$/,
    /^(?:turn|switch)\s+(?:back\s+)?on\s+(.+)$/,
    /^restore\s+(.+)$/,
    /^(?:put|add)\s+(.+?)\s+back(?:\s+in)?$/,
    /^(?:put|add)\s+back\s+(.+)$/,
    /^enable\s+(.+)$/,
  ];

  for (const re of patterns) {
    const m = text.match(re);
    if (!m) continue;
    const layer = matchLayerByName(layers, m[1]!);
    if (layer) {
      return { kind: "mute", layerId: layer.id, layerName: layer.name, muted: false };
    }
  }
  return null;
}

function parseMuteCommand(text: string, layers: readonly LayerRef[]): LayerVoiceCommand | null {
  const patterns: readonly RegExp[] = [
    /^(?:mute|cut(?:\s+out)?|drop(?:\s+out)?|kill|silence|disable|hush)\s+(.+)$/,
    /^(?:turn|switch|shut)\s+off\s+(.+)$/,
    /^(?:turn|switch|shut)\s+(.+?)\s+off$/,
    /^(?:take|pull)\s+out\s+(.+)$/,
    /^(?:take|pull)\s+(.+?)\s+out$/,
  ];

  for (const re of patterns) {
    const m = text.match(re);
    if (!m) continue;
    const layer = matchLayerByName(layers, m[1]!);
    if (layer) {
      return { kind: "mute", layerId: layer.id, layerName: layer.name, muted: true };
    }
  }
  return null;
}

function parseSoloCommand(text: string, layers: readonly LayerRef[]): LayerVoiceCommand | null {
  const unsoloMatch = text.match(/^(?:un-?solo|stop\s+soloing)\s+(.+)$/);
  if (unsoloMatch) {
    const layer = matchLayerByName(layers, unsoloMatch[1]!);
    if (layer) {
      return { kind: "solo", layerId: layer.id, layerName: layer.name, solo: false };
    }
    return null;
  }

  const soloMatch = text.match(/^(?:solo|isolate|(?:only|just)(?:\s+play)?)\s+(.+)$/);
  if (soloMatch) {
    const layer = matchLayerByName(layers, soloMatch[1]!);
    if (layer) {
      return { kind: "solo", layerId: layer.id, layerName: layer.name, solo: true };
    }
  }

  return null;
}

/**
 * 0ms fast-path parser for spoken/typed layer operations and New Song reset.
 * Returns null for general composition prompts or when no existing layer matches.
 */
export function parseLayerVoiceCommand(
  transcript: string,
  layers: readonly LayerRef[],
): LayerVoiceCommand | null {
  const text = cleanTranscript(transcript);
  if (!text) return null;

  // 1. New song / clear all (works even when layers is empty)
  if (NEW_SONG_RE.test(text)) {
    return { kind: "new-song" };
  }

  // 2. Unsolo all (works even when layers is empty)
  if (UNSOLO_ALL_RE.test(text)) {
    return { kind: "unsolo-all" };
  }

  if (layers.length === 0) return null;

  // 3. Layer-targeted commands (ordered to avoid cross-pattern ambiguity)
  return (
    parseRenameCommand(text, layers) ??
    parseVolumeCommand(text, layers) ??
    parseDeleteCommand(text, layers) ??
    parseUnmuteCommand(text, layers) ??
    parseMuteCommand(text, layers) ??
    parseSoloCommand(text, layers)
  );
}
