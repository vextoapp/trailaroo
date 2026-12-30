// Whether this is the installed app or a browser. Tiny on purpose: it's in first-load JS.

/** Safari says it's the installed app in its own property, not in the standard's. */
type AppleNavigator = Navigator & { standalone?: boolean };

/**
 * A browser on an iPhone or iPad, not the app on its Home Screen: what's stored there isn't in the installed app, and
 * Safari can clear it. An iPad says it's a Mac, but no Mac has a touch screen.
 */
export function isIosBrowser(): boolean {
  if (typeof window === "undefined") return false;
  const { userAgent, maxTouchPoints, standalone } = navigator as AppleNavigator;
  const ios = /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
  return ios && !standalone && !window.matchMedia("(display-mode: standalone)").matches;
}
