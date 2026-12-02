// Copies shared assets from the approved mock-ups into public/, so the app and the
// mock-ups use the same icons and home photos (CLAUDE.md > Design reference).
import { cpSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const mockups = new URL("../../../docs/mockups/", import.meta.url);
const pub = new URL("../public/", import.meta.url);
cpSync(new URL("icons.svg", mockups), new URL("icons.svg", pub));

// Home page photos (Wikimedia Commons, credited in components/home-photos.ts), as WebP
// cropped to the shape they're shown in, so phones don't download pixels that get cropped away.
mkdirSync(new URL("photos/home/", pub), { recursive: true });
const src = (id) => fileURLToPath(new URL(`photos/${id}.jpg`, mockups));
const out = (name) => fileURLToPath(new URL(`photos/home/${name}.webp`, pub));
/** Centre crop of the whole photo height to `ratio` (width / height). */
async function crop(id, ratio, name, maxWidth) {
  const { width, height } = await sharp(src(id)).metadata();
  const w = Math.min(width, Math.round(height * ratio));
  await sharp(src(id)).extract({ left: Math.round((width - w) / 2), top: 0, width: w, height }).resize({ width: maxWidth, withoutEnlargement: true }).webp({ quality: 72 }).toFile(out(name));
}
// Hero: the full photo for wide screens, a 2:3 crop for phones (the hero is taller than wide there).
await sharp(src("gudgenby")).webp({ quality: 72 }).toFile(out("gudgenby"));
await crop("gudgenby", 2 / 3, "gudgenby-portrait");
// Mood tiles are 4:5: about 180 CSS px wide on phones (two columns) and up to 330 on desktop (four).
for (const id of ["wetlands-view", "mulligans-echidna", "pine-island", "ainslie-lookout"]) {
  await crop(id, 4 / 5, `${id}-320`, 320);
  await crop(id, 4 / 5, `${id}-480`, 480);
}
