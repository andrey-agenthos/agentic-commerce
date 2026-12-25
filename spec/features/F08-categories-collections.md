# F08 — Categories, Collections, Brands & Tags

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **C-13, R-11**. Where they conflict with this doc, 03 wins.

**Status:** Draft v0.1 · **Layer:** 2 Catalog · **Dashboard:** Store · **Owner tables:** `category`, `category_translation`, `category_product_pin` (NEW), `product_category`, `collection`, `collection_translation`, `collection_rule`, `collection_product`, `collection_channel_listing`, `brand`, `brand_translation`, `tag`, `product_tag`

> Normative references: `01-conventions.md` (tenancy, IDs, SEO block §13, publishing pattern §14, translations §12, API §11), `02-entity-registry.md` (tables, prefixes, events, permission resources). Attribute semantics (input types, facets) are owned by **F06**; product, variant, listing and visibility semantics are owned by **F07**. This document never redefines them; it references them as "F06 §x" / "F07 §x".

---

## 1. Summary

### 1.1 Purpose

F08 provides every **grouping and navigation structure** of the catalog:

| Structure | What it is | Typical use |
|---|---|---|
| **Category** | A strict hierarchical taxonomy (tree, max 10 levels). Each product has **one primary category** (canonical: breadcrumbs, canonical URL, tax/feeds mapping) and up to 20 **additional categories**. | `Men › Shoes › Sneakers`; storefront navigation; faceted category pages; promotions "20 % off Shoes". |
| **Collection** | A flat, merchandised set of products, either **manual** (hand-picked) or **smart** (rule-based, auto-materialized), published per channel. | "Summer Sale", "New arrivals", "Under 50 PLN", "Staff picks"; homepage carousels; promotion targets. |
| **Brand** | Manufacturer / label entity with logo, story, SEO and brand pages; carries EU GPSR manufacturer data. | Brand pages, brand facet, feeds (`brand` field in Google Merchant), GPSR compliance. |
| **Tag** | Free-form label; **internal** (dashboard organisation, automation conditions) or **public** (exposed in Storefront API, filterable). | "needs-photos", "gift-idea", "eco", "bestseller-2026". |

### 1.2 In scope

- Category tree: create, rename, move (drag & drop, subtree move with path recompute and cycle prevention), reorder siblings, delete with strategies (children move up / delete subtree; products reassigned), visibility, SEO, background image, translations incl. localized slugs, breadcrumbs, storefront tree queries.
- Primary vs additional category membership of products (`product.primary_category_id` owned by F07; `product_category` owned here) and the canonical "products in category incl. descendants" semantics.
- Category listing ordering: manual pins (`category_product_pin`, NEW) + default sort strategy.
- Category-level facet configuration with inheritance (which F06 filterable attributes and which system facets show on a category page).
- Collections: manual and smart; rule language (fields, operators, match all/any, global vs per-channel evaluation); incremental materialization + nightly rebuild; pins and exclusions in smart collections; sort strategies; per-channel publish & scheduling; SEO & image; translations.
- Brands: CRUD, logo/banner, SEO, brand pages, GPSR manufacturer data, merge.
- Tags: CRUD, internal vs public, colour, merge, bulk assign/unassign.
- Admin API, Storefront API, MCP tools, events, permissions, dashboard screens for all of the above.

### 1.3 Out of scope

| Topic | Owner |
|---|---|
| Product fields, `primary_category_id`, `brand_id` columns, visibility & purchasability definitions, price caches | F07 |
| Attribute definitions, filterable flags, facet value semantics, `products.facets` op | F06 |
| Search index, relevance, facet counting engine, best-seller analytics rollups | F22 |
| Navigation menus (`menu_item` linking to category/collection/brand), URL redirects, sitemaps, SEO settings | F21 |
| Promotions/vouchers targeting categories/collections | F13 |
| Relation rules / recommendations using categories/collections/brands/tags | F11 |
| Per-channel category assortments (category visible in channel A but not B) | Not in v1 — see §17 Q2 |
| Nested collections | Deliberately not supported — see §3.3 |
| Customer/order tags | Not in v1 (only product tags) — see §17 |

---

## 2. Dependencies

### 2.1 Requires

| Module | What F08 uses |
|---|---|
| F02 | RBAC (permission codes §11), audit log, channel-restricted role assignments |
| F04 | Event outbox, webhooks, MCP tool exposure, idempotency, bulk-op limits |
| F05 | `channel` (currency, status), `environment_locale` (translations), store timezone (nightly rebuild time), translation model |
| F06 | `attribute` (`filterable_in_storefront`, `input_type`), `attribute_value`, `product_attribute_value`, `variant_attribute_value` (smart rules on attributes; facet config) |
| F07 | `product` (`primary_category_id`, `brand_id`, `product_type_id`, `status`, `created_at`, `rating_average`, `rating_count`, `deleted_at`), `product_variant`, `product_channel_listing` (`price_min/max`, `discounted_price_min/max` caches, `published_at`), `variant_channel_listing` (`price_amount`, `discounted_price_amount`); visibility definition (F07, decisions §B) |
| F09 | `asset` (background image, collection image, brand logo/banner, OG image); `asset_usage` registration |
| F10 | Stock availability per channel (`in_stock` smart rule, `in_stock` facet) via F10 read service `AvailabilityService.isInStock(variant_id, channel_id)` and events `variant.out_of_stock` / `variant.back_in_stock` |
| F21 | `url_redirect` creation on slug/slug_path changes; `seo_settings` (title templates) |
| F22 | `analytics_daily_product` (best-selling sort), search index (storefront counts, facet counts) |

### 2.2 Consumed by

| Module | Usage |
|---|---|
| F07 | Product editor organization card writes primary/additional categories, tags, manual collections, brand via F08 services (§9.6) |
| F11 | Relation rule selectors (`category`, `collection`, `brand`, `tag`); "complete the look" from collections |
| F13 | Promotion catalogue predicates & voucher applicability on categories (incl. descendants) / collections; F13 resolves membership via F08 `MembershipService` (§9.6) |
| F15/F18 | Order line snapshot of primary category name & brand name (read-only) |
| F19 | Segment/journey conditions "purchased from category/brand/collection", product-tag conditions |
| F21 | Menu items link to category/collection/brand; sitemaps list visible categories, published collections, visible brands; breadcrumbs JSON-LD |
| F22 | Indexes `category_ids` (with ancestors), `collection_ids` per channel, `brand_id`, public `tag_slugs`; reports by category/brand |
| F23 | Import/export of categories (tree via `parent` path), collections, brands, tags, product memberships |
| F24 | Feed connectors (Google Merchant `product_type` = primary category breadcrumb, `brand`) |

---

## 3. Concepts & glossary

### 3.1 Terms

| Term | Definition |
|---|---|
| **Root category** | `category.parent_id IS NULL`, `depth = 0`. Multiple roots allowed (e.g. "Women", "Men", "Home"). |
| **Path** | Materialized ancestor chain: `'/' || join(ancestor_ids_including_self, '/') || '/'` of raw UUIDs, e.g. `/0190…a1/0190…b7/`. Prefix-safe: "is descendant of X" ⇔ `path LIKE X.path || '%'`. |
| **Depth** | Number of ancestors: root = 0, max 9 (10 levels). |
| **slug_path** | Cached `/`-joined slugs from root to self, e.g. `men/shoes/sneakers`; unique per environment (since slugs are unique). Used for storefront routing `/c/men/shoes/sneakers`. |
| **Primary category** | `product.primary_category_id` (F07 column). Canonical for breadcrumbs, canonical URL, feeds, order-line snapshot. Nullable (uncategorized products allowed). |
| **Additional category** | Row in `product_category`. A product appears in listings of additional categories exactly like in its primary one, but breadcrumbs/canonical URL always use the primary. |
| **Products in category C** | Products (not deleted) whose primary category **or** any additional category is C **or a descendant of C** (default `include_descendants = true`). With `include_descendants = false`: only direct membership. |
| **Pin** | A `category_product_pin` row (category listings) or `collection_product.is_pinned` (collections): forces a product to a fixed position at the top of the listing in default sort. |
| **Exclusion** | `collection_product.is_excluded = true`: product never appears in that smart collection even if rules match. |
| **Manual collection** | Membership is exactly the merchant-maintained `collection_product` rows (`source = manual`). |
| **Smart collection** | Membership = products matching `collection_rule`s (materialized into `collection_product` rows with `source = rule`) ∪ manual pins − exclusions. |
| **Evaluation scope** | Smart collection setting: `global` (one membership set; channel-dependent rules must name a channel) or `per_channel` (membership evaluated separately for each channel the collection is listed in; channel-dependent rules use the "current channel"). |
| **Materialization** | Process that computes and stores smart-collection membership. Incremental (event-driven) + full (on rule change, manual trigger, nightly). |
| **Sort strategy** | Ordering of a listing: `manual`, `best_selling`, `newest`, `price_asc`, `price_desc`, `name_asc`, `name_desc`, `rating_desc`. |
| **Facet config** | Per-category JSON describing which facets show on the category page, inherited down the tree (`inherit`/`extend`/`replace`). |
| **Brand page** | Storefront page for a brand (`/brands/{slug}`) built from brand content + products with that `brand_id`. |
| **Public tag** | `tag.is_public = true`: exposed in Storefront API on products and usable as a storefront filter. Internal tags never leave the Admin API. |
| **GPSR** | EU General Product Safety Regulation (2023/988): online listings must show manufacturer name, postal and electronic address, and the EU responsible person when the manufacturer is outside the EU. Stored on `brand`. |

### 3.2 Category vs Collection vs Tag vs Attribute — when to use which

| Need | Use | Why |
|---|---|---|
| Hierarchical browse navigation, breadcrumbs, canonical taxonomy | Category | Tree semantics, one canonical parent |
| Merchandising/campaign sets crossing the taxonomy | Collection | Flat, channel-published, rule-based, sortable |
| Typed, filterable product property (colour, material) | Attribute (F06) | Typed values, facets, translations |
| Lightweight label for workflow or storefront badges | Tag | Free-form, cheap, internal or public |
| Manufacturer with content & compliance data | Brand | First-class entity with page, logo, GPSR |

### 3.3 Why collections are not nested

1. **Hierarchy already exists**: categories model hierarchy; menus (F21) model navigation grouping ("Sale › Women's sale › Shoes" is a menu tree pointing to collections). Two hierarchies with different semantics confuse merchants and storefront developers.
2. **Ambiguous membership semantics**: would a parent collection contain its children's products? For smart collections that would create transitive materialization cascades and cycles (A contains B contains A).
3. **Materialization cost & latency**: flat collections make every membership change O(affected collections) instead of O(ancestor chain × rules).
4. **Composition is still possible**: a smart collection can include a rule `collection in [<manual collections>]` (restricted to **manual** target collections, so no smart→smart chains and no cycles). Menu trees give visual nesting.

### 3.4 Visibility recap (from F07 decisions §B)

- A product is **visible in channel X** iff `status = active ∧ deleted_at IS NULL ∧ product_channel_listing(X).is_published ∧ published_at ≤ now ∧ (unpublish_at IS NULL ∨ unpublish_at > now)`.
- A **category** is visible on the storefront iff it and **all its ancestors** have `is_visible = true` ("effective visibility").
- A **collection** is visible in channel X iff `collection_channel_listing(X)` exists ∧ `is_published` ∧ `published_at ≤ now` ∧ (`unpublish_at` IS NULL ∨ > now).
- A **brand** is visible iff `is_visible = true`.
- Storefront listings of category/collection/brand only ever return products visible in the requested channel.

---

## 4. User stories

### 4.1 Catalog manager

| ID | Story |
|---|---|
| US-F08-01 | As a catalog manager I build a category tree by drag & drop, including moving a whole subtree under another parent, and I see immediately if a move would exceed 10 levels. |
| US-F08-02 | I assign a product one primary category and several additional ones (e.g. "Sneakers" primary, "Gifts for him" additional). |
| US-F08-03 | I select 40 products in the product list and move them to another primary category in one action. |
| US-F08-04 | When I delete a category I choose whether subcategories move up or are deleted, and where products whose primary category it was go. I see impact counts before confirming. |
| US-F08-05 | I pin 8 products to the top of "Sneakers" in a fixed order; the rest follow the category's default sort (best selling). |
| US-F08-06 | I configure facets on "Shoes" (Size, Colour, Brand, Price) and all subcategories inherit them; "Running shoes" adds "Drop (mm)". |
| US-F08-07 | I set SEO title/description, background image and a localized slug (`de: herren/schuhe`) per category. |
| US-F08-08 | I create brands with logo, description and manufacturer/EU-responsible-person data for GPSR. |
| US-F08-09 | I merge two duplicate brands ("Nike" and "NIKE Inc.") and all products are re-pointed. |
| US-F08-10 | I tag products internally ("needs-photos") and filter the product list by tag. |

### 4.2 Marketer / merchandiser

| ID | Story |
|---|---|
| US-F08-20 | I create a smart collection "Under 100 PLN" with rule `price ≤ 100 in PL channel` and see "matches 1 284 products" live while I edit. |
| US-F08-21 | I create "Sale" evaluated per channel: products on sale in each channel are members in that channel only. |
| US-F08-22 | I exclude a product from a smart collection without changing rules, and pin 3 hero products first. |
| US-F08-23 | I schedule a collection to publish in PL on 2026-12-24 00:00 and to unpublish on 2026-12-27. |
| US-F08-24 | I choose a collection sort: manual drag & drop, best selling, newest, price, alphabetical or rating. |
| US-F08-25 | I create "New arrivals": created within the last 30 days and in stock; it refreshes automatically every day. |

### 4.3 Support agent

| ID | Story |
|---|---|
| US-F08-30 | I can see (read-only) which categories and collections a product belongs to and why (manual vs rule). |

### 4.4 Developer (storefront)

| ID | Story |
|---|---|
| US-F08-40 | I fetch the visible category tree (3 levels) with localized names, slugs and product counts per channel in one call. |
| US-F08-41 | I resolve `/c/herren/schuhe` (German localized slug_path) to a category and get breadcrumbs, SEO and JSON-LD. |
| US-F08-42 | I list products in a category incl. descendants with facets defined by the category's facet config and the default sort with pins applied. |
| US-F08-43 | I fetch a collection by slug in channel `pl` and paginate its products in its sort strategy. |
| US-F08-44 | I receive `collection.products_changed` webhooks to invalidate CDN caches. |

### 4.5 Shopper

| ID | Story |
|---|---|
| US-F08-50 | I browse categories, see breadcrumbs, and filter by the facets relevant to that category. |
| US-F08-51 | I open a brand page and see the brand story, logo and its products. |

### 4.6 AI agent via MCP

| ID | Story |
|---|---|
| US-F08-60 | An agent creates a full category tree from a nested JSON in one tool call (`category_tree_import`). |
| US-F08-61 | An agent turns "all red dresses under 200 PLN that are in stock" into a smart collection, previews the count, then creates it. |
| US-F08-62 | An agent finds products without a primary category and proposes categories (suggest only; humans confirm). |

---

## 5. Data model

All tables carry `environment_id uuid NOT NULL` (01 T-1) as first column of every index. "＋ standard columns" = `id, environment_id, created_at, updated_at, created_by, updated_by, version, metadata, private_metadata` (01 §4). SEO block columns per 01 §13.

### 5.1 `category`

Purpose: node of the category tree. Hard-deleted (no soft delete) via the delete operation with strategies (§8.5).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | API prefix `cat_` |
| `environment_id` | uuid | N | | FK → environment.id | Tenant key |
| `parent_id` | uuid | Y | NULL | FK → category.id ON DELETE RESTRICT; ≠ id | NULL = root |
| `path` | text | N | | CHECK `path ~ '^(/[0-9a-f-]{36})+/$'`; length ≤ 400 | Materialized path incl. self (§3.1) |
| `depth` | smallint | N | 0 | CHECK 0..9 | Root = 0 |
| `sort_order` | integer | N | 0 | | Order among siblings (ascending), gap-based (steps of 1024) |
| `name` [T] | text | N | | length 1..250 | Display name |
| `slug` | text | N | | 01 §3 slug regex; ≤ 255; unique per env | Auto from name |
| `slug_path` | text | N | | ≤ 2 600; unique per env | Cached `a/b/c` of slugs root→self |
| `description` [T] | jsonb | Y | NULL | rich text (01 §5), ≤ 256 KB | Category intro text (above/below listing) |
| `description_plaintext` | text | Y | NULL | | Server-generated projection for search |
| `background_asset_id` | uuid | Y | NULL | FK → asset.id ON DELETE SET NULL; asset.kind = image | Banner/hero image |
| `background_alt` [T] | text | Y | NULL | ≤ 255 | Overrides asset alt |
| `icon_asset_id` | uuid | Y | NULL | FK → asset.id ON DELETE SET NULL; kind image (svg/png) | Small icon for navigation tiles |
| `is_visible` | boolean | N | true | | Storefront visibility of this node (effective visibility includes ancestors) |
| `default_sort` | text | Y | NULL | enum(best_selling, newest, price_asc, price_desc, name_asc, name_desc, rating_desc) | NULL = inherit from parent; root NULL ⇒ environment default `best_selling` |
| `facet_config` | jsonb | N | `{"mode":"inherit","facets":[],"hidden":[]}` | JSON schema §5.1.1 | Category page facets |
| `layout_key` | text | Y | NULL | ≤ 64, `[a-z0-9_]+` | Storefront template hint (e.g. `landing`, `grid_large`), opaque to platform |
| `seo_title` [T] | text | Y | NULL | ≤ 70 | 01 §13 |
| `seo_description` [T] | text | Y | NULL | ≤ 300 | |
| `seo_keywords` | text[] | Y | NULL | ≤ 20 items × 50 chars | |
| `og_image_asset_id` | uuid | Y | NULL | FK → asset.id ON DELETE SET NULL | Defaults to background image |
| `canonical_url` | text | Y | NULL | absolute https URL ≤ 2 048 | Override |
| `noindex` | boolean | N | false | | Robots noindex |
| `structured_data_overrides` | jsonb | Y | NULL | ≤ 16 KB; must be JSON object | Merged into generated JSON-LD |
| `children_count` | integer | N | 0 | ≥ 0 | Cache: direct children |
| `product_count_direct` | integer | N | 0 | ≥ 0 | Cache: non-deleted products with primary or additional membership = this node |
| `product_count_total` | integer | N | 0 | ≥ 0 | Cache: distinct non-deleted products in this node incl. descendants |
| `counts_refreshed_at` | timestamptz | Y | NULL | | Last cache refresh |
| `external_reference` | text | Y | NULL | ≤ 255; unique per env when not null | ERP/PIM ID |
| ＋ standard columns | | | | | `version`, `metadata`, `private_metadata`, audit columns |

Indexes:

| Name | Columns | Notes |
|---|---|---|
| `category_pk` | (id) | |
| `category_slug_uq` | (environment_id, slug) UNIQUE | |
| `category_slug_path_uq` | (environment_id, slug_path) UNIQUE | Storefront routing |
| `category_extref_uq` | (environment_id, external_reference) UNIQUE WHERE external_reference IS NOT NULL | |
| `category_parent_sort_ix` | (environment_id, parent_id, sort_order, id) | Children listing |
| `category_path_ix` | (environment_id, path text_pattern_ops) | Prefix (descendant) queries |
| `category_depth_ix` | (environment_id, depth) | Level queries |
| `category_name_trgm_ix` | GIN (name gin_trgm_ops) | Dashboard search |

#### 5.1.1 `facet_config` JSON schema

