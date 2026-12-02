import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alertsFileSchema } from "@trailaroo/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runConditions } from "../src/conditions";
import { choosePublisher, filePublisher, r2Publisher } from "../src/publish";

const read = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");
const BODIES: Record<string, { text: string; lastModified: string | null }> = {
  "rfs.nsw.gov.au": { text: read("fdrToban.xml"), lastModified: "Sun, 29 Nov 2026 19:13:22 GMT" },
  "esa.act.gov.au": { text: read("firedangerrating.xml"), lastModified: null },
  "nswparks.cloud": { text: read("npws.json"), lastModified: null },
};
const hostOf = (url: string) => Object.keys(BODIES).find((h) => url.includes(h)) ?? "";

/** A fake fetchFeed: serves the fixtures, and throws for any host in `failing`. */
const fakeFetch = (failing: Record<string, string> = {}) => async (url: string) => {
  const host = hostOf(url);
  const message = failing[host];
  if (message) throw new Error(message);
  const body = BODIES[host];
  if (!body) throw new Error(`unexpected url ${url}`);
  return body;
};

const tmpFile = () => join(mkdtempSync(join(tmpdir(), "conditions-")), "conditions", "alerts.json");
const at = (iso: string) => () => new Date(iso);

describe("runConditions", () => {
  it("first run, all feeds good: three ok feeds with lastGoodAt = now, and the file is written", async () => {
    const publisher = filePublisher(tmpFile());
    const report = vi.fn();
    const { file, failed } = await runConditions({ fetchFeed: fakeFetch(), publisher, now: at("2026-11-30T00:00:00Z"), report });
    expect(failed).toEqual([]);
    expect(report).not.toHaveBeenCalled();
    for (const id of ["rfs", "esa", "npws"] as const) {
      expect(file.feeds[id]).toMatchObject({ ok: true, checkedAt: "2026-11-30T00:00:00.000Z", lastGoodAt: "2026-11-30T00:00:00.000Z" });
    }
    expect(file.fire.length).toBe(21);
    expect(file.parkAlerts.length).toBeGreaterThan(0);
    expect(alertsFileSchema.safeParse(await publisher.read()).success).toBe(true);
  });

  it("carries over the last good feed on failure", async () => {
    const publisher = filePublisher(tmpFile());
    const first = await runConditions({ fetchFeed: fakeFetch(), publisher, now: at("2026-11-30T00:00:00Z"), report: vi.fn() });
    const report = vi.fn();
    const second = await runConditions({ fetchFeed: fakeFetch({ "rfs.nsw.gov.au": "HTTP 503" }), publisher, now: at("2026-11-30T00:30:00Z"), report });
    expect(second.failed).toEqual(["rfs"]);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0]?.[0]).toBe("rfs");
    expect(second.file.fire.filter((f) => f.source === "rfs")).toEqual(first.file.fire.filter((f) => f.source === "rfs"));
    expect(second.file.feeds.rfs).toMatchObject({
      ok: false,
      checkedAt: "2026-11-30T00:30:00.000Z",
      lastGoodAt: "2026-11-30T00:00:00.000Z",
      error: "HTTP 503",
    });
    expect(second.file.feeds.esa).toMatchObject({ ok: true, lastGoodAt: "2026-11-30T00:30:00.000Z" });
    expect(second.file.generatedAt).toBe("2026-11-30T00:30:00.000Z");
  });

  it("carries over NPWS park alerts when NPWS fails", async () => {
    const publisher = filePublisher(tmpFile());
    const first = await runConditions({ fetchFeed: fakeFetch(), publisher, now: at("2026-11-30T00:00:00Z"), report: vi.fn() });
    const second = await runConditions({ fetchFeed: fakeFetch({ "nswparks.cloud": "timeout" }), publisher, now: at("2026-11-30T00:30:00Z"), report: vi.fn() });
    expect(second.file.parkAlerts).toEqual(first.file.parkAlerts);
    expect(second.file.feeds.npws.ok).toBe(false);
  });

  it("first-ever run with NPWS failing: no lastGoodAt and no park alerts", async () => {
    const publisher = filePublisher(tmpFile());
    const { file, failed } = await runConditions({ fetchFeed: fakeFetch({ "nswparks.cloud": "HTTP 500" }), publisher, now: at("2026-11-30T00:00:00Z"), report: vi.fn() });
    expect(failed).toEqual(["npws"]);
    expect(file.parkAlerts).toEqual([]);
    expect(file.feeds.npws.lastGoodAt).toBeUndefined();
    expect(file.feeds.npws.ok).toBe(false);
    expect(alertsFileSchema.safeParse(file).success).toBe(true);
  });

  it("a feed whose output fails the file's schema fails alone; the other feeds still publish", async () => {
    const npws = JSON.parse(read("npws.json")) as { Alerts: { AlertDateTimes: { StartDateTimeUtc: string }[] }[] };
    const odd = structuredClone(npws);
    for (const a of odd.Alerts) for (const w of a.AlertDateTimes) w.StartDateTimeUtc = "+010000-01-01T00:00:00Z"; // readable, but not our ISO shape
    const base = fakeFetch();
    const fetchFeed = async (url: string) => (url.includes("nswparks.cloud") ? { text: JSON.stringify(odd), lastModified: null } : base(url));
    const report = vi.fn();
    const { file, failed } = await runConditions({ fetchFeed, publisher: filePublisher(tmpFile()), now: at("2026-11-30T00:00:00Z"), report });
    expect(failed).toEqual(["npws"]);
    expect(report.mock.calls[0]?.[0]).toBe("npws");
    expect(file.feeds.rfs.ok).toBe(true);
    expect(file.feeds.esa.ok).toBe(true);
    expect(file.fire).toHaveLength(21);
    expect(file.parkAlerts).toEqual([]);
  });

  it("ignores a previous file that fails the schema", async () => {
    const path = tmpFile();
    const publisher = filePublisher(path);
    // a valid-looking file we then corrupt
    await runConditions({ fetchFeed: fakeFetch(), publisher, now: at("2026-11-30T00:00:00Z"), report: vi.fn() });
    writeFileSync(path, JSON.stringify({ version: 1, nonsense: true }));
    const { file } = await runConditions({ fetchFeed: fakeFetch({ "rfs.nsw.gov.au": "HTTP 503" }), publisher, now: at("2026-11-30T00:30:00Z"), report: vi.fn() });
    expect(file.fire.filter((f) => f.source === "rfs")).toEqual([]);
    expect(file.feeds.rfs.lastGoodAt).toBeUndefined();
  });
});

