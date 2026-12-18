import { describe, expect, it } from "vitest";
import { terrariumAt, tileFor } from "../src/terrarium";

/** Terrarium bytes for a height in metres. */
const encode = (m: number) => {
  const v = m + 32768, whole = Math.floor(v);
  return [Math.floor(whole / 256), whole % 256, Math.round((v - whole) * 256)];
};

describe("terrariumAt", () => {
  it("is the average of the four pixels at the centre of a 2x2 tile", () => {
    const pixels = Uint8Array.from([100, 200, 300, 400].flatMap(encode));
    expect(terrariumAt(pixels, 2, 3, 0.5, 0.5)).toBeCloseTo(250, 5);
  });

  it("is exact at a pixel centre and clamps at the tile edge", () => {
    const pixels = Uint8Array.from([100, 200, 300, 400].flatMap((m) => [...encode(m), 255]));
    expect(terrariumAt(pixels, 2, 4, 0.25, 0.25)).toBeCloseTo(100, 5);
    expect(terrariumAt(pixels, 2, 4, 0, 1)).toBeCloseTo(300, 5);
  });
});

describe("tileFor", () => {
  it("finds Canberra's zoom-12 tile and the place inside it", () => {
    const t = tileFor([149.13, -35.2809], 12);
    // The pipeline's original formula, written out longhand.
    const gx = ((149.13 + 180) / 360) * 4096;
    const s = Math.sin((-35.2809 * Math.PI) / 180);
    const gy = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 4096;
    expect({ x: t.x, y: t.y }).toEqual({ x: 3744, y: 2477 });
    expect(t.x + t.fx).toBeCloseTo(gx, 9);
    expect(t.y + t.fy).toBeCloseTo(gy, 9);
  });
});
