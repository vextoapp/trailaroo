import type { FeedId } from "@trailaroo/core";

/** Sentry is optional: with no DSN every method here does nothing, and nothing from @sentry/node is even loaded. */
export type Monitor = {
  enabled: boolean;
  report(feed: FeedId, err: Error): void;
  /** The run itself failed (the previous file could not be read, or the new one could not be written). */
  fail(err: Error): void;
  warn(message: string): void;
  /** Starts the cron check-in; call the result with the outcome. */
  checkIn(): (status: "ok" | "error") => void;
  /** Sends anything still queued. Call before exiting. */
  flush(): Promise<void>;
};

const SLUG = "conditions";
const monitorConfig = {
  schedule: { type: "crontab" as const, value: "0,25,50 * * * *" },
  checkinMargin: 10,
  maxRuntime: 5,
  timezone: "Australia/Sydney",
};

const off: Monitor = {
  enabled: false,
  report() {},
  fail() {},
  warn() {},
  checkIn: () => () => {},
  async flush() {},
};

/** Monitoring never stops a run: if Sentry can't be loaded or started, say so and carry on without it. `load` is injectable for tests. */
export async function startMonitor(dsn: string | undefined, load: () => Promise<typeof import("@sentry/node")> = () => import("@sentry/node")): Promise<Monitor> {
  if (!dsn) return off;
  try {
    return await sentryMonitor(dsn, await load());
  } catch (err) {
    console.warn(`monitoring is off: ${err instanceof Error ? err.message : String(err)}`);
    return off;
  }
}

function sentryMonitor(dsn: string, Sentry: typeof import("@sentry/node")): Monitor {
  Sentry.init({ dsn, tracesSampleRate: 0 });
  return {
    enabled: true,
    report(feed, err) {
      Sentry.withScope((scope) => {
        scope.setTag("feed", feed);
        scope.setFingerprint(["conditions-feed", feed]);
        Sentry.captureException(err);
      });
    },
    fail(err) {
      Sentry.withScope((scope) => {
        scope.setTag("stage", "publish");
        scope.setFingerprint(["conditions-run"]);
        Sentry.captureException(err);
      });
    },
    warn(message) {
      Sentry.captureMessage(message, "warning");
    },
    checkIn() {
      const started = Date.now();
      const checkInId = Sentry.captureCheckIn({ monitorSlug: SLUG, status: "in_progress" }, monitorConfig);
      return (status) => {
        Sentry.captureCheckIn({ checkInId, monitorSlug: SLUG, status, duration: (Date.now() - started) / 1000 }, monitorConfig);
      };
    },
    async flush() {
      await Sentry.flush(5000);
    },
  };
}
