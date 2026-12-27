import { expect, test } from "@playwright/test";
import { APP_NAME } from "../../../packages/core/src/config";

// Reads the raw server HTML (no JavaScript runs), the way link previews and search engines see it.
test("Trail pages are server-rendered with a title, link previews and JSON-LD", async ({ request }) => {
  const trails = [
    { slug: "black-mountain-summit-walk-11325858", park: "Black Mountain Nature Reserve" },
    { slug: "forty-foot-falls-walking-track-659628", park: undefined },
  ];
  for (const { slug, park } of trails) {
    const html = await (await request.get(`/trails/${slug}`)).text();
    expect(html).toMatch(/<h1[^>]*>[^<]+<\/h1>/);
    expect(html).toContain(` · ${APP_NAME}</title>`);
    for (const p of ["og:title", "og:description", "og:image", "og:url"]) expect(html).toContain(`property="${p}"`);
    for (const n of ["twitter:card", "twitter:image"]) expect(html).toContain(`name="${n}"`);
    expect(html).toContain('rel="canonical"');

    const json = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)?.[1];
    expect(json).toBeDefined();
    const ld = JSON.parse(json ?? "{}");
    expect(ld["@type"]).toBe("TouristAttraction");
    expect(ld).toMatchObject({ name: expect.any(String), description: expect.any(String), url: expect.stringContaining(`/trails/${slug}`) });
    // The cover image first, then the trail's first photo when it has one.
    expect(Array.isArray(ld.image)).toBe(true);
    expect(ld.image.length).toBeGreaterThanOrEqual(1);
    expect(ld.image.length).toBeLessThanOrEqual(2);
    const [cover] = ld.image;
    expect(cover).toContain(`/trails/${slug}/cover.png`);
    if (park) expect(ld.containedInPlace).toEqual({ "@type": "Park", name: park });
    else expect(ld.containedInPlace).toBeUndefined();

    expect(html).toContain(`property="og:image" content="${cover}"`); // the same cover for previews and JSON-LD
    const img = await request.get(new URL(cover).pathname);
    expect(img.status()).toBe(200);
    expect(img.headers()["content-type"]).toBe("image/png");
  }
});

test("The New here strip is in the server HTML, so showing it never pushes the trail down", async ({ request }) => {
  const html = await (await request.get("/trails/black-mountain-summit-walk-11325858")).text();
  expect(html).toContain('class="newhere"');
});

test("robots.txt points to a sitemap that lists the public pages and no private ones", async ({ request }) => {
  expect(await (await request.get("/robots.txt")).text()).toMatch(/^Sitemap: .+\/sitemap\.xml$/m);
  const xml = await (await request.get("/sitemap.xml")).text();
  for (const path of ["/explore", "/trails/black-mountain-summit-walk-11325858"]) expect(xml).toContain(`${path}</loc>`);
  for (const path of ["/saved", "/you", "/record", "/moderation"]) expect(xml).not.toContain(`${path}</loc>`);
});
