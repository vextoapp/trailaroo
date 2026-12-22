import { customType } from "drizzle-orm/pg-core";

/** PostGIS geometry in EPSG:4326. Written with ST_GeomFromGeoJSON and read with ST_AsGeoJSON, never selected as-is. */
export const geometry4326 = (kind: "MultiLineString" | "MultiLineStringZ" | "Point") =>
  customType<{ data: string; driverData: string }>({ dataType: () => `geometry(${kind}, 4326)` });
