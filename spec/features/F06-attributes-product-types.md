# F06 — Attributes & Product Types

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **S-07, C-18, C-20, R-22** (customer-type attributes, §5.12a). Where they conflict with this doc, 03 wins.

> **Status:** Draft v0.1 · **Owner module:** F06 · **Layer:** 2 Catalog · **Normative references:** `01-conventions.md`, `02-entity-registry.md` (§2 F06 tables, §3 FKs, §5 resources `attributes`, `product_types`)
>
> F06 owns the **typed catalog schema**: attribute definitions with 14 input types, their predefined and stored values, attribute groups, product types (product-level and variant-level attribute sets, variant-selection axes), and the four **value assignment** tables (`product_attribute_value`, `variant_attribute_value`, `page_attribute_value`, `customer_attribute_value`). F07 (products & variants), F21 (pages) and F14 (customers, via customer types — 03 C-20) are its consumers. They never write assignment rows themselves. They call the F06 **AttributeAssignmentService** (§8.1) and render values with the F06 **attribute field renderer** (§12.4).

---

## 1. Summary

### 1.1 Purpose

Merchants sell very different goods: T-shirts (Color × Size), wine (vintage, region, volume in ml), laptops (RAM in GB, screen size in inches, CPU), books (ISBN, author reference, publication date), e-gift cards (denomination). A fixed product schema can't describe all of these. F06 lets the merchant define:

1. **Attributes**: named, typed fields (e.g. `Color` swatch, `Material` multiselect, `Screen size` numeric in inches, `Care instructions` rich text, `Size chart` file, `Designer` reference to a page).
2. **Attribute values**: the predefined choices of choice-type attributes (`Red`, `Navy`, `XL`). Free-form inputs also store their values as typed rows in the same table, owned by exactly one product, variant or page.
3. **Product types**: templates that say which attributes a product has (**product-level**), which attributes each variant has (**variant-level**), and which variant-level attributes are **variant-selection axes** (≤ 5) that make up the variant matrix (e.g. Color × Size). Product types also set the product **kind** (standard, gift card, bundle, digital, service), shipping and tax defaults.
4. **Assignments**: which value(s) a product, variant or page holds for each attribute.

The dashboard renders a different **editor per input type**. The storefront API exposes typed values, filters and facets.

### 1.2 In scope

- `attribute` definitions: 14 input types, validation options per type, units and unit systems with conversions, flags (required, storefront visibility, filterable in storefront/dashboard, grid availability, search weight, uniqueness), default value, help text, placeholder, group, attribute type (`product_type` / `page_type`), slug rules, external reference.
- `attribute_value`: predefined choices (dropdown, multiselect, swatch), system boolean values, shared reference-target rows, and owned typed values for free-value types; ordering, archiving, merging, renaming, translations, usage counts.
- `attribute_group`: dashboard sections and storefront specification groups.
- `product_type`: kind, `has_variants`, `is_shipping_required`, tax class, default weight and dimensions, variant name template, SKU template, inventory-tracking default.
- `product_type_attribute`, `product_type_variant_attribute`: assignment of attributes to types, ordering, group override, required override, selection axes, storefront selection display hint.
- Assignment tables with invariants: single vs multi value, sort order, the variant **combination uniqueness** algorithm (`selection_signature`), and the **publish gate** for required attributes.
- Schema-change operations with impact analysis: add or remove attributes on a type, toggle selection, move an attribute between product and variant level, change `has_variants`, delete attributes and values, convert input types, change units.
- Facet semantics per input type and the storefront `products.facets` contract.
- Dashboard: attribute list and detail (per-type settings), values editor, merge, delete-impact modals, product type list and editor, attribute groups, and the shared **attribute field renderer** (edit mode and filter mode) used by F07, F08, F13, F21 and F23 screens.

### 1.3 Out of scope

| Topic | Owner |
|---|---|
| Product, variant and page records, product type change of a product (`product.change_type` operation) | F07 / F21 (F06 provides the remap algorithm §8.9) |
| `page_type`, `page_type_attribute` tables | F21 (uses the F06 assignment model and renderer) |
| Search index, ranking, facet computation engine at scale | F22 (F06 defines the semantics and contract; DB fallback in §8.12) |
| Category-specific facet selection and ordering (`category.facet_config`) | F08 |
| Promotion and voucher predicates on attribute values | F13 (uses the F06 filter-mode renderer and value IDs) |
| Customer **automation traits** (event/identify-driven, schemaless-first) | F19 `customer_attribute_definition`. Merchant-curated **customer-type attributes** are in F06 scope (`attribute_type = customer_type`, 03 C-20) |
| Customer types (`customer_type`, `customer_type_attribute`) | F14 (follows the F06 assignment model, like F21 page types) |
| Bundle composition | F11 `bundle_component` |
| Asset storage and upload of files and swatch images | F09 |
| Translation workflow (jobs, machine translation) | F05 (F06 owns its `*_translation` tables) |
| CSV/XLSX import and export of attributes and values | F23 (uses F06 bulk operations) |

### 1.4 Key decisions (summary)

