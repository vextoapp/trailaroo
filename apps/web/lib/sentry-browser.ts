// Loaded lazily by instrumentation-client.ts and app/global-error.tsx. Named imports only, so the bundle
// keeps just error capture and leaves out Replay, Feedback and tracing.
export { captureException, init } from "@sentry/nextjs";
