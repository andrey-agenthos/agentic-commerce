# F21 — Content: Page Types, Pages, Menus, Redirects, Sitemaps & SEO

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **S-09, R-12, C-24, C-25, R-27**. Where they conflict with this doc, 03 wins.

> **Status:** Draft v0.1 · **Layer:** 6 (Ops; depends on F06 for attributes) · **Dashboard:** Store · **Owner tables:** `page_type`, `page_type_attribute`, `page`, `page_translation`, `menu`, `menu_item`, `menu_item_translation`, `url_redirect`, `seo_settings` (+ NEW: `seo_audit_run`, `seo_audit_issue`)
> Follows `01-conventions.md` (normative) and `02-entity-registry.md` (normative). Section order per 01 §16.

---

## 1. Summary

### 1.1 Purpose

F21 gives a headless store everything it needs to run content and organic traffic without a separate CMS for the common cases:

1. **Content models ("page types")** built from F06 attributes (e.g. *Blog post* with author reference, cover image, tags; *Size guide* referenced from products; *Store location*; *FAQ*; *Landing page*; *Author*).
2. **Pages** — typed content entries with title, slug, rich-text content, attribute values, SEO block, translations, scheduled publish/unpublish, channel visibility, hierarchy, preview tokens.
3. **Canonical rich-text block model** — the block catalog used by all rich-text fields in the platform (product/category/collection/brand descriptions, pages, email content blocks), with internal entity links and asset references.
4. **Menus** — navigation trees (header, footer, mobile, custom) linking to categories, collections, pages, products, brands or URLs; translations; depth limits; channel-aware resolution.
5. **URL redirects** — automatic on slug/path changes of published entities, manual, wildcard/prefix rules, 301/302/307/308/410, chain collapse, loop prevention, hit counters, CSV import (via F23).
6. **SEO settings** — URL structure (patterns per entity type), locale URL strategy, title/description templates, robots.txt, sitemap configuration per channel & locale, hreflang strategy, structured data defaults (Organization, WebSite+SearchAction, BreadcrumbList), verification tags.
7. **Storefront routing & SEO APIs** — `route.resolve` (path → entity | redirect | gone | not found), redirect lookup, sitemap index/entries (and hosted XML), robots.txt, resolved SEO meta + JSON-LD for any entity.
8. **SEO audit** — scheduled report of missing/duplicate titles & descriptions, missing alt text, thin content, broken internal links, links to unpublished entities, and more, with ignore workflow.

### 1.2 In scope
Page types, pages, menus, redirects, SEO settings, sitemaps, robots, hreflang, structured data generation, route resolution, SEO audit; Admin/Storefront/MCP operations; dashboard screens for all of the above.

### 1.3 Out of scope (v1)
- Visual page builder / WYSIWYG layout editor beyond the block editor (storefront renders blocks). **Superseded (03 C-24, R-26):** section-based page layouts are owned by **F27 Storefront Layouts**; pages get layouts through `target_type = page`.
- Hosting storefront HTML (headless); we expose data + optional hosted XML for sitemaps/robots.
- Comments on blog posts, newsletter signup forms (F19 handles subscriptions).
- A/B testing of content (90-gaps).
- Search engine submission/ping (deprecated by engines); Search Console integration is an F24 connector.
- Keyword research/rank tracking.

---

## 2. Dependencies

### 2.1 Requires

| Module | What F21 needs |
|---|---|
| F02 | Tenancy, RBAC, audit; environment type (non-production ⇒ forced `noindex`/`Disallow: /`) |
| F04 | Events, API skeleton, MCP, scheduler (publish/unpublish), sync webhooks |
| F05 | `channel` (storefront_url, default locale/country), `channel_locale`, `environment_locale`, `store_settings` (store name, logo), translation jobs |
| F06 | `attribute` (`attribute_type = page_type`), `attribute_value`, `attribute_group`, `page_attribute_value` (owned by F06, keyed to `page`), attribute value input editors & validation |
| F09 | Assets for rich-text images/videos/files, OG images, menu icons, org logo; `asset_usage.sync` contract |
| F07 / F08 | Read APIs for products, variants, categories, collections, brands (slugs, publish state per channel, SEO fields, names, translations) — for route resolution, sitemaps, menus, SEO meta, audit; their `*.updated`/`*.deleted`/`*.published` events |
| F14 | `product_rating_summary` for Product JSON-LD `aggregateRating` |
| F10 | Channel availability (in stock) for Product JSON-LD `availability` and optional sitemap exclusion |
| F22 | Search page URL for WebSite SearchAction (pattern only) |
| F23 | Redirect CSV import/export and page/menu import/export using F23 framework |

### 2.2 Consumed by
| Module | Usage |
|---|---|
| F06 | Product reference attributes with `entity_type = page` (e.g. *Size guide*), restricted to page types |
| F07/F08 | Rich-text block model for descriptions; `url_redirect` auto-creation on slug changes; SEO meta resolution |
| F19 | Email blocks reuse the rich-text model; page links in emails resolved via URL patterns |
| F18 | Page types may model return reasons/policies (optional; Saleor pattern) |
| F22 | Indexes published pages for site search |
| F25 | Command palette entries; dashboard navigation |
| Storefronts | Routing, menus, pages, sitemaps, robots, SEO meta |

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Page type** | A content model: named set of F06 attributes (`attribute_type = page_type`) + options (routable, URL prefix, content editor on/off, allowed blocks, structured-data type). |
| **Page** | An entry of a page type. Has title, slug, optional rich content, attribute values (F06 `page_attribute_value`), SEO block, publish status/schedule, channel visibility. |
| **Routable** | A page type whose pages have storefront URLs (`/{url_prefix}/{slug}`). Non-routable pages (e.g. *Size guide*, *Author*) are only embedded/referenced. |
| **Rich-text document** | `jsonb` `{ "time": <ms>, "version": "2.x", "blocks": [ {id, type, data, tunes?} ] }` (EditorJS-compatible), validated against the block catalog §8.1. |
| **Internal link** | Link stored as `entity:<type>/<prefixed_id>` (e.g. `entity:product/prd_9a…`), resolved to a URL at read time via URL patterns — survives slug changes. |
| **URL pattern** | Template producing a storefront path for an entity type (e.g. `/products/{slug}`), defined in `seo_settings.url_patterns`. |
| **Locale URL strategy** | How locale appears in URLs: `none`, `path_prefix` (`/pl/...`), `subdomain` (`pl.shop.com`), `channel_domain` (each channel has its own domain; locale prefix only for non-default channel locales). |
| **Redirect** | Rule mapping a source path (exact / prefix / pattern) to a target (path, absolute URL, or entity) with a status code. |
| **Entity-targeted redirect** | Redirect whose target is an entity (`target_entity_type/id`); the location is resolved at lookup time to the entity's *current* canonical path ⇒ never forms chains. |
| **Chain collapse** | Rewriting redirects so that A→B, B→C becomes A→C (single hop). |
| **Reclaim** | When a live entity takes a path that is the source of an exact redirect, that redirect is disabled automatically (live content wins). |
| **Sitemap file** | One `urlset` of ≤ `max_urls_per_file` URLs for (channel, locale-strategy, entity type, page n); the **sitemap index** lists them. |
| **hreflang group** | Set of channels/locales whose entity URLs are declared alternates of each other. |
| **SEO meta** | Resolved `<head>` data for an entity: title, description, canonical, robots, Open Graph, Twitter card, hreflang alternates, JSON-LD. |
| **Audit issue** | A detected SEO problem for (entity, channel, locale, code) with severity; stable `fingerprint` so ignores persist across runs. |
| **Preview token** | Short-lived signed token allowing a storefront to render a draft/scheduled page. |

---

## 4. User stories

### 4.1 Merchant admin
- **US-F21-01** As an admin I define the URL structure for my storefront (e.g. products at `/p/{slug}`, categories at `/{path}`) and the locale strategy (`/de/...`) so the platform generates correct sitemaps, canonicals, hreflang and redirects.
- **US-F21-02** As an admin I set robots.txt per channel and verification meta tags for Google/Bing.
- **US-F21-03** As an admin I am sure staging environments are never indexed.

### 4.2 Content editor / marketer
- **US-F21-10** I create a *Blog post* model with Author (reference to *Author* pages), Cover image, Tags and Reading time attributes; then write posts with a block editor (headings, images from the media library, product cards, FAQ, buttons).
- **US-F21-11** I schedule a landing page to publish Friday 00:00 and unpublish Monday 23:59 for the PL channel only, and share a preview link with my team before it goes live.
- **US-F21-12** I build a header mega-menu (3 levels) mixing categories, collections, a brand page and an external URL, translate labels into Polish and German, and add a "New" badge.
- **US-F21-13** I translate pages, including localized slugs (`/pl/blog/jak-dobrac-garnitur`).
- **US-F21-14** I create *Size guide* pages and select them on products via a reference attribute.
- **US-F21-15** I create *Store location* pages with address, opening hours, coordinates and photos, rendered as LocalBusiness structured data.

### 4.3 SEO specialist
- **US-F21-20** When a published product's slug changes, a 301 from the old URL is created automatically; I never have to remember.
- **US-F21-21** I import 5 000 legacy redirects from a CSV after a platform migration, with validation for loops and conflicts.
- **US-F21-22** I create wildcard rules (`/old-shop/*` → `/`) and 410 rules for discontinued sections.
- **US-F21-23** I configure title templates per entity type and page type (`{name} | {store_name}`) with per-locale variants.
- **US-F21-24** I run an SEO audit and get a list of missing meta descriptions, duplicate titles, images without alt text, thin pages, broken internal links and menu links to unpublished items; I can ignore false positives.
- **US-F21-25** I see redirect hit counts and remove redirects unused for a year.

### 4.4 Developer
- **US-F21-30** My Next.js catch-all route calls `route.resolve(channel, path)` once and gets either the entity to render, a redirect with status code, a 410, or a 404.
- **US-F21-31** I get the full `<head>` (title, meta, canonical, hreflang, JSON-LD) for any entity from `seo.meta` so I don't reimplement SEO logic.
- **US-F21-32** I serve `/sitemap.xml` by proxying the hosted XML or by rendering from `sitemap.entries`.
- **US-F21-33** I fetch menus already resolved to URLs, filtered to items visible in my channel.

### 4.5 Shopper
- **US-F21-40** Old bookmarks and Google results keep working after URL changes.

### 4.6 AI agent via MCP
- **US-F21-50** An agent drafts 20 FAQ pages from product data, fills SEO fields within length limits, and fixes audit issues (e.g. generates missing meta descriptions) — all as drafts requiring `pages:publish` to go live.

---

## 5. Data model

All tables are environment-scoped (**E**); `environment_id` leads every index (01 T-1). "＋ standard columns" per 01 §4. SEO block columns per 01 §13.

### 5.1 `page_type` (prefix `ptp`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `name` | text | N | | 1–128 | "Blog post" |
| `slug` | text | N | | slug rule, unique per env | `blog-post` |
| `description` | text | Y | | ≤ 1 000 | Editor help text |
| `icon` | text | Y | | icon key from F25 icon set | Dashboard icon |
| `is_routable` | boolean | N | true | | Pages have storefront URLs |
| `url_prefix` | text | Y | | `^[a-z0-9]+(-[a-z0-9]+)*(/[a-z0-9]+(-[a-z0-9]+)*)*$` ≤ 100, or empty string for root; required iff routable; unique per env among routable types | Used in `{page_type.url_prefix}` (e.g. `blog`, `stores`, `` for root pages like `/about`) |
| `url_prefix_translations` | jsonb | N | `'{}'` | `{ "pl": "blog", "de": "magazin" }` | Localized prefixes (when locale strategy shows locale) |
| `has_content` | boolean | N | true | | Show rich-text content editor |
| `allowed_blocks` | text[] | Y | | subset of block catalog types | NULL = all except `html` |
| `is_hierarchical` | boolean | N | false | | Pages may have parent pages (breadcrumbs, nested URLs `/{prefix}/{parent}/{slug}` when `nested_urls`) |
| `nested_urls` | boolean | N | false | requires is_hierarchical | |
| `structured_data_type` | enum(none\|web_page\|article\|blog_posting\|news_article\|faq_page\|about_page\|contact_page\|collection_page\|local_business\|store\|person\|how_to) | N | `web_page` | | JSON-LD @type generated for pages |
| `role_attribute_map` | jsonb | N | `'{}'` | keys from §5.1.1; values attribute ids assigned to this type | Semantic roles used for JSON-LD, listings and feeds |
| `default_sort` | enum(published_at_desc\|title_asc\|sort_asc\|updated_at_desc) | N | `published_at_desc` | | Default `page.list` order for this type |
| `include_in_sitemap` | boolean | N | true | only routable | |
| `sitemap_priority` | numeric(2,1) | Y | | 0.0–1.0 | Override |
| `sitemap_changefreq` | enum(always\|hourly\|daily\|weekly\|monthly\|yearly\|never) | Y | | | Override |
| `template_hint` | text | Y | | ≤ 64 | Default storefront template key |
| `sort` | integer | N | 0 | | Dashboard ordering |

#### 5.1.1 `role_attribute_map` roles

| Role | Expected attribute input type (F06) | Used for |
|---|---|---|
| `image` | file (image) / reference→asset-capable | Listing thumbnail, Article `image`, OG fallback |
| `author` | reference (single-value F06 `reference`, entity_type page; type with `structured_data_type=person`) | Article `author`, byline |
| `date_published` | date / date_time | Article `datePublished` (fallback `page.published_at`) |
| `date_modified` | date_time | Article `dateModified` (fallback `updated_at`) |
| `tags` | multiselect | `keywords`, listing filters |
| `category` | dropdown | Blog category filter |
| `reading_time` | numeric | Display |
| `address_*` (`address_street`, `address_city`, `address_postal_code`, `address_country`, `address_region`) | plain_text / dropdown | LocalBusiness `address` |
| `geo_latitude` / `geo_longitude` | numeric | LocalBusiness `geo`, store locator |
| `telephone` | plain_text | LocalBusiness |
| `opening_hours` | plain_text (schema.org `openingHours` syntax e.g. `Mo-Fr 09:00-18:00`) | LocalBusiness `openingHours` |
| `photos` | file (multi via multiselect of files not supported ⇒ use content gallery) | LocalBusiness `image` |
| `job_title` / `bio` | plain_text / rich_text | Person |
| `applies_to` | reference → category/product_type | Size guide auto-assignment hints (F07 may use) |

### 5.2 `page_type_attribute`

Assignment of F06 attributes to a page type (mirrors F06 `product_type_attribute`).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | FK → `environment.id` | |
| `page_type_id` | uuid | N | | FK → `page_type.id` ON DELETE CASCADE | |
| `attribute_id` | uuid | N | | FK → `attribute.id` ON DELETE CASCADE (F06 `attribute.delete` asks for confirmation with the affected page types and pages first, §8.8 of F06); attribute.attribute_type must be `page_type` | |
| `attribute_group_id` | uuid | Y | | FK → `attribute_group.id` ON DELETE SET NULL | Editor section |
| `sort` | integer | N | 0 | | Order in editor |
| `is_required` | boolean | Y | | NULL = inherit attribute's `value_required` | Override |
| `is_filterable` | boolean | N | false | max 10 per type | Exposed as `page.list` storefront filter |
| `is_list_column` | boolean | N | false | max 5 per type | Shown as column in dashboard page list |
| `created_at` | timestamptz | N | now() | | |

PK `(environment_id, page_type_id, attribute_id)`. Index `(environment_id, attribute_id)` (attribute usage). Max 100 attributes per page type.

### 5.3 `page` (prefix `pag`) — soft delete

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `page_type_id` | uuid | N | | FK → `page_type.id` ON DELETE RESTRICT | Immutable unless `page.change_type` |
| `title` [T] | text | N | | 1–255 | |
| `slug` | text | N | | slug rule (01 §3), unique per env among non-deleted | |
| `content` [T] | jsonb | Y | | block document §8.1, ≤ 1 MiB | Rich text |
| `content_plaintext` | text | Y | | generated on write | Search, description fallback, word count |
| `excerpt` [T] | text | Y | | ≤ 500 | Listing summary; fallback = first 200 chars of plaintext |
| `word_count` | integer | N | 0 | | From plaintext |
| `status` | enum(draft\|published\|archived) | N | `draft` | | §7.1 |
| `published_at` | timestamptz | Y | | required when status=published; may be future (scheduled) | |
| `unpublish_at` | timestamptz | Y | | > published_at | Scheduled end |
| `first_published_at` | timestamptz | Y | | set once | Redirect eligibility, Article datePublished fallback |
| `channel_visibility` | enum(all\|selected) | N | `all` | | |
| `channel_ids` | uuid[] | N | `'{}'` | required non-empty iff selected; each FK → `channel.id` (validated) | Channels where the page is visible |
| `parent_page_id` | uuid | Y | | FK → `page.id` ON DELETE SET NULL; same page_type; depth ≤ 5; only if type is_hierarchical | |
| `path_ids` | uuid[] | N | `'{}'` | ancestors | |
| `sort` | integer | N | 0 | | Manual ordering |
| `template` | text | Y | | ≤ 64 | Storefront template hint override |
| `seo_title` [T] | text | Y | | ≤ 70 | SEO block |
| `seo_description` [T] | text | Y | | ≤ 300 | |
| `seo_keywords` | text[] | N | `'{}'` | ≤ 20 × 64 | |
| `og_image_asset_id` | uuid | Y | | FK → `asset.id` | |
| `canonical_url` | text | Y | | absolute URL or path starting `/` | Override |
| `noindex` | boolean | N | false | | Also excluded from sitemap |
| `structured_data_overrides` | jsonb | N | `'{}'` | JSON-LD fragment ≤ 16 KB | Merged into generated JSON-LD |
| `external_reference` | text | Y | | unique per env when not null | |
| `preview_secret` | text | Y | | random 32 bytes base62 | Rotated by `page.rotate_preview_secret`; part of preview token HMAC |
| `deleted_at` | timestamptz | Y | | | Trash (30-day purge) |

**Indexes:** UNIQUE `(environment_id, slug) WHERE deleted_at IS NULL`; `(environment_id, page_type_id, status, published_at DESC) WHERE deleted_at IS NULL`; `(environment_id, parent_page_id, sort)`; GIN `(channel_ids)`; GIN full-text on `(title || ' ' || coalesce(content_plaintext,''))`; UNIQUE `(environment_id, external_reference) WHERE external_reference IS NOT NULL AND deleted_at IS NULL`; `(environment_id, published_at) WHERE status='published' AND published_at > now()` (scheduler — implemented as plain index on `(status, published_at)`), `(environment_id, unpublish_at) WHERE unpublish_at IS NOT NULL`.

### 5.4 `page_translation`

PK `(environment_id, page_id, locale)` per 01 §12.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `page_id` | uuid | N | | FK → `page.id` ON DELETE CASCADE | |
| `locale` | text | N | | enabled locale ≠ default | |
| `title` | text | Y | | ≤ 255 | |
| `slug` | text | Y | | slug rule; unique per `(environment_id, locale)` | Localized slug (NULL = use default slug) |
| `content` | jsonb | Y | | block document; block ids must match default doc's ids for "structure-preserving" translations (warning only) | |
| `content_plaintext` | text | Y | | generated | |
| `excerpt` | text | Y | | ≤ 500 | |
| `seo_title` | text | Y | | ≤ 70 | |
| `seo_description` | text | Y | | ≤ 300 | |
| `translated_by` | enum(human\|machine) | N | `human` | | |
| `status` | enum(draft\|published) | N | `published` | | |
| `source_hash` | char(64) | N | | sha256 of default title, slug, content, excerpt, seo fields | |
| `updated_at` | timestamptz | N | now() | | |
| `updated_by` | actor_ref | Y | | | |

Indexes: UNIQUE `(environment_id, locale, slug) WHERE slug IS NOT NULL`; `(environment_id, locale, status)`.

### 5.5 `menu` (prefix `mnu`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `name` | text | N | | 1–128 | "Main navigation" |
| `slug` | text | N | | slug rule, unique per env | Storefront key: `header`, `footer`, `mobile` |
| `placement` | enum(header\|footer\|mobile\|sidebar\|account\|checkout\|custom) | N | `custom` | | Hint for editors and starter storefronts |
| `description` | text | Y | | ≤ 500 | |
| `max_depth` | smallint | N | 3 | 1–5 | Items deeper are rejected |
| `channel_visibility` | enum(all\|selected) | N | `all` | | |
| `channel_ids` | uuid[] | N | `'{}'` | | |
| `hide_unavailable_targets` | boolean | N | true | | Storefront resolution drops items whose target is not visible in channel |
| `item_count` | integer | N | 0 | cached; ≤ 500 | |

Indexes: UNIQUE `(environment_id, slug)`.

### 5.6 `menu_item` (prefix `mni`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `menu_id` | uuid | N | | FK → `menu.id` ON DELETE CASCADE | |
| `parent_id` | uuid | Y | | FK → `menu_item.id` ON DELETE CASCADE; same menu | |
| `depth` | smallint | N | 0 | < menu.max_depth | |
| `sort` | integer | N | 0 | | Order among siblings |
| `name` [T] | text | N | | 1–128 | Label |
| `link_type` | enum(category\|collection\|page\|product\|brand\|url\|none) | N | | | `none` = heading/column title (no link) |
| `category_id` | uuid | Y | | FK → `category.id` ON DELETE CASCADE (see BR-F21-41) | |
| `collection_id` | uuid | Y | | FK → `collection.id` ON DELETE CASCADE | |
| `page_id` | uuid | Y | | FK → `page.id` ON DELETE CASCADE | |
| `product_id` | uuid | Y | | FK → `product.id` ON DELETE CASCADE | |
| `brand_id` | uuid | Y | | FK → `brand.id` ON DELETE CASCADE | |
| `url` | text | Y | | absolute `https?://`, `mailto:`, `tel:` or path `/…`; ≤ 2 048 | |
| `use_target_name` | boolean | N | false | | Label follows target's (translated) name dynamically |
| `open_in_new_tab` | boolean | N | false | | |
| `rel` | text[] | N | `'{}'` | subset of `nofollow, noopener, noreferrer, sponsored, ugc` | |
| `badge` [T] | text | Y | | ≤ 24 | "New", "Sale" |
| `badge_style` | enum(default\|highlight\|sale\|new) | Y | | | |
| `image_asset_id` | uuid | Y | | FK → `asset.id` | Icon/teaser image (mega-menus) |
| `description` [T] | text | Y | | ≤ 255 | Mega-menu sub-text |
| `style_hint` | text | Y | | ≤ 64 | Storefront CSS/component key (`column`, `featured`) |
| `is_visible` | boolean | N | true | | Hide without deleting |
| `channel_visibility` | enum(all\|selected) | N | `all` | | |
| `channel_ids` | uuid[] | N | `'{}'` | | |
| `visible_from` | timestamptz | Y | | | Scheduled visibility (e.g. Black Friday link) |
| `visible_until` | timestamptz | Y | | | |

