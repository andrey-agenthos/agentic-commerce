# 91 — Delivery Plan: Milestones, Parallel Tracks, Critical Path

The 28 feature specs define **475 build slices** (`Fxx.n`, see §16 "Build slices" in each doc). Each slice is sized for one agent: it lists its tables, operations, UI, dependencies and acceptance criteria. This plan groups the slices into milestones and **parallel tracks**: tracks within a milestone can be built by separate agents at the same time once their dependencies are merged.

| Module | Slices | Module | Slices | Module | Slices |
|---|---|---|---|---|---|
| F01 Identity | 14 | F10 Inventory | 15 | F19 Campaigns | 35 |
| F02 Orgs/RBAC | 22 | F11 Cross-sell/Bundles | 18 | F20 Loyalty | 15 |
| F03 Billing | 15 | F12 Taxes/Price lists | 12 | F21 Content/SEO | 15 |
| F04 Dev platform | 25 | F13 Discounts | 20 | F22 Search/Analytics | 32 |
| F05 Settings/Channels | 14 | F14 Customers | 16 | F23 Import/Export | 14 |
| F06 Attributes | 14 | F15 Checkout | 15 | F24 Integrations | 18 |
| F07 Products | 18 | F16 Payments | 13 | F25 Dashboard shells | 18 |
| F08 Categories | 13 | F17 Shipping | 13 | F18 Orders | 18 |
| F09 Media | 15 | F26 UI Localization | 11 | F27 Storefront layouts | 15 |
| F30 Hosted checkout | 12 | | | | |

---

## Ground rules for agent-built slices

1. **Read before building:** `01-conventions.md`, `02-entity-registry.md`, `03-cross-module-contracts.md`, the module doc, and the docs of every dependency named in the slice. Every slice that touches the database also follows `06-auth-and-tenancy.md` §2–3 (RLS policy per table, scoped transaction); F01 and F14 slices follow all of it.
2. **Definition of done:** migrations, operations (Admin + Storefront where specified), MCP exposure through the F04 operation registry, events through the outbox, audit entries, permission checks incl. channel extractor, the slice's acceptance criteria as automated tests, and the slice's dashboard UI when the slice includes one.
3. **Contract-first:** when a slice consumes another module's operation that isn't built yet, build against the interface named in the spec and use a stub. Never reach into another module's tables directly; go through its operations or events.
4. **One writer per module per milestone track.** Two agents never edit the same module's tables at the same time.

---

## M0 — Platform foundation (≈ 4 parallel tracks)

Goal: a logged-in user can create an org, store and environment; every later slice gets the API gateway, events, audit, permissions and MCP for free.

**Bootstrap (done before the tracks, 2026-12-04).** One agent set up what every track shares, so parallel tracks do not collide on root files: the pnpm/Turborepo workspace, `packages/config` (tsconfig presets, base ESLint preset, Prettier), `packages/db` with the scoped transaction (06 TN-05–TN-07), column and RLS helpers, the TN-04 catalog test, a Testcontainers harness and the baseline migration (extensions, role grants), an empty `apps/api` (NestJS on Fastify, health probes), docker-compose (Postgres, Redis), GitHub Actions CI and the root `CLAUDE.md`. The "RLS/tenancy helpers" of F02.1 are therefore done; F02.1 builds its tables on them. The operation registry and error model stay in F04.1, and the `apps/admin` scaffold and React lint preset stay in F25.1.

