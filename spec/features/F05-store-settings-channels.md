# F05 — Store Settings, Channels, Locales & Translations, Reference Data

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **S-05, S-08, C-09, R-17, R-21, C-21, C-22, C-26**. Where they conflict with this doc, 03 wins.

> **Status:** Draft v0.1 · **Owner module:** F05 · **Layer:** 1 (Store foundation) · **Dashboard:** Store
> Normative references: `01-conventions.md` (all sections), `02-entity-registry.md` §2 (F05 tables), §4 (events), §5 (`settings`, `channels`, `translations`).

---

## 1. Summary

### 1.1 Channels explained (read this first)

#### 1.1.1 What a channel is

A **channel** is a *sales context*: one place/way you sell, with exactly **one currency** and its own commercial rules. Every price, every "is this product for sale here?", every checkout, and every order belongs to exactly one channel. Think of a channel as answering the question **"Where and how is this sale happening, and in which money?"**

A channel is **not**:

- a language (languages are **locales**, and one channel can serve many locales),
- a customer segment (B2B/VIP *prices* for specific customers are **price lists**, F12),
- a website domain (one storefront app may serve several channels, one channel may be used by several frontends),
- an environment (staging vs production is an **environment**, which contains its own complete set of channels).

```
Environment "production"
├── Channel "PL – PLN"            currency PLN, countries [PL], locales [pl-PL, en]
├── Channel "EU – EUR"            currency EUR, countries [DE, AT, FR, NL, IT, ES, …], locales [de-DE, fr-FR, en, …]
├── Channel "US – USD"            currency USD, countries [US], locales [en-US, es-US]
├── Channel "B2B Wholesale – EUR" currency EUR, countries [EU…], locales [en, de-DE, pl-PL]
├── Channel "Allegro – PLN"       currency PLN, countries [PL], locales [pl-PL]  (marketplace connector, F24)
└── Channel "POS – Warsaw store"  currency PLN, countries [PL], locales [pl-PL]  (in-person sales)
```

#### 1.1.2 What differs per channel

| Aspect | Where it lives | Example of difference |
|---|---|---|
| Currency | `channel.currency_code` (this doc) | PL – PLN sells in PLN, EU – EUR in EUR |
| Prices | F07 `variant_channel_listing.price_amount` (one price per variant per channel) | T-shirt = 79.00 PLN in PL, 19.99 EUR in EU, 21.99 USD in US |
| Product availability / publication | F07 `product_channel_listing` (published, published_at, available_for_purchase_at, visible_in_listings) | Winter jacket published in PL and EU, not in US |
| Collections publication | F08 `collection_channel_listing` | "Black Friday" collection live only in PL |
| Warehouses & allocation priority | F10 `channel_warehouse` (+ sort), `channel_inventory_settings` | EU ships from Berlin DC first, then Poznań; POS allocates only from "Warsaw store" warehouse |
| Countries sold to | `channel_country` (this doc) | EU – EUR sells to 26 countries; PL – PLN only to PL |
| Shipping zones & methods / prices | F17 `shipping_zone_channel`, `shipping_method_channel_listing` | InPost lockers only in PL; DHL Express priced in EUR in EU |
| Payment methods | F16 `channel_payment_method`, `channel_payment_settings` | BLIK + Przelewy24 in PL; Klarna in EU; invoice/net-30 in B2B |
| Tax configuration | F12 `channel_tax_config` | PL/EU: prices entered gross, display gross; US: net prices + tax app; B2B: net prices, display net |
| Promotions & vouchers | F13 `promotion_rule_channel`, `voucher_channel_listing` | "-20 % summer" only in EU; voucher value 50 PLN in PL vs 10 EUR in EU |
| Checkout behaviour | F15 `channel_checkout_settings` | B2B requires login, no guest checkout; POS completes immediately |
| Order behaviour | F18 `channel_order_settings` | B2B: orders not auto-confirmed (manual approval); digital auto-fulfil in all |
| Payments capture policy | F16 `channel_payment_settings` | PL: charge immediately; US: authorize, capture on shipment |
| Storefront URLs in emails | `channel.url_templates` (this doc) | Password reset link points to `https://shop.pl/reset?...` vs `https://shop.eu/{locale}/reset?...` |
| Locales offered | `channel_locale` (this doc) | EU offers de/fr/it/es/nl/en; PL offers pl/en |
| Staff visibility | F02 `role_assignment.channel_ids` | Polish support team sees only PL – PLN and Allegro orders |
| Price derivation | F12 `channel_price_rule` | EU – EUR prices auto-derived from PL – PLN × FX rate × 1.05 rounded to .99 |
| Recommendations / search config | F11 `recommendation_placement`, F22 `search_settings` (per channel) | Different facets for B2B |
| Analytics | F22 rollups by channel | Revenue per channel dashboard |

What does **not** differ per channel: product content (names, descriptions, attributes, media — translated per *locale*), categories, customers (a customer account is environment-wide and can buy in any channel), stock quantities (stock is per warehouse; channels only choose which warehouses they draw from), gift cards (per currency, usable in any channel with that currency — F13).

#### 1.1.3 Worked examples

**Example A — "PL – PLN" (Polish storefront)**
```json
{
  "name": "PL – PLN", "slug": "pl", "code": "PL", "channel_type": "online_store",
  "currency_code": "PLN", "default_country": "PL", "countries": ["PL"],
  "default_locale": "pl-PL", "locales": ["pl-PL", "en"],
  "storefront_base_url": "https://sklep.example.pl",
  "url_templates": {
    "product": "{base_url}/p/{product_slug}",
    "password_reset": "{base_url}/konto/reset-hasla?token={token}&email={email}",
    "account_confirmation": "{base_url}/konto/potwierdz?token={token}&email={email}",
    "order_status": "{base_url}/zamowienie/{order_token}",
    "cart_recovery": "{base_url}/koszyk/przywroc/{recovery_token}"
  }
}
```
Tax: `prices_entered_with_tax=true`, `display_gross_prices=true`, flat rates (PL VAT 23/8/5/0). Payments: BLIK, P24, card. Shipping: InPost Paczkomaty, DPD, courier. Warehouses: Poznań.

**Example B — "EU – EUR"** — one channel for all euro-zone + non-euro EU countries that you want to sell to in EUR. `countries = [AT, BE, DE, ES, FI, FR, IE, IT, NL, PT, …]`, locales `[en, de-DE, fr-FR, it-IT, es-ES, nl-NL]`. Tax: gross prices, destination-country OSS rates (F12) so a German shopper pays 19 % and a French shopper 20 % — with `prices_entered_with_tax=true` the *gross* price is the same across countries and the net differs (F12 explains the "keep gross stable" option). URL template uses `{locale}`: `{base_url}/{locale}/p/{product_slug}`.

**Example C — "US – USD"** — currency USD, countries [US], locales [en-US, es-US]; prices net (`prices_entered_with_tax=false`), tax calculated by a tax app (Avalara/Stripe Tax via F24), payments authorize-then-capture, shipping UPS/USPS.

**Example D — "B2B Wholesale – EUR"** — same currency as EU – EUR but different commercial rules: login required (F15 `channel_checkout_settings.allow_guest_checkout=false`), net prices displayed (`display_gross_prices=false`), reverse charge for validated VAT IDs (F12), payment method "bank transfer / net 30" (F16), orders require manual confirmation (F18 `auto_confirm=false`), minimum order value (F15). Customer-specific prices are **price lists** (F12) assigned to customer groups ("Wholesale Tier A") *within* this channel.

**Example E — "Allegro marketplace – PLN"** — a channel representing a marketplace where an F24 connector publishes offers and imports orders. Separate channel because prices (marketplace fees → higher prices), availability (subset of products), and order origin differ. Orders imported by the connector have `sales_order.channel_id = allegro`. Payments are settled by the marketplace (F16 "external/marketplace" method). Storefront URL templates may be empty (`url_templates` optional) — notifications for marketplace orders are typically disabled (F19 `notification_setting` per channel).

**Example F — "POS – Warsaw store"** — in-person sales from a POS app (F04 app). Currency PLN, warehouses = only "Warsaw store" warehouse, payment methods = cash/card terminal, checkout settings: no shipping required (pickup/at-counter), complete immediately. Gives separate reporting of retail vs online.

#### 1.1.4 Decision guide — new channel or something else?

| You want… | Use | Why |
|---|---|---|
| Sell in a second currency | **New channel** | One channel = one currency (hard rule) |
| Different prices for the same currency for *everyone* in a market (e.g. Austria pricier than Germany) | **New channel** (e.g. "AT – EUR") *or* accept one EU price | Base prices are per channel |
| Different prices for *specific customers* (B2B, VIP, employees) | **Price list** (F12) in the existing channel | Customer-specific, priority-based, tiered |
| Volume/tier pricing for everyone | **Price list** assigned to channel-wide audience (F12) or tiered promotion (F13) | |
| Temporary sale | **Promotion** (F13) | Scheduled, measurable |
| Additional language for the same market | **Locale** (`channel_locale`) — no new channel | Content is translated per locale; prices stay |
| Different storefront domain, same rules & currency | Same channel; storefront routes by domain (`url_templates` may use `{locale}`) | Avoids duplicating listings |
| Different checkout/payment/order rules for a distinct business line (B2B, POS, marketplace) | **New channel** | Settings tables are 1:1 per channel |
| Separate reporting for a sales outlet | **New channel** (POS, marketplace) | Analytics group by channel |
| Test new prices safely | **Non-production environment** (F02), not a channel | Isolation |

