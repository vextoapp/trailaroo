import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

// Private pages stay crawlable on purpose: search engines must be able to read their noindex tag.
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/" }, sitemap: `${SITE_URL}/sitemap.xml` };
}
