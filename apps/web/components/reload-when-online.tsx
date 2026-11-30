"use client";

import { useEffect } from "react";

/**
 * On the offline page only: once the connection is really back, reload to show the page that was asked for.
 * Checks on load too, because the "online" event can fire before this page is listening. Chrome can also
 * report "online" while still offline, so it only reloads once the server actually answers.
 */
export function ReloadWhenOnline() {
  useEffect(() => {
    // Opened directly (not as a fallback), reloading would only show this page again, forever.
    if (location.pathname === "/~offline") return;
    let left = false;
    const reloadIfBack = () => {
      if (!navigator.onLine) return;
      // A HEAD request skips the service worker's caches (they only answer GET), so it really reaches the server.
      fetch(location.href, { method: "HEAD", cache: "no-store" }).then(
        (r) => { if (r.ok && !left) location.reload(); }, // not once the person has moved on
        () => {}, // still offline: wait for the next "online"
      );
    };
    reloadIfBack();
    window.addEventListener("online", reloadIfBack);
    return () => {
      left = true;
      window.removeEventListener("online", reloadIfBack);
    };
  }, []);
  return null;
}
