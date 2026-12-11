import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { buffer, text } from "node:stream/consumers";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";

// A real process, because what matters is that the report leaves before the job exits.
it("a job that fails reports it, then still exits with an error", async () => {
  const sent: string[] = [];
  const sentry = createServer(async (req, res) => {
    const body = await buffer(req);
    sent.push((req.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body).toString());
    res.end("{}");
  });
  await new Promise<void>((done) => sentry.listen(0, "127.0.0.1", done));
  try {
    const { port } = sentry.address() as AddressInfo;
    const job = spawn(process.execPath, ["--import", "tsx", "src/jobs.ts", "sweeps"], {
      cwd: join(import.meta.dirname, ".."),
      // An empty database: the first step fails because its table doesn't exist.
      env: { PATH: process.env.PATH, DATABASE_URL: "pglite://memory", SENTRY_DSN: `http://key@127.0.0.1:${port}/1` },
    });
    const [code, stderr] = await Promise.all([new Promise((done) => job.on("close", done)), text(job.stderr)]);
    expect(code, stderr).toBe(1);
    const events = sent.filter((body) => body.includes('"type":"event"'));
    expect(events).toHaveLength(1);
    expect(events[0]).toContain('"service":"sweeps"');
    expect(events[0]).toContain("Failed query");
    expect(events[0]).not.toContain("params:");
  } finally {
    sentry.close();
  }
}, 60_000);
