# F22 — Search, Analytics & Reporting

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **C-13, R-19, C-23, R-24, R-25, C-25, C-26**. Where they conflict with this doc, 03 wins.

**Status:** Draft v0.1 · **Layer:** 6 (Ops) · **Dashboard:** Store · **Permission resources:** `analytics`, `reports`, `search_settings`
**Owned tables (registry):** `search_settings`, `search_synonym`, `search_redirect`, `search_merchandising_rule`, `search_query_log`, `analytics_daily_sales`, `analytics_daily_product`, `analytics_daily_customer`, `report_definition`, `report_schedule`
**NEW tables proposed here (not in registry):** `search_index`, `search_index_task`, `analytics_settings`, `analytics_order_fact`, `analytics_sales_ledger`, `analytics_daily_inventory`, `analytics_daily_search`, `analytics_job`, `report_schedule_run` — see §17.

---

## 1. Summary

F22 has two halves that share one event-driven ingestion layer:

**A. Search** — the storefront product search & listing engine (full-text, facets, category browse, merchandising, suggestions, redirects, personalization hooks), its indexing pipeline (event-driven incremental + blue/green full rebuilds), a pluggable engine adapter (built-in engine or external Algolia / Typesense / Meilisearch via F24), the staff "admin index" backing the F25 command palette, and search analytics.

**B. Analytics & Reporting** — exact metric definitions; a sales ledger and order fact table built from domain events; daily rollups (sales, product, customer, inventory, search); real-time "today" numbers; time-zone and currency handling; late-arriving corrections and recompute jobs; a standard report library, custom report builder, scheduled reports, exports via F23; an `analytics_query` API/MCP tool with guardrails; the home-dashboard widget data contract for F25; and server-side forwarding of commerce events to GA4, Meta CAPI and TikTok Events API via F24 with consent gating.

**C. Behaviour & customer insights** (added 2026-12-02) — an event analytics store (columnar, R-24) holding consented behavioural events and one row per session; traffic-source classification; page, landing-page, exit-page, device and path reports; multi-touch marketing attribution; customer habit reports (RFM, time between purchases, products bought together, what customers buy next); automatic insights (anomalies with their main drivers); warehouse export; and links from sessions to third-party session-replay tools.

### In scope
- Storefront operations `products.search`, `products.list`, `products.facets`, `search.suggest`.
- Search configuration: searchable fields & weights, facets (global, per channel, per category via F08), synonyms, stop words, typo tolerance, sort options, redirects, merchandising rules (pin/boost/bury/hide/filter, scheduled), zero-result behaviour, personalization weight.
- Index lifecycle: schema, versioning, blue/green swap, rollback, consistency target p95 < 5 s.
- Admin (staff) search across orders, customers, products, etc. with permission filtering.
- Search query log, click/conversion attribution, search analytics.
- Analytics facts, rollups, metric catalog (≈ 60 metrics), report library (≈ 45 standard reports), report builder, schedules, MCP query tool, F25 widgets.
- External analytics forwarding (GA4 Measurement Protocol, Meta Conversions API, TikTok Events API).
- Privacy: consent-gated tracking, IP truncation, retention, erasure propagation.
- Event analytics store, session facts, traffic sources, behaviour reports (§8.24–§8.27) — launch.
- Customer habit reports (§8.28), multi-touch attribution (§8.26), warehouse export (§8.29), insights (§8.30), session-replay link-out (§8.31) — v1.1.

### Out of scope (v1)
- Collecting storefront behavioural events (owned by F19 ingestion `events.track`; F22 consumes them).
- Semantic/vector search & natural-language query understanding (hook defined; see §17 Q7). F11 `product_embedding` may later feed a hybrid ranker.
- Per-customer B2B price-list prices in search results/filters (index carries channel prices only; storefront re-prices the page via F12). See BR-F22-019.
- A/B testing of ranking configurations (v2).
- Predictive LTV and forecasting (v2; §17). Anomaly detection with drivers is in scope v1.1 (§8.30).
- Raw SQL access for merchants (v2). Warehouse export is in scope v1.1 as F24 connectors (§8.29).
- Client-side pixels/tags (storefront responsibility); F22 does server-side forwarding only.
- Session recording and heatmaps: not built; third-party tools are linked from sessions via F24 (§8.31).
- Ad-spend import and ROAS (needs ad-platform cost connectors; §17).

---

## 2. Dependencies

| Direction | Module | What |
|---|---|---|
| Requires | F04 | Event bus / `domain_event` outbox consumption, API skeleton, MCP tool exposure, rate limits |
| Requires | F05 | `channel` (currency, locales), `channel_locale`, `environment_locale`, `store_settings.timezone`, `exchange_rate`, `currency` |
| Requires | F06 | `attribute` (input type, filterable/searchable flags, unit), `attribute_value`, `product_attribute_value`, `variant_attribute_value`, translations |
| Requires | F07 | `product`, `product_variant`, `product_channel_listing` (incl. `discounted_price_min/max` cache), `variant_channel_listing` (price, compare_at, cost), translations, `product_media` (thumbnail) |
| Requires | F08 | `category` (path, depth, facet defaults), `product_category`, `collection`, `collection_product`, `collection_channel_listing`, `brand`, `tag`, `product_tag` |
| Requires | F10 | `stock`, `channel_warehouse`, `channel_inventory_settings` (backorders), `stock_movement`; events `stock.updated`, `variant.out_of_stock/back_in_stock` |
| Requires | F14 | `customer`, `product_rating_summary`, `customer_group` |
| Requires | F15/F16/F17/F18 | `checkout`, `sales_order`, `order_line`, `order_discount`, `order_refund(_line)`, `order_return(_line)`, `return_reason`, `payment_transaction`, `shipment_label` |
| Requires | F13 | `promotion`, `voucher_code`, `voucher_redemption`, `gift_card`, `gift_card_event`, AppliedDiscount shape, `promotion.started/ended` |
| Requires | F19 | `tracked_event` (behavioural events incl. `session_id`), `visitor`, `segment_membership`, `conversion_attribution`, profile affinity trait (§2.1 A-3), `customer_profile.traits` (RFM, §8.28), `tracking.event.recorded` stream (event store, §8.24), transactional email sending for report delivery |
| Requires | F20 | `loyalty_program`, `loyalty_points_ledger` (liability) |
| Requires | F11 | `recommendation_event` (attributed purchases), `copurchase_stat` (products bought together, §8.28) |
| Requires | F12 | `tax_class`, tax snapshot on order lines (rate, country) |
| Requires | F23 | `export_job` for CSV/XLSX report exports |
| Requires | F24 | `integration_connection` for external search engines (category `search`), analytics destinations (category `analytics`), warehouse export (category `data_warehouse`, §8.29) and session replay (category `session_replay`, §8.31); `integration_sync_stream`; `integration_log` |
| Consumed by | F25 | Home widgets (`analytics.widget_data`), command palette (`admin_search.query`) |
| Consumed by | F21 | `search_redirect` complements `url_redirect`; sitemap may use popularity |
| Consumed by | F11, F19 | Popularity & search signals (`search_performed` tracked event projection, `analytics_daily_product`); F19 tracking health reads `analytics.session_link_coverage` |
| Consumed by | F03 | Usage meters: indexed documents, search requests (reported to `usage_record`) |

### 2.1 Assumptions other modules must honor

| # | Owner | Assumption |
|---|---|---|
| A-1 | F07/F13 | `product_channel_listing.discounted_price_min_amount/max_amount` is the authoritative "price after catalogue promotions" for listing; whoever recalculates it emits `product.updated` with `data.changes` containing those fields (or a batch event `product.discounted_prices_recalculated {channel_id, product_ids[]}`). |
| A-2 | F19 | Every `tracked_event` row carries `session_id` (opaque, ≤ 64 chars), `channel_id` (nullable), `visitor_id`/`customer_id`, `occurred_at`, `properties` jsonb and `context.consent` (`{analytics: bool, marketing: bool}`); domain events projected into `tracked_event` (e.g. `order.created`) keep the visitor/customer of the originating checkout. |
| A-3 | F19 | Profile API `profile.get_affinities(person_ref) → { categories: [{category_id, score 0..1}] ≤ 10, brands: [...] ≤ 10 }` answers in < 20 ms from cache (computed trait). |
| A-4 | F06 | `attribute` exposes flags "filterable in storefront" and "searchable" (F06 column names govern) and `input_type` among the 14 types; changes emit `attribute.updated`. |
| A-5 | F08 | `category` exposes an ordered facet configuration (`facet_config`, shape in §5.1.0.a) with an `inherit` flag; changes emit `category.updated` with `changes.facet_config`. |
| A-6 | F05/F07/F08 | Translation writes emit the parent's `*.updated` event with `data.changes.translations: [locale]`. |
| A-7 | F05 | Emits `channel.created/updated/deleted`, `channel.locale_added/locale_removed`, `store_settings.updated` (timezone change), `exchange_rate.updated`. |
| A-8 | F18 | `order_line` snapshots `undiscounted_unit_price_net/gross`, `unit_price_net/gross`, `tax_rate`, `tax_amount`, `tax_country`, `is_gift_card` (product kind), `is_gift`, `bundle_parent_line_id`, `unit_cost_amount` (cost snapshot, nullable); refunds/returns record per-line refunded net/gross/tax amounts; F18 emits `order.updated` with `changes.lines` on edits; `sales_order.is_test` flags test-mode payments. |
| A-9 | F16 | `payment_transaction` exposes `payment_method_type` (card, blik, paypal, …) and PSP fee (`fee_amount`, nullable) once known. |
| A-10 | F11 | `recommendation_event` rows of type `purchase` carry `order_id`, `order_line_id`, `amount`, `currency`, `placement_id`. |
| A-11 | F10 | Cost per unit for inventory valuation is available per stock row (`stock.unit_cost_amount`, moving average) or else F22 falls back to F07 `variant_channel_listing.cost_amount` of the channel with the lowest `channel_warehouse.sort` for that warehouse. |
| A-12 | F23 | `export_job` accepts `entity = "report"` with `params = {report_query, format}` and produces an `asset`; F22 provides the row source (§9.2.6). |
| A-13 | F24 | Integration categories `search` and `analytics` exist; connectors implement the contracts in §8.12 and §8.19. |
| A-14 | F25 | Command palette calls `admin_search.query`; home widgets call `analytics.widget_data` with widget keys in §9.2.8. |

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Search index** | One logical, versioned collection of documents in the engine. Storefront indexes exist per `(environment, channel, locale)`; one admin index per environment. Accessed through a stable **alias**. |
| **Index version** | A physical index build (`search_index` row). Exactly one version per alias is `live`. |
| **Blue/green swap** | Build a new version in the background, catch up with changes, validate, atomically repoint the alias, keep the previous version 24 h for rollback. |
| **Document** | The denormalized JSON representation of one product (with nested variants) for one channel × locale (§5.1.1 schema). |
| **Engine adapter** | Implementation of the contract in §8.12; `built_in` or an F24 connector (`algolia`, `typesense`, `meilisearch`). |
| **Browse / listing mode** | `products.list` with category/collection/brand context and no text query. |
| **Facet** | Aggregation over a filterable field: `term` (values + counts), `range` (min/max + buckets), `boolean`. |
| **Disjunctive (multi-select) facet** | OR within a facet, AND across facets; counts for facet F are computed with all filters except F's own. |
| **Merchandising rule** | Scheduled rule (`search_merchandising_rule`) that pins, boosts, buries, hides or filters products for matching queries/categories. |
| **Search redirect** | Query → URL mapping returned instead of results. |
| **Did-you-mean** | Spelling correction suggestion when results are 0 or very low. |
| **Query normalization** | NFKC → lowercase → trim → collapse whitespace → strip leading/trailing punctuation (`normalize_query`). Used for logs, redirects, rules, analytics. |
| **Query ID** | `sq_<base62>` returned with each search response; the storefront echoes it on click/add-to-cart tracking for attribution. |
| **Admin index** | Environment-wide index of staff-searchable entities with permission & channel tags. |
| **Sales ledger** | Append-only list of money movements (`analytics_sales_ledger`) at line grain: placement, edit, cancellation, return, refund adjustments — each dated on the day it happened. |
| **Transaction-date basis** | Default reporting basis: returns/refunds count on the day they occur (Shopify-compatible). **Order-date basis** attributes them back to the order's day (used for cohorts, return rate, attribution). |
| **Reporting currency** | One currency per environment (`analytics_settings.reporting_currency`) to which every amount is converted with F05 `exchange_rate` at the **order's local date**. Columns suffixed `_rc`. |
| **Store-local day** | Calendar day in `store_settings.timezone`; all daily rollups use it. |
| **Session** | Group of a person's `tracked_event`s sharing `session_id` (F19 assigns; 30 min inactivity). |
| **Customer key** | Identity used for new/returning logic: `customer_id` if present, else `sha256(lower(trim(email)))` of the order email. |
| **First order** | The customer key's earliest non-test, non-draft order (cancelled orders excluded). |
| **Cohort month** | Store-local month of the customer key's first order. |
| **Dataset** | A queryable fact source for the report builder (§8.17) with typed dimensions & measures. |
| **Standard report** | Built-in, read-only report (`key`, e.g. `sales_over_time`) that can be duplicated into a custom `report_definition`. |
| **Freshness** | Lag between event commit and its visibility in a metric; each dataset declares its SLA. |
| **Forwarding destination** | F24 `integration_connection` of category `analytics` (GA4, Meta, TikTok) receiving server-side events. |

---

## 4. User stories

**Merchant admin**
- US-01 As an admin I see today's sales, orders, AOV, conversion rate and sessions on the home page, compared to the same weekday last week, updated within a minute.
- US-02 I open "Sales over time" for last month vs previous month, filtered to channel `PL – PLN`, and see a chart + table that I can export to XLSX.
- US-03 I schedule "Sales by channel" weekly on Monday 08:00 to finance@ (allow-listed domain) as CSV.
- US-04 I set the reporting currency to EUR; PLN and USD channels are converted at the exchange rate of each order's date.
- US-05 I run the OSS report for Q3 and get net taxable amount and VAT per EU country and rate in EUR at the ECB rate of the quarter's last day.

**Catalog manager / merchandiser**
- US-06 I configure that `name` (weight 10), `sku` (exact), `brand` (6), `attribute: material` (4) and `description` (1) are searchable.
- US-07 I add synonyms `sofa ⇔ couch ⇔ settee` (en) and one-way `kanapa → sofa` (pl).
- US-08 For query "summer dress" I pin product X at position 1, boost brand "Aurora" ×2, bury out-of-season products tagged `winter`, from 1 June to 31 August, and preview the result live.
- US-09 For category "Shoes" I configure facets Size (multi-select), Color (swatch), Price (range), Brand; subcategories inherit.
- US-10 I see the top zero-result queries of the week and fix them with a synonym or redirect in one click.
- US-11 I redirect the query "returns" to `/pages/returns-policy`.

**Marketer**
- US-12 I see revenue attributed to journeys/broadcasts (F19) and to recommendation placements (F11).
- US-13 I build a custom report: net sales by voucher code by week for Q4, filtered to the "BLACKFRIDAY" promotion.
- US-14 I connect GA4 and Meta CAPI; purchases and refunds are sent server-side only for shoppers who consented to analytics/marketing respectively.

**Support agent**
- US-15 I press ⌘K, type `#1042` or `anna@example.com` and jump to the order/customer; I never see orders of channels I am not assigned to.

**Developer**
- US-16 I call `products.search` with `q`, `filters`, `facets`, `sort`, `page` and render results, facets and pagination from one response.
- US-17 I switch the environment's engine to Algolia via an F24 connection; the same Storefront API keeps working.
- US-18 I trigger a full reindex in staging and watch progress; the storefront keeps serving the old index until the swap.

**Shopper**
- US-19 Typing "lozko" in the PL channel finds "Łóżko drewniane"; typing "sneakrs" finds "sneakers".
- US-20 Typing an exact EAN finds that product first.
- US-21 Autocomplete shows popular queries, categories and products after 2 characters within 100 ms.

**AI agent via MCP**
- US-22 An agent calls `analytics_query` "net sales by category last 30 days vs previous 30" and gets a bounded table with metric definitions and freshness.
- US-23 An agent reads `search_analytics` zero-result queries and proposes synonyms via `search_synonym_create` (subject to user permissions).

---

## 5. Data model

All tables are environment-scoped (01 §1) and carry standard columns (01 §4) unless stated: "＋ standard columns" = `id, environment_id, created_at, updated_at, created_by, updated_by, version, metadata, private_metadata`. Rollup/fact/log tables do **not** carry `version/metadata/created_by` (stated per table).

### 5.1 Search

#### 5.1.0 `search_settings`

Purpose: environment-level search configuration (row with `channel_id IS NULL`) plus optional per-channel overrides. A non-null JSON section on a channel row replaces the same section of the default row; NULL = inherit.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `channel_id` | uuid | ✔ | NULL | FK → `channel.id` ON DELETE CASCADE | NULL = environment default row |
| `engine` | enum(built_in\|integration) | ✔ | `built_in` | CHECK: NOT NULL on the default row, NULL on channel rows (engine is environment-wide) | Active storefront engine |
| `integration_connection_id` | uuid | ✔ | NULL | FK → `integration_connection.id`; required when `engine = integration` | F24 connector of category `search` |
| `searchable_fields` | jsonb | ✔ | (default set, §5.1.1) | JSON schema S-1 | Ordered list of fields with weights |
| `facets` | jsonb | ✔ | (default set) | schema S-2 | Default facet list for search & browse (category config from F08 overrides in browse) |
| `sort_options` | jsonb | ✔ | (default set) | schema S-3 | Exposed sort options & defaults |
| `ranking` | jsonb | ✔ | (default) | schema S-4 | Popularity weight, out-of-stock handling, personalization weight, new-arrival boost |
| `typo_tolerance` | jsonb | ✔ | (default) | schema S-5 | Enabled, min word lengths, disabled fields/words |
| `stop_words` | jsonb | ✔ | `{}` | schema S-6 | `{ "<locale>": { "use_default": true, "add": [], "remove": [] } }` |
| `zero_results` | jsonb | ✔ | (default) | schema S-7 | Relaxation, did-you-mean, fallback strategy |
| `suggestions` | jsonb | ✔ | (default) | schema S-8 | Sections, counts, min chars, blocklist |
| `pagination` | jsonb | ✔ | `{"default_per_page":24,"max_per_page":100,"max_result_window":1000}` | schema S-9 | |
| `query_log` | jsonb | ✔ | `{"log_browse":true,"browse_sample_rate":1.0,"retention_days":395}` | | Only on default row |
| `analyzer_overrides` | jsonb | ✔ | `{}` | schema S-10 | Per-locale analyzer choice (e.g. `{"pl":"polish_morfologik"}`) — requires reindex |
| `settings_hash` | text | | — | | sha256 of index-affecting sections (analyzers, fields set, facet field set); change ⇒ reindex required |
| `reindex_required` | boolean | | false | | Set when index-affecting settings changed and no build has caught up |

Indexes: `UNIQUE (environment_id, coalesce(channel_id, '00000000-0000-0000-0000-000000000000'))`.

JSON schemas (abridged, normative):

```jsonc
// S-1 searchable_fields — max 40 entries; order = tie-break priority
[
  { "field": "name",          "weight": 10, "mode": "full_text" },
  { "field": "sku",           "weight": 10, "mode": "exact" },          // exact & prefix only, no typos/stemming
  { "field": "gtin",          "weight": 10, "mode": "exact" },
  { "field": "variant_names", "weight": 7,  "mode": "full_text" },
  { "field": "brand",         "weight": 6,  "mode": "full_text" },
  { "field": "categories",    "weight": 5,  "mode": "full_text" },
  { "field": "attribute",     "attribute_id": "atr_9f…", "weight": 4, "mode": "full_text" },
  { "field": "tags",          "weight": 3,  "mode": "full_text" },
  { "field": "collections",   "weight": 2,  "mode": "full_text" },
  { "field": "description",   "weight": 1,  "mode": "full_text" }
]
// allowed "field": name|variant_names|sku|gtin|mpn|brand|categories|collections|tags|description|seo_keywords|attribute
// weight: integer 1..10; mode: full_text|exact

// S-2 facets — max 30 entries
[
  { "key": "price",      "type": "range",   "source": "price", "label": null, "buckets": "auto", "expanded": true },
  { "key": "brand",      "type": "term",    "source": "brand", "multi_select": true, "max_values": 20, "sort": "count" },
  { "key": "category",   "type": "term",    "source": "category", "multi_select": true, "hierarchical": true },
  { "key": "in_stock",   "type": "boolean", "source": "availability" },
  { "key": "rating",     "type": "range",   "source": "rating", "buckets": [4,3,2,1], "mode": "at_least" },
  { "key": "color",      "type": "term",    "source": "attribute", "attribute_id": "atr_…", "multi_select": true,
    "display": "swatch", "max_values": 30, "sort": "value_order", "variant_level": true },
  { "key": "on_sale",    "type": "boolean", "source": "on_sale" }
]
// type: term|range|boolean ; source: price|brand|category|collection|tag|availability|rating|on_sale|attribute|new_arrival
// sort (term): count|alpha|value_order (attribute value sort from F06)
// buckets (range): "auto" (5 nice-number buckets from min/max) | number[] | "none" (slider only)
// key: ^[a-z][a-z0-9_]{0,39}$ unique within list; used in API filter keys

// S-3 sort_options
{ "search_default": "relevance", "browse_default": "featured",
  "enabled": ["relevance","featured","price_asc","price_desc","newest","best_selling","rating","name_asc","name_desc","discount"] }

// S-4 ranking
{ "popularity_weight": 0.10,          // 0..1
  "out_of_stock": "demote",           // keep|demote|bottom|hide
  "out_of_stock_factor": 0.5,         // used when demote, 0.01..1
  "personalization_weight": 0.20,     // 0..0.5 ; 0 disables
  "new_arrival_days": 30, "new_arrival_boost": 0.0,   // 0..1
  "exact_identifier_boost": true }    // SKU/GTIN/MPN exact match ranks first

// S-5 typo_tolerance
{ "enabled": true, "min_word_length_one_typo": 4, "min_word_length_two_typos": 8,
  "disable_on_fields": ["sku","gtin","mpn"], "disable_on_words": [], "allow_on_numbers": false }

// S-7 zero_results
{ "relax_operator": true,             // AND → OR (min_should_match = 1)
  "did_you_mean": true, "max_edit_distance": 2,
  "fallback": "popular_in_channel",   // none|popular_in_channel|suggested_category
  "fallback_limit": 12 }

// S-8 suggestions
{ "min_chars": 2, "sections": ["queries","categories","brands","products"],
  "limits": {"queries": 5, "categories": 3, "brands": 3, "products": 5},
  "min_query_frequency_30d": 3, "blocklist": ["free", "porn"] }

// S-10 analyzer_overrides — locale → analyzer id from §8.2 table
{ "pl": "polish_morfologik", "de": "german_decompound" }
```

> **5.1.0.a Category facet configuration (F08 owned).** In browse mode for a category, F22 reads F08 `category.facet_config` (A-5): `{ "inherit": true|false, "facets": [ <S-2 entry> ... ] }`. `inherit = true` walks up the tree to the first ancestor with `inherit = false`; the root fallback is `search_settings.facets`. The F22 "Facets per category" screen writes it through F08's `category.update` operation (permission `categories:write`).

#### 5.1.1 Index document schema (logical; engine-internal storage)

One document per **product** per `(channel, locale)` index. Document id = product public id. Included iff `product.status = active` AND `product.deleted_at IS NULL` AND a `product_channel_listing` exists with `is_published = true`, `published_at <= now()`, `visible_in_listings = true`, AND ≥ 1 variant has a `variant_channel_listing` in the channel with a price.

| Field | Type | Source | Search | Filter | Facet | Sort | Notes |
|---|---|---|---|---|---|---|---|
| `id` | keyword | product.id (prefixed) | | ✔ | | | |
| `slug` | keyword | product.slug [T if translated slugs exist] | | ✔ | | | |
| `name` | text(locale analyzer) + keyword (`name.sort`) | product name [T] | ✔ | | | ✔ | sort uses ICU collation of locale |
| `description` | text | product `description_plaintext` [T], truncated 10 000 chars | ✔ | | | | |
| `seo_keywords` | text | product.seo_keywords | ✔ | | | | |
| `product_type_id` | keyword | product.product_type_id | | ✔ | | | |
| `product_kind` | keyword | product_type.kind | | ✔ | | | |
| `brand` | `{id, name, slug}` | F08 brand [T name] | name ✔ | id ✔ | ✔ | | |
| `categories` | array `{id, name, slug, path_ids[], depth}` | primary + `product_category` | names ✔ | ids (incl. ancestors via `path_ids`) ✔ | ✔ hierarchical | | `primary_category_id` separate keyword |
| `primary_category_id` | keyword | product.primary_category_id | | ✔ | | | |
| `collections` | array `{id, name, slug, position}` | `collection_product` where collection published in channel | names ✔ | ids ✔ | ✔ | position per collection (browse sort `featured`) | |
| `tags` | array `{id, name}` | `product_tag` | ✔ | ✔ | ✔ | | internal-only tags excluded if F08 marks tag non-storefront |
| `attributes` | map `attribute_slug → {ids[], values[], numeric?, bool?, date?}` | product-level `product_attribute_value` + aggregated variant-level values | searchable ones ✔ | ✔ | ✔ | numeric ✔ | values [T] |
| `variants` | nested array (≤ 2 000) | see below | sku/gtin/name ✔ | ✔ | (variant-level facets) | | |
| `price_min` / `price_max` | scaled_long (minor units) | min/max `variant_channel_listing.price_amount` | | ✔ range | ✔ | ✔ | channel currency |
| `discounted_price_min` / `discounted_price_max` | scaled_long | `product_channel_listing.discounted_price_min/max` (A-1) | | ✔ | ✔ (price facet uses discounted) | ✔ (price sorts use discounted min) | |
| `compare_at_min` | scaled_long | min compare_at among variants | | | | | for "on sale" badge |
| `on_sale` | boolean | discounted_price_min < price_min OR any compare_at > price | | ✔ | ✔ | | |
| `discount_percent` | float | largest percentage off of a variant: (max(price, compare_at) − min(price, discounted_price)) × 100 / max(price, compare_at), variants with a price > 0; 0 when nothing is reduced (as F07 `storefront_product.list` sort `discount`) | | | | ✔ | |
| `currency` | keyword | channel.currency | | | | | |
| `availability` | keyword enum(in_stock\|low_stock\|out_of_stock\|preorder\|backorder) | F10 | | ✔ | ✔ (as boolean in_stock) | | rule in §8.1 |
| `in_stock` | boolean | availability ∈ {in_stock, low_stock, backorder, preorder} | | ✔ | ✔ | | |
| `available_for_purchase_at` | date | product_channel_listing | | ✔ | | | query adds `<= now` for `purchasable_only` |
| `rating_avg` / `rating_count` | float / int | `product_rating_summary` | | ✔ | ✔ | ✔ | |
| `popularity` | float 0..1 | §8.10 | | | | ✔ (best_selling uses `units_30d`) | |
| `units_30d` / `views_30d` | int | `analytics_daily_product` | | | | ✔ | |
| `created_at` / `published_at` | date | product / listing | | ✔ | | ✔ newest = `published_at` desc | |
| `thumbnail` | object `{url, alt, width, height}` | product_media role thumbnail (else first gallery) rendition `thumb_300` | | | | | display only |
| `boost_tags` | keyword[] | internal (merch rules materialized for category triggers) | | ✔ | | | not exposed |
| `metadata_public` | flattened ≤ 2 KB | product.metadata keys listed in `search_settings.searchable_fields` (`field: "metadata"`) — v2 | | | | | |

`variants[]` nested object: `{ id, sku, gtin, mpn, name [T], attributes: {slug → {ids[], values[], numeric?}}, price, discounted_price (= price if no variant-level discount known), compare_at, in_stock, availability, quantity_available_bucket (0|1|2-5|6-20|>20), is_default }`.
Quantities are never exposed in exact form (bucket only).

Facet-able numeric attribute values are stored in attribute's base unit (F06 unit). Dates as ISO dates. Boolean attributes as bool. Swatch attributes carry `{id, value, swatch_hex|swatch_asset_url}` for display.

**Size budget:** document ≤ 512 KB; if exceeded (huge variant counts), `variants[]` is truncated to the 500 most important (in stock first, default first, then price asc) and `variants_truncated = true`; product-level aggregated attributes keep all values.

**Admin index document** (one index per environment, locale = environment default):

| Field | Type | Notes |
|---|---|---|
| `doc_id` | keyword | `<entity_type>:<public_id>` |
| `entity_type` | keyword | order, draft_order, customer, product, variant, category, collection, brand, promotion, voucher, gift_card, page, return, warehouse, staff_member (org member display only) |
| `entity_id` | keyword | public id |
| `title` | text + keyword | e.g. "Order #1042", product name, customer full name |
| `subtitle` | text | e.g. "anna@example.com · 2 orders", "SKU TSH-BLK-M" |
| `identifiers` | keyword[] (lowercased) | numbers (`1042`, `#1042`), emails, phones (E.164 + digits-only), SKUs, GTINs, external_reference, voucher codes, gift card last4 (`gc:1234`), psp_reference |
| `keywords` | text | names, company, city, product names of order lines (first 20) |
| `channel_id` | keyword nullable | set for channel-bound entities (order, draft_order, return, checkout) |
| `required_permission` | keyword | e.g. `orders:read`, `customers:read`, `products:read`, `discounts:read`, `gift_cards:read`, `pages:read` |
| `status` | keyword | for display & filters |
| `sort_at` | date | recency boost (orders by created_at, others by updated_at) |
| `url_path` | keyword | dashboard route, e.g. `/orders/ord_…` |

#### 5.1.2 `search_synonym`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `locale` | text | ✔ | NULL | BCP-47 enabled in env; NULL = all locales | |
| `type` | enum(equivalent\|one_way) | | | | equivalent: all terms interchangeable; one_way: `input_terms` expand to `synonyms` only |
| `terms` | text[] | ✔ | NULL | required when equivalent; 2..20 items | |
| `input_terms` | text[] | ✔ | NULL | required when one_way; 1..10 items | |
| `synonyms` | text[] | ✔ | NULL | required when one_way; 1..20 items | |
| `is_enabled` | boolean | | true | | |
| `source` | enum(manual\|import\|suggestion\|mcp) | | `manual` | | |
| `note` | text | ✔ | NULL | ≤ 500 | |

Rules: each term normalized (`normalize_query`), 1..100 chars, may be multi-word (≤ 5 tokens). Max 10 000 synonym rows per locale (plan-dependent). Indexes: `(environment_id, locale, is_enabled)`; GIN `(environment_id, terms)`, GIN `(environment_id, input_terms)`.

#### 5.1.3 `search_redirect`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `name` | text | | | 1..120 | Internal label |
| `queries` | text[] | | | 1..50 items, each normalized 1..200 chars | Matching queries |
| `match_type` | enum(exact\|phrase) | | `exact` | | exact: normalized query equals an item; phrase: query contains item as whole-token phrase |
| `channel_ids` | uuid[] | | `{}` | each FK → `channel.id`; empty = all channels | |
| `locales` | text[] | | `{}` | empty = all | |
| `target_type` | enum(url\|product\|category\|collection\|brand\|page) | | | | |
| `target_id` | uuid | ✔ | NULL | required unless `url`; FK resolved by type (product/category/collection/brand/page) | |
| `target_url` | text | ✔ | NULL | required when `url`; absolute https URL or path starting `/`; ≤ 2 048 | |
| `is_enabled` | boolean | | true | | |
| `starts_at` / `ends_at` | timestamptz | ✔ | NULL | `ends_at > starts_at` | Schedule |
| `hit_count` | bigint | | 0 | | Updated async from query log |
| `last_hit_at` | timestamptz | ✔ | NULL | | |

Indexes: GIN `(environment_id, queries)`; `(environment_id, is_enabled)`.

#### 5.1.4 `search_merchandising_rule` (prefix `smr`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `name` | text | | | 1..120, unique per env among non-archived | |
| `description` | text | ✔ | NULL | ≤ 1 000 | |
| `status` | enum(draft\|active\|paused\|archived) | | `draft` | §7.2 | |
| `priority` | integer | | 100 | 0..10 000; lower = evaluated first | |
| `trigger_type` | enum(query\|category\|collection\|brand\|all_searches\|all_browse) | | | | |
| `query_match` | enum(exact\|phrase\|contains_any) | ✔ | NULL | required when trigger_type = query | contains_any = any token of `queries` present |
| `queries` | text[] | | `{}` | ≤ 100 normalized items, each ≤ 200 | |
| `category_id` | uuid | ✔ | NULL | FK → `category.id` ON DELETE CASCADE; required when trigger = category | |
| `include_subcategories` | boolean | | true | | |
| `collection_id` | uuid | ✔ | NULL | FK → `collection.id` ON DELETE CASCADE | |
| `brand_id` | uuid | ✔ | NULL | FK → `brand.id` ON DELETE CASCADE | |
| `channel_ids` | uuid[] | | `{}` | empty = all | |
| `locales` | text[] | | `{}` | empty = all | |
| `segment_ids` | uuid[] | | `{}` | FK → `segment.id` (F19); empty = everyone | Rule applies only if the person is in any segment |
| `starts_at` / `ends_at` | timestamptz | ✔ | NULL | `ends_at > starts_at` | Scheduling |
| `actions` | jsonb | | | schema S-11 | |
| `stop_processing` | boolean | | false | | If true, lower-priority rules are not applied after this one |
| `last_matched_at` | timestamptz | ✔ | NULL | | Async from query log |
| `match_count_30d` | integer | | 0 | | Async |

```jsonc
// S-11 actions (at least one non-empty action)
{
  "pins":   [ { "product_id": "prd_…", "position": 1 } ],            // ≤ 20; positions 1..100 unique
  "boosts": [ { "selector": <Selector>, "factor": 2.0 } ],            // ≤ 10; factor 1.1..10
  "buries": [ { "selector": <Selector>, "factor": 0.1 } ],            // ≤ 10; factor 0.01..0.9
  "hides":  [ { "selector": <Selector> } ],                           // ≤ 10
  "filters":[ { "facet_key": "brand", "values": ["brd_…"] } ],         // ≤ 5; silently pre-applied (not returned as active shopper filters)
  "sort":   null,                                                     // optional forced default sort key (S-3)
  "banner": { "key": "summer-hero", "position": "top", "data": {} }   // opaque content returned to storefront (≤ 4 KB)
}
// <Selector> (all present conditions AND-ed, ≥ 1 condition):
{ "product_ids": [], "brand_ids": [], "category_ids": [], "collection_ids": [], "tag_ids": [],
  "attribute": { "attribute_id": "atr_…", "value_ids": [] },
  "price": { "min": "0.00", "max": "99.99" }, "on_sale": true, "in_stock": true,
  "published_within_days": 30 }
```

Indexes: `(environment_id, status, priority)`; GIN `(environment_id, queries)`; `(environment_id, category_id)`; `(environment_id, starts_at, ends_at)`.

