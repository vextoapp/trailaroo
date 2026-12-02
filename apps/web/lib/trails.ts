// Server only: trails come from the API (Postgres), revalidated every 5 minutes (SPEC > M3 Community).
import { distanceM, HOME_AREA, type Position } from "@trailaroo/core";
import { type ApiTrail, apiTrailListSchema, apiTrailSchema } from "@trailaroo/core/api";

export type { ApiTrail } from "@trailaroo/core/api";

/** Read when called, not at build: the build talks to its own local API, the running site to the real one. */
const apiUrl = () => process.env.API_URL || "http://localhost:3200";
const REVALIDATE_S = 300;
const home: Position = [HOME_AREA.lon, HOME_AREA.lat];

/**
 * Every published trail, closest to the home area first. Throws when the API can't be read: a build then fails
 * rather than shipping an empty site, and a running page keeps serving its last good copy.
 */
export async function listTrails(): Promise<{ importedAt: string; trails: ApiTrail[] }> {
  const res = await fetch(`${apiUrl()}/v1/trails`, { next: { revalidate: REVALIDATE_S, tags: ["trails"] } });
  if (!res.ok) throw new Error(`API /v1/trails answered ${res.status}`);
  const body = apiTrailListSchema.parse(await res.json());
  return { importedAt: body.importedAt, trails: body.trails.sort((a, b) => distanceM(home, a.start) - distanceM(home, b.start)) };
}

/** One trail, or undefined when the API says there's no such published trail. */
export async function getTrail(slug: string): Promise<ApiTrail | undefined> {
  // The API refuses other slugs with 400; for the page they simply don't exist.
  if (!/^[a-z0-9-]+$/.test(slug)) return undefined;
  const res = await fetch(`${apiUrl()}/v1/trails/${encodeURIComponent(slug)}`, { next: { revalidate: REVALIDATE_S, tags: ["trails", `trail:${slug}`] } });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`API /v1/trails/${slug} answered ${res.status}`);
  return apiTrailSchema.parse(await res.json());
}