| Track | Slices (in order) | Notes |
|---|---|---|
| **T0-A API & events** | F04.1 gateway skeleton → F04.5 list/filter library → F04.6 idempotency → F04.8 outbox & relay → F04.2 env API keys → F04.16 MCP server core (API key / personal token auth only; the OAuth path is switched on in M4) → F04.17 MCP safety | **Critical path.** MCP stage 1: developers and agent-built slices use it from day one. Every module registers operations here; MCP comes along automatically. |
| **T0-B Identity & tenancy** | F01.1 → F01.2 → F01.3 → F02.1 → F02.2 → F02.3 → F02.4 → F02.10 audit write path → F02.13 store & env provisioning | Permission catalog seeded from F02 §11.2 incl. §11.2.3. |
| **T0-C Dashboard shell** | F25.1 shell & routing → F25.2 nav & permission-aware UI → F25.4 list framework → F25.6 detail/form framework → F25.7 shared inputs | Uses stubs for API until T0-A lands. |
| **T0-E UI localization (core)** | F26.1 message format, extractor & lint → F26.2 locale registry & catalog builds → F26.3 client runtime (with T0-C) ∥ F26.4 server runtime & error envelope (with T0-A) | **Must land before any module writes UI text**: from M0 on, every slice declares messages (S-11); an English-only stub runtime is acceptable until F26.3/F26.4 land. |
| **T0-D Shared libraries** | F21.1 rich-text block library (moved up, S-09) → F05.1 reference data → F05.2 store settings → F09.1+ media upload/core (first 3 F09 slices) | Media & rich text are needed by the catalog. |

Exit criteria: sign up → create org → create store (production env) → issue a secret key → call `store_settings.get` via API **and via MCP** → audit entry visible. The shell renders in `en` and the pseudo-locale `en-XA` with no hard-coded strings (lint green).

## M1 — Store foundation & catalog (≈ 5 tracks)

| Track | Slices | Depends on |
|---|---|---|
| **T1-A Channels & locales** | F05.3 channels → F05.4 channel settings provider registry & wizard → F05.7 locales → F05.9 translation core | M0 |
| **T1-B Attributes → products** | F06.1 → F06.2… (attribute types & renderer) → F06 product types → F07.1 product & variant core → F07 channel listings & pricing → F07 media linking → F07 product editor UI | M0, T1-A (listings need channels) |
| **T1-C Categories & collections** | F08.1 category tree → F08 primary/secondary categories → F08 collections (manual) → F08.7 tags → brands | F07.1 |
| **T1-D Media library** | Remaining F09 slices: processing pipeline, transforms, video, picker UI | T0-D |
| **T1-E Taxes** | F12 tax classes & rates → channel tax config → flat-rate engine | T1-A |
| **(parallel, low coupling)** | F26.5 language & region settings, F26.6 translation console · F02.5–F02.9 members, invitations, custom roles, security policy · F04.9–F04.10 webhooks · F25.5, F25.8, F25.12 views, channel filter, command palette | M0 |

Exit criteria: a catalog manager creates product types with typed attributes, products with variants and per-channel prices, categories and collections, and uploads media. The products are readable through the Storefront API.

## M2 — Commerce primitives (≈ 6 tracks)

| Track | Slices | Depends on |
|---|---|---|
| **T2-A Inventory** | F10 warehouses → stock & ledger → channel inventory settings → reservations/allocations (incl. C-04 reference types) → availability per channel/destination | F07 |
| **T2-B Customers** | F14 customer core & addresses → storefront auth → groups → account API | M0, F05 |
| **T2-C Shipping** | F17 zones & methods (flat/price/weight) → availability algorithm → click & collect → pickup points | T2-A |
| **T2-D Discounts core** | F13.1 → F13.2 predicates → F13.3 promotion lifecycle → F13.4 materialization & price caches → F13.5 engine core → F13.9 vouchers → F13.10 redemption | F07, F08, F14 (eligibility stubs ok) |
| **T2-E Payments core** | F16.1 config → F16.2 transaction ledger → F16.3 session flow → F16.4 connector framework + Monri (with F24.11) → F16.5 staff actions → F16.6 offline methods | F05, F24 core (F24 framework slices) |
| **T2-F Storefront layouts core** (03 R-26) | F27.1 definitions library → F27.2 clients & push → F27.3 layouts core → F27.4 publish & revisions ∥ F27.5 translations → F27.6 Storefront API; F27.7 SDK & CLI alongside the reference storefront (90 §B5) | F05 channels & locales, F07.1, F08.1, F09 core, F21.1, F04.15 |