#### 5.1.5 `search_query_log` (partitioned monthly by `created_at`; no standard columns)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | | | PK (with `created_at`) | = query id (`sq_` public) |
| `environment_id` | uuid | | | FK | |
| `created_at` | timestamptz | | now() | | |
| `local_date` | date | | | | Store-local date |
| `channel_id` | uuid | | | FK → `channel.id` | |
| `locale` | text | | | | |
| `source` | enum(search\|browse\|suggest\|admin_preview\|api) | | | | admin_preview rows excluded from analytics |
| `query_raw` | text | ✔ | NULL | ≤ 512 | NULL for browse |
| `query_normalized` | text | ✔ | NULL | ≤ 512 | |
| `context_type` | enum(none\|category\|collection\|brand) | | `none` | | |
| `context_id` | uuid | ✔ | NULL | | |
| `filters` | jsonb | | `{}` | ≤ 8 KB | Applied filters (facet keys → values) |
| `sort` | text | | | | |
| `page` | integer | | 1 | | |
| `per_page` | integer | | | | |
| `result_count` | integer | | | | total hits (pre-pagination) |
| `is_zero_result` | boolean | | | | `result_count = 0` before fallback |
| `corrected_query` | text | ✔ | NULL | | did-you-mean applied/suggested |
| `fallback_used` | enum(none\|relaxed\|corrected\|popular\|category) | | `none` | | |
| `redirect_id` | uuid | ✔ | NULL | FK → `search_redirect.id` ON DELETE SET NULL | |
| `applied_rule_ids` | uuid[] | | `{}` | | Merchandising rules applied |
| `engine` | text | | | | `built_in`, `algolia`, … |
| `index_id` | uuid | ✔ | NULL | FK → `search_index.id` | |
| `latency_ms` | integer | | | | Server time |
| `visitor_id` | uuid | ✔ | NULL | FK → `visitor.id` | NULL without analytics consent |
| `customer_id` | uuid | ✔ | NULL | FK → `customer.id` | NULL without analytics consent |
| `session_id` | text | ✔ | NULL | ≤ 64 | |
| `ip_truncated` | inet | ✔ | NULL | | IPv4 /24, IPv6 /48 |
| `user_agent_family` | text | ✔ | NULL | ≤ 64 | e.g. "Chrome Mobile" |
| `is_bot` | boolean | | false | | UA bot list / rate heuristics; excluded from analytics |
| `click_count` | smallint | | 0 | | Updated by click consumer |
| `first_click_position` | smallint | ✔ | NULL | 1-based absolute position | |
| `first_click_at` | timestamptz | ✔ | NULL | | |
| `clicked_product_ids` | uuid[] | | `{}` | ≤ 20 | |
| `add_to_cart_count` | smallint | | 0 | | |
| `attributed_order_id` | uuid | ✔ | NULL | FK → `sales_order.id` | First attributed order (§8.20) |
| `attributed_revenue_rc` | numeric(19,4) | ✔ | NULL | | Net sales of attributed lines, reporting currency |

Indexes: `(environment_id, created_at)`; `(environment_id, local_date, channel_id, query_normalized)`; `(environment_id, session_id, created_at)`; `(environment_id, customer_id) WHERE customer_id IS NOT NULL` (erasure). Retention `query_log.retention_days` (default 395, min 30, max 760) by partition drop.

#### 5.1.6 `search_index` (NEW — not in registry; proposed prefix `sxi`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | | | PK | |
| `environment_id` | uuid | | | FK | |
| `kind` | enum(storefront_products\|admin) | | | | |
| `channel_id` | uuid | ✔ | NULL | FK → `channel.id` ON DELETE CASCADE; NULL for admin | |
| `locale` | text | | | | default locale for admin |
| `alias` | text | | | | Stable name, e.g. `e{env8}_c{chn8}_pl_products` |
| `physical_name` | text | | | unique per engine | `{alias}_v{version}` |
| `version` | integer | | | ≥ 1; unique per (env, kind, channel, locale) | |
| `engine` | text | | | | `built_in` or integration key |
| `integration_connection_id` | uuid | ✔ | NULL | FK → `integration_connection.id` | |
| `status` | enum(building\|catching_up\|validating\|live\|retired\|failed\|deleted) | | `building` | §7.1 | |
| `reason` | enum(initial\|settings_change\|schema_change\|engine_change\|manual\|recovery\|channel_added) | | | | |
| `schema_hash` | text | | | | Hash of document schema version + facet field set |
| `settings_hash` | text | | | | `search_settings.settings_hash` at build start |
| `expected_document_count` | integer | ✔ | NULL | | Eligible products at build start |
| `document_count` | integer | | 0 | | |
| `progress_pct` | numeric(5,2) | | 0 | | |
| `watermark_at` | timestamptz | ✔ | NULL | | Build snapshot time; tasks enqueued after it are replayed |
| `build_started_at` / `build_completed_at` / `promoted_at` / `retired_at` | timestamptz | ✔ | NULL | | |
| `error` | jsonb | ✔ | NULL | | `{code, message, details}` |
| `triggered_by_type` / `triggered_by_id` | actor_ref | ✔ | | | |
| `created_at` / `updated_at` | timestamptz | | now() | | |

Indexes: `UNIQUE (environment_id, kind, coalesce(channel_id,…), locale) WHERE status = 'live'`; `(environment_id, status)`.

#### 5.1.7 `search_index_task` (NEW — not in registry)

Work queue for incremental indexing; rows deleted when processed.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | | | PK | |
| `environment_id` | uuid | | | FK | |
| `index_kind` | enum(storefront_products\|admin) | | | | |
| `entity_type` | text | | | | `product`, `category`, `collection`, `brand`, `order`, `customer`, … |
| `entity_id` | uuid | | | | |
| `channel_id` | uuid | ✔ | NULL | | NULL = all channels |
| `operation` | enum(upsert\|delete\|partial_price\|partial_stock\|partial_rating\|partial_popularity\|fan_out) | | | | `fan_out` expands to member products (category/collection/brand/attribute) |
| `not_before` | timestamptz | | now() | | Scheduled publish, promotion safety-net delay |
| `priority` | smallint | | 5 | 0 (highest)..9 | Storefront visibility changes = 1; popularity = 9 |
| `enqueued_at` | timestamptz | | now() | | |
| `source_event_id` | uuid | ✔ | NULL | → `domain_event.id` | |
| `attempts` | smallint | | 0 | | |
| `locked_until` | timestamptz | ✔ | NULL | | Worker lease |
| `last_error` | text | ✔ | NULL | | |

Indexes: `UNIQUE (environment_id, index_kind, entity_type, entity_id, coalesce(channel_id,…), operation) WHERE locked_until IS NULL` (coalescing: re-enqueue updates `not_before = least(...)`, `priority = least(...)`); `(not_before, priority) WHERE locked_until IS NULL OR locked_until < now()`.

### 5.2 Analytics

Sign convention for all money columns in facts and rollups: amounts are **tax-exclusive** unless the column name says `_gross`; `discount`, `returns`, `refunds` columns hold **positive** numbers that are subtracted in formulas; ledger rows from returns/cancellations carry negative `quantity`, negative `tax`, negative `shipping`. Every money column has a reporting-currency twin suffixed `_rc` (numeric(19,4)). Channel-currency columns use the row's `currency`.

#### 5.2.1 `analytics_settings` (NEW — not in registry; 1:1 environment)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | | | PK, FK → `environment.id` | |
| `reporting_currency` | char(3) | | default channel's currency | FK → `currency.code` | Changing it schedules `analytics_job(kind=fx_refresh)` for full history |
| `week_starts_on` | enum(monday\|sunday\|saturday) | | `monday` | | |
| `fiscal_year_start_month` | smallint | | 1 | 1..12 | For "this fiscal year" presets |
| `include_test_orders` | boolean | | false | | `sales_order.is_test` rows excluded by default |
| `bundle_revenue_allocation` | enum(parent\|components) | | `parent` | | §8.13 |
| `search_attribution_window_hours` | smallint | | 24 | 1..168 | §8.20 |
| `default_comparison` | enum(previous_period\|previous_year\|none) | | `previous_period` | | |
| `report_email_domains` | text[] | | `{}` | each a domain | External recipients allowed for scheduled reports besides staff |
| `ip_mode` | enum(truncate\|drop) | | `truncate` | | For logs written by F22 |
| `forwarding_requires_consent` | boolean | | true | | If false (non-EU merchants, at own risk), unknown consent = granted; explicit denial always blocks |
| `low_stock_days_of_cover` | smallint | | 14 | 1..365 | Used by inventory reports |
| `traffic_source_rules` | jsonb | | `[]` | ≤ 50 rules, shape §8.25 | Merchant rules evaluated before the built-in classification |
| `attribution_model_default` | enum(last_non_direct\|last_touch\|first_touch\|linear\|position_based\|time_decay) | | `last_non_direct` | | Default model in marketing reports (§8.26) |
| `attribution_lookback_days` | smallint | | 30 | 1..90 | Sessions considered before an order |
| `page_path_query_allowlist` | text[] | | `{}` | ≤ 20 param names | Query parameters kept when normalizing page paths (§8.27); all others stripped |
| `insights_enabled` | boolean | | true | | §8.30 |
| `insight_sensitivity` | enum(low\|normal\|high) | | `normal` | | z-score threshold 4 / 3 / 2.5 |
| `created_at` / `updated_at` / `updated_by` / `version` | | | | | standard subset |

#### 5.2.2 `analytics_order_fact` (NEW — not in registry)

One row per order (excluding drafts); upserted on every order event. Basis for orders count, AOV, customer & attribution analysis.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `order_id` | uuid | | | PK, FK → `sales_order.id` | |
| `environment_id` | uuid | | | FK | |
| `order_number` | text | | | | |
| `channel_id` | uuid | | | FK → `channel.id` | |
| `currency` | char(3) | | | | Order currency (= channel currency) |
| `placed_at` | timestamptz | | | | `sales_order.created_at` (non-draft) |
| `local_date` | date | | | | Store-local date of `placed_at` |
| `local_hour` | smallint | | | 0..23 | |
| `origin` | text | | | | F18 origin (checkout, draft, reissue, import, api) |
| `is_test` | boolean | | false | | |
| `status` | text | | | | Latest F18 status |
| `is_cancelled` | boolean | | false | | |
| `cancelled_at` | timestamptz | ✔ | NULL | | |
| `customer_id` | uuid | ✔ | NULL | FK → `customer.id` ON DELETE SET NULL | |
| `customer_key` | text | ✔ | NULL | | §3; NULL after erasure |
| `customer_group_ids` | uuid[] | | `{}` | | Snapshot at placement |
| `is_first_order` | boolean | | | | §8.15 |
| `customer_order_index` | integer | | | ≥ 1 | 1 = first order |
| `days_since_previous_order` | integer | ✔ | NULL | ≥ 0 | Store-local days since the same customer key's previous non-cancelled order; NULL for first orders (§8.28) |
| `cohort_month` | date | | | first day of month | |
| `ship_country` | char(2) | ✔ | NULL | | Shipping address country (billing if none) |
| `ship_subdivision` | text | ✔ | NULL | | |
| `delivery_type` | enum(shipping\|pickup\|digital\|none) | | | | |
| `shipping_method_id` | uuid | ✔ | NULL | FK → `shipping_method.id` ON DELETE SET NULL | |
| `voucher_codes` | text[] | | `{}` | | |
| `promotion_ids` | uuid[] | | `{}` | | From `order_discount` |
| `payment_method_types` | text[] | | `{}` | | From `payment_transaction` |
| `psp_keys` | text[] | | `{}` | | |
| `lines_count` / `units` | integer | | 0 | | Product lines excl. gift cards |
| `gross_sales` / `discounts` / `shipping` / `taxes` / `total` | numeric(19,4) | | 0 | | At placement (tax-exclusive except `total` = amount charged incl. tax) |
| `returns` / `refunds` | numeric(19,4) | | 0 | | Running totals of later adjustments |
| `net_sales` | numeric(19,4) | | 0 | | `gross_sales − discounts − returns` (running) |
| `cost_of_goods` | numeric(19,4) | ✔ | NULL | | NULL when any line lacks cost |
| `gift_card_sales` | numeric(19,4) | | 0 | | Gift card products sold |
| `gift_card_tender` / `store_credit_tender` | numeric(19,4) | | 0 | | Tenders applied (not discounts) |
| `*_rc` twins | numeric(19,4) | ✔ | NULL | | For gross_sales, discounts, shipping, taxes, total, returns, refunds, net_sales, cost_of_goods, gift_card_sales |
| `fx_rate` | numeric(20,10) | ✔ | NULL | | order currency → reporting currency |
| `fx_rate_date` | date | ✔ | NULL | | Rate effective date used |
| `fx_status` | enum(identity\|ok\|stale\|missing) | | | | stale = rate older than 7 days before local_date |
| `session_id` | text | ✔ | NULL | | Converting session (§8.14) |
| `utm_source` / `utm_medium` / `utm_campaign` | text | ✔ | NULL | ≤ 128 | From converting session's first event `context.campaign` |
| `referrer_domain` | text | ✔ | NULL | | |
| `traffic_source` | text | ✔ | NULL | ≤ 40 | Converting session's classified source (§8.25), e.g. `paid_search` |
| `landing_path` | text | ✔ | NULL | ≤ 512 | Converting session's first normalized path |
| `browser_family` / `os_family` | text | ✔ | NULL | | From the converting session |
| `device_type` | enum(desktop\|mobile\|tablet\|other) | ✔ | NULL | | |
| `journey_id` / `broadcast_id` / `message_id` | uuid | ✔ | NULL | FK → `journey.id` / `broadcast.id` / `message.id` | From F19 `conversion_attribution` (last-touch) |
| `recommendation_revenue` / `recommendation_revenue_rc` | numeric(19,4) | | 0 | | Σ F11 attributed line amounts |
| `search_query_id` | uuid | ✔ | NULL | | Attributed search (§8.20) |
| `updated_at` | timestamptz | | now() | | |

Indexes: `(environment_id, local_date, channel_id)`; `(environment_id, customer_key, placed_at)`; `(environment_id, cohort_month)`; `(environment_id, journey_id) WHERE journey_id IS NOT NULL`; GIN `(environment_id, voucher_codes)`; GIN `(environment_id, promotion_ids)`.

#### 5.2.3 `analytics_sales_ledger` (NEW — not in registry; partitioned monthly by `local_date`)

Append-only line-grain money movements. Rows with `order_line_id IS NULL` carry order-level components (shipping, order-level refund adjustments).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | | | PK (with `local_date`) | |
| `environment_id` | uuid | | | FK | |
| `kind` | enum(placed\|edited\|cancelled\|returned\|refund_adjustment\|shipping_refund\|correction) | | | | |
| `occurred_at` | timestamptz | | | | Event time |
| `local_date` | date | | | | Store-local date of `occurred_at` (transaction-date basis) |
| `order_local_date` | date | | | | Store-local date of the order placement (order-date basis) |
| `order_id` | uuid | | | FK → `sales_order.id` | |
| `order_line_id` | uuid | ✔ | NULL | FK → `order_line.id` | |
| `source_ref_type` | enum(order\|order_edit\|order_refund\|order_return\|cancellation\|recompute) | | | | |
| `source_ref_id` | uuid | ✔ | NULL | | refund/return id |
| `source_event_id` | uuid | ✔ | NULL | UNIQUE with (order_line_id, kind) for idempotency | |
| `channel_id` | uuid | | | | |
| `currency` | char(3) | | | | |
| `variant_id` / `product_id` / `product_type_id` / `primary_category_id` / `brand_id` | uuid | ✔ | NULL | | Snapshot at write time (NULL for order-level rows) |
| `sku` | text | ✔ | NULL | | Snapshot |
| `is_gift_card` | boolean | | false | | Gift-card product line |
| `is_free_gift` | boolean | | false | | `order_line.is_gift` |
| `bundle_parent_line_id` | uuid | ✔ | NULL | | |
| `customer_key` | text | ✔ | NULL | | |
| `is_first_order` | boolean | | | | Copied from order fact |
| `ship_country` | char(2) | ✔ | NULL | | |
| `tax_country` | char(2) | ✔ | NULL | | From line tax snapshot |
| `tax_rate` | numeric(7,4) | ✔ | NULL | | |
| `tax_class_id` | uuid | ✔ | NULL | | |
| `is_b2b_reverse_charge` | boolean | | false | | VAT ID present & zero-rated |
| `return_reason_code` | text | ✔ | NULL | | For `returned` |
| `quantity` | integer | | 0 | signed | Units (+ sold, − returned/cancelled) |
| `gross_sales` | numeric(19,4) | | 0 | | `undiscounted_unit_price_net × qty` on `placed/edited` |
| `discounts` | numeric(19,4) | | 0 | | Σ discount allocations (net) on placed/edited |
| `returns` | numeric(19,4) | | 0 | ≥ 0 | Value removed by return/cancel/refund adjustment (net) |
| `net_sales` | numeric(19,4) | | 0 | | `gross_sales − discounts − returns` |
| `shipping` | numeric(19,4) | | 0 | signed | Shipping net of shipping discounts |
| `taxes` | numeric(19,4) | | 0 | signed | |
| `total_sales` | numeric(19,4) | | 0 | | `net_sales + shipping + taxes` |
| `cost_of_goods` | numeric(19,4) | ✔ | NULL | signed | `unit_cost × quantity` |
| `*_rc` twins | numeric(19,4) | ✔ | NULL | | gross_sales, discounts, returns, net_sales, shipping, taxes, total_sales, cost_of_goods |
| `fx_rate` | numeric(20,10) | ✔ | NULL | | Always the **order's** rate (BR-F22-031) |
| `created_at` | timestamptz | | now() | | |

Indexes: `(environment_id, local_date, channel_id)`; `(environment_id, order_local_date, channel_id)`; `(environment_id, order_id)`; `(environment_id, product_id, local_date)`; `(environment_id, primary_category_id, local_date)`; `(environment_id, tax_country, local_date)`; `UNIQUE (environment_id, source_event_id, coalesce(order_line_id,…), kind)`.

#### 5.2.4 `analytics_daily_sales`

Grain: store-local day × channel. Additive except `visitors` and `customers_ordering` (distinct per row only).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | | | PK part | |
| `local_date` | date | | | PK part | |
| `channel_id` | uuid | | | PK part, FK → `channel.id` | |
| `currency` | char(3) | | | | Channel currency |
| `orders_count` | integer | | 0 | | Orders placed (non-test unless setting) |
| `orders_cancelled` | integer | | 0 | | Cancellations occurring this day |
| `first_orders` / `returning_orders` | integer | | 0 | | |
| `customers_ordering` | integer | | 0 | | Distinct customer keys ordering that day |
| `units_sold` / `units_returned` | integer | | 0 | | |
| `gross_sales` / `discounts` / `returns` / `net_sales` / `shipping` / `taxes` / `total_sales` | numeric(19,4) | | 0 | | Σ ledger by `local_date` (transaction basis) |
| `gift_card_sales` | numeric(19,4) | | 0 | | |
| `refunds` | numeric(19,4) | | 0 | | Money refunded (gross, incl. shipping & tax) by refund date |
| `cost_of_goods` | numeric(19,4) | | 0 | | Σ known costs |
| `cost_coverage_units` | integer | | 0 | | Units with known cost (to show coverage %) |
| `*_rc` twins | numeric(19,4) | | 0 | | for all money columns |
| `sessions` | integer | | 0 | | Sessions starting this day in channel |
| `visitors` | integer | | 0 | | Distinct persons with ≥ 1 session |
| `sessions_product_view` / `sessions_add_to_cart` / `sessions_checkout_started` / `sessions_shipping_step` / `sessions_payment_step` / `sessions_converted` | integer | | 0 | | Funnel (§8.14) |
| `checkouts_created` / `checkouts_completed` / `checkouts_abandoned` | integer | | 0 | | From F15 events |
| `accounts_created` | integer | | 0 | | `customer.created` with an account (not guest profile) |
| `is_final` | boolean | | false | | true after nightly reconciliation of D+1 |
| `computed_at` | timestamptz | | now() | | |

PK `(environment_id, local_date, channel_id)`.

#### 5.2.5 `analytics_daily_product`

Grain: day × channel × product × variant (variant NULL for product-level behavioural counters without variant context).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | | | PK | |
| `environment_id` | uuid | | | | |
| `local_date` | date | | | | |
| `channel_id` | uuid | | | FK | |
| `product_id` | uuid | | | FK → `product.id` (no cascade; product delete keeps history) | |
| `variant_id` | uuid | ✔ | NULL | | |
| `currency` | char(3) | | | | |
| `views` | integer | | 0 | | `product_viewed` events |
| `viewer_sessions` | integer | | 0 | | Distinct sessions viewing |
| `list_impressions` | integer | | 0 | | From `product_list_viewed` items (if sent) |
| `search_clicks` | integer | | 0 | | From search click attribution |
| `recommendation_clicks` | integer | | 0 | | `recommendation_clicked` |
| `add_to_cart_events` / `add_to_cart_units` / `remove_from_cart_units` | integer | | 0 | | |
| `wishlist_adds` | integer | | 0 | | |
| `orders_count` | integer | | 0 | | Orders containing the variant |
| `units_sold` / `units_returned` | integer | | 0 | | |
| `gross_sales` / `discounts` / `returns` / `net_sales` / `cost_of_goods` | numeric(19,4) | | 0 | | Transaction basis |
| `*_rc` twins | numeric(19,4) | | 0 | | |
| `out_of_stock_minutes` | integer | | 0 | 0..1440 | Minutes variant was unavailable in channel (variant rows only) |
| `is_out_of_stock_eod` | boolean | ✔ | NULL | | State at end of day |
| `computed_at` | timestamptz | | now() | | |

Indexes: `UNIQUE (environment_id, local_date, channel_id, product_id, coalesce(variant_id,…))`; `(environment_id, product_id, local_date)`; `(environment_id, local_date, channel_id, net_sales_rc DESC)`.

#### 5.2.6 `analytics_daily_customer`

Grain: `grain` (day|month) × period start × channel (NULL = all channels, exact distinct) × cohort month.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | | | PK | |
| `environment_id` | uuid | | | | |
| `grain` | enum(day\|month) | | | | |
| `period_start` | date | | | | Day, or first day of month |
| `channel_id` | uuid | ✔ | NULL | | NULL = all channels |
| `cohort_month` | date | | | | Cohort of the customers counted |
| `customers_ordering` | integer | | 0 | | Distinct customer keys with ≥ 1 order in period |
| `new_customers` | integer | | 0 | | Keys whose first order is in period |
| `returning_customers` | integer | | 0 | | `customers_ordering − new_customers` |
| `orders_count` / `first_orders` | integer | | 0 | | |
| `net_sales_rc` / `gross_sales_rc` / `discounts_rc` | numeric(19,4) | | 0 | | Order-date basis |
| `net_sales` | numeric(19,4) | ✔ | NULL | | Channel currency (only when channel_id not NULL) |
| `computed_at` | timestamptz | | now() | | |

Indexes: `UNIQUE (environment_id, grain, period_start, coalesce(channel_id,…), cohort_month)`; `(environment_id, grain, cohort_month)`.

#### 5.2.7 `analytics_daily_inventory` (NEW — not in registry; partitioned monthly)

Snapshot at 00:15 store-local for the previous day end state, per stock row.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | | | | |
| `snapshot_date` | date | | | PK part | End of this store-local day |
| `warehouse_id` | uuid | | | PK part, FK → `warehouse.id` | |
| `variant_id` | uuid | | | PK part, FK → `product_variant.id` | |
| `product_id` | uuid | | | | |
| `quantity_on_hand` / `quantity_allocated` / `quantity_reserved` / `quantity_available` | integer | | | | |
| `received_units` | integer | | 0 | | Σ positive receipt movements this day |
| `shipped_units` | integer | | 0 | | Σ fulfillment deductions this day |
| `unit_cost` | numeric(19,4) | ✔ | NULL | | A-11 |
| `cost_currency` | char(3) | ✔ | NULL | | |
| `inventory_value` / `inventory_value_rc` | numeric(19,4) | ✔ | NULL | | `on_hand × unit_cost` |
| `oldest_unit_age_days` | integer | ✔ | NULL | | FIFO (§8.16) |
| `weighted_age_days` | numeric(9,2) | ✔ | NULL | | Units-weighted average age |
| `age_bucket_units` | jsonb | | `{}` | | `{"0_30":n,"31_60":n,"61_90":n,"91_180":n,"181_365":n,"365_plus":n}` |
| `last_received_on` / `last_sold_on` | date | ✔ | NULL | | |

PK `(environment_id, snapshot_date, warehouse_id, variant_id)`. Retention: daily rows 400 days, then month-end rows only (kept 5 years).

#### 5.2.8 `analytics_daily_search` (NEW — not in registry)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | | | PK part | |
| `local_date` | date | | | PK part | |
| `channel_id` | uuid | | | PK part | |
| `locale` | text | | | PK part | |
| `query_normalized` | text | | | PK part, ≤ 200 (longer queries truncated) | `''` for browse aggregate per context |
| `source` | enum(search\|browse\|suggest) | | | PK part | |
| `searches` | integer | | 0 | | |
| `unique_sessions` | integer | | 0 | | |
| `zero_result_searches` | integer | | 0 | | |
| `searches_with_click` | integer | | 0 | | |
| `clicks` | integer | | 0 | | |
| `sum_first_click_position` | integer | | 0 | | For avg position |
| `searches_with_add_to_cart` | integer | | 0 | | |
| `orders` | integer | | 0 | | Attributed orders |
| `revenue_rc` | numeric(19,4) | | 0 | | Attributed net sales |
| `sum_result_count` | bigint | | 0 | | For avg results |
| `refinements` | integer | | 0 | | Searches followed by a filter change on the same query in session |
| `redirects` | integer | | 0 | | |

Retention 25 months.

#### 5.2.9 `analytics_job` (NEW — not in registry; proposed prefix `anj`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | | | PK | |
| `environment_id` | uuid | | | | |
| `kind` | enum(backfill_facts\|recompute_rollups\|recompute_inventory\|fx_refresh\|timezone_change\|search_rollups\|erase_subject\|popularity_refresh) | | | | |
| `date_from` / `date_to` | date | ✔ | NULL | `date_to >= date_from`; range ≤ 1 100 days per job | |
| `channel_ids` | uuid[] | | `{}` | | empty = all |
| `params` | jsonb | | `{}` | | e.g. `{customer_id}` for erase_subject |
| `status` | enum(queued\|running\|succeeded\|failed\|cancelled) | | `queued` | §7.3 | |
| `progress_pct` | numeric(5,2) | | 0 | | |
| `rows_processed` | bigint | | 0 | | |
| `error` | jsonb | ✔ | NULL | | |
| `requested_by_type` / `requested_by_id` | actor_ref | | | | |
| `started_at` / `completed_at` | timestamptz | ✔ | NULL | | |
| `created_at` / `updated_at` | timestamptz | | now() | | |

Indexes: `(environment_id, status, created_at)`. At most one `running` job per (environment, kind) except `erase_subject`.

#### 5.2.10 Event analytics store (NEW — not in registry; R-24)

Tables `analytics_event` and `analytics_session` live in a **columnar analytics database** (ClickHouse-compatible; R-24), not in the transactional Postgres. They are a derived read model: everything can be rebuilt from F19 `tracked_event` within `event_retention_days`. Physical layout: shared multi-tenant tables, partitioned by month, sorted by `(environment_id, local_date, …)`, every query forced through an `environment_id` row policy (T-1); one cluster per data region (01 T-4). Columns below are logical.

**`analytics_event`** — one row per F19 `tracked_event` with `context.consent.analytics = granted` (or recorded under `implied` mode), excluding bot-flagged visitors and `timeline_only` projections.

| Column | Type | Description |
|---|---|---|
| `environment_id`, `event_id` | uuid | `event_id` = `tracked_event.id` (dedupe key; ReplacingMergeTree-style) |
| `occurred_at` / `local_date` | timestamp / date | Store-local date |
| `channel_id` | uuid null | |
| `session_id` | text | Assigned per §8.24 when the event had none |
| `person_key` | text | `customer_id` if known else `visitor_id`; NULL after erasure |
| `name`, `kind`, `source` | text | From `tracked_event` |
| `page_path` / `page_type` / `referrer_domain` | text null | Normalized per §8.27 |
| `product_id` / `variant_id` / `category_id` / `brand_id` | uuid null | Lifted from properties for standard events |
| `checkout_id` / `order_id` | uuid null | |
| `value_rc` | decimal(19,4) null | Revenue or price in reporting currency where present |
| `device_type`, `browser_family`, `os_family`, `country` | text null | |
| `properties` | JSON string | Remaining properties (≤ 8 KB; larger values truncated) |

**`analytics_session`** — one row per session, upserted while the session is open and finalized 30 minutes after its last event.

| Column | Type | Description |
|---|---|---|
| `environment_id`, `session_id` | | PK |
| `channel_id` | uuid null | First event's channel |
| `person_key`, `customer_id`, `visitor_id` | | `customer_id` filled if the person identified during or after the session (BR-F19-04) |
| `started_at`, `ended_at`, `local_date`, `local_hour` | | `local_date` of `started_at` |
| `duration_s` | int | `ended_at − started_at` (0 for single-event sessions) |
| `events`, `page_views`, `product_views`, `searches` | int | |
| `landing_path`, `landing_page_type`, `exit_path`, `exit_page_type` | text | §8.27 |
| `is_bounce` | bool | Exactly 1 page view and no interaction event (add to cart, search, click events) |
| `is_engaged` | bool | Not bounce, or duration ≥ 10 s |
| `traffic_source`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`, `referrer_domain`, `click_id_type` | text | §8.25; `click_id_type ∈ {gclid, fbclid, ttclid, message}` |
| `message_id`, `journey_id`, `broadcast_id` | uuid null | When the session started from a tracked F19 link |
| `is_new_visitor` | bool | Visitor's first session in the environment |
| `device_type`, `browser_family`, `os_family`, `country`, `locale` | text | First event |
| `reached_product_view`, `reached_add_to_cart`, `reached_checkout`, `reached_shipping`, `reached_payment`, `converted` | bool | Funnel flags (§8.14) |
| `order_id`, `order_net_sales_rc` | | Converting order (first one) |
| `path_page_types` | array(text) | First 10 page types in order, consecutive repeats collapsed (§8.27) |
| `replay_url` | text null | Built from the session-replay connection (§8.31) when one is active |

Retention: `analytics_event` = F19 `event_retention_days`; `analytics_session` = 25 months (plan: Enterprise 5 years). Erasure per BR-F22-049 (rows of the person: `person_key`, `customer_id`, `visitor_id` NULLed; `properties` cleared).

#### 5.2.11 `analytics_order_touchpoint` (NEW — not in registry)

One row per (order, session) inside the attribution lookback window (§8.26). Postgres, partitioned monthly by order `local_date`.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | | | PK part | |
| `order_id` | uuid | | | PK part, FK → `analytics_order_fact.order_id` | |
| `session_id` | text | | | PK part | |
| `touch_index` / `touch_count` | smallint | | | 1-based | Position of this session among the order's touchpoints |
| `started_at` | timestamptz | | | | Session start |
| `traffic_source` / `utm_source` / `utm_medium` / `utm_campaign` | text | ✔ | | | From the session |
| `is_direct` | boolean | | | | `traffic_source = direct` |
| `w_last_touch` / `w_last_non_direct` / `w_first_touch` / `w_linear` / `w_position_based` / `w_time_decay` | numeric(7,6) | | | Σ per order per model = 1 | Credit weights |
| `order_local_date` | date | | | | Partition key |

Index `(environment_id, order_local_date, traffic_source)`.

#### 5.2.12 `analytics_next_purchase` (NEW — not in registry)

Nightly. "Customers whose order k contained A bought B in order k+1." Grain: environment × level × antecedent × consequent × window.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | | | PK part | |
| `level` | enum(product\|category) | | | PK part | |
| `antecedent_id` / `consequent_id` | uuid | | | PK part | Product or category |
| `window_days` | smallint | | 365 | PK part; 90 or 365 | Lookback on the antecedent order date |
| `customers_with_antecedent` | integer | | | | Distinct customer keys whose order contained A |
| `customers_next_bought` | integer | | | | …whose next order contained B |
| `next_purchase_rate` | numeric(7,6) | | | | `customers_next_bought / customers_with_antecedent` |
| `median_days_between` | integer | ✔ | | | Median days from A's order to the next order |
| `computed_at` | timestamptz | | | | |

Only the top 50 consequents per antecedent (by `customers_next_bought`, minimum 5 customers) are stored; replaced on each run.

#### 5.2.13 `analytics_insight` (NEW — not in registry; proposed prefix `ain`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `kind` | enum(anomaly\|trend\|milestone\|data_quality) | | | | §8.30 |
| `metric_key` | text | | | §8.18.1 key | |
| `channel_id` | uuid | ✔ | NULL | | NULL = all channels |
| `period_start` / `period_end` | date | | | | Store-local |
| `direction` | enum(up\|down) | ✔ | | | |
| `observed_value` / `expected_value` | numeric(19,4) | | | | Expected = seasonal baseline |
| `z_score` | numeric(8,3) | ✔ | | | |
| `drivers` | jsonb | | `[]` | ≤ 5 items `{dimension, value_id, value_label, contribution_pct, observed, expected}` | §8.30.2 |
| `summary_key` / `summary_params` | text / jsonb | | | F26 message key | Template text, always available |
| `summary_ai` | text | ✔ | NULL | ≤ 600 chars | Optional AI wording (R-17); numbers come only from `summary_params` |
| `severity` | enum(info\|notable\|critical) | | | | |
| `status` | enum(new\|seen\|dismissed) | | `new` | | Per environment (not per user) in v1.1 |
| `report_query` | jsonb | | | Q-1 | Opens the matching report |

Indexes: `(environment_id, created_at DESC)`, `(environment_id, status)`. UNIQUE `(environment_id, kind, metric_key, coalesce(channel_id,…), period_start)`. Retention 13 months.

### 5.3 Reporting

#### 5.3.1 `report_definition` (prefix `rpt`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `name` | text | | | 1..120 | |
| `description` | text | ✔ | NULL | ≤ 1 000 | |
| `based_on_standard_key` | text | ✔ | NULL | key from §8.18 | Provenance if duplicated |
| `query` | jsonb | | | schema Q-1 (§8.17) | Dataset, dimensions, measures, filters, sort, date range, comparison |
| `visualization` | jsonb | | `{"type":"table"}` | schema V-1 | |
| `visibility` | enum(private\|shared) | | `private` | | shared = everyone with `reports:read` in env |
| `owner_user_id` | uuid | | | FK → `user_account.id` | |
| `folder` | text | ✔ | NULL | ≤ 60 | Grouping in library |
| `last_run_at` | timestamptz | ✔ | NULL | | |
| `deleted_at` | timestamptz | ✔ | NULL | | Soft delete (30-day purge) |

Indexes: `(environment_id, owner_user_id) WHERE deleted_at IS NULL`; `(environment_id, visibility) WHERE deleted_at IS NULL`; unique `(environment_id, owner_user_id, lower(name)) WHERE deleted_at IS NULL`.

```jsonc
// V-1 visualization
{ "type": "line|bar|stacked_bar|area|pie|table|kpi|funnel|cohort_heatmap|map",
  "x": "date.day", "series": ["net_sales"], "breakdown": "channel", "stacked": false,
  "show_comparison": true, "table_columns": ["date.day","net_sales","orders"] }
