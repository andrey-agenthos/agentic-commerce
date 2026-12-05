# Commerce platform

Multi-tenant commerce platform (org → store → environment). The spec in `spec/` is the source of truth; `CLAUDE.md` has the build rules.

## Prerequisites

- Node 24 (`nvm use`), pnpm via corepack (`corepack enable pnpm`)
- Docker running (Postgres 17 and Redis, and the tests)

## First-time setup

```bash
pnpm install
cp .env.example .env
pnpm stack:up        # Postgres on :5432, Redis on :6379
pnpm db:migrate      # as commerce_owner
```

`pnpm stack:down` stops the stack. Ports can be changed with `COMMERCE_PG_PORT` and `COMMERCE_REDIS_PORT`.

## Applications

| App          | Path          | What it is                                        | Default address         |
| ------------ | ------------- | ------------------------------------------------- | ----------------------- |
| API          | `apps/api`    | NestJS on Fastify: gateway, Admin/Storefront API  | `http://localhost:4000` |
| Worker       | `apps/worker` | NestJS standalone: outbox relay, event consumers  | no HTTP port            |
| Admin (dash) | `apps/admin`  | React dashboard (Vite, TanStack Router, React 19) | `http://localhost:5173` |

### Everything at once

```bash
pnpm dev             # all apps in watch mode (turbo)
```

### One app

Start the stack and run migrations first (see above), then in a separate terminal each:

```bash
pnpm --filter @commerce/api dev
pnpm --filter @commerce/worker dev
pnpm --filter @commerce/admin dev
```

- **API:** reads `.env` from the repo root. Port is `API_PORT` (or `PORT`), default 4000. Probes: `GET /healthz` and `GET /readyz`.
- **Worker:** needs Postgres (`DATABASE_URL_APP`, `DATABASE_URL_PLATFORM`) and Redis (`REDIS_URL`). It has no HTTP server; watch its log output.
- **Admin:** Vite dev server on 5173. It proxies `/org/api` and `/env/api` to `http://localhost:3000`.

> Note: the admin proxy points at port 3000, while `.env.example` sets `API_PORT=4000` and `DASHBOARD_BASE_URL`/`AUTH_ALLOWED_ORIGINS` to `http://localhost:3000`. To run the dashboard against the API locally, set `API_PORT=3000` and point `DASHBOARD_BASE_URL` and `AUTH_ALLOWED_ORIGINS` at `http://localhost:5173` in `.env`, or change the proxy in `apps/admin/vite.config.ts`. Reconcile this in a follow-up.

### Production-style run

```bash
pnpm build
pnpm --filter @commerce/api start       # node dist/main.js
pnpm --filter @commerce/worker start
```

The admin build is static output from `pnpm --filter @commerce/admin build`.

## Everyday commands

```bash
pnpm check           # format, lint, typecheck, test, build, messages: what CI runs
pnpm db:generate     # after changing packages/db/src/schema
pnpm messages:extract
pnpm --filter @commerce/db test   # run one package
```

`pnpm check` runs Testcontainers, so heavy parallel load (several sessions at once) can make a package flake; re-run that package alone before assuming a real failure.

## Repository layout

See `CLAUDE.md` for the full map: `apps/{api,worker,admin}`, `packages/{contracts,config,events,db,messages}`, `spec/`, `tracking/`.
