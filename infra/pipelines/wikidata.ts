/**
 * Adds short English descriptions from Wikidata (CC0) to the top sights in packages/core/data/trails.json
 * that carry a `wikidata` tag in OpenStreetMap. Runs in pnpm data:trails, after trail-features.ts.
 * Answers are cached in .data/wikidata.json (null = checked, none); a nightly run asks only about new items and ones without a description yet.
 * If Wikidata can't be reached the sights stay without descriptions and the build goes on.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { trailFileSchema } from "../../packages/core/src/trail";
import { descriptionsFrom } from "../../packages/core/src/wikidata";

const FILE = "packages/core/data/trails.json";
const CACHE = ".data/wikidata.json";
const API = "https://www.wikidata.org/w/api.php";
const USER_AGENT = "TrailarooDataPipeline/0.1 (https://github.com/vextoapp/trailaroo)";
const BATCH = 50;
const DELAY_MS = 600;
const TRIES = 4;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One wbgetentities call, retrying rate limits, lag and server errors with backoff. */
async function fetchBatch(ids: string[]): Promise<Map<string, string>> {
  const url = `${API}?${new URLSearchParams({ action: "wbgetentities", ids: ids.join("|"), props: "descriptions", languages: "en", format: "json", maxlag: "5" })}`;
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(30_000) });
    const retry = res.status === 429 || res.status >= 500 || res.headers.get("retry-after") !== null;
    if (res.ok && !retry) return descriptionsFrom(await res.json());
    if (attempt >= TRIES) throw new Error(`Wikidata HTTP ${res.status}`);
    await sleep(DELAY_MS * 2 ** attempt);
  }
}

async function main() {
  const file = trailFileSchema.parse(JSON.parse(readFileSync(FILE, "utf8")));
  const cache = existsSync(CACHE) ? z.record(z.string(), z.string().nullable()).parse(JSON.parse(readFileSync(CACHE, "utf8"))) : {};
  const ids = [...new Set(file.trails.flatMap((t) => t.sights ?? []).flatMap((s) => (s.wikidata ? [s.wikidata] : [])))];
  // Items without an English description are asked again each run (there are few), so a description added later shows up.
  const todo = ids.filter((id) => typeof cache[id] !== "string");
  try {
    for (let i = 0; i < todo.length; i += BATCH) {
      const batch = todo.slice(i, i + BATCH);
      const found = await fetchBatch(batch);
      for (const id of batch) cache[id] = found.get(id) ?? null;
      writeFileSync(CACHE, JSON.stringify(cache));
      await sleep(DELAY_MS);
    }
  } catch (e) {
    console.warn(`Wikidata unavailable (${e}); ${todo.filter((id) => typeof cache[id] !== "string").length} items stay without a description this run.`);
  }
  let described = 0;
  for (const sight of file.trails.flatMap((t) => t.sights ?? [])) {
    const d = sight.wikidata ? cache[sight.wikidata] : undefined;
    if (d) { sight.description = d; described++; }
    else delete sight.description;
  }
  writeFileSync(FILE, `${JSON.stringify(trailFileSchema.parse(file))}\n`);
  console.log(`Wikidata: ${ids.length} items on sights, ${todo.length} looked up, ${described} sights described.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