Exit criteria (layouts): the reference storefront renders home, category, product and cart-drawer templates through `<LayoutZone>`; CI runs `layouts check` and `layouts push`; an MCP session changes a hero product as a draft, previews it with a token and publishes it, and the page revalidates.

## M3 — Transaction flow = **MVP** (≈ 3 tracks, highest coordination)

| Track | Slices | Depends on |
|---|---|---|
| **T3-A Checkout** | F15.1 → F15.2 pricing pipeline skeleton → F15.3 addresses → F15.4 taxes & price lists → F15.5 discounts & tenders → F15.6 delivery → F15.7 inventory & problems → F15.8 completion → F15.9 payment coupling | M2 all tracks |
| **T3-B Orders** | F18.1 → F18.2 creation from checkout → F18.3 payment aggregation → F18.5 status engine & cancellation → F18.6 fulfillment core → F18.9 refunds → F18.16 storefront order API | F15.8 |
| **T3-C Transactional notifications** | F19.7 providers & senders → F19.8 consent/suppression → F19.9 templates & Liquid → F19.11 send pipeline → F19.12 transactional notifications → F19.35 ready for marketing (saves sign-up consent, preference page, message log) | F14, F18 events |

**MVP definition (end of M3):** one store, multiple channels, full typed catalog, inventory, shipping (manual rates), taxes (flat rates), promotions & vouchers, Monri (cards, instalments, wallets the merchant has enabled) + manual payments, checkout → order → fulfill → refund, transactional emails, storefront layouts core (F27.1–F27.7: developer-defined sections, layouts edited through the Admin API and MCP). All of it works through the dashboard, the Admin/Storefront APIs and MCP.

**First merchant (Bosnia and Herzegovina, 90 §K):** the MVP must run a `BA – BAM` channel with 17 % VAT, `bs`/`hr`/`sr` content locales, Monri in BAM and cash on delivery. Real sales in BiH also need **fiscalization** (90 §B13, F24.14) and, for courier labels, `bh_posta_express` / `bex_express` (F24.12). If the merchant goes live at the end of M3, pull those slices forward from T5-D into M3 as a fourth track; the fiscalization design pass must be done before M3 starts.

## M4 — Growth (≈ 8 tracks, mostly independent)

| Track | Slices |
|---|---|
| **T4-A Campaigns & automation** | **Campaigns MVP first** (03 R-29, F19 §16.0; all part 1): F19.34 plain-language layer → (F19.5 audiences ∥ F19.10 email editor ∥ F19.13–F19.15 engine) → (F19.19 one-time emails ∥ F19.20 results ∥ F19.18 step editor) → F19.21 four ready-made automations. It needs no tracking, so it can ship on its own. **Then the full scope** (part 2 of the split slices): F19.2 tracking → F19.26 auto-capture → F19.27 tracking health → F19.28 storefront analytics SDK (used by the reference storefront, 90 §B5) → F19.3 projection → F19.5–F19.6 segments → F19.13–F19.15 journeys → F19.18 canvas UI → F19.21 recipes R1–R8 (abandoned cart first) → F19.20 attribution → F19.22 R9–R23 → F19.19 broadcasts → **campaign hub** (03 C-25, R-27): F19.29 campaign core & links → F19.30 Campaigns area (Automations, Broadcasts tabs) & UTM inheritance → F19.31 calendar & launch check → F19.33 MCP composites; F19.32 results follows in M5 after T5-A sessions & attribution. C-25 owner additions ride on their tracks: F13 available offers (T4-C), F20 bonus-points trigger (T4-D), F22/F24 CDP forwarding (T5-A), F21 llms.txt & Markdown (T5-C) |
| **T4-B Cross-sell & bundles** | F11 relations core & manual editor → rules → bundles (fixed, F15/F18 contract C-01) → placements & storefront API → co-purchase mining → AI suggestions → post-purchase upsell (needs F16.8) |
| **T4-C Discounts advanced** | F13.6 line offers (BXGY, bundle offers) → F13.7 shipping & gifts → F13.8 budgets/combinability → F13.11 hints & simulator → F13.12–F13.14 gift cards & store credit → F13.16–F13.19 UI |
| **T4-D Loyalty & referrals** | F20 program & ledger → earn rules → tiers → rewards & checkout redemption (C-17) → referrals |
| **T4-E Search** | F22 index pipeline → storefront search & facets → merchandising rules → search analytics |
| **T4-F Orders advanced** | F18.4 draft orders → F18.10 editing → F18.11 returns → F18.12 exchanges → F18.13 invoices → F18.14 unpaid orders → F18.15 risk |
| **T4-G MCP for merchants** (stage 2) | F04.12 OAuth 2.1 authorization server (consent screen, PKCE, refresh rotation, revoke) → F04.13 dynamic client registration & client metadata documents (so Claude, ChatGPT, Cursor and other MCP clients register themselves) → F04.19 composite tools, part 1: catalog, inventory, orders, customers, discounts (the modules finished by M3) → F04.24 Store › Developers › MCP screen + F04.25 OAuth parts (connected AI clients, per-client revoke, "Connect your AI" instructions for Claude/ChatGPT/Cursor) | Off the critical path. Needs M3 (operations to expose) and F26.4 (localized MCP error messages). |
| **T4-H Layout editing UI** | F27.8 storefronts screen → F27.9 layout form editor → F27.10 reference index & "used in" |

