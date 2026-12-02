import { APP_NAME } from "@trailaroo/core";
import { toGpx } from "@trailaroo/core/exports";
import { notFound } from "next/navigation";
import { SITE_URL } from "@/lib/site";
import { getTrail, listTrails } from "@/lib/trails";

// The route as a .gpx download, built per trail at build time and revalidated from the API every 5 minutes.
export const dynamic = "force-static";
export const revalidate = 300;
export const generateStaticParams = async () => (await listTrails()).trails.map((trail) => ({ slug: trail.slug }));

export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const trail = await getTrail((await params).slug);
  if (!trail) notFound();
  return new Response(toGpx(trail, { url: `${SITE_URL}/trails/${trail.slug}`, appName: APP_NAME }), {
    headers: {
      "Content-Type": "application/gpx+xml; charset=utf-8",
      "Content-Disposition": `attachment; filename="${trail.slug}.gpx"`,
    },
  });
}
