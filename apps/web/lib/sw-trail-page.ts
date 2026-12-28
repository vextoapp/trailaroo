// The service worker's rule for a trail page that's kept on the phone (app/sw.ts): the live page when it comes, the
// kept one when it doesn't.

/** The kept page with when it was saved on its html tag, and `data-unlisted` if the trail is no longer on the server. */
export async function markKept(kept: Response, unlisted: boolean): Promise<Response> {
  const marks = `data-saved-at="${Number(kept.headers.get("X-Saved-At"))}"${unlisted ? " data-unlisted" : ""}`;
  return new Response((await kept.text()).replace("<html", `<html ${marks}`), { headers: kept.headers });
}

type Options = { request: Request; network: () => Promise<Response>; kept: () => Promise<Response | undefined>; timeoutMs?: number };

export async function trailPage({ request, network, kept, timeoutMs = 5000 }: Options): Promise<Response> {
  const fetched = network();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), timeoutMs); });
  const answer = await Promise.race([fetched, late]).catch(() => undefined);
  clearTimeout(timer);
  if (answer && answer.status !== 404 && answer.status < 500) return answer;
  const copy = await kept();
  if (!copy) return fetched; // whatever the network says, however late: an answer, or an error to throw
  // A link followed inside the app asks for data, not a page. When that fails, Next.js loads the page itself, and that
  // request gets the kept page.
  if (request.headers.get("RSC") === "1") return Response.error();
  return markKept(copy, answer?.status === 404);
}
