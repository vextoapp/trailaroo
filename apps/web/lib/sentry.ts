import type { ErrorEvent } from "@sentry/nextjs";

/**
 * Sentry options shared by the browser (instrumentation-client.ts) and the server (instrumentation.ts).
 * Errors only: no tracing, Replay or logs. No IP, cookies, headers, bodies or query strings, and no
 * breadcrumbs, because clicks and URLs around an error can reveal where someone is hiking.
 * Without NEXT_PUBLIC_SENTRY_DSN (local dev, CI, forks) Sentry is never started.
 */
export const SENTRY_DSN = process.env.NEXT_PUBLIC_SENTRY_DSN || undefined;

export const sentryOptions = {
  dsn: SENTRY_DSN,
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    urlQueryParams: false,
    httpBodies: [],
    genAI: { inputs: false, outputs: false },
    stackFrameVariables: false,
  },
  beforeBreadcrumb: () => null,
  beforeSend: scrubEvent,
};

/**
 * Drops the query string and fragment from URLs, the text of SyntaxErrors (JSON.parse quotes its input), what a
 * crashed callback was called with (event details, the clicked button's label), and the timezone and language.
 */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  if (event.request) {
    if (event.request.url) event.request.url = event.request.url.split(/[?#]/)[0];
    delete event.request.query_string;
  }
  delete event.extra;
  delete event.contexts?.culture;
  for (const ex of event.exception?.values ?? []) {
    // React error boundaries add a second copy named "React ErrorBoundary SyntaxError".
    if (ex.type?.endsWith("SyntaxError")) ex.value = "SyntaxError (message removed)";
  }
  event.breadcrumbs = undefined;
  return event;
}