```

#### 5.3.2 `report_schedule` (proposed prefix `rsc`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `name` | text | | | 1..120 | |
| `report_definition_id` | uuid | ✔ | NULL | FK → `report_definition.id` ON DELETE CASCADE | exactly one of this / `standard_report_key` |
| `standard_report_key` | text | ✔ | NULL | §8.18 key | |
| `parameter_overrides` | jsonb | | `{}` | | Filters (e.g. channel) merged into query |
| `frequency` | enum(daily\|weekly\|monthly) | | | | |
| `day_of_week` | smallint | ✔ | NULL | 1..7 (ISO) when weekly | |
| `day_of_month` | smallint | ✔ | NULL | 1..28 or -1 (last day) when monthly | |
| `time_of_day` | time | | `08:00` | | |
| `timezone` | text | | store timezone | IANA | |
| `date_range_preset` | enum(yesterday\|last_7_days\|last_week\|last_30_days\|month_to_date\|last_month\|quarter_to_date\|last_quarter\|year_to_date) | | | | Relative to run time |
| `include_comparison` | boolean | | false | | |
| `format` | enum(csv\|xlsx\|json) | | `csv` | | |
| `delivery` | enum(email\|webhook\|email_and_webhook) | | `email` | | |
| `email_recipients` | text[] | | `{}` | ≤ 20; BR-F22-045 | |
| `email_subject` | text | ✔ | NULL | ≤ 150; Liquid vars `{{report_name}}`, `{{date_range}}` | |
| `webhook_url` | text | ✔ | NULL | https only, ≤ 2 048 | |
| `webhook_secret_ref` | secret_ref | ✔ | NULL | | HMAC-SHA256 signing secret |
| `run_as_user_id` | uuid | | | FK → `user_account.id` | Permissions evaluated as this user at run time |
| `is_enabled` | boolean | | true | | |
| `next_run_at` | timestamptz | ✔ | NULL | | |
| `last_run_at` | timestamptz | ✔ | NULL | | |
| `last_status` | enum(delivered\|failed\|skipped) | ✔ | NULL | | |
| `consecutive_failures` | smallint | | 0 | | Auto-disable at 5 |

Indexes: `(environment_id, next_run_at) WHERE is_enabled`; `(environment_id, report_definition_id)`.

#### 5.3.3 `report_schedule_run` (NEW — not in registry; proposed prefix `rsr`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | | | PK | |
| `environment_id` | uuid | | | | |
| `report_schedule_id` | uuid | | | FK → `report_schedule.id` ON DELETE CASCADE | |
| `scheduled_for` | timestamptz | | | UNIQUE with schedule id | |
| `trigger` | enum(schedule\|send_now) | | `schedule` | | |
| `date_from` / `date_to` | date | | | | Resolved range |
| `status` | enum(queued\|running\|delivered\|partially_delivered\|failed\|skipped) | | `queued` | §7.4 | |
| `export_job_id` | uuid | ✔ | NULL | FK → `export_job.id` | F23 file |
| `row_count` | integer | ✔ | NULL | | |
| `message_ids` | uuid[] | | `{}` | → `message.id` (F19) | Emails sent |
| `webhook_status_code` | smallint | ✔ | NULL | | |
| `attempts` | smallint | | 0 | | |
| `error` | jsonb | ✔ | NULL | | |
| `started_at` / `completed_at` | timestamptz | ✔ | NULL | | |
| `created_at` | timestamptz | | now() | | |

Retention 180 days.

### 5.4 ER diagram

```mermaid
erDiagram
    search_settings }o--o| channel : "override for"
    search_settings }o--o| integration_connection : "engine"
    search_index }o--o| channel : "per channel x locale"
    search_index ||--o{ search_query_log : "served"
    search_index_task }o--|| search_index : "applied to live (+building)"
    search_synonym }o--o| environment_locale : "locale"
    search_redirect ||--o{ search_query_log : "redirect_id"
    search_merchandising_rule }o--o| category : "trigger"
    search_merchandising_rule }o--o| collection : "trigger"
    search_merchandising_rule }o--o| brand : "trigger"
    search_merchandising_rule }o--o{ segment : "audience"
    search_query_log }o--o| visitor : "refs"
    search_query_log }o--o| customer : "refs"
    search_query_log }o--o| sales_order : "attributed"
    analytics_daily_search }o--|| channel : "refs"
    analytics_settings ||--|| environment : "refs"
    analytics_order_fact ||--|| sales_order : "1:1"
    analytics_order_fact }o--o| customer : "refs"
    analytics_order_fact }o--o| journey : "attributed"
    analytics_sales_ledger }o--|| sales_order : "refs"
    analytics_sales_ledger }o--o| order_line : "refs"
    analytics_sales_ledger }o--o| product_variant : "refs"
    analytics_daily_sales }o--|| channel : "refs"
    analytics_daily_product }o--|| product : "refs"
    analytics_daily_product }o--o| product_variant : "refs"
    analytics_daily_customer }o--o| channel : "refs"
    analytics_daily_inventory }o--|| warehouse : "refs"
    analytics_daily_inventory }o--|| product_variant : "refs"
    report_definition ||--o{ report_schedule : "scheduled"
    report_schedule ||--o{ report_schedule_run : "runs"
    report_schedule_run }o--o| export_job : "file"
    report_definition }o--|| user_account : "owner"
```

---

## 6. Business rules & invariants

### 6.1 Search

- **BR-F22-001** Storefront search never returns a product that is not visible in the requested channel per 01 §14 (`is_published`, `published_at <= now()`, `visible_in_listings`), nor `status ≠ active`, nor soft-deleted. A query-time filter `published_at <= now()` is always added (protects against indexing lag for scheduled publishing).
- **BR-F22-002** Index documents never contain cost prices, `private_metadata`, exact stock quantities, unpublished translations (`*_translation.status = draft`), or non-storefront tags.
- **BR-F22-003** There is exactly one `live` `search_index` per `(environment, kind, channel, locale)`. Storefront queries go to the alias; aliases are swapped atomically (§8.9).
- **BR-F22-004** Every channel × enabled `channel_locale` pair has a storefront index. Adding a locale/channel creates an index (`reason = channel_added`); until it is `live`, queries for that locale fall back to the channel's default locale index and the response carries `"locale_fallback": true`.
- **BR-F22-005** Consistency target: a committed change that affects a document is visible in search within **5 s p95, 30 s p99** (event commit → engine refresh). Price and availability partial updates have priority 1.
- **BR-F22-006** Changes to index-affecting settings (`analyzer_overrides`, adding/removing a searchable field or facet source field, attribute filterable/searchable flag) set `reindex_required = true` and automatically start a blue/green rebuild (debounced 10 min, or immediately on "Apply now"). Weight changes, synonyms, stop words, typo settings, ranking and merchandising rules are **query-time** and apply within 60 s (settings cache TTL) without reindex — for external engines that require settings push, the adapter pushes them within 60 s.
- **BR-F22-007** Searchable field weights are integers 1..10; at most 40 searchable fields and 30 facets per settings row; at most 10 facets of `variant_level = true`.
- **BR-F22-008** A facet with `source = attribute` requires that attribute be "filterable in storefront" (A-4) and assigned to at least one product type; a searchable attribute must be of input type dropdown, multiselect, swatch, plain_text, rich_text, numeric, boolean, reference (name) — not file/date.
- **BR-F22-009** Multi-select facets use OR within the facet and AND across facets; facet counts are disjunctive (computed with every active filter except the facet's own). Single-select facets (`multi_select = false`) apply AND and their counts include their own filter.
- **BR-F22-010** Variant-level facets (`variant_level = true`) match a product only if **one variant** satisfies all active variant-level filters simultaneously (e.g. size M **and** color red on the same variant). Engines without nested support (`capabilities.nested_variants = false`) evaluate per-product (any variant per filter) and the response sets `"variant_match_approximate": true`.
- **BR-F22-011** When variant-level filters are active, `price` shown & sorted is the min (discounted) price among **matching** variants (`matched_price_min`).
- **BR-F22-012** Price filters and facets use the channel currency and the discounted price (`discounted_price_min`); input amounts are strings with ≤ currency decimals; `min > max` ⇒ `INVALID`.
- **BR-F22-013** Exact identifier match: if the trimmed, case-insensitive query equals a variant's SKU, GTIN or MPN in the channel, that product is returned at position 1 (above pins) with `match_type = "exact_identifier"` and the matching variant id; typo tolerance and stemming never apply to identifier fields.
- **BR-F22-014** Pagination: `per_page` 1..`max_per_page` (default 24, max 100); `page × per_page ≤ max_result_window` (default 1 000, max 10 000 by plan) else `SEARCH_RESULT_WINDOW_EXCEEDED`. *Deviation from 01-conventions §11:* search operations use page/offset pagination (page jumping over relevance-ranked results); an opaque `after` cursor is also accepted and encodes the offset + index version + query hash.
- **BR-F22-015** Pagination consistency: the response includes `index_version`; if the alias was swapped between page requests carrying the same cursor, results come from the new index (no error) and `index_version` changes — clients may restart.
- **BR-F22-016** Merchandising rules are evaluated in ascending `priority` then `created_at`; all matching live rules apply in order (pins merge: earlier rule wins a position conflict; boosts multiply; hides union) until a rule with `stop_processing = true` is applied. A rule is **live** iff `status = active` AND (`starts_at` NULL or ≤ now) AND (`ends_at` NULL or > now).
- **BR-F22-017** Pinned products are shown only if they pass the shopper's active filters and BR-F22-001; a pinned product not matching the text query is still shown at its position (pins are explicit merchandising) unless it fails filters. Pins apply only to page positions ≤ 100.
- **BR-F22-018** Hidden products (merch `hides`) are removed before facet counting; buried/boosted products affect ranking only.
- **BR-F22-019** B2B/price-list prices are not in the index; storefronts that need customer-specific prices re-price the visible page via F15/F12 APIs. Price facets/sort use channel prices.
- **BR-F22-020** Search redirects are evaluated before searching; an enabled live redirect whose `queries` match (exact or phrase) the normalized query in the request's channel & locale returns `redirect` and **no** results (`total = 0`, facets omitted). Overlap of the same normalized exact query in two enabled redirects with intersecting channel/locale scope is rejected (`UNIQUE`, field `queries`).
- **BR-F22-021** Synonyms are applied at query time only, after stop-word removal and before typo expansion; a one-way synonym `A → B` expands A to (A OR B), never B to A. Synonym expansion depth is 1 (no transitive chains). Max 50 expanded terms per query.
- **BR-F22-022** Stop words are removed from the query only if at least one non-stop-word token remains; phrases in quotes keep stop words.
- **BR-F22-023** Queries: max 512 chars raw (truncated, `query_truncated: true`), max 32 tokens; empty `q` in `products.search` ⇒ behaves like browse with `sort = browse_default`.
- **BR-F22-024** Personalization: only applied when the request carries a person (customer token or visitor id) with `consent.analytics = true` (or `consent.personalization` if provided) and `ranking.personalization_weight > 0`; it never adds or removes results, only reorders, and never applies to pinned positions.
- **BR-F22-025** Admin search results are filtered by the caller's permissions (`required_permission`) and channel restrictions (`role_assignment.channel_ids`): channel-bound docs whose `channel_id` is not in the allowed set are excluded **in the engine query**, never post-filtered after limiting.
- **BR-F22-026** Query log writes are asynchronous and must never fail or delay the search response (drop on back-pressure, counted in metric `search_log_dropped_total`).
- **BR-F22-027** Requests identified as bots (UA list, > 10 req/s per IP-session) are served but logged with `is_bot = true` and excluded from analytics, popularity and suggestions.
- **BR-F22-028** Popular-query suggestions only include queries with `result_count > 0` in the last search, ≥ `min_query_frequency_30d` searches from ≥ 3 distinct sessions, not in `blocklist`, not containing an email/phone/12+-digit number pattern (PII guard).

### 6.2 Analytics

- **BR-F22-030** All daily boundaries use `store_settings.timezone` at the time of computation. Changing the timezone triggers `analytics_job(kind=timezone_change)` recomputing `local_date` columns and all rollups for full history; until done, dashboards show a "Recomputing" banner.
- **BR-F22-031** Currency conversion: amounts are converted to `reporting_currency` at the F05 `exchange_rate` effective on the **order's** `local_date` (latest rate with `effective_on <= local_date`); all later adjustments of that order (returns, refunds, edits) reuse the order's `fx_rate`, so an order fully refunded nets to exactly 0 in reporting currency. Exception: the OSS/VAT report uses its own rule (§8.22).
- **BR-F22-032** Missing rate: `fx_status = missing`, `_rc` columns NULL; rollups exclude these rows from `_rc` sums and expose `fx_missing_orders` in the response metadata; when a rate is added (`exchange_rate.updated`), an `fx_refresh` job fills them. A rate older than 7 days ⇒ `fx_status = stale` (used, but flagged).
- **BR-F22-033** Test orders (`is_test`) and draft orders are excluded unless `include_test_orders = true` (test orders only; drafts never). Orders in non-production environments are reported normally within that environment.
- **BR-F22-034** Transaction-date basis is the default for sales metrics; every dataset that supports it exposes `basis: transaction_date|order_date` in the query. Cohort, LTV, return-rate and attribution reports always use order-date basis.
- **BR-F22-035** The ledger is append-only. Corrections (e.g. snapshot bug fix, FX refresh) are applied by recompute jobs which delete and rebuild ledger partitions for a date range transactionally per partition; never by in-place edits from consumers.
- **BR-F22-036** Idempotency: ledger rows are unique by `(source_event_id, order_line_id, kind)`; replays of the same event produce no duplicates.
- **BR-F22-037** Gift card product sales are excluded from gross/net sales, AOV and units; they are reported as `gift_card_sales`. Gift card and store credit **tenders** do not reduce sales (01 §6.3).
- **BR-F22-038** Loyalty reward redemptions are discounts (01 §6.3) and appear in `discounts` with `source = loyalty`.
- **BR-F22-039** Free gift lines (`is_gift`) contribute units and `gross_sales` with an equal `discounts` amount (net 0).
- **BR-F22-040** Cost of goods is the order line's `unit_cost_amount` snapshot (A-8); if NULL, cost is unknown and the line is excluded from `cost_of_goods` and counted out of `cost_coverage_units`; gross profit and margin show coverage % and are hidden when coverage < 50 %.
- **BR-F22-041** Distinct-count measures (`customers`, `visitors`, `sessions` across days) are never summed across rows; the query engine computes them from facts (`analytics_order_fact`, `tracked_event`) or month-grain rows, and marks them `non_additive` in metric metadata.
- **BR-F22-042** Freshness SLAs (p95): today counters (orders, sales, sessions) ≤ 60 s; product daily ≤ 5 min; search analytics ≤ 5 min; customer/cohort month rows ≤ 1 h; inventory snapshot daily by 01:00 store-local; day D marked `is_final` after reconciliation at 03:00 store-local on D+1; ledger edits > 3 days old are reflected within 5 min but only re-verified by the weekly reconciliation.
- **BR-F22-043** Channel-restricted staff (`role_assignment.channel_ids`) see analytics only for their channels; "All channels" totals are computed over allowed channels only; reporting-currency is used whenever > 1 currency is in scope.
- **BR-F22-044** Customer-identifying dimensions (customer email, name, customer id) require `customers:read`; cost/margin measures require `products:read_cost`; payment fee measures require `payments:read`. Missing permission ⇒ field omitted from builder and `PERMISSION_DENIED` if requested explicitly.
- **BR-F22-045** Scheduled report email recipients must be (a) active members of the organization with `reports:read` in this environment, or (b) addresses whose domain is in `analytics_settings.report_email_domains`. Others ⇒ `INVALID` (`REPORT_RECIPIENT_NOT_ALLOWED`). In non-production environments F19's allow-list rules (01 §1 T-3) also apply.
- **BR-F22-046** A schedule runs with `run_as_user_id`'s permissions at run time; if the user lost `reports:read` or left the org, the run is `skipped`, the schedule disabled, and its owner (and environment admins) notified via F25 `staff_notification`.
- **BR-F22-047** Report query guardrails (§8.17): max 5 dimensions, 20 measures, 10 filters, date range ≤ 3 years (plan: Enterprise 5), result rows ≤ 10 000 interactive / 1 000 000 export, timeout 15 s interactive / 10 min export, ≤ 30 concurrent queries per environment.
- **BR-F22-048** Forwarding to external analytics only occurs in `production` environments unless the connection has `allow_non_production = true` and only for events whose consent passes §8.19; raw IP and user agent are forwarded only to destinations requiring them (Meta, TikTok) when marketing consent is granted, and never persisted by F22.
- **BR-F22-049** Erasure: on `customer.deleted` with erasure (F14 `gdpr_request` completed), F22 nulls `customer_id`, `customer_key`, `session_id`, UTM fields in facts and `visitor_id/customer_id/session_id/ip_truncated` in `search_query_log` for that person, and `person_key`/`customer_id`/`visitor_id`/`properties` in the event analytics store (§5.2.10); aggregates are kept. Completion within 72 h; confirmation reported back to F14 via `analytics_job(kind=erase_subject)` status.
- **BR-F22-050** Rollups are deterministic: recomputing a date range from facts yields byte-identical rows (except `computed_at`).

#### 6.2a Behaviour & customer insights

- **BR-F22-051** The event analytics store receives only events allowed for analytics: `context.consent.analytics = granted`, or not denied under F19 `tracking_consent_mode = implied`. Bot-flagged visitors and `timeline_only` projections are excluded. Domain projections (orders, checkouts) are copied regardless of consent but without `person_key` when analytics consent is missing, so revenue totals stay complete.
- **BR-F22-052** A session is identified by the client `session_id`; events without one are assigned to the person's latest session if it ended ≤ 30 min before, else a new session id `srv_<uuidv7>` is created. Sessions never span store-local midnight for daily rollups (they are counted on the day they started) and never exceed 24 h (split).
- **BR-F22-053** Traffic source is decided once per session from its first event (§8.25) and never changes afterwards; later UTM-tagged events in the same session start a **new** session (Google Analytics behaviour), so each session has exactly one source.
- **BR-F22-054** Page paths are normalized before storage: lower-cased host removed, trailing slash removed, query string stripped except `page_path_query_allowlist`, fragments removed, ids of the platform's own entities kept. Email addresses, tokens and digit runs ≥ 9 in paths are replaced by `:redacted` so URLs never carry PII into reports.
- **BR-F22-055** Multi-touch attribution (§8.26) reports credit only; it never changes order facts, F19 `conversion_attribution` or any money totals. The sum of credited revenue over all sources equals the order-fact revenue in scope (orders without any session are credited to `unknown`).
- **BR-F22-056** Behaviour datasets (`behaviour`, `pages`, `paths`, `marketing`) count sessions and visitors exactly (distinct) per query; they are never summed from daily rows.
- **BR-F22-057** Path analysis returns only paths followed by ≥ 10 sessions in the range (k-anonymity) and at most 50 paths; free-text properties are never part of a path.
- **BR-F22-058** Customer habit reports use order-date basis and customer keys (§3); RFM groups come from F19 `customer_profile.traits` as of the last nightly run (shown as "as of" in the report). Customer-level rows require `customers:read` (BR-F22-044).
- **BR-F22-059** Insights (§8.30) are generated only for metrics with ≥ 28 days of history and a daily baseline ≥ the metric's minimum volume (e.g. ≥ 20 orders/day for AOV, ≥ 200 sessions/day for conversion rate); at most 5 new insights per environment per day, highest severity first. AI wording is generated only when `organization.ai_features_enabled` (R-17) allows it, and must not introduce numbers absent from `summary_params`.
- **BR-F22-060** Warehouse export (§8.29) sends PII columns (email, name, address, phone) only when the connection's `include_pii = true`, set by a user holding `customers:read` and `analytics:manage`; erasures are propagated to the destination within 72 h (BR-F22-049).
- **BR-F22-061** Session-replay links (§8.31) pass only the anonymous visitor id and session id to the replay tool; the platform never sends emails, names or order data to it.

---

## 7. State machines

### 7.1 `search_index.status`

```mermaid
stateDiagram-v2
    [*] --> building : rebuild requested (initial/settings/schema/engine/manual/recovery/channel_added)
    building --> catching_up : bulk load finished
    catching_up --> validating : replayed tasks with enqueued_at >= watermark_at, lag < 2 s
    validating --> live : checks pass → alias swap (previous live → retired)
    validating --> failed : doc count deviation > 0.5 % or probe queries fail
    building --> failed : engine error after 3 retries / timeout 6 h
    catching_up --> failed : cannot catch up within 30 min
    failed --> [*] : deleted after 7 days
    live --> retired : newer version promoted
    retired --> live : rollback within 24 h (alias swap back)
    retired --> deleted : 24 h after retirement
    deleted --> [*]
```

Only one `building|catching_up|validating` version per alias at a time; a new rebuild request while one is in progress cancels the in-progress build (`failed`, `error.code = SUPERSEDED`) unless `reason = manual` and the in-progress one is > 80 % done (then the request is queued).

### 7.2 `search_merchandising_rule.status`

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> active : activate (validates actions & targets)
    active --> paused : pause
    paused --> active : resume
    active --> archived : archive
    paused --> archived : archive
    draft --> archived : archive
    archived --> draft : restore
```
Schedule (`starts_at/ends_at`) is orthogonal: "live" = active ∧ within window. Dashboard shows derived badges: `Scheduled` (active, starts_at > now), `Live`, `Expired` (active, ends_at ≤ now).

### 7.3 `analytics_job.status`

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> running : worker picks (one running per env+kind)
    queued --> cancelled : cancel
    running --> succeeded
    running --> failed : error after 3 chunk retries
    running --> cancelled : cancel (stops after current chunk; completed chunks stay applied)
    failed --> queued : retry
```

### 7.4 `report_schedule_run.status`

```mermaid
stateDiagram-v2
    [*] --> queued : next_run_at reached / send_now
    queued --> skipped : schedule disabled, run-as user lacks permission, or previous run still running
    queued --> running
    running --> delivered : all deliveries OK
    running --> partially_delivered : email OK, webhook failed (or vice versa) after retries
    running --> failed : query/export failed or all deliveries failed
```
Webhook delivery retries: 3 attempts (1 min, 10 min, 60 min). Five consecutive `failed` runs disable the schedule.

---

## 8. Algorithms & computations

### 8.1 Document projection & availability

```text
build_document(product_id, channel, locale):
  p   = load product (+translation[locale] if status=published else default locale values)
  pcl = product_channel_listing(p, channel)
  if not eligible(p, pcl, channel): return DELETE          # BR-F22-001
  variants = product_variant where product_id = p.id and deleted_at is null
             join variant_channel_listing(channel) (price not null)
  if variants empty: return DELETE
  for v in variants:
     v.availability = variant_availability(v, channel)
  doc.availability = best(v.availability for v)  by order in_stock > low_stock > preorder > backorder > out_of_stock
  doc.price_min/max = min/max(v.price);  doc.discounted_price_min/max = pcl.discounted_price_min/max ?? price_min/max
  doc.attributes = product-level values ∪ (variant-level values aggregated, dedup)
  doc.categories = [primary] + secondary, each with path_ids from category.path (materialized)
  doc.collections = collection_product where collection listed+published in channel
  doc.rating_*   = product_rating_summary
  doc.popularity, units_30d, views_30d = popularity_cache(p, channel)      # §8.10
  doc.thumbnail  = first(product_media role=thumbnail) ?? first(gallery)
  return UPSERT(doc)

variant_availability(v, channel):
  if not v.track_inventory: return in_stock
  ws  = channel_warehouse(channel)                       # warehouses serving the channel
  avail = Σ over stock(v, w in ws) max(0, on_hand − allocated − reserved)
  if v.preorder_active (F07 preorder settings, end date in future): return preorder
  if avail = 0:
       return backorder if channel_inventory_settings.backorders_allowed(v) else out_of_stock
  if stock reorder point defined and avail <= Σ reorder_point: return low_stock
  return in_stock
```

### 8.2 Text analysis per locale

Index-time and query-time analyzers per locale (built-in engine MUST implement the bold ones; others fall back to `standard_folding`):

| Analyzer id | Locales | Pipeline |
|---|---|---|
| **`english`** | en, en-* | ICU tokenizer → lowercase → possessive strip → stop (en) → **Snowball English (porter2)** |
| **`polish_morfologik`** (default pl) | pl, pl-PL | ICU tokenizer → lowercase → **Morfologik lemmatizer** (dictionary-based lemmas, all lemmas indexed) → ASCII folding (ą→a, ć→c, ę→e, ł→l, ń→n, ó→o, ś→s, ź/ż→z) indexed as **additional** token → stop (pl) |
| `polish_stempel` | pl | ICU → lowercase → Stempel algorithmic stemmer → folding (alternative for engines lacking Morfologik) |
| **`german`** | de | ICU → lowercase → German normalization (ä→a, ß→ss) → light stemmer |
| `german_decompound` | de | as `german` + dictionary decompounder (e.g. "Sommerkleid" → sommer, kleid) |
| **`french`**, **`spanish`**, **`italian`**, **`dutch`**, **`portuguese`** | fr, es, it, nl, pt | ICU → elision (fr/it) → lowercase → folding → Snowball light stemmer of the language |
| **`czech`** | cs | ICU → lowercase → Czech stemmer → folding |
| `swedish`, `danish`, `norwegian`, `finnish`, `romanian`, `hungarian`, `turkish`, `russian`, `ukrainian`, `slovak` | resp. | ICU → lowercase → Snowball stemmer where available → folding |
| **`standard_folding`** | any other | ICU tokenizer → lowercase → ASCII folding |
| **`identifier`** | (sku, gtin, mpn) | keyword → lowercase → strip `-`, `_`, spaces, `.` (both raw and stripped indexed); edge-ngram 3..20 for prefix in admin index |
| **`autocomplete`** | all | locale analyzer + edge-ngram 2..15 on `name`, `brand`, `categories` (separate sub-field) |

Rules: folding is applied symmetrically, so "lozko" matches "łóżko" and "Łóżko" matches "lozko"; exact (unfolded) matches score 1.2× higher than folded-only matches. Number tokens are kept intact ("iphone 15" ≠ "iphone 16").

### 8.3 Query processing pipeline (`products.search`)

```text
search(req):
  ctx = resolve(channel, locale → index alias, settings(channel) merged with default)
  q   = truncate(req.q, 512); qn = normalize_query(q)
  # 1. redirects
  if r = match_redirect(qn, channel, locale): log(...redirect_id); return {redirect: url(r)}
  # 2. rules
  rules = live_rules(trigger=query match qn | all_searches, channel, locale, person segments)   # BR-F22-016
  # 3. identifiers
  idhit = engine.lookup_identifier(stripped(q))   # sku/gtin/mpn exact, channel index
  # 4. query understanding
  tokens = analyze(q, locale); tokens = remove_stop_words(tokens) (BR-F22-022)
  expanded = apply_synonyms(tokens, locale)  (BR-F22-021)
  # 5. filters
  F = shopper filters(req.filters) ∪ rule.filters ∪ base filters (published_at<=now, purchasable_only?)
  H = ∪ rule.hides selectors
  # 6. retrieval & scoring
  res = engine.query({text: expanded, fields+weights, typo, filters: F, exclude: H,
                      boosts: rule boosts/buries + personalization + availability + popularity (§8.4),
                      sort: req.sort ?? rule.sort ?? settings.search_default,
                      facets: facet_requests(ctx, F) (§8.5), page window})
  # 7. zero-result handling (§8.7) if res.total = 0
  # 8. merchandising post-processing: identifier hit → position 1; pins (§8.6)
  # 9. optional sync hook search.rerank_results (§9.4) on the current page only
  # 10. response + async log (BR-F22-026) + tracked event projection (§10.1)
```

### 8.4 Ranking

For `sort = relevance` (or `featured` in browse):

```text
text_score      = engine BM25-like score with field weights w_f (1..10):
                  Σ_f  w_f × bm25(tokens, field f) × (1.2 if exact-unfolded match else 1.0)
                  × typo_penalty (0 typos: 1.0, 1 typo: 0.8, 2 typos: 0.6)
                  × phrase_bonus (1.5 if all tokens adjacent in order in name/variant_names)
text_norm       = text_score / max(text_score over result set)       # 0..1 (=1 in browse mode)
merch_mult      = Π boost.factor of matching boost selectors × Π bury.factor of matching bury selectors
                  clamp to [0.01, 10]
personal        = personalization_weight × max(affinity(category ∈ doc.categories.path_ids),
                                               affinity(brand = doc.brand.id))          # 0..0.5
avail_mult      = 1                        if doc.in_stock
                  out_of_stock_factor      if out_of_stock = demote
                  (sort to bottom)         if out_of_stock = bottom
                  (filtered out)           if out_of_stock = hide
newness         = new_arrival_boost if (now − published_at) ≤ new_arrival_days else 0
final_score     = text_norm × merch_mult × (1 + personal + newness) × avail_mult
                  + popularity_weight × doc.popularity
tie-breaks      : final_score desc → popularity desc → published_at desc → id asc (deterministic)
```

Other sorts (`price_asc` uses `matched_price_min ?? discounted_price_min`, `price_desc` uses max, `newest` = `published_at desc`, `best_selling` = `units_30d desc`, `rating` = Bayesian `(C×m + Σratings)/(C + n)` with C = 10, m = channel mean rating, `name_asc/desc` = ICU collation, `discount` = `discount_percent desc` then `published_at desc`). For non-relevance sorts, merch boosts are ignored, pins still apply, and `out_of_stock = bottom|demote` still sorts out-of-stock items after in-stock items (stable sort within groups); `hide` filters.

`featured` (browse default): if the context is a collection with manual sort → `collections[].position` asc; else relevance formula with `text_norm = 1`.

### 8.5 Facet computation

```text
facet_requests(ctx, F):
  defs = browse? category_facet_config(ctx.category) (§5.1.0.a) : settings.facets
  defs = defs ∩ req.facets (if client asked for a subset)
  for d in defs:
    F_d = (d.multi_select) ? F without filters on d.key : F        # disjunctive
    if d.type = term:    agg = terms(field(d), size = d.max_values (≤ 100), order by d.sort) over F_d
                         include selected values even if outside top-N (count may be 0)
    if d.type = range:   agg = stats(min,max) over F_d; buckets = d.buckets="auto" ? nice_buckets(min,max,5) : fixed
                         each bucket {from, to, count}; price buckets in channel currency minor units
    if d.type = boolean: agg = count(field = true) over F_d
    hierarchical (category): the tree with counts per node: the top level, and children only below an
                         opened category (a selected one, an ancestor of a selected one); browsing a
                         category starts the tree at its children. max_values applies per parent
  engines execute all facet aggs in one request when supported (filter-aggregations); otherwise one
  request per multi-select facet with an active filter (max 6 extra requests, else counts approximate
  and response sets facet.approximate = true)

nice_buckets(min,max,n): step = nice_number((max−min)/n) where nice_number ∈ {1,2,2.5,5}×10^k;
                         boundaries floor(min/step)*step … ceil(max/step)*step; drop empty edge buckets
```

### 8.6 Merchandising application

```text
apply_merch(results_page_window, rules):
  pins = []                                    # (position, product_id)
  for rule in rules (ordered BR-F22-016):
     for pin in rule.actions.pins:
        if position not already taken and product not already pinned: pins.append(pin)
     if rule.stop_processing: break
  ordered = organic results excluding pinned ids
  for (pos, pid) in sorted(pins by pos):
     if pid passes F and visibility (BR-F22-017): insert pid at index pos-1 (if pos-1 ≤ len(ordered))
  identifier hit (if any) → moved to index 0
  pagination applied after insertion; total = organic_total + inserted pins not in organic set
```

Category-triggered rules are also materialized nightly into `boost_tags` for engines that cannot express selector boosts at query time (adapter capability `query_time_boosts = false`).

### 8.7 Zero results & did-you-mean

```text
if total = 0 and settings.zero_results.relax_operator:
    res = engine.query(... operator=OR, min_should_match=1, typo max=2); fallback_used = relaxed
if total still 0 or total < 3:
    if did_you_mean: cand = spell_suggest(qn):
        candidates from (a) index term dictionary of name/brand/category fields,
                        (b) popular queries (analytics_daily_search 30 d, result_count>0)
        score = freq(c) / (1 + edit_distance(qn, c)²), require edit_distance ≤ max_edit_distance,
                same first letter, len ratio 0.7..1.4
        if total = 0 and best: res = search(best); response.corrected_query = best; fallback_used = corrected
        elif best: response.did_you_mean = best      # suggestion only
if total still 0:
    fallback = popular_in_channel → top fallback_limit by popularity (respecting shopper filters)
             | suggested_category → browse of the category with best text match on category names
    response.fallback = {type, items}; is_zero_result = true is logged (before fallback)
```

### 8.8 Suggestions (`search.suggest`)

```text
suggest(prefix, channel, locale):
  if len(prefix) < min_chars: return empty
  queries    = top N popular queries (BR-F22-028) with prefix match on token boundaries, ordered by
               searches_30d × ctr_factor (1 + CTR), from in-memory per-(env,channel,locale) trie refreshed every 10 min
  categories = autocomplete on category names (published in channel), order by product count
  brands     = autocomplete on brand names
  products   = products.search(prefix, per_page = limits.products, typo on, prefix on last token)
  redirects  = redirects whose query starts with prefix (max 2) → returned as "links"
  all sections in parallel; total budget 80 ms; sections missing at timeout are omitted (partial: true)
```

### 8.9 Blue/green rebuild

```text
rebuild(alias, reason):
  idx = insert search_index(status=building, version = max+1, watermark_at = now(),
                            settings_hash, schema_hash)
  engine.create_index(idx.physical_name, schema(ctx), settings(ctx))
  ids = eligible product ids for (channel)  ; idx.expected_document_count = |ids|
  for batch of 500 ids: docs = build_document(...); engine.bulk_upsert(idx, docs); progress
  status = catching_up
  # incremental worker, while any non-live version exists for alias, writes to BOTH live and building
  # versions for tasks enqueued after watermark_at; additionally replay:
  replay tasks/events committed in [watermark_at, now] for this alias (from domain_event by time)
  status = validating
  checks: |document_count − expected| / expected ≤ 0.5 %
          10 probe queries (top 10 popular queries of the channel): both versions return ≥ 1 result
          where live returned ≥ 1, and top-10 overlap ≥ 30 % unless reason ∈ {settings_change, schema_change}
  engine.swap_alias(alias, idx)   # atomic
  previous.status = retired (retired_at = now) ; idx.status = live ; emit search.index.promoted
  schedule delete of previous after 24 h
```

Scheduling: initial builds immediately; settings-triggered builds debounced 10 min; full nightly rebuilds are **not** required (incremental is authoritative) but a weekly drift check samples 1 % of products, compares document hashes and enqueues upserts for mismatches.

### 8.10 Popularity signals

```text
nightly 02:00 store-local + intraday every 15 min for products with activity:
  for (product, channel):
    u = Σ units_sold over last 30 d with day weights exp(−age_days/14)
    v = Σ views ...same decay ;  a = Σ add_to_cart_units ...same decay
    raw = 0.6 × log1p(u) + 0.3 × log1p(v) + 0.1 × log1p(a)
  popularity = raw / max(raw over channel)        # 0..1
  units_30d, views_30d = undecayed sums
  enqueue partial_popularity tasks for products whose popularity changed by > 0.02 (priority 9)
```

### 8.11 Incremental indexing pipeline

Event → task mapping (storefront index unless noted; **admin** = admin index):

| Event | Task(s) |
|---|---|
| `product.created/updated` | upsert product (all channels); admin upsert |
| `product.deleted` | delete product (all channels); admin delete |
| `product.published/unpublished` | upsert product (`data.channel_id`), priority 1; if `published_at` in future → task with `not_before = published_at` |
| `variant.created/updated/deleted` | upsert parent product; admin upsert variant |
| `variant.price_changed` | partial_price product (`channel_id`), priority 1 |
| `product.discounted_prices_recalculated` | partial_price products (A-1) |
| `promotion.started/ended` | safety net: resolve affected products via F13 `promotion.resolve_products(promotion_id, channel_ids)`; partial_price each with `not_before = occurred_at + 30 s` (BR on A-1) |
| `stock.updated`, `variant.out_of_stock`, `variant.back_in_stock` | partial_stock product (`channel_id` if given) priority 1 |
| `category.created/updated/deleted` | if name/slug/path/parent/translations/facet_config changed → fan_out category (products whose categories include it or descendants); suggestion cache refresh |
| `collection.*` (incl. membership & channel listing changes) | fan_out collection |
| `brand.*` | fan_out brand |
| `attribute.updated` (name/value translations) | fan_out attribute (products using it); filterable/searchable flag change → settings_hash change → rebuild (BR-F22-006) |
| `review.published` | partial_rating product |
| `channel.created`, `channel.locale_added` | rebuild(reason=channel_added) for new alias |
| `channel.deleted`, `channel.locale_removed` | drop alias & versions |
| `order.created/updated/...`, `customer.*`, `voucher.*`, `gift_card.*`, `page.*`, `promotion.*`, `order.return.*` | admin upsert/delete |

Worker:

```text
loop:
  tasks = claim up to 200 tasks where not_before <= now order by priority, enqueued_at  (lease 60 s)
  group by (entity, channel); collapse operations: delete > upsert > partial_* (upsert supersedes partials)
  fan_out tasks: expand member products in pages of 1 000 into upsert tasks (priority 6)
  for each target alias (live + building/catching_up versions):
     docs = build_document / build_partial (only changed fields) ; engine.bulk(alias_versions, ops)
  on success delete tasks; on failure attempts++, not_before = now + 2^attempts s (max 15 min);
  after 10 attempts → mark index degraded, emit search.index.degraded, keep task for manual retry