```json
{
  "mode": "inherit | extend | replace",
  "facets": [
    {
      "type": "attribute | price | brand | category | in_stock | on_sale | rating | tag",
      "attribute": "atr_…",                 // required when type = attribute
      "display": "checkbox | radio | swatch | range_slider | range_buckets | toggle | stars",
      "label_override": { "en": "Size", "pl": "Rozmiar" },   // optional, per locale
      "collapsed": false,
      "max_visible_values": 10,              // 1..100, "show more" beyond
      "value_sort": "count_desc | alpha_asc | manual",       // manual = F06 attribute_value.sort_order
      "buckets": [ {"to": "50"}, {"from": "50", "to": "100"}, {"from": "100"} ]  // optional, range types only
    }
  ],
  "hidden": ["atr_…"]                        // attributes inherited from ancestors to suppress (mode = extend)
}
```

Validation (`INVALID`, field `facet_config.facets[i].…`):

| Rule | Error message |
|---|---|
| `mode` ∈ {inherit, extend, replace} | "Unknown facet mode." |
| `facets` ≤ 30 entries; no duplicate (type, attribute) | "Duplicate facet." |
| `type = attribute` ⇒ attribute exists, `attribute_type = product_type`, `filterable_in_storefront = true` (F06) | "Attribute is not filterable in storefront." |
| `display` compatible with facet kind (F06 facet behaviour): term → checkbox/radio/swatch; range → range_slider/range_buckets; boolean → toggle; rating → stars; price → range_slider/range_buckets | "Display '{display}' is not valid for this facet." |
| `swatch` only for swatch attributes | |
| `buckets` only for range facets; ascending, non-overlapping, ≤ 20 | "Buckets must be ascending and non-overlapping." |
| `hidden` only allowed when mode = extend | |
| `mode = inherit` ⇒ `facets` must be empty | "Remove facets or switch mode to extend/replace." |

### 5.2 `category_translation`

Per 01 §12. PK (`category_id`, `locale`).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | FK → environment.id | |
| `category_id` | uuid | N | | FK → category.id ON DELETE CASCADE | |
| `locale` | text | N | | BCP-47; must be in `environment_locale` and ≠ default locale | |
| `name` | text | Y | NULL | ≤ 250 | NULL = fallback |
| `description` | jsonb | Y | NULL | rich text | |
| `description_plaintext` | text | Y | NULL | | |
| `background_alt` | text | Y | NULL | ≤ 255 | |
| `seo_title` | text | Y | NULL | ≤ 70 | |
| `seo_description` | text | Y | NULL | ≤ 300 | |
| `slug` | text | Y | NULL | slug regex; unique per (env, locale) when not null | Localized slug |
| `slug_path` | text | Y | NULL | unique per (env, locale) when not null | Cached localized path; each segment = ancestor's localized slug ?? default slug |
| `translated_by` | text | N | 'human' | enum(human, machine) | |
| `status` | text | N | 'published' | enum(draft, published) | Draft translations are not served |
| `source_hash` | text | N | | sha256 of default-locale values | Outdated detection |
| `updated_at` | timestamptz | N | now() | | |

Indexes: PK (environment_id, category_id, locale); `category_tr_slug_uq` (environment_id, locale, slug) UNIQUE WHERE slug IS NOT NULL; `category_tr_slug_path_uq` (environment_id, locale, slug_path) UNIQUE WHERE slug_path IS NOT NULL.

Note: `slug_path` translation is recomputed for the node and all descendants whenever any localized or default slug on the chain changes (§8.3).

### 5.3 `category_product_pin` — **NEW — not in registry**

Purpose: manual positions of products at the top of a category listing (default sort only).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `category_id` | uuid | N | | FK → category.id ON DELETE CASCADE | |
| `product_id` | uuid | N | | FK → product.id ON DELETE CASCADE | Must be "in category" (incl. descendants) at pin time |
| `position` | integer | N | | CHECK 1..500 | 1 = first |
| `pinned_at` | timestamptz | N | now() | | |
| `pinned_by` | actor_ref | Y | | | `pinned_by_type`, `pinned_by_id` |

Indexes: PK (environment_id, category_id, product_id); `cpp_position_uq` (environment_id, category_id, position) UNIQUE DEFERRABLE INITIALLY DEFERRED; `cpp_product_ix` (environment_id, product_id).

Notes: max 500 pins per category. Pins are automatically removed when the product stops being in the category (incl. descendants) or is hard-purged; soft-deleted products keep their pin (restorable) but are skipped.

### 5.4 `product_category`

Purpose: **additional** (secondary) category memberships. The primary category is `product.primary_category_id` (F07) and is **never** duplicated here.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `product_id` | uuid | N | | FK → product.id ON DELETE CASCADE | |
| `category_id` | uuid | N | | FK → category.id ON DELETE CASCADE | ≠ product.primary_category_id (BR-F08-07) |
| `sort_order` | smallint | N | 0 | 0..19 | Order of additional categories on the product (display only) |
| `created_at` | timestamptz | N | now() | | |
| `created_by` | actor_ref | Y | | | |

Indexes: PK (environment_id, product_id, category_id); `product_category_cat_ix` (environment_id, category_id, product_id).

### 5.5 `collection`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | API prefix `col_` |
| `environment_id` | uuid | N | | | |
| `name` [T] | text | N | | 1..250 | |
| `slug` | text | N | | slug regex; unique per env | |
| `description` [T] | jsonb | Y | NULL | rich text ≤ 256 KB | |
| `description_plaintext` | text | Y | NULL | | |
| `kind` | text | N | 'manual' | enum(manual, smart) | |
| `rule_match` | text | Y | NULL | enum(all, any); NOT NULL iff kind = smart | Combine rules with AND (all) / OR (any) |
| `evaluation_scope` | text | Y | NULL | enum(global, per_channel); NOT NULL iff kind = smart | §3.1 |
| `sort_strategy` | text | N | 'manual' | enum(manual, best_selling, newest, price_asc, price_desc, name_asc, name_desc, rating_desc) | Listing order |
| `best_selling_window_days` | smallint | N | 30 | 7..365 | Window for best_selling |
| `background_asset_id` | uuid | Y | NULL | FK → asset.id SET NULL; kind image | Collection image / banner |
| `background_alt` [T] | text | Y | NULL | ≤ 255 | |
| `seo_title` [T] | text | Y | NULL | ≤ 70 | |
| `seo_description` [T] | text | Y | NULL | ≤ 300 | |
| `seo_keywords` | text[] | Y | NULL | | |
| `og_image_asset_id` | uuid | Y | NULL | FK → asset.id SET NULL | |
| `canonical_url` | text | Y | NULL | | |
| `noindex` | boolean | N | false | | |
| `structured_data_overrides` | jsonb | Y | NULL | ≤ 16 KB | |
| `rule_fields` | text[] | N | '{}' | | Derived: distinct rule fields (dependency index for incremental materialization) |
| `rules_version` | integer | N | 0 | | Bumped on every rule/scope/match change |
| `materialization_status` | text | N | 'idle' | enum(idle, pending, running, failed) | §7.2 (manual collections stay `idle`) |
| `materialized_rules_version` | integer | N | 0 | | rules_version of last successful full run |
| `materialized_at` | timestamptz | Y | NULL | | Last successful full run |
| `materialization_error` | jsonb | Y | NULL | `{code, message, at}` | Last failure |
| `product_count` | integer | N | 0 | | Cache: distinct members (channel-agnostic, excluding exclusions) |
| `external_reference` | text | Y | NULL | unique per env when not null | |
| ＋ standard columns | | | | | |

Indexes: `collection_slug_uq` (environment_id, slug) UNIQUE; `collection_extref_uq`; `collection_kind_ix` (environment_id, kind); `collection_rule_fields_gin` GIN (rule_fields) WHERE kind = 'smart'; `collection_status_ix` (environment_id, materialization_status) WHERE materialization_status <> 'idle'; `collection_name_trgm_ix`.

### 5.6 `collection_translation`

PK (`collection_id`, `locale`). Columns: `environment_id`, `collection_id` (FK CASCADE), `locale`, `name` ≤ 250, `description` jsonb, `description_plaintext`, `background_alt` ≤ 255, `seo_title` ≤ 70, `seo_description` ≤ 300, `slug` (unique per env+locale when not null), `translated_by` enum(human|machine), `status` enum(draft|published), `source_hash`, `updated_at`. Types/nullability as in §5.2. Index `collection_tr_slug_uq` (environment_id, locale, slug) UNIQUE WHERE slug IS NOT NULL.

### 5.7 `collection_rule`

Purpose: one condition of a smart collection. Combined by `collection.rule_match`.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | Not exposed with prefix; API returns it as `rule_id` (opaque) |
| `environment_id` | uuid | N | | | |
| `collection_id` | uuid | N | | FK → collection.id ON DELETE CASCADE; collection.kind = smart | |
| `position` | smallint | N | | 0..49; unique per collection | Display order |
| `field` | text | N | | enum §8.7.1 | |
| `operator` | text | N | | enum §8.7.2; must be valid for field | |
| `attribute_id` | uuid | Y | NULL | FK → attribute.id ON DELETE CASCADE; required iff field = attribute | |
| `channel_id` | uuid | Y | NULL | FK → channel.id ON DELETE CASCADE | Required for channel-dependent fields when evaluation_scope = global; must be NULL when per_channel |
| `value` | jsonb | Y | NULL | Shape depends on field/operator (§8.7.3); ≤ 16 KB | |
| `is_negated` | boolean | N | false | | Wrap condition in NOT (e.g. "not in brand X") |
| `created_at` / `updated_at` | timestamptz | N | now() | | |

Indexes: PK; `collection_rule_pos_uq` (environment_id, collection_id, position) UNIQUE; `collection_rule_attr_ix` (environment_id, attribute_id) WHERE attribute_id IS NOT NULL; `collection_rule_ref_gin` GIN ((value -> 'ids')) for reverse lookups ("which collections reference brand X").

### 5.8 `collection_product`

Purpose: membership (manual or materialized), pins, exclusions, manual positions.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `collection_id` | uuid | N | | FK → collection.id ON DELETE CASCADE | |
| `product_id` | uuid | N | | FK → product.id ON DELETE CASCADE | |
| `channel_id` | uuid | Y | NULL | FK → channel.id ON DELETE CASCADE | NULL = applies to all channels; set only for rule rows of per_channel collections |
| `source` | text | N | | enum(manual, rule) | manual = merchant-added (manual collections, or pins/exclusions in smart ones); rule = materialized |
| `is_pinned` | boolean | N | false | | Pinned to top in manual position order |
| `is_excluded` | boolean | N | false | CHECK NOT (is_pinned AND is_excluded); only on smart collections; source = manual | Suppresses membership |
| `position` | integer | Y | NULL | ≥ 1 | Manual order: required for manual collections (all rows) and for pinned rows; NULL for unpinned rule rows |
| `matched_at` | timestamptz | Y | NULL | | When a rule row was (re)confirmed |
| `added_at` | timestamptz | N | now() | | |
| `added_by` | actor_ref | Y | | | |

Indexes:

| Name | Columns | Notes |
|---|---|---|
| `collection_product_uq` | (environment_id, collection_id, product_id, coalesce(channel_id, '00000000-0000-0000-0000-000000000000'), source) UNIQUE | One manual row + at most one rule row per channel scope |
| `collection_product_list_ix` | (environment_id, collection_id, is_excluded, is_pinned DESC, position NULLS LAST, product_id) | Listing |
| `collection_product_product_ix` | (environment_id, product_id) | "Collections of product" |
| `collection_product_channel_ix` | (environment_id, collection_id, channel_id) | Per-channel reads |

Notes: a product may have both a `manual` row (pin) and `rule` rows in a smart collection. Effective membership algorithm: §8.9.

### 5.9 `collection_channel_listing`

Per 01 §14.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `collection_id` | uuid | N | | FK → collection.id CASCADE | |
| `channel_id` | uuid | N | | FK → channel.id CASCADE | |
| `is_published` | boolean | N | false | | |
| `published_at` | timestamptz | Y | NULL | | NULL with is_published=true ⇒ set to now() on save; future = scheduled |
| `unpublish_at` | timestamptz | Y | NULL | > published_at | Scheduled end |
| `last_visibility` | boolean | N | false | | Last computed effective visibility (scheduler uses to emit transitions) |
| `created_at` / `updated_at` | timestamptz | N | now() | | |
| `version` | integer | N | 1 | | |

Indexes: PK (environment_id, collection_id, channel_id); `ccl_schedule_ix` (environment_id, published_at) WHERE is_published; `ccl_unpublish_ix` (environment_id, unpublish_at) WHERE unpublish_at IS NOT NULL; `ccl_channel_ix` (environment_id, channel_id, is_published).

### 5.10 `brand`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | API prefix `brd_` |
| `environment_id` | uuid | N | | | |
| `name` [T] | text | N | | 1..250; unique per env case-insensitive (citext index) | |
| `slug` | text | N | | unique per env | |
| `description` [T] | jsonb | Y | NULL | rich text | Brand story |
| `description_plaintext` | text | Y | NULL | | |
| `logo_asset_id` | uuid | Y | NULL | FK → asset.id SET NULL; image | Light-background logo |
| `logo_dark_asset_id` | uuid | Y | NULL | FK → asset.id SET NULL | Dark-mode variant |
| `banner_asset_id` | uuid | Y | NULL | FK → asset.id SET NULL | Brand page hero |
| `website_url` | text | Y | NULL | https URL ≤ 2 048 | |
| `country_of_origin` | char(2) | Y | NULL | FK → country.code | |
| `is_visible` | boolean | N | true | | Brand page & brand facet visibility |
| `is_featured` | boolean | N | false | | Hint for "Top brands" widgets |
| `sort_order` | integer | N | 0 | | Manual order in brand lists |
| `manufacturer_legal_name` | text | Y | NULL | ≤ 256 | GPSR |
| `manufacturer_address` | jsonb | Y | NULL | Address VO (01 §5.1) | GPSR postal address |
| `manufacturer_email` | citext | Y | NULL | email | GPSR electronic contact |
| `manufacturer_contact_url` | text | Y | NULL | https URL | GPSR alt. electronic contact |
| `eu_responsible_person` | jsonb | Y | NULL | `{name, address: Address VO, email, phone?}` | Required by GPSR when manufacturer outside EU (warning only) |
| `seo_title` [T] … `structured_data_overrides` | | | | 01 §13 SEO block | |
| `product_count` | integer | N | 0 | | Cache (non-deleted products) |
| `external_reference` | text | Y | NULL | unique per env | |
| ＋ standard columns | | | | | |

Indexes: `brand_slug_uq`; `brand_name_ci_uq` (environment_id, lower(name)) UNIQUE; `brand_extref_uq`; `brand_visible_sort_ix` (environment_id, is_visible, sort_order, name).

### 5.11 `brand_translation`

PK (`brand_id`, `locale`): `environment_id`, `brand_id` (CASCADE), `locale`, `name`, `description`, `description_plaintext`, `seo_title`, `seo_description`, `slug` (unique per env+locale when not null), `translated_by`, `status`, `source_hash`, `updated_at`.

### 5.12 `tag`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | API prefix `tag_` |
| `environment_id` | uuid | N | | | |
| `name` | text | N | | 1..100; unique per env case-insensitive | Not translatable in v1 (§17 Q5) |
| `slug` | text | N | | unique per env | Used in storefront filters |
| `is_public` | boolean | N | false | | Exposed in Storefront API |
| `color` | text | Y | NULL | `^#[0-9A-Fa-f]{6}$` | Dashboard chip colour |
| `description` | text | Y | NULL | ≤ 500 | Internal note |
| `product_count` | integer | N | 0 | | Cache |
| `created_at`, `updated_at`, `created_by`, `updated_by`, `version` | | | | | Subset of standard columns (no metadata) |

Indexes: `tag_slug_uq`; `tag_name_ci_uq` (environment_id, lower(name)); `tag_public_ix` (environment_id, is_public).

### 5.13 `product_tag`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `product_id` | uuid | N | | FK → product.id CASCADE | |
| `tag_id` | uuid | N | | FK → tag.id CASCADE | |
| `created_at` | timestamptz | N | now() | | |
| `created_by` | actor_ref | Y | | | |

Indexes: PK (environment_id, product_id, tag_id); `product_tag_tag_ix` (environment_id, tag_id, product_id).

### 5.14 ER diagram

```mermaid
erDiagram
    category ||--o{ category : "parent_id"
    category ||--o{ category_translation : "translations"
    category ||--o{ product_category : "additional members"
    category ||--o{ category_product_pin : "pins"
    category ||--o{ product : "primary_category_id (F07)"
    product ||--o{ product_category : ""
    product ||--o{ category_product_pin : ""
    collection ||--o{ collection_translation : ""
    collection ||--o{ collection_rule : "rules (smart)"
    collection ||--o{ collection_product : "members"
    collection ||--o{ collection_channel_listing : "per channel"
    product ||--o{ collection_product : ""
    channel ||--o{ collection_channel_listing : ""
    channel ||--o{ collection_product : "per_channel rule rows"
    channel ||--o{ collection_rule : "channel-dependent rule"
    attribute ||--o{ collection_rule : "attribute rule (F06)"
    brand ||--o{ brand_translation : ""
    brand ||--o{ product : "brand_id (F07)"
    tag ||--o{ product_tag : ""
    product ||--o{ product_tag : ""
    asset ||--o{ category : "background/icon/og (F09)"
    asset ||--o{ collection : "background/og"
    asset ||--o{ brand : "logo/banner/og"

    category {
        uuid id PK
        uuid parent_id FK
        text path
        smallint depth
        text slug
        text slug_path
        int sort_order
        bool is_visible
        text default_sort
        jsonb facet_config
    }
    category_product_pin {
        uuid category_id FK
        uuid product_id FK
        int position
    }
    product_category {
        uuid product_id FK
        uuid category_id FK
        smallint sort_order
    }
    collection {
        uuid id PK
        text kind
        text rule_match
        text evaluation_scope
        text sort_strategy
        text materialization_status
        int rules_version
    }
    collection_rule {
        uuid id PK
        uuid collection_id FK
        text field
        text operator
        uuid attribute_id FK
        uuid channel_id FK
        jsonb value
    }
    collection_product {
        uuid collection_id FK
        uuid product_id FK
        uuid channel_id FK
        text source
        bool is_pinned
        bool is_excluded
        int position
    }
    collection_channel_listing {
        uuid collection_id FK
        uuid channel_id FK
        bool is_published
        timestamptz published_at
        timestamptz unpublish_at
    }
    brand {
        uuid id PK
        text name
        text slug
        bool is_visible
        jsonb manufacturer_address
    }
    tag {
        uuid id PK
        text name
        text slug
        bool is_public
    }
    product_tag {
        uuid product_id FK
        uuid tag_id FK
    }
```

---

## 6. Business rules & invariants

### 6.1 Category tree

