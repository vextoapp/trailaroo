import { readFileSync } from "node:fs";
import exifr from "exifr";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { MAX_BYTES, PhotoError, processPhoto } from "../src/photos/process";

const gpsJpeg = readFileSync(new URL("./fixtures/gps.jpg", import.meta.url));

describe("processPhoto", () => {
  it("makes 400, 960 and 1600 px WebP copies with no EXIF, GPS or camera data", async () => {
    expect(await exifr.gps(gpsJpeg)).toBeTruthy(); // the fixture really has GPS
    const out = await processPhoto(gpsJpeg);
    expect(out.variants.map((v) => v.width)).toEqual([400, 960, 1600]);
    for (const v of out.variants) {
      const meta = await sharp(v.webp).metadata();
      expect(meta.format).toBe("webp");
      expect(meta.exif).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
      expect(meta.iptc).toBeUndefined();
      expect(await exifr.parse(v.webp).catch(() => undefined)).toBeUndefined();
      const text = v.webp.toString("latin1");
      for (const marker of ["Exif", "GPS", "TestCam", "XMP"]) expect(text).not.toContain(marker);
    }
  });

  it("reads where and when it was taken (kept only if the uploader pins it), and its size", async () => {
    const out = await processPhoto(gpsJpeg);
    expect(out.gps?.[0]).toBeCloseTo(149.0833, 3);
    expect(out.gps?.[1]).toBeCloseTo(-35.3333, 3);
    expect(out.takenAt).toBeInstanceOf(Date);
    expect([out.width, out.height]).toEqual([1600, 1200]);
    expect(out.placeholder).toMatch(/^data:image\/webp;base64,/);
  });

  it("refuses files over 15 MB, formats other than JPEG, PNG and WebP, and non-images", async () => {
    await expect(processPhoto(new Uint8Array(MAX_BYTES + 1))).rejects.toThrow(new PhotoError("too_large"));
    const gif = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#fff" } }).gif().toBuffer();
    await expect(processPhoto(gif)).rejects.toThrow(new PhotoError("unsupported_type"));
    await expect(processPhoto(new TextEncoder().encode("not an image"))).rejects.toThrow(new PhotoError("unreadable"));
  });

  it("applies the camera's rotation before stripping it", async () => {
    const tall = await sharp({ create: { width: 300, height: 200, channels: 3, background: "#0a0" } }).withExif({ IFD0: { Orientation: "6" } }).jpeg().toBuffer();
    const rotatedFlag = await sharp(tall).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const out = await processPhoto(rotatedFlag);
    expect(out.height).toBeGreaterThan(out.width);
  });
});
