# Commerce platform

Multi-tenant commerce platform (org → store → environment), built slice by slice by parallel agents.
**The spec in `spec/` is the source of truth.** Code follows it; when they disagree, fix one of them in the same PR.

## Before you build a slice

1. Find your slice row (`Fxx.n`) in §16 "Build slices" of `spec/features/Fxx-*.md` and its track in `spec/91-delivery-plan.md`.
2. Read `spec/01-conventions.md`, `02-entity-registry.md`, `03-cross-module-contracts.md`, `04-tech-stack.md`, the feature doc, and the docs of every dependency the slice names.
3. Database work also follows `spec/06-auth-and-tenancy.md` §2–3. React work follows `spec/05-frontend-conventions.md`.
4. Its GitHub issue (label `slice`) links back to the row; `tracking/` maps slices to tracks and milestones.
5. `tracking/STATUS.md` says what is built, partly built and missing, per slice.

## Definition of done (91 ground rules)

Migrations, operations (Admin + Storefront where specified), MCP exposure through the operation registry, events through the outbox, audit entries, permission checks, the slice's acceptance criteria as automated tests, and the slice's dashboard UI when it has one. `pnpm check` is green.

**Every PR that builds or changes a slice updates `tracking/STATUS.md` in the same PR**: a finished slice moves to "Built", a partly built one says what is still missing and what it waits for.

## Hard rules

- **Database access only inside `runInScope` / `runCrossEnv`** from `@commerce/db`, through the exported `db`. Never create a pool or import `pg` in app code. See `packages/db/README.md`.
- **Every environment or organization table** uses `environmentId()`/`organizationId()`, `standardColumns()` and `tenantIsolation()` from `@commerce/db`. The catalog test fails otherwise.
- **One operation, four surfaces:** Admin/Storefront operations are defined once in the operation registry (`packages/contracts`, see its README); routes, OpenAPI, client and MCP tools are generated. No hand-written API routes. The only exceptions are the infrastructure probes in `apps/api/src/health`.
- **Domain events only through the outbox** (F04.8): declare the event in `packages/contracts` (`eventRegistry.define`), emit it with `emitEvent` from `@commerce/events` inside the business transaction. No direct queue writes for domain events.
- **Never reach into another module's tables.** Use its operations or events; if one is not built yet, build against the interface in the spec with a stub (91 rule 3).
- **Contracts change in the spec first.** If the implementation shows a gap in `03-cross-module-contracts.md` or a feature doc, update the doc in the same PR and say so in the PR description.
- **shadcn/ui on Radix, never native controls** (05 FE-48a): dropdowns, checkboxes, radios, switches, date fields, confirmations and tooltips are always the shadcn/Radix component from `shared/ui` / `packages/ui`. No `<select>`, `<input type="checkbox">`, `confirm()`. A missing component is added there first, not worked around.
- **Never make the user leave the page they are working on** (05 FE-48b, F25 §12.8.2): when something is missing mid-task (an attribute, a value, a brand, a tax class…), it is created or managed in a dialog over the current page, then appears there, selected, with unsaved input intact. No navigation and no new tab. If the dialog does not exist yet, building it is part of the slice.
- **No user-facing string literals** in UI, server responses or emails; every string is an F26 message (01 §17).
- **Versions are pinned exactly** (`.npmrc` `save-exact`). TypeScript stays on 6.0.x until typescript-eslint supports 7. A new technology not in `04-tech-stack.md` is recorded in its §9 first.

## Repository

```
apps/api            NestJS 12 on Fastify (ESM). Health probes and the gateway (src/gateway, F04.1): request ids, error envelope,
                    registry routes, environment scope, API version. `src/mcp` (F04.16): the MCP server, `/mcp` on the environment host; tools are generated from the registry (`Gateway.invoke` runs them).
apps/worker         NestJS standalone (F04.8): outbox relay, event consumers (BullMQ), partition and purge jobs. Modules add their
                    consumers in src/consumers/index.ts.
packages/contracts  Zod schemas, operation registry, error model, ids, OpenAPI generation (the one place an operation is defined)
packages/config     tsconfig presets, the base ESLint preset and the React preset (05 §9, `@commerce/config/eslint/react`)
apps/admin          Vite SPA, org + store dashboards (F25), React Compiler; read `apps/admin/CLAUDE.md` before touching it
packages/api-client Typed client over the operation registry + TanStack Query options (hand-written until F04 generates it)
packages/events     emitEvent (the only way to publish a domain event), relay, BullMQ bus, consumer SDK, event type seeding
packages/db         Drizzle schema + migrations, scoped transaction, test harness (@commerce/db/testing)
spec/               the specification
tracking/           STATUS.md (what is built and missing), slice → track → GitHub issue mapping
```

Created by later slices, not by hand: `packages/messages` (F26.1), `packages/auth` (F01.1). Layout target: `04-tech-stack.md` §2.

## Commands

Node 24 (`nvm use`), pnpm via corepack (`corepack enable pnpm`). Docker must be running for tests.

```bash
pnpm install
cp .env.example .env          # first time only
pnpm stack:up                 # Postgres 17 + Redis
pnpm db:migrate               # as commerce_owner
pnpm dev --concurrency=20     # all apps in watch mode
pnpm dev:shop                 # only the API and the worker, enough for the shops
pnpm check                    # format, lint, typecheck, test, build — what CI runs
pnpm db:generate              # after changing packages/db/src/schema
pnpm db:seed:olymp            # Olymp Sport stores + secret keys for web-shop-app (.local/olymp-seed.json)
```

Run one package: `pnpm --filter @commerce/db test`.

## Working in parallel

- One slice (or a short run of slices in one track) per branch and PR. Branch: `slice/<Fxx.n>-<short-name>`. The PR links the slice issue.
- One writer per module per track (91 rule 4): do not edit another module's schema files or another track's packages. Shared files (`packages/db/src/schema/index.ts`, `cross-env.ts`, root config) take small, additive edits only.
- Do not upgrade shared dependencies inside a slice PR; propose it separately.

## Domain notes

- First merchant: Bosnia and Herzegovina (BAM, `bs`/`hr`/`sr`, Monri, fiscalization). Write "Republika Srpska" in full, never "RS" (that is Serbia's code).