Exit criteria (MCP): a merchant adds their store as a connector in Claude or ChatGPT by signing in with their dashboard account and approving the consent screen (no API key copying), asks for out-of-stock products in the `PL – PLN` channel, and creates a voucher. The write step shows a dry-run preview and asks for confirmation, the audit log records actor `agent` together with the user and client, the session sees only what the user's role and channels allow, and revoking the client in the dashboard ends the session immediately.

## M5 — Operations & scale (≈ 7 tracks)

| Track | Slices |
|---|---|
| **T5-A Analytics** | F22 rollups → F22.26 event analytics store → F22.15 sessions & F22.27 traffic sources & behaviour reports → report library → builder → scheduled reports → external forwarding (GA4/Meta CAPI) |
| **T5-B Import/export** | F23 framework → product/variant importer → exporters → bulk operations → migration importers |
| **T5-C Content & SEO** | F21 page types/pages → menus → redirects (auto on slug change) → sitemaps → SEO audit |
| **T5-G Storefront layouts advanced** | F27.11 visual editor → F27.12 scheduling & section visibility (F21.3 page targets switch on when T5-C lands) |
| **T5-D Integrations catalog** | F24 connectors by priority: BiH first (90 §K) — `fiscal_ba` (F24.14), BH Pošta Express and BEX Express (F24.12) unless already pulled into M3; then Stripe (first post-MVP PSP), PayU/P24/BLIK (F16.12), InPost/DPD/DHL (F17), Fakturownia/KSeF (F18 invoices), SES/Postmark/Twilio/Infobip Viber (F19), Avalara (F12), Algolia/Typesense (F22), Allegro & Google Merchant feeds |
| **T5-E Platform** | F03 billing & metering (all) · F02.14–F02.20 environment lifecycle, snapshots, clone, config promotion, custom domains · F01 MFA/SSO/SCIM · F04.14–F04.15 API versioning, storefront conventions · F04.20–F04.22 apps & extensions · **MCP stage 3:** F04.18 resources, prompts, one org-level endpoint with `environment_select`, custom toolsets · F04.19 composite tools, part 2 (marketing, automation, loyalty, analytics — after F19/F20/F22) |
| **T5-F Dashboard polish** | F25.9–F25.18: notification inbox, home & layouts, setup guide, job tracker, activity feed, app mounts, AI assistant panel (built on the M4 MCP stack, MCP stage 3), responsive, accessibility |

