import { describe, expect, it } from "vitest";
import { descriptionsFrom } from "../src/wikidata";

describe("descriptionsFrom", () => {
  it("maps each entity to its English description, capitalised", () => {
    const body = {
      success: 1,
      entities: {
        Q804222: { id: "Q804222", descriptions: { en: { language: "en", value: "mountain in Canberra, Australia" } } },
        Q178167: { id: "Q178167", descriptions: { en: { language: "en", value: "Highest mountain in mainland Australia" } } },
      },
    };
    expect(descriptionsFrom(body)).toEqual(new Map([["Q804222", "Mountain in Canberra, Australia"], ["Q178167", "Highest mountain in mainland Australia"]]));
  });
  it("leaves out an entity with no English description", () => {
    expect(descriptionsFrom({ entities: { Q1: { id: "Q1", descriptions: { de: { language: "de", value: "Berg" } } } } })).toEqual(new Map());
  });
  it("leaves out a missing entity", () => expect(descriptionsFrom({ entities: { Q2: { id: "Q2", missing: "" } } })).toEqual(new Map()));
  it("shortens a long description at a word, with an ellipsis", () => {
    const value = "word ".repeat(60).trim();
    const d = descriptionsFrom({ entities: { Q3: { id: "Q3", descriptions: { en: { language: "en", value } } } } }).get("Q3") ?? "";
    expect(d.length).toBeLessThanOrEqual(160);
    expect(d.endsWith("…")).toBe(true);
    expect(d).not.toContain(" …");
  });
  it("throws on a body it doesn't recognise", () => expect(() => descriptionsFrom({ error: { code: "x", info: "y" } })).toThrow());
});

describe("descriptionsFrom (redirects)", () => {
  it("keeps a redirected item's description under the Q-id that was asked for", () => {
    const body = { entities: { Q100: { id: "Q200", descriptions: { en: { language: "en", value: "lake in New South Wales" } } } } };
    expect(descriptionsFrom(body)).toEqual(new Map([["Q100", "Lake in New South Wales"]]));
  });
});
