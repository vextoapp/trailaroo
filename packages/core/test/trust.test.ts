import { describe, expect, it } from "vitest";
import { canModerate, isTrusted, publishesInstantly, trustLevel } from "../src/trust";

const base = { emailVerified: true, accountAgeDays: 30, approved: 10, upheldReports: 0 };

describe("trustLevel", () => {
  it.each([
    [{ ...base, emailVerified: false }, 0],
    [{ ...base, accountAgeDays: 6 }, 0],
    [{ ...base, approved: 2 }, 0],
    [{ ...base, accountAgeDays: 7, approved: 3 }, 1],
    [{ ...base, approved: 24 }, 1],
    [{ ...base, approved: 25 }, 2],
    [{ ...base, approved: 100, upheldReports: 1 }, 1],
  ])("%o is level %i", (input, level) => expect(trustLevel(input)).toBe(level));
});

describe("permissions", () => {
  it("New members wait for a moderator; members, stewards and staff don't", () => {
    expect(publishesInstantly(0, "member")).toBe(false);
    expect(publishesInstantly(1, "member")).toBe(true);
    expect(publishesInstantly(0, "steward")).toBe(true);
  });
  it("only Trusted members, stewards and staff confirm or clear reports", () => {
    expect(isTrusted(1, "member")).toBe(false);
    expect(isTrusted(2, "member")).toBe(true);
    expect(isTrusted(0, "staff")).toBe(true);
  });
  it("only stewards and staff moderate", () => {
    expect(canModerate("member")).toBe(false);
    expect(canModerate("steward")).toBe(true);
    expect(canModerate("staff")).toBe(true);
  });
});
