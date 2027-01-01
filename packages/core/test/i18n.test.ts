import { describe, expect, it } from "vitest";
import { t } from "../src/i18n";
import enAU from "../src/messages/en-AU.json";
import enAUOffline from "../src/messages/en-AU.offline.json";
import enAUTrail from "../src/messages/en-AU.trail.json";
import { ot } from "../src/offline-i18n";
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

describe("offline message catalogue", () => {
  it("serves its own keys and the main catalogue's", () => {
    expect(ot("dl.downloadingPercent", { n: 40 })).toBe("Downloading, 40%");
    expect(ot("trail.back")).toBe(t("trail.back"));
  });
  it("shares no keys with the main catalogue", () => {
    expect(Object.keys(enAUOffline).filter((k) => k in enAU)).toEqual([]);
  });
});
