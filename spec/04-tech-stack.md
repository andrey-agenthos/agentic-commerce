# 04 — Technology Stack

> **Status:** Decided in a stack interview on 2026-12-03. **Normative** for implementation: a feature slice that needs a technology not listed here records the choice in §9 first.
>
> Legend: **Given** = chosen before the interview · **Decided** = chosen in the interview · **Default** = assumed without a question; change it freely before the first slice uses it · **Open** = not decided.

---

## 1. Summary

| Layer | Choice | Status |
|---|---|---|
| Language | TypeScript (strict) everywhere | Decided |
| Monorepo | pnpm workspaces + Turborepo | Decided |
| Admin dashboards (org + store) | React 19 + React Compiler, Vite SPA, TanStack Router | Given (React) · Decided (Vite + Router, React 19 + Compiler) |
| Server state | TanStack Query | Given |
| Client state | Zustand | Decided |
| UI components | shadcn/ui + Radix UI, Tailwind CSS v4 | Given · Default (Tailwind v4) |
| Forms | React Hook Form + Zod | Decided |
| Tables | TanStack Table (headless, the DataTable of the design, §5 of `design/admin-ui/README.md`) fed by the F25.4 list registry; TanStack Virtual for windowing | Decided; amended by F25.4, restored by the design alignment |
| Admin typography, icons, command menu | Geist and Geist Mono (`@fontsource-variable`), lucide-react, cmdk (shadcn Command), class-variance-authority | Decided (design alignment) |
| Charts | Recharts via shadcn Charts | Decided |
| Rich text | Tiptap (ProseMirror JSON in `jsonb`) | Decided |
| Automation canvas | React Flow (xyflow) + elkjs auto-layout | Decided · Default (elkjs) |
| UI localization | i18next with ICU MessageFormat (`i18next-icu`) | Given · Default (ICU plugin, required by F26) |
| React conventions & lint | `05-frontend-conventions.md`; ESLint flat-config preset in `packages/config` (react-hooks incl. Compiler rules, TanStack Query/Router, typescript-eslint strict-type-checked, jsx-a11y, boundaries) | Decided |
| Backend | NestJS on Fastify, Node 24 LTS | Given · Decided (Node 24) |
| API | REST + OpenAPI, generated from one operation registry | Decided |
| Contracts | Zod schemas shared by frontend and backend | Decided |
| Database | PostgreSQL | Given |
| DB access | Drizzle ORM + drizzle-kit migrations | Decided |
| Tenancy enforcement | Postgres RLS + repository scoping on `environment_id`; rules in `06-auth-and-tenancy.md` | Decided |
| Search | Postgres full-text search (`tsvector` + `pg_trgm`); Algolia/Typesense as F24 connectors | Decided |
| Background jobs | BullMQ on Redis | Decided |
| Domain events | Transactional outbox → BullMQ | Decided |
| Durable automations (F19 journeys) | Postgres timers and leases in `apps/worker`, behind the `JourneyExecutor` port (§5.3, 03 R-30) | Decided 2026-12-22 (replaces Temporal) |
| Behavioural analytics store (R-24) | ClickHouse-compatible columnar database | **Open** (§9) |
| Media storage & transforms | Cloudflare R2 for storage, `sharp` origin service for transforms with Cloudflare caching in front (F09.4; Cloudflare Images stays an option behind the `ImageTransformer` port) | Decided |
| Media ingestion & image processing (F09.3) | `sharp` (libvips) for decode, auto-orient, metadata stripping, downscaling and LQIP; `blurhash` for placeholders; `file-type` for magic-byte sniffing; `fast-xml-parser` with its split-out `fast-xml-builder` and `fast-xml-validator` for SVG sanitizing; ClamAV (`clamd` over TCP, own protocol client) for virus scans | Decided (F09.3) |
| Edge / CDN for APIs | None at launch | Decided |
| Identity & auth | Better Auth (server-side sessions, staff and shoppers) + own OAuth 2.1 layer for MCP clients; rules in `06-auth-and-tenancy.md` | Decided |
| MCP server | `@modelcontextprotocol/sdk` 1.32.x (TypeScript): the low-level `Server` with `StreamableHTTPServerTransport` on Fastify, one per session, tools generated from the operation registry (`McpServer`'s register-a-tool API cannot express a tool list that differs per session) | Decided (F04.16) |
| Platform email | Resend, behind a provider-agnostic transport (§6.2) | Decided |
| Email templates | MJML + LiquidJS | Decided |
| Platform billing | Stripe Billing + Meters | Decided |
| Hosting | Railway, EU region only at launch | Given · Decided (EU) |
| Observability | Sentry + Railway logs | Decided |
| Testing | Vitest, Testcontainers, Playwright | Decided |
| CI | GitHub Actions; Railway PR environments | Decided |
| Reference storefront (90 §B5) | Next.js (App Router) | Given by spec (F27, F19 SDK) |
| Hosted checkout (F30) | Next.js (App Router), same SDK as the reference storefront | Default · custom-hostname edge **Open** (TS-07) |

---

## 2. Repository layout

pnpm workspaces + Turborepo (remote cache on in CI).

```
apps/
  admin/              Vite SPA: org dashboard + store dashboard (one app, two shells per F25)
  api/                NestJS (Fastify): Admin API, Storefront API, MCP endpoint, OAuth server
  worker/             NestJS standalone: BullMQ processors, outbox relay, scheduled jobs, F19 automation executor (§5.3)
  storefront/         Reference Next.js storefront (90 §B5)
  hosted-checkout/    F30 hosted checkout (Next.js App Router), a Storefront API client served on merchant checkout domains (v1.1)
packages/
  media/              Pure media processing used by api and worker (F09.3): sniffing, forbidden types, SVG sanitizing, EXIF/GPS stripping, image analysis (colors, blurhash, LQIP)
  events/             Outbox: emitEvent, relay, BullMQ bus, consumer SDK, event type seeding (F04.8)
  contracts/          Zod schemas + operation registry (the single source of the API surface)
  api-client/         Typed TS client + TanStack Query options used by admin (F25.1 ships a small hand-written one over the operation registry; the F04 generator replaces it, keeping the query-key shape)
  db/                 Drizzle schema, migrations, RLS policies, seed data
  messages/           F26 message catalogs (ICU source), lint rules, compiled bundles
  rich-text/          F21.1 block model: catalog, normalization and sanitizing, plaintext projection, reference checks, HTML renderer (pure, no dependencies; F07, F08, F19, F21 import it)
  layouts/            F27.1 layout definitions and documents: meta-schema validator, document validator, change classifier, compatibility checker, JSON-schema + conformance fixtures shared with the storefront SDK (pure; imports `rich-text`)
  ui/                 shadcn/ui components, tokens from spec/design/admin-ui
  email/              MJML layouts, LiquidJS renderer, email transport port + adapters
  sdk-storefront/     Storefront SDK (JS core, React, Next.js): F19 analytics, F27 <LayoutZone>
  config/             tsconfig, eslint, vitest presets
```

`api` and `worker` are separate Railway services built from the same code, so web traffic and background load scale independently.

### 2.1 Pinned toolchain (bootstrap, 2026-12-04)

Exact versions are pinned (`.npmrc` `save-exact`); upgrades are their own PRs.

| Item | Version | Note |
|---|---|---|
| Node | 24 LTS (`.nvmrc`, `engines`) | |
| pnpm | 10.34 (`packageManager`, via corepack) | |
| TypeScript | 6.0.x | 7.0 is out, but typescript-eslint 8.74 supports `<6.1`. Upgrade when it does. |
| NestJS | 12.x on Fastify 5, ESM, compiled with `tsc` (decorator metadata) | Tests use Vitest with `unplugin-swc` for the same reason. |
| Drizzle | `drizzle-orm` 0.45.4, `drizzle-kit` 0.31 | The version the Better Auth spike verified (06 AU-06). 1.0 is still beta. |
| ESLint | 10, flat config, `typescript-eslint` strict-type-checked | Base preset in `packages/config/eslint/base.js`. |
| Vitest | 5 | Testcontainers 12, `postgres:17-alpine`. |
| Password hashing | `@node-rs/argon2` 2.2.2 (argon2id, 64 MiB, 3 passes, 1 lane) | Native binding with prebuilt binaries; F01 BR-F01-11. Added in F01.1. |
| Password strength | `@zxcvbn-ts/core` 4.3.0 with `language-common` and `language-en` | zxcvbn score ≥ 3 (F01 BR-F01-10). Added in F01.1. |
| Prettier | 3, `singleQuote`, `printWidth: 100` | **Default** (not interviewed). |

---

## 3. Frontend (admin dashboards)

- **Vite SPA + TanStack Router.** Static build. Route loaders prefetch with TanStack Query. List filters, sorting and pagination live in typed search params (F25 list framework), so every list view has its own URL.
- **TanStack Query** is the only cache of server data, fed by the generated `api-client` hooks. Mutations invalidate by operation tags that come from the registry.
- **Zustand** holds editor-local state: the journey canvas, the F27 layout editor, the command menu and the unsaved-changes guard (BR-F25-51). Server data is never copied into Zustand.
- **React Hook Form + Zod.** Forms use the same Zod schemas as the API, from `packages/contracts`. The F06 attribute editors (14 input types) are RHF field components chosen from the product type schema.
- **TanStack Table + TanStack Virtual.** The list page renders the F25 §8.3 list registry through TanStack Table (v8, headless: column model, header and row-selection state; sort, filter and paging stay server-driven in the URL, so it runs with `manual*` options), as the accepted design asks (`design/admin-ui/README.md` §5, DataTable). F25.4 had dropped it because the v8 instance is not React Compiler friendly; the table component opts out of compilation with `'use no memo'` (FE-70), the same way the Virtual call does. TanStack Virtual windows every list page past 100 rows.
- **Recharts (shadcn Charts)** for the home widgets, F22 reports and campaign results. If paths/Sankey (F22.29) or very dense heatmaps outgrow it, Apache ECharts may be added for those charts only (record the change in §9).
- **Tiptap** stores ProseMirror JSON in `jsonb`. The server renders it to HTML (storefront) and Markdown (F21 `content.markdown`) with the same extension set. Embedded assets sync through S-06 `asset_usage`.
- **React Flow (xyflow)** for the F19 journey canvas. Custom nodes are plain React styled with shadcn. elkjs auto-layouts branches. The canvas edits a journey *definition* document; the automation executor in `apps/worker` runs it (§5.3).
- **i18next + `i18next-icu`**: F26 requires ICU MessageFormat sources, so the ICU plugin is mandatory. `packages/messages` (F26.1) validates and extracts messages with `@formatjs/icu-messageformat-parser`, the parser `i18next-icu` already uses through `intl-messageformat`, so the validator and the runtime agree on the syntax. The runtime calls `intl-messageformat` directly (what `i18next-icu` wraps) instead of i18next: catalog bundles already contain their fallbacks (F26 §8.5), so resolution is one lookup and i18next's namespace, fallback and backend machinery would only duplicate it; the same renderer then serves the API. Catalog bundles are loaded per UI language from R2. A CI lint rejects string literals in JSX (01 §17).
- **React 19 + React Compiler.** The compiler memoizes components and hooks, so code does not use `useMemo`/`useCallback`/`memo` by default. Coding rules for components, hooks, effects, state ownership and the feature folder layout are in `05-frontend-conventions.md`, enforced by the `packages/config` ESLint preset (05 §9).
- **Admin look and feel** (`design/admin-ui/README.md`): shadcn/ui components on Radix primitives (`@radix-ui/react-tabs`, `-checkbox`, `-slot`, `-dialog`, `-popover`, `-dropdown-menu`), **Geist** and **Geist Mono** self-hosted through `@fontsource-variable/geist` and `@fontsource-variable/geist-mono` (no third-party font request), **lucide-react** icons, **cmdk** for the ⌘K command menu (shadcn Command) and **class-variance-authority** for component variants. Versions pinned exactly (`.npmrc`).
- **Default (not interviewed):** dnd-kit for drag-and-drop (F27 sections, menus, media ordering); lucide-react icons (shadcn default); `Intl.*` for formatting, with no date library unless one is needed.

---

## 4. Backend

### 4.1 NestJS on Fastify, Node 24 LTS

TypeScript `strict`. One module per feature (F01–F27). Platform services (S-xx in 03) are NestJS providers that other modules import. They do not call each other over HTTP.

### 4.2 API: REST + OpenAPI from one operation registry

The spec describes every operation as *name, input, output, permission, side effects/events, errors* (01 §11). `packages/contracts` defines each one once, as Zod schemas plus metadata. From that registry we generate:

1. **Fastify routes** (Admin `/admin/api/...`, Storefront `/storefront/api/...`, Org `/org/api/...`, as in F04 §9.1; the API version is the `API-Version` header, not a path segment, F04 §8.15) with validation, the permission check, the audit hook and the error envelope (`message_key` + `params`, C-22 d).
2. **OpenAPI 3.1** documents for the API Playground (C-19 a) and for public docs.
3. **The typed TS client** and TanStack Query hooks for `apps/admin`.
4. **MCP tools** (JSON Schema from Zod), including the R-02 `essentials` toolset and `operation_search` / `operation_describe` / `operation_execute`.

GraphQL is not built at launch. If it is added later, it is generated from the same registry, so the C-19 Playground's GraphQL explorer is deferred.

Storefront read operations are designed to be cacheable: `GET`, stable query keys, and `Surrogate-Key`/`Cache-Tag` headers (e.g. `lay_<id>`, C-24 a) are emitted from day one, even though no CDN consumes them at launch (§7.2).

### 4.3 Data: PostgreSQL + Drizzle

- **Drizzle ORM** schema in `packages/db`. drizzle-kit generates migrations, which are reviewed and committed. Ledgers, CTEs, `jsonb` and partial indexes are written in SQL through Drizzle's `sql` tag where the query builder is awkward.
- **Tenancy (01 §1):** every request or job opens a transaction and runs `SET LOCAL app.environment_id = …` (also `app.organization_id` for org tables). RLS policies on every commerce table check that setting, and repositories also filter by `environment_id`. Cross-environment platform jobs (environment clone, billing aggregation) use a separate DB role with `BYPASSRLS` and are marked "cross-env" in code. The database roles, the policy template, the scoped-transaction helper and the rules for cross-environment access are in 06 §2–3.
- **Connections:** the app role is not the table owner, so RLS applies. Use a pooler (PgBouncer in transaction mode or Railway's pooled endpoint) with `SET LOCAL`. Session-level `SET` is forbidden.
- **Extensions:** `pg_trgm`, `unaccent`, `citext`, `btree_gin`. Railway Postgres supports them. Verify `pg_search` (ParadeDB) before relying on BM25.

### 4.4 Search

Built-in search uses Postgres: a per-locale weighted `tsvector` (with `unaccent`) for full text and `pg_trgm` for typo tolerance and autocomplete. Facets are computed with SQL aggregates over channel listings. The F22 search abstraction keeps an engine-neutral interface so Algolia and Typesense connectors (F24, T5-D) can replace the built-in engine per environment. The `search.rerank_results` extension point (C-11) applies to both.

---

## 5. Async processing

### 5.1 BullMQ on Redis

Queues: webhooks delivery (per-endpoint rate limit, exponential backoff), imports and exports (F23), search indexing, scheduled publishing (01 §13 `published_at`), email/SMS sends, F22 rollups and forwarding, media processing. Group or rate-limit jobs per environment so one tenant cannot starve the others. Redis also holds rate-limit counters (F04) and short-lived caches. It is never the source of truth.

### 5.2 Domain events: transactional outbox

Every state change writes its domain event to the `domain_event` table (the outbox, F04 §5.13) in the same transaction as the business write. The relay in `apps/worker` reads it with `FOR UPDATE SKIP LOCKED`, publishes to BullMQ fan-out queues (webhooks, automations, search, analytics, loyalty, recommendations) and marks the row as sent. Consumers are idempotent on `event.id`. This gives no lost events and no phantom events, with no extra broker. NATS or Kafka can replace the relay target later without touching producers. BullMQ talks to Redis through `ioredis`, which is a client library of the decided stack, not a new technology.

### 5.3 F19 automations on Postgres (03 R-30)

- **Mapping:** a published journey version (F19) is data. The executor in `apps/worker` interprets that version's graph (F19 §8.8): enrollments are claimed with leases, waits are `scheduled_wakeup` rows, and each step is recorded in `journey_step_execution` with an idempotency key.
- **Entry:** the outbox → BullMQ automation consumer evaluates triggers and starts or signals enrollments. A unique key on (journey, person, concurrency value) rejects duplicate entries.
- **Frequency caps, consent and quiet hours** are checked against Postgres in the send pipeline.
- **Sandbox testing** (principle 8): sandbox environments run the same executor. Every row is scoped to its environment.
- **Port:** all of this sits behind `JourneyExecutor` (`start`, `signal`, `resume`, `exit`). Definitions, operations and screens do not depend on the engine.
- **Ready for another engine** (user requirement 2026-12-22; rules EP-1…EP-7 in F19 §8.8): the decision logic is pure, steps are idempotent functions, and leases and timers belong to the Postgres adapter only. One contract test suite runs against every executor.

**Why not Temporal now** (it was the decision until 2026-12-22): the first version has four step types and waits of minutes to days. That does not justify a self-hosted cluster with its own Postgres, backups and upgrades, and the worker already runs scheduled jobs. **Reconsider it when** one of these holds: due timers are regularly more than 5 minutes late although the worker is scaled out, `wait_until` and many parallel branches make the executor hard to keep correct, or another module needs long-running workflows. A generic workflow that interprets the same definitions could then replace the executor behind the port.

---

## 6. Identity, messaging, billing

### 6.1 Auth: Better Auth + own OAuth 2.1 layer

- **Better Auth** on our Postgres, through the Drizzle adapter: staff accounts (F01): email/password, passkeys, TOTP MFA, social login, sessions, SSO (SAML/OIDC via its SSO plugin); customer accounts (F14) as a separate user pool per environment. Both use Better Auth's server-side sessions: there are no hand-built access or refresh tokens. We call Better Auth in-process behind our own operations instead of exposing its routes. The wiring, the table mapping and the F01 and F14 sections this replaces are in 06 §4–8.
- **OAuth 2.1 / OIDC provider for MCP clients** (A15, F04 exit criteria): authorization code + PKCE, dynamic client registration, consent screen in the dashboard, tokens narrowed to the user's role and channels, and immediate revocation. Better Auth's OIDC provider/MCP plugin is the starting point. Wherever it falls short of the spec (per-session narrowing, dry-run/confirmation, audit actor `agent`), we build our own layer instead of patching the library.
- RBAC (F02) stays in our own tables. Better Auth answers "who"; F02 answers "what".

### 6.2 Platform email: Resend behind a swappable transport

Requirement: switching providers is easy, and more than one provider can run at once.

- `packages/email` defines an `EmailTransport` port: `send(message) → {provider, provider_message_id}` plus a normalized webhook-event mapper (delivered, bounced, complained, opened, clicked).
- Adapters: **Resend** (launch). Postmark, SES and SMTP adapters follow the same contract and are the same adapters F19 uses for merchants' bring-your-own providers, so both sides share one implementation.
- A **router** picks the transport per *message stream* (`auth`, `billing`, `notifications`, later `managed_campaigns`) from config, with an ordered **failover** list on provider errors. Suppression lists are ours (in Postgres), not the provider's, so they survive a provider switch.
- SMS/WhatsApp/Viber follow the same port-and-adapter pattern (Twilio and Infobip, per T5-D).

### 6.3 Email templates: MJML + LiquidJS

The F19 merchant block editor and the platform's own emails both compile to MJML, then to HTML. LiquidJS renders `{{ }}` placeholders in strict, sandboxed mode (no filesystem, limited filters, render time limit). Staff-facing text comes from F26 message keys. Customer templates use content locales.

### 6.4 Platform billing: Stripe Billing + Meters

Stripe holds subscriptions, invoices, tax and the customer portal. F03 meters (`api_calls`, `orders`, `analytics_warehouse_rows`, …) are aggregated in our DB and reported to Stripe Meters by a scheduled job. Entitlements and quotas are evaluated from our tables, never by calling Stripe on the request path.

---

## 7. Infrastructure

### 7.1 Railway, EU only at launch

All services run in Railway's EU region: `api`, `worker`, `admin` (static), `storefront`, Postgres, Redis. A `data_region` column on `organization` (fixed value `eu` for now) keeps a later US region possible without migrating the data model.

Environments: production, staging, and Railway PR environments for previews (Postgres seeded from `packages/db` seeds).

### 7.2 Media and edge

- **Cloudflare R2** holds originals (F09) and compiled F26 catalog bundles. The `sharp` transform service (F09.4) handles on-the-fly resizing and format negotiation, cached by Cloudflare. Media and catalog bundles are therefore served through Cloudflare's network even though the APIs are not.
- **No CDN in front of the APIs at launch.** Storefront API requests go straight to Railway. Consequences we accept: no edge caching for storefront reads (the reference storefront relies on Next.js caching and revalidation instead), no WAF, and the C-11 bot-protection config needs a CAPTCHA provider configured on its own (Cloudflare Turnstile works without the CDN). The surrogate-key headers from §4.2 make adding a CDN later a configuration change.
- Merchant storefront domains point at their own storefront hosts, not at our API, so this decision does not block them. **Checkout domains (F02 kind `checkout`, F30) are different:** they point at our `hosted-checkout` service, so we must terminate TLS for many merchant hostnames (TS-07).

### 7.3 Observability: Sentry + Railway logs

- **Sentry** in `admin`, `api`, `worker` and `storefront`: errors, performance tracing and release health. Sentry's Node SDK is built on OpenTelemetry, so the API → BullMQ trace context is passed through job data to keep traces connected in Sentry.
- **Structured JSON logs** (pino, Fastify's logger) to Railway logs, always including `request_id`, `environment_id`, `actor` and `trace_id`.
- Known gaps to revisit when traffic grows: log retention and search in Railway are limited, there is no metrics store for BullMQ/Postgres dashboards, and there is no alerting beyond Sentry and Railway's own alerts.

### 7.4 Testing and CI

- **Vitest** for unit and integration tests. **Testcontainers** starts real Postgres (with RLS policies applied) and Redis, so tenancy, ledgers and outbox delivery are tested against the real engines. Automation waits are tested with an injected clock.
- **Playwright** E2E for both dashboards against a seeded stack. The OpenAPI contract is checked against the generated client on every PR.
- **GitHub Actions** with the Turborepo cache. Jobs: typecheck, lint with `--max-warnings 0` (including the F26 no-literals rule and the 05 §9 React preset), unit/integration, E2E, migration check (no destructive change without the expand/contract pattern), `layouts check` for the reference storefront (F27). A run should take at most 5 minutes, so nothing waits for anything else: every job gets its own hosted runner (4 vCPUs, 16 GB) and they all start together. Static jobs: format and messages; lint of the admin (ESLint on three threads, about 10 GB); lint of the other packages; typecheck and build of everything but the API; lint of the API; and typecheck and build of the API. The API's lint and typecheck each need an 8 GB Node heap. Test jobs: the API in 4 Vitest shards, the admin in one, all other packages in one. Fewer jobs also matter: GitHub runs a limited number at once (20 on the Free plan), so a run with many jobs makes the next one queue. When a job outgrows the limit, split it or raise its shard count; never drop or skip a test for time. The last job, `check`, is green only when all of them are. On main one more job, outside `check`, uploads the built API, hosted checkout and packages as the artifact `shop-build-<commit>`, which the CI of `agentic-web-shop` downloads instead of building the backend in each of its jobs.
- **Test databases.** The Vitest `globalSetup` in `@commerce/db/testing/global-setup` starts one Postgres server per package run, in memory and without disk syncs, and applies the migrations once to a template database. Every test file still has a database of its own: `startTestDatabase()` copies the template (about 0.1 s instead of a new container and all migrations) and `stop()` drops the copy. Roles belong to the whole server, so tests must not create or change them. One run used to start a container and migrate per file, in a single sequential job, and took 38–52 minutes (December 2026).
- **Shared modules in tests.** Loading the API's modules takes about 5 s, so test files of the API and the admin share a worker's loaded modules (Vitest project `shared`, `isolate: false`). A file that defines operations or events in the global registries, replaces globals or uses `vi.mock` is listed in the package's Vitest config and runs in the project `isolated`. `startTestDatabase()` closes the pools a failed file left open.
- **API build.** `apps/api/tsconfig.build.json` sets `noCheck`: the build, `dev` and the seed scripts only emit (about 12 s and 1.2 GB, where a checked compile takes minutes and about 5.5 GB), and types are checked by `typecheck`, which CI and `pnpm check` always run. In watch mode a type error therefore shows in the editor or in `pnpm typecheck`, not in the `dev` output.
- **Memory on a developer machine.** The API's `typecheck` script passes the 8 GB heap to `tsc` (it uses about 5.5 GB; Node's default of 4 GB or less aborts it), so no `NODE_OPTIONS` is needed.

---

## 8. Cross-cutting conventions this stack implies

1. **One operation, four surfaces.** A new Admin operation is added only to `packages/contracts`. REST, OpenAPI, the TS client and the MCP tool are generated, so a hand-written route is a review failure.
2. **Every DB access runs inside a scoped transaction** (`SET LOCAL`; 06 TN-05). Code outside one, such as connection-level queries in jobs, fails at runtime because the shared `db` object throws (06 TN-06).
3. **Events only through the outbox.** No direct `queue.add` for domain events from request handlers.
4. **Provider-neutral ports** for email, SMS, search, payments (F16 connector framework), tax and shipping. Vendors are adapters in F24.
5. **Postgres is the source of truth.** Redis, the analytics store and search indexes can all be rebuilt from it.

---

## 9. Open decisions

**Decided since the first draft:** `sharp`, `blurhash`, `file-type`, `fast-xml-parser`, `fast-xml-builder` and `fast-xml-validator` join the stack (§1) with the new `packages/media` (§2) for F09.3, recorded before the dependencies were added; HEIC/HEIF decoding is not covered by sharp's prebuilt libvips and stays open as TS-08.

**Decided for F09.4:** image transforms are served by an origin service built on `sharp` in `apps/api` (the same dependency as F09.3, no new technology), reading originals from Cloudflare R2. Cloudflare's network caches the responses in front of it (cache key = path + format bucket, surrogate keys per F09 §8.5.4). Cloudflare Images is not used for delivery at launch; the transformer sits behind a port (`ImageTransformer`), so a Cloudflare Images adapter can replace it if Railway CPU cost warrants. The `/{token}/…` delivery route is an infrastructure route like the health probes, an exception to rule 1 in §8. So is the PSP webhook endpoint `POST /payments/webhooks/{pgc}/{token}` (F16 §8.11, F16.4): PSPs call it, it needs the raw body for signatures, and it is authenticated by the path token and the provider signature.

**Decided for F01.5–F01.8:** `@simplewebauthn/server` 14.1.0 (WebAuthn ceremonies in `packages/auth`; the library Better Auth's passkey plugin wraps, used directly because F01 keeps its own factor tables, 06 AT-03), `@simplewebauthn/browser` 14.0.0 (the dashboard's `navigator.credentials` calls and conditional UI) and `qrcode` 1.5.4 (the TOTP enrolment QR as SVG). TOTP (RFC 6238) is 40 lines on `node:crypto` and needs no library; secrets are encrypted by the `SecretVault` port (AES-256-GCM key derived from `BETTER_AUTH_SECRET` until a KMS adapter exists).

**Decided for FE-48a:** `@radix-ui/react-select`, `-switch`, `-radio-group`, `-tooltip` and `react-day-picker` (the engine of shadcn's Calendar and date picker) join the admin stack so that no dashboard control is a native element; recorded before the dependencies were added.

**Decided for F27.1:** `ajv` 8.20.0 joins as a devDependency of `packages/layouts` only: a test validates the published `definitions.schema.json` and the fixtures with a real JSON-schema engine, so the language-neutral schema cannot drift from the validator. It was already in the lockfile through Fastify; nothing ships to runtime.

**Decided for F27.7:** `next` 16.5.1 (App Router, §1 "Reference storefront") is added to `apps/storefront`, recorded before the dependency was added. `packages/sdk-storefront` (§2) takes `react` 19 as a peer dependency and nothing else at runtime beyond `@commerce/contracts` and `@commerce/layouts`. It has no Next.js dependency: its draft-mode route helper takes `draftMode` from `next/headers` as an argument. For its tests it adds the devDependencies `@testing-library/react` 16.3.3 and `jsdom` 31.0.1, the versions `apps/admin` already uses. `eslint-config-next` is not added yet. The storefront lints with the 05 §9 React preset, and the Next.js rules join when the storefront grows past the reference pages.

**Decided for F30.12:** `apps/hosted-checkout` adds the devDependencies `axe-core` 4.14.1, `jsdom` 31.0.1 and `@testing-library/react` 16.3.3, the versions `apps/admin` already uses, for its accessibility tests.

**Decided for F24.13 (user decision, 2026-12-16):** `nodemailer` 10.6.7 joins `apps/api` for the generic `smtp` messaging connector (F24 §16.2), replacing the hand-written SMTP client on `node:net`/`node:tls`: a standard, maintained SMTP client (STARTTLS, implicit TLS, AUTH, pipelining, timeouts) instead of protocol code we would maintain ourselves. It ships its own type declarations, so `@types/nodemailer` is not added. Only its SMTP transport is used; MIME is still built by the shared builder (SES sends the same raw message) and handed over as `raw`. Recorded before the dependency was added.

**Decided for F19.9:** `liquidjs` 10.31.0 (the LiquidJS of §6.3) is added to `apps/api` for message templates: strict filters, own-property access only, render limit 500 ms, no filesystem (`include`/`render`/`layout` are refused, snippets come from the database through `{% snippet %}`). MJML is not added yet: the code editor stores HTML and the MJML compile arrives with the visual builder (F19.10).

**Decided for F30.3:** `apps/hosted-checkout` takes the same `next` 16.5.1, `react` and `react-dom` 19.3.1 as `apps/storefront` (§1 "Hosted checkout"), no other runtime dependency beyond `@commerce/contracts` and `@commerce/messages`; it lints with the 05 §9 React preset like the storefront.

**Decided for F18.13:** `pdfkit` 0.21.0 (MIT, pure JavaScript, no browser and no native add-on) joins `apps/api` for the internal invoice renderer, with `@types/pdfkit` 0.17.7 as a devDependency and `@expo-google-fonts/noto-sans` 0.4.2 (the OFL Noto Sans TTF files; the PDF standard fonts have no č, ć, š, đ, ž or Cyrillic), whose used glyphs are embedded in each file. Recorded before the dependencies were added.

**Decided for the F30 step by step design:** `@fontsource/barlow` and `@fontsource/barlow-condensed` 5.3.0 (OFL font files, no code) join `apps/hosted-checkout`, so the page serves Barlow itself.

**Decided earlier:** TanStack Table, Geist / Geist Mono, lucide-react, cmdk and class-variance-authority join the admin stack (§1, §3) so that the dashboards follow the accepted design in `design/admin-ui/`; recorded before the dependencies were added.

| # | Question | Default if not decided | Needed by |
|---|---|---|---|
| TS-01 | **Columnar analytics store (R-24, F22 Q15):** ClickHouse Cloud, self-hosted ClickHouse on Railway, or Tinybird? | ClickHouse Cloud in an EU region: managed, and no stateful cluster to run ourselves. Postgres keeps `tracked_event` as the source, so the choice can change later. | Slice F22.26 (T5-A) |
| TS-02 | *Closed 2026-12-22:* Temporal topology is not needed while automations run on Postgres (§5.3, 03 R-30). | — | — |
| TS-03 | When to add a CDN/WAF in front of the APIs. | Add Cloudflare when Storefront API traffic or abuse justifies it. Surrogate-key headers are already emitted. | Post-launch |
| TS-04 | When to add metrics and long-retention logs (Grafana Cloud, Better Stack or Axiom). | Revisit when automations go to production or Railway log retention becomes limiting. | T4-A |
| TS-05 | GraphQL surface for Saleor-style storefront developers. | Not at launch; generate from the registry if demand appears. | Post-launch |
| TS-06 | Postgres BM25 (`pg_search`) availability on Railway Postgres. | Use `tsvector` + `pg_trgm` only. | F22 search slices |
| TS-07 | How merchant `checkout` (and later `api`/`media`) custom hostnames reach our services with managed TLS (F02 §5.10, F30). Railway custom domains per service have count limits and no per-hostname certificate API we control. | **Cloudflare for SaaS (custom hostnames)** in front of `hosted-checkout` only: F02 verification and ACME map to Cloudflare's hostname validation and certificate lifecycle; the APIs stay without a CDN (TS-03). | F02 custom-domain slices (M5 T5-E), before F30.3 |
| TS-08 | HEIC/HEIF decoding for F09.3: the prebuilt libvips of `sharp` reads AVIF but not HEIC. A wasm decoder (`libheif-js`) or a libvips build with libheif in the worker image. | Accept HEIC/HEIF uploads (sniffed, stored, scanned) and fail processing with `IMAGE_FORMAT_UNSUPPORTED` until a decoder is chosen. | Before F09.3 reaches production (T0-D) |
