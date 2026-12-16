import { expect, test } from "@playwright/test";
import { startGps, walk } from "./gps";

const CANBERRA: [number, number] = [149.13, -35.28];
/** About 9 m due north at 1 m/s: ten fixes, one a second. */
const PATH: [number, number][] = [CANBERRA, [149.13, -35.28 + 9 / 111_195.08]];

test("walk() feeds the page one watchPosition fix a second of page-clock time", async ({ context, page }) => {
  await startGps(context, page, CANBERRA);
  await page.goto("/record");
  const read = async (): Promise<number[]> => JSON.parse((await page.getByTestId("fix").textContent()) || "[]");
  // Ready: the page has registered its watch (Chromium answers a new watch with the current position).
  await expect.poll(async () => (await read()).length).toBe(1);
  await page.clock.runFor(1000); // so no walked fix can share the initial fix's time
  const last = await walk(context, page, PATH, { speedMps: 1 });
  expect(last[1]).toBeCloseTo((PATH[1] as [number, number])[1], 6);
  // The initial fix plus all 10 walked ones.
  await expect.poll(async () => (await read()).length).toBe(11);
  const times = await read();
  for (let i = 1; i < times.length; i++) expect(times[i]).toBeGreaterThan(times[i - 1] as number);
});
