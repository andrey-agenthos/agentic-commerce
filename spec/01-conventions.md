# 01 — Global Conventions & Cross-Module Contracts

> Amended in spec review (2026-12-02): see `03-cross-module-contracts.md` for platform service interfaces (S-xx), point-to-point contracts (C-xx) and review decisions (R-xx).

> **Normative.** Every feature spec (F01–F25) MUST follow this document. When a feature spec conflicts with this file, this file wins unless the feature spec explicitly says "Deviation from 01-conventions §X" and justifies it.

---

## 1. Tenancy & hierarchy

```
Platform
└── Organization (org)                    ← billing, members, roles, SSO, org API keys
    └── Store (str)                       ← a brand / business line; owns N environments
        └── Environment (env)             ← ISOLATED commerce data set (production, staging, development, sandbox)
            └── Channels, Products, Orders, Customers, Automations, ...
```

| Level | Key column | Isolation | Notes |
|---|---|---|---|
| Platform (global) | — | — | `user_account`, reference data (countries, currencies), plans, integration catalog |
| Organization | `organization_id` | Logical | Org-domain tables (members, roles, billing, SSO, org audit log) |
| Store | `store_id` | Logical | Grouping of environments; carries name, branding, default region |
| Environment | `environment_id` | **Hard** (the commerce tenant key) | **Every commerce table carries `environment_id NOT NULL`**. Row-level security / query scoping is enforced on it. No query may ever cross environments except platform jobs explicitly marked "cross-env" (e.g. environment clone, billing aggregation). |

Rules:

- **T-1** Every store-domain table has `environment_id uuid NOT NULL REFERENCES environment(id)`; it is the first column of every composite unique index and of every secondary index (`(environment_id, ...)`).
- **T-2** Foreign keys between commerce tables must reference rows in the same environment. Implementation: composite FKs `(environment_id, x_id)` or enforced in the service layer + DB trigger; spec authors simply write `FK → product.id` and it is understood to be same-environment.
- **T-3** Each Store has exactly one `production` environment and 0..N non-production environments (`staging`, `development`, `sandbox`). Non-production environments: payment providers forced into test mode, outbound messaging restricted to allow-listed recipients (see F19), webhooks allowed.
- **T-4** An environment lives in exactly one **region** (`eu-central`, `us-east`, …). Data never leaves its region except for platform-level billing aggregates.
- **T-5** "Store dashboard" always operates on one environment at a time (environment switcher in header, like Stripe test/live). "Organization dashboard" operates on org + store + environment metadata only, never on commerce data.

## 2. Naming

- Tables: `snake_case`, **singular** (`product`, `product_variant`, `order_line`). Reserved words are avoided by renaming: the user table is `user_account`, the order table is `sales_order`.
- Join tables: `<a>_<b>` in ownership order (`product_category`, `collection_product`).
- Columns: `snake_case`. Booleans start with `is_`, `has_`, `can_`, `allow_` (e.g. `is_published`). Timestamps end with `_at`, dates with `_on`. Foreign keys end with `_id`.
- Enums: lowercase snake_case string values (`partially_fulfilled`). Stored as `text` with `CHECK` constraint (or native enum); spec writes `enum(a|b|c)`.
- Events: `<domain>.<entity>.<past_tense_verb>` — e.g. `order.fulfillment.created`, `checkout.abandoned`. Storefront behavioural events: `snake_case` verbs, e.g. `product_viewed`.
- Permissions: `<resource>:<action>` — e.g. `products:read`, `products:write`, `orders:refund`. See §10.
- API operations: `<resource>.<verb>` — e.g. `product.create`, `order.fulfill`. MCP tool name is the same with `_` instead of `.`: `product_create`.

## 3. Identifiers

