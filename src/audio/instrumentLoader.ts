import { getAllSampleMapUrls, getBankFallbacks } from "./instruments";

export interface InstrumentLoaderDeps {
  samples: (map: Record<string, unknown>) => Promise<unknown>;
  hasSound: (name: string) => boolean;
  soundAlias: (original: string, alias: string) => void;
  fetchJson?: (url: string) => Promise<unknown>;
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** Registers every installed family map. Audio files stay lazy: Strudel fetches each one on first use. */
export async function registerInstrumentMaps(deps: InstrumentLoaderDeps): Promise<string[]> {
  const load = deps.fetchJson ?? fetchJson;
  const urls = getAllSampleMapUrls();
  const results = await Promise.allSettled(
    urls.map(async (url) => deps.samples((await load(url)) as Record<string, unknown>))
  );
  const missing = urls.filter((_url, i) => results[i]!.status === "rejected");
  if (missing.length > 0) {
    console.warn(
      `[AudioEngine] ${missing.length} instrument families not installed, using fallback sounds (run tools/instruments/setup.ps1)`
    );
  }
  return urls.filter((url) => !missing.includes(url));
}

/** Aliases banks that are not installed to a stand-in sound, so generated code is never silent. */
export function aliasMissingBanks(deps: InstrumentLoaderDeps): void {
  for (const [bank, fallback] of getBankFallbacks()) {
    if (deps.hasSound(bank)) continue;
    const original = deps.hasSound(fallback) ? fallback : "triangle";
    if (deps.hasSound(original)) deps.soundAlias(original, bank);
  }
}