| ID | Rule |
|---|---|
| BR-F08-01 | `depth = 0` iff `parent_id IS NULL`; otherwise `depth = parent.depth + 1`. `depth ≤ 9` (10 levels, 01 §15). Violations ⇒ `CATEGORY_MAX_DEPTH`. |
| BR-F08-02 | `path = parent.path || id || '/'` (root: `'/' || id || '/'`). `path` and `depth` are server-maintained and never accepted as input. |
| BR-F08-03 | A category can never be moved under itself or any of its descendants (`new_parent.path LIKE self.path || '%'` ⇒ `CATEGORY_CYCLE`). |
| BR-F08-04 | `slug` unique per environment (not per parent). `slug_path = parent.slug_path || '/' || slug` (root: `slug`). Changing a slug or moving recomputes `slug_path` for the node and all descendants in the same transaction (§8.3). |
| BR-F08-05 | Siblings are ordered by `sort_order ASC, id ASC`. New categories are appended last among siblings (`max(sort_order)+1024`). |
| BR-F08-06 | Effective visibility: a category is visible on the storefront iff it and all ancestors have `is_visible = true`. Hiding a node hides its subtree without changing descendants' own flags. |
| BR-F08-07 | A product's additional categories never include its primary category. Setting `primary_category_id` to a category present in `product_category` removes that row in the same transaction. |
| BR-F08-08 | A product may have at most 20 additional categories (`LIMIT_EXCEEDED` code `TOO_MANY_CATEGORIES`). Duplicates in input are de-duplicated silently. |
| BR-F08-09 | Membership in a descendant implies listing in ancestors when `include_descendants = true`. Merchants should not additionally assign ancestor categories; the dashboard shows an info hint "Product already appears in {ancestor} via {child}" but it is allowed. |
| BR-F08-10 | Category delete requires a children strategy (`move_to_parent` default, or `delete_subtree`) and a products strategy for products whose **primary** category is in the deleted set (`reassign_to_parent` default, `reassign_to` a given category outside the deleted set, or `clear`). Additional memberships and pins of deleted categories are removed. |
| BR-F08-11 | Category delete is blocked with `DEPENDENCY` when any category in the deleted set is referenced by an **active or scheduled** F13 promotion/voucher or an active F11 relation rule, unless `force = true` and the caller also holds `discounts:write` (F13 references are then removed and the promotions are re-validated). Menu items (F21) are never blocking: they are removed by F21 on `category.deleted`. |
| BR-F08-12 | Slug or slug_path changes of a **visible** category create `url_redirect` rows (F21) old→new (301) for default and localized paths unless `create_redirects = false` in the request. Deleting a visible category creates redirects to the category picked with `reassign_to`, else per `seo_settings.deleted_entity_behavior.category` (F21 BR-F21-45; default: the parent, or the home page for a root category). |
| BR-F08-13 | All tree-structure mutations (create with parent, move, delete, reorder) for one environment are serialized with an advisory lock `catalog_tree:{environment_id}`; lock wait ≤ 5 s else `CONFLICT` (retryable). |
| BR-F08-14 | Max 10 000 categories per environment (plan-dependent, F03 entitlement `catalog.categories.max`), max 1 000 children per parent. |
| BR-F08-15 | `default_sort = NULL` inherits from nearest ancestor with a value; root fallback `best_selling`. `manual` is not a valid category sort (pins provide manual control). |
| BR-F08-16 | Facet config resolves along the ancestor chain (§8.10). An attribute that loses `filterable_in_storefront` (F06) is silently skipped at resolve time and flagged as a warning in the dashboard; no write fails because of it. |

### 6.2 Category pins

| ID | Rule |
|---|---|
| BR-F08-20 | A product can be pinned in category C only if it is "in C" incl. descendants at pin time (`PRODUCT_NOT_IN_CATEGORY`). |
| BR-F08-21 | Positions are dense 1..n after every pin operation (server renumbers). Max 500 pins per category. |
| BR-F08-22 | Pins apply only when the listing is requested with the default sort; explicit shopper sort (e.g. `price_asc`) ignores pins. |
| BR-F08-23 | When membership changes such that a pinned product is no longer in C, its pin is deleted (async, ≤ 60 s) and `category.pins_changed` is emitted. Non-visible pinned products are skipped in storefront output but keep their pin. |

### 6.3 Collections

| ID | Rule |
|---|---|
| BR-F08-30 | `kind = manual` ⇒ no rules, `rule_match`/`evaluation_scope` NULL, all `collection_product` rows have `source = manual`, `is_excluded = false`, `position` NOT NULL (dense 1..n). |
| BR-F08-31 | `kind = smart` ⇒ 1..50 rules, `rule_match` and `evaluation_scope` NOT NULL. Manual rows only as pins (`is_pinned = true`) or exclusions (`is_excluded = true`). |
| BR-F08-32 | Channel-dependent fields (`price`, `on_sale`, `discount_percent`, `in_stock`, `published_in_channel`) require `channel_id` when `evaluation_scope = global` and forbid it when `per_channel` (`INVALID` "Channel must be set for this rule" / "Remove channel: this collection is evaluated per channel"). |
| BR-F08-33 | In `per_channel` scope, rule rows are materialized for every channel that has a `collection_channel_listing` row (published or not); adding a listing triggers materialization for that channel; removing deletes those rows. Channel-independent rules in per_channel scope yield identical sets per channel (stored per channel for uniform reads). |
| BR-F08-34 | Rule field `collection` may only target **manual** collections, never the collection itself (`INVALID` "Only manual collections can be referenced"). A manual collection referenced by a smart rule cannot be converted to smart (`DEPENDENCY`). |
| BR-F08-35 | Effective membership (channel X) = (manual rows ∪ rule rows where channel_id IS NULL or = X) − excluded products. Pinned rows first (by position), then the rest by sort strategy (§8.11). |
| BR-F08-36 | `sort_strategy = manual` on a smart collection orders pinned by position, then unpinned rule members by `newest` (no persistent manual position for rule rows). Dashboard explains this. |
| BR-F08-37 | Converting smart → manual: current effective membership (union across channels) is frozen into manual rows ordered by the current sort (default channel); rules are deleted; exclusions dropped. Converting manual → smart: existing manual rows become pins (if ≤ 500) or are dropped (caller chooses `keep_as_pins` bool; > 500 ⇒ must drop). |
| BR-F08-38 | Max 5 000 collections per environment, 500 smart collections (plan-dependent), 50 rules per collection, 500 pins per collection, 50 000 members per manual collection, unlimited (bounded by catalog) per smart collection. |
| BR-F08-39 | Collection visibility per channel per §3.4. `published_at` NULL with `is_published = true` is set to now(). `unpublish_at` must be > `published_at` (`INVALID`). |
| BR-F08-40 | Deleting a collection is blocked by references from active/scheduled F13 promotions/vouchers, active F11 relation rules and smart collections' `collection` rules (`DEPENDENCY` with `details.references`), unless `force=true` (+ `discounts:write` for F13 references). |
| BR-F08-41 | Rule changes never block on materialization: the write commits, status → `pending`, members are recomputed asynchronously; old membership stays served until the new set swaps in atomically per collection (§8.8.3). |
| BR-F08-42 | Smart collection membership considers all non-deleted products regardless of status/visibility; storefront filtering applies visibility at read time. Archived products are excluded from materialization (status = archived ⇒ never a rule member). |

### 6.4 Brands & tags

| ID | Rule |
|---|---|
| BR-F08-50 | Brand name unique per environment case-insensitively; slug unique. |
| BR-F08-51 | Brand delete: products referencing it get `brand_id = NULL` only with `force = true`; otherwise `DEPENDENCY` with product count. Smart rules referencing the brand: rule value entry is removed and collection rematerialized; if a rule becomes empty, the rule is deleted; if the collection ends with 0 rules it is converted to manual with current membership frozen (and a dashboard notification is created). |
| BR-F08-52 | Brand merge (`brand.merge(source_ids → target_id)`): repoints `product.brand_id`, smart-rule values and F11/F13 references (via their reference-replace hooks), creates redirects for visible source brand pages, deletes sources. |
| BR-F08-53 | If a brand has `manufacturer_address.country` outside the EU and `eu_responsible_person` is empty, the dashboard shows a GPSR warning; publishing products is NOT blocked (store may not sell into EU). |
| BR-F08-54 | Tag names unique case-insensitively per environment; `tag.slug` derived from name. Assigning by name via API auto-creates internal tags when `create_missing = true` (requires `tags:write`). |
| BR-F08-55 | Internal tags (`is_public = false`) are never returned by any Storefront API operation nor in storefront search documents; switching a tag to public triggers product reindex (F22) for its products. |
| BR-F08-56 | Max 50 tags per product, 10 000 tags per environment, 10 000 brands per environment. |
| BR-F08-57 | Tag merge repoints `product_tag` rows (deduplicated), smart-rule values, then deletes sources. |

### 6.5 Cross-cutting

| ID | Rule |
|---|---|
| BR-F08-60 | All count caches (`product_count*`, `children_count`) are eventually consistent (≤ 5 min) and never used for business decisions. |
| BR-F08-61 | Every mutation emits its events through the outbox in the same transaction (01 §9). Bulk ops emit per-entity events plus one summary event where specified. |
| BR-F08-62 | Assets referenced by categories/collections/brands are registered in F09 `asset_usage` (entity_type `category`/`collection`/`brand`, field name) so the asset cannot be hard-deleted while referenced. |
| BR-F08-63 | Staff restricted to channels (F02 role_assignment.channel_ids) can read all categories/brands/tags but can only modify `collection_channel_listing` rows of their channels; collection structural edits (rules, products) require an unrestricted role. |

---

## 7. State machines

### 7.1 Collection visibility per channel (`collection_channel_listing`)

```mermaid
stateDiagram-v2
    [*] --> NotListed
    NotListed --> Hidden: listing created (is_published=false)
    NotListed --> Scheduled: listing created, is_published=true, published_at > now
    NotListed --> Live: listing created, is_published=true, published_at <= now
    Hidden --> Scheduled: publish with future published_at
    Hidden --> Live: publish (published_at <= now)
    Scheduled --> Live: scheduler: published_at reached  / emit collection.published
    Scheduled --> Hidden: unpublish
    Live --> Hidden: unpublish / emit collection.unpublished
    Live --> Ended: scheduler: unpublish_at reached / emit collection.unpublished
    Ended --> Live: unpublish_at cleared or moved to future (is_published still true)
    Ended --> Hidden: unpublish
    Hidden --> NotListed: listing removed
    Scheduled --> NotListed: listing removed
    Live --> NotListed: listing removed / emit collection.unpublished
    Ended --> NotListed: listing removed
```

- States are derived (not stored), from `is_published`, `published_at`, `unpublish_at`, now. `last_visibility` stores the last emitted value; the scheduler (every minute) finds rows where computed visibility ≠ `last_visibility`, updates it and emits `collection.published`/`collection.unpublished` with `data.channel_id`.
- Dashboard labels: Not listed (grey), Hidden (grey outline), Scheduled (blue, "from 24 Dec 00:00"), Live (green), Ended (amber).

### 7.2 Smart collection materialization (`collection.materialization_status`)

```mermaid
stateDiagram-v2
    [*] --> idle: created (manual) 
    [*] --> pending: created (smart)
    idle --> pending: rules/scope/match changed, channel listing added (per_channel), manual rematerialize, nightly rebuild
    pending --> running: worker picks job (lock collection)
    running --> idle: success / swap members, emit collection.products_changed (if diff)
    running --> failed: error (timeout 10 min, invalid reference)
    failed --> pending: retry (auto: 1 min, 5 min, 30 min; then manual)
    running --> pending: rules_version changed during run (result discarded)
    idle --> idle: incremental update (per-product, no status change)
```

- Incremental per-product updates (§8.8.2) do not change status; they are skipped while status ∈ {pending, running} (the full run will include the change) — they are queued and replayed after the run if `event.occurred_at > run.started_at`.

### 7.3 Category lifecycle

Categories have no status machine: they exist (visible/hidden) or are deleted. Brands and tags likewise.

---

## 8. Algorithms & computations

### 8.1 Create category

```pseudo
function createCategory(input):
  lock("catalog_tree:" + env)
  parent = input.parent_id ? load(category, input.parent_id) : null
  depth = parent ? parent.depth + 1 : 0
  if depth > 9: error CATEGORY_MAX_DEPTH {max_depth: 10}
  if parent and parent.children_count >= 1000: error LIMIT_EXCEEDED
  slug = input.slug ?? slugify(input.name)            // 01 §3
  slug = ensureUnique(category, slug)                 // appends -2, -3 … only when slug was auto-generated; explicit duplicate ⇒ UNIQUE
  id = uuidv7()
  path = (parent ? parent.path : "/") + id + "/"
  slug_path = parent ? parent.slug_path + "/" + slug : slug
  sort_order = input.position ? placeAt(parent, input.position) : maxSiblingSort(parent) + 1024
  insert category(...)
  parent?.children_count += 1
  emit category.created
```

### 8.2 Reorder siblings

```pseudo
function reorder(category_id, new_index):              // index among siblings, 0-based
  siblings = children(parent_of(category_id)) ordered, excluding self
  prev = siblings[new_index-1]?.sort_order; next = siblings[new_index]?.sort_order
  if prev == null: s = (next ?? 1024) - 1024
  elif next == null: s = prev + 1024
  elif next - prev >= 2: s = floor((prev + next) / 2)
  else: renumber all siblings with step 1024 then recompute   // rare
  update sort_order = s
  emit category.updated {changes: {sort_order: [old, new]}}
```

### 8.3 Move subtree (path recompute & cycle prevention)

```pseudo
function moveCategory(id, new_parent_id | null, position?, create_redirects = true):
  lock("catalog_tree:" + env)
  node = load(category, id)
  newParent = new_parent_id ? load(category, new_parent_id) : null
  if newParent and (newParent.id == node.id or newParent.path startsWith node.path):
      error CATEGORY_CYCLE
  subtreeHeight = max(depth) over descendants(node) incl. self - node.depth   // single query: path LIKE node.path || '%'
  newDepth = newParent ? newParent.depth + 1 : 0
  if newDepth + subtreeHeight > 9: error CATEGORY_MAX_DEPTH {required_depth: newDepth+subtreeHeight+1, max: 10}
  oldPath = node.path; oldSlugPath = node.slug_path
  newPath = (newParent ? newParent.path : "/") + node.id + "/"
  newSlugPath = newParent ? newParent.slug_path + "/" + node.slug : node.slug
  delta = newDepth - node.depth
  // one set-based statement for the whole subtree
  UPDATE category
     SET path = newPath || substr(path, length(oldPath)+1),
         depth = depth + delta,
         slug_path = newSlugPath || substr(slug_path, length(oldSlugPath)+1),
         updated_at = now(), version = version + 1
   WHERE environment_id = env AND path LIKE oldPath || '%'
  update node.parent_id = new_parent_id, sort_order = position-based (8.2)
  recomputeLocalizedSlugPaths(subtree)                 // for each locale with any localized slug on new chain
  adjust children_count on old & new parent
  if create_redirects:
      for each c in subtree where effectiveVisible(c) before move:
          F21.createRedirect(from="/" + categoryRoutePrefix + old c.slug_path, to=new, 301)   // + localized paths
  enqueue recountCategoryCaches(old ancestors ∪ new ancestors)
  enqueue rematerialize smart collections whose rule_fields contains "category" with include_descendants=true referencing any ancestor (old or new) — see 8.8.2
  enqueue reindex (F22) of products in subtree (category ancestry changed)
  enqueue pinCleanup(old ancestors)                    // products may no longer be in old ancestors
  emit category.moved {old_parent_id, new_parent_id, subtree_size}
  emit category.updated for node (changes.parent_id) — descendants get NO per-node event (subtree summarized in category.moved.data.descendant_ids, max 1000 listed, truncated flag)
```

Complexity: one UPDATE over subtree rows using `category_path_ix`; subtrees ≤ 10 000 rows complete < 2 s.

### 8.4 Breadcrumbs

```pseudo
function breadcrumbs(category, locale):
  ids = split(trim(category.path, "/"), "/")           // root … self, length = depth+1
  rows = select id, name, slug, slug_path (+ translation for locale) from category where id in ids
  return order rows by position in ids → [{id, name: tr.name ?? name, slug: tr.slug ?? slug, url_path: tr.slug_path ?? slug_path}]
```

- Product breadcrumbs (F07 PDP, JSON-LD BreadcrumbList) use `product.primary_category_id`; if NULL → only Home › Product.
- If any ancestor is not effectively visible, the storefront breadcrumb stops at the deepest visible ancestor (hidden nodes are omitted, never exposed).

### 8.5 Delete category (strategies)

```pseudo
function deleteCategory(id, children_strategy = "move_to_parent", products_strategy = "reassign_to_parent",
                        reassign_to_id = null, force = false, dry_run = false, create_redirects = true):
  lock("catalog_tree:" + env)
  node = load(id)
  deleted = children_strategy == "delete_subtree" ? descendants(node) incl. self : [node]
  deletedIds = ids(deleted)
  if products_strategy == "reassign_to":
      target = load(reassign_to_id)
      if target.id in deletedIds: error INVALID "Target category is being deleted"
  if products_strategy == "reassign_to_parent":
      target = node.parent  (may be null ⇒ behaves like clear)
  refs = ReferenceRegistry.find(entity_type="category", ids=deletedIds)   // F13, F11 (blocking), F21 (non-blocking)
  blocking = refs.filter(r => r.blocking)
  impact = {
    categories_deleted: len(deleted),
    children_moved: children_strategy == "move_to_parent" ? children_count(node) : 0,
    products_primary_reassigned: count(product where primary_category_id in deletedIds and deleted_at is null),
    additional_memberships_removed: count(product_category where category_id in deletedIds),
    pins_removed: count(category_product_pin where category_id in deletedIds),
    references: refs
  }
  if dry_run: return impact
  if blocking and not (force and hasPermission("discounts:write")): error DEPENDENCY {references: blocking}
  if children_strategy == "move_to_parent":
      for child in children(node) ordered: moveCategory(child.id, node.parent_id, position=after-last, create_redirects)   // reuses 8.3 under same lock
  // products
  UPDATE product SET primary_category_id = target?.id (NULL for clear), updated_at = now(), version+1
   WHERE primary_category_id IN deletedIds          (F07 service call; emits product.updated per product, batched)
  if target: DELETE product_category WHERE product_id IN (reassigned) AND category_id = target.id   // BR-F08-07
  DELETE product_category WHERE category_id IN deletedIds
  DELETE category_product_pin WHERE category_id IN deletedIds
  if force: F13/F11 reference removal hooks
  if create_redirects: for visible deleted nodes: redirect old slug_path → (target ?? parent)?.slug_path (skip when none)
  DELETE category WHERE id IN deletedIds ORDER BY depth DESC
  adjust parent's children_count; enqueue recount ancestors; rematerialize collections with category rules on deletedIds (rule values pruned, BR-F08-51 analogue)
  emit category.deleted for each deleted node (data: snapshot + {strategy, target_category_id})
  return impact
```

Synchronous limit: if `products_primary_reassigned > 5 000` or `categories_deleted > 200`, the request returns `202` with a `bulk_operation` (F23) id and runs async; the dashboard shows progress.

### 8.6 Products in category (query semantics)

```sql
-- :cat_path = category.path, :include_desc boolean
WITH cats AS (
  SELECT id FROM category
   WHERE environment_id = :env
     AND (CASE WHEN :include_desc THEN path LIKE :cat_path || '%' ELSE id = :cat_id END)
)
SELECT p.id FROM product p
 WHERE p.environment_id = :env AND p.deleted_at IS NULL
   AND ( p.primary_category_id IN (SELECT id FROM cats)
         OR EXISTS (SELECT 1 FROM product_category pc WHERE pc.environment_id = :env
                     AND pc.product_id = p.id AND pc.category_id IN (SELECT id FROM cats)) )
-- storefront adds: visible in channel (F07 §B) and facet filters (F06), handled by F22 index when enabled
```

