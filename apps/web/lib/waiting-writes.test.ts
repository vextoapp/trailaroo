import { describe, expect, it } from "vitest";
import { MAX_AGE_MS, type OutboxEntry } from "./outbox";
import { waitingWrites, writeKind } from "./waiting-writes";

const NOW = 1_800_000_000_000;
const EPOCH = `${NOW - 1000}-now`;
const entry = (key: string, extra: Partial<OutboxEntry> = {}): OutboxEntry => ({ key, method: "POST", path: "/v1/trails/x/reviews", createdAt: NOW, attempts: 0, state: "queued", ...extra });
const seen = (entries: OutboxEntry[], me: string | undefined) => {
  const w = waitingWrites(entries, me, EPOCH, NOW);
  return { others: w.others, unclaimed: w.unclaimed.map((e) => e.key), expired: w.expired.map((e) => e.key) };
};
const none = { others: 0, unclaimed: [], expired: [] };

describe("what the You page says about waiting writes", () => {
  it("says nothing about your own that just wait for signal", () => {
    expect(seen([entry("a", { owner: "me" }), entry("b", { session: EPOCH }), entry("c")], "me")).toEqual(none);
  });
  it("only counts another account's, and stops after 6 days", () => {
    expect(seen([entry("a", { owner: "other" }), entry("b", { owner: "other", createdAt: NOW - MAX_AGE_MS - 1 })], "me")).toEqual({ ...none, others: 1 });
  });
  it("asks about ones from a session nobody was named for", () => {
    expect(seen([entry("a", { session: "earlier" }), entry("b", { createdAt: NOW - 5000 }), entry("c", { session: "earlier", state: "expired" })], "me")).toEqual({ ...none, unclaimed: ["a", "b", "c"] });
  });
  it("asks about an old request to delete an account, even one made in this sign-in", () => {
    const old = { method: "DELETE", path: "/v1/me" } as const;
    expect(seen([entry("a", old), entry("b", { ...old, session: EPOCH })], "me")).toEqual({ ...none, unclaimed: ["a"] });
  });
  it("lists your own that waited too long, never another account's", () => {
    expect(seen([entry("a", { owner: "me", state: "expired" }), entry("b", { owner: "other", state: "expired", createdAt: NOW - MAX_AGE_MS - 1 })], "me")).toEqual({ ...none, expired: ["a"] });
  });
  it("signed out, only counts what waits", () => {
    expect(seen([entry("a", { owner: "other" }), entry("b", { session: "earlier" })], undefined)).toEqual({ ...none, others: 2 });
  });
  it("counts everything that waits when this browser can't tell who is signed in", () => {
    const w = waitingWrites([entry("a", { session: EPOCH }), entry("b", { owner: "me" })], undefined, undefined, NOW);
    expect(w).toEqual({ ...none, others: 2 });
  });
  it("leaves recordings to the logbook", () => {
    expect(seen([entry("a", { path: "/v1/activities/h/points", owner: "other" })], "me")).toEqual(none);
  });
  it("names each kind", () => {
    const kind = (method: OutboxEntry["method"], path: string) => writeKind(entry("k", { method, path }));
    expect(kind("POST", "/v1/trails/x/reviews")).toBe("review");
    expect(kind("PATCH", "/v1/photos/p")).toBe("photo");
    expect(kind("PUT", "/v1/me/favourites/x")).toBe("list");
    expect(kind("PUT", "/v1/lists/l/items/x")).toBe("list");
    expect(kind("POST", "/v1/trails/x/conditions")).toBe("report");
    expect(kind("DELETE", "/v1/me")).toBe("deleteAccount");
    expect(kind("PATCH", "/v1/me")).toBe("other");
  });
});
