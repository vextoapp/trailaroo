import { cellCentre, type Forecast, openMeteoUrl, toForecast } from "./weather";

const FRESH_S = 3600;
/** On an upstream failure, a copy up to this old is served with its real fetch time. */
const STALE_S = 6 * 3600;

/**
 * Per-process forecast cache: one upstream call per cell per hour (116 cells × 24 = 2,784 calls a day at most),
 * shared by concurrent requests. `now` and `fetchedAt` are epoch seconds. `fetcher` gets only the Open-Meteo URL.
 */
export function createForecastCache(base: string, fetcher: (url: string) => Promise<unknown>): { get(cell: string, now: number): Promise<Forecast> } {
  const stored = new Map<string, Forecast>();
  const inFlight = new Map<string, Promise<Forecast>>();

  return {
    get(cell, now) {
      const cached = stored.get(cell);
      if (cached && now - cached.fetchedAt < FRESH_S) return Promise.resolve(cached);
      const pending = inFlight.get(cell);
      if (pending) return pending;
      const centre = cellCentre(cell);
      if (!centre) return Promise.reject(new Error(`not a weather cell: ${cell}`));

      const request = fetcher(openMeteoUrl(base, centre))
        .then((body) => {
          const forecast = toForecast(cell, body, now);
          stored.set(cell, forecast);
          return forecast;
        })
        .catch((error: unknown) => {
          if (cached && now - cached.fetchedAt <= STALE_S) return cached;
          throw error;
        })
        .finally(() => inFlight.delete(cell));
      inFlight.set(cell, request);
      return request;
    },
  };
}
