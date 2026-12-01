import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { FIXTURE_SLUG } from "./fixtures";

// Map tiles from tiles.trailaroo.com fail from localhost (the bucket only allows our domains): the flyover must still
// work, flat. The service worker is blocked so requests are seen as they happen.
test.use({ serviceWorkers: "block" });

const fixtureUrl = `/trails/${FIXTURE_SLUG}`;
const trailMap = (page: Page) => page.locator(".trail-map .map-canvas");
const flyButton = (page: Page) => page.getByRole("button", { name: "3D flyover", exact: true });
const status = (page: Page) => page.locator(".trail-map").getByRole("status");
const bar = (page: Page) => page.locator(".fly-bar");
/** The readout's distance done, in metres ("350 m of 1.7 km" -> 350, "1.2 km of …" -> 1200). */
async function doneM(page: Page): Promise<number> {
  const text = (await bar(page).locator(".readout").textContent()) ?? "";
  const m = text.match(/^([\d.,]+)\s*(k?m) of/);
  if (!m) throw new Error(`readout: ${text}`);
  return Number((m[1] ?? "").replace(/,/g, "")) * (m[2] === "km" ? 1000 : 1);
}

async function startFlyover(page: Page) {
  await page.goto(fixtureUrl);
  await flyButton(page).click();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "playing");
}

test("flyover plays and stops", async ({ page }) => {
  await startFlyover(page);
  await expect(status(page)).toHaveText("Flyover playing.");
  for (const name of ["Pause", "Stop"]) await expect(bar(page).getByRole("button", { name, exact: true })).toBeVisible();
  await expect(bar(page).getByRole("link", { name: "Route in words", exact: true })).toBeVisible();
  await expect(bar(page)).toContainText(/ of /);
  await bar(page).getByRole("button", { name: "Pause", exact: true }).click();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "paused");
  await expect(status(page)).toHaveText("Flyover paused.");
  await bar(page).getByRole("button", { name: "Stop", exact: true }).click();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "off");
  await expect(bar(page)).toHaveCount(0);
  await expect(flyButton(page)).toBeFocused();
});

test("Escape stops the flyover and returns focus", async ({ page }) => {
  await startFlyover(page);
  await page.keyboard.press("Escape");
  await expect(trailMap(page)).toHaveAttribute("data-tour", "off");
  await expect(flyButton(page)).toBeFocused();
});

test("dragging the map pauses the flyover", async ({ page }) => {
  await startFlyover(page);
  await page.waitForTimeout(1500); // let it get some way along
  await trailMap(page).scrollIntoViewIfNeeded();
  const box = await trailMap(page).boundingBox();
  if (!box) throw new Error("no map");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 4; // clear of the bar, which covers the foot of the map from 480 px
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y + 30, { steps: 8 });
  await page.mouse.up();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "paused");
  const paused = await doneM(page);
  expect(paused).toBeGreaterThan(0);
  // Play publishes the distance at once (then every 250 ms): read it straight away, before the loop can catch up.
  await bar(page).getByRole("button", { name: "Play", exact: true }).click();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "playing");
  expect(await doneM(page)).toBeGreaterThanOrEqual(paused);
});

test("the flyover button hides while offline", async ({ page, context }) => {
  await page.goto(fixtureUrl);
  await expect(flyButton(page)).toBeVisible(); // the map has loaded
  await context.setOffline(true);
  await expect(flyButton(page)).toHaveCount(0);
  await context.setOffline(false);
  await expect(flyButton(page)).toBeVisible();
});

test("a theme change stops the flyover", async ({ page }) => {
  await startFlyover(page);
  await page.getByRole("button", { name: /^Switch to (light|dark) theme$/ }).click();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "off");
  await expect(bar(page)).toHaveCount(0);
});

test("reduced motion shows a still 3D view", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(fixtureUrl);
  await flyButton(page).click();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "still");
  await expect(bar(page)).toContainText("Reduced motion is on, so this is a still 3D view of the route.");
  await expect(bar(page).getByRole("button", { name: "Pause", exact: true })).toHaveCount(0);
  await expect(bar(page).getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await expect(bar(page).getByRole("link", { name: "Route in words", exact: true })).toBeVisible();
  await expect(trailMap(page)).toHaveAttribute("data-center", /,/);
  const center = await trailMap(page).getAttribute("data-center");
  await page.waitForTimeout(1000);
  await expect(trailMap(page)).toHaveAttribute("data-center", center ?? "");
});

test("Route in words opens the text version", async ({ page }) => {
  await startFlyover(page);
  await bar(page).getByRole("link", { name: "Route in words", exact: true }).click();
  const details = page.locator("details#route-words");
  await expect(details).toHaveAttribute("open", "");
  await expect(details.locator("summary")).toBeFocused();
});

test("the flyover code loads only on tap", async ({ page }) => {
  const scripts: string[] = [];
  page.on("request", (r) => { if (r.resourceType() === "script" && r.url().startsWith("http")) scripts.push(r.url()); });
  await page.goto(fixtureUrl);
  await expect(flyButton(page)).toBeVisible();
  await page.waitForLoadState("networkidle");
  const before = [...scripts];
  // The flyover chunk registers its export by name ("startFlyover" in quotes); the map chunk only reads it after the import.
  for (const url of before) expect(await (await page.request.get(url)).text(), url).not.toContain('"startFlyover"');
  await flyButton(page).click();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "playing");
  expect(scripts.length).toBeGreaterThan(before.length);
});

test("the flyover bar has no serious accessibility violations", async ({ page }) => {
  await startFlyover(page);
  await bar(page).getByRole("button", { name: "Pause", exact: true }).click();
  const violations = (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(violations).toEqual([]);
});
