import { cellCentre, type Forecast, openMeteoUrl, toForecast } from "./weather";

const FRESH_S = 3600;
/** On an upstream failure, a copy up to this old is served with its real fetch time. */
const STALE_S = 6 * 3600;
/** After a failure, no new upstream call for this long (an outage or a 429 must not multiply our calls). */
const BACKOFF_S = 600;

/**
 * Per-process forecast cache: at most one upstream call per cell per hour while Open-Meteo answers (116 cells × 24 =
 * 2,784 calls a day), shared by concurrent requests, and one per cell per 10 minutes after a failure. `now` and
 * `fetchedAt` are epoch seconds. `fetcher` gets only the Open-Meteo URL.
 */
export function createForecastCache(base: string, fetcher: (url: string) => Promise<unknown>): { get(cell: string, now: number): Promise<Forecast> } {
  const stored = new Map<string, Forecast>();
  const inFlight = new Map<string, Promise<Forecast>>();
  const failed = new Map<string, { at: number; error: unknown }>();

  return {
    get(cell, now) {
      const cached = stored.get(cell);
      if (cached && now - cached.fetchedAt < FRESH_S) return Promise.resolve(cached);
      const pending = inFlight.get(cell);
      if (pending) return pending;
      const usable = cached && now - cached.fetchedAt <= STALE_S ? cached : undefined;
      const failure = failed.get(cell);
      if (failure && now - failure.at < BACKOFF_S) return usable ? Promise.resolve(usable) : Promise.reject(failure.error);
      const centre = cellCentre(cell);
      if (!centre) return Promise.reject(new Error(`not a weather cell: ${cell}`));

      const request = fetcher(openMeteoUrl(base, centre))
        .then((body) => {
          const forecast = toForecast(cell, body, now);
          stored.set(cell, forecast);
          failed.delete(cell);
          return forecast;
        })
        .catch((error: unknown) => {
          failed.set(cell, { at: now, error });
          if (usable) return usable;
          throw error;
        })
        .finally(() => inFlight.delete(cell));
      inFlight.set(cell, request);
      return request;
    },
  };
}