Ordering per entity is guaranteed because document content is always re-read from the DB at
processing time (last-write-wins on current state), not from event payloads.
Refresh: engine refresh interval ≤ 1 s (or explicit refresh after bulk) to meet BR-F22-005.
```

### 8.12 Search engine adapter contract

Every engine (built-in or F24 connector, category `search`) implements:

| Operation | Input | Output | Notes |
|---|---|---|---|
| `capabilities()` | — | `{nested_variants, query_time_boosts, disjunctive_facets_single_request, synonyms_query_time, max_result_window, analyzers[], supports_alias_swap, max_doc_bytes}` | Drives fallbacks (BR-F22-010, §8.5, §8.6) |
| `create_index(name, schema, settings)` | schema = field list with types & flags from §5.1.1; settings = analyzer, synonyms, stop words, typo config, ranking attributes | `{ok}` | Idempotent by name |
| `delete_index(name)` | | | |
| `swap_alias(alias, name)` | | | Must be atomic; adapters without aliases emulate via a stored pointer read per request (cached 1 s) |
| `bulk(name[], ops[])` | ops: `{op: upsert|delete|partial, id, doc|fields}` ≤ 1 000 ops / 10 MB | `{succeeded, failed: [{id, error}]}` | |
| `push_settings(name, settings)` | synonyms, stop words, weights, typo | | For engines without query-time synonyms |
| `query(name, SearchRequest)` | normalized request (text tokens & expansions, fields/weights, filters AST, exclusions, boosts list, facets list, sort, offset, limit, identifier lookup) | `SearchResult {total, hits:[{id, score, matched_variant_ids, highlights}], facets, took_ms, approximate_flags}` | Filters AST: `and/or/not`, `term`, `terms`, `range`, `exists`, `nested(variants, …)` |
| `lookup_identifier(name, value)` | | `[{product_id, variant_id}]` | |
| `count(name)` | | integer | For validation |
| `health()` | | `{status: ok|degraded|down, latency_ms}` | Polled every 30 s |

Failure handling: if the engine is `down` for storefront queries, the API returns `SEARCH_UNAVAILABLE` (503) for `products.search`; `products.list` falls back to a database query (category/collection membership, sort by `featured` = collection position or `published_at desc`, no facets, `degraded: true`) for at most 1 000 results. External engine connectors must forward documents within the same consistency SLA; their latency counts against BR-F22-005.

Built-in engine: managed full-text engine per region (implementation choice, e.g. OpenSearch-compatible cluster or embedded Tantivy-based service) satisfying all capabilities = true. Index names are prefixed with the environment id; no cross-environment queries are possible (T-1).

### 8.12.1 Admin search (command palette)

```text
admin_search(q, types?, limit_per_type=5):
  caller perms P, allowed channels C (NULL = all)
  patterns (checked first, exact identifier match on `identifiers`):
     ^#?\d{1,10}$                  → order number / return number
     email regex                    → customer email, order email
     ^\+?[\d\s-]{7,}$               → phone (normalized E.164 & digits)
     ^(ord|cus|prd|var|…)_[A-Za-z0-9]+$ → direct id lookup
     sku/gtin shapes                → identifiers
  filter := required_permission ∈ P AND (channel_id IS NULL OR channel_id ∈ C)   # BR-F22-025
  results = engine.query(admin_alias, text=q on title^5, identifiers^10 (prefix), keywords^1,
                         filter, group_by entity_type top limit_per_type, recency boost on sort_at
                         (score × (1 + 0.2 × exp(−age_days/90))))
  return exact-pattern hits first, then groups in order: orders, customers, products, variants, others
```
Latency target p95 < 150 ms. The admin index has no facets; documents carry ≤ 4 KB.

### 8.13 Sales ledger posting

All amounts below are read from F18 snapshots (A-8); `net` = tax-exclusive, `gross` = tax-inclusive. Each handler runs in one transaction: write ledger rows (idempotent, BR-F22-036) + upsert `analytics_order_fact` + enqueue rollup deltas (§8.21).

```text
on order.created (status ≠ draft):
  fx = fx_rate(order.currency → reporting, order.local_date)               # §8.13.1
  for line in order.lines:
     gross  = round(line.undiscounted_unit_price_net × line.quantity)
     net    = line.total_net                                              # after all line + allocated order discounts
     post(kind=placed, line, quantity=+qty, gross_sales=gross, discounts=gross−net,
          net_sales=net, taxes=line.tax_amount, total_sales=net+line.tax_amount,
          cost_of_goods = line.unit_cost_amount × qty if known)
  post(kind=placed, line=NULL, shipping=order.shipping_price_net, taxes=order.shipping_tax_amount,
       total_sales = shipping + tax)
  if settings.bundle_revenue_allocation = components: reallocate(bundle parents → components)  # below

on order.updated with changes.lines (order edit after placement):
  for each line (new, changed, removed):
     current = Σ ledger(order_line_id) per column
     target  = values computed as in placed for the new snapshot (0 for removed lines)
     post(kind=edited, deltas = target − current) if any delta ≠ 0
  same for shipping row

on order.refunded (refund r, F18 order_refund + lines):
  for rl in r.lines:
     reversible = Σ ledger(line).net_sales                                  # remaining net (≥ 0)
     amt_net    = min(rl.amount_net, reversible)
     post(kind=returned, line, quantity = −rl.quantity, returns = amt_net, net_sales = −amt_net,
          taxes = −rl.tax_amount × (amt_net / rl.amount_net), cost_of_goods = −unit_cost × rl.quantity
          if rl.restock or return received, return_reason_code = rl.reason)
  if r.shipping_amount_net > 0:
     post(kind=shipping_refund, shipping = −min(r.shipping_net, Σ shipping), taxes = −r.shipping_tax)
  if r has no lines and no shipping (amount-only):
     t = order.taxes / (order.net_sales + order.shipping) (effective rate, 0 if denominator 0)
     amt_net = min(r.amount / (1 + t), Σ ledger(order).net_sales)
     post(kind=refund_adjustment, line=NULL, returns = amt_net, net_sales = −amt_net,
          taxes = −(r.amount − amt_net))
  order_fact.refunds += r.amount (gross money) ; daily_sales.refunds(local_date(r.created_at)) += r.amount

on order.cancelled:
  for line: remaining_qty = line.qty − Σ(−quantity of returned/cancelled rows)
            remaining_net = Σ ledger(line).net_sales ; remaining_tax = Σ ledger(line).taxes
     if remaining_net > 0 or remaining_qty > 0:
        post(kind=cancelled, quantity = −remaining_qty, returns = remaining_net,
             net_sales = −remaining_net, taxes = −remaining_tax, cost_of_goods = −Σ cost)
  shipping row reversed likewise; order_fact.is_cancelled = true
  # a later refund for a cancelled order finds reversible = 0 → posts nothing to sales,
  # but its money still counts in `refunds`.
```

Bundle reallocation (components mode): for parent line P with component lines C₁..Cₙ: weights = `undiscounted_unit_price_net × qty` of each component if Σ > 0, else equal; P's gross/discounts/net/taxes/cost are moved to components proportionally (ROUND_HALF_UP to currency minor unit, remainder to the largest weight), P keeps `quantity` (bundles sold) with zero money.

#### 8.13.1 FX conversion

```text
fx_rate(from, to, d):
  if from = to: return (1, d, identity)
  r = exchange_rate where base = from and quote = to and effective_on <= d order by effective_on desc limit 1
  if none: r' = inverse (base = to, quote = from) → 1/r'.rate
  if none: triangulate via EUR (from→EUR, EUR→to) using rates on/before d
  if none: return (NULL, NULL, missing)
  status = stale if d − r.effective_on > 7 days else ok
x_rc = round(x × rate, 4)   # stored at 4 dp; display rounding to reporting currency decimals at render
```

### 8.14 Sessions & funnel

```text
consume tracked_event (A-2), skip is_bot / UA bots:
  s = session_state[session_id]  (kv, TTL 24 h) or new {first_at, local_date, channel_id, person, flags{}}
  if new: daily_sales[s.local_date, s.channel].sessions += 1 ; mark visitor(person, date, channel) (HLL)
  flag = map(event.name):
     product_viewed → product_view ; added_to_cart → add_to_cart ; checkout_started → checkout_started
     checkout_step_completed{step: shipping|delivery} → shipping_step ; {step: payment} → payment_step
     order.created (projected) → converted
  if flag not in s.flags: s.flags += flag ; daily_sales[s.local_date, s.channel].sessions_<flag> += 1
  if flag = converted: analytics_order_fact.session_id = session_id; UTM/referrer/device from s.first event
fallback conversion link (no projected order event with session): order placed by person p at t
  → most recent session of p with first_at ≤ t ≤ last_at + 30 min
nightly exact recount for D−1 (sessions, visitors exact distinct, flags) from tracked_event replaces HLL values.
```

Funnel steps are **session-scoped and monotone**: a session counts at step k only if it reached step k (not required to pass through earlier steps; the report shows both "reached" and "step-to-step" rates).

Since the event analytics store (§8.24) exists, the session state above is the `analytics_session` row itself (no separate key-value state), sessions without a client `session_id` follow BR-F22-052, and the nightly exact recount reads `analytics_session`. The `analytics_daily_sales` session columns stay as the fast path for date × channel queries.

### 8.15 First orders, cohorts, retention, LTV

```text
on order fact insert:
  key = customer_id ?? sha256(lower(trim(order.email)))
  prior = order facts with customer_key = key, placed_at < this.placed_at, not is_cancelled, not is_test
  is_first_order = (prior is empty) ; customer_order_index = |prior| + 1
  cohort_month = month(local_date of earliest non-cancelled order of key)
  processing is serialized per key (consumer partitioning by key)
on order.cancelled of a first order or late import of an older order:
  enqueue recompute_key(key): recompute flags/index/cohort for all orders of key, re-post daily_customer
on customer merge (F14 customer.updated with changes.merged_from) : recompute_key for both keys
customer rollups (every 5 min for touched (period, channel, cohort) cells):
  customers_ordering = count distinct customer_key with orders in period (channel or all)
  new_customers      = count distinct key with is_first_order in period
retention_rate(c, m) = month_row(period = c+m, cohort = c, channel = NULL).customers_ordering
                       / month_row(period = c, cohort = c).new_customers
ltv_cumulative(c, m) = Σ_{k=0..m} month_row(c+k, cohort c).net_sales_rc / new_customers(c)
returning_customer_rate(P) = |{key ordering in P with lifetime order index ≥ 2 by end of P}|
                             / |{key ordering in P}|
```

### 8.16 Inventory snapshot & FIFO aging

```text
daily at 00:15 store-local for D = yesterday:
  for stock row s (variant v, warehouse w):
     mv_after = Σ stock_movement(s).delta where occurred_at >= start_of(D+1)
     on_hand_eod = s.quantity_on_hand − mv_after   (allocated/reserved: current values, documented approximation)
     received = Σ movements on D with reason ∈ {purchase_receipt, transfer_in, return_restock, adjustment_increase}
     shipped  = Σ −movements on D with reason = fulfillment
     unit_cost = A-11 ; value = on_hand_eod × unit_cost
     # FIFO aging: walk receipts newest → oldest until covering on_hand_eod units
     remaining = on_hand_eod ; lots = []
     for r in receipts(s) order by occurred_at desc:
         take = min(remaining, r.delta); lots += (take, D − date(r)); remaining −= take
         if remaining = 0: break
     if remaining > 0: lots += (remaining, D − date(s.created_at))   # unknown history; age_estimated
     oldest_unit_age_days = max(age in lots) ; weighted_age = Σ take×age / Σ take ; buckets
sell_through_rate(P) = units_sold(P) / (on_hand_eod(start(P) − 1 day) + received(P))
days_of_cover        = available_now / max(ε, avg daily units_sold over last 28 days)
stockout_days(P)     = Σ out_of_stock_minutes / 1440 over P (variant × channel)
lost_sales_estimate  = stockout_days × avg_daily_units_in_stock_days(prior 28 d) × avg_net_unit_price(28 d)
```

### 8.17 Analytics query engine (report builder, API, MCP)

#### 8.17.1 Datasets

| Dataset | Grain / source | Time field(s) | Dimensions | Measures | Freshness |
|---|---|---|---|---|---|
| `sales` | ledger rows; routed to `analytics_daily_sales` when dims ⊆ {date.*, channel} | `local_date` (transaction) / `order_local_date` (order) | date.{day,week,month,quarter,year}, day_of_week, channel, ship_country, tax_country, product, variant, sku, product_type, category (primary; `category_level_n` ancestor rollup), brand, kind, customer_type (new/returning), is_gift_card, return_reason, tax_rate | gross_sales, discounts, returns, net_sales, shipping, taxes, total_sales, units_sold, units_returned, net_units, cost_of_goods, gross_profit, gross_margin_pct, orders, aov, gift_card_sales | 60 s |
| `orders` | `analytics_order_fact` | `local_date` | date.*, hour_of_day, day_of_week, channel, ship_country, ship_subdivision, customer_type, origin, delivery_type, shipping_method, payment_method_type, psp, voucher_code, promotion, utm_source, utm_medium, utm_campaign, referrer_domain, device_type, traffic_source, landing_path, browser_family, days_since_previous_order_bucket, journey, broadcast, customer (PII), customer_group | orders, aov, gross_sales, discounts, net_sales, shipping, taxes, total, refunds, units, units_per_order, customers, new_customers, returning_customers, returning_customer_rate, orders_with_discount, discount_rate, cancelled_orders, cancellation_rate | 60 s |
| `products` | `analytics_daily_product` | `local_date` | date.*, channel, product, variant, sku, category, brand, product_type, tag, collection | views, viewer_sessions, add_to_cart_units, view_to_cart_rate, units_sold, orders, net_sales, gross_sales, discounts, returns, units_returned, return_rate, cost_of_goods, gross_margin_pct, stockout_days, search_clicks, recommendation_clicks, wishlist_adds, list_ctr | 5 min |
| `customers` | `analytics_daily_customer` (+ order facts for non-additive) | `period_start` | cohort_month, period (month), months_since_first_order, channel | customers_ordering, new_customers, returning_customers, retention_rate, ltv_cumulative, orders_per_customer, avg_net_sales_per_customer | 1 h |
| `sessions` | `analytics_daily_sales` session columns | `local_date` | date.*, channel | sessions, visitors (non-additive), conversion_rate, product_view_rate, add_to_cart_rate, checkout_start_rate, checkout_completion_rate, cart_abandonment_rate, checkout_abandonment_rate, funnel_step_* | 60 s |
| `inventory` | `analytics_daily_inventory` | `snapshot_date` (point-in-time; non-additive across dates — default aggregation = last value in period) | snapshot_date, warehouse, product, variant, sku, category, brand, age_bucket | on_hand, available, allocated, inventory_value, units_received, units_shipped, sell_through_rate, days_of_cover, weighted_age_days, oldest_unit_age_days, out_of_stock_variants, low_stock_variants | daily |
| `search` | `analytics_daily_search` | `local_date` | date.*, channel, locale, query, source | searches, unique_searches, zero_result_searches, zero_result_rate, ctr, avg_click_position, add_to_cart_rate, search_conversion_rate, search_revenue, avg_results, refinement_rate | 5 min |
| `discounts` | F18 `order_discount` ⨝ `analytics_order_fact` (read replica) | order `local_date` | date.*, channel, discount_source (promotion, voucher, bundle_offer, loyalty, manual, price_list), promotion, voucher, voucher_code, scope | discount_amount, orders_with_discount, discounted_net_sales, avg_discount_per_order, redemptions | 60 s |
| `payments` | F16 `payment_transaction` + events ⨝ order fact | event `local_date` | date.*, channel, psp, payment_method_type, card_brand, country | authorized, charged, refunded, net_collected, fees, fee_rate_pct, transactions, failed_transactions, failure_rate, disputes, dispute_amount | 5 min |
| `taxes` | ledger | `local_date` | date.month, date.quarter, tax_country, tax_rate, channel, is_b2b_reverse_charge, kind | taxable_net (net_sales + shipping), tax_amount, gross_total | 60 s |
| `gift_cards` | F13 `gift_card`, `gift_card_event` | event date / as-of date | date.*, currency, source (purchased, issued_manually, refund, loyalty), tag | issued_amount, redeemed_amount, expired_amount, outstanding_liability (as-of), cards_issued, cards_active | 5 min |
| `loyalty` | F20 `loyalty_points_ledger`, `loyalty_program` | entry date / as-of | date.*, program, tier, entry_type | points_earned, points_redeemed, points_expired, points_outstanding (as-of), liability_amount (as-of), members_active | 15 min |
| `attribution` | order fact + F19 `conversion_attribution` + F11 `recommendation_event` + search attribution | order `local_date` | date.*, channel, source_type (journey, broadcast, transactional, recommendation, search), journey, broadcast, placement, message_channel | attributed_orders, attributed_revenue, attributed_revenue_share_pct | 15 min |
| `shipping` | order fact ⨝ F17 `shipment_label` | order `local_date` / label `created_at` | date.*, channel, ship_country, shipping_method, carrier, carrier_service | shipping_revenue, shipping_discounts, label_cost, shipping_margin, labels, avg_label_cost, free_shipping_orders | 15 min |
| `behaviour` | `analytics_session` (event store, §8.24) | `local_date` (session start) | date.*, hour_of_day, day_of_week, channel, traffic_source, utm_source, utm_medium, utm_campaign, referrer_domain, landing_path, landing_page_type, device_type, browser_family, os_family, country, locale, is_new_visitor | sessions, visitors, engaged_sessions, engaged_session_rate, bounce_rate, avg_session_duration_s, pages_per_session, new_visitor_rate, conversion_rate, orders, net_sales_rc, revenue_per_session, funnel_step_* | 2 min |
| `pages` | `analytics_event` page events ⨝ `analytics_session` | event `local_date` | date.*, channel, page_path, page_type, device_type, traffic_source | page_views, unique_page_views, entrances, exits, exit_rate, bounce_rate, avg_time_on_page_s, page_conversion_rate, page_value_rc | 2 min |
| `marketing` | `analytics_order_touchpoint` ⨝ order fact (+ `analytics_session` for session measures) | order `local_date` | date.*, channel, traffic_source, utm_source, utm_medium, utm_campaign; parameter `model` (§8.26) | credited_orders, credited_revenue, sessions, conversion_rate, revenue_per_session, credited_new_customers | 15 min |
| `customer_habits` | order facts, F19 `customer_profile.traits`, `analytics_next_purchase`, F11 `copurchase_stat` (read-only) | order `local_date` / as-of | rfm_group, cohort_month, order_index_transition, days_between_bucket, first_order_category, first_order_product, product, companion_product, next_product, next_category | customers, customers_share_pct, net_sales_12m_rc, avg_orders, median_days_between_orders, second_purchase_rate_{30,60,90,180,365}, repeat_rate_{90,365}, support, confidence, lift, next_purchase_rate, lost_potential_rc | 1 h (nightly parts: as-of) |

Cross-module datasets read other modules' tables **read-only** through the reporting replica (never write) and always add the `environment_id` predicate.

#### 8.17.2 Query schema Q-1 (`report_definition.query`, `analytics.query` input)

```jsonc
{
  "dataset": "orders",                                   // required, from §8.17.1
  "basis": "transaction_date",                           // sales-family datasets only
  "date_range": { "preset": "last_30_days" },            // or {"from":"2026-11-01","to":"2026-11-30"} (store-local, inclusive)
  "comparison": { "type": "previous_period" },           // previous_period | previous_year | custom {from,to} | null
  "dimensions": ["date.week", "channel"],                // ≤ 5
  "measures": ["net_sales", "orders", "aov"],            // 1..20
  "filters": [                                           // ≤ 10; dimension filters → WHERE, measure filters → HAVING
    { "field": "channel", "op": "in", "values": ["chn_7Hq…"] },
    { "field": "customer_type", "op": "eq", "value": "returning" },
    { "field": "net_sales", "op": "gt", "value": "0" }
  ],
  "sort": [ { "field": "net_sales", "direction": "desc" } ],
  "limit": 100,                                          // 1..10 000 (default 1 000)
  "currency": "reporting",                               // reporting | channel (only if exactly 1 currency in scope)
  "include_totals": true,
  "tax_basis": "exclusive"                               // exclusive | inclusive (adds tax to sales measures)
}
```
Date presets: `today, yesterday, last_7_days, last_30_days, last_90_days, last_365_days, week_to_date, last_week, month_to_date, last_month, quarter_to_date, last_quarter, year_to_date, last_year, fiscal_year_to_date, all_time` (all_time clamps to guardrail max). Operators: `eq, neq, in, not_in, gt, gte, lt, lte, between, contains, starts_with, is_null, is_not_null`.

#### 8.17.3 Compilation & execution

```text
run_query(q, caller):
  validate q against dataset catalog: fields exist, measure/dimension compatibility, ≤ limits (BR-F22-047)
  check field permissions (BR-F22-044); channel scope = caller allowed channels ∩ filter(channel)  (BR-F22-043)
  if currency = channel and |distinct currencies in scope| > 1 → INVALID (ANALYTICS_MIXED_CURRENCY)
  range = resolve(date_range, store tz, week_starts_on, fiscal_year_start_month)
  source = route(dataset, dimensions, filters):  smallest rollup table covering all fields, else fact table
  est = estimate_rows(source, range, filters); if est > 50 000 000 and interactive → QUERY_TOO_EXPENSIVE
  sql = SELECT dims, base aggregates (sums/counts of components) FROM source
        WHERE environment_id = :env AND time BETWEEN range AND channel_id IN scope AND filters
        GROUP BY dims [WITH ROLLUP for totals] HAVING measure filters ORDER BY sort LIMIT limit+1
  derived measures computed from aggregated components AFTER grouping (ratio of sums):
        aov = (Σgross_sales − Σdiscounts) / Σorders ; conversion_rate = Σsessions_converted / Σsessions ; …
  non-additive measures (customers, visitors, unique_searches over > 1 day) → exact COUNT DISTINCT on fact source
  comparison: same query on comparison range; rows aligned by non-date dims; date dims aligned by ordinal
              offset (day 1 ↔ day 1); deltas: abs and pct ((cur − prev) / |prev|, NULL when prev = 0)
  truncated = rows > limit
  cache key = sha256(env, normalized q, scope, data_version(source, range)); TTL 60 s if range includes today else 1 h
  return Result (shape §9.2.5)
timeouts: interactive 15 s → ANALYTICS_QUERY_TIMEOUT ; export 10 min
concurrency: ≤ 30 running queries per environment; excess queued 5 s then RATE_LIMITED
```

### 8.18 Metric catalog & standard report library

#### 8.18.1 Metric catalog (normative definitions)

Notation: Σ over rows matching the query; `L` = `analytics_sales_ledger` (excluding `is_gift_card` unless stated), `O` = `analytics_order_fact` (excluding drafts; excluding `is_test` per BR-F22-033), `DS` = `analytics_daily_sales`. All money measures are tax-exclusive unless `tax_basis = inclusive`, in which case `gross_sales`, `discounts`, `returns`, `net_sales`, `shipping` use the matching gross (tax-inclusive) components. "A" = additive across rows, "R" = ratio of sums, "D" = distinct (non-additive), "P" = point-in-time.

| Key | Label | Formula | Type | Notes |
|---|---|---|---|---|
| `gross_sales` | Gross sales | Σ L.gross_sales | A | Undiscounted line value of product lines |
| `discounts` | Discounts | Σ L.discounts | A | All AppliedDiscount sources incl. loyalty (BR-F22-038), free gifts (BR-F22-039) |
| `returns` | Returns | Σ L.returns | A | Returned, cancelled and refund-adjustment value |
| `net_sales` | Net sales | `gross_sales − discounts − returns` | A | |
| `shipping` | Shipping | Σ L.shipping | A | Net of shipping discounts and shipping refunds |
| `taxes` | Taxes | Σ L.taxes | A | |
| `total_sales` | Total sales | `net_sales + shipping + taxes` | A | Excludes gift card sales (BR-F22-037) |
| `gift_card_sales` | Gift card sales | Σ L.net_sales where is_gift_card | A | Liability, not revenue |
| `orders` | Orders | count O (placed in range) ≡ Σ DS.orders_count | A | Cancelled orders still count here |
| `cancelled_orders` | Cancelled orders | count O where cancelled_at in range | A | |
| `cancellation_rate` | Cancellation rate | cancelled orders placed in range / orders × 100 | R | order-date basis |
| `aov` | Average order value | (Σ O.gross_sales − Σ O.discounts) / orders | R | Placement values; excludes shipping, tax, gift cards |
| `units_sold` | Units sold | Σ L.quantity where kind ∈ {placed, edited} | A | |
| `units_returned` | Units returned | −Σ L.quantity where kind ∈ {returned, cancelled} | A | |
| `net_units` | Net units | units_sold − units_returned | A | |
| `units_per_order` | Units per order | units_sold / orders | R | |
| `cost_of_goods` | Cost of goods | Σ L.cost_of_goods (known only) | A | Requires `products:read_cost` |
| `gross_profit` | Gross profit | Σ net_sales of cost-covered lines − cost_of_goods | A | Hidden if coverage < 50 % (BR-F22-040) |
| `gross_margin_pct` | Gross margin % | gross_profit / Σ net_sales of cost-covered lines × 100 | R | |
| `cost_coverage_pct` | Cost coverage | units with cost / units_sold × 100 | R | |
| `refunds` | Refunds (money) | Σ refunded money (gross incl. shipping & tax) by refund date | A | From `order.refunded` |
| `discount_rate` | Discount rate | discounts / gross_sales × 100 | R | |
| `return_rate_value` | Return rate (value) | returns / gross_sales × 100 | R | transaction basis |
| `return_rate_units` | Return rate (units) | units returned of orders placed in range / units sold in range × 100 | R | order-date basis (BR-F22-034) |
| `customers` | Customers | count distinct O.customer_key | D | |
| `new_customers` | New customers | count distinct key with is_first_order in range | D | |
| `returning_customers` | Returning customers | customers − new_customers | D | |
| `returning_customer_rate` | Returning customer rate | §8.15 | R/D | |
| `new_customer_revenue` / `returning_customer_revenue` | Revenue new / returning | Σ O.net_sales split by is_first_order | A | order-date basis |
| `orders_per_customer` | Orders per customer | orders / customers | R | |
| `retention_rate` | Retention rate (cohort, month m) | §8.15 | R | |
| `ltv_cumulative` | Cumulative LTV (cohort, month m) | §8.15 | R | Reporting currency, net sales |
| `avg_customer_ltv` | Average lifetime value | Σ lifetime O.net_sales_rc of keys in scope / distinct keys | R | Historical, not predictive |
| `accounts_created` | Accounts created | Σ DS.accounts_created | A | |
| `sessions` | Sessions | Σ DS.sessions | A | |
| `visitors` | Visitors | distinct persons with session in range | D | |
| `conversion_rate` | Conversion rate | Σ sessions_converted / Σ sessions × 100 | R | |
| `product_view_rate` | Sessions with product view | Σ sessions_product_view / Σ sessions × 100 | R | |
| `add_to_cart_rate` | Add-to-cart rate | Σ sessions_add_to_cart / Σ sessions × 100 | R | |
| `checkout_start_rate` | Reached checkout | Σ sessions_checkout_started / Σ sessions × 100 | R | |
| `checkout_completion_rate` | Checkout completion | Σ sessions_converted / Σ sessions_checkout_started × 100 | R | |
| `checkout_abandonment_rate` | Checkout abandonment | 100 − checkout_completion_rate | R | |
| `cart_abandonment_rate` | Cart abandonment | (1 − Σ checkouts_completed / Σ checkouts_created) × 100 | R | Checkouts with ≥ 1 line (F15) |
| `funnel_step_{n}` | Funnel step n | Σ sessions reaching step n; step rate = step n / step n−1 | A/R | Steps: sessions, product_view, add_to_cart, checkout_started, shipping_step, payment_step, converted |
| `views` | Product views | Σ daily_product.views | A | |
| `view_to_cart_rate` | View-to-cart | Σ add_to_cart_events / Σ views × 100 | R | |
| `product_conversion_rate` | Product conversion | Σ orders_count / Σ viewer_sessions × 100 | R | |
| `sell_through_rate` | Sell-through | §8.16 | R | |
| `inventory_value` | Inventory value | Σ on_hand × unit_cost at snapshot | P | Requires `products:read_cost` |
| `days_of_cover` | Days of cover | §8.16 | R | |
| `stockout_days` | Stock-out days | Σ out_of_stock_minutes / 1440 | A | |
| `lost_sales_estimate` | Est. lost sales | §8.16 | A | Labeled "estimate" |
| `weighted_age_days` | Avg inventory age | Σ (weighted_age × on_hand) / Σ on_hand | R | |
| `discount_amount` | Discount cost | Σ order_discount.amount (net) by source | A | `discounts` dataset |
| `attributed_revenue` | Attributed revenue | Σ O.net_sales where attribution source matches | A | Journeys/broadcasts (F19 last-touch) |
| `recommendation_revenue` | Recommendation revenue | Σ O.recommendation_revenue | A | F11 attribution |
| `search_revenue` | Search revenue | Σ attributed net sales of lines attributed to search (§8.20) | A | |
| `attributed_revenue_share_pct` | Share of net sales | attributed_revenue / net_sales × 100 | R | |
| `searches` | Searches | Σ daily_search.searches (source = search) | A | |
| `zero_result_rate` | Zero-result rate | Σ zero_result_searches / Σ searches × 100 | R | |
| `ctr` | Search CTR | Σ searches_with_click / Σ searches × 100 | R | |
| `avg_click_position` | Avg click position | Σ sum_first_click_position / Σ searches_with_click | R | |
| `search_conversion_rate` | Search conversion | Σ orders / Σ searches × 100 | R | |
| `refinement_rate` | Refinement rate | Σ refinements / Σ searches × 100 | R | |
| `gift_card_liability` | Gift card liability | §8.23 | P | Per currency + rc |
| `loyalty_liability` | Loyalty liability | §8.23 | P | |
| `charged` / `refunded` / `net_collected` | Payments | §8.23 | A | |
| `fees` / `fee_rate_pct` | PSP fees | §8.23 | A/R | Requires `payments:read` |
| `failure_rate` | Payment failure rate | failed / attempted × 100 | R | |
| `label_cost` / `shipping_margin` | Shipping costs & margin | §8.23 | A | |
| `taxable_net` / `tax_amount` | VAT base / VAT | §8.22 | A | |
| `engaged_session_rate` | Engaged sessions | engaged sessions / sessions × 100 | R | §5.2.10 `is_engaged` |
| `bounce_rate` | Bounce rate | bounced sessions / sessions × 100 (pages dataset: bounced entrances / entrances) | R | |
| `avg_session_duration_s` | Avg session duration | Σ duration_s of engaged sessions / engaged sessions | R | |
| `pages_per_session` | Pages per session | Σ page_views / sessions | R | |
| `new_visitor_rate` | New visitors | sessions with is_new_visitor / sessions × 100 | R | |
| `revenue_per_session` | Revenue per session | Σ order_net_sales_rc of converted sessions / sessions | R | |
| `page_views` / `unique_page_views` / `entrances` / `exits` | Page views, unique views, entrances, exits | §8.27 | A | Distinct per query (BR-F22-056) |
| `exit_rate` | Exit rate | exits / page_views × 100 | R | |
| `avg_time_on_page_s` | Avg time on page | §8.27 | R | |
| `page_conversion_rate` / `page_value_rc` | Page conversion, page value | §8.27 | R | |
| `credited_orders` / `credited_revenue` | Credited orders / revenue | Σ w_model, Σ w_model × net_sales_rc (§8.26) | A | Requires `model` |
| `median_days_between_orders` | Days between orders | median `days_since_previous_order` | P | §8.28 |
| `second_purchase_rate_{n}` | Second purchase within n days | cohort new customers with order 2 ≤ n days after order 1 / new customers × 100 | R | n ∈ 30, 60, 90, 180, 365 |
| `repeat_rate_{n}` | Repeat rate | customers with ≥ 2 orders within n days of first / customers × 100 | R | by first-order category/product |
| `support` / `confidence` / `lift` | Bought-together strength | F11 `copurchase_stat` | P | |
| `next_purchase_rate` | Buys next | §5.2.12 | R | |
| `lost_potential_rc` | Lost potential | §8.28 browse vs buy | A | Labeled "estimate" |

#### 8.18.2 Standard report library

Read-only, permission `analytics:read` (+ field permissions). Each can be opened, filtered, compared, exported, scheduled, or duplicated into a custom report. Default range: last 30 days, comparison: `analytics_settings.default_comparison`.

| Key | Name | Dataset | Dimensions | Measures | Default filters | Default visualization |
|---|---|---|---|---|---|---|
| `sales_over_time` | Sales over time | sales | date.day | orders, gross_sales, discounts, returns, net_sales, shipping, taxes, total_sales | — | line (net_sales) + table |
| `sales_by_channel` | Sales by channel | sales | channel | orders, net_sales, total_sales, aov | — | bar |
| `sales_by_product` | Sales by product | sales | product | net_units, gross_sales, discounts, returns, net_sales | — | table (sort net_sales desc) |
| `sales_by_variant` | Sales by variant / SKU | sales | variant, sku | net_units, net_sales | — | table |
| `sales_by_category` | Sales by category | sales | category | net_units, net_sales, discount_rate | — | bar |
| `sales_by_brand` | Sales by brand | sales | brand | net_units, net_sales | — | bar |
| `sales_by_country` | Sales by country | sales | ship_country | orders, net_sales | — | map + table |
| `sales_by_hour` | Sales by hour of day | orders | hour_of_day | orders, net_sales | last 90 days | bar |
| `sales_by_day_of_week` | Sales by weekday | orders | day_of_week | orders, net_sales, aov | last 90 days | bar |
| `sales_by_customer_type` | New vs returning revenue | orders | date.week, customer_type | orders, net_sales | — | stacked_bar |
| `aov_over_time` | AOV over time | orders | date.day | aov, orders | — | line |
| `profit_by_product` | Gross profit by product | sales | product | net_sales, cost_of_goods, gross_profit, gross_margin_pct, cost_coverage_pct | — | table (needs `products:read_cost`) |
| `profit_over_time` | Gross profit over time | sales | date.week | net_sales, cost_of_goods, gross_profit, gross_margin_pct | — | line |
| `orders_over_time` | Orders over time | orders | date.day | orders, units, units_per_order, cancelled_orders | — | line |
| `orders_by_fulfillment_type` | Orders by delivery type | orders | delivery_type | orders, net_sales | — | pie |
| `orders_by_shipping_method` | Orders by shipping method | orders | shipping_method | orders, shipping | — | bar |
| `orders_by_payment_method` | Orders by payment method | orders | payment_method_type | orders, total | — | pie |
| `returns_by_product` | Returns by product | sales (order_date) | product | units_sold, units_returned, return_rate_units, returns | — | table |
| `returns_by_reason` | Returns by reason | sales | return_reason | units_returned, returns | kind = returned | bar |
| `refunds_over_time` | Refunds | sales + orders | date.day | refunds, returns | — | line |
| `customers_over_time` | Customers over time | orders | date.week | customers, new_customers, returning_customers | — | stacked_bar |
| `returning_customer_rate` | Returning customer rate | orders | date.month | returning_customer_rate, customers | last 12 months | line |
| `cohort_retention` | Cohort retention | customers | cohort_month, months_since_first_order | retention_rate | last 12 cohorts | cohort_heatmap |
| `cohort_ltv` | Cohort LTV | customers | cohort_month, months_since_first_order | ltv_cumulative | last 12 cohorts | cohort_heatmap |
| `top_customers` | Top customers | orders | customer | orders, net_sales, aov | — | table (needs `customers:read`) |
| `customers_by_country` | Customers by country | orders | ship_country | customers, net_sales | — | map |
| `sessions_over_time` | Sessions & conversion | sessions | date.day | sessions, visitors, conversion_rate | — | line |
| `conversion_funnel` | Conversion funnel | sessions | — | funnel_step_1..7 | — | funnel |
| `cart_abandonment` | Cart & checkout abandonment | sessions | date.day | cart_abandonment_rate, checkout_abandonment_rate | — | line |
| `traffic_sources` | Sales by traffic source (converting session) | orders | traffic_source, utm_source, utm_medium | orders, net_sales, aov | — | table |
| `product_performance` | Product performance | products | product | views, add_to_cart_units, view_to_cart_rate, units_sold, product_conversion_rate, net_sales | — | table |
| `inventory_snapshot` | Inventory on hand & value | inventory | product, variant, warehouse | on_hand, available, inventory_value | snapshot = latest | table |
| `inventory_aging` | Inventory aging | inventory | age_bucket | on_hand, inventory_value | latest | bar |
| `sell_through` | Sell-through rate | inventory + sales | product | units_sold, units_received, sell_through_rate | — | table |
| `low_stock_days_of_cover` | Days of cover | inventory | variant | available, days_of_cover | days_of_cover < settings.low_stock_days_of_cover | table |
| `stockouts` | Stock-outs | products | product, variant | stockout_days, lost_sales_estimate | stockout_days > 0 | table |
| `discount_performance` | Discounts by promotion & voucher | discounts | discount_source, promotion, voucher | redemptions, discount_amount, discounted_net_sales, avg_discount_per_order | — | table |
| `voucher_codes` | Voucher code usage | discounts | voucher_code | redemptions, discount_amount, discounted_net_sales | discount_source = voucher | table |
| `automation_revenue` | Automation-attributed revenue | attribution | source_type, journey, broadcast | attributed_orders, attributed_revenue, attributed_revenue_share_pct | source_type ∈ journey, broadcast | table |
| `recommendation_revenue` | Recommendation revenue | attribution | placement | attributed_orders, attributed_revenue | source_type = recommendation | bar |
| `search_terms` | Top search terms | search | query | searches, ctr, zero_result_rate, search_conversion_rate, search_revenue | source = search | table |
| `search_zero_results` | Zero-result searches | search | query | searches, unique_searches | zero_result_searches > 0 | table |
| `search_over_time` | Search performance | search | date.day | searches, zero_result_rate, ctr, search_conversion_rate | — | line |
| `vat_by_country_rate` | VAT by country & rate | taxes | tax_country, tax_rate | taxable_net, tax_amount | — | table |
| `oss_return` | EU OSS VAT return | taxes (OSS mode §8.22) | member_state, tax_rate | taxable_amount_eur, vat_amount_eur | last_quarter | table |
| `payments_by_method` | Payments by method & PSP | payments | psp, payment_method_type | transactions, charged, refunded, net_collected, fees, fee_rate_pct, failure_rate | — | table |
| `gift_card_liability` | Gift card liability | gift_cards | currency | issued_amount, redeemed_amount, expired_amount, outstanding_liability | as-of today | kpi + table |
| `loyalty_liability` | Loyalty points liability | loyalty | program | points_earned, points_redeemed, points_expired, points_outstanding, liability_amount | as-of today | kpi + table |
| `shipping_margin` | Shipping revenue vs label costs | shipping | carrier, shipping_method | shipping_revenue, label_cost, shipping_margin, labels | — | table |
| `taxes_over_time` | Taxes collected | taxes | date.month | taxable_net, tax_amount | last 12 months | bar |
| `traffic_overview` | Traffic sources | behaviour | traffic_source | sessions, visitors, engaged_session_rate, conversion_rate, revenue_per_session, net_sales_rc | — | table + stacked area by day |
| `campaigns` | Campaigns (UTM) | behaviour | utm_source, utm_medium, utm_campaign | sessions, conversion_rate, orders, net_sales_rc | utm_campaign not null | table |
| `landing_pages` | Landing pages | pages | page_path | entrances, bounce_rate, page_conversion_rate, page_value_rc | sort entrances desc | table |
| `exit_pages` | Exit pages | pages | page_path | exits, exit_rate, page_views | sort exits desc | table |
| `top_pages` | Pages | pages | page_path, page_type | page_views, unique_page_views, avg_time_on_page_s, exit_rate, page_value_rc | — | table |
| `devices_browsers` | Devices & browsers | behaviour | device_type, browser_family, os_family | sessions, bounce_rate, conversion_rate, revenue_per_session | — | table (flag rows with conversion < 50 % of site average) |
| `sessions_by_country` | Visitors by country | behaviour | country | sessions, visitors, conversion_rate, net_sales_rc | — | map + table |
| `new_vs_returning_visitors` | New vs returning visitors | behaviour | date.day, is_new_visitor | sessions, conversion_rate, revenue_per_session | — | stacked_bar |
| `paths_to_purchase` | Paths to purchase | (paths op §9.2.5) | path | sessions, share_pct, conversion_rate | end = converted | sankey + table |
| `marketing_attribution` | Marketing channels (multi-touch) | marketing | traffic_source | credited_orders, credited_revenue, sessions, conversion_rate | model = settings default | table + bar |
| `attribution_model_comparison` | Attribution model comparison | marketing (attribution_compare op) | traffic_source × model | credited_revenue | all 6 models | grouped bar |
| `rfm_overview` | RFM groups | customer_habits | rfm_group | customers, customers_share_pct, net_sales_12m_rc, avg_orders, median_days_between_orders | as of last run | grid + table (needs `customers:read` for drill-down) |
| `time_between_purchases` | Time between purchases | customer_habits | order_index_transition, days_between_bucket | customers, median_days_between_orders | last 365 days | histogram |
| `second_purchase_rate` | Second purchase rate by cohort | customer_habits | cohort_month | second_purchase_rate_{30,60,90,180,365} | last 12 cohorts | heatmap |
| `first_purchase_drivers` | What first orders bring customers back | customer_habits | first_order_category (or product) | customers, repeat_rate_90, repeat_rate_365, net_sales_12m_rc | ≥ 20 customers | table |
| `bought_together` | Products bought together | customer_habits | product, companion_product | support, confidence, lift | lift > 1 | table |
| `buy_next` | What customers buy next | customer_habits | product (or category), next_product (or next_category) | next_purchase_rate, median_days_between_orders | window 365 | table |
| `leaky_products` | High views, low sales | customer_habits (from products) | product | views, product_conversion_rate, lost_potential_rc | views ≥ 100 | table |

### 8.19 External analytics forwarding (GA4, Meta CAPI, TikTok Events API)

Destinations are F24 `integration_connection`s of category `analytics` with `integration_definition.key ∈ {ga4, meta_capi, tiktok_events}`. F22 owns the connection **settings schema** below and the forwarding worker; F24 owns credentials storage, health and `integration_log`.

```jsonc
// ga4
{ "measurement_id": "G-XXXXXXX", "api_secret": "<secret_ref>", "channel_ids": [],         // empty = all
  "events": ["purchase","refund"],                       // + begin_checkout, add_to_cart, view_item, sign_up, search, add_payment_info
  "purchase_trigger": "order_created",                   // order_created | order_paid
  "currency": "order",                                   // order | reporting
  "include_tax_in_value": false, "include_shipping_in_value": false, "allow_non_production": false }
