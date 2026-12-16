import { expect, test } from "@playwright/test";
import { startGps, walk } from "./gps";

const CANBERRA: [number, number] = [149.13, -35.28];
/** About 9 m due north at 1 m/s: ten fixes, one a second. */
const PATH: [number, number][] = [CANBERRA, [149.13, -35.28 + 9 / 111_195.08]];

test("walk() feeds the page one watchPosition fix a second of page-clock time", async ({ context, page }) => {
  await startGps(context, page, CANBERRA);
  await page.goto("/record");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const last = await walk(context, page, PATH, { speedMps: 1 });
  expect(last[1]).toBeCloseTo((PATH[1] as [number, number])[1], 6);
  const read = async (): Promise<number[]> => JSON.parse((await page.getByTestId("fix").textContent()) || "[]");
  await expect.poll(async () => (await read()).length).toBeGreaterThanOrEqual(10);
  const times = await read();
  for (let i = 1; i < times.length; i++) expect(times[i]).toBeGreaterThan(times[i - 1] as number);
});
