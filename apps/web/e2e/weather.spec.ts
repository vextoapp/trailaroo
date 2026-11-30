import { readFileSync } from "node:fs";
import { type APIRequestContext, expect, test } from "@playwright/test";
import { z } from "zod";
import { cellOf, forecastSchema } from "../../../packages/core/src/weather";
import { FIXTURE_SLUG } from "./fixtures";

/** Upstream calls the Open-Meteo stand-in has answered for one cell. */
const upstreamCount = async (request: APIRequestContext, cell: string) =>
  z.object({ count: z.number() }).parse(await (await request.get(`http://127.0.0.1:3199/count?cell=${cell}`)).json()).count;

test("unknown weather cells are refused", async ({ request }) => {
  const { trails } = z
    .object({ trails: z.array(z.object({ slug: z.string(), start: z.tuple([z.number(), z.number()]) })) })
    .parse(JSON.parse(readFileSync(new URL("../../../packages/core/data/trails.json", import.meta.url), "utf8")));
  const trail = trails.find((t) => t.slug === FIXTURE_SLUG);
  if (!trail) throw new Error(`fixture trail ${FIXTURE_SLUG} is missing`);
  const cell = cellOf(trail.start);

  // Warm the cache first (a reused local server may already have it), then check nothing below calls upstream.
  const first = await request.get(`/weather/${cell}`);
  expect(first.status()).toBe(200);
  const body = forecastSchema.parse(await first.json());
  expect(body.cell).toBe(cell);
  expect(body.days).toHaveLength(7);
  const before = await upstreamCount(request, cell);

  for (const unknown of ["0_0", "abc"]) {
    const response = await request.get(`/weather/${unknown}`);
    expect(response.status()).toBe(404);
    expect(await response.json()).toEqual({ error: "unknown-cell" });
  }
  expect(await upstreamCount(request, "0_0")).toBe(0);

  // Served from the server's cache: no second upstream call.
  const again = await request.get(`/weather/${cell}`);
  expect(again.status()).toBe(200);
  expect(again.headers()["cache-control"]).toBe("public, max-age=600");
  expect(await upstreamCount(request, cell)).toBe(before);
});
