import * as Sentry from "@sentry/node";

/** Removes anything personal an error message can carry: query values, emails, link tokens and rejected input. */
function scrubMessage(type: string | undefined, message: string): string {
  if (type === "SyntaxError") return "SyntaxError (message removed)"; // JSON.parse quotes the text it was given
  return message
    .replace(/\nparams: [\s\S]*$/, "") // Drizzle lists every query value: emails, names, sign-in tokens
    .replace(/(invalid input \S+ for \D+?: )"[\s\S]*$/, "$1[removed]") // Postgres quotes the bad value
    .replace(/(https?:\/\/[^\s?#"]+)[?#][^\s"]*/g, "$1")
    .replace(/[^\s@"'<>(),:]{1,64}@[^\s@"'<>(),:]+/g, "[email]");
}

export function scrubEvent(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
  for (const ex of event.exception?.values ?? []) if (ex.value) ex.value = scrubMessage(ex.type, ex.value);
  delete event.request;
  delete event.user;
  delete event.breadcrumbs;
  return event;
}

/**
 * Error reports only, and only when there is a DSN. The integrations are a short allow-list, not Sentry's defaults:
 * none of them reads requests, console output or variables, because those hold emails, sessions and locations.
 */
export function startSentry(dsn: string | undefined, service: "api" | "sweeps" | "summaries", transport?: Sentry.NodeOptions["transport"]): void {
  if (!dsn) return;
  Sentry.init({
    dsn,
    transport,
    initialScope: { tags: { service } },
    defaultIntegrations: false,
    integrations: [
      Sentry.linkedErrorsIntegration(),
      Sentry.dedupeIntegration(),
      Sentry.nodeContextIntegration(),
      Sentry.onUncaughtExceptionIntegration(),
      Sentry.onUnhandledRejectionIntegration({ mode: "strict" }), // still exits, as Node does without Sentry
    ],
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, urlQueryParams: false, httpBodies: [], genAI: { inputs: false, outputs: false }, stackFrameVariables: false },
    beforeBreadcrumb: () => null,
    beforeSend: scrubEvent,
  });
}

/** Reports a failed request. `route` is the pattern (/v1/users/:handle), never the real path. Does nothing without a DSN. */
export function reportError(err: unknown, method: string, route: string): void {
  Sentry.captureException(err, { tags: { method, route } });
}

/** For a scheduled job that finished but left its work undone. Waits for the report to go, because the job exits next. */
export async function reportProblem(message: string): Promise<void> {
  // As an Error: Sentry titles a bare message after the calling function. The fingerprint keeps each problem its own issue.
  Sentry.captureException(new Error(message), { level: "warning", fingerprint: [message] });
  await Sentry.flush(5000);
}
