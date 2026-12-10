// Server error reporting (lib/sentry.ts): errors from server components, route handlers and server rendering.
import * as Sentry from "@sentry/nextjs";
import { SENTRY_DSN, sentryOptions } from "@/lib/sentry";

export function register() {
  if (SENTRY_DSN && process.env.NEXT_RUNTIME === "nodejs") Sentry.init(sentryOptions);
}

export const onRequestError = Sentry.captureRequestError;
