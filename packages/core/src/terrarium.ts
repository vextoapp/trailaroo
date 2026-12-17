import type { Position } from "./geo";

/** The web-mercator tile holding a point at zoom `z`, and where in that tile it sits (`fx`, `fy` run 0 to 1 from its top-left). */
export function tileFor([lon, lat]: Position, z: number): { x: number; y: number; fx: number; fy: number } {
  const n = 2 ** z;
  const gx = ((lon + 180) / 360) * n;
  const s = Math.sin((lat * Math.PI) / 180);
  const gy = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
  const x = Math.floor(gx), y = Math.floor(gy);
  return { x, y, fx: gx - x, fy: gy - y };
}

/** Terrarium: metres = R * 256 + G + B / 256 - 32768. Pixels outside the tile repeat its edge. */
function pixel(pixels: Uint8Array, size: number, channels: number, px: number, py: number): number {
  const i = (Math.min(size - 1, Math.max(0, py)) * size + Math.min(size - 1, Math.max(0, px))) * channels;
  return (pixels[i] as number) * 256 + (pixels[i + 1] as number) + (pixels[i + 2] as number) / 256 - 32768;
}

/** Elevation in metres at a place in a decoded Terrarium tile (`size` x `size` pixels, `channels` bytes each), bilinearly interpolated. */
export function terrariumAt(pixels: Uint8Array, size: number, channels: number, fx: number, fy: number): number {
  const px = fx * size - 0.5, py = fy * size - 0.5;
  const x0 = Math.floor(px), y0 = Math.floor(py), dx = px - x0, dy = py - y0;
  const top = pixel(pixels, size, channels, x0, y0) * (1 - dx) + pixel(pixels, size, channels, x0 + 1, y0) * dx;
  const bottom = pixel(pixels, size, channels, x0, y0 + 1) * (1 - dx) + pixel(pixels, size, channels, x0 + 1, y0 + 1) * dx;
  return top * (1 - dy) + bottom * dy;
}
