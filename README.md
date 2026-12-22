# Trailaroo

A free, open, community-driven trail app: find, plan, record and share hikes, rides and more. It's an installable web app (PWA) built on open data, with every feature free. Think AllTrails, but open.

- **Status:** M0, first trails live: ACT walking routes as a list, map and trail pages, installable, early preview.
- **Spec:** [docs/SPEC.md](docs/SPEC.md)
- **How we build:** [docs/KICKOFF.md](docs/KICKOFF.md) and [CLAUDE.md](CLAUDE.md)
- **Launch region:** ACT and NSW, Australia, then the rest of Australia, then global
- **Licence:** AGPL-3.0 (code), ODbL (trail data). Map data © OpenStreetMap contributors.

## Run it

You need Node 24 and pnpm 10 (`corepack enable` sets up pnpm).

```bash
pnpm install
pnpm dev
```

Then open http://localhost:3000. That's all. Trail data and the ACT map are in the repo. The API (http://localhost:3200, OpenAPI at `/v1/openapi.json`) runs on PGlite, an in-process Postgres with PostGIS kept in `apps/api/.data/`, so you don't need Docker or a Postgres install. Production and CI use real Postgres 16 + PostGIS. Set `DATABASE_URL=postgres://…` to use one locally, then run `pnpm db:setup` once (and after pulling new migrations) to create the tables and import the trails.

To try recording without going for a walk, open http://localhost:3000/record?gps=replay: in the dev server it walks a track instead of reading GPS (add `&trail=<slug>` to follow that trail). Production builds don't have it.

Checks: `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build && pnpm e2e` for the browser tests (the first run needs `pnpm --filter @trailaroo/web exec playwright install chromium`).

Maintainers refresh the trail data with `pnpm data:trails` (needs `osmium-tool` and the Geofabrik Australia extract in `.data/`; see the script header).

Scheduled jobs run from the API image as Railway cron services: `node dist/jobs.js summaries` (weekly AI review summaries; needs `ANTHROPIC_API_KEY`, counts toward `AI_MONTHLY_CAP_USD`) and `node dist/jobs.js sweeps` (nightly clean-up and trust levels). Both need `DATABASE_URL`; the sweep also uses the photo storage variables. To try one locally against Postgres: `DATABASE_URL=postgres://… pnpm --filter @trailaroo/api exec tsx src/jobs.ts sweeps`.
