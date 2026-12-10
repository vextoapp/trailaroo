// Lighthouse: Vexto's own cookie-free analytics (lighthouse.vexto.app). The script tag is in app/layout.tsx.
// It stores no IP addresses, cookies or personal details; never send anything a person typed, or an ID, in props.
// Tiny on purpose and without zod: it's in first-load JS on every page.

type Props = Record<string, string | number>;
type Lighthouse = { track: (name: string, props?: Props) => void; identify: (id: string, joined?: string) => void };
declare global {
  interface Window {
    lighthouse?: Lighthouse;
  }
}

/** The North Star (trail_planned) and activation (trail_saved) events, as configured in Lighthouse's apps.json. */
export type PlanVia = "drive" | "transit" | "walk" | "gpx" | "kml";
export function track(name: "trail_planned", props: { via: PlanVia }): void;
export function track(name: "trail_saved"): void;
export function track(name: string, props?: Props): void {
  window.lighthouse?.track(name, props);
}

/** Who's signed in, kept on this device so each page load can identify without asking the API. */
const MEMBER_KEY = "lighthouse-member";
type Member = { id: string; joined: string };
const isMember = (v: unknown): v is Member =>
  typeof v === "object" && v !== null && typeof (v as Member).id === "string" && typeof (v as Member).joined === "string";

function stored(): Member | undefined {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(MEMBER_KEY) ?? "null");
    return isMember(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Counts a signed-in person as one member (the script hashes the ID in the browser), so Lighthouse can show
 * member activation and who comes back. Asks the API once per sign-in; later page loads use the stored copy.
 */
// Bumped on every call, so an answer that arrives after a sign-out (or a newer sign-in) is dropped.
let generation = 0;

export async function identifyMember(signedIn: boolean): Promise<void> {
  const mine = ++generation;
  try {
    if (!signedIn) return localStorage.removeItem(MEMBER_KEY);
    let member = stored();
    if (!member) {
      const res = await fetch("/v1/me", { cache: "no-store" });
      const me: unknown = res.ok ? await res.json() : undefined;
      if (!isMember(me) || mine !== generation) return;
      member = { id: me.id, joined: me.joined };
      localStorage.setItem(MEMBER_KEY, JSON.stringify(member));
    }
    window.lighthouse?.identify(member.id, member.joined);
  } catch {
    // offline or storage blocked: this page load counts as a visitor
  }
}