## v1.1 — Settings parity, analytics depth & hosted checkout (after launch, 4 tracks)

T6-A holds small items from the settings walkthrough review (90 §G). Each is a single-agent slice with no cross-module schema changes, so they can run in any order, or be pulled into M4/M5 when an agent is free. T6-B holds the deeper behaviour and customer-insight reports from the analytics review (90 §H); it needs F22.26–F22.27 from M5 T5-A. T6-C holds the remaining F27 layout extras (03 R-26). T6-D builds the hosted checkout (F30, 90 §B4, 03 R-28); it needs the MVP transaction flow (M3), F14 sign-in, F19 auto-capture (M4) and F02 custom domains (M5 T5-E).

| Track | Slices |
|---|---|
| **T6-A Settings parity** | F19.25 channel languages & template variables ∥ F06.14 storefront preview & product-type filter ∥ F06.15 attribute editing ∥ F02.22 store role templates |
| **T6-B Analytics depth** (90 §H) | F22.29 paths & customer habits → F22.31 insights → F22.28 multi-touch attribution → F22.30 warehouse export → F22.32 session-replay links. One F22 writer; the F24 connector halves of F22.30/F22.32 can be built by the integrations track at the same time |
| **T6-C Layouts extras** | F27.13 shared sections & presets ∥ F27.14 promotion & import/export ∥ F27.15 definition migrations (one F27 writer) |
| **T6-D Hosted checkout** (03 R-28) | F30.1 settings core → F30.2 hosts, managed key & readiness → (F30.3 app shell ∥ F30.4 handoff) → F30.5 contact & delivery → F30.6 codes & summary → F30.7 payment → F30.8 confirmation & order page → (F30.9 links ∥ F30.10 express wallets) → F30.11 dashboard → F30.12 hardening & compliance. F30.11 can start after F30.1 with stubbed previews. 2 agents: one on F30 tables and ops (F30.1, F30.2, F30.4 server side), one on `apps/hosted-checkout` |

The two MVP items from the same review have no slices of their own: they are part of F10.2 (*No shipping zone* warning, M2) and F13.13/F13.19 (gift-card expiry units, M4 T4-C).

> **Ordering note:** F03 billing is not needed to *build* the product, but metering hooks (S-03 `usage.record`) are called from M0 onward against a no-op meter. Ship real billing before the first paying customer.

## First storefront pull-ahead (Olymp Sport, web-shop-app)

The first merchant's storefront (`web-shop-app`, a separate repository) is planned in its own phases (`B1A.n` = phase 1A items, `W0.n` = workspace setup). The parts of later slices it needs are built ahead, each as an MVP part recorded in the owning feature doc; the rest of the slice stays in its track above.

| Item | Built ahead | Recorded in |
|---|---|---|
| B1A.1 | `best_selling` and `discount` sorts; first part of the sales ledger and `analytics_daily_product` | F07 "B1A.1 build note", F22 "B1A.1 as built" |
| B1A.2 | System facets `price`, `on_sale`, `in_stock` in the DB facets | F06 "Built in F06.9" (Facets), F22 "B1A.2 as built" |
| B1A.3 | Attribute public ids in storefront attribute reads; category facets with `attribute_slug` | F06 "B1A.3 as built", F08 "B1A.3 as built" |
| B1A.4 | `badge_in_storefront`, `is_key_spec` | F06 "B1A.4 as built" |
| B1A.7, B1A.9 | F11.1, F11.2 relations and the F11.7 `recommendations.get` MVP | F11 "Build status of F11.1, F11.2 and the F11.7 MVP" |
| B1A.10, B1A.21 | `search.suggest` database fallback; list parameters as JSON text in GET queries | F22 "B1A.10 as built" |
| B1A.13 | Sign-up consent through F19 `consent.subscribe` | F14 §9 `customer.register` |
| B1A.16 | F21.3 pages, F21.5 redirects, F21.7 menus, F21.9 sitemaps (MVP parts) | F21 §16 "as built" notes |
| B1A.20 | `compare_at_min` in the Storefront `pricing_range` | F07 "B1A.20 build note" |
| B1A.11 | A product type change purges the cached Storefront responses of its products (`pty_<id>` tag) | F04 cache purge table |
| B1A.15 | hreflang `seo.alternates` on `storefront_product.get` from the F05 URL templates | F07 "B1A.15 build note" |
| B1A.18, B1A.19 | The API runs the media pipeline (`MEDIA_PIPELINE_INTERVAL_MS`); media objects on disk for development (`MEDIA_STORAGE=fs`) | F09 implementation note (F09.3) |
| — | F14.12 reviews, F22.1–F22.5 search, F04 `X-Shopper-IP` and server bucket, F09 local media origin, F27 `hide_when_empty` fix | F14 §16 "F14.12 build notes", F22 "F22.1"–"F22.5 as built", F04 BR-F04-10a/b, F09 §8.5.1, F27 §8.7 and §16 F27.6 notes |