CHECK: exactly the column matching `link_type` is non-null (others null); `none` ⇒ all null and no url.
Indexes: `(environment_id, menu_id, parent_id, sort)`; `(environment_id, category_id)`, `(environment_id, collection_id)`, `(environment_id, page_id)`, `(environment_id, product_id)`, `(environment_id, brand_id)` (target cleanup & audit).

### 5.7 `menu_item_translation`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `menu_item_id` | uuid | N | | FK → `menu_item.id` ON DELETE CASCADE | |
| `locale` | text | N | | | |
| `name` | text | Y | | ≤ 128 | |
| `badge` | text | Y | | ≤ 24 | |
| `description` | text | Y | | ≤ 255 | |
| `url` | text | Y | | as `menu_item.url` | Locale-specific URL (only for `link_type=url`) |
| `translated_by` | enum(human\|machine) | N | `human` | | |
| `status` | enum(draft\|published) | N | `published` | | |
| `source_hash` | char(64) | N | | | |
| `updated_at` | timestamptz | N | now() | | |

PK `(environment_id, menu_item_id, locale)`.

### 5.8 `url_redirect` (prefix `rdr`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `match_type` | enum(exact\|prefix\|pattern) | N | `exact` | | §8.4 |
| `source_path` | text | N | | starts with `/`, ≤ 2 048, normalized (§8.4.1); pattern syntax for `pattern` | |
| `source_path_normalized` | text | N | | generated: lowercased unless `case_sensitive` | Lookup key |
| `match_query` | boolean | N | false | only exact | When true, source includes a query string that must match exactly (normalized key order) |
| `case_sensitive` | boolean | N | false | | |
| `channel_id` | uuid | Y | | FK → `channel.id` ON DELETE CASCADE | NULL = all channels |
| `locale` | text | Y | | | NULL = any locale (source path given without locale prefix applies to all locale variants when `apply_to_locale_variants`) |
| `apply_to_locale_variants` | boolean | N | true | | Source also matches `/{locale}{source_path}` under path-prefix strategy |
| `target_type` | enum(path\|url\|entity\|none) | N | | `none` only with 410 | |
| `target_path` | text | Y | | starts with `/`; may include `$1..$3`, `:name`, `{suffix}` | |
| `target_url` | text | Y | | absolute http(s) | External |
| `target_entity_type` | enum(product\|category\|collection\|brand\|page\|home) | Y | | | |
| `target_entity_id` | uuid | Y | | (no FK — polymorphic; validated on write; cleaned on entity deletion) | |
| `status_code` | smallint | N | 301 | in (301,302,307,308,410) | |
| `preserve_query` | boolean | N | true | | Append incoming query string to target (merging; target params win) |
| `preserve_suffix` | boolean | N | true | prefix only | `/old/*` → `/new/{suffix}` |
| `is_forced` | boolean | N | false | | Evaluated before live-entity match (e.g. temporarily redirect a live page) |
| `is_enabled` | boolean | N | true | | |
| `disabled_reason` | enum(manual\|reclaimed\|target_deleted\|loop_detected\|expired) | Y | | | |
| `priority` | integer | N | 100 | 0–1 000 (lower first) | Pattern ordering |
| `origin` | enum(manual\|auto_slug_change\|auto_path_change\|auto_delete\|import\|app\|migration) | N | `manual` | | |
| `origin_entity_type` | text | Y | | | Entity whose change created the redirect |
| `origin_entity_id` | uuid | Y | | | |
| `starts_at` | timestamptz | Y | | | Active window |
| `expires_at` | timestamptz | Y | | > starts_at | Auto-disable after (status `expired`) |
| `note` | text | Y | | ≤ 500 | |
| `hit_count` | bigint | N | 0 | | Async incremented |
| `last_hit_at` | timestamptz | Y | | | |
| `import_job_id` | uuid | Y | | FK → `import_job.id` ON DELETE SET NULL | Provenance (F23) |

CHECK constraints: target columns consistent with `target_type`; `status_code=410 ⇔ target_type=none`; `match_type≠exact ⇒ match_query=false`.

**Indexes:** UNIQUE `(environment_id, match_type, source_path_normalized, coalesce(channel_id,'0…'), coalesce(locale,''))` `WHERE is_enabled`; `(environment_id, target_entity_type, target_entity_id)`; `(environment_id, origin_entity_type, origin_entity_id)`; `(environment_id, match_type, priority) WHERE match_type <> 'exact' AND is_enabled`; `(environment_id, last_hit_at)`; trigram GIN on `source_path` (dashboard search); `(environment_id, target_path) WHERE target_type='path'` (chain collapse).

Limits: 100 000 redirects per environment (plan-overridable, F03 `content.max_redirects`), 500 enabled `prefix`+`pattern` rules.

### 5.9 `seo_settings` (1:1 environment)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | PK, FK → `environment.id` | |
| `url_patterns` | jsonb | N | §8.3.1 defaults | schema §8.3.1 | Path templates per entity type |
| `locale_url_strategy` | enum(none\|path_prefix\|subdomain\|channel_domain) | N | `path_prefix` | | |
| `prefix_default_locale` | boolean | N | false | | `/en/...` also for default locale |
| `trailing_slash` | enum(never\|always) | N | `never` | | Canonical form; resolve redirects the other form |
| `lowercase_paths` | boolean | N | true | | Redirect mixed-case requests to lowercase (301) |
| `title_templates` | jsonb | N | §8.5 | per entity type / `page_type:<slug>`, per locale | |
| `description_templates` | jsonb | N | `{}` | same shape | |
| `apply_template_to_custom_titles` | boolean | N | false | | Wrap merchant `seo_title` in template too |
| `default_meta_description` [T-like jsonb] | jsonb | N | `{}` | `{ "<locale>": "…" ≤ 300 }` | Home & fallback |
| `default_og_image_asset_id` | uuid | Y | | FK → `asset.id` | |
| `twitter_site` | text | Y | | `@handle` ≤ 16 | |
| `facebook_app_id` | text | Y | | digits | |
| `verification_tags` | jsonb | N | `{}` | `{ "google": "…", "bing": "…", "yandex": "…", "pinterest": "…", "facebook_domain": "…" }` | Returned by `seo.meta(home)` |
| `robots_txt` | jsonb | N | `{"default": "<template §8.7>"}` | `{ "default": "…", "<channel_slug>": "…" }` each ≤ 32 KB | |
| `sitemap_config` | jsonb | N | §8.6.1 defaults | per channel override map | |
| `hreflang_strategy` | enum(none\|channel_locales\|hreflang_groups) | N | `channel_locales` | | §8.6.4 |
| `hreflang_groups` | jsonb | N | `[]` | `[{ "name": "EU", "members": [{ "channel": "pl", "locale": "pl", "hreflang": "pl-PL" }, …], "x_default": { "channel": "intl", "locale": "en" } }]` | |
| `canonical_strategy` | enum(self\|primary_channel) | N | `self` | | Cross-channel duplicate handling |
| `primary_channel_id` | uuid | Y | | FK → `channel.id` | For `primary_channel` |
| `organization` | jsonb | N | `{}` | §8.8.1 | Organization structured data |
| `website_search_action` | jsonb | N | `{"enabled": true, "target_template": "{storefront_url}/search?q={search_term_string}"}` | | |
| `breadcrumbs` | jsonb | N | `{"enabled": true, "include_home": true, "home_label": {"en": "Home"}}` | | |
| `structured_data_enabled` | jsonb | N | `{"product":true,"category":true,"collection":true,"brand":true,"page":true,"organization":true,"website":true,"breadcrumbs":true}` | | |
| `auto_redirect_on_slug_change` | boolean | N | true | | |
| `deleted_entity_behavior` | jsonb | N | `{"product":"redirect_parent","category":"redirect_parent","collection":"gone","brand":"gone","page":"gone"}` | values `none\|gone\|redirect_parent\|redirect_home` | |
| `audit_config` | jsonb | N | §8.9.1 defaults | thresholds & enabled checks, schedule | |
| `updated_at` | timestamptz | N | now() | | |
| `updated_by` | actor_ref | Y | | | |
| `version` | integer | N | 1 | | |

### 5.10 `seo_audit_run` — **NEW — not in registry** (proposed prefix `sar`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | | |
| `trigger` | enum(schedule\|manual\|api) | N | | | |
| `scope` | jsonb | N | `{}` | `{ "channels": [...], "locales": [...], "entity_types": [...], "checks": [...] }` | |
| `status` | enum(queued\|running\|completed\|failed\|canceled) | N | `queued` | | |
| `progress` | jsonb | N | `{}` | `{ "entities_total": 18200, "entities_done": 9100 }` | |
| `summary` | jsonb | N | `{}` | `{ "error": 12, "warning": 230, "info": 1400, "by_code": {"MISSING_META_DESCRIPTION": 180}, "new": 15, "resolved": 40, "score": 87 }` | |
| `started_at` | timestamptz | Y | | | |
| `finished_at` | timestamptz | Y | | | |
| `created_at` | timestamptz | N | now() | | |
| `created_by` | actor_ref | Y | | | |
| `error_message` | text | Y | | | |

Indexes: `(environment_id, created_at DESC)`. Retention: last 30 runs.

### 5.11 `seo_audit_issue` — **NEW — not in registry** (proposed prefix `sai`)

Current-state table (upserted per run by fingerprint).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | | |
| `fingerprint` | char(32) | N | | md5(code, entity_type, entity_id, channel_id, locale, detail_key) | Stable identity |
| `code` | text | N | | §8.9.2 | |
| `severity` | enum(error\|warning\|info) | N | | | |
| `entity_type` | enum(product\|product_variant\|category\|collection\|brand\|page\|menu_item\|url_redirect\|asset\|seo_settings) | N | | | |
| `entity_id` | uuid | N | | | |
| `entity_label` | text | N | | ≤ 255 | Snapshot name for display |
| `channel_id` | uuid | Y | | | |
| `locale` | text | Y | | | |
| `details` | jsonb | N | `{}` | | e.g. `{ "length": 82, "duplicates": ["prd_…"], "link": "entity:product/prd_…", "block_id": "a1b2" }` |
| `status` | enum(open\|ignored\|resolved) | N | `open` | | |
| `ignored_reason` | text | Y | | ≤ 500 | |
| `ignored_by` | actor_ref | Y | | | |
| `first_seen_run_id` | uuid | N | | FK → `seo_audit_run.id` | |
| `last_seen_run_id` | uuid | N | | FK → `seo_audit_run.id` | |
| `first_seen_at` | timestamptz | N | | | |
| `last_seen_at` | timestamptz | N | | | |
| `resolved_at` | timestamptz | Y | | | |

Indexes: UNIQUE `(environment_id, fingerprint)`; `(environment_id, status, severity, code)`; `(environment_id, entity_type, entity_id)`.

### 5.12 ER diagram

```mermaid
erDiagram
  page_type ||--o{ page_type_attribute : "assigns"
  attribute ||--o{ page_type_attribute : "assigned to (F06)"
  attribute_group ||--o{ page_type_attribute : "groups (F06)"
  page_type ||--o{ page : "typed"
  page ||--o{ page : "parent of"
  page ||--o{ page_translation : "translated"
  page ||--o{ page_attribute_value : "values (F06)"
  asset ||--o{ page : "og_image (F09)"
  menu ||--o{ menu_item : contains
  menu_item ||--o{ menu_item : "children"
  menu_item ||--o{ menu_item_translation : translated
  menu_item }o--o| category : "links (F08)"
  menu_item }o--o| collection : "links (F08)"
  menu_item }o--o| brand : "links (F08)"
  menu_item }o--o| product : "links (F07)"
  menu_item }o--o| page : links
  channel ||--o{ url_redirect : "scoped (F05)"
  environment ||--|| seo_settings : configures
  seo_audit_run ||--o{ seo_audit_issue : "first/last seen"
```

---

## 6. Business rules & invariants

### 6.1 Page types & pages
- **BR-F21-01** A page type's attributes must have `attribute.attribute_type = page_type` (F06). Product-type attributes cannot be assigned (`ATTRIBUTE_TYPE_MISMATCH`).
- **BR-F21-02** Removing an attribute from a page type deletes the corresponding `page_attribute_value` rows of that type's pages (F06 cascade) after confirmation; the API requires `confirm_value_loss: true` when values exist (`CONFIRMATION_REQUIRED` with `details.affected_pages`).
- **BR-F21-03** A page type with pages cannot be deleted (`DEPENDENCY`, details: page count) unless `delete_pages: true` (pages are trashed, normal delete behavior/redirects apply).
- **BR-F21-04** Changing `url_prefix` of a routable type with published pages creates redirects: one `prefix` redirect `/{old_prefix}/` → `/{new_prefix}/` (preserve_suffix) per locale variant, origin `auto_path_change` (if `auto_redirect_on_slug_change`).
- **BR-F21-05** Changing `is_routable` true→false with published pages: pages lose URLs; F21 creates `gone` (410) or no redirects per `deleted_entity_behavior.page`; requires `confirm_url_loss: true`.
- **BR-F21-06** Page `slug` unique per environment among non-deleted pages (01 §3); translated slugs unique per `(environment, locale)`. Two routable page types with the same `url_prefix` are forbidden; an empty-prefix (root) page type's slugs must not collide with the first path segment of any other URL pattern (reserved segments are computed from `url_patterns`, e.g. `products`, `c`, `blog`) — `SLUG_RESERVED`.
- **BR-F21-07** A page is **visible** in channel C and locale L at time t iff: `deleted_at IS NULL` ∧ `status = published` ∧ `published_at ≤ t` ∧ (`unpublish_at IS NULL` ∨ `unpublish_at > t`) ∧ (`channel_visibility = all` ∨ C ∈ `channel_ids`) ∧ L ∈ `channel_locale(C)`. Translation drafts fall back to default-locale content.
- **BR-F21-08** Publishing (`status → published`) requires `pages:publish`, all required attributes filled (F06 validation), title non-empty, and (if routable) a slug. Saving a published page with invalid content is rejected (no partial publish).
- **BR-F21-09** Scheduled publish: `published_at` in the future keeps `status=published` but invisible; the scheduler emits `page.published` when `published_at` passes (± 60 s). When `unpublish_at` passes, `status` stays `published` (no write), visibility ends, and the scheduler emits `page.unpublished`; the dashboard shows the computed state "Expired". (Computed states: Draft, Scheduled, Published, Expired, Archived.)
- **BR-F21-10** Hierarchy: `parent_page_id` must reference a page of the same type (`PAGE_TYPE_MISMATCH`); depth ≤ 5 (`PAGE_DEPTH_EXCEEDED`); no cycles (`PAGE_CYCLE`). When `nested_urls`, the path is `/{prefix}/{parent slugs…}/{slug}`; moving a published page creates an auto redirect.
- **BR-F21-11** Content validation per §8.1: unknown block types rejected unless `custom:` app blocks; `html` block requires `pages:write_html` and `page_type.allowed_blocks` including `html`; all `asset_id` references must exist, not be private, not trashed; product/collection/category/page references must exist (may be unpublished — audit flags).
- **BR-F21-12** On every page write, F21 calls F09 `asset_usage.sync` for fields `content` (per locale), `seo.og_image`, and F06 handles `attribute:<slug>` file values.
- **BR-F21-13** Deleting a page referenced by: menu items → those items are deleted (cascade) and listed in the delete confirmation; F06 reference attribute values (e.g. product size guide) → values removed (F06 cascade); rich-text internal links → left in place, reported by audit as `BROKEN_INTERNAL_LINK`. Delete requires `pages:delete`; API returns `details.affected` counts unless `confirm: true`.
- **BR-F21-14** Pages are soft-deleted (trash 30 days); restore re-validates slug uniqueness (`UNIQUE` → user must change slug).

### 6.2 Rich text
- **BR-F21-20** Documents ≤ 1 MiB JSON, ≤ 1 000 blocks, nesting (columns/accordion) depth ≤ 2, text fields ≤ 64 KB, inline HTML limited to the allow-list (§8.1.3); everything else is stripped on write (not rejected) and reported in the response `warnings`.
- **BR-F21-21** Block `id`s are 10-char base62, unique within a document; generated server-side if missing.
- **BR-F21-22** Internal links (`entity:` scheme) are stored by ID; storefront reads return them resolved (`href`) when `resolve_links=true` (default) using channel/locale-specific URL patterns; unresolvable links render with `href=null` and `data-broken="true"` attribute in HTML rendering.

### 6.3 Menus
- **BR-F21-30** Item depth < `menu.max_depth`; max 500 items per menu; max 50 menus per environment.
- **BR-F21-31** Exactly one link target per `link_type` (CHECK); `url` items with `javascript:` or `data:` schemes are rejected (`URL_SCHEME_FORBIDDEN`).
- **BR-F21-32** Storefront resolution excludes items: `is_visible=false`, outside `visible_from/visible_until`, not in channel visibility, and (if `hide_unavailable_targets`) whose target entity is not visible in the channel; children of an excluded item are excluded too. `none`-type items (headings) are kept only if they have ≥ 1 visible child after filtering.
- **BR-F21-33** Moving an item moves its subtree; moves violating depth are rejected (`MENU_DEPTH_EXCEEDED`).

### 6.4 Redirects
- **BR-F21-40** Source paths are normalized on write (§8.4.1). Exact sources are unique per (channel, locale) among enabled redirects.
- **BR-F21-41** A redirect may not create a loop (direct or transitive within 10 hops) — `REDIRECT_LOOP`.
- **BR-F21-42** Chains are collapsed on write (§8.4.4): a new redirect whose path target is another exact redirect's source is rewritten to the final target; existing redirects targeting the new source are rewritten to the new target. Entity-targeted redirects never chain.
- **BR-F21-43** **Reclaim:** when an entity becomes visible at a path equal to an enabled, non-forced exact redirect source in an overlapping channel/locale scope, that redirect is disabled (`disabled_reason=reclaimed`), event `url_redirect.updated`.
- **BR-F21-44** Auto redirects are created only if `seo_settings.auto_redirect_on_slug_change` ∧ the entity is or was published (has `first_published_at`/listing with `published_at ≤ now` in any channel) ∧ old path ≠ new path. They are entity-targeted, status 301, origin `auto_slug_change` / `auto_path_change`. If an auto redirect for the same source already exists, it is updated (not duplicated).
- **BR-F21-45** When a target entity is deleted: entity-targeted redirects pointing to it are re-targeted per `deleted_entity_behavior` of the target type (`redirect_parent` → parent entity; `redirect_home` → home; `gone` → 410; `none` → disabled with `target_deleted`).
- **BR-F21-46** Redirect sources must not equal a reserved system path (`/robots.txt`, `/sitemap.xml`, `/sitemap-*.xml`, `/.well-known/*`) — `SOURCE_RESERVED`.
- **BR-F21-47** Target URLs to external hosts are allowed only for `manual`/`import` origin; status 410 has no target.
- **BR-F21-48** Hit counting is asynchronous and approximate (±0.1 %); counters flushed every 60 s.

### 6.5 SEO settings, sitemaps, robots
- **BR-F21-50** Non-production environments (`environment.type ≠ production`) always serve `robots.txt` = `User-agent: *\nDisallow: /`, add `noindex, nofollow` to every `seo.meta` response, and return empty sitemaps — regardless of settings (settings remain editable for preview; the UI shows a banner).
- **BR-F21-51** Sitemaps include only entities visible in the channel & locale, with `noindex=false`, canonical = self (entities whose canonical points elsewhere are excluded), and (if `exclude_out_of_stock`) available products. Max 50 000 URLs & 50 MB uncompressed per file (protocol limits); `max_urls_per_file` ≤ 50 000.
- **BR-F21-52** URL patterns must produce unique, unambiguous routes: each pattern starts with a literal segment or is the single allowed root pattern (`page` with empty prefix or `category` `/{path}`); two patterns may not have the same literal first segment unless differing in segment count with literal disambiguators. Validation error `URL_PATTERN_AMBIGUOUS`.
- **BR-F21-53** Changing a URL pattern for an entity type with published entities creates a single pattern-to-pattern redirect rule (`pattern` match type) when expressible (e.g. `/products/:slug` → `/p/:slug`), else requires `confirm_url_change: true` and generates exact entity-targeted redirects in a background job (≤ 100 000 entities; above → `PLAN_LIMIT_EXCEEDED`).
- **BR-F21-54** Title/description templates must reference only allowed variables for the entity type (§8.5); unknown variables ⇒ `TEMPLATE_VARIABLE_UNKNOWN`.
- **BR-F21-55** robots.txt ≤ 32 KB per channel; must be valid robots syntax lines (`User-agent`, `Allow`, `Disallow`, `Sitemap`, `Crawl-delay`, comments); unknown directives produce warnings, not errors.

### 6.6 Audit
- **BR-F21-60** Audit runs at most 1 concurrently per environment; scheduled daily at 03:00 store time (configurable or off); manual runs rate-limited to 6/hour.
- **BR-F21-61** Issues not re-detected in a full run (same scope) become `resolved`; `ignored` issues stay ignored while re-detected, and are re-opened if `details.detail_key` changes (e.g. a different duplicate set).

---

## 7. State machines

### 7.1 Page publication (computed state)

```mermaid
stateDiagram-v2
  [*] --> Draft : page.create
  Draft --> Scheduled : publish with published_at > now
  Draft --> Published : publish (published_at ≤ now)
  Scheduled --> Published : scheduler (published_at reached) / page.published
  Scheduled --> Draft : unpublish
  Published --> Expired : scheduler (unpublish_at reached) / page.unpublished
  Published --> Draft : unpublish / page.unpublished
  Expired --> Published : extend unpublish_at / page.published
  Expired --> Draft : unpublish
  Draft --> Archived : archive
  Published --> Archived : archive / page.unpublished
  Archived --> Draft : unarchive
  Draft --> Trashed : delete
  Archived --> Trashed : delete
  Published --> Trashed : delete (pages:delete) / page.unpublished + page.deleted
  Trashed --> Draft : restore
```
Stored as `status` (draft/published/archived) + timestamps + `deleted_at`; "Scheduled"/"Expired" are derived.

### 7.2 Redirect lifecycle