| # | Decision |
|---|---|
| D1 | Exactly **14 input types**: `dropdown`, `multiselect`, `swatch`, `boolean`, `plain_text`, `rich_text`, `numeric`, `date`, `date_time`, `file`, `reference`, `multi_reference`, `url`, `email`. Phone is **not** a type (use `plain_text` with a regex). |
| D2 | **Value classes:** *predefined* (dropdown, multiselect, swatch) = shared choice rows. *System-predefined* (boolean) = exactly two auto-created rows (`true`, `false`). *Shared-per-target* (reference, multi_reference) = one row per (attribute, referenced entity), reused by all owners. *Owned* (plain_text, rich_text, numeric, date, date_time, file, url, email) = one row per owner, deleted with the owner's assignment. All values live in `attribute_value`, so assignments, facets and search use one code path. |
| D3 | Variant **selection axes** may be `dropdown`, `swatch`, `boolean` or `numeric`. A type has at most 5. Each variant **must** have a value for every axis on **save**. The axis combination must be unique per product (`selection_signature`). |
| D4 | Drafts may be incomplete. **Required** attributes are enforced by the **publish gate** (status → active, channel publish, variant purchasable), not on save. Error `REQUIRED_ATTRIBUTES_MISSING`. |
| D5 | **Variants never have variants.** A variant's attributes come only from its product type's variant-attribute set. An attribute can't be both product-level and variant-level in the same type. |
| D6 | `input_type` is immutable except through the explicit conversion operation with a safe-conversion matrix (§8.10). |
| D7 | Attribute **slug** is freely editable until the attribute is assigned to any type. After that it changes only through `attribute.change_slug` with `confirm=true`. Old slugs are kept in `previous_slugs` so storefront filter URLs keep resolving. The same applies to value slugs. |
| D8 | Numeric values are stored **as entered in the attribute's unit** plus a **normalized base-unit** copy (`numeric_value_base`) for range filtering, sorting, conversions and axis uniqueness. |
| D9 | Facets: OR within an attribute, AND across attributes. Counts are disjunctive (a facet's own selection is excluded when computing its counts). Variant-level filters use **same-variant semantics**: one variant must match all variant-level conditions. |
| D10 | Values can be **archived**: hidden from pickers for new assignments, still shown where already assigned. |

---

## 2. Dependencies

### 2.1 Requires

| Module | What F06 uses |
|---|---|
| F02 | Permission catalog (`attributes:*`, `product_types:*`), audit log, actor model |
| F04 | Event outbox (`domain_event`), API skeleton, MCP tool exposure, idempotency |
| F05 | Locales (`environment_locale`) for translations, store unit settings (`store_settings.weight_unit`, `dimension_unit`, `unit_system` default metric/imperial), translation jobs |
| F09 | `asset` for swatch images and `file` attribute values. `asset_usage` registration (F06 registers usages `attribute_value.swatch_asset_id`, `attribute_value.file_asset_id`) |
| F12 | `tax_class` referenced by `product_type.tax_class_id` |
| F23 | `bulk_operation` used for long-running schema changes (merge > 10 000 assignments, attribute removal on large types, unit conversion) |

### 2.2 Consumed by

| Module | How |
|---|---|
| F07 | Products and variants: `product.product_type_id`. Calls `AttributeAssignmentService`. Stores `product_variant.selection_signature` computed by §8.3. Runs the publish gate §8.5. Renders §12.4. |
| F08 | Category `facet_config` picks from `filterable_in_storefront` attributes. Smart collection rules on attribute values use the §12.4.3 filter mode and value IDs. |
| F11 | Relation rules matching attribute values (e.g. "same Material"). Bundle product kind. |
| F13 | Promotion and voucher predicates on attribute values. Gift-card product kind. |
| F15 / F18 | Snapshot of variant selection attributes into checkout and order lines (display names at purchase time) |
| F17 | `is_shipping_required` and default weight via the product type |
| F21 | Page types and pages use attributes with `attribute_type = page_type` and `page_attribute_value`. The `page` entity is a reference target. |
| F14 | Customer types (`customer_type_attribute`) use attributes with `attribute_type = customer_type`; values in `customer_attribute_value`. F14 calls AttributeAssignmentService with owner kind `customer` and erases values on GDPR erasure (03 C-20). |
| F22 | Search documents (text projection, weights), facets, attribute sorting |
| F23 | Import and export of attributes, values and assignments. Bulk operations. |
| F24 | PIM and ERP connectors map external fields to attributes by `external_reference` |

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Attribute** | A typed field definition (`attribute` row) such as `color`, `material` or `screen-size`. Identified by `atr_` ID or slug. |
| **Attribute type** | Which schema family may use the attribute: `product_type` (product types, for products and variants) or `page_type` (F21 page types). Immutable. |
| **Input type** | One of 14 data types (D1). Determines storage columns, validation, editor, storefront representation and facet behavior. |
| **Attribute value** | A row in `attribute_value`. For predefined types it is a **choice** (e.g. `Red`). For owned types it is the **stored value** of one owner (e.g. the care-instructions text of product X). For reference types it is the **target** (e.g. page "Stella Studio"). |
| **Owner** | The product, variant or page that holds an assignment. |
| **Assignment** | A row in `product_attribute_value` / `variant_attribute_value` / `page_attribute_value` linking an owner, an attribute and an attribute value. |
| **Product-level attribute** | Assigned to a product type via `product_type_attribute`. The value describes the whole product (Brand line, Material composition, Care instructions). |
| **Variant-level attribute** | Assigned via `product_type_variant_attribute`. Each variant has its own value. |
| **Selection attribute / axis** | A variant-level attribute with `is_variant_selection = true`. Shoppers choose a variant by these (Color, Size). They define the **variant matrix**. Max 5 per type. |
| **Non-selection variant attribute** | A variant-level attribute that only describes the variant (e.g. per-variant `Material` when the red one is linen and the blue one is cotton, or `Model number`). |
| **Selection signature** | A deterministic hash of a variant's axis values. Unique per product (§8.3). |
| **Attribute group** | A named section (e.g. "Fabric & Care", "Technical specifications") that groups attributes on dashboard editors and in storefront specification tables. |
| **Publish gate** | The check that all required attributes are filled before a product becomes active, is published to a channel, or a variant becomes purchasable (§8.5). |
| **Facet** | A storefront filter built from a filterable attribute, with counts per value or range bucket (§8.12). |
| **Term / range / boolean facet** | Facet kinds: term (list of values with counts), range (min/max, optional buckets), boolean (yes/no). |
| **Unit system** | Family of a numeric attribute's unit (weight, length, area, volume, temperature, time, data_size, custom, none). |
| **Base unit** | The normalized unit of a unit system (g, mm, mm2, ml, c, s, b) used for `numeric_value_base`. |
| **Inline value creation** | Creating a new choice for a dropdown or multiselect attribute directly from the product editor (`allow_inline_values`). |
| **Archived value** | A choice hidden from pickers for new assignments but kept on existing owners. |
| **Merge** | Re-pointing every assignment of source values to a target value, then deleting the sources (§8.7). |
| **Impact analysis** | A dry run that counts affected types, products, variants and pages, plus references from other modules, before a destructive schema change (§8.8). |

### 3.1 Example schema: apparel

```
Product type "T-shirt" (kind=standard, has_variants=true, is_shipping_required=true, tax_class=Standard,
                        variant_name_template="{color} / {size}", sku_template="{product_slug}-{color}-{size}")
  Product-level attributes (group):
    Material composition   multiselect   (Fabric & Care)   required
    Care instructions      rich_text     (Fabric & Care)
    Fit                    dropdown      (Fit)             filterable
    Size chart             file          (Fit)             allowed: application/pdf, image/*
    Designer               reference → page (page_type "Designer")
  Variant-level attributes:
    Color                  swatch        selection #1      filterable, display=swatch
    Size                   dropdown      selection #2      filterable, display=buttons, value_sort=manual (XS,S,M,L,XL)
    Fabric weight          numeric g/m2  (non-selection)
    Model code             plain_text    (non-selection)   is_unique
```

Result for product "Classic Tee" with Color {Red, Navy} × Size {S, M, L} gives 6 variants with signatures `sha1(color=Red|size=S)` and so on. Each variant may also have its own `Fabric weight` and `Model code`.

### 3.2 Example schema: electronics with numeric axes

```
Product type "Laptop" (has_variants=true)
  Product-level: Screen size (numeric, length, unit=in, decimal_places=1, filterable range),
                 Release date (date), Warranty (numeric, time, unit=month… custom unit "months"),
                 Compatible accessories (multi_reference → product, reference_type_ids=[pty_accessory])
  Variant-level: RAM (numeric, data_size, unit=gb, selection #1), Storage (numeric, data_size, unit=gb, selection #2),
                 Color (swatch, selection #3), EAN-like spec "Part number" (plain_text, is_unique)
```

---

## 4. User stories

| ID | Persona | Story |
|---|---|---|
| US-F06-01 | Catalog manager | As a catalog manager I create a `Color` swatch attribute with hex colors and optional pattern images so shoppers see color chips. |
| US-F06-02 | Catalog manager | I bulk-paste 40 sizes ("XS, S, M, L, XL, 2XL…") into a dropdown attribute and reorder them by drag and drop, so they sort logically and not alphabetically. |
| US-F06-03 | Catalog manager | I create a product type "T-shirt" with product-level attributes (Material, Care) and variant-level attributes, marking Color and Size as selection axes, so new T-shirts get the right form and a variant matrix generator. |
| US-F06-04 | Catalog manager | I see per attribute how many product types, products and variants use it, and per value how many owners use it, before I change or delete anything. |
| US-F06-05 | Catalog manager | I merge duplicate values ("Navy", "navy blue", "Dark Blue") into one without losing product assignments, and the system blocks the merge if two variants of one product would become identical. |
| US-F06-06 | Catalog manager | When I add a new required attribute to a type with 3 000 products, the system tells me 3 000 active products will be flagged incomplete and offers to back-fill a default value. |
| US-F06-07 | Catalog manager | I save a draft product without filling all required attributes, and I get a clear list of what is missing only when I try to publish. |
| US-F06-08 | Catalog manager | I group attributes into sections ("Fabric & Care", "Technical") that appear as collapsible cards in the product editor and as spec tables on the storefront. |
| US-F06-09 | Catalog manager | I archive a discontinued color so it no longer appears in pickers, without removing it from existing products. |
| US-F06-10 | Merchandiser | I mark `Material`, `Color`, `Size` and `Screen size` as filterable so the storefront shows term and range facets with counts per channel. |
| US-F06-11 | Translator | I translate attribute names, value names, help texts and text values into German and Polish, and I see which translations are outdated. |
| US-F06-12 | Content editor | I create page-type attributes (e.g. a `Store hours` rich text, a `Location` url) for F21 pages using the same editors. |
| US-F06-13 | Developer | I read a product's attributes in the storefront API as typed JSON (hex, numbers with units, ISO dates, file URLs, referenced entities) grouped by attribute group. |
| US-F06-14 | Developer | I filter products by `color=red,blue & size=m & screen-size between 13 and 15 in` and get facet counts in one call. |
| US-F06-15 | Developer / integrator | I upsert attributes and values by `external_reference` from my PIM with idempotent bulk operations. |
| US-F06-16 | AI agent (MCP) | As an agent I call `product_type_suggest_schema` with sample product data to propose a product type with attributes, then call the create tools after human confirmation. |
| US-F06-17 | AI agent (MCP) | As an agent I call `attribute_value_find_duplicates` to list likely duplicate values and propose merges. |
| US-F06-18 | Catalog manager | I convert a `dropdown` attribute to `multiselect` when I find out products need several values, without re-entering data. |
| US-F06-19 | Catalog manager | I move `Material` from product level to variant level for a type, copying each product's value to all its variants. |
| US-F06-20 | Shopper (via storefront) | I see sizes in logical order, colors as chips, dimensions in my preferred unit system (cm vs in), and only facet values that have products in my channel. |

---

## 5. Data model

All tables are environment-scoped (`environment_id uuid NOT NULL`, first column of every index, 01 §1 T-1). "＋ standard columns" = `id, environment_id, created_at, updated_at, created_by actor_ref, updated_by actor_ref, version, metadata, private_metadata` (01 §4). Translation tables follow 01 §12. None of the F06 tables is soft-deleted. Attributes, values and types are hard-deleted after impact confirmation, and the audit log keeps the before-image.

### 5.1 `attribute` (prefix `atr`)

Purpose: definition of one typed field.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | FK → environment.id | |
| `attribute_type` | enum(product_type\|page_type\|customer_type) | N | `product_type` | immutable after create | Schema family. `product_type` attributes can be assigned only to product types (F06), `page_type` only to page types (F21), `customer_type` only to customer types (F14, 03 C-20). |
| `input_type` | enum(dropdown\|multiselect\|swatch\|boolean\|plain_text\|rich_text\|numeric\|date\|date_time\|file\|reference\|multi_reference\|url\|email) | N | | immutable except via §8.10 | Data type |
| `entity_type` | enum(product\|product_variant\|category\|collection\|page\|brand) | Y | NULL | CHECK: NOT NULL iff input_type ∈ (reference, multi_reference) | Reference target entity |
| `reference_type_ids` | uuid[] | N | `'{}'` | ≤ 100 elements. Elements are `product_type.id` when entity_type ∈ (product, product_variant), `page_type.id` when entity_type = page, else must be empty | Narrows allowed reference targets (e.g. only products of type "Accessory") |
| `name` [T] | text | N | | 1–255 chars, trimmed | Display name ("Color") |
| `slug` | text | N | slugify(name) | 01 §3 slug format; UNIQUE (environment_id, slug) | Stable API key used in filters (`color`) |
| `previous_slugs` | text[] | N | `'{}'` | ≤ 10 entries, each slug-formatted, not equal to any current attribute slug in env | Old slugs still resolved by storefront filters (D7) |
| `description` | text | Y | NULL | ≤ 1 000 | Internal note shown in attribute list tooltip (not translated, not exposed to storefront) |
| `help_text` [T] | text | Y | NULL | ≤ 500 | Shown under the editor field in dashboard. Exposed to storefront as `help_text` (e.g. "Measured at the widest point"). |
| `placeholder` [T] | text | Y | NULL | ≤ 255 | Editor placeholder for text, url, email, numeric |
| `attribute_group_id` | uuid | Y | NULL | FK → attribute_group.id ON DELETE SET NULL | Default group (overridable per type assignment) |
| `unit_system` | enum(none\|weight\|length\|area\|volume\|temperature\|time\|data_size\|custom) | N | `none` | must be `none` unless input_type = numeric | |
| `unit` | text | Y | NULL | NOT NULL iff unit_system ∉ (none, custom). Value ∈ unit catalog of the system (§5.13.7) | Unit in which values are entered and stored (`cm`) |
| `unit_label` [T] | text | Y | NULL | NOT NULL iff unit_system = custom; ≤ 32 | Free label for custom units ("pcs", "months", "carats") |
| `input_config` | jsonb | N | `'{}'` | validated against the per-type JSON schema (§5.13) | Validation and editor options per input type |
| `default_value` | jsonb | Y | NULL | must validate as an assignment input for this attribute (§8.1); for predefined types must reference an existing, non-archived value | Applied on owner **create** when the input omits the attribute. Used as a back-fill option in schema changes. |
| `value_required` | boolean | N | false | | Required by the publish gate (overridable per type) |
| `visible_in_storefront` | boolean | N | true | | If false, never returned by the storefront API (internal attributes such as "Supplier code") |
| `filterable_in_storefront` | boolean | N | false | true only for facetable input types (dropdown, multiselect, swatch, boolean, numeric, date, date_time, reference, multi_reference) and only if `visible_in_storefront` | Exposed as storefront filter and facet |
| `badge_in_storefront` | boolean | N | false | only if `visible_in_storefront` (INVALID `requires_visible_in_storefront`); hiding the attribute clears it | Shown as a chip or flag on product cards and the product page (B1A.4) |
| `filterable_in_dashboard` | boolean | N | true | facetable input types + plain_text (exact/contains) | Appears as a filter in dashboard product, variant and page lists |
| `available_in_grid` | boolean | N | true | | Can be added as a column to dashboard datagrids (product list, variants grid) |
| `storefront_search_weight` | enum(none\|low\|medium\|high) | N | type default (§5.13) | `none` forced for file | Contribution of values to storefront full-text search (mapped by F22 to engine weights) |
| `is_unique` | boolean | N | false | allowed only for plain_text, numeric, url, email, date | Value must be unique among owners of the same level (§8.6) |
| `value_sort` | enum(manual\|alphabetical\|numeric_aware) | N | `manual` | predefined and reference types only | How choices are ordered in pickers, facets and multi-value display |
| `facet_display` | enum(auto\|checkbox\|radio\|swatch\|buttons\|range_slider\|range_buckets\|toggle\|date_range) | N | `auto` | must be compatible with facet kind (§5.13) | Default facet widget hint for storefronts (F08 may override per category) |
| `range_buckets` | jsonb | Y | NULL | only numeric/date types; array ≤ 20 of `{from?, to?, label?[T in metadata]}` ascending, non-overlapping | Default buckets for range facets (§8.12.3) |
| `external_reference` | text | Y | NULL | UNIQUE (environment_id, external_reference) WHERE NOT NULL; ≤ 255 | PIM/ERP ID |
| `value_count` | integer | N | 0 | ≥ 0 | Cache: number of shared value rows (predefined/reference). Maintained transactionally. |
| `usage_count` | integer | N | 0 | ≥ 0 | Cache (eventually consistent ≤ 60 s): number of distinct owners with ≥ 1 assignment |
| `assigned_type_count` | integer | N | 0 | ≥ 0 | Cache: number of product/page types using it (transactional) |
| ＋ standard columns | | | | | |

Indexes:
- `UNIQUE (environment_id, slug)`
- `UNIQUE (environment_id, external_reference) WHERE external_reference IS NOT NULL`
- `GIN (environment_id, previous_slugs)` (slug fallback lookup)
- `(environment_id, attribute_type, input_type)`
- `(environment_id, filterable_in_storefront) WHERE filterable_in_storefront`
- `(environment_id, attribute_group_id)`
- Trigram index on `name` for dashboard search.

Notes:
- `name` default-locale value lives on the row. Translations are in `attribute_translation`.
- Changing `unit` or `unit_system` after values exist goes through `attribute.change_unit` (§8.11).

### 5.2 `attribute_translation`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `attribute_id` | uuid | N | | PK part; FK → attribute.id ON DELETE CASCADE | |
| `locale` | text | N | | PK part; BCP-47; must be enabled in `environment_locale` | |
| `name` | text | Y | NULL | ≤ 255 | |
| `help_text` | text | Y | NULL | ≤ 500 | |
| `placeholder` | text | Y | NULL | ≤ 255 | |
| `unit_label` | text | Y | NULL | ≤ 32 | Custom unit label |
| `translated_by` | enum(human\|machine) | N | `human` | | |
| `status` | enum(draft\|published) | N | `published` | | Only published translations are served to storefronts |
| `source_hash` | text | N | | sha256 of default-locale (name, help_text, placeholder, unit_label) | Outdated detection |
| `updated_at` | timestamptz | N | now() | | |

PK `(attribute_id, locale)`. Index `(environment_id, locale)`.

### 5.3 `attribute_value` (prefix `atv`)

Purpose: every value of every attribute. Value class (D2) decides which columns are used.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | | |
| `attribute_id` | uuid | N | | FK → attribute.id ON DELETE CASCADE | |
| `value_kind` | text | N | | = attribute.input_type at insert time (denormalized for CHECK constraints; updated by §8.10) | |
| `name` [T] | text | N | | 1–255. Predefined: merchant label ("Navy"). Boolean: "Yes"/"No". Reference: cached display name of target (refreshed on target rename). Owned: generated display label (§8.4), max 255, truncated with "…" | Display label used in grids, search, facets, order snapshots |
| `slug` | text | Y | NULL | NOT NULL for predefined, boolean, reference classes; NULL for owned. UNIQUE (environment_id, attribute_id, slug) WHERE slug IS NOT NULL | Value key in storefront filters (`navy`) |
| `previous_slugs` | text[] | N | `'{}'` | ≤ 10 | Old slugs resolved by storefront filters |
| `sort_order` | integer | N | 0 | dense 0..n−1 per attribute for predefined classes | Manual order (when attribute.value_sort = manual) |
| `is_archived` | boolean | N | false | predefined class only | Hidden from pickers for new assignments (D10) |
| `swatch_hex` | text | Y | NULL | regex `^#[0-9A-F]{6}([0-9A-F]{2})?$` (stored upper-case) | swatch only |
| `swatch_asset_id` | uuid | Y | NULL | FK → asset.id ON DELETE SET NULL; asset.kind = image | swatch only (pattern/texture image) |
| `boolean_value` | boolean | Y | NULL | NOT NULL iff value_kind = boolean | |
| `plain_text` [T] | text | Y | NULL | ≤ 10 000 hard cap (type config ≤ max_length) | plain_text only |
| `rich_text` [T] | jsonb | Y | NULL | 01 §5 block document, sanitized, ≤ 256 KB | rich_text only |
| `rich_text_plaintext` | text | Y | NULL | derived | Search and generated label |
| `numeric_value` | numeric(20,6) | Y | NULL | NOT NULL iff value_kind = numeric | Value in `attribute.unit` |
| `numeric_value_base` | numeric(30,9) | Y | NULL | NOT NULL iff value_kind = numeric | Value converted to base unit (§5.13.7). For custom/none = numeric_value |
| `date_value` | date | Y | NULL | NOT NULL iff value_kind = date | |
| `date_time_value` | timestamptz | Y | NULL | NOT NULL iff value_kind = date_time | UTC |
| `file_asset_id` | uuid | Y | NULL | FK → asset.id ON DELETE RESTRICT (F09 blocks asset hard delete via asset_usage); NOT NULL iff value_kind = file | |
| `url_value` | text | Y | NULL | ≤ 2 048; absolute URL | url only |
| `email_value` | citext | Y | NULL | ≤ 254; RFC 5322 addr-spec | email only |
| `reference_product_id` | uuid | Y | NULL | FK → product.id ON DELETE CASCADE | reference targets (exactly one reference_* column NOT NULL for reference classes, matching attribute.entity_type) |
| `reference_variant_id` | uuid | Y | NULL | FK → product_variant.id ON DELETE CASCADE | |
| `reference_category_id` | uuid | Y | NULL | FK → category.id ON DELETE CASCADE | |
| `reference_collection_id` | uuid | Y | NULL | FK → collection.id ON DELETE CASCADE | |
| `reference_page_id` | uuid | Y | NULL | FK → page.id ON DELETE CASCADE | |
| `reference_brand_id` | uuid | Y | NULL | FK → brand.id ON DELETE CASCADE | |
| `owner_product_id` | uuid | Y | NULL | FK → product.id ON DELETE CASCADE | Owned class: exactly one owner_* NOT NULL |
| `owner_variant_id` | uuid | Y | NULL | FK → product_variant.id ON DELETE CASCADE | |
| `owner_page_id` | uuid | Y | NULL | FK → page.id ON DELETE CASCADE | |
| `unique_key` | text | Y | NULL | set only when attribute.is_unique (§8.6) | Normalized value for uniqueness |
| `usage_count` | integer | N | 0 | ≥ 0 | Cache (≤ 60 s lag) for shared classes: number of assignments |
| `external_reference` | text | Y | NULL | ≤ 255; UNIQUE (environment_id, attribute_id, external_reference) WHERE NOT NULL | PIM code for a choice ("COL-042") |
| ＋ standard columns | | | | | |

CHECK constraints (per `value_kind`):

```
predefined (dropdown, multiselect):  slug NOT NULL ∧ all typed columns NULL ∧ all owner_* NULL ∧ all reference_* NULL
swatch:        slug NOT NULL ∧ (swatch_hex NOT NULL ∨ swatch_asset_id NOT NULL) ∧ owner_* NULL
boolean:       slug IN ('true','false') ∧ boolean_value = (slug = 'true') ∧ owner_* NULL
reference / multi_reference:  num_nonnulls(reference_*) = 1 ∧ slug NOT NULL ∧ owner_* NULL
owned (plain_text, rich_text, numeric, date, date_time, file, url, email):
               slug IS NULL ∧ num_nonnulls(owner_product_id, owner_variant_id, owner_page_id) = 1
               ∧ the type's own column NOT NULL ∧ other typed columns NULL ∧ is_archived = false
```

Indexes:
- `UNIQUE (environment_id, attribute_id, slug) WHERE slug IS NOT NULL`
- `UNIQUE (environment_id, attribute_id, reference_product_id) WHERE reference_product_id IS NOT NULL` (and one each for the other five reference_* columns): one shared row per target
- `UNIQUE (environment_id, attribute_id, boolean_value) WHERE value_kind = 'boolean'`
- `UNIQUE (environment_id, attribute_id, unique_key) WHERE unique_key IS NOT NULL` (D: is_unique)
- `UNIQUE (environment_id, attribute_id, owner_product_id) WHERE owner_product_id IS NOT NULL` and the same for variant/page, with no exception for `rich_text`: an owner has ≤ 1 owned row per attribute because all owned types, rich text included, are single-valued (F06.1 builds it this way; an earlier draft excluded `rich_text`).
- `(environment_id, attribute_id, sort_order)` (picker ordering)
- `(environment_id, attribute_id, numeric_value_base) WHERE numeric_value_base IS NOT NULL` (range facets / sort)
- `(environment_id, attribute_id, date_value)`, `(environment_id, attribute_id, date_time_value)`
- `GIN (environment_id, previous_slugs)`
- Trigram on `name` (value search in pickers)
- `(environment_id, file_asset_id)`, `(environment_id, swatch_asset_id)` (asset usage lookup)

Notes:
- The owner FKs are cascading so purging a product (F07 30-day purge) removes its owned values. Soft-deleting a product does not touch values.
- All owned types are **single-valued** per owner and attribute. Multi-valued types (multiselect, multi_reference) are always predefined or shared-per-target.

### 5.4 `attribute_value_translation`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `attribute_value_id` | uuid | N | | PK part; FK → attribute_value.id ON DELETE CASCADE | |
| `locale` | text | N | | PK part | |
| `name` | text | Y | NULL | ≤ 255 | Predefined/boolean labels. For reference rows ignored (target's own translation is used). |
| `plain_text` | text | Y | NULL | same max as source | Owned plain_text values |
| `rich_text` | jsonb | Y | NULL | sanitized | Owned rich_text values |
| `rich_text_plaintext` | text | Y | NULL | derived | |
| `translated_by` | enum(human\|machine) | N | `human` | | |
| `status` | enum(draft\|published) | N | `published` | | |
| `source_hash` | text | N | | sha256 of default-locale (name, plain_text, rich_text) | |
| `updated_at` | timestamptz | N | now() | | |

PK `(attribute_value_id, locale)`. Index `(environment_id, locale)`.

Translatability by input type: see §5.13 (only `name` of predefined/boolean values and the `plain_text`/`rich_text` of owned values are translatable; numbers, dates, files, URLs, emails and references are not).

The texts an owner holds are translated through the owner's module (`page.translate`, F21), which calls `translate(owner, entries, {locale, status, translated_by})` and `translations(kind, owner_ids)` of the assignment service. A cleared text takes its translations with it; a changed one keeps them, marked as outdated by `source_hash`. The storefront projection serves the published ones. The texts of products and variants use the same service once F07 exposes them.

### 5.5 `attribute_group` (prefix `atg`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | | |
| `name` [T] | text | N | | 1–100 | "Fabric & Care" |
| `slug` | text | N | slugify(name) | UNIQUE (environment_id, slug) | |
| `description` [T] | text | Y | NULL | ≤ 500 | Optional intro shown above the storefront spec table |
| `sort_order` | integer | N | 0 | | Global default order of groups (dashboard sections, storefront tables) |
| `is_collapsed_by_default` | boolean | N | false | | Dashboard card initially collapsed |
| `visible_in_storefront` | boolean | N | true | | If false, attributes are still returned but `group` is null in storefront output |
| `applies_to` | enum(product_type\|page_type\|customer_type\|both\|any) | N | `product_type` | | Which attribute families can use it (`both` = product + page; `any` = all three) |
| ＋ standard columns | | | | | |

Indexes: `UNIQUE (environment_id, slug)`, `(environment_id, sort_order)`.

### 5.6 `attribute_group_translation` — **NEW, not in registry**

Needed because group names are shown in storefront specification tables. Listed in Open questions (OQ-F06-01).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `attribute_group_id` | uuid | N | | PK part; FK → attribute_group.id ON DELETE CASCADE | |
| `locale` | text | N | | PK part | |
| `name` | text | Y | NULL | ≤ 100 | |
| `description` | text | Y | NULL | ≤ 500 | |
| `translated_by` | enum(human\|machine) | N | `human` | | |
| `status` | enum(draft\|published) | N | `published` | | |
| `source_hash` | text | N | | | |
| `updated_at` | timestamptz | N | now() | | |

### 5.7 `product_type` (prefix `pty`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | | |
| `name` | text | N | | 1–255; UNIQUE (environment_id, lower(name)) | Internal name ("T-shirt"). Not translated (dashboard-only concept; storefront exposes slug and name for filtering). |
| `slug` | text | N | slugify(name) | UNIQUE (environment_id, slug) | |
| `description` | text | Y | NULL | ≤ 2 000 | Internal guidance for catalog managers (shown in product create dialog) |
| `kind` | enum(standard\|gift_card\|bundle\|digital\|service) | N | `standard` | immutable while products exist (`KIND_LOCKED`) | Behavior family (§6.4) |
| `has_variants` | boolean | N | true | change rules §8.8.5 | If false, products have exactly one (default) variant and the matrix UI is hidden |
| `is_shipping_required` | boolean | N | true | forced false when kind ∈ (digital, service) | Drives F15/F17 shipping step |
| `tax_class_id` | uuid | Y | NULL | FK → tax_class.id ON DELETE SET NULL | Default tax class (product may override, F07) |
| `default_weight_grams` | numeric(12,3) | Y | NULL | ≥ 0, ≤ 10 000 000 | Fallback weight when variant and product weights are null |
| `default_length_mm` | numeric(10,2) | Y | NULL | ≥ 0 | Fallback dimensions (F17 packaging) |
| `default_width_mm` | numeric(10,2) | Y | NULL | ≥ 0 | |
| `default_height_mm` | numeric(10,2) | Y | NULL | ≥ 0 | |
| `track_inventory_default` | boolean | Y | NULL | NULL = store default (F05); forced false for kind = service | Default `product_variant.track_inventory` for new variants |
| `variant_name_template` | text | Y | NULL | ≤ 255; tokens `{<attribute-slug>}` must be selection attributes of this type; plus `{sku}` | Auto variant name when variant name is empty, e.g. `"{color} / {size}"` (§8.13) |
| `sku_template` | text | Y | NULL | ≤ 255; token grammar §8.14 | Used by F07 matrix generator / default variant |
| `variant_selection_count` | smallint | N | 0 | 0..5 (cache, transactional) | Number of selection attributes |
| `product_count` | integer | N | 0 | ≥ 0 (cache, ≤ 60 s lag) | Non-deleted products of this type |
| `external_reference` | text | Y | NULL | UNIQUE (environment_id, external_reference) WHERE NOT NULL | |
| ＋ standard columns | | | | | |

Indexes: `UNIQUE (environment_id, slug)`, `UNIQUE (environment_id, lower(name))`, `(environment_id, kind)`, `UNIQUE (environment_id, external_reference) WHERE NOT NULL`.

### 5.8 `product_type_attribute` (product-level)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `product_type_id` | uuid | N | | PK part; FK → product_type.id ON DELETE CASCADE | |
| `attribute_id` | uuid | N | | PK part; FK → attribute.id ON DELETE CASCADE; attribute.attribute_type = product_type | |
| `sort_order` | integer | N | 0 | dense 0..n−1 per type | Editor and storefront order |
| `attribute_group_id` | uuid | Y | NULL | FK → attribute_group.id ON DELETE SET NULL | Group override. NULL → attribute.attribute_group_id |
| `value_required_override` | boolean | Y | NULL | | NULL → attribute.value_required |
| `is_key_spec` | boolean | N | false | ≤ 6 per type across both levels (`KEY_SPEC_LIMIT_EXCEEDED`) | Key specification, shown first on the product page in type order (B1A.4) |
| `created_at` | timestamptz | N | now() | | |
| `created_by` | actor_ref | Y | | | |

PK `(product_type_id, attribute_id)`. Indexes: `(environment_id, attribute_id)` (usage lookups), `(environment_id, product_type_id, sort_order)`.
Constraint: `(product_type_id, attribute_id)` must not exist in `product_type_variant_attribute` (trigger; error `ATTRIBUTE_ALREADY_ASSIGNED`). Max 200 rows per type.

### 5.9 `product_type_variant_attribute` (variant-level)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `product_type_id` | uuid | N | | PK part; FK → product_type.id ON DELETE CASCADE | |
| `attribute_id` | uuid | N | | PK part; FK → attribute.id ON DELETE CASCADE; attribute.attribute_type = product_type | |
| `sort_order` | integer | N | 0 | dense | Order in variant editor. For selection attributes it is also the **axis order** (matrix generator nesting, storefront picker order, name template default). |
| `is_variant_selection` | boolean | N | false | only if attribute.input_type ∈ (dropdown, swatch, boolean, numeric) (`SELECTION_NOT_SUPPORTED_FOR_INPUT_TYPE`); ≤ 5 per type (`SELECTION_LIMIT_EXCEEDED`); only if product_type.has_variants | Variant axis |
| `selection_display` | enum(auto\|dropdown\|buttons\|swatch\|image) | N | `auto` | `swatch` only for swatch attributes; `image` = use variant media thumbnails | Storefront picker hint. `auto` = swatch→swatch, boolean→buttons, ≤ 8 values→buttons, else dropdown |
| `attribute_group_id` | uuid | Y | NULL | FK → attribute_group.id ON DELETE SET NULL | |
| `value_required_override` | boolean | Y | NULL | ignored for selection attributes (always required on save) | |
| `is_key_spec` | boolean | N | false | as §5.8 | Key specification (B1A.4) |
| `created_at` | timestamptz | N | now() | | |
| `created_by` | actor_ref | Y | | | |

PK `(product_type_id, attribute_id)`. Indexes: `(environment_id, attribute_id)`, `(environment_id, product_type_id, sort_order)`, `(environment_id, product_type_id) WHERE is_variant_selection`.
Max 50 rows per type (≤ 5 selection).

### 5.10 `product_attribute_value`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `product_id` | uuid | N | | PK part; FK → product.id ON DELETE CASCADE | Owner |
| `attribute_id` | uuid | N | | PK part; FK → attribute.id ON DELETE CASCADE | Must be in `product_type_attribute` of the product's type (`ATTRIBUTE_NOT_IN_PRODUCT_TYPE`) |
| `attribute_value_id` | uuid | N | | PK part; FK → attribute_value.id ON DELETE CASCADE; attribute_value.attribute_id = attribute_id | |
| `sort_order` | smallint | N | 0 | 0..99 | Order of multiple values (multiselect, multi_reference) as entered |
| `created_at` | timestamptz | N | now() | | |

PK `(product_id, attribute_id, attribute_value_id)`.
Indexes: `(environment_id, attribute_value_id, product_id)` (facets, usage, "products with value"), `(environment_id, attribute_id, product_id)`.
Invariant (deferred constraint trigger): for single-valued input types at most one row per `(product_id, attribute_id)`. For owned values, `attribute_value.owner_product_id = product_id`.

### 5.11 `variant_attribute_value`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `variant_id` | uuid | N | | PK part; FK → product_variant.id ON DELETE CASCADE | Owner |
| `product_id` | uuid | N | | FK → product.id ON DELETE CASCADE; = variant.product_id (denormalized, kept in sync, variants never move between products) | Enables per-product combination checks and "any variant matches" queries |
| `attribute_id` | uuid | N | | PK part; must be in `product_type_variant_attribute` of the product's type | |
| `attribute_value_id` | uuid | N | | PK part; FK → attribute_value.id ON DELETE CASCADE | |
| `sort_order` | smallint | N | 0 | 0..99 | |
| `created_at` | timestamptz | N | now() | | |

PK `(variant_id, attribute_id, attribute_value_id)`.
Indexes: `(environment_id, attribute_value_id, variant_id)`, `(environment_id, product_id, attribute_id)`, `(environment_id, attribute_id, variant_id)`.
Invariants: single-valued rule as above. Selection attributes always single-valued (they are dropdown/swatch/boolean/numeric).

### 5.12 `page_attribute_value`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `page_id` | uuid | N | | PK part; FK → page.id ON DELETE CASCADE | Owner (F21) |
| `attribute_id` | uuid | N | | PK part; must be in `page_type_attribute` (F21) of the page's type; attribute.attribute_type = page_type | |
| `attribute_value_id` | uuid | N | | PK part; FK → attribute_value.id ON DELETE CASCADE | |
| `sort_order` | smallint | N | 0 | | |
| `created_at` | timestamptz | N | now() | | |

PK `(page_id, attribute_id, attribute_value_id)`. Indexes: `(environment_id, attribute_value_id, page_id)`, `(environment_id, attribute_id, page_id)`.

### 5.12a `customer_attribute_value` — NEW (03 C-20)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `customer_id` | uuid | N | | PK part; FK → customer.id ON DELETE CASCADE | Owner (F14) |
| `attribute_id` | uuid | N | | PK part; must be in `customer_type_attribute` (F14) of the customer's type; attribute.attribute_type = customer_type | |
| `attribute_value_id` | uuid | N | | PK part; FK → attribute_value.id ON DELETE CASCADE | Free-form values are owned rows (as for pages) |
| `sort_order` | smallint | N | 0 | | |
| `created_at` | timestamptz | N | now() | | |

PK `(customer_id, attribute_id, attribute_value_id)`. Indexes: `(environment_id, attribute_value_id, customer_id)`, `(environment_id, attribute_id, customer_id)`.
Customer values are **personal data**: included in the F14 GDPR export section `customer.attributes`, deleted by the F14 erasure pipeline (owned value rows hard-deleted, `file` assets released via `asset_usage.sync`), excluded from webhook payloads unless the subscriber holds `customers:read`.

### 5.13 Input-type specification (normative)

Each subsection defines: **storage**, **`input_config` schema** (validation options and limits), **value input** (API, see §8.1 for the envelope), **storefront output**, **facet**, **translation**, **sorting**, **search default**, **editor** (detailed in §12.4).

Shared `input_config` keys allowed for all types: none. Unknown keys → `INVALID` (`field: input_config.<key>`).

#### 5.13.1 `dropdown` (single choice, predefined)

| Aspect | Specification |
|---|---|
| Storage | Shared `attribute_value` rows (`name`, `slug`, `sort_order`, `is_archived`). One assignment row per owner. |
| input_config | `{ "allow_inline_values": bool (default true), "inline_values_require_permission": "attributes:write" \| "products:write" (default "products:write") }` |
| Value input | `{"dropdown": {"value": "atv_…" \| "slug:red" \| "ext:COL-042" \| {"new": "Burgundy"}}}`. `new` creates a choice (if allowed) with slug from name and reuses an existing value when the slug or a case-insensitive name already exists. |
| Validation | Value belongs to the attribute (`VALUE_NOT_IN_ATTRIBUTE`). Archived values can't be newly assigned (`VALUE_ARCHIVED`), but an owner already holding the value keeps it on re-save. Inline creation disabled → `INLINE_VALUE_CREATION_DISABLED`. |
| Storefront output | `{"id":"atv_…","slug":"red","name":"Red"}` |
| Facet | term, single-select semantics in UI but OR across selected values allowed. `facet_display` auto → checkbox. |
| Translation | `name` [T] |
| Sorting (owners) | By value position: `sort_order` (manual) or name/numeric-aware per `value_sort`. Owners without a value sort last. |
| Search default | `medium` (value name indexed) |
| Selection axis | Yes |

#### 5.13.2 `multiselect` (multiple choices, predefined)

| Aspect | Specification |
|---|---|
| Storage | Shared choices. N assignment rows per owner with `sort_order` = input order. |
| input_config | `{ "allow_inline_values": bool (default true), "inline_values_require_permission": …, "min_values": int ≥ 0 (default 0), "max_values": int 1..100 (default 100) }`, `min_values ≤ max_values` |
| Value input | `{"multiselect": {"values": ["slug:cotton", "atv_…", {"new":"Hemp"}]}}`. Duplicates are removed (first occurrence wins). Empty array clears. |
| Validation | Count within [min_values, max_values] → `TOO_FEW_VALUES` / `TOO_MANY_VALUES` (min_values only enforced by the publish gate when > 0 and the attribute is required; on save only max is enforced). |
| Storefront output | Array of value objects, ordered by `sort_order` of the assignment (as entered) |
| Facet | term, OR within attribute. Optional `match: all` in filter input for AND within attribute. |
| Translation | `name` [T] |
| Sorting | Not sortable (owners can't be sorted by a multiselect) |
| Search default | `medium` |
| Selection axis | No |

#### 5.13.3 `swatch` (single choice with color and/or image)

| Aspect | Specification |
|---|---|
| Storage | Shared choices with `swatch_hex` and/or `swatch_asset_id` |
| input_config | `{ "swatch_mode": "color" \| "image" \| "color_or_image" (default "color_or_image"), "allow_inline_values": false (fixed: swatch values need a color, so they can't be created inline) }` |
| Value create/update | `{"name":"Navy","slug":"navy","swatch_hex":"#1F2A44","swatch_asset":"ast_…"}`. Mode `color` requires hex. Mode `image` requires an asset (image kind, status ready). Mode `color_or_image` requires at least one. Hex accepts `#RGB`, `#RRGGBB`, `#RRGGBBAA` (normalized to upper-case 6/8 digits). |
| Value input (assignment) | `{"swatch": {"value": "slug:navy"}}` |
| Storefront output | `{"id","slug","name","swatch":{"hex":"#1F2A44","image":{"url":"…","alt":"…","width":64,"height":64}|null}}` with image rendition `swatch_64` (F09 preset) |
| Facet | term with color chips. `facet_display` auto → swatch. |
| Translation | `name` [T] |
| Sorting | As dropdown |
| Search default | `medium` |
| Selection axis | Yes (`selection_display` auto → swatch) |

#### 5.13.4 `boolean`

| Aspect | Specification |
|---|---|
| Storage | Exactly two system rows created with the attribute: slug `true` (name "Yes", boolean_value true, sort 0) and slug `false` (name "No", sort 1). They can't be deleted, archived or added to. Their `name` can be renamed and translated. |
| input_config | `{ "false_means_unset": bool (default false) }`: if true, assigning `false` stores no row (useful for "Is organic" flags where absence = no) |
| Value input | `{"boolean": true \| false \| null}` |
| Validation | Must be JSON boolean or null. Required boolean is satisfied by either value unless `false_means_unset` (then only `true` satisfies). |
| Storefront output | `{"id","slug":"true","name":"Yes","boolean":true}` |
| Facet | boolean facet with counts for true/false. `facet_display` auto → toggle. |
| Translation | `name` [T] |
| Sorting | false < true; unset last |
| Search default | `none` |
| Selection axis | Yes (e.g. "With engraving: Yes/No") |

#### 5.13.5 `plain_text`

| Aspect | Specification |
|---|---|
| Storage | Owned row, `plain_text`, `name` = first 255 chars |
| input_config | `{ "min_length": int ≥ 0 (default 0), "max_length": int 1..10000 (default 255), "multiline": bool (default false), "regex": string ≤ 500 (RE2 syntax, anchored implicitly), "regex_message": string ≤ 200 (shown on mismatch; translatable via metadata `regex_message_<locale>`), "trim": bool (default true), "transform": "none" \| "uppercase" \| "lowercase" (default none) }` |
| Value input | `{"plain_text": "Imported from Portugal"}`. Empty string after trim = clear. |
| Validation | Length (characters, NFC-normalized) → `VALUE_TOO_SHORT` / `VALUE_TOO_LONG`. Regex → `VALUE_PATTERN_MISMATCH` with `message = regex_message`. Control characters except `\n` (multiline only) are rejected (`INVALID`). |
| Storefront output | `{"plain_text":"Imported from Portugal"}` in requested locale with fallback |
| Facet | none (filterable_in_dashboard supports `eq`/`contains`) |
| Translation | `plain_text` [T] per owner value. Exception: when `is_unique` or regex is set, the value is treated as a code and **not translatable** (dashboard hides the translate action). |
| Sorting | Lexicographic (collation of locale), case-insensitive |
| Search default | `low` |
| Uniqueness | `is_unique` allowed. unique_key = lower(trim(value)). |

#### 5.13.6 `rich_text`

| Aspect | Specification |
|---|---|
| Storage | Owned row, `rich_text` jsonb + `rich_text_plaintext`, `name` = plaintext first 255 chars |
| input_config | `{ "max_length": int 1..50000 (plaintext characters, default 10000), "allowed_blocks": ["paragraph","header","list","quote","delimiter","table","image","embed"] (default ["paragraph","header","list","quote","delimiter"]), "allowed_inline": ["bold","italic","underline","link","code"] (default all), "header_levels": [2,3,4] (default [2,3,4]) }` |
| Value input | `{"rich_text": {"blocks":[{"type":"paragraph","data":{"text":"Machine wash <b>30°</b>"}}]}}` |
| Validation | Block types and inline marks allowed. Sanitizer strips scripts, event handlers and disallowed tags. Links must be http(s)/mailto. Image blocks must reference `asset` IDs (status ready). Plaintext length → `VALUE_TOO_LONG`. Max 500 blocks. |
| Storefront output | `{"rich_text":{…blocks…},"plaintext":"…"}` |
| Facet | none |
| Translation | `rich_text` [T] |
| Sorting | Not sortable |
| Search default | `low` |

#### 5.13.7 `numeric` (with unit)

| Aspect | Specification |
|---|---|
| Storage | Owned row: `numeric_value` (as entered, in attribute.unit), `numeric_value_base` (base unit), `name` = formatted value + unit (e.g. "15.6 in") |
| input_config | `{ "min": decimal string, "max": decimal string, "decimal_places": int 0..6 (default 2), "step": decimal string > 0 (optional; value must be min + k·step within tolerance 1e-9), "integer_only": bool (default false; implies decimal_places 0), "display_unit_metric": unit code (optional), "display_unit_imperial": unit code (optional) }`. min/max are in attribute.unit. |
| Value input | `{"numeric": "15.6"}` (string decimal; JSON numbers also accepted and converted via their decimal text) or `{"numeric": {"value":"39.6","unit":"cm"}}` to enter in another unit of the same system (converted to attribute.unit then rounded to decimal_places) |
| Validation | Parsable decimal, finite (`INVALID`). Decimal places > config → rounded HALF_UP only for unit-converted input; direct input with too many places → `VALUE_TOO_PRECISE`. Range → `VALUE_OUT_OF_RANGE` (details min/max). Unit of another system → `UNIT_INCOMPATIBLE`. |
| Storefront output | `{"numeric":{"value":"15.6","unit":"in","unit_system":"length","base_value":"396.24","base_unit":"mm","display":"15.6 in","converted":{"value":"39.6","unit":"cm","display":"39.6 cm"}}}`. `converted` is present when the request asks `unit_system=metric\|imperial` and it differs from the stored system, or `units={"length":"cm"}` is passed. |
| Facet | range (min/max over visible owners in channel; optional buckets §8.12.3). `facet_display` auto → range_slider. |
| Translation | not translatable (custom `unit_label` is) |
| Sorting | By `numeric_value_base`; unset last |
| Search default | `none` (values like "16 GB" may be indexed as tokens when weight ≠ none) |
| Selection axis | Yes. Axis identity = `numeric_value_base` rounded to 9 places, so "1 l" and "1000 ml" are the same axis value. |
| Uniqueness | `is_unique` allowed (unique_key = base value text) |

**Unit catalog** (code → factor to base unit; base unit first):

| unit_system | Base | Units (code = factor) |
|---|---|---|
| weight | `g` | `mg`=0.001, `g`=1, `kg`=1000, `t`=1 000 000, `oz`=28.349523125, `lb`=453.59237, `st`=6350.29318 |
| length | `mm` | `mm`=1, `cm`=10, `dm`=100, `m`=1000, `km`=1 000 000, `in`=25.4, `ft`=304.8, `yd`=914.4, `mi`=1 609 344 |
| area | `mm2` | `mm2`=1, `cm2`=100, `dm2`=10 000, `m2`=1 000 000, `ha`=1e10, `km2`=1e12, `in2`=645.16, `ft2`=92 903.04, `yd2`=836 127.36, `acre`=4 046 856 422.4 |
| volume | `ml` | `ml`=1, `cl`=10, `dl`=100, `l`=1000, `m3`=1 000 000, `cm3`=1, `tsp`=4.92892159375, `tbsp`=14.78676478125, `fl_oz`=29.5735295625, `cup`=236.5882365, `pt`=473.176473, `qt`=946.352946, `gal`=3785.411784, `ft3`=28 316.846592, `in3`=16.387064 |
| temperature | `c` | `c`, `f` (°C = (°F − 32) × 5/9), `k` (°C = K − 273.15). Affine, not factor-based. |
| time | `s` | `ms`=0.001, `s`=1, `min`=60, `h`=3600, `day`=86 400, `week`=604 800, `month`=2 629 746 (avg Gregorian), `year`=31 556 952 |
| data_size | `b` | `b`=1, `kb`=1000, `mb`=1e6, `gb`=1e9, `tb`=1e12, `kib`=1024, `mib`=1 048 576, `gib`=1 073 741 824, `tib`=1 099 511 627 776 |
| custom | — | No conversion. `unit_label` [T] displayed. base = value. |
| none | — | Unitless number. base = value. |

Imperial/metric display mapping (used when the storefront asks for a `unit_system` and the attribute has no explicit `display_unit_*`):

| System | Metric display | Imperial display |
|---|---|---|
| weight | g if base < 1000 else kg | oz if base < 453.59237 else lb |
| length | mm if < 10, cm if < 1000, else m | in if < 304.8, else ft |
| area | cm2 if < 1e6 else m2 | in2 if < 92 903.04 else ft2 |
| volume | ml if < 1000 else l | fl_oz if < 3785.41 else gal |
| temperature | c | f |
| time, data_size, custom, none | unchanged | unchanged |

Display rounding: converted values are rounded HALF_UP to the attribute's `decimal_places` (min 1 when converting to a larger unit). Locale-aware number formatting is the storefront's job. The API returns decimal strings with `.`.

#### 5.13.8 `date`

| Aspect | Specification |
|---|---|
| Storage | Owned row `date_value`, `name` = ISO date |
| input_config | `{ "min_date": "YYYY-MM-DD" \| "today" \| "today-<N>d" \| "today+<N>d", "max_date": same }`. Relative bounds are evaluated in the store timezone (F05) at validation time. |
| Value input | `{"date": "2026-03-31"}` |
| Validation | ISO-8601 calendar date (`INVALID`), within bounds (`VALUE_OUT_OF_RANGE`) |
| Storefront output | `{"date":"2026-03-31"}` |
| Facet | range (date). `facet_display` auto → date_range. Relative filters allowed: `{"within_last_days":30}`. |
| Translation | no |
| Sorting | Chronological; unset last |
| Search default | `none` |
| Uniqueness | allowed |

#### 5.13.9 `date_time`

| Aspect | Specification |
|---|---|
| Storage | Owned row `date_time_value` (UTC), `name` = ISO timestamp |
| input_config | `{ "min": ISO timestamp \| "now" \| "now±<N>d", "max": …, "precision": "minute" \| "second" (default minute; seconds truncated when minute) }` |
| Value input | `{"date_time": "2026-03-31T18:00:00+02:00"}`; offset required (naïve timestamps are rejected with `INVALID`, message "Include a timezone offset"). Stored in UTC. |
| Storefront output | `{"date_time":"2026-03-31T16:00:00Z"}` |
| Facet | range (date-time) |
| Translation | no |
| Sorting | Chronological |
| Search default | `none` |

#### 5.13.10 `file`

| Aspect | Specification |
|---|---|
| Storage | Owned row `file_asset_id → asset.id` (F09). `name` = asset filename. F06 registers `asset_usage(entity_type='attribute_value', entity_id, field='file_asset_id')`. |
| input_config | `{ "allowed_mime_types": ["application/pdf","image/*", …] (default ["*/*"] minus executables), "max_file_size_bytes": int 1..104857600 (default 20971520 = 20 MB; also capped by F09 plan limit), "allowed_asset_kinds": ["document","image","video","audio","model_3d","other"] (default all) }` |
| Value input | `{"file": {"asset": "ast_…"}}` (asset uploaded via F09 first; dashboard uploads inline) or `{"file": {"url": "https://…"}}`, which creates an F09 URL-import upload session synchronously up to 10 MB, else returns `ASSET_NOT_READY` with the session ID. |
| Validation | Mime matches (`FILE_TYPE_NOT_ALLOWED`), size (`FILE_TOO_LARGE`), asset status = ready (`ASSET_NOT_READY`), asset in same environment (`NOT_FOUND`). Executable types (`application/x-msdownload`, `application/x-sh`, …) always rejected. |
| Storefront output | `{"file":{"url":"https://cdn…/size-chart.pdf","content_type":"application/pdf","name":"size-chart.pdf","size":183224}}`. URL is the public CDN URL (F09). Private assets aren't allowed for file attributes visible in storefront (`FILE_NOT_PUBLIC`). |
| Facet | none |
| Translation | no (merchants use per-locale files via a reference to a page if needed; OQ-F06-05) |
| Sorting | no |
| Search default | `none` (forced) |

#### 5.13.11 `reference` and 5.13.12 `multi_reference`

| Aspect | Specification |
|---|---|
| Storage | Shared-per-target rows: one `attribute_value` per (attribute, target). The row's `name` caches the target's display name (product name, variant "Product – Variant", category name, collection name, page title, brand name), refreshed on the target's `*.updated` event. `slug` = target slug (variant: product slug + "-" + variant SKU slugified, or the variant ID base62). Created lazily on first assignment. Orphan rows with usage 0 are garbage-collected nightly. |
| input_config | `{ "min_values": int (multi only, default 0), "max_values": int 1..100 (multi only, default 100), "allow_self_reference": bool (default false; product → same product / variant → same product's variants) }` + attribute columns `entity_type`, `reference_type_ids` |
| Value input | `{"reference": {"id": "prd_…" \| "slug:red-tee" \| "ext:ERP-1"}}`, `{"multi_reference": {"ids": [ … ]}}` (order preserved) |
| Validation | Target exists in env and is not soft-deleted (`REFERENCE_TARGET_NOT_FOUND`). The target's type (product_type_id or page_type_id) is in `reference_type_ids` when non-empty (`REFERENCE_TARGET_NOT_ALLOWED`). No self reference unless allowed (`SELF_REFERENCE`). Count limits (`TOO_MANY_VALUES`). |
| Storefront output | `{"reference":{"entity_type":"page","id":"pag_…","slug":"stella-studio","name":"Stella Studio"}}`. Multi → array. Targets not visible in the requested channel (unpublished product/collection/page) are **omitted** from storefront output. |
| Facet | term by target (label = target name in locale) |
| Translation | Not stored. Output uses the target's translated name. |
| Sorting | single `reference`: by target name; multi: no |
| Search default | `low` (target name indexed) |
| Deletion of target | Hard delete (purge) of target cascades the value row and all assignments. F06 emits `attribute.value.deleted` with `reason: "reference_target_deleted"`. Soft-deleted targets are hidden from output but the rows are kept until purge. |

#### 5.13.13 `url`

| Aspect | Specification |
|---|---|
| Storage | Owned `url_value`. `name` = URL without scheme, truncated. |
| input_config | `{ "allowed_schemes": ["https","http"] (default ["https"]), "allowed_domains": ["youtube.com", "*.vimeo.com"] (optional; suffix match with `*.`), "max_length": int ≤ 2048 (default 2048) }` |
| Value input | `{"url": "https://example.com/manual"}` |
| Validation | Absolute, parsable (WHATWG URL), scheme allowed (`URL_SCHEME_NOT_ALLOWED`), domain allowed (`URL_DOMAIN_NOT_ALLOWED`), no credentials in URL (`INVALID`) |
| Storefront output | `{"url":"https://example.com/manual"}` |
| Facet | none |
| Translation | no |
| Sorting | no |
| Search default | `none` |
| Uniqueness | allowed (unique_key = normalized lower-case host + path) |

#### 5.13.14 `email`

| Aspect | Specification |
|---|---|
| Storage | Owned `email_value` (citext) |
| input_config | `{ "allowed_domains": ["example.com"] (optional) }` |
| Value input | `{"email": "support@brand.com"}` |
| Validation | addr-spec syntax, ≤ 254 (`INVALID`, message "Enter a valid email address"); domain allow-list (`EMAIL_DOMAIN_NOT_ALLOWED`). No MX lookup. |
| Storefront output | `{"email":"support@brand.com"}` |
| Facet | none |
| Translation | no |
| Sorting | no |
| Search default | `none` |
| Uniqueness | allowed |

#### 5.13.15 Capability matrix (summary)

| input_type | Class | Multi | Axis | Facet | `filterable_in_storefront` | `is_unique` | Translatable value | Sortable owners | Default value allowed |
|---|---|---|---|---|---|---|---|---|---|
| dropdown | predefined | – | ✔ | term | ✔ | – | name | ✔ | ✔ |
| multiselect | predefined | ✔ | – | term | ✔ | – | name | – | ✔ |
| swatch | predefined | – | ✔ | term (swatch) | ✔ | – | name | ✔ | ✔ |
| boolean | system | – | ✔ | boolean | ✔ | – | name | ✔ | ✔ |
| plain_text | owned | – | – | – | – | ✔ | text | ✔ | ✔ |
| rich_text | owned | – | – | – | – | – | rich | – | ✔ |
| numeric | owned | – | ✔ | range | ✔ | ✔ | – | ✔ | ✔ |
| date | owned | – | – | range | ✔ | ✔ | – | ✔ | ✔ |
| date_time | owned | – | – | range | ✔ | – | – | ✔ | – |
| file | owned | – | – | – | – | – | – | – | – |
| reference | shared-target | – | – | term | ✔ | – | (target) | ✔ | – |
| multi_reference | shared-target | ✔ | – | term | ✔ | – | (target) | – | – |
| url | owned | – | – | – | – | ✔ | – | – | ✔ |
| email | owned | – | – | – | – | ✔ | – | – | ✔ |

### 5.14 ER diagram

```mermaid
erDiagram
    attribute ||--o{ attribute_translation : "translated"
    attribute ||--o{ attribute_value : "has values"
    attribute_value ||--o{ attribute_value_translation : "translated"
    attribute_group ||--o{ attribute_group_translation : "translated"
    attribute_group |o--o{ attribute : "default group"
    product_type ||--o{ product_type_attribute : "product-level"
    product_type ||--o{ product_type_variant_attribute : "variant-level"
    attribute ||--o{ product_type_attribute : "assigned"
    attribute ||--o{ product_type_variant_attribute : "assigned"
    attribute_group |o--o{ product_type_attribute : "group override"
    attribute_group |o--o{ product_type_variant_attribute : "group override"
    tax_class |o--o{ product_type : "default tax (F12)"
    product_type ||--o{ product : "typed (F07)"
    product ||--o{ product_variant : "variants (F07)"
    product ||--o{ product_attribute_value : "holds"
    product_variant ||--o{ variant_attribute_value : "holds"
    page ||--o{ page_attribute_value : "holds (F21)"
    attribute ||--o{ product_attribute_value : ""
    attribute ||--o{ variant_attribute_value : ""
    attribute ||--o{ page_attribute_value : ""
    attribute_value ||--o{ product_attribute_value : "assigned"
    attribute_value ||--o{ variant_attribute_value : "assigned"
    attribute_value ||--o{ page_attribute_value : "assigned"
    asset |o--o{ attribute_value : "swatch image / file (F09)"
    product |o--o{ attribute_value : "owned values / reference target"
    product_variant |o--o{ attribute_value : "owned values / reference target"
    page |o--o{ attribute_value : "owned values / reference target"
    category |o--o{ attribute_value : "reference target (F08)"
    collection |o--o{ attribute_value : "reference target (F08)"
    brand |o--o{ attribute_value : "reference target (F08)"
    page_type ||--o{ page_type_attribute : "F21"
    attribute ||--o{ page_type_attribute : "page-level (F21)"

    attribute {
        uuid id PK
        enum attribute_type
        enum input_type
        enum entity_type
        text slug UK
        jsonb input_config
        enum unit_system
        text unit
        bool value_required
        bool filterable_in_storefront
    }
    attribute_value {
        uuid id PK
        uuid attribute_id FK
        text slug
        text name
        text swatch_hex
        numeric numeric_value_base
        uuid owner_product_id FK
        uuid owner_variant_id FK
        uuid reference_page_id FK
    }
    product_type {
        uuid id PK
        enum kind
        bool has_variants
        bool is_shipping_required
        uuid tax_class_id FK
        text variant_name_template
        text sku_template
    }
    product_type_variant_attribute {
        uuid product_type_id PK
        uuid attribute_id PK
        bool is_variant_selection
        enum selection_display
        int sort_order
    }
    variant_attribute_value {
        uuid variant_id PK
        uuid attribute_id PK
        uuid attribute_value_id PK
        uuid product_id FK
    }
```

---

## 6. Business rules & invariants

### 6.1 Attributes

- **BR-F06-01** `attribute.slug` is unique per environment across both attribute types and must not equal any other attribute's `previous_slugs` entry (`UNIQUE`).
- **BR-F06-02** While `assigned_type_count = 0` (no product or page type uses the attribute), `slug` may be changed through `attribute.update`. After that, `attribute.update` with a new slug returns `SLUG_LOCKED`. Use `attribute.change_slug` with `confirm: true`, which pushes the old slug onto `previous_slugs` (max 10, oldest dropped).
- **BR-F06-03** `attribute_type` is immutable. `input_type` changes only through `attribute.convert_input_type` (§8.10). Any other attempt returns `INPUT_TYPE_IMMUTABLE`.
- **BR-F06-04** `entity_type` is immutable once any value row exists. `reference_type_ids` may be narrowed. Existing assignments that violate the new narrowing are reported by the impact preview and kept (flagged `invalid_reference` in the dashboard) until edited. Widening is always allowed.
- **BR-F06-05** `filterable_in_storefront = true` requires a facetable input type (§5.13.15) and `visible_in_storefront = true` → `NOT_FILTERABLE_TYPE` / `INVALID`. Setting `visible_in_storefront = false` forces `filterable_in_storefront = false`.
- **BR-F06-06** `is_unique` is allowed only for plain_text, numeric, url, email and date. Enabling it on an attribute with existing duplicate values fails with `ATTRIBUTE_VALUE_NOT_UNIQUE`, and `details.duplicates` lists up to 100 groups.
- **BR-F06-07** `default_value` must validate as an assignment of the attribute (§8.2), but is never validated against `is_unique` (a default on a unique attribute is rejected: `INVALID`, "Unique attributes cannot have a default value"). Defaults are not allowed for file, reference, multi_reference and date_time (§5.13.15).
- **BR-F06-08** `input_config` must validate against the type schema (§5.13). Tightening validation (e.g. lowering `max_length`) never rewrites existing values. Existing values that no longer validate are reported by `attribute.validate_existing` and flagged in editors. They are re-validated only when the owner's value is edited.
- **BR-F06-09** A `page_type` attribute can't be assigned to product types and vice versa (`ATTRIBUTE_TYPE_MISMATCH`). Reference attributes with `entity_type` in (product, product_variant) may be `page_type` attributes (pages referencing products).
- **BR-F06-10** Max 2 000 attributes per environment (plan-dependent, F03). Max 10 000 predefined values per attribute (`PLAN_LIMIT_EXCEEDED`).

### 6.2 Attribute values

- **BR-F06-11** Predefined value slugs are unique per attribute and immutable unless changed explicitly (`attribute_value.update` with `slug`). Renaming a value keeps its slug unless `regenerate_slug: true`. The old slug is pushed to `previous_slugs`.
- **BR-F06-12** Value `name` must be unique per attribute case-insensitively among predefined values (`UNIQUE`, field `name`), so pickers never show two "Navy".
- **BR-F06-13** Boolean attributes always have exactly the two system values. They can't be created, deleted or archived (`SYSTEM_VALUE`), only renamed and translated.
- **BR-F06-14** Owned values are created, updated and deleted only through the assignment service as part of an owner write. They are never listed in `attribute_value.list` (which lists shared rows) unless `include_owned=true` (admin, for diagnostics).
- **BR-F06-15** Archiving a value hides it from pickers and from `allow_inline_values` matching. It stays valid on owners that already hold it (re-saving the same value is allowed). It appears in facets only if visible products still hold it.
- **BR-F06-16** Deleting a value used by assignments requires `confirm: true` (else `DEPENDENCY` with counts). If any **variant uses it as a selection value**, deletion is blocked (`VALUE_IN_USE_AS_SELECTION`) unless `replacement_value_id` is given, in which case the operation is executed as a merge (§8.7) into the replacement.
- **BR-F06-17** Merge is allowed only within the same attribute, for predefined classes (dropdown, multiselect, swatch). The target can't be among the sources. Merge is blocked if any product would end up with two variants having the same selection signature (`MERGE_WOULD_DUPLICATE_VARIANTS`, details list product IDs and colliding variant IDs, up to 100).
- **BR-F06-18** Swatch values must satisfy `swatch_mode` (§5.13.3) at all times (`SWATCH_COLOR_REQUIRED` / `SWATCH_IMAGE_REQUIRED`).

### 6.3 Product types & attribute assignment

- **BR-F06-19** An attribute appears at most once per product type, either in `product_type_attribute` or in `product_type_variant_attribute` (`ATTRIBUTE_ALREADY_ASSIGNED`). Moving it between levels uses `product_type.move_attribute_level` (§8.8.4).
- **BR-F06-20** Limits per type: ≤ 200 product-level attributes, ≤ 50 variant-level attributes, ≤ 5 selection attributes (`SELECTION_LIMIT_EXCEEDED`, `PLAN_LIMIT_EXCEEDED` for the others).
- **BR-F06-21** Selection attributes must be of input type dropdown, swatch, boolean or numeric (`SELECTION_NOT_SUPPORTED_FOR_INPUT_TYPE`), and only when `has_variants = true` (`SELECTION_REQUIRES_VARIANTS`).
- **BR-F06-22** **Variants never have variants.** No table or API relates a variant to a parent variant. A variant's attribute assignments are restricted to the variant-attribute set of its product's type (`ATTRIBUTE_NOT_IN_PRODUCT_TYPE`). A product's assignments are restricted to the product-level set.
- **BR-F06-23** Adding a **selection** attribute to a type (new variant attribute with `is_variant_selection = true`, or toggling an existing one on) when the type has products with variants requires `default_value_for_existing` (a value of that attribute). It is assigned to every existing variant lacking a value (`SELECTION_REQUIRES_DEFAULT`). Signatures are recomputed. Adding an axis can never create collisions.
- **BR-F06-24** Removing a selection attribute from a type, or toggling selection off, is blocked when it would make two variants of any product share a signature (`ATTRIBUTE_IN_USE_AS_SELECTION`, details: colliding products). Otherwise signatures are recomputed for all variants of the type.
- **BR-F06-25** Changing `has_variants` from true to false is blocked while any non-deleted product of the type has more than one non-deleted variant (`HAS_VARIANTS_CHANGE_BLOCKED`, details.count). On success all selection flags are cleared (the attributes stay as non-selection variant attributes) and `selection_signature` becomes NULL for the type's variants. Changing false → true is always allowed. If selection attributes are later added, BR-F06-23 applies.
- **BR-F06-26** `kind` is immutable while `product_count > 0` (`KIND_LOCKED`). `kind ∈ (digital, service)` ⇒ `is_shipping_required = false` (forced, `INVALID` if true is sent). `kind = service` ⇒ `track_inventory_default = false`.
- **BR-F06-27** A product type with products can't be deleted (`DEPENDENCY`, details.product_count incl. soft-deleted products within the purge window). The dashboard offers "Move products to another type" (F07 bulk change-type) first.
- **BR-F06-28** `variant_name_template` tokens must be `{<slug>}` of selection attributes of the type, or `{sku}`. Unknown tokens → `INVALID` ("Unknown token {x}"). When a selection attribute is removed, the template is rewritten without that token (and a warning is returned).
- **BR-F06-29** Removing a non-selection attribute from a type deletes all its assignments on the type's products/variants (owned value rows deleted) after `confirm: true`. Without confirm → `DEPENDENCY` with impact counts.
- **BR-F06-30** Reordering assignments rewrites `sort_order` densely. Selection attribute order defines axis order (matrix generator nesting, storefront picker order).

### 6.4 Product kinds

| kind | Rules |
|---|---|
| `standard` | No extra constraints |
| `gift_card` | Purchasing a variant issues an F13 gift card on fulfillment (F07/F13). `is_shipping_required` editable (physical card vs e-card, default false on create when kind=gift_card). Dashboard warns if `tax_class` is not a zero/exempt class ("Gift cards are usually not taxed at sale."). |
| `bundle` | Variants of such products are bundles whose components are defined in F11 `bundle_component`. Stock availability is derived from components (F10/F11). `is_shipping_required` editable. |
| `digital` | `is_shipping_required = false` forced. Variants may have F07 `digital_content`. |
| `service` | `is_shipping_required = false`, `track_inventory_default = false` forced. Typical for installation, gift wrapping, warranty. |

### 6.5 Assignments & publish gate

- **BR-F06-31** Single-valued input types hold at most one value per owner and attribute. Multi-valued types (multiselect, multi_reference) hold ≤ `max_values` (≤ 100) rows, ordered by `sort_order`.
- **BR-F06-32** Writes are **replace semantics per attribute**: an input entry for attribute A replaces all of the owner's values for A. Attributes not mentioned are untouched. An entry with `null` / empty clears A.
- **BR-F06-33** **Save** validates: attribute belongs to the owner's type/level, value validity per type (§8.2), uniqueness (`is_unique`), max counts, and, for variants of types with selection attributes, that **every selection attribute has a value** (`VARIANT_SELECTION_INCOMPLETE`) and the **signature is unique** within the product (`DUPLICATE_VARIANT_COMBINATION`). Missing required non-selection attributes never fail a save.
- **BR-F06-34** **Publish gate** (§8.5): fails with `REQUIRED_ATTRIBUTES_MISSING` when (a) product status changes to `active`, (b) `product_channel_listing.is_published` becomes true, or (c) a variant becomes purchasable in a channel (variant_channel_listing created/updated with price and `is_available_for_purchase = true`), and the owner (product, or the relevant variants) misses any effectively required attribute. For pages (F21) the gate runs on publish.
- **BR-F06-35** Effective requiredness = `coalesce(type_assignment.value_required_override, attribute.value_required)`. Selection attributes are always required.
- **BR-F06-36** Already published owners that become incomplete through a schema change (new required attribute, value deletion) stay published. They are flagged `has_missing_required_attributes = true` in dashboard lists (computed, §8.5) and are blocked only at their next gated transition.
- **BR-F06-37** Default values are applied only on owner **create** (product.create, variant.create, page.create, matrix generator) for attributes absent from the input. They are never applied on update and never overwrite explicit `null`.
- **BR-F06-38** Assignment writes for one owner are atomic with the owner write (same transaction). Owned value rows orphaned by a replace are deleted in the same transaction.
- **BR-F06-39** Storefront never returns attributes with `visible_in_storefront = false`, nor reference targets not visible in the requested channel.
- **BR-F06-40** Every assignment change on a product or variant is reported in the owner's `product.updated` / `variant.updated` event under `data.changes.attributes` (§10). F06 does not emit separate per-assignment events.

- **BR-F06-41** (03 C-20) Attributes with `attribute_type = customer_type`: all 14 input types are allowed except `reference`/`multi_reference` with `entity_type` ∈ (category, collection) (`INVALID`). Storefront-only flags (`filterable_in_storefront`, `storefront_search_weight`, `facet_display`, `range_buckets`) must stay default (`NOT_APPLICABLE_FOR_ATTRIBUTE_TYPE`). `visible_in_storefront = true` exposes the value **only to the customer themself** (Storefront `me`), never publicly. `filterable_in_dashboard` drives the F14 customer-list filter builder.
- **BR-F06-42** Creating, updating or deleting a `customer_type` attribute or its values requires `customers:configure` instead of `attributes:write`; reading requires `attributes:read` or `customers:read`. The attribute list UI and `attribute.list` hide the `customer_type` family from principals without one of these codes.
- **BR-F06-43** Value writes for customers go through AttributeAssignmentService with owner kind `customer` (permission `customers:write`, or the customer themself through Storefront `me.update` when `customer_type_attribute.editable_by_customer`). Required-attribute validation applies on admin create/update; storefront writes skip required checks for non-editable attributes.

---

## 7. State machines

### 7.1 Predefined attribute value lifecycle

```mermaid
stateDiagram-v2
    [*] --> active : attribute_value.create / inline creation / import
    active --> archived : attribute_value.archive
    archived --> active : attribute_value.unarchive
    active --> merged : attribute_value.merge (as source)
    archived --> merged : attribute_value.merge (as source)
    active --> deleted : attribute_value.delete (confirm; not a selection value or replacement given)
    archived --> deleted : attribute_value.delete
    merged --> [*] : row removed, slug kept in target.previous_slugs
    deleted --> [*] : row + assignments removed
```

Owned values have no lifecycle of their own. They exist while the owner holds them.

### 7.2 Schema change operation (impact-guarded)

Every destructive schema change (attribute delete, value delete/merge, type attribute removal, selection toggle, level move, has_variants change, input-type conversion, unit change) follows this flow. Small changes (≤ 10 000 affected assignment rows) run synchronously in one transaction. Larger ones run as an F23 `bulk_operation` of kind `attribute_schema_change` with the attribute (or type) **locked** for other schema changes (`SCHEMA_CHANGE_IN_PROGRESS`). Owner edits continue to work during the job.

```mermaid
stateDiagram-v2
    [*] --> previewed : *.preview / dry_run=true (impact report, no writes)
    previewed --> rejected : validation blocked (collisions, selection in use, kind locked)
    previewed --> running_sync : confirm=true AND affected ≤ 10 000
    previewed --> queued : confirm=true AND affected > 10 000
    queued --> running_async : F23 worker picks job (attribute/type locked)
    running_sync --> succeeded
    running_async --> succeeded
    running_async --> failed : error → rolled back per batch, lock released
    failed --> queued : retry
    succeeded --> [*] : events emitted, caches refreshed, lock released
    rejected --> [*]
```

Async jobs process batches of 1 000 owners per transaction, re-validating the precondition per batch. A batch that would create a collision (e.g. a concurrent variant edit) is rolled back and the job ends `failed`, with `details.colliding_products`. The batches already applied stay applied (each is self-consistent). The report lists processed counts.

---

## 8. Algorithms & computations

### 8.1 Assignment service (the only writer of assignment tables)

```
AttributeAssignmentService.set(owner: {kind: product|variant|page, id}, entries: [AttributeInput], ctx) -> Result
  type = resolve owner type (product.product_type_id | product_variant.product.product_type_id | page.page_type_id)
  allowed = owner.kind == product ? product_type_attribute(type)
          : owner.kind == variant ? product_type_variant_attribute(type)
          : page_type_attribute(type)                                     # F21 table, same shape
  errors = []
  seen = set()
  for (i, entry) in entries:
     attr = resolve_attribute(entry.attribute)        # atr_ id | "slug:x" (current or previous_slugs) | "ext:x"
     if attr is None:                 errors += NOT_FOUND(field="attributes[i].attribute"); continue
     if attr.id in seen:              errors += INVALID("duplicate attribute in input"); continue
     seen.add(attr.id)
     if attr.id not in allowed:       errors += ATTRIBUTE_NOT_IN_PRODUCT_TYPE(field=…); continue
     key = the single value key present in entry (dropdown|multiselect|swatch|boolean|plain_text|…)
     if key != attr.input_type:       errors += ATTRIBUTE_VALUE_INVALID(reason="input key does not match input_type"); continue
     resolved = validate_and_resolve(attr, entry[key], owner, ctx)     # §8.2 → list of value refs or CLEAR
     if resolved.errors:              errors += resolved.errors; continue
     plan.append((attr, resolved))
  if errors: return errors (no writes)

  within the owner transaction:
    for (attr, resolved) in plan:
       old_rows = assignments(owner, attr)
       if resolved == CLEAR:
           delete old_rows; delete owned value rows of owner for attr
           continue
       if attr is predefined/boolean/reference class:
           value_ids = resolved.value_ids  (creating inline/new-reference rows as needed, see 8.1.1)
           replace rows: delete rows not in value_ids; upsert value_ids with sort_order = index
       else (owned):
           upsert attribute_value WHERE attribute_id=attr AND owner_<kind>_id=owner
              SET typed column, name = label(attr, value) (§8.4), unique_key (§8.6), base (§8.11)
           ensure single assignment row pointing to it
    if owner.kind == variant and type.has_variants:
       check_selection_complete(variant)      # VARIANT_SELECTION_INCOMPLETE
       sig = selection_signature(variant)     # §8.3
       if exists other non-deleted variant of same product with same sig: raise DUPLICATE_VARIANT_COMBINATION
       product_variant.selection_signature = sig     # F07 column
    register/unregister asset_usage for file/swatch values (F09)
    collect changes for owner event (§10.3)
  return OK(changes)
```

`references(kind: product | page, ownerIds)` is a read of the same service: which products, categories, collections, brands and pages the reference attributes of the owners name. The SEO audit uses it (F21 §8.9.2).

#### 8.1.1 Inline creation of choices

```
resolve_choice(attr, token, ctx):
  if token is "atv_…":      v = value by id; require v.attribute_id == attr.id else VALUE_NOT_IN_ATTRIBUTE
  elif token "slug:x":      v = by slug or previous_slugs
  elif token "ext:x":       v = by external_reference
  elif token is {"new": name}:
     name = trim(name); if len 0 or > 255: INVALID
     v = by lower(name) or by slugify(name)
     if v: return v (if archived → VALUE_ARCHIVED unless owner already holds it)
     if not attr.input_config.allow_inline_values or attr.input_type == swatch: INLINE_VALUE_CREATION_DISABLED
     if not ctx.has(attr.input_config.inline_values_require_permission): PERMISSION_DENIED
     if attr.value_count >= 10 000: PLAN_LIMIT_EXCEEDED
     v = insert attribute_value(name, slug = unique_slug(attr, slugify(name)), sort_order = next)
     emit attribute.value.created (source = "inline")
  if v.is_archived and not owner_already_holds(v): VALUE_ARCHIVED
  return v
```

### 8.2 Value validation per input type

```
validate_and_resolve(attr, raw, owner, ctx):
  cfg = attr.input_config
  if raw is null or raw == "" or raw == [] or raw == {"values": []}: return CLEAR
  switch attr.input_type:
    dropdown, swatch: return [resolve_choice(attr, raw.value)]
    multiselect:
       vals = dedupe([resolve_choice(attr, t) for t in raw.values])
       if len(vals) > cfg.max_values: TOO_MANY_VALUES(max)
       return vals
    boolean:
       if raw not in (true,false): INVALID
       if raw == false and cfg.false_means_unset: return CLEAR
       return [system_value(attr, raw)]
    plain_text:
       s = NFC(raw); if cfg.trim: s = trim(s)
       if s == "": return CLEAR
       if not cfg.multiline and "\n" in s: INVALID("Line breaks are not allowed")
       apply cfg.transform
       if len(s) < cfg.min_length: VALUE_TOO_SHORT ; if len(s) > cfg.max_length: VALUE_TOO_LONG
       if cfg.regex and not re2_fullmatch(cfg.regex, s): VALUE_PATTERN_MISMATCH(cfg.regex_message)
       return OWNED(plain_text = s)
    rich_text:
       doc = sanitize(raw, cfg.allowed_blocks, cfg.allowed_inline, cfg.header_levels)
       pt = plaintext(doc); if pt == "" and no media blocks: return CLEAR
       if len(pt) > cfg.max_length: VALUE_TOO_LONG ; if blocks > 500: INVALID
       return OWNED(rich_text = doc, rich_text_plaintext = pt)
    numeric:
       (val, unit) = raw is object ? (decimal(raw.value), raw.unit) : (decimal(raw), attr.unit)
       if not finite: INVALID
       if unit != attr.unit:
           if unit not in units(attr.unit_system): UNIT_INCOMPATIBLE
           val = round_half_up(convert(val, unit → attr.unit), cfg.decimal_places)
       elif scale(val) > cfg.decimal_places: VALUE_TOO_PRECISE
       if cfg.integer_only and val != floor(val): VALUE_TOO_PRECISE
       if cfg.min and val < cfg.min or cfg.max and val > cfg.max: VALUE_OUT_OF_RANGE
       if cfg.step and not is_multiple((val - (cfg.min ?? 0)), cfg.step): VALUE_STEP_MISMATCH
       return OWNED(numeric_value = val, numeric_value_base = to_base(val, attr.unit))
    date:      d = parse_iso_date(raw) else INVALID; check bounds (relative bounds in store TZ) → VALUE_OUT_OF_RANGE
    date_time: t = parse_iso_ts_with_offset(raw) else INVALID; truncate to precision; bounds
    file:
       asset = raw.asset ? load(raw.asset) : import_from_url(raw.url, max 10 MB sync)
       if asset.status != ready: ASSET_NOT_READY
       if not mime_matches(asset.mime, cfg.allowed_mime_types) or is_executable(asset.mime): FILE_TYPE_NOT_ALLOWED
       if asset.bytes > cfg.max_file_size_bytes: FILE_TOO_LARGE
       if attr.visible_in_storefront and asset.is_private: FILE_NOT_PUBLIC
       return OWNED(file_asset_id = asset.id)
    reference, multi_reference:
       targets = [resolve_target(attr.entity_type, t) for t in (raw.id ? [raw.id] : raw.ids)]   # REFERENCE_TARGET_NOT_FOUND
       for t in targets:
          if attr.reference_type_ids nonempty and type_of(t) not in attr.reference_type_ids: REFERENCE_TARGET_NOT_ALLOWED
          if is_self(owner, t) and not cfg.allow_self_reference: SELF_REFERENCE
       if multi and len(targets) > cfg.max_values: TOO_MANY_VALUES
       return [get_or_create_shared_reference_row(attr, t) for t in dedupe(targets)]
    url:   parse WHATWG; scheme ∈ cfg.allowed_schemes else URL_SCHEME_NOT_ALLOWED; host matches allowed_domains else URL_DOMAIN_NOT_ALLOWED
    email: addr-spec + domain list
  if attr.is_unique: check_unique(attr, owner, normalized) → ATTRIBUTE_VALUE_NOT_UNIQUE (details.conflicting_owner)
```

All errors carry `field = "attributes[<i>].<input_key>"` plus `details.attribute = {id, slug}` so the renderer can attach the message to the right field.

### 8.3 Selection signature (variant combination uniqueness)

Owned by F06, stored by F07 in `product_variant.selection_signature`.

```
selection_signature(variant):
  axes = product_type_variant_attribute WHERE product_type_id = type AND is_variant_selection ORDER BY attribute_id   # stable order by id, not sort_order
  if axes is empty: return NULL
  parts = []
  for a in axes:
     row = variant_attribute_value(variant, a)      # exactly one (selection complete)
     key = a.input_type in (dropdown, swatch, boolean) ? base62(row.attribute_value_id)
         : a.input_type == numeric ? canonical_decimal(round(row.value.numeric_value_base, 9))   # "1000", "396.24"
     parts.append(base62(a.id) + "=" + key)
  return hex(sha1(join(parts, "|")))
```

- Unique index (F07): `(environment_id, product_id, selection_signature) WHERE deleted_at IS NULL AND selection_signature IS NOT NULL`.
- Recomputed: on variant attribute write; for all variants of a type when the axis set changes (BR-F06-23/24); for affected variants on value merge (§8.7); on input type conversion; on unit change (base values change only if a conversion is applied, see §8.11).
- Example: Color=Red (`atv_7Gq…`), Size=M (`atv_2Lp…`) → `sha1("2xF…=7Gq…|9Ka…=2Lp…")`.

### 8.4 Generated display label (`attribute_value.name` for owned rows)

| input_type | label |
|---|---|
| plain_text | first 255 chars; "…" appended if truncated |
| rich_text | plaintext first 255 chars |
| numeric | `format(numeric_value, decimal_places) + " " + unit_symbol` (e.g. "15.6 in", "500 ml", "12 months" for custom) |
| date | ISO date |
| date_time | ISO-8601 UTC |
| file | asset original filename |
| url | URL without scheme, ≤ 255 |
| email | address |

Unit symbols: g, kg, mg, t, oz, lb, st, mm, cm, dm, m, km, in, ft, yd, mi, mm², cm², dm², m², ha, km², in², ft², yd², ac, ml, cl, dl, l, m³, cm³, tsp, tbsp, fl oz, cup, pt, qt, gal, ft³, in³, °C, °F, K, ms, s, min, h, d, wk, mo, yr, B, kB, MB, GB, TB, KiB, MiB, GiB, TiB.

### 8.5 Publish gate & completeness

```
missing_required(owner) -> [ {attribute_id, slug, name, level} ]
  type = owner type
  req = [a for a in level_attributes(type, owner.kind)
         if coalesce(assignment.value_required_override, a.value_required) or a.is_variant_selection]
  missing = []
  for a in req:
     rows = assignments(owner, a)
     if a.input_type == multiselect: ok = len(rows) >= max(1, a.input_config.min_values)
     elif a.input_type == multi_reference: ok = len(visible_rows) >= max(1, a.input_config.min_values)
     elif a.input_type == boolean and a.input_config.false_means_unset: ok = rows has value true
     else: ok = len(rows) >= 1
     if not ok: missing.append(a)
  return missing

publish_gate(product, context):                     # context ∈ {activate, channel_publish(channel), variant_purchasable(variant, channel)}
  issues = []
  if context in (activate, channel_publish):
      issues += [(product, a) for a in missing_required(product)]
  if context == channel_publish(ch):
      for v in product.variants (non-deleted) with vcl(v, ch) where price NOT NULL and is_available_for_purchase:
          issues += [(v, a) for a in missing_required(v)]
  if context == variant_purchasable(v, ch):
      issues += [(v, a) for a in missing_required(v)]
      if product listing in ch is published: issues += [(product, a) for a in missing_required(product)]
  if issues: raise REQUIRED_ATTRIBUTES_MISSING(details = [{owner: prefixed id, attribute: atr_…, slug, name}])
```

Computed flag (dashboard detail readiness indicator and F07 lists): `has_missing_required_attributes` = `missing_required(product) ≠ ∅ ∨ ∃ variant with missing_required ≠ ∅`. F06 exposes it through `CompletenessService.evaluate(owner_ids[])`. Detail views evaluate it on read. List pages batch-evaluate it (one set-based query per page of ≤ 100 products, using the `(environment_id, attribute_id, product_id)` indexes). No persisted column exists in v1. Filtering lists by "incomplete" across the whole catalog is listed as OQ-F06-06.

### 8.6 Uniqueness (`is_unique`)

```
unique_key(attr, value):
  plain_text → lower(trim(NFC(s)))
  numeric    → canonical_decimal(numeric_value_base)
  url        → lower(host) + path + ("?" + query if query) (scheme and trailing "/" removed)
  email      → lower(address)
  date       → ISO date
Scope: attribute-wide (an attribute is used at exactly one level per type, but it may be product-level in type A and
       variant-level in type B; uniqueness spans all owners of the attribute in the environment).
Soft-deleted owners (F07 deleted_at) still hold their rows until purge → still block. The error details include the
conflicting owner and whether it is soft-deleted, so the UI can suggest restoring or purging it.
```

Enforced by the partial unique index `(environment_id, attribute_id, unique_key)`. Concurrent inserts resolve via the index (error mapped to `ATTRIBUTE_VALUE_NOT_UNIQUE`).

### 8.7 Merge values

```
merge(attr, target_id, source_ids[], confirm, dry_run):
  require attr.input_type in (dropdown, multiselect, swatch); target ∉ sources; all belong to attr
  impact = count assignments per level for sources
  if attr used as selection attribute in any type:
     for each product P having ≥2 variants where some variant holds a source value:
        simulate: for each variant compute signature with sources → target
        if duplicates within P: collisions.append(P, variant ids)
     if collisions: raise MERGE_WOULD_DUPLICATE_VARIANTS(details.collisions[:100])
  if dry_run or not confirm: return impact (+ collisions = [])
  for each table in (product_attribute_value, variant_attribute_value, page_attribute_value):
     # owner already has target → drop the source row; else re-point
     DELETE FROM t s WHERE s.attribute_value_id IN sources
        AND EXISTS (SELECT 1 FROM t x WHERE x.owner = s.owner AND x.attribute_value_id = target)
     UPDATE t SET attribute_value_id = target WHERE attribute_value_id IN sources
     (multiselect sort_order: keep the smallest sort_order of merged rows per owner; renumber densely)
  target.previous_slugs = dedupe(target.previous_slugs + source slugs + source previous_slugs)[-10:]
  for each locale: keep target translation; if target has none and a source has one, copy it (status=draft)
  if any source had external_reference and target has none: copy the first one (others dropped; listed in result)
  DELETE sources; renumber attribute sort_order
  recompute signatures for affected variants (cannot collide, checked above)
  emit attribute.values_merged {attribute, target, sources[], affected: {products, variants, pages}}
  enqueue search/facet refresh for affected owners; F08 smart collections re-evaluate rules referencing sources
  (rules are rewritten: source IDs replaced by target ID — F08 listens to attribute.values_merged)
```

**Duplicate finder** (`attribute_value.find_duplicates`): groups predefined values of an attribute by (a) equal `normalize(name)` = lower, trimmed, diacritics removed, whitespace/punctuation collapsed; (b) Levenshtein distance ≤ 2 for names ≥ 5 chars; (c) equal swatch_hex. Returns groups with a suggested target (the value with the highest usage_count).

### 8.8 Impact analysis for schema changes

All operations accept `dry_run: true` returning an `ImpactReport`:

```json
{
  "operation": "product_type.remove_attributes",
  "blocked": false,
  "blocking_reasons": [],
  "affected": {
    "product_types": 1, "products": 3120, "variants": 0, "pages": 0,
    "assignments": 3120, "owned_values_deleted": 3120,
    "published_products": 2870, "products_becoming_incomplete": 0
  },
  "references": {
    "collection_rules": [{"collection": "col_…", "name": "Organic cotton"}],
    "category_facet_configs": [{"category": "cat_…", "name": "T-shirts"}],
    "promotion_rules": [{"promotion": "prm_…", "name": "Summer linen −20%"}],
    "voucher_applicability": [], "relation_rules": [], "search_settings": true
  },
  "execution": "sync",
  "warnings": ["Variant name template '{color} / {fit}' will become '{color}'."]
}
```

`references` are gathered from registered **reference providers** (F08, F11, F13, F22 register a callback `references(attribute_id | value_ids)`). References don't block. After the change, consumers receive events and degrade gracefully: rules referencing deleted attributes/values are flagged invalid in their own module.

#### 8.8.1 Add attributes to a type

```
assign(type, level, attribute_ids[], options{is_variant_selection, group_id, required_override, apply_default_to_existing})
  validate types, limits, not already assigned (either level), attribute_type = product_type
  if level == variant and is_variant_selection:
      validate input type, has_variants, selection count ≤ 5
      if type has variants: require default_value_for_existing (BR-F06-23)
  insert rows at end of sort order
  if apply_default_to_existing and attribute.default_value: backfill owners lacking a value (bulk if > 10k)
  impact: products_becoming_incomplete = (required and no default) ? count(active products of type) : 0
  emit product_type.attributes_changed {added:[…]}
```

#### 8.8.2 Remove attributes from a type

```
unassign(type, attribute_ids[], confirm)
  for selection attributes: simulate signatures without the axis → collisions → ATTRIBUTE_IN_USE_AS_SELECTION
  count assignments on owners of the type
  if count > 0 and not confirm: DEPENDENCY(impact)
  delete assignments for owners of that type (owned value rows deleted); delete type rows; renumber
  rewrite variant_name_template; recompute signatures if axis removed
  emit product_type.attributes_changed {removed:[…]}
```

#### 8.8.3 Toggle selection

- **On**: input type eligible, ≤ 5, has_variants. Every variant of the type must have a value or `default_value_for_existing` is given. Recompute signatures (no collision possible).
- **Off**: simulate signatures without it. Collisions → blocked. Else recompute.

#### 8.8.4 Move attribute between levels

```
move_attribute_level(type, attribute_id, to: product|variant, strategy, confirm)
  product → variant:
     for each product P of type with value(s) for A: copy the same value(s) to every non-deleted variant of P
        (owned values are duplicated per variant; shared values re-used)
     delete product-level assignments; move the type row (keeps group/required override; sort appended)
  variant → product:
     requires A not a selection attribute (toggle off first)
     strategy ∈ {require_identical (default), take_default_variant, take_first_non_empty}
     require_identical: for each product, all variants with a value must hold identical value sets, else blocked
        → VALUES_DIFFER_ACROSS_VARIANTS (details products[:100])
     copy chosen value to product, delete variant assignments, move type row
  Note: if A is also used by OTHER types at the original level, nothing changes there.
```

#### 8.8.5 Change `has_variants`

- true → false: blocked if any product of the type has > 1 non-deleted variant (BR-F06-25). Else selection flags cleared, signatures nulled, F07 hides the matrix UI.
- false → true: allowed. Existing single variants remain (signature NULL until selection attributes are added with defaults).

### 8.9 Remap on product type change (called by F07 `product.change_type`)

```
remap_preview(product, new_type, selection_value_mapping?) -> ImpactReport   # input name as in F07 product.change_type
  kept_product_attrs   = product-level attrs present in new_type.product_level
  moved_to_variant     = product-level attrs that are variant-level in new_type   (copy to variants, like 8.8.4)
  moved_to_product     = variant-level attrs that are product-level in new_type   (require identical values)
  dropped              = attrs absent from new_type                               (values deleted)
  new_selection_axes   = selection attrs of new_type
  if new_type.has_variants == false and product has >1 variant: blocked (HAS_VARIANTS_CHANGE_BLOCKED)
  for each axis in new_selection_axes:
      if axis held by all variants → ok
      elif selection_value_mapping[axis] provided → assign to variants lacking it
      else blocked: VARIANT_SELECTION_INCOMPLETE (details missing axis, variant ids)
  simulate signatures under new axes → collisions → DUPLICATE_VARIANT_COMBINATION (details)
  missing_required after remap → reported (product becomes incomplete; if product is active the change is allowed but
      product.status stays active and list flag set — consistent with BR-F06-36) — F07 may require `allow_incomplete=true`
  return report

remap_apply(...) executes the same steps transactionally (single product) and returns changes for product.type_changed.
```

### 8.10 Input type conversion

| From → To | Allowed | Data transformation |
|---|---|---|
| dropdown → multiselect | ✔ | none (rows stay). Selection usage must be 0 (multiselect can't be an axis): blocked `ATTRIBUTE_IN_USE_AS_SELECTION`. |
| multiselect → dropdown | ✔ if no owner holds > 1 value | none; else `CONVERSION_DATA_LOSS` with owners list (dry-run shows) |
| dropdown ↔ swatch | ✔ | to swatch: every value needs hex/image. Values without it get `swatch_hex = #CCCCCC` and are reported (`warnings`). Mode set to `color_or_image`. |
| plain_text → rich_text | ✔ | wrap in paragraph blocks (split on `\n\n`) |
| rich_text → plain_text | ✔ with `confirm_lossy` | plaintext projection; formatting lost; truncated to max_length (reported) |
| plain_text → dropdown / multiselect | ✔ | distinct normalized texts become predefined values (≤ 10 000 else `PLAN_LIMIT_EXCEEDED`), owners re-pointed, owned rows deleted |
| dropdown → plain_text | ✔ | value name copied into owned rows per owner (translations of names copied into value translations) |
| numeric → plain_text | ✔ | label copied |
| plain_text → numeric | ✔ if all values parse as decimals (dry-run lists failures) | |
| reference ↔ multi_reference | ✔ (multi → single only if ≤ 1 per owner) | none |
| url / email → plain_text | ✔ | copy |
| date → date_time | ✔ | midnight in store timezone → UTC |
| date_time → date | ✔ with `confirm_lossy` | date in store timezone |
| any other | ✖ `INPUT_TYPE_CONVERSION_NOT_ALLOWED` | |

Conversion also validates the attribute's flags against the new type (e.g. `filterable_in_storefront` turned off automatically when the target is not facetable, reported in warnings). It resets `input_config` to defaults of the new type merged with compatible keys. `value_kind` is rewritten. It is executed as a schema change (§7.2).

### 8.11 Unit change & normalization

```
to_base(v, unit):  system = system_of(unit)
   temperature: c → v ; f → (v − 32) × 5/9 ; k → v − 273.15
   custom/none: v
   else: v × factor(unit)
convert(v, from, to) = from_base(to_base(v, from), to)

attribute.change_unit(attr, new_unit, mode: relabel | convert, dry_run, confirm)
  new_unit must be in the same unit_system unless attr has no values (then system may change freely)
  convert: numeric_value := round_half_up(convert(numeric_value, old → new), decimal_places); base unchanged (same physical value)
           input_config.min/max converted too
  relabel: numeric_value unchanged (merchant entered values in the wrong unit); base recomputed → signatures for
           numeric axes recomputed (collision impossible: bijective mapping)
  labels (§8.4) regenerated; emits attribute.updated (changes.unit) and owner search refresh (no per-owner events)
```

### 8.12 Facets & filtering

#### 8.12.1 Filter semantics

Storefront filter input (used by F07 `products.list` and §9.3 `products.facets`):

```json
{
  "attributes": [
    { "slug": "color", "values": ["red", "navy"] },
    { "slug": "material", "values": ["cotton", "linen"], "match": "all" },
    { "slug": "screen-size", "range": { "gte": "13", "lte": "15.6", "unit": "in" } },
    { "slug": "organic", "boolean": true },
    { "slug": "release-date", "range": { "gte": "2026-01-01" } },
    { "slug": "release-date", "within_last_days": 90 },
    { "slug": "designer", "values": ["stella-studio"] }
  ]
}
```

Rules:
1. **OR within** an attribute's `values` (unless `match: "all"` for multiselect/multi_reference), **AND across** attributes.
2. Unknown attribute slug, or an attribute not `filterable_in_storefront` → ignored and reported in `response.ignored_filters[]` (never an error, so stale storefront URLs don't break). Unknown value slugs → ignored the same way. `previous_slugs` are resolved.
3. **Level resolution**: for each product in the result, a filter on attribute A is evaluated at the level where A is assigned in the product's type. A product-level filter matches if the product holds a matching value.
4. **Same-variant semantics**: all variant-level filters of one request (plus F07 `in_stock`/price filters where they are variant-level) must be satisfied by the **same purchasable variant** of the product. Example: `color=red & size=M` matches a product only if it has a red **M** variant, not just some red variant and some M variant.
5. Only products **visible** in the requested channel count (F07 definition). Variant-level conditions consider only variants that are purchasable in the channel when `only_purchasable_variants=true` (default true for facets).
6. Range filters on numeric compare `numeric_value_base` after converting the filter bounds from `unit` (default attribute unit) to base. Date ranges are inclusive. `within_last_days` is relative to now in the store timezone.

#### 8.12.2 Facet counts (disjunctive)

```
facets(channel, base_query, filters, facet_attributes):
  candidates = products visible in channel matching base_query (category/collection/search/price… from F07/F08/F22)
  for each facet attribute A in facet_attributes (ordered: F08 category facet_config, else F22 search_settings, else attribute group/sort):
     others = filters without the A filter                      # disjunctive: own selection excluded
     P = candidates ∩ match(others)
     switch facet kind(A):
       term:    counts[value] = |{p ∈ P : p (or a qualifying variant of p, same-variant rule incl. others' variant filters) holds value}|
                values ordered by attribute.value_sort (manual sort_order / alphabetical / numeric-aware), zero-count
                values omitted unless selected; archived values included only if count > 0; max 200 values (+ "has_more")
       boolean: counts[true], counts[false]
       range:   min = min(base over P), max = max(base over P), converted to requested unit; buckets (8.12.3) with counts
  result total = |candidates ∩ match(filters)|
```

Counts count **products**, not variants. Facet output example (storefront):

```json
{
  "total_count": 214,
  "facets": [
    { "key": "attr:color", "kind": "term", "display": "swatch",
      "attribute": { "id": "atr_…", "slug": "color", "name": "Color", "input_type": "swatch" },
      "values": [
        { "slug": "red", "name": "Red", "count": 42, "selected": true, "swatch": { "hex": "#D0021B", "image": null } },
        { "slug": "navy", "name": "Navy", "count": 37, "selected": false, "swatch": { "hex": "#1F2A44", "image": null } }
      ], "has_more": false },
    { "key": "attr:screen-size", "kind": "range", "display": "range_slider",
      "attribute": { "slug": "screen-size", "name": "Screen size", "input_type": "numeric" },
      "unit": "in", "min": "11.6", "max": "17.3", "selected": { "gte": "13", "lte": "15.6" },
      "buckets": [ { "from": null, "to": "13", "label": "< 13 in", "count": 12 },
                   { "from": "13", "to": "15", "label": "13–15 in", "count": 88 },
                   { "from": "15", "to": null, "label": "≥ 15 in", "count": 61 } ] },
    { "key": "attr:organic", "kind": "boolean", "display": "toggle",
      "attribute": { "slug": "organic", "name": "Organic" }, "true_count": 51, "false_count": 163 }
  ],
  "ignored_filters": [ { "slug": "colour", "reason": "unknown_attribute" } ]
}
```

#### 8.12.3 Range buckets

```
buckets(A, P):
  if F08 category facet_config has buckets for A → use them
  elif A.range_buckets → use them
  else auto: lo = min, hi = max (base, converted to display unit)
       if hi == lo: one bucket
       step = nice_number((hi − lo) / 5)         # nice_number rounds to 1, 2, 2.5, 5 × 10^k
       start = floor(lo / step) × step
       buckets = [start + i·step, start + (i+1)·step) for i in 0..⌈(hi − start)/step⌉−1, max 10; last inclusive
  labels: "< to", "from–to", "≥ from" with unit symbol (date buckets: month/quarter/year granularity by span:
          span ≤ 62 days → weekly, ≤ 2 years → monthly, else yearly)
  bucket counts use half-open intervals [from, to)
```

#### 8.12.4 DB fallback & index contract

- When F22 search is not enabled for the environment, `products.facets` is computed in the DB from `product_attribute_value` / `variant_attribute_value` joins restricted to visible product IDs (≤ 10 000 candidates; above that, counts are flagged `approximate: true` and computed on a 10 000-product sample scaled up).
- F22 search documents per product contain, per filterable attribute: `attr.<slug>` (array of value slugs, product-level), `vattr` nested docs per purchasable variant with `attr.<slug>` (for same-variant semantics), `num.<slug>` (base numeric), `date.<slug>`, `bool.<slug>`. F06 publishes this projection contract. F22 owns index schema and refresh.

### 8.13 Variant name template

```
variant_display_name(variant, locale):
  if variant.name[locale] (F07, translated) not empty: return it
  t = product_type.variant_name_template ?? join("{"+slug+"}" for selection attrs in sort_order, " / ")
  replace {slug} by the variant's value label in locale (value name translation / numeric label), {sku} by SKU
  collapse repeated separators and trim; if result empty → variant SKU ?? "Variant " + position
```

Example: template `"{color} / {size}"` → "Navy / M" (en), "Granatowy / M" (pl). Numeric axis → "16 GB / 512 GB".

### 8.14 SKU template (used by F07 matrix generator)

Grammar: literal text plus tokens:

| Token | Meaning |
|---|---|
| `{product_slug}` | product slug |
| `{product_code}` | product external_reference ?? first 6 chars of slug (upper-case) |
| `{brand_slug}` | brand slug (F08) or empty |
| `{<attr-slug>}` or `{attr:<attr-slug>}` | the variant's value **slug** for that attribute (numeric: canonical value without trailing zeros + unit code, e.g. `16gb`) |
| `{attr_code:<attr-slug>}` | value `external_reference` ?? slug |
| `{seq}` / `{seq:N}` | 1-based sequence within the product, zero-padded to N digits |
| `{random:N}` | N random base32 upper-case chars (N ≤ 12) |

Modifiers: `|upper`, `|lower`, `|trunc:N` (e.g. `{color|upper|trunc:3}`). Result: tokens rendered, then non-`[A-Za-z0-9-_./]` characters replaced by `-`, repeated `-` collapsed, max 64 chars. Validation of the template at save: unknown tokens / attributes not selection attributes → `INVALID`. Collisions with existing SKUs are resolved by F07 (append `-2`, `-3`, … or reject per generator option).

### 8.15 Search projection

```
search_text(owner, locale) = for each attribute A of owner with visible_in_storefront and storefront_search_weight ≠ none:
     predefined/boolean: translated value names
     plain_text / rich_text: translated text / plaintext
     numeric: label (e.g. "16 GB") ; reference: target translated name
  emitted with weight A.storefront_search_weight (F22 maps none/low/medium/high → 0/1/2/4)
Variant values contribute to the parent product document (variant docs nested for facets).
```

### 8.16 Value ordering

```
ordered_values(attr):
  manual        → ORDER BY sort_order
  alphabetical  → ORDER BY collation_key(translated name in requested locale)
  numeric_aware → natural sort: split name into digit/non-digit runs; compare digits numerically ("2XL" handling:
                  size-aware table first: XXS<XS<S<M<L<XL<2XL/XXL<3XL<4XL<5XL, then natural)
Reorder op moves one value to a new index (or receives full ordered id list ≤ 10 000) and renumbers densely.
```

---

## 9. API

Conventions per 01 §11: cursor pagination (`first` ≤ 100, `after`), `filter`, `sort`, `search`, `expected_version`, `Idempotency-Key`, error shape `{code, field, message, details}`. IDs are prefixed (`atr_`, `atv_`, `atg_`, `pty_`). Every ID argument also accepts `slug:<slug>` (attributes, values within an attribute, groups, product types) and `ext:<external_reference>`. Every Admin operation is an MCP tool named `<resource>_<verb>` (01 §11).

### 9.1 Output shapes

**Attribute (admin)**

```json
{
  "id": "atr_2xF9kQ", "attribute_type": "product_type", "input_type": "numeric",
  "entity_type": null, "reference_type_ids": [],
  "name": "Screen size", "slug": "screen-size", "previous_slugs": [],
  "description": "Diagonal, as advertised", "help_text": "Measured diagonally", "placeholder": "e.g. 15.6",
  "group": { "id": "atg_7Lk", "slug": "display", "name": "Display" },
  "unit_system": "length", "unit": "in", "unit_label": null,
  "input_config": { "min": "5", "max": "100", "decimal_places": 1 },
  "default_value": null,
  "value_required": true, "visible_in_storefront": true, "filterable_in_storefront": true,
  "filterable_in_dashboard": true, "available_in_grid": true, "storefront_search_weight": "none",
  "is_unique": false, "value_sort": "manual", "facet_display": "range_slider",
  "range_buckets": [ { "to": "13" }, { "from": "13", "to": "15" }, { "from": "15" } ],
  "external_reference": "PIM-SCREEN", "value_count": 0, "usage_count": 812, "assigned_type_count": 3,
  "translations": [ { "locale": "de", "name": "Bildschirmgröße", "status": "published", "is_outdated": false } ],
  "metadata": {}, "private_metadata": {}, "version": 4,
  "created_at": "2026-11-02T10:00:00Z", "updated_at": "2026-11-20T08:12:00Z"
}
```

**AttributeValue (admin)**

```json
{ "id": "atv_7Gq", "attribute_id": "atr_col", "name": "Navy", "slug": "navy", "previous_slugs": ["dark-blue"],
  "sort_order": 3, "is_archived": false, "swatch": { "hex": "#1F2A44", "asset": null },
  "external_reference": "COL-042", "usage_count": 1284, "translations": [ { "locale": "pl", "name": "Granatowy" } ],
  "metadata": {}, "version": 2 }
```

**AttributeAssignmentOutput** (embedded in F07 product/variant and F21 page outputs, admin and storefront; F07 refers to it as "AttributeValueOutput", which is the same shape)

```json
{
  "attribute": { "id": "atr_col", "slug": "color", "name": "Color", "input_type": "swatch",
                 "unit": null, "help_text": null,
                 "group": { "id": "atg_app", "slug": "appearance", "name": "Appearance" },
                 "is_variant_selection": true, "selection_display": "swatch", "required": true },
  "values": [ { "id": "atv_7Gq", "slug": "navy", "name": "Navy", "swatch": { "hex": "#1F2A44", "image": null } } ],
  "display_value": "Navy"
}
```

Per-type `values[]` element (storefront and admin; admin adds IDs of owned rows):

| input_type | element |
|---|---|
| dropdown, multiselect | `{id, slug, name}` |
| swatch | `{id, slug, name, swatch: {hex, image: {url, width, height, alt}\|null}}` |
| boolean | `{id, slug, name, boolean}` |
| plain_text | `{plain_text}` |
| rich_text | `{rich_text, plaintext}` |
| numeric | `{numeric: {value, unit, unit_system, base_value, base_unit, display, converted?}}` |
| date | `{date}` |
| date_time | `{date_time}` |
| file | `{file: {url, content_type, name, size}}` |
| reference, multi_reference | `{reference: {entity_type, id, slug, name}}` |
| url | `{url}` |
| email | `{email}` |

**Admin embedding (F06.15).** `product.get`, `variant.get`, their lists and the results of the write operations carry `attributes: AttributeAssignmentOutput[]` on the product and on every embedded variant. Only attributes that hold a value are listed, in the order of the type; an assigned attribute that is missing from the list is empty. Unlike the storefront, the admin output includes attributes that are not visible in the storefront and targets that are not visible in a channel. It adds `is_archived` to choice elements and `asset` (`ast_…`) to `file`. An owner's values are read in one query per level, not one per variant.

`display_value` = human-readable string in the requested locale (multi-values joined with ", ", numeric with unit, boolean name, date ISO). Storefront outputs also accept a `group_by: "attribute_group"` option returning `[{group: {slug, name, description}, attributes: [AttributeAssignmentOutput…]}]` ordered by group sort, then attribute sort (ungrouped last under `group: null`).

**ProductType (admin)**

```json
{
  "id": "pty_tshirt", "name": "T-shirt", "slug": "t-shirt", "description": "Use for all short-sleeve tees",
  "kind": "standard", "has_variants": true, "is_shipping_required": true,
  "tax_class": { "id": "txc_std", "name": "Standard" },
  "default_weight_grams": "180.000", "default_length_mm": null, "default_width_mm": null, "default_height_mm": null,
  "track_inventory_default": null,
  "variant_name_template": "{color} / {size}", "sku_template": "{product_slug}-{color|upper}-{size|upper}",
  "product_attributes": [
    { "attribute": { "id": "atr_mat", "slug": "material", "name": "Material", "input_type": "multiselect" },
      "sort_order": 0, "group": { "id": "atg_fab", "name": "Fabric & Care" },
      "value_required_override": null, "effective_required": true }
  ],
  "variant_attributes": [
    { "attribute": { "id": "atr_col", "slug": "color", "name": "Color", "input_type": "swatch" },
      "sort_order": 0, "is_variant_selection": true, "selection_display": "swatch",
      "group": null, "value_required_override": null, "effective_required": true },
    { "attribute": { "id": "atr_size", "slug": "size", "name": "Size", "input_type": "dropdown" },
      "sort_order": 1, "is_variant_selection": true, "selection_display": "buttons" }
  ],
  "variant_selection_count": 2, "product_count": 312, "external_reference": null,
  "metadata": {}, "private_metadata": {}, "version": 7
}
```

### 9.2 Admin operations

#### 9.2.1 Attributes

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `attribute.list` | `filter {ids, slugs, attribute_type, input_types[], group_ids[], filterable_in_storefront, filterable_in_dashboard, available_in_grid, value_required, assigned_to_product_type_id, not_assigned_to_product_type_id, level (product\|variant, with product type), unused (bool), search (name/slug/ext), updated_after}`, `sort {name\|slug\|created_at\|updated_at\|usage_count\|input_type}`, pagination, `locale` | connection of Attribute | `attributes:read` | – | – |
| `attribute.get` | `id \| slug \| ext` | Attribute | `attributes:read` | – | `NOT_FOUND` |
| `attribute.create` | `attribute_type`, `input_type`, `name`, `slug?`, `entity_type?`, `reference_type_ids?`, `description?`, `help_text?`, `placeholder?`, `group_id?`, `unit_system?`, `unit?`, `unit_label?`, `input_config?`, `default_value?`, flags…, `value_sort?`, `facet_display?`, `range_buckets?`, `external_reference?`, `values? [AttributeValueCreateInput ≤ 1 000]`, `metadata?`, `private_metadata?` | Attribute (+ values) | `attributes:write` | `attribute.created`, `attribute.value.created` ×N (batched into one event `data.values` when created with the attribute) | `INVALID`, `REQUIRED`, `UNIQUE`, `NOT_FILTERABLE_TYPE`, `UNIT_INCOMPATIBLE`, `PLAN_LIMIT_EXCEEDED` |
| `attribute.update` | `id`, any mutable field (not `attribute_type`, `input_type`, `entity_type` once values exist; `slug` only if unassigned), `expected_version` | Attribute | `attributes:write` | `attribute.updated` (changes) | `SLUG_LOCKED`, `INPUT_TYPE_IMMUTABLE`, `CONFLICT`, `ATTRIBUTE_VALUE_NOT_UNIQUE` (enabling is_unique), `INVALID` |
| `attribute.change_slug` | `id`, `slug`, `confirm: true` | Attribute | `attributes:write` | `attribute.updated` (changes.slug) | `UNIQUE`, `REQUIRED` (confirm) |
| `attribute.convert_input_type` | `id`, `to_input_type`, `confirm_lossy?`, `dry_run?`, `confirm?`, `input_config?` | ImpactReport \| Attribute \| BulkOperation ref | `attributes:write` | `attribute.updated` (changes.input_type) | `INPUT_TYPE_CONVERSION_NOT_ALLOWED`, `CONVERSION_DATA_LOSS`, `ATTRIBUTE_IN_USE_AS_SELECTION`, `SCHEMA_CHANGE_IN_PROGRESS` |
| `attribute.change_unit` | `id`, `unit` (+ `unit_system` if no values), `mode: relabel\|convert`, `dry_run?`, `confirm?` | ImpactReport \| Attribute \| BulkOperation ref | `attributes:write` | `attribute.updated` | `UNIT_INCOMPATIBLE`, `SCHEMA_CHANGE_IN_PROGRESS` |
| `attribute.usage` | `id` | `{product_types:[{id,name,level,is_variant_selection}], page_types:[…], products, variants, pages, published_products, references: {...as ImpactReport.references}}` | `attributes:read` | – | – |
| `attribute.validate_existing` | `id`, `first?` | `{invalid_count, items:[{owner, value, reason}]}` (values that no longer pass `input_config`) | `attributes:read` | – | – |
| `attribute.delete` | `id`, `dry_run?`, `confirm?` | ImpactReport \| `{deleted: true}` \| BulkOperation ref | `attributes:delete` | `attribute.deleted` | `DEPENDENCY` (no confirm), `ATTRIBUTE_IN_USE_AS_SELECTION` (selection in a type with multi-variant products) |
| `attribute.bulk_create` | `items[≤100]` (as create), `error_policy: reject_everything\|reject_failed_rows` | `{results:[{index, attribute?, errors[]}]}` | `attributes:write` | as create | per item |
| `attribute.bulk_upsert` | `items[≤100]` keyed by `external_reference` or `slug`; values upserted by `external_reference`/`slug` | results | `attributes:write` | created/updated | per item |
| `attribute.bulk_update` | `items[≤100] {id, …}` | results | `attributes:write` | updated | |
| `attribute.bulk_delete` | `ids[≤100]`, `confirm` | `{deleted_ids, blocked:[{id, code}]}` | `attributes:delete` | deleted | |
| `attribute.translate` | `id`, `locale`, `{name?, help_text?, placeholder?, unit_label?}`, `status?` | Attribute translation | `attributes:write` or `translations:write` | `translation.updated` (F05) | `INVALID` (locale not enabled) |
| `attribute.bulk_translate` | `items[≤100] {id, locale, fields}` | results | same | | |

#### 9.2.2 Attribute values (shared rows)

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `attribute_value.list` | `attribute` (required), `filter {ids, slugs, is_archived, search, used (bool), external_reference}`, `sort {sort_order (default)\|name\|usage_count\|created_at}`, `include_owned?` (diagnostics), pagination, `locale` | connection of AttributeValue | `attributes:read` | – | – |
| `attribute_value.create` | `attribute`, `name`, `slug?`, `swatch_hex?`, `swatch_asset?`, `position?` (default end), `external_reference?`, `metadata?` | AttributeValue | `attributes:write` | `attribute.value.created` | `UNIQUE` (name/slug), `SWATCH_COLOR_REQUIRED`, `SWATCH_IMAGE_REQUIRED`, `SYSTEM_VALUE` (boolean), `INVALID` (owned types: values can't be pre-created), `PLAN_LIMIT_EXCEEDED` |
| `attribute_value.bulk_create` | `attribute`, `items[≤1 000] {name, slug?, swatch_hex?, swatch_asset?, external_reference?}`, `skip_existing: bool (default true)` (match by normalized name or slug) | `{created:[…], skipped:[{name, existing_id}], errors:[…]}` | `attributes:write` | one `attribute.value.created` per value (batched delivery) | |
| `attribute_value.update` | `id`, `name?`, `slug?` / `regenerate_slug?`, `swatch_hex?`, `swatch_asset?`, `external_reference?`, `metadata?`, `expected_version` | AttributeValue | `attributes:write` | `attribute.value.updated` | `UNIQUE`, `CONFLICT` |
| `attribute_value.reorder` | `attribute`, either `moves [{id, position}]` or `ordered_ids[≤10 000]` | `{attribute_id, count}` | `attributes:write` | `attribute.updated` (changes.value_order) | `INVALID` (ids not all of attribute) |
| `attribute_value.archive` / `.unarchive` | `ids[≤100]` | values | `attributes:write` | `attribute.value.updated` (changes.is_archived) | `SYSTEM_VALUE` |
| `attribute_value.merge` | `attribute`, `target`, `sources[≤100]`, `dry_run?`, `confirm?` | ImpactReport \| `{target, merged_count, affected}` \| BulkOperation ref | `attributes:write` | `attribute.values_merged` | `MERGE_WOULD_DUPLICATE_VARIANTS`, `INVALID` (target in sources / different attribute / owned type) |
| `attribute_value.find_duplicates` | `attribute`, `strategy?: [normalized_name, fuzzy, swatch_hex]` | `{groups:[{suggested_target, values:[…], reason}]}` | `attributes:read` | – | – |
| `attribute_value.delete` | `id`, `replacement_value_id?`, `dry_run?`, `confirm?` | ImpactReport \| `{deleted:true}` | `attributes:delete` | `attribute.value.deleted` (or `attribute.values_merged` when replacement given) | `DEPENDENCY`, `VALUE_IN_USE_AS_SELECTION`, `SYSTEM_VALUE` |
| `attribute_value.bulk_delete` | `ids[≤100]`, `confirm` | `{deleted_ids, blocked:[{id, code}]}` | `attributes:delete` | | |
| `attribute_value.translate` / `.bulk_translate` | `id`, `locale`, `{name}` (predefined) or `{plain_text \| rich_text}` (owned value IDs, normally via owner translate in F07) | translation | `attributes:write` or `translations:write` | `translation.updated` | |

#### 9.2.3 Attribute groups

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `attribute_group.list` | `filter {applies_to, search}`, `sort {sort_order\|name}` | connection | `attributes:read` | – | – |
| `attribute_group.create` | `name`, `slug?`, `description?`, `sort_order?`, `is_collapsed_by_default?`, `visible_in_storefront?`, `applies_to?` | AttributeGroup | `attributes:write` | `attribute_group.created` | `UNIQUE` |
| `attribute_group.update` | `id`, fields | AttributeGroup | `attributes:write` | `attribute_group.updated` | |
| `attribute_group.reorder` | `ordered_ids[]` | groups | `attributes:write` | `attribute_group.updated` ×N | |
| `attribute_group.delete` | `id` (attributes and type assignments fall back to no group) | `{deleted: true, affected_attributes}` | `attributes:delete` | `attribute_group.deleted` | – |
| `attribute_group.translate` | `id`, `locale`, `{name, description}` | translation | `attributes:write` or `translations:write` | | |

#### 9.2.4 Product types

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `product_type.list` | `filter {ids, kinds[], has_variants, is_shipping_required, tax_class_ids, uses_attribute_id, search}`, `sort {name\|product_count\|created_at}` | connection | `product_types:read` | – | – |
| `product_type.get` | `id \| slug \| ext` | ProductType | `product_types:read` | – | `NOT_FOUND` |
| `product_type.create` | `name`, `slug?`, `description?`, `kind`, `has_variants`, `is_shipping_required?`, `tax_class_id?`, `default_weight_grams?`, `default_*_mm?`, `track_inventory_default?`, `variant_name_template?`, `sku_template?`, `product_attributes? [{attribute, group_id?, value_required_override?}]`, `variant_attributes? [{attribute, is_variant_selection?, selection_display?, group_id?, value_required_override?}]`, `external_reference?`, metadata | ProductType | `product_types:write` | `product_type.created` | `UNIQUE`, `ATTRIBUTE_ALREADY_ASSIGNED`, `SELECTION_LIMIT_EXCEEDED`, `SELECTION_NOT_SUPPORTED_FOR_INPUT_TYPE`, `SELECTION_REQUIRES_VARIANTS`, `ATTRIBUTE_TYPE_MISMATCH`, `INVALID` (templates), `PLAN_LIMIT_EXCEEDED` |
| `product_type.update` | `id`, scalar fields, `expected_version` | ProductType | `product_types:write` | `product_type.updated` | `KIND_LOCKED`, `HAS_VARIANTS_CHANGE_BLOCKED`, `INVALID` |
| `product_type.assign_attributes` | `id`, `level: product\|variant`, `items [{attribute, position?, group_id?, value_required_override?, is_variant_selection?, selection_display?}] ≤ 100`, `default_value_for_existing? {attribute: value_input}`, `apply_default_to_existing?`, `dry_run?` | ProductType \| ImpactReport | `product_types:write` | `product_type.attributes_changed` | `ATTRIBUTE_ALREADY_ASSIGNED`, `SELECTION_REQUIRES_DEFAULT`, limits |
| `product_type.unassign_attributes` | `id`, `attribute_ids[]`, `dry_run?`, `confirm?` | ProductType \| ImpactReport \| BulkOperation ref | `product_types:write` | `product_type.attributes_changed` | `DEPENDENCY`, `ATTRIBUTE_IN_USE_AS_SELECTION`, `SCHEMA_CHANGE_IN_PROGRESS` |
| `product_type.update_attribute_assignment` | `id`, `attribute`, `group_id?`, `value_required_override?`, `selection_display?`, `is_variant_selection?`, `default_value_for_existing?`, `dry_run?`, `confirm?` | ProductType \| ImpactReport | `product_types:write` | `product_type.attributes_changed` | `SELECTION_*`, `ATTRIBUTE_IN_USE_AS_SELECTION` |
| `product_type.reorder_attributes` | `id`, `level`, `ordered_attribute_ids[]` | ProductType | `product_types:write` | `product_type.attributes_changed` (changes.order) | `INVALID` |
| `product_type.move_attribute_level` | `id`, `attribute`, `to: product\|variant`, `strategy?`, `dry_run?`, `confirm?` | ProductType \| ImpactReport \| BulkOperation ref | `product_types:write` | `product_type.attributes_changed` | `VALUES_DIFFER_ACROSS_VARIANTS`, `ATTRIBUTE_IN_USE_AS_SELECTION` |
| `product_type.duplicate` | `id`, `name`, `slug?` | ProductType (same attributes, settings; no products) | `product_types:write` | `product_type.created` | `UNIQUE` |
| `product_type.delete` | `id` | `{deleted: true}` | `product_types:delete` | `product_type.deleted` | `DEPENDENCY` |
| `product_type.bulk_delete` | `ids[≤100]` | `{deleted_ids, blocked}` | `product_types:delete` | | |
| `product_type.bulk_upsert` | `items[≤100]` keyed by slug/external_reference, attributes by slug | results | `product_types:write` | | |
| `product_type.impact_preview` | `id`, `changes` (any combination of the above) | ImpactReport | `product_types:read` | – | – |

**Built in F06.5.** Differences from the table above, decided while building the slice:

- `product_type.assign_attributes` takes `apply_default_to_existing` since F06.7 (the schema-change engine backfills non-option defaults). `default_value_for_existing` (BR-F06-23) is passed to F06's owner port and applied there.
- `product_type.move_attribute_level` was built in F06.7. `product_type.bulk_upsert`, `product_type.impact_preview` and the `uses_attribute_id` list filter are **not** in F06.7 and remain open.
- `product_type.update_attribute_assignment` takes no `confirm`: toggling an option or changing a group never deletes values.
- `dry_run` runs the change in a savepoint that is rolled back, so the report shows what the real call would do, or the error codes that block it (`blocked: true`).
- `product_type.update`, `unassign_attributes` and `update_attribute_assignment` return `warnings: [{code, details}]`. The only code today is `variant_name_template_rewritten` (BR-F06-28). Warnings belong to the call; reading the type again returns `[]`.
- `product_type.duplicate` copies settings, templates and assignments (groups, overrides, options) but not `external_reference`, products or private metadata.
- `product_count` is reported by F07 through the owner port; until F07 lands it is 0.
- A kind of `digital` or `service` forces `is_shipping_required = false`, sending `true` is `INVALID` (`details.reason = shipping_not_allowed_for_kind`); `service` forces `track_inventory_default = false` (`tracking_not_allowed_for_kind`). A new `gift_card` type defaults to `is_shipping_required = false`.
- A non-`auto` `selection_display` is only valid on an option (`selection_display_requires_option`), and `swatch` only on a swatch attribute (`swatch_display_needs_swatch_attribute`).
- Template checks report `INVALID` with `details.reason = invalid_template` and `details.problem` ∈ `unbalanced_braces`, `empty_token`, `unknown_token`, `unknown_attribute`, `unknown_modifier`, `invalid_argument`.
- The database refuses an attribute at both levels of a type with the constraint `product_type_attribute_level_exclusive` (§5.8 trigger).

#### 9.2.5 Assignment & completeness (internal services exposed for owners)

| Operation | Input | Output | Permission | Notes |
|---|---|---|---|---|
| `product.set_attributes` *(defined here, exposed under F07 resource)* | `product`, `attributes [AttributeInput]` | product attributes | `products:write` | Thin wrapper of §8.1 (F07 `product.update` accepts the same `attributes` field) |
| `variant.set_attributes` | `variant`, `attributes` | variant attributes | `products:write` | |
| `page.set_attributes` | `page`, `attributes` | page attributes | `pages:write` (F21) | |
| `attribute.bulk_assign` | `attribute`, `owner_kind`, `owner_ids[≤100]`, `value_input`, `mode: replace\|add\|remove` (add/remove for multi types) | results | `products:write`; pages also `pages:write` | Used by dashboard bulk edit ("Set Material = Cotton for 37 products"); > 100 owners → F23 bulk operation |
| `catalog.completeness` | `owner_ids[≤100]` | `{items:[{owner, missing:[{attribute, slug, name, level}], incomplete}]}` | `products:read`; pages also `pages:read` | §8.5 |

AttributeInput shape (one entry per attribute; exactly one value key):

```json
{ "attribute": "atr_… | slug:color | ext:PIM-COLOR",
  "dropdown":       { "value": "atv_… | slug:red | ext:COL-1 | {\"new\": \"Burgundy\"}" },
  "multiselect":    { "values": ["slug:cotton", "slug:elastane"] },
  "swatch":         { "value": "slug:navy" },
  "boolean":        true,
  "plain_text":     "Imported from Portugal",
  "rich_text":      { "blocks": [ { "type": "paragraph", "data": { "text": "Machine wash 30°" } } ] },
  "numeric":        "15.6"  /* or { "value": "39.6", "unit": "cm" } */,
  "date":           "2026-01-31",
  "date_time":      "2026-01-31T10:00:00Z",
  "file":           { "asset": "ast_…" }  /* or { "url": "https://…" } */,
  "reference":      { "id": "pag_…" },
  "multi_reference":{ "ids": ["prd_…", "prd_…"] },
  "url":            "https://example.com/manual",
  "email":          "support@brand.com" }
```

### 9.3 Storefront operations

Authenticated with a publishable key. Always channel-scoped and locale-aware. Never expose `private_metadata`, `description`, `external_reference`, `usage_count` or non-storefront-visible attributes.

| Operation | Input | Output | Notes |
|---|---|---|---|
| `attributes.list` | `channel`, `locale`, `filter {slugs, filterable (bool), in_category (id/slug), in_collection, product_type (slug)}`, pagination | `[{slug, name, input_type, unit, unit_system, help_text, facet_display, group {slug,name}, value_sort}]` | Only `visible_in_storefront` attributes of `attribute_type = product_type`. Used to build filter UIs. |
| `attribute.get` | `slug`, `channel`, `locale`, `values_first?` | attribute + values (predefined) `[{slug, name, swatch?}]` ordered (§8.16), excluding archived values without visible products | E.g. size guide pages, "shop by color" pages |
| `attribute_values.list` | `attribute slug`, `channel`, `locale`, `search?`, `only_with_products: bool (default true)`, pagination | values with `product_count` in channel | Brand-like "A–Z" pages for reference/dropdown attributes |
| `products.facets` | `channel`, `locale`, `context {category?: id\|slug (include_descendants default true), collection?, search?, brand?, product_types?}`, `filter {attributes[] (§8.12.1), price?, in_stock?, on_sale?}` (same filter object as F07 `products.list`), `facets? [attribute slugs]` (default: context facet config from F08 / F22 / all filterable attributes ordered by group & name), `unit_system? metric\|imperial`, `units? {length:"cm"}`, `max_values_per_facet? (≤ 200, default 50)` | Facet result (§8.12.2) + `total_count` + `ignored_filters` | p95 < 200 ms with F22 index. Cached 60 s per (channel, locale, normalized input). Price, stock, rating, brand system facets are added by F22/F08 in the same response (`kind: "price"`, `"rating"`, `"brand"` …). F06 owns only attribute facets. |
| Embedded: product/variant/page `attributes` field | `channel`, `locale`, `group_by?`, `unit_system?`, `units?`, `only_selection? (variants)` | `AttributeAssignmentOutput[]` | Visible attributes only. Reference targets filtered by channel visibility. |
| Embedded: product `variant_selection` | `channel`, `locale` | `[{attribute {slug, name, input_type, selection_display}, values: [{slug, name, swatch?, numeric?, available: bool, variant_ids: [...]}]}]` | Axis values ordered by value order. `available` = some purchasable (and, per F10, in-stock if `in_stock_only`) variant holds the value. Built for PDP pickers. F07 embeds it in `product.get`. |

### 9.4 MCP specifics

All admin operations above are MCP tools (`attribute_create`, `attribute_value_merge`, `product_type_assign_attributes`, …). Annotations:

| Tool | Annotation |
|---|---|
| `attribute_list`, `attribute_get`, `attribute_usage`, `attribute_value_list`, `attribute_value_find_duplicates`, `product_type_list`, `product_type_get`, `product_type_impact_preview`, `catalog_completeness` | `readOnlyHint: true` |
| `attribute_delete`, `attribute_bulk_delete`, `attribute_value_delete`, `attribute_value_bulk_delete`, `attribute_value_merge`, `product_type_delete`, `product_type_unassign_attributes`, `attribute_convert_input_type`, `attribute_change_unit`, `product_type_move_attribute_level` | `destructiveHint: true`. These tools force a two-step protocol: first call without `confirm` returns the ImpactReport; the agent must call again with `confirm: true` and `impact_token` (returned by the dry run, valid 10 min, invalidated if the affected counts change by > 1 %) |

Composite agentic tools (F06):

| Tool | Input | Behavior | Permission |
|---|---|---|---|
| `product_type_suggest_schema` | `{ samples: [ {title, description?, specs?: {k: v}} ] ≤ 50, product_type_name?, locale? }` | Proposes a product type: existing attributes to reuse (matched by name/slug/synonyms), new attributes with input types, units and values, product vs variant level, selection axes. Returns a **plan** (no writes) in the shape of `product_type.create` + `attribute.bulk_create` inputs, with confidence per item. | `product_types:read`, `attributes:read` |
| `attribute_values_normalize` | `{attribute, apply?: false}` | Runs `find_duplicates`, proposes merges and renames (e.g. casing), returns plan. With `apply: true` executes merges one by one with confirm tokens (still subject to collision checks). | `attributes:write` for apply |
| `catalog_fill_attributes` | `{product_ids ≤ 50, attribute_slugs?, source: description\|title\|specs}` | Extracts attribute values from product text (LLM), validates them through §8.2 without saving, returns per product `{attributes: AttributeInput[], confidence, unresolved}`. Agent then calls `product_update`. | `products:read` |

### 9.5 Sync extension points

None. Attribute validation is internal. (An app-provided validation hook is listed as OQ-F06-07.)

### 9.6 Error code catalog (F06)

| Code | HTTP-ish | Meaning |
|---|---|---|
| `ATTRIBUTE_NOT_IN_PRODUCT_TYPE` | 422 | Attribute not assigned at that level of the owner's type (also used for page types) |
| `ATTRIBUTE_TYPE_MISMATCH` | 422 | page_type attribute used on product type or vice versa |
| `ATTRIBUTE_ALREADY_ASSIGNED` | 409 | Attribute already in the product or variant list of the type |
| `ATTRIBUTE_VALUE_INVALID` | 422 | Generic invalid value (details.reason) |
| `VALUE_NOT_IN_ATTRIBUTE` | 422 | Value ID belongs to another attribute |
| `VALUE_ARCHIVED` | 422 | Archived value newly assigned |
| `INLINE_VALUE_CREATION_DISABLED` | 422 | `{new: …}` not allowed |
| `TOO_MANY_VALUES` / `TOO_FEW_VALUES` | 422 | Count limits |
| `VALUE_TOO_SHORT` / `VALUE_TOO_LONG` / `VALUE_PATTERN_MISMATCH` | 422 | Text validation |
| `VALUE_OUT_OF_RANGE` / `VALUE_TOO_PRECISE` / `VALUE_STEP_MISMATCH` / `UNIT_INCOMPATIBLE` | 422 | Numeric/date validation |
| `FILE_TYPE_NOT_ALLOWED` / `FILE_TOO_LARGE` / `ASSET_NOT_READY` / `FILE_NOT_PUBLIC` | 422 | File validation |
| `REFERENCE_TARGET_NOT_FOUND` / `REFERENCE_TARGET_NOT_ALLOWED` / `SELF_REFERENCE` | 422 | Reference validation |
| `URL_SCHEME_NOT_ALLOWED` / `URL_DOMAIN_NOT_ALLOWED` / `EMAIL_DOMAIN_NOT_ALLOWED` | 422 | |
| `ATTRIBUTE_VALUE_NOT_UNIQUE` | 409 | is_unique violation (details.conflicting_owner) |
| `VARIANT_SELECTION_INCOMPLETE` | 422 | Variant misses an axis value |
| `DUPLICATE_VARIANT_COMBINATION` | 409 | Signature collision (details.existing_variant) |
| `REQUIRED_ATTRIBUTES_MISSING` | 422 | Publish gate (details list) |
| `SLUG_LOCKED` | 409 | Attribute slug change via update after assignment |
| `INPUT_TYPE_IMMUTABLE` / `INPUT_TYPE_CONVERSION_NOT_ALLOWED` / `CONVERSION_DATA_LOSS` | 409 | |
| `NOT_FILTERABLE_TYPE` | 422 | filterable flag on non-facetable type |
| `SELECTION_LIMIT_EXCEEDED` / `SELECTION_NOT_SUPPORTED_FOR_INPUT_TYPE` / `SELECTION_REQUIRES_VARIANTS` / `SELECTION_REQUIRES_DEFAULT` | 422 | |
| `ATTRIBUTE_IN_USE_AS_SELECTION` / `VALUE_IN_USE_AS_SELECTION` / `MERGE_WOULD_DUPLICATE_VARIANTS` | 409 | Axis protection |
| `VALUES_DIFFER_ACROSS_VARIANTS` | 409 | Level move variant → product |
| `HAS_VARIANTS_CHANGE_BLOCKED` / `KIND_LOCKED` | 409 | Product type guards |
| `SWATCH_COLOR_REQUIRED` / `SWATCH_IMAGE_REQUIRED` / `SYSTEM_VALUE` | 422 | |
| `SCHEMA_CHANGE_IN_PROGRESS` | 409 | Another schema job holds the lock |
| `IMPACT_TOKEN_INVALID` | 409 | MCP confirm token expired or impact changed |
| Standard | | `NOT_FOUND`, `INVALID`, `REQUIRED`, `UNIQUE`, `CONFLICT`, `PERMISSION_DENIED`, `DEPENDENCY`, `PLAN_LIMIT_EXCEEDED`, `RATE_LIMITED` |

---

## 10. Events

### 10.1 Emitted

| Event | Trigger | Payload `data` | Consumers |
|---|---|---|---|
| `attribute.created` | attribute.create / bulk | Attribute snapshot (+ `values` if created together, ≤ 1 000) | W, S (F22 schema), F08 |
| `attribute.updated` | any attribute field change, slug change, unit change, input type conversion, value reorder | snapshot + `changes` | W, S, F08 (facet configs), F13 (predicates), F07 (refresh docs) |
| `attribute.deleted` | attribute.delete | `{id, slug, input_type, attribute_type, affected: {product_types, products, variants, pages}}` | W, S, F07, F08, F11, F13, F21, F22 |
| `attribute.value.created` | value create, inline creation, bulk create | `{attribute: {id, slug}, value: AttributeValue, source: "admin"\|"inline"\|"import"\|"reference"}` | W, S |
| `attribute.value.updated` | rename, slug, swatch, archive/unarchive, reference label refresh (only `name` changes for reference rows; throttled 1/min per value) | `{attribute, value, changes}` | W, S (reindex owners holding the value) |
| `attribute.value.deleted` | value delete, reference target purge, orphan GC (not emitted for owned values) | `{attribute: {id, slug}, value: {id, slug, name}, reason: "admin"\|"reference_target_deleted"\|"gc", affected: {products, variants, pages}}` | W, S, F08 (rules), F13 |
| `attribute.values_merged` | merge (or delete with replacement) | `{attribute: {id, slug}, target: {id, slug, name}, sources: [{id, slug, name}], affected: {products, variants, pages}}` | W, S, F07, F08, F11, F13 |
| `attribute_group.created/updated/deleted` | group ops | group snapshot (+ changes) | W |
| `product_type.created` | create, duplicate | ProductType snapshot | W, S |
| `product_type.updated` | scalar changes (kind, has_variants, shipping, tax class, templates, weights) | snapshot + changes | W, S, F07, F15/F17 (shipping), F12 (tax) |
| `product_type.attributes_changed` | assign / unassign / reorder / toggle selection / level move / assignment overrides | `{product_type: {id, slug}, added: [{attribute_id, level, is_variant_selection}], removed: [...], updated: [{attribute_id, changes}], reordered: {product: bool, variant: bool}, selection_axes: [attribute_ids], affected: {products, variants}}` | W, S, F07, F08 |
| `product_type.deleted` | delete | `{id, slug, name}` | W |

Example `product_type.attributes_changed` envelope:

```json
{
  "id": "evt_01JF…", "type": "product_type.attributes_changed", "schema_version": 1,
  "occurred_at": "2026-12-02T10:15:00Z", "environment_id": "env_…",
  "actor": { "type": "user", "id": "usr_…" },
  "subject": { "type": "product_type", "id": "pty_tshirt" },
  "data": {
    "product_type": { "id": "pty_tshirt", "slug": "t-shirt" },
    "added": [ { "attribute_id": "atr_fit", "slug": "fit", "level": "product", "is_variant_selection": false } ],
    "removed": [ { "attribute_id": "atr_old", "slug": "old-care", "level": "product", "values_deleted": 3120 } ],
    "updated": [ { "attribute_id": "atr_size", "changes": { "selection_display": ["auto", "buttons"] } } ],
    "reordered": { "product": true, "variant": false },
    "selection_axes": [ "atr_col", "atr_size" ],
    "affected": { "products": 3120, "variants": 18400 }
  },
  "correlation_id": "req_…"
}
```

Example `attribute.values_merged`:

```json
{ "type": "attribute.values_merged", "subject": { "type": "attribute", "id": "atr_col" },
  "data": { "attribute": { "id": "atr_col", "slug": "color" },
            "target": { "id": "atv_navy", "slug": "navy", "name": "Navy" },
            "sources": [ { "id": "atv_db", "slug": "dark-blue", "name": "Dark Blue" },
                         { "id": "atv_nb", "slug": "navy-blue", "name": "navy blue" } ],
            "affected": { "products": 41, "variants": 188, "pages": 0 } } }
```

### 10.2 Owner events (emitted by F07/F21 with F06-supplied changes)

Assignment changes appear inside `product.updated` / `variant.updated` / `page.updated` as:

```json
"changes": {
  "attributes": {
    "material": { "old": ["cotton"], "new": ["cotton", "elastane"] },
    "screen-size": { "old": "15.6 in", "new": "16 in" },
    "color": { "old": "red", "new": "navy", "selection": true }
  }
}
```

(Keys are attribute slugs. Values are slugs for choice types, labels (§8.4) for owned types, target IDs for references. Rich text changes are reported as `{"changed": true}`.)

### 10.3 Consumed

| Event | From | Reaction |
|---|---|---|
| `product.deleted` (purge), `variant.deleted` (purge) | F07 | Owned values cascade by FK. Recompute `usage_count` caches. Shared reference rows targeting the purged product/variant cascade → `attribute.value.deleted (reason=reference_target_deleted)` |
| `product.updated` (name/slug), `variant.updated`, `category.updated`, `collection.updated`, `page.updated`, `brand.updated` | F07/F08/F21 | Refresh `name`/`slug` cache of reference rows targeting the entity (throttled). Emit `attribute.value.updated` |
| `category.deleted`, `collection.deleted`, `page.deleted`, `brand.deleted` (hard delete) | F08/F21 | Cascade (FK) + `attribute.value.deleted` |
| `asset.deleted` | F09 | Swatch image: set NULL. If the value has no hex and mode requires image → value flagged invalid in UI (`swatch_missing`). File values: F09 blocks hard delete while `asset_usage` exists. |
| `page_type.updated` / `page_type_attribute` changes | F21 | F21 calls the same impact algorithms (§8.8) for page types |
| `translation.updated` (default-locale source changes) | F05 | `source_hash` comparison marks translations outdated |

---

## 11. Permissions

| Code | Grants |
|---|---|
| `attributes:read` | List/get attributes, values, groups, usage, duplicates, impact previews of attribute operations |
| `attributes:write` | Create/update attributes, values (incl. bulk), reorder, archive, merge, translate, groups, change slug/unit/input type (non-delete schema changes) |
| `attributes:delete` | Delete attributes, values (incl. delete with replacement), groups |
| `product_types:read` | List/get product types, impact preview |
| `product_types:write` | Create/update/duplicate product types, assign/unassign/reorder attributes, toggle selection, move levels |
| `product_types:delete` | Delete product types |

Notes:
- Inline creation of choices from product editors requires `products:write` (default) or `attributes:write` (if `inline_values_require_permission = "attributes:write"`).
- `translations:write` (F05) allows translating attribute names, value names and group names without `attributes:write`.
- Unassigning attributes from a type that deletes owner values requires `product_types:write` **and** `products:write` (the operation mutates products). Missing `products:write` → `PERMISSION_DENIED` with `details.required = ["products:write"]`.
- Channel-restricted roles (F02) have no effect on F06 resources (schema is channel-agnostic). Storefront facet counts are channel-scoped by the request.
- System role defaults (F02): Store admin = all; Catalog manager = all F06 codes; Marketing manager = `attributes:read`, `product_types:read`; Customer support, Read-only = read codes.

---

## 12. Dashboard UI

Navigation (F25 store dashboard): **Catalog → Attributes**, **Catalog → Product types**. Attribute groups live under **Catalog → Attributes → Groups** (tab). Page-type attributes appear in the same Attributes list, filtered by the "Used for" chip. All screens use the F25 datagrid, form, toast and confirm-dialog components. All writes send `expected_version`. On `CONFLICT` a banner appears: "This item was changed by {actor} at {time}. **Reload** / **Overwrite**".

### 12.1 Attribute list (`/catalog/attributes`)

Header: title "Attributes", count, primary button **+ Create attribute**, secondary menu (⋯): *Import attributes (F23)*, *Export attributes*, *Manage groups*.

Tabs: **Attributes** | **Groups**.

Quick-filter chips above the grid: `All` · `Product attributes` · `Page attributes` · `Customer attributes` · `Unused` · `Filterable in storefront`. A **Product type** filter (multi-select, with per-type counts) narrows the grid to attributes assigned to those types (product- or variant-level); the last choice is remembered in the saved view.

Datagrid columns (default visible ✔, sortable ⇅):

| Column | Default | Sort | Content |
|---|---|---|---|
| Name | ✔ | ⇅ | Name + input-type icon (§12.4 icons). Second line: slug in mono grey. |
| Input type | ✔ | ⇅ | Label ("Swatch", "Numeric · cm", "Reference → Page") |
| Used for | ✔ | | Badge "Products" / "Pages" |
| Group | ✔ | | Group name or "—" |
| Values | ✔ | | Predefined: `value_count` ("24 values"). Owned: "Free value". Boolean: "Yes / No". Reference: "{n} targets". |
| Product types | ✔ | ⇅ | `assigned_type_count`, link opens usage drawer |
| Used by | ✔ | ⇅ | `usage_count` formatted ("1 284 products"), "≈" prefix tooltip "Updated within a minute" |
| Flags | ✔ | | Icon chips: Required (asterisk), Storefront-visible (eye / eye-off), Filterable (funnel), Unique (fingerprint) |
| Search weight | | | none/low/medium/high |
| External reference | | | |
| Updated | | ⇅ | relative time |

Filters (filter bar "+ Filter"): Input type (multi), Used for, Group (multi), Required (yes/no), Visible in storefront, Filterable in storefront, Filterable in dashboard, Unique, Has translations missing for locale (select locale), Assigned to product type (picker), Unused (yes/no), Updated date range. Search box: name, slug, external reference (debounced 300 ms).

Sort default: Name A→Z. Saved views (F25 `saved_view`) supported.

Row click → attribute detail. Row checkbox → bulk actions bar:
- **Set group…** (modal with group select) → `attribute.bulk_update`
- **Set flags…** (modal with tri-state checkboxes for each flag: unchanged / on / off) → bulk_update. Errors per row shown in result toast "3 updated, 1 failed (Material: not filterable type)".
- **Export selected**
- **Delete…** → bulk delete impact dialog (§12.8.1) listing per attribute product types and owner counts. Blocked items listed with reason.

Empty state (no attributes): illustration, "Attributes describe your products — like color, size or material." Buttons **Create attribute**, **Start from a template ▾** (Apparel: Color, Size, Material, Fit, Care; Electronics: Screen size, RAM, Storage, Color, Warranty; Books: Author, ISBN, Publisher, Publication date, Pages; Food: Weight, Allergens, Ingredients, Organic). Templates call `attribute.bulk_create`. Link "Import from CSV".
Empty filtered state: "No attributes match these filters." + **Clear filters**.

### 12.2 Create attribute (`/attributes/new`)

One page, no wizard: everything needed to use the attribute can be set before the first save. Creating and editing share the layout of §12.3, so what is learned on one page holds on the other.

**Main column**

1. **General information**: Name * (autofocus), Slug (derived live from the name until edited; helper "Used internally and in storefront filter addresses. Lowercase letters, numbers and hyphens."), **Input type** * (select; each option has its icon, name and one-line description, grouped as below; default Dropdown), then the fields the type cannot be created without: **Entity** (reference types) and **Unit system / Unit** (numeric). Group and Internal description close the card.
2. **Values** (dropdown, multiselect, swatch only): the draft list of the values to create with the attribute. **Add value** appends a row and focuses its name; Enter in a name adds the next row; Backspace in an empty name removes the row. Row: drag handle position (order of entry), color picker (swatch), Name, Slug (derived, read-only until the attribute exists), Remove. **Bulk add** takes the paste format of §12.3.2. Empty state "No values yet. Add the options shoppers and staff can pick." Repeated names (case-insensitive) are an error on the row. Up to 1 000 values.
3. **Metadata**: public and private, collapsed.

**Right column**

1. **Used for**: three radio cards with icon, title and description: **Products** ("Describes products and their variants."), **Pages** ("Describes content pages."), **Customers** ("Describes customer accounts."). Preselected from `?kind=`. Fixed once created.
2. **Properties**: the switches of §12.3.1.

| Group in the type select | Types |
|---|---|
| Choices | Dropdown ("Pick one value from a list"), Multiple select ("Pick several values"), Swatch ("Colors or pattern images"), Yes / No ("Boolean toggle") |
| Text | Short text, Rich text |
| Numbers and dates | Number, Date, Date and time |
| Files and links | File, URL, Email |
| References | Reference, Multiple references |

Changing the input type keeps name, slug, used-for and metadata, turns off properties the new type does not support, and keeps the value drafts while the type is a choice type. **Save** sends one `attribute.create` with `values[]` and opens the detail page. Nothing is written before that. `?type=` and `?kind=` still preselect, so existing links keep working.

### 12.3 Attribute detail (`/catalog/attributes/{id}`)

Header: back link "Attributes", name, input-type badge, "Used for" badge, overflow menu (⋯): *Duplicate*, *Change slug…*, *Convert input type…*, *Change unit…* (numeric), *Validate existing values*, *View usage*, *View in audit log*, *Delete…*. Save bar (sticky bottom) appears when the form is dirty: **Discard** / **Save** (Ctrl/Cmd+S). Unsaved-changes guard on navigation.

Layout: left main column (cards), right column (properties and usage). Tabs in the header: **General** · **Usage** · **Translations**. Values are a card of the General tab, not a tab: editing an attribute and its values is one task. Metadata is a collapsed card at the end. `?tab=values` and `?tab=metadata` open General.

Order on General: **General information** (the "Basics" fields) → **Values** → **Editor** → **Validation** → **Search and sorting** → **Metadata**. Right column: **Properties** → **Usage** → **Summary**.

The input type is shown in the General information card as a disabled field with a lock icon and the helper "Fixed at creation. To use a different type, create a new attribute or convert this one." (**Convert…**, §12.8.7). The less frequent actions (*Change slug…*, *Change unit…*, *Convert input type…*, *Delete…*) sit in the overflow menu.

**Properties card.** Each row is a title, a one-line description of what the setting does, and a switch on the right:

| Property | Field | Description text | Disabled when |
|---|---|---|---|
| Required to publish | `value_required` | "Products need a value before they can be published. Drafts can be saved without it." | – |
| Visible in storefront | `visible_in_storefront` | "Shoppers see this attribute on the product page." | – |
| Filterable in storefront | `filterable_in_storefront` | "Shoppers can narrow product lists by it." | not visible, or a type that cannot be a facet |
| Show as a badge | `badge_in_storefront` | "Shown as a chip on the product." | not visible |
| Filterable in dashboard | `filterable_in_dashboard` | "Staff can filter product lists by it." | – |
| Available as a column | `available_in_grid` | "Staff can add it as a column in product lists." | – |
| Unique value | `is_unique` | "No two products can have the same value." | types that cannot be unique |

Turning off *Visible in storefront* also turns off the two switches that need it. These replace the "Dashboard" and "Requirements" cards and the switches of "Storefront & search" below; search weight, value order, facet display and buckets stay in **Search and sorting**. A numeric position for the filter in faceted navigation is not offered: the order comes from the category facet configuration (F08/F22).

**Usage card.** "{n} product types", then the first five as links with a level badge (*Product*, *Variant*, *Option*), "+{k} more" to the Usage tab, and the number of products and variants. Data: `attribute.usage`.


#### 12.3.1 General tab: cards and fields

**Card "Basics"**

| Field | Editor | Validation / behavior |
|---|---|---|
| Name * | text input, max 255, counter at 200+ | "Name is required." |
| Slug * | text input with prefix `/`, auto-derive toggle | Format error "Use lowercase letters, numbers and hyphens." Uniqueness checked on blur (`attribute.list` by slug) → "This slug is already used by attribute {name}." When the attribute is assigned to types: field read-only with lock icon and link "Change slug…" opening the change-slug modal (§12.8.5). |
| Input type | read-only label + "Convert…" link | |
| Used for | read-only (Products/Pages) | |
| Internal description | textarea 3 rows, max 1 000 | |
| Group | select (search) of attribute groups + "Create group…" inline option (mini-modal: name) | |
| External reference | text input, max 255 | Uniqueness on blur |

**Card "Editor"**

| Field | Editor | Notes |
|---|---|---|
| Help text | text input, max 500, [T] icon | Preview line below: "Shown below the field in product editors" |
| Placeholder | text input, max 255 | Only for plain_text, numeric, url, email, date |
| Default value | the attribute field renderer itself (§12.4) in edit mode with a "Clear" button | Hidden for file, reference, multi_reference, date_time and when Unique is on. Helper "Applied when new products/variants are created without a value." |

**Card "Validation"** (content per input type; all fields map to `input_config` keys, §5.13):

| input_type | Fields |
|---|---|
| dropdown | Toggle "Allow creating new values from product editor" (`allow_inline_values`); select "Who can create new values" (Anyone who edits products / Only attribute managers) |
| multiselect | same as dropdown + number inputs "Minimum selections" (0–100), "Maximum selections" (1–100). Error "Minimum cannot exceed maximum." |
| swatch | Segmented "Swatch type": Color / Image / Color or image |
| boolean | Toggle "Treat 'No' as empty" (`false_means_unset`) with helper |
| plain_text | Min length, Max length (1–10 000), toggle Multiline, Pattern (regex input with live tester: "Test value" input showing ✓/✗), Pattern error message, Transform (None / UPPERCASE / lowercase), toggle Trim whitespace |
| rich_text | Max characters (1–50 000), checkbox list "Allowed blocks" (Paragraph, Headings, Lists, Quote, Divider, Table, Image, Embed), checkboxes "Heading levels" (H2, H3, H4), inline formats |
| numeric | **Unit system** select (None, Weight, Length, Area, Volume, Temperature, Time, Data size, Custom); **Unit** select filtered by system (shows symbol + name, e.g. "cm — centimeter"); Custom unit label (text, [T]); Min, Max (decimal inputs suffixed with unit symbol); Decimal places (0–6 stepper); Step (optional); toggle Whole numbers only; Display unit (metric) / (imperial) selects (optional). Changing unit/system after values exist is disabled with link "Change unit…" (§12.8.6). |
| date | Earliest date / Latest date: each a combo of mode select (None / Fixed date / Relative to today) + date picker or "± N days" input |
| date_time | Earliest / Latest (fixed datetime or relative to now), Precision (Minute / Second) |
| file | Allowed file types: tag input with presets (Images `image/*`, PDF `application/pdf`, Documents (doc, docx, odt), Spreadsheets, 3D models (glb, usdz), Video `video/*`), Max file size (MB, 1–100; capped by plan with hint "Your plan allows up to 50 MB"), Asset kinds checkboxes |
| reference / multi_reference | **Entity** select (Product, Variant, Category, Collection, Page, Brand), disabled after values exist; **Restrict to types** multi-select of product types (product/variant) or page types (page), max 100, helper "Leave empty to allow any"; Min/Max references (multi); toggle Allow self-reference |
| url | Allowed schemes checkboxes (https, http), Allowed domains tag input (validates domain syntax, supports `*.`), Max length |
| email | Allowed domains tag input |

Tightening validation shows an inline note after save if existing values violate it: "37 existing values do not meet the new rules. **Review**" (opens `attribute.validate_existing` list drawer with owner links).

**Card "Storefront & search"**

| Field | Editor | Notes |
|---|---|---|
| Visible in storefront | switch | Off → disables and turns off "Filterable in storefront" with helper "Hidden attributes cannot be used as filters." |
| Filterable in storefront | switch | Disabled with tooltip for non-facetable types ("Text, rich text, file, URL and email attributes cannot be filters.") |
| Facet display | select filtered by facet kind (term: Auto, Checkboxes, Radio, Swatches (swatch only), Buttons; range: Auto, Slider, Buckets; boolean: Auto, Toggle; date: Auto, Date range) | Shown when filterable |
| Range buckets | repeatable rows "From / To / Label" with + Add bucket, drag to reorder; validation "Buckets must be ascending and must not overlap." | numeric/date only, when display = Buckets |
| Search weight | segmented None / Low / Medium / High | file forced None |
| Value order | segmented Manual / Alphabetical / Smart (numeric-aware) | predefined & reference |

**Card "Dashboard"**

| Field | Editor |
|---|---|
| Filterable in dashboard lists | switch |
| Available as a list column | switch (`available_in_grid`) |

**Card "Requirements"**

| Field | Editor | Notes |
|---|---|---|
| Required to publish | switch (`value_required`) | Helper "Drafts can be saved without it. Publishing requires a value. Product types can override this." Turning on shows an impact hint: "{n} published products don't have a value. They stay published but will be flagged." (from `catalog.completeness` count) |
| Unique value | switch (`is_unique`) | Only for allowed types. Turning on runs a duplicate check. On failure an inline error lists duplicate groups ("'ABC-1' is used by 2 products") with links. |

**Right column**
- **Summary card:** created/updated by & at, version, ID copy button, API slug copy button.
- **Usage card:** "Used in {n} product types" (list with level badge "Product" / "Variant · Selection"), "{n} products · {m} variants · {k} pages", link **View usage**.
- **Translations card:** per enabled locale chip with status (✓ translated, ⚠ outdated, ○ missing), link to Translations tab.

#### 12.3.2 Values tab (predefined types: dropdown, multiselect, swatch; boolean; reference)

Toolbar: search field ("Search values"), toggle **Show archived**, buttons **+ Add value**, **Bulk add**, **Find duplicates**, overflow: *Sort A→Z once* (writes manual order), *Sort smart once*, *Export values (CSV)*, *Import values (CSV, F23)*.

Values table (virtualized, supports 10 000 rows; page size 100 with infinite scroll):

| Column | Content / editor |
|---|---|
| ⠿ | Drag handle (only when Value order = Manual and no search filter active; tooltip otherwise "Clear search to reorder") |
| Swatch (swatch only) | 24 px chip; click opens swatch editor popover (§12.3.3) |
| Name | Inline-editable text (click to edit, Enter to save, Esc to cancel). Uniqueness error inline "A value with this name already exists." |
| Slug | Mono text. Pencil icon opens the rename/slug popover: Name, Slug, checkbox "Update slug from name" (unchecked by default), note "The old slug will keep working in storefront filters." |
| External reference | inline-editable |
| Used by | `usage_count` ("212 products · 48 variants"), click → usage drawer filtered to the value |
| Translations | locale status dots |
| Status | "Archived" grey badge if archived |
| ⋯ | Row menu: Edit, Archive / Unarchive, Merge into…, Delete… |

Row multi-select → bulk bar: **Archive**, **Unarchive**, **Merge…** (opens merge modal with selected values as sources and a target picker), **Delete…**.

Boolean attributes: table shows two fixed rows (Yes / No) with only Name editable. Add, delete, merge and archive are hidden. Info note "Yes/No attributes always have exactly two values."

Reference attributes: table lists target rows (read-only names with entity link icons), usage counts. No add button (targets are created by assignment). Note "Values are created when you link {entity}s in product editors."

Empty state (predefined): "No values yet. Add the options shoppers and staff can pick." Buttons **Add value**, **Bulk add**.

**Add value** inline row appears at the top/bottom (per sort): Name (autofocus), Slug (auto), swatch editor (swatch), Enter saves and opens the next blank row (rapid entry). Esc cancels.

**Bulk add modal**
- Textarea "One value per line, or separated by commas" (max 1 000 values).
- Live preview table: Name · Slug · Status ("New", "Exists, will be skipped", "Duplicate in list", "Invalid: too long").
- Swatch attributes: format `Name #HEX` per line (e.g. `Navy #1F2A44`). Preview shows the chip. Lines without hex in color mode → status "Missing color".
- Option "Insert at: End / Beginning".
- Button **Add {n} values** → `attribute_value.bulk_create(skip_existing=true)`. Result toast "38 added, 2 skipped."

#### 12.3.3 Swatch editor popover

- Tabs **Color** | **Image** (per swatch_mode; both when color_or_image).
- Color tab: saturation/hue picker, hex input (accepts `#RGB`, `#RRGGBB`, `#RRGGBBAA`; validation "Enter a hex color like #1F2A44"), alpha slider (optional), eyedropper (browser support), recent colors row, contrast preview of the chip on white and black backgrounds.
- Image tab: drop zone + **Choose from library** (F09 asset picker filtered to images). Preview 64 × 64 crop with the asset focal point. **Remove image** button.
- Footer: **Cancel** / **Apply**. In color-only mode the Image tab is hidden. In image-only mode the Color tab is hidden.

#### 12.3.4 Usage tab

- Summary tiles: Product types, Products, Variants, Pages, Published products.
- Table "Product types": Name · Level (Product / Variant) · Selection (✓) · Required (effective) · Group · Products count · link.
- Table "Referenced by": Smart collections (F08), Category facet configs (F08), Promotions (F13), Vouchers (F13), Relation rules (F11), Search settings (F22). Each row links to the referencing object.
- For values: drawer "Usage of {value}" listing owners (product thumbnail, name, status, variant name if variant-level) with pagination and **Open in product list** (navigates to the F07 product list filtered by attribute = value).

#### 12.3.5 Translations tab

Locale selector (enabled locales). Two-column table: Field | Default ({default locale}) | Translation ({locale}) with status badge (Published / Draft / Machine / Outdated) and per-row **Translate with AI** (F05 machine translation). Rows: Name, Help text, Placeholder, Unit label, then a sub-table of all predefined value names (paged, searchable) with inline editing. **Publish all drafts** button. Bulk "Translate missing with machine translation" starts an F05 `translation_job`.

#### 12.3.6 Metadata tab

Standard F25 key/value editors for public and private metadata (JSON mode toggle), with validation per 01 §4 limits.

### 12.4 Attribute field renderer (shared component)

Used by: F07 product editor (product-level attributes), F07 variant editor and variants datagrid, F07 bulk edit, F21 page editor, F06 default-value field, F08 smart-collection rule builder and facet config (filter mode), F13 promotion/voucher predicates (filter mode), F22 merchandising rules (filter mode), F23 import mapping preview (read-only mode).

#### 12.4.1 Layout & common behavior (edit mode)

- Input: owner kind, product/page type assignment list (ordered, with effective group, required, selection flags), current values (AttributeAssignmentOutput[]), locale (default locale for editing values; translations are edited in the translation view), permissions.
- **Grouping:** one card per attribute group (group `sort_order`, then groups without sort), cards titled with the group name, collapsible (initial state from `is_collapsed_by_default`, remembered per user in `user_preference`). Attributes without a group render in a card titled "Attributes" placed first. Within a card attributes follow the type assignment `sort_order`.
- **Row layout:** one attribute per row, separated by a hairline. Left: input-type icon (subtle), label (attribute name), a red `*` when effectively required (tooltip "Required to publish") and an info icon with the `help_text` tooltip. Right: the editor, then the help text and the error line (red). Below 640 px the label stacks above the editor. Labels line up in one column so a long list can be scanned.
- **Card summary:** each card header shows "{filled} of {total} filled", so a merchandiser sees what is left without scrolling.
- **Selection attributes** in the variant editor render first in a "Variant options" card with a lock-style badge "Option". Changing a selection value warns inline if another variant already has the combination: "Another variant (Navy / M, SKU TEE-NAV-M) already uses this combination." Save is disabled until resolved.
- **Validation timing:** client-side checks (lengths, regex, range, decimal places, counts) run on blur and on save. Server errors (§9.6) map to fields by `details.attribute.id`. A summary banner on save failure: "Fix 3 fields before saving" with anchor links.
- **Publish-gate display:** missing required values are **not** errors while saving drafts. They show a subtle amber left border and the label "Required to publish". When a publish attempt returns `REQUIRED_ATTRIBUTES_MISSING`, fields turn red and the banner "Fill in required attributes to publish: Material, Care instructions (+2 variants)" lists owners with links.
- **Inherited/default hint:** when a value equals the attribute default and was set automatically on create, a grey "Default" chip appears next to it.
- **Read-only mode:** if the user lacks `products:write`, editors render as formatted values (same as storefront display).
- **Stale/invalid values:** values that fail current validation (BR-F06-08) show an amber icon "This value doesn't meet the attribute's current rules: {reason}." Archived values show a grey "Archived" chip. Invalid references show "Not allowed by attribute settings".
- **Keyboard:** Tab order follows layout. Dropdown/multiselect open with Enter/Space/↓. Typing filters options. Ctrl/Cmd+Enter in rich text saves the form.
- **Empty attribute list:** the "Attributes" card stays, with "This product type has no product attributes. **Edit product type**" (if `product_types:write`; opens the type's product-level assignments, the §12.6 table, in a dialog over the page, F25 §12.8.2, so unsaved changes stay; variant attributes, options and default backfill stay on the product type page).

**In the product editor (F06.15).** The renderer is part of the product form, not a separate save: attribute changes count toward the save bar, only changed attributes are sent (`{attribute, <input_type>: null}` clears), and `expected_version` covers them.

- *Edit, any type:* the product-level attributes. A type without variants also shows the variant-level attributes of its single variant in the same place.
- *Create, type without variants:* the same cards, empty. Empty attributes are not sent, so the server applies their defaults (BR-F06-37).
- *Create, type with variants:* a **First variant** card is added with the option pickers (selection attributes, all required), the other variant attributes, SKU and prices, because `product.create` needs one variant when the type has options (BR-F07-03). More variants are added or generated after the first save.
- *Variant page:* the "Variant options" card first, then the other variant attributes.
- *Add attribute:* a button in the header of the first product-level attribute card, in edit and create mode, for users with `product_types:write`, `products:write` and the two read permissions below. It opens the §12.7 assign dialog at product level, titled "Add attribute", which says "This adds the attribute to all products of type {type}." and offers **Create attribute** (name and input type, §12.6) with `attributes:write`. An attribute is never added to a single product (BR-F07-06). The assignment saves at once, apart from the product form: unsaved changes stay, and the new field appears empty. "Apply default values to existing products" is not offered here, because it would change the open product behind its form; it stays on the product type page, as do variant attributes and options.
- *Permissions:* without `products:write` values are read-only. Without `attributes:read` or `product_types:read` the cards are replaced by the count of missing required attributes.

#### 12.4.2 Editors per input type (edit mode)

| input_type | Editor | Exact behavior | Client validation messages |
|---|---|---|---|
| **dropdown** | Searchable single-select combobox | Options: non-archived values in attribute value order, label = name, optional external reference in grey. Remote search after 300 ms for > 100 values (`attribute_value.list search`), 50 results per page with infinite scroll. Footer option **+ Create "{typed text}"** when inline creation is allowed and the user has the required permission (creates on save, shown with a "New" chip). Clear (×) button when not a selection attribute or in drafts. Archived current value shown with an "Archived" chip and can't be re-picked once changed. | "Select a value." (required, at publish) · "You can't create values for this attribute." |
| **multiselect** | Multi-select combobox with chips | Chips in selection order, draggable to reorder (sets `sort_order`). Same search and create behavior. Counter "3 / 10" when `max_values` < 100. Backspace removes the last chip. Paste of comma-separated text matches existing values by name (case-insensitive) and offers creating the rest. | "Select at most {max} values." · "Select at least {min} values." (publish) |
| **swatch** | Swatch grid picker | Grid of 28 px chips (hex fill or image thumbnail) with name tooltip, search box above when > 24 values, selected chip ringed. Compact mode (datagrid): chip + name in a dropdown. No one-click creation from typed text, because a swatch needs a color or image: **Manage values** (with `attributes:write`) opens the attribute's values in a dialog over the page, and new values can be chosen right after (F25 §12.8.2). | "Select a color." |
| **boolean** | Tri-state segmented control **Yes / No / Not set** | "Not set" = unset (hidden when `false_means_unset`, then it's a single checkbox "Yes"). Labels use the value names (e.g. "Organic / Not organic"). | – |
| **plain_text** | Single-line input, or textarea (auto-grow 2–10 rows) if multiline | Character counter "120 / 255" appears at 80 % of max. Regex validated on blur with `regex_message` or "Value doesn't match the required format." Transform applied live (upper/lower) with caret preserved. Trimming on blur. Translate icon (globe) opens the translation side panel for this value (only if translatable, §5.13.5). | "Must be at least {min} characters." · "Must be at most {max} characters." |
| **rich_text** | Block editor (EditorJS-compatible) with toolbar limited to `allowed_blocks` / `allowed_inline` | Min height 120 px, expands. "Expand" button opens full-screen editor. Paste from Word/HTML is sanitized (allowed marks only). Image blocks open the F09 picker. Counter of plaintext characters. AI action "Improve / Shorten / Translate draft" (F07 AI, if entitled). | "Text is too long ({n} / {max} characters)." |
| **numeric** | Number input with unit adornment | Right adornment shows the unit symbol. If the system has convertible units, the adornment is a small select allowing entry in another unit (e.g. type 39.6 with "cm" selected on an "in" attribute → converted on blur, with helper "= 15.6 in"). Step arrows use `step` or 1·10^-decimal_places. Accepts `,` as decimal separator in locales that use it, normalized to `.`. Min/max shown as placeholder "5 – 100 in" if no placeholder is set. | "Enter a number." · "Must be between {min} and {max} {unit}." · "Use at most {n} decimal places." · "Must be a whole number." · "Must be in steps of {step}." |
| **date** | Date picker (input with calendar popover) | Store-locale display format, ISO stored. Disabled dates outside bounds. "Today" shortcut. Clear button. | "Enter a valid date." · "Date must be on or after {min}." · "…on or before {max}." |
| **date_time** | Date + time picker | Shown in store timezone with zone label ("Europe/Warsaw"). Converted to UTC with offset on save. Precision minute hides seconds. | "Enter a valid date and time." |
| **file** | File field | Empty: drop zone "Drop a file or **browse** · PDF, images · max 20 MB" + **Choose from library**. Upload goes via F09 upload session with a progress bar and cancel. When filled: file card (icon by mime, filename, size, preview for images/PDF first page), actions **Replace**, **Download**, **Remove**. Type/size validated client-side before upload. | "This file type isn't allowed. Allowed: {list}." · "File is too large (max {size})." · "Upload failed. **Retry**" · "The file is still processing…" |
| **reference** | Entity picker (single) | Field shows the selected entity card (thumbnail, name, type/status badge, open-in-new-tab icon). **Choose {entity}** opens a modal picker: search, filters (product type restricted by `reference_type_ids`, status), list with thumbnails, keyboard navigation. Variant picker shows products expandable to variants. Category picker shows the tree. Remove (×). | "Select a {entity}." · "This {entity} type isn't allowed for this attribute." |
| **multi_reference** | Entity picker (multi) | Sortable list of entity cards (drag to reorder), **Add {entity}s** opens the same picker with multi-select and "Selected (n)" tray. Counter vs max. | "Select at most {max}." |
| **url** | URL input with leading link icon | Auto-prefixes `https://` on blur when scheme missing. **Open** button (new tab). Domain allow-list hint under the field. | "Enter a valid URL (https://…)." · "Only {schemes} links are allowed." · "Links must point to {domains}." |
| **email** | Email input with mail icon | Lower-cases the domain on blur. | "Enter a valid email address." · "Email must use {domains}." |

Unique attributes: on blur the renderer calls a uniqueness check (`attribute_value.list include_owned` lookup by unique_key) and shows an inline warning before save: "Already used by {owner name} (**open**)."

#### 12.4.3 Filter mode

Used for list filters, smart-collection rules, promotion predicates, facet configuration. It renders **conditions**, not values to store:

| input_type | Filter editor | Operators exposed |
|---|---|---|
| dropdown, swatch | Multi-select of values (swatch chips), incl. archived (labeled) | is any of / is none of / is set / is not set |
| multiselect | Multi-select + "Match any / all" toggle | any of / all of / none of / is set / is not set |
| boolean | Segmented Yes / No / Any | is |
| numeric | From / To inputs + unit select (converted to base) | between / ≥ / ≤ / = / is set |
| date, date_time | Date range or "In the last N days" / "In the next N days" | between / after / before / within last / within next |
| reference, multi_reference | Entity multi-picker | any of / none of / is set |
| plain_text (dashboard filter only) | Text input | equals / contains / starts with / is set |
| rich_text, file, url, email | Not filterable (hidden) | – |

Output of filter mode: `{attribute: "atr_…", operator, value: {value_ids[] | bool | from/to/unit | from/to dates | days | ids[] | text}}`, which is the shape F08 `collection_rule` and F13 predicates store for attribute conditions.

#### 12.4.4 Compact (datagrid) mode

Used in the F07 variants grid and product list inline editing. Each cell shows the display value. Double-click/Enter opens the same editor in a popover anchored to the cell. Paste of text into a cell resolves predefined values by name/slug (multi: comma-separated), numeric by parsing, booleans by yes/no/true/false/1/0 (localized). Unresolvable pastes mark the cell red with tooltip "No value '{text}' in {attribute}. Press Enter to create" (inline-creation rules apply). Fill-down (drag handle) applies the value to selected rows. Rich text and file cells open a side panel instead of a popover.

#### 12.4.5 Input type icons

dropdown ▾-list, multiselect checklist, swatch palette, boolean toggle, plain_text "T", rich_text paragraph, numeric "#", date calendar, date_time calendar-clock, file paperclip, reference link, multi_reference links, url globe-link, email at-sign.

### 12.5 Product type list (`/catalog/product-types`)

Header: "Product types", **+ Create product type**, ⋯ (*Import*, *Export*).

Columns:

| Column | Default | Sort | Content |
|---|---|---|---|
| Name | ✔ | ⇅ | Name + kind icon; slug second line |
| Kind | ✔ | ⇅ | Badge: Standard / Gift card / Bundle / Digital / Service |
| Variants | ✔ | | "Color × Size" (selection axes joined by ×) or "Single variant" |
| Attributes | ✔ | | "8 product · 4 variant" |
| Shipping | ✔ | | "Required" / "Not required" |
| Tax class | ✔ | | name or "Store default" |
| Products | ✔ | ⇅ | `product_count` link to F07 list filtered by type |
| Updated | | ⇅ | |

Filters: Kind, Has variants, Shipping required, Tax class, Uses attribute (picker). Search: name/slug. Bulk actions: **Delete** (blocked for types with products, listed in the result dialog with "Move products first"). Empty state: "Product types define which attributes and options your products have." Buttons **Create product type**, **Start from a template ▾** (Apparel, Footwear, Electronics, Books, Digital download, Gift card, Service). A template creates any missing attributes too, after a preview dialog listing what will be created and what will be reused (matched by slug).

### 12.6 Product type editor (`/catalog/product-types/{id}`)

Header: name, kind badge, product count link "312 products", overflow (*Duplicate*, *View products*, *Delete…*). Sticky save bar for scalar fields. Attribute list operations (assign, remove, reorder, toggle) **save immediately** with their own confirmations, because they may have impact. The save bar applies only to the General card.

**Card "General"**

| Field | Editor | Validation / behavior |
|---|---|---|
| Name * | text | unique (case-insensitive): "A product type with this name already exists." |
| Slug | text, auto | |
| Description | textarea (internal) | |
| Kind * | radio cards (Standard, Gift card, Bundle, Digital, Service) with one-line explanations | Locked with tooltip when products exist: "Kind can't change while products use this type. Create a new type and move products." |
| Product has variants | switch | On → shows Variant attributes card. Turning off: if blocked → dialog "{n} products have more than one variant. Remove extra variants or move these products to another type first." with **View products**. If allowed → confirm "Selection options will be turned off for {k} attributes." |
| Shipping required | switch | Forced off and disabled for Digital/Service ("Digital and service products are never shipped.") |
| Tax class | select (F12 classes) + "Store default" | Gift card kind: amber hint if the class has a non-zero rate |
| Default weight | number + store weight unit | |
| Default dimensions | three number inputs L × W × H + store dimension unit | |
| Track inventory by default | select: Store default / Yes / No | disabled (No) for Service |
| Variant name template | text with token autocomplete (typing `{` suggests selection attribute slugs and `{sku}`), live preview "Navy / M" from sample values | "Unknown token {x}." |
| SKU template | text with token autocomplete (§8.14 tokens and modifiers), live preview "CLASSIC-TEE-NAV-M" | "Unknown token {x}." · "Attribute {slug} is not a variant option." |
| External reference | text | |

**Card "Product attributes"** (product-level list)

- Header: count "8 / 200", buttons **Assign attributes**, **Create attribute** (opens create flow in a side sheet; on save it is auto-assigned).
- Table rows (drag handle reorders, saves immediately with toast "Order saved"):

| Column | Content / editor |
|---|---|
| ⠿ | drag handle |
| Attribute | name + input type icon + slug; click opens the attribute's edit form in a dialog over the page (F25 §12.8.2) |
| Group | select (inherit = attribute's group, shown as "Fabric & Care (default)"); change saves immediately |
| Required | tri-state select: Inherit (Yes/No) / Required / Optional → `value_required_override` |
| Values | short summary (e.g. "24 values", "Numeric · cm") |
| ⋯ | *Move to variant level…* (§12.8.4), *Remove…* (§12.8.2) |

- Group sub-headers: toggle **Group by section** shows rows grouped by effective group (drag between groups changes the group override).
- Empty state: "No product attributes. Assign attributes that describe the whole product, like Material or Brand line."

**Card "Variant attributes"** (only if has_variants, or for non-selection attributes of single-variant types: shown with title "Variant attributes" and the note "Products of this type have a single variant. Use these for SKU-level data like barcodes or per-item specs.")

- Header: count "4 / 50", "Options: 2 / 5", buttons **Assign attributes**, **Create attribute**.
- Rows:

| Column | Content / editor |
|---|---|
| ⠿ | drag handle (for selection attributes, order = axis order; a hint appears while dragging "Option order changes the variant picker order") |
| Attribute | name, icon, slug |
| Option (selection) | switch "Variant option". Disabled with tooltip for ineligible types ("Only dropdown, swatch, yes/no and number attributes can be options."), when 5 options already exist ("Up to 5 options per product type."), and for single-variant types. Toggle on → if the type has products: modal "Add {attribute} as an option" asking for **Default value for existing variants** (renderer edit mode, required) + impact ("1 840 variants of 312 products will get 'Regular'"). Toggle off → impact check. If collisions exist, a blocked dialog lists products whose variants would become identical (with links). |
| Picker display | select Auto / Dropdown / Buttons / Swatches / Variant images (only when Option on; Swatches only for swatch type) |
| Group | select |
| Required | tri-state (disabled & "Always" for options) |
| ⋯ | *Move to product level…*, *Remove…* |

- Options are pinned above non-option variant attributes with a divider "Other variant attributes".

**Assign attributes modal** (shared by both cards)
- Search box, filters: input type, group, "Show attributes used by other types".
- List with checkboxes: attribute name, icon, input type, group, "Used in {n} types". Attributes already assigned to this type (either level) are shown disabled with label "Already in product attributes" / "Already in variant attributes". Page attributes are excluded.
- For the variant level: per selected row inline toggle "Use as option" (eligibility rules as above).
- Footer: "{n} selected", **Cancel**, **Assign**.
- If any selected option needs a default (type has products): step 2 inside the modal "Default values for existing variants", one renderer row per new option (required). Also a checkbox per attribute with a default value: "Apply default value to existing products ({n})".
- Result toast: "4 attributes assigned." Warnings (e.g. "312 active products are now missing required 'Fit'") appear as a dismissible amber banner on the page with **View products**.

**Card "Products using this type"** (right column): count, link **View all**, and a **Move products to another type** action (opens the F07 bulk change-type wizard, §8.9 preview).

**Right column: "Preview" card** (toggle *Admin* | *Storefront*). *Storefront* shows a schematic product page with three zones: **Product details** (product-level attributes visible in storefront), **Shopper picks** (variant options as they will render in the picker) and **Variant facts** (non-option variant attributes); attributes hidden from the storefront are listed greyed under "Not shown to shoppers". *Admin* shows a mini mock of the product editor sections (groups and attribute labels in order) and the variant picker (axes in order with sample values), updating live with reorders. Helps catalog managers see the result.

### 12.7 Attribute groups (`/catalog/attributes?tab=groups`)

Table (drag to reorder, saves immediately): ⠿ · Name · Slug · Applies to · Attributes (count, link to filtered list) · Collapsed by default (switch) · Visible in storefront (switch) · ⋯ (Edit, Translate, Delete).
**+ Create group** opens modal: Name *, Slug, Description, Applies to (Products / Pages / Both), Collapsed by default, Visible in storefront.
Delete confirm: "Delete group '{name}'? {n} attributes and {m} product-type assignments will become ungrouped." **Delete group**.
Empty state: "Groups organize attributes into sections like 'Fabric & Care' in editors and spec tables."

### 12.8 Modals for destructive and impactful operations

All impact modals call the operation with `dry_run: true` first and show a loading skeleton ("Calculating impact…"). Confirm buttons are disabled until the preview loads. When the preview says `execution: async`, the confirm button label reads "Start background job". Afterwards a progress toast links to the F23 bulk operation page.

#### 12.8.1 Delete attribute

```
Delete attribute "Material"?
This permanently removes the attribute and all its values.

  • Used in 3 product types (T-shirt, Hoodie, Socks)
  • 1 284 products and 0 variants will lose their Material values
  • Referenced by: 1 smart collection (Organic cotton), 1 promotion (Linen −20%)
    These will be flagged for review.

Type the attribute slug to confirm: [ material ]
                                         [Cancel] [Delete attribute]
```

Blocked variant (selection in multi-variant products): "Material is a variant option in Hoodie (88 products have several variants). Turn off the option or remove it from the product type first." Only a **Close** button.

#### 12.8.2 Remove attribute from product type

"Remove 'Care instructions' from T-shirt? 3 120 products will lose their Care instructions values. This can't be undone." Checkbox "I understand values will be deleted" (required). **Remove**. For options, collision-blocked dialog lists colliding products (first 20 + "and 14 more", **Export list**).

#### 12.8.3 Merge values

- Sources: selected chips (removable). Target: dropdown of other values of the attribute (default suggestion = highest usage).
- Preview: "41 products, 188 variants will be moved to 'Navy'. 'Dark Blue', 'navy blue' will be deleted. Their slugs will keep working in storefront filters."
- If collision: red box "Merging would make variants identical in 3 products: Classic Tee (Navy/M and Dark Blue/M) …" with links. **Merge** disabled.
- Confirm **Merge {n} values**.

#### 12.8.4 Move attribute between levels

- Product → variant: "Each product's Material value will be copied to all its variants (1 284 products, 7 700 variants)." **Move**.
- Variant → product: strategy radio: *Only if all variants have the same value (recommended)* / *Use the default variant's value* / *Use the first variant that has a value*. Preview shows "12 products have different values across variants" with list (strategy 1 blocks). **Move**.

#### 12.8.5 Change attribute slug

"Change slug from `colour` to `color`? Apps and storefronts that use the slug in API queries must be updated. Storefront filter URLs with the old slug keep working." New slug input + check uniqueness. **Change slug**.

#### 12.8.6 Change unit

Radio: **Convert values** ("15.6 in → 39.6 cm. The physical value stays the same.") / **Relabel only** ("15.6 in → 15.6 cm. Use if values were entered in the wrong unit."). Preview of 5 sample conversions. **Apply**.

#### 12.8.7 Convert input type

Select target type (only allowed conversions per §8.10 shown, others disabled with reason). Preview: transformations, warnings (e.g. "4 products have 2 values and will block conversion to dropdown", "Formatting will be lost"). Lossy conversions require checkbox "I understand some data will be lost". **Convert**.

#### 12.8.8 Delete value

"Delete 'Burgundy'? Used by 12 products and 40 variants." If it's a selection value: "It is a variant option value. Choose a replacement:" value select (required) → performs merge. Else checkbox "Remove from 12 products". **Delete value**.

### 12.9 Keyboard & AI affordances

- Attribute list: `N` new attribute, `/` focus search, `E` edit selected.
- Values table: `Enter` edit cell, `Ctrl/Cmd+↑/↓` move selected value up/down (manual order), `Delete` delete selected (opens confirm).
- Product type editor: **Suggest attributes with AI** button (calls `product_type_suggest_schema` with 3–10 sample products of the type or pasted text) → review sheet listing suggestions with checkboxes (reuse existing / create new / level / option), **Apply selected**.
- Values tab: **Clean up with AI** (calls `attribute_values_normalize`) → proposals of merges and renames, each with Accept/Reject.

---

## 13. Edge cases & failure modes

| # | Case | Handling |
|---|---|---|
| E1 | Two staff create the same value inline concurrently ("Burgundy") | Unique index on (attribute, slug) → the second insert catches the conflict and re-reads the existing row. Both owners point to the same value. |
| E2 | Two variants edited concurrently into the same combination | Unique signature index (F07) → second transaction fails `DUPLICATE_VARIANT_COMBINATION`. |
| E3 | Merge runs async while a staff member edits a variant to use a source value | The batch re-validates. The source no longer exists after its batch → the edit fails `NOT_FOUND` (value) and the UI reloads the picker. If the edit commits before the batch, the batch re-points it. |
| E4 | Required attribute added to a type with published products | Products stay published (BR-F06-36), flagged incomplete. The next publish transition is blocked until filled. |
| E5 | Reference target soft-deleted (product moved to trash) | Value row kept. Storefront omits it. Dashboard shows the card greyed with "In trash". On purge the value cascades. |
| E6 | Reference target unpublished in a channel | Omitted from the owner's storefront attribute output for that channel. Facets are driven by **owner** visibility: the target value still appears as a facet value when visible owners hold it, but storefronts must not link to it (facet value carries `target_visible: false`). |
| E7 | Attribute slug equals a reserved storefront filter key (`price`, `in_stock`, `category`, `collection`, `brand`, `rating`, `tag`, `sort`, `q`, `page`) | Rejected at create/change: `INVALID` "This slug is reserved". |
| E8 | Numeric axis values 1 l vs 1000 ml on two variants | Same base → same signature → `DUPLICATE_VARIANT_COMBINATION`. |
| E9 | Floating rounding on unit conversion (e.g. 15.6 in → 39.624 cm with 1 decimal → 39.6) | Converted values rounded HALF_UP to decimal_places. Base keeps the exact converted value from the stored value (not from input). |
| E10 | Asset of a file value fails processing after assignment (F09 status failed) | Storefront output omits the file. Dashboard shows "File unavailable". Publish is not blocked unless the attribute is required (then missing). |
| E11 | Huge multiselect pasted (> max_values) | Client truncates with a warning. The server returns `TOO_MANY_VALUES`. |
| E12 | Regex catastrophic backtracking | RE2 engine (linear time). Regex length ≤ 500. Validation timeout 50 ms → `INVALID` "Pattern too complex". |
| E13 | Locale removed from environment | Translations kept but not served. Re-enabling restores them. |
| E14 | Product type changed (F07) and a required attribute has no value in the new type | Product becomes incomplete. If active, F07 decides (default: requires `allow_incomplete=true`, else `REQUIRED_ATTRIBUTES_MISSING`). |
| E15 | Value deleted that is used in F08 smart collection rules | Rule shows "This value no longer exists". F08 evaluates the condition as matching nothing (for `in`) / everything (for `not_in`) and flags the collection `needs_review`. |
| E16 | Attribute with `filterable_in_storefront` turned off while storefront URLs use it | Filter ignored and reported in `ignored_filters`. Not an error. |
| E17 | Inline creation by a user with `products:write` but attribute requires `attributes:write` | Picker hides "Create…". API returns `PERMISSION_DENIED` (details.required). |
| E18 | Selection attribute toggled on with default while some variants already have a value for it (as non-selection) | Existing values kept. The default is applied only to variants without a value. Signatures recomputed. Collisions are impossible since adding an axis only splits. |
| E19 | `has_variants` true→false when all products have exactly one variant but the type has selection attributes | Allowed: selection flags cleared, signatures nulled, attributes kept as non-selection. |
| E20 | Import (F23) of 50 000 products with values by name in mixed case | Value resolution is case-insensitive on name, then slug, then external_reference. Inline creation follows the attribute setting. Created values are reported in the import summary. |
| E21 | Schema-change job lock held and the worker crashes | Lock lease 10 min with heartbeat. Expired lease → job marked failed, lock released, retry possible. |
| E22 | Boolean attribute required with `false_means_unset` | Only "Yes" satisfies required. The UI shows a single checkbox, and help text warns "Products must be marked Yes to publish". Allowed but warned at save ("Required + 'No means empty' means every product must be Yes."). |
| E23 | Swatch hex with alpha used in storefront | Returned as 8-digit hex. Storefronts may ignore alpha. |
| E24 | Very long value names in facets | Name ≤ 255. Storefront truncation is the client's job. |
| E25 | Deleting an attribute group used in F08 facet config | No effect (F08 references attributes, not groups). |
| E26 | `previous_slugs` collision: new value slug equals another value's previous slug | Allowed. Current slugs take precedence in resolution. The previous slug is removed from the other value's list (to avoid ambiguity) and reported in the response warnings. |
| E27 | Page-type attribute referencing products (e.g. "Featured products" on a landing page) | Allowed (BR-F06-09). Storefront omits products not visible in the channel. |
| E28 | Attribute default refers to an archived value | Default validation fails on save of the attribute (`VALUE_ARCHIVED`). If the value is archived later, the default is ignored on create, and a warning is shown on the attribute page. |

---

## 14. Non-functional

| Area | Requirement |
|---|---|
| Limits | 2 000 attributes/env · 10 000 predefined values/attribute · 200 product attrs + 50 variant attrs/type · ≤ 5 selection · 100 values per multi owner · 1 000 values per bulk create · 100 items per bulk op · 10 previous slugs · 100 reference type IDs |
| Latency (p95) | `attribute.list` < 200 ms · `attribute_value.list` (search, 10 000 values) < 150 ms · assignment write for one owner with 50 attributes < 120 ms (excl. owner logic) · product editor schema load (type + attributes + values for ≤ 200 attributes, first 100 values each) < 300 ms · `products.facets` < 200 ms with F22 (DB fallback < 800 ms for ≤ 10 000 candidates) · impact preview < 2 s for ≤ 100 000 assignments (async otherwise, shown as "Calculating…" then result) |
| Throughput | Sync schema changes ≤ 10 000 affected rows. Async batches 1 000 owners/tx, target ≥ 20 000 assignments/min/env. |
| Caching | Storefront attribute definitions and value lists cached per (env, locale) with surrogate keys `atr:<id>`, purged on `attribute.*` events. Facets cached 60 s. Dashboard schema per product type cached client-side with version ETag. |
| Consistency | Assignment writes transactional with the owner write. `usage_count`/`product_count` caches eventually consistent (≤ 60 s). Search/facet index eventually consistent (F22 target ≤ 5 s). |
| Security | Storefront never returns hidden attributes, `private_metadata`, `description`, `external_reference`, `usage_count`. Rich text sanitized (allow-list) on write and on output. File URLs only for public assets. Regex evaluated with RE2. Inline creation permission-checked. |
| Audit | All admin mutations logged (F02) with before/after of scalar fields. Merges/deletes log affected counts. Async jobs log job ID. |
| Data lifecycle | No soft delete for F06 tables. Owned values purged with owners. Orphan shared reference rows GC'd nightly (usage 0 for > 24 h). Translations follow parents. |
| Multi-environment | Environment clone (F02) copies attributes, values, groups, product types and assignments with ID remapping. Slugs/external refs are preserved so integrations keep working. |
| Accessibility | Renderer editors fully keyboard operable. Swatch chips have names as `aria-label` and a visible focus ring. Color is never the only selection indicator (checkmark overlay). |
| i18n | All UI strings localized. Number/date formats per staff locale. Unit symbols localized where conventional (e.g. "l" vs "L" preference via F05 setting). |

---

## 15. Acceptance criteria

**Attributes & values**

- **AC-F06-01** Given no attribute with slug `color`, when a catalog manager creates a swatch attribute "Color" with values Red `#D0021B` and Navy `#1F2A44`, then the attribute has slug `color`, two values with slugs `red`, `navy`, sort orders 0 and 1, and `attribute.created` is emitted with both values.
- **AC-F06-02** Given a swatch attribute in mode `color`, when a value is created without hex, then the API returns `SWATCH_COLOR_REQUIRED` and nothing is created.
- **AC-F06-03** Given a dropdown attribute with values S, M, L, when "Bulk add" is used with "S, XL, xl, 2XL", then XL and 2XL are created (sort orders 3 and 4), S is skipped as existing, "xl" is skipped as a duplicate in the list, and the result reports 2 created and 2 skipped.
- **AC-F06-04** Given a boolean attribute, when creating it, then exactly two values (`true` "Yes", `false` "No") exist, and attempts to delete or add values return `SYSTEM_VALUE`.
- **AC-F06-05** Given an attribute assigned to a product type, when `attribute.update` changes its slug, then `SLUG_LOCKED` is returned. When `attribute.change_slug` is called with confirm, then the slug changes, the old slug is in `previous_slugs`, and a storefront filter using the old slug still filters correctly.
- **AC-F06-06** Given a value "Dark Blue" renamed to "Navy Blue" without `regenerate_slug`, then its slug stays `dark-blue`. With `regenerate_slug: true` the slug becomes `navy-blue` and `dark-blue` is added to `previous_slugs`.
- **AC-F06-07** Given values "Navy" (used by 10 products) and "navy blue" (used by 3 products, 1 of which also has Navy on a multiselect), when merging "navy blue" into "Navy", then 12 distinct products hold Navy, no product holds Navy twice, "navy blue" is deleted, its slug resolves to Navy, and `attribute.values_merged` reports affected products = 3.
- **AC-F06-08** Given Color is a selection axis and product P has variants (Navy, M) and (Dark Blue, M), when merging Dark Blue into Navy, then `MERGE_WOULD_DUPLICATE_VARIANTS` is returned listing P and both variant IDs, and nothing changes.
- **AC-F06-09** Given a value used as a selection value by 40 variants, when deleting it without `replacement_value_id`, then `VALUE_IN_USE_AS_SELECTION` is returned. With a replacement (no collisions), the variants are re-pointed and the value is deleted.
- **AC-F06-10** Given an archived value "Teal", when a staff member opens a product dropdown, then Teal is not offered. A product already holding Teal shows it with an "Archived" chip and can be re-saved unchanged.
- **AC-F06-11** Given a plain_text attribute with `max_length` 20 and regex `^[A-Z0-9-]+$` with message "Use upper-case code", when saving a product with "abc", then `VALUE_PATTERN_MISMATCH` with message "Use upper-case code" is returned on `attributes[i].plain_text`.
- **AC-F06-12** Given a numeric attribute in `in` with 1 decimal place, when a value is entered as `{"value":"39.6","unit":"cm"}`, then the stored value is 15.6 in, the base value is 396.24 mm, and the storefront requesting `unit_system=metric` receives converted "39.6 cm".
- **AC-F06-13** Given a numeric attribute with `min` 5 and `max` 100, when entering "120", then `VALUE_OUT_OF_RANGE` is returned with details min/max.
- **AC-F06-14** Given a file attribute allowing `application/pdf` with max 5 MB, when assigning a 7 MB PDF asset, then `FILE_TOO_LARGE`. When assigning a PNG, then `FILE_TYPE_NOT_ALLOWED`.
- **AC-F06-15** Given a reference attribute to products restricted to product type "Accessory", when assigning a product of type "T-shirt", then `REFERENCE_TARGET_NOT_ALLOWED`.
- **AC-F06-16** Given a referenced product is purged, then the shared value row and all assignments to it are removed and `attribute.value.deleted` with reason `reference_target_deleted` is emitted.
- **AC-F06-17** Given an `is_unique` plain_text attribute "Model code" and product A holds "AB-1", when product B saves "ab-1 ", then `ATTRIBUTE_VALUE_NOT_UNIQUE` with `details.conflicting_owner = A`.
- **AC-F06-18** Given an attribute with existing duplicate values, when enabling `is_unique`, then the update fails with `ATTRIBUTE_VALUE_NOT_UNIQUE` and `details.duplicates` lists the groups.
- **AC-F06-19** Given a rich_text value containing `<script>` and an `onclick` attribute, when saved, then they are stripped, and the stored document and plaintext contain no script.

**Input type conversion & units**

- **AC-F06-20** Given a dropdown attribute used by 100 products, when converted to multiselect, then all 100 products keep their value and the attribute's input_type is multiselect.
- **AC-F06-21** Given a multiselect where 4 products hold 2 values, when converting to dropdown with dry_run, then the preview reports `CONVERSION_DATA_LOSS` with those 4 products and the conversion is blocked.
- **AC-F06-22** Given a numeric attribute in `cm` with values 10 and 20, when changing unit to `mm` with mode `convert`, then values become 100 and 200 mm and base values are unchanged. With mode `relabel` they become 10 and 20 mm and base values are 10 and 20.

**Product types**

- **AC-F06-23** Given a new product type "T-shirt" with variant attributes Color (swatch) and Size (dropdown) both as options, then `variant_selection_count = 2` and the type output lists them in axis order.
- **AC-F06-24** Given a type with 5 options, when toggling a 6th, then `SELECTION_LIMIT_EXCEEDED`.
- **AC-F06-25** Given a multiselect variant attribute, when toggling it as an option, then `SELECTION_NOT_SUPPORTED_FOR_INPUT_TYPE`.
- **AC-F06-26** Given attribute Material assigned at product level of type T, when assigning it at variant level of T, then `ATTRIBUTE_ALREADY_ASSIGNED`.
- **AC-F06-27** Given type T has 312 products with variants, when adding option "Fit" without `default_value_for_existing`, then `SELECTION_REQUIRES_DEFAULT`. With default "Regular", every existing variant holds Fit = Regular and signatures are recomputed with no collisions.
- **AC-F06-28** Given type T where product P has variants (Red, S) and (Red, M), when removing option Size (or toggling it off), then `ATTRIBUTE_IN_USE_AS_SELECTION` with P listed.
- **AC-F06-29** Given type T where one product has 3 variants, when setting `has_variants=false`, then `HAS_VARIANTS_CHANGE_BLOCKED` with count 1.
- **AC-F06-30** Given type T with 10 products, when changing kind from standard to digital, then `KIND_LOCKED`. Given an empty type, when setting kind = digital with `is_shipping_required = true`, then `INVALID`.
- **AC-F06-31** Given type T with products, when deleting it, then `DEPENDENCY` with product_count.
- **AC-F06-32** Given Material is product-level in T and products have values, when moving it to variant level, then every variant of each product holds its product's value and product-level assignments are removed.
- **AC-F06-33** Given Material is variant-level and product P's variants hold Cotton and Linen, when moving to product level with strategy `require_identical`, then `VALUES_DIFFER_ACROSS_VARIANTS` lists P. With `take_default_variant`, P gets the default variant's value.
- **AC-F06-34** Given `variant_name_template = "{color} / {size}"` and a variant with Navy/M and an empty name, then its display name is "Navy / M" in `en` and "Granatowy / M" in `pl` when the value translation exists.
- **AC-F06-35** Given removing an attribute from a type affects 25 000 assignments, when confirmed, then an async bulk operation starts, the attribute is locked for other schema changes (`SCHEMA_CHANGE_IN_PROGRESS`), and on completion `product_type.attributes_changed` is emitted with affected counts.

**Assignments & publish gate**

- **AC-F06-36** Given product type T with required product attribute Material, when saving a draft product without Material, then the save succeeds. When setting status active, then `REQUIRED_ATTRIBUTES_MISSING` lists Material.
- **AC-F06-37** Given a variant of a type with options Color and Size, when creating it with only Color, then `VARIANT_SELECTION_INCOMPLETE` (on save, even for drafts).
- **AC-F06-38** Given product P has variant (Navy, M), when creating another variant (Navy, M), then `DUPLICATE_VARIANT_COMBINATION` with `details.existing_variant`.
- **AC-F06-39** Given variant V lacks required non-selection attribute "Model code", when its channel listing is made purchasable (price + available), then `REQUIRED_ATTRIBUTES_MISSING` lists V.
- **AC-F06-40** Given a product input contains an attribute not in its type, then `ATTRIBUTE_NOT_IN_PRODUCT_TYPE` on `attributes[i].attribute`.
- **AC-F06-41** Given multiselect values sent in the order [elastane, cotton], when read back, then they are returned in that order.
- **AC-F06-42** Given a dropdown with `allow_inline_values=true`, when a product is saved with `{"new":"Burgundy"}` and "burgundy" exists, then the existing value is assigned and no new value is created.
- **AC-F06-43** Given an attribute with default value "Regular", when a product is created without that attribute, then it holds "Regular". When the product is later updated without mentioning it, it is unchanged. When updated with `null`, it is cleared.

**Facets & storefront**

- **AC-F06-44** Given channel PL with 3 visible products (P1 red/blue variants, P2 red, P3 green) and Color variant-level filterable, when requesting facets with filter color=red, then the Color facet counts are red 2, blue 1, green 1 (disjunctive) and `total_count` = 2.
- **AC-F06-45** Given P1 has variants (Red, S) and (Blue, M), when filtering color=red AND size=M, then P1 is not returned (same-variant semantics).
- **AC-F06-46** Given an unpublished product in channel PL holding value "Teal", then Teal does not appear in PL facets.
- **AC-F06-47** Given numeric Screen size in `in`, when filtering `{gte: 33, lte: 40, unit: "cm"}`, then products with 13.3 in (33.78 cm) and 15.6 in (39.62 cm) match.
- **AC-F06-48** Given a filter on an unknown attribute slug `colour`, then results are returned unfiltered for it and `ignored_filters` contains `{slug: "colour", reason: "unknown_attribute"}`.
- **AC-F06-49** Given an attribute with `visible_in_storefront=false`, then it never appears in storefront product output, `attributes.list` or facets.
- **AC-F06-50** Given a page reference attribute whose target page is unpublished, then the storefront product output omits that reference.

**Dashboard**

- **AC-F06-51** Given the product editor for a type with groups "Fabric & Care" (collapsed by default) and "Fit", then attributes render in two cards in group order, with the collapsed state honored and remembered per user.
- **AC-F06-52** Given a numeric field with unit `in` and the convert select set to `cm`, when typing 39.6 and blurring, then the field shows 15.6 in with helper "= 15.6 in" and saves 15.6.
- **AC-F06-53** Given the Values tab of a 5 000-value attribute, when scrolling, then rows load incrementally (virtualized) and search returns results within 300 ms of typing.
- **AC-F06-54** Given the delete-attribute modal, then the delete button stays disabled until the impact preview has loaded and the slug confirmation matches.
- **AC-F06-55** Given a user without `attributes:write` but with `products:write`, and an attribute requiring `attributes:write` for inline creation, then the dropdown does not show "+ Create".

**MCP**

- **AC-F06-56** Given an agent calls `attribute_delete` without confirm, then it receives the ImpactReport and an `impact_token`. Calling with `confirm: true` and the token deletes it. A token older than 10 minutes returns `IMPACT_TOKEN_INVALID`.
- **AC-F06-57** Given `product_type_suggest_schema` with 10 T-shirt samples, then it returns a plan reusing existing `color`/`size` attributes and proposing new ones, without writing anything.

**Attribute editing (F06.15)**
- **AC-F06-58** Given a product whose type assigns Material, Weight (g) and an attribute hidden from the storefront, when `product.get` is called, then `attributes[]` holds the three with their values in type order, and an attribute without a value is not listed.
- **AC-F06-59** Given a product with variants that hold options, when `product.get`, `variant.get` or `variant.list` is called, then each variant carries its own `attributes[]` with `is_variant_selection` and `selection_display`.
- **AC-F06-60** Given an attribute assigned to one type at product level and to another as an option, when `attribute.usage` is called, then both types are listed with their level, and the product, variant and published-product counts are distinct owners.
- **AC-F06-61** Given the create page, when a user enters a name, picks Dropdown, adds two values, turns on "Required to publish" and saves, then one `attribute.create` is sent with both values and the flag, and the detail page opens.
- **AC-F06-62** Given the create page with two values of the same name in different case, when the user saves, then the second row shows an error and nothing is sent.
- **AC-F06-63** Given the detail page, then the input type is shown locked, the values are editable on the same page, and the Usage card links to the product types that use the attribute.
- **AC-F06-64** Given a product in the editor, when the user changes one attribute and clears another and saves, then `product.update` carries exactly those two entries, the cleared one as `null`.
- **AC-F06-65** Given a new product of a type with options, when the user saves without choosing an option, then the option shows an error and nothing is sent; with the options chosen, `product.create` carries one variant with them.
- **AC-F06-66** Given a server error on an attribute entry, then the message appears at that attribute's row.
- **AC-F06-67** Given a product whose type has no product attributes, when the editor opens, then the "Attributes" card shows the empty message, with **Edit product type** and **Add attribute** only for a user with `product_types:write`.
- **AC-F06-68** Given a product with unsaved changes, when the user adds an attribute from the card, then `product_type.assign_attributes` is sent at product level, the new field appears, and the unsaved changes are kept.
- **AC-F06-69** Given the "Add attribute" dialog, when the user creates an attribute there, then it is created, assigned to the product type and shown as a field.
- **AC-F06-70** Given a product with unsaved changes and a swatch attribute, when the user adds a value under **Manage values**, then it happens in a dialog, the new value can be chosen right after, and the unsaved changes are kept.
- **AC-F06-71** Given a product with unsaved changes, when the user opens **Edit product type** and assigns an attribute, then it happens in a dialog, the new field appears, and nothing is sent for the product.
- **AC-F06-72** Given the product type page with unsaved changes, when the user clicks an attribute's name, then the attribute's form opens in a dialog; saving it sends `attribute.update` only, closes the dialog and keeps the type's unsaved changes.

---

> **B1A.3 as built (2026-12-17).** Storefront attribute info (`storefront_attribute.list`, `storefront_attribute.get`) carries the public `id` (`atr_…`), and the list filter takes `ids`, so a storefront can match F08 category facet configurations, which name attributes by id.

> **B1A.4 as built (2026-12-17).** `attribute.badge_in_storefront` (§5.1) and `is_key_spec` on both assignment tables (§5.8, §5.9), migration with defaults false. `attribute.create`/`attribute.update` take `badge_in_storefront`; `product_type.update_attribute_assignment` takes `is_key_spec` (at most six per type across both levels, `KEY_SPEC_LIMIT_EXCEEDED`); `product_type.duplicate` and `move_attribute_level` keep the flag. The storefront attribute projection (`storefront_product.get`, variants) adds `key_spec` and `badge` to each attribute; a storefront shows the key specifications in the order of the type. Dashboard: a "Shown as a badge in storefront" switch on the attribute's Storefront card and a "Key spec" column with a switch on the product type's assignment tables.

> **Storefront attribute groups (fix, 2026-12-18).** The storefront projection groups an attribute by the assignment's `attribute_group_id` override, else the attribute's own default `attribute_group_id` (§5.1, §5.4). An override to a hidden group hides it; an attribute whose effective group is hidden or unset lands in the ungrouped bucket.

## 16. Build slices

| Slice | Scope | Depends on | ACs |
|---|---|---|---|
| **F06.1** Core schema: attributes & values (predefined types) | Tables `attribute`, `attribute_translation`, `attribute_value`, `attribute_value_translation` (all columns; CHECKs), types dropdown/multiselect/swatch/boolean; CRUD + bulk create/upsert/delete for attributes and values; slug rules incl. previous_slugs; archive; reorder; events `attribute.*`, `attribute.value.*`; permissions | F02, F04 core, F05 locales, F09 (swatch assets) | 01–06, 10 |
| **F06.2** Free-value types & validation engine | Owned value storage for plain_text, rich_text (sanitizer), numeric (unit catalog, conversion, base normalization), date, date_time, file (F09 asset checks, asset_usage), url, email; `input_config` schemas; §8.2 validator; uniqueness (`unique_key`); generated labels | F06.1, F09 | 11–14, 17–19 |
| **F06.3** Reference types | reference/multi_reference shared-target rows, `entity_type`, `reference_type_ids`, target resolution (product, variant, category, collection, page, brand), label refresh on target events, cascade + GC | F06.2; F07/F08/F21 tables exist (FKs can be added when the target tables land; resolution via provider interface) | 15, 16, 50 |
| **F06.4** Attribute groups | `attribute_group`, NEW `attribute_group_translation`, CRUD, reorder, delete fallback | F06.1 | – |
| **F06.5** Product types | `product_type`, `product_type_attribute`, `product_type_variant_attribute`; CRUD, assign/unassign (sync path), reorder, selection rules, kind rules, templates validation (§8.13/8.14), duplicate; events `product_type.*` | F06.1, F12 (`tax_class`) | 23–26, 29–31, 34 |
| **F06.6** Assignment service & publish gate | `product_attribute_value`, `variant_attribute_value`, `page_attribute_value`; `AttributeAssignmentService` §8.1 incl. inline creation, defaults on create, selection completeness + signature §8.3 (with F07 column), `CompletenessService` §8.5, `catalog.completeness`, `attribute.bulk_assign`; change payloads for owner events | F06.2, F06.5, F07.1 (product/variant tables) | 36–43 |
| **F06.7** Impact analysis & schema-change engine | ImpactReport, reference-provider registry, sync/async execution via F23 bulk_operation with locks; unassign with value deletion, toggle selection (defaults/collisions), move level, has_variants change, value delete with replacement, merge (+ collision check), duplicate finder | F06.6, F23 bulk_operation | 07–09, 27, 28, 32, 33, 35 |
| **F06.8** Conversions | `attribute.convert_input_type` matrix §8.10, `attribute.change_unit` relabel/convert, `attribute.validate_existing` | F06.7 | 20–22 |
| **F06.9** Storefront API & facets | AttributeAssignmentOutput projections, group_by, unit conversion output, `attributes.list`, `attribute.get`, `attribute_values.list`, `variant_selection` projection, `products.facets` DB fallback §8.12, filter semantics incl. same-variant, F22 projection contract | F06.6, F07 visibility/purchasability | 44–49 |
| **F06.10** Dashboard: attributes | Attribute list, create flow (type picker), detail (all cards per type), Values tab (virtualized table, inline add, bulk add, swatch editor), Usage, Translations, Metadata tabs, groups tab, impact modals (delete, merge, value delete, slug, unit, convert) | F06.1–F06.8, F25 shell | 53, 54 |
| **F06.11** Attribute field renderer | Shared component: edit mode for 14 types, grouping, validation messages, publish-gate display, compact datagrid mode, filter mode, read-only mode | F06.6, F09 picker, F25 | 51, 52, 55 |
| **F06.12** Dashboard: product types | Product type list, editor (General, Product attributes, Variant attributes, assign modal with defaults, option toggles, level move, preview card), templates | F06.5, F06.7, F06.11 | – |
| **F06.13** MCP & AI tools | Destructive two-step confirm with impact tokens; `product_type_suggest_schema`, `attribute_values_normalize`, `catalog_fill_attributes`; dashboard AI buttons | F06.7, F04 MCP, F03 entitlement `ai_content` | 56, 57 |
| **F06.14** Storefront preview & product-type filter *(v1.1)* | §12.6 Preview card *Admin \| Storefront* toggle (Product details / Shopper picks / Variant facts zones, "Not shown to shoppers" list, live on reorder/visibility change); §12.1 attribute list *Product type* filter with counts and `Customer attributes` chip; `attribute.list` filter `product_type_ids[]` | F06.12 | Preview zones match storefront API attribute placement for a fixture type |
| **F06.15** Attribute editing | `attributes[]` on admin product and variant outputs (§9.1), `attribute.usage`, one-page create and edit (§12.2, §12.3), the renderer in the product and variant editors, "Add attribute" and the dialogs over an open form (§12.4.1) | F06.10, F06.11, F07.13 | 58–72 |

Parallelization: F06.1 → (F06.2, F06.4, F06.5 in parallel) → F06.3 & F06.6 → (F06.7, F06.9, F06.11 in parallel) → (F06.8, F06.10, F06.12, F06.13).

---

## 17. Open questions

| ID | Question | Proposed default |
|---|---|---|
| OQ-F06-01 | **NEW table `attribute_group_translation`** is not in the registry. Group names appear in storefront spec tables and need translation. Add it to the registry? | Yes, add under F06. |
| OQ-F06-02 | Should attribute *names* be overridable per product type (e.g. "Size" shown as "Shoe size" on the Footwear type)? Saleor doesn't support it. | No in v1. Create a separate attribute. |
| OQ-F06-03 | Saleor 3.23 added `CUSTOMER_TYPE` attributes. Should F06 support `attribute_type = customer_type`? | ✅ **Resolved (03 R-22, reversed):** yes. F06 adds the `customer_type` family and `customer_attribute_value` (§5.12a); F14 owns customer types. F19 `customer_attribute_definition` stays for automation traits. |
| OQ-F06-04 | Should we support a `numeric_range` input type (e.g. "Age 3–6 years", "Operating temperature −20…40 °C") as a 15th type? | Not in v1. Use two numeric attributes. |
| OQ-F06-05 | Locale-specific files (e.g. a manual PDF per language) for `file` attributes? | Not in v1. Use metadata, a page reference, or a per-locale attribute. |
| OQ-F06-06 | Persisted completeness cache for catalog-wide "incomplete products" filtering (column owned by F07, e.g. `product.missing_required_count`)? | Propose F07 adds `missing_required_count smallint` maintained by F06 jobs. Until then the filter is computed per page only. |
| OQ-F06-07 | App-provided synchronous attribute validation hook (e.g. GS1 GTIN validation against an external registry)? | Not in v1. Apps can validate asynchronously via webhooks and flag via metadata. |
| OQ-F06-08 | Should predefined values support **per-channel visibility** (e.g. hide a color name in one market)? | No. Use archived values or separate attributes. |
| OQ-F06-09 | Should selection axes allow `multiselect` (e.g. "Pack contents") or `reference` (e.g. axis by linked fabric page)? | No. Axis must be single-valued. A reference axis is useful but deferred. |
| OQ-F06-10 | Should the publish gate also enforce `min_values` for non-required multiselects (i.e. "if any value is set, at least N")? | No. min_values applies only when required. |
| OQ-F06-11 | Unit catalog extensibility: merchants may need units like "sheets", "carats", "ppi" with conversions between them. | Custom unit system without conversions in v1. |
| OQ-F06-12 | Value-level `metadata` is public (01 §4). Should storefront output include value metadata (e.g. a "size_group" hint)? | Yes, opt-in via `include_metadata=true` on storefront attribute output. Confirm with F04 API conventions. |
| OQ-F06-13 | F07 asks F06 to expose `variant_name_template` and `selection_display`. Both are defined here (§5.7, §5.9). F08 asks for a "filter mode" renderer (§12.4.3). Confirm the shared output shape `{attribute, operator, value}` with F08 `collection_rule` and F13 predicates. | As specified in §12.4.3. |

**Built in F06.7 (impact analysis and schema-change engine).** Decided while building:

- **One report shape.** Every guarded operation (`attribute.delete`, `attribute_value.delete`/`merge`, `product_type.assign_attributes`/`unassign_attributes`/`update_attribute_assignment`/`move_attribute_level`) returns the shared `ImpactReport` (`packages/contracts/src/operations/impact.ts`) on `dry_run` or without `confirm`. Fields added to §8.8.1: `execution: sync|async` and `bulk_operation_id` (set once queued). A domain error that would block the real call becomes `blocked: true` with `blocking_reasons`.
- **Execution planner.** At most 10 000 affected assignments run synchronously in one transaction. Above that the change is queued through the `SchemaChangeQueue` port and a `bulk_operation_id` is returned. F23 is not built, so the default queue refuses with `INVALID` (`details.reason: bulk_operation_unavailable`). F23's worker calls `SchemaChangeEngine.execute(job, bulk_operation_id)`. The job applies the change in one transaction; the 1 000-owner batching of §8.8 comes with F23.
- **Schema-change lock** (migration 0052): table `schema_change_lock` (PK `scope_kind` in `attribute|product_type`, `scope_id`). Written when a job is queued, removed when it ends. A second schema change in the same scope returns `SCHEMA_CHANGE_IN_PROGRESS`. Owner edits are not blocked.
- **Reference providers.** `ReferenceProviders` lets other modules (F10, F21, F22, …) report counts for `ImpactReport.references`; unit-tested with a fake. Modules not built yet contribute nothing.
- **`attribute_value.delete`** takes `replacement_value_id`; with it the delete is a merge into the replacement (event `attribute.values_merged`).
- **Merge** simulates selection signatures (§8.3) before writing and fails with `MERGE_WOULD_DUPLICATE_VARIANTS` listing the colliding variants. `find_duplicates` implements all three strategies of §8.7.
- **Open:** the MCP `impact_token` two-step is F06.13.

**Gaps found in F06.6, fixed in the contracts:** `catalog.completeness` returns `{items: [{owner, missing: [{attribute, slug, name, level}], incomplete}]}` (the table row above is the older shape), and `DUPLICATE_VARIANT_COMBINATION` details carry `existing_variant`.

**Built in F06.8 (conversions).** Decided while building:

- **Output.** `attribute.convert_input_type` and `attribute.change_unit` return `{applied, attribute, report}`: `report` is the F06.7 `ImpactReport` (`blocked`, `blocking_reasons`, `warnings`, `execution`, `bulk_operation_id`), `applied` is false for a preview, a blocked change or a queued job. They follow the F06.7 flow: `dry_run` never writes, a change that touches assignments needs `confirm: true` (else `DEPENDENCY` with the report), more than 10 000 assignments queue under the attribute lock, and the engine runs the operation again with `confirm`.
- **Errors map to 409** (`CONVERSION_DATA_LOSS`, `INPUT_TYPE_CONVERSION_NOT_ALLOWED`, `ATTRIBUTE_IN_USE_AS_SELECTION`) and 422 for `UNIT_INCOMPATIBLE`. On a dry run they are `blocking_reasons`. `CONVERSION_DATA_LOSS` details carry `reason`: `multiple_values` (multiselect or multi reference to a single type; `owners[≤100]`), `not_numeric` / `too_precise` (plain text to numeric; `failures[≤100]` with owner, value and reason) or `lossy` (needs `confirm_lossy`).
- **Matrix details.** Conversions stay inside §8.10; every other pair is `INPUT_TYPE_CONVERSION_NOT_ALLOWED`. An attribute that tells variants apart can only move among dropdown, swatch, boolean and numeric. `input_config` of the new type is its defaults plus the old keys the new schema accepts, unless the caller passes one. Plain text to numeric picks `decimal_places = max(2, longest fraction)` and the unit system `none`; numeric to plain text drops the unit. Plain text to rich text escapes `& < >` and splits paragraphs on blank lines. Flags the new type cannot carry (`filterable_in_storefront`, `is_unique`, `facet_display`, `range_buckets`, defaults) are reset and reported as warnings, not refused. Defaults carry only between the choice types.
- **Unit change.** `convert` rounds half up to `decimal_places`, keeps base values, converts `min` and `max`, and warns `VALUES_ROUNDED` with a count. `relabel` keeps the numbers, recomputes base values and uniqueness keys, and recomputes selection signatures of numeric axes. Custom units only relabel. Labels are regenerated (§8.4) in both modes.
- **`attribute.validate_existing`** replays each held owned value through the §8.2 validator against the current `input_config` and checks `min_values` / `max_values` of multi-valued types. Items carry `owner`, `value`, `reason` and the error `code`; `first` caps the list (default 100, max 1 000) while `invalid_count` counts all.
- **Open:** the dashboard's "Review" drawer (F06.10) and the MCP `impact_token` two-step (F06.13). Reference narrowing flags (BR-F06-04) are not part of `validate_existing` yet.

**Built in F06.9 (Storefront API and facets).** Decided while building:

- **Operation names** follow the F07 storefront convention (`storefront_<resource>.<verb>`, GET): `storefront_attribute.list` (`/attribute`), `storefront_attribute.get` (`/attribute/get?slug=`), `storefront_attribute_value.list` (`/attribute/values?attribute=`) and `storefront_product.facets` (`/product/facets`). They are the §9.3 `attributes.list`, `attribute.get`, `attribute_values.list` and `products.facets`. `filter`, `context`, `facets` and `units` of `facets` may be JSON text in the query.
- **Filter input.** `products.facets` takes `filter.attributes[]` with `slug` (§8.12.1); F07 `storefront_product.list` keeps `attribute` (a slug, `slug:x`, `ext:x` or `atr_…`) and now resolves bare slugs, evaluates a variant-level attribute through a variant, and requires all variant-level filters of a request to hold on the same variant. `match: all` is supported on both. `ignored_filters[]` entries are `{slug, reason: unknown_attribute | not_filterable | unknown_value | unknown_unit, value?}`; the list operation does not report them.
- **Facets** are computed in the database (§8.12.4): products visible and listed in the channel, `context.category` (with descendants by path), `product_types`, `search` (name) and the `price`, `on_sale` and `in_stock` filters (B1A.2; the system facets `price`, `on_sale` and `in_stock` come when `facets` names them, see F22 "B1A.2 as built"); counts are products, a facet ignores its own filter, variant-level counts consider purchasable variants that also satisfy the other variant-level filters. More than 10 000 candidates are counted on a sample and flagged `approximate`. Term facets for dropdown, multiselect, swatch; `boolean` with `true_count`/`false_count`; `range` for numeric (min, max, buckets of §8.12.3 or `range_buckets`, shown in `units[system]`, or the `unit_system` default, or the attribute unit) and for date and date_time (span only). Responses carry `Cache-Control: s-maxage=60`.
- **Projections.** The `AttributeAssignments` port gets `options {locale, channelId, unitSystem, units, onlySelection}` on `storefrontAttributes` and `storefrontSelection`; F07 passes the channel and locale. Values follow the §9.1 table, add `display_value`, and numeric values carry `converted` when units are asked; reference targets are hidden unless visible in the channel. `storefront_product.get` takes `group_by: attribute_group` (returns `attribute_groups`) and `unit_system`.
- **Open:** collection and brand `context` and category facet configuration (F08/F22), date buckets, reference-type facets, `include_value_metadata` (OQ-F06-12), per-variant `variant_ids` in the picker projection, and the F22 index projection (§8.12.4) which replaces the DB fallback when search is enabled.

**Built in F06.11 (attribute field renderer).** Decided while building:

- **Where it lives.** `apps/admin/src/features/attributes` exports `AttributeRenderer` (edit and read-only mode), `AttributeCell` (compact datagrid mode), `AttributeFilter` (filter mode) and `AttributeEditor` (one field). The value model (`AttributeDraft`, `draftFromValue`, `toAttributeEntry`) converts between the §9.1 `AttributeAssignmentOutput` and the §9.2.5 `AttributeInput`. The product and variant editors (F07) wire it in once `product.get` embeds the attribute values; until then the product `AttributesCard` stays a placeholder.
- **Collapsed groups** are remembered per user in the F25 preference `attributes.collapsed_groups` (`{group_id: bool}`). Without a stored value, `is_collapsed_by_default` applies (AC-F06-51).
- **Unit conversion on blur** (AC-F06-52) uses the §5.13.7 factors in the browser, rounds half up to `decimal_places` and shows "= {value} {unit}". It sends the converted value in the attribute unit. Temperature is affine.
- **Inline values** (AC-F06-55): "+ Create" appears only when `allow_inline_values`, the type is not swatch and the user has `attributes:write`. A created choice is sent as `{new: name}`.
- **Filter output** values: `{value_ids}`, `{bool}`, `{from, to, unit}`, `{days}`, `{ids}`, `{text}`, and `{}` for `is_set`/`is_not_set`. Rich text and file attributes have no filter.
- **File uploads** go through the shared F09.14 `AssetPicker` (its Upload tab uses the dashboard's upload queue; the attribute's `allowed_mime_types` disable other files with a reason). There is no separate drop zone on the field.
- **Not built yet:** drag-reorder of multiselect chips, the translate side panel, the uniqueness check on blur, and the "Group by section" toggle.

**Built in F06.12 (dashboard: product types).** Decided while building:

- **Routes:** `/product-types`, `/product-types/new` (`?template=pick` opens the picker; `?template=<key>` opens the preview of one template) and `/product-types/{id}`.
- **Templates** (apparel, footwear, electronics, books, digital download, gift card, service) are a client catalogue. The preview is a page section, not a modal. It lists the attributes it will create and the ones it will reuse (matched by slug). On create it makes the missing attributes, then calls `product_type.create` with `slug:<slug>` references.
- **Assignments save at once.** Group, required override, option toggle, picker display, reorder, assign, remove and level move each call their own operation; they do not wait for the sticky save bar. The new type becomes the base version of the next General save. Rows move with up/down buttons, not drag. At variant level, options stay pinned above "Other variant attributes".
- **Turning an option off** first runs `update_attribute_assignment` with `dry_run`. A blocked report opens the "Can't turn off" dialog. Turning an option on while the type has products asks for `default_value_for_existing`. The assign dialog asks for the same thing in a second step.
- **"Create attribute"** in the editor opens a small dialog (name and input type) and assigns the attribute at once, instead of a side sheet.
- **The Preview card** has the Admin mode only (Storefront mode is F06.14). The template fields validate their tokens live and show a preview, instead of offering token autocomplete.
- **Not built yet:** the list's "Uses attribute" filter, because `product_type.list` has no such filter. The assign dialog's "Show attributes used by other types" toggle is also missing; it shows "Used in N types" on each row instead.

**Values of pages, reference targets and files (built with F21.3).** Decided while building:

- **Pages** are the third owner of values, next to products and variants: `page_attribute_value` (§5.12), usage and impact counts (`pages`, `page_types`), conversions, value merge, `attribute.bulk_assign` and completeness cover them. For pages these operations also ask for `pages:write` (`pages:read` to read).
- **Reference targets** are looked up through a small source that each owning module provides (F07 products and variants, F08 categories, collections and brands, F21 pages). `reference_type_ids` must name existing product or page types, otherwise `INVALID` with reason `unknown_type`.
- **File values and swatch images** are checked against F09 (`FILE_NOT_PUBLIC`, `ASSET_NOT_READY`, …) and recorded as asset usages, so the library knows where a file is used.
- **Open:** the cached name and slug of a reference row are refreshed on rename only for pages; products, categories, collections and brands need the consumer of their update events. Names of reference targets are not localized. `file.url` import is not available.
