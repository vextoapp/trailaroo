import data from "@trailaroo/core/data/places.json";
import { placeFileSchema } from "@trailaroo/core/places";

export const dynamic = "force-static";

/** The place list for unified search, checked at build time. Static, so the CDN and service worker can cache it. */
const file = placeFileSchema.parse(data as unknown);

export function GET() {
  return Response.json(file);
}
