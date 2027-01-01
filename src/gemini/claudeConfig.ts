export type ClaudeEffortLevel = "low" | "medium" | "high" | "xhigh" | "max";

export const DEFAULT_CLAUDE_MODEL = "sonnet";
export const DEFAULT_CLAUDE_EFFORT: ClaudeEffortLevel = "medium";

const VALID_EFFORTS = new Set<string>(["low", "medium", "high", "xhigh", "max"]);
const VALID_MODEL_ALIASES = new Set<string>(["sonnet", "opus", "haiku"]);
const VALID_FULL_MODEL_RE = /^claude-(?:sonnet|opus|haiku)-[a-z0-9.-]{1,32}$/i;

export function isValidClaudeModel(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return VALID_MODEL_ALIASES.has(trimmed) || VALID_FULL_MODEL_RE.test(trimmed);
}

export function isValidClaudeEffort(value: unknown): value is ClaudeEffortLevel {
  return typeof value === "string" && VALID_EFFORTS.has(value.trim());
}

/**
 * Resolves the Claude Code CLI model & effort for /api/claude/prompt.
 * Defaults both action and full modes to Sonnet (via the `sonnet` alias) with `medium` effort.
 * Overridable via request body or DISCO_CLAUDE_MODEL / DISCO_CLAUDE_EFFORT env vars.
 */
export function resolveClaudeConfig(
  input: { model?: unknown; effort?: unknown } = {},
  env: Record<string, string | undefined> = process.env
): { model: string; effort: ClaudeEffortLevel } {
  const envModel = env.DISCO_CLAUDE_MODEL?.trim();
  const envEffort = env.DISCO_CLAUDE_EFFORT?.trim();

  const model = isValidClaudeModel(input.model)
    ? input.model.trim()
    : isValidClaudeModel(envModel)
      ? envModel
      : DEFAULT_CLAUDE_MODEL;

  const effort: ClaudeEffortLevel = isValidClaudeEffort(input.effort)
    ? (input.effort.trim() as ClaudeEffortLevel)
    : isValidClaudeEffort(envEffort)
      ? (envEffort as ClaudeEffortLevel)
      : DEFAULT_CLAUDE_EFFORT;

  return { model, effort };
}
