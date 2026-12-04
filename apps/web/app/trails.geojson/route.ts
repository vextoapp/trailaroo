import { simplify } from "@trailaroo/core";
import { listTrails } from "@/lib/trails";

export const dynamic = "force-static";
export const revalidate = 300;

/** All trail lines for the Explore map. Static, so the service worker and CDN can cache it. */
export async function GET() {
  const { trails } = await listTrails();
  return Response.json({
    type: "FeatureCollection",
    features: trails.map((trail) => ({
      type: "Feature",
      properties: { slug: trail.slug, name: trail.name, family: trail.family },
      // 15 m is plenty for the overview map and keeps the file small with hundreds of trails.
      geometry: { type: "MultiLineString", coordinates: trail.lines.map((l) => simplify(l, 15)) },
    })),
  });
}
