// Pure helpers for the Antigravity (agy) CLI backend — no Node.js or browser APIs,
// so they can run in both Vite server context and unit tests.

export type AgyErrorCode = "not_installed" | "not_signed_in" | "quota" | "timeout" | "bad_output";

/**
 * Classify an agy failure from its stdout, stderr, and whether a timeout fired.
 * Returns a stable error code used by both the server endpoint and client UI.
 */
export function classifyAgyError(
  stdout: string,
  stderr: string,
  timedOut: boolean
): AgyErrorCode {
  if (timedOut) return "timeout";
  const combined = stdout + "\n" + stderr;
  if (
    /not (signed|logged) in|please (sign|log) in|authentication (required|failed)|token (expired|invalid)|(invalid|missing|no|expired) credentials|credentials (expired|invalid|missing)|login required/i.test(
      combined
    )
  )
    return "not_signed_in";
  if (
    /quota|weekly limit|limit (exceeded|reached)|rate.?limit|too many requests|usage limit/i.test(
      combined
    )
  )
    return "quota";
  return "bad_output";
}

/**
 * Parse the Gemini weekly-quota remaining percentage from agy output.
 * agy may print lines like "Gemini Models  Weekly Limit Remaining  98%".
 * Returns the integer percentage remaining, or undefined if not found.
 */
export function parseAgyQuota(output: string): number | undefined {
  const m1 = /weekly\s+limit\s+remaining\s+(\d{1,3})%/i.exec(output);
  if (m1) return Number(m1[1]);
  // Fallback: "remaining: 98%" or "remaining  98%"
  const m2 = /remaining[:\s]+(\d{1,3})%/i.exec(output);
  if (m2) return Number(m2[1]);
  return undefined;
}
