import { describe, expect, it } from "vitest";
import type { Position } from "../src/geo";
import { matchScore, normalise, rank, type SearchItem } from "../src/search";

describe("normalise", () => {
  it.each([
    ["Bradley's Creek", "bradleys creek"],
    ["Mt. Kosciuszko  (Kunama Namadgi)", "mt kosciuszko kunama namadgi"],
    ["Ngunnawal Café", "ngunnawal cafe"],
    ["  ", ""],
  ])("%j → %j", (input, out) => expect(normalise(input)).toBe(out));
});

describe("matchScore", () => {
  it.each([
    ["black mountain", "Black Mountain", 4],
    ["Black Mountain!", "black mountain", 4],
    ["black mou", "Black Mountain Summit Walk", 3],
    ["summit black", "Black Mountain Summit Walk", 2],
    ["tidbinbila", "Tidbinbilla", 1], // one letter missing
    ["tidbnbila", "Tidbinbilla", 1], // two letters missing, 8+ letters
    ["tidbinblila", "Tidbinbilla", 1], // swapped letters count once
    ["gibraltr", "Gibraltar Peak", 1],
    ["tidbnbil", "Tidbinbilla Nature Reserve", 1], // a typo in a prefix still matches
    ["abcdefgh", "Abxycdefghijk", 1], // two letters extra inside a prefix
    ["bla", "Black Mountain", 3],
    ["blk", "Black Mountain", 0], // short words must match as typed
    ["mountian", "Black Mountain", 1],
    ["xyz", "Black Mountain", 0],
    ["blackx mountain", "Black Mountain", 1],
    ["", "Black Mountain", 0],
  ])("%j in %j → %i", (q, name, score) => expect(matchScore(q, name)).toBe(score));
});

const item = (name: string, lon: number, also?: string): SearchItem<string> => ({ name, also, at: [lon, -35.3], value: name });

describe("rank", () => {
  const from: Position = [149.1, -35.3];

  it("sorts equal matches by distance", () => {
    const out = rank("mount", [item("Mount Far", 150), item("Mount Near", 149.2)], from, 5);
    expect(out.map((r) => r.item.name)).toEqual(["Mount Near", "Mount Far"]);
    expect(out[0]?.distM).toBeLessThan(out[1]?.distM ?? 0);
  });

  it("ranks a name match above a park match of the same tier", () => {
    const out = rank("tidbinbilla", [item("Gibraltar Peak", 149.2, "Tidbinbilla Nature Reserve"), item("Tidbinbilla Peak", 150)], from, 5);
    expect(out.map((r) => r.item.name)).toEqual(["Tidbinbilla Peak", "Gibraltar Peak"]);
  });

  it("finds trails by a misspelt park name", () => {
    expect(rank("tidbinbila", [item("Gibraltar Peak", 149.2, "Tidbinbilla Nature Reserve")], from, 5)).toHaveLength(1);
  });

  it("stops at the limit and ignores an empty query", () => {
    const items = ["Mount A", "Mount B", "Mount C", "Mount D", "Mount E"].map((n, i) => item(n, 149 + i / 10));
    expect(rank("mount", items, from, 2)).toHaveLength(2);
    expect(rank("  ", items, from, 5)).toEqual([]);
  });

  it("searches 11,000 names with a typo quickly", () => {
    const words = ["mount", "creek", "falls", "lookout", "reserve", "national", "park", "track", "walk", "peak"];
    const items = Array.from({ length: 11_000 }, (_, i) => item(`${words[i % 10]} ${words[(i * 7) % 10]} ${i.toString(36)}`, 149 + (i % 100) / 100));
    rank("lokout", items, from, 3); // warm up (builds the word cache)
    // The fastest of 5 runs: other test files and packages share the CI machine's CPUs, so a single run can be
    // paused for 200 ms or more by work that isn't ours. The fastest run still shows a real slowdown.
    let best = Number.POSITIVE_INFINITY;
    let out: ReturnType<typeof rank> = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      out = rank("lokout", items, from, 3);
      best = Math.min(best, performance.now() - t0);
    }
    // About 15 ms on a laptop. The limit leaves room for slow shared CI machines and still catches a 10x slowdown.
    expect(best).toBeLessThan(150);
    expect(out).toHaveLength(3);
  });
});
