import { describe, expect, it } from "vitest";
import { formatAgo } from "../src/ago";

describe("formatAgo", () => {
  it("says minutes, at least one", () => {
    expect(formatAgo(0)).toBe("1 minute ago");
    expect(formatAgo(5 * 60)).toBe("5 minutes ago");
  });
  it("says hours from an hour to two days", () => {
    expect(formatAgo(60 * 60)).toBe("1 hour ago");
    expect(formatAgo(2 * 3600)).toBe("2 hours ago");
    expect(formatAgo(47 * 3600)).toBe("47 hours ago");
  });
  it("says days from two days", () => {
    expect(formatAgo(3 * 86_400)).toBe("3 days ago");
  });
  it("takes a locale", () => {
    expect(formatAgo(2 * 3600, "en-US")).toBe("2 hours ago");
  });
});