- In the F22 search document each product carries `category_ids_all` = primary + additional categories **and all their ancestors**, so "in category incl. descendants" is a single term filter `category_ids_all = C`; direct-only uses `category_ids_direct`.
- Effective visibility of the category is checked once (404 if hidden); products are not filtered by the visibility of *other* categories they belong to.

### 8.7 Smart collection rule language

#### 8.7.1 Fields

| `field` | Channel-dep. | Value shape (§8.7.3) | Allowed operators | Semantics |
|---|---|---|---|---|
| `product_type` | no | `ids` | in, not_in | `product.product_type_id` |
| `product_kind` | no | `values` (standard, gift_card, bundle, digital, service) | in, not_in | `product_type.kind` (F06) |
| `category` | no | `ids` + `include_descendants` (default true) | in, not_in | Primary or additional membership (§8.6) |
| `primary_category` | no | `ids` + `include_descendants` | in, not_in | Only `primary_category_id` |
| `brand` | no | `ids` | in, not_in, is_set, is_not_set | `product.brand_id` |
| `tag` | no | `ids` | in (any of), all_of, not_in | `product_tag` |
| `collection` | no | `ids` (manual collections only) | in, not_in | Member of a manual collection |
| `attribute` | no | depends on F06 input type (below) | see below | Product-level attribute values; **and** variant-level values (any variant matches) when `value.level = "any"` (default `product` for product-level attributes, `variant` for variant attributes — determined from product type assignment) |
| `name` | no | `text` | contains, starts_with, eq | Default-locale name, case-insensitive |
| `sku` | no | `text` | starts_with, eq, contains | Any variant SKU |
| `created_at` | no | `date` / `days` / range | gte, lte, between, within_last_days, older_than_days | `product.created_at` |
| `rating` | no | `number` (0–5) | gte, lte, between | `product.rating_average` (F07 cache) |
| `review_count` | no | `number` (int) | gte | `product.rating_count` |
| `metadata` | no | `{key, value?}` | eq, is_set, is_not_set | Public metadata key (string compare) |
| `variant_count` | no | `number` | gte, lte | Non-deleted variants |
| `price` | **yes** | `money` range | gte, lte, between | Min effective variant price in channel: `discounted_price_amount ?? price_amount` over purchasable variants (F07 `product_channel_listing.discounted_price_min`) |
| `on_sale` | **yes** | `boolean` | eq | Any purchasable variant with `discounted_price_amount < price_amount` OR `compare_at_amount > price_amount` |
| `discount_percent` | **yes** | `number` (0–100) | gte | Max over variants of `(1 − effective/max(price, compare_at)) × 100` |
| `in_stock` | **yes** | `boolean` | eq | F10: any variant available in channel's warehouses (or `track_inventory = false`, or backorder allowed) |
| `published_in_channel` | **yes** | `boolean` | eq | Product visible in channel (F07 §B) — useful for "unpublished items" internal collections |

Attribute operators by F06 input type:

