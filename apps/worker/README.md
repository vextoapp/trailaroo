# Conditions worker

Every 30 minutes this collects official fire danger and park alerts and publishes one file, `conditions/alerts.json`, that the web app reads.

| Feed | Source |
|---|---|
| NSW fire danger and bans | NSW Rural Fire Service (CC BY 3.0 AU) |
| ACT fire danger and bans | ACT Emergency Services Agency (CC BY 4.0) |
| NSW park alerts and closures | NSW National Parks and Wildlife Service (CC BY 4.0) |

The three feeds are fetched in parallel. If one fails, the file keeps that feed's last good data and its `lastGoodAt`, and marks it `ok: false` with the reason. The web app decides when that is too old to trust (60 minutes). The worker never matches alerts to trails.

## Run it locally

```sh
WORKER_ROLES=conditions pnpm worker:conditions
```

With no R2 variables set this calls the three real public feeds (3 requests) and writes `.data/conditions/alerts.json`.

## Variables (see `.env.example`)

| Variable | Meaning |
|---|---|
| `WORKER_ROLES` | Comma list of jobs to run. Without `conditions` the process logs and exits 0. |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | Publish to R2. If any is missing, the file goes to `.data/conditions/alerts.json`. |
| `SENTRY_DSN` | Optional. Feed failures go to Sentry, and each run sends a cron check-in (monitor `conditions`, every 30 minutes, created on the first check-in). Without it there are no Sentry calls. |

Exit code is non-zero only when the file could not be read or written. A failed feed alone exits 0 but sends an `error` check-in.

## Deploy

A Railway cron service in the VextoApps workspace: set the service's config file path to `/apps/worker/railway.json` (Dockerfile build, cron `*/30 * * * *`, no restarts), then add the variables above. The image is `node:24-alpine` with no native modules, so `docker build --platform linux/arm64 -f apps/worker/Dockerfile .` also works for a Raspberry Pi 3 B+.

## Memory

Measured on 30 Nov 2026 with `/usr/bin/time -l node apps/worker/dist/main.js` (macOS, Node 24): maximum resident set size 177 MB, wall time 0.4 s, output 221 KB (44 KB gzipped, 345 park alerts). The limit is 300 MB.

## Later: the API publisher

`publish.ts` exposes a `Publisher` (`read()` and `write(file)`). In M3 an `apiPublisher` with the same two methods will send the file to the API instead of R2; `runConditions` does not change.
