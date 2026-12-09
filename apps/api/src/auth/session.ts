import { createMiddleware } from "hono/factory";
import type { Auth } from "./auth";

export type SessionUser = { id: string; name: string; email: string; image: string | null; handle: string; trustLevel: number; role: "member" | "steward" | "staff"; joined: string };
export type AppEnv = { Variables: { user: SessionUser | null } };

/** Reads the session cookie on every request. A deleted account counts as signed out. */
export const sessionMiddleware = (auth: Auth) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const found = await auth.api.getSession({ headers: c.req.raw.headers });
    const u = found?.user;
    if (!u || u.deletedAt || u.bannedAt) c.set("user", null);
    else c.set("user", { id: u.id, name: u.name, email: u.email, image: u.image ?? null, handle: u.handle as string, trustLevel: Number(u.trustLevel ?? 0), role: (u.role ?? "member") as SessionUser["role"], joined: new Date(u.createdAt).toISOString().slice(0, 10) });
    await next();
  });

/** 401 unless someone is signed in. */
export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  if (!c.get("user")) return c.json({ error: "sign_in_required" }, 401);
  await next();
});
