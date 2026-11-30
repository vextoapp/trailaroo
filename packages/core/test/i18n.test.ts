import { describe, expect, it } from "vitest";
import { t } from "../src/i18n";
import enAU from "../src/messages/en-AU.json";
import enAUTrail from "../src/messages/en-AU.trail.json";
import { tt } from "../src/trail-i18n";

describe("trail message catalogue", () => {
  it("serves trail-only keys", () => {
    expect(tt("trail.share")).toBe("Share");
  });
  it("still serves main-catalogue keys", () => {
    expect(tt("trail.back")).toBe(t("trail.back"));
  });
  it("shares no keys with the main catalogue", () => {
    const shared = Object.keys(enAUTrail).filter((k) => k in enAU);
    expect(shared).toEqual([]);
  });
});
