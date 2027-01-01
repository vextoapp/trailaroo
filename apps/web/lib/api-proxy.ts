// Same-origin passthrough to the API (SPEC > Decisions > API placement): /api/* (sign-in) and /v1/* (data).
// Keeps cookies first-party and passkeys bound to this site, in browsers and the installed app.
const FORWARD = ["accept", "content-type", "cookie", "origin", "referer", "user-agent", "idempotency-key", "x-account-id", "accept-language"];
/** Hop-by-hop or recomputed headers that mustn't be copied back to the browser. */
const DROP = new Set(["connection", "keep-alive", "transfer-encoding", "content-encoding", "content-length"]);

/** The largest request body passed on (a 15 MB photo plus its form fields); anything bigger stops while it streams in. */
const MAX_BODY = 16 * 1024 * 1024;

/** Reads the body up to MAX_BODY, so nobody can make this server hold a huge upload in memory. */
async function readCapped(request: Request): Promise<Uint8Array | "too_large"> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return "too_large";
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) {
      await reader.cancel();
      return "too_large";
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    body.set(c, at);
    at += c.byteLength;
  }
  return body;
}

export async function proxyToApi(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const headers = new Headers();
  for (const name of FORWARD) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  // The client's address, for the API's rate limits: the last x-forwarded-for entry, which the edge appended.
  // Anything earlier in that header, and x-real-ip, can come from the browser and is never trusted. Locally there's none.
  const client = request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  if (client) headers.set("x-forwarded-for", client);
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : await readCapped(request);
  if (body === "too_large") return Response.json({ error: "too_large" }, { status: 413, headers: { "Cache-Control": "no-store" } });
  let upstream: Response;
  try {
    upstream = await fetch(`${process.env.API_URL || "http://localhost:3200"}${url.pathname}${url.search}`, {
      method: request.method,
      headers,
      body: body as BodyInit | undefined,
      redirect: "manual",
      cache: "no-store",
    });
  } catch {
    return Response.json({ error: "api_unreachable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const out = new Headers();
  upstream.headers.forEach((value, name) => {
    if (!DROP.has(name) && name !== "set-cookie") out.set(name, value);
  });
  for (const cookie of upstream.headers.getSetCookie()) out.append("set-cookie", cookie);
  return new Response(upstream.body, { status: upstream.status, headers: out });
}