// meta_capi
{ "pixel_id": "1234567890", "access_token": "<secret_ref>", "test_event_code": null, "channel_ids": [],
  "events": ["Purchase"], "purchase_trigger": "order_created", "action_source": "website",
  "send_hashed_address": true, "allow_non_production": false }
// tiktok_events
{ "pixel_code": "C123ABC", "access_token": "<secret_ref>", "test_event_code": null, "channel_ids": [],
  "events": ["CompletePayment"], "purchase_trigger": "order_created", "allow_non_production": false }
```

Event mapping (server-side sources: registry §4 events and F19 behavioural events):

| Source event | GA4 MP | Meta CAPI | TikTok | Value / items |
|---|---|---|---|---|
| `order.created` or `order.paid` (per `purchase_trigger`) | `purchase` | `Purchase` | `CompletePayment` | value = net_sales (+tax/shipping per flags); items = lines (item_id = SKU, item_name, item_brand, item_category, price, quantity, discount) |
| `order.refunded` | `refund` (transaction_id = order number, value = refund amount, items for line refunds) | — | — | |
| `checkout_started` | `begin_checkout` | `InitiateCheckout` | `InitiateCheckout` | checkout subtotal |
| `checkout_step_completed{step=payment}` | `add_payment_info` | `AddPaymentInfo` | `AddPaymentInfo` | |
| `added_to_cart` | `add_to_cart` | `AddToCart` | `AddToCart` | unit price × qty |
| `product_viewed` | `view_item` | `ViewContent` | `ViewContent` | price |
| `search_performed` | `search` (search_term) | `Search` (search_string) | `Search` (query) | — |
| `customer.created` (account) | `sign_up` | `CompleteRegistration` | `CompleteRegistration` | — |

```text
forward(event, destination):
  if env.type ≠ production and not dest.allow_non_production: skip(non_production)
  if dest.channel_ids ≠ ∅ and event.channel ∉ dest.channel_ids: skip(channel)
  consent = consent_for(event):  behavioural → event.context.consent ;
            order events → converting session's last context.consent ?? checkout.metadata.consent ?? unknown
  need = ga4 → analytics ; meta/tiktok → marketing
  if consent[need] = false: skip(consent_denied)
  if consent[need] unknown and settings.forwarding_requires_consent: skip(consent_unknown)
  ids:
    event_id = order events → "ord_<public id>" (+ "_refund_<rfd id>") ; behavioural → context.event_id ?? tracked_event.id
               (storefront pixels must send the same event_id for deduplication)
    ga4: client_id = context.ga_client_id ?? synthetic "<hash32(order.id)>.<epoch>" (flag synthetic_client_id),
         user_id = customer public id if logged in; timestamp_micros = occurred_at (must be ≤ 72 h old)
         consent mode: {ad_user_data, ad_personalization} = marketing ? GRANTED : DENIED
    meta: user_data = {em: sha256(lower(trim(email))), ph: sha256(digits(E.164)), fn/ln/ct/st/zp/country:
          sha256(lower(normalized)) if send_hashed_address, external_id: sha256(customer public id),
          client_ip_address, client_user_agent (transient, never stored), fbp, fbc (context.cookies)}
          event_time ≤ 7 days old
    tiktok: user = {email: sha256, phone: sha256, external_id: sha256, ip, user_agent, ttclid, ttp}
  enqueue → batch per destination (GA4 ≤ 25 events/request; Meta ≤ 1 000; TikTok ≤ 1 000), flush ≤ 10 s
  retry 5× exponential (1 min … 6 h) on 5xx/429; 4xx → failed (logged); give up after max age
  log each request/response (redacted: hashes and tokens masked) to integration_log
```

GA4 purchase payload example:

```json
{ "client_id": "1234567890.1733130000", "user_id": "cus_8Fk2…", "timestamp_micros": 1764670500000000,
  "consent": { "ad_user_data": "DENIED", "ad_personalization": "DENIED" },
  "events": [ { "name": "purchase", "params": {
      "transaction_id": "1042", "currency": "PLN", "value": 249.00, "tax": 57.27, "shipping": 14.99,
      "coupon": "WELCOME10", "engagement_time_msec": 1,
      "items": [ { "item_id": "TSH-BLK-M", "item_name": "Basic Tee", "item_brand": "Aurora",
                   "item_category": "Apparel", "item_category2": "T-shirts", "item_variant": "Black / M",
                   "price": 83.00, "quantity": 3, "discount": 9.22 } ] } } ] }
```

Meta CAPI purchase payload example:

```json
{ "data": [ { "event_name": "Purchase", "event_time": 1764670500, "event_id": "ord_3x9KpQ",
    "action_source": "website", "event_source_url": "https://shop.example.pl/checkout/success",
    "user_data": { "em": ["7b17fb0bd173f625b58636fb796407c22b3d16fc78302d79f0fd30c2fc2fc068"],
                   "external_id": ["a3c…"], "client_ip_address": "203.0.113.7",
                   "client_user_agent": "Mozilla/5.0 …", "fbp": "fb.1.1733.123", "fbc": "fb.1.1733.AbC" },
    "custom_data": { "currency": "PLN", "value": 249.00, "order_id": "1042", "content_type": "product",
                     "contents": [ { "id": "TSH-BLK-M", "quantity": 3, "item_price": 83.00 } ] } } ],
  "test_event_code": null }
```

### 8.20 Search click & conversion attribution

```text
on tracked_event search_result_clicked {query_id, product_id, position (1-based absolute)}:
  log = search_query_log[query_id] (must belong to same env; ignore if > 24 h old)
  log.click_count += 1 ; if first: first_click_position, first_click_at
  log.clicked_product_ids += product_id (dedup, ≤ 20)
  daily_search(log.local_date, …).clicks += 1 ; searches_with_click += 1 if first click
  daily_product(today, channel, product).search_clicks += 1
on added_to_cart with properties.query_id (preferred) or same session & product clicked from a query ≤ 30 min ago:
  log.add_to_cart_count += 1 ; daily_search.searches_with_add_to_cart += 1 if first
on order fact created with session S (or person p):
  for line in order.lines:
     q = latest log where (session_id = S or person = p) and created_at ∈ [placed_at − window, placed_at]
         and line.product_id ∈ clicked_product_ids or add-to-cart attributed      (last-click)
     if q: attributed[q] += line.net_sales_rc
  for each q: q.attributed_revenue_rc += attributed[q]; q.attributed_order_id ??= order.id;
              daily_search(q.local_date…).orders += 1 ; revenue_rc += attributed[q]
  order_fact.search_query_id = q with max attributed amount
refinement: a search in the same session within 5 min with same query_normalized and different filters/sort
            → previous log's daily_search.refinements += 1
```

The storefront must send `search_result_clicked` (new behavioural event name registered by F22 in the F19 event catalog; properties `query_id`, `product_id`, `variant_id?`, `position`) and should pass `query_id` on `added_to_cart` when the add happens from a results page.

### 8.21 Rollup maintenance, freshness & recompute

```text
incremental (always on):
  fact writers emit deltas {table, key, column += value}; aggregator buffers per key ≤ 2 s / 1 000 deltas,
  then UPSERT ... ON CONFLICT DO UPDATE SET col = col + excluded.col   (single statement per key batch)
  distinct columns (customers_ordering, visitors, viewer_sessions, unique_sessions) are recomputed exactly
  for touched keys every 5 min (today) — never incremented blindly
nightly reconciliation (03:00 store-local):
  for D in {D−1, D−2, D−3}: rebuild rows of all daily tables for D from facts in one transaction per table;
  compare with pre-rebuild values; mismatch beyond 0.0001 → metric analytics_reconcile_mismatch{table}
  D−1 rows: is_final = true
weekly (Sunday 04:00): rebuild previous 35 days; monthly: rebuild customer month rows for last 13 months
analytics_job kinds:
  backfill_facts      : rebuild ledger + order facts from F18 tables for range (chunks of 1 000 orders
                        ordered by created_at, using historical snapshots); then recompute_rollups
  recompute_rollups   : rebuild daily tables for range (chunks of 7 days)
  recompute_inventory : rebuild inventory snapshots from stock_movement replay (best effort, flagged estimated)
  fx_refresh          : recompute fx columns + *_rc for orders in range with fx_status ∈ {missing, stale}
                        or all (reporting currency change); then recompute_rollups
  timezone_change     : recompute local_date/order_local_date/local_hour/cohort_month everywhere; full rollups
  search_rollups      : rebuild analytics_daily_search from search_query_log (≤ retention)
  erase_subject       : BR-F22-049
  popularity_refresh  : §8.10 on demand
first activation of F22 in an environment with existing orders → automatic backfill_facts(all_time)
data_version(source, range) = max(computed_at) of rows in range (cache invalidation key)
```

### 8.22 VAT & EU OSS report

```text
vat_by_country_rate(range): from ledger (transaction basis) group by tax_country, tax_rate:
  taxable_net = Σ net_sales + Σ shipping (shipping rows carry the shipping tax rate/country)
  tax_amount  = Σ taxes
oss_return(quarter Q):
  establishment = store_settings legal address country (F05) ; EU = country.is_eu (F05)
  rows = ledger where tax_country ∈ EU and tax_country ≠ establishment and not is_b2b_reverse_charge
         and local_date ∈ Q  (refunds/returns of earlier quarters appear with negative values and
         order_local_date ∉ Q → flagged "correction_for_period = quarter(order_local_date)")
  group by tax_country (member state of consumption), tax_rate, rate_type (tax_class name mapping)
  convert: amounts in order currency → EUR at ECB rate (F05 exchange_rate source = 'ecb') published for the
           last day of Q (if none, last published before it) — not the order-date rate (BR-F22-031 exception)
  output per row: member_state, rate_type, tax_rate, taxable_amount_eur, vat_amount_eur, corrections_eur[]
  threshold tracker: Σ cross-border EU B2C taxable_net (EUR) for calendar year vs €10 000 — warning at 80 %
```

### 8.23 Liabilities, payments, shipping costs

```text
gift_card_liability(as_of, currency):
  Σ over gift_card g (F13) with status ∉ {disabled-before-as_of} and (expiry_date IS NULL or expiry_date > as_of):
     balance(g, as_of) = g.initial_balance + Σ gift_card_event(g).balance_delta where occurred_at ≤ as_of
  issued_amount(P)   = Σ initial balances of cards issued in P ; redeemed_amount(P) = Σ −deltas of type used
  expired_amount(P)  = Σ balance at expiry for cards expiring in P (breakage)
  rc conversion: closing rate at as_of (balance-sheet item; NOT order-date rate)
loyalty_liability(as_of, program):
  points_outstanding = Σ ledger lots (available, not expired at as_of, not reversed) ; pending shown separately
  liability_amount   = points_outstanding × program monetary value per point (F20; currency of program)
payments(P) from payment_transaction_event success events in P (by event time, store-local):
  charged = Σ charge_success.amount ; refunded = Σ refund_success.amount ; net_collected = charged − refunded
  fees = Σ fee_amount (A-9; NULL fees excluded, coverage shown) ; fee_rate_pct = fees / charged × 100
  failure_rate = (authorization_failure + charge_failure) / (authorization_request + charge_request) × 100
shipping(P, order-date basis):
  shipping_revenue = Σ ledger.shipping of orders placed in P ; label_cost = Σ shipment_label.cost of those
  orders' fulfillments (converted at label creation date rate) ; shipping_margin = revenue − label_cost
  free_shipping_orders = count orders with shipping_price_net = 0 and delivery_type = shipping
```

### 8.24 Event analytics store

```text
consumer of F19 tracking.event.recorded (partitioned by session_id ?? person):
  if not analytics_allowed(ev) (BR-F22-051): if ev.kind = domain_projection: copy without person_key; else skip
  sid = ev.session_id ?? assign_session(person, ev.occurred_at)            # BR-F22-052
  if starts_new_session(sid, ev) (BR-F22-053: new campaign params mid-session): sid = new id
  insert analytics_event(normalize(ev))                                     # §8.27 path rules
  s = session_buffer[sid] (in-memory, flushed every 10 s) or new(first event)
  s.update(ev): ended_at, counters, exit_path, funnel flags, path_page_types, converted/order_id (order.created projection or §8.14 fallback)
  upsert analytics_session(s)   # last version wins (ReplacingMergeTree by version)
  also: daily_sales session counters (§8.14), analytics_order_fact.session_id / traffic_source / landing_path / browser_family on conversion
finalization: 30 min after ended_at, mark session final; late events (≤ 24 h) re-open and re-upsert
rebuild: analytics_job(kind=event_store_rebuild, date range) replays tracked_event partitions; idempotent by event_id
```

Query routing (§8.17.3): `behaviour`, `pages`, `paths`, `marketing` datasets compile to the columnar engine's SQL; everything else stays on Postgres rollups. Freshness p95 ≤ 2 min.

### 8.25 Traffic source classification

Evaluated once per session on its first event (BR-F22-053); first matching rule wins. Merchant rules (`analytics_settings.traffic_source_rules`, shape `{source_key, label, when: {utm_source?: [..], utm_medium?: [..], utm_campaign_prefix?: [..], referrer_domain?: [..]}}`) run before the built-ins. Matching is case-insensitive.

| # | `traffic_source` | Built-in rule |
|---|---|---|
| 1 | `email` | `click_id_type = message` and F19 message channel = email, or `utm_medium ∈ {email, e-mail, newsletter}` |
| 2 | `sms` | message channel ∈ {sms, whatsapp, viber}, or `utm_medium = sms` |
| 3 | `push` | message channel ∈ {push, in_app}, or `utm_medium ∈ {push, web_push}` |
| 4 | `paid_search` | `gclid` present, or `utm_medium ∈ {cpc, ppc, paid_search, paidsearch}` and source or referrer is a search engine |
| 5 | `paid_social` | `fbclid`/`ttclid` with a paid `utm_medium`, or `utm_medium ∈ {paid_social, paidsocial, cpc, ppc}` and source or referrer is a social network |
| 6 | `display` | `utm_medium ∈ {display, banner, cpm}` |
| 7 | `affiliate` | `utm_medium ∈ {affiliate, partner}` |
| 8 | `organic_search` | referrer is a search engine (platform list: Google, Bing, DuckDuckGo, Yahoo, Yandex, Ecosia, Baidu, Seznam, Onet, WP …) |
| 9 | `organic_social` | referrer is a social network (Facebook, Instagram, TikTok, Pinterest, LinkedIn, X, YouTube, Reddit …) or `fbclid`/`ttclid` without paid medium |
| 10 | `ai_assistant` | referrer is an AI assistant (chatgpt.com, claude.ai, perplexity.ai, gemini.google.com, copilot.microsoft.com …) |
| 11 | `marketplace` | referrer is a marketplace (allegro.pl, amazon.*, ebay.*, …) or `utm_medium = marketplace` |
| 12 | `referral` | any other external referrer (the store's own domains and payment-provider return domains excluded) |
| 13 | `direct` | no referrer and no campaign parameters |
| 14 | `other` | campaign parameters present but no rule matched |

The domain lists are platform-maintained data, versioned with releases; a release that changes them does not reclassify old sessions unless the merchant runs `analytics_job(kind=reclassify_sessions)`.

### 8.26 Multi-touch attribution

```text
on order fact insert / customer merge (recompute) for order o with customer key k:
  touches = sessions of k (via person_key ↔ customer/visitors linked to k) with started_at in [o.placed_at − lookback_days, o.placed_at]
            ordered by started_at; at most the last 50; if none: one synthetic touch traffic_source = unknown
  n = |touches|
  w_last_touch      = 1 for touches[n]
  w_last_non_direct = 1 for the last touch with is_direct = false (else touches[n])
  w_first_touch     = 1 for touches[1]
  w_linear          = 1/n each
  w_position_based  = n = 1: 1 ; n = 2: 0.5 / 0.5 ; n ≥ 3: 0.4 first, 0.4 last, 0.2/(n−2) each middle
  w_time_decay      = 2^(−Δdays/7) normalized to Σ = 1   (Δdays = o.placed_at − touch.started_at)
  write analytics_order_touchpoint rows (replace previous rows of o)
credited_revenue(source, model) = Σ touchpoint.w_model × o.net_sales_rc     (BR-F22-055)
```

The `marketing` dataset exposes `model` as a required query parameter (default `analytics_settings.attribution_model_default`). F19 message attribution (`automation_revenue` report) is unchanged and remains the source of truth for journey and broadcast revenue.

### 8.27 Pages, paths & engagement

- **Normalization** per BR-F22-054. `page_type` comes from the event (`page_viewed.page_type`) or, if missing, from the platform's URL templates (F05 `url_templates`) matched against the path; else `other`.
- **Page metrics** (per normalized path, from `analytics_event` + `analytics_session`): `page_views`, `unique_page_views` (sessions with ≥ 1 view), `entrances` (sessions landing there), `exits`, `exit_rate = exits / page_views`, `bounce_rate = bounced entrances / entrances`, `avg_time_on_page_s` (gap to the next page event in the same session, capped at 30 min; the last page of a session is excluded from the average), `page_conversion_rate` (sessions viewing the page that converted / sessions viewing the page), `page_value_rc` (Σ converted sessions' order net sales / unique page views).
- **Paths**: from `analytics_session.path_page_types` (first 10, repeats collapsed). `analytics.paths` returns the top sequences of length 2–5 starting at a chosen page type (or ending at `converted` for "paths to purchase"), with sessions, share and conversion rate, filtered by BR-F22-057.
- **Engagement**: `engaged_session_rate`, `avg_session_duration_s` (engaged sessions only), `pages_per_session`, `bounce_rate`.

### 8.28 Customer habit analytics

| Analysis | Source | Computation |
|---|---|---|
| RFM overview | F19 `customer_profile.traits.rfm_segment` (as of last nightly run) ⨝ order facts | Per RFM group: customers, share of customers, net sales last 12 months and share, avg orders, avg days since last order, avg AOV. Group definitions are F19's (F19 §8.3.2). Row action → open or create the F19 system segment `rfm:<group>` |
| Time between purchases | `analytics_order_fact.days_since_previous_order` | Distribution (buckets 0–7, 8–14, 15–30, 31–60, 61–90, 91–180, 181–365, > 365 days) and median per order index transition (1→2, 2→3, 3→4+), per cohort month or first-order category |
| Second-purchase rate | order facts | Share of a cohort's new customers with a 2nd order within 30/60/90/180/365 days |
| What first orders bring customers back | order facts ⨝ ledger | Per category (or product) in the **first** order: customers, repeat rate at 90/365 days, avg 365-day net sales per customer |
| Products bought together | F11 `copurchase_stat` (`signal = co_purchase`, read-only) | Top pairs with support, confidence and lift; product drill-down shows its top companions. F22 does not recompute pairs |
| What customers buy next | `analytics_next_purchase` (§5.2.12) | Nightly: for each customer key's consecutive orders (k, k+1) within the window, count distinct keys per (A in k, B in k+1) at product and category level |
| Browse vs buy | `analytics_daily_product` | "Leaky products": high `views` and low `product_conversion_rate` vs the category median; sorted by `lost_potential_rc = (category median conversion − product conversion) × viewer sessions × product AOV` |

### 8.29 Warehouse export

Destinations are F24 `integration_connection`s of category `data_warehouse`: `bigquery`, `snowflake`, `redshift`, `databricks`, and file drops `s3_parquet`, `gcs_parquet`, `azure_blob_parquet`. F22 owns the export schema, row sources and worker; F24 owns credentials, health, `integration_sync_stream` cursors and `integration_log`.

```jsonc
// settings schema
{ "dataset": "commerce_analytics",          // schema/dataset name at destination
  "tables": ["orders", "order_lines", "sessions", "events", "products", "customers", "daily_sales", "touchpoints"],
  "include_pii": false,                      // BR-F22-060
  "events_filter": { "names": [] },          // empty = all analytics events
  "schedule": "hourly",                      // hourly | daily (03:30 store-local)
  "backfill_from": "2025-01-01" }
```

| Exported table | Source | Key | Notes |
|---|---|---|---|
| `orders` | `analytics_order_fact` | `order_id` | Upsert (merge) on change |
| `order_lines` | `analytics_sales_ledger` | `(order_line_id, kind, source_event_id)` | Append-only |
| `sessions` | `analytics_session` | `session_id` | Upsert after finalization |
| `events` | `analytics_event` | `event_id` | Append-only |
| `products` | F07/F08 snapshot (id, name in default locale, SKU, category path, brand, status) | `variant_id` | Daily full refresh |
| `customers` | customer key, first order date, cohort, RFM group, order count, LTV; PII only with `include_pii` | `customer_key` | Upsert |
| `daily_sales` | `analytics_daily_sales` | `(local_date, channel_id)` | Upsert |
| `touchpoints` | `analytics_order_touchpoint` | `(order_id, session_id)` | Upsert |

Rules: the schema is versioned (`schema_version` column on every table; additive changes only within a major version, 6 months' notice for breaking ones); erasures are sent as deletes or tombstone files within 72 h; plan entitlement `analytics.warehouse_export` (F03) and meter `analytics_warehouse_rows`.

### 8.30 Insights & anomaly detection

#### 8.30.1 Detection

```text
daily at 06:00 store-local for D = yesterday, per environment and per channel + all channels:
  metrics = [net_sales, orders, aov, sessions, conversion_rate, add_to_cart_rate, checkout_completion_rate,
             returning_customer_rate, zero_result_rate, failure_rate (payments), return_rate_value, tracking health]
  for m in metrics with enough history (BR-F22-059):
     baseline = values of m on the same weekday for the previous 8 weeks (excluding days flagged as holidays/promotions)
     expected = median(baseline) ; spread = 1.4826 × MAD(baseline) (floor: 5 % of expected)
     z = (value_D − expected) / spread
     if |z| ≥ threshold(insight_sensitivity) and |value_D − expected| ≥ min_abs_change(m):
        create analytics_insight(kind = anomaly, severity = |z| ≥ 2 × threshold ? critical : notable, drivers = §8.30.2)
  weekly (Monday): trend insights for 4-week moving averages changing ≥ 15 % with consistent direction 3 weeks in a row
  milestones: record day/week/month for net sales or orders (kind = milestone, severity info)
  data quality: F19 tracking.health_changed to warning/missing → kind = data_quality
```

#### 8.30.2 Drivers

For each anomaly, the engine re-runs the metric for D and for the baseline split by each candidate dimension (channel, traffic_source, device_type, country, category, product, payment_method_type, customer_type) and keeps the values whose change explains the largest share of the total change (`contribution_pct = (observed_v − expected_v) / (observed − expected)`, for ratio metrics a mix/rate decomposition). The top 5 across dimensions are stored in `drivers`, e.g. "Conversion rate fell from 2.4 % to 1.6 %; 78 % of the drop comes from mobile Safari sessions".

#### 8.30.3 Delivery

Insights appear on Analytics › Insights (§12.19), as a F25 home widget (`insights_feed`), in the F19 staff weekly digest (R11), as webhook event `analytics.insight.created`, and via MCP (`analytics_insights_list`). Critical insights also create a F25 staff notification for users with `analytics:read` (opt-out per user).

### 8.31 Session replay link-out

F24 connections of category `session_replay` (`microsoft_clarity`, `hotjar`, `posthog`, `fullstory`, `logrocket`) hold a settings schema `{project_id, replay_url_template: "https://…/{session_id}?…", id_mode: session_id|visitor_id}`. The SDK (F19 §9.15) passes the platform's session id and visitor id to the replay tool as custom tags when the tool's script is present and analytics consent is granted (BR-F22-061). F22 fills `analytics_session.replay_url` from the template; the session detail (§12.20), the F19 person timeline and the funnel drill-downs show "Watch recording" links. No recording data is stored by the platform.

---

## 9. API

Conventions per 01 §11. IDs are prefixed public IDs. Domain error codes introduced by F22:

| Code | Meaning |
|---|---|
| `SEARCH_UNAVAILABLE` | Engine down (storefront search) — retryable |
| `SEARCH_RESULT_WINDOW_EXCEEDED` | `page × per_page > max_result_window` |
| `SEARCH_INVALID_FILTER` | Unknown facet key / bad value type / min > max (`field` points to filter) |
| `SEARCH_INVALID_SORT` | Sort key not enabled in channel settings |
| `SEARCH_REINDEX_IN_PROGRESS` | Conflicting index operation already running |
| `SEARCH_ROLLBACK_UNAVAILABLE` | No retired version within 24 h |
| `SEARCH_ENGINE_CONFIG_INVALID` | Integration connection missing/unhealthy/wrong category |
| `SEARCH_SETTINGS_LIMIT` | Fields/facets/synonyms over limits |
| `MERCH_RULE_INVALID_TARGET` | Pinned product/selector target missing or not in channel |
| `ANALYTICS_QUERY_INVALID` | Unknown dataset/field, incompatible dims/measures |
| `ANALYTICS_QUERY_TIMEOUT` | Interactive timeout; suggest export |
| `QUERY_TOO_EXPENSIVE` | Estimated scan above guardrail |
| `ANALYTICS_MIXED_CURRENCY` | `currency = channel` with > 1 currency in scope |
| `ANALYTICS_RANGE_TOO_LARGE` | Date range over plan limit |
| `REPORT_RECIPIENT_NOT_ALLOWED` | BR-F22-045 |
| `ANALYTICS_JOB_CONFLICT` | Same-kind job already running |

### 9.1 Storefront API (publishable key; optional customer token; context headers `X-Visitor-Id`, `X-Session-Id`, `X-Consent: analytics=1,marketing=0`)

#### 9.1.1 `products.search`

Input:

| Field | Type | Req | Notes |
|---|---|---|---|
| `channel` | slug | ✔ | |
| `locale` | BCP-47 | | default channel locale |
| `q` | string ≤ 512 | | empty ⇒ browse semantics (BR-F22-023) |
| `filters` | object | | `{ "<facet_key>": [values] | {min,max} | true }` plus built-ins `category_ids`, `collection_ids`, `brand_ids`, `product_type_ids`, `tag_ids`, `ids`, `purchasable_only` |
| `facets` | string[] | | facet keys to compute; default all configured; `[]` = none |
| `sort` | string | | one of enabled sort keys |
| `page` / `per_page` | int | | BR-F22-014 |
| `after` | string | | opaque cursor alternative |
| `fields` | string[] | | projection of hit fields (default card fields) |
| `include_variants` | enum(none\|matching\|all) | | default `matching` (variants matching variant-level filters) |
| `visitor_id` | string ≤ 100 | | the storefront's visitor id, sent only with analytics consent: the query log's person and session (F22.10) |
| `personalize` | bool | | default true (BR-F22-024) |
| `debug` | bool | | admin keys only: adds `explain` per hit |

Output example:

```json
{
  "query_id": "sq_6TqP1vZr",
  "index_version": 7,
  "query": { "raw": "czerwona sukienka lniana", "normalized": "czerwona sukienka lniana",
             "corrected": null, "did_you_mean": null, "query_truncated": false },
  "redirect": null,
  "total": 132,
  "page": 1, "per_page": 24, "pages": 6, "next_cursor": "c2Vh…",
  "hits": [
    {
      "id": "prd_3x9KpQ", "slug": "sukienka-lniana-maja", "name": "Sukienka lniana Maja",
      "brand": { "id": "brd_1aB", "name": "Aurora", "slug": "aurora" },
      "primary_category": { "id": "cat_77", "name": "Sukienki", "slug": "sukienki" },
      "thumbnail": { "url": "https://cdn…/thumb_300/…webp", "alt": "Sukienka lniana Maja", "width": 300, "height": 400 },
      "price": { "min": { "amount": "249.00", "currency": "PLN" }, "max": { "amount": "279.00", "currency": "PLN" } },
      "discounted_price": { "min": { "amount": "199.00", "currency": "PLN" }, "max": { "amount": "223.20", "currency": "PLN" } },
      "compare_at_min": { "amount": "299.00", "currency": "PLN" },
      "on_sale": true, "availability": "in_stock", "rating": { "average": 4.6, "count": 38 },
      "matched_variants": [ { "id": "var_9q", "sku": "MAJA-RED-38", "name": "Czerwony / 38",
                              "price": { "amount": "199.00", "currency": "PLN" }, "availability": "low_stock" } ],
      "position": 1, "match_type": "text", "pinned": false, "highlights": { "name": "Sukienka <em>lniana</em> Maja" }
    }
  ],
  "facets": [
    { "key": "price", "type": "range", "label": "Cena", "stats": { "min": "39.00", "max": "899.00" },
      "buckets": [ { "from": "0", "to": "100", "count": 18 }, { "from": "100", "to": "200", "count": 51 } ],
      "selected": { "min": null, "max": null } },
    { "key": "color", "type": "term", "label": "Kolor", "display": "swatch", "multi_select": true,
      "attribute_slug": "color",
      "values": [ { "value": "atv_red", "slug": "red", "label": "Czerwony", "count": 132, "selected": true, "swatch": "#C0392B" },
                  { "value": "atv_blue", "slug": "blue", "label": "Niebieski", "count": 40, "selected": false, "swatch": "#2E86C1" } ],
      "approximate": false },
    { "key": "in_stock", "type": "boolean", "label": "Dostępne", "count_true": 120, "selected": false }
  ],
  "active_filters": [ { "key": "color", "values": ["atv_red"], "label": "Kolor: Czerwony" } ],
  "sort": { "applied": "relevance", "options": ["relevance","price_asc","price_desc","newest","best_selling","rating"] },
  "banners": [ { "key": "summer-hero", "position": "top", "data": {} } ],
  "fallback": null,
  "flags": { "locale_fallback": false, "variant_match_approximate": false, "degraded": false, "personalized": true },
  "took_ms": 23
}
```
Permission: publishable key. Side effects: async `search_query_log` row; F19 `search_performed` tracked-event projection (§10.1). Errors: `SEARCH_INVALID_FILTER`, `SEARCH_INVALID_SORT`, `SEARCH_RESULT_WINDOW_EXCEEDED`, `SEARCH_UNAVAILABLE`, `NOT_FOUND` (channel), `RATE_LIMITED` (default 50 req/s per publishable key per IP-session, 2 000 req/s per environment; plan-dependent).

When a redirect matches: `{"query_id": "...", "redirect": {"url": "/pages/returns-policy", "target_type": "page", "target_id": "pag_…"}, "total": 0, "hits": [], "facets": []}`.

#### 9.1.2 `products.list` (browse)

Input: `channel`, `locale`, exactly one context of `category` (id or slug) / `collection` / `brand` / none (all products), `include_subcategories` (default true), `filters`, `facets`, `sort` (default `browse_default` or rule `sort`), `page/per_page/after`, `fields`, `include_variants`, `personalize`.
Output: same shape as `products.search` minus `query`, plus `context: {type, id, name, slug, breadcrumbs: [{id, name, slug}]}` and facets resolved from category facet config (§5.1.0.a). Merchandising rules with trigger category/collection/brand/all_browse apply. Logged with `source = browse` (sampled per `browse_sample_rate`). Errors as 9.1.1 plus `NOT_FOUND` when the context is not published in channel. Degraded DB fallback per §8.12.

#### 9.1.3 `products.facets`

Input: same as search/list (`q` or context) without pagination. Output: `{ total, facets[] , active_filters[] }`. Used for filter drawers without fetching hits. Not logged.

#### 9.1.4 `search.suggest`

Input: `channel`, `locale`, `q` (prefix, 1..100 chars), `sections?` subset, `limits?` (each ≤ 10).
Output:

```json
{ "q": "sneak",
  "queries":    [ { "text": "sneakers", "highlight": "<em>sneak</em>ers", "count_30d": 812 } ],
  "categories": [ { "id": "cat_12", "name": "Sneakers", "slug": "sneakers", "path": ["Shoes","Sneakers"], "product_count": 214 } ],
  "brands":     [ { "id": "brd_9", "name": "Sneaky Co", "slug": "sneaky-co" } ],
  "products":   [ { "id": "prd_1", "name": "Air Sneaker", "slug": "air-sneaker", "thumbnail": {…}, "discounted_price": {…} } ],
  "links":      [ { "label": "Sneaker care guide", "url": "/pages/sneaker-care" } ],
  "partial": false, "took_ms": 31 }
