import { APP_NAME } from "@trailaroo/core";
import { toKml } from "@trailaroo/core/exports";
import { getTrail, trails } from "@trailaroo/core/trails";
import { notFound } from "next/navigation";
import { SITE_URL } from "@/lib/site";

// The route as a .kml download, built once per trail at build time.
export const dynamic = "force-static";
export const dynamicParams = false;
export const generateStaticParams = () => trails.map((trail) => ({ slug: trail.slug }));

export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const trail = getTrail((await params).slug);
  if (!trail) notFound();
  return new Response(toKml(trail, { url: `${SITE_URL}/trails/${trail.slug}`, appName: APP_NAME }), {
    headers: {
      "Content-Type": "application/vnd.google-earth.kml+xml; charset=utf-8",
      "Content-Disposition": `attachment; filename="${trail.slug}.kml"`,
    },
  });
}
