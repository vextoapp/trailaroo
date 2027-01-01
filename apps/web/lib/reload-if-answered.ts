/**
 * Loads the page afresh once the server really answers: without that, the page would be lost. Chrome can say "online"
 * while it isn't. A HEAD request skips the service worker's caches (they only answer GET). `still`: asked as the answer comes, as the person may have moved on.
 */
export async function reloadIfAnswered(still: () => boolean): Promise<void> {
  const res = await fetch(location.href, { method: "HEAD", cache: "no-store" }).catch(() => undefined);
  if (res?.ok && still()) location.reload();
}