```
Permission: publishable key. Logged `source = suggest` only when the user selects a suggestion (`search_suggestion_selected` tracked event) — keystrokes are not logged. p95 < 100 ms end-to-end.

### 9.2 Admin API

#### 9.2.1 Search settings, synonyms, stop words, redirects

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `search_settings.get` | `channel?` | effective settings (merged) + `overrides` map + `reindex_required` | `search_settings:read` | — | NOT_FOUND |
| `search_settings.update` | `channel?` (null = default row), any section (S-1..S-10), `expected_version`, `apply_now?` (start rebuild immediately if needed) | settings + `reindex_scheduled_at?` | `search_settings:write` | `search_settings.updated` | INVALID, SEARCH_SETTINGS_LIMIT, CONFLICT, SEARCH_ENGINE_CONFIG_INVALID |
| `search_settings.reset_channel_override` | `channel`, `sections[]` | settings | `search_settings:write` | `search_settings.updated` | |
| `search_settings.set_engine` | `engine`, `integration_connection_id?` | settings + new `search_index` builds | `search_settings:write` + `integrations:read` | `search_settings.updated`, `search.index.build_started` | SEARCH_ENGINE_CONFIG_INVALID |
| `search_synonym.list` | filter `{locale, type, is_enabled, term contains}`, sort, cursor | page | `search_settings:read` | | |
| `search_synonym.create` / `.update` / `.delete` | fields §5.1.2 | synonym | `search_settings:write` | `search.synonym.created/updated/deleted` | INVALID, UNIQUE (identical term set in same locale), SEARCH_SETTINGS_LIMIT |
| `search_synonym.bulk_import` | CSV/JSON rows ≤ 10 000 (`type, locale, terms` or `input_terms, synonyms`), `mode: append|replace_locale` | `{created, updated, errors[]}` (sync ≤ 1 000 rows, else F23 job) | `search_settings:write` | one `search.synonym.bulk_imported` | INVALID |
| `search_synonym.export` | `locale?` | F23 export job | `search_settings:read` + `exports:run` | | |
| `search_redirect.list/create/update/delete` | fields §5.1.3 | redirect | read/write | `search.redirect.created/updated/deleted` | INVALID, UNIQUE (BR-F22-020), NOT_FOUND (target) |
| `search.preview` | storefront search/list input + `as_channel`, `as_locale`, `as_customer_id?`/`as_segment_ids?`, `at?` (evaluation time, default now; AC-F22-13), `draft_rule?` (unsaved S-11 rule), `explain: true` | storefront output + per-hit `explain {text_score, text_norm, merch_mult, personal, avail_mult, popularity, final_score, applied_rules[], matched_fields[]}` | `search_settings:read` | — (logged `source=admin_preview`) | as storefront |

#### 9.2.2 Merchandising rules

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `search_merchandising_rule.list` | filter `{status, trigger_type, channel, category, live_now: bool, q}`, sort (priority, name, updated_at), cursor | page with derived `live_state` (scheduled/live/expired/off) | `search_settings:read` | | |
| `search_merchandising_rule.get` | `id` | rule + `stats_30d {matches, ctr_on_pins}` | read | | NOT_FOUND |
| `search_merchandising_rule.create` | fields §5.1.4 (status draft) | rule | `search_settings:write` | `search.merchandising_rule.created` | INVALID, MERCH_RULE_INVALID_TARGET, UNIQUE (name) |
| `search_merchandising_rule.update` | `id`, fields, `expected_version` | rule | write | `…updated` | CONFLICT |
| `search_merchandising_rule.activate` / `.pause` / `.archive` / `.restore` | `id` | rule | write | `…status_changed` | STATE_TRANSITION, MERCH_RULE_INVALID_TARGET |
| `search_merchandising_rule.reorder` | `[{id, priority}]` ≤ 500 | rules | write | `…updated` (each) | |
| `search_merchandising_rule.duplicate` | `id`, `name` | rule (draft) | write | `…created` | |
| `search_merchandising_rule.delete` | `id` (only draft/archived) | — | `search_settings:write` | `…deleted` | STATE_TRANSITION |

Validation: at least one action; pins reference products published in at least one of the rule's channels (all channels if empty) — otherwise warning (not error) for draft, error on activate; positions unique; selectors non-empty; `queries` required for trigger `query`; max 500 non-archived rules per environment; max 100 queries per rule.

#### 9.2.3 Index management

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `search_index.list` | filter `{kind, channel, locale, status}` | indexes with live/building versions, `lag_seconds` (oldest pending task age), `pending_tasks`, `health` | `search_settings:read` | | |
| `search_index.get` | `id` | index + progress + error | read | | |
| `search_index.reindex` | `scope: all|channel|alias`, `channel?`, `locale?`, `kind?`, `reason = manual` | created `search_index` rows (building) | `search_settings:reindex` | `search.index.build_started` | SEARCH_REINDEX_IN_PROGRESS, PLAN_LIMIT_EXCEEDED |
| `search_index.cancel_build` | `id` | index (failed, SUPERSEDED) | `search_settings:reindex` | `search.index.build_failed` | STATE_TRANSITION |
| `search_index.rollback` | `alias` | promoted retired version | `search_settings:reindex` | `search.index.promoted` (`rollback: true`) | SEARCH_ROLLBACK_UNAVAILABLE |
| `search_index.reindex_entities` | `entity_type: product`, `ids[] ≤ 1 000` | `{enqueued}` | `search_settings:reindex` | | |
| `search_index.document` | `alias`, `product_id` | the indexed document JSON (debug) | `search_settings:read` | | NOT_FOUND |

#### 9.2.4 Admin search

`admin_search.query` — input `{ q (1..200), types?: entity_type[], limit_per_type?: 1..20 (default 5) }`; output `{ groups: [ { entity_type, total_estimate, items: [ {entity_type, id, title, subtitle, status, url_path, matched: "identifier|text"} ] } ], took_ms }`. Permission: any authenticated staff/app/API key (results filtered by permissions per BR-F22-025). No events. Errors: INVALID. Rate limit 20 req/s per user.

#### 9.2.5 Analytics query, metrics, settings, jobs

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `analytics.query` | Q-1 | Result (below) | `analytics:read` (+ BR-F22-044) | — | ANALYTICS_QUERY_INVALID, ANALYTICS_QUERY_TIMEOUT, QUERY_TOO_EXPENSIVE, ANALYTICS_MIXED_CURRENCY, ANALYTICS_RANGE_TOO_LARGE, PERMISSION_DENIED, RATE_LIMITED |
| `analytics.datasets` | — | catalog of datasets, dimensions (key, label, type, permission), measures (key, label, unit, type A/R/D/P, formula text, permission) — filtered by caller permissions | `analytics:read` | | |
| `analytics.metric_definitions` | `keys?` | §8.18.1 rows | `analytics:read` | | |
| `analytics.realtime` | `channels?` | `{ as_of, today: {orders, net_sales_rc, total_sales_rc, sessions, visitors, conversion_rate}, live_visitors_5m, last_orders: [≤ 10 {id, number, total, channel, placed_at}] }` | `analytics:read` (+ `orders:read` for last_orders) | | |
| `analytics_settings.get` / `.update` | §5.2.1 fields | settings | `analytics:read` / `analytics:manage` | `analytics_settings.updated` | INVALID |
| `analytics_job.create` | `kind`, `date_from?`, `date_to?`, `channel_ids?` | job | `analytics:manage` | `analytics.job.queued` | ANALYTICS_JOB_CONFLICT, INVALID |
| `analytics_job.list` / `.get` / `.cancel` / `.retry` | | job(s) | `analytics:read` / `analytics:manage` | `analytics.job.completed/failed` (async) | STATE_TRANSITION |
| `analytics.freshness` | — | per dataset `{freshness_at, lag_seconds, is_final_through, pending_jobs}` | `analytics:read` | | |
| `analytics.paths` | `{date_range, channel_ids?, start_page_type? \| end: "converted", length 2..5, filters: {device_type?, traffic_source?}}` | `{paths: [{steps[], sessions, share_pct, conversion_rate}], min_sessions: 10}` (BR-F22-057) | `analytics:read` | | ANALYTICS_QUERY_INVALID, ANALYTICS_QUERY_TIMEOUT |
| `analytics.sessions.list` | filters `{date_range, channel_ids?, traffic_source?, converted?, landing_path?, device_type?, customer_id?, visitor_id?}`, cursor | Sessions (§5.2.10 columns; person columns omitted without `customers:read`) | `analytics:read` (+ `customers:read` for person filters) | | |
| `analytics.session.get` | `session_id` | Session + ordered events (≤ 500) + `replay_url` + order link | `analytics:read` (+ `customers:read` for person) | | NOT_FOUND |
| `analytics.session_link_coverage` | `from`, `to`, `channel_id?` | `{orders, orders_with_session, pct}` | `analytics:read` (also internal for F19 §8.2.8) | | |
| `analytics.attribution_compare` | `{date_range, channel_ids?, models[] ≤ 6}` | Per traffic source: credited orders & revenue per model | `analytics:read` | | |
| `analytics.explain_change` | `{metric_key, date_range, comparison, channel_ids?, dimensions? ≤ 8}` | Drivers per §8.30.2 for any metric and period (on demand, not stored) | `analytics:read` (+ BR-F22-044) | | ANALYTICS_QUERY_TIMEOUT |
| `analytics.insights.list` | `status?, kind?, severity?, from?, to?`, cursor | Insights | `analytics:read` | | |
| `analytics.insights.update_status` | `id, status (seen \| dismissed)` | Insight | `analytics:read` | | STATE_TRANSITION |
| `analytics.warehouse_export.status` | `connection_id` | Per exported table `{last_synced_at, cursor, rows_last_24h, lag_seconds, last_error?}` | `analytics:manage` | | NOT_FOUND |

Result shape:

```json
{
  "columns": [
    { "key": "date.week", "type": "date", "label": "Week" },
    { "key": "channel", "type": "entity", "entity": "channel", "label": "Channel" },
    { "key": "net_sales", "type": "money", "currency": "EUR", "label": "Net sales" },
    { "key": "orders", "type": "integer", "label": "Orders" },
    { "key": "aov", "type": "money", "currency": "EUR", "label": "Average order value" }
  ],
  "rows": [
    ["2026-11-02", { "id": "chn_7Hq", "name": "PL – PLN" }, "18432.1100", 211, "87.3600"],
    ["2026-11-02", { "id": "chn_2Ab", "name": "DE – EUR" }, "9120.0000", 97, "94.0200"]
  ],
  "totals": { "net_sales": "27552.1100", "orders": 308, "aov": "89.4500" },
  "comparison": { "date_range": { "from": "2026-10-05", "to": "2026-11-01" },
                  "rows": [ ["2026-10-05", { "id": "chn_7Hq" }, "16010.0000", 190, "84.2600"] ],
                  "totals": { "net_sales": "24110.0000", "orders": 280, "aov": "86.1100" },
                  "deltas": { "net_sales": { "abs": "3442.1100", "pct": 14.28 } } },
  "meta": {
    "dataset": "sales", "source": "analytics_daily_sales", "date_range": { "from": "2026-11-02", "to": "2026-11-29" },
    "timezone": "Europe/Warsaw", "currency": "EUR", "basis": "transaction_date",
    "freshness_at": "2026-12-02T10:14:31Z", "is_final_through": "2026-12-01",
    "fx_missing_orders": 0, "truncated": false, "row_count": 8, "query_ms": 84,
    "definitions": { "net_sales": "Gross sales − discounts − returns (tax-exclusive)" }
  }
}
```

#### 9.2.6 Reports

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `standard_report.list` | `category?` | `[ {key, name, category, description, query (Q-1), visualization, required_permissions} ]` | `analytics:read` | | |
| `report.run` | `standard_report_key` or `report_definition_id`, optional overrides `{date_range, comparison, filters (merged), limit}` | Result + `visualization` | `analytics:read` (standard) / `reports:read` (saved) | — | as `analytics.query`, NOT_FOUND |
| `report.export` | same as `report.run` + `format: csv|xlsx|json`, `include_comparison` | F23 `export_job` (async; file asset when done; row cap 1 000 000) | `reports:export` | F23 events | QUERY_TOO_EXPENSIVE (> 1 M rows) |
| `report_definition.list` | filter `{visibility, owner=me, folder, q}`, sort, cursor | page | `reports:read` | | |
| `report_definition.get` | `id` | definition | `reports:read` (shared or own) | | NOT_FOUND |
| `report_definition.create` | name, description, query (Q-1, validated), visualization, visibility, folder, `based_on_standard_key?` | definition | `reports:write` | `report.definition.created` | ANALYTICS_QUERY_INVALID, UNIQUE |
| `report_definition.update` | `id`, fields, `expected_version` | definition | `reports:write` (owner, or any with `reports:manage_shared` for shared) | `report.definition.updated` | CONFLICT, PERMISSION_DENIED |
| `report_definition.delete` | `id` | — (soft delete; schedules disabled) | `reports:delete` | `report.definition.deleted` | |
| `report_definition.duplicate` | `id` or `standard_report_key`, `name` | definition (private) | `reports:write` | `…created` | |

F23 row source contract (A-12): F23 calls `report.rows(params, cursor)` internally, which streams rows in pages of 10 000 using the same compiled query (snapshot at export start: `data_version` pinned).

#### 9.2.7 Report schedules

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `report_schedule.list` | filter `{report_definition_id, is_enabled}` | page incl. `next_run_at`, `last_status` | `reports:read` | | |
| `report_schedule.create` | §5.3.2 fields (`run_as_user_id` = caller; apps/API keys must name a user with access) | schedule | `reports:schedule` | `report.schedule.created` | INVALID, REPORT_RECIPIENT_NOT_ALLOWED |
| `report_schedule.update` / `.delete` / `.enable` / `.disable` | | schedule | `reports:schedule` | `report.schedule.updated/deleted` | |
| `report_schedule.send_now` | `id`, `date_range?` override | `report_schedule_run` | `reports:schedule` | `report.schedule.run_completed` (async) | |
| `report_schedule_run.list` | `schedule_id` | runs | `reports:read` | | |

Webhook delivery body (HMAC-SHA256 of raw body in header `X-Signature: t=<unix>,v1=<hex>`):

```json
{ "type": "report.delivery", "schedule_id": "rsc_…", "run_id": "rsr_…", "report_name": "Weekly sales by channel",
  "date_range": { "from": "2026-11-23", "to": "2026-11-29" }, "format": "csv",
  "file": { "url": "https://files…/signed?exp=…", "expires_at": "2026-12-09T08:00:00Z", "bytes": 18234, "row_count": 7 },
  "summary": { "net_sales": "27552.11", "orders": 308, "currency": "EUR" } }
```
Email delivery: F19 transactional system template `staff_report_delivery` with summary KPIs (≤ 6) in the body and the file attached when ≤ 5 MB, else a signed link valid 7 days.

#### 9.2.8 Dashboard widgets (F25 home contract)

`analytics.widget_data` — input `{ widgets: [ {key, params?} ] ≤ 12, date_range?: preset (default today), comparison?: previous_period|same_weekday_last_week|previous_year (default same_weekday_last_week for today), channels?: [] }`. Output `{ widgets: [ {key, status: ok|forbidden|error, data, freshness_at} ] }`. Permission per widget; a widget the caller cannot see returns `status = forbidden` (F25 hides it).

| Widget key | Type | Data shape | Permission |
|---|---|---|---|
| `kpi_net_sales` / `kpi_total_sales` / `kpi_orders` / `kpi_aov` / `kpi_sessions` / `kpi_conversion_rate` / `kpi_returning_customer_rate` | kpi | `{ value, comparison_value, delta_pct, unit: money|count|percent, currency?, sparkline: [{date, value}] (≤ 31 points) }` | `analytics:read` |
| `sales_over_time` | timeseries | `{ series: [{ key, label, points: [{t, v}] }], comparison_series?, granularity: hour|day|week }` (hourly for today/yesterday) | `analytics:read` |
| `top_products` | top_list | `{ items: [{ id, name, thumbnail_url, value, secondary_value, url_path }] ≤ 10, measure: net_sales }` | `analytics:read` |
| `top_categories` | top_list | same | `analytics:read` |
| `top_search_terms` | top_list | `{ items: [{ query, searches, ctr, zero_result }] }` | `analytics:read` |
| `zero_result_searches` | top_list | `{ items: [{ query, searches }] }` + action link to search settings | `analytics:read` |
| `conversion_funnel` | funnel | `{ steps: [{ key, label, value, rate_from_previous }] }` | `analytics:read` |
| `sales_by_channel` | breakdown | `{ items: [{ channel_id, name, value_rc, share_pct }] }` | `analytics:read` |
| `live_view` | realtime | `analytics.realtime` output | `analytics:read` |
| `attributed_revenue` | kpi | `{ value, breakdown: { journeys, broadcasts, recommendations, search } }` | `analytics:read` |
| `inventory_alerts` | list | `{ items: [{ variant_id, sku, name, available, days_of_cover }] }` (≤ 10) | `analytics:read` + `inventory:read` |

Widgets are cached 30 s per (environment, scope, params). Apps can contribute other widgets through F04 `app_extension` (mount `home_widgets`), outside this contract.

### 9.3 MCP specifics

All Admin operations above are MCP tools by name (`search_settings_update`, `analytics_query`, …); read operations carry `readOnlyHint`, `search_index_reindex`, `search_index_rollback`, `analytics_job_create`, `*_delete` carry `destructiveHint`. Composite/agentic tools:

| Tool | Description | Guardrails |
|---|---|---|
| `analytics_query` | Same as `analytics.query`, plus optional `question` (free text, echoed for audit) | Read-only; ≤ 1 000 rows returned (truncated flag); PII dimensions require `customers:read` **and** are redacted to customer id unless `include_pii: true` is explicitly set; ≤ 60 calls/min per session; queries with est. scan > 5 M rows rejected (`QUERY_TOO_EXPENSIVE` with hint to narrow range); every call recorded in F04 `mcp_tool_call` with the Q-1 JSON |
| `analytics_explain_metric` | Returns definition, formula, sources and caveats of a metric key | Read-only |
| `analytics_compare_periods` | Shortcut: dataset + measures + two ranges → deltas & top movers (≤ 10 per dimension) | as analytics_query |
| `search_analytics_summary` | Top queries, zero-result queries, low-CTR queries (CTR < 5 % with ≥ 50 searches), with suggested actions (`add_synonym`, `add_redirect`, `create_rule`) — suggestions are data only | Read-only |
| `search_preview` | `search.preview` | Read-only |
| `search_synonym_create`, `search_redirect_create`, `search_merchandising_rule_create` | Standard writes | New merchandising rules created via MCP always start in `draft`; activation requires a separate `search_merchandising_rule_activate` call (destructiveHint) |

### 9.4 Sync extension point

`search.rerank_results` (optional, registered in F04 by an app with `search_settings:read`): called after step 8 of §8.3 for the current page only when an app subscribes. Request: `{ query, channel, locale, person: {customer_id?, visitor_id?}, hits: [{id, score, position}] ≤ 100 }`. Response: `{ order: [ids] }` — must be a permutation of the input ids (else ignored). Timeout **300 ms** (deviation from 01 §9.2 default 10 s: search latency budget); **fail-open** (original order kept, response flag `rerank_skipped: true`). Pinned positions and exact identifier hit are re-applied after the app's order.

---

## 10. Events

### 10.1 Emitted

Envelope per 01 §9. All are delivered to webhooks (W); consumers noted.

| Event | Trigger | `data` payload (besides resource snapshot) | Consumers |
|---|---|---|---|
| `search_settings.updated` | settings row changed | `{channel_id, changes: {section: [old, new]}, reindex_required}` | W |
| `search.synonym.created/updated/deleted` | CRUD | synonym snapshot | W |
| `search.synonym.bulk_imported` | bulk import done | `{locale, created, updated, failed}` | W |
| `search.redirect.created/updated/deleted` | CRUD | redirect snapshot | W, F21 (optional mirror) |
| `search.merchandising_rule.created/updated/deleted/status_changed` | CRUD / status | rule snapshot; status_changed has `{from, to}` | W |
| `search.index.build_started` | rebuild begins | `{index_id, alias, kind, channel_id, locale, version, reason}` | W |
| `search.index.promoted` | alias swapped | `{index_id, alias, version, previous_version, rollback: bool, document_count, build_seconds}` | W, F25 notification |
| `search.index.build_failed` | build failed | `{index_id, alias, error}` | W, F25 staff notification (admins) |
| `search.index.degraded` | task retries exhausted or engine down > 2 min | `{alias, pending_tasks, oldest_task_age_s, engine_health}` | W, F25 |
| `analytics_settings.updated` | settings changed | `{changes}` | W |
| `analytics.job.queued/completed/failed` | job lifecycle | job snapshot | W, F25 |
| `report.definition.created/updated/deleted` | CRUD | definition (without results) | W |
| `report.schedule.created/updated/deleted` | CRUD | schedule (secret omitted) | W |
| `report.schedule.run_completed` | run finished (delivered/partially/failed/skipped) | `{schedule_id, run_id, status, row_count, error?}` | W, F25 (owner on failure) |
| `analytics.insight.created` | insight generated (§8.30) | insight snapshot (`summary_ai` omitted when AI features are off) | W, F25 (home widget, critical → notification), F19 (staff weekly digest) |

**Tracked-event projection (F19):** each `products.search` call with a person context and `consent.analytics = true` writes a `search_performed` behavioural event to F19 ingestion server-side `{query, query_id, channel_id, result_count, filters}` (storefronts must therefore **not** also send `search_performed` client-side for these calls; if they do, F19 dedupes by `query_id`). F22 also registers behavioural event names `search_result_clicked` and `search_suggestion_selected` (properties in §8.20 / §9.1.4).

### 10.2 Consumed

| Event | Handler |
|---|---|
| `product.*`, `variant.*`, `category.*`, `collection.*`, `brand.*`, `stock.updated`, `variant.out_of_stock/back_in_stock`, `promotion.started/ended`, `review.published`, `attribute.updated`, `channel.*`, `product.discounted_prices_recalculated` | Indexing tasks (§8.11); `variant.out_of_stock/back_in_stock` also → `analytics_daily_product.out_of_stock_minutes` |
| `order.created`, `order.updated` (lines/status), `order.confirmed`, `order.paid`, `order.cancelled`, `order.refunded`, `order.return.*` | Ledger & order fact (§8.13), admin index, forwarding (§8.19) |
| `checkout.created/completed/abandoned` | `analytics_daily_sales.checkouts_*` |
| `customer.created/updated/deleted` | `accounts_created`, merges (§8.15), erasure (BR-F22-049), admin index, forwarding (`sign_up`) |
| `payment.transaction.*` | `orders` fact `payment_method_types`, payments dataset freshness |
| `voucher.code_redeemed` | Order fact `voucher_codes` reconciliation |
| `journey.converted` / F19 `conversion_attribution` writes | Order fact attribution columns |
| `exchange_rate.updated` | `fx_refresh` job for affected dates (debounced 10 min) |
| `store_settings.updated` (timezone, legal country) | `timezone_change` job |
| Behavioural: `product_viewed`, `product_list_viewed`, `added_to_cart`, `removed_from_cart`, `checkout_started`, `checkout_step_completed`, `wishlist_added`, `recommendation_clicked`, `search_result_clicked`, `search_suggestion_selected`, `page_viewed` | Sessions/funnel (§8.14), daily product counters, search attribution (§8.20), forwarding |
| Every F19 `tracking.event.recorded` (incl. custom and auto-captured events) | Event analytics store (§8.24), subject to BR-F22-051 |
| F19 `tracking.health_changed` | Data-quality insight (§8.30) |


---

## 11. Permissions

| Code | Scope | Grants | Default roles |
|---|---|---|---|
| `analytics:read` | env | Analytics overview, standard reports, widgets, realtime, datasets catalog, `analytics.query`, search analytics | Store admin, Marketing manager, Catalog manager, Order manager, Read-only |
| `analytics:manage` | env | Analytics settings, recompute/backfill jobs | Store admin |
| `reports:read` | env | View & run saved shared/own custom reports, schedules list | Store admin, Marketing manager, Catalog manager, Read-only |
| `reports:write` | env | Create/edit own custom reports, duplicate | Store admin, Marketing manager, Catalog manager |
| `reports:manage_shared` | env | Edit/delete others' shared reports | Store admin |
| `reports:delete` | env | Delete own reports (or shared with `manage_shared`) | Store admin, Marketing manager |
| `reports:export` | env | Export report results (F23) | Store admin, Marketing manager |
| `reports:schedule` | env | Manage report schedules | Store admin, Marketing manager |
| `search_settings:read` | env | View search config, rules, synonyms, redirects, index status, preview | Store admin, Catalog manager, Marketing manager, Read-only |
| `search_settings:write` | env | Edit search config, synonyms, stop words, redirects, merchandising rules | Store admin, Catalog manager, Marketing manager |
| `search_settings:reindex` | env | Reindex, cancel builds, rollback, change engine | Store admin, Developer-like custom roles |

Field-level requirements (BR-F22-044): `customers:read` (customer dimensions), `products:read_cost` (cost/margin/inventory value), `payments:read` (fees, payments dataset), `orders:read` (last orders in realtime widget), `inventory:read` (inventory dataset & alerts), `discounts:read` (discounts dataset), `gift_cards:read` (gift card liability), `loyalty:read` (loyalty liability). Admin search requires no own permission; results filtered by each entity's read permission. Channel restrictions apply to all analytics and admin search (BR-F22-043, BR-F22-025). Session lists filtered by person and session detail with person data require `customers:read`; warehouse export configuration requires `analytics:manage` + F24 `integrations:write`, and `include_pii` additionally `customers:read` (BR-F22-060).

---

## 12. Dashboard UI

Navigation (F25): **Analytics** (Overview · Reports · Live view · Search analytics) and **Settings → Search** (General · Fields & ranking · Facets · Synonyms · Stop words · Redirects · Merchandising · Index status) and **Settings → Analytics** (General · Data jobs · Destinations).

### 12.1 Analytics › Overview
- **Header bar:** date range picker (presets §8.17.2 + custom calendar, store timezone label "Times in Europe/Warsaw"), comparison toggle (previous period / previous year / none), channel multi-select (respecting restrictions), currency badge ("Reporting currency: EUR" — click → settings), freshness indicator ("Updated 34 s ago"; amber if beyond SLA; "Recomputing…" banner when a timezone/fx job runs).
- **KPI row (6 cards):** Total sales, Net sales, Orders, AOV, Conversion rate, Returning customer rate — value, delta % (green/red, arrow; for rates delta in percentage points), sparkline; click → corresponding standard report with the same filters.
- **Charts grid (2 columns, responsive 1 column < 1 024 px):** Sales over time (line, comparison dashed), Sessions & conversion (combo), Conversion funnel (horizontal funnel with step rates), Sales by channel (bar), Top products (top list with thumbnails), Top categories, New vs returning revenue (stacked bar), Top search terms & zero-result searches (two lists with "Fix" action → synonyms/redirect dialog), Attributed revenue (journeys/broadcasts/recommendations/search donut), Traffic sources (sessions, conversion and revenue by source, §8.25), Latest insights (3 newest, §12.19).
- **"Why did this change?"** on every KPI card with a comparison: opens a side panel with `analytics.explain_change` drivers for that metric and period.
- Each card: "⋯" menu → View report, Export CSV, Add to home (F25 `dashboard_layout`).
- Empty state (no orders yet): illustration + "Your analytics will appear after your first order" + links to "Import historical orders (F23)" and "Connect GA4".
- Data-quality banners: FX missing ("12 orders lack an exchange rate PLN→EUR for 2026-11-30 · Add rate"), cost coverage < 50 % on profit cards.

### 12.2 Analytics › Reports (library)
- Tabs: **Standard** (grouped by category: Sales, Orders, Customers, Behaviour, Products, Inventory, Marketing, Search, Finance), **Custom** (mine + shared, folders), **Scheduled**.
- List columns (custom): Name, Dataset, Owner, Visibility, Last run, Schedules (count), Updated. Filters: dataset, owner, folder, visibility. Search by name. Bulk: delete, move to folder, share/unshare.
- Row actions: Open, Duplicate, Schedule, Export, Delete. Standard reports show a lock icon and "Duplicate to customize".
- Empty state for Custom: "Build your first report" CTA + 3 templates.

### 12.3 Report viewer
- Top: title (inline rename for owned custom), description, breadcrumbs, actions: Save / Save as, Export (CSV, XLSX, JSON), Schedule, Share (visibility), Edit in builder.
- Controls bar: date range + comparison, channel filter, filter chips (from report + ad-hoc; "+ Filter" opens field picker with operators), basis toggle (Transaction date / Order date) where supported, tax toggle (Excl./Incl. tax), currency toggle (Reporting / Channel when single currency).
- Visualization area: chart per `visualization` (line, bar, stacked, area, pie, kpi, funnel, cohort heatmap with color scale, map choropleth by country); hover tooltips with current vs comparison values; legend toggles; chart type switcher (allowed types per dimension shape).
- Table: sticky header, columns per dims+measures with comparison columns (value, Δ abs, Δ %) when enabled, totals row pinned at top, column sort, column resize, pagination (100 rows/page, 10 000 max interactive; beyond → "Export to get all rows"), entity cells link to entities (product → product page; customer requires permission), money formatted with currency, percentages 1 decimal.
- Footer: "Data fresh as of …", "Final through …", metric definitions popover (ⓘ on each column header shows formula from §8.18.1).
- States: loading skeleton; timeout → message "This query is taking too long. Narrow the date range or export it." with Export button; permission-hidden columns show "🔒 Requires Cost permission".

### 12.4 Report builder
- Left panel: **Dataset** selector (cards with description); **Dimensions** list (searchable, grouped: Time, Channel & geography, Product, Customer, Marketing; drag into Rows; max 5; PII/cost fields show lock if not permitted); **Measures** list (grouped, with type icon A/R/D; max 20); **Filters** builder (field, operator, value pickers with entity autocompletes; measure filters marked "after aggregation").
- Center: live preview (debounced 800 ms after change; shows first 100 rows + chart).
- Right panel: Visualization config (type, x, series, breakdown, stacked, show comparison), Sort, Limit, Date range default, Comparison default, Basis, Tax basis, Currency.
- Validation messages inline (e.g., "Distinct measures can't be combined with Hour of day on > 90 days"). JSON tab (advanced) showing Q-1 with copy button; "Ask AI" box (F25 AI affordance) that turns a natural-language question into Q-1 via the MCP `analytics_query` schema — user reviews before running.
- Save dialog: name, description, folder, visibility.

### 12.5 Scheduled reports
- List: Name, Report, Frequency ("Weekly · Mon 08:00 Europe/Warsaw"), Recipients (count + webhook icon), Next run, Last status (badge), Enabled toggle. Actions: Edit, Send now, Run history, Delete.
- Editor (drawer): report picker, date range preset, comparison, format, delivery (email recipients chip input with validation per BR-F22-045 — invalid chips red with reason; webhook URL + "Generate secret" shows secret once), subject template, frequency controls, timezone, enabled.
- Run history: table of runs (scheduled for, status, rows, duration, error, file link while valid).

### 12.6 Analytics › Live view
- Auto-refresh every 10 s: visitors right now (5 min), today's KPIs vs same weekday last week, world map of sessions by country (last 30 min), live order feed (number, total, channel, time; requires `orders:read`), top products being viewed now, funnel today.

### 12.7 Analytics › Search analytics
- KPIs: searches, unique searches, zero-result rate, CTR, search conversion rate, search revenue (with comparison).
- Tabs: **Top queries** (query, searches, CTR, avg position, conversion, revenue, zero %; row actions: "Preview", "Add synonym", "Add redirect", "Create rule"), **Zero results** (query, searches, last seen, suggested fix from did-you-mean; bulk "Create synonyms"), **Low CTR** (≥ 50 searches & CTR < 5 %), **Browse** (categories with top filter usage & zero-result filter combos), **Suggestions** (selected suggestions).
- Filters: channel, locale, date range. Click a query → detail: trend chart, top clicked products, filters used, applied rules, sample sessions count.

### 12.8 Settings › Search › General
- Engine card: Built-in / External (select F24 connection of category search; health badge; "Test connection"); switching shows confirmation "A full reindex of N documents will run; the current engine keeps serving until ready".
- Languages: table of channel × locale indexes with analyzer dropdown (§8.2), status, document count; analyzer change warns "requires reindex".
- Query log: retention days, log browse toggle + sample rate.
- Pagination limits, suggestions config (sections, limits, min chars, blocklist chips), zero-results behaviour (relax, did-you-mean, fallback).
- Channel override switch per section ("Use default" / "Customize for PL – PLN").

### 12.9 Settings › Search › Fields & ranking
- Sortable table of searchable fields: drag handle (tie-break order), field (picker incl. attributes filtered by A-4 searchable flag), mode (full text / exact), weight slider 1–10, remove. "+ Add field".
- Ranking sliders: popularity weight, personalization weight (with consent note), new-arrival boost + days, out-of-stock handling select + factor, exact identifier boost toggle.
- Typo tolerance: toggle, min word lengths, fields without typos, words without typos.
- Sort options: checkboxes for enabled sorts, defaults for search and browse.
- **Live preview panel** (right, sticky): query input, channel/locale select, optional "as customer/segment", shows top 24 hits with explain tooltips; changes in the form apply to preview before saving (draft settings sent to `search.preview`).

### 12.10 Settings › Search › Facets
- Default facets list (drag to order): key, label [T per locale], type, source (attribute picker shows only filterable attributes), multi-select, display (list/swatch/slider/checkbox), max values, value sort, expanded by default, variant-level.
- **Facets per category:** category tree (left); selecting a category shows "Inherit from parent (Clothing)" toggle and, when off, its own facet list editor (writes F08 `category.facet_config`). Badge on tree nodes with custom config. Preview of facet counts for the category.

### 12.11 Settings › Search › Synonyms & Stop words
- Synonyms list: Type, Terms (chips; one-way shows "A, B → C, D"), Locale, Enabled toggle, Source, Updated. Filters: locale, type, source. Search term. Bulk: enable/disable/delete, import CSV, export. Inline create row. Validation: duplicate term sets, limits.
- "Suggestions" sub-tab: zero-result queries with did-you-mean candidates and frequently refined queries → one-click create synonym (source = suggestion).
- Stop words per locale: default list (read-only, expandable), added words chips, removed defaults chips.

### 12.12 Settings › Search › Redirects
- List: Name, Queries (chips), Target (type icon + label/URL), Channels, Locales, Schedule, Hits (30 d), Enabled. Create/Edit drawer with target picker (entity autocomplete or URL), match type, scope, schedule. Conflict errors show the conflicting redirect link.

### 12.13 Settings › Search › Merchandising rules
- List: Priority (drag to reorder), Name, Trigger ("Query: summer dress (+3)", "Category: Shoes"), Actions summary (📌2 ⬆1 ⬇1 🚫0), Channels, Schedule, Live state badge (Draft/Scheduled/Live/Paused/Expired/Archived), Matches 30 d. Filters: status, trigger type, live now. Bulk: pause, activate, archive.
- **Editor (full page, two columns):**
  - Left: Name, description; Trigger (type select; queries chip input with match type; category picker + include subcategories; collection; brand); Scope (channels, locales, segments); Schedule (start/end datetime in store timezone; quick presets); Actions: **Pins** (product picker → position number, drag to reorder), **Boosts / Buries** (selector builder: brand, category, collection, tag, attribute values, price range, on sale, in stock, published within N days; factor slider), **Hides**, **Filters**, **Forced sort**, **Banner** (key + JSON data); stop-processing toggle; priority.
  - Right: **Live preview** — query/category input prefilled from trigger, channel/locale/segment selectors, result grid (24 cards) showing pinned (📌 + position), boosted (⬆), buried (⬇), hidden (shown greyed in "Hidden by this rule" collapsible); toggle "Compare without this rule" (side-by-side); preview time machine ("Preview at 2026-06-01 10:00" to test schedules).
  - Validation on activate: missing products, products unpublished in scope, overlapping pins with higher-priority rules (warning listing conflicts).

### 12.14 Settings › Search › Index status
- Table per alias: Channel, Locale, Live version, Documents, Lag (s), Pending tasks, Health, Last promoted, Building version progress bar (status, %, ETA). Actions: Reindex, Cancel build, Rollback (enabled within 24 h), Inspect document (enter product → JSON viewer).
- Admin index row. Engine health history sparkline (24 h). Banner when `reindex_required`.

### 12.15 Settings › Analytics
- General: reporting currency (warning: "Recomputes all history; takes up to N minutes"), week start, fiscal year start, include test orders, bundle revenue allocation, search attribution window, default comparison, report email domains, IP mode, forwarding consent requirement, low-stock days of cover.
- Data jobs: list of `analytics_job` (kind, range, status, progress, requested by, duration) with "New job" (backfill / recompute rollups / recompute inventory / refresh FX) and cancel/retry.
- Destinations: cards for GA4, Meta, TikTok (link to F24 connection setup; F22 renders the settings schema of §8.19: events checkboxes, purchase trigger, currency, channel scope, test event code); "Send test event" button; delivery stats (sent / skipped by consent / failed, last 24 h).
- Traffic sources: built-in classification table (read-only, §8.25) and merchant rules editor (ordered list, "Test with URL" box showing which source a sample landing URL gets); "Reclassify past sessions" job button.
- Attribution: default model, lookback days, explanation of each model with a worked example.
- Pages: query parameters to keep in page paths.
- Insights: on/off, sensitivity, per-metric mute list.
- Warehouse export: cards for BigQuery, Snowflake, Redshift, Databricks, S3/GCS/Azure Parquet (F24 setup); tables checklist, include-PII toggle with warning, schedule, backfill date; per-table sync status from `analytics.warehouse_export.status`; link to the published export schema.
- Session replay: cards for Microsoft Clarity, Hotjar, PostHog, FullStory, LogRocket (F24 setup), replay URL template preview.

### 12.16 Command palette (F25)
- F25 renders; F22 supplies `admin_search.query`. Results grouped (Orders, Customers, Products, …) with icons, keyboard navigation (↑↓, Enter opens, ⌘Enter opens in new tab), exact-match hits labeled "Exact".

### 12.17 Analytics › Behaviour
- Tabs: **Traffic** (`traffic_overview`, `campaigns`, new vs returning visitors), **Pages** (`top_pages`, `landing_pages`, `exit_pages`; path search; click a path → page detail with trend, sources of entrances, next pages), **Paths** (sankey of top paths from a chosen start page type, or "paths to purchase"; min-10-sessions note), **Devices** (`devices_browsers`, `sessions_by_country`), **Funnel** (existing `conversion_funnel` with breakdown by traffic source/device).
- Same header bar as §12.1. Every row has "View sessions" → sessions explorer pre-filtered.

### 12.18 Analytics › Customer insights
- Tabs: **RFM** (11 F19 groups as a grid sized by customers and coloured by revenue share; side table; row action "Open segment" / "Create journey for this group" → F19), **Repeat purchases** (time between purchases histogram, second-purchase-rate cohort heatmap, first-purchase drivers table), **Baskets** (bought together; product picker shows top companions with lift; "Create cross-sell relation" → F11), **Buy next** (product/category toggle; "Create journey: replenishment / next best product" → F19 recipe), **Browse vs buy** (leaky products with "Check price / images / stock" hints).
- Notice "RFM as of 2026-12-02 03:00" and links to metric definitions.

### 12.19 Analytics › Insights
- Feed of `analytics_insight` (newest first), filters kind/severity/channel/status. Card: headline (template text or AI wording with "AI-written" badge), mini chart observed vs expected band, top drivers with contribution bars, actions "Open report" (Q-1), "Mark seen", "Dismiss", "Mute this metric".
- Empty state: "Insights start after 28 days of data".

### 12.20 Sessions explorer & session detail
- Explorer: table of sessions (start, duration, source, landing page, pages, device, country, converted/order, customer if permitted) with the filters of `analytics.sessions.list`.
- Detail: timeline of the session's events (page path, product, cart, search query, checkout step, order), source and campaign block, device block, "Watch recording" (§8.31) when a replay connection exists, link to the person profile (F19) with `customers:read`.

---

## 13. Edge cases & failure modes

| # | Case | Behaviour |
|---|---|---|
| E-01 | Product scheduled to publish at 10:00 | Task with `not_before = published_at`; query-time filter `published_at <= now()` guarantees no early exposure even if indexed earlier (BR-F22-001). |
| E-02 | Product unpublished while the shopper paginates | Disappears on next page request; totals may shift; no error. |
| E-03 | Engine down | `products.search` → `SEARCH_UNAVAILABLE` (503, `Retry-After: 5`); `products.list` → DB fallback with `degraded: true`; `search.suggest` → empty with `partial: true`; admin palette → DB lookup by exact identifiers only. Events `search.index.degraded`. |
| E-04 | Indexing lag spike (bulk import of 200 000 products) | F23 bulk ops enqueue tasks with priority 7; storefront-visibility tasks (priority 1) are not starved (priority ordering); if pending > 50 000 the indexer switches the affected alias to a blue/green rebuild instead of incremental (cheaper). Lag shown in Index status. |
| E-05 | Attribute deleted that is used as a facet | Facet entry is kept but marked `invalid` in settings (dashboard warning), skipped at query time; rebuild triggered via settings_hash. |
| E-06 | Category/collection/brand deleted while a merch rule uses it as trigger; pinned product deleted | Trigger target deleted ⇒ rule deleted (FK `ON DELETE CASCADE`) and `search.merchandising_rule.deleted` emitted with `reason: target_deleted`. Deleted/unpublished products referenced in `actions` (pins, selectors) are removed from `actions` by a consumer of `product.deleted` (rule updated, `…updated` emitted); an active rule left without actions is paused. |
| E-07 | Shopper filters by an unknown facet key | `SEARCH_INVALID_FILTER` with `field: filters.<key>`; storefronts should read facet keys from the response. |
| E-08 | Price filter in a currency different from channel | Not possible: amounts are interpreted in channel currency; non-numeric ⇒ `SEARCH_INVALID_FILTER`. |
| E-09 | Query consisting only of stop words ("the") | Stop words kept (BR-F22-022). |
| E-10 | Query is an email or credit-card-like number | Searched normally; `query_raw` in the log is masked (emails → `***@domain`, ≥ 12-digit sequences → `#…#`) and never used for suggestions (BR-F22-028). |
| E-11 | Locale index still building after enabling a locale | Default-locale fallback with `locale_fallback: true` (BR-F22-004). |
| E-12 | Two redirects/merch rules conflict | Redirects: rejected at write (UNIQUE). Rules: priority order; dashboard shows conflict warning. |
| E-13 | Synonym creates explosion ("a" ⇔ 20 terms) | Single-character terms rejected; expansion capped at 50 terms per query (BR-F22-021). |
| E-14 | Refund issued 40 days after the order | Ledger row dated on refund day (transaction basis); order-date reports update the old day (incremental delta); `is_final` days still change → `computed_at` bumped; scheduled reports already sent are not resent. |
| E-15 | Order edited after placement adding a line | `edited` ledger rows on edit date; order fact totals updated; first-order flags unaffected. |
| E-16 | Order cancelled then refunded | Cancellation reverses sales; refund posts nothing to sales (reversible = 0) but counts in `refunds` money (§8.13). |
| E-17 | Exchange rate missing for a date | BR-F22-032; amounts in channel currency still available; reporting totals flagged. |
| E-18 | Store timezone changed | BR-F22-030 job; while running, queries use new timezone for range resolution and banner warns that history is being recomputed. |
| E-19 | Customer guest orders later create an account | Key changes from email hash to customer id: F14 links guest orders to the customer (`sales_order.customer_id` set, `order.updated`); F22 recompute_key for both keys so first-order flags remain correct. |
| E-20 | Customer erased (GDPR) | BR-F22-049; cohort counts unchanged (aggregates kept); customer dimension shows "Erased customer". |
| E-21 | Very large variant counts (2 000 variants) | Document truncated to 500 variants for nested matching (`variants_truncated`), product-level attribute aggregates complete; variant-level filter matching on truncated docs may miss → flagged `variant_match_approximate` for those hits. |
| E-22 | Product in a channel without any warehouse | availability = out_of_stock unless `track_inventory = false` on all variants. |
| E-23 | Report query over 3 years with hour dimension | Rejected `ANALYTICS_RANGE_TOO_LARGE` / `QUERY_TOO_EXPENSIVE`, suggestion "use export". |
| E-24 | Scheduled report recipient removed from org | Next run validates recipients; removed members dropped from the run (logged in run error as warning); if no valid recipients and no webhook → run `skipped`. |
| E-25 | Report schedule falls on DST gap (02:30 on spring-forward day) | Run at the next valid local time (03:00); on fall-back overlap run once at the first occurrence. |
| E-26 | Forwarding destination rejects with 400 (bad token) | Marked failed, F24 connection health → `error`, staff notification; no retries for 4xx except 429. |
| E-27 | Duplicate domain events (at-least-once) | Ledger idempotency (BR-F22-036); search tasks coalesce; forwarding dedupes by `event_id` per destination (7-day memory). |
| E-28 | Clock skew between storefront and server for tracked events | `occurred_at` older than 48 h or in future > 5 min → clamped to receipt time for session bucketing (F19 rule), flagged. |
| E-29 | Bot traffic floods search | BR-F22-027; rate limits; bot rows excluded from popularity/suggestions. |
| E-30 | External engine lacks nested / disjunctive support | Capability fallbacks (§8.5, BR-F22-010) with approximation flags. |
| E-31 | Environment cloned (F02) | Search settings, synonyms, redirects, merch rules, report definitions and schedules (disabled) are cloned; indexes are rebuilt in the target; analytics facts/logs are **not** cloned (rebuilt by backfill if orders are cloned). |
| E-32 | Channel currency changed (F05 forbids if orders exist; if allowed for empty channel) | Rebuild channel indexes; analytics unaffected (no orders). |

