export const DEFAULT_BPM = 80;
export const DEFAULT_KEY = "C major";

export interface SongLayer {
  id: string;
  name: string;
  code: string;
  volume: number;
  muted: boolean;
  solo: boolean;
  isRecorded?: boolean;
  recordedKind?: "vocal" | "melody" | "beatbox";
}

export interface RemoteLayerSummary {
  id: string;
  name: string;
  volume: number;
  muted: boolean;
  solo: boolean;
}

const MIN_VOLUME = 0;
const MAX_VOLUME = 1.5;
const MAX_NAME_LENGTH = 32;

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 1.0;
  return Math.min(MAX_VOLUME, Math.max(MIN_VOLUME, value));
}

function sanitizeLayerName(raw: string): string {
  return raw
    .replace(/[\r\n]+/g, " ")
    .replace(/[\[\]]/g, "")
    .replace(/\/\//g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME_LENGTH)
    .trim();
}

function dedupeLayerName(baseName: string, existingNames: string[]): string {
  const existing = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  const clean = sanitizeLayerName(baseName) || "layer 1";
  if (!existing.has(clean.toLowerCase())) {
    return clean;
  }

  const trailingNum = clean.match(/^(.*\s)(\d+)$/);
  if (trailingNum) {
    const prefix = trailingNum[1]!;
    let n = parseInt(trailingNum[2]!, 10) + 1;
    while (existing.has(`${prefix}${n}`.toLowerCase())) {
      n++;
    }
    return `${prefix}${n}`.slice(0, MAX_NAME_LENGTH).trim();
  }

  let n = 2;
  while (existing.has(`${clean} ${n}`.toLowerCase())) {
    n++;
  }
  const suffix = ` ${n}`;
  const trimmedBase = clean.slice(0, Math.max(1, MAX_NAME_LENGTH - suffix.length)).trimEnd();
  return `${trimmedBase}${suffix}`;
}

function slugifyLayerId(name: string, usedIds: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "layer";

  if (!usedIds.has(base)) {
    usedIds.add(base);
    return base;
  }

  let n = 2;
  while (usedIds.has(`${base}-${n}`)) {
    n++;
  }
  const candidate = `${base}-${n}`;
  usedIds.add(candidate);
  return candidate;
}

// ─── JS / Strudel Lexical Helpers ─────────────────────────────────────────────

interface StackSpan {
  preamble: string;
  body: string;
  postamble: string;
}

function isIdentChar(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

/**
 * Finds the previous non-whitespace, non-comment character before `pos`.
 */
function prevSignificantChar(src: string, pos: number): string {
  let i = pos - 1;
  while (i >= 0) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i--;
      continue;
    }
    // Skip block comment ending at i
    if (ch === "/" && i > 0 && src[i - 1] === "*") {
      const start = src.lastIndexOf("/*", i - 2);
      if (start === -1) break;
      i = start - 1;
      continue;
    }
    // Check if inside a line comment on the same line
    const lineStart = src.lastIndexOf("\n", i) + 1;
    const linePrefix = src.slice(lineStart, i + 1);
    const commentIdx = findLineCommentStart(linePrefix);
    if (commentIdx !== -1 && lineStart + commentIdx <= i) {
      i = lineStart + commentIdx - 1;
      continue;
    }
    return ch;
  }
  return "";
}

function findLineCommentStart(line: string): number {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === "\\") {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
    } else if (ch === "/" && line[i + 1] === "/") {
      return i;
    }
  }
  return -1;
}

/**
 * Finds a matching closing parenthesis for `(` at `openParenIdx`,
 * respecting strings, template literals, comments, and nested delimiters.
 */
function findMatchingParen(src: string, openParenIdx: number): number {
  let depth = 0;
  let quote: string | null = null;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = openParenIdx; i < src.length; i++) {
    const ch = src[i]!;
    const next = src[i + 1] ?? "";

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (ch === "\\") {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }

    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Locates the top-level `stack(...)` call in Strudel code, if present.
 */
function findTopLevelStack(src: string): StackSpan | null {
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let quote: string | null = null;
  let inLineComment = false;
  let inBlockComment = false;

  let candidate: StackSpan | null = null;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    const next = src[i + 1] ?? "";

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (ch === "\\") {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }

    if (
      parenDepth === 0 &&
      bracketDepth === 0 &&
      braceDepth === 0 &&
      src.startsWith("stack", i) &&
      (i === 0 || !isIdentChar(src[i - 1]!)) &&
      !isIdentChar(src[i + 5] ?? "")
    ) {
      // Check that immediately after `stack` (skipping whitespace) is `(`
      let j = i + 5;
      while (j < src.length && /\s/.test(src[j]!)) j++;
      if (src[j] === "(") {
        const prev = prevSignificantChar(src, i);
        // Ignore `const x = stack(...)`, `foo.stack(...)`, `p => stack(...)`, `{ a: stack(...) }`
        if (prev !== "=" && prev !== "." && prev !== ":" && prev !== ">") {
          const closeIdx = findMatchingParen(src, j);
          if (closeIdx !== -1) {
            candidate = {
              preamble: src.slice(0, i),
              body: src.slice(j + 1, closeIdx),
              postamble: src.slice(closeIdx + 1),
            };
            i = closeIdx;
            continue;
          }
        }
      }
    }

    if (ch === "(") parenDepth++;
    else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === "[") bracketDepth++;
    else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === "{") braceDepth++;
    else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
  }

  return candidate;
}

/**
 * Splits a `stack(...)` body on top-level commas, respecting strings, comments,
 * and nested parentheses, brackets, and braces.
 */
function splitTopLevelArgs(body: string): string[] {
  const args: string[] = [];
  let start = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let quote: string | null = null;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    const next = body[i + 1] ?? "";

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (ch === "\\") {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }

    if (ch === "(") parenDepth++;
    else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === "[") bracketDepth++;
    else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === "{") braceDepth++;
    else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === "," && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      args.push(body.slice(start, i));
      start = i + 1;
    }
  }

  args.push(body.slice(start));
  return args;
}

/**
 * Separates leading preamble statements (setcpm/setcps, let/const/var, samples,
 * all(...) wrappers) from a single top-level pattern expression.
 */
