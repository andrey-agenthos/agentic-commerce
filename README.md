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

`pnpm stack:down` stops the stack. Ports can be changed with `COMMERCE_PG_PORT` and `COMMERCE_REDIS_PORT`. Compose names the project, and with it the database volume, after the folder of the checkout. To keep one volume across folders, set `COMPOSE_PROJECT_NAME` in your own `.env`.

### Olymp Sport shops

```bash
pnpm db:seed:olymp   # stores fitnesoprema + proteini, their secret keys → .local/olymp-seed.json
```

The shops themselves live in a separate repository, `agentic-web-shop`, cloned next to this one. Its README section "Run locally with the backend" has the full order: building and starting the API, creating the shop keys with `pnpm seed:catalog` there, and `pnpm demo up` for the whole demo in one command.

## Applications

| App          | Path          | What it is                                        | Default address         |
| ------------ | ------------- | ------------------------------------------------- | ----------------------- |
| API          | `apps/api`    | NestJS on Fastify: gateway, Admin/Storefront API  | `http://localhost:4000` |
| Worker       | `apps/worker` | NestJS standalone: outbox relay, event consumers  | no HTTP port            |
| Admin (dash) | `apps/admin`  | React dashboard (Vite, TanStack Router, React 19) | `http://localhost:5173` |

### Everything at once

```bash
pnpm dev --concurrency=20   # all apps in watch mode (turbo needs a slot per watcher)
```

### Only what the shops need

```bash
pnpm dev:shop        # API and worker in watch mode, no dashboard, storefront or hosted checkout
```

Compiling the API takes about 5.5 GB of memory, more than Node's default heap, so its scripts set the limit themselves; `NODE_OPTIONS` is not needed. On a machine with 16 GB prefer `dev:shop` or a single app to `pnpm dev`.

### One app

Start the stack and run migrations first (see above), then in a separate terminal each:

```bash
pnpm --filter @commerce/api dev
pnpm --filter @commerce/worker dev
pnpm --filter @commerce/admin dev
```

- **API:** reads `.env` from the repo root. Port is `API_PORT` (or `PORT`), default 4000. Probes: `GET /healthz` and `GET /readyz`.
- **Worker:** needs Postgres (`DATABASE_URL_APP`, `DATABASE_URL_PLATFORM`) and Redis (`REDIS_URL`). It has no HTTP server; watch its log output.
- **Admin:** Vite dev server on 5173. It proxies the API calls to `localhost:4000` (see below).

> The admin dev server proxies `/org/api` and `/env/api` to the API on `localhost:4000`, sending `Host: api.localhost` (the API picks the surface from the host, and `PLATFORM_DOMAIN=localhost`). The dashboard origin is `http://localhost:5173`; `DASHBOARD_BASE_URL` and `AUTH_ALLOWED_ORIGINS` in `.env.example` match it. If your `.env` was copied earlier, update those two values. A second stack (the shops' `pnpm demo`) moves the dashboard with `ADMIN_PORT` and its API with `ADMIN_API_URL`; the API's `DASHBOARD_BASE_URL` and `AUTH_ALLOWED_ORIGINS` must then name that port, or every change in the dashboard fails with ORIGIN_NOT_ALLOWED.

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