```mermaid
stateDiagram-v2
  [*] --> Enabled : create (manual/auto/import)
  Enabled --> Disabled : disable (manual) / reclaim / target_deleted(none) / loop detected later
  Disabled --> Enabled : enable (re-validated: uniqueness, loop)
  Enabled --> Expired : expires_at passed
  Expired --> Enabled : expires_at extended
  Enabled --> [*] : delete
  Disabled --> [*] : delete
```
Expired is stored as `is_enabled=false, disabled_reason=expired`.

### 7.3 SEO audit run

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running
  running --> completed
  running --> failed
  queued --> canceled
  running --> canceled
```

---

## 8. Algorithms & computations

### 8.1 Canonical rich-text block model

#### 8.1.1 Document envelope

```json
{
  "time": 1764670000000,
  "version": "2.30",
  "blocks": [
    { "id": "h7Kd92LmQa", "type": "header", "data": { "text": "How to choose a suit", "level": 2 } },
    { "id": "p1Xc83NbVz", "type": "paragraph", "data": { "text": "Start with the <b>fit</b>. See our <a href=\"entity:page/pag_7Yb2…\">size guide</a>." } },
    { "id": "im9QwE21Rt", "type": "image", "data": { "asset_id": "ast_3x9KqR…", "caption": "Navy wool suit", "width": "wide", "link": null } },
    { "id": "pc0LmN44Ws", "type": "product", "data": { "product_id": "prd_9a…", "display": "card" } },
    { "id": "fq1ZxC55Yu", "type": "faq", "data": { "items": [ { "question": "Can I return a tailored suit?", "answer": "Yes, within <b>30 days</b> if unaltered." } ] } }
  ]
}
```

#### 8.1.2 Block catalog (normative for all platform rich-text fields; owning modules may restrict per field)

| Type | `data` schema | Limits / notes | Plaintext projection |
|---|---|---|---|
| `paragraph` | `{ text: inline }` | ≤ 64 KB | text |
| `header` | `{ text: inline, level: 1–6, anchor?: slug }` | `level 1` allowed but audited (`CONTENT_H1_PRESENT`) | text |
| `list` | `{ style: ordered\|unordered\|checklist, items: [ { content: inline, checked?: bool, items: [...] } ] }` | nesting ≤ 3, ≤ 200 items | items joined |
| `quote` | `{ text: inline, caption?: text, alignment: left\|center }` | | text |
| `delimiter` | `{}` | | — |
| `image` | `{ asset_id, alt_override?: text ≤ 512, caption?: inline, link?: href, width: full\|wide\|content\|small, alignment: left\|center\|right, preset?: slug }` | asset kind image/spin_360; public | caption |
| `gallery` | `{ items: [ { asset_id, caption?: inline, alt_override? } ], layout: grid\|carousel\|masonry, columns: 2–6 }` | ≤ 50 items | captions |
| `video` | `{ asset_id, autoplay_muted: bool, loop: bool, controls: bool, caption?: inline, use_loop_clip: bool }` | asset kind video/external_video | caption |
| `model_3d` | `{ asset_id, ar: bool, caption?: inline }` | asset kind model_3d | caption |
| `file` | `{ asset_id, label?: text ≤ 128 }` | public document/other; renders download link | label |
| `embed` | `{ service: instagram\|tiktok\|x\|spotify\|soundcloud\|google_maps\|pinterest\|vimeo\|youtube, source: url, embed: url, width?: int, height?: int, caption?: inline }` | `embed` URL must match service's allow-listed host pattern | caption |
| `table` | `{ with_headings: bool, content: inline[][] }` | ≤ 100 rows × 12 cols | cells |
| `code` | `{ code: text, language?: text }` | ≤ 64 KB | — (excluded) |
| `button` | `{ label: text ≤ 64, href, style: primary\|secondary\|link, open_in_new_tab: bool }` | | label |
| `callout` | `{ style: info\|warning\|success\|note, title?: text, text: inline }` | | title + text |
| `product` | `{ product_id, variant_id?, display: card\|inline\|compact }` | | product name (resolved at index time) |
| `product_grid` | `{ source: manual\|collection\|category, product_ids?: [≤ 24], collection_id?, category_id?, limit: 1–24, sort?: manual\|best_selling\|newest\|price_asc\|price_desc }` | | — |
| `collection` / `category` / `brand` | `{ <x>_id, display: card\|banner\|link }` | | name |
| `page_link` | `{ page_id, display: card\|link }` | | title |
| `faq` | `{ items: [ { question: text ≤ 500, answer: inline ≤ 8 KB } ] }` | ≤ 100 items; generates FAQPage JSON-LD on pages | Q + A |
| `accordion` | `{ items: [ { title: text, blocks: Block[] } ] }` | nested blocks exclude accordion/columns | titles + nested |
| `columns` | `{ columns: [ { width: 1–12, blocks: Block[] } ] }` | 2–4 columns, Σ width = 12; no nested columns | nested |
| `spacer` | `{ size: xs\|sm\|md\|lg\|xl }` | | — |
| `html` | `{ html: text }` | ≤ 64 KB; sanitized (§8.1.3 extended list incl. `div span p img iframe(allow-listed hosts) style attr? no`); requires `pages:write_html` | stripped text |
| `custom:<app_identifier>.<type>` | app-defined, validated with JSON schema from app manifest (`content_blocks`) | stored and returned verbatim; dashboard renders app-provided editor iframe or JSON editor | `data.plaintext` if provided |

Field restrictions by owner (defaults): F07 product/variant description: all except `product_grid`, `html`; F08 descriptions: all except `html`; F19 email blocks have their own email renderer and support a subset (`paragraph, header, list, image, button, product, product_grid, delimiter, spacer, columns`).

#### 8.1.3 Inline HTML allow-list

Tags: `b strong i em u s del code mark sup sub br a span(class="cdx-*" only)`. `a` attributes: `href` (schemes `https`, `http`, `mailto`, `tel`, relative `/`, `#anchor`, `entity:`), `target` (`_blank` only), `rel` (auto-set `noopener noreferrer` when `_blank`). All other tags unwrapped (content kept), attributes dropped, comments removed, entities normalized.

#### 8.1.4 Validation & normalization (pseudo-code)

```
normalize_document(doc, owner_field_policy, actor):
  require doc.blocks is array; size(json) ≤ 1 MiB; count_blocks(doc, recursive) ≤ 1000
  ids = set()
  for b in walk(doc.blocks):
     if b.type not in catalog and not b.type.startswith("custom:"): raise INVALID(field=f"blocks[{i}].type", code=BLOCK_TYPE_UNKNOWN)
     if b.type not in owner_field_policy.allowed: raise INVALID(code=BLOCK_TYPE_NOT_ALLOWED)
     if b.type == "html" and not actor.has("pages:write_html"): raise PERMISSION_DENIED
     b.id = b.id if valid_and_unique(b.id, ids) else generate_id(); ids.add(b.id)
     b.data = validate_schema(b.type, b.data)           # JSON schema per type; coerce numbers; drop unknown keys
     for each inline field f: b.data[f] = sanitize_inline(b.data[f]) → warnings[] when content stripped
     for each href: validate_href(href)                # entity: links must reference existing entity of allowed type
     collect asset refs (image, gallery, video, model_3d, file) → assert public & not trashed (F09)
  plaintext = project(doc)                              # §8.1.2 projection, whitespace-collapsed
  return doc, plaintext, asset_refs, entity_refs, warnings
```

#### 8.1.5 Storefront rendering helpers
`page.get` and other content reads accept `content_format: json|html` (default json). `html` renders with semantic tags (`<h2>`, `<figure><img srcset …>`, `<details>` for accordion/faq), images via F09 srcset with `sizes` per `width` (`full: 100vw`, `wide: (min-width:1280px) 1200px, 100vw`, `content: (min-width:768px) 720px, 100vw`, `small: 360px`). Product/grid blocks render as `<div data-block="product" data-product-id="prd_…">` placeholders for the storefront to hydrate (prices are channel-dependent). With `json`, `resolve_links=true` adds `href_resolved` next to `entity:` links and `asset` objects (PublicAsset, F09) next to `asset_id`s when `expand_assets=true`.

### 8.2 Page type attributes & validation

```
validate_page_attributes(page_type, values):
  for a in page_type_attribute(page_type) ordered by sort:
     required = coalesce(pta.is_required, a.value_required)
     v = values[a.slug]
     if required and is_empty(v) and page.status == published: raise REQUIRED(field=f"attributes.{a.slug}")
     F06.validate_value(a, v)        # input-type specific; reference attributes check entity_type & reference_types restrictions
  unknown attribute slugs → INVALID(code=ATTRIBUTE_NOT_IN_TYPE)
```
Drafts may be saved with missing required attributes (warnings returned).

### 8.3 URL patterns & path generation

#### 8.3.1 `url_patterns` schema & defaults

```json
{
  "home": "/",
  "product": "/products/{slug}",
  "category": "/c/{path}",
  "collection": "/collections/{slug}",
  "brand": "/brands/{slug}",
  "page": "/{page_type.url_prefix}/{slug}",
  "search": "/search",
  "variant_param": "variant"
}
```

Variables per entity type:

| Entity | Variables |
|---|---|
| product | `{slug}`, `{id}` (prefixed), `{primary_category.path}`, `{primary_category.slug}`, `{brand.slug}`, `{product_type.slug}` |
| category | `{slug}`, `{path}` (ancestor slugs + own, `/`-joined), `{id}` |
| collection, brand | `{slug}`, `{id}` |
| page | `{slug}`, `{path}` (nested parent slugs + own when `nested_urls`), `{page_type.url_prefix}`, `{id}` |

