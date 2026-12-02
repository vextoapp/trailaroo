import { eq, user } from "@trailaroo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browser, signIn, testApi } from "./helpers";

let api: Awaited<ReturnType<typeof testApi>>;
beforeAll(async () => {
  api = await testApi({ STAFF_EMAILS: "Boss@Example.com" });
}, 60_000);
afterAll(() => api.database.close());

const requestCode = (email: string, ip = "198.51.100.7") =>
  api.app.request("/v1/auth/email", { method: "POST", headers: browser({ "x-forwarded-for": ip }), body: JSON.stringify({ email }) });
const verify = (email: string, otp: string | undefined) =>
  api.app.request("/api/auth/sign-in/email-otp", { method: "POST", headers: browser(), body: JSON.stringify({ email, otp }) });

describe("email sign-in", () => {
  it("sends one email with both a 6-digit code and a magic link", async () => {
    expect((await requestCode("alex@example.com")).status).toBe(204);
    const sent = api.emails.at(-1);
    expect(sent?.to).toBe("alex@example.com");
    expect(sent?.code).toMatch(/^\d{6}$/);
    expect(sent?.url).toMatch(/^http:\/\/localhost:3000\/api\/auth\/magic-link\/verify\?token=/);
  });

  it("signs in with the code, sets an HttpOnly session cookie and creates the account with a handle", async () => {
    const res = await verify("alex@example.com", api.emails.at(-1)?.code);
    expect(res.status).toBe(200);
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith("ta.session_token="));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    const me = await api.app.request("/v1/me", { headers: { cookie: cookie?.split(";")[0] ?? "" } });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ name: "alex", handle: "alex", trustLevel: 0, role: "member" });
  });

  it("refuses a used code, and a wrong code three times spends the code", async () => {
    expect((await verify("alex@example.com", api.emails.at(-1)?.code)).status).not.toBe(200);
    await requestCode("sam@example.com");
    const good = api.emails.at(-1)?.code ?? "";
    const wrong = good === "000000" ? "111111" : "000000";
    for (let i = 0; i < 3; i++) expect((await verify("sam@example.com", wrong)).status).not.toBe(200);
    expect((await verify("sam@example.com", good)).status).not.toBe(200);
  });

  it("refuses an expired code", async () => {
    await requestCode("late@example.com");
    const code = api.emails.at(-1)?.code;
    const realNow = Date.now;
    Date.now = () => realNow() + 11 * 60_000;
    try {
      expect((await verify("late@example.com", code)).status).not.toBe(200);
    } finally {
      Date.now = realNow;
    }
  });

  it("limits code requests: 3 per address and 10 per network in 10 minutes", async () => {
    for (let i = 0; i < 3; i++) expect((await requestCode("busy@example.com", "192.0.2.1")).status).toBe(204);
    expect((await requestCode("busy@example.com", "192.0.2.2")).status).toBe(429);
    for (let i = 0; i < 10; i++) await requestCode(`n${i}@example.com`, "192.0.2.9");
    expect((await requestCode("fresh@example.com", "192.0.2.9")).status).toBe(429);
  });

  it("gives staff emails the staff role, matching case-insensitively", async () => {
    const cookie = await signIn(api, "boss@example.com", "203.0.113.50");
    expect(await (await api.app.request("/v1/me", { headers: { cookie } })).json()).toMatchObject({ role: "staff" });
  });

  it("makes handles unique", async () => {
    await signIn(api, "alex@other.example", "203.0.113.51");
    const rows = await api.database.db.select({ handle: user.handle }).from(user).where(eq(user.email, "alex@other.example"));
    expect(rows[0]?.handle).toMatch(/^alex\d+$/);
  });
});

describe("sessions", () => {
  it("answers 401 to /v1/me without a session", async () => {
    expect((await api.app.request("/v1/me")).status).toBe(401);
  });

  it("treats a deleted account as signed out", async () => {
    const cookie = await signIn(api, "gone@example.com", "203.0.113.52");
    await api.database.db.update(user).set({ deletedAt: new Date() }).where(eq(user.email, "gone@example.com"));
    expect((await api.app.request("/v1/me", { headers: { cookie } })).status).toBe(401);
  });

  it("rejects a signed-in request from another site (CSRF)", async () => {
    const cookie = await signIn(api, "csrf@example.com", "203.0.113.53");
    const res = await api.app.request("/api/auth/sign-out", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example", cookie }, body: "{}" });
    expect(res.status).toBe(403);
    expect((await api.app.request("/v1/me", { headers: { cookie } })).status).toBe(200);
  });
});
