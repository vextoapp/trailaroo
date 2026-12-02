// The pipeline's data files, validated. Only the database import reads them: the app reads trails from the API.
import photoData from "../data/trail-photos.json";
import data from "../data/trails.json";
import { trailFileSchema, trailPhotosSchema } from "./trail";

/** trails.json (ODbL), as written by `pnpm data:trails`. */
export const trailFile = trailFileSchema.parse(data as unknown);
/** Picked Commons photos by OSM id (trail-photos.json), best first. */
export const trailPhotos = trailPhotosSchema.parse(photoData as unknown);
