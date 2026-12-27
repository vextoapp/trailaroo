import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";
import { listTrails } from "@/lib/trails";

export const revalidate = 300;

/** Every page search engines may index; pages marked noindex are left out. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { trails } = await listTrails();
  return ["/", "/explore", "/privacy", ...trails.map((trail) => `/trails/${trail.slug}`)].map((path) => ({ url: `${SITE_URL}${path}` }));
}
