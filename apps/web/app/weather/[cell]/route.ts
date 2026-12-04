import { APP_NAME } from "@trailaroo/core";
import { cellOf } from "@trailaroo/core/weather";
import { createForecastCache } from "@trailaroo/core/weather-cache";
import { SITE_URL } from "@/lib/site";
import { listTrails } from "@/lib/trails";

// Answered per request from the in-memory cache below, so never prerendered.
export const dynamic = "force-dynamic";

/**
 * Only cells with a trail start: the browser can't make us fetch anywhere else, and the daily call count stays bounded.
 * The trail list is cached for 5 minutes; if the API can't be read, the last known cells stay in use. Undefined
 * until a list has loaded once: then "unavailable", never "unknown cell", since no cell is known yet.
 */
let knownCells: ReadonlySet<string> | undefined;
async function weatherCells(): Promise<ReadonlySet<string> | undefined> {
  try {
    knownCells = new Set((await listTrails()).trails.map((trail) => cellOf(trail.start)));
  } catch (error) {
    console.error(`weather cells: ${error instanceof Error ? error.message : String(error)}`);
  }
  return knownCells;
}

// One cache per server process. The upstream request carries only the cell centre and our app's name: no visitor data.
const cache = createForecastCache(process.env.OPEN_METEO_URL ?? "https://api.open-meteo.com", async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { "User-Agent": `${APP_NAME} (+${SITE_URL})` } });
  if (!response.ok) throw new Error(`Open-Meteo answered ${response.status}`);
  return response.json();
});

/** The forecast for a trail's weather cell (Open-Meteo, CC BY 4.0). Reads nothing from the request but the cell. */
export async function GET(_request: Request, { params }: { params: Promise<{ cell: string }> }) {
  const { cell } = await params;
  const cells = await weatherCells();
  // Never loaded (the API was down since this server started): say "unavailable" so the app keeps its last forecast.
  if (!cells) return Response.json({ error: "unavailable" }, { status: 503 });
  if (!cells.has(cell)) return Response.json({ error: "unknown-cell" }, { status: 404 });
  try {
    const forecast = await cache.get(cell, Math.floor(Date.now() / 1000));
    return Response.json(forecast, { headers: { "Cache-Control": "public, max-age=600" } });
  } catch (error) {
    // Only the cell and the upstream error: nothing from the visitor's request.
    console.error(`weather ${cell}: ${error instanceof Error ? error.message : String(error)}`);
    return Response.json({ error: "unavailable" }, { status: 502 });
  }
}
