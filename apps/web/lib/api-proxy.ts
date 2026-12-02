// Same-origin passthrough to the API (SPEC > Decisions > API placement): /api/* (sign-in) and /v1/* (data).
// Keeps cookies first-party and passkeys bound to this site, in browsers and the installed app.
const FORWARD = ["accept", "content-type", "cookie", "origin", "referer", "user-agent", "idempotency-key", "accept-language"];
/** Hop-by-hop or recomputed headers that mustn't be copied back to the browser. */
const DROP = new Set(["connection", "keep-alive", "transfer-encoding", "content-encoding", "content-length"]);

export async function proxyToApi(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const headers = new Headers();
  for (const name of FORWARD) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  // The client's address, for the API's rate limits: the one the edge saw (x-real-ip, else the last x-forwarded-for
  // entry, which the edge appended). The browser's own x-forwarded-for entries are never trusted. Locally there's none.
  const client = request.headers.get("x-real-ip")?.trim() || request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  if (client) headers.set("x-forwarded-for", client);
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  let upstream: Response;
  try {
    upstream = await fetch(`${process.env.API_URL || "http://localhost:3200"}${url.pathname}${url.search}`, {
      method: request.method,
      headers,
      body: hasBody ? await request.arrayBuffer() : undefined,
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
