import exifr from "exifr";
import sharp, { type Metadata } from "sharp";

/** Widths of the public copies, as WebP. */
export const WIDTHS = [400, 960, 1600] as const;
export type Width = (typeof WIDTHS)[number];
export const MAX_BYTES = 15 * 1024 * 1024;
/** Larger images are refused before decoding, so one upload can't take the server's memory (a 40 MP PNG is ~160 MB raw). */
export const MAX_PIXELS = 40_000_000;
const FORMATS = new Set(["jpeg", "png", "webp"]);

export class PhotoError extends Error {
  constructor(public readonly code: "unsupported_type" | "too_large" | "too_many_pixels" | "unreadable") {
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
  if ((meta.width ?? 0) * (meta.height ?? 0) > MAX_PIXELS) throw new PhotoError("too_many_pixels");
  // Decode the upload once, into the largest copy; the smaller ones are made from that, one at a time.
  const largestWebp = await sharp(bytes, { limitInputPixels: MAX_PIXELS }).rotate().resize({ width: 1600, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
  const variants: Processed["variants"] = [];
  for (const width of WIDTHS) {
    variants.push({ width, webp: width === 1600 ? largestWebp : await sharp(largestWebp).resize({ width, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer() });
  }
  const largest = await sharp(largestWebp).metadata();
  const placeholder = `data:image/webp;base64,${(await sharp(largestWebp).resize({ width: 16 }).webp({ quality: 40 }).toBuffer()).toString("base64")}`;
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
