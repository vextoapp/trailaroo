import { describe, expect, it } from "vitest";
import { tilesPrefix } from "./tiles";

describe("tilesPrefix", () => {
  it("ends in one slash, whatever form the tiles address takes", () => {
    const from = (tiles: string) => tilesPrefix(tiles, "https://app.example");
    expect(from("https://tiles.example")).toBe("https://tiles.example/");
    expect(from("https://cdn.example/tiles")).toBe("https://cdn.example/tiles/");
    expect(from("/tiles-dev")).toBe("https://app.example/tiles-dev/");
    expect(from("https://tiles.example/")).toBe("https://tiles.example/");
  });
});
