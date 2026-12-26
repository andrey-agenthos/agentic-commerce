# F07 — Products & Variants

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **C-08**. Where they conflict with this doc, 03 wins.

**Status:** Draft v0.1 · **Owner module:** F07 · **Layer:** 2 Catalog · **Dashboard:** Store
**Normative references:** `01-conventions.md` (all sections), `02-entity-registry.md` (F07 tables, core events §4, permission resources §5), `F06-attributes-product-types.md` (attribute storage, assignment service, attribute field renderer, publish gate, selection signature), `F08-categories-collections.md` (categories, collections, brands, tags), `F09-media-assets.md` (assets), `F10-inventory-warehouses.md` (stock, preorder behaviour), `F13-discounts-giftcards.md` (catalogue promotions, gift card issuing), `F11-crosssell-upsell-bundles.md` (bundle structure).

---

## 1. Summary

### 1.1 Purpose

F07 owns the **sellable catalog**: products (containers of content, attributes, media, SEO, organization) and their **variants** (the sellable, stockable, priced units). It owns per-channel publishing of products, per-channel pricing of variants (the **only** place a catalog price lives), price history for EU Omnibus compliance, product & variant media, digital content delivery, and gift-card / service / digital product behaviour at the catalog level.

Core principles (from 00-README §4 and the user brief):

