# Conditions worker

Every 25 minutes or less this collects official fire danger and park alerts and publishes one file, `conditions/alerts.json`, that the web app reads.

| Feed | Source |
|---|---|
| NSW fire danger and bans | NSW Rural Fire Service (CC BY 3.0 AU) |
| ACT fire danger and bans | ACT Emergency Services Agency (CC BY 4.0) |
| NSW park alerts and closures | NSW National Parks and Wildlife Service (CC BY 4.0) |

The three feeds are fetched in parallel. If one fails, the file keeps that feed's last good data and its `lastGoodAt`, and marks it `ok: false` with the reason. The web app decides when that is too old to trust (60 minutes). The worker never matches alerts to trails.

## Run it locally

```sh
pnpm worker:conditions
```

With no R2 variables set this calls the three real public feeds (3 requests) and writes `.data/conditions/alerts.json`.

## Variables (see `.env.example`)

| Variable | Meaning |
|---|---|
| `WORKER_ROLES` | Comma list of jobs to run. Without `conditions` the process logs and exits 0. |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | Publish to R2 (each request gives up after 30 s). With none set, the file goes to `.data/conditions/alerts.json`, except under `NODE_ENV=production` (the Docker image), where the run fails. Some set but not all: the run fails, naming the missing ones. |
| `SENTRY_DSN` | Optional. Feed failures go to Sentry, and each run sends a cron check-in (monitor `conditions`, at :00, :25 and :50 past each hour, created on the first check-in). Without it there are no Sentry calls. |

Exit code is non-zero only when the R2 variables are incomplete or the file could not be read or written. A failed feed alone exits 0 but sends an `error` check-in. A feed fails (and keeps its last good copy) on a bad response, on output that doesn't fit the file's schema, on an RFS response without a readable `Last-Modified` or an ESA feed without a readable `lastBuildDate`, and when fewer than a quarter of NPWS alerts name a park or walking track (a sign NPWS renamed its location labels).

## Changing the file's shape

The browser rejects the whole file on a value it doesn't know (the schema uses strict enums and `version: 1`), so a visitor with the old web app would see no alerts at all. When the worker starts writing a new kind or field, deploy the web app first, then the worker.

## Deploy

A Railway cron service (`conditions-worker`) in the VextoApps workspace's `trailaroo` project, set in the service's settings (Railway retired config-as-code files, so there is none in the repo):

- Source: this repo, branch `main`, root directory empty, config-as-code path empty (a service set up before this pointed at `/apps/worker/railway.json`, which no longer exists, so clear that field or the next build fails).
- Build: builder Dockerfile, Dockerfile path `apps/worker/Dockerfile`, watch paths `/apps/worker/**`, `/packages/core/**`, `/pnpm-lock.yaml`.
- Deploy: no start command (the Dockerfile has it), cron schedule `0,25,50 * * * *` (cron can't say "every 25 minutes", so this runs at :00, :25 and :50; the gap is never over 25 minutes), restart policy Never, no domain, no healthcheck.
- Variables: the four `R2_*` and `SENTRY_DSN` above (`WORKER_ROLES` comes from the Dockerfile). Sentry project: `trailaroo-conditions-worker` in `vexto-apps`. The image is `node:24-alpine` with no native modules, so `docker build --platform linux/arm64 -f apps/worker/Dockerfile .` also works for a Raspberry Pi 3 B+.

## Memory

Measured on 30 Nov 2026 with `/usr/bin/time -l node apps/worker/dist/main.js` (macOS, Node 24): maximum resident set size 177 MB, wall time 0.4 s, output 221 KB (44 KB gzipped, 345 park alerts). The limit is 300 MB.

## Later: the API publisher

`publish.ts` exposes a `Publisher` (`read()` and `write(file)`). In M3 an `apiPublisher` with the same two methods will send the file to the API instead of R2; `runConditions` does not change.
