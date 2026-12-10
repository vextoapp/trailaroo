// Browser error reporting (lib/sentry.ts). Sentry loads after the page, not with it, so it stays out of the
// first-load JS budget; an error in the first moment before it arrives isn't reported.
import { SENTRY_DSN, sentryOptions } from "@/lib/sentry";

if (SENTRY_DSN) void import("@/lib/sentry-browser").then(({ init }) => init(sentryOptions));