Cost of a channel: every product that should be sold there needs a `product_channel_listing` + `variant_channel_listing` with a price (use the wizard's "copy listings from channel" or F12 `channel_price_rule`), plus shipping/payment/tax setup. Plan limits (F03 entitlement `channels.max`) cap the number of channels.

---

### 1.2 Purpose and scope

**Purpose.** F05 owns the store-wide configuration of one environment and the foundational multi-market model: store settings (identity, legal entity, address, units, numbering formats, branding, URLs, retention), **channels** (sales contexts) with their countries and locales and the orchestration of per-channel settings owned by other modules, **locales & translations** (the cross-module translation model, editor, machine translation, XLIFF/CSV exchange), **reference data** (countries, subdivisions, currencies, exchange rates) and **staff notification preferences**.

**In scope**
- `store_settings` (1:1 environment) incl. order/invoice number formats, transactional email branding, legal links, data-retention preferences, catalog defaults (SKU/inventory/Omnibus/digital).
- `channel`, `channel_country`, `channel_locale`; channel lifecycle (create wizard, activate/deactivate, delete with migration); channel URL templates.
- Channel settings provider contract that F10/F12/F15/F16/F18 implement (create defaults, clone, validate delete, delete).
- `environment_locale`, locale fallback chain, the generic translation API over all `*_translation` tables, translation coverage, outdated detection, translation editor UI, `translation_job` (machine/LLM/agency), glossary, XLIFF 2.1 / CSV export & import.
- Global reference data: `country`, `country_subdivision`, `currency`; environment `exchange_rate` (manual + provider sync).
- `staff_notification_preference` and the **staff alert type catalog** (the inbox itself, `staff_notification`, is F25).

**Out of scope**
- Per-channel settings *columns* of other modules (F10/F12/F15/F16/F18 own their 1:1 tables; F05 only orchestrates).
- SEO defaults (`seo_settings`, F21), search settings (F22), messaging sender identities (F19 `sender_identity`) — F05 provides only the customer-facing *sender name default* and branding.
- Organization/store/environment metadata (F02), custom domains (F02 `environment_domain`), billing (F03).
- Dashboard UI language (F01 `user_account.dashboard_language`, catalogs owned by F26) — distinct from content locales.

## 2. Dependencies

| Direction | Module | What |
|---|---|---|
| Requires | F02 | `environment` (1:1 store_settings), `role_assignment.channel_ids` (channel-scoped staff), `audit_log_entry`, `environment.type` (production vs non-prod rules) |
| Requires | F04 | Event outbox (`domain_event`), API skeleton, app tokens, `app` (POS/marketplace apps), MCP exposure |
| Requires | F09 | `asset` for logos, favicon, email header image; `asset_translation` table (translatable fields registered in F05 registry) |
| Requires | F24 | `integration_connection` for exchange-rate providers, machine translation providers (DeepL, Google Translate), Slack for staff alerts |
| Requires | F01 | `user_account` (staff notification preferences) |
| Consumed by | F06–F24 | `channel.id` FKs everywhere; `currency.decimals` for rounding (01 §6); `country` address rules (F14/F15/F17/F18); translation model & API (all modules with [T] fields); store timezone (scheduling, reports); number formats (F18 orders/invoices/returns); branding & URL templates (F19 emails); exchange rates (F12 channel price rules, F22 reporting) |
| Consumed by | F25 | Staff alert catalog + preferences (notification router), channel filter context, settings screens |
| Implemented by others (contract defined here) | F10, F12, F15, F16, F18 | `ChannelSettingsProvider` (§8.3) |

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| Store settings | Single row per environment holding store identity, legal, units, number formats, branding, URLs, retention. |
| Channel | Sales context with exactly one currency (§1.1). Identified externally by `slug` (Storefront API parameter `channel: "pl"`). |
| Channel code | Short uppercase code (≤ 10 chars, e.g. `PL`, `EU`, `B2B`) used in number templates (`{channel_code}`) and compact UI badges. |
| Channel type | Informational classification (`online_store`, `marketplace`, `pos`, `b2b`, `mobile_app`, `social`, `other`) that selects wizard defaults and dashboard icons; never changes runtime semantics on its own. |
| Allowed countries | `channel_country`: destination countries for which checkout accepts a shipping (or billing, for non-shippable) address. |
| Locale | BCP-47 tag (`pl-PL`, `en`, `de-DE`). **Environment locales** are the set content can be translated into; one is the **default (source) locale** in which base columns are written. **Channel locales** are the subset offered by a channel's storefronts. |
| Source locale | The environment default locale. Base (non-translation) columns of every entity are in this locale. |
| Translation | Row in `<entity>_translation` for (entity, locale) with translated [T] fields, `status` draft/published, `translated_by` human/machine, `source_hash`. |
| Outdated translation | A translation whose `source_hash` ≠ hash of the current source values. |
| Coverage | % of translatable (entity, field) pairs that have a published, non-outdated translation in a locale. |
| Fallback chain | Ordered list of locales tried when a translation is missing (§8.5). |
| Translation job | Batch request to translate a set of entities into target locales via LLM, MT provider or agency export. |
| Glossary | Environment terms with fixed translations or "do not translate" flags, injected into MT/LLM requests and checked in QA. |
| Exchange rate | `1 base = rate × quote` with an effective-from timestamp; manual or provider-synced. |
| Staff alert type | Static catalog key (e.g. `order.new`, `stock.low`) describing an internal notification; staff choose delivery per type. |
| Channel settings provider | Module that owns a 1:1 per-channel settings table and implements create-defaults / clone / validate-delete / delete hooks. |
| URL template | String with `{placeholder}` tokens that F19/F15/F14 render into absolute storefront links in emails and API responses. |

## 4. User stories

**Merchant admin**
- US-F05-01: As an admin I set the store and legal name, NIP/VAT/REGON, registered address and support contacts so invoices and emails show correct company data.
- US-F05-02: As an admin I choose timezone, weight and dimension units and default country/locale so the dashboard and reports match my business.
- US-F05-03: As an admin I define order number format `{channel_code}-{yyyy}-{seq:6}` so order numbers look like `PL-2026-000123`.
- US-F05-04: As an admin I create a channel "EU – EUR" with a wizard that picks currency, countries, locales, warehouses, shipping zones, payment methods and tax defaults, and optionally copies product listings and prices from "PL – PLN" with FX conversion.
- US-F05-05: As an admin I deactivate a channel to stop all storefront sales instantly while keeping the data.
- US-F05-06: As an admin I delete an obsolete channel after migrating its orders to another channel of the same currency.
- US-F05-07: As an admin I set retention preferences (abandoned checkouts purge after 90 days, customer inactivity anonymization after 3 years).
- US-F05-08: As an admin I upload a logo and set brand colors so all transactional emails look on-brand.

**Catalog manager / translator**
- US-F05-10: As a catalog manager I enable German and French for the environment and see coverage per locale.
- US-F05-11: As a translator I edit translations side-by-side (source left, target right) per entity type and see which ones are outdated since the source changed.
- US-F05-12: As a catalog manager I run a machine translation job for all products missing German translations, using the glossary, and review drafts before publishing.
- US-F05-13: As a catalog manager I export all French strings as XLIFF for an agency and import the result back.

**Marketer**
- US-F05-20: As a marketer I set storefront URL templates per channel so abandoned-cart emails link to the right localized storefront.

**Support agent**
- US-F05-30: As a support agent restricted to channel PL, I only see PL in channel pickers and filters.

**Staff (any)**
- US-F05-40: As a staff member I choose which internal alerts I get (new orders > 1 000 PLN by email, low stock in-app, disputes on Slack).

**Developer**
- US-F05-50: As a developer I query `channel.get(slug)` from the Storefront API to get currency, allowed countries with address formats, and locales to build the storefront.
- US-F05-51: As a developer I bulk-upsert translations via API from my PIM with `external_reference`-based entity ids.

**AI agent via MCP**
- US-F05-60: As an AI agent I call `translation_job_create` to translate new products into all channel locales and `translation_coverage_get` to report progress.
- US-F05-61: As an AI agent I call `channel_get` to know which currency/locale to use before creating prices.

## 5. Data model

All environment tables follow 01 §4 standard columns unless noted ("＋ std" = `created_at`, `updated_at`, `created_by` (actor_ref), `updated_by` (actor_ref), `version`, `metadata`, `private_metadata`). `environment_id` is always first in composite indexes (T-1).

### 5.1 `store_settings` (E, 1:1 environment, no public prefix — addressed as the singleton `store_settings`)

Purpose: one row per environment; created by F02 environment provisioning (§8.1) with defaults; never deleted while the environment exists.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | — | PK, FK → `environment.id` ON DELETE CASCADE | Singleton key |
| `store_name` | text | N | store.name (F02) | 1–100 chars | Customer-facing store name (emails, invoices, page titles) |
| `store_description` [T] | text | Y | NULL | ≤ 500 | Short storefront description (meta default) |
| `header_text` [T] | text | Y | NULL | ≤ 200 | Default announcement-bar text exposed to storefront |
| `legal_name` | text | Y | NULL | ≤ 256 | Registered company name (e.g. "Example Sp. z o.o.") — required before first production order (BR-F05-03) |
| `legal_form` | text | Y | NULL | ≤ 64 | e.g. "sp. z o.o.", "GmbH", "LLC" |
| `company_registration_number` | text | Y | NULL | ≤ 64 | KRS / Handelsregister / Companies House no. |
| `registration_authority` | text | Y | NULL | ≤ 256 | Registry court/authority (legal footer in DE/PL) |
| `share_capital_amount` | numeric(19,4) | Y | NULL | ≥ 0 | Required on PL/DE commercial documents for some forms |
| `share_capital_currency` | char(3) | Y | NULL | FK → `currency.code`; required iff amount set | |
| `vat_id` | text | Y | NULL | ≤ 32, `^[A-Z]{2}[A-Z0-9+*]{2,14}$` | VAT ID with country prefix (`PL5250001009`) |
| `vat_id_validation_status` | enum(unvalidated\|valid\|invalid) | N | `unvalidated` | | Last VIES check (F12 validation service) |
| `company_identifiers` | jsonb | N | `[]` | JSON schema §5.1.1, ≤ 10 items | NIP, REGON, EORI, OSS/IOSS no., US EIN, UK CRN, … |
| `legal_address` | jsonb | Y | NULL | Address VO (01 §5.1) | Registered office; origin address for flat-rate origin-based tax (F12) |
| `support_email` | citext | Y | NULL | RFC 5322, ≤ 254 | Shown to customers, reply-to default |
| `support_phone` | text | Y | NULL | E.164 | |
| `support_url` | text | Y | NULL | https URL ≤ 2048 | Help center |
| `support_hours` [T] | text | Y | NULL | ≤ 200 | "Mon–Fri 9–17" |
| `sender_name` [T] | text | Y | NULL (→ `store_name`) | ≤ 100, no `<>"` | Customer-facing "From" display name default for F19 sender identities |
| `reply_to_email` | citext | Y | NULL (→ `support_email`) | | Default Reply-To for transactional emails |
| `staff_alert_extra_recipients` | citext[] | N | `{}` | ≤ 10 emails | Non-user email recipients for selected staff alerts (e.g. warehouse@…) |
| `timezone` | text | N | `'UTC'` | IANA tz database name | Display, scheduling, "per day" reporting |
| `default_country` | char(2) | N | from store region | FK → `country.code` | Default for address forms, new channels, tax origin fallback |
| `weight_unit` | enum(g\|kg\|lb\|oz) | N | `kg` | | Display/input unit; storage always grams (01 §5) |
| `dimension_unit` | enum(mm\|cm\|m\|in\|ft) | N | `cm` | | Display/input unit; storage always mm |
| `week_start` | smallint | N | 1 | 1 = Monday … 7 = Sunday | Reports, date pickers |
| `fiscal_year_start_month` | smallint | N | 1 | 1–12 | F22 reports |
| `number_formats` | jsonb | N | see §5.1.2 | JSON schema §5.1.2 | Order / draft order / invoice / credit note / return / fulfillment numbering |
| `non_production_number_prefix` | text | N | `'TEST-'` | ≤ 10, `[A-Z0-9-]*` | Prefixed to every human number in non-production environments |
| `logo_asset_id` | uuid | Y | NULL | FK → `asset.id` (kind=image) | Light-background logo (emails, invoices, dashboard header) |
| `logo_dark_asset_id` | uuid | Y | NULL | FK → `asset.id` | Dark-mode/dark-background logo |
| `icon_asset_id` | uuid | Y | NULL | FK → `asset.id`; square ≥ 192 px | Favicon / app icon / store switcher avatar |
| `email_header_asset_id` | uuid | Y | NULL | FK → `asset.id` | Optional banner for transactional emails |
| `brand_colors` | jsonb | N | `{"primary":"#111827","accent":"#2563EB","background":"#FFFFFF","text":"#111827","button_text":"#FFFFFF"}` | each `^#[0-9A-Fa-f]{6}$` | Email/invoice theming tokens (F19 templates read these) |
| `email_font` | enum(system_sans\|system_serif\|inter\|georgia\|arial) | N | `system_sans` | | Transactional email font stack |
| `email_footer_text` [T] | text | Y | NULL | ≤ 1000, limited inline markdown (bold, italic, links) | Legal footer in emails (address, registration no.) |
| `social_links` | jsonb | N | `{}` | keys ∈ {facebook, instagram, x, tiktok, youtube, linkedin, pinterest, threads}; https URLs | Email footer & storefront |
| `storefront_url` | text | Y | NULL | https URL ≤ 2048, no trailing `/` | Default storefront base URL (fallback for channels without one) |
| `default_url_templates` | jsonb | N | `{}` | URL template schema §5.2.1 | Fallback templates for channels |
| `legal_links` | jsonb | N | `{}` | schema §5.1.3 | Terms, privacy, returns, shipping, imprint, cookies, withdrawal form, accessibility |
| `catalog_settings` | jsonb | N | see §5.1.4 | schema §5.1.4 | Catalog defaults consumed by F07/F10 (SKU required, track inventory default, Omnibus mode, digital downloads) |
| `address_settings` | jsonb | N | `{"validation_mode":"warn","preserve_all_fields":false,"autocomplete_connection_id":null}` | validation_mode ∈ off\|warn\|enforce | Consumed by F14/F15/F18 address handling |
| `data_retention` | jsonb | N | see §5.1.5 | schema §5.1.5 | Retention preferences consumed by owning modules |
| `storefront_api_enabled` | boolean | N | true | | Kill switch: false ⇒ Storefront API returns `STOREFRONT_DISABLED` (enforced by F04) |
| `maintenance_message` [T] | text | Y | NULL | ≤ 500 | Returned with `STOREFRONT_DISABLED` |
| `exchange_rate_settings` | jsonb | N | `{"provider":"manual","connection_id":null,"base_currency":null,"sync_schedule":"off","pairs":[]}` | schema §5.1.6 | Exchange rate sync |
| `translation_settings` | jsonb | N | see §5.1.7 | schema §5.1.7 | Machine translation defaults |
| ＋ std | | | | | `version`, `metadata`, `private_metadata`, created/updated |

Indexes: PK only.

#### 5.1.1 `company_identifiers` schema
```json
[
  { "type": "nip",   "value": "5250001009", "country": "PL" },
  { "type": "regon", "value": "012345678",  "country": "PL" },
  { "type": "eori",  "value": "PL525000100900000", "country": "PL" },
  { "type": "oss",   "value": "PL5250001009", "country": "PL", "scheme": "union" },
  { "type": "ioss",  "value": "IM6160001234", "country": "PL" }
]
```
`type ∈ {nip, regon, krs, eori, oss, ioss, us_ein, uk_crn, uk_vat, ch_uid, abn, gst, other}`; `value` ≤ 64 chars, `[A-Za-z0-9 .\-/]`; `label` (≤ 64) required when `type = other`. Duplicated `(type, country)` pairs rejected.

#### 5.1.2 `number_formats` schema & tokens
```json
{
  "order":        { "format": "{seq}",                    "start": 1, "reset": "never",  "scope": "environment" },
  "draft_order":  { "format": "D-{seq}",                  "start": 1, "reset": "never",  "scope": "environment" },
  "invoice":      { "format": "FV/{seq}/{mm}/{yyyy}",     "start": 1, "reset": "monthly","scope": "environment" },
  "credit_note":  { "format": "KOR/{seq}/{mm}/{yyyy}",    "start": 1, "reset": "monthly","scope": "environment" },
  "return":       { "format": "R-{seq:4}",                "start": 1, "reset": "never",  "scope": "environment" },
  "fulfillment":  { "format": "{order_number}-{seq}",     "start": 1, "reset": "per_order", "scope": "order" }
}
```
| Token | Meaning | Notes |
|---|---|---|
| `{seq}` | Next sequence value, no padding | Required exactly once in every format (except `fulfillment` which may use `{seq}` per order) |
| `{seq:N}` | Zero-padded to N digits (1 ≤ N ≤ 12) | Grows beyond N when exceeded, never truncates |
| `{yyyy}` `{yy}` `{mm}` `{dd}` | Date parts in **store timezone** at number allocation time | |
| `{channel_code}` | `channel.code` | Only allowed when `scope = channel` or with `scope = environment` (code is then just a label; sequence shared) |
| `{order_number}` | Parent order number | Only in `fulfillment`, `return`, `credit_note` |
| Literals | `[A-Za-z0-9\-_/#.]` | Max rendered length 32 |

Rules: `reset ∈ {never, yearly, monthly, per_order}`; `scope ∈ {environment, channel, order}`; if `reset = yearly` the format MUST contain `{yyyy}` or `{yy}`; `monthly` MUST contain `{mm}` and a year token — otherwise numbers would repeat (error `NUMBER_FORMAT_NOT_UNIQUE`). Sequences are physically stored in F18 `order_number_sequence` keyed by `(environment_id, kind, scope_key, period_key)`; F05 owns only the format. Changing a format applies to numbers allocated after the change; `start` can only be raised (never below the current sequence value) — error `NUMBER_SEQUENCE_DECREASE`.

#### 5.1.3 `legal_links` schema
```json
{
  "terms":        { "type": "page", "page_id": "pag_7Gx…" },
  "privacy":      { "type": "url",  "url": "https://example.pl/polityka-prywatnosci" },
  "returns":      { "type": "page", "page_id": "pag_9Ka…" },
  "shipping":     null,
  "imprint":      { "type": "url",  "url": "https://example.pl/impressum" },
  "cookies":      null,
  "withdrawal_form": { "type": "asset", "asset_id": "ast_4Q…" },
  "accessibility": null
}
```
Keys fixed as above. `type ∈ {page, url, asset}`; `page` → F21 `page.id` (resolved to the channel's URL template `page` and translated by locale), `url` absolute https, `asset` → F09 `asset.id` (document). Exposed via Storefront `shop.get` and as `{{ store.legal.terms_url }}` in F19 templates.

#### 5.1.4 `catalog_settings` schema (consumed by F07 / F10)
```json
{
  "sku_required": false,
  "track_inventory_default": true,
  "omnibus_mode": "eu",
  "digital_max_downloads": 5,
  "digital_url_valid_days": 30,
  "digital_automatic_fulfillment": true
}
```
| Key | Type / bounds | Default | Consumer |
|---|---|---|---|
| `sku_required` | boolean | false | F07 BR (SKU `REQUIRED` on variant create/update) |
| `track_inventory_default` | boolean | true | F07/F10 default for new standard variants |
| `omnibus_mode` | enum(off\|eu) | `eu` when `legal_address.country` (or `default_country`) is an EU member, else `off` | F07 prior-price (EU Omnibus) logic |
| `digital_max_downloads` | integer 1–1000 or null (unlimited) | 5 | F07 `digital_content` defaults |
| `digital_url_valid_days` | integer 1–3650 or null | 30 | F07 |
| `digital_automatic_fulfillment` | boolean | true | F07/F18 |

Customer account & authentication settings are **not** stored here: they live in F14 `customer_account_settings` (F14-owned NEW table). Reporting currency lives in F22 `analytics_settings.reporting_currency`.

#### 5.1.5 `data_retention` schema (defaults; plan maxima from F03 entitlements)
| Key | Default | Range | Consumer |
|---|---|---|---|
| `abandoned_checkout_days` | 90 | 7–730 | F15 purges checkouts with status abandoned/expired older than N |
| `guest_profile_inactivity_days` | null (off) | 180–3650 | F14 anonymizes guest profiles with no orders/activity |
| `customer_inactivity_anonymize_days` | null (off) | 365–3650 | F14 (requires explicit enable; warns about LTV loss) |
| `order_pii_anonymize_after_days` | null (off) | 1825–7300 | F18 (≥ 5 years to satisfy tax record keeping) |
| `tracked_event_days` | 395 | 30–plan max | F19 |
| `message_body_days` | 90 | 7–730 | F19 keeps message metadata, drops rendered bodies |
| `staff_notification_days` | 90 | 30–365 | F25 |
| `translation_job_item_days` | 180 | 30–730 | F05 |
| `exchange_rate_history_days` | null (keep) | 365–3650 | F05 |

#### 5.1.6 `exchange_rate_settings` schema
```json
{
  "provider": "ecb",
  "connection_id": null,
  "base_currency": "EUR",
  "sync_schedule": "daily",
  "sync_time_local": "16:30",
  "pairs": [ ["EUR","PLN"], ["EUR","USD"], ["PLN","EUR"] ],
  "derive_inverse": true,
  "derive_cross_via_base": true
}
```
`provider ∈ {manual, ecb, nbp, openexchangerates, fixer, integration}`; `ecb` and `nbp` are built-in public sources (no credentials); others require `connection_id` → F24 `integration_connection` of category `exchange_rates` (proposed F24 category, Q3). `sync_schedule ∈ {off, hourly, daily}`. `pairs` ≤ 50.

#### 5.1.7 `translation_settings` schema
```json
{
  "default_provider": "llm",
  "mt_connection_id": null,
  "auto_translate_new_content": false,
  "auto_translate_locales": ["de-DE", "fr-FR"],
  "auto_publish_machine_translations": false,
  "style_instructions": "Use informal 'du' in German. Keep brand names in English.",
  "translate_slugs": false,
  "max_monthly_characters": 2000000
}
```
`default_provider ∈ {llm, integration}`; `style_instructions` ≤ 2 000 chars; `max_monthly_characters` ≤ plan entitlement `translations.mt_characters_month`.

### 5.2 `channel` (E, prefix `chn`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | — | FK → `environment.id` | |
| `name` | text | N | — | 1–100; unique per env (case-insensitive) | "PL – PLN" |
| `slug` | text | N | from name | slug rule 01 §3, ≤ 64; unique per env | Storefront/API identifier; immutability BR-F05-10 |
| `code` | text | N | derived from slug | `^[A-Z0-9]{1,10}$`; unique per env | Short code for number formats & badges |
| `channel_type` | enum(online_store\|marketplace\|pos\|b2b\|mobile_app\|social\|other) | N | `online_store` | | Wizard defaults & UI icon only |
| `description` | text | Y | NULL | ≤ 1000 | Internal note |
| `currency_code` | char(3) | N | — | FK → `currency.code` (is_active) | Immutable once BR-F05-11 conditions hold |
| `default_country` | char(2) | N | `store_settings.default_country` | FK → `country.code`; MUST be in `channel_country` | Used for tax estimation before an address is known, and as address form default |
| `default_locale` | text | N | env default locale | MUST be in `channel_locale` | Storefront default language; notification fallback |
| `status` | enum(active\|inactive\|deleting) | N | `inactive` | | See §7.1 |
| `status_reason` | text | Y | NULL | ≤ 500 | Reason shown in UI when inactive |
| `first_activated_at` | timestamptz | Y | NULL | | Set on first activation; locks slug |
| `activated_at` | timestamptz | Y | NULL | | Last activation |
| `deactivated_at` | timestamptz | Y | NULL | | Last deactivation |
| `is_default` | boolean | N | false | exactly one per env (partial unique) | Default channel in dashboard pickers and admin ops that need a channel |
| `timezone` | text | Y | NULL (→ store tz) | IANA | Override for channel-local schedules (POS opening hours, reports per channel) |
| `storefront_base_url` | text | Y | NULL (→ `store_settings.storefront_url`) | https URL ≤ 2048, no trailing `/` | `{base_url}` in URL templates |
| `url_templates` | jsonb | N | `{}` | schema §5.2.1 | Per-channel links used in emails & API |
| `allowed_origins` | text[] | N | `{}` | ≤ 20 https origins | Optional CORS allow-list for Storefront API calls in this channel (F04 enforces; empty ⇒ environment-level setting) |
| `owner_app_id` | uuid | Y | NULL | FK → `app.id` | App that manages this channel (POS/marketplace); shown as "Managed by" |
| `integration_connection_id` | uuid | Y | NULL | FK → `integration_connection.id` | Marketplace connector bound to this channel |
| `color` | text | Y | NULL | `^#[0-9A-Fa-f]{6}$` | Badge color in dashboard |
| `sort_order` | integer | N | 0 | | Order in pickers |
| `external_reference` | text | Y | NULL | unique per env when not null | |
| ＋ std | | | | | |

Indexes:
- `uq_channel_slug (environment_id, slug)`; `uq_channel_code (environment_id, code)`; `uq_channel_name (environment_id, lower(name))`
- `uq_channel_default (environment_id) WHERE is_default`
- `uq_channel_extref (environment_id, external_reference) WHERE external_reference IS NOT NULL`
- `ix_channel_status (environment_id, status, sort_order)`

#### 5.2.1 URL template schema

```json
{
  "product":              "{base_url}/{locale}/p/{product_slug}",
  "variant":              "{base_url}/{locale}/p/{product_slug}?variant={variant_id}",
  "category":             "{base_url}/{locale}/c/{category_path}",
  "collection":           "{base_url}/{locale}/collections/{collection_slug}",
  "page":                 "{base_url}/{locale}/{page_slug}",
  "cart":                 "{base_url}/{locale}/cart",
  "cart_recovery":        "{base_url}/{locale}/cart/recover?token={recovery_token}",
  "checkout":             "{base_url}/{locale}/checkout?id={checkout_id}",
  "account_confirmation": "{base_url}/{locale}/account/confirm?token={token}&email={email}",
  "password_reset":       "{base_url}/{locale}/account/reset?token={token}&email={email}",
  "password_set":         "{base_url}/{locale}/account/set-password?token={token}&email={email}",
  "email_change_confirmation": "{base_url}/{locale}/account/email-change?token={token}",
  "magic_link":           "{base_url}/{locale}/account/magic?token={token}",
  "order_status":         "{base_url}/{locale}/orders/{order_token}",
  "order_payment":        "{base_url}/{locale}/orders/{order_token}/pay",
  "return_request":       "{base_url}/{locale}/orders/{order_token}/return",
  "review_request":       "{base_url}/{locale}/p/{product_slug}/review?order={order_token}",
  "wishlist_shared":      "{base_url}/{locale}/wishlist/{wishlist_token}",
  "unsubscribe":          "{base_url}/{locale}/preferences?token={token}",
  "gift_card":            "{base_url}/{locale}/gift-card?code={gift_card_code}",
  "referral":             "{base_url}/{locale}/r/{referral_code}",
  "loyalty":              "{base_url}/{locale}/account/rewards",
  "search":               "{base_url}/{locale}/search?q={query}"
}
```

Placeholder syntax and rules:
- Placeholders are `{name}`; literal braces are written `{{` / `}}`. Unknown placeholders are rejected at save (`URL_TEMPLATE_UNKNOWN_PLACEHOLDER`, field `url_templates.<key>`).
- Allowed placeholders per key (others rejected):

| Placeholder | Value | Allowed in |
|---|---|---|
| `{base_url}` (alias `{storefront_url}`) | `channel.storefront_base_url` ?? `store_settings.storefront_url` | all |
| `{locale}` | Resolved message/request locale, BCP-47 lowercase (`pl-pl`); `{locale_short}` = language only (`pl`) | all |
| `{channel_slug}` | `channel.slug` | all |
| `{product_slug}` `{product_id}` | Product slug (translated slug if F07 supports it, else base) / prefixed id | product, variant, review_request |
| `{variant_id}` `{variant_sku}` | | variant |
| `{category_slug}` `{category_path}` | slug / `parent/child` slug path | category |
| `{collection_slug}` | | collection |
| `{page_slug}` | | page |
| `{recovery_token}` | F15 `checkout.recovery_token` | cart_recovery |
| `{checkout_id}` | Prefixed checkout id | checkout |
| `{token}` | One-time token (F14 `customer_token`, F19 unsubscribe token) | account_confirmation, password_reset, password_set, email_change_confirmation, magic_link, unsubscribe |
| `{email}` | Customer email | account_confirmation, password_reset, password_set |
| `{order_token}` `{order_number}` | F18 order public token / number | order_status, order_payment, return_request, review_request |
| `{wishlist_token}` | F14 share token | wishlist_shared |
| `{gift_card_code}` | F13 | gift_card |
| `{referral_code}` | F20 | referral |
| `{query}` | Search query | search |

- Every substituted value is **percent-encoded** (RFC 3986 component encoding) except `{base_url}` and `{category_path}` (segments encoded individually).
- The rendered URL MUST be absolute `https://` (http allowed only in non-production environments and for `localhost`). Validation renders each template with sample values and parses the result.
- Missing keys fall back to `store_settings.default_url_templates`; if still missing, the consumer (F14/F15/F19) MUST NOT generate a link and logs a `missing_url_template` warning shown on the channel's health panel (§12.3). Account confirmation/password reset flows additionally accept a per-request `redirect_url` (F14), validated to share the origin of `{base_url}` or `allowed_origins`.
- **Hosted checkout (03 C-26 f):** when F30 serves the channel and neither the channel nor the store defines `order_status`, it resolves to F30's hosted order page `https://{checkout host}/o/{order_token}`. `cart_recovery` follows F30 `recovery_target` (F30 §8.10).
- Templates are not translated; per-locale differences are expressed with `{locale}`.

### 5.3 `channel_country` (E)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | — | | |
| `channel_id` | uuid | N | — | FK → `channel.id` ON DELETE CASCADE | |
| `country_code` | char(2) | N | — | FK → `country.code` (is_active) | |
| `sort_order` | integer | N | 0 | | Order in storefront country pickers |
| `created_at` | timestamptz | N | now() | | |
| `created_by` | actor_ref | Y | | | |

PK `(environment_id, channel_id, country_code)`. Index `ix_channel_country_country (environment_id, country_code)` (reverse lookup: which channels sell to DE).

### 5.4 `channel_locale` (E)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | — | | |
| `channel_id` | uuid | N | — | FK → `channel.id` ON DELETE CASCADE | |
| `locale` | text | N | — | FK → `environment_locale (environment_id, locale)` ON DELETE RESTRICT | |
| `sort_order` | integer | N | 0 | | Order in language switchers |
| `created_at` | timestamptz | N | now() | | |
| `created_by` | actor_ref | Y | | | |

PK `(environment_id, channel_id, locale)`.

### 5.5 `environment_locale` (E)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | — | FK → `environment.id` | |
| `locale` | text | N | — | BCP-47 canonical form (`pl-PL`, `en`, `zh-Hant-TW`); must exist in the built-in CLDR locale list | |
| `is_default` | boolean | N | false | exactly one per env | Source locale of all base columns |
| `display_name` | text | Y | NULL (→ CLDR name) | ≤ 64 | Override label ("Deutsch (Schweiz)") |
| `fallback_locale` | text | Y | NULL | FK → `environment_locale(environment_id, locale)`; ≠ self; no cycles | Explicit fallback before default (e.g. `de-AT` → `de-DE`) |
| `is_active` | boolean | N | true | default locale always true | Inactive ⇒ hidden from editor & storefront; translations kept |
| `text_direction` | enum(ltr\|rtl) | N | from CLDR | | Editor & email rendering |
| `sort_order` | integer | N | 0 | | |
| `created_at` / `updated_at` | timestamptz | N | now() | | |
| `created_by` / `updated_by` | actor_ref | Y | | | |

PK `(environment_id, locale)`; `uq_env_locale_default (environment_id) WHERE is_default`.

### 5.6 `store_settings_translation` (E) — **NEW — not in registry**

Translation table for [T] fields of `store_settings` (01 §12 pattern; singleton entity, keyed by environment).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | — | FK → `store_settings.environment_id` ON DELETE CASCADE | |
| `locale` | text | N | — | FK → `environment_locale`; ≠ default locale | |
| `store_description` | text | Y | | ≤ 500 | |
| `header_text` | text | Y | | ≤ 200 | |
| `support_hours` | text | Y | | ≤ 200 | |
| `sender_name` | text | Y | | ≤ 100 | |
| `email_footer_text` | text | Y | | ≤ 1000 | |
| `maintenance_message` | text | Y | | ≤ 500 | |
| `translated_by` | enum(human\|machine) | N | `human` | | |
| `status` | enum(draft\|published) | N | `draft` | | |
| `source_hash` | text | N | — | hex sha-256 | |
| `updated_at` | timestamptz | N | now() | | |
| `updated_by` | actor_ref | Y | | | |

PK `(environment_id, locale)`.

### 5.7 `translation_job` (E, prefix `trj`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | | |
| `name` | text | N | auto "Translate 120 products → de-DE, fr-FR" | ≤ 200 | |
| `source_locale` | text | N | env default | FK → `environment_locale` | Only the default locale in v1 (BR-F05-41) |
| `target_locales` | text[] | N | — | 1–20 items, each active env locale ≠ source | |
| `scope` | jsonb | N | — | schema §5.7.1 | Which entities/fields |
| `provider` | enum(llm\|integration\|agency_export) | N | `translation_settings.default_provider` | | `agency_export` = produce XLIFF for an external agency, then import |
| `integration_connection_id` | uuid | Y | NULL | FK → `integration_connection.id`; required iff provider = integration | DeepL / Google / custom MT |
| `mode` | enum(missing_only\|missing_and_outdated\|overwrite_all) | N | `missing_and_outdated` | | Which (entity, locale) pairs are included |
| `publish_mode` | enum(review\|auto_publish) | N | `review` | | `review` ⇒ items land as drafts awaiting approval |
| `use_glossary` | boolean | N | true | | |
| `style_instructions` | text | Y | `translation_settings.style_instructions` | ≤ 2000 | LLM only |
| `status` | enum(draft\|estimating\|ready\|queued\|running\|awaiting_review\|completed\|completed_with_errors\|failed\|cancelled) | N | `draft` | | §7.3 |
| `estimate` | jsonb | Y | NULL | `{ "items": 240, "characters": 183400, "billable_units": 183400, "currency": null }` | Computed in `estimating` |
| `total_items` | integer | N | 0 | ≥ 0 | |
| `translated_items` | integer | N | 0 | | |
| `failed_items` | integer | N | 0 | | |
| `approved_items` | integer | N | 0 | | |
| `published_items` | integer | N | 0 | | |
| `characters_used` | bigint | N | 0 | | Counts against monthly limit & F03 meter `mt_characters` |
| `export_asset_id` | uuid | Y | NULL | FK → `asset.id` | XLIFF package for agency |
| `import_asset_id` | uuid | Y | NULL | FK → `asset.id` | Returned XLIFF |
| `started_at` / `finished_at` | timestamptz | Y | | | |
| `error` | jsonb | Y | NULL | `{code, message}` | Job-level failure |
| `trigger` | enum(manual\|auto_new_content\|api\|automation) | N | `manual` | | |
| ＋ std | | | | | |

Indexes: `ix_trj_status (environment_id, status, created_at DESC)`.

#### 5.7.1 `scope` schema
```json
{
  "entities": [
    { "entity_type": "product", "ids": ["prd_1…", "prd_2…"] },
    { "entity_type": "product", "filter": { "category_ids": ["cat_…"], "updated_since": "2026-11-01T00:00:00Z", "status": ["active"] } },
    { "entity_type": "category", "all": true },
    { "entity_type": "attribute_value", "filter": { "attribute_ids": ["atr_color"] } }
  ],
  "fields": { "product": ["name", "description", "seo_title", "seo_description"] }
}
```
- `entity_type` ∈ translatable registry (§8.6). Each entry has exactly one of `ids` (≤ 1 000), `filter` (entity list filter object of the owning module's `*.list` operation), or `all: true`.
- `fields` optional per type; default all [T] fields of that type. Unknown fields ⇒ `INVALID`.
- Resolved item count ≤ 50 000 per job (`TRANSLATION_JOB_TOO_LARGE`).

### 5.8 `translation_job_item` (E) — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | | |
| `translation_job_id` | uuid | N | | FK → `translation_job.id` ON DELETE CASCADE | |
| `entity_type` | text | N | | translatable registry key | |
| `entity_id` | uuid | N | | (polymorphic; validated in service) | |
| `locale` | text | N | | | |
| `status` | enum(pending\|translated\|failed\|approved\|rejected\|published\|skipped) | N | `pending` | | §7.4 |
| `source_hash` | text | N | | | Hash of source at job time |
| `source_values` | jsonb | N | | `{field: value}` | Snapshot for review UI |
| `translated_values` | jsonb | Y | NULL | `{field: value}` | Provider output (edited by reviewer) |
| `qa_issues` | jsonb | N | `[]` | `[{field, code, message}]` | e.g. `GLOSSARY_VIOLATION`, `LENGTH_EXCEEDED`, `PLACEHOLDER_MISMATCH`, `MARKUP_MISMATCH`, `UNTRANSLATED_IDENTICAL` |
| `characters` | integer | N | 0 | | Source characters billed |
| `error` | jsonb | Y | NULL | | |
| `reviewed_by` | actor_ref | Y | | | |
| `reviewed_at` | timestamptz | Y | | | |
| `created_at` / `updated_at` | timestamptz | N | now() | | |

Indexes: `uq_tji (environment_id, translation_job_id, entity_type, entity_id, locale)`; `ix_tji_status (environment_id, translation_job_id, status)`. Purged after `data_retention.translation_job_item_days`.

### 5.9 `translation_glossary_term` (E) — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK (API prefix `gls`, proposed) | |
| `environment_id` | uuid | N | | | |
| `term` | text | N | | 1–200 | Source-locale term |
| `case_sensitive` | boolean | N | false | | |
| `do_not_translate` | boolean | N | false | | Keep verbatim (brand names, SKUs) |
| `translations` | jsonb | N | `{}` | `{ "<locale>": "text ≤ 200" }`; locales must be env locales | Fixed translations (ignored when do_not_translate) |
| `notes` | text | Y | NULL | ≤ 1000 | Context for translators/LLM |
| ＋ std | | | | | |

Indexes: `uq_glossary_term (environment_id, lower(term)) WHERE NOT case_sensitive`, `uq_glossary_term_cs (environment_id, term) WHERE case_sensitive`. Max 5 000 terms per env.

### 5.10 `country` (G)

Seeded from ISO 3166-1 + Google i18n address metadata + CLDR; updated by platform release (data_version).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `code` | char(2) | N | | PK, ISO 3166-1 alpha-2 uppercase | |
| `alpha3` | char(3) | N | | unique | |
| `numeric_code` | char(3) | N | | | |
| `name` | text | N | | | English short name |
| `localized_names` | jsonb | N | `{}` | `{ "pl": "Polska", "de": "Polen" }` (CLDR) | For storefront/dashboard pickers |
| `continent` | enum(AF\|AN\|AS\|EU\|NA\|OC\|SA) | N | | | |
| `is_eu_member` | boolean | N | false | | Drives F12 OSS/reverse-charge logic |
| `is_eu_vat_territory` | boolean | N | false | | False for EU members' special territories handled by subdivision overrides (e.g. Canary Islands `ES-CN`), see `vat_excluded_subdivisions` |
| `vat_excluded_subdivisions` | text[] | N | `{}` | ISO 3166-2 codes | e.g. ES: `{ES-CN, ES-CE, ES-ML}`; FR: overseas departments; DE: Büsingen/Heligoland handled by postal codes in F12 |
| `vat_prefix` | text | Y | NULL | 2 letters | VIES prefix; differs from ISO for Greece (`EL`), Northern Ireland (`XI` via subdivision `GB-NIR`) |
| `default_currency` | char(3) | Y | | FK → `currency.code` | |
| `phone_prefix` | text | Y | | `^\+\d{1,4}$` | |
| `address_format` | text | N | `%N%n%O%n%A%n%C %Z` | Google i18n `fmt` tokens: `%N` name, `%O` org, `%A` street, `%D` city_area, `%C` city, `%S` country_area, `%Z` postal, `%n` newline | Display/label printing order |
| `address_latin_format` | text | Y | | | For non-Latin scripts |
| `required_fields` | text[] | N | `{street_address_1,city}` | ⊆ Address VO fields | Required beyond always-required (`country`) |
| `uppercase_fields` | text[] | N | `{}` | | e.g. `{city}` for FR/GB |
| `postal_code_regex` | text | Y | NULL | anchored regex | NULL ⇒ no postal codes / not validated |
| `postal_code_examples` | text[] | N | `{}` | | Shown as placeholder |
| `postal_code_normalization` | jsonb | N | `{}` | `{ "uppercase": true, "insert_space_at": 3, "strip": "[\\s-]" }` | Normalizer (01 §5.1) |
| `postal_code_label` | enum(postal\|zip\|pin\|eircode\|postcode) | N | `postal` | | UI label |
| `subdivision_label` | enum(state\|province\|county\|region\|prefecture\|area\|district\|department\|emirate\|island\|oblast\|parish\|do_si\|voivodeship) | N | `region` | | UI label |
| `city_label` | enum(city\|town\|suburb\|district\|post_town) | N | `city` | | |
| `requires_postal_code` | boolean | N | false | | |
| `requires_subdivision` | boolean | N | false | | e.g. US, CA, AU, BR, MX, IN, IT(province) |
| `is_active` | boolean | N | true | | False for sanctioned/unsupported (platform-level) |
| `data_version` | text | N | | | Source dataset version |
| `updated_at` | timestamptz | N | now() | | |

### 5.11 `country_subdivision` (G)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `code` | text | N | | PK, ISO 3166-2 (`PL-14`, `US-CA`) | |
| `country_code` | char(2) | N | | FK → `country.code` | |
| `name` | text | N | | | English/ISO name |
| `local_name` | text | Y | | | e.g. "mazowieckie" |
| `localized_names` | jsonb | N | `{}` | | |
| `short_code` | text | Y | | | Postal abbreviation used in address lines (`CA`, `NSW`) |
| `type` | text | N | | e.g. `state`, `voivodeship`, `province`, `autonomous_community` | |
| `parent_code` | text | Y | NULL | FK → `country_subdivision.code` | Hierarchies (ES regions → provinces) |
| `postal_code_regex` | text | Y | NULL | | Optional sub-pattern (US ZIP ranges) for consistency validation |
| `is_selectable` | boolean | N | true | | Whether shown in address pickers (top level of required subdivision) |
| `is_active` | boolean | N | true | | |
| `sort_order` | integer | N | 0 | | |

Indexes: `ix_subdivision_country (country_code, sort_order)`.

### 5.12 `currency` (G)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `code` | char(3) | N | | PK, ISO 4217 | |
| `numeric_code` | char(3) | N | | | |
| `name` | text | N | | | English name |
| `localized_names` | jsonb | N | `{}` | | CLDR |
| `symbol` | text | N | | | `zł`, `€`, `US$` |
| `narrow_symbol` | text | N | | | `zł`, `€`, `$` |
| `decimals` | smallint | N | 2 | 0–4 | Minor unit → rounding (01 §6.1) |
| `cash_rounding_increment` | numeric(10,4) | Y | NULL | | e.g. CHF 0.05 (POS cash only; informational for F16 POS apps) |
| `format_pattern` | text | N | `¤#,##0.00` | CLDR pattern fallback | Used when the viewer locale lacks a CLDR pattern |
| `is_active` | boolean | N | true | | Only active currencies selectable for channels |
| `updated_at` | timestamptz | N | now() | | |

### 5.13 `exchange_rate` (E)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | No public prefix; the API addresses rows by natural key `(base_currency, quote_currency, effective_from)` |
| `environment_id` | uuid | N | | | |
| `base_currency` | char(3) | N | | FK → `currency.code` | |
| `quote_currency` | char(3) | N | | FK → `currency.code`; ≠ base | |
| `rate` | numeric(20,10) | N | | > 0, ≤ 1e9 | 1 base = rate quote |
| `source` | enum(manual\|provider\|derived) | N | | | `derived` = inverse/cross computed at sync |
| `provider` | text | Y | NULL | e.g. `ecb`, `nbp`, `openexchangerates` | |
| `effective_from` | timestamptz | N | now() | | Rate applies from this instant |
| `effective_on` | date | N | `(effective_from AT TIME ZONE store tz)::date` | set at insert | Store-local date of the rate (used by F22 daily FX lookups `effective_on <= local_date`) |
| `fetched_at` | timestamptz | Y | NULL | | Provider fetch time |
| `note` | text | Y | NULL | ≤ 500 | |
| `created_at` | timestamptz | N | now() | | Immutable row (corrections = new row) |
| `created_by` | actor_ref | Y | | | |

Indexes: `uq_xr (environment_id, base_currency, quote_currency, effective_from)`; lookups use `(environment_id, base_currency, quote_currency, effective_from DESC)`.

### 5.14 `staff_notification_preference` (E)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `user_id` | uuid | N | | FK → `user_account.id` ON DELETE CASCADE | Must be a member with access to this env |
| `alert_type` | text | N | | ∈ staff alert catalog §5.14.1 | |
| `in_app` | boolean | N | catalog default | | Create `staff_notification` (F25) |
| `email` | boolean | N | catalog default | | Platform system mailer (not the merchant's F19 providers) |
| `slack` | boolean | N | false | requires `slack_target` | |
| `slack_target` | jsonb | Y | NULL | `{ "connection_id": "con_…", "channel": "#ops-alerts" }` or `{ "connection_id": "con_…", "user": "U012ABC" }` | F24 Slack connection |
| `delivery` | enum(immediate\|hourly_digest\|daily_digest) | N | `immediate` | digest applies to email & slack; in-app always immediate | |
| `channel_ids` | uuid[] | Y | NULL | ⊆ channels the user may access | NULL = all accessible channels |
| `config` | jsonb | N | `{}` | per-alert schema §5.14.1 | Thresholds (e.g. `min_total`) |
| `muted_until` | timestamptz | Y | NULL | | Temporary mute |
| `updated_at` | timestamptz | N | now() | | |

PK `(environment_id, user_id, alert_type)`. Missing row ⇒ catalog defaults (rows are created lazily on first change). Index `ix_snp_alert (environment_id, alert_type)` for router fan-out.

#### 5.14.1 Staff alert type catalog (static, versioned in code; F25 router uses it)

| `alert_type` | Source event(s) | Required permission to receive | Default (in-app / email) | `config` keys | Severity |
|---|---|---|---|---|---|
| `order.new` | `order.created` | `orders:read` | on / off | `min_total` (amount string, channel currency), `only_first_order` bool | info |
| `order.high_value` | `order.created` | `orders:read` | on / on | `min_total` (default 5× AOV computed) | info |
| `order.payment_failed` | `payment.transaction.failed` (order-linked) | `orders:read` | on / off | | warning |
| `order.awaiting_fulfillment_overdue` | scheduler: paid & unfulfilled > N h | `orders:fulfill` | on / on | `hours` (default 48) | warning |
| `order.cancelled_by_customer` | `order.cancelled` (actor=customer) | `orders:read` | on / off | | info |
| `order.return_requested` | `order.return.requested` | `returns:read` | on / on | | info |
| `payment.dispute_opened` | `payment.dispute.opened` | `payments:read` | on / on | | critical |
| `stock.low` | `stock.low` | `inventory:read` | on / off | `warehouse_ids` | warning |
| `variant.out_of_stock` | `variant.out_of_stock` | `inventory:read` | on / off | | warning |
| `review.submitted` | `review.submitted` | `reviews:read` | on / off | `max_rating` (only ≤ N stars) | info |
| `customer.gdpr_request` | `gdpr_request.created` (F14) | `customers:read` | on / on | | warning |
| `checkout.payment_stuck` | F16 checkout with charged amount and not completed > 30 min | `checkouts:read` | on / on | | critical |
| `import.finished` | F23 import job finished/failed | job owner only | on / on | | info |
| `export.ready` | F23 export ready | job owner only | on / on | | info |
| `bulk_operation.finished` | F23 | job owner only | on / off | | info |
| `translation_job.finished` | `translation_job.completed/failed` | job owner + `translations:write` | on / off | | info |
| `webhook.endpoint_failing` | F04 endpoint disabled / failure rate | `webhooks:read` | on / on | | critical |
| `app.problem` | F04 app problem reported / sync webhook circuit open | `apps:read` | on / on | | critical |
| `integration.unhealthy` | F24 connection health → error | `integrations:read` | on / on | | critical |
| `tax.calculation_failed` | `tax.calculation_failed` (F12) | `taxes:read` | on / on | | critical |
| `automation.error` | F19 journey step failures spike / provider rejected | `automations:read` | on / off | | warning |
| `messaging.deliverability` | F19 bounce/complaint rate threshold, sender domain unverified | `messages:read` | on / on | | warning |
| `gift_card.large_issue` | `gift_card.issued` above threshold | `gift_cards:read` | on / off | `min_amount` | info |
| `price_rule.run_finished` | `channel_price_rule.run_completed` (F12) | `price_lists:read` | on / off | | info |
| `environment.operation_finished` | F02 `environment_operation` done | `settings:read` | on / on | | info |
| `plan.limit_approaching` | F03 usage ≥ 80 % / 100 % of entitlement | `settings:read` | on / on | `percent` | warning |
| `mention` | F25 comment mention (staff note @user) | addressee | on / on | | info |

### 5.15 Per-channel settings tables owned by other modules (1:1 with `channel`)

F05 does **not** define these columns; it guarantees that a row exists for every channel (created in the same transaction as the channel) and that it is deleted with the channel.

| Table | Owner | Typical contents | Wizard defaults by `channel_type` (owner may refine) |
|---|---|---|---|
| `channel_inventory_settings` | F10 | allocation strategy, allocate_on, reservations, backorders | online_store: `prioritize_sorting_order`, allocate on order, reservations on (20 min); pos: allocate on order, no reservations; marketplace: reservations off |
| `channel_tax_config` | F12 | charge_taxes, prices_entered_with_tax, display_gross_prices, strategy, tax app, exceptions | Derived from `tax_configuration` + `default_country`: EU/UK/PL ⇒ gross in/gross display; US/CA ⇒ net/net + `tax_app` if one installed else flat_rates; b2b ⇒ display net |
| `channel_checkout_settings` | F15 | guest checkout, phone required, auto-complete paid, TTL, abandonment threshold, terms URL | b2b ⇒ guest checkout off; pos ⇒ auto-complete immediately, shipping not required |
| `channel_payment_settings` | F16 | default capture (authorize vs charge), mark-as-paid strategy, release funds TTL | US ⇒ authorize; others ⇒ charge |
| `channel_order_settings` | F18 | auto-confirm, auto-fulfill digital, mark-as-paid, draft expiry, edit window | b2b ⇒ auto-confirm off |

Also created/linked optionally by the wizard (non-1:1): `channel_warehouse` (F10), `shipping_zone_channel` (F17), `channel_payment_method` (F16), listings copied (F07 `product_channel_listing`, `variant_channel_listing`; F08 `collection_channel_listing`; F17 `shipping_method_channel_listing`), and `channel_price_rule` (F12).

### 5.16 ER diagram

```mermaid
erDiagram
    environment ||--|| store_settings : "1:1"
    store_settings ||--o{ store_settings_translation : "locale"
    environment ||--o{ environment_locale : enables
    environment ||--o{ channel : has
    channel ||--o{ channel_country : "sells to"
    channel ||--o{ channel_locale : offers
    environment_locale ||--o{ channel_locale : "is used by"
    country ||--o{ channel_country : ""
    country ||--o{ country_subdivision : has
    currency ||--o{ channel : "currency_code"
    currency ||--o{ exchange_rate : "base/quote"
    environment ||--o{ exchange_rate : stores
    channel ||--|| channel_inventory_settings : "F10"
    channel ||--|| channel_tax_config : "F12"
    channel ||--|| channel_checkout_settings : "F15"
    channel ||--|| channel_payment_settings : "F16"
    channel ||--|| channel_order_settings : "F18"
    environment ||--o{ translation_job : runs
    translation_job ||--o{ translation_job_item : contains
    environment ||--o{ translation_glossary_term : defines
    user_account ||--o{ staff_notification_preference : sets
    environment ||--o{ staff_notification_preference : scopes
```

---

## 6. Business rules & invariants

**Store settings**
- BR-F05-01 Exactly one `store_settings` row per environment; created by environment provisioning (F02 `environment.created` handler, synchronous in the provisioning transaction) and by environment clone (copied, except `vat_id_validation_status` reset to `unvalidated`).
- BR-F05-02 `timezone` must be a valid IANA zone; changing it does not rewrite stored timestamps; scheduled items stored as UTC remain unchanged; F22 daily rollups after the change use the new zone (historic rollups unchanged; UI shows a notice).
- BR-F05-03 In a **production** environment, `legal_name`, `legal_address` and `support_email` are required before the first channel can be activated (`SETTINGS_INCOMPLETE`, `details.missing = [...]`). Non-production environments have no such requirement.
- BR-F05-04 `number_formats` validation per §5.1.2; every format must render ≤ 32 chars with `{seq}` at 10 digits.
- BR-F05-05 Changing `weight_unit`/`dimension_unit` only affects display and input conversion; stored values unchanged.
- BR-F05-06 Asset references (`logo_asset_id`, etc.) register `asset_usage` rows (F09) with `entity_type='store_settings'`, field name; assets in use cannot be hard-deleted (F09).
- BR-F05-07 `storefront_api_enabled=false` is allowed in production only for users with `settings:write` and requires confirmation; emits `store_settings.updated` with `changes.storefront_api_enabled`.
- BR-F05-08 `data_retention` values are clamped by plan maxima (F03); values above plan max ⇒ `PLAN_LIMIT_EXCEEDED`.

**Channels**
- BR-F05-10 **Slug immutability**: `slug` is editable while `first_activated_at IS NULL` and the channel has no orders; afterwards immutable (`CHANNEL_SLUG_IMMUTABLE`). Rationale: storefronts, apps, webhooks filters and environment clone mapping key on slug. `code` follows the same rule if `number_formats` of any kind contains `{channel_code}`; otherwise `code` is editable.
- BR-F05-11 **Currency immutability**: `currency_code` is editable only while the channel has **no** `sales_order`, **no** `checkout` (any status), **no** `payment_transaction`, **no** `gift_card` usage in channel, and **no** `price_list` bound to it (`CHANNEL_CURRENCY_LOCKED`, details list blocking counts). When changed while listings exist, the request may include `listing_price_strategy ∈ {clear_prices (default — F07 BR-F07-30 sets `price_amount = NULL`), keep_amounts, convert_with_rate}`; `convert_with_rate` uses `exchange_rate` lookup (§8.7) and rounds to the new currency's decimals. All per-channel money rows owned by other modules (F07 listings, F13 voucher listings, F17 method listings) are updated via the provider hook `on_currency_changed` (§8.3) in the same transaction.
- BR-F05-12 Each channel has ≥ 1 `channel_country`; `default_country` ∈ `channel_country`. Removing a country that is the default is rejected (`CHANNEL_DEFAULT_COUNTRY_REQUIRED`).
- BR-F05-13 Each channel has ≥ 1 `channel_locale`; `default_locale` ∈ `channel_locale`; every `channel_locale.locale` is an active `environment_locale`.
- BR-F05-14 Exactly one channel per environment has `is_default=true` once ≥ 1 channel exists. Setting another default unsets the previous one atomically. The default channel cannot be deleted until another default is chosen (`CHANNEL_IS_DEFAULT`).
- BR-F05-15 Channel count ≤ plan entitlement `channels.max` (F03) counting status `active` + `inactive` (not `deleting`) ⇒ `PLAN_LIMIT_EXCEEDED`.
- BR-F05-16 **Inactive channel effects**: Storefront API calls with that channel return `CHANNEL_INACTIVE` (except `channel.get`, which returns `status`) — no catalog reads, no new checkouts, `checkout.complete` rejected; existing orders remain fully manageable in Admin API (fulfil, refund, cancel); automations (F19) do not enroll on storefront events from it (none arrive) but continue order-based journeys; scheduled publishing timestamps keep running; feeds/marketplace connectors bound to the channel pause sync (F24 receives `channel.status_changed`). Admin API can still create draft orders in an inactive channel (useful for B2B/manual), flagged with a warning.
- BR-F05-17 Activation preconditions (`CHANNEL_NOT_READY`, `details.checks`): BR-F05-03 satisfied (production); ≥ 1 country; all five 1:1 settings rows exist; at least one warning-level readiness check is *reported* but not blocking: no warehouse assigned, no shipping zone covering any channel country, no payment method, no published product, tax config incomplete (flat rates missing for a channel country with `charge_taxes=true`). Blocking: missing settings rows; currency inactive.
- BR-F05-18 Channel-restricted staff (F02 `role_assignment.channel_ids`) can read a channel only if it is in their allowed set; they cannot create/delete channels or edit countries/currency (require unrestricted `channels:write`), but may edit settings of allowed channels if their role grants `channels:write`.
- BR-F05-19 **Channel deletion** (§8.4): rejected while `is_default`; if the channel has orders, checkouts (active), or payment transactions, the request MUST specify `migrate_to_channel_id` with **identical `currency_code`** (`CHANNEL_MIGRATION_CURRENCY_MISMATCH`) and status ≠ deleting; otherwise `CHANNEL_HAS_ORDERS`. Production deletion requires `confirm_slug` equal to the channel slug. Gift cards are currency-scoped (not channel) — unaffected.
- BR-F05-20 `owner_app_id` set ⇒ updates by other actors to `status`, `currency_code`, countries are allowed but show a warning "Managed by app X"; the app receives `channel.updated`.
- BR-F05-21 URL template validation per §5.2.1; templates referencing `{locale}` render the *message locale* (F19) or the request locale (API), lowercased.
- BR-F05-22 `allowed_origins` entries must be https origins without path (`https://shop.example.pl`); `http://localhost:*` permitted in non-production.

**Locales & translations**
- BR-F05-30 Exactly one `environment_locale.is_default`. The default locale can be changed only via `environment_locale.change_default` (§8.8), a long-running operation that swaps base columns and translation rows; plain update rejected (`DEFAULT_LOCALE_CHANGE_REQUIRES_OPERATION`).
- BR-F05-31 Max 50 environment locales (plan may lower: entitlement `locales.max`). Locale tags are canonicalized (`pl-pl` → `pl-PL`, `zh-hant-tw` → `zh-Hant-TW`) and must be in the CLDR list.
- BR-F05-32 Removing (deleting) an environment locale requires no `channel_locale` referencing it (`DEPENDENCY`); translations in that locale are deleted asynchronously (soft: kept 30 days, restorable by re-adding). Deactivating (`is_active=false`) keeps translations and removes nothing.
- BR-F05-33 Translations can only be written for active non-default locales (`TRANSLATION_LOCALE_INVALID`). Writing the default locale is done via the entity's own update operation.
- BR-F05-34 Each translated field obeys the same max length and format constraints as its source field (rich text sanitized identically, 01 §5). Empty string = "no translation for this field" (stored NULL).
- BR-F05-35 `source_hash` is computed server-side at write time from current source values (§8.6.2); clients cannot set it. `outdated = (source_hash ≠ current_source_hash)`.
- BR-F05-36 Storefront reads return only `published` translations; Admin reads return drafts when `include_drafts=true`. A translation row with `status=draft` never shadows a published value — there is a single row per (entity, locale), so publishing replaces; editing a published translation creates no separate draft unless the client sets `status=draft` explicitly (then storefront falls back until republished). Default status when the client omits it: human saves ⇒ `published`; machine output ⇒ `draft` unless the job has `publish_mode=auto_publish`.
- BR-F05-37 Slug translation is out of scope in v1 unless the owning module defines a `slug` [T] field (`translate_slugs` setting only affects LLM job field selection if such fields exist).
- BR-F05-38 Translation jobs: max 3 concurrently running per environment; monthly MT/LLM characters ≤ `translation_settings.max_monthly_characters` and plan entitlement (`TRANSLATION_QUOTA_EXCEEDED`). Characters are metered to F03 meter `mt_characters`.
- BR-F05-39 Glossary enforcement: during QA, if a source contains a glossary term (word-boundary match, case per flag) and the target lacks the required translation (or altered a do-not-translate term), the item gets `GLOSSARY_VIOLATION` (non-blocking, reviewer sees it).
- BR-F05-40 Placeholders and markup preserved: `{{…}}` Liquid tokens, `%s`, URLs, HTML/inline marks and rich-text block structure must be preserved 1:1 (block count & types equal) — otherwise `PLACEHOLDER_MISMATCH` / `MARKUP_MISMATCH`; items with `MARKUP_MISMATCH` cannot be auto-published.
- BR-F05-41 v1 jobs translate only from the default locale (pivot translation from another locale is future work).
- BR-F05-42 Translation of entities the actor cannot read is impossible: translation permissions (`translations:*`) apply in addition to the entity read permission (`products:read`, `pages:read`, …).

**Reference data**
- BR-F05-50 `country`, `country_subdivision`, `currency` are platform-global, read-only to tenants; updated only by platform release migrations. Deactivating a country/currency platform-wide never breaks existing data (channels keep referencing; new selections blocked).
- BR-F05-51 Exchange rates are immutable rows; a correction inserts a new row with a later `effective_from` (or the same `effective_from` via `exchange_rate.replace` which marks the old row superseded by deleting it only if not referenced by any `channel_price_rule_run` snapshot — otherwise `DEPENDENCY`).
- BR-F05-52 Rate lookup `rate(base, quote, at)` returns the row with greatest `effective_from ≤ at`; if none: inverse (`1/rate(quote, base, at)`) when `derive_inverse`; then cross via `exchange_rate_settings.base_currency`; else `EXCHANGE_RATE_NOT_FOUND`. Same currency ⇒ 1.
- BR-F05-53 Provider sync writes rows with `effective_from` = provider's rate date (e.g. ECB reference date 16:00 CET) and is idempotent on `(base, quote, effective_from)`. Sync failures do not delete existing rates; after 3 consecutive failures emit staff alert `integration.unhealthy`.
- BR-F05-54 Rates differing > 10 % from the previous rate for the same pair are stored but flagged (`details.anomaly=true` in event); F12 auto-sync price rules pause on anomaly until a user confirms (F12 BR).

**Staff notification preferences**
- BR-F05-60 A user can read/write only their own preferences unless they hold `settings:write` (admins can view others' preferences read-only, and reset them to defaults).
- BR-F05-61 Delivery requires the user to currently hold the alert's required permission and channel access; preferences of users who lose access are kept but ignored.
- BR-F05-62 Slack delivery requires `slack_target.connection_id` to reference an active F24 Slack connection in the same environment.
- BR-F05-63 `channel_ids` filter is intersected with the user's accessible channels at delivery time.

---

## 7. State machines

### 7.1 Channel status

```mermaid
stateDiagram-v2
    [*] --> inactive : channel.create
    inactive --> active : channel.activate [readiness blocking checks pass]
    active --> inactive : channel.deactivate
    inactive --> deleting : channel.delete [migration validated]
    active --> deleting : channel.delete [force_deactivate=true]
    deleting --> [*] : deletion operation completed (row removed)
    deleting --> inactive : deletion operation failed (rolled back)
```
- `deleting` is transient: storefront treats it as inactive, all writes except the deletion operation are rejected (`CHANNEL_BEING_DELETED`).

### 7.2 Environment locale lifecycle

```mermaid
stateDiagram-v2
    [*] --> active : environment_locale.add
    active --> inactive : environment_locale.update(is_active=false) [not default, not in channel_locale]
    inactive --> active : environment_locale.update(is_active=true)
    active --> removed : environment_locale.remove [not default, no channel_locale]
    inactive --> removed : environment_locale.remove
    removed --> active : environment_locale.add within 30 days (translations restored)
    removed --> [*] : purge after 30 days
```

### 7.3 Translation job

```mermaid
stateDiagram-v2
    [*] --> draft : create
    draft --> estimating : estimate / start
    estimating --> ready : estimate computed
    estimating --> failed : scope resolution error
    ready --> queued : start [quota ok]
    queued --> running : worker picks up
    running --> awaiting_review : all items processed & publish_mode=review & ≥1 translated
    running --> completed : all items processed & publish_mode=auto_publish & 0 failed
    running --> completed_with_errors : auto_publish & some failed
    running --> failed : provider fatal (auth error, quota) before any item
    awaiting_review --> completed : all items approved/rejected/published
    queued --> cancelled : cancel
    running --> cancelled : cancel (processed items kept)
    ready --> cancelled : cancel
    draft --> cancelled : cancel
    note right of draft : provider=agency_export: running = export generated,\nawaiting_review starts when import asset uploaded
```

### 7.4 Translation job item

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> skipped : already translated & up to date (mode rules)
    pending --> translated : provider returned text
    pending --> failed : provider error after 3 retries
    failed --> pending : retry_failed
    translated --> approved : reviewer approves (optionally edited)
    translated --> rejected : reviewer rejects
    approved --> published : publish (writes *_translation status=published)
    translated --> published : auto_publish & no blocking QA issue
    rejected --> pending : re-translate
```
Note: on `translated` (review mode) the item is also written to the entity's `*_translation` table as `status=draft, translated_by=machine` **only if no published human translation exists** for that (entity, locale); otherwise it stays in the job item until approved (prevents overwriting human work with drafts).

---

## 8. Algorithms & computations

### 8.1 Environment provisioning defaults (called by F02)

```
on environment provisioned(env, store, region):
  default_country = region_default_country(region)  # eu-central → store.default_country ?? "DE"; us-east → "US"
  insert store_settings(env, store_name = store.name, timezone = store.timezone ?? region_tz,
                        default_country, number_formats = DEFAULT_NUMBER_FORMATS, …defaults)
  insert environment_locale(env, locale = store.default_locale ?? "en", is_default = true)
  # No channel is created automatically except when the environment is created from the
  # onboarding wizard (F25) which calls channel.create with the user's answers.
  if env cloned from source_env:
     copy store_settings, environment_locale, channel (+country, +locale; status preserved —
          payments are forced into test mode by T-3 in non-production targets),
          translation_glossary_term, exchange_rate (latest row per pair only)
     each provider.clone_channel_settings(source_channel, target_channel)
```

### 8.2 Channel creation (wizard & API)

Input (`channel.create`):
```json
{
  "name": "EU – EUR", "slug": "eu", "code": "EU", "channel_type": "online_store",
  "currency_code": "EUR", "default_country": "DE",
  "countries": ["DE","AT","FR","NL","BE","IT","ES","IE","FI","PT"],
  "locales": ["en","de-DE","fr-FR"], "default_locale": "en",
  "storefront_base_url": "https://shop.example.eu",
  "url_templates": { "product": "{base_url}/{locale_short}/p/{product_slug}" },
  "settings_overrides": {
     "channel_tax_config": { "prices_entered_with_tax": true, "display_gross_prices": true },
     "channel_checkout_settings": { "allow_guest_checkout": true }
  },
  "warehouse_ids": ["wh_berlin", "wh_poznan"],
  "shipping_zone_ids": ["shz_eu"],
  "payment_method_ids": ["pgc_stripe:card", "pgc_stripe:klarna"],
  "copy_from": {
     "channel_id": "chn_pl",
     "listings": true,
     "publish_state": "unpublished",
     "prices": { "strategy": "convert", "rate_source": "latest", "markup_percent": 5, "rounding": "up_to_99" },
     "collections": true, "shipping_method_prices": false, "promotions": false
  },
  "activate": false
}
```

```
function channel_create(input, actor):
  authorize(actor, "channels:write", unrestricted=true)
  validate fields (BR-F05-10..22); ensure plan limit (BR-F05-15)
  ensure locales ⊆ active environment_locale; countries active; currency active
  tx begin
    ch = insert channel(status=inactive, is_default = (no other channel exists))
    insert channel_country rows (sort by input order); channel_locale rows
    for provider in CHANNEL_SETTINGS_PROVIDERS (F10, F12, F15, F16, F18) in this order:
        defaults = provider.defaults_for(ch, channel_type, default_country, store_settings)
        provider.create(tx, ch, merge(defaults, input.settings_overrides[provider.table]))
    if warehouse_ids:      F10.assign_warehouses(tx, ch, warehouse_ids)       # sort = input order
    if shipping_zone_ids:  F17.assign_zones(tx, ch, shipping_zone_ids)
    if payment_method_ids: F16.enable_methods(tx, ch, payment_method_ids)
    emit channel.created
  tx commit
  if input.copy_from:   # may be large → async
     op = F23.bulk_operation.create(kind="channel_copy_listings", params=copy_from, target=ch)
     # F07 copies product/variant listings; prices via F12 channel_price_rule one_time apply
  if input.activate: channel_activate(ch)   # may return readiness errors; channel still created
  return ch (+ bulk_operation id)
```

Price conversion when copying uses F12's channel price derivation algorithm (F12 §8) with `mode=one_time`; F05 only passes parameters.

### 8.3 `ChannelSettingsProvider` contract (implemented by F10, F12, F15, F16, F18)

```
interface ChannelSettingsProvider {
  table: string                                   # e.g. "channel_tax_config"
  defaults_for(channel, channel_type, default_country, store_settings) -> object
  create(tx, channel, values) -> void             # MUST insert exactly one row; validation errors abort the channel create
  clone(tx, source_channel, target_channel) -> void   # environment clone & "duplicate channel"
  on_currency_changed(tx, channel, old_ccy, new_ccy, strategy, rate?) -> void  # convert/clear money columns owned by the module
  delete_blockers(channel) -> [ {code, count, message} ]   # used by channel.delete preflight
  migrate(tx, from_channel, to_channel, batch) -> int        # move rows (orders, checkouts…) — only F15, F16, F18 implement non-trivially
  delete(tx, channel) -> void                     # remove module rows for the channel
}
```
Other modules with channel-scoped rows (F07 listings, F08 collection listings, F11 placements, F13 promotion_rule_channel/voucher_channel_listing, F12 price lists, F17 zone/method listings, F19 notification_setting, F22 search_settings, F02 role_assignment.channel_ids) implement the subset `{clone, on_currency_changed, delete_blockers, delete}` and register in the same provider registry with `is_one_to_one=false`.

### 8.4 Channel deletion with migration

```
function channel_delete(channel_id, migrate_to_channel_id?, confirm_slug?, force_deactivate=false):
  ch = load; authorize unrestricted channels:delete
  if ch.is_default: error CHANNEL_IS_DEFAULT
  if env.type == production and confirm_slug != ch.slug: error CONFIRMATION_REQUIRED
  if ch.status == active and not force_deactivate: error CHANNEL_ACTIVE ("deactivate first or pass force_deactivate")
  blockers = Σ provider.delete_blockers(ch)          # orders, active checkouts, transactions, price lists, open returns
  needs_migration = any blocker.code in {HAS_ORDERS, HAS_CHECKOUTS, HAS_TRANSACTIONS}
  if needs_migration:
     require migrate_to_channel_id; target = load
     if target.currency_code != ch.currency_code: error CHANNEL_MIGRATION_CURRENCY_MISMATCH
     if target.id == ch.id or target.status == deleting: error INVALID
  ch.status = deleting; emit channel.status_changed
  op = environment-scoped async operation (F23 bulk_operation kind="channel_delete") :
     for provider in [F15 checkouts, F16 transactions, F18 orders/returns/refunds/invoices] :
        loop provider.migrate(tx, ch, target, batch=500) until 0    # sets channel_id = target
        # F18 writes order_event "channel_migrated" {from, to}; order totals/currency unchanged
     for provider in all providers (reverse dependency order): provider.delete(tx, ch)
     delete channel_country, channel_locale, channel row
     emit channel.deleted {migrated_to: target?.id, counts}
  on failure: rollback current batch, status := inactive, emit staff alert environment.operation_finished(failed)
```
Notes: active checkouts in migration are moved but their prices are marked expired (`prices_expire_at = now()`) so they recompute in the target channel (shipping/payment availability may differ). Analytics rollups (F22) keep historic rows with the deleted channel id and its name snapshot (F22 stores `channel_name` in rollup dimension).

**Build notes (F05.6, as built):**
- `channel.delete` runs to completion inside the request transaction and returns `{ id, bulk_operation_id: null, status: 'completed', migrated_to_channel_id, migrated_counts }` (no F23 bulk operation yet, as with `environment_locale.change_default`). A failure rolls the whole request back, so the channel never stays in `deleting`. It is `POST /channel/{id}/delete`, because it takes a body; `channel.delete_preflight` is `GET /channel/{id}/delete-preflight`.
- Order of checks: `CHANNEL_BEING_DELETED`, then `CHANNEL_IS_DEFAULT`, then `CONFIRMATION_REQUIRED` (production, `confirm_slug`), then `CHANNEL_ACTIVE` (unless `force_deactivate`). A given target is then validated (`CHANNEL_MIGRATION_CURRENCY_MISMATCH`; the channel itself or one in `deleting` → `INVALID`). If no target is given but there are migration blockers, the request fails with `CHANNEL_HAS_ORDERS` (details carry the blockers).
- Migration blockers are `HAS_ORDERS` (F18), `HAS_CHECKOUTS` (F15: `active` and `completing` checkouts) and `HAS_TRANSACTIONS` (F16). F13 reports `PROMOTION_RULES` and `VOUCHERS`; these rows are removed with the channel and do not block.
- `migrate` runs for every provider that has it, in registry order, in batches of 500 until it returns 0:
  - F15 moves all checkouts, because completed ones are linked from orders; open checkouts get `prices_expire_at = now()`.
  - F16 moves `payment_transaction`.
  - F18 moves `sales_order` and writes one `channel_migrated` order event per order (`data {from, to}`, actor `system`).
  - F10 moves `stock_reservation` and `stock_allocation`.
  - F13 (`ChannelDiscountsProvider`, not 1:1) moves redemptions and adds `discount_daily_stat` rows into the target's rows for the same day and source. It also repoints gift cards bought in, or usable in, the channel.
- Without a target, F13 drops its stats and clears `gift_card.bought_in_channel_id`. Every other channel-scoped table cascades.
- Not built: removing the id from F02 `role_assignment.channel_ids` (a stale id grants nothing), the §12.11 modals, and the failure staff alert.

### 8.5 Locale fallback chain

```
function fallback_chain(requested_locale, channel?):
  chain = []
  L = canonicalize(requested_locale)
  add(chain, L) if L is active env locale
  while L has explicit fallback_locale F (environment_locale) and F not in chain: add(F); L = F
  base = language_subtag(requested_locale)               # "pl-PL" → "pl"
  if base is active env locale: add(chain, base)
  for any active env locale X with language_subtag(X) == base (sorted by sort_order): add(chain, X)   # "de-AT" request, have "de-DE"
  if channel: add(chain, channel.default_locale)
  add(chain, env_default_locale)                         # source values (base columns)
  return dedupe(chain)

function resolve_field(entity, field, requested_locale, channel, include_drafts=false):
  for loc in fallback_chain(requested_locale, channel):
     if loc == env_default_locale: return entity.field (+ meta {locale: loc, is_fallback: loc != requested})
     t = translation(entity, loc)
     if t and t.field not null and (t.status == published or include_drafts): return t.field
  return entity.field
```
- Fallback is per **field** (a translation row may have name but no description).
- Storefront requests without a locale use `channel.default_locale`. A requested locale not in `channel_locale` is accepted for reads (resolved via chain) but the response header/field `resolved_locale` reports what was used; `checkout.language` must be a channel locale (F15, `LOCALE_NOT_IN_CHANNEL`).
- Notification locale (F19): `checkout/order.language` → customer.locale → channel.default_locale.

### 8.6 Translation model

#### 8.6.1 Translatable entity registry (code-level, owned by F05; tables owned by each module)

Each module registers: `entity_type`, `table`, `translation_table`, `fields: [{name, kind: plain|rich_text|seo_title|seo_description|alt, max_length}]`, `read_permission`, `list_operation` (for filters), `display_name_field`, `admin_url_template`.

| entity_type | Translation table (owner) | [T] fields | In registry? |
|---|---|---|---|
| `product` | `product_translation` (F07) | name, description (rich), short_description, seo_title, seo_description, slug (localized, F07) | yes |
| `product_variant` | `product_variant_translation` (F07) | name | yes |
| `attribute` | `attribute_translation` (F06) | name, (input help text if F06 defines) | yes |
| `attribute_value` | `attribute_value_translation` (F06) | name, rich_text, plain_text | yes |
| `category` | `category_translation` (F08) | name, description (rich), background_alt, seo_title, seo_description, slug (localized, F08) | yes |
| `collection` | `collection_translation` (F08) | name, description (rich), seo_title, seo_description | yes |
| `brand` | `brand_translation` (F08) | name, description (rich), seo_title, seo_description | yes |
| `asset` | `asset_translation` (F09) | alt, title | yes |
| `promotion` | `promotion_translation` (F13) | name (customer-facing label), description | yes |
| `shipping_method` | `shipping_method_translation` (F17) | name, description | yes |
| `page` | `page_translation` (F21) | title, content (rich), seo_title, seo_description | yes |
| `menu_item` | `menu_item_translation` (F21) | name | yes |
| `store_settings` | `store_settings_translation` (F05) | store_description, header_text, support_hours, sender_name, email_footer_text, maintenance_message | **NEW** (§5.6) |
| `product_media` | `product_media_translation` (F07, NEW in F07) | alt, caption | F07 NEW |
| `voucher` | — | name (customer-facing) | not in registry → Q1 |
| `promotion_rule` | — | name/label shown in cart | not in registry → Q1 |
| `page_type`, `product_type` | — | name (internal only) | not translatable (internal) |
| `loyalty_program`, `loyalty_tier`, `loyalty_earn_rule`, `loyalty_reward`, `referral_program` | `<entity>_translation` (F20, NEW in F20) | program: name, points_name, points_name_singular, description; others: name, description (+ cta, share_message) | F20 NEW |
| `subscription_topic` | — | name, description (preference center) | not in registry → Q1 (F19) |
| `return_reason` | — | label (customer return portal) | not in registry → Q1 (F18) |
| `warehouse` | — | pickup instructions (click & collect) | not in registry → Q1 (F10) |
| `message_template` | own per-locale variants (F19 model) | subject, body | handled by F19, coverage shown in F05 dashboard via F19 adapter |

The generic translation API (§9.3) works for every registered entity type; modules MUST NOT build bespoke translation endpoints (they may add aliases).

#### 8.6.2 `source_hash`

```
function source_hash(entity_type, entity):
  fields = registry[entity_type].fields (sorted by name)
  canon = { f.name: normalize(entity[f.name], f.kind) for f in fields }
  # normalize: plain → NFC trimmed string or null; rich_text → canonical JSON of blocks with
  #            data keys sorted, block ids removed, whitespace collapsed
  return hex(sha256(canonical_json(canon)))
```
Translation rows store `source_hash` at save time (row-level). The dashboard computes **field-level** staleness by comparing current per-field hashes `sha256(normalize(value))` with the per-field hashes stored at save time, when the translation table provides the optional column `field_source_hashes jsonb` (recommended extension, Q2). Without it, staleness is row-level.

#### 8.6.3 Coverage computation

```
coverage(locale, entity_type?, channel?) =
  translated_fields / translatable_fields
  where translatable_fields = Σ over entities in scope of count(non-empty source fields)
        translated_fields   = Σ count(fields with non-empty published translation AND row not outdated)
  scope: entities visible in channel (published listing) when channel given; else all non-deleted entities
```
Materialized nightly + incrementally on translation/entity change into an in-memory/cache structure (no table) keyed `(environment_id, locale, entity_type)`; exposed via `translation.coverage`. Accuracy target: refreshed ≤ 5 min after change.

#### 8.6.4 Translation write

```
function translation_upsert(entity_type, entity_id, locale, fields, status?, translated_by="human", expected_version?):
  reg = registry[entity_type]; authorize translations:write + reg.read_permission (+ channel access if entity is channel-bound)
  validate locale active & ≠ default (BR-F05-33); validate fields ⊆ reg.fields; validate lengths/sanitize (BR-F05-34)
  entity = load(entity_id)
  row = upsert reg.translation_table (entity_id, locale):
          fields (merge: omitted fields unchanged; null clears), translated_by,
          status = status ?? (translated_by == human ? published : draft),
          source_hash = source_hash(entity_type, entity), updated_at = now()
  emit translation.updated { entity_type, entity_id, locale, fields_changed, status }
  owner_module.emit(<entity>.updated, changes.translations = [locale])   # contract with F22 A-6 (search reindex)
  if status transitioned to published: emit translation.published
  invalidate storefront cache keys for (entity, locale); F22 search reindex (entity, locale)
```

### 8.7 Exchange-rate lookup & sync

```
function rate(base, quote, at=now()):
  if base == quote: return 1
  r = latest exchange_rate where (base, quote) and effective_from <= at
  if r: return r.rate
  if settings.derive_inverse: r = latest (quote, base); if r: return round(1 / r.rate, 10)
  if settings.derive_cross_via_base and B = settings.base_currency:
     return rate(B, quote, at) / rate(B, base, at)
  raise EXCHANGE_RATE_NOT_FOUND {base, quote, at}

job exchange_rate_sync (schedule per settings, store timezone):
  quotes = provider.fetch(settings.base_currency, pairs)          # ECB: daily XML, NBP: table A
  for (b, q, value, rate_date) in quotes:
     prev = latest(b, q)
     insert if not exists (b, q, effective_from = rate_date_at_provider_publication_time)
     anomaly = prev and abs(value/prev.rate - 1) > 0.10
  emit exchange_rate.updated { pairs: [...], anomalies: [...] }
```

### 8.8 Changing the default (source) locale

Long-running operation (`environment_locale.change_default`, tracked as F23 bulk_operation `locale_swap`):
1. Preconditions: new locale active; coverage of new locale ≥ 95 % for products, categories, collections, pages, attribute values (else `DEFAULT_LOCALE_COVERAGE_TOO_LOW` unless `force=true`).
2. For each registered entity type, in batches of 500, in one transaction per batch: swap base column values with the new-locale translation values; write the old base values as a translation row for the old default locale (`status=published, translated_by=human`); delete the new-locale translation row; recompute `source_hash` for all other translations of the entity (they become **not outdated** only if their stored hash equals the hash of the *new* source — practically they all become outdated; the operation offers `mark_existing_up_to_date=true` to rewrite hashes).
3. Set flags; emit `environment_locale.default_changed`.
4. Storefront reads during the operation are consistent per entity (batch transactions); dashboard shows a banner and blocks translation edits.

### 8.9 Staff alert routing (preference resolution; executed by F25 router)

```
function recipients(alert_type, event):
  cat = ALERT_CATALOG[alert_type]
  channel_id = event.data.channel_id ?? null
  for member in environment members with access to env:
     if not has_permission(member, cat.required_permission, env, channel_id): continue
     pref = staff_notification_preference(env, member.user, alert_type) ?? cat.defaults
     if pref.muted_until > now(): continue
     if channel_id and pref.channel_ids and channel_id not in pref.channel_ids: continue
     if not cat.config_predicate(pref.config, event): continue            # e.g. total ≥ min_total
     yield (member.user, pref.in_app, pref.email, pref.slack ? pref.slack_target : null, pref.delivery)
  + store_settings.staff_alert_extra_recipients for alert types flagged `allow_extra_recipients`
    (order.new, order.high_value, order.return_requested, stock.low) → email only, immediate
```

---

## 9. API

Conventions per 01 §11: all writes accept `expected_version` (where the resource has `version`) and `Idempotency-Key`; lists are cursor-paginated (`first` ≤ 100, `after`), accept `filter`, `sort`, `search`. MCP tool name = op name with `_`. Errors list only module-specific codes in addition to standard ones (`NOT_FOUND`, `INVALID`, `REQUIRED`, `UNIQUE`, `CONFLICT`, `PERMISSION_DENIED`, `PLAN_LIMIT_EXCEEDED`, `DEPENDENCY`, `STATE_TRANSITION`).

### 9.1 Store settings (Admin)

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `store_settings.get` | `locale?` (returns translated [T] fields + `translations` summary) | StoreSettings (all columns; `default_locale` derived from `environment_locale`) | `settings:read` | — | |
| `store_settings.update` | Any subset of writable columns; `expected_version` | StoreSettings | `settings:write` | `store_settings.updated` (`changes`) | `NUMBER_FORMAT_INVALID`, `NUMBER_FORMAT_NOT_UNIQUE`, `NUMBER_SEQUENCE_DECREASE`, `URL_TEMPLATE_UNKNOWN_PLACEHOLDER`, `URL_TEMPLATE_INVALID`, `ASSET_NOT_FOUND`, `ASSET_KIND_INVALID`, `VAT_ID_FORMAT_INVALID`, `PLAN_LIMIT_EXCEEDED` |
| `store_settings.validate_vat_id` | — (uses stored `vat_id`) | `{status, name?, address?, consultation_number?, checked_at}` | `settings:write` | `store_settings.updated` | `VAT_VALIDATION_UNAVAILABLE` (VIES down; status unchanged) |
| `store_settings.preview_number` | `kind`, `format?`, `channel_id?`, `at?` | `{ example: "PL-2026-000124", next_value }` | `settings:read` | — | `NUMBER_FORMAT_INVALID` |
| `store_settings.render_url` | `channel_id`, `template_key`, `values{}` , `locale?` | `{ url }` | `settings:read` | — | `URL_TEMPLATE_MISSING` |
| `store_settings.translate` | `locale`, fields subset, `status?` | StoreSettingsTranslation | `translations:write` | `translation.updated` | as §9.3 |

Example `store_settings.update` input:
```json
{
  "expected_version": 7,
  "legal_name": "Example Sp. z o.o.",
  "vat_id": "PL5250001009",
  "company_identifiers": [{ "type": "regon", "value": "012345678", "country": "PL" }],
  "legal_address": { "street_address_1": "ul. Prosta 1", "city": "Warszawa", "postal_code": "00-001", "country": "PL" },
  "timezone": "Europe/Warsaw",
  "number_formats": { "order": { "format": "{channel_code}-{yyyy}-{seq:6}", "start": 1, "reset": "yearly", "scope": "channel" } }
}
```

### 9.2 Channels (Admin)

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `channel.list` | filter `{status[], currency_code[], channel_type[], country, ids[]}`, sort `name\|sort_order\|created_at`, search (name/slug/code) | Channel[] (+ counts: orders_30d, active_products) | `channels:read` (restricted staff: only allowed) | — | |
| `channel.get` | `id` \| `slug` | Channel + countries + locales + readiness summary + settings references (ids of 1:1 rows) | `channels:read` | — | |
| `channel.create` | §8.2 input | Channel + `bulk_operation_id?` + `activation?` `{activated, error?}` (set when `activate` was asked; a refused activation leaves the channel created and inactive) | `channels:write` (unrestricted) | `channel.created` | `CHANNEL_CURRENCY_INACTIVE`, `COUNTRY_INACTIVE`, `LOCALE_NOT_ENABLED`, `CHANNEL_DEFAULT_COUNTRY_REQUIRED`, `URL_TEMPLATE_*`, `PLAN_LIMIT_EXCEEDED`, provider validation errors prefixed by table (`field: settings_overrides.channel_tax_config.strategy`) |
| `channel.update` | `id`, writable fields (name, slug*, code*, description, channel_type, currency_code* + `listing_price_strategy`, default_country, default_locale, timezone, storefront_base_url, url_templates, allowed_origins, color, sort_order, external_reference, metadata) | Channel | `channels:write` | `channel.updated` (`changes`); `channel.currency_changed` if currency | `CHANNEL_SLUG_IMMUTABLE`, `CHANNEL_CODE_IMMUTABLE`, `CHANNEL_CURRENCY_LOCKED`, `EXCHANGE_RATE_NOT_FOUND` |
| `channel.set_countries` | `id`, `countries[]` (full replace, ordered) | Channel | `channels:write` (unrestricted) | `channel.updated` (`changes.countries`) | `CHANNEL_DEFAULT_COUNTRY_REQUIRED`, `COUNTRY_INACTIVE` |
| `channel.set_locales` | `id`, `locales[]` (ordered), `default_locale` | Channel | `channels:write` | `channel.updated` | `LOCALE_NOT_ENABLED` |
| `channel.activate` | `id` | Channel + readiness report | `channels:write` | `channel.status_changed` {from, to} | `CHANNEL_NOT_READY` (details.checks), `SETTINGS_INCOMPLETE` |
| `channel.deactivate` | `id`, `reason?` | Channel | `channels:write` | `channel.status_changed` | |
| `channel.readiness` | `id` | `{ checks: [{key, level: blocking\|warning\|ok, message, fix_link}] }` | `channels:read` | — | |
| `channel.set_default` | `id` | Channel | `channels:write` (unrestricted) | `channel.updated` | `CHANNEL_INACTIVE` (default must be active once any channel is active) |
| `channel.reorder` | `ids[]` | Channel[] | `channels:write` | — | |
| `channel.delete_preflight` | `id` | `{ blockers: [{code, count, message}], requires_migration, eligible_targets: [chn…] }` | `channels:delete` | — | |
| `channel.delete` | `id`, `migrate_to_channel_id?`, `confirm_slug?`, `force_deactivate?` | `{ bulk_operation_id }` | `channels:delete` (unrestricted) | `channel.status_changed` → `channel.deleted` | `CHANNEL_IS_DEFAULT`, `CHANNEL_ACTIVE`, `CHANNEL_HAS_ORDERS`, `CHANNEL_MIGRATION_CURRENCY_MISMATCH`, `CONFIRMATION_REQUIRED`, `CHANNEL_BEING_DELETED` |
| `channel.duplicate` | `id`, `name`, `slug?`, `code?` (derived from the name when omitted), `copy_listings` bool, `currency_code?` (if different ⇒ requires price strategy; refused with `INVALID` until F05.5) | Channel + bulk op | `channels:write` | `channel.created` | as create |
| `channel.settings_defaults` | `channel_type?`, `default_country?`, `currency_code?` | `{ providers: [{table, module, defaults}], assignments: {warehouses, shipping_zones, payment_methods} }` — what each registered §8.3 provider starts with, and which assignments a module accepts (F05.4, for the wizard) | `channels:read` | — | |
| `channel.render_url` | `id`, `template_key`, `values`, `locale?` | `{url}` | `channels:read` | — | `URL_TEMPLATE_MISSING` |

Channel resource (API shape):
```json
{
  "id": "chn_5f2K…", "name": "PL – PLN", "slug": "pl", "code": "PL", "channel_type": "online_store",
  "currency_code": "PLN", "default_country": "PL", "default_locale": "pl-PL",
  "countries": [{ "code": "PL", "name": "Poland" }], "locales": ["pl-PL", "en"],
  "status": "active", "is_default": true, "first_activated_at": "2026-03-01T09:00:00Z",
  "timezone": null, "storefront_base_url": "https://sklep.example.pl",
  "url_templates": { "product": "{base_url}/p/{product_slug}" },
  "effective_url_templates": { "...": "merged with store defaults" },
  "allowed_origins": [], "owner_app_id": null, "color": "#DC2626", "sort_order": 0,
  "has_orders": true, "settings": {
     "inventory": "channel_inventory_settings", "tax": "channel_tax_config",
     "checkout": "channel_checkout_settings", "payment": "channel_payment_settings", "order": "channel_order_settings"
  },
  "version": 12, "metadata": {}, "created_at": "…", "updated_at": "…"
}
```

### 9.3 Locales & translations (Admin)

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `environment_locale.list` | — | EnvironmentLocale[] (+ coverage %) | `settings:read` | — | |
| `environment_locale.add` | `locale`, `display_name?`, `fallback_locale?`, `sort_order?` | EnvironmentLocale | `settings:write` | `environment_locale.added` | `LOCALE_UNKNOWN`, `UNIQUE`, `PLAN_LIMIT_EXCEEDED` |
| `environment_locale.update` | `locale`, `display_name?`, `fallback_locale?`, `is_active?`, `sort_order?` | EnvironmentLocale | `settings:write` | `environment_locale.updated` | `LOCALE_FALLBACK_CYCLE`, `LOCALE_IN_USE_BY_CHANNEL` (deactivate) |
| `environment_locale.remove` | `locale` | `{ok}` | `settings:write` | `environment_locale.removed` | `DEPENDENCY` (channel_locale), `DEFAULT_LOCALE` |
| `environment_locale.change_default` | `locale`, `force?`, `mark_existing_up_to_date?` | `{bulk_operation_id}` | `settings:write` + `translations:write` | `environment_locale.default_changed` (on completion) | `DEFAULT_LOCALE_COVERAGE_TOO_LOW` |
| `translation.get` | `entity_type`, `entity_id`, `locale?` (all when omitted) | `{ source: {field: value}, source_hash, translations: [{locale, fields, status, translated_by, outdated, updated_at, updated_by}] }` | `translations:read` + entity read | — | `ENTITY_TYPE_NOT_TRANSLATABLE` |
| `translation.list` | `entity_type` (required), `locale` (required), filter `{state: missing\|outdated\|draft\|published\|machine, ids[], entity_filter{} (owning module list filter), channel_id?}`, sort `updated_at\|name`, search on source display field | Rows `{entity_id, display_name, admin_url, source, translation?, state, outdated_fields?}` | `translations:read` + entity read | — | |
| `translation.upsert` | `entity_type`, `entity_id`, `locale`, `fields{}`, `status?`, `expected_updated_at?` | Translation | `translations:write` (+ `translations:publish` when status=published) | `translation.updated`, `translation.published` | `TRANSLATION_LOCALE_INVALID`, `FIELD_NOT_TRANSLATABLE`, `INVALID` (length), `CONFLICT` |
| `translation.bulk_upsert` | `items[≤100]` of upsert input; `error_policy: reject_all\|skip_failed` | `{results: [{index, ok, error?}]}` | same | per item | same |
| `translation.publish` | `items[≤100]: {entity_type, entity_id, locale}` | results | `translations:publish` | `translation.published` | `TRANSLATION_NOT_FOUND` |
| `translation.unpublish` | same | results | `translations:publish` | `translation.updated` | |
| `translation.delete` | `entity_type`, `entity_id`, `locale` | `{ok}` | `translations:write` | `translation.deleted` | |
| `translation.mark_up_to_date` | items[≤100] | results | `translations:write` | `translation.updated` | Recomputes `source_hash` without changing text (for trivial source edits) |
| `translation.coverage` | `locale?`, `entity_type?`, `channel_id?` | `[{locale, entity_type, translatable_fields, translated_fields, outdated_fields, draft_fields, percent}]` | `translations:read` | — | |
| `translation.export` | `locales[]`, `entity_types[]`, `filter{state}`, `format: xliff21\|xliff12\|csv`, `include_source_only?` | `{export_job_id}` (F23) | `translations:read` + `exports:run` | F23 events | |
| `translation.import` | `asset_id` (uploaded file), `format`, `status_on_import: draft\|published`, `dry_run?` | `{import_job_id}` (F23) | `translations:write` + `imports:run` | F23 events; `translation.updated` per row | `IMPORT_FORMAT_INVALID`, row-level errors (F23 `import_job_error`) |
| `translation_glossary.list/create/update/delete/import_csv` | term fields | Term | read: `translations:read`; write: `translations:write` | `translation_glossary.updated` | `UNIQUE`, `PLAN_LIMIT_EXCEEDED` (5 000) |
| `translation_job.create` | §5.7 fields | TranslationJob (status draft) | `translations:run_jobs` | `translation_job.created` | `TRANSLATION_JOB_TOO_LARGE`, `INTEGRATION_NOT_CONNECTED` |
| `translation_job.estimate` | `id` | TranslationJob (estimate) | `translations:run_jobs` | — | |
| `translation_job.start` | `id` | TranslationJob (queued) | `translations:run_jobs` | `translation_job.started` | `TRANSLATION_QUOTA_EXCEEDED`, `TRANSLATION_JOB_CONCURRENCY` |
| `translation_job.cancel` | `id` | TranslationJob | `translations:run_jobs` | `translation_job.cancelled` | `STATE_TRANSITION` |
| `translation_job.get` / `.list` | filter `{status[], created_by, trigger}` | | `translations:read` | — | |
| `translation_job.items` | `id`, filter `{status[], locale, has_qa_issues}` | TranslationJobItem[] | `translations:read` | — | |
| `translation_job.review_items` | `id`, `items[≤100]: {item_id, action: approve\|reject\|edit_and_approve, translated_values?}` , `publish_now?` | results | `translations:write` (+ `translations:publish` if publish_now) | `translation.updated/published` | `STATE_TRANSITION` |
| `translation_job.publish_approved` | `id` | counts | `translations:publish` | `translation.published` (batched) | |
| `translation_job.retry_failed` | `id` | TranslationJob | `translations:run_jobs` | | |
| `translation_job.import_agency_file` | `id`, `asset_id` | TranslationJob | `translations:run_jobs` | | `IMPORT_FORMAT_INVALID` |

**F05.9 implementation notes (generic `translation.*`).**
- `translation.get`, `.list` and `.coverage` are `POST` (`/translation/get|list|coverage`) because their inputs are structured; `translation.upsert` is `PUT /translation`; `delete`, `publish`, `unpublish`, `mark_up_to_date`, `bulk_upsert` are `POST` under `/translation/…`. `translation.list` filters by `state ∈ missing|outdated|draft|published|machine` (row-level; `outdated_fields` waits for the optional `field_source_hashes`, Q2) and pages with an opaque `after` cursor; it reads at most 5 000 entities per type until the F05.10 coverage cache exists.
- The registry (`apps/api/src/translations/registry.ts`) lists attribute, attribute_group, attribute_value (`name`, `plain_text`; `rich_text` follows with the F21 editor wiring), asset and `store_settings`. The singleton `store_settings` is addressed with `entity_id = "store_settings"`; its new table `store_settings_translation` (§5.6) is migration 0029. Other modules add an entry when their translation table exists (F07, F08, F13, F17, F21).
- Every call needs `translations:*` and the entity's own read permission (BR-F05-42; `attributes:read`, `assets:read`, `settings:read`). The target language must be an active, non-default environment language (`TRANSLATION_LOCALE_INVALID`).
- Status on `upsert`: a person's edit is `published` when the actor holds `translations:publish`, else a `draft`; an explicit `published` without that permission is `PERMISSION_DENIED` (AC-F05-17). `bulk_upsert` with `reject_all` aborts on the first error; `skip_failed` uses a savepoint per item. `publish`, `unpublish` and `mark_up_to_date` report per item.
- `source_hash` is the sha256 of the canonical JSON of the registered source fields (NFC, trimmed, empty as null), compared at read time to flag `outdated` (AC-F05-15). The owner-module `<entity>.updated` event with `changes.translations` (§8.6.4) and the storefront cache and search invalidation are stubs until F07/F22 exist; `translation.updated|published|deleted` are emitted through the outbox.
**F05.10 implementation notes (translation dashboard).** `translation.get` also returns `display_name` and `field_limits` (the editor's length counters). `translation.coverage` is cached per (environment, language, entity type) for 60 s and dropped on each translation write of the process, which meets the 5 minute accuracy target of §8.6.3 for one API instance. The dashboard (`/translations`, `/translations/{entity_type}?locale=`, `/translations/{entity_type}/{entity_id}?locale=`) ships the overview matrix, the entity list with state filter, search, paging and the bulk publish, unpublish and mark-as-up-to-date actions, and the side-by-side editor with outdated banner, length counters, copy-source, save draft and save and publish. The toolbar entries Translate with AI, Export, Import, Glossary and Jobs, the SERP preview, the rich text editor, the J/K navigation and the glossary rail arrive with the slices that own them (jobs, glossary, F23 exchange, F21 rich text). The Languages screen links to the overview; its coverage column stays empty until the locale list reads the cached coverage.

**F05.14 implementation notes (default language change).** `environment_locale.change_default` (`POST /environment-locale/{locale}/change-default`, `settings:write` and `translations:write`) runs inside the request's single scoped transaction, so the swap is atomic and reads see the old or the new default, never a mix; the per-batch transactions of §8.8 are therefore unnecessary and the F23 `bulk_operation` is not created (`bulk_operation_id` is null until F23 exists). It returns `{bulk_operation_id, status: "completed", from, to, swapped: {entity_type: count}}`. The coverage gate reads the registered gate types (`product`, `category`, `collection`, `page`, `attribute_value`; only `attribute_value` is registered today) and refuses below 95 % with `DEFAULT_LOCALE_COVERAGE_TOO_LOW` and `details.coverage` unless `force`. For every entity with a translation in the new language, each field with a new-language text becomes the base value and the old base value becomes the old language's published translation; a field without a new-language text keeps its base text and gets no old-language text. The new-language row is deleted; other languages' rows keep their old `source_hash` (so they turn outdated) unless `mark_existing_up_to_date`. The new default loses its fallback, the old default becomes an ordinary active language, and `environment_locale.default_changed {from, to, swapped}` is emitted. The Languages screen offers Make default with a second confirmation when the gate refuses.

Translatable field types returned by `translation.get` carry `kind` and `max_length` so editors render properly.

**XLIFF mapping** (2.1): one `<file>` per entity type × target locale; `<unit id="{entity_type}:{prefixed_entity_id}">`, one `<segment id="{field}">` per field; rich text serialized as XLIFF inline `<pc>`/`<ph>` elements per block (block boundaries = separate segments `{field}#{block_index}`); `<notes>` carry glossary hints & max length (`its:storageSize`). Import matches by unit/segment id and verifies `source` equals current source text; mismatch ⇒ row error `SOURCE_CHANGED_SINCE_EXPORT` (imported as draft only if `allow_outdated=true`).

**CSV format**: columns `entity_type, entity_id, field, source_locale, source_text, target_locale, target_text, status`; one row per field; rich text as HTML subset (p, h2–h4, ul/ol/li, strong, em, a) converted to/from blocks.

### 9.4 Reference data (Admin & Storefront; global, cached)

| Op | Input | Output | Permission | Notes |
|---|---|---|---|---|
| `country.list` | `is_eu_member?`, `is_active?`, `codes?` (array, or comma-separated in a query), `locale?` | `{ items: Country[] }` incl. address rules, sorted by localized name | authenticated (any Admin principal) | `is_active` defaults to active only; `false` lists the inactive ones. Storefront twin takes `channel?` (slug) and then returns only that channel's countries in `sort_order` |
| `country.get` | `id` (alpha-2, any case), `locale?` | Country + `subdivisions` (selectable, in picker order) | same | `NOT_FOUND` |
| `country_subdivision.list` | `country_code`, `selectable?`, `locale?` | `{ items: Subdivision[] }` (all active, or only the selectable ones) | same | |
| `currency.list` / `currency.get` | `is_active?` (default true), `locale?` / `id` | `{ items: Currency[] }` / Currency | same | Inactive = funds, metals and test codes (BOV, XAU, XXX …) |
| `address.validate` | `address` (Address VO), `channel_id?` (Storefront twin: `channel?` slug) | `{ valid, normalized, errors: [{field, code}] }` | same; Storefront allowed | Codes: `REQUIRED`, `POSTAL_CODE_INVALID`, `SUBDIVISION_INVALID`, `COUNTRY_NOT_IN_CHANNEL`, and `INVALID` for an unknown or inactive country. `normalized` only when `valid`. F24 provider validation if configured (`validation_status`). Unknown channel: `CHANNEL_NOT_FOUND` (404) |
| `address.format` | `address`, `style: multiline\|single_line\|label` (default `multiline`), `locale?` | `{ lines[] }` | same | Uses `address_format`; unknown country `INVALID` |
| `exchange_rate_settings.get` / `.update` | — / partial §5.1.6 object | §5.1.6 object | `settings:read` / `settings:write` | `update` writes `store_settings.exchange_rate_settings`; built-in `ecb`/`nbp` default `base_currency` to EUR / PLN |
| `exchange_rate.list` | `filter {base, quote, source, from, to, first}` | `{items: ExchangeRate[]}` (newest first; each row carries `anomaly`, a >10 % jump from the previous row of the pair) | `settings:read` | |
| `exchange_rate.latest` | `base`, `quotes[]`, `at?` | `[{base, quote, rate, effective_from, derived: bool}]` | `settings:read` | §8.7 |
| `exchange_rate.create` | `base, quote, rate, effective_from?, note?` | ExchangeRate | `settings:write` | `exchange_rate.updated`; errors `EXCHANGE_RATE_INVALID` |
| `exchange_rate.delete` | `base, quote, effective_from` | `{ok}` (POST `/exchange-rate/delete`; the F12 reference check is a stub until F12 exists) | `settings:write` | `DEPENDENCY` |
| `exchange_rate.sync_now` | — | `{job_id, inserted, anomalies}` (runs the sync synchronously; idempotent per pair and `effective_from`, AC-F05-22) | `settings:write` | `EXCHANGE_RATE_PROVIDER_NOT_CONFIGURED` |

**Reference data rules (F05.1).**

- **One name per surface.** An operation has one surface, so each reference operation exists twice with the same input, output and path: `country.list` on Admin and `storefront_country.list` on the Storefront (likewise `country.get`, `country_subdivision.list`, `currency.list`, `currency.get`, `address.validate`, `address.format`). Storefront twins are not MCP tools. Admin reads need no permission (`authenticated: true` in the registry): any credential of the environment may read them.
- **Read-only, global, cached.** The tables are class G (06 §2.2): no tenant column, no RLS, no writes at runtime. The API caches them in memory for 5 minutes. Rows change only through a seed migration generated for a platform release (`data_version` = generation date); the generator is `packages/db/scripts/build-reference-data.mjs` and its sources are listed in `packages/db/reference-data/README.md`.
- **Required fields** come from `country.required_fields`; an empty value is `REQUIRED` with `field` = the Address field. Google's `N`/`O` letters (name, organization) are not required here, `first_name`/`last_name` stay conditional (01 §5.1).
- **Postal code.** Trim, apply `postal_code_normalization`, then match `^(?:postal_code_regex)$`. `strip` is a character class to delete, `insert_space_at` is the position after which a space goes (negative: before the last *n* characters, GB `SW1A 1AA`), `uppercase` is applied first. No normalizer ever invents characters: Poland has none, so `00001` is `POSTAL_CODE_INVALID` with no suggestion and `00-001` is valid. A country without `postal_code_regex` accepts any value. When the chosen subdivision has `postal_code_regex` (a prefix pattern, US/CA/BR/JP), the postal code must also match it.
- **Subdivision.** Only a country with *selectable* subdivisions (Google lists a closed set: US, CA, AU, BR, IN, MX, JP, IE …) is checked: the value may be the ISO 3166-2 code, its suffix or short code (`CA`), the English name or the local name (case and accents ignored) and is normalized to the ISO 3166-2 code (`US-CA`). No match is `SUBDIVISION_INVALID`; a required one that is empty is `REQUIRED`. Elsewhere the value is kept as free text. Subdivision `type` is ISO's type as a slug (`voivodeship`, `autonomous_community`, `state`), `parent_code` carries the hierarchy (ES provinces under communities).
- **Format.** `address_format` (or `address_latin_format` when every character of the address is Latin) with Google's tokens; empty parts and the separators beside them are dropped; two street lines become two lines; fields in `uppercase_fields` are shown upper case (US city and state, FR city); `%S` shows the subdivision short code when it has one. `single_line` joins the lines with `, `; `label` is upper case and ends with the country name in `locale`; the other styles leave the country out.
- **Channel limit.** `channel_id` / `channel` limits to that channel's `channel_country` rows; F05.3 provides the lookup. Until it does every channel is unknown.

#### 9.4.1 Address form component (spec for F25.7)

One component, `AddressForm`, used by customer address books, checkout (storefront-ready markup), warehouse, store legal address, draft orders and billing. It renders and validates the Address value object (01 §5.1) from the country rules; it contains no per-country code.

| Aspect | Rule |
|---|---|
| Props | `value: Address`, `onChange(address)`, `countries?: string[]` (restrict, e.g. channel countries; default `country.list`), `defaultCountry`, `mode: 'shipping'\|'billing'\|'company'` (`company` shows company name and `vat_id`, hides first/last name unless required), `channelId?`, `disabled`, `errors?` (server errors by field), `onValidated?(result)` |
| Data | `country.list` (once, cached by the client), `country.get(code)` when the country changes (rules + selectable subdivisions). No other fetches. |
| Field order | Country select first, then the fields of `address_format` in the order its tokens appear (`%N` first/last name, `%O` company, `%A` street 1 and 2, `%D` city area, `%C` city, `%S` subdivision, `%Z` postal code), then phone. Fields absent from the format are not shown (e.g. no postal code for Ireland's rules without `%Z`). |
| Labels | `postal_code_label` (postal code / ZIP / PIN / Eircode / postcode), `subdivision_label`, `city_label`: each is an F26 message `address.label.<kind>.<value>`. Placeholders use `postal_code_examples[0]`. No literal strings in the component (01 §17). |
| Required | A field is marked required when it is in `required_fields`; the form shows `REQUIRED` locally before any call. |
| Subdivision | A select (searchable) of `subdivisions` when the country has any; otherwise a free text input. Value stored is the ISO 3166-2 code. |
| Postal code | Normalize on blur with `postal_code_normalization` (same rules as the server, §9.4), validate against `postal_code_regex`, show `POSTAL_CODE_INVALID` with the example. |
| Server check | On blur of the last required field, call `address.validate` once (debounced; not while another request is in flight). Show returned `errors` under their fields; when `normalized` differs from the input, offer "Use suggested address" (`Did you mean 00-001 Warszawa?`). `onValidated` receives the result; the caller decides whether to block saving (`validation_status` stays the caller's, F24). |
| Country change | Keep values of fields that exist in the new layout, clear `country_area`, re-run local validation. |
| Preview | Optional read-only block using `address.format` (`multiline`) for confirmation screens. |
| Accessibility | Every input has a visible label, `autocomplete` tokens (`address-line1`, `address-line2`, `address-level1/2`, `postal-code`, `country`, `tel`, `organization`), errors via `aria-describedby`, focus moves to the first invalid field on submit, country and subdivision selects are keyboard searchable. |
| Tests (F25.7 a11y suite) | Poland (postal before city), US (state select, ZIP), GB (postcode, uppercase normalize), JP (native order), IE (no required postal code), a country with `requires_subdivision` and no list. |

### 9.5 Staff notification preferences (Admin)

| Op | Input | Output | Permission | Events |
|---|---|---|---|---|
| `staff_alert_type.list` | — | Catalog entries (key, description, required permission, config schema, defaults, user_has_permission) | authenticated staff | — |
| `staff_notification_preference.list` | `user_id?` (default self) | effective prefs for all alert types (row or defaults, flag `is_default`) | self; others: `settings:write` | — |
| `staff_notification_preference.update` | `items[]: {alert_type, in_app?, email?, slack?, slack_target?, delivery?, channel_ids?, config?, muted_until?}` | prefs | self only | `staff_notification_preference.updated` (audit only, not webhook) |
| `staff_notification_preference.reset` | `user_id?`, `alert_types?` | prefs | self; others `settings:write` | |
| `staff_notification_preference.test` | `alert_type`, `delivery: in_app\|email\|slack` | `{sent: true}` | self | sends sample alert |

**F05.13 implementation notes.** The catalog is code (`packages/contracts/src/staff-alerts.ts`, `STAFF_ALERT_CATALOG`) together with the pure recipient resolver `resolveRecipients` of §8.9 that the F25 router consumes: it applies the permission and channel scope (AC-F05-23), mute, the channel filter, each alert's thresholds (`min_total`, `only_first_order`, `warehouse_ids`, `max_rating`, `min_amount`, `percent`), owner-only alerts and the extra recipients. The five operations run in the environment scope under `dashboard:read` (the access mode `authenticated` would run in platform scope and could not see environment rows); acting on another person needs `settings:write` on `list` and `reset`, `update` and `test` are always about the caller, and a caller that is not a staff user (an API key) gets `PERMISSION_DENIED`. `update` validates alert types, config keys and value kinds, channel ids and the Slack target (`REQUIRED` for `slack` without `slack_target`). `staff_notification_preference.test` returns `{sent: false}` until F25 provides the inbox and mailer; the screen (`/account/notifications`, no navigation entry yet) says so. Rows for alerts the caller cannot receive are hidden from the screen; Slack stays disabled until a connection (F24) provides a target. Migration `0030`.
### 9.6 Storefront API

| Op | Input | Output | Auth | Errors |
|---|---|---|---|---|
| `shop.get` | `channel` (slug), `locale?` | `{ store_name, description, header_text, support_email, support_phone, support_url, support_hours, legal_links (resolved URLs), social_links, logo urls, brand_colors, default_country, weight_unit, dimension_unit, locales (channel), resolved_locale }` | publishable key | `CHANNEL_NOT_FOUND`, `STOREFRONT_DISABLED` (with `maintenance_message`) |
| `channel.get` | `slug` | `{ slug, name, currency_code, currency {symbol, decimals}, default_country, countries: [{code, name (localized), address rules, subdivisions?}], locales, default_locale, status, display_gross_prices (from F12) }` (URL templates are not exposed) | publishable key | `CHANNEL_NOT_FOUND`; inactive ⇒ returns with `status: inactive` |
| `channel.list` | — | Active channels visible to this publishable key (keys may be restricted to channels, F04) | publishable key | |
| `country.list` / `country_subdivision.list` / `address.validate` / `address.format` | as Admin, limited to channel countries when `channel` passed | | publishable key | |

Never exposed to storefront: `private_metadata`, legal identifiers other than `vat_id` and `legal_name` (needed for imprint), retention, exchange rates, translation drafts.

### 9.7 MCP specifics

- All ops above are tools (`channel_create`, `translation_upsert`, …). `channel_delete`, `environment_locale_remove`, `environment_locale_change_default`, `translation_delete`, `exchange_rate_delete` are `destructiveHint`.
- Composite agentic tools:
  - `channel_setup_assistant` — input: natural-language-derived structured params (same as `channel.create`) + `dry_run=true` default; returns the full plan (rows to create, readiness checks) before executing.
  - `translate_entities` — `{entity_type, ids|filter, locales[], publish: false}` → creates & starts a `translation_job` with `provider=llm`, returns job id; respects quotas.
  - `translation_report` — coverage per locale per entity type + top 20 outdated items.
- MCP sessions for channel-restricted users only see allowed channels in `channel_list`.

### 9.8 Sync extension points

| Point | Direction | Purpose | Timeout | Fallback |
|---|---|---|---|---|
| `translation.machine_translate` | Platform → app/integration (F24 MT connector or app registered with capability `machine_translation`) | Translate a batch `{source_locale, target_locale, items: [{id, field, kind, text\|blocks, max_length}], glossary: [{term, translation\|null, do_not_translate}], style_instructions}` → `{items: [{id, field, text\|blocks}], billed_characters}` | 20 s per batch (≤ 50 items / 30 000 chars) | Retry 3× with backoff; then items `failed` (job continues) |
| `address.validate` | Platform → address validation integration (F24) | Normalize/verify addresses | 3 s | fail-open: `validation_status=unvalidated` |

---

## 10. Events

### 10.1 Emitted

| Event | Trigger | Payload (`data`) notes | Consumers |
|---|---|---|---|
| `store_settings.updated` | any update | full settings snapshot (no secrets), `changes` | W, F19 (template branding cache), F04 (storefront kill switch), F18 (number formats cache) |
| `channel.created` | create/duplicate | Channel snapshot | W, F22, F11, F24 connectors |
| `channel.updated` | update/set_countries/set_locales/set_default/reorder | snapshot + `changes` (countries/locales as arrays) | W, F17 (zone eligibility cache), F22 |
| `channel.locale_added` / `channel.locale_removed` | `set_locales` / create | `{channel_id, locale}` (in addition to `channel.updated`) | F22 (per-locale index), F19 |
| `channel.currency_changed` | currency change | `{old_currency, new_currency, listing_price_strategy}` | W, F12, F13, F22 |
| `channel.status_changed` | activate/deactivate/deleting | `{from, to, reason}` | W, A (F19 pauses storefront-triggered journeys filtered to channel), F24 marketplace/feed connectors, F22 search (hide channel) |
| `channel.deleted` | deletion op done | `{id, slug, migrated_to_channel_id?, migrated_counts{orders, checkouts, transactions}}` | W, all modules cleanup safety-net |
| `environment_locale.added` / `.updated` / `.removed` / `.default_changed` | locale ops | locale row | W, F22 (search per-locale index), F19 |
| `translation.updated` | upsert/bulk/import/job publish | `{entity_type, entity_id, locale, status, translated_by, fields_changed[]}` (no full text to keep payload small; `include_text=true` webhook subscription option renders fields) | W, S (reindex entity locale), F19 (template caches) |
| `translation.published` | status → published | same | W, S |
| `translation.deleted` | delete | `{entity_type, entity_id, locale}` | W, S |
| `translation_job.created/started/completed/failed/cancelled` | job lifecycle | job snapshot (counts, estimate) | W, F25 job tracker & staff alerts |
| `translation_glossary.updated` | any glossary write | `{term_id, action}` | — (audit) |
| `exchange_rate.updated` | manual create or sync | `{pairs: [{base, quote, rate, effective_from, source}], anomalies: [...]}` | F12 (auto-sync channel price rules), W |

Debounce: `translation.updated` emitted per (entity, locale) per write; bulk imports emit one event per row (consumers dedupe by `id`).

### 10.2 Consumed

| Event | From | Reaction |
|---|---|---|
| `environment.created` / environment provisioning call | F02 | Create `store_settings`, default `environment_locale` (§8.1) |
| `environment.cloned` | F02 | Copy F05 config; call providers' `clone` |
| `<entity>.updated` for any translatable entity (`product.updated`, `category.updated`, …) | F06–F21 | Recompute coverage cache; if `translation_settings.auto_translate_new_content` and entity created or [T] source fields changed → enqueue/append to rolling auto job (`trigger=auto_new_content`, batch window 10 min) |
| `<entity>.deleted` | F06–F21 | Translation rows are deleted by owner via FK cascade; F05 purges pending job items |
| `asset.deleted` | F09 | Null out branding asset refs only if F09 force-deletes (normally blocked by `asset_usage`) |
| `integration_connection.disconnected` | F24 | If used by exchange rate settings or MT: set provider to `manual` / jobs fail with `INTEGRATION_NOT_CONNECTED`; staff alert |
| `user removed from organization` (`organization_member.removed`) | F02 | Delete that user's `staff_notification_preference` rows |

---

## 11. Permissions

| Code | Grants | Default system roles |
|---|---|---|
| `settings:read` | Read store settings, locales, exchange rates | All store-level roles |
| `settings:write` | Update store settings, locales, exchange rates, view others' notification prefs | Store admin |
| `channels:read` | Read channels (restricted staff: only allowed channels) | All store-level roles |
| `channels:write` | Create (unrestricted only), update, activate/deactivate, set countries/locales (unrestricted), reorder | Store admin |
| `channels:delete` | Delete channels with migration (unrestricted only) | Store admin |
| `translations:read` | Read translations, coverage, jobs, glossary | Store admin, Catalog manager, Marketing manager, Read-only |
| `translations:write` | Create/update draft & published translations (human), glossary, review job items | Store admin, Catalog manager |
| `translations:publish` | Publish/unpublish translations | Store admin, Catalog manager |
| `translations:run_jobs` | Create/start/cancel machine translation jobs (consumes quota) | Store admin, Catalog manager |

Notes: reference-data reads need only an authenticated principal. Staff notification preferences are self-service (no permission). Channel-restricted roles (F02) are evaluated on every channel-scoped read/write.

---

## 12. Dashboard UI

All screens live under **Configuration** in the store dashboard (F25 IA). Standard list/detail patterns, sticky save bar, dirty-state guard, optimistic-lock conflict dialog and metadata editor are defined in F25 and not repeated. Route prefix: `/{org}/{store}/{env}/settings/…`.

### 12.1 Configuration hub (`/settings`)

Grid of cards in labelled groups (left: group title; right: two-column cards), following the Saleor Configuration page (reviewed 2026-12-02, 03 C-21):

| Group | Cards (owner) |
|---|---|
| **Store** | Store details (General, Legal & company, Branding & emails, Numbering, URLs & legal pages, Data retention — F05) · Discounts & gift cards (default gift card expiry, store credit expiry, code rules — F13 §12.13) · Notifications (customer emails/SMS and who gets staff alerts — F19/F05) · Snapshots & data (back up, restore or reset this environment — F02 §12.21) |
| **Markets & channels** | Channels · Languages & translations · Currencies & exchange rates · Countries & regions (read-only reference) — F05 · Taxes — F12 |
| **Products & catalog** | Product types · Product attributes (`/attributes?type=product`) — F06 · Bundles defaults — F11 |
| **Content** | Model types (page types) — F21 · Model attributes (`/attributes?type=page`) — F06 · SEO defaults — F21 |
| **Shipping & delivery** | Shipping methods & zones — F17 · Warehouses — F10 |
| **Orders & checkout** | Orders & fulfillment (`/settings/orders`: per-channel matrix of order flow, fulfillment, checkout stock reservation, line limits, return & refund reasons — F18 §12.9a) · Payments — F16 |
| **Customers** | Customer types (F14 §12.9a) · Customer attributes (`/attributes?type=customer`, F06) · Accounts & sign-in (F14 §12.9) · Reviews (F14 §12.10) · Profile traits & events (F19) |
| **Users & permissions** | Staff members · Roles & permissions — F02 §12.21 |
| **Developers** | API keys · Webhooks · MCP · Logs — F04 · Search — F22 · Imports & exports — F23 (apps and connectors live under **Extensions**, F25 §12.2) |

Each card: icon, title, one-line description, status chip ("Incomplete" if readiness checks fail). The search box at the top ("Search settings…") filters cards by title, description and keywords (e.g. "VAT" → Taxes, "backup" → Snapshots & data). Cards are hidden if the user lacks the read permission; a group with no visible cards is hidden. The header shows the version label (F25 §12.2).

### 12.2 Store settings — General (`/settings/general`)

Sections (one form, single save bar):

| Section | Field | Editor | Validation message |
|---|---|---|---|
| Store | Store name | text input (max 100, counter) | "Store name is required." |
| | Description [T] | textarea (500) + translate icon (opens translation drawer) | |
| | Announcement text [T] | text input (200) | |
| Contact | Support email | email input | "Enter a valid email address." |
| | Support phone | phone input with country selector (E.164) | "Enter a valid phone number including country code." |
| | Support URL | URL input | "URL must start with https://" |
| | Support hours [T] | text input | |
| Regional | Timezone | searchable select (IANA, grouped by region, shows current offset) | Changing shows inline notice "Reports will use the new timezone from now on." |
| | Default country | country select with flags | |
| | Weight unit / Dimension unit | segmented controls | |
| | Week starts on | select (Mon/Sun/Sat) | |
| | Fiscal year starts | month select | |
| Storefront | Default storefront URL | URL input | |
| | Storefront API enabled | toggle; turning off opens confirm modal with maintenance message [T] textarea; production requires typing "DISABLE" | |
| Catalog defaults | SKU required (toggle); Track inventory by default (toggle); EU Omnibus price display (Off / EU) radio with help text; Digital downloads: max downloads (number or Unlimited), link valid days (number), auto-fulfil digital (toggle) | toggles / radio / number | "Must be between 1 and 1000." |
| Customer accounts | Link card "Account & login settings" → F14 settings screen | link | |
| Addresses | Validation mode (Off / Warn / Enforce) radio; Preserve all address fields toggle; Autocomplete provider (select from F24 connections, "Connect provider" link) | | |

Right rail: "Store identity preview" card (logo + name + support contact as seen in emails).

### 12.3 Legal & company (`/settings/legal`)

- Legal name, legal form, registration number, registration authority, share capital (money input with currency select).
- VAT ID input with country prefix select + "Validate with VIES" button → shows result chip (Valid ✓ name/address returned / Invalid / Service unavailable, retry). 
- Company identifiers: repeatable rows (type select, value input, country select, label when "Other"); add/remove; max 10.
- Legal address: Address form component (F25 shared) driven by `country` rules: field order from `address_format`, labels from `postal_code_label`/`subdivision_label`, subdivision select when `requires_subdivision`, postal regex validation inline ("Postal code should look like 00-001").
- Banner when production and legal fields missing: "Complete legal details before activating a channel."

### 12.4 Branding & emails (`/settings/branding`)

- Logo (light), Logo (dark), Icon, Email header image: asset picker (F25 shared, F09) with upload, crop guidance (logo ≥ 400 px wide, SVG/PNG), remove button.
- Brand colors: 5 color pickers with hex inputs; contrast checker shows WCAG ratio for text/background and button text/primary (warning < 4.5:1).
- Email font: select with preview.
- Sender name [T] (placeholder = store name), Reply-to email.
- Email footer [T]: mini rich-text (bold/italic/link only), 1 000 chars.
- Social links: list of URL inputs per network.
- Live preview pane: renders a sample "Order confirmation" email header/footer with current (unsaved) values; toggle light/dark; desktop/mobile widths.

**Implementation note (2026-12-24).** Images are rounded-square tiles that take a click or a dropped file (`ImageField`); colours use the shared `ColorPicker`. The page layout is the settings layout of the design README §4a.

### 12.5 Numbering (`/settings/numbering`)

Table with a row per kind (Order, Draft order, Invoice, Credit note, Return, Fulfillment): columns Format (text input with token autocomplete when typing `{`), Reset (select), Scope (select), Start/next (number, min = current), Preview (live, e.g. `PL-2026-000124`). Token help popover lists tokens. Validation inline: "Format must contain {seq}", "Yearly reset requires {yyyy} or {yy}", "Next number cannot be lower than 1 043". Non-production prefix input with note "Applied only in non-production environments".

**Implementation note (2026-12-24).** One section per kind instead of a table row: the format field with its placeholders as buttons below it (each explained in a tooltip, inserted at the cursor), a live preview of the first number and the next two, start, restart and counting scope. Only the kinds the API has are shown.

### 12.6 URLs & legal pages (`/settings/urls`)

- Default URL templates editor: table of template keys (Product, Cart recovery, Password reset, Account confirmation, Order status, …) with template input (placeholder autocomplete), "Test" button rendering with sample values → clickable link; invalid placeholder error inline "Unknown placeholder {slug}. Available: {base_url}, {locale}, {product_slug}…".
- Legal links: rows (Terms, Privacy, Returns, Shipping, Imprint, Cookies, Withdrawal form, Accessibility) each with type segmented control (Page / URL / File) and corresponding picker (page search F21, URL input, asset picker).

### 12.7 Data retention (`/settings/data-retention`)

Form with one row per retention key: label, description of effect, number input with unit "days" (or toggle Off), plan max hint ("Your plan allows up to 395 days"). Enabling anonymization keys opens a confirm modal explaining irreversibility.

### 12.8 Channels list (`/settings/channels`)

- Explainer callout (collapsible, dismissible per user) with a 3-line summary of §1.1 and link "When should I create a channel?" opening a side sheet with the decision table §1.1.4.
- Columns: drag handle (sort), Color dot + Name, Slug, Code, Type (icon+label), Currency, Countries (first 3 flags + "+N"), Locales (chips), Status (Active green / Inactive grey / Deleting amber spinner), Default (star), Orders 30d, Readiness (✓ / ⚠ n warnings / ✕ blocking), Updated.
- Filters: Status, Type, Currency. Search: name/slug/code. Sort: manual order (default), name, created.
- Row actions (kebab): Edit, Activate/Deactivate, Set as default, Duplicate, Delete.
- Bulk actions: none (channels are few; deliberate).
- Primary button: "Create channel" (disabled with tooltip when plan limit reached: "Your plan allows 3 channels. Upgrade to add more.").
- Empty state: illustration + "Channels are where you sell — each has one currency, its own prices, shipping, payments and taxes." CTA "Create your first channel" + secondary "Use a template: PL – PLN / EU – EUR / US – USD".

### 12.9 Channel create wizard (modal full-screen, 6 steps, progress bar; Back/Next; "Create channel" on last step)

1. **Basics** — Template picker (cards: Online store, B2B / Wholesale, Marketplace, Point of sale, Mobile app, Blank) → presets type & defaults; Name (auto-suggest "XX – CUR" from country+currency), Slug (auto from name, editable, note "Cannot be changed after the channel is activated"), Code (auto), Color.
2. **Market** — Currency (searchable select; shows symbol & decimals; note "Cannot be changed once orders exist"), Countries (multi-select with region shortcuts: "All EU", "Euro area", "DACH", "Nordics"; reorderable chips), Default country (select among chosen), Locales (multi-select from environment locales + "Add language" inline which calls `environment_locale.add`), Default locale.
3. **Fulfilment** — Warehouses (checkbox list with drag ordering = allocation priority; shows warehouse country), Shipping zones (checkbox list; warning badges for countries not covered by any selected zone: "No shipping zone covers: IE, FI"), Inventory: allocation strategy (radio, from F10 defaults), reservations toggle + TTL.
4. **Payments & taxes** — Payment methods (list of configured gateways/methods from F16, toggles; "Configure payments" link if none), Capture policy (Authorize / Charge), Tax: prices entered with tax (radio), display gross (toggle), strategy (Flat rates / Tax app — app select), with inline explanation and recommended default for the chosen countries.
5. **Catalog & prices** — "Start empty" vs "Copy from channel" (select source channel). When copying: checkboxes for Product availability (publish state: keep / unpublished), Variant prices: (Same amounts — only if same currency / Convert with exchange rate (shows current rate, editable markup %, rounding select .99/.95/.00/nearest 5/none) / Leave prices empty (products not purchasable until priced)), Collections availability, Shipping method prices. Preview table: 5 sample variants with source and computed target price.
6. **Storefront & review** — Storefront base URL, URL templates (collapsed, inherits store defaults; "Customize"), Activate now toggle (shows readiness checklist live: ✓ settings, ⚠ "No payment method", etc.), full summary.

On submit: progress modal (creating channel → configuring 5 settings → assigning warehouses/zones/payments → copying listings [progress bar from bulk operation]). Errors: shows step + field with message; channel creation is atomic (no partial channel) except the async copy, which can be retried from the channel page ("Copy listings failed — Retry").

### 12.10 Channel detail (`/settings/channels/{id}`)

Header: name + color dot, status pill, default star, "Managed by {app}" badge, actions: Activate/Deactivate (primary depending on state), kebab (Duplicate, Delete, View in API explorer).

Tabs:
- **General** — name, slug (locked with lock icon + tooltip when immutable), code, type, description, color, default country, timezone override, external reference, metadata editor.
- **Markets** — currency (read-only with lock + explanation when locked; "Change currency" button opens modal with listing price strategy radio + rate preview, only when allowed); countries (reorderable chip list + add/remove; removing default disallowed); locales (reorderable + default radio).
- **Storefront** — base URL, allowed origins (tag input), URL templates (inherited values shown greyed with "Override" button per row; "Test" buttons).
- **Inventory** (renders F10 `channel_inventory_settings` form + warehouse ordering list) — owned UI component from F10 mounted here.
- **Shipping** (F17 zone assignment list + methods summary).
- **Payments** (F16 `channel_payment_settings` + `channel_payment_method` list).
- **Taxes** (F12 `channel_tax_config` form).
- **Checkout** (F15 `channel_checkout_settings` form).
- **Orders** (F18 `channel_order_settings` form).
- **Readiness** — checklist from `channel.readiness` with "Fix" deep links.
- **History** — audit entries filtered to this channel (F25 history panel).

Each module tab is a separate form with its own save bar (separate API resources, separate versions).

### 12.11 Channel deactivate / delete modals

- Deactivate: "Deactivating PL – PLN immediately stops storefront sales (catalog reads, new checkouts, checkout completion). Existing orders remain manageable." Optional reason textarea. Production: confirm button red.
- Delete: step 1 preflight results table (Orders 1 204 · Active checkouts 38 · Transactions 1 260 · Price lists 2 (will be deleted) · Promotions referencing channel 3 (channel removed from them) · Staff roles restricted to this channel 1 (restriction removed)). Step 2 "Move orders, checkouts and payments to" channel select (only same-currency, non-deleting channels; empty-state message "No other PLN channel exists. Create one or keep this channel inactive."). Step 3 type the slug to confirm (production). Then progress view bound to bulk operation.

### 12.12 Languages & translations

**Languages (`/settings/languages`)** — table: Language (display name + tag), Default (star), Fallback, Active toggle, Used by channels (chips), Coverage (progress bar %, tooltip per entity type), Actions (Edit, Remove). "Add language" modal: searchable CLDR locale list (shows native name), display name override, fallback select. "Change default language" action opens warning modal (coverage check, long-running).

**Translations overview (`/translations`)** — Matrix: rows = entity types (Products, Variants, Categories, Collections, Brands, Attributes, Attribute values, Pages, Menu items, Shipping methods, Promotions, Media alt texts, Store settings), columns = locales; cell = coverage % with color scale (≥ 95 green, 50–95 amber, < 50 red) and badges for outdated/draft counts. Channel selector limits to entities visible in the channel. Click cell → entity list for that type/locale. Toolbar: "Translate with AI" (opens job wizard), "Export", "Import", "Glossary", "Jobs".

**Entity translation list (`/translations/{entity_type}?locale=de-DE`)** — Columns: Name (source), State chip (Missing / Outdated / Draft / Machine draft / Published), Translated fields (n/m), Updated (relative), Updated by (avatar or "AI"). Filters: state, channel, category/collection (for products), updated since. Search source names. Bulk actions: Translate with AI, Publish, Unpublish, Mark as up to date, Export selection. Locale switcher in header.

**Translation editor (`/translations/{entity_type}/{entity_id}?locale=de-DE`)** — Two-column layout per field:
- Left: source (read-only, default locale, rich text rendered), with "changed since translation" diff highlight when outdated (field-level when `field_source_hashes` available; row-level banner otherwise).
- Right: target editor per field kind — single-line input (with max-length counter), textarea, rich-text editor (F25 shared component, same block types as source; "Copy structure from source" button), SEO fields with SERP preview (title ≤ 70, description ≤ 300 counters).
- Per field: "Translate with AI" sparkle button (single-field LLM call, result inserted as draft text, glossary applied), "Copy source", QA warnings inline (glossary violation, length, placeholder).
- Top bar: locale selector (with coverage), status pill (Draft/Published), "Save draft", "Save & publish" (requires `translations:publish`), prev/next entity navigation (`J`/`K` keys), "Open entity" link.
- Glossary hits panel (right rail): terms found in source with expected translations.
- Conflict: if another user saved meanwhile → F25 conflict dialog showing theirs vs yours per field.

**Translation jobs (`/translations/jobs`)** — list: Name, Provider, Target locales, Status, Progress (bar: translated/approved/published/failed), Characters, Created by, Created. Job wizard (drawer): (1) Scope: entity type multi-select, selection (all / filter builder from owning list / selected ids from current list), fields per type; (2) Locales; (3) Provider (AI / DeepL… / Agency export), mode (missing / missing+outdated / overwrite), publish mode (review / auto-publish — warning), glossary toggle, style instructions textarea; (4) Estimate: items, characters, quota remaining → Start. Job detail: summary cards + items table (filters status/locale/QA issues), review mode: side-by-side source vs translated, inline edit, Approve (`A`), Reject (`R`), Next (`J`), "Approve all without QA issues", "Publish approved". Agency jobs: "Download XLIFF" + "Upload translated file".

**Glossary (`/translations/glossary`)** — table: Term, Do not translate (toggle), translations per locale (columns, inline editable), Case sensitive, Notes. Import/Export CSV (`term,do_not_translate,case_sensitive,<locale>…`). Empty state: "Add brand names and product terms to keep translations consistent."

**Implementation note (2026-12-24).** Languages is a full-size table (design README §4a); the fallback is a select in the edit dialog.

### 12.13 Currencies & exchange rates (`/settings/exchange-rates`)

- Provider settings card: provider select (Manual, ECB, NBP, Open Exchange Rates, Fixer, Integration), connection select, base currency, schedule (Off/Hourly/Daily + local time), pairs (pair builder rows), derive inverse/cross toggles, "Sync now".
- Rates table: Pair, Rate (10 dp, displayed 6), Effective from (store tz), Source (Manual/ECB…/Derived), Note, Created by. Filters: pair, source, date range. Chart toggle: line chart of rate over time for selected pair. "Add manual rate" modal (base, quote, rate, effective from datetime, note). Anomaly rows flagged amber with tooltip ("+12.4 % vs previous").
- Currencies read-only list (code, name, symbol, decimals) via "View all currencies" sheet.

**Implementation note (2026-12-24).** Two tabs: **Rates** (default; the full-size table, with *Sync now* and *Add manual rate* in the header) and **Settings** (`?tab=settings`; provider, schedule and pairs).

### 12.14 Countries reference (`/settings/countries`) — read-only

Searchable table: Flag+Name, Code, EU member, VAT prefix, Currency, Postal code format (example), Requires region, Channels selling here (chips). Detail sheet: address format preview with sample address, subdivisions list.

### 12.15 Staff alerts — my preferences (`/account/notifications`, also reachable from inbox gear icon)

Grouped list (Orders, Payments, Inventory, Customers & reviews, Jobs, Developers & integrations, Marketing, Account & plan). Each row: alert name + description, toggles In-app / Email / Slack (Slack disabled with tooltip "Connect Slack in Integrations" when no connection), Delivery select (Immediately / Hourly digest / Daily digest), "Configure" link opening a popover with config fields (e.g. minimum order total money input in selected channel currency; channel filter multi-select), mute until (date-time). Rows for alerts the user lacks permission for are hidden. "Send test" per row. "Reset to defaults". Admins viewing another user see read-only with "Reset" only.

### 12.16 Keyboard & AI affordances

- `G` then `S` → Settings hub; in translation editor `⌘↵` save & publish, `⌘S` save draft, `J/K` next/prev entity, `⌥T` AI-translate focused field.
- AI assistant (F25) suggestions on channels list: "Set up a channel for Germany", on translations: "Translate 37 outdated products to German".

---

## 13. Edge cases & failure modes

| Case | Behaviour |
|---|---|
| Two admins create channels with the same slug concurrently | Unique index ⇒ second gets `UNIQUE` (field `slug`) |
| Currency change attempted while a checkout was just created | Check runs inside the transaction with `SELECT … FOR UPDATE` on channel; checkout creation reads channel row `FOR SHARE` ⇒ serialization; loser gets `CHANNEL_CURRENCY_LOCKED` or retries |
| Channel deactivated while shoppers are mid-checkout | `checkout.complete` returns `CHANNEL_INACTIVE`; payments already authorized are released per F16 policy for expired checkouts; staff alert not sent (intentional action) |
| Deletion op crashes mid-migration | Batches are idempotent (`WHERE channel_id = from`); resume continues; status stays `deleting` until success or explicit `channel.delete_abort` (internal admin) returns to `inactive` |
| Order number format changed to channel scope after orders exist | New sequences start at `start` per channel; uniqueness of `sales_order.number` across env is enforced by F18 — formats that could collide (scope=channel without `{channel_code}`) rejected: `NUMBER_FORMAT_NOT_UNIQUE` |
| Timezone change across midnight boundary for yearly reset | Period key computed from allocation time in current store tz; a reset may occur slightly early/late on change day — documented |
| Default locale translation coverage low during change | Blocked unless `force`; with `force` missing translations keep old-default text in base columns (flagged in result report) |
| MT provider returns broken markup | Item `MARKUP_MISMATCH`, never auto-published; reviewer can fix manually |
| LLM provider over quota mid-job | Remaining items stay `pending`, job → `completed_with_errors` (auto) or `awaiting_review` with failed count; staff alert |
| Translation edited by human while job item pending for same entity/locale | On job write: if translation row `updated_at` > job `started_at` and `translated_by=human`, item becomes `skipped` with reason `HUMAN_EDITED` |
| Entity deleted while in a job | Item `skipped` (`ENTITY_DELETED`) |
| Locale removed while job running | Items for that locale `skipped`; job continues |
| Exchange-rate provider returns stale date (holiday) | Same `effective_from` ⇒ idempotent no-op |
| VIES unavailable | `VAT_VALIDATION_UNAVAILABLE`; status unchanged; UI retry |
| Country address rules updated by platform release make existing addresses invalid | Existing data untouched; validation applies on next edit only |
| URL template missing for password reset | F14 flow fails with `URL_TEMPLATE_MISSING` unless the storefront passes `redirect_url`; readiness check shows blocking warning for channels with password login enabled |
| Restricted staff calls `channel.list` | Only allowed channels returned; `channel.get` of others ⇒ `NOT_FOUND` (not `PERMISSION_DENIED`, to avoid enumeration) |
| App-managed channel edited by human | Allowed with warning; event lets app reconcile |
| Environment clone to sandbox | Channels copied with same slugs & statuses; T-3 forces payment test mode; storefront URLs copied — UI banner on cloned env suggests updating `storefront_base_url` |

## 14. Non-functional

- **Limits**: channels per env ≤ plan (`channels.max`, default Free 1 / Starter 3 / Growth 10 / Scale 50 / Enterprise 200); countries per channel ≤ 250; locales per env ≤ 50, per channel ≤ 30; URL template length ≤ 2 048; glossary ≤ 5 000 terms; translation job ≤ 50 000 items; concurrent jobs ≤ 3; translation bulk upsert ≤ 100 items/request; exchange-rate pairs ≤ 50.
- **Performance**: `channel.get`/`shop.get` storefront p95 < 50 ms (cached; invalidated on `channel.*`/`store_settings.updated`); `translation.list` p95 < 400 ms for 10 000 entities with state filter (requires index `(environment_id, locale, status)` on every `*_translation` table — module owners must add it); fallback resolution adds ≤ 5 ms per entity (translations loaded in the same query via lateral join on chain locales).
- **Caching**: reference data cached in-process 24 h (versioned by `data_version`); store settings & channels cached per env with event-driven invalidation (≤ 5 s staleness).
- **Retention**: `translation_job_item` purged per `data_retention`; `exchange_rate` kept indefinitely by default; removed-locale translations purged after 30 days.
- **Security**: settings changes audited with before/after (F02); `vat_id` and identifiers are not secrets but are excluded from Storefront except as noted; Slack targets validated to belong to env connections; MT/LLM requests send only the entity texts and glossary — never customer PII (translatable entities contain none; enforced by registry: only registered catalog/content types are translatable).
- **LLM data handling**: LLM provider configured at platform level with zero-retention terms; style instructions treated as data, not system instructions (prompt-injection hardening: source texts wrapped as quoted content; output validated structurally).
- **Availability**: translation and exchange-rate jobs are background (at-least-once, idempotent); failures never block storefront reads.

## 15. Acceptance criteria

- AC-F05-01 Given a new production environment, when provisioning completes, then exactly one `store_settings` row exists with `timezone`, `default_country`, default `number_formats`, and one default `environment_locale`.
- AC-F05-02 Given production store settings without `legal_name`, when `channel.activate` is called, then it fails with `SETTINGS_INCOMPLETE` and `details.missing` contains `legal_name`.
- AC-F05-03 Given format `{channel_code}-{yyyy}-{seq:6}` scope channel reset yearly, when `store_settings.preview_number(kind=order, channel=PL)` is called on 2026-12-02, then example is `PL-2026-000001` for a fresh sequence.
- AC-F05-04 Given format `INV-{seq}` with `reset=yearly`, when saving, then error `NUMBER_FORMAT_NOT_UNIQUE` on `number_formats.invoice.format`.
- AC-F05-05 Given `channel.create` with 5 providers registered, when it succeeds, then one row exists in each of `channel_inventory_settings`, `channel_tax_config`, `channel_checkout_settings`, `channel_payment_settings`, `channel_order_settings` for the channel, and `channel.created` is emitted once.
- AC-F05-06 Given F12 provider validation fails during `channel.create`, then no channel row and no settings rows exist afterwards (atomic) and the error field is prefixed `settings_overrides.channel_tax_config`.
- AC-F05-07 Given a channel with `first_activated_at` set, when updating `slug`, then `CHANNEL_SLUG_IMMUTABLE`.
- AC-F05-08 Given a channel with ≥ 1 order, when updating `currency_code`, then `CHANNEL_CURRENCY_LOCKED` with `details.orders ≥ 1`.
- AC-F05-09 Given a channel with listings but no orders/checkouts, when changing currency PLN→EUR with `listing_price_strategy=convert_with_rate` and rate PLN→EUR 0.2300, then a listing price 100.00 PLN becomes 23.00 EUR (rounded to 2 decimals) and `channel.currency_changed` is emitted.
- AC-F05-10 Given an inactive channel, when the Storefront API requests `product.list(channel: slug)`, then `CHANNEL_INACTIVE` is returned; `channel.get` returns `status: inactive`.
- AC-F05-11 Given channel A (PLN, 10 orders) and channel B (EUR), when deleting A with `migrate_to_channel_id=B`, then `CHANNEL_MIGRATION_CURRENCY_MISMATCH`.
- AC-F05-12 Given channel A (PLN, 10 orders, 2 active checkouts) and channel C (PLN), when deleting A with migration to C in production with correct `confirm_slug`, then after the operation all 10 orders and 2 checkouts have `channel_id=C`, checkouts have expired prices, each order has an `order_event` `channel_migrated`, A no longer exists, and `channel.deleted` carries `migrated_counts`.
- AC-F05-13 Given the default channel, when deleting it, then `CHANNEL_IS_DEFAULT`.
- AC-F05-14 Given env locales `en` (default), `de-DE`, `de-AT` with `de-AT.fallback_locale=de-DE`, and a product with only a German (de-DE) published name, when the storefront requests locale `de-AT`, then the German name is returned with `resolved_locale=de-DE`.
- AC-F05-15 Given a product translation in `pl-PL` saved when name was "Shirt", when the source name changes to "T-Shirt", then `translation.list(state=outdated, locale=pl-PL)` includes the product.
- AC-F05-16 Given a draft translation, when the storefront reads the product in that locale, then it receives the fallback value, and Admin `translation.get` shows the draft.
- AC-F05-17 Given a user with `translations:write` but without `translations:publish`, when calling `translation.upsert` with `status=published`, then `PERMISSION_DENIED`.
- AC-F05-18 Given a translation job (LLM, review mode, 20 products × 2 locales), when it completes, then 40 items are `translated`, job is `awaiting_review`, and no published translation was overwritten.
- AC-F05-19 Given glossary term "SuperFlex" (do_not_translate), when the LLM output lacks "SuperFlex", then the item has a `GLOSSARY_VIOLATION` QA issue.
- AC-F05-20 Given an XLIFF export of de-DE, when the source of one product changes before import, then that unit's import row fails with `SOURCE_CHANGED_SINCE_EXPORT` and other rows import.
- AC-F05-21 Given manual rate EUR→PLN 4.3000 effective 2026-12-01 and `derive_inverse=true`, when `exchange_rate.latest(base=PLN, quotes=[EUR])`, then rate ≈ 0.2325581395 with `derived=true`.
- AC-F05-22 Given ECB sync runs twice for the same reference date, then only one row per pair exists for that `effective_from`.
- AC-F05-23 Given a user restricted to channel PL with `orders:read`, and preference `order.new` with no channel filter, when an order is created in channel EU, then no notification is routed to that user.
- AC-F05-24 Given `address.validate` for country PL with postal code "00001", then error `POSTAL_CODE_INVALID` and normalized suggestion absent; with "00-001" valid.
- AC-F05-25 Given URL template `{base_url}/p/{slug}`, when saving, then `URL_TEMPLATE_UNKNOWN_PLACEHOLDER` with field `url_templates.product`.
- AC-F05-26 Given a channel with password login enabled and no `password_reset` template (store default also missing), then `channel.readiness` returns a `warning` check `url_template.password_reset`.
- AC-F05-27 Given the plan allows 3 channels and 3 exist, when creating a 4th, then `PLAN_LIMIT_EXCEEDED`.
- AC-F05-28 Given `storefront_api_enabled=false`, when any Storefront op except `shop.get` is called, then `STOREFRONT_DISABLED` with `maintenance_message` in the requested locale.

## 16. Build slices

| Slice | Scope | Depends on | Done when |
|---|---|---|---|
| **F05.1 Reference data** | `country`, `country_subdivision`, `currency` tables + seed pipeline (ISO, CLDR, Google i18n address data); `country.*`, `currency.*`, `address.validate`, `address.format` ops (Admin + Storefront); shared Address form component spec handed to F25 | F04 API skeleton | AC-F05-24; seed covers 249 countries, all ISO 4217 active currencies |
| **F05.2 Store settings core** | `store_settings` table, provisioning hook (§8.1), get/update, validation of identifiers, number formats (+ preview), branding asset refs, legal links, retention, customer account & address settings; General/Legal/Branding/Numbering/Retention screens | F02 (environment), F09 (asset picker; can stub), F05.1 | AC-F05-01..04 |
| **F05.3 Channels core** | `channel`, `channel_country`, `channel_locale` (+ minimal `environment_locale` default row), CRUD, activate/deactivate, default channel, readiness (blocking checks only), immutability rules, URL templates & render, Storefront `channel.get/list`, `shop.get`; channels list + detail General/Markets/Storefront tabs | F05.2 | AC-F05-07, 08, 10, 13, 25, 27 |
| **F05.4 Channel settings provider registry & wizard** | `ChannelSettingsProvider` interface, registry, transactional create with providers (stubs allowed until F10/F12/F15/F16/F18 land), wizard UI steps 1–4 & 6, duplicate channel, module tab mount points in channel detail | F05.3 | AC-F05-05, 06 |
| **F05.5 Channel copy listings & currency change** | copy_from (bulk operation via F23; price conversion via F12 one-time rule), `on_currency_changed` hooks, wizard step 5 | F05.4, F05.8, F07, F12.x (channel price derivation), F23 bulk operations | AC-F05-09 |
| **F05.6 Channel deletion with migration** | preflight, migration loop via providers, deletion op, modals | F05.4, F15, F16, F18 provider `migrate` | AC-F05-11, 12 |
| **F05.7 Locales** | `environment_locale` full ops, fallback chain resolver library (shared by all modules), Languages screen, locale-related channel validation | F05.3 | AC-F05-14 |
| **F05.8 Exchange rates** | `exchange_rate`, settings, manual CRUD, ECB/NBP built-in sync job, provider via F24, latest/derived lookup library, screen | F05.2, (F24 for 3rd-party providers) | AC-F05-21, 22 |
| **F05.9 Translation core** | Translatable entity registry, generic `translation.*` ops over module tables, `source_hash`, outdated detection, publish permissions, `store_settings_translation` | F05.7; at least one module translation table (F07) | AC-F05-15, 16, 17 |
| **F05.10 Translation dashboard** | Overview matrix, entity lists, side-by-side editor, coverage cache | F05.9, F25 shared components | Coverage matrix renders for 10 000 products < 1 s |
| **F05.11 Translation jobs & glossary** | `translation_job`, `translation_job_item`, `translation_glossary_term`, LLM provider adapter, MT integration adapter (sync extension point), QA checks, review workflow UI, auto-translate new content, quotas/metering | F05.9, F04 (sync ext), F03 meter, F24 (MT connectors) | AC-F05-18, 19 |
| **F05.12 XLIFF/CSV exchange** | export/import via F23 jobs, agency job flow | F05.11, F23 | AC-F05-20 |
| **F05.13 Staff notification preferences** | `staff_notification_preference`, alert catalog, preference ops, preferences screen, routing resolver library consumed by F25 | F05.2, F02 permissions, F25.x inbox (for delivery), F24 Slack (optional) | AC-F05-23 |
| **F05.14 Default locale change operation** | §8.8 long-running swap | F05.9, F23 bulk_operation | Swap of 10 000 products completes with consistent reads |

## 17. Open questions

1. **Missing translation tables** (Q1): F07 (`product_media_translation`) and F20 (loyalty/referral translation tables) added NEW tables; customer-facing names of `voucher`, `promotion_rule`, `subscription_topic`, `return_reason`, and `warehouse` pickup instructions still have no translation tables. Proposal: add `<entity>_translation` tables owned by F13/F19/F18/F10 and register them in §8.6.1. F07 `digital_content.license_text` [T] also lacks a table.
2. **Field-level staleness** (Q2): recommend every `*_translation` table add optional `field_source_hashes jsonb` (field → hash) to show exactly which fields are outdated. Requires a 01 §12 amendment.
3. **F24 category** (Q3): exchange-rate providers and machine-translation providers need F24 categories `exchange_rates` and `machine_translation` (not in the registry's category list).
4. **NEW tables** (Q4): `store_settings_translation`, `translation_job_item`, `translation_glossary_term` are not in the registry — please add (prefix `gls` proposed for glossary terms).
5. **Settings ownership alignment** (Q5): customer account settings are owned by F14 (`customer_account_settings`), reporting currency by F22 (`analytics_settings`); F14 refers to an `F05.reporting_currency` fallback — it should read F22's setting instead. F07 expects catalog defaults in `store_settings` — provided as `catalog_settings` (§5.1.4).
6. **Per-channel order numbering vs F18** (Q6): `number_formats.*.scope = channel` requires F18 `order_number_sequence` to key by `(kind, scope_key, period_key)` — F18 must confirm.
7. **Storefront kill switch location** (Q7): `storefront_api_enabled` could alternatively live on F02 `environment` (applies before settings are loaded). Kept here for merchant-facing control; F04 enforces.
8. **Multiple currencies per channel** (Q8): out of scope (one currency per channel, Saleor parity). Shopify-Markets-style presentment currencies with FX conversion would need a different pricing model — confirm it is not needed for v1.
9. **Channel-level tax display for POS/marketplace** — confirm marketplace channels should still be subject to F12 taxes (some marketplaces collect VAT themselves as deemed supplier).
