// Runs a command (the Next.js build) with a trail API it can read.
// If API_URL answers, that's used. Otherwise (a fresh clone, CI, or a Railway build, where private services
// can't be reached) this starts a throwaway API on an in-memory PGlite database filled from the repo's
// trails.json, runs the command against it, and stops it. Running pages then revalidate from the real API.
import { spawn } from "node:child_process";

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) throw new Error("usage: node scripts/with-api.mjs <command> [args…]");

const healthy = async (url) => {
  try {
    return (await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
};

let api;
let apiUrl = process.env.API_URL;
if (!apiUrl || !(await healthy(apiUrl))) {
  const port = process.env.BUILD_API_PORT ?? "3290";
  apiUrl = `http://127.0.0.1:${port}`;
  console.log(`with-api: starting a local trail API on ${apiUrl}`);
  api = spawn("pnpm", ["--filter", "@trailaroo/api", "exec", "tsx", "src/main.ts"], {
    env: { ...process.env, DATABASE_URL: "pglite://memory", PORT: port, NODE_ENV: "development" },
    stdio: ["ignore", "inherit", "inherit"],
  });
}

// The API this script started is always stopped, whether the command ran or the API never got ready.
let code = 1;
try {
  const deadline = Date.now() + 120_000;
  while (api && !(await healthy(apiUrl))) {
    if (api.exitCode !== null) throw new Error("with-api: the local API exited before it was ready");
    if (Date.now() > deadline) throw new Error("with-api: the local API wasn't ready within 2 minutes");
    await new Promise((r) => setTimeout(r, 500));
  }
  const child = spawn(cmd, args, { env: { ...process.env, API_URL: apiUrl }, stdio: "inherit" });
  code = await new Promise((resolve) => child.on("exit", (c) => resolve(c ?? 1)));
} finally {
  api?.kill("SIGTERM");
}
process.exit(code);