describe("filePublisher", () => {
  it("reads undefined when there is no file, and warns and reads undefined for a bad one", async () => {
    const path = tmpFile();
    const warn = vi.fn();
    const publisher = filePublisher(path, warn);
    expect(await publisher.read()).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    await runConditions({ fetchFeed: fakeFetch(), publisher, now: at("2026-11-30T00:00:00Z"), report: vi.fn() });
    writeFileSync(path, "not json");
    expect(await publisher.read()).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("choosePublisher", () => {
  const all = { R2_ACCOUNT_ID: "acc", R2_ACCESS_KEY_ID: "key", R2_SECRET_ACCESS_KEY: "secret", R2_BUCKET: "bucket" };
  it("all four R2 variables: R2", () => {
    expect(choosePublisher({ ...all, NODE_ENV: "production" }).where).toBe("R2 bucket bucket");
  });
  it("no R2 variables outside production: the local file", () => {
    expect(choosePublisher({}).where).toBe("local file .data/conditions/alerts.json");
    expect(choosePublisher({ R2_BUCKET: "" }).where).toBe("local file .data/conditions/alerts.json");
  });
  it("some but not all R2 variables: fails, naming the missing ones", () => {
    expect(() => choosePublisher({ R2_ACCOUNT_ID: "acc", R2_BUCKET: "bucket" })).toThrow(/R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY/);
  });
  it("production without R2: fails rather than writing to the container's disk", () => {
    expect(() => choosePublisher({ NODE_ENV: "production" })).toThrow(/production/);
  });
});

describe("r2Publisher", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("names R2's error code when a request is refused", async () => {
    vi.stubGlobal("fetch", async () => new Response("<Error><Code>SignatureDoesNotMatch</Code><Message>x</Message></Error>", { status: 403 }));
    const r2 = r2Publisher({ R2_ACCOUNT_ID: "acc", R2_ACCESS_KEY_ID: "key", R2_SECRET_ACCESS_KEY: "secret", R2_BUCKET: "bucket" }, vi.fn());
    await expect(r2.read()).rejects.toThrow("R2 read failed: HTTP 403 (SignatureDoesNotMatch)");
  });
  it("gives up on a request that hangs", async () => {
    // A request that never answers: it only ends when the signal passed to fetch aborts.
    vi.stubGlobal("fetch", (_req: Request, init?: RequestInit) =>
      new Promise((_, reject) => {
        const signal = init?.signal;
        if (!signal) return;
        if (signal.aborted) reject(signal.reason);
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
    );
    const r2 = r2Publisher({ R2_ACCOUNT_ID: "acc", R2_ACCESS_KEY_ID: "key", R2_SECRET_ACCESS_KEY: "secret", R2_BUCKET: "bucket" }, vi.fn(), 20);
    await expect(r2.read()).rejects.toThrow(/timeout|aborted/i);
    await expect(r2.write({} as Parameters<typeof r2.write>[0])).rejects.toThrow(/timeout|aborted/i);
  });
});