---

## 14. Non-functional requirements

| Area | Requirement |
|---|---|
| Storefront search latency | `products.search` / `products.list` p95 < 120 ms, p99 < 300 ms server-side at 24 hits with facets (built-in engine, ≤ 500 k docs per index); `search.suggest` p95 < 50 ms server-side |
| Admin search latency | p95 < 150 ms |
| Indexing consistency | BR-F22-005: p95 < 5 s, p99 < 30 s; full rebuild throughput ≥ 2 000 docs/s per alias |
| Throughput | ≥ 500 search req/s per environment sustained (plan Scale), burst 2 000 req/s; horizontal scaling of query nodes |
| Availability | Search 99.95 % monthly (storefront critical path); analytics API 99.9 % |
| Analytics query latency | Rollup-routed queries p95 < 800 ms for 1-year range; fact-table queries p95 < 5 s for 90-day range at 1 M orders |
| Event analytics store | Event → `analytics_event` p95 ≤ 2 min; behaviour/pages queries p95 < 2 s for 90 days at 10 M sessions; `analytics.paths` p95 < 5 s; ingest ≥ 5 000 events/s per region cluster; full rebuild of 13 months for 50 M events ≤ 6 h; tenant isolation by enforced row policy on `environment_id`, tested per release |
| Insights & exports | Daily insights ready by 06:30 store-local; warehouse export lag ≤ 2 h (hourly) / by 05:00 (daily) |
| Freshness | BR-F22-042 |
| Limits | 40 searchable fields, 30 facets, 10 000 synonyms/locale, 1 000 redirects, 500 merch rules, 20 pins/rule, 100 saved reports/user, 200 shared reports/env, 50 schedules/env, 12 widgets/request, analytics query limits BR-F22-047; indexed docs per environment by plan (Starter 50 k, Growth 500 k, Scale 5 M, Enterprise custom) → `PLAN_LIMIT_EXCEEDED` on index build when exceeded |
| Usage metering (F03) | Meters: `search_requests` (storefront search+list+suggest), `indexed_documents` (daily max), `analytics_export_rows` |
| Retention | `search_query_log` 395 d default (30–760); `analytics_daily_search` 25 months; ledger/order facts: lifetime of orders; daily rollups: indefinite; `analytics_daily_inventory` 400 d daily + month-ends 5 y; `report_schedule_run` 180 d; retired indexes 24 h |
| Security | Index per environment (T-1); admin index filtered in-engine (BR-F22-025); storefront docs exclude private data (BR-F22-002); webhook secrets in KMS (`secret_ref`); signed export links ≤ 7 d; scheduled report recipients restricted (BR-F22-045); MCP PII redaction default |
| Privacy | IP truncation /24 (v4) /48 (v6) or drop; no raw IP/UA persisted by F22; consent-gated personalization (BR-F22-024), tracking projection (§10.1), forwarding (§8.19); erasure SLA 72 h (BR-F22-049) |
| Observability | Metrics: `search_latency_ms{op,engine}`, `search_index_lag_seconds{alias}`, `search_pending_tasks`, `search_zero_result_ratio`, `search_log_dropped_total`, `analytics_ingest_lag_seconds{consumer}`, `analytics_reconcile_mismatch_total{table}`, `analytics_query_ms{dataset,source}`, `forwarding_events_total{dest,status}`; traces across query pipeline steps |
| Data integrity | Nightly reconciliation (§8.21); weekly index drift check (§8.9); rollups deterministic (BR-F22-050) |
| Internationalization | Analyzer coverage §8.2; labels of facets/metrics translatable [T]; numbers/dates formatted by user locale in dashboard; CSV exports use `.` decimal and ISO dates, XLSX typed cells |
| Accessibility | Charts have table equivalents and ARIA descriptions; color-blind-safe palettes; keyboard reorder in drag lists |

---

## 15. Acceptance criteria

**Search**

- **AC-F22-01** Given a product published in channel PL at 10:00 tomorrow, when it is indexed today, then `products.search` in PL does not return it before 10:00 and returns it within 5 s after 10:00.
- **AC-F22-02** Given locale `pl` with analyzer `polish_morfologik` and product "Łóżko drewniane", when searching "lozko", then the product is in the top 3 results.
- **AC-F22-03** Given typo tolerance defaults, when searching "sneakrs" (1 typo, length 7), then products named "Sneakers" are returned; when searching the SKU "TSH-BLK-N" (typo of TSH-BLK-M), then no identifier match occurs.
- **AC-F22-04** Given a variant with GTIN 5901234123457, when searching "5901234123457", then its product is at position 1 with `match_type = exact_identifier` and the variant in `matched_variants`.
- **AC-F22-05** Given facet `color` multi-select and filter color=red, when the response is returned, then `color` facet counts are computed without the color filter (blue shows count > 0) while `brand` counts reflect the red filter.
- **AC-F22-06** Given variant-level facets size and color and a product whose variants are (red, S) and (blue, M), when filtering size=M & color=red, then the product is NOT returned (built-in engine).
- **AC-F22-07** Given a price range filter `{min: "100", max: "200"}` in PLN channel, then only products whose discounted min price within matching variants is in [100, 200] are returned and `price` facet stats ignore the price filter.
- **AC-F22-08** Given `max_result_window = 1000`, when requesting page 42 with per_page 24, then `SEARCH_RESULT_WINDOW_EXCEEDED`.
- **AC-F22-09** Given an equivalent synonym set {sofa, couch} (en), when searching "couch", then products containing only "sofa" are returned, without reindexing, within 60 s of creating the synonym.
- **AC-F22-10** Given a one-way synonym kanapa → sofa (pl), when searching "sofa" in pl, then products containing only "kanapa" are not matched by synonym expansion.
- **AC-F22-11** Given an active redirect "returns" → page, when searching "Returns " (trailing space, capitalized), then the response has `redirect.url` and no hits, and the redirect's `hit_count` increments within 5 min.
- **AC-F22-12** Given a live merch rule for query "summer dress" pinning product X at position 1 and hiding tag `winter`, when searching "summer dress", then X is first, no product tagged `winter` appears, and facet counts exclude hidden products.
- **AC-F22-13** Given the same rule with `starts_at` tomorrow, when searching today, then the rule is not applied; the preview "at tomorrow" shows it applied.
- **AC-F22-14** Given a pinned product that does not match the shopper's active brand filter, then it is not shown.
- **AC-F22-15** Given `out_of_stock = demote` (0.5) and two equally relevant products, one out of stock, then the in-stock one ranks higher; with `hide`, the out-of-stock one is absent and facet counts exclude it.
- **AC-F22-16** Given zero results for "sneekers" and did-you-mean on, when searching, then the response has `corrected_query = "sneakers"`, non-empty hits, `fallback_used = corrected` in the log, and `is_zero_result = true` in the log.
- **AC-F22-17** Given suggestions config, when calling `search.suggest` with "sn", then popular queries with ≥ 3 searches from ≥ 3 sessions and > 0 results are returned, and queries containing an email are never suggested.
- **AC-F22-18** Given a settings change adding an attribute facet source, then `reindex_required = true`, a new index version builds, the old version keeps serving, and after promotion `search.index.promoted` is emitted and rollback is available for 24 h.
- **AC-F22-19** Given a running build, when a product is updated after `watermark_at`, then the new version contains the update at promotion.
- **AC-F22-20** Given `variant.price_changed` for a product, then the new price is filterable/sortable in search within 5 s p95 (measured over 1 000 changes).
- **AC-F22-21** Given an environment switched to an F24 Algolia connection, when the new index is promoted, then the same Storefront request returns the same response schema, and engine-specific capability gaps are flagged.
- **AC-F22-22** Given a support agent restricted to channel DE, when searching "#1042" (an order of channel PL), then no result is returned; searching an email of a customer returns the customer (customers are not channel-bound) if they have `customers:read`.
- **AC-F22-23** Given a shopper without analytics consent, when searching, then the log row has NULL visitor/customer/session ids, no personalization is applied, and no `search_performed` tracked event is written.
- **AC-F22-24** Given a click event with `query_id` and an order containing the clicked product within 24 h in the same session, then the log row has `attributed_order_id`, and `analytics_daily_search.orders` and `revenue_rc` increase.

**Analytics**

- **AC-F22-25** Given an order (PLN channel, gross-price mode) with 2 lines (undiscounted net 100.00 × 1 and 50.00 × 2), a 10 % order voucher, shipping net 12.20, VAT 23 %, then the ledger has: gross_sales 200.00, discounts 20.00, net_sales 180.00, shipping 12.20, taxes 44.21 (41.40 + 2.81), total_sales 236.41, units 3, and `analytics_daily_sales` for the store-local day matches.
- **AC-F22-26** Given that order is fully refunded 10 days later, then on the refund day returns = 180.00, shipping = −12.20, taxes = −44.21; transaction-basis net_sales for the order day stays 180.00, order-date-basis net_sales for the order day becomes 0, and the reporting-currency total for the order nets to exactly 0.
- **AC-F22-27** Given store timezone Europe/Warsaw and an order at 2026-11-30T23:30:00Z, then it is counted on 2026-12-01.
- **AC-F22-28** Given reporting currency EUR, a PLN order on 2026-11-30, and only an EUR→PLN rate 4.3000 effective 2026-11-28, then `fx_rate = 0.2325581395` (inverse), `fx_rate_date = 2026-11-28`, `fx_status = ok`; with no rate at all, `fx_status = missing` and the order appears in `fx_missing_orders`.
- **AC-F22-29** Given customer A's first order on 3 Nov and second on 20 Nov, then the 3 Nov order has `is_first_order = true`, the 20 Nov order `false`, cohort_month 2026-11-01, and for November returning_customer_rate counts A as returning.
- **AC-F22-30** Given A's first order is cancelled, then recompute_key makes the 20 Nov order the first order within 5 min.
- **AC-F22-31** Given a gift card product sold for 100.00, then gross/net sales, AOV and units exclude it and `gift_card_sales` = 100.00; given an order paid partially by gift card, net_sales is unaffected by the tender.
- **AC-F22-32** Given 1 000 sessions on a day with 25 converted, then conversion_rate = 2.50 % and the funnel shows monotone counts per step definition.
- **AC-F22-33** Given an `analytics.query` with dataset `sales`, dims `[date.day]`, measures `[net_sales, aov]`, range last 30 days with previous_period comparison, then the response has 30 rows, comparison rows aligned by ordinal day, totals where aov = (Σ gross − Σ discounts)/Σ orders (not an average of daily AOVs), and `meta.source = analytics_daily_sales`.
- **AC-F22-34** Given a staff user restricted to channel PL without `products:read_cost`, when requesting `gross_profit`, then `PERMISSION_DENIED (field measures[0])`, and an unrestricted "all channels" request returns only PL data.
- **AC-F22-35** Given an MCP `analytics_query` with dimension `customer` by a user with `customers:read` and no `include_pii`, then rows show customer public ids only, at most 1 000 rows, and the call is logged in `mcp_tool_call`.
- **AC-F22-36** Given a weekly schedule Monday 08:00 Europe/Warsaw with recipient `cfo@external.com` not in allowed domains, then create fails with `REPORT_RECIPIENT_NOT_ALLOWED`; with an allowed recipient, at 08:00 local a run is created, an F23 export produced, an email sent via F19, and `report.schedule.run_completed` emitted with status delivered.
- **AC-F22-37** Given the schedule's run-as user loses `reports:read`, then the next run is `skipped` and the schedule disabled with a staff notification.
- **AC-F22-38** Given nightly reconciliation, when an incremental delta was lost, then D−1 rows are rebuilt from facts and the mismatch metric increments; repeated rebuilds produce identical rows.
- **AC-F22-39** Given a GA4 destination with events [purchase] and an order whose converting session had `consent.analytics = true`, then one GA4 `purchase` with `transaction_id` = order number and the session's `ga_client_id` is sent; with `consent.analytics = false`, nothing is sent and the skip is counted.
- **AC-F22-40** Given a Meta CAPI destination, then the Purchase event has `event_id = "ord_<id>"`, hashed email, IP/UA only if marketing consent is granted, and no IP/UA is persisted in F22 tables.
- **AC-F22-41** Given Q3 OSS report for a PL-established store selling B2C to DE (19 %) and FR (20 %) in PLN, then rows per member state & rate are produced in EUR using the ECB rate of 30 Sep, B2B reverse-charge orders and PL-taxed orders excluded, and a Q2 order refunded in Q3 shows as a correction for Q2.
- **AC-F22-42** Given gift cards issued 500.00 and used 120.00, one expired with 30.00 remaining before as-of date, then liability = 500 − 120 − 30 = 350.00 (assuming no other cards).
- **AC-F22-43** Given `analytics.widget_data` with `kpi_net_sales` for today vs same weekday last week, then data includes value, comparison value, delta %, ≤ 24 hourly sparkline points, and freshness ≤ 60 s behind the latest order.
- **AC-F22-44** Given a customer erasure request completed in F14, then within 72 h all F22 rows of the customer have NULL identifiers and the aggregates for affected days are unchanged.
- **AC-F22-45** Given a variant out of stock from 10:00 to 16:00 in channel PL, then `analytics_daily_product.out_of_stock_minutes = 360` for that day and `stockout_days` = 0.25.
- **AC-F22-46** Given an inventory snapshot for a stock with on_hand 30 from receipts of 20 units (10 days ago) and 50 units (60 days ago), then FIFO aging assigns 20 units age 10 and 10 units age 60, oldest_unit_age_days = 60, weighted_age = 26.67.

**Behaviour & customer insights**
- **AC-F22-47** Given a visitor whose first event has `gclid` and `utm_medium = cpc`, then the session's `traffic_source = paid_search`; a later event in the same session with `utm_source = newsletter` starts a new session classified `email`.
- **AC-F22-48** Given a merchant rule `{source_key: "influencers", when: {utm_source: ["ig_creator"]}}`, then sessions with that UTM are classified `influencers`, not `organic_social`.
- **AC-F22-49** Given an event without `session_id` 10 min after the person's last event, then it joins that session; 40 min after, it opens a new `srv_` session.
- **AC-F22-50** Given an event whose analytics consent is denied, then no `analytics_event` row exists; a denied-consent `order.created` projection is stored without `person_key` and still counts in net sales.
- **AC-F22-51** Given page paths `/products/blue-suit?utm_source=x&color=navy` and `/products/blue-suit/` with allow-list `[color]`, then both normalize to `/products/blue-suit?color=navy` and `/products/blue-suit` respectively; a path containing `anna@example.com` is stored with `:redacted`.
- **AC-F22-52** Given an order with touches organic_search (day −10), email (day −3), direct (day 0), then weights are: last_touch direct 1; last_non_direct email 1; first_touch organic 1; linear ⅓ each; position_based 0.4 / 0.2 / 0.4; and Σ credited revenue over sources equals the order's net sales for every model.
- **AC-F22-53** Given 1 000 sessions landing on `/sale` of which 600 bounce and 30 convert with total net sales 3 000 EUR, then `landing_pages` shows entrances 1 000, bounce rate 60 %, page conversion 3 % (if no other sessions viewed it) and page value 3.00 EUR.
- **AC-F22-54** Given a path followed by 9 sessions, then it does not appear in `analytics.paths` results.
- **AC-F22-55** Given a customer with orders on Jan 1, Jan 31 and Mar 2, then `days_since_previous_order` is NULL, 30 and 30, and the customer counts in `second_purchase_rate_30` for the January cohort.
- **AC-F22-56** Given conversion rate on Tuesday 1.6 % against 8 previous Tuesdays with median 2.4 % and MAD-based spread 0.2 pp, at sensitivity `normal`, then an anomaly insight (z = −4, critical) is created with drivers ranked by contribution, and `analytics.insight.created` is emitted once.
- **AC-F22-57** Given a BigQuery export with `include_pii = false`, then the `customers` table has no email/name/phone columns; after a customer erasure, their rows are deleted at the destination within 72 h.
- **AC-F22-58** Given an active Microsoft Clarity connection with template `https://clarity.microsoft.com/…/{session_id}`, then the session detail shows a "Watch recording" link with that session id and the platform sends no customer email to Clarity.

---

> **B1A.1 as built (2026-12-17), ahead of F22.13/F22.14.** The best-selling sorts need sales, so a first part of the ledger and the product rollup exists: `analytics_sales_ledger` (§5.2.3 without the `*_rc` twins, `fx_rate`, tax, customer and category dimensions, and not yet partitioned) and `analytics_daily_product` (§5.2.5 without the `*_rc` twins). The worker consumer `analytics` (`apps/worker/src/consumers/analytics.ts`) posts `order.created` as one `placed` row per product line and `order.cancelled` as a `cancelled` row for the cancelled units (signed quantity, `returns` = the net value removed), each on the store-local date of the event, and adds each new ledger row to the daily product row (orders_count, units_sold, gross_sales, discounts, returns, net_sales). The unique `(environment_id, source_event_id, line, kind)` index makes a redelivered event a no-op. Test events (`is_test`) are not posted. Other modules read best sellers only through `unitsSoldSql` (`apps/api/src/analytics/sales-rank.ts`). Still to come in F22.13/14: edits, returns and refunds, FX, the order fact, the incremental aggregator and reconciliation jobs.

> **B1A.2 as built (2026-12-17), DB fallback ahead of F22.6.** `storefront_product.facets` (the F06 DB facets, §8.12.4) returns the system facets of the default settings above, `price` (range over the lowest shown price of each product, `coalesce(discounted_price_min, price_min)`, in channel currency decimal amounts with `nice_buckets`, last bucket inclusive), `on_sale` and `in_stock` (booleans), when `facets` names them; their `attribute` is null. Each is disjunctive: it leaves out its own filter (`filter.price`, `filter.on_sale`, and the new `filter.in_stock`) and applies every other one. `in_stock` means what `storefront_product.list` reads (a variant that can be bought now) until the F22 document carries F10 availability. Without `facets` the output is the attribute facets alone, as before, so existing clients see no change.

> **B1A.10 as built (2026-12-17), the database fallback of `search.suggest` (§8.8, §9.1.4) ahead of the F22 index.** `GET /search/suggest` (storefront, publishable key; MCP excluded like the other storefront reads) takes `q` (1–100 characters), `channel`, `locale`, `sections` (a list, or in a GET query comma-separated text or JSON array text, B1A.21) and `limits` (an object, or JSON text in a GET query; each at most 10, defaults categories 3, brands 3, products 6; a bad value is INVALID on `limits`). Every section comes from the owner's storefront operation run in-process, never from its tables: categories from `storefront_category.tree` (`with_counts`), matched in memory on a word prefix or substring of the name with case and accents folded, ordered by the cached product count (BR-F08-60) and returned with their name path; brands from `storefront_brand.list` (`search`); products from `storefront_product.list` (`search`, relevance order). Brand and product search now ignore accents through Postgres `unaccent` ("coko" finds "Čoko…"); product search keeps its trigram typo tolerance. `queries` and `links` are always empty and `partial` false until the query log (F22.10) and redirects (F22.1); keystrokes are not logged (§9.1.4).

> **F22.1 as built (2026-12-17, migration `0096_storefront_features`).** Tables `search_settings`, `search_synonym` (`syn_`), `search_redirect` (`srd_`), `search_merchandising_rule` (`smr_`) as §5.1.0–5.1.4; a channel row has no `engine` (only the default row does) and no `query_log`. Admin operations: `search_settings.get`/`.update`/`.reset_channel_override`, `search_synonym.list`/`.get`/`.create`/`.update`/`.delete`/`.bulk_import`, `search_redirect.list`/`.get`/`.create`/`.update`/`.delete`, and every §9.2.2 rule operation; all are MCP tools. `get` before anything is saved answers the built-in defaults with `version` 0. Sections merge whole (built-in ← default row ← channel row); `overrides` says which sections the requested row sets. `settings_hash` is sha256 of the searchable field set (field, attribute, mode), the facet source set (source, attribute, variant level) and the analyzer overrides; a change of it sets `reindex_required` (BR-F22-006), on the default row also for every channel row whose merged hash changes. The rebuild itself, `apply_now` and `reindex_scheduled_at` (null until then) come with F22.3; `set_engine` with F22.12, `search_synonym.export` and imports over 1 000 rows with F23, `search.preview` with F22.7. Over the BR-F22-007 limits (40 fields, 30 facets, 10 variant-level), 10 000 synonyms per locale, 1 000 redirects and 500 non-archived rules is `SEARCH_SETTINGS_LIMIT` (422); `MERCH_RULE_INVALID_TARGET` is 422. BR-F22-008 checks the attribute input type of a searchable field and `filterable_in_storefront` of a facet; "assigned to at least one product type" waits for an F06 port. Terms, redirect queries and rule queries are stored through `normalize_query` (NFKC, lowercase, whitespace collapsed, punctuation and symbols stripped at both ends); a synonym term has at most 5 tokens and 100 characters. Synonym UNIQUE compares term sets ignoring order within one locale (null = all locales). A bulk import emits only `search.synonym.bulk_imported` (no per-row events) and `replace_locale` deletes the imported locales' sets first. BR-F22-020 overlap is checked between enabled redirects sharing any normalized query whose channel and locale scopes intersect (empty = all), whatever their match type. Rule targets, pins and selector ids are checked through ports with adapters in the owners' folders (`*/search-links.ts`); segment ids are accepted unchecked until F15 segments exist. Pins not published in any of the rule's channels (any channel when none) are `warnings` on a draft or paused rule and `MERCH_RULE_INVALID_TARGET` on activate and on editing an active rule. An archived rule cannot be edited (STATE_TRANSITION) and `restore` re-checks the name and the 500 limit; `delete` takes only draft and archived rules. `stats_30d` and `match_count_30d` stay 0 until the query log (F22.10).

> **F22.2 as built (2026-12-17, migration `0096_storefront_features`).** The §8.12 contract is `SearchEngine` in `apps/api/src/search/engine/contract.ts` (method names in camelCase, plus `resolveAlias`); the built-in engine is `PostgresSearchEngine` (04 §9: Postgres full text and `pg_trgm`), storing engine-internal rows in `search_engine_index`, `search_engine_alias` and `search_engine_document` (environment-scoped by RLS, so index names never cross environments, T-1). A document keeps a weighted `tsvector` of its folded searchable fields (weights 8–10 → A, 5–7 → B, 2–4 → C, 1 → D), an unfolded one for the 1.2× exact factor, a folded autocomplete text for trigram typo tolerance and prefixes, and its identifier forms. Analyzers map to Postgres configurations (`english`, `german`, `french`, `spanish`, `italian`, `dutch`, `portuguese` and the other Snowball languages); `polish_morfologik`, `polish_stempel`, `czech`, `german_decompound`'s decompounding, `slovak` and `ukrainian` have no Postgres stemmer and run as `standard_folding` (folding only) until an extension or connector provides them. Folding (accents off, ł→l, đ→d, ß→ss) is done the same way for documents and queries. Typo tolerance is trigram word similarity on the autocomplete fields (≥ 0.5 from `min_word_length_one_typo`, ≥ 0.4 from `min_word_length_two_typos`, never for tokens with digits); the last token also matches as a prefix. The filter AST compiles to one SQL/JSON path predicate with bound variables (lax mode unwraps arrays; `nested` keeps its conditions on one element, so `nested_variants = true`, and the matching variant ids are returned). Facets run disjunctively in one statement (terms, boolean, range stats); range buckets (`auto` = §8.5 nice buckets, or fixed `between`/`at_least`) take a second statement. Synonyms are expanded per token from the request, else from the index settings (one level). Highlights mark the name only. Engine choice per environment (`engine_for`) returns the built-in engine until F22.12; the conformance suite is `apps/api/test/search-engine/conformance.ts`.