- Primary key: `id uuid` (UUIDv7, time-ordered). Never expose sequential integers except human numbers below.
- Public/API IDs are **prefixed, base62-encoded** forms of the UUID: `prd_3x9K…`. Prefix registry: `02-entity-registry.md`. The API accepts and returns only prefixed IDs; the DB stores raw UUIDs.
- Human-facing numbers (order #1042, return #R-0007, invoice numbers) are separate columns (`number`) generated from per-environment sequences; format configurable in store settings (F05).
- `slug`: `text`, lowercase, `[a-z0-9]+(?:-[a-z0-9]+)*`, max 255, unique per `(environment_id, entity)`; auto-generated from name, editable, old slugs produce redirects (F21 `url_redirect`) when the entity is published.
- `external_reference text NULL`: present on every major merchant-managed entity (product, variant, category, collection, customer, order, warehouse, …) for ERP/PIM IDs; unique per `(environment_id, entity)` when not null. API accepts `external_reference` anywhere an ID is accepted (`ext:<value>` syntax).

## 4. Standard columns

Every mutable entity table has (spec authors may write "＋ standard columns"):

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | UUIDv7 |
| `environment_id` | uuid NOT NULL | (commerce tables only) |
| `created_at` | timestamptz NOT NULL default now() | UTC |
| `updated_at` | timestamptz NOT NULL default now() | bumped on every write |
| `created_by` | actor_ref NULL | see §8 Actor |
| `updated_by` | actor_ref NULL | |
| `version` | integer NOT NULL default 1 | optimistic locking; API mutations accept `expected_version` |
| `metadata` | jsonb NOT NULL default '{}' | **public** metadata, readable by storefront API |
| `private_metadata` | jsonb NOT NULL default '{}' | admin/app-only |

- **Soft delete** (`deleted_at timestamptz NULL`) is used ONLY where the spec says so (orders are never deleted; products/customers use soft delete with 30-day purge; join rows are hard-deleted). Unique indexes on soft-deleted tables are partial (`WHERE deleted_at IS NULL`).
- `actor_ref` is stored as two columns: `<x>_by_type enum(user|app|api_key|customer|system|automation|integration|agent)` (`agent` = MCP session; the audit entry also records the acting user/key — 03 R-18) and `<x>_by_id uuid NULL`. In tables the spec may write `created_by actor_ref` meaning both columns.
- Metadata keys: max 100 keys, key ≤ 128 chars, value JSON ≤ 4 KB; total ≤ 64 KB. Keys prefixed by app namespace (`app.<app_id>.…`) are writable only by that app.

## 5. Data types

| Concept | Storage | Notes |
|---|---|---|
| Money | `<name>_amount numeric(19,4)` + a `currency char(3)` column on the same row | One currency per row. Never store floats. API: `{ "amount": "19.99", "currency": "PLN" }` (string decimal). |
| Percent | `numeric(7,4)` | 0–100 (e.g. `12.5000` = 12.5 %) |
| Quantity | `integer` (units) | Fractional quantities (weight-sold goods) are out of scope for v1; noted in 90-gaps |
| Weight | `weight_grams numeric(12,3)` | Normalized to grams; display unit from store settings |
| Dimensions | `length_mm`, `width_mm`, `height_mm numeric(10,2)` | Normalized to mm |
| Country | `char(2)` ISO 3166-1 alpha-2 | Reference table `country` (F05) |
| Subdivision | `text` ISO 3166-2 (e.g. `PL-14`) | |
| Locale | `text` BCP-47 (`en`, `pl-PL`) | |
| Currency | `char(3)` ISO 4217 | Reference table `currency` with `decimals` |
| Rich text | `jsonb` (block document, EditorJS-compatible structure: `{ "blocks": [ { "type": "...", "data": {...} } ] }`) | Sanitized server-side; plaintext projection stored alongside where searchable (`<field>_plaintext text`) |
| Timestamps | `timestamptz` UTC | Store timezone (F05) used only for display, scheduling and "per-day" reporting |
| JSON config | `jsonb` with a documented JSON-schema in the owning spec | |
| Secrets | `secret_ref text` → KMS-encrypted secret store; never readable via API after creation (write-only, show last 4 chars) | |

### 5.1 Address value object

Used everywhere an address is captured (customer address book rows, checkout/order snapshots as `jsonb`, warehouse, store settings, billing):

| Field | Type | Req | Notes |
|---|---|---|---|
| `first_name` | text ≤ 256 | conditional | |
| `last_name` | text ≤ 256 | conditional | |
| `company_name` | text ≤ 256 | | |
| `street_address_1` | text ≤ 256 | ✔ | |
| `street_address_2` | text ≤ 256 | | |
| `city` | text ≤ 256 | ✔ | |
| `city_area` | text ≤ 128 | | |
| `postal_code` | text ≤ 20 | country rule | normalized per country format |
| `country` | char(2) | ✔ | |
| `country_area` | text ≤ 128 | country rule | ISO 3166-2 when applicable |
| `phone` | text E.164 | | |
| `vat_id` | text ≤ 32 | | for B2B invoices / reverse charge |
| `validation_status` | enum(unvalidated, valid, invalid, overridden) | | address-validation integrations (F24) |

Validation uses per-country format rules (Google i18n address data). Orders store an immutable snapshot; editing a customer address never changes historic orders.

## 6. Money, rounding & the pricing pipeline (cross-module contract)

### 6.1 Rounding

- Internal precision 4 decimals; values are rounded to the **currency's minor unit** (`currency.decimals`) with **ROUND_HALF_UP** at these points only: (a) unit price after each discount step, (b) line total, (c) each tax amount per line and per shipping, (d) each discount allocation. Totals are sums of already-rounded components (never re-rounded), so `total = Σ lines + shipping + taxes − order discounts` holds exactly.
- Order-level discounts are **allocated** to lines proportionally to line subtotal, remainder (cents) assigned to the largest line. Allocation is persisted (needed for tax, refunds, returns).

### 6.2 Net vs gross

Each channel (F12 `channel_tax_config`) declares `prices_entered_with_tax` (gross catalog prices, typical EU B2C) or not (net, typical US/B2B). Discounts apply to the entered basis; taxes are then extracted (gross) or added (net). Every computed line exposes both `unit_price_net/gross`, `total_net/gross`, `tax_amount`, `tax_rate`.

### 6.3 Canonical calculation order (owned by F15, used by F18 draft orders & order edits)

```
for each line:
  1. base_unit_price      = F12 price-list price (customer/group/channel, quantity tier)  ?? F07 variant_channel_listing.price
  2. catalogue_unit_price = F13 best catalogue promotion applied to base_unit_price (per unit)
  3. line offers          = F13 line-level offers: bundle offers, BOGO / buy-X-get-Y, quantity-tier promotions,
                            applied in promotion priority order, respecting combinability
subtotal = Σ line totals
  4. order offers         = F13 order-level promotions (subtotal predicates), then voucher code(s), then
                            F20 loyalty reward redemptions (modelled as F13 discount of source=loyalty)
                            → allocated to lines (§6.1)
  5. shipping             = F17 delivery method price for the chosen method (computed on post-discount subtotal & weight)
                            − F13 shipping discounts (free-shipping vouchers/promotions)
  6. taxes                = F12 tax engine (flat rates or tax app sync webhook) on discounted lines + shipping
  7. total                = Σ line totals + shipping + taxes(net mode)    (gross mode: taxes are included)
  8. tenders              = F13 gift cards, then F13 store credit, then F16 payment transactions
     amount_due           = total − Σ tenders applied
```

- Gift cards and store credit are **tenders** (reduce amount due, do **not** reduce the tax base). Loyalty reward redemptions are **discounts** (reduce tax base).
- Every applied discount is recorded with the shape **AppliedDiscount** (owned by F13; stored by F15 in `checkout_discount` and by F18 in `order_discount`):
  `{ id, scope: line|order|shipping, line_id?, source: promotion|voucher|bundle_offer|loyalty|manual|price_list, source_id, promotion_rule_id?, voucher_code?, name, reason, value_type: fixed|percentage|fixed_price, value, amount, currency, allocations: [{line_id, amount}] }`.
- Calculation is **deterministic and idempotent**: same input snapshot ⇒ same output. Inputs are hashed (`price_hash`) so recalculation can be skipped when nothing changed. Prices on a checkout are recomputed at most once per mutation and are marked `prices_expire_at` (default 1 h) after which they are refreshed lazily.

## 7. Inventory contract (owned by F10, used by F15/F18)

- Quantities per `stock` row (variant × warehouse): `quantity_on_hand`, `quantity_allocated`, `quantity_reserved`. **Available = on_hand − allocated − reserved** (never negative unless backorders allowed).
- **Reservation** (optional per channel, F10 `channel_inventory_settings.reservation_enabled`): created when a line is added to a checkout that has an email or is authenticated; expires (`reservation_ttl_minutes`, default 20) and is refreshed on checkout activity.
- **Allocation**: created when an order is created (or, if channel setting `allocate_on = payment`, when it becomes paid). Converted from reservation when present. Strategy per channel: `prioritize_sorting_order` (channel_warehouse.sort) or `prioritize_high_stock`, optionally `split_allowed`.
- **Deduction**: when a fulfillment reaches status `fulfilled` (not at creation, 03 R-06), `on_hand -= qty` and the allocation is released. Returns with restock increase `on_hand`.
- Every change to `on_hand` or `allocated` writes a `stock_movement` ledger row (F10); `quantity_on_hand` is the cached sum. Reservations are transient and are not ledgered.
- Reservations may reference a checkout line, a post-purchase offer or a draft order line (03 C-04).

## 8. Actors, audit, and activity

- **Actor** = `{type: user|app|api_key|customer|system|automation, id}`. Every mutation records its actor.
- **Audit log** (F02 `audit_log_entry`) captures every admin mutation (who, when, what, before/after diff for scalar fields, IP, user agent, API key id, MCP session id). Retention: 1 year default (plan dependent). Org-level and environment-level entries share the table.
- **Timelines** (business history shown in UI) are separate, domain-specific tables (`order_event`, `customer_event`, `gift_card_event`) owned by their modules.

## 9. Events, outbox & webhooks (cross-module contract; infrastructure owned by F04)

### 9.1 Envelope

```json
{
  "id": "evt_…",                    // unique, used for idempotency by consumers
  "type": "order.created",
  "schema_version": 1,
  "occurred_at": "2026-12-02T10:15:00Z",
  "organization_id": "org_…",
  "store_id": "str_…",
  "environment_id": "env_…",
  "actor": { "type": "user", "id": "usr_…" },
  "subject": { "type": "order", "id": "ord_…" },
  "data": { … },                     // per-event payload: the full resource snapshot after the change, plus "changes" for *.updated
  "correlation_id": "…",             // request id
  "causation_id": "evt_…"            // event that caused this one (automation chains)
}
```

- Events are written to `domain_event` (transactional outbox, same DB transaction as the state change), then fanned out to: async webhooks (F04), automation engine (F19), search indexer (F22), analytics (F22), recommendations (F11), loyalty (F20), audit.
- Delivery semantics: **at-least-once**. First delivery attempts are ordered per `subject.id`; retries may reorder unless the webhook endpoint opts into `strict_ordering` (03 R-03). Consumers dedupe by `id`.
- `*.updated` events carry `data.changes: { field: [old, new] }` for top-level scalar fields.
- Each feature spec lists its events in a section "Events" with: name, trigger, payload notes. The **core event catalog** consumed across modules is fixed in `02-entity-registry.md §4`; modules may add more.

### 9.2 Synchronous extension points ("sync webhooks")

Some flows call out synchronously to apps (timeout default 10 s, max 20 s), e.g. `checkout.calculate_taxes`, `shipping.list_methods_for_checkout`, `payment.gateway_initialize_session`, `checkout.filter_shipping_methods`, `order.calculate_taxes`. They are defined by the owning module, registered in F04, and must specify the fallback when the app fails (fail-open vs fail-closed).

## 10. Permissions & RBAC (model owned by F02)

- Permission code format `<resource>:<action>`; actions: `read`, `write` (create+update), `delete`, plus resource-specific ones (`orders:refund`, `orders:fulfill`, `customers:impersonate`, `automations:publish`, `exports:run`).
- Two scopes: **organization permissions** (`org.*` resources: `org.members:write`, `org.billing:read`, `org.stores:write`, `org.api_keys:write`, …) and **environment permissions** (commerce resources). A role is either org-level or store-level.
- Store-level role assignments may be restricted to specific stores, environments, and **channels** (staff restricted to channel "PL" see only orders/checkouts/listings of that channel).
- Each feature spec lists the permission codes it introduces in a "Permissions" section. F02 aggregates them into the permission catalog. System roles: `Owner`, `Admin`, `Billing manager`, `Developer` (org-level), and `Store admin`, `Catalog manager`, `Order manager`, `Marketing manager`, `Customer support`, `Read-only` (store-level).
- API keys, apps, and MCP sessions get permissions from the same catalog (F04); an MCP session acting for a user can never exceed that user's permissions.

## 11. API conventions (owned by F04; every module defines its operations)

- Three API surfaces, all available from day one:
  1. **Admin API** — authenticated by user session (dashboard), secret API key, app token, or OAuth access token. Full CRUD per permissions.
  2. **Storefront API** — publishable key (+ optional customer access token). Read published catalog per channel, manage own checkout/account. Never exposes `private_metadata`, cost prices, or unpublished data.
  3. **MCP server** — every Admin API operation is exposed as an MCP tool by default (name `resource_verb`); destructive tools are annotated `destructiveHint`; read tools `readOnlyHint`. Modules may add composite "agentic" tools (e.g. `catalog_bulk_update_prices`).
- The wire protocol (GraphQL and/or REST) is an implementation choice (decided: REST + OpenAPI generated from one operation registry, see `04-tech-stack.md` §4.2); specs describe operations as: **name, input fields, output, permission, side effects/events, errors**.
- Lists: cursor pagination (`first`/`after`, max 100), filter object, sort (`field`, `direction`), `search` (full-text). All list operations accept `channel` where channel-dependent.
- Writes accept `expected_version` (optimistic locking ⇒ `CONFLICT` error) and `Idempotency-Key` (24 h retention).
- Errors: `{ code: UPPER_SNAKE, field?: "path.to.field", message, message_key, params?, details? }` — `message` is rendered in the request's UI language (§17), `message_key` + typed `params` let clients re-render it; `code` is the stable contract. Standard codes: `NOT_FOUND`, `INVALID`, `REQUIRED`, `UNIQUE`, `CONFLICT`, `PERMISSION_DENIED`, `RATE_LIMITED`, `PLAN_LIMIT_EXCEEDED`, `DEPENDENCY` (cannot delete because referenced), `STATE_TRANSITION` (illegal state change). Modules add domain codes (`INSUFFICIENT_STOCK`, `VOUCHER_NOT_APPLICABLE`, …).
- Bulk operations: `<resource>.bulk_<verb>` accept up to 100 items synchronously; larger sets go through F23 bulk jobs.
- Translations: reads accept `locale`; translatable fields fall back to the default locale.

## 12. Translations (model owned by F05; tables owned by each module)

- Translatable fields are marked **[T]** in data-model tables.
- For each entity with [T] fields there is a table `<entity>_translation(environment_id, <entity>_id, locale, <translated fields…>, updated_at, translated_by enum(human|machine), status enum(draft|published), source_hash)`, PK `(<entity>_id, locale)`.
- `source_hash` = hash of the default-locale values when translated; a mismatch flags the translation as **outdated** in the dashboard.

## 13. SEO block (reused by product, category, collection, page, brand…)

Columns on the owning table: `seo_title [T] text ≤ 70`, `seo_description [T] text ≤ 300`, `seo_keywords text[]` (optional), `og_image_asset_id → asset.id NULL`, `canonical_url text NULL`, `noindex boolean default false`, `structured_data_overrides jsonb` (JSON-LD fragments merged into generated schema.org data). Defaults when empty: title ← name, description ← plaintext description truncated to 160 chars.

## 14. Publishing & channel availability (pattern)

Channel-dependent visibility uses `<entity>_channel_listing` rows: `(entity_id, channel_id, is_published, published_at, available_for_purchase_at, visible_in_listings, …)`. An entity is visible on a storefront channel iff a listing exists, `is_published = true` and `published_at <= now()`. Scheduled publishing is achieved with future `published_at` (a scheduler emits `*.published` events when the time passes).

## 15. Limits, performance & data lifecycle (defaults; plan-dependent overrides in F03)

- Max variants per product: 2 000. Max attributes per product type: 200 (product) + 50 (variant selection ≤ 5). Max categories depth: 10. Max checkout lines: 500. Max order lines: 1 000.
- API p95 latency targets: storefront reads < 150 ms (cached), admin reads < 300 ms, checkout price recalculation < 500 ms excluding sync webhooks.
- Personal data deletion (GDPR erasure) anonymizes customer PII in orders while keeping financial records (F14).
- Large append-only tables (`tracked_event`, `domain_event`, `webhook_delivery`, `message_event`, `audit_log_entry`, `stock_movement`) are time-partitioned monthly; retention specified by owning module.

## 16. Feature spec template (all F-docs use these sections, in order)

1. **Summary** (purpose, in scope, out of scope)
2. **Dependencies** (modules it requires / modules that consume it)
3. **Concepts & glossary**
4. **User stories** (by persona: merchant admin, catalog manager, marketer, support agent, developer, shopper, AI agent via MCP)
5. **Data model** — for each table: purpose; column table `| Column | Type | Null | Default | Constraints / FK | Description |`; indexes; notes. Then a `mermaid` `erDiagram`.
6. **Business rules & invariants** — numbered `BR-Fxx-nn`
7. **State machines** (`mermaid stateDiagram-v2`) where applicable
8. **Algorithms & computations** (pseudo-code)
9. **API** — Admin operations, Storefront operations, MCP specifics, sync extension points. Each op: name, input, output, permission, events, errors.
10. **Events** — emitted & consumed
11. **Permissions** — codes introduced
12. **Dashboard UI** — screens, layout, fields & editors, list columns/filters/sort/bulk actions, empty states, validation, keyboard/AI affordances
13. **Edge cases & failure modes**
14. **Non-functional** (limits, performance, retention, security)
15. **Acceptance criteria** — Given/When/Then, numbered `AC-Fxx-nn`
16. **Build slices** — `Fxx.1 … Fxx.n` independently shippable increments, each with dependencies, so parallel agents can build them
17. **Open questions**

## 17. UI localization (owned by F26; every module implements S-11)

The platform UI is **multi-language by design**. These rules are normative for every module, every dashboard screen, every server-generated text and every email to platform users.

1. **Three separate settings, never mixed:** *UI language* (`user_account.dashboard_language`, the language of platform text), *formatting locale* (`user_account.locale`, how numbers/dates/money look and are parsed), *content locale* (F05, the language of merchant content). Changing one never changes the others.
2. **Every user-facing string is a message**: a stable key `<namespace>.<area>.<name>` with an English ICU MessageFormat source, translator description, typed named placeholders and (for short UI elements) a max length. No string literals in UI code, server responses, emails, PDFs or notifications; CI lint enforces it.
3. **Whole sentences only**: no concatenation of translated fragments, no plural/gender logic in code (use ICU `plural`/`select`), lists via the list formatter, money as one `money` placeholder.
4. **Enum values are codes on the wire; labels are messages** (`<ns>.enum.<enum>.<value>`). Permission codes, system roles, nav items, settings cards, alert types and event types have label keys too.
5. **Store keys, not text**, for anything rendered later (notifications, activity/audit sentences, job results, warnings, problems, system timeline entries): `{message_key, params}` with typed params, rendered for each viewer at read time.
6. **Format through the F26 library only** (numbers, money, dates, times, relative times, units, lists, percentages) using the viewer's formatting locale and timezone; parse localized number input; store canonical values. Machine outputs (APIs, webhooks, CSV) stay canonical.
7. **Layouts are expansion- and RTL-ready**: +40 % text length, logical CSS properties, mirrored directional icons, LTR isolation for codes/IDs/emails/amounts; verified with pseudo-locales `en-XA` and `ar-XB`.
8. **Language of server-rendered text** follows the principal: dashboard user → their UI language; OAuth/MCP → token user's UI language; API keys/app tokens → `Accept-Language` or `en`; Storefront → `locale`/`Accept-Language` against storefront-message locales. Responses set `Content-Language`.
9. **Fallback** per key: override → locale → its fallback chain → English. Raw keys are never shown in production.
10. **Seeded defaults** that become merchant content (default zones, return reasons, templates, sample data) are created in the environment's default content locale and are then merchant content (translated via F05).
11. MCP tool names and descriptions stay English; MCP error messages follow rule 8.
