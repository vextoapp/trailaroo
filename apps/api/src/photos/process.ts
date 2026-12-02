import exifr from "exifr";
import sharp, { type Metadata } from "sharp";

/** Widths of the public copies, as WebP. */
export const WIDTHS = [400, 960, 1600] as const;
export type Width = (typeof WIDTHS)[number];
export const MAX_BYTES = 15 * 1024 * 1024;
const FORMATS = new Set(["jpeg", "png", "webp"]);

export class PhotoError extends Error {
  constructor(public readonly code: "unsupported_type" | "too_large" | "unreadable") {
    super(code);
  }
}

export type Processed = {
  variants: { width: Width; webp: Buffer }[];
  width: number;
  height: number;
  /** A 16 px wide WebP data URL, shown blurred while the photo loads. */
  placeholder: string;
  /** Where the photo was taken, from its GPS data, if any. Used only when the uploader pins the photo to the trail. */
  gps?: [lon: number, lat: number];
  takenAt?: Date;
};

/**
 * Turns an upload into public copies with every bit of metadata removed (GPS, camera, dates, ICC profile names):
 * sharp writes none unless asked, and we never ask. Orientation is applied first, so the pixels are upright.
 */
export async function processPhoto(bytes: Uint8Array): Promise<Processed> {
  if (bytes.byteLength > MAX_BYTES) throw new PhotoError("too_large");
  let meta: Metadata;
  try {
    meta = await sharp(bytes).metadata();
  } catch {
    throw new PhotoError("unreadable");
  }
  if (!meta.format || !FORMATS.has(meta.format)) throw new PhotoError("unsupported_type");
  const upright = () => sharp(bytes, { limitInputPixels: 60_000_000 }).rotate();
  const variants = await Promise.all(
    WIDTHS.map(async (width) => ({ width, webp: await upright().resize({ width, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer() })),
  );
  const largest = await sharp(variants[variants.length - 1]?.webp).metadata();
  const placeholder = `data:image/webp;base64,${(await upright().resize({ width: 16 }).webp({ quality: 40 }).toBuffer()).toString("base64")}`;
  const gps = await exifr.gps(bytes).catch(() => undefined);
  const exif = (await exifr.parse(bytes, ["DateTimeOriginal"]).catch(() => undefined)) as { DateTimeOriginal?: Date } | undefined;
  return {
    variants,
    width: largest.width ?? 0,
    height: largest.height ?? 0,
    placeholder,
    gps: gps && Number.isFinite(gps.longitude) && Number.isFinite(gps.latitude) ? [gps.longitude, gps.latitude] : undefined,
    takenAt: exif?.DateTimeOriginal instanceof Date && !Number.isNaN(exif.DateTimeOriginal.getTime()) ? exif.DateTimeOriginal : undefined,
  };
}

/** Storage keys: public copies by id and width; the private original keeps the upload's own format. */
export const variantKey = (id: string, width: Width) => `photos/${id}/${width}.webp`;
export const pendingKey = (id: string, width: Width) => `pending/${id}/${width}.webp`;
export const originalKey = (id: string) => `originals/${id}`;
