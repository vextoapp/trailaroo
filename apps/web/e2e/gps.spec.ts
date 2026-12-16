import { expect, test } from "@playwright/test";
import { startGps, walk } from "./gps";

const CANBERRA: [number, number] = [149.13, -35.28];
/** About 100 m due north, walked at 1 m/s: a fix a second for 100 seconds. */
const PATH: [number, number][] = [CANBERRA, [149.13, -35.28 + 100 / 111_195.08]];

// 100 fixes of page-clock time: slow when the whole suite runs at once.
test.setTimeout(90_000);
test("walk() feeds the record screen one watchPosition fix a second of page-clock time", async ({ context, page }) => {
  await startGps(context, page, CANBERRA);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  const distance = page.locator(".stat", { hasText: "distance" }).locator(".value");
  // Recording, and no fix has moved it yet.
  await expect(distance).toHaveText("0 m");
  const last = await walk(context, page, PATH, { speedMps: 1 });
  expect(last[1]).toBeCloseTo((PATH[1] as [number, number])[1], 6);
  // Every fix reached the recorder: the distance it kept is the whole 100 m walked (stats refresh every 5 s of page time).
  await expect(distance).toHaveText("100 m");
});
