import { withSentryConfig } from "@sentry/nextjs/config";
import { withSerwist } from "@serwist/turbopack";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  reactStrictMode: true,
  poweredByHeader: false,
  agentRules: false, // project rules live in CLAUDE.md
};

// Source maps go to Sentry only when a build has SENTRY_AUTH_TOKEN; they're deleted after upload, never served.
export default withSentryConfig(withSerwist(nextConfig), {
  org: "vexto-apps",
  project: "trailaroo",
  sentryUrl: "https://de.sentry.io/",
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  telemetry: false,
  // Leaves unused Sentry code (tracing, Replay, debug logging) out of the browser bundle.
  bundleSizeOptimizations: { excludeTracing: true, excludeReplayIframe: true, excludeReplayShadowDom: true, excludeReplayWorker: true, excludeDebugStatements: true },
  sourcemaps: { disable: !process.env.SENTRY_AUTH_TOKEN, deleteSourcemapsAfterUpload: true },
});