1. **Products never carry a price.** All prices live on `variant_channel_listing.price_amount`.
2. **Every product has ≥ 1 variant.** A product whose type has `has_variants = false` has exactly one *default variant*; the variant UI is hidden and the product editor shows variant fields (SKU, price, stock, weight) inline.
3. **Variants are sub-products, one level only.** A variant can have its own attribute values (from the product type's variant-attribute set, see F06), its own media subset, name, SKU, barcodes, weight, dimensions, quantity limits, prices per channel. **A variant can never have variants.**
4. **Typed attributes.** Product- and variant-level attribute values are stored and validated by F06; F07 renders them with the F06 attribute field renderer and calls the F06 assignment service on save.

### 1.2 In scope

- `product` CRUD, status lifecycle (draft → active → archived), soft delete/restore/purge.
- `product_variant` CRUD, default variant, ordering, variant matrix generator (cartesian product of selection-attribute values) with SKU/name templates.
- Per-channel product listings (publish, schedule, visible in listings, available for purchase) and per-channel variant listings (price, compare-at, cost, availability flag, preorder threshold, gift-card custom amount range).
- Price history ledger, EU Omnibus `prior_price` computation, `variant.price_changed` event.
- Discounted price cache (written by F13), price-range caches on product listings.
- Product media (asset references from F09, roles, ordering, alt override [T]) and variant media subsets.
- SEO for products: slug & URL, SEO block (01 §13), generated JSON-LD (Product / ProductGroup / Offer / AggregateRating / Brand / GTIN), Google snippet preview.
- Product kinds behaviour: standard, digital (digital_content & download links), gift card (denominations, custom amounts, issuing via F13), service (no shipping), bundle (structure by F11; F07 notes behaviour).
- Product type change with impact analysis, duplicate (deep copy), bulk edit, bulk publish, archive, delete.
- AI-assisted generation of description and SEO (MCP tool + dashboard button).
- Product list (admin) and product queries (storefront), including filters by attributes, categories (with descendants), collections, brands, tags, channel availability, stock status, price range.
- Translations of product, variant, product media alt.

### 1.3 Out of scope (owned elsewhere)

| Topic | Owner |
|---|---|
| Attribute definitions, values, product types, assignment tables, facet semantics, attribute field renderer | F06 |
| Categories tree, `product_category`, collections, `collection_product`, brands, tags, `product_tag`, category pins | F08 |
| Assets, renditions, uploads, `asset_usage` | F09 |
| Stock quantities, warehouses, preorder allocation/threshold enforcement, back-in-stock | F10 |
| Bundle components & choice groups (`bundle_component`), relations, recommendations | F11 |
| Tax classes, price lists (B2B/tiered), channel price derivation rules | F12 |
| Catalogue promotions (compute `discounted_price_amount`), gift-card issuing & ledgers | F13 |
| Reviews & `product_rating_summary` (source of F07 rating cache) | F14 |
| Checkout pricing pipeline (consumes F07 price) | F15 |
| Order line snapshots, fulfillment (triggers digital download links & gift-card issuing) | F18 |
| URL redirects on slug change, sitemaps, SEO defaults/templates | F21 |
| Search index, facet computation engine, analytics rollups | F22 |
| CSV/XLSX import/export, async bulk operations > 100 items | F23 |

---

## 2. Dependencies

### 2.1 Requires

| Module | What F07 uses |
|---|---|
| F02 | RBAC (`products:*`), channel-restricted role assignments, audit log |
| F04 | API skeleton, event outbox (`domain_event`), MCP tool exposure, idempotency |
| F05 | `channel` (currency, status), `environment_locale`, store settings (weight unit, default `track_inventory`, Omnibus mode, SKU required flag), translation model |
| F06 | `product_type`, `attribute`, `attribute_value`, assignment service, publish gate, selection signature algorithm, attribute field renderer |
| F08 | `category` (primary category FK), `brand` (FK), services to write `product_category`, `product_tag`, `collection_product` |
| F09 | `asset` (media, digital files, OG image), upload, library picker, `asset_usage` registration |
| F12 | `tax_class` (product override) |

### 2.2 Consumed by

| Module | What it uses from F07 |
|---|---|
| F08 | Product data for smart collection rules (type, brand, price per channel, on-sale, created_at, rating) |
| F10 | `product_variant` (stock rows, `track_inventory`, preorder fields), `variant_channel_listing.preorder_quantity_threshold` |
| F11 | Products/variants as relation endpoints; bundle variants |
| F12 | Variant prices as base for price lists and channel price rules (writes `price_amount` via F07 op when rules apply) |
| F13 | Product/variant selectors for promotions; writes `discounted_price_amount` cache via internal op; issues gift cards for `gift_card` variants |
| F14 | Wishlists, reviews (product_id), writes rating cache via internal op |
| F15 | Purchasability check, base price, quantity limits, weight, `is_shipping_required` |
| F18 | Snapshots (name, SKU, attributes, prices) into `order_line`; triggers digital download link creation |
| F19 | Events `variant.price_changed`, `product.published`, used by price-drop and new-arrival journeys |
| F21 | Slug change redirects; sitemap entries; menu item links to products |
| F22 | Search documents; facet data; analytics |
| F23 | Import/export mapping of all F07 fields |

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Product** | Container: name, description, type, organization (categories, brand, tags, collections), product-level attributes, media, SEO, channel listings. Not sellable by itself. |
| **Variant** | Sellable unit of a product (one SKU). Holds variant-level attributes, identifiers, physical data, quantity limits, preorder settings, per-channel prices. Cannot have children. |
| **Default variant** | `product.default_variant_id`. For `has_variants=false` the single variant; for multi-variant products the variant pre-selected on the PDP (defaults to first by `sort_order`). |
| **Selection attributes / axes** | Variant attributes with `is_variant_selection=true` (≤ 5) defined on the product type (F06). They define the variant matrix (e.g. Color × Size). |
| **Selection signature** | Hash of a variant's selection values; unique per product (F06 algorithm; F07 column). |
| **Variant matrix** | The cartesian product of chosen values of all selection attributes; each cell is a potential variant. |
| **Product channel listing** | Product × channel row: published flag & date, scheduled unpublish, visible in listings, available-for-purchase date, price range caches. |
| **Variant channel listing** | Variant × channel row: the price (only price), compare-at ("was"/MSRP), cost, discounted price cache, prior price (Omnibus), availability flag, preorder threshold, custom-amount bounds (gift cards). |
| **Visible in channel** | Computed: `status=active ∧ deleted_at IS NULL ∧ pcl.is_published ∧ pcl.published_at ≤ now ∧ (pcl.unpublish_at IS NULL ∨ pcl.unpublish_at > now)`. |
| **Purchasable** | Computed per variant per channel: visible product ∧ `pcl.available_for_purchase_at ≤ now` ∧ vcl exists ∧ `vcl.price_amount NOT NULL` ∧ `vcl.is_available_for_purchase` ∧ variant not deleted. Stock is a separate F10 concern ("in stock"). |
| **Compare-at price** | Merchant-entered reference ("was" price / MSRP) shown struck through. Subject to Omnibus rules when Omnibus mode is on. |
| **Discounted price** | Price after the best catalogue promotion (F13). Cached on vcl. |
| **Prior price (Omnibus)** | Lowest effective price in the 30 days before the current price reduction started (EU Directive 2019/2161, art. 6a). |
| **Effective price** | `COALESCE(discounted_price_amount, price_amount)` — the price a shopper without price lists pays. |
| **Reduction period** | Continuous interval during which the variant shows a reduction (discounted < price, or compare_at > price). Starts at `vcl.reduction_started_at`. |
| **Product kind** | From `product_type.kind`: standard, digital, gift_card, service, bundle. Drives shipping, fulfillment and editor behaviour. |
| **Digital content** | File (F09 asset) delivered to buyers of a digital variant via time-limited, count-limited download links. |
| **Denomination** | Gift-card variant with a fixed face value (price). Optional custom-amount variant accepts shopper-entered amount within bounds. |
| **Product media** | Asset attached to a product with a role (gallery, thumbnail, hero, swatch, size_chart, video, model_3d), sort order, alt override. |
| **Variant media** | Subset of product media shown when the variant is selected (e.g. red photos for red variant). |
| **Soft delete** | `deleted_at` set; hidden everywhere except "Trash"; restorable 30 days; purged afterwards. |

---

## 4. User stories

### 4.1 Merchant admin / catalog manager
- **US-F07-01** As a catalog manager, I create a T-shirt product of type "Apparel" with name, rich description, brand, primary category "Men › T-shirts", additional category "Sale", tags and collections, so that it is organized for navigation and search.
- **US-F07-02** As a catalog manager, I fill product-level attributes (Material, Care instructions, Fit) using the right editor for each attribute input type (dropdown, multiselect, rich text, numeric with unit, file…).
- **US-F07-03** As a catalog manager, I generate variants for Color {Red, Navy} × Size {S, M, L} in one step, preview the 6 combinations, skip combinations that already exist, set SKUs from a template, and set a default price per channel.
- **US-F07-04** As a catalog manager, I edit variants in a spreadsheet-like grid (SKU, price per channel, compare-at, stock summary) with inline edits and paste from a spreadsheet.
- **US-F07-05** As a catalog manager, I assign the red photos to the red variants so the storefront swaps the gallery when the shopper picks red.
- **US-F07-06** As a catalog manager, I publish a product in channels "PL – PLN" and "DE – EUR" with a future publish date, and set the date from which it can be purchased (pre-launch "coming soon" page).
- **US-F07-07** As a merchant, I set a compare-at price and the dashboard warns me if Omnibus requires a prior price lower than what I display.
- **US-F07-08** As a merchant, I see the purchase cost and margin per variant (only if I have `products:read_cost`).
- **US-F07-09** As a catalog manager, I archive a discontinued product so it disappears from the storefront but remains in reports and past orders.
- **US-F07-10** As a catalog manager, I duplicate a product (with variants, attributes, media, listings unpublished) to create a similar product quickly.
- **US-F07-11** As a catalog manager, I change a product's type and see beforehand which attribute values will be lost.
- **US-F07-12** As a catalog manager, I bulk-select 50 products and add them to a collection, change their brand, or publish them in a channel.
- **US-F07-13** As a catalog manager, I edit SEO title/description and slug and see a Google snippet preview; I see the generated JSON-LD.
- **US-F07-14** As a merchant selling e-books, I attach a PDF to a digital variant with a 5-download, 7-day link policy, auto-fulfilled after payment.
- **US-F07-15** As a merchant, I sell gift cards in denominations 50/100/200 PLN and a custom amount between 20 and 1 000 PLN.
- **US-F07-16** As a merchant selling installation services, I create a service product which never requires shipping.
- **US-F07-17** As a catalog manager, I set quantity limits (min 2, max 10, increments of 2) on a variant sold in pairs.
- **US-F07-18** As a catalog manager, I translate product name, description, SEO, slug and variant names into German.
- **US-F07-19** As a catalog manager, I restore a product I deleted by mistake within 30 days.

### 4.2 Marketer
- **US-F07-20** As a marketer, I use "Generate with AI" to draft an SEO description from attributes and description, then edit it.
- **US-F07-21** As a marketer, I trigger a price-drop journey whenever a wishlisted variant's effective price drops (`variant.price_changed`).

### 4.3 Support agent
- **US-F07-22** As a support agent, I look up a variant by SKU or EAN to answer a customer question (read-only).
- **US-F07-23** As a support agent, I re-issue a download link for a customer whose link expired.

### 4.4 Developer
- **US-F07-24** As a developer, I create a product with variants, attribute values and channel listings in a single API call (`product.create` with nested input), idempotently.
- **US-F07-25** As a developer, I address products and variants by `ext:<external_reference>` from my ERP.
- **US-F07-26** As a developer, I subscribe to `variant.price_changed` and `product.published` webhooks.

### 4.5 Shopper (storefront API)
- **US-F07-27** As a shopper, I see only products published in my channel, with price ranges, the discounted price, the struck-through price, and the Omnibus "lowest price in the last 30 days".
- **US-F07-28** As a shopper, I pick Color then Size and see which combinations are available.
- **US-F07-29** As a shopper, I download my purchased e-book from a link in my order confirmation.

### 4.6 AI agent via MCP
- **US-F07-30** As an AI agent, I can create a full product (type, attributes, variants, prices, listings) from a supplier spec sheet using `product_create`, then call `product_generate_content` to fill description & SEO in three locales, constrained by the calling user's permissions.
- **US-F07-31** As an AI agent, I can run `product_variants_generate` with `dry_run=true` to show the merchant the matrix before creating it.

---

## 5. Data model

All tables are environment-scoped (`environment_id uuid NOT NULL` first in every index, 01 T-1). "＋ standard columns" = `id, environment_id, created_at, updated_at, created_by actor_ref, updated_by actor_ref, version, metadata, private_metadata` (01 §4). Money uses `numeric(19,4)` + `currency char(3)` on the same row.

### 5.1 `product` (prefix `prd`)

Purpose: the product container. Soft-deleted.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | FK → environment.id | |
| product_type_id | uuid | N | | FK → product_type.id (F06) ON DELETE RESTRICT | Determines attributes, kind, has_variants |
| name **[T]** | text | N | | length 1–250 | Display name |
| slug | text | N | | slug regex (01 §3), ≤ 255; unique partial (env, slug) WHERE deleted_at IS NULL | URL key |
| description **[T]** | jsonb | Y | NULL | rich text block document (01 §5), ≤ 512 KB serialized, ≤ 1 000 blocks | Long description |
| description_plaintext | text | Y | NULL | derived, ≤ 100 000 chars | Search/SEO default projection |
| short_description **[T]** | text | Y | NULL | ≤ 500 chars, plain | Listing teaser / meta default fallback |
| status | text | N | 'draft' | enum(draft\|active\|archived) | Lifecycle (§7.1) |
| status_changed_at | timestamptz | N | now() | | |
| primary_category_id | uuid | Y | NULL | FK → category.id (F08) ON DELETE SET NULL (F08 reassigns first) | Canonical category (breadcrumbs, canonical URL) |
| brand_id | uuid | Y | NULL | FK → brand.id (F08) ON DELETE SET NULL | |
| tax_class_id | uuid | Y | NULL | FK → tax_class.id (F12) ON DELETE SET NULL | Override; NULL ⇒ inherit `product_type.tax_class_id` |
| default_variant_id | uuid | Y | NULL | FK → product_variant.id (not deferrable: the create transaction inserts the product, then its variants, then sets this column), ON DELETE SET NULL | Pre-selected/only variant; NULL only transiently inside a create transaction |
| weight_grams | numeric(12,3) | Y | NULL | ≥ 0, ≤ 10 000 000 | Product default weight; variant weight overrides; falls back to `product_type.default_weight_grams` |
| seo_title **[T]** | text | Y | NULL | ≤ 70 | 01 §13 |
| seo_description **[T]** | text | Y | NULL | ≤ 300 | 01 §13 |
| seo_keywords | text[] | N | '{}' | ≤ 20 items, each ≤ 64 | 01 §13 |
| og_image_asset_id | uuid | Y | NULL | FK → asset.id (F09) ON DELETE SET NULL | Social share image; default first gallery image |
| canonical_url | text | Y | NULL | absolute https URL ≤ 2 048 | Overrides generated canonical |
| noindex | boolean | N | false | | Adds robots noindex; excluded from sitemap |
| structured_data_overrides | jsonb | N | '{}' | JSON object ≤ 16 KB | Deep-merged into generated JSON-LD (§8.11) |
| search_keywords | text[] | N | '{}' | ≤ 50 items, each ≤ 64 | Extra search terms (synonyms, misspellings) for F22 |
| search_boost | smallint | N | 0 | −10..10 | Ranking hint for F22 |
| rating_average | numeric(3,2) | Y | NULL | 1.00–5.00 | Cache from F14 `product_rating_summary` |
| rating_count | integer | N | 0 | ≥ 0 | Cache from F14 |
| is_gift_card_physical | boolean | N | false | only meaningful when kind=gift_card | Physical card (shipping) vs e-card; mirrors type default, overridable |
| available_variant_count | integer | N | 0 | ≥ 0 | Cache: non-deleted variants |
| external_reference | text | Y | NULL | ≤ 255; unique partial (env, external_reference) WHERE NOT NULL AND deleted_at IS NULL | ERP/PIM id |
| archived_at | timestamptz | Y | NULL | | Set when status → archived |
| first_published_at | timestamptz | Y | NULL | | First time visible in any channel ("new arrivals", F08 `created_at` rules use created_at) |
| deleted_at | timestamptz | Y | NULL | | Soft delete |
| deleted_by | actor_ref | Y | NULL | | |
| ＋ standard columns | | | | | created_at, updated_at, created_by, updated_by, version, metadata, private_metadata |

Indexes:
- `ux_product_slug` UNIQUE (environment_id, slug) WHERE deleted_at IS NULL
- `ux_product_extref` UNIQUE (environment_id, external_reference) WHERE external_reference IS NOT NULL AND deleted_at IS NULL
- `ix_product_type` (environment_id, product_type_id)
- `ix_product_category` (environment_id, primary_category_id)
- `ix_product_brand` (environment_id, brand_id)
- `ix_product_status_updated` (environment_id, status, updated_at DESC) WHERE deleted_at IS NULL
- `ix_product_created` (environment_id, created_at DESC) WHERE deleted_at IS NULL
- `ix_product_deleted` (environment_id, deleted_at) WHERE deleted_at IS NOT NULL (purge job)
- `ix_product_name_trgm` GIN (environment_id, name gin_trgm_ops) — admin search fallback when F22 is unavailable
- `ix_product_metadata` GIN (metadata jsonb_path_ops)

Notes:
- `kind`, `has_variants`, `is_shipping_required` are read from `product_type` (never duplicated) except `is_gift_card_physical`.
- `description_plaintext` is regenerated on every description write (strip blocks to text, collapse whitespace).
- `rating_*` columns are written only via internal op `product.set_rating_cache` (F14).

### 5.2 `product_translation`

PK (product_id, locale). Pattern 01 §12.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| environment_id | uuid | N | | FK → environment.id | |
| product_id | uuid | N | | FK → product.id ON DELETE CASCADE; PK part | |
| locale | text | N | | BCP-47; must be in `environment_locale`, ≠ default locale; PK part | |
| name | text | Y | NULL | 1–250 | NULL ⇒ fallback |
| slug | text | Y | NULL | slug regex ≤ 255; unique partial (env, locale, slug) WHERE NOT NULL | Localized URL key (optional) |
| description | jsonb | Y | NULL | rich text | |
| description_plaintext | text | Y | NULL | derived | |
| short_description | text | Y | NULL | ≤ 500 | |
| seo_title | text | Y | NULL | ≤ 70 | |
| seo_description | text | Y | NULL | ≤ 300 | |
| translated_by | text | N | 'human' | enum(human\|machine) | |
| status | text | N | 'published' | enum(draft\|published) | Draft translations not served on storefront |
| source_hash | text | N | | sha256 of default-locale values of translated fields at translation time | Outdated detection |
| updated_at | timestamptz | N | now() | | |
| updated_by | actor_ref | Y | NULL | | |

Indexes: PK; `ux_product_translation_slug` UNIQUE (environment_id, locale, slug) WHERE slug IS NOT NULL.

### 5.3 `product_variant` (prefix `var`)

Purpose: sellable unit. Soft-deleted.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| product_id | uuid | N | | FK → product.id ON DELETE CASCADE | Parent product (variants of variants impossible: no parent_variant column exists by design) |
| sku | citext | Y | NULL | ≤ 64; regex `^[A-Za-z0-9][A-Za-z0-9._\-/]*$`; unique partial (env, sku) WHERE sku IS NOT NULL AND deleted_at IS NULL | Stock keeping unit; required if store setting `sku_required` |
| name **[T]** | text | Y | NULL | ≤ 250 | Explicit name; NULL ⇒ generated from `product_type.variant_name_template` (§8.5) |
| sort_order | integer | N | 0 | ≥ 0 | Position within product |
| selection_signature | text | Y | NULL | 40 hex chars; unique partial (env, product_id, selection_signature) WHERE deleted_at IS NULL AND selection_signature IS NOT NULL | F06 §8 algorithm; NULL only for has_variants=false |
| gtin | text | Y | NULL | digits only, length 8/12/13/14, valid mod-10 check digit (§8.12) | Normalized barcode (GTIN-8, UPC-A, EAN-13, GTIN-14) |
| gtin_format | text | Y | NULL | enum(gtin_8\|upc_a\|ean_13\|gtin_14); generated from length | |
| isbn | text | Y | NULL | ISBN-10 or ISBN-13 normalized without hyphens, valid check digit | Books |
| mpn | text | Y | NULL | ≤ 70 | Manufacturer part number |
| weight_grams | numeric(12,3) | Y | NULL | ≥ 0 | NULL ⇒ product.weight_grams ⇒ product_type.default_weight_grams |
| length_mm | numeric(10,2) | Y | NULL | ≥ 0 | Packed dimensions |
| width_mm | numeric(10,2) | Y | NULL | ≥ 0 | |
| height_mm | numeric(10,2) | Y | NULL | ≥ 0 | |
| track_inventory | boolean | N | (store/type default) | | false ⇒ always in stock (F10) |
| min_quantity_per_order | integer | N | 1 | ≥ 1, ≤ max when max set | Per checkout line |
| max_quantity_per_order | integer | Y | NULL | ≥ min | Per checkout (sum of lines of this variant) |
| quantity_increment | integer | N | 1 | ≥ 1; `min_quantity_per_order % quantity_increment = 0` | Quantities must be multiples |
| max_quantity_per_customer | integer | Y | NULL | ≥ 1 | Lifetime across orders (non-cancelled) per customer/email; enforced by F15 |
| is_preorder | boolean | N | false | | Preorder mode (behaviour owned by F10) |
| preorder_end_at | timestamptz | Y | NULL | > now on set | Preorder auto-ends (F10 converts to regular stock) |
| preorder_global_threshold | integer | Y | NULL | ≥ 0 | Max preorder units across channels (F10 enforces) |
| preorder_ships_on | date | Y | NULL | | Expected ship date shown on storefront |
| is_shipping_required | boolean | Y | NULL | | NULL ⇒ from type (and product for gift cards); explicit false allowed only for kinds that allow it (§6) |
| is_open_amount | boolean | N | false | only when kind=gift_card | Gift card open-amount variant (§8.15; renamed from `allows_custom_amount` per 03 C-08) |
| external_reference | text | Y | NULL | ≤ 255; unique partial (env, external_reference) WHERE NOT NULL AND deleted_at IS NULL | |
| deleted_at | timestamptz | Y | NULL | | |
| deleted_by | actor_ref | Y | NULL | | |
| ＋ standard columns | | | | | |

Indexes:
- `ux_variant_sku` UNIQUE (environment_id, sku) WHERE sku IS NOT NULL AND deleted_at IS NULL
- `ux_variant_signature` UNIQUE (environment_id, product_id, selection_signature) WHERE deleted_at IS NULL AND selection_signature IS NOT NULL
- `ux_variant_extref` UNIQUE (environment_id, external_reference) WHERE external_reference IS NOT NULL AND deleted_at IS NULL
- `ix_variant_product_sort` (environment_id, product_id, sort_order) WHERE deleted_at IS NULL
- `ix_variant_gtin` (environment_id, gtin) WHERE gtin IS NOT NULL (non-unique: same GTIN may legitimately appear in two variants, e.g. bundle/component; warning only, BR-F07-24)
- `ix_variant_isbn` (environment_id, isbn) WHERE isbn IS NOT NULL
- `ix_variant_mpn` (environment_id, mpn) WHERE mpn IS NOT NULL
- `ix_variant_preorder_end` (environment_id, preorder_end_at) WHERE is_preorder

Notes:
- `is_default` is exposed in the API as computed `product.default_variant_id = variant.id`.
- Effective weight: `COALESCE(variant.weight_grams, product.weight_grams, product_type.default_weight_grams, 0)`.

### 5.4 `product_variant_translation`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| environment_id | uuid | N | | | |
| variant_id | uuid | N | | FK → product_variant.id ON DELETE CASCADE; PK part | |
| locale | text | N | | PK part; enabled locale ≠ default | |
| name | text | Y | NULL | ≤ 250 | |
| translated_by | text | N | 'human' | enum(human\|machine) | |
| status | text | N | 'published' | enum(draft\|published) | |
| source_hash | text | N | | | |
| updated_at | timestamptz | N | now() | | |
| updated_by | actor_ref | Y | NULL | | |

### 5.5 `product_channel_listing` (prefix `pcl`)

Purpose: product availability per channel. One row per (product, channel). Absence of row ⇒ product not in channel.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| product_id | uuid | N | | FK → product.id ON DELETE CASCADE | |
| channel_id | uuid | N | | FK → channel.id (F05) ON DELETE CASCADE | |
| is_published | boolean | N | false | | Merchant intent |
| published_at | timestamptz | Y | NULL | | When publication starts; NULL with is_published=true ⇒ set to now() on write |
| unpublish_at | timestamptz | Y | NULL | > published_at | Scheduled end of visibility |
| visible_in_listings | boolean | N | true | | false ⇒ reachable by slug/ID only (hidden from category/collection/search listings) |
| available_for_purchase_at | timestamptz | Y | NULL | | NULL ⇒ not purchasable ("coming soon"); ≤ now ⇒ purchasable |
| is_visible_cached | boolean | N | false | | Materialized visibility (§8.1), maintained on write + scheduler |
| currency | char(3) | N | | = channel.currency | For price caches |
| price_min_amount | numeric(19,4) | Y | NULL | | Min `price_amount` over purchasable-priced variants in channel |
| price_max_amount | numeric(19,4) | Y | NULL | | |
| discounted_price_min_amount | numeric(19,4) | Y | NULL | | Min effective price |
| discounted_price_max_amount | numeric(19,4) | Y | NULL | | |
| is_on_sale_cached | boolean | N | false | | Any variant with discounted < price (or compare_at > price) |
| price_caches_updated_at | timestamptz | Y | NULL | | |
| ＋ standard columns | | | | | (metadata/private_metadata included) |

Indexes:
- `ux_pcl_product_channel` UNIQUE (environment_id, product_id, channel_id)
- `ix_pcl_channel_visible` (environment_id, channel_id, is_visible_cached, visible_in_listings)
- `ix_pcl_schedule_publish` (environment_id, published_at) WHERE is_published AND NOT is_visible_cached
- `ix_pcl_schedule_unpublish` (environment_id, unpublish_at) WHERE unpublish_at IS NOT NULL AND is_visible_cached
- `ix_pcl_channel_price` (environment_id, channel_id, discounted_price_min_amount)

### 5.6 `variant_channel_listing` (prefix `vcl`)

Purpose: variant price & availability per channel — **the only catalog price**.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| variant_id | uuid | N | | FK → product_variant.id ON DELETE CASCADE | |
| channel_id | uuid | N | | FK → channel.id ON DELETE CASCADE | |
| product_channel_listing_id | uuid | N | | FK → product_channel_listing.id ON DELETE CASCADE | Must exist (product in channel) |
| currency | char(3) | N | | = channel.currency (CHECK via trigger) | |
| price_amount | numeric(19,4) | Y | NULL | ≥ 0, ≤ 999 999 999; scale ≤ currency.decimals | Base selling price (gross or net per channel tax config, 01 §6.2). NULL ⇒ not purchasable |
| compare_at_amount | numeric(19,4) | Y | NULL | > price_amount when set (warning if ≤) | "Was"/MSRP reference price |
| cost_amount | numeric(19,4) | Y | NULL | ≥ 0 | Purchase cost; hidden without `products:read_cost` |
| discounted_price_amount | numeric(19,4) | Y | NULL | ≤ price_amount | Cache written by F13 (best catalogue promotion); NULL ⇒ no promotion |
| discount_promotion_id | uuid | Y | NULL | FK → promotion.id (F13) ON DELETE SET NULL | Promotion that produced the discounted price |
| discounted_price_updated_at | timestamptz | Y | NULL | | |
| reduction_started_at | timestamptz | Y | NULL | | Start of current reduction period (§8.6) |
| prior_price_amount | numeric(19,4) | Y | NULL | | Omnibus lowest effective price in 30 days before `reduction_started_at`; NULL when no reduction |
| prior_price_override_amount | numeric(19,4) | Y | NULL | ≥ 0 | Manual override (imported history, legal advice); used instead of computed if set |
| is_available_for_purchase | boolean | N | true | | Per-variant per-channel kill switch |
| preorder_quantity_threshold | integer | Y | NULL | ≥ 0 | Channel preorder cap (F10 enforces) |
| open_amount_min | numeric(19,4) | Y | NULL | > 0; only if variant.is_open_amount | Gift card custom amount lower bound |
| open_amount_max | numeric(19,4) | Y | NULL | ≥ min | Upper bound |
| price_updated_at | timestamptz | Y | NULL | | Last change of price_amount |
| ＋ standard columns | | | | | |

Indexes:
- `ux_vcl_variant_channel` UNIQUE (environment_id, variant_id, channel_id)
- `ix_vcl_channel_price` (environment_id, channel_id, price_amount)
- `ix_vcl_pcl` (environment_id, product_channel_listing_id)
- `ix_vcl_promotion` (environment_id, discount_promotion_id) WHERE discount_promotion_id IS NOT NULL

Notes:
- Storefront API never returns `cost_amount`, `prior_price_override_amount`, `discount_promotion_id` internals beyond public promotion name (F13 decides).
- For gift-card custom-amount variants, `price_amount` is the suggested/default amount (must lie within bounds).

### 5.7 `variant_price_history`

Purpose: append-only ledger of every change of `price_amount`, `discounted_price_amount`, `compare_at_amount` per variant × channel. Used for Omnibus, price-drop triggers, audit. Monthly partitioned by `valid_from`. Retention: 400 days (≥ 30-day Omnibus lookback + 1 year audit), then rolled up to monthly min/max (not specified further, F22).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK (id, valid_from) | |
| environment_id | uuid | N | | | |
| variant_id | uuid | N | | FK → product_variant.id (no cascade; purge job deletes) | |
| channel_id | uuid | N | | FK → channel.id | |
| currency | char(3) | N | | | |
| price_kind | text | N | | enum(price\|discounted_price\|compare_at) | Which value changed |
| amount | numeric(19,4) | Y | NULL | | New value (NULL = removed) |
| previous_amount | numeric(19,4) | Y | NULL | | Old value |
| effective_amount | numeric(19,4) | Y | NULL | | Effective price (`COALESCE(discounted, price)`) after this change — denormalized for Omnibus min queries |
| valid_from | timestamptz | N | now() | | When the value took effect |
| valid_to | timestamptz | Y | NULL | | Set when superseded by next row of same (variant, channel, price_kind); NULL = current |
| source | text | N | | enum(manual\|api\|import\|bulk\|price_rule\|promotion\|app\|system) | |
| promotion_id | uuid | Y | NULL | FK → promotion.id ON DELETE SET NULL | For discounted_price rows |
| actor | actor_ref | Y | NULL | | |
| correlation_id | text | Y | NULL | | Request id |

Indexes:
- `ix_vph_lookup` (environment_id, variant_id, channel_id, price_kind, valid_from DESC)
- `ix_vph_effective` (environment_id, variant_id, channel_id, valid_from) INCLUDE (effective_amount, valid_to)

### 5.8 `product_media` (prefix `pmd`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| product_id | uuid | N | | FK → product.id ON DELETE CASCADE | |
| asset_id | uuid | N | | FK → asset.id (F09) ON DELETE RESTRICT (F09 blocks hard delete via asset_usage) | |
| role | text | N | 'gallery' | enum(gallery\|thumbnail\|hero\|swatch\|size_chart\|video\|model_3d) | Usage role |
| sort_order | integer | N | 0 | ≥ 0 | Gallery order (0 = first/main) |
| alt **[T]** | text | Y | NULL | ≤ 250 | Alt override; NULL ⇒ asset.alt |
| caption **[T]** | text | Y | NULL | ≤ 500 | Optional caption |
| is_hidden_from_gallery | boolean | N | false | | Keep attached (e.g. swatch, size chart) but not in main gallery |
| ＋ standard columns | | | | | |

Indexes:
- `ux_pmd_product_asset_role` UNIQUE (environment_id, product_id, asset_id, role)
- `ix_pmd_product_sort` (environment_id, product_id, sort_order)
- `ix_pmd_asset` (environment_id, asset_id)

Role/asset-kind compatibility:

| Role | Allowed `asset.kind` | Max per product |
|---|---|---|
| gallery | image, video, model_3d | 250 (total media) |
| thumbnail | image | 1 |
| hero | image, video | 1 |
| swatch | image | 1 (product-level swatch; variant swatches come from F06 swatch values) |
| size_chart | image, document | 3 |
| video | video (uploaded or external oEmbed asset) | 20 |
| model_3d | model_3d (GLB/USDZ) | 5 |

### 5.9 `product_media_translation` — **NEW — not in registry**

Needed because `product_media.alt` and `caption` are [T] (01 §12).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| environment_id | uuid | N | | | |
| product_media_id | uuid | N | | FK → product_media.id ON DELETE CASCADE; PK part | |
| locale | text | N | | PK part | |
| alt | text | Y | NULL | ≤ 250 | |
| caption | text | Y | NULL | ≤ 500 | |
| translated_by | text | N | 'human' | enum(human\|machine) | |
| status | text | N | 'published' | enum(draft\|published) | |
| source_hash | text | N | | | |
| updated_at | timestamptz | N | now() | | |
| updated_by | actor_ref | Y | NULL | | |

### 5.10 `variant_media`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| environment_id | uuid | N | | | |
| variant_id | uuid | N | | FK → product_variant.id ON DELETE CASCADE; PK part | |
| product_media_id | uuid | N | | FK → product_media.id ON DELETE CASCADE; PK part | Must belong to the variant's product |
| sort_order | integer | N | 0 | | Order within variant gallery |
| created_at | timestamptz | N | now() | | |

Indexes: PK (variant_id, product_media_id); `ix_vm_media` (environment_id, product_media_id).

### 5.11 `digital_content` (prefix `dgc`)

Purpose: downloadable file definition for a digital variant (kind `digital`, or any variant flagged digital — see BR-F07-60).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| variant_id | uuid | N | | FK → product_variant.id ON DELETE CASCADE; UNIQUE (env, variant_id) | One content per variant |
| asset_id | uuid | Y | NULL | FK → asset.id ON DELETE RESTRICT | The file (private storage, F09 `visibility=private`) |
| external_url | text | Y | NULL | https URL ≤ 2 048 | Alternative: externally hosted file (signed by app) — exactly one of asset_id / external_url |
| use_default_settings | boolean | N | true | | true ⇒ store defaults (F05 `store_settings.digital_*`) |
| max_downloads | integer | Y | NULL | 1–1 000; NULL = unlimited | Per link |
| url_valid_days | integer | Y | NULL | 1–3 650; NULL = never expires | Link validity |
| automatic_fulfillment | boolean | N | true | | Auto-fulfill line after payment (F18 honours) |
| license_text **[T]** | text | Y | NULL | ≤ 5 000 | Shown on download page/email (no translation table in v1: see OQ) |
| ＋ standard columns | | | | | |

Store defaults (assumed in F05 `store_settings`): `digital_max_downloads` (default 5), `digital_url_valid_days` (default 30), `digital_automatic_fulfillment` (default true).

### 5.12 `digital_download_link` (prefix `dlk`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| digital_content_id | uuid | N | | FK → digital_content.id ON DELETE RESTRICT | |
| order_line_id | uuid | N | | FK → order_line.id (F18) ON DELETE CASCADE | |
| customer_id | uuid | Y | NULL | FK → customer.id (F14) ON DELETE SET NULL | |
| token_hash | text | N | | sha256 of the 32-byte random token; UNIQUE (env, token_hash) | Raw token only in URL, never stored |
| token_last4 | char(4) | N | | | Support display |
| status | text | N | 'active' | enum(active\|exhausted\|expired\|revoked) | §7.4 |
| max_downloads | integer | Y | NULL | snapshot of effective setting | |
| download_count | integer | N | 0 | ≥ 0 | |
| expires_at | timestamptz | Y | NULL | snapshot | |
| first_downloaded_at | timestamptz | Y | NULL | | |
| last_downloaded_at | timestamptz | Y | NULL | | |
| last_download_ip | inet | Y | NULL | | Fraud review |
| revoked_at | timestamptz | Y | NULL | | |
| revoked_reason | text | Y | NULL | ≤ 500 | |
| replaced_by_link_id | uuid | Y | NULL | FK → digital_download_link.id | When re-issued |
| created_at | timestamptz | N | now() | | |
| created_by | actor_ref | Y | NULL | | |
| updated_at | timestamptz | N | now() | | |

Indexes: `ux_dlk_token` UNIQUE (environment_id, token_hash); `ix_dlk_order_line` (environment_id, order_line_id); `ix_dlk_expiry` (environment_id, expires_at) WHERE status='active'.

### 5.13 Tables referenced but owned elsewhere

| Table | Owner | Relation |
|---|---|---|
| `product_type`, `attribute`, `attribute_value`, `product_attribute_value`, `variant_attribute_value`, `product_type_variant_attribute` | F06 | product/variant attribute values |
| `category`, `product_category`, `category_product_pin`, `collection`, `collection_product`, `brand`, `tag`, `product_tag` | F08 | organization |
| `asset`, `asset_usage` | F09 | media; F07 registers usages `(entity_type=product|product_variant|digital_content, field)` |
| `stock` | F10 | per variant × warehouse |
| `bundle_component` | F11 | bundle variant structure |
| `tax_class` | F12 | override |
| `promotion` | F13 | discounted price source |
| `product_rating_summary` | F14 | rating cache source |
| `order_line` | F18 | download links |
| `url_redirect` | F21 | slug changes |

### 5.14 ER diagram

```mermaid
erDiagram
    product_type ||--o{ product : "types"
    category ||--o{ product : "primary category"
    brand ||--o{ product : "brand"
    tax_class |o--o{ product : "override"
    product ||--|{ product_variant : "has ≥1"
    product ||--o| product_variant : "default_variant_id"
    product ||--o{ product_translation : "translations"
    product_variant ||--o{ product_variant_translation : "translations"
    product ||--o{ product_channel_listing : "per channel"
    channel ||--o{ product_channel_listing : ""
    product_variant ||--o{ variant_channel_listing : "per channel"
    product_channel_listing ||--o{ variant_channel_listing : "requires"
    channel ||--o{ variant_channel_listing : ""
    product_variant ||--o{ variant_price_history : "ledger"
    product ||--o{ product_media : "media"
    asset ||--o{ product_media : ""
    product_media ||--o{ product_media_translation : "alt [T]"
    product_variant ||--o{ variant_media : "subset"
    product_media ||--o{ variant_media : ""
    product_variant ||--o| digital_content : "digital file"
    asset |o--o{ digital_content : ""
    digital_content ||--o{ digital_download_link : "links"
    order_line ||--o{ digital_download_link : ""
    product ||--o{ product_attribute_value : "F06"
    product_variant ||--o{ variant_attribute_value : "F06"
    product ||--o{ product_category : "F08 additional"
    product ||--o{ product_tag : "F08"
    product ||--o{ collection_product : "F08"
    product_variant ||--o{ stock : "F10"

    product {
        uuid id PK
        uuid product_type_id FK
        text name
        text slug
        text status
        uuid primary_category_id FK
        uuid brand_id FK
        uuid default_variant_id FK
    }
    product_variant {
        uuid id PK
        uuid product_id FK
        citext sku
        text selection_signature
        text gtin
        numeric weight_grams
    }
    product_channel_listing {
        uuid id PK
        uuid product_id FK
        uuid channel_id FK
        boolean is_published
        timestamptz published_at
        timestamptz available_for_purchase_at
    }
    variant_channel_listing {
        uuid id PK
        uuid variant_id FK
        uuid channel_id FK
        numeric price_amount
        numeric compare_at_amount
        numeric cost_amount
        numeric discounted_price_amount
        numeric prior_price_amount
    }
    variant_price_history {
        uuid id PK
        uuid variant_id FK
        uuid channel_id FK
        text price_kind
        numeric amount
        timestamptz valid_from
    }
    product_media {
        uuid id PK
        uuid product_id FK
        uuid asset_id FK
        text role
        int sort_order
    }
    digital_content {
        uuid id PK
        uuid variant_id FK
        uuid asset_id FK
        int max_downloads
        int url_valid_days
    }
    digital_download_link {
        uuid id PK
        uuid digital_content_id FK
        uuid order_line_id FK
        text token_hash
        text status
    }
```

---

## 6. Business rules & invariants

### 6.1 Product structure

- **BR-F07-01** A product never stores a price. No column of `product` or `product_channel_listing` is a merchant-entered price; the `price_*` columns on `product_channel_listing` are read-only caches derived from variants.
- **BR-F07-02** Every non-deleted product has ≥ 1 non-deleted variant after every committed transaction. `product.create` without variants creates one default variant automatically (empty SKU unless `sku_template` yields one) **only if the product type has no selection attributes**. Deleting the last variant of a product is rejected with `LAST_VARIANT` (delete the product instead).
- **BR-F07-02a** If the product type has ≥ 1 selection attribute, `product.create` must contain ≥ 1 variant with complete selection values → `VARIANTS_REQUIRED`.
- **BR-F07-03** If `product_type.has_variants = false` the product has **exactly one** non-deleted variant. Creating a second variant returns `PRODUCT_TYPE_HAS_NO_VARIANTS`. The variant has `selection_signature = NULL` and no selection attributes (the type has none, F06).
- **BR-F07-04** If `has_variants = true`, every variant must carry a value for every selection attribute of the type (F06 `VARIANT_SELECTION_INCOMPLETE`) and its `selection_signature` must be unique among non-deleted variants of the product (`DUPLICATE_VARIANT_COMBINATION`). The signature is recomputed in the same transaction as any write to selection values.
- **BR-F07-05** **Variants cannot have variants.** There is no parent-variant relation; any API input attempting nested `variants` inside a variant input is rejected with `INVALID` (`field: variants[i].variants`).
- **BR-F07-06** A variant's attribute values may only use attributes from `product_type_variant_attribute` of its product's type; a product's attribute values only from `product_type_attribute` (F06 enforces; error `ATTRIBUTE_NOT_IN_PRODUCT_TYPE`).
- **BR-F07-07** `product.default_variant_id` must reference a non-deleted variant of the same product. When the default variant is deleted, the default moves to the lowest `sort_order` remaining variant. When a product is created, the first created variant becomes default unless `default_variant` is specified.
- **BR-F07-08** Max 2 000 non-deleted variants per product (01 §15; plan override F03) → `PLAN_LIMIT_EXCEEDED` with `details.limit`.
- **BR-F07-09** `variant.sort_order` values are dense 0..n−1 after any reorder; new variants are appended at the end unless created by the matrix generator (which orders by axis value order, §8.3).

### 6.2 Status & visibility

- **BR-F07-10** Status transitions follow §7.1. `draft → active` requires the **publish gate** (F06 §A.4): all required product-level attributes set; slug set; name set. It does not require channel listings.
- **BR-F07-11** A product is **visible in a channel** iff `status = active ∧ deleted_at IS NULL ∧ pcl.is_published ∧ pcl.published_at ≤ now ∧ (pcl.unpublish_at IS NULL ∨ pcl.unpublish_at > now)`. `pcl.is_visible_cached` stores this value; the scheduler (§8.16) flips it at boundaries.
- **BR-F07-12** Setting `pcl.is_published = true` runs the publish gate for the product **and** for every variant that has a `variant_channel_listing` in that channel with `is_available_for_purchase = true` and a price (`REQUIRED_ATTRIBUTES_MISSING`).
- **BR-F07-13** `product.published` / `product.unpublished` (data.channel_id) are emitted exactly on transitions of `is_visible_cached` (per channel), whatever the cause (status change, listing edit, schedule boundary, delete/restore).
- **BR-F07-14** Archiving (`active|draft → archived`) keeps all listings unchanged (to allow restoring) but visibility becomes false; `product.unpublished` is emitted for each channel where it was visible. `archived → draft` restores; listings do not become visible until status is `active` again.
- **BR-F07-15** A variant is **purchasable** in a channel iff product visible ∧ `pcl.available_for_purchase_at IS NOT NULL ∧ ≤ now` ∧ vcl exists ∧ `vcl.price_amount IS NOT NULL` ∧ `vcl.is_available_for_purchase` ∧ variant not deleted. F15 rejects checkout lines for non-purchasable variants (`VARIANT_NOT_PURCHASABLE`). For gift-card custom amounts, bounds must also be set (BR-F07-55).
- **BR-F07-16** A `variant_channel_listing` requires a `product_channel_listing` for the same product & channel (`PRODUCT_NOT_IN_CHANNEL`). Removing a product from a channel (deleting pcl) cascades to its vcl rows (after confirmation in UI; API requires `remove_variant_listings=true` when any vcl has a price, else `DEPENDENCY`).
- **BR-F07-17** `unpublish_at` must be > `published_at` (or > now if published_at in the past) → `INVALID`.
- **BR-F07-18** Channel restriction: users whose role assignment is restricted to channels (F02 `channel_ids`) can read/write only listings of those channels; they can still edit channel-independent product fields only if they hold `products:write` without channel restriction. Writes to a restricted-out channel → `PERMISSION_DENIED` (`field: channel_listings[i].channel`).

### 6.3 Identifiers & physical data

- **BR-F07-20** Slug: auto-generated from name on create if not provided (§8.13); unique per environment among non-deleted products; editable. When a **published** product's slug changes, F07 calls F21 `url_redirect.create_auto(from=old_url, to=new_url, type=301)` for each channel's URL template and each localized slug changed. *(As built with F21.6: F21 creates the redirect from the `product.updated` event, `changes.slug`; F07 calls nothing. See F21 §16 "F21.6 as built, part 1".)*
- **BR-F07-21** SKU: optional unless store setting `sku_required = true` (then `REQUIRED` on create/update). Unique per environment (case-insensitive) among non-deleted variants (`UNIQUE`, `details.conflicting_variant`). Leading/trailing whitespace trimmed; internal whitespace rejected.
- **BR-F07-22** GTIN: digits only after stripping spaces/hyphens; length 8, 12, 13 or 14; check digit valid (§8.12) → `INVALID_GTIN`. Stored normalized; `gtin_format` derived. A 13-digit GTIN starting `978`/`979` may also be copied to `isbn` on request.
- **BR-F07-23** ISBN: 10 (last char 0–9 or X) or 13 digits after normalization with valid checksum → `INVALID_ISBN`. ISBN-10 is stored as is; API also exposes `isbn13` computed.
- **BR-F07-24** Duplicate GTIN across non-deleted variants is allowed but returns a **warning** (`warnings[]: DUPLICATE_GTIN`) in the mutation result and shows an inline warning in UI.
- **BR-F07-25** Weight & dimensions are stored normalized (grams, mm); API accepts `{ "value": "1.2", "unit": "kg" }` and converts; responses include normalized values plus `display` in store units (F05).
- **BR-F07-26** Quantity limits: `min_quantity_per_order ≥ 1`; `max_quantity_per_order` NULL or ≥ min; `quantity_increment ≥ 1`; `min % increment = 0`; if max set, `max % increment = 0` (else `INVALID_QUANTITY_LIMITS`). F15 enforces on checkout lines (`QUANTITY_BELOW_MINIMUM`, `QUANTITY_ABOVE_MAXIMUM`, `QUANTITY_NOT_MULTIPLE_OF_INCREMENT`, `CUSTOMER_LIMIT_EXCEEDED`).
- **BR-F07-27** Preorder: `is_preorder=true` requires either `preorder_end_at` in the future or NULL (open-ended); `preorder_global_threshold` and per-channel `preorder_quantity_threshold` are hints enforced by F10. When `preorder_end_at` passes, F10's job ends preorder (sets `is_preorder=false` via F07 internal op) and emits `variant.updated`.
- **BR-F07-28** `external_reference` unique per environment per entity among non-deleted rows; API accepts `ext:<value>` wherever a product/variant ID is accepted.

### 6.4 Pricing

- **BR-F07-30** `vcl.currency` must equal `channel.currency` (`CURRENCY_MISMATCH`). If a channel's currency changes (F05 only allows when no orders exist) all vcl rows of the channel get `price_amount = NULL` and currency updated (F05 calls F07 internal op).
- **BR-F07-31** Amount scale must not exceed `currency.decimals` (e.g. JPY 0, PLN 2) → `INVALID` (`field: …price`). Amounts are string decimals in API.
- **BR-F07-32** `compare_at_amount` should be > `price_amount`; if ≤, the save succeeds with warning `COMPARE_AT_NOT_HIGHER` and the storefront API returns `compare_at = null` (never show a "was" price lower than or equal to current price).
- **BR-F07-33** `cost_amount` is readable only with `products:read_cost`; writable only with `products:write` + `products:read_cost`. Without it, the field is omitted from responses (not null) and writes return `PERMISSION_DENIED`.
- **BR-F07-34** Every change of `price_amount`, `discounted_price_amount` or `compare_at_amount` inserts a `variant_price_history` row and closes the previous row of the same kind (`valid_to = now`), in the same transaction.
- **BR-F07-35** `variant.price_changed` is emitted when the **effective price** (`COALESCE(discounted, price)`) or the base `price_amount` changes for a (variant, channel); payload carries `old_price`, `new_price` (base), `old_effective_price`, `new_effective_price`, `channel_id`, `cause`. Multiple changes within one transaction produce one event per (variant, channel).
- **BR-F07-36** `discounted_price_amount` is written **only** by F13 via internal op `variant_channel_listing.set_discounted_prices` (batch). F07 rejects it in public inputs (`READ_ONLY_FIELD`). If `price_amount` changes, F07 enqueues F13 recomputation for that vcl (event-driven) and until then sets `discounted_price_amount = NULL` if it would exceed the new price.
- **BR-F07-37** **Omnibus** (store setting `omnibus_mode ∈ {off, eu}`, default `eu` for stores whose legal country is in the EU): when a reduction is displayed (discounted < price, or compare_at > effective price), `prior_price_amount` must be computed per §8.6 and exposed. With `omnibus_mode = eu` the storefront returns `compare_at` as entered **plus** `prior_price`; the dashboard warns (`OMNIBUS_COMPARE_AT_ABOVE_PRIOR`) when `compare_at_amount > prior_price_amount` during a reduction, because EU law requires the reference price of an announced reduction to be the prior price.
- **BR-F07-38** Price caches on `product_channel_listing` (`price_min/max`, `discounted_price_min/max`, `is_on_sale_cached`) consider only non-deleted variants with a vcl in that channel with non-null price and `is_available_for_purchase = true`; if none, caches are NULL. Recomputed in the same transaction as vcl writes and after F13 batch writes (§8.7).
- **BR-F07-39** F12 channel price rules may write `price_amount` through `variant_channel_listing.bulk_update` with `source = price_rule`. Whether a later manual edit detaches the row from the rule is decided by F12; F07 only records `source` in price history and never stores rule state.

### 6.5 Media

- **BR-F07-40** `product_media.asset_id` must reference a non-deleted asset with `status = ready` (or `processing` for video; shown with placeholder). Role/kind compatibility per §5.8 table → `INVALID_MEDIA_ROLE`.
- **BR-F07-41** Max 250 product media per product; max 50 `variant_media` per variant; a variant can reference only media of its own product (`MEDIA_NOT_IN_PRODUCT`).
- **BR-F07-42** Removing a product_media removes its variant_media rows; it does not delete the asset (F09 library). F07 maintains `asset_usage` rows (entity_type `product`, field `media`) via F09 service.
- **BR-F07-43** Storefront thumbnail = media with role `thumbnail`, else first `gallery` image by sort_order, else none. Variant thumbnail = first variant_media image, else product thumbnail.
- **BR-F07-44** Gallery for a selected variant = variant_media (in its order) if any, else product gallery.

### 6.6 Organization (delegated to F08)

- **BR-F07-45** `primary_category_id` may be NULL for drafts; the publish gate requires a primary category only if store setting `require_category_on_publish = true` (default true) → `PRIMARY_CATEGORY_REQUIRED`.
- **BR-F07-46** `additional_category_ids` must not include `primary_category_id` (deduplicated silently) and are limited to 20; tags ≤ 50; manual collections writes go to F08 (smart collection membership cannot be set manually: `COLLECTION_IS_SMART`, except pins/exclusions via F08 ops).

### 6.7 Product type change

- **BR-F07-47** `product.change_type` is allowed when: new type's `kind` compatibility (table below) holds; if new type `has_variants=false`, product has ≤ 1 non-deleted variant; every variant can be assigned a value for every selection attribute of the new type (either kept because the attribute is also a selection attribute of the new type, or supplied via `selection_value_mapping`), producing unique signatures. Values of attributes not present in the new type are deleted (after `confirm=true`). See §8.10.

| From kind → To kind | standard | digital | gift_card | service | bundle |
|---|---|---|---|---|---|
| standard | ✔ | ✔ (warn: shipping off) | ✖ | ✔ | ✖ |
| digital | ✔ | ✔ | ✖ | ✔ | ✖ |
| gift_card | ✖ | ✖ | ✔ | ✖ | ✖ |
| service | ✔ | ✔ | ✖ | ✔ | ✖ |
| bundle | ✖ | ✖ | ✖ | ✖ | ✔ |

  ✖ ⇒ `PRODUCT_KIND_CHANGE_NOT_ALLOWED` (gift-card and bundle products carry kind-specific data; create a new product).

### 6.8 Deletion & lifecycle

- **BR-F07-48** `product.delete` is a soft delete: sets `deleted_at` on product and all its variants, sets visibility false (emits `product.unpublished` per visible channel, then `product.deleted`, `variant.deleted` per variant). Stock rows are kept (F10 shows them as orphaned until purge). Order lines keep their snapshots; `order_line.variant_id` stays until purge, then F18 sets it NULL (FK ON DELETE SET NULL).
- **BR-F07-49** `product.restore` within 30 days: clears `deleted_at` on product and variants deleted in the same operation (`deleted_by`/timestamp match); status forced to `draft`. If the slug or a SKU is now taken, the restored value gets suffix `-restored`, `-restored-2`… and a warning is returned.
- **BR-F07-50** Purge job (daily) hard-deletes products with `deleted_at < now − 30 days`: cascades translations, listings, media rows, F06 assignments (owned values deleted), F08 memberships, F10 stock rows (via F10 internal op, refused with `DEPENDENCY` while units are reserved or allocated), F11 relations; `variant_price_history` rows retained until retention end (variant FK is not enforced on partitions; see §5.7).
- **BR-F07-51** Variant soft delete follows the same pattern (`variant.delete`), except BR-F07-02 (last variant). Deleting a variant that is a component of an active bundle (F11) returns `DEPENDENCY` with `details.bundles`.
- **BR-F07-52** A variant referenced by open checkouts may be deleted; F15 removes such lines on next recalculation and records a checkout problem `VARIANT_UNAVAILABLE`.

### 6.9 Product kinds

- **BR-F07-53** **service**: `is_shipping_required = false` forced (type-level); variants cannot set it to true (`INVALID`). `track_inventory` defaults false. Weight optional and ignored for shipping.
- **BR-F07-54** **digital**: shipping forced false; every variant that is purchasable must have a `digital_content` row (publish gate extension: `DIGITAL_CONTENT_MISSING` when making a digital variant purchasable). `track_inventory` defaults false.
- **BR-F07-55** **gift_card**: each fixed-denomination variant's price in a channel is its face value in that channel currency. A variant with `is_open_amount=true` requires `open_amount_min` and `open_amount_max` on every vcl where it is purchasable (`CUSTOM_AMOUNT_BOUNDS_REQUIRED`); `price_amount` must be within bounds. Max 1 custom-amount variant per product. Gift-card products are never subject to catalogue promotions (F13 excludes them) and never subject to Omnibus. On fulfillment, F18 asks F13 to issue a gift card per unit with the paid face value. `is_shipping_required` = `product.is_gift_card_physical`.
- **BR-F07-56** **bundle**: product of `kind=bundle`; each variant is a bundle SKU whose components are defined in F11 `bundle_component`. F07 treats bundle variants like any variant for pricing and listings; stock availability is derived by F10/F11 from components (bundle variants have `track_inventory = false` by default); a bundle variant cannot be purchasable unless F11 reports ≥ 1 component (`BUNDLE_HAS_NO_COMPONENTS`, checked via F11 service in the publish gate).
- **BR-F07-57** **standard**: shipping per type; `track_inventory` default from store setting (default true).
- **BR-F07-60** Only kind `digital` products may have `digital_content` (`DIGITAL_CONTENT_NOT_ALLOWED`). (Hybrid "physical + digital download" is out of scope v1; see OQ.)

### 6.10 Concurrency & idempotency

- **BR-F07-61** Product and variant mutations accept `expected_version`; a nested `product.update` that touches variants checks each variant's version when supplied.
- **BR-F07-62** `product.create` with `Idempotency-Key` replays the same response for 24 h (F04).
- **BR-F07-63** All nested writes (`product.create` with variants, attributes, listings, media, categories) happen in one DB transaction; any error rolls back everything and returns all collected validation errors (max 100) with JSON paths.

---

## 7. State machines

### 7.1 Product status

```mermaid
stateDiagram-v2
    [*] --> draft : product.create
    draft --> active : product.activate / product.update(status=active) [publish gate OK]
    active --> draft : product.update(status=draft)
    active --> archived : product.archive
    draft --> archived : product.archive
    archived --> draft : product.unarchive
    draft --> deleted : product.delete
    active --> deleted : product.delete
    archived --> deleted : product.delete
    deleted --> draft : product.restore [≤ 30 days]
    deleted --> [*] : purge job [> 30 days]

    state deleted {
        [*] --> soft_deleted
    }
```

`deleted` is not a status value; it is `deleted_at IS NOT NULL` (status keeps its last value until restore sets `draft`).

| Transition | Side effects | Events |
|---|---|---|
| draft → active | visibility recomputed per channel | `product.updated` (changes.status), `product.published` per newly visible channel |
| active → draft | visibility false | `product.updated`, `product.unpublished` per previously visible channel |
| * → archived | `archived_at = now`; visibility false | `product.archived`, `product.unpublished`… |
| archived → draft | `archived_at = NULL` | `product.updated` |
| * → deleted | variants soft-deleted | `product.unpublished`…, `variant.deleted`…, `product.deleted` |
| deleted → draft | variants restored | `product.restored`, `variant.updated` (changes.deleted_at) per restored variant |

### 7.2 Product visibility per channel (computed `is_visible_cached`)

```mermaid
stateDiagram-v2
    [*] --> not_listed
    not_listed --> hidden : listing created (is_published=false)
    not_listed --> scheduled : listing created (is_published, published_at > now)
    not_listed --> visible : listing created (is_published, published_at ≤ now, status=active)
    hidden --> scheduled : is_published=true, published_at > now
    hidden --> visible : is_published=true, published_at ≤ now [status=active]
    scheduled --> visible : scheduler: published_at reached [status=active]
    visible --> expired : scheduler: unpublish_at reached
    visible --> hidden : is_published=false OR status≠active OR deleted
    scheduled --> hidden : is_published=false
    expired --> scheduled : unpublish_at moved to future & published_at > now
    expired --> visible : unpublish_at cleared/moved to future
    hidden --> not_listed : listing deleted
    visible --> not_listed : listing deleted
```

`visible` is the only state where `is_visible_cached = true`. Entering `visible` emits `product.published`; leaving it emits `product.unpublished` (BR-F07-13). Within `visible`, purchasability additionally depends on `available_for_purchase_at` (sub-state `coming_soon` when NULL or future — exposed to storefront as `availability: coming_soon`).

### 7.3 Variant purchasability per channel (computed, not stored)

```mermaid
stateDiagram-v2
    [*] --> unlisted
    unlisted --> unpriced : vcl created without price
    unlisted --> priced : vcl created with price
    unpriced --> priced : price set
    priced --> unpriced : price cleared
    priced --> disabled : is_available_for_purchase=false
    disabled --> priced : is_available_for_purchase=true
    priced --> purchasable : product visible AND available_for_purchase_at ≤ now
    purchasable --> priced : product not visible OR available_for_purchase_at > now/NULL
```

### 7.4 Digital download link

```mermaid
stateDiagram-v2
    [*] --> active : link issued (fulfillment / reissue)
    active --> active : download (count < max)
    active --> exhausted : download makes count = max_downloads
    active --> expired : now > expires_at (lazy on access + nightly job)
    active --> revoked : staff revoke / order refunded fully / reissue
    exhausted --> revoked : reissue (replaced_by_link_id set)
    expired --> revoked : reissue
    exhausted --> [*]
    expired --> [*]
    revoked --> [*]
```

| Transition | Trigger | Event |
|---|---|---|
| → active | F18 fulfillment of digital line (automatic or manual) or `digital_download_link.reissue` | `digital_download.link_created` |
| active → active/exhausted | `GET /downloads/{token}` | `digital_download.downloaded` |
| → revoked | `digital_download_link.revoke`, F18 `order.refunded` (full line), reissue | `digital_download.link_revoked` |

### 7.5 Reduction period (Omnibus)

```mermaid
stateDiagram-v2
    [*] --> regular
    regular --> reduced : effective < price OR compare_at > effective  [set reduction_started_at=now, compute prior_price]
    reduced --> reduced : further price changes  [prior_price unchanged; reduction_started_at unchanged]
    reduced --> regular : effective = price AND (compare_at NULL or ≤ effective) [clear reduction_started_at, prior_price]
```

---

## 8. Algorithms & computations

### 8.1 Visibility & purchasability

```pseudo
function compute_visible(product, pcl, now):
    return product.status == 'active'
       and product.deleted_at is null
       and pcl.is_published
       and pcl.published_at is not null and pcl.published_at <= now
       and (pcl.unpublish_at is null or pcl.unpublish_at > now)

function refresh_visibility(product_id, channel_ids = all, now):      # called in every tx touching status/pcl/delete
    for pcl in listings(product_id, channel_ids) FOR UPDATE:
        new = compute_visible(product, pcl, now)
        if new != pcl.is_visible_cached:
            pcl.is_visible_cached = new
            if new and product.first_published_at is null: product.first_published_at = now
            emit(new ? 'product.published' : 'product.unpublished',
                 subject=product, data={channel_id: pcl.channel_id, product: snapshot(product, channel)})

function is_purchasable(variant, channel, now):
    pcl = listing(variant.product_id, channel)
    vcl = variant_listing(variant.id, channel)
    if pcl is null or not pcl.is_visible_cached: return (false, 'PRODUCT_NOT_VISIBLE')
    if pcl.available_for_purchase_at is null or pcl.available_for_purchase_at > now: return (false, 'NOT_YET_AVAILABLE')
    if variant.deleted_at is not null: return (false, 'VARIANT_DELETED')
    if vcl is null: return (false, 'VARIANT_NOT_IN_CHANNEL')
    if vcl.price_amount is null: return (false, 'NO_PRICE')
    if not vcl.is_available_for_purchase: return (false, 'DISABLED')
    if kind(variant) == 'gift_card' and variant.is_open_amount and (vcl.open_amount_min is null or vcl.open_amount_max is null):
        return (false, 'CUSTOM_AMOUNT_BOUNDS_MISSING')
    return (true, null)
```

Storefront exposes `variant.purchasable: bool` and `variant.unpurchasable_reason` (enum above, lowercase) plus `quantity_available` from F10.

### 8.2 Selection signature (algorithm owned by F06, applied by F07)

```pseudo
function selection_signature(variant):
    attrs = selection_attributes(product_type(variant))          # ordered irrelevant
    if attrs is empty: return null
    pairs = []
    for a in attrs:
        v = variant_value(variant, a)                             # exactly one value required
        if v is null: raise VARIANT_SELECTION_INCOMPLETE(attribute=a)
        key = a.input_type == 'numeric' ? normalize_decimal(v.numeric_value_base) : v.attribute_value_id
        pairs.append(a.id + '=' + key)
    return sha1(join(sort(pairs), '|'))
```

### 8.3 Variant matrix generator

Input (`product.variants_generate`):

```json
{
  "product": "prd_3x9K",
  "axes": [
    { "attribute": "slug:color", "values": ["slug:red", "slug:navy", {"new": "Forest green", "swatch_hex": "#228B22"}] },
    { "attribute": "slug:size",  "values": ["slug:s", "slug:m", "slug:l"] }
  ],
  "sku_template": "{product_slug}-{color}-{size}",
  "sku_case": "upper",
  "name_template": null,
  "defaults": {
    "track_inventory": true,
    "weight": { "value": "0.2", "unit": "kg" },
    "channel_listings": [
      { "channel": "chn_pl", "price": "79.00", "compare_at": null, "cost": "21.50" },
      { "channel": "chn_de", "price": "19.99" }
    ],
    "stock": [ { "warehouse": "wh_main", "quantity": 0 } ],
    "variant_attributes": [ { "attribute": "slug:material-variant", "dropdown": {"value": "slug:cotton"} } ]
  },
  "skip_existing": true,
  "dry_run": true
}
```

```pseudo
function generate_variants(input, actor):
    product = load(input.product) FOR UPDATE
    type = product.product_type
    require type.has_variants else PRODUCT_TYPE_HAS_NO_VARIANTS
    sel = selection_attributes(type)                                  # ordered by product_type_variant_attribute.sort_order
    require set(axes.attribute) == set(sel) else AXES_MUST_COVER_SELECTION_ATTRIBUTES(missing, extra)
    for axis in input.axes:
        require 1 <= len(axis.values) <= 100
        resolve each value: existing atv by id/slug, or {"new": …} → planned new attribute_value
              (requires attributes:write OR attribute.allow_inline_values + products:write; F06 rule)
        numeric axis: values are decimal strings in attribute unit
    axes_sorted = order input.axes by sel sort_order
    combos = cartesian_product([axis.values for axis in axes_sorted])  # lexicographic in axis value order
    require len(combos) <= 2000
    existing = { v.selection_signature for v in product.variants if not deleted }
    plan = []
    seq = next_sequence(product)                                      # for {seq}
    for combo in combos:
        sig = signature_of(combo)
        if sig in existing:
            if input.skip_existing: plan.append({combo, action: 'skip_existing'}); continue
            else: plan.append({combo, action: 'error', error: DUPLICATE_VARIANT_COMBINATION}); continue
        sku = input.sku_template ? render_sku(input.sku_template, product, combo, seq++, input.sku_case) : null
        name = render_name(input.name_template ?? type.variant_name_template, combo)
        conflicts = sku and (sku_exists(sku) or sku in planned_skus) ? 'SKU_CONFLICT' : null
        plan.append({combo, action: conflicts ? 'error' : 'create', sku, name, error: conflicts})
    total_after = count_active_variants(product) + count(plan where action=='create')
    if total_after > limit_variants(env): raise PLAN_LIMIT_EXCEEDED
    if input.dry_run: return { plan, summary: counts_by_action(plan), new_values: planned_new_values }
    if any(p.action == 'error' for p in plan) and not input.skip_errors: raise VALIDATION (with plan)
    to_create = [p for p in plan if p.action == 'create']
    if len(to_create) > 100:
        job = F23.bulk_operation.create(kind='variant_generate', payload=input, actor)   # async, returns job id
        return { bulk_operation: job.id, plan_summary }
    tx:
        create planned new attribute values (F06 service)
        base_sort = max_sort(product) + 1
        for i, p in enumerate(to_create):
            v = insert product_variant(product, sku=p.sku, name=null if name_from_template else p.name,
                                       sort_order=base_sort + i, defaults…)
            F06.assign(v, selection values of p.combo + defaults.variant_attributes)
            v.selection_signature = selection_signature(v)
            for cl in defaults.channel_listings:
                ensure product_channel_listing(product, cl.channel)                 # created unpublished if missing
                insert variant_channel_listing(v, cl.channel, price=cl.price, compare_at=cl.compare_at, cost=cl.cost)
                record price history (source='bulk')
            for s in defaults.stock: F10.stock.set(v, s.warehouse, s.quantity, reason='initial')
        if product had exactly one variant with no selection values (converted product): see §8.10 note
        recompute price caches for all affected channels
        emit variant.created × n (one per variant), product.updated(changes.variants_count)
    return { created: [...], skipped: [...] }
```

Ordering: generated variants are sorted by the axis value order (axis 1 major), e.g. Red/S, Red/M, Red/L, Navy/S…

### 8.4 SKU template rendering

Tokens (case-insensitive braces; unknown token ⇒ `INVALID_TEMPLATE`):

| Token | Value |
|---|---|
| `{product_slug}` | product.slug |
| `{product_name}` | slugified product name (max 30 chars) |
| `{product_extref}` | product.external_reference (empty ⇒ error) |
| `{brand}` | brand slug (empty if none) |
| `{type}` | product_type slug |
| `{<attr_slug>}` / `{attr:<attr_slug>}` | the variant's value for that attribute: predefined ⇒ value slug; numeric ⇒ number without trailing zeros + unit code (`500ml`); boolean ⇒ `yes`/`no` |
| `{attr_code:<attr_slug>}` | value's `external_reference` if set, else slug |
| `{seq}` / `{seq:N}` | per-product sequence starting at 1, zero-padded to N digits (N 1–8) |
| `{random:N}` | N random base32 chars (N 4–12) |

Post-processing: concatenate; replace whitespace with `-`; strip chars outside `[A-Za-z0-9._\-/]`; collapse repeated `-`; trim to 64 chars; apply `sku_case` (`upper` default for generator, `lower`, `keep`). Example: `{product_slug}-{color}-{size}` with product `classic-tee`, Red, M ⇒ `CLASSIC-TEE-RED-M`.

### 8.5 Variant display name

```pseudo
function variant_display_name(variant, locale):
    if translated(variant.name, locale) not empty: return it
    if variant.name not empty: return variant.name
    tpl = product_type.variant_name_template ?? join('{' + a.slug + '}' for a in selection_attributes, ' / ')
    return render(tpl, value labels translated to locale)   # "Red / M"; numeric → "500 ml"
    # if has_variants=false and no template: return product name
```

### 8.6 EU Omnibus prior price

```pseudo
LOOKBACK = 30 days
function on_vcl_price_change(vcl, now):            # after price/discounted/compare_at write, same tx
    effective = coalesce(vcl.discounted_price_amount, vcl.price_amount)
    reduced = effective is not null and (
                (vcl.discounted_price_amount is not null and vcl.discounted_price_amount < vcl.price_amount)
             or (vcl.compare_at_amount is not null and vcl.compare_at_amount > effective))
    if reduced and vcl.reduction_started_at is null:
        vcl.reduction_started_at = now
        vcl.prior_price_amount = lowest_effective(vcl, now - LOOKBACK, now)
    elif not reduced and vcl.reduction_started_at is not null:
        vcl.reduction_started_at = null
        vcl.prior_price_amount = null
    # reduced & already in period: keep both (law: reference = before the reduction started)

function lowest_effective(vcl, from, to):
    # effective price timeline from history; value in force at `from` counts too
    rows = select effective_amount from variant_price_history
           where variant_id=vcl.variant_id and channel_id=vcl.channel_id
             and valid_from < to and (valid_to is null or valid_to > from)
             and effective_amount is not null
    if rows empty: return null            # product new (< 30 d) without history ⇒ storefront shows null
    return min(rows)

storefront prior_price = vcl.prior_price_override_amount ?? vcl.prior_price_amount   (only when reduced and omnibus_mode='eu', and kind ≠ gift_card)
```

Notes: history rows written *before* computing so that the instant of the change itself is excluded (`valid_from < to` strictly). Progressive reductions (price lowered stepwise) keep the original `reduction_started_at` (EU guidance). If the store disables Omnibus, `prior_price` is still computed but not exposed.

### 8.7 Discounted price cache & product price caches

```pseudo
# F13 → F07 internal op, batch ≤ 1000 rows per call
function set_discounted_prices(rows: [{variant_id, channel_id, discounted_price, promotion_id}]):
    tx:
        for r in rows:
            vcl = lock(r.variant_id, r.channel_id)
            new = r.discounted_price
            if new is not null and (vcl.price_amount is null or new >= vcl.price_amount): new = null
            if new == vcl.discounted_price_amount: continue
            old_eff = coalesce(vcl.discounted_price_amount, vcl.price_amount)
            write history(kind='discounted_price', amount=new, previous=vcl.discounted_price_amount, source='promotion', promotion_id)
            vcl.discounted_price_amount = new; vcl.discount_promotion_id = new ? r.promotion_id : null
            vcl.discounted_price_updated_at = now
            on_vcl_price_change(vcl, now)
            if coalesce(new, vcl.price_amount) != old_eff: queue_event('variant.price_changed', cause='promotion')
        for each distinct (product, channel) touched: recompute_product_price_cache(product, channel)

function recompute_product_price_cache(product, channel):
    vs = vcl rows of non-deleted variants of product in channel where price_amount not null and is_available_for_purchase
    pcl.price_min_amount = min(vs.price_amount);  pcl.price_max_amount = max(vs.price_amount)
    pcl.discounted_price_min_amount = min(coalesce(discounted, price)); ..._max = max(...)
    pcl.is_on_sale_cached = any(discounted < price or compare_at > coalesce(discounted, price))
    pcl.price_caches_updated_at = now
```

When `price_amount` changes (F07 write), F07 emits internal event `catalog.pricing_dirty(variant_id, channel_id)` consumed by F13 to recompute the discounted price within ≤ 60 s (p95); meanwhile BR-F07-36 clamps.

### 8.8 Storefront price block

```json
"pricing": {
  "channel": "pl-pln",
  "price": { "amount": "199.00", "currency": "PLN" },
  "discounted_price": { "amount": "149.00", "currency": "PLN" },
  "compare_at": { "amount": "229.00", "currency": "PLN" },
  "prior_price": { "amount": "179.00", "currency": "PLN" },
  "is_on_sale": true,
  "discount": { "amount": "50.00", "percent": "25.13", "promotion_name": "Black Week" },
  "reduction_started_at": "2026-11-27T00:00:00Z",
  "price_includes_tax": true
}
```

Price-list prices (F12) for an authenticated B2B customer replace `price` when present (F12 resolves; F07 storefront resolver calls F12 `price_for(variant, channel, customer, qty=1)`). Tax display (gross/net) per F12 `channel_tax_config.display_gross_prices` — conversion delegated to F12 flat-rate estimate for the channel's default country.

### 8.9 Duplicate (deep copy)

Input options (all default `true` unless noted):

| Option | Copies |
|---|---|
| `name` (required) | new name; slug = slugify(name) with uniqueness suffix |
| `status` | always `draft` (not an option) |
| `attributes` | product-level attribute values (predefined: same atv; owned values: new copies) |
| `variants` | all non-deleted variants with variant attributes; SKU per `sku_strategy` |
| `sku_strategy` | `clear` (default) \| `suffix` (`-COPY`, `-COPY-2`) \| `template` (requires `sku_template`) |
| `barcodes` | default **false** (GTIN/ISBN/MPN must be unique in practice) |
| `media` | product_media rows (same assets) + variant_media mapping |
| `channel_listings` | pcl with `is_published=false`, same schedule fields cleared; vcl prices/compare-at/cost(if permitted) |
| `categories` | primary + additional |
| `collections` | manual memberships only |
| `tags`, `brand` | yes |
| `seo` | seo_title/description (slug never copied) |
| `translations` | all translations (localized slugs get suffix) |
| `metadata` | public + private metadata |
| `stock` | default **false**; if true creates stock rows with quantity 0 in same warehouses |
| `digital_content` | yes (same asset, settings) |
| `relations` | default false (F11) |

```pseudo
function duplicate(source_id, opts):
    src = load(source_id)  # not deleted
    tx:
        p = insert product(copy scalar fields per opts, status='draft', slug=unique_slug(slugify(opts.name)))
        variant_map = {}
        for v in src.variants (if opts.variants else [src.default_variant]):
            nv = insert product_variant(copy v fields, sku = sku_for(opts, v), gtin/isbn/mpn per opts.barcodes)
            variant_map[v.id] = nv.id
        F06.copy_assignments(src → p, variant_map)          # owned values duplicated
        recompute signatures; set p.default_variant_id = variant_map[src.default_variant_id]
        media_map = copy product_media; copy translations; copy variant_media via media_map
        copy listings per opts (unpublished); copy F08 memberships via F08 service
        emit product.created (data.duplicated_from = src.id), variant.created × n
    return p
```

If the copy has > 100 variants the operation runs as F23 bulk operation (`kind = product_duplicate`) and returns the job id.

### 8.10 Change product type (dry run + apply)

Input:

```json
{
  "product": "prd_…",
  "product_type": "pty_new",
  "selection_value_mapping": [
    { "attribute": "slug:size", "variant": "var_1", "value": "slug:m" },
    { "attribute": "slug:size", "default": "slug:one-size" }
  ],
  "dry_run": true,
  "confirm": false
}
```

```pseudo
function change_type(input):
    p = load(input.product) FOR UPDATE; old = p.product_type; new = load(input.product_type)
    check kind matrix (BR-F07-47)
    if not new.has_variants and active_variants(p) > 1: raise TOO_MANY_VARIANTS_FOR_TYPE
    impact = {
      product_attributes_kept:    attrs in old.product ∩ new.product,
      product_attributes_removed: attrs assigned on p but not in new.product  (with value preview),
      product_attributes_missing_required: required in new.product and not assigned,
      variant_attributes_kept / removed (per attribute, count of variants with values),
      selection: for each selection attr of new: for each variant: value kept | mapped | MISSING,
      signature_collisions: variants that would share a signature,
      shipping_change: old.is_shipping_required → new.is_shipping_required,
      tax_class_change, kind_change, digital_content_to_remove (if new kind ≠ digital)
    }
    if input.dry_run: return impact
    if impact.selection has MISSING: raise VARIANT_SELECTION_INCOMPLETE(details=impact.selection)
    if impact.signature_collisions: raise DUPLICATE_VARIANT_COMBINATION(details)
    if (impact.*_removed or digital_content_to_remove) and not input.confirm: raise CONFIRMATION_REQUIRED(details=impact)
    tx:
        F06.remove_assignments(p, removed attrs); F06.remove variant assignments for removed attrs
        apply selection mapping assignments; recompute signatures
        p.product_type_id = new.id
        if new.kind != 'digital': delete digital_content rows
        if new.kind != old.kind and p.status == 'active': re-run publish gate; if fails → p.status = 'draft' (warning)
        emit product.type_changed {old_type, new_type, removed_attributes}, product.updated
```

Converting `has_variants=false → true`: the single default variant must receive values for the new selection attributes (mapping `default`); it then becomes one of the matrix cells.

### 8.11 JSON-LD generation

Generated per (product, channel, locale) by storefront op `product.structured_data` and embedded in `product.seo.json_ld`. Single-variant product ⇒ `Product`; multi-variant ⇒ `ProductGroup` with `hasVariant` (Product per purchasable variant) and `variesBy` (schema.org property per selection attribute: color→`https://schema.org/color`, size→`https://schema.org/size`, material→`https://schema.org/material`, pattern→`https://schema.org/pattern`; others ⇒ attribute name; mapping configurable via attribute `metadata.schema_org_property`).

```json
{
  "@context": "https://schema.org",
  "@type": "ProductGroup",
  "@id": "https://shop.example.com/de/products/classic-tee#product",
  "name": "Classic Tee",
  "description": "Organic cotton tee …",
  "url": "https://shop.example.com/de/products/classic-tee",
  "productGroupID": "prd_3x9K",
  "brand": { "@type": "Brand", "name": "Acme" },
  "category": "Men > T-shirts",
  "image": ["https://cdn…/tee-red-1.jpg"],
  "variesBy": ["https://schema.org/color", "https://schema.org/size"],
  "aggregateRating": { "@type": "AggregateRating", "ratingValue": "4.60", "reviewCount": 128 },
  "hasVariant": [
    {
      "@type": "Product",
      "sku": "CLASSIC-TEE-RED-M",
      "gtin13": "5901234123457",
      "mpn": "CT-R-M",
      "name": "Classic Tee Red / M",
      "color": "Red",
      "size": "M",
      "image": "https://cdn…/tee-red-1.jpg",
      "weight": { "@type": "QuantitativeValue", "value": 200, "unitCode": "GRM" },
      "offers": {
        "@type": "Offer",
        "url": "https://shop.example.com/de/products/classic-tee?variant=var_8hQ",
        "priceCurrency": "EUR",
        "price": "14.99",
        "priceValidUntil": "2026-12-31",
        "availability": "https://schema.org/InStock",
        "itemCondition": "https://schema.org/NewCondition",
        "priceSpecification": {
          "@type": "UnitPriceSpecification",
          "priceType": "https://schema.org/StrikethroughPrice",
          "price": "19.99", "priceCurrency": "EUR"
        }
      }
    }
  ]
}
```

Rules:
- Offers only for purchasable variants in the requested channel; `price` = effective price; strikethrough spec only when reduced (uses `prior_price` when Omnibus `eu`, else compare_at). `priceValidUntil` = promotion end date if discounted (F13), else omitted.
- `availability`: InStock / OutOfStock / PreOrder (`is_preorder`) / BackOrder (F10 backorder) / Discontinued (archived — not emitted since archived products are not visible).
- GTIN key by format: `gtin8`, `gtin12`, `gtin13`, `gtin14`; ISBN ⇒ `isbn`.
- `aggregateRating` only when `rating_count ≥ 1`.
- `structured_data_overrides` deep-merged last (objects merged, arrays replaced); keys `@context`, `@type` cannot be overridden (`INVALID`).
- Digital products use `Product` only in v1 (no `DigitalDocument`). Gift cards: `Product` with offers per denomination; custom-amount variant offers `price` = min with `priceSpecification.minPrice/maxPrice`.
- Locale: name/description from translation (fallback default); URL uses localized slug and channel URL template (F21 `seo_settings.product_url_template`, default `{storefront_url}/products/{slug}`).

### 8.12 GTIN & ISBN checksum

```pseudo
function valid_gtin(digits):                    # len in {8,12,13,14}
    body = digits[0:-1]; check = int(digits[-1])
    sum = 0
    for i, d in enumerate(reversed(body)):      # rightmost body digit weight 3
        sum += int(d) * (3 if i % 2 == 0 else 1)
    return (10 - sum % 10) % 10 == check

function valid_isbn10(s):                       # 9 digits + [0-9X]
    sum = Σ_{i=0..8} (10 - i) * int(s[i]) + (s[9]=='X' ? 10 : int(s[9]))
    return sum % 11 == 0

function valid_isbn13(s): return s starts with '978' or '979' and valid_gtin(s)
function isbn10_to_13(s): b = '978' + s[0:9]; return b + check_digit_gtin(b)
```

Normalization: strip spaces, hyphens; uppercase `x`. UPC-E (6/8 digit compressed) input is expanded to UPC-A when flagged `upc_e=true` in input (rare; optional).

### 8.13 Slug generation

```pseudo
function slugify(name): transliterate to ASCII (ICU Any-Latin; Latin-ASCII), lowercase,
    replace [^a-z0-9]+ with '-', trim '-', truncate to 200 (word boundary)
    if empty: 'product'
function unique_slug(base): if not exists(base): return base
    for n in 2..: if not exists(base + '-' + n): return base + '-' + n
```

Slug auto-follow: the API never changes a slug on `product.update` unless `regenerate_slug=true` is passed. The dashboard keeps the slug field in "auto" mode (regenerating client-side from the name and sending it) only while the product has never been published (`first_published_at IS NULL`) and the user has not edited the slug field manually.

### 8.14 Digital download links

```pseudo
on F18 fulfillment created for order_line L where variant.kind == digital:     # F18 calls F07 internal op
    dc = digital_content(variant)
    settings = dc.use_default_settings ? store_defaults : dc
    token = random_bytes(32) → base64url
    insert digital_download_link(dc, L, customer, token_hash=sha256(token), token_last4,
        max_downloads=settings.max_downloads, expires_at = settings.url_valid_days ? now + days : null)
    emit digital_download.link_created { order_id, order_line_id, url (only in internal event for messaging) }
    return url = storefront_download_base + '/downloads/' + token

GET /downloads/{token}  (public, rate limited 30/min/IP):
    link = by sha256(token); if null → 404
    if link.status=='active' and link.expires_at and now > expires_at: link.status='expired'
    if link.status != 'active' → 410 with reason
    atomically: link.download_count += 1; set first/last_downloaded_at, ip
    if max_downloads and download_count >= max_downloads: status='exhausted'
    emit digital_download.downloaded
    302 → F09 signed URL of asset (TTL 5 min, content-disposition attachment) or external_url signed by app
```

Automatic fulfillment: when `automatic_fulfillment` is effective and the order becomes paid (`order.paid`), F18 creates a fulfillment for digital lines (F18 `channel_order_settings.auto_fulfill_digital`), which triggers link creation. The download URL is available to F19 templates as `order.lines[].download_url`.

### 8.15 Gift card products

- Denominations = variants with fixed `price_amount` per channel (e.g. 50/100/200 PLN; 10/25/50 EUR). Selection attribute recommended: "Amount" (dropdown) — not mandatory; has_variants=true types for gift cards typically have one selection attribute.
- Custom amount variant: `is_open_amount = true`; vcl bounds per channel. F15 accepts `custom_amount` on the checkout line for such variants only, validates `min ≤ amount ≤ max` and currency scale, and uses it as the line unit price (`checkout_line` custom price).
- Issuing: on fulfillment of a gift-card line (F18; e-cards auto-fulfil when paid), F13 creates one `gift_card` per unit with `initial_balance` = face value = undiscounted unit price of the line (a discount on a gift-card purchase never reduces its face value), `source_order_line_id`, recipient from line metadata (`gift_card.recipient_email`, `message`, `send_at` — fields captured by F15 as line metadata with these reserved keys).
- Excluded from catalogue promotions and vouchers by default (F13 enforces), from loyalty earn (F20 decides), and from Omnibus.

### 8.16 Scheduler

A per-environment job runs every minute:

```pseudo
due = select pcl where (is_published and not is_visible_cached and published_at <= now)
                    or (is_visible_cached and unpublish_at is not null and unpublish_at <= now)
      limit 5000
for batch of 200: refresh_visibility(product, [channel], now)
also: pcl where available_for_purchase_at crossed in last tick → emit product.channel_listing.updated (cause='schedule') for cache/search refresh
```

Accuracy target: transitions emitted ≤ 90 s after the scheduled time (p99).

### 8.17 Default variant & variant reorder

```pseudo
function reorder_variants(product, ordered_ids):
    require set(ordered_ids) == set(active variant ids) else INVALID
    for i, id in enumerate(ordered_ids): variant(id).sort_order = i
    emit product.updated(changes.variant_order)
function set_default_variant(product, variant): require variant.product_id == product.id and not deleted
```

### 8.18 Search document hints (contract with F22)

F07 provides `product.search_document(product_id, channel_id, locale)`:

```json
{
  "id": "prd_…", "channel": "chn_…", "locale": "de",
  "name": "…", "description": "…plaintext…", "short_description": "…",
  "search_keywords": ["tshirt", "tee"], "search_boost": 2,
  "skus": ["CLASSIC-TEE-RED-M"], "gtins": ["5901234123457"], "mpns": ["CT-R-M"],
  "brand": "Acme", "categories": ["Men", "T-shirts"], "collections": ["Summer"], "tags": ["organic"],
  "product_type": "apparel", "kind": "standard",
  "attributes": { "color": ["red","navy"], "size": ["s","m","l"], "weight_g": [200] },
  "price_min": "79.00", "price_max": "89.00", "effective_price_min": "59.00", "currency": "PLN",
  "is_on_sale": true, "in_stock": true, "rating": 4.6, "rating_count": 128,
  "visible_in_listings": true, "available_for_purchase": true,
  "created_at": "…", "first_published_at": "…"
}
```

Attribute fields included per F06 `storefront_search_weight` / filterable flags; F22 decides indexing. Rebuilt on `product.*`, `variant.*`, `variant.price_changed`, F08 membership events, F10 `variant.out_of_stock/back_in_stock`.

### 8.19 Bulk edit

`product.bulk_update` (≤ 100 sync, larger via F23) supports patch operations applied per product:

```json
{
  "ids": ["prd_1", "prd_2"],
  "filter": null,
  "operations": [
    { "op": "set", "field": "brand_id", "value": "brd_acme" },
    { "op": "add", "field": "tag_ids", "value": ["tag_summer"] },
    { "op": "remove", "field": "additional_category_ids", "value": ["cat_sale"] },
    { "op": "set_attribute", "attribute": "slug:fit", "value": { "dropdown": {"value": "slug:regular"} } },
    { "op": "set", "field": "status", "value": "active" },
    { "op": "channel_listing", "channel": "chn_pl", "value": { "is_published": true, "available_for_purchase_at": "now" } },
    { "op": "adjust_price", "channel": "chn_pl", "mode": "percent", "value": "-10", "rounding": "x.99", "apply_to": "price" }
  ],
  "error_policy": "reject_failed_rows"
}
```

`error_policy`: `reject_everything` (atomic), `reject_failed_rows` (default; each product its own tx), `ignore_failed` (same as reject_failed_rows but returns success status). `adjust_price` modes: `percent`, `fixed` (add amount), `set`; rounding: `none`, `x.99`, `x.95`, `x.00`, `nearest_0.05`; `apply_to`: `price` | `compare_at` | `price_to_compare_at` (copy current price to compare_at then adjust price — "mark down").

---

## 9. API

Conventions per 01 §11: operations named `<resource>.<verb>`, MCP tool `resource_verb`; lists use cursor pagination (`first ≤ 100`, `after`), `filter`, `sort`, `search`, `channel`, `locale`. All writes accept `expected_version` and `Idempotency-Key`. Errors `{code, field, message, details}`. IDs accept prefixed IDs or `ext:<external_reference>`; attributes and values accept `slug:<slug>` (F06).

### 9.1 Shared input/output shapes

**ProductInput** (create; update = same fields, all optional, PATCH semantics):

```json
{
  "product_type": "pty_apparel",
  "name": "Classic Tee",
  "slug": "classic-tee",
  "short_description": "Organic cotton, regular fit",
  "description": { "blocks": [ { "type": "paragraph", "data": { "text": "Soft organic cotton…" } } ] },
  "status": "draft",
  "primary_category": "cat_mens_tshirts",
  "additional_categories": ["cat_sale"],
  "brand": "brd_acme",
  "tags": ["tag_organic", {"new": "summer-26"}],
  "manual_collections": ["col_essentials"],
  "tax_class": null,
  "weight": { "value": "200", "unit": "g" },
  "seo": {
    "title": "Classic Tee – Organic Cotton | Acme",
    "description": "Breathable organic cotton tee in 6 colours.",
    "keywords": ["organic tee"],
    "og_image": "ast_…",
    "canonical_url": null,
    "noindex": false,
    "structured_data_overrides": { "audience": { "@type": "PeopleAudience", "suggestedGender": "male" } }
  },
  "search_keywords": ["tshirt"],
  "search_boost": 0,
  "attributes": [
    { "attribute": "slug:material", "multiselect": { "values": ["slug:cotton"] } },
    { "attribute": "slug:care", "rich_text": { "blocks": [] } },
    { "attribute": "slug:fabric-weight", "numeric": "180" }
  ],
  "media": [ { "asset": "ast_1", "role": "gallery", "alt": "Front view" }, { "asset": "ast_2" } ],
  "channel_listings": [
    { "channel": "chn_pl", "is_published": true, "published_at": "2026-12-10T08:00:00Z",
      "unpublish_at": null, "visible_in_listings": true, "available_for_purchase_at": "2026-12-10T08:00:00Z" }
  ],
  "variants": [ /* VariantInput[] — create only; on update use variant.* ops */ ],
  "default_variant": "sku:CLASSIC-TEE-RED-M",
  "external_reference": "ERP-100045",
  "metadata": { "season": "SS26" },
  "private_metadata": {},
  "translations": [ { "locale": "de", "name": "Klassisches T-Shirt", "slug": "klassisches-t-shirt" } ]
}
```

**VariantInput**:

```json
{
  "sku": "CLASSIC-TEE-RED-M",
  "name": null,
  "attributes": [
    { "attribute": "slug:color", "swatch": { "value": "slug:red" } },
    { "attribute": "slug:size", "dropdown": { "value": "slug:m" } }
  ],
  "gtin": "5901234123457", "isbn": null, "mpn": "CT-R-M",
  "weight": { "value": "0.2", "unit": "kg" },
  "dimensions": { "length": "30", "width": "25", "height": "2", "unit": "cm" },
  "track_inventory": true,
  "quantity_limits": { "min_per_order": 1, "max_per_order": 10, "increment": 1, "max_per_customer": null },
  "preorder": { "enabled": false, "end_at": null, "global_threshold": null, "ships_on": null },
  "is_shipping_required": null,
  "is_open_amount": false,
  "channel_listings": [
    { "channel": "chn_pl", "price": "79.00", "compare_at": "99.00", "cost": "21.50",
      "is_available_for_purchase": true, "preorder_quantity_threshold": null,
      "open_amount_min": null, "open_amount_max": null, "prior_price_override": null }
  ],
  "stocks": [ { "warehouse": "wh_main", "quantity": 25 } ],
  "media": ["pmd_… | asset:ast_1"],
  "external_reference": "ERP-100045-RM",
  "metadata": {},
  "translations": [ { "locale": "de", "name": "Rot / M" } ]
}
```

`stocks` are forwarded to F10 (`stock.set`, reason `initial`) and require `inventory:adjust`; otherwise `PERMISSION_DENIED` on `variants[i].stocks`. `media` on create may reference product media being created in the same call via `asset:<id>`.

**Product (admin output)** — all columns of §5.1 plus: `product_type {id,name,kind,has_variants}`, `primary_category {id,name,slug_path}`, `additional_categories[]`, `brand`, `tags[]`, `collections[] {id,name,kind,source}`, `attributes[]` (F06 AttributeValueOutput, grouped by attribute group), `media[]`, `thumbnail {url (rendition), alt}`, `channel_listings[]` (with computed `is_visible`, `availability: hidden|scheduled|coming_soon|available|expired`, price caches), `variants[]` (first 100; `variants_count`), `default_variant`, `seo` (effective values with `*_is_default` flags), `translations_status[] {locale, status: missing|outdated|up_to_date}`, `rating {average,count}`, `stock_summary {total_available, in_stock_channels[], status: in_stock|low|out_of_stock|not_tracked}` (from F10), `urls[] {channel, locale, url}`, `version`, timestamps, actors.

**Variant (admin output)** — §5.3 columns plus `display_name`, `is_default`, `attributes[]`, `channel_listings[]` (cost only with permission; `purchasable`, `unpurchasable_reason`, `prior_price`, `effective_price`, `margin_percent` = (effective − cost)/effective×100 when cost visible), `media[]`, `stocks[]` (F10 summary per warehouse), `digital_content`, `gtin_format`, `isbn13`, `effective_weight`.

### 9.2 Admin operations — products

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `product.list` | `filter` (§9.2.1), `sort`, `search`, `channel`, `locale`, `first/after`, `include_deleted` (trash view) | connection of Product (summary fields; `fields` selection) | `products:read` | — | `INVALID` (filter) |
| `product.get` | `id` \| `slug` \| `external_reference`, `channel?`, `locale?` | Product | `products:read` | — | `NOT_FOUND` |
| `product.create` | ProductInput (+ `variants[]` ≤ 100, nested listings, media, attributes, translations) | Product, `warnings[]` | `products:write` (+ `products:publish` if any listing `is_published=true` or `status=active`; + `inventory:adjust` for stocks; + `products:read_cost` for cost) | `product.created`, `variant.created`×n, `product.published` per visible channel | `REQUIRED`, `UNIQUE` (slug, sku, external_reference), `INVALID`, `PRODUCT_TYPE_HAS_NO_VARIANTS`, `VARIANT_SELECTION_INCOMPLETE`, `DUPLICATE_VARIANT_COMBINATION`, `REQUIRED_ATTRIBUTES_MISSING`, `ATTRIBUTE_NOT_IN_PRODUCT_TYPE`, `CURRENCY_MISMATCH`, `INVALID_GTIN`, `INVALID_ISBN`, `INVALID_QUANTITY_LIMITS`, `INVALID_MEDIA_ROLE`, `PLAN_LIMIT_EXCEEDED`, `PERMISSION_DENIED` |
| `product.update` | `id`, ProductInput subset, `regenerate_slug?`, `expected_version` | Product, `warnings[]` | `products:write` (+ `products:publish` for status/listing publish changes) | `product.updated` (changes), `product.published/unpublished`, `product.channel_listing.updated`, `product.media.updated` | as create + `CONFLICT`, `STATE_TRANSITION` |
| `product.activate` | `id` | Product | `products:publish` | `product.updated`, `product.published`… | `REQUIRED_ATTRIBUTES_MISSING`, `PRIMARY_CATEGORY_REQUIRED`, `DIGITAL_CONTENT_MISSING`, `BUNDLE_HAS_NO_COMPONENTS`, `STATE_TRANSITION` |
| `product.archive` / `product.unarchive` | `id` | Product | `products:publish` | `product.archived` / `product.updated`, `product.unpublished`… | `STATE_TRANSITION` |
| `product.delete` | `id` | `{id, deleted_at, purge_after}` | `products:delete` | `product.unpublished`…, `variant.deleted`×n, `product.deleted` | `NOT_FOUND`, `DEPENDENCY` (active bundle component) |
| `product.bulk_delete` | `ids[] ≤ 100` | per-id results | `products:delete` | as delete | per item |
| `product.restore` | `id` | Product, `warnings[]` | `products:delete` | `product.restored`, `variant.updated`… | `NOT_FOUND`, `RESTORE_WINDOW_EXPIRED` |
| `product.purge` | `id` (already soft-deleted) | `{id}` | `products:delete` + store admin role | `product.purged` (internal) | `STATE_TRANSITION` |
| `product.duplicate` | `id`, options (§8.9) | Product \| `{bulk_operation}` | `products:write` (+ read_cost to copy cost) | `product.created`, `variant.created`… | `UNIQUE`, `PLAN_LIMIT_EXCEEDED` |
| `product.change_type` | §8.10 input | `impact` (dry_run) \| Product | `products:write` | `product.type_changed`, `product.updated` | `PRODUCT_KIND_CHANGE_NOT_ALLOWED`, `TOO_MANY_VARIANTS_FOR_TYPE`, `VARIANT_SELECTION_INCOMPLETE`, `DUPLICATE_VARIANT_COMBINATION`, `CONFIRMATION_REQUIRED` |
| `product.bulk_create` | `products: ProductInput[] ≤ 100`, `error_policy` | per-item results | as create | as create | per item |
| `product.bulk_update` | §8.19 | per-item results \| `{bulk_operation}` (> 100 or filter-based) | `products:write` (+publish / read_cost as needed) | per product | per item |
| `product.update_channel_listings` | `id`, `add_or_update[]` (pcl fields), `remove_channels[]`, `remove_variant_listings` bool | Product.channel_listings | `products:publish` for publish fields, else `products:write` | `product.channel_listing.updated`, `product.published/unpublished` | `PRODUCT_NOT_IN_CHANNEL`, `DEPENDENCY`, `REQUIRED_ATTRIBUTES_MISSING`, `INVALID` |
| `product.bulk_publish` / `product.bulk_unpublish` | `ids[] ≤ 100` \| `filter`, `channels[]`, `published_at?`, `available_for_purchase_at?`, `activate` bool (set status active) | per-item | `products:publish` | per product | per item (`REQUIRED_ATTRIBUTES_MISSING` etc.) |
| `product.reorder_variants` | `id`, `variant_ids[]` | Product | `products:write` | `product.updated` | `INVALID` |
| `product.set_default_variant` | `id`, `variant` | Product | `products:write` | `product.updated` | `NOT_FOUND`, `INVALID` |
| `product.variants_generate` | §8.3 | plan (dry_run) \| `{created[], skipped[]}` \| `{bulk_operation}` | `products:write` (+ `attributes:write` for new values unless inline allowed) | `variant.created`×n, `product.updated`, `attribute.value.created` (F06) | `AXES_MUST_COVER_SELECTION_ATTRIBUTES`, `SKU_CONFLICT`, `INVALID_TEMPLATE`, `PLAN_LIMIT_EXCEEDED` |
| `product.media.add` | `product`, `items[] {asset | upload_url | external_video_url, role, alt, caption, sort_order?, variants[]}` | ProductMedia[] | `products:write` (+ `assets:write` when creating assets via URL) | `product.media.updated` | `INVALID_MEDIA_ROLE`, `MEDIA_LIMIT_EXCEEDED`, `NOT_FOUND` |
| `product.media.update` | `id`, `role?`, `alt?`, `caption?`, `is_hidden_from_gallery?`, `translations[]` | ProductMedia | `products:write` | `product.media.updated` | `INVALID_MEDIA_ROLE` |
| `product.media.remove` | `ids[]` | `{ids}` | `products:write` | `product.media.updated` | — |
| `product.media.reorder` | `product`, `media_ids[]` | ProductMedia[] | `products:write` | `product.media.updated` | `INVALID` |
| `product.translation.upsert` | `id`, `locale`, fields, `status`, `translated_by` | ProductTranslation | `translations:write` (F05) or `products:write` | `product.translation.updated` | `INVALID` (locale), `UNIQUE` (localized slug) |
| `product.price_history` | `variant?`/`product`, `channel`, `price_kind?`, `from`, `to` | rows | `products:read` (+read_cost n/a) | — | — |
| `product.seo_preview` | `id`, `channel`, `locale`, unsaved overrides | `{title, description, url, breadcrumbs, json_ld, warnings[] (title too long, missing description, duplicate title)}` | `products:read` | — | — |
| `product.generate_content` | `id` (or unsaved draft input), `fields[]` ∈ {description, short_description, seo_title, seo_description, search_keywords, media_alt}, `locales[]`, `tone` (neutral\|playful\|premium\|technical), `length` (short\|medium\|long), `instructions` ≤ 1 000 chars, `use_attributes` bool, `keywords[]` | `{suggestions: {locale: {field: value}}, model, tokens_used}` (never saved automatically) | `products:write` (+ plan entitlement `ai_content`) | — | `PLAN_LIMIT_EXCEEDED`, `AI_UNAVAILABLE`, `RATE_LIMITED` |
| `product.export_feed_preview` | — | — | — | — | (feeds owned by F24) |

#### 9.2.1 Admin product list filter

```json
{
  "ids": ["prd_…"],
  "status": ["draft", "active"],
  "product_types": ["pty_…"],
  "kinds": ["standard", "digital"],
  "categories": { "ids": ["cat_men"], "include_descendants": true, "match": "primary_or_additional" },
  "has_category": false,
  "collections": ["col_…"],
  "brands": ["brd_…"],
  "tags": { "ids": ["tag_…"], "match": "any" },
  "channel_availability": { "channel": "chn_pl", "state": ["available", "scheduled", "hidden", "not_listed", "coming_soon"] },
  "stock_status": { "channel": "chn_pl", "state": ["in_stock", "low_stock", "out_of_stock", "not_tracked"] },
  "price": { "channel": "chn_pl", "gte": "50.00", "lte": "200.00", "kind": "effective" },
  "on_sale": { "channel": "chn_pl", "value": true },
  "attributes": [
    { "attribute": "slug:color", "values": ["slug:red"] },
    { "attribute": "slug:fabric-weight", "range": { "gte": "150", "lte": "200" } },
    { "attribute": "slug:organic", "boolean": true },
    { "attribute": "slug:launch", "date_range": { "gte": "2026-01-01" } },
    { "attribute": "slug:care", "is_set": false }
  ],
  "missing": ["primary_category", "media", "seo_description", "price:chn_pl", "translation:de", "gtin"],
  "created_at": { "gte": "2026-11-01T00:00:00Z" },
  "updated_at": { "lte": "…" },
  "has_variants_with_sku": "ABC*",
  "gtin": "5901234123457",
  "metadata": [ { "key": "season", "value": "SS26" } ],
  "external_reference": "ERP-100045"
}
```

Sort fields: `name`, `created_at`, `updated_at`, `status`, `price` (requires `channel`; uses `discounted_price_min_amount`), `product_type`, `brand`, `rating`, `variants_count`, `stock` (requires F10), `rank` (with `search`). `search` matches name, slug, SKU, GTIN/ISBN/MPN, external_reference (prefix), description (F22 when available; trigram fallback).

### 9.3 Admin operations — variants

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `variant.get` | `id` \| `sku` \| `external_reference` \| `gtin` | Variant | `products:read` | — | `NOT_FOUND`, `AMBIGUOUS` (gtin matches several) |
| `variant.list` | filter: `product`, `skus[]`, `gtins[]`, `search`, `channel`, `purchasable`, `is_preorder`, `track_inventory`, `missing_price_in_channel`, `attributes[]`, `updated_at`; sort: `sku`, `name`, `sort_order`, `price`, `updated_at` | connection | `products:read` | — | — |
| `variant.create` | `product`, VariantInput | Variant | `products:write` | `variant.created`, `product.updated` | `PRODUCT_TYPE_HAS_NO_VARIANTS`, `VARIANT_SELECTION_INCOMPLETE`, `DUPLICATE_VARIANT_COMBINATION`, `UNIQUE`, … |
| `variant.update` | `id`, VariantInput subset, `expected_version` | Variant, `warnings[]` | `products:write` (+ read_cost for cost) | `variant.updated`, `variant.price_changed`, `variant.channel_listing.updated` | as create, `CONFLICT` |
| `variant.delete` | `id` | `{id}` | `products:delete` | `variant.deleted`, `product.updated` | `LAST_VARIANT`, `DEPENDENCY` (bundle) |
| `variant.bulk_create` | `product`, `variants[] ≤ 100`, `error_policy` | per-item | `products:write` | per variant | per item |
| `variant.bulk_update` | `items[] {id, …VariantInput}` ≤ 100, `error_policy` | per-item | `products:write` | per variant | per item |
| `variant.bulk_delete` | `ids[] ≤ 100` | per-item | `products:delete` | per variant | per item |
| `variant.update_channel_listings` | `id`, `add_or_update[]`, `remove_channels[]` | Variant.channel_listings | `products:write` (+ `products:publish` when it makes the variant purchasable in a channel where the product is visible) | `variant.channel_listing.updated`, `variant.price_changed` | `PRODUCT_NOT_IN_CHANNEL`, `CURRENCY_MISMATCH`, `REQUIRED_ATTRIBUTES_MISSING`, `CUSTOM_AMOUNT_BOUNDS_REQUIRED`, `DIGITAL_CONTENT_MISSING`, `INVALID` |
| `variant_channel_listing.bulk_update` | `items[] {variant, channel, price?, compare_at?, cost?, is_available_for_purchase?}` ≤ 1 000 (sync ≤ 100, else bulk op), `source` | per-item | `products:write` | `variant.price_changed`… | per item |
| `variant.media.set` | `id`, `product_media_ids[]` (ordered; replaces) | Variant.media | `products:write` | `variant.updated` | `MEDIA_NOT_IN_PRODUCT`, `MEDIA_LIMIT_EXCEEDED` |
| `variant.translation.upsert` | `id`, `locale`, `name` | translation | `translations:write` or `products:write` | `variant.translation.updated` | — |
| `digital_content.set` | `variant`, `asset` \| `external_url`, `use_default_settings`, `max_downloads`, `url_valid_days`, `automatic_fulfillment`, `license_text` | DigitalContent | `products:write` | `variant.updated` | `DIGITAL_CONTENT_NOT_ALLOWED`, `INVALID` |
| `digital_content.remove` | `variant` | `{}` | `products:write` | `variant.updated` | `DEPENDENCY` when active download links exist (pass `force=true`; links resolve the content at download time, so after removal they return 410) |
| `digital_download_link.list` | `order`, `order_line`, `customer`, `status` | links (no token) | `orders:read` (F18) | — | — |
| `digital_download_link.reissue` | `id`, `max_downloads?`, `valid_days?`, `notify_customer` bool | link + one-time `url` | `orders:fulfill` | `digital_download.link_revoked`, `digital_download.link_created` | `STATE_TRANSITION` |
| `digital_download_link.revoke` | `id`, `reason` | link | `orders:fulfill` | `digital_download.link_revoked` | `STATE_TRANSITION` |

### 9.4 Internal (service-to-service) operations

Not exposed on public APIs or MCP; callable by owning modules only (authorized by service identity).

| Operation | Caller | Purpose |
|---|---|---|
| `variant_channel_listing.set_discounted_prices(rows[])` | F13 | §8.7 |
| `product.set_rating_cache(product_id, average, count)` | F14 | Updates rating cache; emits `product.updated` only if rounded avg or count changed (no webhook storm: coalesced per 5 min) |
| `variant.set_preorder_state(variant_id, is_preorder=false)` | F10 | Ends preorder |
| `channel.currency_changed(channel_id, new_currency)` | F05 | BR-F07-30 |
| `digital_download_link.issue(order_line_id)` | F18 | §8.14 |
| `digital_download_link.revoke_for_order_line(order_line_id, reason)` | F18 | Full refund/cancel |
| `product.search_document(product_id, channel, locale)` | F22 | §8.18 |
| `product.snapshot_for_order_line(variant_id, channel, locale)` | F18/F15 | Returns `{product_name, variant_name, sku, gtin, product_type, kind, attributes[{name, value_labels}], thumbnail_url, tax_class_id, is_shipping_required, weight_grams}` |
| `catalog.variant_pricing(variant_ids[], channel)` | F15, F13, F11 | Batch: price, discounted, compare_at, prior, purchasable, quantity limits |

### 9.5 Storefront operations

Authenticated with publishable key; `channel` required (or derived from key default); `locale` optional (fallback per F05 channel default). Never return draft/archived/deleted products, unpublished listings, `cost`, `private_metadata`, internal fields.

| Operation | Input | Output |
|---|---|---|
| `product.get` | `id` \| `slug` (localized slug accepted with `locale`), `channel`, `locale` (the storefront never accepts `ext:` references) | StorefrontProduct or `NOT_FOUND` (also when not visible). If slug is an old slug F21 redirect exists ⇒ `NOT_FOUND` with `details.redirect_to` |
| `products.list` | `channel`, `locale`, `filter` {`ids`, `slugs`, `categories {ids/slugs, include_descendants=true}`, `collections`, `brands`, `tags` (public only), `product_types`, `price {gte,lte}` (effective), `on_sale`, `in_stock`, `attributes[]` (slug-based, same shapes as admin), `rating_gte`, `kinds`}, `sort` (`relevance`, `name`, `price`, `newest` (first_published_at), `rating`, `collection` (with collection filter: collection order), `category` (pins + default sort, F08), `best_selling` (F22), `discount` (largest percentage off, see the B1A.1 note)), `search`, `first/after` | connection of StorefrontProductSummary (only `visible_in_listings = true` unless `ids`/`slugs` filter given) |
| `products.facets` | defined in **F06 §9** (facet contract) | facet buckets |
| `variant.get` | `id` \| `sku`, `channel`, `locale` | StorefrontVariant (+ parent product summary) |
| `product.structured_data` | `id`/`slug`, `channel`, `locale` | JSON-LD object (§8.11) |
| `product.availability` | `id`, `channel`, `country?` | per-variant `{purchasable, reason, quantity_available (F10, capped by channel setting), is_preorder, ships_on}` |
| `GET /downloads/{token}` | token | 302 to signed file URL \| 404 \| 410 |

**StorefrontProduct** (example):

```json
{
  "id": "prd_3x9K", "slug": "classic-tee", "name": "Classic Tee",
  "short_description": "Organic cotton, regular fit",
  "description": { "blocks": [ … ] },
  "product_type": { "slug": "apparel", "kind": "standard", "has_variants": true },
  "category": { "id": "cat_…", "name": "T-shirts", "slug": "t-shirts", "url_path": "/c/men/t-shirts" },
  "brand": { "id": "brd_…", "name": "Acme", "slug": "acme" },
  "tags": [ { "name": "Organic", "slug": "organic" } ],
  "collections": [ { "name": "Essentials", "slug": "essentials" } ],
  "attributes": [ { "attribute": { "slug": "material", "name": "Material", "input_type": "multiselect", "group": "Fabric & Care" },
                    "values": [ { "slug": "cotton", "name": "Cotton" } ] } ],
  "media": [ { "id": "pmd_…", "role": "gallery", "type": "image", "url": "…", "alt": "Front view",
               "width": 2000, "height": 2500, "renditions": { "thumb_300": "…" } } ],
  "thumbnail": { "url": "…", "alt": "…" },
  "selection_attributes": [
    { "slug": "color", "name": "Color", "input_type": "swatch", "display": "swatch",
      "values": [ { "slug": "red", "name": "Red", "swatch_hex": "#C0392B", "available": true },
                  { "slug": "navy", "name": "Navy", "swatch_hex": "#1F2A44", "available": false } ] },
    { "slug": "size", "name": "Size", "input_type": "dropdown", "display": "buttons",
      "values": [ { "slug": "s", "name": "S", "available": true } ] }
  ],
  "variants": [
    { "id": "var_8hQ", "sku": "CLASSIC-TEE-RED-M", "name": "Red / M", "is_default": true,
      "selection": { "color": "red", "size": "m" },
      "attributes": [ … non-selection variant attributes visible in storefront … ],
      "media_ids": ["pmd_…"],
      "pricing": { "price": {"amount":"79.00","currency":"PLN"}, "discounted_price": null, "compare_at": null, "prior_price": null, "is_on_sale": false },
      "purchasable": true, "unpurchasable_reason": null,
      "quantity_available": 12, "is_preorder": false, "quantity_limits": { "min": 1, "max": 10, "increment": 1 },
      "gtin": "5901234123457", "weight": { "value": "200", "unit": "g" }, "open_amount": null }
  ],
  "pricing_range": { "min": {"amount":"79.00","currency":"PLN"}, "max": {"amount":"89.00","currency":"PLN"},
                     "discounted_min": {"amount":"59.00","currency":"PLN"}, "discounted_max": {"amount":"89.00","currency":"PLN"},
                     "compare_at_min": null, "is_on_sale": true },
  "availability": "available",
  "available_for_purchase_at": "2026-12-10T08:00:00Z",
  "rating": { "average": "4.60", "count": 128 },
  "seo": { "title": "Classic Tee – Organic Cotton | Acme", "description": "…", "canonical_url": "…", "noindex": false,
           "og_image": "…", "alternates": [ {"locale": "de", "url": "…/de/products/klassisches-t-shirt"} ] },
  "metadata": { "season": "SS26" },
  "updated_at": "…"
}
```

**StorefrontProductSummary** (one row of `products.list`, and the base of StorefrontProduct and of the product summary of `variant.get`): `id`, `slug`, `name`, `short_description`, `product_type`, `category`, `brand`, `thumbnail`, `pricing_range`, `availability`, `available_for_purchase_at`, `rating`, `metadata`, `updated_at`. `category` is the primary category as F08 `storefront_category.breadcrumbs` gives one item (`{id, name, slug, url_path}`, `cat_…` id, localized name, slug and `url_path` in the request locale with the default texts as fallback); it is `null` when the product has no primary category or the category is not visible on the storefront (hidden, or in a hidden branch, BR-F08-02). `brand` is `{id, name, slug}` (`brd_…` id, localized like `storefront_brand.get`); it is `null` when the product has no brand or the brand is hidden. Breadcrumbs of the whole chain come from `storefront_category.breadcrumbs`; the brand logo and manufacturer data from `storefront_brand.get`. F07 reads both through the F08 port `StorefrontCatalogRefs` (one batch per page of products).

`variants[].open_amount` is `{min, max, currency}` for an open-amount gift card variant (`is_open_amount`, §8.15): the bounds of its channel listing (`open_amount_min`/`open_amount_max`, BR-F07-55), so a storefront can ask for the amount the shopper enters and send it as the line's `metadata.gift_card.amount` (F13 §28). It is `null` for every other variant. F13 may narrow the bounds further with its store-wide `gift_card_open_amount_limits`; checkout then answers `below_minimum` / `above_maximum` with the effective bounds in `details`.

`selection_attributes[].values[].available` = at least one purchasable (and, if channel setting hides out-of-stock, in-stock) variant has that value; full availability matrix is derivable from `variants[].selection`. `display` comes from F06 `selection_display`. Storefront variant list returns all non-deleted variants that have a vcl in the channel (purchasable or not), so pickers can show disabled combinations.

### 9.6 MCP specifics

- Every admin operation above is an MCP tool (`product_create`, `product_update`, `product_variants_generate`, `variant_channel_listings_update`, …). Annotations: `readOnlyHint` for `product_list`, `product_get`, `variant_get`, `variant_list`, `product_price_history`, `product_seo_preview`; `destructiveHint` for `product_delete`, `product_bulk_delete`, `product_purge`, `variant_delete`, `variant_bulk_delete`, `product_change_type` (when `confirm=true`), `digital_content_remove`, `digital_download_link_revoke`.
- Composite agentic tools:
  - `product_generate_content` (above) — the tool returns suggestions; agents must call `product_update` to persist (two-step keeps human/agent review explicit).
  - `catalog_bulk_update_prices` — `{ channel, filter | ids, mode, value, rounding, apply_to, dry_run }` → wraps `product.bulk_update` `adjust_price`; dry_run returns before/after table (≤ 100 rows preview) and counts.
  - `product_create_from_spec` — `{ product_type, spec_text | spec_json, channels[], publish: false }` → the server maps free text to ProductInput using attribute definitions (F06) and returns a **draft input** plus `unmapped_fields[]`; agent then calls `product_create`. No auto-create.
  - `product_find_incomplete` — readOnly; returns products failing the publish gate / missing SEO / missing media / missing prices per channel with reasons (uses `missing` filter).
- MCP sessions respect channel-restricted roles exactly as dashboard users.
- Large outputs: `product_get` via MCP returns variants paginated (first 50) and omits rich text blocks unless `include_description=true` to save tokens; `description_plaintext` is always included.

### 9.7 Sync extension points

None owned by F07 in v1. (Price computation extensions belong to F12/F13/F15.) Apps may subscribe to `product.updated` async; **validation webhooks** (pre-save) are out of scope v1 (OQ-F07-06).

### 9.8 Error code catalog (F07-specific)

| Code | HTTP-ish | Meaning |
|---|---|---|
| `LAST_VARIANT` | 409 | Cannot delete the only variant |
| `VARIANTS_REQUIRED` | 422 | Type with selection attributes created without variants (BR-F07-02a) |
| `PRODUCT_TYPE_HAS_NO_VARIANTS` | 422 | Type has_variants=false and a variant exists |
| `TOO_MANY_VARIANTS_FOR_TYPE` | 422 | Change to single-variant type with > 1 variant |
| `VARIANT_SELECTION_INCOMPLETE` | 422 | (F06) selection attribute value missing |
| `DUPLICATE_VARIANT_COMBINATION` | 409 | (F06) signature collision |
| `REQUIRED_ATTRIBUTES_MISSING` | 422 | (F06) publish gate |
| `PRIMARY_CATEGORY_REQUIRED` | 422 | Publish gate (store setting) |
| `DIGITAL_CONTENT_MISSING` | 422 | Digital variant purchasable without content |
| `DIGITAL_CONTENT_NOT_ALLOWED` | 422 | Non-digital product |
| `BUNDLE_HAS_NO_COMPONENTS` | 422 | Bundle variant purchasable without components |
| `PRODUCT_NOT_IN_CHANNEL` | 422 | vcl without pcl |
| `CURRENCY_MISMATCH` | 422 | Currency ≠ channel currency |
| `CUSTOM_AMOUNT_BOUNDS_REQUIRED` | 422 | Gift-card custom amount bounds missing |
| `INVALID_GTIN` / `INVALID_ISBN` | 422 | Checksum/length |
| `INVALID_QUANTITY_LIMITS` | 422 | BR-F07-26 |
| `INVALID_MEDIA_ROLE` | 422 | Role/kind mismatch or role max exceeded |
| `MEDIA_NOT_IN_PRODUCT` | 422 | Variant media from another product |
| `MEDIA_LIMIT_EXCEEDED` | 422 | > 250 / > 50 |
| `PRODUCT_KIND_CHANGE_NOT_ALLOWED` | 422 | Matrix BR-F07-47 |
| `CONFIRMATION_REQUIRED` | 409 | Destructive change needs `confirm=true`; `details` = impact |
| `AXES_MUST_COVER_SELECTION_ATTRIBUTES` | 422 | Matrix generator axes mismatch |
| `SKU_CONFLICT` | 409 | Generated SKU exists |
| `INVALID_TEMPLATE` | 422 | Unknown token / empty render |
| `READ_ONLY_FIELD` | 422 | e.g. discounted_price, rating |
| `RESTORE_WINDOW_EXPIRED` | 410 | > 30 days |
| `AI_UNAVAILABLE` | 503 | AI provider failed |
| `VARIANT_NOT_PURCHASABLE` | 422 | Used by F15 with `details.reason` |

Warnings (non-blocking, returned in `warnings[]`): `DUPLICATE_GTIN`, `COMPARE_AT_NOT_HIGHER`, `OMNIBUS_COMPARE_AT_ABOVE_PRIOR`, `SLUG_SUFFIXED`, `SKU_SUFFIXED`, `PRICE_BELOW_COST`, `MISSING_TRANSLATION_OUTDATED`, `STATUS_REVERTED_TO_DRAFT`.

---

## 10. Events

Envelope per 01 §9.1. `data` = resource snapshot after change (admin representation without `cost` unless the subscriber has `products:read_cost`; F04 filters fields by subscriber permissions) plus `changes` for `*.updated`.

### 10.1 Emitted

| Event | Trigger | Payload notes | Consumers |
|---|---|---|---|
| `product.created` | product.create / duplicate / bulk_create / import | `data.product` snapshot (no variants array beyond ids), `data.duplicated_from?` | W S R |
| `product.updated` | any change to product fields, attributes, organization, media, variant order, default variant | `data.changes` (scalar fields; `attributes: {added:[slug], removed:[slug], changed:[slug]}`; `categories`, `tags`, `collections` diffs) | W S R |
| `product.deleted` | soft delete | `data.product {id, slug, name, product_type}`, `data.purge_after` | W S R |
| `product.restored` | restore | snapshot | W S |
| `product.archived` | → archived | snapshot | W S A |
| `product.published` | visibility false→true in a channel | `data.channel_id`, `data.product` summary incl. price range in that channel, `data.cause: status|listing|schedule|restore` | W S A |
| `product.unpublished` | visibility true→false | `data.channel_id`, `data.cause: status|listing|schedule|archive|delete` | W S A |
| `product.type_changed` | change_type | `old_product_type_id`, `new_product_type_id`, `removed_attributes[]` | W S |
| `product.channel_listing.updated` | pcl create/update/delete (incl. available_for_purchase_at crossing) | `channel_id`, `listing` (after), `changes`, `removed: bool` | W S |
| `product.media.updated` | add/update/remove/reorder media | `media[]` ids in order, `added[]`, `removed[]` | W S |
| `product.translation.updated` | translation upsert | `locale`, `fields[]` | W S |
| `variant.created` | variant create/generate/duplicate | `data.variant` incl. `product_id`, selection values | W S |
| `variant.updated` | any variant field/attribute/media/preorder change | `changes` | W S |
| `variant.deleted` | soft delete (individual or via product) | `{id, product_id, sku}` | W S |
| `variant.price_changed` | effective or base price change per channel (BR-F07-35) | see example | W A S |
| `variant.channel_listing.updated` | every vcl create/update/delete (price changes additionally emit `variant.price_changed`) | `channel_id`, `listing`, `changes`, `removed: bool` | W S |
| `variant.translation.updated` | | `locale` | W |
| `digital_download.link_created` | link issued | `link_id`, `order_id`, `order_line_id`, `customer_id`, `expires_at`, `max_downloads`, **`url` only in internal delivery to F19** (never in webhooks) | A (internal), W (without url) |
| `digital_download.downloaded` | each download | `link_id`, `download_count`, `remaining` | W N |
| `digital_download.link_revoked` | revoke/reissue/refund | `link_id`, `reason` | W |
| `catalog.pricing_dirty` (internal, not webhook-subscribable) | price_amount changed | `variant_id`, `channel_id` | F13 |

Example `variant.price_changed`:

```json
{
  "id": "evt_2Qw…",
  "type": "variant.price_changed",
  "schema_version": 1,
  "occurred_at": "2026-12-02T10:15:00Z",
  "environment_id": "env_…",
  "actor": { "type": "system", "id": null },
  "subject": { "type": "product_variant", "id": "var_8hQ" },
  "data": {
    "variant_id": "var_8hQ",
    "product_id": "prd_3x9K",
    "sku": "CLASSIC-TEE-RED-M",
    "channel_id": "chn_pl",
    "currency": "PLN",
    "old_price": "79.00",
    "new_price": "79.00",
    "old_effective_price": "79.00",
    "new_effective_price": "59.00",
    "compare_at": null,
    "prior_price": "79.00",
    "change_percent": "-25.32",
    "cause": "promotion",
    "promotion_id": "prm_bw26",
    "purchasable": true
  },
  "correlation_id": "req_…"
}
```

`cause` ∈ `manual | api | import | bulk | price_rule | promotion | app | system`. `variant.channel_listing.updated` is emitted for every listing write; `variant.price_changed` is emitted **in addition** when prices change, so price-drop consumers need only the latter.

Example `product.published`:

```json
{
  "type": "product.published",
  "subject": { "type": "product", "id": "prd_3x9K" },
  "data": {
    "channel_id": "chn_pl",
    "cause": "schedule",
    "product": { "id": "prd_3x9K", "name": "Classic Tee", "slug": "classic-tee", "product_type_id": "pty_…",
                 "primary_category_id": "cat_…", "brand_id": "brd_…", "thumbnail_url": "…",
                 "price_min": "79.00", "price_max": "89.00", "currency": "PLN",
                 "available_for_purchase_at": "2026-12-10T08:00:00Z", "first_published_at": "2026-12-10T08:00:41Z" }
  }
}
```

Example `product.updated` changes:

```json
"changes": {
  "name": ["Classic Tee", "Classic Organic Tee"],
  "status": ["draft", "active"],
  "brand_id": [null, "brd_acme"],
  "attributes": { "added": ["fit"], "removed": [], "changed": ["material"] },
  "additional_category_ids": { "added": ["cat_sale"], "removed": [] }
}
```

Throttling: webhook delivery of `product.updated` is not throttled; search/analytics consumers coalesce per product within 5 s.

### 10.2 Consumed

| Event | From | Reaction |
|---|---|---|
| `attribute.deleted`, `attribute.value.deleted`, `attribute.values_merged` | F06 | Recompute `selection_signature` for affected variants (merge can create collisions → F06 blocks merges that would collide); refresh search docs |
| `product_type.attributes_changed` | F06 | Recompute publish-gate readiness flags; refresh search docs; if selection attributes changed F06 already validated |
| `product_type.updated` (has_variants/is_shipping_required/kind/tax_class) | F06 | Refresh search docs; F06 guards `has_variants` change |
| `category.deleted` | F08 | (F08 reassigns `primary_category_id` before deletion) refresh docs |
| `promotion.started/ended` | F13 | F13 itself recomputes discounted prices and calls §8.7 |
| `review.published` | F14 | F14 calls `product.set_rating_cache` |
| `order.paid`, `order.fulfillment.created` | F18 | F18 calls link issuance for digital lines |
| `order.refunded` (full line) / `order.cancelled` | F18 | Revoke download links for affected lines |
| `asset.deleted` (soft) / `asset.updated(status=failed)` | F09 | Flag media as broken (`media[].status = missing`); never auto-remove |
| `channel.deleted` | F05 | Cascade deletes listings (FK); visibility events emitted before deletion |

---

## 11. Permissions

| Code | Grants | Default roles |
|---|---|---|
| `products:read` | Read products, variants, listings (without cost), media, price history, digital content metadata, trash | Store admin, Catalog manager, Order manager, Marketing manager, Customer support, Read-only |
| `products:write` | Create/update products & variants, attributes on them, media, listings fields except publish/visibility fields, prices, duplicate, change type, bulk update, generate variants, digital content | Store admin, Catalog manager |
| `products:publish` | Change `status` to active/archived, set `is_published`, `published_at`, `unpublish_at`, `visible_in_listings`, `available_for_purchase_at`, bulk publish/unpublish | Store admin, Catalog manager |
| `products:delete` | Soft delete, restore, purge (purge additionally requires Store admin) | Store admin, Catalog manager |
| `products:read_cost` | Read `cost_amount` and margins; together with `products:write` allows writing cost | Store admin |

Notes:
- Channel-restricted assignments (F02) restrict listing reads/writes and the storefront-like "availability" columns in lists to the allowed channels.
- Editing translations is also allowed by `translations:write` (F05) for translator roles (fields: name, description, short description, SEO, slug, variant name, media alt).
- `product.generate_content` additionally requires plan entitlement `ai_content` (F03).
- Stocks in nested input require `inventory:adjust` (F10); new attribute values require `attributes:write` (F06) unless inline creation is allowed by the attribute.

---

## 12. Dashboard UI

Navigation: **Catalog › Products** (list), **Catalog › Products › {product}** (editor), **… › Variants › {variant}** (variant page), **Catalog › Products › Trash**. All screens operate on the environment selected in the header (F25) and show a channel picker where channel-dependent data is shown.

### 12.1 Product list

**Layout:** page header "Products" with primary button **Create product** (opens product-type picker modal), secondary **Import** (F23), **Export** (F23), overflow menu (Trash, Manage columns). Below: saved-view tabs, search bar, filter chips bar, channel selector (affects price/availability/stock columns), datagrid.

**Saved views** (F25 `saved_view`): built-ins "All", "Drafts", "Active", "Archived", "Missing info" (filter `missing`), "Out of stock"; user and shared views; "Save view" stores filters, columns, sort, channel.

**Columns** (column picker; defaults marked ✔):

| Column | Default | Content | Sortable |
|---|---|---|---|
| Thumbnail + Name | ✔ | 40 px image, name, product type kind badge (Digital/Gift card/Service/Bundle) | name |
| Status | ✔ | pill: Draft (grey), Active (green), Archived (amber); deleted only in Trash | ✔ |
| Availability (channel) | ✔ | per selected channel: Available / Scheduled (date) / Coming soon / Hidden / Not listed; if "All channels": stacked mini-badges "3/4 published" with tooltip per channel | — |
| Price (channel) | ✔ | min–max effective price; strikethrough base if on sale; "—" if none | price |
| Variants | ✔ | count | variants_count |
| Stock | ✔ | total available (F10) with status dot (green/amber/red/grey=not tracked) | stock |
| Product type | ✔ | name | ✔ |
| Category | | primary category path (truncated, tooltip full) | — |
| Brand | | name | ✔ |
| Tags | | chips (max 3 + "+n") | — |
| Collections | | count with tooltip | — |
| SKU | | default variant SKU (or "n SKUs") | — |
| Updated | ✔ | relative time, tooltip absolute | updated_at |
| Created | | date | created_at |
| Rating | | ★ avg (count) | rating |
| Attribute columns | | any attribute with `available_in_grid=true` (F06), rendered compactly (values joined) | — |
| Cost / margin (channel) | | only with `products:read_cost` | — |

**Filters** (chip "+ Filter" opens a searchable menu; each filter is a popover editor):

| Filter | Editor |
|---|---|
| Status | multi-checkbox (Draft, Active, Archived) |
| Product type | multi-select async search |
| Kind | multi-checkbox |
| Category | tree-select (F08 tree) with checkbox "Include subcategories" (default on) and radio "Primary only / Primary or additional" |
| Collection | multi-select |
| Brand | multi-select |
| Tag | multi-select, match Any/All |
| Channel availability | channel select + multi-checkbox states |
| Stock status | channel select + multi-checkbox |
| Price range | channel select + min/max money inputs + kind (Base/Effective) |
| On sale | channel + yes/no |
| Attribute | attribute picker (only `filterable_in_dashboard=true`); editor depends on input type per F06 §12.4 filter editors (value multi-select, numeric range with unit, boolean toggle, date range, "is set / is empty") |
| Missing information | multi-checkbox: Primary category, Media, SEO description, Description, Price in channel X, Translation (locale), GTIN, Required attributes |
| Created / Updated | date range presets (Today, 7 d, 30 d, custom) |
| Metadata | key + value |

Search box: placeholder "Search by name, SKU, GTIN, external ID…" (debounce 250 ms). Exact SKU/GTIN match shows a "Jump to variant" suggestion row.

**Bulk actions** (checkbox column; select all on page; "Select all n matching" → async bulk op via F23 when > 100):
- Publish in channels… (modal: channels multi-select, publish date now/scheduled, available for purchase now/date/not yet, checkbox "Also set status to Active")
- Unpublish from channels…
- Set status (Active / Draft / Archive)
- Change brand · Add to / remove from category (additional) · Set primary category · Add / remove tags · Add to / remove from manual collection
- Set attribute value (attribute picker → F06 renderer for one value; only attributes shared by all selected products' types; others shown disabled with reason)
- Adjust prices… (modal per §8.19: channel, mode, value, rounding, apply to; preview table of first 20 changes with before/after; requires confirmation if > 100 products)
- Duplicate (≤ 10 selected)
- Export selected (F23)
- Delete (confirmation modal: "Move n products to Trash? They can be restored for 30 days." Button "Move to Trash" red)

Bulk results: toast "n updated, m failed" with "View details" (drawer listing failures with error messages and links).

**Empty states:**
- No products at all: illustration, "Add your first product", buttons **Create product**, **Import products** (F23), link "Learn about product types". If no product types exist: "Create a product type first" button linking to F06.
- No results for filters: "No products match these filters" + **Clear filters**.

**Row click** opens the editor; Cmd/Ctrl-click opens new tab. Keyboard: `/` focuses search, `n` new product, `j/k` move selection, `x` toggle select, `Enter` open.

**Trash view:** columns Name, Deleted at, Deleted by, Purge in (days); actions Restore, Delete permanently (store admin; confirmation typing product name).

### 12.2 Create product flow

A product is created on a **page**, not in a drawer (F25 §12.8.1): its editor has variants, media and per-channel prices. A row click in the product list opens that page. Create and edit are the same editor; only the type chooser below is a dialog.

1. **Choose product type** modal: searchable list of product types with kind badge, has-variants icon, attribute count; button "Create new product type" (opens the F06 create form in a dialog over the modal; the new type is selected on save, F25 §12.8.2). Keyboard selectable.
2. Navigates to the **product editor in create mode** (same layout as edit, unsaved) with the type fixed in the Organization card (changeable before first save without impact analysis).
3. First save validates and creates the product (+ default variant if single-variant type) with status Draft unless the user chose "Save & publish".

### 12.3 Product editor (edit mode) — layout

Two-column layout (main 2/3, sidebar 1/3) on ≥ 1 200 px; single column below. Sticky **save bar** at bottom when dirty: "Unsaved changes" · **Discard** · **Save** (Cmd/Ctrl+S). Leaving with unsaved changes prompts a confirm dialog.

**Header:**
- Back link "Products"; product name (h1); status pill; kind badge; "Variants: n".
- Primary actions: **Save**; status button group: if Draft → **Activate** (runs publish gate; on failure shows a "Can't activate" popover listing missing items with links scrolling to fields); if Active → **Set to draft**, if any → **Archive** / **Unarchive**.
- Overflow (⋯): Duplicate…, Change product type…, View on storefront (per channel submenu, only visible channels; preview link for others via F21 preview token), Copy ID, Translations, History, Delete.
- Readiness indicator: "Ready to publish ✓" or "3 issues" (popover list: required attributes missing, no media, no price in PL, …).

Main column cards (order):

#### 12.3.1 General card
| Field | Editor | Validation / behaviour |
|---|---|---|
| Name * | single-line text, 250 max, counter at > 200 | "Name is required"; on change regenerates slug if slug in auto mode |
| Short description | textarea 3 rows, 500 max, counter | — |
| Description | rich-text block editor (F25 shared component: paragraphs, H2–H4, lists, quote, table, image (asset picker), embed (YouTube/Vimeo), divider, inline bold/italic/link/code) | > 512 KB → "Description is too long"; paste from Word sanitized; "Generate with AI" button (✨) opens AI panel (§12.3.10) |

#### 12.3.2 Media card
- Grid of thumbnails (drag to reorder, keyboard reorder with Space then arrows); first gallery item labelled "Main".
- Add: **Upload** (drop zone; multiple files; progress per file; F09 upload session), **Add from library** (F09 asset picker modal: folders, search, multi-select), **Add from URL** (image URL or YouTube/Vimeo URL → video asset).
- Each tile: role badge if not gallery, variant count badge ("3 variants"), hover actions: Edit, Assign to variants, Remove.
- **Edit media drawer**: preview, Role (select with allowed roles for asset kind), Alt text (text 250, warning "Add alt text for accessibility and SEO" if empty and asset alt empty; shows inherited asset alt in placeholder), Caption, Hide from gallery toggle, Variants (checkbox list grouped by first selection axis with "Select all Red" shortcuts), translations link.
- Bulk select tiles (checkbox on hover) → Assign to variants…, Set role…, Remove.
- Validation: unsupported kind for role → inline error; > 250 media → "Products can have at most 250 media files"; processing assets show spinner; failed assets red border "File processing failed — re-upload".
- Empty state: drop zone "Drag images, videos or 3D models here, or browse".

#### 12.3.3 Attributes card(s)
- Rendered from `product_type_attribute` using the **F06 attribute field renderer** (see F06 §12 Attribute field renderer): one card per attribute group (group name as card title, group order from F06; ungrouped attributes in "Attributes" card), attributes in type sort order.
- Each row: label (attribute name, required asterisk, help text tooltip/inline), editor by input type, unit suffix, "inherited default" hint.
- Values are part of the product form and saved with it; what is shown in create mode, for single-variant types and on the variant page is in F06 §12.4.1 "In the product editor" (F06.15).
- Required attributes missing are shown with amber "Required to publish" helper (not red errors) while in Draft; red errors only after a failed publish attempt.
- The card is always shown. A product type without product attributes shows "This product type has no product attributes." with **Edit product type** (F06 §12.4.1).
- **Add attribute** in the card header (with `product_types:write` and `products:write`) assigns an attribute to the product type without leaving the product: F06 §12.4.1 "Add attribute".

#### 12.3.4 Variants card (multi-variant types)
Spreadsheet-like **datagrid** (F25 datagrid component):
- Toolbar: **Generate variants** (opens matrix generator, §12.4), **Add variant** (opens variant create page with prefilled selection editors), channel selector (which channel's price columns are shown; "All channels" shows a column group per channel), column picker, search within variants, "Bulk edit selected".
- Rows = variants (order = sort_order; drag handle to reorder; grouping toggle "Group by {first axis}" collapsible groups).
- Columns: drag handle · checkbox · thumbnail (first variant media) · **one column per selection attribute** (read-only chips with swatch; editable via cell editor = F06 selection value picker; changing a selection value re-validates uniqueness) · Name (placeholder shows generated name) · SKU · Price [channel] · Compare-at [channel] · Cost [channel] (permission) · Available (checkbox per channel = `is_available_for_purchase`) · Stock (total available; click opens stock popover with per-warehouse editable quantities if `inventory:adjust`) · GTIN · Weight · non-selection variant attributes with `available_in_grid` (F06) · Default (radio) · row menu (Open, Duplicate variant, Delete).
- Inline edit: double-click or Enter to edit cell; Tab/Shift+Tab to move; arrow keys navigate; Cmd/Ctrl+C/V copy-paste ranges (TSV from spreadsheets; paste validates each cell, invalid cells highlighted red with tooltip); fill-down handle (drag) for price/compare-at/available/weight; Esc cancels cell edit. Changes accumulate in the save bar ("12 cells changed") and are saved via `variant.bulk_update` + `variant_channel_listing.bulk_update` in one save; per-row errors displayed on rows; successful rows committed (error_policy reject_failed_rows) with summary toast.
- Cell validations: SKU duplicate (within grid or server) "SKU already used by {product} / {variant}"; price format/scale "Use at most 2 decimal places"; compare-at ≤ price → amber cell "Compare-at should be higher than price"; price below cost → amber "Below cost".
- Footer: "n variants · m purchasable in {channel}"; for > 100 variants virtualization & server-side pagination by 200.
- Create mode (product not yet saved): for types with selection attributes the card shows the **inline matrix builder** (step 1 + 2 of §12.4 embedded: value pickers per axis, SKU template, default prices) with a live preview list of combinations; the planned variants are sent inside `product.create`. Save is blocked with "Add at least one variant (choose values for {Color} and {Size})" while the plan is empty (BR-F07-02a).
- Edit mode: a product always has ≥ 1 variant, so the grid is never empty; when only one variant exists a hint row reads "Add more combinations with **Generate variants**".

#### 12.3.5 Pricing & inventory card (single-variant products, has_variants=false)
Shown instead of the variants card; edits the default variant:
| Field | Editor | Notes |
|---|---|---|
| Price per channel | table: Channel · Price (money input with currency suffix) · Compare-at · Cost (permission) · Available toggle; rows for channels where product is listed; "Add to channel" link scrolls to Availability card | Validation as grid |
| SKU | text 64, monospace | uniqueness checked on blur (debounced `variant.get` by sku) |
| GTIN / ISBN / MPN | text inputs with live checksum indicator (✓ green / ✗ "Invalid check digit, expected 7") | |
| Track inventory | toggle | |
| Stock | per warehouse quantities (F10 widget) | requires `inventory:adjust` else read-only |
| Weight | number + unit select (g/kg/lb/oz, store default) | |
| Dimensions | L × W × H + unit (mm/cm/in) | |
| Quantity limits | min / max / increment / max per customer number inputs | inline error per BR-F07-26 |
| Preorder | toggle → end date-time, ships on date, global threshold | |
| Variant attributes (non-selection) | F06 renderer | |
| Digital content (kind digital) | see §12.6 | |

#### 12.3.6 SEO card
- Collapsed summary shows the **Google snippet preview**: title (blue, truncated at ~580 px width / 60 chars with "…"), URL breadcrumb (`shop.example.com › products › classic-tee`), description (truncated 160 chars), optional rating stars line if rating exists. Toggle Desktop/Mobile preview; channel & locale pickers (uses storefront URL of channel).
- Expanded fields: **Slug** (text with prefix showing URL; lock icon "auto from name" toggle; on change for published product shows info "A 301 redirect from the old URL will be created"); **SEO title** (counter 70; placeholder = effective default; amber at > 60 "May be truncated in search results"); **SEO description** (textarea counter 300; amber > 160); **Keywords** (tag input ≤ 20); **Social image** (asset picker; default first image shown greyed); **Canonical URL** (text; validation absolute https); **Hide from search engines** (noindex toggle with warning); **Structured data** (read-only code viewer of generated JSON-LD for selected channel/locale + "Overrides" JSON editor with validation errors "Invalid JSON at line 3", "Cannot override @type"); **Search keywords** (tag input, internal search synonyms) and **Search boost** slider −10..10 (labelled "Internal search ranking").
- ✨ "Generate SEO" button fills title/description suggestions (preview, Accept/Discard per field).

#### 12.3.7 Metadata card
Two key/value editors (Public metadata, Private metadata): rows of Key (≤ 128) · Value (string or JSON toggle) · delete; "Add field"; validation per 01 §4 (max 100 keys, value ≤ 4 KB); app-namespaced keys (`app.<id>.…`) read-only with app badge.

#### Sidebar cards

#### 12.3.8 Channel availability card
- Header "Availability" + **Manage channels** button (modal with checkbox list of all channels the user may access; unchecking a channel with priced variants warns "Removing PL – PLN deletes prices for 6 variants").
- One collapsible row per listed channel: channel name & currency; computed state badge (Available, Scheduled · 10 Dec 08:00, Coming soon, Hidden, Expired); expanded:
  - **Published** radio: Visible / Hidden; when Visible: "Publish on" (radio Now / Date-time picker in store timezone, shown also in UTC tooltip); "Unpublish on" (optional date-time).
  - **Available for purchase** radio: Available now / Available from date-time / Not available ("Coming soon").
  - **Show in product listings** checkbox (help: "When off, the product is only reachable by direct link").
  - Variant purchasability summary: "5 of 6 variants purchasable" with link to the variants grid filtered by channel issues.
  - Price range in this channel (read-only).
- Validation: unpublish before publish → "Unpublish date must be after the publish date"; publishing with gate failures → inline list.
- Without `products:publish`: controls disabled with tooltip "You don't have permission to publish products".
- Channel-restricted users see only their channels; footer "+2 channels you can't access".

#### 12.3.9 Organization card
| Field | Editor | Notes |
|---|---|---|
| Product type | read-only link + "Change…" (opens change-type wizard §12.5) | |
| Primary category | tree-select (F08) with search, shows path; "Required to publish" helper if store setting | |
| Additional categories | multi tree-select (≤ 20), chips with paths | duplicates of primary removed |
| Collections | multi-select of manual collections (chips); smart collections the product currently belongs to are listed read-only below ("Also in: Summer Sale (smart)") with tooltip "Membership is rule-based" | |
| Brand | searchable select + "Create brand" inline (requires `brands:write`) | |
| Tags | tag input with autocomplete; Enter creates new tag (requires `tags:write`) | ≤ 50 |
| Tax class | select (F12) with "Inherit from product type ({name})" default option | |
| Gift card: Physical card | toggle (kind gift_card only) | |

#### 12.3.10 AI assistant panel
- Opened by ✨ buttons; right-side drawer: fields checkboxes (Description, Short description, SEO title, SEO description, Search keywords, Media alt texts), locales multi-select (enabled locales), tone select, length select, extra instructions textarea, "Use attributes" checkbox (default on), keywords input.
- **Generate** → streaming suggestions per field per locale shown as diff vs current; per-suggestion **Accept** / **Discard** / **Regenerate**; accepted values fill the form (not saved until Save). Error state: "AI generation is unavailable right now. Try again later." Plan-gated state: upsell message.

#### 12.3.11 Other sidebar items
- **Inventory summary** card: total available per channel, warehouses count, link to F10 stock page; low/out-of-stock warnings.
- **Translations** card: list of enabled locales with status (Missing / Outdated / Up to date) and link to translation editor (F05 side-by-side editor scoped to this product).
- **Rating** card (if reviews): ★ avg, count, link to F14 reviews filtered.
- **Relations** card (F11): count + link.
- **History** card: last 10 audit entries (F02) "Anna changed price in PL – PLN · 2 h ago", link "View full history".

### 12.4 Variant matrix generator modal

Full-screen modal, 3 steps with stepper:

1. **Choose values** — one section per selection attribute (in type order): attribute name, input type; value picker:
   - dropdown/swatch: multi-select chips listing existing values (swatch chips show colour/image), search, "Select all"; "+ New value" inline (name, and for swatch: colour picker hex / image picker) if permitted.
   - boolean: checkboxes Yes / No.
   - numeric: tag input of numbers with unit suffix (validates per F06 numeric rules).
   - Live counter: "2 colors × 3 sizes = 6 combinations (2 already exist)". Limit message if > 2 000 total or > 500 in one run ("Generate at most 500 at once; you can run the generator again").
2. **Defaults** — SKU template input with token helper menu (insert {product_slug}, {color}, {size}, {seq:3}…) and live example ("CLASSIC-TEE-RED-S"), case select; name template (optional, default from type); prices per channel (rows for listed channels + "Add channel" which will create the product listing unpublished): price, compare-at, cost; track inventory toggle; initial stock per warehouse (permission-gated); weight; non-selection variant attributes defaults (F06 renderer).
3. **Review** — table of all combinations: status icon (New / Exists — skipped / Error), selection values, SKU (editable inline), name, price per channel; filter tabs All / New / Skipped / Errors; uncheck rows to exclude. Errors e.g. "SKU already used by Polo Shirt / Red / M". Footer: **Back**, **Create 4 variants** (disabled while errors in checked rows).
- Uses `product.variants_generate` with `dry_run=true` for step 3 and actual call on confirm. > 100 → progress view (bulk operation polling) "Creating variants… 140/400", closable (continues in background; notification on completion).

### 12.5 Change product type wizard

1. Select new type (picker as in create; incompatible kinds disabled with reason).
2. **Impact review** (from dry run): sections "Attributes kept" (green), "Attribute values that will be deleted" (red list with sample values and count), "New required attributes" (amber), "Variant selection" (table of variants × new selection attributes; for missing values a value picker per cell, with "Apply to all" helper; collisions highlighted), "Other changes" (shipping required off, tax class change, digital content removal).
3. Confirm checkbox "I understand that n attribute values will be permanently deleted" → **Change type**.

### 12.6 Variant detail page

Route `/products/{id}/variants/{variant_id}`; layout: left column narrow **variant navigator** (list of sibling variants with thumbnail, name, SKU, status dot (purchasable in current channel), search; "+ Add variant"), main + sidebar.

Header: breadcrumb "Products › Classic Tee › Red / M"; variant display name; badges (Default, Preorder, Digital); actions Save, overflow (Set as default, Duplicate variant, Delete — disabled with tooltip "A product must have at least one variant" when last).

Main cards:
1. **Selection attributes** (has_variants): F06 renderer in "selection mode" (single value pickers; on change validates uniqueness live "Another variant already has Red / M").
2. **General**: Name (placeholder shows generated name "Red / M"), SKU, GTIN (live checksum), ISBN, MPN, External reference.
3. **Variant attributes** (non-selection): F06 renderer grouped.
4. **Media**: grid of product media with checkboxes; selected ones (ordered by drag) form the variant gallery; "Use product gallery" when none selected (info text).
5. **Pricing**: table per listed channel: Price, Compare-at, Cost, margin %, Available for purchase toggle, Prior price (read-only, with info icon "Lowest price in the 30 days before the current reduction (EU Omnibus)"; "Override" link → input with warning), Discounted price (read-only, with promotion name link to F13), purchasability status with reason ("Not purchasable: product not published in this channel"). Gift card custom-amount variant shows Min/Max amount columns.
6. **Inventory**: Track inventory toggle; stock per warehouse table (F10 component: warehouse, on hand (editable), allocated, reserved, available); quantity limits fields; preorder section (toggle, end at, ships on, global threshold, per-channel thresholds table).
7. **Shipping**: weight, dimensions, "Requires shipping" (tri-state: Inherit (Yes) / No — only for kinds allowing).
8. **Digital content** (kind digital): file picker (private asset upload) or external URL; "Use store defaults" toggle (shows defaults "5 downloads · 30 days · automatic fulfillment"); when off: max downloads (number or "Unlimited" checkbox), link valid days (number or "Never expires"), automatic fulfillment toggle; license text.
9. **Metadata**.

Sidebar: Channel availability summary for this variant (per channel: purchasable ✓/✗ with reason), Translations status, History.

### 12.7 Product list → quick edit drawer
From list row menu "Quick edit": drawer with name, status, primary category, brand, tags, prices per channel for single-variant products — saves via `product.update`/`variant_channel_listings.update`.

### 12.8 Gift card product specifics (UI)
- Variants grid shows "Face value" header instead of "Price"; compare-at and cost columns hidden; custom-amount variant row shows "Custom amount (20.00 – 1 000.00 PLN)" and min/max editable per channel.
- Info banner: "Gift cards are issued automatically when the order line is fulfilled. Promotions do not apply to gift cards."

### 12.9 Service & digital specifics (UI)
- Shipping fields hidden for service and digital; inventory card default "Track inventory: off".
- Digital product with a purchasable variant missing content shows red banner "Upload the file buyers will download before selling this variant."

### 12.10 Validation message catalogue (dashboard copy)

| Code | Message |
|---|---|
| `REQUIRED` name | "Enter a product name." |
| `UNIQUE` slug | "This URL is already used by “{other}”. Choose a different slug." |
| `UNIQUE` sku | "SKU {sku} is already used by {product} / {variant}." |
| `INVALID_GTIN` | "This barcode is not valid. Check digit should be {expected}." |
| `INVALID_ISBN` | "This ISBN is not valid." |
| `REQUIRED_ATTRIBUTES_MISSING` | "Fill in required attributes before publishing: {list}." |
| `PRIMARY_CATEGORY_REQUIRED` | "Choose a primary category before publishing." |
| `DUPLICATE_VARIANT_COMBINATION` | "A variant with {Red / M} already exists." |
| `VARIANT_SELECTION_INCOMPLETE` | "Choose a {Size} for this variant." |
| `CURRENCY_MISMATCH` | "Prices in {channel} must be in {currency}." |
| `INVALID_QUANTITY_LIMITS` | "Minimum quantity must be a multiple of the increment ({n})." / "Maximum must be at least the minimum." |
| `COMPARE_AT_NOT_HIGHER` (warn) | "Compare-at price should be higher than the price, otherwise it won't be shown." |
| `OMNIBUS_COMPARE_AT_ABOVE_PRIOR` (warn) | "EU rules: the reference price for a reduction should be the lowest price in the last 30 days ({prior}). Your compare-at price is higher." |
| `PRICE_BELOW_COST` (warn) | "Price is below cost." |
| `LAST_VARIANT` | "A product must have at least one variant. Delete the product instead." |
| `DIGITAL_CONTENT_MISSING` | "Add a downloadable file before making this variant available." |
| `CUSTOM_AMOUNT_BOUNDS_REQUIRED` | "Set minimum and maximum amounts for {channel}." |
| `MEDIA_LIMIT_EXCEEDED` | "Products can have at most 250 media files." |
| `CONFLICT` | "Someone else changed this product. Reload to see their changes (your edits are kept in the form)." |

### 12.11 Accessibility & responsiveness
- All editors keyboard operable; datagrid implements ARIA grid pattern; drag-reorder has keyboard alternative and live-region announcements ("Moved Red / M to position 3").
- Mobile (< 768 px): list shows Name, Status, Price; editor single column; variants grid replaced by a list with per-variant edit pages.

---

## 13. Edge cases & failure modes

| # | Case | Behaviour |
|---|---|---|
| EC-01 | Two users edit the same product concurrently | `expected_version` mismatch → `CONFLICT`; dashboard keeps local edits, shows diff banner with "Reload and re-apply" (field-level merge for untouched fields). Variants grid saves per row versions so concurrent edits of different variants don't conflict. |
| EC-02 | Selection attribute value deleted in F06 while variants use it | F06 blocks deletion of values used as selection values unless `force` with replacement value (F06 rule); F07 recomputes signatures on `attribute.values_merged`. |
| EC-03 | Product type gains a new selection attribute | F06 blocks adding a selection attribute to a type with existing products unless a default value is supplied; F07 assigns it to all variants and recomputes signatures (collision impossible because the new axis value is equal for all — signatures stay unique). |
| EC-04 | Product type `has_variants` flipped true→false | F06 rejects when any product of the type has > 1 variant (reports counts). |
| EC-05 | Scheduled publish time passes while the scheduler is down | On recovery the scheduler processes all overdue rows; events carry the actual transition time in `occurred_at` and the scheduled time in `data.scheduled_for`. |
| EC-06 | `published_at` set in the past for a new listing | Visible immediately; `first_published_at` = now (not the past date). |
| EC-07 | Price set with too many decimals (`19.999` PLN) | `INVALID` — never auto-rounded. Imports (F23) can opt into rounding HALF_UP with a warning per row. |
| EC-08 | Channel deleted | Listings cascade; F07 emits `product.unpublished` for visible products before cascade (F05 calls F07 hook first). |
| EC-09 | Product deleted while in open checkouts | F15 marks lines unavailable on next recalculation (BR-F07-52). Orders unaffected (snapshots). |
| EC-10 | Restore after slug reuse | Suffix + warning `SLUG_SUFFIXED` (BR-F07-49). |
| EC-11 | Asset referenced by product media is soft-deleted in F09 | F09 prevents hard delete while `asset_usage` exists; soft-deleted assets render as "missing" placeholder in dashboard; storefront omits the media item. |
| EC-12 | Variant media references media later removed from product | Cascade removes variant_media; variant falls back to product gallery. |
| EC-13 | Discounted price cache stale after base price drop below promo price | BR-F07-36 clamp: discounted cleared if ≥ new price until F13 recomputes. |
| EC-14 | Omnibus with no history (new product launched on sale) | `prior_price = NULL`; storefront shows no prior price; dashboard warning "No price history in the last 30 days — EU rules may not allow announcing a reduction". |
| EC-15 | Price raised then lowered within 30 days ("fake discount") | Prior price = min of the 30-day window, which includes the original lower price, so the displayed reduction is honest. |
| EC-16 | Gift card custom amount with currency scale mismatch | F15 rejects (`INVALID`); F07 bounds validated on save for scale. |
| EC-17 | Matrix generator run concurrently by two users | Product row locked `FOR UPDATE` during generation; second run re-plans and skips now-existing combinations. |
| EC-18 | Generated SKU collides with a soft-deleted variant's SKU | Allowed (unique index partial on deleted_at IS NULL); restoring the deleted variant later suffixes its SKU. |
| EC-19 | Duplicate GTIN across products | Warning only (BR-F07-24); F22 feed exports (F24) flag duplicates. |
| EC-20 | Download token leaked | Links are per order line, count- and time-limited; staff can revoke/reissue; IP logged; rate limit per IP 30/min, per link 10/min. |
| EC-21 | Digital asset replaced after purchase | Links resolve content at download time ⇒ buyers get the new file (desired for corrections). Removal of content ⇒ 410. |
| EC-22 | Very large description paste | 512 KB limit; dashboard warns at 400 KB. |
| EC-23 | Channel-restricted user saves product that has listings in hidden channels | Server ignores listing payloads for hidden channels only if absent; explicit payloads for hidden channels → `PERMISSION_DENIED`. |
| EC-24 | Bulk publish of 10 000 products | Runs as F23 bulk operation in batches of 200; events emitted per product; search reindex coalesced. |
| EC-25 | Product type change on an active product making required attrs missing | Product moved to `draft`, warning `STATUS_REVERTED_TO_DRAFT`, `product.unpublished` emitted for visible channels. |
| EC-26 | `available_for_purchase_at` set but `is_published=false` | Not purchasable (visibility first). |
| EC-27 | Variant `max_quantity_per_order` < `min` after edit | `INVALID_QUANTITY_LIMITS`. |
| EC-28 | Purge job finds variants referenced by order lines | Allowed: F18 FK `ON DELETE SET NULL`; order lines keep snapshots. Stock rows are deleted by F10 internal op first; stock movements retained (ledger). |
| EC-29 | AI generation returns content in wrong language or exceeding limits | Server validates length limits and truncates at word boundary with warning; language detection mismatch flagged `LANGUAGE_MISMATCH` warning on the suggestion. |
| EC-30 | Import sets `prior_price_override` for migration of history | Allowed; override expires automatically when the reduction period ends (cleared with `reduction_started_at`). |

---

## 14. Non-functional

### 14.1 Limits (defaults; F03 plan overrides)

| Limit | Value |
|---|---|
| Products per environment | Free 1 000 · Starter 10 000 · Growth 100 000 · Scale 1 000 000 · Enterprise custom |
| Variants per product | 2 000 |
| Variants per `product.create` call | 100 (more → generator/bulk op) |
| Media per product / per variant | 250 / 50 |
| Description size | 512 KB serialized, 1 000 blocks |
| Channel listings per product | = channels in environment (max 100, F05) |
| Bulk sync items | 100; async bulk ≤ 100 000 per job |
| Price history retention | 400 days |
| Trash retention | 30 days |
| Download link rate limit | 30 req/min/IP, 10/min/link |
| AI content generations | plan-dependent (e.g. Growth 2 000/month), 10/min per user |

### 14.2 Performance targets

| Operation | Target (p95) |
|---|---|
| Storefront `product.get` (cached) | < 80 ms; uncached < 200 ms |
| Storefront `products.list` 24 items with filters (search index) | < 150 ms |
| Admin `product.get` with 100 variants | < 300 ms |
| Admin `product.list` 50 rows | < 300 ms |
| `product.create` with 50 variants × 3 channels | < 1.5 s |
| `variant.bulk_update` 100 rows | < 2 s |
| Matrix generation 500 variants (async) | < 60 s end-to-end |
| Visibility scheduler accuracy | ≤ 90 s (p99) |
| Discounted price propagation after F13 write | ≤ 60 s to storefront (cache invalidation) |
| Price-drop event emission after price change | same transaction (outbox) |

### 14.3 Caching
- Storefront product responses cached per (product, channel, locale) with surrogate keys `prd:<id>`, `var:<id>`, `chn:<id>`, `cat:<id>`, `brd:<id>`, `ast:<id>`; purged on corresponding events. Prices never cached longer than the next scheduled transition (promotion end, publish/unpublish).
- `quantity_available` excluded from long-lived cache (short TTL 15 s, or fetched via `product.availability`).

### 14.4 Security & privacy
- `cost_amount`, `private_metadata`, digital asset URLs never exposed on storefront; webhooks exclude cost unless subscriber has `products:read_cost`.
- Download tokens: 256-bit random, stored hashed; URLs single-purpose; signed asset URL TTL 5 min.
- Rich text sanitized server-side (allow-listed block types, links `http(s)`/`mailto` only, no script/iframe except allow-listed embeds).
- Audit log (F02) records every mutation with before/after for scalar fields incl. price changes.

### 14.5 Data lifecycle
- Soft delete 30 days → purge (BR-F07-50). Environment clone (F02) copies products, variants, listings, media rows (assets by reference per F09 clone policy), translations, digital content definitions; never download links or price history (history restarts at clone time with a seed row per vcl, `source=system`).

### 14.6 Observability
- Metrics: products count by status, publish gate failures by code, scheduler lag, discounted-price propagation lag, Omnibus computations, download counts, AI generation latency/errors.

---

## 15. Acceptance criteria

- **AC-F07-01** Given a product type "Apparel" (has_variants=true, selection attributes Color, Size), When `product.create` is called with 2 variants (Red/S, Red/M) and a PL listing, Then the product, 2 variants with distinct `selection_signature`, F06 assignments, pcl and vcl rows are created in one transaction and `product.created` + 2× `variant.created` are emitted.
- **AC-F07-02** Given the type above, When `product.create` is called without variants, Then it fails with `VARIANTS_REQUIRED` and nothing is persisted.
- **AC-F07-03** Given a type with has_variants=false, When a product is created without variants, Then exactly one default variant exists and `product.default_variant_id` points to it; When `variant.create` is called for it, Then `PRODUCT_TYPE_HAS_NO_VARIANTS`.
- **AC-F07-04** Given a product with variants Red/S and Red/M, When a variant with Red/M is created, Then `DUPLICATE_VARIANT_COMBINATION` is returned.
- **AC-F07-05** Given any variant input containing nested `variants`, Then the API rejects it with `INVALID` at `variants[i].variants`.
- **AC-F07-06** Given a draft product missing required attribute "Material", When it is saved, Then the save succeeds; When `product.activate` is called, Then `REQUIRED_ATTRIBUTES_MISSING` lists `material`.
- **AC-F07-07** Given an active product with a PL listing `is_published=true, published_at = now+1h`, When the scheduler passes that time, Then `is_visible_cached` becomes true within 90 s and exactly one `product.published` (channel PL, cause schedule) is emitted.
- **AC-F07-08** Given a visible product with `unpublish_at` reached, Then `product.unpublished` (cause schedule) is emitted and the storefront `product.get` returns `NOT_FOUND`.
- **AC-F07-09** Given a visible product with `available_for_purchase_at = NULL`, When the storefront requests it, Then it is returned with `availability = coming_soon` and every variant `purchasable=false, reason=not_yet_available`.
- **AC-F07-10** Given a variant listing with `price_amount = NULL`, Then the variant is not purchasable (`no_price`) and is excluded from product price caches.
- **AC-F07-11** Given channel PL with currency PLN, When a vcl is written with currency EUR, Then `CURRENCY_MISMATCH`.
- **AC-F07-12** Given a PLN listing, When price "19.999" is written, Then `INVALID` at `channel_listings[0].price`.
- **AC-F07-13** Given a user without `products:read_cost`, When reading a variant, Then `cost` is absent from the response; When writing `cost`, Then `PERMISSION_DENIED`.
- **AC-F07-14** Given price 100.00 for 40 days, then 120.00 for 10 days, When F13 sets discounted price 90.00, Then `reduction_started_at` = now, `prior_price_amount` = 100.00, storefront `prior_price` = 100.00, and `variant.price_changed` with `old_effective_price=120.00`, `new_effective_price=90.00`, `cause=promotion` is emitted.
- **AC-F07-15** Given a reduced variant, When the discounted price is lowered further, Then `reduction_started_at` and `prior_price_amount` stay unchanged.
- **AC-F07-16** Given the promotion ends (discounted → NULL) and no compare-at, Then `reduction_started_at` and `prior_price_amount` are cleared.
- **AC-F07-17** Given `price_amount` lowered from 100 to 80 while discounted price is 85, Then in the same transaction `discounted_price_amount` becomes NULL and `catalog.pricing_dirty` is emitted for F13.
- **AC-F07-18** Given every price write, Then a `variant_price_history` row is inserted and the previous row of the same kind gets `valid_to` set.
- **AC-F07-19** Given a GTIN "5901234123458" (wrong check digit), Then `INVALID_GTIN` with `details.expected_check_digit = 7`.
- **AC-F07-20** Given ISBN-10 "0-306-40615-2", Then it is accepted, stored as "0306406152", and `isbn13` = "9780306406157".
- **AC-F07-21** Given the matrix generator with Color {Red, Navy} × Size {S, M, L} on a product already having Red/S, with `skip_existing=true, dry_run=true`, Then the plan contains 5 `create` and 1 `skip_existing` rows and nothing is written.
- **AC-F07-22** Given SKU template `{product_slug}-{color}-{size}` for product `classic-tee`, Then the generated SKU for Navy/L is `CLASSIC-TEE-NAVY-L`.
- **AC-F07-23** Given a generator run creating 150 variants, Then an F23 `bulk_operation` is created and its id returned; on completion 150 `variant.created` events exist.
- **AC-F07-24** Given a generated SKU that already exists, Then the plan row has `error = SKU_CONFLICT` and the non-dry run fails unless the row is excluded.
- **AC-F07-25** Given a product with 2 variants, When the default variant is deleted, Then the other variant becomes default; When the last variant is deleted, Then `LAST_VARIANT`.
- **AC-F07-26** Given `product.delete`, Then product and variants have `deleted_at`, `product.unpublished` is emitted for visible channels and `product.deleted` once; the slug becomes reusable immediately.
- **AC-F07-27** Given a product deleted 10 days ago whose slug was reused, When restored, Then status is `draft`, slug has suffix `-restored`, and warning `SLUG_SUFFIXED` is returned.
- **AC-F07-28** Given a product deleted 31 days ago, Then the purge job hard-deletes it and `order_line.variant_id` of related order lines becomes NULL while snapshots remain.
- **AC-F07-29** Given `product.duplicate` with defaults, Then the copy is `draft`, has new slug, variants with cleared SKUs and no barcodes, same media assets, unpublished listings with same prices, and `product.created.data.duplicated_from` = source id.
- **AC-F07-30** Given change type from "Apparel" to "Footwear" where attribute "Fit" is not in Footwear, When `dry_run=true`, Then impact lists Fit values to delete; When applied without `confirm`, Then `CONFIRMATION_REQUIRED`; with `confirm=true` values are deleted and `product.type_changed` emitted.
- **AC-F07-31** Given a gift_card → standard type change, Then `PRODUCT_KIND_CHANGE_NOT_ALLOWED`.
- **AC-F07-32** Given a digital variant without digital_content, When made available in a channel where the product is visible, Then `DIGITAL_CONTENT_MISSING`.
- **AC-F07-33** Given a paid order with a digital line and automatic fulfillment, When F18 creates the fulfillment, Then a download link (status active, max_downloads=5, expires in 30 days per defaults) is created and `digital_download.link_created` emitted; the 5th download sets status `exhausted` and the 6th request returns 410.
- **AC-F07-34** Given a gift-card custom-amount variant without bounds in PL, Then it is not purchasable (`custom_amount_bounds_missing`) and making it available returns `CUSTOM_AMOUNT_BOUNDS_REQUIRED`.
- **AC-F07-35** Given a service product type, When a variant sets `is_shipping_required=true`, Then `INVALID`.
- **AC-F07-36** Given variant media referencing another product's media, Then `MEDIA_NOT_IN_PRODUCT`.
- **AC-F07-37** Given a published product whose slug changes, Then F21 `url_redirect` 301 rows are created from old URL(s) to the new one.
- **AC-F07-38** Given storefront `product.get` for a multi-variant product, Then `structured_data` is a `ProductGroup` with `variesBy` for each selection attribute and one `hasVariant` Product with `Offer` per purchasable variant in the channel.
- **AC-F07-39** Given a channel-restricted user (PL only), When updating a DE listing, Then `PERMISSION_DENIED` at `channel_listings[i].channel`.
- **AC-F07-40** Given quantity limits min 2, increment 3, Then `INVALID_QUANTITY_LIMITS`.
- **AC-F07-41** Given admin list filter `categories {ids:[Men], include_descendants:true}`, Then products whose primary or additional category is Men or any descendant are returned.
- **AC-F07-42** Given the storefront list in channel PL, Then only products with `is_visible_cached=true` and `visible_in_listings=true` are returned, never drafts/archived/deleted.
- **AC-F07-43** Given `product.generate_content` for fields description+seo_title in en and de, Then suggestions are returned and the product is unchanged until `product.update`.
- **AC-F07-44** Given `product.bulk_update` with `adjust_price percent -10 rounding x.99` on 3 products in PL, Then each vcl price is reduced and rounded to .99, price history rows written with `source=bulk`, `variant.price_changed` emitted per changed vcl.
- **AC-F07-45** Given compare-at ≤ price, Then the save succeeds with warning `COMPARE_AT_NOT_HIGHER` and storefront `compare_at` is null.
- **AC-F07-46** Given webhook subscriber without `products:read_cost`, Then `variant.updated` payloads omit cost.

---

## 16. Build slices

| Slice | Scope | Depends on | Deliverables / done when |
|---|---|---|---|
| **F07.1** Product & variant core | Tables `product`, `product_variant` (+ translations tables created empty), CRUD ops `product.create/get/update/delete(soft)/restore`, `variant.create/get/update/delete`, default variant rules, BR-F07-01…09, slugs, SKU/GTIN/ISBN validation, identifiers, quantity limits, weight/dimensions, `ext:` lookup, events `product.*`/`variant.*` (created/updated/deleted) | F04 core, F05, F06.1–F06.3 (types, attributes, assignment service) | AC-01…05, 19, 20, 25, 26, 40 |
| **F07.2** Attribute integration & publish gate | Wire F06 assignment service in product/variant inputs, selection signature, status lifecycle (activate/archive), publish gate incl. primary category/digital/bundle hooks | F07.1, F06 assignment & renderer contract | AC-06, 04 |

> **F07.2 build note.** F06.6 (the assignment service) is not built yet, so F07 builds against the `AttributeAssignments` port (`set`, `missingRequired` = F06 §8.5, `selection` = the values behind F06 §8.3) and ships a stub: it stores no values, so every required attribute counts as missing, a type with selection attributes cannot get variants yet, and `attributes` input is refused with `INVALID` (`attribute_assignment_unavailable`). F07 stores `selection_signature` and enforces `VARIANT_SELECTION_INCOMPLETE` / `DUPLICATE_VARIANT_COMBINATION` itself from the port. The digital-content and bundle checks of the gate (`PublishChecks`) are no-ops until F11 and the digital module exist.

> **F07.3 build note.** Operation names follow the registry's `<resource>.<verb>` rule: `product.update_channel_listings` and `variant.update_channel_listings`. Scheduled visibility (`available_for_purchase_at`, `published_at`, `unpublish_at`) is applied by `productVisibilityScheduler().tick()` (cross-env reason `product_visibility_schedule`); the worker has no job registry yet, so a maintenance tick must call it. Channel restriction (BR-F07-18) goes through the `ChannelAccess` port; the default reads `api_key.channel_ids`, staff-role channel scope (F02) is not wired. Category, brand and tax class on the product are plain uuid columns without a foreign key until F08/F12 exist. Events never carry `cost`.

> **F07.4 build note.** `variant_price_history` is partitioned monthly by `valid_from` (migration 0036, `create_variant_price_history_partition`; the worker keeps twelve months ahead and the migration creates the 14 months back). `ix_vph_effective` has `effective_amount` and `valid_to` as key columns, not `INCLUDE` (Drizzle cannot express it). The Omnibus look-back (§8.6) reads the effective-price timeline from the history rows of every kind: an effective amount holds until the next row of any kind, because the per-kind `valid_to` of a compare-at row does not say how long that effective price lasted. A promotion price cleared because the base price dropped is recorded with `source = system`. Removing a variant or product listing records the ended prices (amount NULL) and emits `variant.price_changed`. `variant_channel_listing.set_discounted_prices` is the service `productPricing().setDiscountedPrices(context, rows)` (apps/api `products/pricing.ts`): raw uuids, at most 1 000 rows, run inside the caller's scope. The admin listing shows `prior_price` and `reduction_started_at`; the storefront rule (omnibus mode, gift cards) lands with the storefront slices. `discounted_price` in a public input is `READ_ONLY_FIELD`. `catalog.pricing_dirty` is not webhook-subscribable.

> **F07.5 build note.** Operation names follow `<resource>.<verb>`: `product.add_media`, `product.update_media` (with `media` = the `pmd_` id), `product.remove_media`, `product.reorder_media`, `variant.set_media`; they return the product (or variant) with `media` and `thumbnail`. `product.add_media` takes assets of the library by id only: creating an asset from `upload_url` or `external_video_url` is F09's upload flow, so `assets:write` does not apply here. Roles map to F09 asset kinds as: gallery = image, video, external_video, model_3d; hero = image, video, external_video; video = video, external_video; size_chart = image, document. Asset facts come from `lookupAssetFacts` (F09; it now also returns `status`). `asset_usage` (F09.5) is not built: F07 reports the full set of assets of a product through the `AssetUsages` port after every media change and the default does nothing. A thumbnail is an asset id: the `thumbnail` role, else the first gallery image, never a trashed asset (EC-11: the media shows `is_asset_missing`). `variant.set_media` emits `variant.updated` with `changes.media`; `product.media.updated` carries the media ids in order.
> **F07.8 build note.** `product.variants_generate` validates the axes against the type's selection attributes (`AXES_MUST_COVER_SELECTION_ATTRIBUTES`, with `missing`/`extra`), builds the Cartesian plan in axis order and reports skipped combinations. `exclude` entries are combination keys (the value slugs of the axes in axis order joined by `/`, for example `red/m`) or SKUs. SKU templates use `{product_slug}`, `{product_name}`, `{product_extref}`, `{product_code}`, `{brand}` (empty until F08 brands exist), `{type}`, `{seq}`, `{seq:N}`, `{random:N}`, `{<attribute_slug>}`, `{attr:...}`, `{attr_code:...}` with the modifiers `|upper`, `|lower`, `|trunc:N`; the result is limited to 64 characters (`INVALID_TEMPLATE` otherwise). A name template is stored on the variant only when given. New values are created through the F06.6 port (`resolveAxis` with `create: true`, needs `attributes:write`). A run that creates more than 100 variants is handed to the F23 `BulkOperationQueue` port (job kind `variant_generate`); the default `UnavailableBulkOperations` refuses it. Initial stock goes through the F10 `StockWriter` port (default `UnavailableStock`). One `product.updated` is emitted for the whole run (`variants_count`) plus `variant.created` per variant. The price ledger `source` is `bulk` (`updateVariantListings` gained a `source` option).
> **F07.9 build note.** New ports: F06.6 `AttributeAssignments` gained `held`, `remove`, `copy`, `clear`; F23 `BulkOperationQueue` (job kinds `variant_generate`, `product_duplicate`, `product_bulk_update`); F10 `StockWriter`. `product.duplicate` copies a draft with a new slug, cleared SKUs (`sku_strategy` clear, suffix or template), no barcodes unless asked, unpublished listings with prices, media, variant media and translations, and, through F08's operations (port `CatalogMemberships`), the additional categories, tags and manual collections of the source; `stock: true` needs `inventory:adjust` and creates, through F10 `stock.list`/`stock.create`, a stock row with quantity 0 for each copied variant in every warehouse that stocks its source; digital content and relations are not copied (F07.11, F07.18). `product.created` carries `duplicated_from`. A copy of more than 100 variants goes to the queue. `product.change_type` defaults to `dry_run`, returns the impact and a `warnings` array (contract refinement), needs `confirm` when values would be lost (409 `CONFIRMATION_REQUIRED` with the impact in `details`), follows the kind matrix of BR-F07-47 and may revert an active product to draft (`STATUS_REVERTED_TO_DRAFT`); it emits `product.type_changed`. `product.purge` requires a soft-deleted product and `settings:write` (the store-admin proxy), clears assignments and asset usage and emits `product.purged`. The bulk operations run each item in a savepoint with the three error policies; `dry_run` rolls every item back; `filter` or `catalog_filter` selections and more than 100 items go to the queue. `product.bulk_update` supports `set`, `set_attribute`, `channel_listing`, `adjust_price`, and `add`/`remove` on `tag_ids`, `additional_category_ids` and `collection_ids` (manual collections), which call F08's `tag.bulk_assign`/`bulk_unassign`, `category.assign_products`/`unassign_products` (mode `additional`) and `collection.add_products`/`remove_products` per product and need F08's write permission (`tags:write`, `categories:write`, `collections:write`; PERMISSION_DENIED per item otherwise). Adding a membership the product holds, or its primary category, is skipped silently (BR-F07-46); a limit (`TOO_MANY_TAGS`, `TOO_MANY_CATEGORIES`) or a smart collection (`COLLECTION_KIND_MISMATCH`) fails the item with `field` = `operations[i].value`. F08 emits `product.updated` with `tag_ids`, `additional_category_ids` or `manual_collection_ids`. The F10 `StockWriter` port is now served by `stock.create` (initial stock of generated variants too). A converted-product case is not handled.

> **F07.11 build note.** `digital_content` and `digital_download_link` live in `packages/db/src/schema/digital.ts` (the link references F18 `order_line`, and `orders.ts` already imports `products.ts`). Operations: `digital_content.get`/`set`/`remove` (`GET`/`PUT`/`DELETE /digital-content/{variant}`), `digital_download_link.list`/`reissue`/`revoke`. `digital_content.get` is a contract addition. `digital_content.set` takes either `asset` or an https `external_url`, and answers `effective` (the store defaults from `store_settings.catalog_settings.digital_*`, or the own values). `remove` with `force` revokes the active links and deletes the links with the content, because the content is ON DELETE RESTRICT. The public download is the Storefront operation `digital_download.resolve` (`POST /storefront/api/digital-download/resolve`, token in the body, never in a URL). The storefront's `/downloads/{token}` page calls it and redirects to the answered URL. A private asset is signed by F09 `asset.signed_url` for 5 minutes as an attachment. Expired, exhausted and revoked links answer `GONE` (410) with `details.status`. The publish gate's `digitalContentMissing` is now served by `DigitalPublishChecks`. F18 issues a link when a fulfillment holding digital lines enters `fulfilled` (BR-F18-44, port `OrderDigitalLinks`) and records `digital_links_issued`. Automatic fulfillment on payment arrived with F18.7. **Not built yet:** revoking links on a full refund (`revoke_for_order_line`, F18.9); `notify_customer` on reissue (F19 template); the gift-card issuing on fulfillment (F13, parked). AC-F07-34 and AC-F07-35 were already enforced by the listing and variant writers.

> **Open-amount gift cards at checkout (F13.13, §28 of F13).** The checkout catalog (`products/checkout-catalog.ts`, F15's `CheckoutCatalog` port) no longer answers `kind_not_supported` for an open-amount variant: such a variant is purchasable on the usual BR-F07-15 terms when its listing has `open_amount_min` and `open_amount_max`, else `custom_amount_bounds_missing` (AC-F07-34, the reason the storefront listing already gives). Each `CheckoutVariant` now also carries `isOpenAmount`, `openAmountMin` and `openAmountMax` (the listing bounds, null for other variants). Nothing else changes for other variants.

> **F07.15 build note.** The product editor's overflow menu has **Duplicate…** and **Change product type…** (with `products:write`). The duplicate modal asks for the name, the SKU strategy (leave empty, `-COPY` suffix, template) and what to copy: every §8.9 option with its default except `digital_content` and `relations` (not built), `stock` shown only with `inventory:adjust`; a copy handed to a bulk operation says so instead of opening. The change-type wizard (§12.5) is three steps: (1) the product types, where the current type, kinds BR-F07-47 forbids and types without variants for a product with more than one are disabled with the reason; (2) the dry-run impact (kept, values to delete, new required, variant selection table with a value picker per missing cell, an "Apply to all" picker per attribute when more than one cell is missing, collisions highlighted, other changes), re-run after every mapping change, **Next** disabled while a value is missing or a collision remains; (3) the confirmation checkbox (when values or digital content are deleted), then `confirm=true`. `selection_value_mapping` is always sent per variant. A `STATUS_REVERTED_TO_DRAFT` warning is shown on the editor after the change.

> **F07.6 build note.** `product.list` and `variant.list` are implemented in `apps/api/src/products/product-list.ts` and `variant-list.ts` (shared SQL helpers in `list-sql.ts`). The predicate `filter` supports eq, neq, in, nin, gt, gte, lt, lte, between, contains, starts_with, ends_with and is_null on status, product_type, kind, brand, primary_category, name, slug, variants_count, missing_required_count, external_reference, the universal fields and `metadata.*`. `catalog_filter` supports categories (with descendants through the `CategoryTree` port; the default `FlatCategoryTree` returns the ids unchanged), has_category, channel_availability, price overlap, on_sale, attributes (through the `AttributeFilters` port; the default matches nothing until F06.6), `missing` (primary_category, media, seo_description, description, gtin, required_attributes, `price:<channel>`, `translation:<locale>`), sku prefix and gtin. `collections`, `tags` and `stock_status` are refused with INVALID until F08 and F10. Search is a union of name (ilike and trigram), slug and external-reference prefix, and variant sku, gtin, isbn and mpn; the migration `0038_product_search_indexes` adds the trigram indexes on product slug and variant sku. `sort=rank` needs a search and `sort=price` needs a channel. `include_deleted` shows the trash only (purge date = deleted_at + 30 days). A key restricted to channels sees only those channels (naming another one is PERMISSION_DENIED), and `cost` appears only with `products:read_cost`. Gaps: sorting by brand orders by id until F08.

> **F07.17 build note.** Products (`product`), variants (`product_variant`) and product media (`product_media`) are entries in the F05 translatable entity registry (`apps/api/src/translations/registry.ts`). Their translations are read and written by the generic `translation.get/list/upsert/bulk_upsert/publish/unpublish/delete/mark_up_to_date/coverage`, with `entity_type` `product`, `product_variant` or `product_media`. Those operations serve `product.translation.upsert` and `variant.translation.upsert`, and their events (`translation.updated` / `translation.published` with `entity_type`) take the place of `product.translation.updated` and `variant.translation.updated`.
> - Product fields: name, slug, short_description, seo_title, seo_description. Variant: name. Media: alt, caption.
> - The rich text `description` joins with the F21 editor, like `attribute_value.rich_text`.
> - A localized slug must match the slug format (`INVALID_FORMAT`, `fields.slug`) and be unique per environment and locale (`UNIQUE`, `fields.slug`).
> - Outdated detection is the registry's `source_hash`. The storefront already resolves localized slugs (F07.7).
> - Write access is `translations:write`. The spec's `products:write` alternative is not wired.

> **F07.7 build note.** Contract `packages/contracts/src/operations/storefront-product.ts`; handlers in `apps/api/src/products/storefront.ts`. Operations: `storefront_product.get` (`GET /product/{id}`, id or slug or localized slug), `storefront_product.list`, `storefront_variant.get` (id or SKU) and `storefront_product.availability` (`GET /product/{id}/availability`). All are storefront-only and excluded from MCP. The channel comes from `channel`, or from the key when it has exactly one; a channel the key may not use or an inactive channel is NOT_FOUND. Everything not visible (draft, archived, deleted, unpublished, expired, no listing in the channel) is NOT_FOUND, and `ext:` references are never accepted. The list returns only `is_visible_cached` and `visible_in_listings` products unless `filter.ids` or `filter.slugs` is given. `pricing` follows 8.8 including the Omnibus `prior_price` (eu mode, never on gift cards). Responses carry `Surrogate-Key` (prd, var, chn) and `Cache-Control: public, s-maxage=min(60, seconds to the next visibility transition)` through `context.response.append`. New ports in `ports.ts`: `AssetDelivery` (delivery URLs), `StockAvailability` (F10; default none, so `quantity_available` is null and `in_stock` means a buyable variant), `AttributeAssignments.storefrontSelection` and `storefrontAttributes` (F06.6, optional). Category and brand are filled since F08 through the `StorefrontCatalogRefs` port (see StorefrontProductSummary in §9.5). Gaps: tags and collections are null or empty until F08; delivery URLs are a relative placeholder until F09.4; `price_includes_tax` is null (F12); `promotion_name` is null (F13); filters on collections, tags and stock_status and the sorts best_selling, collection and category are refused; `product.structured_data` and facets are not built.
>
> **B1A.15 build note.** `storefront_product.get` fills `seo.alternates` with one entry per channel locale: the product's URL from the channel's F05 URL templates (`effective_url_templates.product`, the same builder as F21 menus, redirects and sitemaps, `apps/api/src/content/entity-urls.ts`), with that locale's published translated slug or else the base slug, and the path-prefix locale strategy for templates without `{locale}`. A channel without `storefront_base_url` gives an empty list. The URLs come through the `StorefrontProductUrls` port (`channel.get`), so F07 reads no F05 table.

> **B1A.1 build note (2026-12-17).** `storefront_product.list` sorts by `best_selling` and `discount`. `best_selling` is the units sold in the channel in the last 30 store-local days, read through F22's `unitsSoldSql` (`apps/api/src/analytics/sales-rank.ts`, over `analytics_daily_product`), descending; `discount` is the largest percentage off of a live variant, `(reference − shown) / reference` where `reference` is the higher of the price and the compare-at price and `shown` the discounted price (else the price), the same figure the shop shows on the card (01-frontend-spec "Popust"); a product with no reduction ranks 0. Both default to `desc` and break ties by `newest` (F08 §8.11), so cursors stay stable. The F08 listings (`storefront_category.products`, `category.products`, collections and brand products) use the same `best_selling` expression through `strategyOrder`, with the collection's `best_selling_window_days`; until now they fell back to newest. `discount` is a product-list sort only: a shop that wants it in a category lists with `filter.categories`. The items carry `noindex: true` and `canonical_url` when the product has them, for sitemaps (F21.9).

> **B1A.20 build note (2026-12-17).** The Storefront `pricing_range` (product and summary) carries `compare_at_min`: the compare-at price of the cheapest purchasable variant listing (by effective price, `discounted_price` else `price`) when higher than that price, else null. A list card strikes it through next to the price; before this a compare-at sale (`is_on_sale` from compare-at alone) showed no old price in lists. The field is optional in the contract so older clients and fixtures still parse.
| **F07.3** Channel listings & visibility | `product_channel_listing`, `variant_channel_listing` (price, compare-at, cost w/ permission, availability), visibility computation, purchasability, scheduler, `product.published/unpublished`, channel restrictions, price caches | F07.2, F05 channels, F02 RBAC | AC-07…13, 39, 45 |
| **F07.4** Price history & Omnibus | `variant_price_history`, reduction period, prior price, `variant.price_changed`, discounted price internal op for F13, clamp on price change, `catalog.pricing_dirty` | F07.3 | AC-14…18 |
| **F07.5** Media | `product_media`, `product_media_translation`, `variant_media`, role rules, asset_usage registration, thumbnails | F07.1, F09 | AC-36 |
| **F07.6** Admin list & filters | `product.list`, `variant.list`, filters incl. categories with descendants (F08 query), attributes, missing-info, sort, search fallback | F07.3, F08.1 (category tree), F06 | AC-41 |
| **F07.7** Storefront API | `product.get`, `products.list`, `variant.get`, `product.availability`, storefront projections, translations fallback, caching & surrogate keys | F07.3–F07.5, F10 availability API | AC-09, 42 |
| **F07.8** Variant matrix generator | `product.variants_generate` (dry-run, skip existing, templates, new values, defaults, F23 handoff > 100) | F07.3, F06 inline values, F23 bulk_operation (for > 100) | AC-21…24 |
| **F07.9** Duplicate, change type, bulk ops | `product.duplicate`, `product.change_type`, `product.bulk_*`, `variant.bulk_*`, `variant_channel_listing.bulk_update`, adjust_price | F07.3, F07.5, F08 services | AC-29…31, 44 |
| **F07.10** SEO & JSON-LD | SEO block, slug redirects (F21 call), `product.seo_preview`, `product.structured_data` | F07.7, F21 url_redirect API, F14 rating cache | AC-37, 38 |
| **F07.11** Product kinds | service/digital/gift-card/bundle rules; `digital_content`, `digital_download_link`, download endpoint, F18 hooks, gift-card custom amounts | F07.3, F09 private assets, F18 (fulfillment hook), F13 (issuing), F11 (bundle check) | AC-32…35 |
| **F07.12** Dashboard: product list | §12.1 list, saved views, filters, bulk actions, trash | F07.6, F07.9, F25 datagrid/saved views | UI acceptance per §12.1 |
| **F07.13** Dashboard: product editor | §12.2–12.3 (general, media, attributes via F06 renderer, single-variant pricing card, availability, organization, SEO, metadata, history) | F07.12, F06 renderer, F09 picker, F08 pickers | UI |
| **F07.14** Dashboard: variants grid, matrix modal, variant page | §12.3.4, §12.4, §12.6, §12.8–12.9 | F07.13, F07.8, F10 stock widget | UI |
| **F07.15** Change-type wizard & duplicate UI | §12.5, duplicate modal | F07.9, F07.13 | UI |
| **F07.16** AI content & MCP composites | `product.generate_content`, `product_create_from_spec`, `catalog_bulk_update_prices`, `product_find_incomplete`, AI panel UI §12.3.10 | F07.13, F04 MCP, F03 entitlements | AC-43 |
| **F07.17** Translations | translation upsert ops for product/variant/media, localized slugs, outdated detection | F07.7, F05 translation model | localized storefront fetch by localized slug |
| **F07.18** Search document & integrations | `product.search_document`, internal ops for F13/F14/F10/F18/F22, purge job | F07.4, F22 indexer | purge AC-28 |

Parallelization: after F07.3, slices F07.4, F07.5, F07.6, F07.8, F07.11 can proceed in parallel; UI slices F07.12–F07.15 can start against mocked APIs once F07.3's contract is merged.

---

## 17. Open questions

| # | Question | Proposed default |
|---|---|---|
| OQ-F07-01 | Should `digital_content.license_text` be translatable via a `digital_content_translation` table (not in registry)? | v1: no translation; license text in default locale; revisit. |
| OQ-F07-02 | Hybrid products (physical item + digital download, e.g. vinyl + MP3) | Out of scope v1; model as bundle (F11) of a physical and a digital variant. |
| OQ-F07-03 | Store settings fields assumed in F05: `sku_required`, `require_category_on_publish`, `omnibus_mode`, `digital_max_downloads`, `digital_url_valid_days`, `digital_automatic_fulfillment`, `default_track_inventory` — F05 must define them. | Request to F05. |
| OQ-F07-04 | Should cost be versioned (cost history for margin reports) — currently only audit log | v1 audit log only; F22 margin reports use cost at order time snapshotted by F18 `order_line.unit_cost`. Request F18 to snapshot cost. |
| OQ-F07-05 | Per-channel `visible_in_listings` vs per-variant hiding in a channel | `vcl.is_available_for_purchase=false` keeps the variant visible but disabled; a separate "hidden variant" flag is not added in v1. |
| OQ-F07-06 | Synchronous validation webhooks for product saves (PIM rules via apps) | Not in v1. |
| OQ-F07-07 | Fractional quantities (sell by weight/length) | Out of scope per 01 §5; `quantity_increment` covers packs only. |
| OQ-F07-08 | Should the storefront expose `prior_price` outside the EU mode (e.g. UK DMCC)? | Configurable per channel in a later version; v1 store-level `omnibus_mode`. |
| OQ-F07-09 | `product.first_published_at` semantics for "new arrivals" vs `created_at` in F08 smart collection rules | Recommend F08 offer both fields. |
| OQ-F07-10 | NEW table `product_media_translation` must be added to the registry (F07 owner, no prefix). | Add. |
| OQ-F07-11 | Variant-level `visible_in_storefront` for discontinued variants of an active product | Use soft delete or `is_available_for_purchase=false` in v1. |
| OQ-F07-12 | Gift-card recipient fields on checkout lines rely on reserved metadata keys — F15 may prefer typed columns. | Coordinate with F15/F13. |