| F06 input_type | Operators | `value` |
|---|---|---|
| dropdown, swatch, multiselect | in (any), all_of (multiselect only), not_in, is_set, is_not_set | `{"value_ids":["atv_…"]}` |
| boolean | eq | `{"bool": true}` |
| numeric | gte, lte, between, eq, is_set | `{"from":"10","to":"20","unit":"cm"}` — compared on F06 `numeric_value_base`; `unit` optional, converted to base |
| date, date_time | gte, lte, between, within_last_days, within_next_days | `{"from":"2026-01-01","to":"2026-03-31"}` or `{"days":30}` |
| reference, multi_reference | in, not_in, is_set | `{"ids":["prd_…","brd_…"]}` (entity per attribute's reference type) |
| plain_text, url, email | eq, contains, is_set, is_not_set | `{"text":"organic"}` (default locale) |
| rich_text, file | is_set, is_not_set | `null` |

#### 8.7.2 Operators

`in`, `not_in`, `all_of`, `eq`, `contains`, `starts_with`, `gte`, `lte`, `between` (inclusive), `is_set`, `is_not_set`, `within_last_days`, `within_next_days`, `older_than_days`. `is_negated` wraps any rule in NOT.

#### 8.7.3 Rule JSON examples (API input `rules[]`)

"Red or burgundy dresses under 200 PLN, in stock" (global scope, PL channel explicit):

```json
{
  "kind": "smart",
  "rule_match": "all",
  "evaluation_scope": "global",
  "rules": [
    { "field": "category", "operator": "in", "value": { "ids": ["cat_dresses"], "include_descendants": true } },
    { "field": "attribute", "attribute": "slug:color", "operator": "in",
      "value": { "value_ids": ["slug:red", "slug:burgundy"] } },
    { "field": "price", "operator": "lte", "channel": "chn_pl", "value": { "amount": "200.00", "currency": "PLN" } },
    { "field": "in_stock", "operator": "eq", "channel": "chn_pl", "value": { "bool": true } }
  ]
}
```

"Sale" evaluated per channel, excluding gift cards:

```json
{
  "kind": "smart", "rule_match": "all", "evaluation_scope": "per_channel",
  "rules": [
    { "field": "on_sale", "operator": "eq", "value": { "bool": true } },
    { "field": "product_kind", "operator": "not_in", "value": { "values": ["gift_card"] } }
  ]
}
```

"New arrivals" (last 30 days) OR tagged "new-in":

```json
{
  "kind": "smart", "rule_match": "any", "evaluation_scope": "global",
  "rules": [
    { "field": "created_at", "operator": "within_last_days", "value": { "days": 30 } },
    { "field": "tag", "operator": "in", "value": { "ids": ["slug:new-in"] } }
  ]
}
```

"Screens 55–65 inch from Samsung or LG with rating ≥ 4":

```json
{
  "kind": "smart", "rule_match": "all", "evaluation_scope": "global",
  "rules": [
    { "field": "attribute", "attribute": "slug:screen-size", "operator": "between",
      "value": { "from": "55", "to": "65", "unit": "in" } },
    { "field": "brand", "operator": "in", "value": { "ids": ["slug:samsung", "slug:lg"] } },
    { "field": "rating", "operator": "gte", "value": { "number": "4" } }
  ]
}
```

Value validation: every referenced id must exist in the environment (`NOT_FOUND`, field `rules[i].value.ids[j]`); `ids` ≤ 500 per rule; `money.currency` must equal the rule channel's currency (`CURRENCY_MISMATCH`); `days` 1..3650; numeric `from ≤ to`; `attribute` must be `attribute_type = product_type` and be assigned to at least one product type (warning only if not).

#### 8.7.4 Compilation & evaluation

```pseudo
function compile(collection, channel?) -> Predicate:
  preds = [compileRule(r, channel ?? r.channel_id) for r in collection.rules]
  preds = [r.is_negated ? NOT(p) : p for (r, p)]
  return collection.rule_match == "all" ? AND(preds) : OR(preds)

function compileRule(r, ch) -> Predicate:   // produces a SQL WHERE fragment over product p, AND a search-index query
  switch r.field:
    product_type:  p.product_type_id IN ids
    category:      EXISTS membership in cats(ids, include_descendants)       // §8.6
    brand:         p.brand_id IN ids | IS [NOT] NULL
    tag(in):       EXISTS product_tag WHERE tag_id IN ids
    tag(all_of):   (SELECT count(DISTINCT tag_id) FROM product_tag WHERE tag_id IN ids AND product_id=p.id) = len(ids)
    attribute:     EXISTS (product_attribute_value pav JOIN attribute_value av …) per F06 storage,
                   or variant_attribute_value for variant-level attributes (any non-deleted variant)
    price:         pcl(ch).discounted_price_min BETWEEN …  (F07 caches; currency = channel currency)
    on_sale:       EXISTS vcl(ch) for purchasable variants with discounted < price OR compare_at > price
    in_stock:      F10 AvailabilityService.inStockPredicate(ch)  (SQL fragment over stock + channel_warehouse)
    created_at:    p.created_at >= now() - days … (evaluated at run time; see nightly refresh 8.8.4)
    …
  base filter always: p.environment_id = env AND p.deleted_at IS NULL AND p.status <> 'archived'
```

- Evaluation is set-based (one query per collection per channel scope) for full runs and point-based (`predicate(p)` for one product) for incremental runs. Both share the same compiled predicate to guarantee identical results.
- Time-relative rules (`within_last_days`, `older_than_days`, `within_next_days`) make membership time-dependent: such collections are flagged `time_dependent` (derived from rules) and re-run fully every night and additionally every hour when the rule window is ≤ 7 days.

### 8.8 Materialization

#### 8.8.1 Full run

```pseudo
function materializeFull(collection_id):
  c = lockForUpdate(collection)                       // advisory lock "collection_mat:{id}"
  if c.kind != smart: return
  c.materialization_status = running; run_version = c.rules_version; started_at = now()
  channels = c.evaluation_scope == per_channel ? listingChannels(c) : [null]
  newRows = []
  for ch in channels:
      ids = SELECT p.id FROM product p WHERE compile(c, ch)  -- streamed in pages of 10 000
      newRows += [(c.id, pid, ch, source=rule) for pid in ids]
  if reload(c).rules_version != run_version: status = pending; return      // stale, re-queued
  diff = computeDiff(existing rule rows, newRows)     // added, removed per channel
  in one transaction:
      DELETE removed rule rows; INSERT added rows (matched_at = now()); UPDATE matched_at for kept rows (batched)
      c.product_count = count distinct effective members (excluding exclusions)
      c.materialization_status = idle; materialized_rules_version = run_version; materialized_at = now(); error = null
  if diff not empty:
      emit collection.products_changed {added: [...≤1000], removed: [...≤1000], added_count, removed_count, channel_ids, truncated}
      F22.reindexProducts(diff.added ∪ diff.removed)  (collection_ids field)
      enqueue F13 catalogue-promotion recompute for promotions referencing c (via collection.products_changed consumer)
  on error: status = failed; materialization_error = {code, message, at}; schedule retry (1, 5, 30 min)
```

Timeout 10 min per run; collections with > 200 000 matches are allowed but the run streams and swaps in chunks within one transaction per channel.

#### 8.8.2 Incremental (event-driven)

| Consumed event | Affected rule fields | Products to re-evaluate |
|---|---|---|
| `product.created`, `product.updated` (any of: product_type_id, brand_id, primary_category_id, status, name, metadata, rating cache, attributes) | fields mapped from `data.changes` keys (`attributes` → `attribute` with changed attribute ids) | the product |
| `product.deleted` / `product.archived` | all | remove all rule rows of the product |
| `product.restored` | all | the product |
| internal F08: product_category / product_tag changes | `category`, `tag` | the product |
| `variant.created/updated/deleted` (sku, attributes) | `sku`, `attribute`(variant-level), `variant_count`, `price`, `on_sale`, `in_stock` | parent product |
| `variant.price_changed`, `variant.channel_listing.updated`, `product.channel_listing.updated` | `price`, `on_sale`, `discount_percent`, `published_in_channel` | product (only the event's channel for per_channel scope) |
| `promotion.started` / `promotion.ended` (F13) | `price`, `on_sale`, `discount_percent` | handled via the resulting `variant.price_changed` events (F13 updates discounted caches → F07 emits); additionally F08 enqueues a full run for collections with those fields when > 5 000 variants affected (event `data.affected_variant_count`) |
| `variant.out_of_stock`, `variant.back_in_stock`, `stock.updated` (only when availability flipped) | `in_stock` | product (event channel) |
| `category.moved`, `category.deleted` | `category`, `primary_category` with include_descendants | full run of collections whose category rules reference any old/new ancestor or deleted id |
| `collection.products_changed` of a **manual** collection | `collection` | the changed products, in smart collections referencing it |
| `review.published` → F07 rating cache → `product.updated(changes.rating_average)` | `rating`, `review_count` | the product |
| `attribute.value.deleted`, `attribute.values_merged` (F06) | `attribute` | full run of collections referencing that attribute; merged value ids rewritten in rule values |
| `brand.deleted`, `tag.deleted`, `brand.merged`, `tag.merged` | brand / tag | rule values rewritten; full run |

```pseudo
on event e:
  fields = affectedFields(e)
  if fields empty: return
  candidates = SELECT id FROM collection WHERE environment_id = env AND kind = 'smart'
                AND rule_fields && fields AND materialization_status IN ('idle','failed')
  for c in candidates (batched; debounce key (c.id, product_id) for 5 s):
      for ch in scopeChannels(c, e.channel_id):
          matches = evaluatePoint(compile(c, ch), product_id)
          upsert / delete rule row (c, product_id, ch)
      if changed: accumulate into per-collection change buffer
  flush buffers every 10 s or 500 items → emit collection.products_changed (batched), update product_count, F22 reindex
  collections in pending/running: append (c.id, product_id, occurred_at) to replay queue
```

Latency targets: event → membership updated p95 ≤ 60 s, p99 ≤ 5 min; full run of a 50 000-match collection ≤ 3 min; rule edit → preview count ≤ 2 s (§8.12).

#### 8.8.3 Atomic swap & read consistency

- Storefront/admin reads always read committed `collection_product` rows; a full run swaps a collection's rule rows inside one transaction per channel scope, so readers see either the old or the new set, never a partial mix.

#### 8.8.4 Nightly rebuild

```pseudo
cron daily at 03:00 store timezone (F05) per environment, jittered ±30 min:
  for c in smart collections ordered by last materialized_at asc:
      enqueue materializeFull(c)          // concurrency per env: 4 workers
  report drift: if a nightly full run changes > 0 rows for a collection NOT time_dependent,
     log metric "materialization_drift" (indicates missed incremental events) and audit-free system note
hourly: full run for time_dependent collections whose smallest window ≤ 7 days
```

### 8.9 Effective collection membership (read)

```pseudo
function members(collection, channel):
  rows = collection_product WHERE collection_id = c AND (channel_id IS NULL OR channel_id = channel)
  excluded = {r.product_id | r.is_excluded}
  pinned = sort by position {r.product_id | r.is_pinned} − excluded
  rest   = distinct {r.product_id | not r.is_pinned and not r.is_excluded} − pinned − excluded
  visible filter (storefront): keep products visible in channel (F07 §B)
  return pinned ++ sortBy(rest, collection.sort_strategy, channel)
```

### 8.10 Facet config resolution (inheritance)

```pseudo
function effectiveFacets(category, channel):
  chain = ancestors(category) root→self
  result = defaultFacets(channel)                       // F22 search_settings channel defaults; if none: AUTO
  for node in chain:
      cfg = node.facet_config
      switch cfg.mode:
          inherit: continue                             // keep result
          replace: result = cfg.facets
          extend:  result = (result − cfg.hidden attributes) ++ [f for f in cfg.facets if f not already in result (by type+attribute)]
  result = [f for f in result if valid(f)]              // attribute still filterable_in_storefront (BR-F08-16)
  return result

AUTO default (no F22 defaults):
  facets = [price, brand(if ≥2 brands in category), in_stock] ++
           attributes with filterable_in_storefront assigned (product or variant level) to product types
           of products in the category, ordered by attribute.storefront position then name; max 15
```

Facet values & counts are computed by F06 `products.facets` (F22 engine) with the category filter applied; F08 only decides **which** facets and **how** they display.

### 8.11 Sort strategies

| Strategy | Key (per channel) | Source | Ties |
|---|---|---|---|
| `manual` | `position` (collections only) | collection_product | product.id |
| `best_selling` | Σ units sold in last N days (`collection.best_selling_window_days`; categories: 30) desc | F22 `analytics_daily_product` (channel-specific; refreshed hourly into a sort cache) | newest |
| `newest` | `product_channel_listing.published_at` desc (fallback `product.created_at`) | F07 | product.id desc |
| `price_asc` / `price_desc` | `product_channel_listing.discounted_price_min ?? price_min` | F07 caches | name_asc |
| `name_asc` / `name_desc` | localized name (locale of request; collation of locale) | F07 product / translation | product.id |
| `rating_desc` | `rating_average` desc, then `rating_count` desc | F07 cache (from F14) | best_selling |

- Products without a price in the channel sort last for price sorts (they are not visible anyway unless purchasable flags differ).
- Category listing default order: `pins (position asc)` ++ `rest by effective default_sort`. Explicit shopper sort ignores pins (BR-F08-22).
- Storefront sort input values: `default`, `best_selling`, `newest`, `price_asc`, `price_desc`, `name_asc`, `name_desc`, `rating_desc`, `relevance` (only with search query; F22).

### 8.12 Live rule preview

```pseudo
function previewRules(rules_input, scope, rule_match, sample_size = 20, channel_ids?):
  validate as on save (no persistence)
  for ch in (scope == per_channel ? channel_ids ?? all channels : [null]):
      count_total[ch] = SELECT count(*) WHERE compile(...)
      count_visible[ch] = same AND visible in ch  (for global scope: per each requested channel)
      sample[ch] = first sample_size ids by sort strategy
  timeout 2 s ⇒ return {approximate: true, count_lower_bound} using F22 index count
  return {counts: [{channel, total, visible}], sample: [...product cards], approximate}
```

Rate limit: 30 previews/min per user.

### 8.13 Category count caches

```pseudo
recountCategoryCaches(category_ids):                     // debounced 30 s per environment
  for c in category_ids ∪ ancestors:
      product_count_direct = count distinct non-deleted products with primary or additional = c
      product_count_total  = count distinct non-deleted products in c incl. descendants (§8.6)
      children_count = count children
  nightly full recount
```

Storefront per-channel visible counts in the tree (`with_counts=true`) come from the F22 index (facet on `category_ids_all` filtered by visibility in channel), cached 5 min per (channel, root).

### 8.14 Slug & redirects

```pseudo
on category slug change (old → new):
  validate unique; recompute slug_path for node and descendants (single UPDATE with prefix replace as in 8.3)
  if effectiveVisible(node) and create_redirects: redirect each changed slug_path (default + localized)
on collection/brand slug change: redirect "/{route}/old" → "/{route}/new" when visible/published in any channel
route prefixes come from F21 seo_settings (defaults: categories "/c/", collections "/collections/", brands "/brands/")
```

### 8.15 Category JSON-LD (storefront helper)

`category.structured_data` returns, merged with `structured_data_overrides`:

```json
[
  { "@context": "https://schema.org", "@type": "CollectionPage", "name": "Sneakers",
    "description": "…", "url": "https://shop.example.com/c/men/shoes/sneakers",
    "image": "https://cdn…/sneakers.jpg" },
  { "@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
      { "@type": "ListItem", "position": 1, "name": "Men", "item": "https://shop.example.com/c/men" },
      { "@type": "ListItem", "position": 2, "name": "Shoes", "item": "https://shop.example.com/c/men/shoes" },
      { "@type": "ListItem", "position": 3, "name": "Sneakers" } ] }
]
```

Collections produce `CollectionPage`; brands produce `Brand` (`name`, `logo`, `url`, `sameAs: [website_url]`) and `CollectionPage`. Base URL = channel storefront URL (F05).

---

## 9. API

Conventions per 01 §11: prefixed IDs; any ID input also accepts `slug:<slug>` (categories, collections, brands, tags) and `ext:<external_reference>` (categories, collections, brands); writes accept `expected_version` and `Idempotency-Key`; lists use cursor pagination (`first ≤ 100`, `after`), `filter`, `sort`, `search`. Errors `{code, field, message, details}`.

### 9.1 Domain error codes (in addition to standard codes)

| Code | When |
|---|---|
| `CATEGORY_MAX_DEPTH` | Create/move would exceed 10 levels. `details: {max_depth: 10, required_depth}` |
| `CATEGORY_CYCLE` | Move under self/descendant |
| `PRODUCT_NOT_IN_CATEGORY` | Pin of a product that is not in the category (incl. descendants) |
| `TOO_MANY_CATEGORIES` | > 20 additional categories |
| `TOO_MANY_TAGS` | > 50 tags on a product |
| `TOO_MANY_PINS` | > 500 pins |
| `INVALID_RULE` | Field/operator/value combination invalid. `details: {rule_index, reason}` |
| `CURRENCY_MISMATCH` | Money rule currency ≠ channel currency |
| `COLLECTION_KIND_MISMATCH` | Manual-only op on smart collection or vice versa (e.g. `collection.reorder_products` on non-manual sort) |
| `MATERIALIZATION_IN_PROGRESS` | Returned only by `collection.convert_kind` while running (retry) |
| `BRAND_MERGE_INVALID` | Target included in sources / empty sources |
| `DEPENDENCY` | Blocking references; `details.references: [{module, entity_type, id, name, status}]` |

### 9.2 Admin API — Categories

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `category.create` | `name`*, `slug`, `parent_id`, `position` (0-based among siblings), `description`, `background_asset_id`, `background_alt`, `icon_asset_id`, `is_visible`, `default_sort`, `facet_config`, `layout_key`, SEO block fields, `external_reference`, `metadata`, `private_metadata`, `translations[] {locale, name, slug, description, seo_title, seo_description, background_alt}` | `Category` | `categories:write` | `category.created` | REQUIRED, UNIQUE, CATEGORY_MAX_DEPTH, LIMIT_EXCEEDED, NOT_FOUND (parent/asset), INVALID (facet_config) |
| `category.update` | `id`*, any create field except `parent_id`, `create_redirects` (default true), `expected_version` | `Category` | `categories:write` | `category.updated` (`changes`) | CONFLICT, UNIQUE, INVALID |
| `category.move` | `id`*, `parent_id` (null = root), `position`, `create_redirects` | `{category, subtree_size}` | `categories:write` | `category.moved`, `category.updated` | CATEGORY_CYCLE, CATEGORY_MAX_DEPTH, CONFLICT |
| `category.reorder` | `parent_id` (null roots), `ordered_ids[]` (full list of siblings, ≤ 1 000) **or** `id` + `position` | `{updated}` | `categories:write` | `category.updated` per changed node | INVALID (ids not siblings) |
| `category.bulk_move` | `ids[]` (≤ 100; descendants of other listed ids are ignored), `parent_id`, `create_redirects` | `{moved: [...], errors: [...]}` (partial success) | `categories:write` | per node | as move |
| `category.delete` | `id`*, `children_strategy` (move_to_parent \| delete_subtree), `products_strategy` (reassign_to_parent \| reassign_to \| clear), `reassign_to_id`, `force`, `dry_run`, `create_redirects` | `DeleteImpact` (§8.5) or `{bulk_operation_id}` | `categories:delete` (+ `discounts:write` when force removes F13 refs) | `category.deleted` | DEPENDENCY, INVALID |
| `category.bulk_delete` | `ids[]` ≤ 100 + same strategies | `{results[]}` | `categories:delete` | | |
| `category.get` | `id` (or slug/ext), `locale` | `Category` incl. `ancestors[]`, `children_count`, counts, `effective_default_sort`, `effective_facets` | `categories:read` | | NOT_FOUND |
| `category.list` | `filter {parent_id, root_only, depth, ids, search, is_visible, has_products, updated_since, metadata {key,value}}`, `sort {sort_order (default, within parent), name, created_at, updated_at, product_count_total}`, pagination | `CategoryConnection` | `categories:read` | | |
| `category.tree` | `root_id` (optional), `max_depth` (1..10, default 10), `include_counts` | Nested `CategoryNode {id, name, slug, depth, is_visible, children_count, product_count_total, children[]}`; ≤ 10 000 nodes, else `INVALID` "use category.list" | `categories:read` | | |
| `category.products` | `id`*, `include_descendants` (default true), `channel` (optional, adds visibility columns), `filter` (F07 product filter), `sort` (`default` = pins + default_sort, or any F07 product sort), pagination | `ProductConnection` with `pinned_position`, `membership {primary: bool, additional: bool, via_category_id}` per edge | `categories:read` + `products:read` | | |
| `category.assign_products` | `id`*, `product_ids[]` ≤ 100, `mode` (primary \| additional) | `{updated, skipped: [{product_id, reason}]}` | `categories:write` + `products:write` | `product.updated` per product | TOO_MANY_CATEGORIES (per item) |
| `category.unassign_products` | `id`*, `product_ids[]` ≤ 100, `mode` (additional \| primary_clear) | `{updated}` | same | `product.updated` | |
| `category.pin_products` | `id`*, `items[] {product_id, position}` (insert at position, shifting) | `{pins[]}` | `categories:write` | `category.pins_changed` | PRODUCT_NOT_IN_CATEGORY, TOO_MANY_PINS |
| `category.unpin_products` | `id`*, `product_ids[]` | `{pins[]}` | `categories:write` | `category.pins_changed` | |
| `category.set_pins` | `id`*, `product_ids[]` (full ordered list, replaces all) | `{pins[]}` | `categories:write` | `category.pins_changed` | |
| `category.tree_import` | `tree[]` nested `{name, slug?, external_reference?, description?, children[]}`, `parent_id`, `mode` (create_only \| upsert by slug/ext) | `{created, updated, errors}`; > 500 nodes ⇒ async bulk_operation | `categories:write` | per node | CATEGORY_MAX_DEPTH |

`Category` output shape (admin):

```json
{
  "id": "cat_2Kq…", "name": "Sneakers", "slug": "sneakers", "slug_path": "men/shoes/sneakers",
  "parent": { "id": "cat_1Ab…", "name": "Shoes" }, "depth": 2, "sort_order": 3072,
  "ancestors": [ { "id": "cat_0Zz…", "name": "Men", "slug": "men" }, { "id": "cat_1Ab…", "name": "Shoes", "slug": "shoes" } ],
  "description": { "blocks": [ { "type": "paragraph", "data": { "text": "Everyday sneakers…" } } ] },
  "background_image": { "asset_id": "ast_9…", "url": "https://cdn…/sneakers.jpg", "alt": "Sneakers on concrete" },
  "icon": null, "is_visible": true, "effective_visibility": true,
  "default_sort": null, "effective_default_sort": "best_selling",
  "facet_config": { "mode": "extend", "facets": [ { "type": "attribute", "attribute": "atr_drop", "display": "range_slider" } ], "hidden": [] },
  "effective_facets": [ { "type": "price", "display": "range_slider" }, { "type": "attribute", "attribute": "atr_size", "display": "checkbox" } ],
  "seo": { "title": null, "description": null, "keywords": [], "og_image": null, "canonical_url": null, "noindex": false,
           "effective_title": "Sneakers | Example Store", "effective_description": "Everyday sneakers…" },
  "children_count": 0, "product_count_direct": 412, "product_count_total": 412, "pins_count": 8,
  "external_reference": "ERP-CAT-1033", "metadata": {}, "private_metadata": {},
  "created_at": "2026-11-02T08:00:00Z", "updated_at": "2026-12-01T10:12:00Z", "version": 7
}
```

### 9.3 Admin API — Collections

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `collection.create` | `name`*, `slug`, `kind`* (manual \| smart), `rule_match`, `evaluation_scope`, `rules[]` (§8.7.3), `sort_strategy`, `best_selling_window_days`, `description`, `background_asset_id`, `background_alt`, SEO block, `product_ids[]` (manual, ordered, ≤ 100 inline), `channel_listings[] {channel_id, is_published, published_at, unpublish_at}`, `translations[]`, `external_reference`, `metadata`, `private_metadata` | `Collection` | `collections:write` (+ `collections:publish` if any listing is_published) | `collection.created`, `collection.published` | INVALID_RULE, CURRENCY_MISMATCH, UNIQUE, LIMIT_EXCEEDED |
| `collection.update` | `id`*, same fields; `rules[]` given ⇒ **replaces** all rules | `Collection` | `collections:write` | `collection.updated` (`changes`, incl. `rules_changed: true`) | as above, CONFLICT |
| `collection.convert_kind` | `id`*, `to` (manual \| smart), `keep_as_pins` (manual→smart), `rules`, `rule_match`, `evaluation_scope` (→smart) | `Collection` | `collections:write` | `collection.updated`, `collection.products_changed` | DEPENDENCY (BR-F08-34), MATERIALIZATION_IN_PROGRESS |
| `collection.delete` | `id`*, `force` | `{deleted: true}` | `collections:delete` | `collection.deleted` | DEPENDENCY |
| `collection.bulk_delete` | `ids[]` ≤ 100, `force` | `{results[]}` | `collections:delete` | per item | |
| `collection.duplicate` | `id`*, `name`, `slug`, `copy {rules, products, pins, exclusions, channel_listings (always unpublished), translations, seo, metadata}` | `Collection` | `collections:write` | `collection.created` | |
| `collection.get` | `id`/slug/ext, `locale` | `Collection` incl. `rules`, `channel_listings`, `materialization`, `product_count` | `collections:read` | | |
| `collection.list` | `filter {kind, ids, search, channel, published (bool, in channel), materialization_status, has_rule_field, references {entity_type, id}, product_id (collections containing product), updated_since}`, `sort {name, created_at, updated_at, product_count}` | `CollectionConnection` | `collections:read` | | |
| `collection.products` | `id`*, `channel` (required for per_channel & visibility), `include_excluded` (admin), `filter`, `sort` (`default` = collection strategy), pagination | `ProductConnection` with edge `{source: manual\|rule, is_pinned, is_excluded, position}` | `collections:read` + `products:read` | | |
| `collection.add_products` | `id`*, `product_ids[]` ≤ 100, `position` (insert at; default end) | `{added, skipped}` | `collections:write` | `collection.products_changed` | COLLECTION_KIND_MISMATCH (smart: use pin) |
| `collection.remove_products` | `id`*, `product_ids[]` ≤ 100 | `{removed}` | `collections:write` | `collection.products_changed` | KIND_MISMATCH |
| `collection.reorder_products` | `id`*, `moves[] {product_id, position}` ≤ 100 **or** `ordered_ids[]` (full list ≤ 50 000 ⇒ async) | `{updated}` | `collections:write` | `collection.updated` (changes.order) | |
| `collection.pin_products` | `id`*, `items[] {product_id, position}` | `{pins[]}` | `collections:write` | `collection.products_changed` | TOO_MANY_PINS; smart: product must currently match OR `allow_non_matching=true` (then it is a manual member pinned) |
| `collection.unpin_products` | `id`*, `product_ids[]` | | `collections:write` | | |
| `collection.exclude_products` / `collection.include_products` | `id`*, `product_ids[]` ≤ 100 | `{updated}` | `collections:write` | `collection.products_changed` | KIND_MISMATCH (manual) |
| `collection.preview_rules` | `rules[]`*, `rule_match`*, `evaluation_scope`*, `channel_ids[]`, `sample_size` ≤ 50, `collection_id` (to apply its pins/exclusions) | `{counts[], sample[], approximate}` (§8.12) | `collections:read` | — | INVALID_RULE |
| `collection.rematerialize` | `id`* | `{status: pending}` | `collections:write` | — | KIND_MISMATCH |
| `collection.update_channel_listings` | `id`*, `add_or_update[] {channel_id, is_published, published_at, unpublish_at}`, `remove_channel_ids[]` | `Collection` | `collections:publish` (channel-restricted roles only for their channels) | `collection.published` / `collection.unpublished` (on visibility transition) | PERMISSION_DENIED (channel), INVALID (dates) |
| `collection.bulk_publish` | `ids[]` ≤ 100, `channel_ids[]`, `is_published`, `published_at` | `{results[]}` | `collections:publish` | per transition | |

`Collection` output example:

```json
{
  "id": "col_7Hh…", "name": "Sale", "slug": "sale", "kind": "smart", "rule_match": "all", "evaluation_scope": "per_channel",
  "rules": [
    { "rule_id": "0190f…", "position": 0, "field": "on_sale", "operator": "eq", "value": { "bool": true }, "is_negated": false },
    { "rule_id": "0190f…", "position": 1, "field": "product_kind", "operator": "not_in", "value": { "values": ["gift_card"] }, "is_negated": false }
  ],
  "sort_strategy": "best_selling", "best_selling_window_days": 30,
  "materialization": { "status": "idle", "materialized_at": "2026-12-02T03:04:11Z", "rules_version": 4, "materialized_rules_version": 4, "error": null },
  "product_count": 1284, "pins_count": 3, "exclusions_count": 2,
  "channel_listings": [
    { "channel": { "id": "chn_pl", "slug": "pl" }, "is_published": true, "published_at": "2026-12-24T00:00:00Z", "unpublish_at": "2026-12-27T00:00:00Z", "state": "scheduled" },
    { "channel": { "id": "chn_de", "slug": "de" }, "is_published": false, "published_at": null, "unpublish_at": null, "state": "hidden" }
  ],
  "background_image": null, "seo": { "title": "Sale", "description": null, "noindex": false },
  "version": 12, "metadata": {}, "private_metadata": {}
}
```

### 9.4 Admin API — Brands & tags

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `brand.create` | `name`*, `slug`, `description`, `logo_asset_id`, `logo_dark_asset_id`, `banner_asset_id`, `website_url`, `country_of_origin`, `is_visible`, `is_featured`, `sort_order`, `manufacturer_legal_name`, `manufacturer_address`, `manufacturer_email`, `manufacturer_contact_url`, `eu_responsible_person`, SEO block, `translations[]`, `external_reference`, metadata | `Brand` (+ `warnings[]` e.g. `GPSR_EU_RESPONSIBLE_PERSON_MISSING`) | `brands:write` | `brand.created` | UNIQUE (name/slug), INVALID (address via 01 §5.1) |
| `brand.update` | `id`*, fields, `create_redirects` | `Brand` | `brands:write` | `brand.updated` | |
| `brand.delete` | `id`*, `force` | | `brands:delete` | `brand.deleted` | DEPENDENCY |
| `brand.merge` | `source_ids[]`* (≤ 20), `target_id`* | `{target, products_repointed}` | `brands:delete` + `brands:write` | `brand.merged`, `brand.deleted` per source, `product.updated` (batched) | BRAND_MERGE_INVALID |
| `brand.get` / `brand.list` | filter `{search, is_visible, is_featured, has_products, country_of_origin, ids}`, sort `{name, sort_order, product_count, created_at}` | | `brands:read` | | |
| `brand.reorder` | `ordered_ids[]` | | `brands:write` | | |
| `brand.assign_products` | `id`*, `product_ids[]` ≤ 100 (sets product.brand_id; `null` id = clear) | `{updated}` | `brands:write` + `products:write` | `product.updated` | |
| `tag.create` | `name`*, `slug`, `is_public`, `color`, `description` | `Tag` | `tags:write` | `tag.created` | UNIQUE |
| `tag.update` | `id`*, fields | `Tag` | `tags:write` | `tag.updated` | |
| `tag.delete` / `tag.bulk_delete` | `id`/`ids[]` | | `tags:delete` | `tag.deleted` | |
| `tag.merge` | `source_ids[]`*, `target_id`* | | `tags:write` + `tags:delete` | `tag.merged`, `tag.deleted` | |
| `tag.list` | filter `{search, is_public, ids, has_products}`, sort `{name, product_count, created_at}` | | `tags:read` | | |
| `tag.bulk_assign` | `product_ids[]` ≤ 100 (or `product_filter` ⇒ async F23 bulk_operation), `tag_ids[]` and/or `tag_names[]` + `create_missing` | `{updated, created_tags}` | `tags:write` + `products:write` | `product.updated` (changes.tags) | TOO_MANY_TAGS (per item) |
| `tag.bulk_unassign` | same | | same | | |

### 9.5 Storefront API

All storefront ops require a publishable key; `channel` (slug or id) is required for product-bearing ops; `locale` optional (fallback default). Hidden/unpublished entities return `NOT_FOUND` (never `PERMISSION_DENIED`, to avoid leaking existence). Never exposed: `private_metadata`, `external_reference`, internal tags, rules, materialization state, pins as such (only their effect on order). Brand GPSR manufacturer data **is** exposed (legally required on listings).

| Operation | Input | Output |
|---|---|---|
| `category.get` | `id` \| `slug` \| `slug_path` (localized or default; resolution order: localized slug_path for locale → default slug_path → slug), `locale`, `channel` | `StorefrontCategory {id, name, slug, slug_path, description, background_image {url, alt, renditions}, icon, depth, parent, breadcrumbs[], children[] (visible, first level), seo {title, description, canonical_url, noindex}, structured_data, effective_default_sort, facets (effective config), metadata, url_path}`. If resolved via a non-canonical slug (e.g. default path while localized exists) the response includes `canonical_url_path` for the storefront to redirect. |
| `category.tree` | `root` (id/slug, optional), `max_depth` (1..5 default 3), `locale`, `channel`, `with_counts` (visible product counts per channel, cached 5 min) | Nested visible nodes `{id, name, slug, url_path, icon, background_image?, product_count?, noindex?, canonical_url?, children[]}`; max 2 000 nodes. `noindex` and `canonical_url` only when set (sitemaps, F21.9) |
| `category.breadcrumbs` | `id`\|`slug_path`, `locale` | `[{id, name, slug, url_path}]` |
| `category.products` | `category` (id/slug/slug_path)*, `channel`*, `include_descendants` (default true), `filter` (F06 attribute filters, price, brand, in_stock, on_sale, rating, tags (public)), `sort` (default \| best_selling \| newest \| price_asc \| price_desc \| name_asc \| name_desc \| rating_desc), `with_facets` (bool), pagination ≤ 100 | `{products: ProductCardConnection (F07 storefront product card), facets: [...] (F06 products.facets shape, restricted to category effective facets)}` |
| `collection.get` | `id`\|`slug` (localized fallback), `channel`*, `locale` | `{id, name, slug, description, background_image, seo, structured_data, sort_strategy, metadata}` — only if visible in channel |
| `collection.list` | `channel`*, `filter {ids, slugs, search}`, `sort {name, published_at}`, pagination | Visible collections |
| `collection.products` | `collection`*, `channel`*, `filter` (as category.products), `sort` (default = collection strategy with pins), `with_facets` | as category.products |
| `brand.get` | `id`\|`slug`, `locale`, `channel` | `{id, name, slug, description, logo, logo_dark, banner, website_url, country_of_origin, manufacturer {legal_name, address, email, contact_url}, eu_responsible_person, seo, structured_data, product_count (visible in channel, cached)}` |
| `brand.list` | `filter {is_featured, search, ids}`, `sort {name, sort_order}`, `channel` (to hide brands with 0 visible products when `only_with_products=true`) | Visible brands |
| `brand.products` | `brand`*, `channel`*, filters/sort/facets as above | |
| Product card / product detail (F07) | — | F07 storefront product includes `primary_category {id, name, slug, url_path}`, `categories[]` (visible additional), `breadcrumbs[]`, `brand {id, name, slug, logo}`, `collections[]` (visible in channel), `tags[]` (public only: `{name, slug}`) — fields resolved via F08 read services |

Product filter fields contributed by F08 to F07/F22 product filters: `category` (ids/slugs, include_descendants), `collection` (ids/slugs; respects channel), `brand` (ids/slugs), `tag` (public slugs on storefront; any on admin), `uncategorized` (admin only: `primary_category_id IS NULL`).

### 9.6 Internal service contracts (used by F07, F13, F11, F22, F23)

| Service | Signature | Notes |
|---|---|---|
| `CategoryMembershipService.setProductCategories` | `(product_id, primary_category_id?, additional_category_ids?)` | Called by F07 product.create/update inside its transaction; enforces BR-F08-07/08; enqueues pin cleanup, recount, smart re-eval |
| `TagService.setProductTags` | `(product_id, tag_ids? , tag_names?, create_missing)` | |
| `CollectionService.setManualCollections` | `(product_id, manual_collection_ids[])` | Adds/removes `source=manual` rows on manual collections (appended at end); ignores smart collections (`INVALID`) |
| `MembershipService.productsInCategories` | `(category_ids[], include_descendants) → predicate/SQL fragment + ids iterator` | Used by F13 catalogue predicates & F11 selectors; same semantics as §8.6 |
| `MembershipService.productsInCollections` | `(collection_ids[], channel_id?) → predicate` | Effective membership §8.9 (no visibility filter) |
| `MembershipService.collectionsOfProduct` | `(product_id, channel_id?) → collection_ids[]` | For F22 search docs and F13 |
| `ReferenceRegistry` (consumed) | `find(entity_type, ids) → [{module, entity_type, id, name, status, blocking}]` | F13, F11, F21 register reference providers; F08 calls on delete |
| `ReferenceRewrite` (provided) | `rewrite(entity_type, from_ids, to_id)` | F08 rewrites smart-rule values on brand/tag merge and on F06 attribute value merge |

### 9.7 MCP specifics

- All Admin operations exposed as tools (`category_create`, `category_move`, `collection_preview_rules`, …). `readOnlyHint`: get/list/tree/products/preview. `destructiveHint`: `category_delete`, `category_bulk_delete`, `collection_delete`, `collection_bulk_delete`, `brand_delete`, `brand_merge`, `tag_delete`, `tag_merge`, `collection_convert_kind`.
- `category_delete` tool: the server forces `dry_run=true` on the first call within an MCP session for a given id and returns the impact plus a `confirmation_token`; the agent must call again with `confirmation_token` to execute (2-step confirmation for destructive tree changes).
- Composite agentic tools:

| Tool | Input | Behaviour |
|---|---|---|
| `category_tree_import` | nested JSON tree (as `category.tree_import`) | Creates/updates tree; returns id map |
| `collection_create_from_description` | `description` (natural language), `channel_ids`, `dry_run` (default true) | LLM maps text → rules using the environment's attribute/brand/category vocabulary (tools: attribute list, brand list, category search); returns proposed rules + `collection.preview_rules` result; creating requires a second call with `dry_run=false` |
| `category_suggest_for_products` | `product_ids[]` ≤ 50 | Returns ranked category suggestions (name/description/attributes similarity via F22/F11 embeddings); never writes |
| `catalog_find_uncategorized` | `channel?` | Lists products with `primary_category_id IS NULL` |

### 9.8 Sync extension points

None. (Collections/categories have no synchronous app hooks; apps react via async webhooks.)

---

## 10. Events

Envelope per 01 §9. `*.updated` carry `data.changes`. Bulk ops emit one event per entity.

### 10.1 Emitted

| Event | Trigger | Payload notes |
|---|---|---|
| `category.created` | create / tree import | Category snapshot (admin shape without effective_* fields) |
| `category.updated` | any field change, reorder, translation upsert (`changes.translations: [locale]`) | snapshot + `changes` |
| `category.moved` | move (incl. via delete move_to_parent) | `{category, old_parent_id, new_parent_id, old_slug_path, new_slug_path, subtree_size, descendant_ids[≤1000], truncated}` |
| `category.deleted` | delete | last snapshot + `{children_strategy, products_strategy, target_category_id, products_reassigned}` |
| `category.pins_changed` | pin/unpin/set_pins/auto-cleanup | `{category_id, pins: [{product_id, position}]}` |
| `collection.created` / `collection.updated` / `collection.deleted` | CRUD | snapshot (+ `changes`, `rules_changed`) |
| `collection.published` / `collection.unpublished` | visibility transition per channel (incl. scheduler) | `{collection, channel_id, published_at, unpublish_at, reason: manual\|scheduled\|listing_removed}` |
| `collection.products_changed` | manual add/remove, pins/exclusions, materialization diff | `{collection_id, kind, added[≤1000], removed[≤1000], added_count, removed_count, channel_ids, source: manual\|materialization\|incremental, truncated}` |
| `collection.materialization_failed` | full run → failed | `{collection_id, error, attempts}` (W only + staff notification F25) |
| `brand.created` / `brand.updated` / `brand.deleted` | CRUD | snapshot; `brand.deleted` also `merged_into_id` (the target of a merge, else null) |
| `brand.merged` | merge | `{target_id, source_ids, products_repointed}` |
| `tag.created` / `tag.updated` / `tag.deleted` | CRUD | snapshot (`updated` with `changes.is_public` triggers reindex) |
| `tag.merged` | merge | `{target_id, source_ids}` |

Membership changes of products in categories/tags are expressed on the product: F08 services return change sets which F07 includes in `product.updated.data.changes` as `primary_category_id`, `additional_category_ids`, `tag_ids`, `manual_collection_ids`.

Example `collection.products_changed`:

```json
{
  "id": "evt_5Tg…", "type": "collection.products_changed", "schema_version": 1,
  "occurred_at": "2026-12-02T10:15:03Z", "environment_id": "env_…",
  "actor": { "type": "system", "id": null },
  "subject": { "type": "collection", "id": "col_7Hh…" },
  "data": {
    "collection_id": "col_7Hh…", "kind": "smart", "source": "incremental",
    "added": ["prd_A1…"], "removed": [], "added_count": 1, "removed_count": 0,
    "channel_ids": ["chn_pl"], "truncated": false
  },
  "correlation_id": "req_…", "causation_id": "evt_price…"
}
```

Example `category.moved`:

```json
{
  "type": "category.moved",
  "subject": { "type": "category", "id": "cat_2Kq…" },
  "data": {
    "category": { "id": "cat_2Kq…", "name": "Sneakers", "slug": "sneakers", "slug_path": "men/footwear/sneakers", "depth": 2 },
    "old_parent_id": "cat_1Ab…", "new_parent_id": "cat_1Fw…",
    "old_slug_path": "men/shoes/sneakers", "new_slug_path": "men/footwear/sneakers",
    "subtree_size": 4, "descendant_ids": ["cat_…", "cat_…", "cat_…"], "truncated": false
  }
}
```

Consumers of F08 events: W (all), S (F22 reindex: category.*, collection.products_changed, collection.published/unpublished, brand.*, tag.updated), F21 (category/collection/brand deleted → menu items removed; slug changes → redirects are created synchronously by F08 via F21 service; sitemaps refresh), F13 (collection.products_changed, category.moved → catalogue promotion re-evaluation), F11 (relation rule re-run), A (F19: `collection.published` can trigger "new collection" broadcasts).

### 10.2 Consumed

See §8.8.2 table: `product.*`, `variant.*`, `variant.price_changed`, `variant.channel_listing.updated`, `product.channel_listing.updated`, `variant.out_of_stock`, `variant.back_in_stock`, `stock.updated`, `promotion.started/ended`, `attribute.value.deleted`, `attribute.values_merged`, `attribute.deleted` (prunes attribute rules and facet config entries), `channel.deleted` (F05; cascades listings and per-channel rows), `asset.deleted` (F09; SET NULL already enforced by FK, event used to clear caches).

---

## 11. Permissions

| Code | Grants | Default system roles |
|---|---|---|
| `categories:read` | Read categories, tree, pins, facet config | Store admin, Catalog manager, Marketing manager, Order manager, Customer support, Read-only |
| `categories:write` | Create/update/move/reorder categories, pins, assign products (with `products:write`), tree import | Store admin, Catalog manager |
| `categories:delete` | Delete categories | Store admin, Catalog manager |
| `collections:read` | Read collections, rules, members, preview | all store roles |
| `collections:write` | Create/update collections, rules, members, pins, exclusions, rematerialize | Store admin, Catalog manager, Marketing manager |
| `collections:publish` | Change `collection_channel_listing` (publish/unpublish/schedule); channel-restricted roles limited to their channels | Store admin, Catalog manager, Marketing manager |
| `collections:delete` | Delete collections | Store admin, Catalog manager |
| `brands:read` / `brands:write` / `brands:delete` | Brands CRUD, merge (`write`+`delete`) | read: all; write/delete: Store admin, Catalog manager |
| `tags:read` / `tags:write` / `tags:delete` | Tags CRUD, merge, bulk assign (with `products:write`) | read: all; write: Store admin, Catalog manager, Marketing manager; delete: Store admin, Catalog manager |

Storefront API needs no permission codes (publishable key) and only exposes visible data.

---

## 12. Dashboard UI

Navigation (F25): **Catalog › Categories**, **Catalog › Collections**, **Catalog › Brands**, **Catalog › Products › More › Tags** (`/tags`; not a sidebar link, F25 §12.2). Create and edit share one form on one surface (F25 §12.8.1): a row opens a read-only side sheet whose Edit button opens a centred dialog, and create is that dialog empty (categories keep the tree's right pane). Creating never opens a second, larger form, returns to the list with a toast linking to the item, and there are no `/new` routes; a row click opens the detail. All screens follow F25 shell conventions (page header with title + primary action, unsaved-changes bar with Save/Discard, `expected_version` conflict banner "This category was changed by {actor} at {time}. Reload / Overwrite", keyboard shortcut `⌘S` save, `⌘K` command palette entries "New category", "New collection", "Go to category…").

### 12.1 Categories — tree screen (`/catalog/categories`)

Layout: two panes. **Left pane (360 px, resizable)**: tree editor. **Right pane**: detail of the selected category (§12.2) or an empty-state panel.

#### 12.1.1 Tree editor

| Element | Behaviour |
|---|---|
| Header | Title "Categories", counter "{n} categories", primary button **+ New category** (opens the right pane in create mode with the full General form of §12.2.1, Parent preselected as the selected node, otherwise Top level; **Create** selects and reveals the new node and shows the F25 §12.8.1 toast with a link to it), overflow menu: Import tree (JSON/CSV via F23), Export, Expand all, Collapse all. |
| Search box | Placeholder "Search categories…"; debounced 250 ms; matches name (any locale), slug, external reference; matching nodes highlighted (bold, yellow mark), non-matching branches collapsed, ancestors of matches auto-expanded; "No categories match '{q}'" empty text; `Esc` clears. |
| Node row | Drag handle (⋮⋮), expand chevron (if children), optional icon thumbnail (16 px), name (localized to dashboard language with fallback), muted slug on hover, badges: **Hidden** (grey eye-off when `is_visible=false`; italic name when hidden via ancestor), product count (`product_count_total`, tooltip "412 products incl. subcategories · 120 directly"), pins count pin icon if > 0. |
| Selection | Click selects & loads detail on the right (URL `/catalog/categories?item={id}`). Checkbox appears on hover/`Shift` for multi-select; `Shift+click` range-select within visible rows; `⌘A` selects all visible. |
| Drag & drop | Drag a node (or multi-selection) — drop indicator: line **before/after** a node (reorder/move as sibling) or highlighted node **inside** (become last child; hover 600 ms over collapsed node expands it). Invalid targets (self/descendants) show red "not-allowed" cursor with tooltip "Can't move a category into itself". If drop would exceed depth 10, the indicator turns red with tooltip "Too deep: this move would create {n} levels (max 10)". On drop: optimistic move; calls `category.move` (or `bulk_move`); on error rollback with toast. If the moved subtree contains visible categories a toast offers "Redirects created for {n} URLs · Undo" (Undo = move back, redirects deleted). |
| Keyboard | ↑/↓ move focus, ←/→ collapse/expand, `Enter` open detail, `Home`/`End` first/last, `Space` select (`Shift` for a range), `F2` edit, `⌘/Ctrl+↑/↓` move up/down among siblings, `⌘/Ctrl+→/←` indent (make child of previous sibling)/outdent (make sibling of parent; not `Tab`, which must leave the tree) — same validations as drag. |
| Context menu (right-click / ⋯) | Add subcategory · Rename · Move to… (opens picker modal) · Hide/Show on storefront · View products · View on storefront (opens channel storefront URL + slug_path, disabled if no storefront URL in F05) · Copy ID · Delete… |
| Bulk action bar (≥ 1 checked) | "{n} selected" · **Move to…** · **Show** · **Hide** · **Delete…** · Clear selection. |
| Virtualization | Tree rendered virtualized; children loaded lazily per level for trees > 2 000 nodes (`category.list` by parent_id); otherwise full `category.tree`. |
| Empty state (no categories) | Illustration, title "Organize your catalog with categories", text "Categories create the navigation tree shoppers browse and power breadcrumbs and filters.", buttons **Create first category**, **Import tree**, link "Learn about categories vs collections". |

#### 12.1.2 Move to… modal

Fields: target picker (searchable tree with "Top level (root)" option first; disabled nodes = selection and descendants and those that would exceed depth, each with tooltip reason), position radio "First / Last among children" (default Last), checkbox "Create redirects for old URLs" (default on; shown only if any selected category is visible). Footer: impact line "Moves {n} categories ({m} incl. subcategories) · {k} URLs will change" · Cancel · **Move**.

#### 12.1.3 Delete category modal

Step 1 loads `category.delete(dry_run=true)` impact.

| Section | Content |
|---|---|
| Title | "Delete '{name}'?" (or "Delete {n} categories?") |
| Subcategories (only if children) | Radio: **Move subcategories up to '{parent or Top level}'** (default) / **Delete all {k} subcategories too** (red text). |
| Products (only if any primary) | "{p} products use this as their primary category." Radio: **Move to parent '{parent}'** (default; label "Leave without category" if root) / **Move to another category** (+ category picker, excludes deleted set) / **Remove primary category** ("Products will have no primary category"). |
| Info | "{a} additional category assignments and {pins} pins will be removed." |
| References | If blocking references: red callout "Used by: Promotion 'Black Friday shoes' (active), Voucher 'SHOES10' (scheduled)…" with links; checkbox "Remove these references (requires discount permissions)" enabling force; otherwise Delete is disabled. Non-blocking (menus): grey note "Menu items linking here will be removed: Main menu › Shoes". |
| Redirects | Checkbox "Redirect old URLs to '{target}'" (default on). |
| Footer | Cancel · **Delete** (red). For async (large) deletes: modal switches to progress bar bound to the bulk_operation; can close (continues in background; notification on completion). |

### 12.2 Category detail (right pane, `/catalog/categories?item={id}`)

Header: breadcrumb trail (clickable ancestors), name (h1), visibility badge, buttons: **View on storefront** (channel dropdown), overflow: Duplicate structure (copy subtree without products), Copy ID, Delete. Tabs: **General**, **Products**, **Subcategories**, **Filters (facets)**, **SEO**, **Translations**, **Metadata**, **History**.

#### 12.2.1 General tab

| Field | Editor | Validation / behaviour |
|---|---|---|
| Name | Text input, required, counter 0/250 | "Name is required." |
| Slug | Text input with prefix showing full path preview `…/c/men/shoes/` + `[sneakers]`; "Regenerate from name" link; lock icon after first save (click to unlock with warning "Changing the slug changes the URL of this category and its {n} subcategories. Redirects will be created.") | Regex 01 §3: "Use lowercase letters, numbers and hyphens."; uniqueness checked on blur: "Slug already used by '{other}'." |
| Parent | Read-only text with **Change** button → Move to… modal | |
| Description | Rich-text editor (F25 shared EditorJS-compatible: paragraphs, headings H2–H4, lists, quote, image from F09 picker, embed, table) with "Generate with AI" (uses name, parent path, sample product names; inserts as suggestion to accept/reject) | ≤ 256 KB |
| Background image | F09 asset picker card (upload / choose from library / URL import), preview 16:5, focal point (from asset), "Alt text" input (placeholder = asset alt) | images only; "Only image files are allowed." |
| Icon | small F09 picker (svg/png/webp ≤ 512 px recommended) | |
| Visible on storefront | Toggle; when off: helper "Hidden categories and their subcategories are not shown in the storefront API. Products remain visible elsewhere." If an ancestor is hidden: disabled-looking info "Hidden because '{ancestor}' is hidden." | |
| Default product sort | Select: Inherit ({effective} from '{source}') · Best selling · Newest · Price: low to high · Price: high to low · Name A–Z · Name Z–A · Top rated | |
| Storefront layout key | Text (optional), helper "Free-form hint for your storefront, e.g. landing" | `[a-z0-9_]`, ≤ 64 |
| External reference | Text | unique: "Already used by '{other}'." |

Right column cards: **Summary** (products total/direct, subcategories, created/updated by & at), **Used in** (menus F21, promotions F13, vouchers, relation rules F11 — each linkable; loaded from ReferenceRegistry).

#### 12.2.2 Products tab

| Element | Behaviour |
|---|---|
| Toolbar | Toggle **Include subcategories** (default on), channel selector (for visibility/price columns; "All channels" default), search box, filters (product type, brand, status, membership: primary/additional, visible in channel), button **Assign products** (modal: product search with filters & multi-select; radio "as primary category / as additional category"), view mode select **Storefront order (pins + {effective sort})** / Name / Newest / Updated. |
| Pinned section | Shown in storefront-order mode: "Pinned ({n}/500)" list on top: drag handles to reorder (calls `category.set_pins`), each row thumbnail, name, SKU count, status, channel visibility chip, **Unpin** button. Empty: "Pin products to show them first in this category. Drag products here or use 'Pin' on any row." |
| Table | Columns: checkbox, thumbnail, name (link to product), membership badge (**Primary** / **Additional** / **Via '{subcategory}'**), product type, brand, status, visible in {channel} (if channel chosen), price range in channel, stock status, actions (Pin to top / Pin at position…, Set as primary, Remove from category). Sortable by name, created, updated. Page size 50; infinite load. |
| Drag from table to pinned section | Pins at drop position. Disabled when not in storefront-order mode (tooltip "Switch to storefront order to arrange pins"). |
| Bulk actions | Pin · Unpin · Move to category… (set primary to another category) · Add to additional category… · Remove from this category · Add tags… · Add to collection… |
| Empty state | "No products in this category yet." + **Assign products** + "Products are assigned from the product editor or here." |

Remove-from-category semantics: if membership is primary ⇒ dialog "Set a new primary category or leave empty" (picker, optional); if additional ⇒ removes the product_category row; if via subcategory ⇒ action disabled with tooltip "Assigned through '{sub}'. Open that category to remove."

#### 12.2.3 Subcategories tab

Sortable list of direct children (drag to reorder siblings), columns: name, visible, products total, subcategories count; button **Add subcategory** (inline row: name + Enter creates; slug auto). Same row context menu as tree.

#### 12.2.4 Filters (facets) tab

| Element | Behaviour |
|---|---|
| Mode | Segmented control: **Inherit from parent** / **Extend parent's filters** / **Custom filters only** (`inherit`/`extend`/`replace`). Root categories show "Inherit store defaults" wording. |
| Inherited list (read-only, for inherit/extend) | Each inherited facet with source label "from 'Shoes'"; in extend mode each row has an eye toggle "Hide in this category" (writes `hidden`). |
| Own facets list (extend/replace) | Draggable rows; **+ Add filter** menu: System (Price, Brand, Category, In stock, On sale, Rating, Tags) + Attributes (searchable list of attributes with `filterable_in_storefront = true`; non-filterable attributes shown disabled with hint "Enable 'Filterable in storefront' on the attribute (F06)" + link). Row config (expand): Display (select filtered by facet kind), Label override per locale (inline translations), Collapsed by default (toggle), Max visible values (number 1–100), Value order (By count / Alphabetical / Attribute order), Buckets editor for range facets (rows from–to with add/remove; validation "Buckets must be ascending and non-overlapping."). |
| Preview | Right side: "Preview in channel [PL ▾]" shows resulting facet list with top values and counts (calls F06 `products.facets` for the category). |
| Warnings | Facet referencing a no-longer-filterable attribute: amber row "Not shown: attribute is no longer filterable". |

#### 12.2.5 SEO tab

Fields per 01 §13: SEO title (counter /70, placeholder = effective default from F21 template), SEO description (counter /300, placeholder truncated plaintext description 160), keywords (chip input ≤ 20), OG image (F09 picker; placeholder = background image), canonical URL (URL input; "Must be an absolute https URL."), "Hide from search engines (noindex)" toggle, Structured data overrides (JSON code editor with validation "Must be a JSON object."). **Google preview** card: rendered snippet (title truncated at ~580 px width, URL breadcrumb `example.com › c › men › shoes`, description truncated ~920 px) with desktop/mobile toggle and locale selector (uses translations). URL card: shows full storefront URL per channel and localized slug_paths.

#### 12.2.6 Translations tab

Table: locales (rows) × status (Up to date / Outdated (source changed) / Missing / Draft / Machine). Clicking a locale opens side-by-side editor: default value (read-only) | translation input for name, localized slug (with path preview), description, background alt, SEO title, SEO description; actions "Translate with machine" (F05 translation_job), "Mark as published". Localized slug uniqueness error "Slug already used in {locale} by '{other}'."

#### 12.2.7 Metadata & History

Metadata: shared F25 key/value editor for public and private metadata (limits 01 §4; private section hidden without write permission). History: audit entries (F02) filtered to this category: who/when/what diff.

### 12.3 Collections list (`/catalog/collections`)

| Element | Details |
|---|---|
| Columns | Checkbox · Image · Name (+ slug muted) · Type (**Manual** / **Smart** badge with ⚡ icon) · Products (count; smart: tooltip "materialized {relative time}") · Availability (per-channel chips: green Live, blue Scheduled with date tooltip, grey Hidden, amber Ended; "+2" overflow) · Sort strategy · Status (smart only: Up to date / Updating… spinner / Failed red with error tooltip) · Updated |
| Filters | Type (manual/smart), Channel + availability state (Live/Scheduled/Hidden/Ended/Not listed), Has products (yes/no), Materialization status, Contains product (product picker), Uses rule field (select), Updated date range; search by name/slug. Saved views (F25 `saved_view`). |
| Sort | Name, Products, Updated (default desc), Created |
| Bulk actions | Publish in channels… (modal: channel multi-select, publish now / schedule datetime), Unpublish in channels…, Rematerialize (smart), Delete… |
| Primary action | **+ New collection** → opens the collection dialog (large) in create mode: the full form of §12.4 with **Type** chosen first (**Manual** "Hand-pick products and order them" / **Smart** "Products are added automatically based on conditions"), then General, Conditions or Products, Channel availability, SEO. **Create** returns to the list with the F25 §12.8.1 toast |
| Empty state | "Group products into collections" + explanation of manual vs smart + **Create collection** |

### 12.4 Collection detail (`/catalog/collections?item={id}`)

Rendered as a **read-only lg sheet** over the list with an Edit button that opens the large form dialog (F25 §12.8.1); `?item={id}` is the deep link. Create uses the same dialog, empty.

Header: name, type badge, product count, materialization status chip (smart), overflow: Duplicate, Convert to manual/smart…, Rematerialize now, View on storefront (channel), Copy ID, Delete.

Main column cards (top to bottom):

1. **General** — Name (required, /250), Slug (as category, path preview `/collections/`), Description (rich text + AI generate), Image (F09 picker + alt).
2. **Conditions** (smart only) — see §12.4.1.
3. **Products** — see §12.4.2.
4. **SEO** — as §12.2.5 incl. Google preview.
5. **Metadata**.

Right column cards:

1. **Channel availability** — list of channels with listing: per channel row: channel name + currency, state chip, toggle Published, "Set publish date" (datetime picker in store timezone, shows UTC tooltip), "Set end date"; **Manage channels** button (modal with channel checkboxes; removing a channel warns "Members evaluated for this channel will be removed" for per_channel smart). Channel-restricted users see only their channels; others' rows read-only "Managed by other team".
2. **Sorting** — Sort strategy select (Manual, Best selling, Newest, Price low→high, Price high→low, Name A–Z, Name Z–A, Top rated); for Best selling a "Sales window" select (7/14/30/60/90/180/365 days). For smart + manual sort: helper "Pinned products appear first in the order you set; other matching products follow, newest first."
3. **Summary** — product count (by channel visible counts), created/updated, last materialized, used in (promotions, vouchers, relation rules, menus, smart collections referencing this one).

#### 12.4.1 Rule builder (Conditions card)

| Element | Behaviour |
|---|---|
| Match selector | "Products must match **[all ▾ / any ▾]** of the following conditions" |
| Evaluation scope | Radio: **Same products in every channel** (global) / **Evaluate separately in each channel** (per_channel) with helper "Use this for price, sale and stock conditions that differ per channel." |
| Condition row | `[Field ▾] [Operator ▾] [Value editor] [channel ▾ (global scope + channel-dependent fields only)] [NOT toggle] [🗑]`; drag handle to reorder; max 50 rows; **+ Add condition**. |
| Field select | Grouped: *Organization* (Product type, Product kind, Category, Primary category, Brand, Tag, Collection), *Attributes* (searchable list of product-type attributes; shows input-type icon), *Pricing & availability* (Price, On sale, Discount %, In stock, Published in channel), *Other* (Name, SKU, Created date, Rating, Review count, Variant count, Metadata). |
| Operator select | Only operators valid for field (§8.7.1); labels: "is any of", "is none of", "has all of", "is", "contains", "starts with", "≥", "≤", "between", "is set", "is not set", "in the last … days", "older than … days", "in the next … days". |
| Value editors | Entity multi-pickers (product type, category tree picker with "Include subcategories" checkbox, brand, tag (with create), manual collections only), attribute value editor reused from **F06 attribute field renderer in "filter mode"** (dropdown/swatch/multiselect → multi-select chips with swatches; boolean → Yes/No segmented; numeric → from/to inputs with unit select converting to attribute unit; date → date range or "last N days"; reference → entity picker; text → text input), money range (amount inputs with channel currency symbol), number inputs, days input, metadata key + value inputs. |
| Validation messages | "Choose a field.", "Choose at least one value.", "'From' must be less than or equal to 'To'.", "Select a channel for this condition.", "Currency must match the channel (PLN).", "Only manual collections can be used.", "This value no longer exists — remove it." (stale id after deletion). |
| Live preview | Panel under the rules (or right drawer on narrow screens): "**Matches 1 284 products**" + per channel line "PL: 1 102 visible · DE: 980 visible" (+ "≈" when approximate) + grid of first 20 product cards (image, name, price in selected channel, stock badge), refreshed 500 ms after last change via `collection.preview_rules`; spinner while loading; error "Preview unavailable: {message}". Diff hint when editing existing: "+34 added · −12 removed compared to current". |
| Save behaviour | On save: toast "Conditions saved. Updating products…"; status chip shows Updating… until materialization idle (live via subscription/polling every 5 s). Failure: red banner with error and **Retry**. |

#### 12.4.2 Products card

| Mode | UI |
|---|---|
| Manual collection | Toolbar: **Add products** (modal: product search, filters by category/type/brand/tag/status, multi-select, "Add {n} products"), search within collection, channel selector (visibility column). Table: drag handle (only when sort = manual; otherwise tooltip "Switch sort to Manual to reorder"), position #, thumbnail, name, status, visible in channel, price, stock, remove (×). No pin control: in manual collections the position *is* the order (pins exist only in smart collections). Bulk: Remove, Move to top, Move to bottom, Move to position… |
| Smart collection | Tabs: **Matching ({n})** — read-only list of effective members in chosen channel with columns: pinned icon, thumbnail, name, why (badge "Rule" / "Pinned"), visible, price, stock; row actions: Pin (position…), Exclude. **Pinned ({p})** — draggable ordered list; "Pin products" button (search; option "Allow products that don't match the conditions" checkbox). **Excluded ({e})** — list with **Include again**. |
| Empty states | Manual: "No products yet. Add products to this collection." Smart with 0 matches: "No products match these conditions in {channel}. Adjust conditions above." |

#### 12.4.3 Convert kind modal

- Smart → Manual: "The {n} products currently matching will be saved as a fixed list in the current order. Conditions will be removed and the collection will no longer update automatically." · Cancel · **Convert**.
- Manual → Smart: "Keep current {n} products as pinned products?" checkbox (disabled with explanation if n > 500) + rule builder inline (must add ≥ 1 condition) · **Convert**.

### 12.5 Brands

#### 12.5.1 Brand list (`/catalog/brands`)

A row click opens the brand sheet (md, §12.5.2) with an Edit button. **+ New brand** opens the edit dialog empty with all of its sections (General, Logos & images, GPSR), so a brand is entered completely in one go; **Create** returns to the list with the F25 §12.8.1 toast. "Create brand '{q}'" in the product editor opens it prefilled with `{q}` and selects the new brand on success.

Columns: checkbox, logo, name, slug, products (count), visible (toggle inline with confirm when turning off), featured star, country of origin (flag), GPSR status (✔ complete / ⚠ "EU responsible person missing" / — not set), updated. Filters: visible, featured, has products, country, GPSR status. Sort: name (default), manual order (enables drag reorder of rows; writes `brand.reorder`), products, updated. Bulk: Show, Hide, Feature, Unfeature, Merge… (≥ 2 selected: modal choose target among selected + "Products: {n} will be moved to '{target}'. Source brands will be deleted and their pages redirected."), Delete…. Empty state: "Add brands to power brand pages and filters" + **Add brand** + **Import**.

#### 12.5.2 Brand detail (`/catalog/brands?item={id}`)

Rendered as a **read-only md sheet** (560 px) over the list with an Edit button; the cards below are its sections and the form's. Create uses the same dialog. The Products card appears only once the brand exists.

Cards: **General** (Name /250 required, Slug with path preview `/brands/`, Description rich text + AI, Website URL, Country of origin select, Visible toggle, Featured toggle), **Logos & images** (Logo, Logo for dark backgrounds, Banner — F09 pickers with transparent-background checkerboard preview), **Manufacturer & compliance (GPSR)** (Legal name; Address — shared address form 01 §5.1 with per-country fields; Email; Contact URL; **EU responsible person** section toggle "Manufacturer is outside the EU" auto-on when address country is non-EU: name, address form, email, phone; inline warning when required data missing: "EU law (GPSR) requires an EU responsible person for non-EU manufacturers selling in the EU."), **Products** (table of products with this brand: thumbnail, name, status, category; **Assign products** modal; bulk Remove brand), **SEO** (as 12.2.5), **Translations**, **Metadata**, **History**. Delete modal: shows product count; checkbox "Remove brand from {n} products" required when n > 0; lists smart collections that reference the brand ("conditions will be updated").

### 12.6 Tags (`/catalog/tags`)

Single list screen with inline editing:

| Element | Behaviour |
|---|---|
| Columns | Checkbox, colour dot (click → colour palette popover 12 presets + custom hex), name (inline edit, `Enter` saves; uniqueness error "Tag '{name}' already exists."), slug (muted), visibility (**Internal** / **Public** segmented; switching to public shows confirm "Public tags are visible to shoppers via the Storefront API on {n} products."), products count (link → product list filtered by tag), description (inline, /500), updated |
| Filters & search | Visibility (internal/public), has products; search name |
| Actions | **+ New tag** (inline new row at top; the tag dialog, F25 §12.8.1, with the same fields is used where there is no row, e.g. from the product editor's "Create tag '{name}'"), bulk: Make public, Make internal, Merge… (choose target), Delete… (confirm "Remove tag from {n} products? This cannot be undone.") |
| Empty state | "Tags help you organize products. Internal tags are only visible to staff; public tags can be used by your storefront." **Create tag** |

Product-side tag editing (F07 organization card) uses a chip input: type to search existing tags (colour dots, "Public" badge), `Enter` on non-existing name shows "Create tag '{name}'" (requires `tags:write`; created internal by default).

### 12.7 Product editor integration (rendered by F07, data via F08)

Organization card fields owned by F08 semantics:

| Field | Editor |
|---|---|
| Primary category | Tree-select with search (shows full path "Men › Shoes › Sneakers"), clearable; helper "Used for breadcrumbs and the product URL." |
| Additional categories | Multi tree-select chips (max 20; counter); the primary category is disabled in the picker with tooltip "Already the primary category". Hint when a chosen category is an ancestor of the primary: "Products in '{child}' already appear in '{ancestor}'." |
| Collections | Multi-select of **manual** collections (chips); below it read-only list "Also in smart collections: Sale (PL, DE), New arrivals" with info icon "Smart collections are updated automatically by their conditions." and per-collection quick actions Pin / Exclude (permission `collections:write`). |
| Brand | Searchable select with logo thumbnails + "Create brand '{q}'" (requires `brands:write`). |
| Tags | Chip input (§12.6). |

### 12.8 AI affordances

- Category description / SEO "Generate with AI" (F04 MCP-backed; uses subtree names and top product attributes); output inserted as a suggestion diff.
- Collection "Describe in words" button above the rule builder: textarea "e.g. red dresses under 200 PLN in stock" → calls `collection_create_from_description(dry_run)` → fills rule rows (user reviews before save).
- Categories "Suggest categories" on product list bulk menu for uncategorized products (calls `category_suggest_for_products`; review table with accept/reject per row).

---

## 13. Edge cases & failure modes

| # | Case | Expected behaviour |
|---|---|---|
| E-01 | Two admins move overlapping subtrees concurrently (A moves X under Y while B moves Y under X) | Tree lock serializes; the second move re-validates against fresh paths and fails with `CATEGORY_CYCLE`. |
| E-02 | Move of a large subtree (5 000 nodes) | Single set-based UPDATE (< 2 s); redirects (F21) inserted in batches in the same transaction up to 2 000; beyond that redirects are created by an async job within 60 s (old URLs may 404 briefly — documented). |
| E-03 | Slug change on a hidden category | `slug_path` recomputed; no redirects (never public). If later made visible, no redirects are retroactively created. |
| E-04 | Localized slug collides after a move (two localized slug_paths equal) | Impossible because localized slugs are unique per (env, locale) and slug_path segments include unique slugs; validation still runs and returns `UNIQUE` field `translations[locale].slug`. |
| E-05 | Product's primary category deleted with `clear` | `primary_category_id = NULL`; product stays published (category is not required for publishing); product appears in "Uncategorized" admin filter; breadcrumbs become Home › Product. |
| E-06 | Product set primary category = one of its additional categories | Additional row removed (BR-F08-07), `product.updated.changes` shows both. |
| E-07 | Pinned product moved out of category | Pin removed asynchronously (≤ 60 s); until then it is skipped in output because the listing query intersects with membership. |
| E-08 | Smart rule references a deleted attribute value | Value id pruned from rule on `attribute.value.deleted`; if the value list becomes empty, the rule is removed; if no rules remain, collection converts to manual with frozen membership and a staff notification "Collection '{name}' lost all its conditions". |
| E-09 | Values merged in F06 (`attribute.values_merged`) | Rule value ids rewritten source→target (deduplicated); full rematerialization queued. |
| E-10 | Channel deleted (F05) | Cascades `collection_channel_listing`, per-channel `collection_product` rows, `collection_rule` with that channel_id (rule deleted → same handling as E-08). |
| E-11 | Promotion starts affecting 200 000 variants (store-wide sale) | F13 emits `promotion.started` with `affected_variant_count`; F08 schedules full runs for collections with price/on_sale/discount fields instead of 200 000 incremental evaluations; incremental `variant.price_changed` events for those collections are coalesced (skipped while pending/running, replayed only if newer). |
| E-12 | Materialization fails repeatedly (e.g. timeout) | Status `failed`, retries at 1/5/30 min, then manual; old membership keeps being served; `collection.materialization_failed` webhook + staff notification. |
| E-13 | Rule edit while a run is in progress | `rules_version` bump; running job detects mismatch before swap and discards (status → pending, re-run). |
| E-14 | Smart collection references a manual collection that is deleted | Delete is blocked by `DEPENDENCY` (BR-F08-40) unless force, in which case the rule value is pruned (E-08 handling). |
| E-15 | Per-channel collection gains a new channel listing | Materialization for that channel only (status pending → idle); listing can be published before it finishes — storefront shows the pins only until rule rows arrive (documented; dashboard warns "Products are still being calculated for this channel"). |
| E-16 | Product soft-deleted then restored within 30 days | On delete: rule rows removed, manual rows & pins kept (but skipped). On restore: re-evaluated; manual memberships reappear. |
| E-17 | Hard purge of product after 30 days | FK CASCADE removes `product_category`, `product_tag`, `collection_product`, `category_product_pin` rows; counts recomputed. |
| E-18 | Tag switched internal → public | Products reindexed (F22); storefront output includes the tag after reindex (≤ 60 s). |
| E-19 | Brand merge where target is hidden but sources visible | Allowed; dashboard warns "Target brand is hidden: brand pages of merged brands will redirect to a hidden page". Redirects still created. |
| E-20 | Category tree import with duplicate slugs in file | Rows with explicit duplicate slug fail with row-level errors; auto-generated slugs get suffixes; partial success reported. |
| E-21 | Depth limit lowered by plan (not expected) | Existing deeper trees remain readable; any create/move into a too-deep position fails. |
| E-22 | Category with 50 000 products and pins on page 2+ | Pins always occupy positions 1..n; pagination cursor encodes (pinned_phase, position | sort_key, id) so pages are stable. |
| E-23 | `best_selling` sort with no analytics yet (new store) | Units = 0 for all ⇒ ties broken by `newest`. |
| E-24 | Price sort for products with no listing price in channel | Not visible ⇒ excluded at storefront; in admin preview sorted last. |
| E-25 | Collection published in channel but has zero visible products | Returned by `collection.get` with empty product list; dashboard summary shows warning chip "0 visible products in {channel}". |
| E-26 | Facet config references attribute later removed from all product types | Facet silently produces no values; dashboard warning "Attribute not used by products in this category". |
| E-27 | Category `is_visible=false` but referenced by a published menu item (F21) | F21 storefront menu resolver hides that item (F21 rule); F08 exposes `effective_visibility` for it. |
| E-28 | Asset used as background is deleted in F09 | Blocked by `asset_usage` (BR-F08-62) unless F09 force-delete, which SET NULLs the FK. |

---

## 14. Non-functional

| Area | Requirement |
|---|---|
| Limits | See BR-F08-14, -21, -38, -56, decisions §E: depth 10; 10 000 categories/env; 1 000 children/parent; 500 pins/category & /collection; 20 additional categories/product; 50 tags/product; 5 000 collections (500 smart)/env; 50 rules/collection; 500 ids per rule value; 50 000 members per manual collection. |
| Performance — storefront (cached via F04 edge cache, keys incl. channel+locale) | `category.get` by slug_path p95 < 50 ms; `category.tree` (3 levels, 500 nodes) p95 < 80 ms; `category.products` / `collection.products` first page with facets p95 < 150 ms (F22 index) / < 400 ms DB fallback for ≤ 50 000 products. |
| Performance — admin | Tree load ≤ 2 000 nodes < 300 ms; move of ≤ 1 000-node subtree < 500 ms; `collection.preview_rules` p95 < 2 s (else approximate); category delete dry-run < 1 s for ≤ 10 000 affected products. |
| Materialization | Incremental p95 ≤ 60 s, p99 ≤ 5 min after triggering event; full run 50 000 matches ≤ 3 min; nightly rebuild window completes within 2 h for 500 smart collections × 100 000 products; worker concurrency 4 per environment, global fair-share queue. |
| Cache invalidation | On `category.*`, `collection.*`, `collection.products_changed`, `brand.*`, `tag.updated`, storefront cache tags `category:{id}`, `category_tree`, `collection:{id}`, `brand:{id}` are purged (F04 edge cache) within 10 s. |
| Consistency | Tree invariants (path/depth/slug_path) are transactional and verified by a nightly integrity job (`path` must equal recomputed path; mismatches auto-repaired and logged as `integrity_repair` system audit entries). |
| Security | Storefront never exposes hidden categories, unpublished collections, hidden brands, internal tags, private metadata, rules or pins. Channel-restricted staff cannot change other channels' collection listings (BR-F08-63). Rich text sanitized (01 §5). |
| Audit | All admin mutations audited (F02) with diffs; materialization runs logged (start, end, diff counts) in structured logs, not audit log. |
| Retention | No append-only tables owned; translations & pins live with their entities. |
| Observability | Metrics: `f08_materialization_lag_seconds` (histogram), `f08_materialization_runs_total{status}`, `f08_materialization_drift_rows`, `f08_tree_lock_wait_ms`, `f08_preview_latency_ms`. Alerts: lag p95 > 5 min for 15 min; failed runs > 5 per hour per env. |
| Import/Export (F23) | Category CSV columns: `id, external_reference, parent (slug_path or ext:), name, slug, is_visible, description (html/plain), seo_title, seo_description, default_sort, metadata.*`; collections: `kind, rules (JSON)`; product membership columns on product export: `primary_category (slug_path)`, `additional_categories (|-separated slug_paths)`, `collections (manual slugs)`, `brand (slug)`, `tags (|-separated names)`. |

---

## 15. Acceptance criteria

### Categories

- **AC-F08-01** Given an empty catalog, When I create "Men" (root) and "Shoes" with parent "Men", Then "Shoes" has depth 1, path `/<men>/<shoes>/`, slug_path `men/shoes`, and `category.created` is emitted twice.
- **AC-F08-02** Given a chain of 10 nested categories, When I try to create a child of the deepest one, Then the API returns `CATEGORY_MAX_DEPTH` with `details.max_depth = 10`.
- **AC-F08-03** Given "Men › Shoes › Sneakers", When I move "Men" under "Sneakers", Then the API returns `CATEGORY_CYCLE` and nothing changes.
- **AC-F08-04** Given visible "Men › Shoes" with child "Sneakers", When I move "Shoes" under root "Footwear", Then "Shoes" and "Sneakers" have new paths/depths/slug_paths (`footwear/shoes/sneakers`), 301 redirects exist from `/c/men/shoes` and `/c/men/shoes/sneakers` to the new paths, and one `category.moved` event lists "Sneakers" in `descendant_ids`.
- **AC-F08-05** Given a subtree of height 3 and a target at depth 7, When I drag it there, Then the dashboard shows the red "Too deep" indicator and the API rejects with `CATEGORY_MAX_DEPTH`.
- **AC-F08-06** Given siblings A, B, C, When I drag C between A and B, Then `category.list(parent)` returns A, C, B.
- **AC-F08-07** Given "Shoes" (parent "Men") with 2 children and 30 products having "Shoes" as primary, When I delete it with `move_to_parent` and `reassign_to_parent`, Then the children become children of "Men", the 30 products have primary "Men", additional memberships & pins of "Shoes" are deleted, and `category.deleted` reports `products_reassigned = 30`.
- **AC-F08-08** Given a category referenced by an active promotion, When I delete it without force, Then `DEPENDENCY` is returned with the promotion in `details.references`; with force but without `discounts:write`, `PERMISSION_DENIED`.
- **AC-F08-09** Given `dry_run=true`, When deleting, Then impact counts are returned and no data changes.
- **AC-F08-10** Given product P primary "Sneakers" (child of "Shoes"), When I list products of "Shoes" with `include_descendants=true`, Then P is included with membership `via_category_id = Sneakers`; with `false`, P is excluded.
- **AC-F08-11** Given product P with primary category X, When I set additional categories [X, Y], Then only Y is stored and no error is returned.
- **AC-F08-12** Given a product with 20 additional categories, When I add a 21st, Then `TOO_MANY_CATEGORIES`.
- **AC-F08-13** Given 3 pinned products in "Sneakers" at positions 1–3 and default sort best_selling, When a shopper lists "Sneakers" with sort `default`, Then the 3 pinned visible products come first in pin order followed by others by units sold; with sort `price_asc`, pins are ignored.
- **AC-F08-14** Given a pinned product, When it is removed from the category, Then within 60 s its pin is deleted and `category.pins_changed` is emitted.
- **AC-F08-15** Given "Men" is hidden, When the storefront requests `category.get(slug_path="men/shoes")`, Then `NOT_FOUND`; and `category.tree` omits the whole subtree.
- **AC-F08-16** Given German localized slugs `herren` and `schuhe`, When the storefront requests `slug_path = herren/schuhe` with `locale = de`, Then "Shoes" is returned; requesting `men/shoes` with `locale=de` returns it with `canonical_url_path = /c/herren/schuhe`.
- **AC-F08-17** Given "Shoes" facet config `replace [Size, Price]` and "Running" (child) `extend [Drop]` with hidden [], When effective facets of "Running" are requested, Then they are [Size, Price, Drop] in that order.
- **AC-F08-18** Given an attribute without `filterable_in_storefront`, When I add it to a facet config, Then `INVALID` "Attribute is not filterable in storefront."
- **AC-F08-19** Given breadcrumbs requested for "Sneakers" with locale `pl`, Then three items Men/Shoes/Sneakers are returned in Polish where translated, falling back to default names.

### Collections

- **AC-F08-20** Given a manual collection, When I add 3 products and reorder them, Then `collection.products(sort=default)` returns them in the new order and `collection.products_changed` was emitted on add.
- **AC-F08-21** Given a smart collection with rules `category in [Dresses] AND price ≤ 200 PLN (channel PL)`, When I save, Then status becomes pending → idle, members equal the products satisfying the predicate, and `product_count` is updated.
- **AC-F08-22** Given a global-scope smart collection, When I save a `price` rule without channel, Then `INVALID` "Channel must be set for this rule."
- **AC-F08-23** Given a per_channel "Sale" collection listed in PL and DE, When variant V of product P gets a discounted price only in PL, Then within 60 s P is a member for PL but not for DE.
- **AC-F08-24** Given a smart collection, When I exclude a matching product, Then it no longer appears in storefront or admin "Matching" list, and appears under "Excluded".
- **AC-F08-25** Given a smart collection, When I pin a non-matching product with `allow_non_matching=true`, Then it appears first in the listing.
- **AC-F08-26** Given a smart collection, When I preview rules in the editor, Then I see the total count and per-channel visible counts and a sample within 2 s (or an approximate flag).
- **AC-F08-27** Given "New arrivals" with `created_at within_last_days 30`, When a product becomes 31 days old, Then after the next nightly (or hourly when window ≤ 7 days) run it is removed.
- **AC-F08-28** Given rule edits during a running materialization, Then the running result is discarded and a new run uses the latest rules (`materialized_rules_version` equals `rules_version` when idle).
- **AC-F08-29** Given a collection listing in PL with `published_at` in the future, When that time passes, Then within 1 minute `collection.published` is emitted with `reason = scheduled` and the collection is returned by the storefront in PL.
- **AC-F08-30** Given `unpublish_at` reached, Then `collection.unpublished` (`reason = scheduled`) and storefront `NOT_FOUND` in that channel.
- **AC-F08-31** Given a staff member restricted to channel PL, When they try to publish the collection in DE, Then `PERMISSION_DENIED`; publishing in PL succeeds.
- **AC-F08-32** Given smart collection S, When I convert it to manual, Then current members are stored as manual rows in current order and rules are deleted.
- **AC-F08-33** Given a smart rule `collection in [M]` where M is smart, Then `INVALID` "Only manual collections can be referenced".
- **AC-F08-34** Given sort `best_selling` with a 30-day window, Then products are ordered by units sold in the last 30 days in the requested channel, ties by newest.
- **AC-F08-35** Given an archived product that matches rules, Then it is not a member of the smart collection.
- **AC-F08-36** Given nightly rebuild finds rows that incremental processing missed, Then the rows are corrected and the `f08_materialization_drift_rows` metric is incremented.

### Brands & tags

- **AC-F08-40** Given brands "Nike" and "NIKE Inc." with 10 and 5 products, When I merge "NIKE Inc." into "Nike", Then 15 products have brand "Nike", "NIKE Inc." is deleted, its brand page redirects to "Nike", and `brand.merged` is emitted.
- **AC-F08-41** Given a brand with products, When I delete without force, Then `DEPENDENCY` with product count; with force, products have `brand_id = NULL`.
- **AC-F08-42** Given a brand whose manufacturer address is in the US and no EU responsible person, When saving, Then save succeeds with warning `GPSR_EU_RESPONSIBLE_PERSON_MISSING` and the list shows ⚠.
- **AC-F08-43** Given an internal tag on a product, When the storefront fetches the product, Then the tag is absent; after making the tag public, it is present within 60 s.
- **AC-F08-44** Given `tag.bulk_assign(product_ids, tag_names=["eco"], create_missing=true)` and no "eco" tag, Then an internal tag "eco" is created and assigned.
- **AC-F08-45** Given a product with 50 tags, When adding another, Then `TOO_MANY_TAGS`.
- **AC-F08-46** Given tags "Eco" and "eco-friendly" merged into "Eco", Then products carrying both have one `product_tag` row for "Eco".

### Cross-cutting

- **AC-F08-50** Every admin mutation in this module creates an F02 audit entry and emits its event in the same transaction (verified by outbox row existence after commit and absence after rollback).
- **AC-F08-51** MCP `category_delete` first call returns impact + `confirmation_token` without deleting; second call with token deletes.
- **AC-F08-52** `collection_create_from_description(dry_run=true)` returns proposed rules and a preview without persisting anything.

---

> **B1A.3 as built (2026-12-17).** `storefront_category.get` returns the effective facet configuration ready for `storefront_product.facets`: each `type: attribute` facet carries `attribute_slug`, resolved through F06 `storefront_attribute.list` (by public id or slug, whichever the configuration holds); a facet whose attribute is no longer visible and filterable in the storefront is left out of the storefront answer (the stored configuration is unchanged). The other facet types (`price`, `on_sale`, `in_stock`, …) pass through as configured.

## 16. Build slices

| Slice | Scope | Depends on | Deliverables / done when |
|---|---|---|---|
| **F08.1 Category core** | `category`, `category_translation` tables; create/update/get/list/tree; slug & slug_path; depth/path invariants; tree lock; events created/updated; permissions | F05 (locales), F04 core, F02 | AC-01, 02, 15 (visibility via flags), 19 |
| **F08.2 Tree operations** | Move (subtree recompute, cycle prevention), reorder, bulk move, delete strategies with dry-run, ReferenceRegistry integration, redirects via F21 service (stub if F21 absent), async large deletes (F23 bulk op) | F08.1, F07 (product.primary_category_id), F21 redirect service (optional stub) | AC-03..09 |
| **F08.3 Product membership** | `product_category`; `CategoryMembershipService`; products-in-category query; category.products admin; assign/unassign; count caches & recount job; F07 organization-card contract | F08.1, F07.1 (product) | AC-10..12 |
| **F08.4 Category pins & listing order** | `category_product_pin` (NEW); pin ops; pin cleanup consumer; default sort inheritance; sort strategies (best_selling via F22 stub returning 0) | F08.3 | AC-13, 14, 34 (category variant) |
| **F08.5 Category facets & storefront** | facet_config schema/validation/inheritance; storefront `category.get/tree/breadcrumbs/products` incl. localized slug_path resolution; JSON-LD; cache tags | F08.4, F06 (filterable flags, products.facets), F07 storefront product card | AC-15..19 |
| **F08.6 Brands** | `brand`, `brand_translation`; CRUD, merge, GPSR fields & warnings, assign products, storefront brand ops | F08.1 patterns, F07.1, F09 | AC-40..42 |
| **F08.7 Tags** | `tag`, `product_tag`; CRUD, merge, bulk assign/unassign, public/internal exposure | F07.1 | AC-43..46 |
| **F08.8 Manual collections** | `collection` (kind manual), `collection_translation`, `collection_product` (manual), `collection_channel_listing` with scheduler & visibility events; manual ops; storefront collection ops; sort strategies | F07 (listings caches), F05 channels | AC-20, 29..31, 34 |
| **F08.9 Smart collections — rules & full materialization** | `collection_rule`; rule validation/compilation; preview; full run worker with status machine & atomic swap; pins/exclusions; convert kind | F08.8, F06 (attribute storage), F07 (price caches), F10 (in-stock predicate) | AC-21, 22, 24..26, 28, 32, 33, 35 |
| **F08.10 Incremental materialization & nightly rebuild** | Event consumers (§8.8.2), dependency index `rule_fields`, debouncing, replay queue, time-dependent hourly runs, drift metric, F13 bulk-promotion coalescing | F08.9, F04 event bus, F13 events (optional) | AC-23, 27, 36 |
| **F08.11 Dashboard — categories** | Tree editor (DnD, search, keyboard, bulk), detail tabs (General, Products with pins, Subcategories, Facets, SEO, Translations, Metadata, History), modals (move, delete) | F08.2–F08.5, F25 shell, F09 picker | UI parts of AC-04..07, 13 |
| **F08.12 Dashboard — collections, brands, tags** | Collection list/detail, rule builder with live preview, products card modes, convert modal; brand list/detail; tags screen; product-editor organization card components (shared with F07) | F08.6–F08.10, F06 attribute field renderer (filter mode) | UI parts of AC-20..33, 40..46 |
| **F08.13 MCP composites & AI** | `category_tree_import`, `collection_create_from_description`, `category_suggest_for_products`, `catalog_find_uncategorized`; destructive confirmation flow | F08.2, F08.9, F04 MCP | AC-51, 52 |

**Build status of F08.11 (as built):** *Catalog → Categories* is the tree (`category.tree` with counts) on the left and the chosen category on the right (`?item=`, `&tab=products|filters|seo`; on a phone one of the two at a time). Create and edit are one dialog (`?item=new&parent=…`, `&edit=1`): name, slug, parent (create), visibility, description, background image with its text, icon, default sort. Dragging (one or the selected categories), the keyboard, the menu of a node and *Move to…* all send `category.move` one after the other with a position, show the result at once, put it back when the API refuses, and offer *Undo*, which moves back. The delete dialog shows the `dry_run` impact of the chosen strategies. *Products* pins, orders pins by drag, assigns, sets the main category and removes. *Filters* is the per-category editor of the search settings (F22 §12.10) with the counts shoppers see. A tree of up to 100 categories starts open.
Differences from §12.1 and §12.2: search matches the name in the default language and the slug, not translations or external references; the whole tree is loaded and only open branches are rendered (no virtualization or loading per level); no import or export of the tree, no renaming in the row, no icon or pins count in the row, no *View on storefront* and *View products* in the menu; *Undo* leaves the redirects to F21, which resolves them; subcategories are managed in the tree instead of a tab; the products table has no channel, brand or type columns and filters and no bulk actions; no layout key, external reference, metadata, history and *Used in* on the page; translations are edited in *Translations* (F26.8).

Implementation notes (F08.6–F08.10, F08.12, F08.13): **Dirty queue:** incremental materialization replays `collection_dirty_product` (environment_id, collection_id, product_id), written by the `collection_membership` consumer (consumer key added to F04 `CONSUMER_KEYS`) and drained by the `collections.tick` job (API job processor, scheduled by the worker every minute; UTC minute 0 sets `hourly` runs, UTC hour 3 `nightly`). `collection` also carries `rule_fields` and retry bookkeeping (retries after 1, 5 and 30 minutes; stale `running` runs go back to `pending`). Smart collections are evaluated in SQL over the product table, not through `product.list`. **Deferred:** attribute rules (F06.6) and `in_stock` rules (F10) answer `INVALID_RULE`; `best_selling` sort behaves like `newest` until F22; redirects (F21), F13/F11 references and F23 bulk deletes use their stubs. **Storefront product summary:** F08 serves the `category` (`{id, name, slug, url_path}`, like a breadcrumb item) and `brand` (`{id, name, slug}`) of F07 storefront product summaries through the F07 port `StorefrontCatalogRefs` (adapter `apps/api/src/categories/storefront-refs.ts`, one batch query each per page), localized in the request locale; a hidden category (or one in a hidden branch) and a hidden brand show as `null`. **F08.13:** `category_tree_import`, `category_suggest_for_products` (word overlap, embeddings arrive with F22) and `catalog_find_uncategorized` are registry operations (`category.tree_import`, `category.suggest_for_products`, `catalog.find_uncategorized`) and so MCP tools by generation; `category_delete` is `destructive`, so AC-F08-51 is the generic F04 confirmation flow. `collection_create_from_description` (AC-F08-52) needs the F22 LLM and is not built; `collection.preview_rules` is its preview half.

Parallelization: F08.6 and F08.7 can start right after F07.1; F08.8 in parallel with F08.2–F08.5; F08.11 and F08.12 can start against API mocks once their API slices are merged.

---

## 17. Open questions

| # | Question | Proposed default |
|---|---|---|
| Q1 | `category_product_pin` is a **NEW table — not in registry**. Approve adding it to `02-entity-registry.md` under F08 (no API prefix). | Add. |
| Q2 | Per-channel category visibility/assortment (category hidden in DE but visible in PL) — needed in v1? Would require a `category_channel_listing` table. | Not in v1; use `is_visible` + menus per channel (F21). |
| Q3 | Should smart rules support nested groups ((A AND B) OR C)? | v1: flat all/any + `is_negated`; revisit with `rule_group` column. |
| Q4 | Smart-collection evaluation over **variants** (variant-level collection membership, e.g. "red variants only") — needed for storefront listings showing a specific variant? | v1 membership is product-level; attribute rules on variant attributes match if any variant matches; storefront may pass the matched attribute filter to select the displayed variant (F07). |
| Q5 | Tag names translatable for public tags? Registry has no `tag_translation`. | Not in v1; public tags are used as slugs/badges and storefronts translate labels themselves. |
| Q6 | Tags on other entities (customers, orders) — F14/F18 may want them. Reuse `tag` with an `entity_type` scope, or separate tables per module? | Separate per module; `tag` remains product-only. |
| Q7 | F07 must expose `product.status`, `rating_average`, `rating_count`, `product_channel_listing.price_min/discounted_price_min`, `published_at` caches used by sorts and rules; F10 must provide `AvailabilityService.inStockPredicate(channel)` as a SQL fragment/index field; F13 must include `affected_variant_count` in `promotion.started/ended`. Confirm with F07/F10/F13 authors. | As stated. |
| Q8 | Should collections support a `product_limit` (top N by sort, e.g. "Top 50 best sellers") ? | Not in v1; storefronts paginate. |
| Q9 | Brand `name` is [T] per registry; most merchants never translate brand names. Keep translation support but hide it behind "Show translations" in UI? | Yes. |
| Q10 | GPSR data could also be needed per product (product-specific safety info, warnings). Owner: F07 attributes (F06 typed attributes) or dedicated fields? | Use F06 attributes in a "Safety & compliance" attribute group for product-specific data; manufacturer data stays on brand. |