**W0.3 Olymp dev seed.** `pnpm db:seed:olymp` (`apps/api/src/seed/olymp.ts`, `olymp-seed.ts`) runs the `pnpm db:seed` dev user and demo organization, then creates the stores `fitnesoprema` and `proteini` in that organization through the store provisioning service (production environment only, no sandbox), waits for provisioning, and mints one live secret key named `olymp-seed` per environment (a rerun revokes the previous one). It writes `{ stores: [{ slug, api_url, secret_key }] }` to `OLYMP_SEED_OUT` (default `.local/olymp-seed.json`, git-ignored, mode 600), where web-shop-app's `seed:catalog` reads it and creates locales, channel, publishable key and catalog through the Admin API. It refuses to run with `NODE_ENV=production` or against a database host other than `localhost`, `127.0.0.1` or `::1`. Like the dev seed, it is local tooling that writes the platform's own provisioning and `api_key` rows directly; it is never part of a deployed app.

## Critical path

```
F04.1 → F04.8 → F02.1–F02.4 → F05.3/F05.4 → F06.1 → F07.1 → F07 listings
      → F10 stock/reservations → F13.5 engine → F15.2 → F15.8 completion → F18.2 → F18.6 → F18.9
```

Everything else can be parallelized around this chain. The highest-risk integration points are **F15 Step 5b bundle allocation** (C-01), **F15 ↔ F13 ↔ F20 two-pass discount evaluation** (C-17), **F10 concurrent reservations**, and **F16 asynchronous payment methods** (BLIK/P24 webhooks arriving before the redirect returns). Each of these should get a dedicated integration-test slice.

## Suggested agent staffing

- M0: 5 agents (incl. UI localization track T0-E) · M1: 5 · M2: 6 (incl. layouts track T2-F) · M3: 3 (+1 integration tester) · M4: 8 (incl. MCP track T4-G, layout editing T4-H; campaign hub rides on T4-A) · M5: 7.
- Keep one **spec steward** agent per milestone. It updates 03-cross-module-contracts when an implementation reveals a contract gap, and nobody changes a contract silently.
- **Localization:** F26.7–F26.10 (overrides, storefront messages, apps, RTL hardening) run in M2–M4 alongside other tracks. F26.11 (professional translation of `bs`, `hr`, `sr`, `pl`, `de` to GA and the beta languages; `bs`, `hr` and `sr` go first, for the first merchant) runs continuously and **gates launch**. Content-complete modules hand their namespaces to translation at the end of each milestone.
- **MCP staging:** stage 1 (M0) tools generated from the operation registry, key/token auth, safety — for developers. Stage 2 (M4, T4-G) OAuth sign-in for Claude/ChatGPT/Cursor, curated composite tools for core commerce — merchants can manage their store through MCP. Stage 3 (M5) resources, prompts, org endpoint, remaining composite tools and the in-dashboard AI assistant. The operation-registry rule (every operation declares inputs, permissions and a description) applies from the first slice so that no module needs MCP rework later.