function splitPreambleAndSingleExpression(src: string): { preamble: string; expr: string } {
  const lines = src.split(/\r?\n/);
  let idx = 0;
  let preambleEndLine = 0;

  while (idx < lines.length) {
    const trimmed = lines[idx]!.trim();

    if (trimmed === "") {
      idx++;
      continue;
    }

    // Stop if we hit a layer header or a recorded block that doesn't wrap `all(...)`
    if (/^\/\/\s*@layer\b/i.test(trimmed)) {
      break;
    }
    if (/^\/\/\s*disco-rec:(vocal|melody|beatbox|sung-\d+)\s+begin\b/i.test(trimmed)) {
      // Peek ahead to see if this recorded block wraps `all(...)`
      let peek = idx + 1;
      while (peek < lines.length && lines[peek]!.trim() === "") peek++;
      if (peek < lines.length && /^all\s*\(/.test(lines[peek]!.trim())) {
        // Consume until matching end marker
        while (
          idx < lines.length &&
          !/^\/\/\s*disco-rec:(vocal|melody|beatbox|sung-\d+)\s+end\b/i.test(lines[idx]!.trim())
        ) {
          idx++;
        }
        idx++;
        preambleEndLine = idx;
        continue;
      }
      break;
    }

    // Standalone comment before preamble statements
    if (trimmed.startsWith("//") || trimmed.startsWith("/*")) {
      // Look ahead to see if a preamble statement follows
      let peek = idx + 1;
      while (peek < lines.length && lines[peek]!.trim() === "") peek++;
      const nextTrimmed = peek < lines.length ? lines[peek]!.trim() : "";
      if (
        /^(?:set(?:cpm|cps)|samples)\s*\(/i.test(nextTrimmed) ||
        /^(?:const|let|var|function)\b/.test(nextTrimmed)
      ) {
        idx++;
        continue;
      }
      break;
    }

    // Preamble statement: setcpm(...), setcps(...), samples(...), const/let/var/function, all(...)
    if (
      /^(?:set(?:cpm|cps)|samples|all)\s*\(/i.test(trimmed) ||
      /^(?:const|let|var|function)\b/.test(trimmed)
    ) {
      // Advance until all brackets/parens/braces opened on this statement are balanced
      let depth = 0;
      let quote: string | null = null;
      let lineIdx = idx;
      do {
        const line = lines[lineIdx]!;
        let inLineComment = false;
        for (let c = 0; c < line.length; c++) {
          const ch = line[c]!;
          const next = line[c + 1] ?? "";
          if (inLineComment) break;
          if (quote) {
            if (ch === "\\") c++;
            else if (ch === quote) quote = null;
            continue;
          }
          if (ch === "/" && next === "/") {
            inLineComment = true;
            break;
          }
          if (ch === "'" || ch === '"' || ch === "`") {
            quote = ch;
            continue;
          }
          if (ch === "(" || ch === "[" || ch === "{") depth++;
          else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
        }
        lineIdx++;
      } while (lineIdx < lines.length && depth > 0);

      idx = lineIdx;
      preambleEndLine = idx;
      continue;
    }

    break;
  }

  const preamble = lines.slice(0, preambleEndLine).join("\n");
  const expr = lines.slice(preambleEndLine).join("\n");
  return { preamble, expr };
}

// ─── Header & Recorded Marker Parsing ─────────────────────────────────────────

const LAYER_HEADER_RE = /^\s*\/\/\s*@layer\b(.*)$/i;
const DISCO_REC_BEGIN_RE = /^\s*\/\/\s*disco-rec:(vocal|melody|beatbox|sung-\d+)\s+begin\s*$/i;
const DISCO_REC_END_RE = /^\s*\/\/\s*disco-rec:(vocal|melody|beatbox|sung-\d+)\s+end\s*$/i;

interface ParsedLayerHeader {
  name: string;
  volume: number;
  muted: boolean;
  solo: boolean;
}

function parseLayerHeaderLine(line: string): ParsedLayerHeader | null {
  const match = line.match(LAYER_HEADER_RE);
  if (!match) return null;

  let rest = match[1] ?? "";
  let volume = 1.0;
  let muted = false;
  let solo = false;

  rest = rest.replace(/\[vol\s*:\s*([+-]?\d*(?:\.\d+)?)\]/gi, (_m, val: string) => {
    const parsed = parseFloat(val);
    if (Number.isFinite(parsed)) {
      volume = clampVolume(parsed);
    }
    return "";
  });

  rest = rest.replace(/\[muted\]/gi, () => {
    muted = true;
    return "";
  });

  rest = rest.replace(/\[solo\]/gi, () => {
    solo = true;
    return "";
  });

  const name = sanitizeLayerName(rest);
  return { name, volume, muted, solo };
}

function normalizeRecordedKind(raw: string): "vocal" | "melody" | "beatbox" {
  const lower = raw.toLowerCase();
  if (lower === "melody") return "melody";
  if (lower === "beatbox") return "beatbox";
  return "vocal";
}

interface RawParsedChunk {
  header: ParsedLayerHeader | null;
  isRecorded: boolean;
  recordedKind?: "vocal" | "melody" | "beatbox";
  code: string;
}

function dedentCode(lines: string[]): string {
  // Trim leading and trailing blank lines
  let start = 0;
  let end = lines.length - 1;
  while (start <= end && lines[start]!.trim() === "") start++;
  while (end >= start && lines[end]!.trim() === "") end--;
  if (start > end) return "";

  const slice = lines.slice(start, end + 1);
  const firstIndentMatch = slice[0]!.match(/^[ \t]*/);
  const firstIndent = firstIndentMatch ? firstIndentMatch[0]!.length : 0;

  return slice
    .map((line, idx) => {
      if (idx === 0) return line.trimStart();
      if (firstIndent === 0) return line;
      let remove = 0;
      while (remove < firstIndent && remove < line.length && (line[remove] === " " || line[remove] === "\t")) {
        remove++;
      }
      return line.slice(remove);
    })
    .join("\n")
    .trimEnd();
}

function parseLayerChunk(rawChunk: string): RawParsedChunk | null {
  const lines = rawChunk.split(/\r?\n/);
  let header: ParsedLayerHeader | null = null;
  let isRecorded = false;
  let recordedKind: "vocal" | "melody" | "beatbox" | undefined;

  let start = 0;
  // Strip any leading blank lines, stray `// disco-rec:... end` from previous chunk,
  // `// @layer ...` headers, and `// disco-rec:... begin` markers.
  while (start < lines.length) {
    const line = lines[start]!;
    const trimmed = line.trim();
    if (trimmed === "") {
      start++;
      continue;
    }
    if (DISCO_REC_END_RE.test(trimmed)) {
      start++;
      continue;
    }
    const parsedHeader = parseLayerHeaderLine(line);
    if (parsedHeader) {
      header = parsedHeader;
      start++;
      continue;
    }
    const beginMatch = trimmed.match(DISCO_REC_BEGIN_RE);
    if (beginMatch) {
      isRecorded = true;
      recordedKind = normalizeRecordedKind(beginMatch[1]!);
      start++;
      continue;
    }
    break;
  }

  let end = lines.length - 1;
  while (end >= start) {
    const trimmed = lines[end]!.trim();
    if (trimmed === "" || DISCO_REC_END_RE.test(trimmed)) {
      end--;
      continue;
    }
    break;
  }

  if (start > end) return null;

  const code = dedentCode(lines.slice(start, end + 1));
  if (!code) return null;

  return { header, isRecorded, recordedKind, code };
}

// ─── Auto-Naming ──────────────────────────────────────────────────────────────

function extractStringArgs(code: string, fnPattern: RegExp): string[] {
  const results: string[] = [];
  let match: RegExpExecArray | null;
  const re = new RegExp(fnPattern.source, fnPattern.flags.includes("g") ? fnPattern.flags : fnPattern.flags + "g");
  while ((match = re.exec(code)) !== null) {
    if (match[1] !== undefined) {
      results.push(match[1]);
    }
  }
  return results;
}

const INSTRUMENT_RULES: Array<[RegExp, string]> = [
  [/\bsax(?:ophone)?\b|_(?:sax)\b|\b(?:tenor|alto|soprano|baritone)_sax\b/i, "sax"],
  [/\brhodes\b|\bepiano\b|\belectric_piano\b|\bwurlitzer\b/i, "rhodes"],
  [/\bpiano\b|_(?:piano)\b/i, "piano"],
  [/\borgan\b|_(?:organ)\b/i, "organ"],
  [/\bguitar\b|_(?:guitar)\b|\bgtr\b/i, "guitar"],
  [/\bviolin\b/i, "violin"],
  [/\bstrings?\b|\bstring_ensemble\b/i, "strings"],
  [/\btrumpet\b|\btrump\b/i, "trumpet"],
  [/\bbrass\b|\btrombone\b|\bfrench_horn\b/i, "brass"],
  [/\bflute\b/i, "flute"],
  [/\bmarimba\b/i, "marimba"],
  [/\bchoir\b|\bvox\b/i, "choir"],
  [/\bpad\b|_(?:pad)\b/i, "pad"],
  [/\barp(?:y|eggio)?\b/i, "arp"],
  [/\blead\b|_(?:lead)\b/i, "lead"],
  [/\bsub\b|\bsub_bass\b/i, "sub"],
  [/\b808\b/i, "808"],
  [/\bbass\b|_(?:bass)\b/i, "bass"],
];

const KICK_TOKENS = new Set(["bd", "kick", "kd"]);
const SNARE_TOKENS = new Set(["sd", "snare", "cp", "clap", "rim"]);
const HAT_TOKENS = new Set(["hh", "oh", "ch", "hat", "hihat", "cr", "rd", "cymbal"]);
const OTHER_DRUM_TOKENS = new Set([
  "lt",
  "mt",
  "ht",
  "tom",
  "perc",
  "shaker",
  "cb",
  "cowbell",
  "tabla",
  "conga",
  "bongo",
]);

function classifyDrums(soundStrings: string[], code: string): string | null {
  let hasKick = false;
  let hasSnare = false;
  let hasHat = false;
  let hasOtherDrum = false;
  let hasNonDrum = false;

  for (const str of soundStrings) {
    // Tokenize mini-notation sound names (strip :index, *n, /n, brackets, etc.)
    const tokens = str
      .toLowerCase()
      .replace(/:[0-9]+/g, "")
      .split(/[^a-z0-9_]+/)
      .filter((t) => t.length > 0 && !/^\d+$/.test(t));

    for (const tok of tokens) {
      if (KICK_TOKENS.has(tok)) hasKick = true;
      else if (SNARE_TOKENS.has(tok)) hasSnare = true;
      else if (HAT_TOKENS.has(tok)) hasHat = true;
      else if (OTHER_DRUM_TOKENS.has(tok)) hasOtherDrum = true;
      else hasNonDrum = true;
    }
  }

  const hasAnyDrum = hasKick || hasSnare || hasHat || hasOtherDrum;
  if (!hasAnyDrum) {
    if (/\.bank\(\s*["'`][^"'`]*(?:tr808|tr909|tr707|linndrum|drum|kit|mpc|dmx|cr78)[^"'`]*["'`]\s*\)/i.test(code)) {
      return "drums";
    }
    return null;
  }

  if (hasNonDrum && !hasKick && !hasSnare && !hasHat) return null;

  const categories = (hasKick ? 1 : 0) + (hasSnare ? 1 : 0) + (hasHat ? 1 : 0) + (hasOtherDrum ? 1 : 0);
  if (categories > 1) return "drums";
  if (hasKick) return "kick";
  if (hasSnare) return "snare";
  if (hasHat) return "hats";
  return "drums";
}

function hasChordBrackets(noteStrings: string[]): boolean {
  for (const s of noteStrings) {
    // Bracketed comma-separated notes like [c3,e3,g3] or [c3, e3, g3]
    if (/\[[^\]]*[a-g][#b]?\d?\s*,\s*[a-g][#b]?\d?[^\]]*\]/i.test(s)) {
      return true;
    }
  }
  return false;
}

function isBassNotePattern(noteStrings: string[]): boolean {
  let bassCount = 0;
  let totalCount = 0;
  const noteRe = /\b([a-g][#b]?)([0-8])\b/gi;
  for (const s of noteStrings) {
    let m: RegExpExecArray | null;
    while ((m = noteRe.exec(s)) !== null) {
      totalCount++;
      const oct = parseInt(m[2]!, 10);
      if (oct <= 2) bassCount++;
    }
  }
  return totalCount > 0 && bassCount >= Math.ceil(totalCount / 2);
}

export function deriveLayerName(code: string, existingNames: string[], hint?: string): string {
  if (hint && sanitizeLayerName(hint)) {
    return dedupeLayerName(hint, existingNames);
  }

  // 1. Recorded takes
  if (/disco-rec:vocal\b/i.test(code) || /\b(?:s|sound)\(\s*["'`]vocal:\d+["'`]\s*\)/i.test(code)) {
    return dedupeLayerName("vocal take 1", existingNames);
  }
  if (/disco-rec:melody\b/i.test(code)) {
    return dedupeLayerName("instrument take 1", existingNames);
  }
  if (/disco-rec:beatbox\b/i.test(code)) {
    return dedupeLayerName("drum take 1", existingNames);
  }

  // 2. Sung vocals
  if (
    /\/api\/sing\b/i.test(code) ||
    /\bsing_[a-z0-9_-]*/i.test(code) ||
    /\b(?:s|sound)\(\s*["'`]sung:\d+["'`]\s*\)/i.test(code) ||
    /disco-rec:sung-\d+\b/i.test(code)
  ) {
    return dedupeLayerName("vocals", existingNames);
  }

  // Extract s("...") / sound("...") and note("...") strings
  const soundStrings = extractStringArgs(code, /\b(?:s|sound)\(\s*["'`]([^"'`]+)["'`]\s*\)/g);
  const noteStrings = extractStringArgs(code, /\bnote\(\s*["'`]([^"'`]+)["'`]\s*\)/g);

  // 3. Drum patterns (check before instrument rules so `.bank("RolandTR808")` on drums becomes "drums")
  const drumLabel = classifyDrums(soundStrings, code);
  if (drumLabel) {
    return dedupeLayerName(drumLabel, existingNames);
  }

  // 4. Specific instruments in .s("...") / s("...") / .sound("...")
  const combinedSounds = soundStrings.join(" ");
  if (combinedSounds) {
    for (const [re, label] of INSTRUMENT_RULES) {
      if (re.test(combinedSounds)) {
        return dedupeLayerName(label, existingNames);
      }
    }
  }

  // 5. Chords
  if (/\bchord\(\s*["'`]/.test(code) || hasChordBrackets(noteStrings)) {
    return dedupeLayerName("chords", existingNames);
  }

  // 6. Bass notes (octave 0-2)
  if (isBassNotePattern(noteStrings)) {
    return dedupeLayerName("bass", existingNames);
  }

  // 7. Fallback
  return dedupeLayerName("layer 1", existingNames);
}

// ─── Script Song Detection & In-Place Layer Engine ───────────────────────────

interface TopLevelStatement {
  start: number;
  end: number;
  text: string;
}

interface TextEdit {
  start: number;
  end: number;
  text: string;
}

interface ScriptLayerSpan {
  kind: "const" | "recorded-overlay" | "stack-arg";
  layer: SongLayer;
  indent: string;
  headerRange: { start: number; end: number } | null;
  headerInsertAt: number;
  exprStart: number;
  exprEnd: number;
  deleteRange: { start: number; end: number } | null;
  extraDeleteRanges?: Array<{ start: number; end: number }>;
}

interface ParsedScriptSong {
  spans: ScriptLayerSpan[];
  layers: SongLayer[];
}

function applyTextEdits(src: string, edits: TextEdit[]): string {
  if (edits.length === 0) return src;
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = src;
  for (const edit of sorted) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return out;
}

function humanizeVarName(varName: string): string {
  return sanitizeLayerName(
    varName
      .replace(/[_-]+/g, " ")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
      .toLowerCase()
  ) || varName.toLowerCase();
}

function stripLeadingTrailingComments(code: string): string {
  let s = code.trim();
  let changed = true;
  while (changed) {
    changed = false;
    const before = s;
    s = s.replace(/^\/\/[^\n]*(?:\n|$)/, "").trim();
    s = s.replace(/^\/\*[\s\S]*?\*\//, "").trim();
    s = s.replace(/\/\*[\s\S]*?\*\/$/, "").trim();
    if (s !== before) changed = true;
  }
  return s;
}

const STRUDEL_CONSTRUCTOR_RE =
  /^(?:s|sound|note|n|chord|stack|cat|seq|mini|pure|arrange|stepcat|slowcat|fastcat|poly)\s*\(/;

const STRUDEL_CHAIN_METHOD_RE =
  /\.(?:s|sound|note|n|gain|postgain|lpf|hpf|lpq|hpq|room|delay|pan|slow|fast|every|bank|speed|slice|chop|loopAt|decay|sustain|release|attack|distort|crush|vowel|jux|rev|off|mask|struct|euclid|arp|voicing|scale|transpose|superimpose|clip|legato|cutoff|resonance|orbit)\s*\(/;

function isPatternInitializer(rawExpr: string): boolean {
  const expr = stripLeadingTrailingComments(rawExpr);
  if (!expr) return false;
  if (expr === "silence") return false;
  if (/^function\b/.test(expr)) return false;
  if (/^(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>/.test(expr)) return false;
  if (STRUDEL_CONSTRUCTOR_RE.test(expr)) return true;
  if (STRUDEL_CHAIN_METHOD_RE.test(expr)) return true;
  return false;
}

function skipWsAndComments(src: string, pos: number): number {
  let i = pos;
  while (i < src.length) {
    const ch = src[i]!;
    const next = src[i + 1] ?? "";
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      const nl = src.indexOf("\n", i + 2);
      i = nl === -1 ? src.length : nl + 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end === -1 ? src.length : end + 2;
      continue;
    }
    break;
  }
  return i;
}

function isContinuationPrefix(src: string, pos: number): boolean {
  if (pos >= src.length) return false;
  const ch = src[pos]!;
  const next = src[pos + 1] ?? "";
  if (ch === "." && next !== ".") return true;
  if (ch === "?" || ch === ":" || ch === ",") return true;
  if ((ch === "&" && next === "&") || (ch === "|" && next === "|") || (ch === "=" && next === ">")) {
    return true;
  }
  return false;
}

function endsWithOpenOperator(src: string, pos: number): boolean {
  const prev = prevSignificantChar(src, pos);
  return prev === "=" || prev === "," || prev === "." || prev === "?" || prev === ":" || prev === "+" || prev === "-" || prev === "*" || prev === "/";
}

function scanTopLevelStatements(src: string): TopLevelStatement[] {
  const stmts: TopLevelStatement[] = [];
  let i = skipWsAndComments(src, 0);

  while (i < src.length) {
    const start = i;
    let parenDepth = 0;
    let bracketDepth = 0;
    let braceDepth = 0;
    let quote: string | null = null;
    let inLineComment = false;
    let inBlockComment = false;
    let end = src.length;

    for (; i < src.length; i++) {
      const ch = src[i]!;
      const next = src[i + 1] ?? "";

      if (inLineComment) {
        if (ch === "\n") {
          inLineComment = false;
          if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
            const nextTok = skipWsAndComments(src, i + 1);
            if (!isContinuationPrefix(src, nextTok) && !endsWithOpenOperator(src, i)) {
              end = i;
              i = nextTok;
              break;
            }
          }
        }
        continue;
      }
      if (inBlockComment) {
        if (ch === "*" && next === "/") {
          inBlockComment = false;
          i++;
        }
        continue;
      }
      if (quote) {
        if (ch === "\\") {
          i++;
        } else if (ch === quote) {
          quote = null;
        }
        continue;
      }

      if (ch === "/" && next === "/") {
        inLineComment = true;
        i++;
        continue;
      }
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        i++;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === "`") {
        quote = ch;
        continue;
      }

      if (ch === "(") parenDepth++;
      else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (ch === "[") bracketDepth++;
      else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
      else if (ch === "{") braceDepth++;
      else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
      else if (ch === ";" && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
        end = i + 1;
        i = skipWsAndComments(src, i + 1);
        break;
      } else if (ch === "\n" && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
        const nextTok = skipWsAndComments(src, i + 1);
        if (!isContinuationPrefix(src, nextTok) && !endsWithOpenOperator(src, i)) {
          end = i;
          i = nextTok;
          break;
        }
      }
    }

    const rawText = src.slice(start, end).trim();
    if (rawText) {
      stmts.push({ start, end, text: rawText });
    }
    if (i === start) {
      i = skipWsAndComments(src, i + 1);
    }
  }

  return stmts;
}

function hasTopLevelComma(src: string, start: number, end: number): boolean {
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let quote: string | null = null;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = start; i < end; i++) {
    const ch = src[i]!;
    const next = src[i + 1] ?? "";
    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") parenDepth++;
    else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === "[") bracketDepth++;
    else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === "{") braceDepth++;
    else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === "," && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      return true;
    }
  }
  return false;
}

function trimExpressionBounds(src: string, start: number, end: number): { start: number; end: number } {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(src[s]!)) s++;
  while (e > s && (/\s/.test(src[e - 1]!) || src[e - 1] === ";")) e--;
  // Strip trailing line comment on the final line if any
  const lastNl = src.lastIndexOf("\n", e - 1);
  const lineStart = Math.max(s, lastNl + 1);
  const lineSlice = src.slice(lineStart, e);
  const commentOffset = findLineCommentStart(lineSlice);
  if (commentOffset !== -1) {
    e = lineStart + commentOffset;
    while (e > s && (/\s/.test(src[e - 1]!) || src[e - 1] === ";")) e--;
  }
  return { start: s, end: e };
}

function parseVarDeclStatement(
  src: string,
  stmt: TopLevelStatement
): { varName: string; exprStart: number; exprEnd: number; expr: string } | null {
  const m = stmt.text.match(/^(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=(?!=)\s*/);
  if (!m) return null;
  const rawInitStart = stmt.start + m[0].length;
  const { start: exprStart, end: exprEnd } = trimExpressionBounds(src, rawInitStart, stmt.end);
  if (exprEnd <= exprStart) return null;
  if (hasTopLevelComma(src, exprStart, exprEnd)) return null;
  const expr = src.slice(exprStart, exprEnd);
  return { varName: m[1]!, exprStart, exprEnd, expr };
}

function isScriptSong(_src: string, stmts: TopLevelStatement[]): boolean {
  if (stmts.length === 0) return false;

  let nonPreambleNonDeclCount = 0;
  let hasStackCall = false;
  let hasVarDecl = false;

  for (const stmt of stmts) {
    const t = stmt.text;
    if (/^(?:set(?:cpm|cps)|samples)\s*\(/i.test(t)) {
      continue;
    }
    if (/^arrange\s*\(/.test(t) || /^all\s*\(/.test(t) || /^function\b/.test(t)) {
      return true;
    }
    if (/^(?:const|let|var)\b/.test(t)) {
      hasVarDecl = true;
      continue;
    }
    if (/^stack\s*\(/.test(t)) {
      hasStackCall = true;
    }
    nonPreambleNonDeclCount++;
  }

  if (nonPreambleNonDeclCount > 1) return true;
  if (hasVarDecl && !(nonPreambleNonDeclCount === 1 && hasStackCall)) return true;
  return false;
}

function getLineBounds(src: string, pos: number): { start: number; end: number; endWithNl: number } {
  const start = src.lastIndexOf("\n", Math.max(0, pos - 1)) + 1;
  let end = src.indexOf("\n", pos);
  let endWithNl: number;
  if (end === -1) {
    end = src.length;
    endWithNl = src.length;
  } else {
    endWithNl = end + 1;
    if (end > start && src[end - 1] === "\r") {
      end--;
    }
  }
  return { start, end, endWithNl };
}

function findPrecedingLayerHeader(
  src: string,
  lineStart: number
): { header: ParsedLayerHeader; range: { start: number; end: number } } | null {
  if (lineStart <= 0) return null;
  const prevPos = lineStart - 1;
  const prevLine = getLineBounds(src, prevPos);
  const lineText = src.slice(prevLine.start, prevLine.end);
  const parsed = parseLayerHeaderLine(lineText);
  if (!parsed) return null;
  return { header: parsed, range: { start: prevLine.start, end: prevLine.end } };
}

function findAllOverlayPatternBounds(
  src: string,
  start: number,
  end: number
): { start: number; end: number } {
  const slice = src.slice(start, end);
  const allMatch = slice.match(/^all\s*\(/);
  if (!allMatch) {
    return trimExpressionBounds(src, start, end);
  }
  const allOpen = start + allMatch[0].length - 1;
  const allClose = findMatchingParen(src, allOpen);
  if (allClose === -1 || allClose > end) {
    return trimExpressionBounds(src, start, end);
  }
  const inner = src.slice(allOpen + 1, allClose);
  const arrowStack = inner.match(/^\s*[A-Za-z_$][A-Za-z0-9_$]*\s*=>\s*stack\s*\(/);
  if (!arrowStack) {
    return trimExpressionBounds(src, start, end);
  }
  const stackOpen = allOpen + 1 + arrowStack[0].length - 1;
  const stackClose = findMatchingParen(src, stackOpen);
  if (stackClose === -1 || stackClose > allClose) {
    return trimExpressionBounds(src, start, end);
  }
  // Find the first top-level comma inside stack(p, <pattern>)
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let quote: string | null = null;
  for (let i = stackOpen + 1; i < stackClose; i++) {
    const ch = src[i]!;
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") parenDepth++;
    else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === "[") bracketDepth++;
    else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === "{") braceDepth++;
    else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === "," && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      return trimExpressionBounds(src, i + 1, stackClose);
    }
  }
  return trimExpressionBounds(src, start, end);
}

function splitTopLevelArgRanges(
  src: string,
  bodyStart: number,
  bodyEnd: number
): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  let start = bodyStart;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let quote: string | null = null;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = bodyStart; i < bodyEnd; i++) {
    const ch = src[i]!;
    const next = src[i + 1] ?? "";
    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") parenDepth++;
    else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === "[") bracketDepth++;
    else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === "{") braceDepth++;
    else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === "," && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      ranges.push({ start, end: i });
      start = i + 1;
    }
  }
  ranges.push({ start, end: bodyEnd });
  return ranges;
}

function parseScriptSong(
  src: string,
  stmts: TopLevelStatement[],
  hints?: Record<number, string>
): ParsedScriptSong {
  const spans: ScriptLayerSpan[] = [];
  const usedNames: string[] = [];
  const usedIds = new Set<string>();
  const constVarNames = new Set<string>();
  let layerIdx = 0;

  for (const stmt of stmts) {
    // 1. Top-level const/let/var pattern declarations
    if (/^(?:const|let|var)\b/.test(stmt.text)) {
      const decl = parseVarDeclStatement(src, stmt);
      if (!decl || !isPatternInitializer(decl.expr)) continue;
      constVarNames.add(decl.varName);

      const stmtLine = getLineBounds(src, stmt.start);
      const indentMatch = src.slice(stmtLine.start, stmt.start).match(/^[ \t]*/);
      const indent = indentMatch ? indentMatch[0]! : "";
      const prec = findPrecedingLayerHeader(src, stmtLine.start);

      const currentIdx = layerIdx++;
      let name: string;
      if (prec?.header.name) {
        name = prec.header.name;
      } else {
        const hint = hints?.[currentIdx] ?? humanizeVarName(decl.varName);
        name = dedupeLayerName(hint, usedNames);
      }
      usedNames.push(name);

      const id = slugifyLayerId(name, usedIds);
      const layer: SongLayer = {
        id,
        name,
        code: decl.expr,
        volume: prec ? prec.header.volume : 1.0,
        muted: prec ? prec.header.muted : false,
        solo: prec ? prec.header.solo : false,
      };

      spans.push({
        kind: "const",
        layer,
        indent,
        headerRange: prec ? prec.range : null,
        headerInsertAt: stmtLine.start,
        exprStart: decl.exprStart,
        exprEnd: decl.exprEnd,
        deleteRange: null,
      });
      continue;
    }

    // 2. Top-level all(...) recorded overlay blocks (with // disco-rec:<kind> begin ... end)
    if (/^all\s*\(/.test(stmt.text)) {
      const stmtLine = getLineBounds(src, stmt.start);
      const indentMatch = src.slice(stmtLine.start, stmt.start).match(/^[ \t]*/);
      const indent = indentMatch ? indentMatch[0]! : "";

      // Check for // disco-rec:<kind> begin immediately above stmtLine
      let beginLine: { start: number; end: number; endWithNl: number } | null = null;
      let recordedKind: "vocal" | "melody" | "beatbox" | undefined;
      let rawRecName = "";
      let headerInfo: { header: ParsedLayerHeader; range: { start: number; end: number } } | null = null;

      if (stmtLine.start > 0) {
        const prev1 = getLineBounds(src, stmtLine.start - 1);
        const prev1Text = src.slice(prev1.start, prev1.end);
        const beginMatch1 = prev1Text.match(DISCO_REC_BEGIN_RE);
        if (beginMatch1) {
          beginLine = prev1;
          rawRecName = beginMatch1[1]!;
          recordedKind = normalizeRecordedKind(rawRecName);
          headerInfo = findPrecedingLayerHeader(src, prev1.start);
        } else {
          const parsedH1 = parseLayerHeaderLine(prev1Text);
          if (parsedH1) {
            headerInfo = { header: parsedH1, range: { start: prev1.start, end: prev1.end } };
            if (prev1.start > 0) {
              const prev2 = getLineBounds(src, prev1.start - 1);
              const beginMatch2 = src.slice(prev2.start, prev2.end).match(DISCO_REC_BEGIN_RE);
              if (beginMatch2) {
                beginLine = prev2;
                rawRecName = beginMatch2[1]!;
                recordedKind = normalizeRecordedKind(rawRecName);
              }
            }
          }
        }
      }

      // Find matching // disco-rec:<kind> end immediately below stmt
      let endLine: { start: number; end: number; endWithNl: number } | null = null;
      if (beginLine) {
        const stmtEndLine = getLineBounds(src, stmt.end);
        if (stmtEndLine.endWithNl < src.length) {
          const nextLine = getLineBounds(src, stmtEndLine.endWithNl);
          if (DISCO_REC_END_RE.test(src.slice(nextLine.start, nextLine.end))) {
            endLine = nextLine;
          }
        }
      }

      if (!beginLine && !headerInfo) {
        // Unmarked generic all(...) transform — leave uncontrolled
        continue;
      }

      const patBounds = findAllOverlayPatternBounds(src, stmt.start, stmt.end);
      const patternCode = src.slice(patBounds.start, patBounds.end);
      if (!patternCode || patternCode === "silence") continue;

      const currentIdx = layerIdx++;
      let name: string;
      if (headerInfo?.header.name) {
        name = headerInfo.header.name;
      } else {
        let effectiveHint = hints?.[currentIdx];
        if (!effectiveHint && rawRecName) {
          if (/^sung-\d+$/i.test(rawRecName)) {
            const num = Number(rawRecName.slice(5));
            effectiveHint = Number.isFinite(num) && num > 1 ? `vocals ${num}` : "vocals";
          } else if (recordedKind === "vocal") {
            effectiveHint = "vocal take 1";
          } else if (recordedKind === "melody") {
            effectiveHint = "instrument take 1";
          } else if (recordedKind === "beatbox") {
            effectiveHint = "drum take 1";
          }
        }
        name = deriveLayerName(patternCode, usedNames, effectiveHint);
      }
      usedNames.push(name);

      const id = slugifyLayerId(name, usedIds);
      const layer: SongLayer = {
        id,
        name,
        code: patternCode,
        volume: headerInfo ? headerInfo.header.volume : 1.0,
        muted: headerInfo ? headerInfo.header.muted : false,
        solo: headerInfo ? headerInfo.header.solo : false,
      };
      if (beginLine && recordedKind) {
        layer.isRecorded = true;
        layer.recordedKind = recordedKind;
      }

      const blockStart = Math.min(
        headerInfo ? headerInfo.range.start : stmtLine.start,
        beginLine ? beginLine.start : stmtLine.start
      );
      const blockEnd = endLine ? endLine.endWithNl : getLineBounds(src, stmt.end).endWithNl;

      spans.push({
        kind: "recorded-overlay",
        layer,
        indent,
        headerRange: headerInfo ? headerInfo.range : null,
        headerInsertAt: beginLine ? beginLine.start : stmtLine.start,
        exprStart: patBounds.start,
        exprEnd: patBounds.end,
        deleteRange: { start: blockStart, end: blockEnd },
      });
      continue;
    }

    // 3. Top-level stack(...) inside a script song (e.g. normal stack song with a recorded all() overlay above)
    if (/^stack\s*\(/.test(stmt.text)) {
      const openParenOffset = stmt.text.indexOf("(");
      if (openParenOffset === -1) continue;
      const openIdx = stmt.start + openParenOffset;
      const closeIdx = findMatchingParen(src, openIdx);
      if (closeIdx === -1) continue;

      const argRanges = splitTopLevelArgRanges(src, openIdx + 1, closeIdx);
      for (const argRange of argRanges) {
        const rawChunk = src.slice(argRange.start, argRange.end);
        const parsed = parseLayerChunk(rawChunk);
        if (!parsed) continue;
        if (parsed.code === "silence") continue;
        // Skip simple identifier references to already-registered top-level const layers
        if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(parsed.code) && constVarNames.has(parsed.code)) {
          continue;
        }

        // Locate header, disco-rec markers, and expression bounds within [argRange.start, argRange.end]
        let cursor = argRange.start;
        let headerRange: { start: number; end: number } | null = null;
        let exprStart = argRange.start;
        let firstContentLineStart = argRange.start;
        let sawFirstLine = false;
        const recMarkerRanges: Array<{ start: number; end: number }> = [];

        while (cursor < argRange.end) {
          const line = getLineBounds(src, cursor);
          const lineEndClamped = Math.min(line.end, argRange.end);
          const lineSlice = src.slice(Math.max(line.start, argRange.start), lineEndClamped);
          const trimmed = lineSlice.trim();
          const lineNext = line.endWithNl;

          if (trimmed === "") {
            cursor = lineNext;
            continue;
          }
          if (!sawFirstLine) {
            firstContentLineStart = Math.max(line.start, argRange.start);
            sawFirstLine = true;
          }
          if (DISCO_REC_END_RE.test(trimmed)) {
            cursor = lineNext;
            continue;
          }
          if (parseLayerHeaderLine(lineSlice)) {
            headerRange = { start: Math.max(line.start, argRange.start), end: lineEndClamped };
            cursor = lineNext;
            continue;
          }
          if (DISCO_REC_BEGIN_RE.test(trimmed)) {
            recMarkerRanges.push({ start: line.start, end: line.endWithNl });
            cursor = lineNext;
            continue;
          }
          exprStart = Math.max(line.start, argRange.start);
          break;
        }

        let exprEnd = argRange.end;
        // Trim trailing disco-rec end lines from exprEnd
        let backCursor = argRange.end;
        while (backCursor > exprStart) {
          const line = getLineBounds(src, backCursor - 1);
          const lineStartClamped = Math.max(line.start, exprStart);
          const lineSlice = src.slice(lineStartClamped, Math.min(line.end, backCursor));
          const trimmed = lineSlice.trim();
          if (trimmed === "") {
            exprEnd = lineStartClamped;
            backCursor = line.start;
            continue;
          }
          if (DISCO_REC_END_RE.test(trimmed)) {
            recMarkerRanges.push({ start: line.start, end: line.endWithNl });
            exprEnd = lineStartClamped;
            backCursor = line.start;
            continue;
          }
          break;
        }

        const trimmedExpr = trimExpressionBounds(src, exprStart, exprEnd);
        if (trimmedExpr.end <= trimmedExpr.start) continue;

        const exprLine = getLineBounds(src, trimmedExpr.start);
        const indentMatch = src.slice(exprLine.start, trimmedExpr.start).match(/^[ \t]*/);
        const indent = indentMatch ? indentMatch[0]! : "  ";

        const currentIdx = layerIdx++;
        let name: string;
        if (parsed.header?.name) {
          name = parsed.header.name;
        } else {
          let effectiveHint = hints?.[currentIdx];
          if (!effectiveHint && parsed.isRecorded && parsed.recordedKind) {
            if (parsed.recordedKind === "vocal") effectiveHint = "vocal take 1";
            else if (parsed.recordedKind === "melody") effectiveHint = "instrument take 1";
            else if (parsed.recordedKind === "beatbox") effectiveHint = "drum take 1";
          }
          name = deriveLayerName(parsed.code, usedNames, effectiveHint);
        }
        usedNames.push(name);

        const id = slugifyLayerId(name, usedIds);
        const layer: SongLayer = {
          id,
          name,
          code: parsed.code,
          volume: parsed.header ? parsed.header.volume : 1.0,
          muted: parsed.header ? parsed.header.muted : false,
          solo: parsed.header ? parsed.header.solo : false,
        };
        if (parsed.isRecorded) {
          layer.isRecorded = true;
          if (parsed.recordedKind) layer.recordedKind = parsed.recordedKind;
        }

        spans.push({
          kind: "stack-arg",
          layer,
          indent,
          headerRange,
          headerInsertAt: firstContentLineStart,
          exprStart: trimmedExpr.start,
          exprEnd: trimmedExpr.end,
          deleteRange: null,
          extraDeleteRanges: recMarkerRanges.length > 0 ? recMarkerRanges : undefined,
        });
      }
    }
  }

  return { spans, layers: spans.map((s) => s.layer) };
}

function updateScriptSpanHeader(src: string, span: ScriptLayerSpan, nextLayer: SongLayer): string {
  const formatted = `${span.indent}${formatLayerHeader(nextLayer)}`;
  if (span.headerRange) {
    const existing = src.slice(span.headerRange.start, span.headerRange.end);
    if (existing === formatted) return src;
    return applyTextEdits(src, [{ start: span.headerRange.start, end: span.headerRange.end, text: formatted }]);
  }
  return applyTextEdits(src, [{ start: span.headerInsertAt, end: span.headerInsertAt, text: `${formatted}\n` }]);
}

function deleteScriptSpan(src: string, span: ScriptLayerSpan): string {
  if (span.kind === "recorded-overlay" && span.deleteRange) {
    let next = applyTextEdits(src, [{ start: span.deleteRange.start, end: span.deleteRange.end, text: "" }]);
    next = next.replace(/\n{3,}/g, "\n\n").trim();
    if (!next || /^set(?:cpm|cps)\s*\([^)]*\)\s*;?$/i.test(next)) {
      return "";
    }
    return next;
  }

  // For const declarations and stack-arg items: replace initializer/expr with `silence`
  // so no ReferenceError or broken stack() can ever occur, and strip the @layer header.
  const edits: TextEdit[] = [{ start: span.exprStart, end: span.exprEnd, text: "silence" }];
  if (span.headerRange) {
    const hLine = getLineBounds(src, span.headerRange.start);
    edits.push({ start: hLine.start, end: hLine.endWithNl, text: "" });
  }
  if (span.extraDeleteRanges) {
    for (const r of span.extraDeleteRanges) {
      edits.push({ start: r.start, end: r.end, text: "" });
    }
  }
  return applyTextEdits(src, edits);
}

// ─── Core Parsing, Serialization & Compilation ────────────────────────────────

interface ParsedStructure {
  preamble: string;
  postamble: string;
  layers: SongLayer[];
  hasExplicitLabels: boolean;
  isStack: boolean;
}

function parseCodeStructure(strudelCode: string, hints?: Record<number, string>): ParsedStructure {
  if (!strudelCode || !strudelCode.trim()) {
    return { preamble: "", postamble: "", layers: [], hasExplicitLabels: false, isStack: false };
  }

  const stackSpan = findTopLevelStack(strudelCode);
  let preamble = "";
  let postamble = "";
  let rawChunks: string[] = [];
  let isStack = false;

  if (stackSpan) {
    preamble = stackSpan.preamble.trim();
    postamble = stackSpan.postamble.trim();
    rawChunks = splitTopLevelArgs(stackSpan.body);
    isStack = true;
  } else {
    const split = splitPreambleAndSingleExpression(strudelCode);
    preamble = split.preamble.trim();
    postamble = "";
    if (split.expr.trim()) {
      rawChunks = [split.expr];
    }
  }

  const layers: SongLayer[] = [];
  const usedNames: string[] = [];
  const usedIds = new Set<string>();
  let hasExplicitLabels = false;

  let layerIndex = 0;
  for (const raw of rawChunks) {
    const parsed = parseLayerChunk(raw);
    if (!parsed) continue;

    const currentIdx = layerIndex++;
    let name: string;

    if (parsed.header && parsed.header.name) {
      hasExplicitLabels = true;
      name = parsed.header.name;
      usedNames.push(name);
    } else {
      const explicitHint = hints?.[currentIdx];
      let effectiveHint = explicitHint;
      if (!effectiveHint && parsed.isRecorded && parsed.recordedKind) {
        if (parsed.recordedKind === "vocal") effectiveHint = "vocal take 1";
        else if (parsed.recordedKind === "melody") effectiveHint = "instrument take 1";
        else if (parsed.recordedKind === "beatbox") effectiveHint = "drum take 1";
      }
      name = deriveLayerName(parsed.code, usedNames, effectiveHint);
      usedNames.push(name);
    }

    const id = slugifyLayerId(name, usedIds);
    const layer: SongLayer = {
      id,
      name,
      code: parsed.code,
      volume: parsed.header ? parsed.header.volume : 1.0,
      muted: parsed.header ? parsed.header.muted : false,
      solo: parsed.header ? parsed.header.solo : false,
    };
    if (parsed.isRecorded) {
      layer.isRecorded = true;
      if (parsed.recordedKind) {
        layer.recordedKind = parsed.recordedKind;
      }
    }
    layers.push(layer);
  }

  return { preamble, postamble, layers, hasExplicitLabels, isStack };
}

export function parseLayers(strudelCode: string): SongLayer[] {
  if (!strudelCode || !strudelCode.trim()) return [];
  const stmts = scanTopLevelStatements(strudelCode);
  if (isScriptSong(strudelCode, stmts)) {
    return parseScriptSong(strudelCode, stmts).layers;
  }
  return parseCodeStructure(strudelCode).layers;
}

function formatLayerHeader(layer: SongLayer): string {
  const parts = [`// @layer ${layer.name}`];
  const vol = clampVolume(layer.volume);
  if (Math.abs(vol - 1) > 0.005) {
    parts.push(`[vol:${vol.toFixed(2)}]`);
  }
  if (layer.muted) {
    parts.push("[muted]");
  }
  if (layer.solo) {
    parts.push("[solo]");
  }
  return parts.join(" ");
}

function indentMultiline(code: string, indent: string): string {
  return code
    .split(/\r?\n/)
    .map((line) => (line.length > 0 ? `${indent}${line}` : line))
    .join("\n");
}

function buildSerializedCode(
  layers: SongLayer[],
  preamble: string,
  postamble: string,
  codeOverride?: (layer: SongLayer) => string
): string {
  if (layers.length === 0) return "";

  const indent = "  ";
  const blocks = layers.map((layer, idx) => {
    const isLast = idx === layers.length - 1;
    const comma = isLast ? "" : ",";
    const expr = codeOverride ? codeOverride(layer) : layer.code;
    const indentedExpr = indentMultiline(expr, indent);
    const headerLine = `${indent}${formatLayerHeader(layer)}`;

    if (layer.isRecorded && layer.recordedKind) {
      return [
        headerLine,
        `${indent}// disco-rec:${layer.recordedKind} begin`,
        `${indentedExpr}${comma}`,
        `${indent}// disco-rec:${layer.recordedKind} end`,
      ].join("\n");
    }

    return `${headerLine}\n${indentedExpr}${comma}`;
  });

  const stackCode = `stack(\n${blocks.join("\n")}\n)${postamble}`;
  return preamble ? `${preamble}\n${stackCode}` : stackCode;
}

export function serializeLayers(layers: SongLayer[], bpm?: number, existingCode?: string): string {
  if (layers.length === 0) return "";

  if (existingCode !== undefined && existingCode.trim() !== "") {
    const stmts = scanTopLevelStatements(existingCode);
    if (isScriptSong(existingCode, stmts)) {
      const parsedScript = parseScriptSong(existingCode, stmts);
      const edits: TextEdit[] = [];
      const byId = new Map(layers.map((l) => [l.id, l]));
      parsedScript.spans.forEach((span, idx) => {
        const nextLayer = byId.get(span.layer.id) ?? layers[idx];
        if (!nextLayer) return;
        const formatted = `${span.indent}${formatLayerHeader(nextLayer)}`;
        if (span.headerRange) {
          const existing = existingCode.slice(span.headerRange.start, span.headerRange.end);
          if (existing !== formatted) {
            edits.push({ start: span.headerRange.start, end: span.headerRange.end, text: formatted });
          }
        } else {
          edits.push({ start: span.headerInsertAt, end: span.headerInsertAt, text: `${formatted}\n` });
        }
      });
      return applyTextEdits(existingCode, edits);
    }
  }

  let preamble = "";
  let postamble = "";

  if (existingCode !== undefined && existingCode.trim() !== "") {
    const parsed = parseCodeStructure(existingCode);
    preamble = parsed.preamble;
    postamble = parsed.postamble;
    if (bpm !== undefined && !/\bset(?:cpm|cps)\s*\(/i.test(preamble)) {
      preamble = preamble ? `setcpm(${bpm}/4)\n${preamble}` : `setcpm(${bpm}/4)`;
    }
  } else {
    preamble = `setcpm(${bpm ?? DEFAULT_BPM}/4)`;
  }

  return buildSerializedCode(layers, preamble, postamble);
}

export function ensureLayerLabels(strudelCode: string, hints?: Record<number, string>): string {
  if (!strudelCode || !strudelCode.trim()) return "";

  const stmts = scanTopLevelStatements(strudelCode);
  if (isScriptSong(strudelCode, stmts)) {
    const parsedScript = parseScriptSong(strudelCode, stmts, hints);
    if (parsedScript.spans.length === 0) return strudelCode;

    const edits: TextEdit[] = [];
    for (const span of parsedScript.spans) {
      const formatted = `${span.indent}${formatLayerHeader(span.layer)}`;
      if (span.headerRange) {
        const existing = strudelCode.slice(span.headerRange.start, span.headerRange.end);
        if (existing !== formatted) {
          edits.push({ start: span.headerRange.start, end: span.headerRange.end, text: formatted });
        }
      } else {
        edits.push({ start: span.headerInsertAt, end: span.headerInsertAt, text: `${formatted}\n` });
      }
    }
    return applyTextEdits(strudelCode, edits);
  }

  const parsed = parseCodeStructure(strudelCode, hints);
  if (parsed.layers.length === 0) return "";
  return buildSerializedCode(parsed.layers, parsed.preamble, parsed.postamble);
}

export function getEffectiveLayerGain(layer: SongLayer, allLayers: SongLayer[]): number {
  if (layer.muted) return 0;
  const anySolo = allLayers.some((l) => l.solo);
  if (anySolo) {
    return layer.solo ? clampVolume(layer.volume) : 0;
  }
  return clampVolume(layer.volume);
}

export function compileLayersForPlayback(strudelCode: string): string {
  if (!strudelCode || !strudelCode.trim()) return strudelCode;

  const stmts = scanTopLevelStatements(strudelCode);
  if (isScriptSong(strudelCode, stmts)) {
    const parsedScript = parseScriptSong(strudelCode, stmts);
    if (parsedScript.spans.length === 0) return strudelCode;

    const gains = parsedScript.layers.map((layer) =>
      getEffectiveLayerGain(layer, parsedScript.layers)
    );
    const allUnity = gains.every((g) => Math.abs(g - 1) <= 0.005);
    if (allUnity) return strudelCode;

    const edits: TextEdit[] = [];
    parsedScript.spans.forEach((span, idx) => {
      const eff = gains[idx] ?? 1;
      if (eff <= 0.001) {
        edits.push({ start: span.exprStart, end: span.exprEnd, text: "silence" });
      } else if (Math.abs(eff - 1) > 0.005) {
        const expr = strudelCode.slice(span.exprStart, span.exprEnd);
        edits.push({
          start: span.exprStart,
          end: span.exprEnd,
          text: `(${expr}).postgain(${eff.toFixed(3)})`,
        });
      }
    });
    return applyTextEdits(strudelCode, edits);
  }

  const parsed = parseCodeStructure(strudelCode);
  if (parsed.layers.length === 0) return strudelCode;

  const gains = parsed.layers.map((layer) => getEffectiveLayerGain(layer, parsed.layers));
  const allUnity = gains.every((g) => Math.abs(g - 1) <= 0.005);
  if (allUnity) return strudelCode;

  const gainById = new Map<string, number>();
  parsed.layers.forEach((layer, idx) => {
    gainById.set(layer.id, gains[idx]!);
  });

  return buildSerializedCode(parsed.layers, parsed.preamble, parsed.postamble, (layer) => {
    const eff = gainById.get(layer.id) ?? 1;
    if (eff <= 0.001) return "silence";
    if (Math.abs(eff - 1) > 0.005) {
      return `(${layer.code}).postgain(${eff.toFixed(3)})`;
    }
    return layer.code;
  });
}

// ─── Query & Mutation Helpers ─────────────────────────────────────────────────

function normalizeQuery(text: string): string {
  return text
    .toLowerCase()
    .replace(/^(?:the|my|a|an)\s+/i, "")
    .replace(/\b(?:track|layer)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function findLayerByQuery(layers: SongLayer[], query: string): SongLayer | null {
  if (layers.length === 0) return null;
  const raw = query.trim();
  if (!raw) return null;

  const qLower = raw.toLowerCase();
  const qSlug = qLower.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const normQ = normalizeQuery(raw);

  // 1. Exact ID match
  const byId = layers.find((l) => l.id === qLower || (qSlug && l.id === qSlug));
  if (byId) return byId;

  // 2. Exact case-insensitive name match
  const byExactName = layers.find((l) => l.name.toLowerCase() === qLower);
  if (byExactName) return byExactName;

  if (!normQ) return null;

  // 3. Exact normalized name match
  const byNormName = layers.find((l) => normalizeQuery(l.name) === normQ);
  if (byNormName) return byNormName;

  // 4. Prefix match on name or normalized name
  const byPrefix = layers.find(
    (l) => l.name.toLowerCase().startsWith(normQ) || normalizeQuery(l.name).startsWith(normQ)
  );
  if (byPrefix) return byPrefix;

  // 5. Token match (all query tokens appear in layer name or id)
  const tokens = normQ.split(/\s+/).filter(Boolean);
  if (tokens.length > 0) {
    const byTokens = layers.find((l) => {
      const hay = `${l.name.toLowerCase()} ${l.id}`;
      return tokens.every((tok) => hay.includes(tok));
    });
    if (byTokens) return byTokens;
  }

  // 6. Substring match
  const bySub = layers.find(
    (l) => l.name.toLowerCase().includes(normQ) || l.id.includes(normQ)
  );
  return bySub ?? null;
}

export function setLayerVolume(strudelCode: string, idOrName: string, volume: number): string {
  const stmts = scanTopLevelStatements(strudelCode);
  if (isScriptSong(strudelCode, stmts)) {
    const parsedScript = parseScriptSong(strudelCode, stmts);
    const target = findLayerByQuery(parsedScript.layers, idOrName);
    if (!target) return strudelCode;
    const span = parsedScript.spans.find((s) => s.layer.id === target.id);
    if (!span) return strudelCode;
    return updateScriptSpanHeader(strudelCode, span, { ...span.layer, volume: clampVolume(volume) });
  }

  const parsed = parseCodeStructure(strudelCode);
  const target = findLayerByQuery(parsed.layers, idOrName);
  if (!target) return strudelCode;

  const clamped = clampVolume(volume);
  const updated = parsed.layers.map((l) =>
    l.id === target.id ? { ...l, volume: clamped } : l
  );
  return buildSerializedCode(updated, parsed.preamble, parsed.postamble);
}

export function toggleLayerMute(strudelCode: string, idOrName: string, muted?: boolean): string {
  const stmts = scanTopLevelStatements(strudelCode);
  if (isScriptSong(strudelCode, stmts)) {
    const parsedScript = parseScriptSong(strudelCode, stmts);
    const target = findLayerByQuery(parsedScript.layers, idOrName);
    if (!target) return strudelCode;
    const span = parsedScript.spans.find((s) => s.layer.id === target.id);
    if (!span) return strudelCode;
    const nextMuted = muted !== undefined ? muted : !target.muted;
    return updateScriptSpanHeader(strudelCode, span, { ...span.layer, muted: nextMuted });
  }

  const parsed = parseCodeStructure(strudelCode);
  const target = findLayerByQuery(parsed.layers, idOrName);
  if (!target) return strudelCode;

  const nextMuted = muted !== undefined ? muted : !target.muted;
  const updated = parsed.layers.map((l) =>
    l.id === target.id ? { ...l, muted: nextMuted } : l
  );
  return buildSerializedCode(updated, parsed.preamble, parsed.postamble);
}

export function toggleLayerSolo(strudelCode: string, idOrName: string, solo?: boolean): string {
  const stmts = scanTopLevelStatements(strudelCode);
  if (isScriptSong(strudelCode, stmts)) {
    const parsedScript = parseScriptSong(strudelCode, stmts);
    const target = findLayerByQuery(parsedScript.layers, idOrName);
    if (!target) return strudelCode;
    const span = parsedScript.spans.find((s) => s.layer.id === target.id);
    if (!span) return strudelCode;
    const nextSolo = solo !== undefined ? solo : !target.solo;
    return updateScriptSpanHeader(strudelCode, span, { ...span.layer, solo: nextSolo });
  }

  const parsed = parseCodeStructure(strudelCode);
  const target = findLayerByQuery(parsed.layers, idOrName);
  if (!target) return strudelCode;

  const nextSolo = solo !== undefined ? solo : !target.solo;
  const updated = parsed.layers.map((l) =>
    l.id === target.id ? { ...l, solo: nextSolo } : l
  );
  return buildSerializedCode(updated, parsed.preamble, parsed.postamble);
}

export function renameLayer(strudelCode: string, idOrName: string, newName: string): string {
  const stmts = scanTopLevelStatements(strudelCode);
  if (isScriptSong(strudelCode, stmts)) {
    const parsedScript = parseScriptSong(strudelCode, stmts);
    const target = findLayerByQuery(parsedScript.layers, idOrName);
    if (!target) return strudelCode;
    const span = parsedScript.spans.find((s) => s.layer.id === target.id);
    if (!span) return strudelCode;
    const sanitized = sanitizeLayerName(newName);
    if (!sanitized) return strudelCode;
    const otherNames = parsedScript.layers.filter((l) => l.id !== target.id).map((l) => l.name);
    const uniqueName = dedupeLayerName(sanitized, otherNames);
    return updateScriptSpanHeader(strudelCode, span, { ...span.layer, name: uniqueName });
  }

  const parsed = parseCodeStructure(strudelCode);
  const target = findLayerByQuery(parsed.layers, idOrName);
  if (!target) return strudelCode;

  const sanitized = sanitizeLayerName(newName);
  if (!sanitized) return strudelCode;

  const otherNames = parsed.layers.filter((l) => l.id !== target.id).map((l) => l.name);
  const uniqueName = dedupeLayerName(sanitized, otherNames);

  const updated = parsed.layers.map((l) =>
    l.id === target.id ? { ...l, name: uniqueName } : l
  );
  return buildSerializedCode(updated, parsed.preamble, parsed.postamble);
}

export function deleteLayer(strudelCode: string, idOrName: string): string {
  const stmts = scanTopLevelStatements(strudelCode);
  if (isScriptSong(strudelCode, stmts)) {
    const parsedScript = parseScriptSong(strudelCode, stmts);
    const target = findLayerByQuery(parsedScript.layers, idOrName);
    if (!target) return strudelCode;
    const span = parsedScript.spans.find((s) => s.layer.id === target.id);
    if (!span) return strudelCode;
    return deleteScriptSpan(strudelCode, span);
  }

  const parsed = parseCodeStructure(strudelCode);
  const target = findLayerByQuery(parsed.layers, idOrName);
  if (!target) return strudelCode;

  const remaining = parsed.layers.filter((l) => l.id !== target.id);
  if (remaining.length === 0) return "";
  return buildSerializedCode(remaining, parsed.preamble, parsed.postamble);
}

export function toRemoteLayerSummaries(layers: SongLayer[]): RemoteLayerSummary[] {
  return layers.map((l) => ({
    id: l.id,
    name: l.name,
    volume: l.volume,
    muted: l.muted,
    solo: l.solo,
  }));
}
