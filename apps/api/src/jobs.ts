// Scheduled jobs, run by Railway cron from the API image: `node dist/jobs.js summaries` (weekly) or
// `node dist/jobs.js sweeps` (nightly). Each run does its work and exits; nothing stays running between runs.
import { openDatabase } from "@trailaroo/db";
import { z } from "zod";
import { chooseAi } from "./ai";
import { runSummaries } from "./jobs/summaries";
import { describeSweep, runSweeps } from "./jobs/sweeps";
import { chooseStore } from "./photos/storage";

const [job] = process.argv.slice(2);
if (job !== "summaries" && job !== "sweeps") throw new Error("usage: jobs summaries|sweeps");
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
// Only what the jobs use: a cron service shouldn't need the sign-in or email secrets.
const env = z
  .object({
    ANTHROPIC_API_KEY: z.string().optional(),
    CLOUDFLARE_AI_TOKEN: z.string().optional(),
    CLOUDFLARE_ACCOUNT_ID: z.string().optional(),
    AI_MONTHLY_CAP_USD: z.coerce.number().nonnegative().default(5) })
  .parse(process.env);
const database = await openDatabase(url);
try {
  if (job === "summaries") {
    const ai = chooseAi(env);
    const summariser = ai?.summariser;
    console.log(ai ? `summaries by ${ai.provider}` : "no AI settings: no summaries written");
    const r = await runSummaries({ db: database.db, summariser, capUsd: env.AI_MONTHLY_CAP_USD });
    console.log(`summaries: ${r.written} written, ${r.skipped} unchanged, ${r.rejected} rejected (bad citations or a failed AI call)${r.capReached ? ", stopped: AI cap reached or no key" : ""}`);
  } else {
    console.log(describeSweep(await runSweeps({ db: database.db, store: chooseStore(process.env) })));
  }
} finally {
  await database.close();
}
