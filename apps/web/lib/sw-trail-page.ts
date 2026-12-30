// The service worker's rule for a trail page that's kept on the phone (app/sw.ts): the live page when all of it
// comes, the kept one when it doesn't.

/** The kept page with when it was saved on its html tag, and `data-unlisted` if the trail is no longer on the server. */
export async function markKept(kept: Response, unlisted: boolean): Promise<Response> {
  const marks = `data-saved-at="${Number(kept.headers.get("X-Saved-At"))}"${unlisted ? " data-unlisted" : ""}`;
  return new Response((await kept.text()).replace("<html", `<html ${marks}`), { headers: kept.headers });
}

type Options = { request: Request; network: () => Promise<Response>; kept: () => Promise<Response | undefined>; timeoutMs?: number };

/** How long the network gets before a kept page is used. A followed link gets less: the page load after it waits too. */
const PAGE_WAIT_MS = 5000;
const LINK_WAIT_MS = 2000;

export async function trailPage({ request, network, kept, timeoutMs }: Options): Promise<Response> {
  const link = request.headers.get("RSC") === "1";
  const fetched = network();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), timeoutMs ?? (link ? LINK_WAIT_MS : PAGE_WAIT_MS)); });
  const answer = await Promise.race([fetched, late]).catch(() => undefined);
  const copy = await kept().catch(() => undefined); // one that can't be read never costs the live page
  if (answer && answer.status !== 404 && answer.status < 500) {
    // With a kept page to fall back on, a page counts only once all of it is here: weak signal can stop it partway.
    const whole = link || !copy || !answer.ok || (await Promise.race([answer.clone().arrayBuffer(), late]).catch(() => undefined));
    if (whole) {
      clearTimeout(timer);
      return answer;
    }
  }
  clearTimeout(timer);
  if (!copy) return fetched; // whatever the network says, however late: an answer, or an error to throw
  // A link followed inside the app asks for data, not a page. When that fails, Next.js loads the page itself, and that
  // request gets the kept page.
  if (link) return Response.error();
  return markKept(copy, answer?.status === 404);
}