> **F22.3 as built (2026-12-17, migration `0096_storefront_features`).** Table `search_index` (`sxi_`) as §5.1.6, except that the index version is the column `index_version` (`version` is the standard optimistic-lock column) and the bulk-load position is kept in `build_cursor`; `failed_at` records when a build failed (for the 7-day cleanup). Unique indexes: one live version per (environment, kind, channel, locale) (BR-F22-003) and one build in progress per alias. The §8.1 projection reads through ports with adapters in the owners' folders (`products`, `categories`, `brands` (brands and public tags), `collections`, `attributes` `search-documents.ts`, availability from the F10 engine); prices are minor units of the channel currency; `popularity`, `units_30d` and `views_30d` are 0 until F22.9/F22.10, and `thumbnail` is not projected yet (the storefront hydrates images, F22.5). Builds run on the worker's `search.index_tick` (every 10 s; every 30th tick it also starts the missing channel × locale indexes, BR-F22-004): building in batches of 500 → catching_up (nothing to replay until F22.4 adds `search_index_task`) → validating (count deviation ≤ 0.5 %; the probe-query check waits for F22.10's popular queries) → live with an atomic alias swap; the previous live version is retired and deleted 24 h later, failed builds 7 days later. Settings changes with `reindex_required` start `settings_change` builds after 10 min. Operations: `search_index.list` (one entry per alias with live, building and rollback versions; `lag_seconds`/`pending_tasks` are 0 until F22.4), `.get`, `.reindex`, `.cancel_build`, `.rollback`, `.document`; `search_index.reindex_entities` comes with F22.4 and the admin index with F22.11. `SEARCH_REINDEX_IN_PROGRESS` and `SEARCH_ROLLBACK_UNAVAILABLE` are 409. Plan limit: an F03 maximum of indexed products per channel (none until F03 provides it) gives PLAN_LIMIT_EXCEEDED.

> **F22.4 as built (2026-12-17, migration `0096_storefront_features`).** Table `search_index_task` as §5.1.7 (`entity_type` also takes `variant` and `channel`; `source_event_id` carries the event id without a foreign key, because `domain_event` is partitioned). The worker's `search_indexer` consumer maps the §8.11 events to tasks (ids only). Deviations: `review.published` → `product.rating_summary_updated`, since the summary is recomputed after the review; `variant.*` and stock events queue the variant and the processor resolves its product; category events fan out only when `changes` touch name, slug, path, parent, translations, facet_config or visibility; `collection.products_changed` queues its listed members and fans out only when `truncated`. The API processes due tasks on the worker's `search.index_tasks` job (every second): claim up to 200 with a 60 s lease, coalesce per product, re-read and write live plus every version being built (dual write). Every operation is applied as a full re-projection; the partial updates of §8.11 are an optimisation left for an external engine. Failure backoff is 2^attempts s (at most 15 min); after 10 attempts a task is parked (`not_before = infinity`) and `search.index.degraded` is emitted. `search_index.reindex_entities` or any new event for the entity revives it. A publication or end of listing ahead becomes a task due at that time (AC-F22-01). While a version bulk loads, the products written meanwhile are recorded as replay rows (`locked_until = infinity`); in `catching_up` the build projects them again and waits up to 60 s for due tasks (AC-F22-19). The weekly `search.index_drift` job compares 1 % of each live index with a fresh projection and queues upserts (priority 7). `search_index.list` reports `pending_tasks` and `lag_seconds` per alias. The `promotion.started/ended` safety net waits for F13's `promotion.resolve_products`; `product.discounted_prices_recalculated` covers promotion prices. Admin index tasks come with F22.11.

> **F22.5 as built (2026-12-17).** `products.search` is GET `/search/products` and `products.list` is GET `/search/browse` on the Storefront API (publishable key; not MCP tools until F22.11's agent surface). `filters` and `facets` take an object/list or, in a GET query, JSON text (`facets` also a comma-separated list). The pipeline follows §8.3: redirects first (exact, then phrase; the hit is counted synchronously in `hit_count` / `last_hit_at`; a target not visible in the channel is skipped), live rules per BR-F22-016 (rules with `segment_ids` never match until F15 segments exist; matched rules get `last_matched_at`), the exact identifier lookup for single-word queries of 3+ characters, default stop words per language (bs/hr/sr, en, de, pl, cs) adjusted by `stop_words`, synonyms of the request locale or without locale (depth 1, at most 50 expansions). Ranking: `demote` multiplies out-of-stock scores by `out_of_stock_factor` under relevance and sorts them after in-stock products under other sorts; `bottom` always sorts them last; `hide` filters them before facets (AC-F22-15). `in_stock` is now a sortable index field. Pins and the identifier hit are placed after a query from position 1 (pins within 100) and must pass the shopper's filters; `total` adds the pinned products the text did not match. Pages: `page × per_page ≤ max_result_window` else `SEARCH_RESULT_WINDOW_EXCEEDED`; `after` encodes offset, index version and a hash of query, filters and sort. No live index for the channel (nor its default locale, `flags.locale_fallback`): `products.search` answers `SEARCH_UNAVAILABLE` (503, `Retry-After: 5`), `products.list` the owners' database listing with `flags.degraded` and no facets. Browse contexts resolve through `storefront_category.get` / `storefront_collection.get` / `storefront_brand.get` (NOT_FOUND when not visible); a category's `facets.hidden` keys are left out. Facet labels come from the owners' adapters (brands, tags, categories, collections, attribute values with swatches). Deviations: `active_filters[].label` is `"<facet label or key>: <value labels>"`; hierarchical category facets are flat counts over `categories.path_ids`; `new_arrival` facets filter but are not counted; `rating` sorts by average then count (no Bayesian mean yet); `featured` is relevance with `search_boost`, popularity and publication date (collection positions wait for per-collection sort support); `thumbnail` stays null until F22.3's media projection; zero-result handling (§8.7), personalization, the `search.rerank_results` hook, `fields`, `debug`, the query log and `search_performed` projection come with F22.6–F22.10. The built-in engine's facet statement now names its union columns and counts array values per element (a boolean or range facet listed first, or `categories.path_ids`, returned wrong counts before).

> **F22.6 as built, part 1 (`products.facets`, §9.1.3).** GET `/search/facets` on the Storefront API (publishable key): `channel`, `locale`, `filters`, `facets`, and either `q` or one browse context (`category` / `collection` / `brand`, `include_subcategories`); both `q` and a context is `INVALID` (`q`). It plans the same request as `products.search` / `products.list` (filters, hidden facets of the category, disjunctive counts) and answers `{ total, facets, active_filters }` without hits. With `q` there is no search redirect and no zero-result handling (live rules apply as in the search); without a live index a search answers `SEARCH_UNAVAILABLE` and a browse answers the degraded listing's empty facets. Not logged. Hierarchical category facets came with part 3, the F08 `facet_config` with part 2.

> **F22.6 as built, part 2 (shop facets, discount sort).** (1) Sort `discount` (S-3, §8.4) over the new document field `discount_percent` (§5.1.1); `DOCUMENT_SCHEMA_VERSION` is 2, so the schema hash changes and every channel needs a reindex (`search_index.reindex`) before the sort works: on an index built before it the engine cannot sort by the field, so `products.search` answers `SEARCH_UNAVAILABLE` and `products.list` the degraded listing for that sort only. Stored `sort_options.enabled` lists keep what they hold; the default list and new channels enable it. (2) Every facet carries `attribute_slug` (the attribute's slug for an attribute facet, else null) and each term value of an attribute facet its value `slug` (null for other sources), so a storefront can build the same URLs as `storefront_product.facets`. A filter on an attribute term facet takes value ids (`atv_…`) or value slugs (current or previous, resolved through F06); `active_filters` and `selected` then speak in ids. (3) Browsing a category, the attribute facets of its effective F08 `facet_config` (§5.1.0.a, as `storefront_category.get` returns it, so only attributes visible and filterable in the storefront) are offered besides `search_settings.facets`: an entry whose attribute already has a settings facet is skipped, an entry naming its attribute by slug rather than `atr_…` id is skipped, the others become facets keyed by the attribute slug (a key a settings facet already uses is skipped), `range_slider` / `range_buckets` a range facet over `attributes.<slug>.numeric`, every other display a multi-select term facet (`swatch` keeps `swatch`), `label_override[locale]` the label, `max_visible_values` the value count. Filters take these keys in that category's browse and `products.facets`. Non-attribute entries of the category configuration still use the settings facets. The built-in engine's document paths now accept hyphens in a segment (attribute slugs such as `screen-size`); an attribute facet on such a slug failed the whole request (and browse fell back to the degraded listing) before.

> **F22.6 as built, part 3 (category tree).** A category facet with `hierarchical` (the default settings' one) answers its values as a tree in reading order: a parent before its children, siblings by count (or `sort`), at most `max_values` per parent, a selected branch always. Each value has `parent` (the listed parent category, null at the top) and `depth` (0 at the top); other facets have neither. The top level is always listed; children appear below a selected category and below the ancestors of a selected one. Browsing a category, the tree starts at its children and other branches are left out. A hidden category is not listed and its children move to the nearest listed ancestor. A storefront that ignores `parent` and `depth` still has a correct list. The built-in engine counts at most 200 categories, the largest first.

> **F22.8 as built, part 1 (zero results, §8.7).** `products.search` with a non-empty query that finds nothing retries with any word instead of all (`relax_operator`, more than one word; typos allowed up to two edits from `min_word_length_one_typo`). With fewer than 3 results and `did_you_mean` on, each word of 3+ letters without digits that is not itself a word of the index is replaced by a close word of the index's autocomplete fields (names, brands, categories): same first letter, length ratio 0.7–1.4, edit distance ≤ `max_edit_distance`, best `freq / (1 + distance²)` (engine method `similarTerms`, `pg_trgm` candidates). With 0 results the corrected query is searched and answered with `query.corrected` (AC-F22-16); with results, or when the corrected query finds nothing either, it is only `query.did_you_mean`. Still 0: `fallback` is `{ type: 'popular_in_channel', items }`, the browse list of the channel with the shopper's filters, `best_selling` when that sort is enabled (else the browse default), `fallback_limit` items; `total` and `hits` stay empty.
>
> **F22.8 as built, part 2 (popular queries, terms of several words).** (1) A query with a word the index does not know is first compared as a whole with the channel's popular queries (the list of `search.suggest`: 30 days, `suggestions.min_query_frequency_30d`, 3 sessions, with results, blocklist and personal data left out): same first letter, length ratio 0.7–1.4, edit distance ≤ `max_edit_distance`, best `searches / (1 + distance²)`. Only without one do the word corrections of part 1 apply, because a popular query is a phrase that found products. A query whose words are all in the index gets no suggestion. (2) A synonym term of several words (§5.1.2, at most 5) now matches as a run of the query's words, both without stop words, the longest run first; before, only single words were compared and such a set never applied. The run's own words still match in any order, its synonyms as phrases. (3) `fallback: suggested_category`: the visible category whose name the query covers best (words equal, one edit apart, or with a common start of at least 4 letters and 70 %; then the category with more products) gives its best sellers with the shopper's filters, and `fallback.category` names it; the log row has `fallback_used: category`. When no category is close, or it has nothing left, the channel's best sellers answer.

> **F22.7 as built (merchandising and preview, §8.6, §9.2.1).** No migration: the rule table and its CRUD, events, audit and permissions came with F22.1. Rule evaluation lives in `apps/api/src/search/merchandising.ts` and is shared by `products.search`, `products.list`, `products.facets` and the preview: live = active and inside `starts_at`/`ends_at` at the evaluation time; channel, locale, segment and trigger matched; priority, then creation, then id; up to and including the first `stop_processing` rule (BR-F22-016). Segments: a rule with `segment_ids` applies when the person is in one of them; the storefront asks the segment port for the signed-in customer's segments (`X-Customer-Token`; such an answer is never shared-cached), and the port answers none until F19 builds `segment.is_member` (91 rule 3), so segment rules apply only in a preview with `as_segment_ids`. `merch_mult` (the product of matching boost and bury factors) is clamped to [0.01, 10] in the engine (§8.4); the availability multiplier is not part of it. Pins pass the shopper's filters, visibility and hides but not the browse context: a pinned product outside the category, collection or brand of a `products.list` is inserted like a pin that does not match the text, and counts in `total`. `search.preview` is POST `/search/preview` (Admin, `search_settings:read`, MCP tool `search_preview`): `q` previews a search, `category` / `collection` / `brand` or no `q` a browse (both is `INVALID` on `q`); `as_channel` / `as_locale` pick the channel as the storefront would; `at` moves the evaluation time for schedules and publication; `draft_rule` is validated as `search_merchandising_rule.create` validates (errors name `draft_rule.…`), treated as active, and with `id` replaces that saved rule (its name and creation time); `as_customer_id` resolves segments through the port. The output is the storefront output plus `at`, `rules` (the applied rules in order, `rule_id` null for a draft without id), `query` (null in browse) and `context` (null in search), and each hit's `explain` (null with `explain: false`): `text_score` (the engine's text score, 1 in browse), `text_norm` (over the highest text score of the result), `merch_mult` (1 under non-relevance sorts), `personal` (0 until personalization), `avail_mult`, `popularity` (the document's), `final_score` (the engine's ranking score), `applied_rules[] {rule_id, name, draft, action: pin|boost|bury, factor}`, `matched_fields[]` (searchable fields whose folded text matches a query term; typo matches are not listed). A preview moves no counters (`last_matched_at`, redirect `hit_count`) and is not logged until F22.10. `boost_tags` (keyword, filterable) holds `<smr_id>:boost:<i>` / `<smr_id>:bury:<i>` for every boost and bury selector of an active, not ended, category-triggered rule the document matches in its channel and locale; the projection computes them, and the nightly `search.boost_tags` job re-projects every eligible product of the channels with a live index when such rules were active or any category rule changed in the last 25 h. With an engine whose `query_time_boosts` is false, a category rule's boosts and buries are sent as `boost_tags` terms instead of selectors. Not built: E-06's `product.deleted` consumer that removes deleted products from rule actions, the staff channel restriction on preview channels, `stats_30d` / `match_count_30d` (F22.10), personalization in `explain` (F22.9).

> **F22.10 as built, part 1 (query log, daily search rollup, popular queries in suggestions).** Migration `0121_search_query_log`.
>
> - **Tables.** `search_query_log` follows §5.1.5 and is partitioned monthly by `created_at`. `create_search_query_log_partition(month)` makes a partition with its own RLS policy, and the worker keeps twelve months ahead. Differences from §5.1.5:
>   - `query_id` is the public `sq_` form of `id`;
>   - `visitor_id`, `customer_id`, `redirect_id`, `index_id` and `attributed_order_id` have no foreign keys, because a log must outlive what it names (erasure nulls them, BR-F22-049). `visitor_id` is text (≤ 100), the storefront's visitor id;
>   - `context_type` and `context_id` name the browsed category, collection or brand.
>
>   `analytics_daily_search` follows §5.2.8.
> - **What is logged.** `products.search` (source `search`) and `products.list` (source `browse`, sampled by `query_log.browse_sample_rate`, off with `log_browse: false`) write one row per answer after the response is built, outside the request's transaction (BR-F22-026):
>   - a bounded in-memory queue with at most 1 000 waiting rows; beyond that rows are dropped and counted;
>   - a failed write is logged and never reaches the shopper;
>   - admin previews (`search_preview`), `products.facets` and suggestions (keystrokes) are not logged.
> - **Row contents.**
>   - `query_raw` is masked as E-10 says (emails → `***@domain`, runs of 12+ digits → `#…#`), and `query_normalized` is masked the same way;
>   - `is_zero_result` is the count before the §8.7 fallbacks;
>   - `fallback_used`: `corrected`, `popular` or `relaxed`;
>   - `local_date` uses the store's time zone (F05 store settings);
>   - `ip_truncated`: IPv4 /24, IPv6 /48, from the shopper address the gateway resolved;
>   - `user_agent_family` is the browser name only;
>   - `is_bot` comes from a user-agent list. The per-IP rate heuristic waits for F22.9, since storefront servers call with their own address.
> - **Person and session.** They come only from the new optional `visitor_id` input of `products.search` and `products.list`: the storefront sends it only with analytics consent (as `recommendations.get` does), and it is both `visitor_id` and `session_id`. The signed-in customer is `customer_id` only together with a `visitor_id`. Without one, the row has no person and no session.
> - **Daily rollup.** The worker job `search.query_rollup` (every 5 minutes) rebuilds `analytics_daily_search` for the store's today and yesterday from the log, with bot rows and later pages left out (page 2 of a search is not another search):
>   - `searches`, `unique_sessions`, `zero_result_searches`, `sum_result_count` and `redirects`;
>   - the click, add-to-cart, order and refinement columns stay 0 until §8.20 attribution, which comes in part 2 with the F19 `search_result_clicked` event.
>
>   The same job deletes log rows past `query_log.retention_days` once a day. Dropping emptied old partitions comes later.
> - **Popular queries (§8.8, BR-F22-028).** `search.suggest` now answers `queries`: normalized `search` queries of the last 30 days whose prefix matches on a word boundary (accents and case ignored), with:
>   - ≥ `suggestions.min_query_frequency_30d` searches;
>   - ≥ 3 sessions (the sum of the daily unique sessions);
>   - more searches than zero-result searches on their latest day;
>   - not in `suggestions.blocklist`, and no email, phone or 12+-digit pattern.
>
>   They are ordered by searches × (1 + CTR); CTR is 0 until part 2. `count_30d` is the 30-day search count. The list of each channel and locale is held in memory for 10 minutes. `limits.queries` defaults to the channel's `suggestions.limits.queries`.
> - **Not built (part 2).**
>   - Click, add-to-cart and order attribution (§8.20, AC-F22-24);
>   - the F19 `search_performed` projection;
>   - the probe queries of index validation;
>   - `hit_count` and `last_matched_at` of synonyms and rules;
>   - the search analytics screen (§12.7), first part built (see part 2a below).
>
> - **Erasure (BR-F22-049, AC-F22-44).** The worker consumer `search_privacy` takes `customer.deleted` with `erased` and nulls `customer_id`, `visitor_id`, `session_id` and `ip_truncated` in the customer's rows and in the signed-out rows of the same visitors; a deletion in its grace period changes nothing. The rows stay. The rollup updates its rows in place and never lowers `unique_sessions`, so the days it still recounts keep their aggregates. The confirmation through `analytics_job(kind=erase_subject)` waits for that table (F22.14).
>
> **F22.10 as built, part 2a (search insights, §12.7).** No migration.
>
> - **Operation `search_analytics.summary`.** Admin, `analytics:read`, `POST /search-analytics/summary`; MCP tool `search_analytics_summary` (§9.3), read-only. It reads `analytics_daily_search`, `search` source only (the rollup already leaves out bots and later pages).
>   - **Input.** `from` / `to` are store-local dates. Without `from` the range is the last `days` (default 30) up to `to`, which defaults to the store's today. At most 92 days; a backwards or longer range is INVALID. Optional `channel` and `locale`; `limit` up to 100, default 20.
>   - **Output.**
>     - `totals` and `previous` (the same-length period before): searches, unique sessions (the sum of daily sessions), zero-result searches and rate, results per search, redirects, `ctr`.
>     - `top_queries` (by searches), `zero_result_queries` (by zero-result searches) and `low_ctr_queries` (≥ 50 searches and CTR < 5 %).
>     - Each query has searches, sessions, zero-result rate, average results, CTR, `last_seen`, and `suggested_actions` as data: `add_synonym` and `add_redirect` when at least half its searches found nothing, else `create_rule`.
>   - **Until click attribution (§8.20).** `ctr` is null and `low_ctr_queries` is empty.
> - **Admin.** `/analytics/search` (navigation `search_insights` under Analytics, `analytics:read`, no longer `planned`; code in `apps/admin/src/features/search-settings`, messages `analytics.search.insights.*`).
>   - The header has channel and period (7, 30 or 90 days) selects; the period is in the URL.
>   - Below are the KPI tiles with the previous period, and tabs Top queries, Zero results and Low CTR.
>   - With `search_settings:write` each row links its suggested actions: the synonyms or redirects tab of Search settings filtered by the query, or a new merchandising rule.
> - **Not built (with attribution).** Conversion and revenue columns, clicked products in the query detail.
>
> **F22.10 as built, part 2b (query detail, Browse, fixes in place, §12.7).** No migration.
>
> - **Operation `search_analytics.query`.** Admin, `analytics:read`, `POST /search-analytics/query`; the range, channel and locale of the summary plus one normalized `query`. It answers the totals, searches and zero-result searches of every day of the range (from the rollup) and, from the query log, the filters used, the merchandising rules applied and the queries it was corrected to.
> - **Operation `search_analytics.browse`.** Admin, `analytics:read`, `POST /search-analytics/browse`, same range. From the `browse` rows of the query log (no bots, first pages): per category, collection, brand or the whole channel the views, views with filters, views without products and the 5 filters used most; and the filter combinations that found nothing, with the names of brands, categories, collections, tags and attribute values. `sample_rate` is the logged share (0 when `log_browse` is off): the counts are of logged listings, not scaled up.
> - **Admin.** Both are MCP read tools as well.
>   - A query opens its details in a side sheet; the open query is in the URL.
>   - The Browse tab shows the two lists, and says so when listings are sampled or not logged.
>   - "Add synonym" and "Add redirect" open their dialog over the page, filled with the query (BR-F25-56). In Zero results several queries can be selected for one set ("Create synonyms").
>   - The period also takes fixed dates (at most 92 days), and the page has a language filter.
>   - "Preview" is not a row action: "Create rule" opens the rule editor, which has the preview.
> **F22.25 as built (search settings UI, §12.8–§12.14).** One page `/settings/search` (nav entry `search_settings`, `search_settings:read`; no longer `planned`) with a tab per screen in the URL (`tab` = general, fields, facets, synonyms, redirects, rules, index) and the channel scope (`channel`, the default row without it); the rule editor is `/settings/search/rules/new` and `/settings/search/rules/{id}`. Code: `apps/admin/src/features/search-settings`, messages `analytics.search.*`. The settings tabs (General, Fields & ranking, Facets, stop words) are one form per tab over their `search_settings` sections: saving sends only the sections that changed with `expected_version`; on a channel each section has "Customize for {channel}" (off sends `null`, so the section inherits again) and `query_log` and the engine card show only on the default. Reading the saved answer back re-renders the form, so every setting round-trips. Facets per category edit the F08 `facet_config` through `category.update` (mode inherit / extend / replace, facets, hidden attributes) next to the facet counts of `search.preview` for that category in the first channel. Synonyms, redirects and rules are lists with create, edit and delete (synonyms in a dialog, redirects in a sheet whose `UNIQUE` error opens the conflicting redirect, rules on the full-page editor: trigger, queries and match, category / collection / brand, channels, locales, segments, schedule, pins with positions, boosts / buries / hides with the S-11 selector builder and factor, filters, forced sort, banner, stop processing, priority; status changes, duplicate and priority up / down through `search_merchandising_rule.reorder` in the list). The live preview calls `search.preview` with `explain` (debounced 400 ms) and shows each hit's position, pin, boost and bury badges and its score breakdown, matched fields and applied rules in a popover; the rule editor sends the form as `draft_rule` (with the rule's id when saved), offers "Preview at" (`at`) and "Compare without this rule" (a second preview without the draft, or for a saved rule a draft copy that ended a minute before `at`), and lists the products of the first page that the rule hides. Index status lists `search_index.list` (refreshed every 10 s) with reindex (all or one alias), cancel build, rollback and the document inspector. Decisions: number fields with their ranges stand for the weight and ranking sliders and up / down buttons for drag-to-reorder (no slider or drag-and-drop component in `shared/ui` yet); synonym import takes pasted lines (`a, b` equivalent, `a => b, c` one way) through `search_synonym.bulk_import`. Not built: the engine switch and "Test connection" (`search_settings.set_engine`, F22.12; the engine is shown read-only), draft settings in the Fields & ranking preview (`search.preview` has no settings input, so it previews the saved settings and says so), the Suggestions sub-tab (needs the F22.10 query log), the read-only built-in stop word lists (no operation returns them), synonym export and bulk enable / disable / delete (F23 export, no bulk operations), the synonym source filter (not a list filter), rule list bulk actions and the activation check for pins overlapping higher-priority rules, the custom-config badge on category tree nodes (`category.tree` carries no `facet_config`), "as customer" in the preview (`as_customer_id`; the rule's segments are sent as `as_segment_ids`), attribute pickers filtered by the A-4 searchable flag (the searchable-field picker lists every attribute; the facet picker lists `filterable_in_storefront` ones), and on §12.14 the admin index row (F22.11), the engine health sparkline and build ETA (no operation reports them). "Hits (30 d)" and "Matches 30 d" show `hit_count` and `match_count_30d` (the latter 0 until F22.10).
>
> Layout (with the F25 settings redesign): the tabs are the navigation children of `search_settings` (`/settings/search?tab=…`), shown in the page header with the breadcrumbs back to Settings like every settings page; the settings tabs use the shared settings layout (`shared/settings`: titled sections with one card each, the floating save bar with ⌘S and the unsaved-changes guard; next to the live preview the column is embedded), and the list tabs sit in the same column width. Customer segments in rules wait for F19 (`segment.is_member`); until then segment rules apply only in a preview (see F22.7). `search_insights` (`/analytics/search`) is the search insights page of F22.10 part 2a (`analytics:read`). BR-F25-56 (never leave the page): the pickers of the rule editor, redirects, facets and fields (product, category, collection, brand, tag, page, segment, attribute) only choose existing entities; creating a missing one in a dialog waits for shared create dialogs of those entities (the only one, for attributes, is internal to the product-type editor).

## 16. Build slices

| Slice | Scope | Depends on | Deliverable / done when |
|---|---|---|---|
| **F22.1** Search settings data model | Tables `search_settings`, `search_synonym`, `search_redirect`, `search_merchandising_rule` (CRUD only, status machine), JSON-schema validation S-1..S-11, Admin ops §9.2.1/§9.2.2 (no preview), permissions, events | F04 core, F05, F06, F08 | CRUD + validation tests; MCP tools listed |
| **F22.2** Engine adapter contract + built-in engine | §8.12 interface, built-in adapter (create/delete/alias/bulk/query/lookup/count/health), analyzers §8.2 (bold ones), filter AST, capability flags | F22.1 | Adapter conformance test suite (shared with F22.12) |
| **F22.3** Document projection & full rebuild | `search_index` table, §8.1 projection, §8.9 blue/green (building → live, rollback, retire/delete), index status ops §9.2.3, plan limits | F22.2, F07, F08, F10, F14 | Rebuild of 100 k products; rollback works; AC-F22-18 |
| **F22.4** Incremental indexing | `search_index_task`, event→task mapping §8.11, worker with coalescing/priority/backoff, scheduled tasks, dual-write during build, drift check | F22.3, F04 event bus | AC-F22-01, -19, -20 lag metrics |
| **F22.5** Storefront search & list core | `products.search`, `products.list` (text, filters, sorts, pagination/cursor, identifier match, ranking §8.4 without personalization), redirects, DB fallback for list | F22.4 | AC-F22-02..04, -08, -11, -15 |
| **F22.6** Facets | §8.5 term/range/boolean, disjunctive, hierarchical category, variant-level nested, category facet config (F08 `facet_config`), `products.facets` | F22.5 | AC-F22-05..07 |
| **F22.7** Merchandising & preview | Rule evaluation §8.6 (pins/boosts/buries/hides/filters/sort/banner), schedules, segments, `search.preview` with explain, `boost_tags` materialization | F22.6, F19 (segments) | AC-F22-12..14 |
| **F22.8** Synonyms, stop words, typo, zero results, suggestions | Query-time synonyms/stop words, typo config, §8.7, `search.suggest` §8.8 (popular-query trie uses F22.10 data when present, else empty) | F22.5 | AC-F22-09, -10, -16, -17 |
| **F22.9** Popularity & personalization | §8.10 popularity job, partial updates, personalization via F19 affinity (A-3), consent gating, `search.rerank_results` sync hook | F22.5, F22.14, F19, F04 sync webhooks | AC-F22-23 (personalization part) |
| **F22.10** Query log & search analytics | `search_query_log` (partitioned, masking, bot flag), `analytics_daily_search`, click/add-to-cart/order attribution §8.20, `search_performed` projection, search analytics UI §12.7 | F22.5, F19 ingestion, F22.13 | AC-F22-23, -24 |
| **F22.11** Admin index & command palette | Admin documents for orders/customers/products/variants/… , permission & channel filtering, `admin_search.query` | F22.2, F02, F14, F18 | AC-F22-22, p95 < 150 ms |
| **F22.12** External engine adapters | Algolia, Typesense, Meilisearch connectors (F24 category `search`), capability fallbacks, settings push, `search_settings.set_engine` | F22.2, F22.6, F24 | Conformance suite passes; AC-F22-21 |
| **F22.13** Analytics foundation: ledger & order facts | `analytics_settings`, `analytics_order_fact`, `analytics_sales_ledger`, §8.13 posting (placed/edited/cancelled/refunded), FX §8.13.1, timezone, first-order/cohort §8.15, idempotency | F18, F05, F13, F16 | AC-F22-25..31 |
| **F22.14** Daily rollups & jobs | `analytics_daily_sales/product/customer`, incremental aggregator, reconciliation, `analytics_job` (backfill, recompute, fx_refresh, timezone_change, erase_subject), freshness op | F22.13 | AC-F22-38, -44 |
| **F22.15** Sessions & funnel | §8.14 from F19 `tracked_event`, session columns, visitors exact recount, checkout counters, out-of-stock minutes, product behavioural counters | F22.14, F22.26, F19, F10 | AC-F22-32, -45 |
| **F22.16** Inventory analytics | `analytics_daily_inventory`, §8.16 snapshot/FIFO aging, sell-through, days of cover, stockouts, lost sales | F22.14, F10 | AC-F22-46 |
| **F22.17** Analytics query engine & MCP | Dataset catalog §8.17.1 (rollup datasets first; cross-module datasets discounts/payments/gift_cards/loyalty/attribution/shipping), Q-1 compiler, routing, comparison, guardrails, caching, `analytics.query/datasets/metric_definitions`, MCP tools §9.3 | F22.14 | AC-F22-33..35 |
| **F22.18** Standard reports & viewer | §8.18.2 library, `report.run`, report viewer UI §12.3, export via F23 (`report.export`, row source) | F22.17, F23 | Every standard report renders with sample data; exports open in Excel |
| **F22.19** Report builder & saved reports | `report_definition` CRUD, builder UI §12.4, library UI §12.2 | F22.18 | Saved report re-runs identically |
| **F22.20** Scheduled reports | `report_schedule`, `report_schedule_run`, scheduler (DST-safe), email via F19, webhook with HMAC, recipient rules | F22.19, F19, F23 | AC-F22-36, -37 |
| **F22.21** Overview, live view & widgets | `analytics.widget_data`, `analytics.realtime`, Overview UI §12.1, Live view §12.6, F25 home integration | F22.17, F25 | AC-F22-43 |
| **F22.22** Finance reports | Taxes/VAT & OSS §8.22, payments, gift card & loyalty liability, shipping margin §8.23 | F22.17, F12, F13, F16, F17, F20 | AC-F22-41, -42 |
| **F22.23** Attribution reports | `attribution` dataset (F19 conversion_attribution, F11 recommendation_event, search), automation & recommendation reports | F22.17, F22.10, F11, F19 | Report totals equal source module totals |
| **F22.24** External analytics forwarding | GA4 / Meta CAPI / TikTok connectors (settings schema, mapping, consent gate, batching, retries, test events), Destinations UI | F22.13, F22.15, F24 | AC-F22-39, -40 |
| **F22.25** Search settings UI | Screens §12.8–§12.14 incl. live preview panels and facets-per-category tree | F22.7, F22.8, F22.3 | UX review; all settings round-trip |
| **F22.26** Event analytics store & sessions | Columnar cluster per region (R-24), `analytics_event`, `analytics_session`, consumer §8.24, session rules BR-F22-051..054, path normalization, order fact columns (`traffic_source`, `landing_path`, `browser_family`, `days_since_previous_order`), `event_store_rebuild` job, row-policy isolation tests, `analytics.session_link_coverage`, erasure | F22.14, F19.2 (F19.26 recommended) | AC-F22-49..51 |
| **F22.27** Traffic sources & behaviour reports | §8.25 classification + merchant rules + reclassify job, `behaviour`/`pages` datasets with columnar routing, behaviour reports §8.18.2, Behaviour UI §12.17, sessions explorer & detail §12.20, overview traffic card | F22.26, F22.17 | AC-F22-47, -48, -53 |
| **F22.28** Multi-touch attribution *(v1.1)* | `analytics_order_touchpoint`, §8.26 models, `marketing` dataset, `analytics.attribution_compare`, marketing reports, attribution settings | F22.26, F22.17 | AC-F22-52 |
| **F22.29** Paths & customer habits *(v1.1)* | `analytics.paths`, `customer_habits` dataset, `analytics_next_purchase` job, RFM/repeat/basket/buy-next/leaky reports, Customer insights UI §12.18 with F19/F11 actions | F22.26, F22.17, F19.4 (RFM), F11.6 (co-purchase) | AC-F22-54, -55 |
| **F22.30** Warehouse export *(v1.1)* | §8.29 schema & row sources, BigQuery/Snowflake/S3-Parquet connectors first (Redshift, Databricks, GCS, Azure later), backfill, erasure propagation, status op, settings cards, F03 entitlement & meter | F22.26, F24 sync streams | AC-F22-57 |
| **F22.31** Insights *(v1.1)* | `analytics_insight`, detection §8.30.1, drivers §8.30.2, `analytics.explain_change`, insights ops & UI §12.19, "Why did this change?" panel, delivery (F25 widget, F19 digest, webhook, MCP), optional AI wording | F22.17, F22.27, F25, F19.22 (digest) | AC-F22-56 |
| **F22.32** Session replay link-out *(v1.1)* | F24 `session_replay` category connectors (Clarity, Hotjar, PostHog first), `replay_url`, SDK tag passing (with F19.28), "Watch recording" links | F22.26, F19.28, F24 | AC-F22-58 |

Parallelization: {F22.1→F22.2→F22.3→F22.4→F22.5} is the search spine; F22.6/7/8/11/12 can proceed in parallel after F22.5 (F22.11 after F22.2). Analytics spine {F22.13→F22.14→F22.17} is independent of search; F22.15/16 parallel after F22.14; F22.18–F22.24 parallel after F22.17 (F22.20 after F22.19). Behaviour track: F22.26 (after F22.14) → F22.15 and F22.27; v1.1 slices F22.28–F22.32 run in parallel after F22.27.

---

## 17. Open questions

1. **NEW tables to add to the registry (02 §2 F22):** `search_index` (prefix `sxi`), `search_index_task`, `analytics_settings`, `analytics_order_fact`, `analytics_sales_ledger` (partitioned), `analytics_daily_inventory` (partitioned), `analytics_daily_search`, `analytics_job` (prefix `anj`), `report_schedule_run` (prefix `rsr`). Also proposed prefixes for registry tables that have none but are addressed by API: `search_synonym` → `syn`, `search_redirect` → `srd`, `report_schedule` → `rsc`, `search_query_log` id exposed as `sq`.
2. **Category facet config ownership:** this spec assumes F08 `category.facet_config` (A-5). Alternative: F22-owned `search_category_facet` table. Decide with F08 author.
3. **Discounted price cache (A-1):** confirm which module recalculates `product_channel_listing.discounted_price_*` on promotion start/end and the batch event name `product.discounted_prices_recalculated`.
4. **Order line snapshot fields (A-8):** F18 must confirm `undiscounted_unit_price_net`, `total_net`, `tax_country`, `unit_cost_amount`, `is_gift_card`, and refund-line `amount_net`/`tax_amount`/`quantity`. Without `unit_cost_amount`, profit reports fall back to current `variant_channel_listing.cost_amount` (less accurate).
5. **Inventory cost source (A-11):** does F10 maintain moving-average cost per stock row, or is F07 `cost_amount` per channel the only cost? Affects inventory valuation correctness for multi-channel warehouses.
6. **Consent model for tracking:** this spec reads `context.consent {analytics, marketing}` from F19 tracked events and `checkout.metadata.consent`. F19/F15 should standardize a consent snapshot on checkout (`checkout.tracking_consent`) so purchase forwarding has an authoritative source.
7. **Semantic/vector search:** hybrid (BM25 + embeddings from F11 `product_embedding`) is deferred; confirm v2 timing and whether F11 or F22 owns query embeddings.
8. **B2B pricing in search:** customer-specific price lists are excluded from index/filters (BR-F22-019). Merchants with large B2B catalogs may need per-price-list indexes (cost: × number of price lists). Confirm acceptable for v1.
9. **Transaction vs order date default:** default is transaction-date (Shopify-like); some finance teams expect order-date. Keep default or make it a setting in `analytics_settings`?
10. **PSP fees (A-9):** F16 needs a `fee_amount` on transactions/events (from PSP reports) for fee reporting; otherwise the payments report omits fees.
11. **Email delivery for staff reports:** confirm F19 transactional pipeline may send to staff (non-customer) recipients using a system template, or whether F25/F02 platform mailer should be used.
12. **Search query log retention default (395 days):** acceptable under merchants' privacy policies? Make EU default 180 days?
13. **Built-in engine technology choice** (OpenSearch-compatible vs embedded) is left to implementation; Morfologik Polish lemmatization availability must be verified for the chosen engine (else `polish_stempel`).
14. **Popular queries across locales/channels for suggestions** — currently per (channel, locale); low-traffic channels may need pooling with the default channel.
15. **Columnar store hosting (R-24):** managed ClickHouse Cloud per region vs self-operated clusters. Affects cost per tenant and the minimum footprint of a new region.
16. **Ad spend & ROAS:** importing cost from Google Ads, Meta Ads and TikTok Ads (F24 connectors) would turn `marketing_attribution` into return-on-ad-spend reports. v1.1 or v2?
17. **Insights wording:** template text always; AI wording depends on the model provider decision (90 §D9).
18. **Session retention by plan:** 25 months default for `analytics_session`; offer 5 years on Enterprise (storage cost)?
