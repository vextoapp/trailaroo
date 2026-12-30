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

/** Chrome's offer to install the app, which TypeScript doesn't know: other browsers have none. It can be used once. */
type InstallOffer = Event & { prompt: () => Promise<unknown> };
type OnOffer = (prompt?: () => Promise<void>) => void;

let offer: InstallOffer | undefined;
const waiting = new Set<OnOffer>();
/** Only from a tap: the browser refuses it otherwise. */
const prompt = async (): Promise<void> => {
  const made = offer;
  offer = undefined;
  await made?.prompt();
};

// The offer is made once, soon after the page loads, so it's listened for from the start (components/downloads/keeper.tsx
// brings this file in). It's kept until there's something to gain from installing: the browser's own banner is held back.
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    offer = event as InstallOffer;
    for (const fn of waiting) fn(prompt);
  });
  window.addEventListener("appinstalled", () => {
    offer = undefined;
    for (const fn of waiting) fn();
  });
}

/** Calls `fn`, now or later, once the browser offers to install the app, and with nothing once it's installed. Returns the function that stops listening. */
export function onInstallable(fn: OnOffer): () => void {
  if (offer) fn(prompt);
  waiting.add(fn);
  return () => {
    waiting.delete(fn);
  };
}