Rules: variable values are taken from the **locale-specific** translation when it has a slug (pages; and other modules' translations if they add `slug` — see Open questions), else default slug. Empty `{page_type.url_prefix}` collapses the duplicate slash (`/{slug}`). Variant deep link: `{product_url}?{variant_param}={variant sku|id}`.

#### 8.3.2 Absolute URL & locale

```
entity_url(entity, channel, locale, absolute=true):
  path = render(url_patterns[entity.type], entity, locale)
  if trailing_slash == always and path != "/": path += "/"
  base = channel.storefront_url (F05; e.g. https://shop.example.com)
  default_locale = channel.default_locale
  switch locale_url_strategy:
    none:            url = base + path
    path_prefix:     url = base + ((locale != default_locale or prefix_default_locale) ? "/" + lower(locale) : "") + path
    subdomain:       url = replace_host(base, lower(locale) + "." + host(base)) if locale != default_locale else base + path
    channel_domain:  url = base + ((locale != default_locale) ? "/" + lower(locale) : "") + path
  return absolute ? url : strip_origin(url)
```

### 8.4 Redirect engine

#### 8.4.1 Normalization

```
normalize_source(raw, case_sensitive):
  strip scheme+host if present (only when host ∈ channel storefront hosts, else INVALID SOURCE_EXTERNAL_HOST)
  remove fragment; split query
  percent-decode unreserved chars; re-encode spaces as %20; collapse "//" → "/"
  ensure leading "/"; remove trailing "/" (except root) — matching ignores trailing slash
  if not case_sensitive: lowercase path
  query: if match_query: sort params by key, keep; else drop
  length ≤ 2048
```

#### 8.4.2 Pattern syntax (`match_type = pattern`)
- `*` matches any sequence including `/` (max 3 per source), captured as `$1`, `$2`, `$3`.
- `:name` matches one non-empty segment `[^/]+`, captured by name (max 5).
- Literal segments otherwise; no regex.
- Example: source `/shop/:category/item-:id` → target `/products/:id` (`:id` captured from `item-:id` segment suffix — partial-segment params allowed when prefixed by a literal).
- Example: source `/old-blog/*` → target `/blog/$1`.

#### 8.4.3 Lookup / route resolution (Storefront `route.resolve`)

```
resolve(channel, raw_path, query, locale_hint?, preview_token?):
  p = normalize_request_path(raw_path)                    # same as §8.4.1 but keeps original case in `orig`
  # 0. canonical form redirects
  if seo.lowercase_paths and orig_path != lower(orig_path) and lookup_entity(lower(p)) : return redirect(301, lower form)
  if trailing-slash form differs from policy: return redirect(301, canonical slash form)
  # 1. locale detection
  (locale, p_wo_locale) = strip_locale_prefix(p, channel) per strategy (unknown prefix ⇒ treat as path)
  locale = locale ?? locale_hint ?? channel.default_locale
  # 2. forced redirects
  r = find_exact(p_wo_locale or p, channel, locale, forced=true) ; if r: return build(r)
  # 3. live entity
  e = match_patterns(p_wo_locale, locale)                  # ordered: literal-prefix patterns first, root patterns last
  if e:
     if visible(e, channel, locale) or valid_preview(preview_token, e): 
        if e matched by a slug of another locale: return redirect(301, entity_url(e, channel, locale))
        return entity(e, canonical_path, locale)
  # 4. exact redirects
  r = find_exact(p_wo_locale, channel, locale) ?? find_exact(p, channel, locale)    # with and without locale prefix
  if r: return build(r)
  # 5. pattern rules (priority asc, then source literal length desc)
  for r in patterns(channel, locale): if m = r.match(p_wo_locale): return build(r, m)
  # 6. prefix rules (longest source first)
  r = longest_prefix(p_wo_locale); if r: return build(r, suffix)
  return not_found

build(r, captures):
  async hit(r.id)
  if r.status_code == 410: return gone
  target = switch r.target_type:
     entity: entity_url(load(r.target_entity), channel, locale)   # if not visible → apply deleted_entity_behavior at runtime (fallback home 302)
     path:   substitute(r.target_path, captures/suffix); prefix with locale per strategy if r.apply_to_locale_variants and request had locale prefix
     url:    r.target_url
  if r.preserve_query and query: target = merge_query(target, query)
  return redirect(r.status_code, target, redirect_id=r.id)
```
Result shape:

```json
{ "type": "entity", "entity": { "type": "product", "id": "prd_9a…", "slug": "navy-wool-suit" }, "locale": "pl", "canonical_path": "/pl/products/garnitur-granatowy", "status": 200 }
{ "type": "redirect", "status": 301, "location": "/pl/products/garnitur-granatowy", "redirect_id": "rdr_…" }
{ "type": "gone", "status": 410 }
{ "type": "not_found", "status": 404 }
```
Performance: exact redirects & slugs served from an in-memory/edge cache per environment (invalidated by events); p95 < 20 ms server time. As built there is no such cache, see "F21.6 as built, part 4".

#### 8.4.4 Create/update with chain collapse & loop prevention

```
upsert_redirect(r):
  r.source_path_normalized = normalize_source(...)
  assert not reserved(r.source)                               # BR-F21-46
  if r.target_type == path:
     t = normalize_source(r.target_path)
     hops = 0
     while (n = find_exact_enabled(t, scope=r.scope)) and hops < 10:   # collapse forward
        if n.target_type == entity: r.target_type = entity; r.target_entity = n.target_entity; break
        if n.target_type == none: r.status_code = 410; r.target_type = none; break
        t = n.target_path; hops += 1
     if t == r.source_path_normalized: raise REDIRECT_LOOP
     r.target_path = t
  if r.target_type == entity:
     if entity_path(r.target_entity) == r.source (in any locale of scope): raise REDIRECT_LOOP("target resolves to source")
  # backward collapse: redirects whose target equals new source
  for x in find_by_target_path(r.source_path_normalized, scope): x.target = r.target (same type), save (event url_redirect.updated)
  # pattern/prefix loop check: simulate resolve(target) up to 10 hops using rules incl. r; if visits r.source → REDIRECT_LOOP
  # conflict: existing enabled exact with same source & scope → UNIQUE (manual) or update (auto origin)
  save r
```

#### 8.4.5 Auto redirects from entity changes

Triggers (consumed events, ordered per subject; F21 processes within 5 s p95):

| Event | Condition | Redirects created |
|---|---|---|
| `product.updated` with `changes.slug` or `changes.primary_category_id` (if pattern uses category path) or `changes.brand_id` (if pattern uses brand) | eligible (BR-F21-44) | For each channel where product is/was published × each locale variant: exact `old_path → entity(product)` 301 (old path rendered from old values) |
| `product_translation` slug change (if F07 adds translated slugs) | same | per locale |
| `category.updated` with `changes.slug` or `changes.parent_id` | eligible | exact `old_path → entity(category)`; **prefix** `old_path/ → new_path/` (preserve_suffix) for descendants when pattern uses `{path}`; for product pattern using `{primary_category.path}` another prefix rule for the product URL space |
| `collection.updated` / `brand.updated` with slug change | eligible | exact → entity |
| `page.updated` slug/parent/translated slug change | eligible | exact → entity (+ prefix for nested children) |
| `page_type.updated` `url_prefix` change | has published pages | prefix rule (BR-F21-04) |
| `seo_settings.updated` `url_patterns` change | | BR-F21-53 |
| `*.deleted` (product/category/collection/brand/page hard delete or trash) | was published | per `deleted_entity_behavior`: `redirect_parent` → exact old_path → entity(parent: product→primary category, category→parent or home, page→parent page or home); `redirect_home` → exact old_path → entity(home) 301; `gone` → 410 rule; `none` → nothing. Existing entity-targeted redirects to the deleted entity re-targeted (BR-F21-45) |

```
on_slug_change(entity, old_values, new_values):
  if not settings.auto_redirect_on_slug_change or not was_published(entity): return
  for (channel, locale) in published_scopes(entity):
     old = render_path(pattern, merge(entity, old_values), locale)
     new = render_path(pattern, entity, locale)
     if old == new: continue
     upsert_redirect({match_type: exact, source_path: old, channel_id: channel if channel-specific patterns/domains else null,
                      locale: locale if locale has distinct slug else null, target_type: entity, target: entity,
                      status_code: 301, origin: auto_slug_change, origin_entity: entity})
  reclaim(new path)                                         # BR-F21-43
```

### 8.5 Title & description templates

```json
{
  "product":  { "default": "{name} | {store_name}", "pl": "{name} | {store_name}" },
  "category": { "default": "{name} – shop online | {store_name}" },
  "collection": { "default": "{name} | {store_name}" },
  "brand":    { "default": "{name} | {store_name}" },
  "page":     { "default": "{title} | {store_name}" },
  "page_type:blog-post": { "default": "{title} – Blog | {store_name}" },
  "home":     { "default": "{store_name} – {tagline}" }
}
```

Variables:

| Variable | Available for | Value |
|---|---|---|
| `{name}` | product, category, collection, brand | Translated name |
| `{title}` | page | Translated title |
| `{store_name}` | all | `store_settings.name` (F05) or channel display name override |
| `{channel_name}` | all | Channel name |
| `{tagline}` | home | `store_settings.tagline` (F05; empty string if F05 has no tagline — see Open questions) |
| `{brand}` | product | Brand name |
| `{category}` | product | Primary category name |
| `{price}` | product | Formatted min price in channel currency (`from` prefix when range) |
| `{sku}` | product | Default variant SKU |
| `{page_type}` | page | Page type name |
| `{attribute:<slug>}` | product, page | Attribute display value (first value for multi) |
| `{parent}` | category, page | Parent name/title |

Rendering:
```
seo_title(entity, channel, locale):
  custom = translated(entity.seo_title, locale)
  if custom and not apply_template_to_custom_titles: return custom
  tpl = templates[key(entity)][locale] ?? templates[key(entity)]["default"] ?? "{name|title}"
  base = custom ?? (entity.name or entity.title)
  out = render(tpl, vars with {name}/{title} = base); collapse whitespace; remove dangling separators (" | " at ends, empty "–")
  return out
seo_description(entity, channel, locale):
  custom = translated(entity.seo_description) ?? render(description_templates[...]) if template exists
  ?? truncate_words(plaintext(description or content), 160) ?? default_meta_description[locale]
```

### 8.6 Sitemaps

#### 8.6.1 `sitemap_config` schema

```json
{
  "default": {
    "enabled": true,
    "max_urls_per_file": 10000,
    "exclude_out_of_stock": false,
    "include_images": true,
    "include_alternates": true,
    "entity_types": {
      "product":    { "enabled": true, "priority": 0.8, "changefreq": "daily" },
      "category":   { "enabled": true, "priority": 0.7, "changefreq": "daily" },
      "collection": { "enabled": true, "priority": 0.6, "changefreq": "weekly" },
      "brand":      { "enabled": true, "priority": 0.5, "changefreq": "weekly" },
      "page":       { "enabled": true, "priority": 0.5, "changefreq": "weekly", "page_type_ids": null },
      "home":       { "enabled": true, "priority": 1.0, "changefreq": "daily" }
    },
    "custom_urls": [ { "path": "/stores", "priority": 0.4, "changefreq": "monthly", "lastmod": null } ],
    "exclude_paths": [ "/collections/internal-*" ]
  },
  "channels": { "b2b": { "enabled": false } }
}
```
Channel overrides deep-merge onto `default`. `custom_urls` ≤ 1 000; `exclude_paths` ≤ 200 glob patterns.

#### 8.6.2 File partitioning & lastmod

```
sitemap_index(channel):
  if env non-production or not cfg.enabled: return empty index
  locales = channel_locale(channel) if strategy != none else [channel.default_locale]
  files = []
  for type in enabled types:
     ids = stable ordered list of visible entity ids (order by id) for channel        # visibility per BR-F21-51 for ANY locale
     for locale in locales (one file family per locale unless include_alternates and strategy shares URLs):
        for n, chunk in enumerate(chunks(ids, cfg.max_urls_per_file)):
           files.append({ type, locale, page: n+1, url: f"/sitemaps/{channel.slug}/{locale}/{type}-{n+1}.xml",
                          lastmod: max(lastmod(e, channel, locale) for e in chunk), count: len(chunk) })
  + custom file "/sitemaps/{channel}/{locale}/custom-1.xml" if custom_urls or home
lastmod(e, channel, locale) = max(e.updated_at, channel_listing.updated_at, translation(locale).updated_at,
                                  primary media asset ready_at/file_replaced_at, (product) price change at)
```
- Chunks are by stable id ordering so pages don't reshuffle when one entity changes; new entities append to the last file.
- Index file count ≤ 50 000 (protocol); if exceeded → `PLAN_LIMIT_EXCEEDED` warning in settings UI.
- Caching: each file cached (gzip) keyed by `(env, channel, locale, type, page, generation)`; generation bump debounced 15 min after relevant events (`product.*`, `category.*`, `page.*`, publish/unpublish, translation updates).

#### 8.6.3 Entry content

```json
{
  "loc": "https://shop.example.com/pl/products/garnitur-granatowy",
  "lastmod": "2026-12-01T09:12:00Z",
  "changefreq": "daily",
  "priority": 0.8,
  "alternates": [
    { "hreflang": "pl-PL", "href": "https://shop.example.com/pl/products/garnitur-granatowy" },
    { "hreflang": "de-DE", "href": "https://shop.example.de/products/navy-anzug" },
    { "hreflang": "x-default", "href": "https://shop.example.com/products/navy-wool-suit" }
  ],
  "images": [ { "loc": "https://media…/i/ast_3x9KqR/r3/p_pdp_main/navy-wool-suit-front.jpg", "title": "Navy suit front", "caption": "Model wearing…" } ]
}
```
Images: up to 10 per URL (product media in order; page: og image + image blocks), `loc` = `p_pdp_main` (or `-`) public transform URL.

#### 8.6.4 hreflang

```
alternates(entity, channel, locale):
  switch hreflang_strategy:
    none: []
    channel_locales: [ {hreflang: bcp47(l, channel.default_country), href: entity_url(entity, channel, l)} for l in channel_locale(channel) if visible(entity, channel, l) ]
                     + x-default = entity_url(entity, channel, channel.default_locale)
    hreflang_groups: g = group containing (channel, locale); for m in g.members if visible(entity, m.channel, m.locale):
                        {hreflang: m.hreflang, href: entity_url(entity, m.channel, m.locale)}
                     + x-default from g.x_default if visible
  only emitted if ≥ 2 alternates (incl. self); self always included
bcp47(locale, country): "pl" + "PL" → "pl-PL"; locale already regional ("en-GB") kept
```

### 8.7 robots.txt

Default template (variables `{sitemap_index_url}`, `{storefront_url}`):
```
User-agent: *
Disallow: /cart
Disallow: /checkout
Disallow: /account
Disallow: /search
Disallow: /*?*sort=
Allow: /

Sitemap: {sitemap_index_url}
```
`seo.robots_txt(channel)` renders the channel's text (or default), substitutes variables, appends `Sitemap:` line if missing and sitemaps enabled; non-production → BR-F21-50.

### 8.8 Structured data (JSON-LD) & SEO meta

#### 8.8.1 `organization` settings shape
```json
{
  "type": "OnlineStore",
  "name": "Atelier Nowak",
  "legal_name": "Atelier Nowak sp. z o.o.",
  "logo_asset_id": "ast_…",
  "url": "https://shop.example.com",
  "same_as": ["https://www.instagram.com/ateliernowak", "https://www.facebook.com/ateliernowak"],
  "contact_points": [ { "contact_type": "customer service", "telephone": "+48 22 000 00 00", "email": "help@example.com", "area_served": ["PL","DE"], "available_language": ["pl","en","de"] } ],
  "address": { "street_address_1": "…", "city": "Warszawa", "postal_code": "00-001", "country": "PL" },
  "vat_id": "PL0000000000",
  "return_policy": { "page_id": "pag_…", "days": 30, "fees": "free_return" }
}
```

#### 8.8.2 `seo.meta` composition (pseudo-code)

```
seo_meta(entity, channel, locale):
  title = seo_title(...); description = seo_description(...)
  canonical = entity.canonical_url ?? (canonical_strategy == primary_channel and visible(entity, primary_channel) ? entity_url(entity, primary_channel, locale) : entity_url(entity, channel, locale))
  robots = (entity.noindex or env non-production) ? "noindex, nofollow" : "index, follow" (+ ", max-image-preview:large")
  og = { type: product→"product", page article types→"article", else "website", title, description, url: canonical,
         image: entity.og_image ?? primary image (product media first / page role image / category background) ?? default_og_image  (transform p_og_image),
         locale: og_locale(locale, country), site_name: store_name }
  twitter = { card: "summary_large_image", site: twitter_site, title, description, image }
  alternates = alternates(entity, channel, locale)
  json_ld = []
  if enabled.organization and entity is home: json_ld += organization_ld(); if enabled.website: json_ld += website_ld()
  if enabled.breadcrumbs: json_ld += breadcrumb_ld(entity)       # category ancestors / product primary category path / page parents
  json_ld += entity_ld(entity)                                   # per type below
  json_ld = deep_merge(json_ld, entity.structured_data_overrides)   # override keys win; arrays replaced
  return { title, description, canonical, robots, og, twitter, alternates, json_ld, verification (home only) }
```

Entity JSON-LD:

| Entity | @type | Key properties |
|---|---|---|
| product | `Product` (+ `ProductGroup` with `hasVariant` when > 1 variant and variant-selection attributes exist) | name, description (plaintext ≤ 5 000), image[] (≤ 10), sku, gtin13/gtin8/mpn (F07), brand {Brand name}, category, offers: `Offer` per variant (or `AggregateOffer` lowPrice/highPrice/offerCount) {price, priceCurrency, availability (InStock/OutOfStock/PreOrder/BackOrder from F10), url (variant deep link), itemCondition NewCondition, priceValidUntil (promotion end if discounted), hasMerchantReturnPolicy (from organization.return_policy), shippingDetails (optional F17 cheapest method to channel default country)}, aggregateRating (F14 when count ≥ 1), review (top 3 published) |
| category / collection | `CollectionPage` + `ItemList` (first 20 product URLs in listing order) | name, description, url |
| brand | `Brand` (+ `CollectionPage`) | name, logo, url |
| page | per `page_type.structured_data_type`: `WebPage`, `Article`/`BlogPosting`/`NewsArticle` (headline, image, author → `Person` from author page, datePublished, dateModified, keywords), `FAQPage` (mainEntity from `faq` blocks), `LocalBusiness`/`Store` (address, geo, telephone, openingHours, image from role attributes), `Person`, `AboutPage`, `ContactPage`, `HowTo` (steps from ordered list blocks) | |
| home | `Organization`/`OnlineStore`, `WebSite` + `SearchAction` (`target.urlTemplate` from `website_search_action.target_template`, `query-input: required name=search_term_string`) | |

### 8.9 SEO audit

#### 8.9.1 `audit_config` defaults

```json
{
  "schedule": { "enabled": true, "time": "03:00" },
  "channels": null, "locales": null,
  "thresholds": {
    "title_max": 60, "title_min": 15, "description_max": 160, "description_min": 50,
    "thin_content_words": { "product": 50, "category": 30, "collection": 30, "brand": 20, "page": 150 },
    "slug_max": 75, "og_image_min_width": 1200, "og_image_min_height": 630
  },
  "disabled_checks": []
}
```

#### 8.9.2 Checks

| Code | Severity | Entities | Detection |
|---|---|---|---|
| `MISSING_SEO_TITLE` | info | product, category, collection, brand, page | No custom `seo_title` (effective title from template still exists) — only when template missing ⇒ `warning` |
| `MISSING_META_DESCRIPTION` | warning | same | Effective description empty (no custom, no template, no plaintext) |
| `TITLE_TOO_LONG` / `TITLE_TOO_SHORT` | warning / info | same | Effective title length vs thresholds |
| `DESCRIPTION_TOO_LONG` / `DESCRIPTION_TOO_SHORT` | info | same | Effective description |
| `DUPLICATE_TITLE` | warning | same | Same effective title (case-insensitive, trimmed) for ≥ 2 visible entities in same channel+locale; `details.duplicates` (≤ 20 ids); detail_key = sorted ids hash |
| `DUPLICATE_DESCRIPTION` | info | same | Same as above for descriptions |
| `MISSING_ALT_TEXT` | warning | product (media), page (image/gallery blocks), category/collection/brand images | Image asset with NULL alt (and no `alt_override`) in locale (default locale = warning; other locales = info); decorative (empty string) excluded |
| `THIN_CONTENT` | info | product, category, collection, brand, page (routable) | Plaintext words < threshold |
| `BROKEN_INTERNAL_LINK` | error | page, product/category/collection/brand descriptions, menu_item(url type internal path) | `entity:` link to missing/trashed entity; or internal path `href` that `route.resolve` returns `not_found`/`gone` |
| `LINK_TO_UNPUBLISHED` | warning | same | `entity:` link / product block / page_link to entity not visible in the channel |
| `MENU_ITEM_UNPUBLISHED_TARGET` | warning | menu_item | Target not visible in a channel where the menu is visible (item will be hidden if `hide_unavailable_targets`, else broken) |
| `REFERENCE_TO_UNPUBLISHED` | warning | product, page | Reference attribute value (F06) pointing to unpublished page/product (e.g. size guide draft) |
| `REDIRECT_TARGET_NOT_FOUND` | error | url_redirect | Path target resolves to not_found or another redirect (should be collapsed) |
| `REDIRECT_UNUSED` | info | url_redirect | No hits for 365 days and age > 365 days |
| `MISSING_TRANSLATION` | info | all with [T] SEO fields | Locale enabled in a channel where the entity is visible, translation missing for title/name or seo fields |
| `OUTDATED_TRANSLATION` | info | same | `source_hash` mismatch |
| `CONTENT_H1_PRESENT` | info | pages, descriptions | `header` block level 1 (storefront renders title as H1) |
| `SLUG_TOO_LONG` | info | routable entities | Slug length > `slug_max` |
| `NOINDEX_IN_MENU` | info | menu_item | Linking to noindex entity |
| `CANONICAL_INVALID` | warning | entities with `canonical_url` | Path does not resolve / absolute URL host not a channel host (info) |
| `OG_IMAGE_TOO_SMALL` | info | entities with OG image | Below min dimensions |
| `EXTERNAL_VIDEO_UNAVAILABLE` | warning | pages/products using external_video assets | F09 `external_status=unavailable` |
| `ROBOTS_BLOCKS_SITEMAP_URLS` | error | seo_settings | A sitemap URL matches a `Disallow` rule for `User-agent: *` |
| `MISSING_ORGANIZATION_DATA` | info | seo_settings | Organization name/logo missing |

#### 8.9.3 Run algorithm

```
run_audit(scope):
  run.status = running
  for type in scope.entity_types:
     for batch in stream visible-or-published entities (1 000 per batch):
        for e in batch, for (channel, locale) in scope where relevant:
           issues = [check(e, channel, locale) for check in enabled_checks(type)]
           for i in issues: upsert seo_audit_issue by fingerprint (status: open unless ignored; last_seen_run_id = run.id)
        progress update
  cross-entity checks (duplicates): group by (channel, locale, lower(effective_title)) using temp aggregation
  mark issues of scope not seen in this run → resolved (resolved_at=now)
  summary & score: score = round(100 × (1 − (errors×5 + warnings×1) / max(1, entities_checked×2))) clamped 0..100
  emit seo.audit_completed { run_id, summary }
```

---

## 9. API

Per 01 §11. All list ops: cursor pagination, `filter`, `sort`, `search`. Writes accept `expected_version` and `Idempotency-Key`.

### 9.1 Admin — page types

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `page_type.list` | `filter {is_routable?, search?}`, `sort (name, created_at, sort)` | connection (+ `page_count`) | `page_types:read` | | |
| `page_type.get` | `id`\|`slug` | PageType + attributes (ordered, with group, required, filterable, list column) | `page_types:read` | | `NOT_FOUND` |
| `page_type.create` | `name`, `slug?`, `description?`, `icon?`, `is_routable`, `url_prefix?`, `url_prefix_translations?`, `has_content`, `allowed_blocks?`, `is_hierarchical`, `nested_urls`, `structured_data_type`, `role_attribute_map?`, `default_sort`, sitemap fields, `template_hint?`, `attributes?: [{attribute_id, group_id?, sort?, is_required?, is_filterable?, is_list_column?}]` | PageType | `page_types:write` | `page_type.created` | `UNIQUE` (slug, url_prefix), `URL_PREFIX_CONFLICT`, `ATTRIBUTE_TYPE_MISMATCH` |
| `page_type.update` | `id`, fields; `confirm_url_loss?` | PageType | `page_types:write` | `page_type.updated` (+ auto redirects BR-F21-04) | `CONFIRMATION_REQUIRED` |
| `page_type.delete` | `id`, `delete_pages?: bool` | `{ deleted, pages_trashed }` | `page_types:delete` (+ `pages:delete` when delete_pages) | `page_type.deleted` | `DEPENDENCY` |
| `page_type.assign_attributes` | `id`, `items[]` (as above) | PageType | `page_types:write` | `page_type.updated` | `ATTRIBUTE_TYPE_MISMATCH`, `TOO_MANY_ITEMS` (`details.limit`: 100 attributes, 10 filterable, 5 list columns) |
| `page_type.unassign_attributes` | `id`, `attribute_ids[]`, `confirm_value_loss?` | PageType | `page_types:write` | `page_type.updated` | `CONFIRMATION_REQUIRED` (details.affected_pages) |
| `page_type.reorder_attributes` | `id`, `moves: [{attribute_id, sort}]` | PageType | `page_types:write` | `page_type.updated` | |
| `page_type.install_starter` | `templates: [blog_post, author, size_guide, store_location, faq, landing_page]` | created page types + attributes (F06 `attribute.create` calls with `attribute_type=page_type`) | `page_types:write` + `attributes:write` | `page_type.created`, `attribute.created` | `UNIQUE` (skips existing slugs, reported) |

Starter templates (created attributes, all `attribute_type=page_type`):

| Template | Page type settings | Attributes (slug: input type) |
|---|---|---|
| `author` | routable `authors`, structured `person`, has_content true | `avatar: file`, `job-title: plain_text`, `social-links: plain_text` |
| `blog_post` | routable `blog`, `blog_posting`, role map | `author: reference(page, reference_types=[author])`, `cover-image: file`, `blog-tags: multiselect`, `blog-category: dropdown`, `reading-time: numeric(unit min, no decimals)` |
| `size_guide` | not routable, `web_page`, has_content (table blocks) | `size-system: dropdown (EU, UK, US, INT)`, `applies-to-categories: multi_reference(category)` |
| `store_location` | routable `stores`, `store` | `street: plain_text`, `city: plain_text`, `postal-code: plain_text`, `country: dropdown`, `latitude: numeric`, `longitude: numeric`, `phone: plain_text`, `opening-hours: plain_text`, `photo: file`, `services: multiselect (click & collect, tailoring, returns)` |
| `faq` | routable `faq`, `faq_page`, allowed_blocks include `faq` | `faq-topic: dropdown` |
| `landing_page` | routable `` (root), `web_page`, allowed all except html (html enabled toggle) | `hero-image: file`, `hero-headline: plain_text`, `hero-cta-label: plain_text`, `hero-cta-link: plain_text`, `campaign: dropdown` |

### 9.2 Admin — pages

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `page.list` | `filter {page_type_ids, status (draft\|scheduled\|published\|expired\|archived), channel_id, parent_page_id, attributes: [{slug, values\|range}], published_at range, updated_at range, has_translation_locale, missing_translation_locale, noindex, ids, external_reference, include_trashed}`, `search` (title/content), `sort (title, published_at, updated_at, created_at, sort, word_count)` | connection | `pages:read` | | |
| `page.get` | `id`\|`slug`\|`ext:`, `locale?`, `content_format?` | Page (+ attributes, translations summary, computed_state, url per channel) | `pages:read` | | |
| `page.create` | `page_type_id`, `title`, `slug?` (auto from title), `content?`, `excerpt?`, `attributes?: [{slug, values}]`, `parent_page_id?`, `channel_visibility`, `channel_ids`, SEO block fields, `template?`, `external_reference?`, `metadata?`, `status? (draft\|published requires pages:publish)`, `published_at?`, `unpublish_at?` | Page + `warnings[]` | `pages:write` | `page.created` (+ `page.published`) | `UNIQUE`, `SLUG_RESERVED`, `REQUIRED`, `BLOCK_TYPE_UNKNOWN`, `ASSET_PRIVATE`, `PAGE_DEPTH_EXCEEDED`, `PAGE_TYPE_MISMATCH` |
| `page.update` | `id`, fields, `expected_version` | Page + warnings | `pages:write` (status/published_at changes: `pages:publish`) | `page.updated` (+ auto redirects) | `CONFLICT`, as above, `PAGE_CYCLE` |
| `page.publish` | `id`, `published_at?` (default now), `unpublish_at?`, `channel_ids?` | Page | `pages:publish` | `page.published` (immediately or by scheduler) | `REQUIRED` (attribute/title), `STATE_TRANSITION` |
| `page.unpublish` | `id` | Page | `pages:publish` | `page.unpublished` | |
| `page.archive` / `page.unarchive` | `id` | Page | `pages:publish` | `page.updated` (+`page.unpublished`) | |
| `page.delete` | `id`, `confirm?` | `{ trashed: true, affected: {menu_items, references} }` | `pages:delete` | `page.deleted` | `CONFIRMATION_REQUIRED` |
| `page.restore` | `id`, `slug?` | Page | `pages:delete` | `page.updated` | `UNIQUE` |
| `page.bulk_publish` / `page.bulk_unpublish` / `page.bulk_delete` | `ids[≤100]` | per-item | as single | per item | per item |
| `page.duplicate` | `id`, `title?`, `slug?`, `include_translations: true` | Page (draft) | `pages:write` | `page.created` | |
| `page.change_type` | `id`, `target_page_type_id`, `attribute_mapping: [{from_attribute_id, to_attribute_id}]`, `drop_unmapped: bool` | Page | `pages:write` + `page_types:read` | `page.updated` | `ATTRIBUTE_TYPE_INCOMPATIBLE` (input types differ), `CONFIRMATION_REQUIRED` |
| `page.reorder` | `moves: [{id, sort, parent_page_id?}]` (≤ 250) | `{moved}` | `pages:write` | `page.updated` × n | `PAGE_CYCLE` |
| `page.translate` | `id`, `locale`, `title?`, `slug?`, `content?`, `excerpt?`, `seo_title?`, `seo_description?`, `attributes?`, `status?` | PageTranslation | `pages:write` + F05 `translations:write` | `page.translation.updated` (+ auto redirect if slug changed & published) | `UNIQUE`, `INVALID` |
| `page.preview_token` | `id`, `ttl_s (60–86 400, default 3 600)`, `locale?`, `channel_id?` | `{ token, preview_url (channel storefront_url + path + ?preview_token=…), expires_at }` | `pages:read` | — (audit) | |
| `page.rotate_preview_secret` | `id` | ok (invalidates tokens) | `pages:write` | | |
| `rich_text.validate` | `document`, `field_policy (owner field key)` | `{ document (normalized), plaintext, warnings, asset_refs, entity_refs }` | any authenticated admin | | `INVALID` with paths |
| `rich_text.render_html` | `document`, `channel_id`, `locale` | `{ html }` | any authenticated admin | | |

> **Implementation note (F21.1).**
> - The block model lives in `packages/rich-text` (pure, no dependencies): catalog of §8.1.2, `normalizeDocument` (§8.1.4), `sanitizeInline`/`validateHref` (§8.1.3), `plaintextOf`, `checkReferences`, `renderHtml`. Owners call `normalizeRichText` from `apps/api/src/rich-text` with a field policy (`page.content`, `product.description`, `catalog.description`, `email.content`) so that rejections carry their path under the owner's own field name (`content.blocks[1].type`, AC-F21-06).
> - `rich_text.validate` / `rich_text.render_html` require `assets:read` instead of "any authenticated admin": references are checked against the media library, and the gateway opens the environment scope only for permission-checked operations. They are `read_action`s at `POST /rich-text/validate` and `/rich-text/render-html`; `render_html` takes an optional `field_policy` (default `page.content`) and, until F09.4 gives asset URLs, renders media blocks as placeholders carrying `data-asset-id`. `channel_id` and `locale` are accepted for the entity-link resolution that F21.4 supplies.
> - Rejections (422, one item per problem): `BLOCK_TYPE_UNKNOWN`, `BLOCK_TYPE_NOT_ALLOWED`, `BLOCK_NESTING_INVALID`, `COLUMNS_WIDTH_INVALID`, `EMBED_HOST_NOT_ALLOWED`, `ASSET_PRIVATE`, `ASSET_TRASHED`, `KIND_MISMATCH` (asset kind not accepted by the block), plus the standard `REQUIRED`, `INVALID`, `TOO_LONG`, `OUT_OF_RANGE`, `TOO_MANY_ITEMS`, `INVALID_REFERENCE` (also for a missing asset or entity) and `INVALID_FORMAT`; `PERMISSION_DENIED` (403) for an `html` block without `pages:write_html`. Stripped markup is a `CONTENT_STRIPPED` warning with the removed tags in `details.removed`.
> - Script-like elements (`script`, `style`, `iframe`, `object`, `embed`, `svg`, …) are removed **with their content**, not unwrapped as the other disallowed tags are (AC-F21-06). Entity existence checks default to "exists" until F07, F08 and F21.3 provide their lookups (91 rule 3).

Preview token = `base64url(page_id | exp | channel | locale | HMAC_SHA256(env_preview_key ‖ page.preview_secret, payload))`.

### 9.3 Admin — menus

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `menu.list` | `filter {placement, channel_id}` | connection (+ item_count) | `menus:read` | | |
| `menu.get` | `id`\|`slug`, `locale?` | Menu + full item tree (admin view: includes hidden items, target status per channel) | `menus:read` | | |
| `menu.create` | `name`, `slug?`, `placement`, `description?`, `max_depth`, `channel_visibility`, `channel_ids`, `hide_unavailable_targets`, `items?` (nested tree) | Menu | `menus:write` | `menu.created` | `UNIQUE`, `MENU_DEPTH_EXCEEDED`, `LIMIT_EXCEEDED` |
| `menu.update` | `id`, fields | Menu | `menus:write` | `menu.updated` | `MENU_DEPTH_EXCEEDED` (lowering max_depth below existing depth) |
| `menu.delete` | `id` | ok | `menus:delete` | `menu.deleted` | |
| `menu.duplicate` | `id`, `name`, `slug` | Menu | `menus:write` | `menu.created` | |
| `menu_item.create` | `menu_id`, `parent_id?`, `sort?`, `name`, `link_type`, target field, `url?`, `use_target_name`, `open_in_new_tab`, `rel`, `badge`, `badge_style`, `image_asset_id`, `description`, `style_hint`, `is_visible`, channel visibility, `visible_from/until` | MenuItem | `menus:write` | `menu_item.created`, `menu.updated` | `MENU_DEPTH_EXCEEDED`, `URL_SCHEME_FORBIDDEN`, `NOT_FOUND` (target) |
| `menu_item.update` | `id`, fields | MenuItem | `menus:write` | `menu_item.updated`, `menu.updated` | |
| `menu_item.delete` | `id` (cascades children) | `{ deleted_count }` | `menus:write` | `menu_item.deleted`, `menu.updated` | |
| `menu_item.move` | `moves: [{id, parent_id\|null, sort}]` (≤ 500) | Menu tree | `menus:write` | `menu.updated` | `MENU_DEPTH_EXCEEDED`, `CYCLE` |
| `menu.replace_tree` | `id`, `items` (full nested tree with optional ids; missing ids = delete) | Menu | `menus:write` | `menu.updated` | as above |
| `menu_item.translate` | `id`, `locale`, `name?`, `badge?`, `description?`, `url?` | Translation | `menus:write` | `menu_item.translation.updated` | |

`menu.updated` is coalesced to ≤ 1 per menu per 2 s (bulk tree edits).

### 9.4 Admin — redirects

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `url_redirect.list` | `filter {match_type, status_code, origin, channel_id, locale, is_enabled, disabled_reason, target_type, target_entity {type,id}, origin_entity {type,id}, hits {lte, gte}, last_hit_before, created_at range}`, `search` (source/target substring), `sort (source_path, hit_count, last_hit_at, created_at, priority)` | connection | `seo:read` | | |
| `url_redirect.get` | `id` | Redirect (+ resolved target preview) | `seo:read` | | |
| `url_redirect.create` | `match_type`, `source_path`, `match_query?`, `case_sensitive?`, `channel_id?`, `locale?`, `apply_to_locale_variants?`, `target_type`, `target_path\|target_url\|target_entity {type, id}`, `status_code`, `preserve_query`, `preserve_suffix`, `is_forced`, `priority`, `starts_at?`, `expires_at?`, `note?` | Redirect + `{ collapsed_from?, rewritten_redirects: n }` | `seo:write` | `url_redirect.created` (+ `.updated` for rewritten) | `UNIQUE`, `REDIRECT_LOOP`, `SOURCE_RESERVED`, `PATTERN_INVALID`, `LIMIT_EXCEEDED` |
| `url_redirect.update` | `id`, fields | Redirect | `seo:write` | `url_redirect.updated` | same |
| `url_redirect.delete` | `id` | ok | `seo:write` | `url_redirect.deleted` | |
| `url_redirect.bulk_create` | `items[≤100]`, `on_conflict: skip\|update\|error` | per-item | `seo:write` | per item | per item |
| `url_redirect.bulk_delete` / `bulk_enable` / `bulk_disable` | `ids[≤100]` \| `filter` (→ F23 bulk job) | per-item / job | `seo:write` | | |
| `url_redirect.test` | `channel_id`, `path`, `locale?` | `route.resolve` result + `trace: [{step, rule_id?, matched}]` | `seo:read` | | |
| `url_redirect.import` | → F23 `import_job.create(entity=redirects)` | job | `seo:write` + `imports:run` | F23 events | |
| `url_redirect.export` | → F23 `export_job.create(entity=redirects)` | job | `seo:read` + `exports:run` | | |
| `url_redirect.purge_unused` | `no_hits_days ≥ 90`, `origin?`, `dry_run` | `{ count, sample[] }` / job | `seo:write` | `url_redirect.deleted` × n | |

### 9.5 Admin — SEO settings & audit

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `seo_settings.get` | — | SeoSettings | `seo:read` | | |
| `seo_settings.update` | any fields (partial; jsonb fields replaced at top-level key granularity), `confirm_url_change?` | SeoSettings + `{ redirect_job_id? }` | `seo:write` | `seo_settings.updated` | `URL_PATTERN_AMBIGUOUS`, `TEMPLATE_VARIABLE_UNKNOWN`, `CONFIRMATION_REQUIRED`, `INVALID` |
| `seo_settings.preview_title` | `entity {type, id}`, `channel_id`, `locale`, `template?` | `{ title, description, length }` | `seo:read` | | |
| `seo_settings.validate_robots` | `text` | `{ errors[], warnings[], blocked_sample_urls[] }` | `seo:read` | | |
| `seo_audit.run` | `scope?` | AuditRun | `seo:write` | — (later `seo.audit_completed`) | `RATE_LIMITED`, `CONFLICT` (running) |
| `seo_audit.runs` | `first` | AuditRun list | `seo:read` | | |
| `seo_audit.issues` | `filter {code[], severity[], status, entity_type, channel_id, locale, run_id(new in run)}`, `sort (severity, code, last_seen_at)`, `group_by?: code` | connection or groups `{code, severity, count}` | `seo:read` | | |
| `seo_audit.ignore` / `seo_audit.unignore` | `issue_ids[≤500]`, `reason?` | count | `seo:write` | | |
| `seo_audit.export` | `filter` → F23 export (CSV) | job | `seo:read` + `exports:run` | | |

### 9.6 Storefront API

All require publishable key + `channel`; `locale` optional (default channel default locale). Responses are cache-friendly (`Cache-Control: public, max-age=60, stale-while-revalidate=600` at the API edge; surrogate keys per entity).

| Operation | Input | Output |
|---|---|---|
| `route.resolve` | `path`, `query?`, `locale?`, `preview_token?` | Result §8.4.3 (entity summary includes `type`, `id`, `slug`, `locale`, `canonical_path`) |
| `redirect.lookup` | `path`, `locale?` | `{ status, location, redirect_id } \| null` (redirect rules only — for edge middleware that checks redirects before rendering) |
| `redirect.export_edge` | | Built as the Admin operation `url_redirect.export_edge`, see "F21.6 as built, part 4" |
| `page.get` | `slug` \| `id`, `locale?`, `content_format?`, `resolve_links? (true)`, `expand_assets? (false)`, `preview_token?` | Public page: `id, page_type {slug, name}, title, slug, url, content, excerpt, attributes [{slug, name, input_type, values}], published_at, updated_at, parent {id, title, url}, children? , seo (resolved meta), metadata` |
| `page.list` | `page_type` slug(s), `filter {attributes [{slug, values}], published_at range, parent}`, `sort (published_at, title, sort)`, `first/after`, `locale` | connection of page summaries (title, slug, url, excerpt, role image, author summary, published_at, tags) |
| `page_type.get` | `slug` | Public page type (`slug, name, url_prefix, filterable attributes with value facets`) |
| `menu.get` | `slug`, `locale?` | `{ id, slug, name, items: [ { id, name, url, link_type, target {type, id, slug}?, open_in_new_tab, rel, badge {text, style}, image (PublicAsset), description, style_hint, children: [...] } ] }` filtered per BR-F21-32 |
| `seo.meta` | `entity {type, id\|slug}` or `path` | SEO meta §8.8.2 |
| `seo.robots_txt` | — | text |
| `sitemap.index` | `locale?` | `{ files: [ {url, lastmod, type, locale, count} ] }` |
| `sitemap.entries` | `type`, `page`, `locale?` | `{ entries: [ §8.6.3 ] }` |
| Hosted HTTP | `GET https://{storefront-api-host}/sitemaps/{channel_slug}/sitemap.xml`, `/sitemaps/{channel_slug}/{locale}/{type}-{n}.xml`, `/robots/{channel_slug}.txt` | XML/text; publicly accessible without key (only public data); storefront proxies or links them |

### 9.7 MCP specifics
- All admin ops as tools (`page_create`, `menu_item_move`, `url_redirect_create`, `seo_settings_update`, …); destructive: `page_delete`, `page_type_delete`, `menu_delete`, `url_redirect_delete`, `url_redirect_purge_unused`.
- Composite tools:
  - `content_draft_page` (`page_type`, `title`, `outline` (markdown) , `attributes`) → converts markdown to block document (headings, lists, paragraphs, links, images by asset id) and creates a **draft**.
  - `seo_fix_issues` (`codes[]`, `limit`, `apply=false`) → proposes `seo_title`/`seo_description`/alt fixes within thresholds (agent-generated text supplied by the agent; tool validates lengths and applies when `apply=true` with `seo:write`/`pages:write`/`products:write` per entity).
  - `redirects_from_csv_text` (CSV text ≤ 1 000 rows) → validates and bulk-creates.
  - `route_debug` (`url`) → `url_redirect.test` with explanation.
- Markdown → blocks mapping: `#..######` → header, paragraphs, `-`/`1.` lists, `>` quote, `---` delimiter, `![alt](ast_…)` image, `[text](entity:product/prd_…)` links, fenced code → code, `| tables |` → table.

### 9.8 Sync extension points
- `content.render_custom_block` — not a sync webhook (custom blocks are rendered by storefronts/apps). None in v1; F21 exposes no fail-closed sync hooks.

---

## 10. Events

### 10.1 Emitted

| Event | Trigger | Payload notes |
|---|---|---|
| `page_type.created` / `updated` / `deleted` | CRUD, attribute assignment | snapshot incl. attribute slugs |
| `page.created` | create | snapshot (content omitted if > 256 KB; `content_truncated: true`) |
| `page.updated` | any change | snapshot + `changes` (title, slug, status, published_at, unpublish_at, channel_ids, parent_page_id, seo fields) |
| `page.published` | becomes visible (immediate or scheduler) | `{ page_id, channel_ids, published_at, url_by_channel }` |
| `page.unpublished` | stops being visible (unpublish, archive, expiry, delete) | `{ page_id, reason: unpublished\|archived\|expired\|deleted }` |
| `page.deleted` | trash | `{ page_id, slug, page_type_id }` |
| `page.translation.updated` | translate | `{ page_id, locale, fields }` |
| `menu.created` / `updated` / `deleted` | CRUD; `updated` coalesced on item changes | menu with item tree (≤ 500 items) |
| `menu_item.created` / `updated` / `deleted` | item CRUD | item snapshot |
| `menu_item.translation.updated` | | |
| `url_redirect.created` / `updated` / `deleted` | CRUD, auto creation, collapse rewrites, reclaim, expiry | snapshot + `origin`; bulk imports emit per item (webhook consumers may filter by origin) |
| `seo_settings.updated` | settings change | `changes` (top-level keys) |
| `seo.audit_completed` | run completed | `{ run_id, summary }` |
| `sitemap.updated` | sitemap generation bumped (debounced ≤ 1 per 15 min per channel) | `{ channel_id, index_url }` — lets storefronts/CDNs purge |

### 10.2 Consumed

| Event | Action |
|---|---|
| `product.updated`, `category.updated`, `collection.updated`, `brand.updated` (slug/path-affecting `changes`) | Auto redirects §8.4.5; sitemap generation bump; route cache invalidation |
| `product.deleted`, `category.deleted`, `collection.deleted`, `brand.deleted` | Deleted-entity redirects (BR-F21-45); menu items cascade handled by FK for hard delete — for soft delete F21 hides items (target not visible) and audit flags |
| `product.published` / `unpublished` (and other entities' publish events) | Sitemap bump; reclaim check (BR-F21-43); menu caches |
| `asset.updated` / `asset.file_replaced` / `asset.license_expired` (F09) | SEO meta caches for entities using the asset; audit flags |
| `channel.updated` (storefront_url, locales) / `channel.deleted` (F05) | Rebuild URL caches; channel-scoped redirects removed on channel delete (FK cascade); sitemap regenerate |
| `attribute.deleted` (F06) | Remove from `role_attribute_map` |

---

## 11. Permissions

| Code | Grants | Default roles |
|---|---|---|
| `pages:read` | View pages, preview tokens | All store roles |
| `pages:write` | Create/edit drafts, translations, reorder, duplicate, change type | Store admin, Marketing manager, Catalog manager |
| `pages:publish` | Publish/unpublish/schedule/archive | Store admin, Marketing manager |
| `pages:delete` | Trash/restore pages | Store admin, Marketing manager |
| `pages:write_html` | Use raw `html` blocks | Store admin |
| `page_types:read` | View content models | All store roles |
| `page_types:write` | Create/edit content models, assign attributes, install starters | Store admin, Catalog manager |
| `page_types:delete` | Delete content models | Store admin |
| `menus:read` / `menus:write` / `menus:delete` | Menus & items | read: all; write/delete: Store admin, Marketing manager |
| `seo:read` | SEO settings, redirects list, audit results | All store roles except Customer support |
| `seo:write` | SEO settings, run audit, ignore issues, create/update/delete/import redirects | Store admin, Marketing manager |

---

## 12. Dashboard UI

Navigation (F25): **Content** section → *Pages*, *Content models* (page types), *Menus*; **Marketing → SEO** → *Redirects*, *SEO audit*, *SEO settings* (also under **Settings → SEO**).

### 12.1 Content models list (`/page-types`, F25 nav "Page types (models)")
- Columns: Icon + Name, Slug, URL prefix (or "Not routable"), Structured data type, Attributes (count), Pages (count, link), Updated.
- Filters: Routable yes/no. Sort: name, updated. Search by name/slug.
- Actions: **New model**, **Install starter models** (modal: checkbox cards with description & attribute preview; existing slugs shown as "Installed").
- Bulk: Delete (blocked when pages exist unless "also delete pages" checked with typed confirmation of count).
- Empty state: "Model your content — blog posts, size guides, store locations…" + [Install starter models] [Create from scratch].

### 12.2 Content model editor (`/page-types`, create/edit dialog in the MVP; a full editor route comes with F21.12)
Two columns:
- **General card:** Name (text, required), Slug (text, auto), Description (textarea), Icon (icon picker).
- **Routing card:** Has storefront URLs (toggle); URL prefix (text with live preview `https://shop…/blog/{slug}`; per-locale prefixes table when locale strategy is path_prefix); Hierarchical pages (toggle) → Nested URLs (toggle); Include in sitemap (toggle), priority (0–1 slider), change frequency (select).
- **Content card:** Rich content editor enabled (toggle); Allowed blocks (multi-select chips grouped: Text, Media, Commerce, Layout, Advanced; `html` shows lock icon if user lacks `pages:write_html`).
- **Structured data card:** Type (select) + role mapping table (role → attribute select filtered by compatible input types; e.g. Author → single reference attributes).
- **Attributes card:** sortable table (drag handle, Attribute name/slug, Input type, Group (select), Required (tri-state: inherit/yes/no), Filterable (checkbox), List column (checkbox), Remove). Buttons: **Assign attributes** (modal: searchable list of page-type attributes from F06, multi-select, "Create attribute" link opening F06 attribute create drawer preset to `attribute_type=page_type`).
- Validation: "URL prefix is already used by 'Store location'", "Prefix may contain lowercase letters, digits, hyphens and slashes", "Max 10 filterable attributes".
- Danger zone: Delete model (modal with page count, option to trash pages, typed confirmation).

### 12.3 Pages list (`/pages`)
- Top: model tabs (All, Blog post, Landing page, …) with counts; **New page** split button listing models.
- Columns: Title (+ slug secondary), Model, Status pill (Draft / Scheduled (date) / Published / Expired / Archived), Channels (chips or "All"), Locales (translated/total, e.g. `3/4`), Author (if role mapped), Published at, Updated (relative + avatar), SEO score indicator (dot: green/amber/red from open audit issues), plus model-specific **list column** attributes when a single model tab is selected.
- Filters: Status, Channel, Published date range, Updated range, Missing translation (locale select), Has audit issues, Parent page, attribute filters (for the selected model's filterable attributes), Noindex.
- Sort: Title, Published at, Updated, Manual order (enables drag reorder within a model; hierarchical models show tree view with expand/collapse).
- Bulk: Publish, Unpublish, Archive, Delete, Set channels…, Translate (machine) …, Export (F23).
- Saved views (F25).
- Empty state per model: "No blog posts yet" + [Write the first post].

### 12.4 Page editor (`/pages/{id}`, `new` creates)
Layout: main column (editor) + right sidebar (settings), sticky top bar with locale switcher, status pill, **Preview** (opens storefront preview URL with token; copy link), **Save draft**, **Publish** (split: Publish now / Schedule… / Unpublish / Archive), autosave indicator ("Saved 10 s ago" — autosave of drafts every 10 s to `page.update` only when status is draft; published pages require explicit save).
- **Main column:**
  - Title (large text input; required; counter ≤ 255).
  - **Block editor** (if `has_content`): slash-command menu (`/`) listing allowed blocks with icons; inline toolbar (bold, italic, underline, strike, code, mark, link with entity search — typing selects product/category/collection/brand/page from a combobox and stores `entity:` link); block toolbar (move up/down, duplicate, delete, block settings). Media blocks open **AssetPicker** (F09) with kind restrictions; product/collection blocks open entity pickers; FAQ block editor with add/reorder Q&A; table editor with add row/col; columns layout picker; HTML block code editor (monospace) with sanitization preview; custom app blocks render app iframe editors. Drag & drop images from desktop upload into the media library folder `Content/Pages` and insert. Character/word count footer; "Estimated reading time".
  - **Attributes** section(s) grouped by attribute group, each rendered with F06 attribute editors (dropdown, multiselect, references with entity search, file via AssetPicker, rich text mini-editor, numeric with unit, boolean, date/time pickers, swatch).
  - **Excerpt** textarea (≤ 500, "Auto from content" placeholder).
- **Sidebar cards:**
  - *Status & visibility:* computed state, Publish date/time picker (store timezone shown), Unpublish date/time picker, Channels (All / Selected + multi-select), Parent page (searchable select, same model; hierarchical only), Template (text/select from model hints).
  - *URL:* Slug (editable, auto-generated from title until manually edited; shows full URL per channel; warning "Changing the slug of a published page creates a redirect from the old URL").
  - *SEO:* Google-style **snippet preview** (title template applied, pixel-width indicator, description), SEO title (counter 70; amber > 60), Meta description (counter 300; amber > 160), Keywords (tags), OG image (AssetPicker, preview at 1200×630 crop), Canonical URL, No-index toggle, Structured data overrides (JSON editor with validation, collapsed), "Open issues (3)" list from audit linking to fix.
  - *Translations:* list of locales with status (Translated / Outdated / Missing / Draft), click switches editor locale (translation mode shows default-locale content side by side, read-only, with "Copy from default" per block); "Machine-translate" action.
  - *Metadata:* key-value editors.
  - *Info:* created/updated by/at, ID (copy), external reference.
- Validation messages: "Title is required", "Slug 'about' is already used by page 'About us'", "Slug 'products' is reserved by the URL structure", "Required attribute 'Author' is missing — required to publish", "Unpublish date must be after publish date", "Image block requires a public image".
- Unsaved changes guard on navigation.

### 12.5 Menus list (`/menus`)
Columns: Name, Slug (copy), Placement, Items (count), Channels, Updated. Actions: New menu, Duplicate, Delete. Empty state: "Create your header and footer navigation" + [Create header menu] (prefills placement header, slug header).

### 12.6 Menu editor (`/menus/{id}`)
- Header: Name, Slug, Placement, Max depth (select 1–5), Channels, "Hide items whose target is unavailable" toggle, locale switcher.
- **Tree editor** (left 60 %): nested draggable list (drag handle, expand/collapse, indentation guides; drop targets disabled beyond max depth with tooltip "Maximum depth is 3"); each row shows icon by link type, label (or target name when `use_target_name`), target summary (e.g. "Category › Men › Suits"), status warnings (target unpublished in channel X — amber; target deleted — red), visibility indicators (hidden eye-slash, schedule clock, channel chips). Row actions: Add child, Edit, Duplicate, Delete (confirm when has children: "Delete item and its 6 children?"). Keyboard: Tab/Shift+Tab indent/outdent, Alt+↑/↓ move.
- **Item editor panel** (right 40%, appears on select / add):
  - Label (text, required unless use target name), "Use target name" checkbox.
  - Link type (segmented: Category, Collection, Page, Product, Brand, URL, None (heading)).
  - Target (entity combobox with search & status badges; URL input with validation).
  - Open in new tab, Rel (multi-select).
  - Badge text + style; Image (AssetPicker); Description; Style hint (free text or select from storefront-defined list stored in menu metadata `style_hints`).
  - Visibility: Visible toggle, Channels, Visible from / until.
  - Translations sub-tab for label/badge/description/url per locale.
- **Preview** pane toggle: renders resolved storefront tree for a selected channel & locale (what `menu.get` returns).
- Save model: changes buffered locally and saved with `menu.replace_tree` (optimistic version); conflict dialog shows other editor's changes.

### 12.7 Redirects (`/marketing/seo`, Redirects tab; F25)
- Toolbar: search (source/target), **New redirect**, **Import CSV** (F23 import wizard preset `redirects`), **Export**, **Test URL** (modal), **Clean up unused** (modal with days threshold & dry-run count).
- Columns: Source (monospace; match-type badge Exact/Prefix/Pattern), Target (path/URL/entity chip e.g. "Product: Navy wool suit"), Status code, Channel, Locale, Origin (Manual / Auto: slug change / Auto: deleted / Import / App), Hits (number), Last hit (relative), Enabled (toggle inline), Created.
- Filters: Match type, Status code, Origin, Channel, Locale, Enabled/Disabled reason, Target type, Hits = 0, Last hit before date, Created range.
- Bulk: Enable, Disable, Delete, Change status code, Export selected.
- **Create/Edit drawer:** Match type (radio with help: Exact / Prefix (everything under path) / Pattern (`*` and `:param`)), Source path (text with normalization preview — shows "Will match: /old-shop/shirts, /old-shop/shirts/blue"), Channel (All / select), Locale (Any / select) + "Also match localized paths" checkbox, Target type (Path / External URL / Entity / None (410)), target input (path text / URL / entity picker with type select), Status code (301 Permanent, 302 Temporary, 307, 308, 410 Gone — explanations), Preserve query string, Preserve remaining path (prefix only), Force even if a page exists at source (checkbox, warning), Priority (patterns), Active from/until, Note. Live **test box**: input sample URL → result. Validation: "Redirect loop: /a → /b → /a", "A redirect for this source already exists (edit it)", "Source /robots.txt is reserved", "Pattern may contain at most 3 wildcards".
- After save: toast "Redirect created. 2 existing redirects were updated to avoid chains."
- **Test URL modal:** channel, locale, URL → outcome card (Entity / Redirect (code + location) / Gone / Not found) + trace steps.
- Empty state: "No redirects yet. Redirects are created automatically when you change URLs of published products, categories and pages." + [Create redirect] [Import CSV].

### 12.8 SEO settings (`/settings/seo`)
Tabs:
1. **General** — Default meta description per locale (textarea with counter), default OG image (AssetPicker), Twitter handle, Facebook app ID, verification tags (Google, Bing, Yandex, Pinterest, Facebook domain), non-production banner ("This environment is never indexed").
2. **URL structure** — Patterns table (entity type, pattern input with variable chips insertable, live example using a real entity), locale strategy (radio with examples), prefix default locale, trailing slash, lowercase paths, automatic redirects on URL changes (toggle), deleted entity behavior per type (selects). Saving pattern changes opens confirmation modal: "Changing product URLs affects 18 240 published products. A redirect rule `/products/:slug → /p/:slug` will be created." [Confirm].
3. **Titles & descriptions** — For each entity type and each page type: title template input with variable chips & locale tabs, description template, live preview with entity picker; "Apply template to custom titles" toggle.
4. **Robots.txt** — per channel tabs ("Default" + channel overrides) code editor with syntax highlighting, validation panel (errors/warnings, "Blocks these sitemap URLs" sample), preview link to hosted robots.
5. **Sitemaps** — default config & per-channel overrides: enabled, entity types (toggle + priority + changefreq), page types inclusion, max URLs per file, exclude out-of-stock, include images, include alternates, custom URLs table (path, priority, changefreq), exclude path patterns; **Sitemap URLs** list per channel (copy, open), last generated, file count/URL count.
6. **International (hreflang)** — strategy radio; groups editor (group name, members table: channel, locale, hreflang code (auto suggested, editable), x-default selector); canonical strategy (self / primary channel select).
7. **Structured data** — enabled types toggles; Organization form (type, name, legal name, logo AssetPicker, URL, social profiles list, contact points repeater, address (address form), VAT ID, return policy page + days + fees); WebSite search action toggle & URL template; breadcrumbs (include home, home label per locale); "Validate with Rich Results Test" link.

**Implementation note (2026-12-24).** The tabs are sections of one form in the settings layout (design README §4a). Patterns and templates have clickable placeholders and a live example.

### 12.9 SEO audit (`/marketing/seo/audit`)
- Header: score gauge (0–100) with trend sparkline (last 30 runs), last run time & duration, **Run audit now** (disabled while running; progress bar), schedule setting link, summary cards: Errors, Warnings, Info, New since last run, Resolved since last run.
- **Grouped view** (default): accordion per issue code (icon by severity, title, short explanation, count, "How to fix" help text); expanding shows table: Entity (type icon + name link to editor at relevant section), Channel, Locale, Details (e.g. "82 characters", "Duplicate of 3 products" with popover list, "Link to 'Old FAQ' (deleted)" with block anchor), First seen, Actions (Fix → opens editor; Ignore… with reason; for missing alt: "Generate alt (AI)" bulk via F09).
- **List view:** flat table with filters: Severity, Code, Entity type, Channel, Locale, Status (Open / Ignored / Resolved), New in last run.
- Bulk: Ignore, Unignore, Export CSV, "Fix with AI" for title/description/alt codes (opens review modal: proposed text per entity, editable, accept selected → applies via owning modules' update ops).
- Empty/first-run state: "Run your first SEO audit to find missing descriptions, duplicate titles and broken links." [Run audit].

---

## 13. Edge cases & failure modes

| Case | Behavior |
|---|---|
| Product slug changed twice quickly (a→b→c) | Two auto redirects a→entity, b→entity; both resolve to current `/c`; no chain |
| Slug changed back (b→a) | Reclaim disables redirect source `a` (live product wins); redirect from `b` created |
| Manual redirect `/sale` → collection while a page `/sale` exists | Rejected unless `is_forced=true` (`SOURCE_SHADOWED_BY_ENTITY` warning-as-error) |
| Category with 5 000 descendants moved | One exact + one prefix redirect (not 5 000); products under `{primary_category.path}` covered by prefix rule |
| Wildcard rule `/old/*` and exact `/old/special` | Exact wins (evaluation order) |
| Redirect target entity unpublished in requested channel | Runtime: entity target not visible → apply target type's deleted behavior at runtime (parent/home/410) without mutating the rule; audit flags `REDIRECT_TARGET_NOT_FOUND` |
| Two channels on different domains, same path | Channel-scoped redirects allowed for same source; null-channel rule applies to both unless a channel-specific rule exists (channel-specific wins) |
| Locale prefix collides with a page slug (`/de` page and German locale) | Page slug `de` rejected when `path_prefix` strategy and locale `de` enabled (`SLUG_RESERVED`) |
| Enabling a new locale | Sitemaps add locale families; hreflang includes it once translations exist (visibility uses fallback content — pages are visible in new locale immediately with default content; audit `MISSING_TRANSLATION`) |
| Page with `published_at` in future and preview token | `route.resolve` returns entity only with valid token; response `Cache-Control: private, no-store` |
| Preview token leaked | Rotate preview secret; tokens also expire ≤ 24 h |
| Rich text references deleted asset | Asset delete with `detach` removes block (F09 detach handler for page `content`); with `block` policy delete is blocked |
| Menu item target product trashed (soft delete) | Item hidden in storefront (target not visible); admin tree shows red "Target deleted"; hard purge cascades delete of item |
| Huge redirect import (100 000 rows) | F23 chunked import; collapse/loop check per row against committed + batch-local state; conflicts reported row-level |
| Sitemap for 2 M products | 200 files of 10 000; generation streamed; lazy per-file cache; index lists all |
| robots.txt disallows `/products` by mistake | Audit error `ROBOTS_BLOCKS_SITEMAP_URLS`; settings save shows warning modal before saving |
| URL pattern change on store with 500 000 products where pattern not expressible as single rule | `PLAN_LIMIT_EXCEEDED` (> 100 000) — must be done via support/enterprise or in steps |
| Concurrent menu edits | `expected_version` conflict; UI merge dialog |
| Page type attribute removed while pages are being edited | Editor save returns `ATTRIBUTE_NOT_IN_TYPE` for removed attribute; UI reloads schema |
| Template variable value missing (`{brand}` on product without brand) | Rendered empty; dangling separators cleaned (§8.5) |
| `structured_data_overrides` invalid JSON-LD (e.g. wrong @type) | Accepted if valid JSON ≤ 16 KB; audit (future) — no schema.org validation in v1 |
| Non-production environment | robots `Disallow: /`, noindex meta, empty sitemaps; redirects still work (testing) |

---

## 14. Non-functional

| Area | Requirement |
|---|---|
| Latency | `route.resolve` p95 < 30 ms server (cached), < 120 ms cold; `menu.get` p95 < 50 ms; `seo.meta` p95 < 80 ms; sitemap file (10 000 URLs) generation < 3 s, served from cache < 100 ms |
| Caching | Route/redirect cache per environment (exact map + compiled pattern list) invalidated via events within 5 s; storefront responses with surrogate keys `page_{id}`, `menu_{id}`, `redirects_{env}`, `sitemap_{env}_{channel}` |
| Limits | Pages ≤ 100 000/env; page types ≤ 100; attributes per page type ≤ 100; menus ≤ 50; items per menu ≤ 500; redirects ≤ 100 000 (plan); prefix+pattern rules ≤ 500; custom sitemap URLs ≤ 1 000; rich-text document ≤ 1 MiB / 1 000 blocks |
| Audit performance | 100 000 entities × 3 channels × 3 locales audited in < 30 min; runs off-peak; read replicas |
| Hit counting | Non-blocking; buffer flush 60 s; lost increments on crash acceptable |
| Security | HTML sanitization server-side for all rich text; `html` block permission-gated; `entity:` links validated; preview tokens HMAC-signed, ≤ 24 h; robots/sitemaps contain only public data |
| Retention | Audit runs: last 30; resolved issues purged after 90 days; trashed pages 30 days |
| SEO correctness | Sitemaps validate against sitemaps.org XSD; hreflang reciprocal (every alternate lists all others); canonical absolute URLs |
| Accessibility | Block editor & tree editor fully keyboard-operable (WCAG 2.2 AA); alt-text prompts on image blocks |

---

## 15. Acceptance criteria

- **AC-F21-01** Given starter template `blog_post` installed, then page types `author` and `blog-post` exist with the specified attributes (`attribute_type=page_type`), and `blog-post.author` only accepts references to `author` pages.
- **AC-F21-02** Given a page type with a required attribute, when publishing a page without a value, then `REQUIRED` with `field=attributes.<slug>`; saving as draft succeeds with a warning.
- **AC-F21-03** Given a page with `published_at` = now + 1 h, then `route.resolve` returns `not_found` until the time passes, then the entity; `page.published` is emitted within 60 s of `published_at`.
- **AC-F21-04** Given `unpublish_at` passes, then the page is no longer resolvable, `page.unpublished` (reason expired) is emitted, and the dashboard shows "Expired".
- **AC-F21-05** Given a page visible only in channel PL, when resolving its path in channel DE, then `not_found`.
- **AC-F21-06** Given a document with a `<script>` in paragraph text, when saved, then the script is removed and a warning returned; given an unknown block type, then `BLOCK_TYPE_UNKNOWN` at `content.blocks[i].type`.
- **AC-F21-07** Given an `image` block referencing a private asset, then `ASSET_PRIVATE`.
- **AC-F21-08** Given a paragraph link `entity:product/prd_X` and product X's slug changes, then `page.get` returns the link resolved to the new URL.
- **AC-F21-09** Given a published product `/products/a`, when its slug changes to `b`, then a 301 exact redirect `/products/a` → entity(product) exists (origin `auto_slug_change`) and `route.resolve('/products/a')` returns `301 → /products/b`; for locale `pl` with path prefix, `/pl/products/a` also 301s to `/pl/products/b`.
- **AC-F21-10** Given an unpublished (never published) product, when its slug changes, then no redirect is created.
- **AC-F21-11** Given redirect `/a → /b` exists, when creating `/b → /c`, then `/a`'s target is rewritten to `/c`; when creating `/c → /a`, then `REDIRECT_LOOP`.
- **AC-F21-12** Given an exact redirect source `/products/x` and a product is later given slug `x` and published, then the redirect is disabled with `disabled_reason=reclaimed`.
- **AC-F21-13** Given a prefix redirect `/old/` → `/new/` with preserve_suffix, then `/old/shirts/blue?c=1` → `301 /new/shirts/blue?c=1`.
- **AC-F21-14** Given a pattern redirect `/shop/:cat/item-:id` → `/products/:id`, then `/shop/men/item-42` → `/products/42`.
- **AC-F21-15** Given a 410 rule for `/discontinued/*`, then matching requests return `{type: gone, status: 410}`.
- **AC-F21-16** Given a category moved under a new parent with 300 descendant categories, then exactly one exact and one prefix redirect are created for the category URL space.
- **AC-F21-17** Given a deleted published product with `deleted_entity_behavior.product = redirect_parent`, then its old URL 301s to its primary category URL.
- **AC-F21-18** Given menu `header` with an item linking to a collection unpublished in channel DE and `hide_unavailable_targets=true`, then `menu.get(header, channel=DE)` omits that item and its children.
- **AC-F21-19** Given `max_depth=3`, when moving an item with 2 levels of children under a depth-1 item, then `MENU_DEPTH_EXCEEDED`.
- **AC-F21-20** Given title template `{name} | {store_name}` and a product without custom SEO title, then `seo.meta` title = "Navy wool suit | Atelier Nowak"; with `pl` template variant, the `pl` template is used.
- **AC-F21-21** Given 25 000 visible products and `max_urls_per_file=10000`, then `sitemap.index` lists 3 product files with lastmod = max entity lastmod per file, and hosted XML validates against the sitemap XSD.
- **AC-F21-22** Given `hreflang_strategy=channel_locales` and a product translated in `pl` and `en`, then each sitemap entry and `seo.meta.alternates` include both locales + `x-default`, reciprocally.
- **AC-F21-23** Given a staging environment, then `seo.robots_txt` returns `Disallow: /`, `seo.meta.robots` = `noindex, nofollow`, and sitemaps are empty.
- **AC-F21-24** Given a product with ≥ 1 published review, then Product JSON-LD includes `aggregateRating` and `offers` with channel currency and availability.
- **AC-F21-25** Given a page of type FAQ with a `faq` block, then `seo.meta.json_ld` includes a `FAQPage` with each Q&A.
- **AC-F21-26** Given two published products with the same effective title in the same channel/locale, when the audit runs, then a `DUPLICATE_TITLE` issue exists for both with each other listed; after one is renamed and the audit re-runs, both issues are `resolved`.
- **AC-F21-27** Given an ignored issue, when re-detected with identical details, then it stays ignored; when details change, it re-opens.
- **AC-F21-28** Given a page linking to a trashed page, then audit reports `BROKEN_INTERNAL_LINK` (error) with the block id.
- **AC-F21-29** Given a preview token for a draft page, then `page.get(slug, preview_token)` returns the draft and the response is `private, no-store`; after `rotate_preview_secret` the token is rejected.
- **AC-F21-30** Given a redirect CSV with 1 000 rows including 3 loops and 2 duplicates, when imported (F23 dry-run), then 995 valid rows are reported, and errors are row-level with codes `REDIRECT_LOOP` / `UNIQUE`.
- **AC-F21-31** Given URL pattern change for products from `/products/{slug}` to `/p/{slug}` with confirmation, then a single pattern redirect `/products/:slug → /p/:slug` (301) is created and `route.resolve('/products/a')` → `301 /p/a`.
- **AC-F21-32** Given a user without `pages:publish`, when calling `page.update` with `status=published`, then `PERMISSION_DENIED`.

---

## 16. Build slices

| Slice | Scope | Depends on | Done when |
|---|---|---|---|
| **F21.1** Rich-text block model library | Block catalog JSON schemas, normalization/sanitization, plaintext projection, asset/entity ref extraction, HTML renderer, `rich_text.validate/render_html`; shared library used by F07/F08/F19 | F09.1 (asset lookups), F04 core | AC-F21-06, 07 |
| **F21.2** Page types | `page_type`, `page_type_attribute`, CRUD, attribute assignment (F06), starter templates installer | F06 (attributes), F21.1 | AC-F21-01 |
| **F21.3** Pages core | `page`, `page_translation`, CRUD, attribute values via F06, publish/unpublish/schedule (F04 scheduler), channel visibility, hierarchy, trash, preview tokens, asset usage sync, events | F21.2, F05 (channels/locales), F09.5 | AC-F21-02–05, 29, 32 |
| **F21.4** URL patterns & seo_settings core | `seo_settings` table & defaults, URL pattern validation & rendering, locale strategy, `entity_url`, title/description templates & `seo_settings.preview_title` | F05, F07/F08 read APIs | AC-F21-20 |
| **F21.5** Redirect engine | `url_redirect` CRUD, normalization, patterns, chain collapse, loop prevention, reclaim, hit counting, `url_redirect.test`, route cache | F21.4 | AC-F21-11–15 |
| **F21.6** Route resolution & auto redirects | `route.resolve`, `redirect.lookup`, `redirect.export_edge`, event consumers for slug/path changes & deletions, URL pattern change job | F21.5, F07/F08 events | AC-F21-09, 10, 12, 16, 17, 31 |
| **F21.7** Menus | `menu`, `menu_item`, translations, tree ops, storefront `menu.get` resolution | F21.4 (URLs), F07/F08 | AC-F21-18, 19 |
| **F21.8** SEO meta & structured data | `seo.meta` (title, description, canonical, robots, OG, Twitter, hreflang, JSON-LD for all entity types), organization settings | F21.4, F14 ratings, F10 availability | AC-F21-22 (meta part), 24, 25 |
| **F21.9** Sitemaps & robots | Sitemap config, partitioning, lastmod, caching & debounce, hosted XML, robots rendering & validation, non-production rules | F21.8 | AC-F21-21, 22, 23 |
| **F21.10** SEO audit | `seo_audit_run`, `seo_audit_issue`, checks §8.9.2, scheduler, ignore workflow, export | F21.3, F21.6, F21.7, F21.8 | AC-F21-26–28 |
| **F21.11** Storefront content APIs | `page.get/list` (filters by attributes, content_format html/json, expand assets), `page_type.get` | F21.3, F21.1 | AC-F21-08 |
| **F21.12** Dashboard: content models & pages | Screens §12.1–12.4 incl. block editor, attribute editors (F06 components), translation mode, snippet preview | F21.2, F21.3, F09.14 (AssetPicker), F25 | UI per §12 |
| **F21.13** Dashboard: menus | §12.5–12.6 tree editor & preview | F21.7 | |
| **F21.14** Dashboard: redirects, SEO settings, audit | §12.7–12.9; CSV import/export wiring to F23 | F21.5, F21.9, F21.10, F23.1 | AC-F21-30 |
| **F21.15** MCP composites | `content_draft_page` (markdown→blocks), `seo_fix_issues`, `redirects_from_csv_text`, `route_debug` | F21.3, F21.5, F21.10 | |

**Scheduling note:** F21.1 (block model library) is consumed by F07/F08 descriptions, so it must be built in Layer 1–2 (right after F09.1) even though the rest of F21 is Layer 6.

Parallelism: F21.1 first; then F21.2 ∥ F21.4; F21.5 ∥ F21.7 ∥ F21.8 after F21.4; UI slices after their API slices.

**F21.3 as built, MVP part (phase 1B, B1A.16).** One branch carries the minimal parts of F21.2, F21.3, F21.11 and F21.12 the first shop needs:
- *Page types:* `page_type` with every §5.1 column; `page_type.create/update/get/list/delete`. Prefix rules §8.3.1 (`SLUG_RESERVED`, `URL_PREFIX_CONFLICT`); routable → not routable with published pages asks `CONFIRMATION_REQUIRED`. `page_type.delete` with pages needs `delete_pages: true` and `pages:delete` (`DEPENDENCY` otherwise) and then hard-deletes the type and its pages: a page cannot outlive its type (`page.page_type_id` is not null), so the trash does not apply here. Deferred: `page_type_attribute` and F06 attribute values, the starter templates installer.
- *Pages:* `page` and `page_translation` with every §5.3/§5.4 column; `page.create/update/get/list/publish/unpublish/delete/restore/translate`. Content goes through the F21.1 normalizer with `allowed_blocks` of the type (default every block but `html`), stripped markup is a `warnings` entry. Publishing (create or update with `status: published`, publish, unpublish) needs `pages:publish`. Hierarchy with `path_ids`, depth 5, `PAGE_CYCLE`, `PAGE_TYPE_MISMATCH`; delete with children asks `CONFIRMATION_REQUIRED`; trash and restore (restored pages come back as drafts). Scheduled and expired are derived from the dates at read time (§7.1), so no scheduler job is needed for visibility; the `page.published` event of a scheduled page is emitted when it is published, not when the date passes (deferred with the F04 scheduler). Deferred: preview tokens (built, see part 2 below), asset usage sync (S-06), structured data validation, `page.duplicate`, bulk operations, translation memory.
- *Storefront:* `storefront_page.get` (`GET /page`, id or slug in the request locale, translated slug first, optional `page_type`) and `storefront_page.list` (`GET /pages`, `page_type` required, offset cursor). Visibility is BR-F21-07 at request time; everything else is `NOT_FOUND`. The response carries `alternates` (one entry per published translation plus the default locale) for hreflang. Content is the block JSON; `content_format: html`, attribute filters and `expand` wait for F21.11.
- *Dashboard:* Pages list (`/pages`), page editor (`/pages/$pageId`, `new` creates) with the shared rich-text editor, publish, unpublish and trash; Content models list with a create/edit dialog (`/page-types`). Translation mode, snippet preview and attribute editors wait for F21.12.

**F21.3 as built, part 2 (preview links, AC-F21-29).**
- *Token:* the F27 construction and signing key (`layouts/preview.ts`) over `page_id | exp | channel | locale` with the page's `preview_secret`, written when the first token is made. `page.preview_token` needs `pages:read` and is audited; without `channel_id` the only active channel applies, without `locale` its default one. `preview_url` is the channel's `storefront_base_url`, the page's path in the locale and `?preview_token=…`; null when the type is not routable or the channel has no storefront address.
- *Storefront:* `storefront_page.get` and `storefront_route.resolve` take `preview_token`. The page of the token is returned in any status but the trash, also when it is not visible in the channel, with unpublished parents in its path; every other page is read as without a token. A token that is malformed, expired, revoked or of another channel is `INVALID_PREVIEW_TOKEN` (403, `details.reason`), so the storefront can ask again without it. Responses are `private, no-store`. Translation drafts are not shown (BR-F21-07).
- *Revoking:* `page.rotate_preview_secret` (`pages:write`) ends every token of the page.
- *Dashboard:* the page editor has **Preview**: channel (with more than one), validity 1 or 24 hours, the link with copy and open, and **Revoke all links**. It shows the saved page, not unsaved input.

**F21.3 as built, part 3 (attribute values of pages, AC-F21-01, AC-F21-02).**

- *Storage:* F06 owns `page_attribute_value` (F06 §5.12) and the owned rows of `attribute_value` (`owner_page_id`). F21 reads and writes them only through the F06 assignment service.
- *Admin:* `page.create`, `page.update` and `content.draft_page` take `attributes` in the F06 `AttributeInput` form. An entry replaces the values of its attribute, attributes that are not named keep theirs. An attribute the page type does not have is `ATTRIBUTE_NOT_IN_TYPE` on `attributes[i].attribute`. New pages start with the attribute defaults. Every page output carries `attributes`; the `page.updated` event and the audit entry name them.
- *Publish gate:* a required attribute without a value is `REQUIRED` on `attributes.<slug>` when the page is published or a published page is saved. A draft gets the same as a `warnings` entry.
- *`page.list`* takes `attributes: [{slug, values}]`: value slugs or `atv_…` ids, any of the values per attribute, all attributes together.
- *Removing:* `page_type.unassign_attributes` answers `CONFIRMATION_REQUIRED` with `details.affected_pages` while pages hold values, and deletes them with `confirm_value_loss: true`. `page_type.delete` with `delete_pages` deletes the values of the pages it removes.
- *References to pages* keep the title and slug of the page they point at: a renamed page refreshes them in the same transaction.

**F21.12 as built, part 1 (attributes and translation mode).**

- *Page editor:* the attributes of the content model are edited with the F06 renderer (§12.4 of F06), in the cards of their groups. A save sends only what changed. An attribute that stops publishing is marked on its row. **Edit attributes** (with `page_types:write`) opens the attributes of the model in a dialog over the page; unsaved input stays.
- *Content model:* its dialog has an attributes button with the count. The attributes dialog lists them with group, required (as the attribute, yes, no), the role of §5.1.1 (only roles that fit the input type), filter in the shop, order and remove. An attribute is added from the list or created in place. Every change saves at once. Removing one that pages hold values of asks first, with the number of pages.
- *Translation mode:* the language in the header (`?locale=`) switches the editor to a translation: the original on the left, the translated title, slug, content, excerpt and SEO texts on the right, with **Copy the original** per field. It saves as a draft or published (`page.translate`, `translations:write`) and shows when the original changed since. The page itself keeps its unsaved input; an unsaved translation asks before the language changes.
- *Visibility:* a card with the publication date, the take-down date, the channels and, for hierarchical models, the parent page. **Publish** uses a saved date ahead (scheduled), otherwise publishes now. The sharing image and the canonical URL are with the SEO fields. A save sends only the settings that changed. The settings are cards under the content, not a sidebar.
- The rest is in part 3.

**F21.12 as built, part 2 (pages list, §12.3).**

- *`page.list`:* `state` takes several states, `channel` (id or slug, several with a comma) keeps the pages shown in a channel, `missing_translation` takes languages (pages without a text in at least one of them), `has_audit_issues` follows the open issues of the SEO audit. The filter also takes `published_at` and `parent_page_id`.
- *Bulk:* `page.bulk_publish`, `page.bulk_unpublish` (`pages:publish`) and `page.bulk_delete` (`pages:delete`) take up to 100 ids and answer `{done, errors [{id, code, message}]}`; every page is on its own. A page with children that are not selected is refused with `CONFIRMATION_REQUIRED`; children in the selection go first.
- *Dashboard:* a tab with the count per page type. With one type picked, the list has the columns and filters of its attributes (`is_list_column`; `is_filterable` for choices, yes/no and references). More columns: published, channels, languages. More filters: type, status, published, updated, missing translation, SEO issues, hidden from search engines. Bulk actions name the refused pages with the reason.
- The export of pages comes with F23. The rest is in part 3.

**F21.12 as built, part 3 (search preview, order, more bulk actions).**

- *Search preview:* the SEO card shows the page as a search result with the title template applied to the unsaved texts. `seo_settings.preview_title` previews a page whatever its status and takes `draft {title, excerpt, seo_title, seo_description}`. It counts characters (about 60 and 160 are shown), not pixels, and uses the first channel. Without `seo:read`, and on a new page, the texts are shown without the template.
- *Open issues:* the SEO card lists the open issues of the last audit (`seo_audit.issues` takes `entity`, the id of one item). `page.get` and `page.list` answer `seo_issues {error, warning, info}`, null before the first audit; the pages list shows it as a colored pill.
- *More fields:* keywords, structured data as a JSON object, public and private metadata. The structured data of a page is merged into its generated JSON-LD (§8.8): its keys win, objects are merged, lists replaced.
- *`page.reorder`:* `moves [{id, sort, parent_page_id?}]`, up to 250, all or nothing, applied in the given order; answers `{moved}`. Each move is a `page.update` (event, audit, redirects). A move that takes the pages under it below level five is `PAGE_DEPTH_EXCEEDED`, also in `page.update`.
- *Order in the dashboard:* **Order pages** (one type picked, or only one there) opens the pages of the type in a dialog, as a tree when the type is hierarchical, with buttons to move up, down, under the page above and one level up. It takes the place of dragging in the list.
- *Bulk:* `page.bulk_archive` (`pages:publish`) and `page.bulk_set_channels` (`pages:write`: `ids`, `channel_visibility`, `channel_ids`).
- *Machine translation* of pages belongs to the translation jobs of F05, which need a provider from F24.

**F21.12 as built, part 4 (translation of text attributes).**

- *`page.translate`* takes `attributes [{attribute, plain_text | rich_text}]` for texts the page holds; null goes back to the original. A translation passes the same checks as the original (length, allowed blocks). Other input types, unique texts and texts with a pattern are refused (`INVALID`, `not_translatable`), as is a text the page does not hold (`no_value`).
- The texts have the status of the translation: publishing it publishes all its texts, also those the call does not name.
- *`translations[]`* of a page has `attributes [{attribute_id, plain_text, rich_text, is_outdated}]`. `is_outdated` of the translation is also true when one of its texts changed in the original.
- *Storefront:* the values of a page come in the language of the request, the original where there is no published translation.
- *Dashboard:* the translation mode shows the texts of attributes between the excerpt and the SEO texts, original on the left.

**F21.2 as built (attribute assignment and starters).** Completes the page type part of F21.3's MVP:
- *Table:* `page_type_attribute` with every §5.2 column.
- *Admin:*
  - `page_type.create` takes `attributes`.
  - New operations: `page_type.assign_attributes` (adds or updates items), `page_type.unassign_attributes` and `page_type.reorder_attributes`.
  - `page_type.get`, `page_type.list` and the events carry the ordered `attributes` (`attribute_id`, `attribute_group_id`, `sort`, `is_required`, `is_filterable`, `is_list_column`).
  - BR-F21-01 is checked through F06 `attribute.get` (`ATTRIBUTE_TYPE_MISMATCH`). Groups are checked through `attribute_group.list`: a group must exist (`NOT_FOUND`) and apply to `page_type`, `both` or `any` (`INVALID`).
  - `TOO_MANY_ITEMS` with `details.limit` guards the limits: 100 attributes, 10 filterable, 5 list columns. The generic code is used, as the menu limits do.
  - `role_attribute_map` is in the input and output of `page_type.create/update`. A role takes an assigned attribute (`INVALID` with reason `not_assigned` otherwise). Removing an attribute also removes its roles.
  - Removing an attribute that pages hold values of asks for `confirm_value_loss` (BR-F21-02), see F21.3 part 3.
- *Starters:* `page_type.install_starter` creates the §9.1 starter templates.
  - Names of the types, attributes and values are F26 messages (`content.starter.*`), rendered in the request language with English as fallback. The merchant renames them freely afterwards.
  - Their attributes are created through F06 `attribute.create` with `attribute_type = page_type`. An existing `page_type` attribute with the slug is reused; one of another attribute type is a conflict, so that template is skipped.
  - `blog_post` installs `author` first and references it (`reference_type_ids`, AC-F21-01).
  - A template whose page type slug exists is skipped and reported (`skipped[]` with `reason: exists`).
  - Role maps: `blog_post` maps author, image, tags, category and reading time. `store_location` maps the address, geo, telephone and opening-hours roles.
- *Dashboard:* the Content models list has the Attributes column and **Install starter models** (§12.1): a modal with a checkbox card per template; templates whose slug exists show "Installed". Skipped templates are reported in toasts. The button needs `page_types:write` and `attributes:write`.

**F21.4 as built, MVP part (phase 1B).** SEO settings, URL patterns and title templates:
- *Table:* `seo_settings` with every §5.9 column; the row is written on the first update and the column defaults apply until then.
- *Operations:* `seo_settings.get` (`GET /seo-settings`), `seo_settings.update` (`PATCH /seo-settings`, `expected_version`) and `seo_settings.preview_title` (`POST /seo-settings/preview-title`). They expose the fields this slice uses:
  - `url_patterns`, `locale_url_strategy` (`none` or `path_prefix`), `prefix_default_locale`;
  - `title_templates`, `description_templates`, `apply_template_to_custom_titles`, `default_meta_description`, `default_og_image_asset_id`;
  - `twitter_site`, `facebook_app_id`, `verification_tags`;
  - `organization`, `website_search_action`, `breadcrumbs`, `structured_data_enabled` (F21.8).
  - The other columns keep their defaults until their slices: robots text and sitemap config (F21.9), trailing slash, lowercase paths, deleted-entity redirects (exposed with F21.6 part 3), hreflang groups and the primary-channel canonical, the audit (F21.10).
- *Updates:* jsonb fields are replaced per top-level key. The event is `seo_settings.updated`; every update is audited.
- *Validation of URL patterns:*
  - A pattern starts with `/` and holds at least one variable. MVP variables: product `{slug}`, `{id}`; category `{slug}`, `{path}`, `{id}`; collection and brand `{slug}`, `{id}`. Others are `TEMPLATE_VARIABLE_UNKNOWN`.
  - `home` stays `/`. `page` stays `/{page_type.url_prefix}/{slug}`, because page paths come from their types' URL prefixes. A change to either is `INVALID`.
  - Two entity patterns whose literal part before the first variable is equal are `URL_PATTERN_AMBIGUOUS`. So is a pattern whose literal part is only `/`.
  - Changing a product, category, collection or brand pattern needs `confirm_url_change: true`, else `CONFIRMATION_REQUIRED`. The redirect rule from the old pattern comes with F21.6, so `redirect_job_id` is never returned yet.
- *Validation of templates:*
  - Keys are the entity types, `home` and `page_type:<slug>`. Values are `{default?, <locale>…}`, each at most 255 characters.
  - Variables are checked per key (§8.5). An unknown one is `TEMPLATE_VARIABLE_UNKNOWN` with the key and the variable.
  - `{attribute:<slug>}` is accepted for product and page. It renders the product attribute's display value; for a page the first value of the page's attribute.
  - `{tagline}` renders empty, because F05 has no tagline (§17 question 5).
- *Entity URLs:* `url_patterns` replace the §8.3.1 defaults wherever F21 builds a storefront URL (menus, redirects, sitemaps, `seo.meta`). The channel's F05 URL templates still win for product, category and collection.
  - `locale_url_strategy` `none` drops the locale prefix. `prefix_default_locale` prefixes the default locale too.
  - Redirects are still stored against the default form; a pattern's literal prefix maps back to the default prefix like an F05 template does.
- *`preview_title`:* takes `entity {type, id}`, `channel` and `locale`, and optionally a `template`. It returns the title and description of §8.5 for that entity, read through its owner's Storefront operation, and the title length.
- *Dashboard:* Settings › SEO (`/settings/seo`) has the tabs General, URL structure, Titles & descriptions and Structured data (§12.8 tabs 1–3 and 7, without the entity picker of the live preview: the preview shows an example entity). Robots, sitemaps and international wait for their slices. F21.9 adds the Robots.txt and Sitemaps tabs and F21.6 the automatic-redirects toggle (see their notes).

**F21.8 as built, MVP part (phase 1B).** SEO meta and structured data:
- *Operation:* Storefront `storefront_seo.meta` (`GET /seo/meta`, the §9.6 `seo.meta`). It takes `type` (`home`, `product`, `category`, `collection`, `brand` or `page`) and, except for home, the `id` or `slug`; resolving a `path` waits for F21.6 route resolution.
- *Entities:* read through their owners' Storefront operations (03 C-24 b) and pages through F21's own visibility. An entity that is not visible in the channel is `NOT_FOUND`.
- *Title and description (§8.5):*
  - A product's storefront `seo.title` that differs from its name counts as a custom title. Categories, collections, brands and pages report theirs directly.
  - The description is the entity's own SEO description; when it is empty, the channel's description template for the type and locale (§8.5); without a template, the plaintext of the description or content, cut to 160 characters; then `default_meta_description`.
- *Canonical, robots and alternates:*
  - Canonical: the entity's own canonical URL, else its URL in the channel (strategy `self`).
  - Robots: `noindex, nofollow` for a `noindex` entity or outside production, else `index, follow, max-image-preview:large`.
  - Alternates: the channel's locales plus `x-default` (the default locale), strategy `channel_locales`. Each locale gets the entity's own URL in that locale (its translated slug or slug path: products, categories, collections, brands are read again per locale); a locale where the entity is not visible is left out, and with fewer than two left there are no alternates (§8.6.4). Pages and home localize one path.
- *Open Graph and Twitter:*
  - `og.type` is `product`, `article` (page types with an article structured data type) or `website`.
  - `og.image` is the first product image, else the category or collection background, else `default_og_image_asset_id`, given as `{asset_id, url}`.
  - Twitter: card `summary_large_image` with `twitter_site`.
- *JSON-LD (§8.8.2), per `structured_data_enabled`:*
  - Home: `Organization` (or `OnlineStore`) from `organization` with the logo URL, and `WebSite` with its `SearchAction`. The verification tags are returned only for home.
  - Product: `Product` with name, description, images (up to 10), sku, gtin, brand and `offers`. Offers are an `Offer` for a single variant or an `AggregateOffer` with the channel currency, the price and the availability from the variant's stock. `aggregateRating` comes from the product's rating when it has at least one review (AC-F21-24).
  - Category: `CollectionPage` and the category's `BreadcrumbList` (F08 breadcrumbs).
  - Collection: `CollectionPage`. Brand: `Brand` with the logo.
  - Page: the page type's `structured_data_type`, with `headline`, `datePublished` and `dateModified` for articles. `FAQPage` has the question and answer of every `faq` block of the content (AC-F21-25). A page with parents gets a `BreadcrumbList`.
- *Deferred:*
  - `ProductGroup` with `hasVariant`, product breadcrumbs (F07 exposes no primary category), reviews in the JSON-LD, `shippingDetails`, `hasMerchantReturnPolicy`.
  - The `ItemList` of category and collection pages.
  - `HowTo`.
  - `hreflang_groups`, the hosted XML.

**F21.7 as built, MVP part (phase 1B).** Menus without F21.4:
- *Tables:* `menu`, `menu_item`, `menu_item_translation` with every §5.5–5.7 column and the one-target CHECK; target columns reference their owners' tables with `ON DELETE CASCADE`, so a deleted target removes its items (BR-F21-41 events-based cleanup and the `menu.updated` it emits wait for the full slice).
- *Admin:* `menu.create` (with `items`), `menu.update`, `menu.get` (tree with hidden items and translations; `target {type, id}`), `menu.list`, `menu.delete`, `menu.replace_tree` (ids kept, new items created, missing ones deleted after the upserts so kept children of removed parents survive), `menu_item.translate`. BR-F21-30 (depth, 500 items as `TOO_MANY_ITEMS`, 50 menus), BR-F21-31 (`URL_SCHEME_FORBIDDEN`; other malformed URLs `INVALID_FORMAT`), a missing target is `NOT_FOUND` (foreign key). Deferred: `menu_item.create/update/delete/move`, `menu.duplicate`, the 2 s coalescing of `menu.updated`, the `menu_item.translation.updated` event, admin target status per channel.
- *Storefront:* `storefront_menu.get` (`GET /menu?slug=`) applies BR-F21-32 at request time. Linked targets are checked through their owners' Storefront operations (categories, collections, brands, products; the same reader as F27 layouts, 03 C-24 b), pages through F21's own visibility. URLs follow the §8.3.1 default patterns (`/c/{path}`, `/products/{slug}`, `/collections/{slug}`, `/brands/{slug}`, page paths) until F21.4 stores `url_patterns`; a target that is not visible keeps its label without URL when `hide_unavailable_targets` is false.
- *Dashboard:* Menus list (`/menus`) and a menu editor (`/menus/$menuId`) with an indented item list (move, indent within `max_depth`, outdent, remove, add), entity pickers per link type, saved with `menu.update` then `menu.replace_tree`. Drag and drop, preview, translations and per-item channels/schedule wait for F21.13.

**F21.5 as built, MVP part (phase 1B).** Redirects without F21.4 settings and without the hit pipeline:
- *Table:* `url_redirect` with every §5.8 column, the CHECKs and indexes; `import_job_id` gets its F23 foreign key with F23.
- *Engine (§8.4):* normalization (§8.4.1; absolute URLs are refused as `INVALID_FORMAT`, the storefront host list comes with F21.4), patterns with `*`/`:name` (`PATTERN_INVALID`), reserved sources (`SOURCE_RESERVED`), forward and backward chain collapse over exact path redirects of the same scope, loops to the own source (`REDIRECT_LOOP`, also for an entity whose path is the source), unique enabled exact sources (`UNIQUE`). Lookup order: forced exact, exact, pattern (priority, longest literal), prefix (longest source), each with and without a locale prefix; entity targets resolve to their current default-pattern path, a target not visible in the channel to home with 302; a target equal to the requested path is no redirect.
- *Operations:* `url_redirect.create/update/get/list/delete`, `url_redirect.test` (rules only, trace of steps; live entities with F21.6) and Storefront `storefront_redirect.lookup` (`GET /redirect?path=`, §9.6). Deferred: bulk operations, import/export (F23), `purge_unused`, hit counting (`hit_count` stays 0), expiry job, `LIMIT_EXCEEDED`, BR-F21-45 retargeting, BR-F21-47 origin check for external targets, route cache.
- *F08 port:* F21 implements the categories `RedirectService` (BR-F08-12, BR-F21-44): a moved or renamed visible category gets an exact 301 entity redirect from each old path (origin `auto_path_change`/`auto_slug_change`, updated instead of duplicated), the new path is reclaimed first (BR-F21-43); a deleted category redirects to the category the merchant picked for its products (`reassign_to`), else per `deleted_entity_behavior.category` (F21.6 part 3; a manual or imported rule on the path stays). Category paths use the F08 route prefix `/c/` (§8.3.1 default corrected to `/c/{path}`; `c` is a reserved root segment for pages).
- *Dashboard:* `/marketing/seo` lists redirects (§12.7 columns without channel, locale and last hit; filters match type and origin) with a create/edit dialog (match type, source, target type with path, URL or entity picker, status code, query and suffix preservation, forced, enabled, note, delete) and the Test URL modal with the trace. Tabs for SEO audit and settings, bulk actions, import and the clean-up modal wait for F21.14.

**F21.9 as built, MVP part (phase 1B).** Sitemaps and robots.txt without `seo_settings` (F21.4) and without generation caching:
- *Storefront:* `storefront_sitemap.index` (`GET /sitemap`), `storefront_sitemap.entries` (`GET /sitemap/entries?type=&page=`) and `storefront_seo.robots_txt` (`GET /robots`, `{text}`), the §9.6 `sitemap.index`, `sitemap.entries` and `seo.robots_txt`. Types: product, category, collection, brand, page and `custom` (the home page). The §8.6.1 defaults apply (10 000 URLs per file, priorities and change frequencies); locales are the channel's, with the path-prefix strategy (default locale without prefix); `loc` is absolute when the channel has `storefront_base_url`, else the path. Entities come from their owners' Storefront lists (`storefront_product.list`, `storefront_category.tree`, `storefront_collection.list`, `storefront_brand.list`, 03 C-24 b) ordered by id; pages are the visible ones of routable page types with `include_in_sitemap`, without `noindex`. `lastmod` is the product or page `updated_at` (null for the rest until owners expose it). BR-F21-50: empty index and entries and `Disallow: /` outside production.
- *Entity URLs until F21.4 `url_patterns`:* menus, redirects and sitemaps render product, category and collection URLs through the channel's F05 URL templates (`effective_url_templates`, read with `channel.get`), else the §8.3.1 defaults; the path-prefix locale strategy applies to defaults and to templates without `{locale}` / `{locale_short}`. Redirect rules, automatic ones included, are stored against the default form (`/c/{path}`); `storefront_redirect.lookup` first matches the requested path as given, then its default form (`/kategorija/a` → `/c/a` for a channel with `{base_url}/kategorija/{category_path}`), and entity targets answer in the channel's form (`/sr/kategorija/a`).
- *Deferred:* hosted XML (the storefront renders XML from `entries`, US-F21-32; a hand-written route would bypass the operation registry), `sitemap_config` with exclusions and custom URLs, alternates and images, cached files with the 15-minute generation bump and `sitemap.updated`, robots text per channel and its validation, the dashboard.

**F21.5 as built, part 2 (hit counting).** A `storefront_redirect.lookup` that answers with a redirect increments `hit_count` and sets `last_hit_at` of the matched rule in the same request (one `UPDATE`, no queue). Lookups the storefront serves from its own cache are not counted, so the count is a floor; `url_redirect.test` never counts. `url_redirect.list` filters `hit_count` (eq, gt, gte, lt, lte, between) and `last_hit_at` (gt, gte, lt, lte, between, is_null), and the dashboard list shows a Last hit column with both filters. *`url_redirect.purge_unused`* deletes the redirects without a hit for `no_hits_days` that are also older than that and unchanged since: `dry_run` answers `{count, sample[20]}`, a call deletes at most 500 (`deleted`) with an event and an audit entry each, instead of a job. **Clean up** in the dashboard shows the count for 90, 180 or 365 days and deletes them.

**F21.6 as built, part 1 (automatic redirects on slug change).** §17 question 4 is decided for events: F21 reacts to its owners' events and F07/F08 handlers stay unchanged (BR-F07-20's synchronous call is replaced by the consumer; a window of a few seconds where the old URL 404s is accepted).
- *Consumer:* `url_redirect_auto` in apps/worker (F04 §9.9.3 catalog) handles `product.updated`, `collection.updated` and `brand.updated` whose `changes.slug` is `[old, new]`. Categories keep the synchronous F08 `RedirectService` port (F21.5 note).
- *Product delete (AC-F21-17, BR-F21-45):* the same consumer handles `product.deleted` of a product that was public (`first_published_at` set or `status` active): `/products/{slug}` gets an exact `auto_delete` rule per `deleted_entity_behavior.product` (`redirect_parent` → 301 to the primary category, home when it has none; `redirect_home` → 301 home; `gone` → 410; `none` → nothing), a manual or imported rule on that path stays, and enabled redirects targeting the product are re-targeted the same way (`none`: disabled with `target_deleted`). `product.restored` disables the product's `auto_delete` rules (`reclaimed`); redirects re-targeted at deletion stay where they point. The other entities follow in part 3.
- *Conditions (BR-F21-44):* `seo_settings.auto_redirect_on_slug_change` (default true) and an entity that is or was public: a product with `first_published_at` or status `active`, a collection with a published channel listing, a visible brand.
- *Writes,* all on the default URL form (`/products/{slug}`, `/collections/{slug}`, `/brands/{slug}`; the lookup maps channel templates to it):
  - enabled, non-forced exact redirects whose source is the new path are disabled with `reclaimed` (BR-F21-43);
  - path redirects whose target is the old path now target the entity (chain collapse, BR-F21-42);
  - an exact 301 from the old path to the entity, origin `auto_slug_change` with `origin_entity`; an existing automatic rule for that source is updated, a manual or imported one is left as the merchant set it.
  - Each written row emits `url_redirect.created` or `url_redirect.updated` (actor `system`).
- *Dashboard:* Settings › SEO › URL structure has the toggle "Redirect old URLs when an address changes".
- *Deferred:* localized slugs of products, collections and brands (§17 question 2).

**F21.6 as built, part 3 (deleted entities, pages, URL patterns).**
- *Settings:* `seo_settings.get/update` expose `deleted_entity_behavior` (`redirect_parent`, `redirect_home`, `gone`, `none` per product, category, collection, brand and page), merged per key over the §5.9 defaults. Settings › SEO › URL structure has one select per kind.
- *Deleted categories (BR-F21-45):* the exact rules come from the F08 port (F21.5 note) for the default and localized paths: to the category picked for its products, else per behavior with the parent category (home without one). `create_redirects: false` writes none. The consumer `url_redirect_auto` handles `category.deleted` only to re-target rules that pointed at the category; the parent is the closest ancestor that still exists.
- *Deleted collections and brands:* the same consumer writes the rule for `/collections/{slug}` and `/brands/{slug}` of a public one and re-targets rules at it. They have no parent, so `redirect_parent` leads home. `brand.deleted` carries `merged_into_id`: a merged brand always leads to the brand it was merged into.
- *Pages:* F21 owns them, so their rules are written in the transaction of the change, for the default path and each published translation whose path differs (rule with that locale). Only pages with `first_published_at` count (BR-F21-44).
  - Slug, parent or translated slug: exact 301 to the page, also for the pages under it when URLs are nested. Turning `nested_urls` on or off does the same for every page of the type.
  - Trash: per `deleted_entity_behavior.page`; `redirect_parent` is the parent page, home without a published one. Rules at the page are re-targeted. Publishing a page takes its paths back (BR-F21-43), also after a restore.
  - `url_prefix` of a type: one `prefix` rule per changed prefix (BR-F21-04), and the automatic rule from the new prefix is disabled when the type moves back. A type that had no prefix gets one exact rule per page.
  - A type that stops being routable, or is deleted with its pages: each page as deleted, without a parent; rules at pages that only lost their URL stay. Routable again takes the paths back.
  - An automatic rule never replaces a manual or imported one on the same path.
- *URL patterns (BR-F21-53):* on `seo_settings.updated` with `url_patterns` the consumer writes, per changed kind, one `pattern` rule (`/products/:slug` → `/p/:slug`, category paths with `*` → `$1`), origin `auto_path_change`. Rules of earlier changes get the newest target, and the rule whose source is the new pattern is disabled (`reclaimed`).
  - One rule cannot express a new pattern with a value the old one lacks, with `{id}` (rules ignore case, public ids do not), or a variable directly followed by a letter, digit, `_` or another variable. Then each public entity gets an exact entity rule, inserted in batches of 1 000 without one event per row; an existing rule on the path stays. More than 100 000 entities refuse the settings change with `PLAN_LIMIT_EXCEEDED`.
  - `confirm_url_change` is asked for in both cases. `auto_redirect_on_slug_change: false` turns these rules and those of renamed pages off.
  - The rules of a pattern change match only the URL as requested, not its default form (`urls.canonical`), so a channel with its own F05 template is not sent to the pattern.

**F21.9 as built, part 2 (settings).** `seo_settings.get/update` expose `robots_txt`, `sitemap_config` and `auto_redirect_on_slug_change`; `robots_txt` and `sitemap_config` are replaced as a whole on update.
- *`robots_txt`:* keys `default` or a channel slug, each ≤ 32 768 characters (BR-F21-55 size). `storefront_seo.robots_txt` renders the channel's text, else `default`, else the §8.7 template; `{sitemap_index_url}` and `{storefront_url}` are substituted, and a `Sitemap:` line is added when missing while sitemaps are on (the template drops its own when they are off). BR-F21-50 still wins outside production. Unknown directives are warnings shown in the dashboard only.
- *`sitemap_config`:* `{default, channels{slug}}`, each level with optional `enabled`, `max_urls_per_file` (1–50 000), `entity_types{product|category|collection|brand|page|home: {enabled, priority 0–1, changefreq}}`, `custom_urls[≤1000]{path, priority, changefreq}` and `exclude_paths[≤200]` (globs with `*`). The channel level overrides `default` key by key, and both override the §8.6.1 defaults. Applied by `storefront_sitemap.index` and `storefront_sitemap.entries`:
  - sitemaps off: empty index and entries;
  - a type off: no files of that type; `home` off removes the home page from the `custom` file, custom URLs stay;
  - custom URLs come after the home page in the `custom` file, with their own priority and frequency;
  - exclusions match the default-locale path (channel templates applied, no locale prefix).
- *Dashboard:* Settings › SEO › Robots.txt edits the `default` text; Settings › SEO › Sitemaps edits the `default` level (on/off, URLs per file, per type on/off, priority and frequency, extra URLs one path per line, exclusions). With two channels or more, a channel can be chosen on both tabs: it shows what applies there and stores only what differs, so the channel keeps following the `default` level in the rest. The rest is in part 3.

**F21.9 as built, part 3 (what a file lists and says).**
- *`sitemap_config` level:* also `entity_types.page.page_type_ids` (`ptp_…`; null or left out is every page type), `exclude_out_of_stock` (default false), `include_images` and `include_alternates` (default true). They inherit like the other keys.
- *BR-F21-51:* an entity with `noindex`, or whose `canonical_url` is neither its own URL nor its own path, is left out. For products and categories the values come from the optional `noindex` and `canonical_url` of `storefront_product.list` and `storefront_category.tree` (F07, F08), present only when set.
- *`exclude_out_of_stock`:* a product stays while at least one of its variants can be bought in the channel by the F10 rules (tracking, backorders, warehouses of the channel), asked in batches of 500 products. The `in_stock` filter of the product list alone does not look at stock levels.
- *Images:* `images[{loc, title}]`, one per entry: the main picture of a product, the background picture of a collection, the `og_image` of a page. A path without a host gets the channel's `storefront_base_url`.
- *Languages (§8.6.4):* `alternates[{hreflang, href}]` holds the entity's URL in each locale it is listed in, with its translated slug, and `x-default` for the default locale; empty with one locale.
- *Freshness (§8.6.2):* the entity lists are held in the memory of the API process for 15 minutes (`SITEMAP_CACHE_SECONDS`, 0 turns it off; at most 300 000 entries), so an index and its files read the catalog once. A change of the settings applies at once, a change of an entity within 15 minutes. This replaces cached gzip files with a generation number.
- *Dashboard:* Settings › SEO › Sitemaps has the switches Leave out sold-out products, Include pictures and Include languages, and the kinds of pages as checkboxes, for all channels or for one.
- *Not built, on purpose:* hosted XML (the storefront renders it, see the MVP part) and the event `sitemap.updated` (nothing is generated ahead, so there is no moment to announce).

**F21.14 as built, part 1 (redirect import and bulk actions, go-live).** The old shop's URLs move over before F23 exists:
- *Operations:* `url_redirect.bulk_create` (`POST /url-redirect/bulk-create`, ≤ 100 items with the `url_redirect.create` fields, `on_conflict: skip | update | error` (default `error`), `origin: manual | import`) answers per item `{index, status: created | updated | skipped | failed, redirect_id, error {code, field, message}}`; each item runs in its own savepoint with the §8.4.4 rules, and a conflict is an enabled exact redirect of the same normalized source, channel and locale. `url_redirect.bulk_delete`, `bulk_enable` and `bulk_disable` take `ids[≤100]` and answer `{done, errors[{id, code, message}]}`; enabling re-checks uniqueness and loops as `url_redirect.update` does, disabling sets `disabled_reason = manual`. The §9.4 `filter` form (→ F23 bulk job) waits for F23.
- *Dashboard (§12.7):* the redirects list gets the bulk actions Enable, Disable and Delete, and **Import CSV** opens a dialog instead of the F23 wizard: the file (UTF-8, comma or semicolon, header row) has the columns `source` and `target`, optional `status` (301 default; 410 needs an empty target) and `match` (exact default, prefix, pattern). A target starting with `/` is a path, `http(s)://` an external URL. The dialog previews the rows with the ones it cannot read, asks whether existing sources are skipped or updated, sends the rows in batches of 100 with `origin = import`, and lists the refused rows with their reason. **Export** downloads every redirect of the environment as a CSV in the same columns (an entity target as `entity:type:id`, which the import does not read back). F23 import jobs, `import_job_id`, the clean-up modal and the change of status code in bulk come with F23 and the rest of F21.14.

**F21.6 as built, part 2 (route resolution).** `storefront_route.resolve` (`GET /route?path=&channel=&locale=`, Storefront, no MCP tool) gives a storefront catch-all route one answer `{type: entity | redirect | gone | not_found, status, entity {type, id, slug}, locale, canonical_path, location, redirect_id}`, in the §8.4.3 order:
- forced redirects first (`url_redirect.lookup` steps restricted to `is_forced`);
- the locale prefix of the path-prefix strategy sets the locale; `/` is `home`;
- the entity forms of the channel: an F05 URL template, else the `url_patterns` of the settings, ending in `{slug}` (`{path}` for categories) and without `{locale}`; the literal prefixes are tried longest first and the entity is read through its owner's Storefront read (`product`, `category` by `slug_path`, `collection`, `brand`), so only entities visible in the channel answer; then pages of a routable type by their path in the locale (a translated slug of another locale answers too);
- an entity requested at another path than its canonical one in the locale is a `redirect` (301) to that path, with the query kept;
- then the other redirect rules (exact, pattern, prefix, also in the channel's default URL form); 410 is `gone`; a matched rule counts a hit as `storefront_redirect.lookup` does;
- else `not_found` (404).
With a `preview_token` (F21.3 part 2) the page it was made for answers at its own path, after the live entities and before the redirect rules.

**F21.6 as built, part 4 (export for edge platforms).**
- *`url_redirect.export_edge`* (`GET /url-redirect/export-edge?format=&channel=`, Admin, `seo:read` and `exports:run`) takes the place of the Storefront `redirect.export_edge`: a publishable key is public, and the list of redirects is not. A build step reads it with a secret or restricted key (§17 question 6). It answers `{filename, content_type, rules, truncated, skipped [{id, source_path, reason}], content}`.
- *Rules:* those that apply in the channel now, in the order of the lookup. Entity targets are their current paths (home with 302 when not visible). With the path-prefix strategy each rule is written once per language prefix. A category, product, collection or brand path is written in its default form and in the channel's own form. A rule that leads to its own source is left out.
- *Formats:* `json` (everything, for own middleware); `nginx` (maps on the raw request path, and the conditions for the server block as comments); `netlify` (`_redirects`: 308 and 307 become 301 and 302); `vercel` (`vercel.json`, at most 2 048 rules). The others hold 10 000, forced and exact rules first. `skipped` names what a platform cannot express: `query` (rules that match the query, except json), `gone` (410 on Netlify and Vercel), `pattern` (Netlify, other than whole segments and one `*` at the end).
- *Differences from the lookup:* the platform answers before the shop, so prefix and pattern rules win over live pages; hits are not counted.
- *Dashboard:* **Export** opens a dialog with the file (CSV or a platform) and the channel.
- *No in-memory route cache (§8.4.3), decided:* with 50 000 exact and 100 pattern rules a lookup takes about 25 ms over HTTP in the test environment (p95 30 ms, above the 20 ms goal), and trying every pattern adds only about 2 ms of it. A cache of the rules would save little and could answer with an old address. The storefront caches answers itself.

**F21.11 as built, part 1 (HTML and assets).** `storefront_page.get` takes `content_format: json | html` and `expand_assets`. `html` adds `content_html`: the stored document rendered by the F21.1 renderer, entity links resolved to their storefront paths in the channel and locale (an entity not visible there is a `data-broken` link, BR-F21-22). `expand_assets` adds `assets`: the public assets the content uses, as F09 `PublicAsset` (private, trashed and blocked ones are left out). Both fields are absent without the flags; a page without content has no `content_html`. Not built: `resolve_links` as a separate flag (the HTML always resolves them; JSON keeps `entity:` hrefs), `content_format` on `page.list`, see part 2 for filters and `page_type.get`.

**F21.11 as built, part 2 (attribute values).**

- `storefront_page.get` and `.list` return `attributes` (the F06 storefront shape, without attributes hidden from the storefront and without references the channel does not show) and `page_type.roles`: role (§5.1.1) → attribute slug, so a storefront finds the cover image or the author without knowing the slugs of the merchant.
- `storefront_page.list` takes `filter` (an object, or its JSON text in the query): `attributes: [{slug, values}]`, `published_at: {gte, lte}` and `parent`. An attribute that is not filterable on the page type is `INVALID` with reason `not_filterable`.
- `storefront_page_type.get` (`GET /page-type?slug=`) returns the page type with its filterable attributes and the values that pages visible in the channel hold, with counts.

**F21.8 as built, part 2 (role attributes).** `storefront_seo.meta` of a page uses the roles of its type (§5.1.1):

- `image` (else the first of `photos`) is the image of the JSON-LD and of Open Graph when the page has no `og_image` of its own; `asset_id` is then `null`.
- Articles: `author` (a `Person` with the title of the referenced page, and its URL when that page has one), `datePublished` and `dateModified` (the roles win over the page dates), `keywords` from `tags`, `articleSection` from `category`, `timeRequired` from `reading_time`.
- `LocalBusiness` and `Store`: `address` (`PostalAddress`), `geo`, `telephone`, `openingHours` (split on new lines, commas and semicolons).
- `Person`: `jobTitle` and `description` (`bio`).

### F21.10 as built, part 1 (SEO audit, MVP)

- Tables `seo_audit_run` (`sar`) and `seo_audit_issue` (`sai`) as §5.10–5.11 (migration 0108); the prefixes were already in the entity registry. Extra column `details_hash` (md5 of `details`): an ignored issue found again stays ignored while the hash matches and re-opens when it changes (AC-F21-27). `ignored_by` is stored as `ignored_by_type` / `ignored_by_id`.
- `seo_audit.run` runs **synchronously** inside the request and answers the finished run; `CONFLICT` while another run started in the last 15 minutes is still `running`. Trigger is `manual`; `schedule` and `api` come with the scheduler. The last 30 runs are kept (runs still referenced by an issue stay).
- Entities: published, not deleted pages of routable page types (own tables), visible categories (`effective_visibility`), all collections and visible brands, read through `category.list`, `collection.list`, `brand.list` (C-27, never their tables); URL redirects; SEO settings. Products, variants, menu items and assets are not audited yet.
- Checks built (no channel or locale yet; effective title and description from `titleOf` with the `default` template entry and the organization name as `{store_name}`): `MISSING_SEO_TITLE`, `MISSING_META_DESCRIPTION`, `TITLE_TOO_LONG/SHORT`, `DESCRIPTION_TOO_LONG/SHORT`, `DUPLICATE_TITLE/DESCRIPTION` (detail key = hash of the sorted ids), `THIN_CONTENT`, `SLUG_TOO_LONG`, `CONTENT_H1_PRESENT` (pages and descriptions), `BROKEN_INTERNAL_LINK` (entity links of page content to a trashed page or a missing product, category, collection or brand; `details.block_id`), `REDIRECT_TARGET_NOT_FOUND` (path target is the source of another enabled exact redirect, or the target entity is gone), `REDIRECT_UNUSED`, `MISSING_ORGANIZATION_DATA`. Thresholds are the §8.9.1 defaults; `audit_config.disabled_checks` is honoured. Score as §8.9.3.
- `seo_audit.issues` lists open issues unless the filter names `status`; filters `code`, `severity`, `status`, `entity_type`; sort `severity` (error first), `code`, `last_seen_at`; `search` on the entity label. `group_by` is not built.
- `seo_audit.ignore` / `seo_audit.unignore` (`issue_ids` ≤ 500, `reason`) answer `{ count }`.
- Not built here: export, schedule, products and menus, checks per channel and language; see part 2.
- Dashboard (F21.14): *Marketing → SEO → Audit* (`/marketing/seo/audit`, linked from the redirects list): score, errors, warnings, notices and entities checked of the last run, *Run audit* (`seo:write`), and the issue list with filters (code, severity, status, entity type), a link to each entity and bulk *Ignore* / *Re-open*.

### F21.10 as built, part 2 (products, menus, channels and languages, nightly run, export)

- *Entities:* published products come through a port F07 implements (`products/seo-links.ts`); menu items are read from F21's own tables. Each item carries the active channels it is visible in. Variants and assets are not entities of an issue: a missing alt text is reported on the item that shows the image.
- *Links and menus:* `LINK_TO_UNPUBLISHED` and `MENU_ITEM_UNPUBLISHED_TARGET` have one issue per channel where the source is visible and the target is not, and a single one without a channel when the target is visible nowhere. A menu item without its target is `BROKEN_INTERNAL_LINK`. `NOINDEX_IN_MENU` looks at the target's `noindex`. Hidden menu items and `url` links are skipped.
- *Images and video:* `MISSING_ALT_TEXT` is one issue per item with `details {count, assets (≤ 20)}`; an empty alt text (decorative image) is not missing. `OG_IMAGE_TOO_SMALL` and `EXTERNAL_VIDEO_UNAVAILABLE` use the F09 dimensions and `external_status`.
- *Translations:* `MISSING_TRANSLATION` (`details.fields`: `name`, and `seo_title` / `seo_description` where the source has its own) and `OUTDATED_TRANSLATION`, one issue per language of the channels the item is visible in.
- *`CANONICAL_INVALID`:* an absolute canonical URL on a host that is none of the channels' storefront addresses. Canonical paths are not checked.
- *`ROBOTS_BLOCKS_SITEMAP_URLS`:* production only, one issue per channel with `{count, rules, paths (≤ 5)}`, from the `User-agent: *` rules and the channel's sitemap settings.
- *Settings:* `seo_settings.get/update` expose `audit_config {schedule {enabled, time}, thresholds, disabled_checks}`, replaced as a whole; what is left out takes the §8.9.1 default.
- *Nightly run:* the worker job `content.seo_audit` ticks every 15 minutes; an active environment is audited once a day, at the first tick after `schedule.time` (default 03:00) in the store's timezone, with the trigger `schedule`.
- *Event:* every completed run emits `seo.audit_completed {run_id, summary}`.
- *Export:* `seo_audit.export` (GET `/seo-audit/export`, `seo:read` + `exports:run`) takes the filter and search of the list and answers the CSV in the response, at most 10 000 rows, until F23 has export jobs.
- `seo.fix_issues` (F21.15) covers products too and takes its lengths from the settings.
- *Dashboard:* the audit list shows the channel or language of an issue and links to products and menus; *Export* downloads the CSV, *Settings* (dialog, `seo:write`) sets the nightly run, its time and the checks. Thresholds are set through the API.
- The rest is in part 3.

### F21.10 as built, part 3 (addresses, references, groups, part of the store)

- *Addresses:* links in content, menu items of type `url`, canonical URLs and the path targets of exact redirects are asked of the route resolution (§8.4.3) in each channel the item is shown in, without counting a redirect hit; an address on a channel's own host counts as a path. One issue when it opens nothing in all of them, else one per channel. `details.reason` is `not_found` or `gone`; codes `BROKEN_INTERNAL_LINK`, `CANONICAL_INVALID` and `REDIRECT_TARGET_NOT_FOUND`.
  - `not_found` is a **warning** (§8.9.2 says error): the backend does not know the pages a storefront serves itself, such as the cart or the account. `gone` (410) is an error.
  - Taken as open: the home page, the list of a page type (`/blog`), the extra URLs of the sitemap settings, the reserved roots (BR-F21-46) and files (`/catalog.pdf`). At most 2 000 different addresses per run.
- *`REFERENCE_TO_UNPUBLISHED`:* reference attributes of published products and pages (F06 `references` of the assignment service) whose product, category, collection, brand or page is not visible where the owner is; `details {attribute, target}`. References to variants are not checked.
- *`scope` of a run:* `entity_types`, `checks`, `channels`, `locales`; what is left out means all, and an issue without a channel or language belongs to every channel and language. Issues outside the scope are neither written nor resolved. The run answers its `scope` (null for the whole store), and its score covers only the scope.
- *`seo_audit.issues`:* `group_by: code` answers `groups [{code, severity, count}]` with the filter and search of the list, and no items. Filters also take `channel_id` and `locale`.
- *Dashboard:* the open issues by type, with their counts, above the list (a click filters it); *Check a part* runs the audit for the chosen kinds of items and a channel. The score shown is that of the last run of the whole store.

### F21.15 as built, part 1 (MCP composites)

- `redirects.from_csv_text` (POST `/redirects/from-csv-text`, `seo:write`): the CSV of the admin import (now in `@commerce/contracts` `parseRedirectCsv`, shared with the dashboard), at most 1 000 rows; answers `{ rows, problems[{line, reason}], results[{line, status, redirect_id, error}] }`; `dry_run` only parses; each row is created as `url_redirect.bulk_create` would (origin `import`, `on_conflict`).
- `content.draft_page` (POST `/content/draft-page`, `pages:write`): creates a **draft** page from a Markdown outline (`##`–`######` headers, paragraphs, `---`, `![alt](ast_…)` images, `>` quotes, nested `-`/`1.` lists; inline `**bold**`, `*italic*`, `` `code` ``, links) through `page.create`.
- `content.route_debug` (POST `/content/route-debug`, `seo:read`): takes a full URL or a path and answers `{ path, redirect_test, route }`: the steps of `url_redirect.test` and the storefront route resolution (`storefront_route.resolve`) in the channel, without counting a redirect hit. `channel_id` is needed when the store has more than one active channel.
- `seo.fix_issues` (POST `/seo/fix-issues`, `seo:read`): without `apply`, lists the open title and description issues of the last audit (pages, categories, collections, brands; codes `MISSING_SEO_TITLE`, `TITLE_TOO_LONG/SHORT`, `MISSING_META_DESCRIPTION`, `DESCRIPTION_TOO_LONG/SHORT`, at most `limit` ≤ 50) as proposals `{ issue_id, code, entity, field, current, min, max }`. With `apply: true` and `fixes[{issue_id, value}]` (≤ 50) it checks each text against the §8.9.1 limits (`invalid`), the caller's write permission for the entity (`pages:write`, `categories:write`, `collections:write`, `brands:write`; `failed` with `PERMISSION_DENIED`) and writes `seo_title` or `seo_description` through the entity's own update operation (`applied`); an issue that is not open is `skipped`. The issue closes on the next audit run. Alt texts are not fixed yet (no alt check).

---

## 17. Open questions

1. ~~**NEW tables:** `seo_audit_run` (`sar`) and `seo_audit_issue` (`sai`) are not in the registry — request addition.~~ Resolved: both are in 02 (F21.10).
2. **Translated slugs** for products/categories/collections/brands: this spec supports localized slugs for pages (`page_translation.slug`). Proposal: F07/F08 add `slug` to `product_translation`, `category_translation`, `collection_translation`, `brand_translation` (unique per env+locale) so URL patterns render localized paths; F21 already handles them generically.
3. **Page channel visibility** is modelled as `channel_visibility` + `channel_ids uuid[]` on `page` (no `page_channel_listing` table) — acceptable deviation from 01 §14 given pages have no per-channel publish dates? Alternative: add `page_channel_listing` (NEW).
4. *(Decided with F21.6: events, see "F21.6 as built, part 1".)* **Ordering of slug-change redirects:** F21 creates auto redirects asynchronously from events (F21 is built after F07/F08), leaving a ≤ 5 s window where the old URL 404s. Should F07/F08 call an F21 hook synchronously once F21 exists?
5. **`store_settings.tagline`** (F05) is assumed for the `{tagline}` template variable.
6. *(Decided with F21.6: no key scope; the export is an Admin operation.)* **F04 publishable key scope** `redirects_export` for `redirect.export_edge`.
7. **F06 must support** `attribute_type = page_type`, `reference`/`multi_reference` with `reference_types` restricted to page types, and an attribute-value validation API usable by F21.
8. **Product structured data shipping details** depend on F17 exposing "cheapest method to default country" — optional in v1?
9. Should menus support **app-provided dynamic items** (e.g. "top 5 categories by sales")? Not in v1.
10. Should redirects support **host-based sources** (multi-domain migrations, e.g. `old-brand.com/*`)? v1: source host must be a channel storefront host; external legacy domains must be pointed at the storefront and mapped to a channel.
11. **Permission catalog (F02):** `pages:write_html` (raw HTML blocks) is introduced here and is missing from the F02 catalog; redirects are governed by `seo:write` (aligned with F02).
