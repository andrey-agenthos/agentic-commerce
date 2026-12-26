# F12 — Taxes & Price Lists

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **C-14, R-20**. Where they conflict with this doc, 03 wins.

> **Status:** Draft v0.1 · **Owner module:** F12 · **Layer:** 2 (Catalog; after F05/F07) · **Dashboard:** Store
> Normative references: `01-conventions.md` §5 (money), §6 (rounding & pricing pipeline — F12 owns steps 1 and 6), §9.2 (sync extension points), §12; `02-entity-registry.md` F12 tables, §3 FKs (`tax_class_id` on product/product_type/shipping_method, `price_list_assignment.customer_group_id`), §5 resources `taxes`, `price_lists`.
> Tables owned (registry): `tax_class`, `tax_class_country_rate`, `tax_configuration`, `channel_tax_config`, `tax_exemption`, `price_list`, `price_list_entry`, `price_list_assignment`, `channel_price_rule`.
> Tables added (NEW — not in registry): `vat_number_validation`, `channel_price_lock`, `channel_price_rule_run`.

---

## 1. Summary

**Purpose.** F12 answers two questions for every priced line in the platform:
1. **"What is this customer's base price for this variant in this channel at this quantity?"** — price lists (B2B, wholesale, VIP, tiered/volume pricing) on top of F07 channel listing prices (pipeline step 1, 01 §6.3), plus *derivation* of channel prices from a base channel (FX + markup + psychological rounding).
2. **"How much tax applies, and how is it split?"** — tax classes, country/subdivision rates, per-channel tax configuration (gross vs net, display, strategy), EU VAT rules (OSS destination rates, B2B reverse charge with VIES validation, exports), tax exemptions, shipping tax, and the synchronous tax-app extension point (Avalara, TaxJar, Stripe Tax via F24/apps) (pipeline step 6).

**In scope**
- Tax classes, rates per country & subdivision with effective dates, built-in EU VAT reference rates prefill.
- Environment `tax_configuration` and 1:1 `channel_tax_config` incl. per-country exceptions.
- Flat-rate tax engine (net & gross modes, rounding per 01 §6.1, discount interplay, shipping tax modes, exemptions, reverse charge, exports).
- Tax app strategy: `checkout.calculate_taxes` / `order.calculate_taxes` sync extension points with configurable failure policy.
- VAT number validation service (VIES) used by F05 (store VAT ID), F14 (customer VAT ID), F15/F18 (checkout/order VAT ID).
- Tax exemptions (customer / customer group certificates), checkout/order-level exemption toggle semantics.
- Tax snapshot contract persisted by F15/F18 (TaxBreakdown) and the tax report data contract consumed by F22 (VAT per rate per country, OSS, reverse-charge list).
- Price lists: override and percent-adjust types, tiers (`min_quantity`), product- or variant-level entries, assignments to customer groups / customers / channel audience, validity windows, priority resolution, interplay with F13 promotions/vouchers, storefront exposure (customer price + tier table).
- Channel price rules: derive a channel's listing prices from another channel (exchange rate, markup, rounding endings, min margin), auto-sync vs one-time, manual-override locks.
- Omnibus contract with F07 (which F12 price changes feed `variant_price_history`).
- Dashboard: Taxes settings (channels, countries, tax classes, exemptions, EU/OSS settings, simulator), Price lists, Channel pricing rules.

**Out of scope (v1)**
- Customs duties / landed cost (DDP) — 90-gaps; can be provided by a tax app returning extra "duty" jurisdictions (rendered as tax lines) in future.
- Filing/remittance of tax returns (done in the tax app or by the accountant; F12 provides report data).
- Compound taxes computed by flat rates (e.g. historic Québec) — tax apps only.
- Single-purpose voucher VAT treatment for gift cards (gift cards are multi-purpose vouchers: not taxed at sale, not taxed at redemption).
- B2B quotes, contract pricing negotiation workflows, approval rules (90-gaps).
- Multiple currencies per price list.

## 2. Dependencies

| Direction | Module | What |
|---|---|---|
| Requires | F05 | `channel` (currency, default_country), `country` (EU membership, VAT prefix, excluded subdivisions), `country_subdivision`, `currency.decimals`, `exchange_rate` (channel price rules, OSS EUR conversion), `store_settings.legal_address` / `vat_id` (origin, VIES requester), store timezone |
| Requires | F07 | `product_variant`, `product` (`tax_class_id` override), `variant_channel_listing` (base price, compare_at, cost), `variant.bulk_update_channel_prices` op with `source = price_rule` (BR-F07-39), `variant_price_history` (Omnibus) |
| Requires | F06 | `product_type.tax_class_id`, `product_type.kind` (gift_card ⇒ not taxable) |
| Requires | F14 | `customer`, `customer_group`, `customer_group_member` (materialized), `customer.vat_id`, `customer.vat_id_status`, `customer.resolve_pricing_context` |
| Requires | F04 | Sync extension point registry, app tokens, circuit breaker, event outbox |
| Requires | F24 | Tax app connectors (Avalara AvaTax, TaxJar, Stripe Tax), VIES/HMRC validation connector (built-in default), exchange-rate providers (via F05) |
| Requires | F23 | Price list CSV import/export, large channel-price-rule runs as `bulk_operation` |
| Consumed by | F15 | `price.resolve` (step 1), `tax.calculate` (step 6), VAT validation at checkout, TaxBreakdown snapshot |
| Consumed by | F18 | Same for draft orders and order edits (`order.calculate_taxes`), order snapshots, refunds tax split |
| Consumed by | F13 | Price-list provenance per unit (`exclude_price_list_items`), price list `allow_*` flags |
| Consumed by | F17 | `tax_class` on `shipping_method` |
| Consumed by | F22 | Tax report dataset contract (§8.12), `tax_class` dimension |
| Consumed by | F07 | Storefront customer price (`price.resolve` with qty=1, tier table), display gross/net conversion (`tax.estimate_display_price`) |
| Consumed by | F05 | `ChannelSettingsProvider` implementation for `channel_tax_config` |

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| Tax class | Category of goods/services that shares tax treatment (Standard, Reduced – food, Books, Zero-rated, Not taxable – gift cards). Assigned to product type (default), product (override), shipping method. |
| Rate category | EU-harmonised label of a class (`standard`, `reduced`, `reduced_alt`, `super_reduced`, `parking`, `zero`, `exempt`, `not_taxable`, `custom`) used to prefill country rates from the built-in EU reference table. |
| Country rate | `tax_class_country_rate` row: percentage for (class, country[, subdivision]) valid within dates. Row with `tax_class_id = NULL` = **country default rate** (applies to products without class or class without a specific row). |
| Prices entered with tax (gross mode) | Catalog prices include tax (EU B2C). Tax is **extracted**: `tax = gross × r / (100 + r)`. |
| Net mode | Catalog prices exclude tax (US, B2B). Tax is **added**: `tax = net × r / 100`. |
| Display gross prices | Whether storefront displays prices incl. tax. Independent of entry mode. |
| Gross price basis | In gross mode with destination-based rates: `stable_gross` (same gross everywhere; net varies by country — default) or `stable_net` (net derived using the channel default country's rate; gross recalculated with destination rate). |
| Strategy | `flat_rates` (F12 engine) or `tax_app` (sync extension point to an app/connector). |
| Tax scheme | Classification of a taxed line: `domestic`, `oss` (EU distance sale at destination rate), `origin_distance` (EU distance sale below threshold at origin rate), `reverse_charge` (EU B2B, 0 %), `export` (outside customs/VAT territory, 0 %), `exempt` (exemption certificate), `not_taxable` (gift cards, outside scope), `no_tax` (channel does not charge taxes), `tax_app` (provider-determined). |
| OSS | EU One-Stop-Shop (Union scheme): B2C cross-border sales of goods/services within the EU are taxed at the **destination** member state rate and declared quarterly in the member state of identification. Applies when EU-wide cross-border B2C sales exceed EUR 10 000/year or the seller opts in. |
| IOSS | Import One-Stop-Shop for consignments ≤ EUR 150 imported into the EU (non-EU sellers) — supported only as configuration flag passed to tax apps (v1). |
| Reverse charge | EU intra-community B2B supply: seller charges 0 %, buyer self-accounts VAT; requires buyer's VAT ID valid in VIES and buyer member state ≠ seller member state. Invoice note required (F18). |
| VIES | EU VAT Information Exchange System; returns validity, name, address and a **consultation number** (proof). |
| Tax exemption | Customer/group certificate exempting from tax (US resale certificate, non-profit, diplomatic, government) for given countries/subdivisions/classes and dates. |
| TaxBreakdown | JSON snapshot persisted on each checkout/order line and on shipping (§5.11) — rate, amount, class, jurisdiction(s), scheme, source. |
| Price list | Named set of customer-specific prices for one currency (optionally one channel): `override` (fixed prices per entry) or `percent_adjust` (± % off a basis for a scope, entries override). |
| Price list entry | Price for (variant or product, `min_quantity`) in a list. Multiple `min_quantity` rows = **tiers**. |
| Assignment | Who gets a price list: customer group, individual customer, or the channel audience (everyone / logged-in in that channel). |
| Base price | Result of step 1: price-list price ?? `variant_channel_listing.price_amount`. |
| Channel price rule | Derivation of target channel listing prices from a source channel: `target = round_ending(source × fx × (1 + markup))`, with margin floor and locks. |
| Price lock | A (variant, target channel) pair excluded from rule-driven updates (manual edit or explicit lock). |
| Psychological ending | Rounding that makes prices end in .99/.95/.90/.00, or round to multiples of 5/10. |

## 4. User stories

**Merchant admin / finance**
- US-F12-01 As an admin I create tax classes Standard (23 %), Reduced (8 %), Super-reduced (5 %), Zero and "Gift cards – not taxable", and prefill all EU countries' rates from the built-in reference with one click.
- US-F12-02 As an admin selling from Poland to all EU consumers under OSS, I configure destination-based rates so a German consumer pays 19 % and a French consumer 20 %, while gross prices stay identical.
- US-F12-03 As an admin I enable reverse charge so a French company with a valid VAT ID pays 0 % VAT and the invoice states "Reverse charge".
- US-F12-04 As an admin selling in the US I connect Avalara and choose "block checkout if Avalara is down" for the US channel.
- US-F12-05 As finance I download the OSS report for Q3: per member state and rate, taxable base and VAT in EUR at the ECB rate on the last day of the quarter.
- US-F12-06 As an admin I approve a customer's uploaded resale certificate so their US orders are tax-exempt in TX and CA until the certificate expires.
- US-F12-07 As an admin I choose whether shipping is taxed by its own class or proportionally to the basket's rates.

**Catalog manager / B2B sales**
- US-F12-10 As a B2B manager I create price list "Wholesale A" (EUR, channel B2B) with 30 % off base price for all products except brand X, and explicit tier prices for SKU-123 (10+ units 8.50, 50+ units 7.90).
- US-F12-11 As a B2B manager I assign "Wholesale A" to the customer group "Wholesale tier A" and to one key account directly with a higher-priority list.
- US-F12-12 As a marketer I create a VIP price list valid during November for logged-in VIP group members and decide it must not stack with catalogue promotions ("best of").
- US-F12-13 As a catalog manager I set EU – EUR prices to derive from PL – PLN at today's rate +5 % markup rounded to .99, auto-syncing when PLN prices change, except products I price manually.
- US-F12-14 As a catalog manager I import 20 000 price list entries from CSV (F23) and export them back.
- US-F12-15 As a catalog manager I check "what price does customer X pay for SKU-123 × 12 in channel B2B?" and see why.

**Shopper**
- US-F12-20 As a logged-in wholesale customer I see my price on listing and product pages and a tier table ("10+: 8.50 €, 50+: 7.90 €").
- US-F12-21 As an EU business buyer I enter my VAT ID at checkout and immediately see VAT removed when it validates.

**Developer / app**
- US-F12-30 As a tax app developer I implement `checkout.calculate_taxes` and return per-line taxes and jurisdictions.
- US-F12-31 As a developer I query storefront `price.tiers(variant, channel)` for the logged-in customer.

**AI agent via MCP**
- US-F12-40 As an AI agent I call `price_explain` to answer a support question about a customer's price.
- US-F12-41 As an AI agent I call `channel_price_rule_run` with `dry_run=true` and present the diff before applying.

## 5. Data model

"＋ std" = 01 §4 standard columns (`created_at`, `updated_at`, `created_by`, `updated_by`, `version`, `metadata`, `private_metadata`). All tables are environment-scoped; `environment_id` leads every index (T-1).

### 5.1 `tax_class` (E, prefix `txc`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | FK → `environment.id` | |
| `name` | text | N | | 1–100; unique per env (case-insensitive) | "Standard", "Reduced – food" |
| `code` | text | N | slug(name) | slug rule, ≤ 64; unique per env | Stable key for imports/apps |
| `description` | text | Y | NULL | ≤ 500 | |
| `rate_category` | enum(standard\|reduced\|reduced_alt\|super_reduced\|parking\|zero\|exempt\|not_taxable\|custom) | N | `custom` | | Drives EU reference prefill and OSS reporting labels; `not_taxable` ⇒ rate forced 0 and scheme `not_taxable` |
| `is_default` | boolean | N | false | ≤ 1 per env (partial unique) | Fallback class when product/type has none (mirrors `tax_configuration.default_tax_class_id`; kept in sync) |
| `tax_app_codes` | jsonb | N | `{}` | `{ "<provider_key>": "code ≤ 64" }`, ≤ 10 keys | Provider tax codes: `{"avalara":"PC040100","stripe_tax":"txcd_99999999","taxjar":"20010"}` passed to tax apps |
| `sort_order` | integer | N | 0 | | |
| `external_reference` | text | Y | NULL | unique per env when not null | |
| ＋ std | | | | | |

Indexes: `uq_tax_class_name (environment_id, lower(name))`, `uq_tax_class_code (environment_id, code)`, `uq_tax_class_default (environment_id) WHERE is_default`.

Seed on environment creation (non-deletable while referenced): "Standard" (`standard`, default), "Reduced" (`reduced`), "Zero" (`zero`), "Not taxable – gift cards" (`not_taxable`), "Shipping" (`standard`).

### 5.2 `tax_class_country_rate` (E)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | (no public prefix; API addresses by natural key) |
| `environment_id` | uuid | N | | | |
| `tax_class_id` | uuid | Y | NULL | FK → `tax_class.id` ON DELETE CASCADE | NULL = **country default rate** |
| `country_code` | char(2) | N | | FK → `country.code` | |
| `subdivision_code` | text | Y | NULL | FK → `country_subdivision.code`; must belong to `country_code` | Override for a subdivision (US state, ES-CN, PT-30 Madeira, IT-…) |
| `rate` | numeric(7,4) | N | | 0 ≤ rate ≤ 100 | Percent |
| `label` | text | Y | NULL | ≤ 64 | Customer/invoice label ("VAT", "MwSt.", "Sales tax CA") — default "Tax" |
| `jurisdiction_name` | text | Y | NULL | ≤ 128 | e.g. "Germany", "California" |
| `valid_from` | date | Y | NULL | | Inclusive, store-local date; NULL = since always |
| `valid_until` | date | Y | NULL | > valid_from | Inclusive; NULL = open |
| `source` | enum(manual\|eu_reference\|import) | N | `manual` | | Origin of the value |
| `reference_version` | text | Y | NULL | | EU reference dataset version used |
| `created_at` / `updated_at` | timestamptz | N | now() | | |
| `created_by` / `updated_by` | actor_ref | Y | | | |

Indexes: `uq_tccr (environment_id, coalesce(tax_class_id, '00000000-…'), country_code, coalesce(subdivision_code,''), coalesce(valid_from,'-infinity'))`; `ix_tccr_lookup (environment_id, country_code, tax_class_id, subdivision_code)`. Constraint (service-level): validity windows for the same `(class, country, subdivision)` must not overlap (`RATE_PERIOD_OVERLAP`).

### 5.3 `tax_configuration` (E, 1:1 environment)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | PK, FK → `environment.id` | |
| `default_tax_class_id` | uuid | Y | seeded "Standard" | FK → `tax_class.id` ON DELETE RESTRICT | Class for variants whose product and product type have none |
| `default_shipping_tax_class_id` | uuid | Y | seeded "Shipping" | FK → `tax_class.id` | Class for shipping methods without one |
| `gift_card_tax_class_id` | uuid | Y | seeded "Not taxable – gift cards" | FK → `tax_class.id` | Forced for `product_type.kind = gift_card` lines |
| `shipping_tax_mode` | enum(tax_class\|weighted_by_lines) | N | `tax_class` | | §8.4 |
| `origin_country` | char(2) | Y | `store_settings.legal_address.country` ?? `store_settings.default_country` | FK → `country.code` | Seller establishment for EU logic & origin rates |
| `origin_subdivision` | text | Y | NULL | | |
| `eu_rate_basis` | enum(destination\|origin) | N | `destination` | | `destination` = OSS/registered; `origin` = below EUR 10 000 threshold and not opted in |
| `oss_registered` | boolean | N | false | | Union OSS registration |
| `oss_member_state` | char(2) | Y | NULL | EU member; required iff `oss_registered` | Member state of identification |
| `ioss_registered` | boolean | N | false | | Passed to tax apps; flat rates treat ≤ €150 imports per destination rates if configured |
| `eu_distance_sales_threshold_alert` | boolean | N | true | | Alert when calendar-year EU cross-border B2C sales reach 80 % / 100 % of EUR 10 000 while `eu_rate_basis = origin` |
| `vat_registrations` | jsonb | N | `[]` | `[{ "country": "GB", "vat_id": "GB123456789", "since": "2026-01-01" }]`, ≤ 100 | Local registrations (non-EU like GB, NO, CH or EU fixed establishments); informs export vs domestic treatment |
| `reverse_charge_enabled` | boolean | N | true | | EU B2B reverse charge (channel may override) |
| `vat_validation_mode` | enum(off\|format_only\|vies) | N | `vies` | | How customer VAT IDs are validated |
| `vat_validation_unavailable_policy` | enum(charge_tax\|accept_format_valid\|block_checkout) | N | `charge_tax` | | When VIES is down: charge VAT (refundable later), accept and revalidate async, or block |
| `vat_validation_cache_days` | integer | N | 30 | 1–365 | Reuse of a `valid` result |
| `missing_rate_policy` | enum(zero\|use_country_default\|error) | N | `zero` | | When no class/country rate row exists for a taxable destination (after defaults) |
| `tax_app_timeout_ms` | integer | N | 10000 | 1000–20000 | 01 §9.2 |
| `tax_app_failure_policy` | enum(block\|fallback_flat_rates) | N | `block` | | Default for channels; applies to *completion*; estimates always fall back |
| `exemption_requires_review` | boolean | N | true | | Customer-submitted certificates start `pending_review` |
| ＋ std | | | | | |

Rounding is not configurable: per-line rounding per 01 §6.1 always applies.

### 5.4 `channel_tax_config` (E, 1:1 channel)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `channel_id` | uuid | N | | PK, FK → `channel.id` ON DELETE CASCADE | |
| `environment_id` | uuid | N | | | |
| `charge_taxes` | boolean | N | true | | false ⇒ scheme `no_tax` (net = gross = entered) |
| `prices_entered_with_tax` | boolean | N | by country (§8.9) | | Gross vs net entry (01 §6.2) |
| `display_gross_prices` | boolean | N | = prices_entered_with_tax | | Storefront display preference returned with prices |
| `gross_price_basis` | enum(stable_gross\|stable_net) | N | `stable_gross` | only meaningful when prices_entered_with_tax | §8.2 |
| `zero_rated_gross_handling` | enum(remove_reference_tax\|keep_gross) | N | `remove_reference_tax` | | Gross mode + 0 % scheme (reverse charge, export, exempt): remove the tax contained at the reference rate, or charge the gross price as net |
| `strategy` | enum(flat_rates\|tax_app) | N | `flat_rates` | | |
| `tax_app_id` | uuid | Y | NULL | FK → `app.id`; app must declare sync events `checkout.calculate_taxes` and `order.calculate_taxes` | Required iff strategy = tax_app and no connection |
| `tax_integration_connection_id` | uuid | Y | NULL | FK → `integration_connection.id` (category `tax`) | Alternative provider (F24 connector). Exactly one of app/connection when strategy = tax_app (`TAX_PROVIDER_REQUIRED`) |
| `tax_app_failure_policy` | enum(block\|fallback_flat_rates) | Y | NULL (inherit env) | | |
| `shipping_tax_mode` | enum(tax_class\|weighted_by_lines) | Y | NULL (inherit env) | | |
| `reverse_charge_enabled` | boolean | Y | NULL (inherit env) | | |
| `country_exceptions` | jsonb | N | `[]` | schema §5.4.1, ≤ 250 entries, unique country | Per destination country overrides |
| ＋ std | | | | | |

#### 5.4.1 `country_exceptions` schema
```json
[
  { "country": "US", "strategy": "tax_app", "tax_app_id": "app_avatax", "tax_integration_connection_id": null,
    "charge_taxes": true, "display_gross_prices": false, "shipping_tax_mode": "tax_class", "tax_app_failure_policy": "block" },
  { "country": "CH", "charge_taxes": false },
  { "country": "NO", "display_gross_prices": true }
]
```
Allowed keys: `country` (required, char(2), must be a channel country — warning otherwise), `charge_taxes`, `strategy`, `tax_app_id`, `tax_integration_connection_id`, `display_gross_prices`, `shipping_tax_mode`, `tax_app_failure_policy`. `prices_entered_with_tax` is **not** overridable per country (prices are entered once per channel). Effective config = channel row overlaid with the matching exception (by tax address country).

### 5.5 `tax_exemption` (E, prefix `txe`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | | |
| `subject_type` | enum(customer\|customer_group) | N | | | |
| `customer_id` | uuid | Y | NULL | FK → `customer.id` ON DELETE CASCADE; required iff subject_type = customer | |
| `customer_group_id` | uuid | Y | NULL | FK → `customer_group.id` ON DELETE RESTRICT; required iff subject_type = customer_group | |
| `kind` | enum(exempt\|reverse_charge) | N | `exempt` | | `reverse_charge` forces scheme reverse_charge for EU cross-border even without live VIES (manual verification) |
| `reason` | enum(resale\|nonprofit\|government\|diplomatic\|education\|medical\|agricultural\|manufacturing\|export\|b2b_verified\|other) | N | | | |
| `reason_note` | text | Y | NULL | ≤ 500; required iff reason = other | |
| `certificate_number` | text | Y | NULL | ≤ 64 | |
| `certificate_asset_id` | uuid | Y | NULL | FK → `asset.id` (document/image) | Uploaded certificate (private asset) |
| `issuing_country` | char(2) | Y | NULL | FK → country | |
| `issuing_subdivision` | text | Y | NULL | | e.g. `US-TX` |
| `countries` | char(2)[] | N | `{}` | each FK-valid | Empty = all countries |
| `subdivisions` | text[] | N | `{}` | | Empty = all subdivisions of listed countries |
| `tax_class_ids` | uuid[] | N | `{}` | | Empty = all classes |
| `applies_to_shipping` | boolean | N | true | | |
| `valid_from` | date | N | today | | Store-local |
| `valid_until` | date | Y | NULL | ≥ valid_from | |
| `status` | enum(pending_review\|active\|rejected\|revoked\|expired) | N | `active` (staff) / `pending_review` (customer-submitted & `exemption_requires_review`) | | §7.1 |
| `tax_app_exemption_code` | text | Y | NULL | ≤ 32 | e.g. Avalara entity/use code `G` (resale) passed to tax apps |
| `reviewed_by` | actor_ref | Y | | | |
| `reviewed_at` | timestamptz | Y | | | |
| `rejection_reason` | text | Y | NULL | ≤ 500 | |
| ＋ std | | | | | |

Indexes: `ix_txe_customer (environment_id, customer_id, status)`, `ix_txe_group (environment_id, customer_group_id, status)`, `ix_txe_expiry (environment_id, status, valid_until)`.

### 5.6 `vat_number_validation` (E) — **NEW — not in registry**

Cache and legal proof of VAT ID checks.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | | |
| `vat_id` | text | N | | normalized: uppercase, no spaces/dots/dashes, with prefix | `FR40303265045` |
| `country_prefix` | char(2) | N | | VIES prefix (EL for GR, XI for NI) | |
| `status` | enum(valid\|invalid\|format_invalid\|unavailable\|error) | N | | | |
| `registered_name` | text | Y | NULL | | From VIES (may be `---`) |
| `registered_address` | text | Y | NULL | | |
| `consultation_number` | text | Y | NULL | | VIES `requestIdentifier` (requires requester VAT id) — reverse-charge evidence |
| `requester_vat_id` | text | Y | NULL | | Store VAT id used as requester |
| `source` | enum(vies\|hmrc\|ch_uid\|tax_app\|format_only\|manual) | N | `vies` | | `manual` = staff override with note; `format_only` = mode without registry lookup |
| `checked_at` | timestamptz | N | now() | | |
| `expires_at` | timestamptz | N | checked_at + cache days (valid) / + 1 h (unavailable) / + 7 d (invalid) | | Reuse window |
| `note` | text | Y | NULL | ≤ 500 | Manual override justification |
| `checked_by` | actor_ref | Y | | | |
| `context` | jsonb | N | `{}` | `{ "subject": "customer"\|"checkout"\|"order"\|"store", "subject_id": "…" }` | |

Indexes: `ix_vnv_lookup (environment_id, vat_id, checked_at DESC)`. Retention: 10 years (tax evidence), then purge.

### 5.7 `price_list` (E, prefix `prl`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | | |
| `name` | text | N | | 1–100; unique per env (ci) | "Wholesale A" |
| `code` | text | N | slug(name) | slug rule ≤ 64; unique per env | Import/API key |
| `description` | text | Y | NULL | ≤ 1000 | Internal |
| `storefront_label` | text | Y | NULL | ≤ 64 | Optional label shown to the customer ("Wholesale price"); not translated in v1 (Q4) |
| `channel_id` | uuid | Y | NULL | FK → `channel.id` ON DELETE CASCADE | NULL = applies in every channel whose currency = `currency` |
| `currency` | char(3) | N | | FK → `currency.code`; must equal channel currency when channel set (`CURRENCY_MISMATCH`) | |
| `type` | enum(override\|percent_adjust) | N | `override` | | |
| `adjust_percent` | numeric(7,4) | Y | NULL | required iff type = percent_adjust; −99.9999 ≤ x ≤ 1000 (negative = discount) | List-wide adjustment |
| `adjust_basis` | enum(price\|compare_at\|cost) | N | `price` | `cost` ⇒ markup on cost (requires cost; variants without cost are not priced by the list) | Basis for percent adjustment (list-wide and entry-level) |
| `adjust_scope` | jsonb | N | `{"all": true}` | schema §5.7.1 | Which variants the list-wide % applies to |
| `rounding` | enum(none\|nearest_unit\|up_to_99\|up_to_95\|up_to_90\|up_to_00\|nearest_5\|nearest_10) | N | `none` | | Applied to percent-derived prices only (§8.7.3) |
| `tier_quantity_basis` | enum(variant\|product) | N | `variant` | | Tier threshold counts the line qty of the variant, or the total qty of all variants of the same product in the cart (mix & match) |
| `priority` | integer | N | 0 | −1000…1000 | Higher wins (§8.6) |
| `cap_at_base_price` | boolean | N | true | | Never charge more than the channel listing price |
| `allow_catalogue_promotions` | boolean | N | false | | Whether F13 catalogue promotions may apply on top of list prices |
| `promotion_policy` | enum(exclusive\|stack\|best_of) | N | `exclusive` | `stack`/`best_of` require `allow_catalogue_promotions` = true (set implicitly) | §8.6.3 |
| `allow_order_discounts` | boolean | N | true | | Order-level promotions/vouchers may include list-priced units (F13 also checks its `exclude_price_list_items`) |
| `report_as_discount` | boolean | N | false | | true ⇒ base stays listing price and the reduction is recorded as an AppliedDiscount `source=price_list` (§8.6.4) |
| `compare_at_mode` | enum(none\|base_price\|entry) | N | `base_price` | | What the storefront shows struck through next to the list price |
| `is_consumer_facing` | boolean | N | false | | Marks B2C lists (VIP, member prices) for Omnibus handling (§8.11) |
| `valid_from` | timestamptz | Y | NULL | | |
| `valid_until` | timestamptz | Y | NULL | > valid_from | |
| `status` | enum(draft\|active\|archived) | N | `draft` | | Effective state derived §7.2 |
| `entry_count` | integer | N | 0 | | Cache |
| `external_reference` | text | Y | NULL | unique per env when not null | ERP price list id |
| `announced_state` | enum(scheduled\|live\|ended) | Y | NULL | | Scheduler bookkeeping (§7.2): the last validity boundary announced with `price_list.activated` / `price_list.expired`, so each is emitted once. Not exposed in the API |
| ＋ std | | | | | |

Indexes: `uq_prl_code (environment_id, code)`, `uq_prl_name (environment_id, lower(name))`, `ix_prl_active (environment_id, status, currency, channel_id, priority DESC)`.

#### 5.7.1 `adjust_scope` schema
```json
{
  "all": false,
  "category_ids": ["cat_…"], "include_subcategories": true,
  "collection_ids": ["col_…"],
  "product_type_ids": ["pty_…"],
  "brand_ids": ["brd_…"],
  "product_ids": ["prd_…"],
  "variant_ids": ["var_…"],
  "exclude": { "brand_ids": ["brd_premium"], "product_ids": [], "variant_ids": [], "collection_ids": [] }
}
```
Semantics: `all: true` OR union of the include lists, minus `exclude`. Each list ≤ 500 ids. Membership is evaluated against the variant's product at resolution time (category = primary or secondary per F08 `product_category`, smart collections via materialized `collection_product`).

### 5.8 `price_list_entry` (E)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | (no public prefix) |
| `environment_id` | uuid | N | | | |
| `price_list_id` | uuid | N | | FK → `price_list.id` ON DELETE CASCADE | |
| `variant_id` | uuid | Y | NULL | FK → `product_variant.id` ON DELETE CASCADE | Exactly one of variant_id / product_id |
| `product_id` | uuid | Y | NULL | FK → `product.id` ON DELETE CASCADE | Entry for all variants of the product (variant entries win) |
| `min_quantity` | integer | N | 1 | 1 ≤ x ≤ 1 000 000 | Tier threshold (inclusive) |
| `price_amount` | numeric(19,4) | Y | NULL | ≥ 0; ≤ currency decimals precision | Fixed price per unit (entered basis = channel's gross/net mode) |
| `adjust_percent` | numeric(7,4) | Y | NULL | −99.9999…1000 | Entry-level % off `adjust_basis` (exactly one of price_amount / adjust_percent) |
| `compare_at_amount` | numeric(19,4) | Y | NULL | ≥ price | Used when `compare_at_mode = entry` |
| `currency` | char(3) | N | list currency | = list currency | |
| `created_at` / `updated_at` | timestamptz | N | now() | | |
| `created_by` / `updated_by` | actor_ref | Y | | | |

Indexes: `uq_ple (environment_id, price_list_id, coalesce(variant_id, product_id), min_quantity)`; `ix_ple_variant (environment_id, variant_id, price_list_id)`; `ix_ple_product (environment_id, product_id, price_list_id)`. Limits: ≤ 200 000 entries per list; ≤ 20 tiers per (list, variant|product).

### 5.9 `price_list_assignment` (E)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | | |
| `price_list_id` | uuid | N | | FK → `price_list.id` ON DELETE CASCADE | |
| `assignee_type` | enum(customer_group\|customer\|channel_audience) | N | | | |
| `customer_group_id` | uuid | Y | NULL | FK → `customer_group.id` ON DELETE RESTRICT (F14 BR-F14-38 `DEPENDENCY`). The FK is added by F14.7 together with `customer_group`; the assignee check (`CustomerGroupDirectory`) and the pricing context (`CustomerPricingContext`) read F14's groups by default, and F12 answers F14's reference lookup (`PriceListGroupReferences`: count, and removal with `price_list.assignment_changed` on a forced group delete) | iff customer_group |
| `customer_id` | uuid | Y | NULL | FK → `customer.id` ON DELETE CASCADE | iff customer |
| `audience_scope` | enum(everyone\|logged_in) | Y | NULL | required iff channel_audience | Everyone incl. guests, or only authenticated customers |
| `created_at` | timestamptz | N | now() | | |
| `created_by` | actor_ref | Y | | | |

Indexes: `uq_pla_group (environment_id, price_list_id, customer_group_id) WHERE assignee_type='customer_group'`, `uq_pla_customer (…, customer_id)`, `uq_pla_audience (environment_id, price_list_id) WHERE assignee_type='channel_audience'`; `ix_pla_group (environment_id, customer_group_id)`, `ix_pla_customer (environment_id, customer_id)`.

### 5.10 `channel_price_rule` (E, prefix `cpr`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | | |
| `name` | text | N | "{source} → {target}" | ≤ 100 | |
| `source_channel_id` | uuid | N | | FK → `channel.id` ON DELETE CASCADE | |
| `target_channel_id` | uuid | N | | FK → `channel.id` ON DELETE CASCADE; ≠ source; unique per env among non-draft rules | One rule per target channel |
| `rate_source` | enum(fixed\|exchange_rate) | N | `exchange_rate` | fixed requires `fixed_rate`; same currency ⇒ rate 1 | |
| `fixed_rate` | numeric(20,10) | Y | NULL | > 0 | 1 source = rate target |
| `rate_adjust_percent` | numeric(7,4) | N | 0 | −50…50 | FX buffer (e.g. +2 % for volatility), applied to rate |
| `markup_percent` | numeric(7,4) | N | 0 | −90…1000 | Price markup after conversion |
| `rounding` | enum(none\|nearest_minor\|nearest_unit\|up_to_99\|up_to_95\|up_to_90\|up_to_00\|nearest_5\|nearest_10\|custom_ending) | N | `up_to_99` | | §8.7.3 |
| `custom_ending` | numeric(5,4) | Y | NULL | 0 ≤ x < 1 (or < 100 for 0-decimal currencies); required iff custom_ending | e.g. 0.49 |
| `rounding_min_price` | numeric(19,4) | N | 0 | | Below this converted price, use `nearest_minor` (avoid 0.99 for cheap items) |
| `apply_to_compare_at` | boolean | N | true | | Convert compare-at with the same formula (rounding applied) |
| `convert_cost` | boolean | N | true | | Write converted cost (no markup, no rounding beyond minor unit) to target listing |
| `min_margin_percent` | numeric(7,4) | Y | NULL | 0…99 | Margin floor over converted cost: `(price_net − cost) / price_net` |
| `margin_policy` | enum(raise_to_min_margin\|skip\|apply_and_flag) | N | `raise_to_min_margin` | | When result violates floor |
| `scope` | jsonb | N | `{"all": true}` | same schema as §5.7.1 | Which variants |
| `create_missing_listings` | boolean | N | false | | Create target `variant_channel_listing` (and product listing unpublished) for variants listed in source only |
| `publish_created_listings` | boolean | N | false | | |
| `mode` | enum(auto_sync\|one_time) | N | `auto_sync` | | |
| `sync_on` | text[] | N | `{source_price_changed,exchange_rate_updated}` | ⊆ {source_price_changed, exchange_rate_updated, daily} | Auto-sync triggers |
| `lock_on_manual_edit` | boolean | N | true | | Manual target edits create a `channel_price_lock` |
| `max_rate_change_guard_percent` | numeric(7,4) | N | 10 | 0…100 | Auto-sync pauses if the FX rate moved more than this since last run (requires confirmation) |
| `status` | enum(draft\|active\|paused) | N | `draft` | | §7.3 |
| `paused_reason` | text | Y | NULL | | e.g. `RATE_GUARD`, `manual` |
| `last_run_id` | uuid | Y | NULL | FK → `channel_price_rule_run.id` | |
| `last_run_at` | timestamptz | Y | NULL | | |
| `last_rate` | numeric(20,10) | Y | NULL | | Effective rate of the last completed real run; the FX guard (BR-F12-64) compares against it (F12.10) |
| `failed_runs` | integer | N | 0 | ≥ 0 | Consecutive failed automatic runs; 3 pause the rule with `paused_reason = FAILED_RUNS` (F12.10) |
| ＋ std | | | | | |

Indexes: `uq_cpr_target (environment_id, target_channel_id) WHERE status <> 'draft'`, `ix_cpr_source (environment_id, source_channel_id, status)`. Constraint: no cycles (A→B and B→A, or longer chains) — `PRICE_RULE_CYCLE`; chains (A→B→C) allowed up to depth 3.

### 5.11 `channel_price_lock` (E) — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `channel_id` | uuid | N | | FK → `channel.id` ON DELETE CASCADE | Target channel |
| `variant_id` | uuid | N | | FK → `product_variant.id` ON DELETE CASCADE | |
| `reason` | enum(manual_edit\|explicit\|import) | N | | | |
| `note` | text | Y | NULL | ≤ 500 | |
| `locked_at` | timestamptz | N | now() | | |
| `locked_by` | actor_ref | Y | | | |

PK `(environment_id, channel_id, variant_id)`.

### 5.12 `channel_price_rule_run` (E) — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK (proposed prefix `cpx`) | |
| `environment_id` | uuid | N | | | |
| `channel_price_rule_id` | uuid | N | | FK → `channel_price_rule.id` ON DELETE CASCADE | |
| `trigger` | enum(manual\|source_price_changed\|exchange_rate_updated\|daily\|rule_activated\|channel_create) | N | | | |
| `dry_run` | boolean | N | false | | |
| `status` | enum(queued\|running\|completed\|completed_with_warnings\|failed\|cancelled) | N | `queued` | | |
| `rate_used` | numeric(20,10) | Y | | | Effective rate incl. `rate_adjust_percent` |
| `rate_effective_from` | timestamptz | Y | | | Exchange rate row used |
| `variant_ids` | uuid[] | Y | NULL | ≤ 1 000 | Incremental runs (source price changes) — NULL = full scope |
| `counts` | jsonb | N | `{}` | `{evaluated, updated, unchanged, created, skipped_locked, skipped_margin, raised_to_margin, flagged_margin, skipped_no_source_price, errors}` | |
| `diff_asset_id` | uuid | Y | NULL | FK → `asset.id` ON DELETE SET NULL | CSV of changes (dry-run and real). Not filled yet: see `diff_csv` |
| `diff_csv` | text | Y | NULL | | **F12.10 deviation:** the CSV is kept on the run until F09 can store generated files; served by `channel_price_rule_run.diff`. Columns `variant_id, sku, product, old_price, new_price, old_compare_at, new_compare_at, cost, flags` |
| `bulk_operation_id` | uuid | Y | NULL | FK → `bulk_operation.id` (F23) | For runs > 1 000 variants |
| `errors` | jsonb | N | `[]` | first 100 `{variant_id, code, message}` | |
| `started_at` / `finished_at` | timestamptz | Y | | | |
| `created_by` | actor_ref | Y | | | |

Indexes: `ix_cprr_rule (environment_id, channel_price_rule_id, started_at DESC)`. Retention 180 days (keep last 20 per rule regardless).

`counts` also carries `skipped_no_target` (variant without a target listing and `create_missing_listings = false`).

### 5.12a `channel_price_rule_signal` (E) — **NEW (F12.10), internal queue**

The worker's consumer of `variant.price_changed` and `exchange_rate.updated` (§10.2) writes one row per change; the API job `price_rules.tick` (every 15 s) drains it (BR-F12-62 – BR-F12-64). Columns: `id`, `environment_id`, `kind` (price_changed\|rate_updated), `channel_id`, `variant_id` (price changes), `cause` (the F07 `cause`; `done` once the lock pass has seen it), `base_currency`, `quote_currency`, `anomaly` (rate updates), `requested_at`. Rows are deleted once acted on.

### 5.13 TaxBreakdown snapshot (contract; stored by F15/F18, shape owned by F12)

F15 (`checkout_line`, `checkout` shipping) and F18 (`order_line`, `sales_order` shipping, refunds) MUST persist for every line and for shipping:

| Field (F18 column or jsonb) | Type | Description |
|---|---|---|
| `tax_rate` | numeric(7,4) | Effective rate (Σ jurisdictions); weighted effective rate for weighted shipping |
| `tax_amount` | money | Rounded line tax |
| `tax_class_id` | uuid NULL | Class used |
| `tax_class_name` | text | Snapshot |
| `tax_country` | char(2) | Jurisdiction country (destination or origin per scheme) |
| `tax_subdivision` | text NULL | |
| `tax_scheme` | enum (see §3) | |
| `tax_breakdown` | jsonb | Full detail below |

```json
{
  "source": "flat_rates",                       // flat_rates | tax_app | fallback_flat_rates | manual
  "provider": null,                              // "avalara" when tax_app
  "scheme": "oss",
  "country": "DE", "subdivision": null,
  "tax_class": { "id": "txc_…", "name": "Standard", "rate_category": "standard" },
  "rate": "19.0000",
  "jurisdictions": [ { "name": "Germany", "type": "country", "rate": "19.0000", "amount": "3.19", "label": "MwSt." } ],
  "taxable_amount": "16.81", "tax_amount": "3.19", "currency": "EUR",
  "exemption": null,                             // { "id": "txe_…", "reason": "resale", "certificate_number": "…" }
  "reverse_charge": null,                        // { "buyer_vat_id": "FR40303265045", "validation_id": "…", "consultation_number": "WAPIAAAAX…" }
  "components": null,                            // weighted shipping: [{ "rate": "23.0000", "taxable_amount": "8.00", "tax_amount": "1.84", "tax_class_id": "…" }, …]
  "calculated_at": "2026-12-02T10:15:00Z"
}
```
Sales-order level F18 MUST also persist `tax_summary` (Σ per (scheme, country, rate): taxable, tax) and `tax_calculation_source`. F22 reads `tax_country`, `tax_rate`, `tax_scheme` (derives `is_b2b_reverse_charge = scheme = reverse_charge`).

### 5.14 ER diagram

```mermaid
erDiagram
    environment ||--|| tax_configuration : "1:1"
    tax_class ||--o{ tax_class_country_rate : "rates"
    country ||--o{ tax_class_country_rate : ""
    channel ||--|| channel_tax_config : "1:1"
    app |o--o{ channel_tax_config : "tax_app_id"
    tax_class |o--o{ product_type : "tax_class_id (F06)"
    tax_class |o--o{ product : "override (F07)"
    tax_class |o--o{ shipping_method : "F17"
    customer ||--o{ tax_exemption : ""
    customer_group ||--o{ tax_exemption : ""
    environment ||--o{ vat_number_validation : "cache/proof"
    channel |o--o{ price_list : "optional channel"
    price_list ||--o{ price_list_entry : "prices & tiers"
    product_variant |o--o{ price_list_entry : ""
    product |o--o{ price_list_entry : ""
    price_list ||--o{ price_list_assignment : "who"
    customer_group |o--o{ price_list_assignment : ""
    customer |o--o{ price_list_assignment : ""
    channel ||--o{ channel_price_rule : "source"
    channel ||--o| channel_price_rule : "target (1)"
    channel_price_rule ||--o{ channel_price_rule_run : runs
    channel ||--o{ channel_price_lock : ""
    product_variant ||--o{ channel_price_lock : ""
```

---

## 6. Business rules & invariants

**Tax classes & rates**
- BR-F12-01 A variant's tax class = `product.tax_class_id` ?? `product_type.tax_class_id` ?? `tax_configuration.default_tax_class_id`. Gift-card kind products always use `gift_card_tax_class_id` regardless of overrides.
- BR-F12-02 Shipping tax class = `shipping_method.tax_class_id` ?? `tax_configuration.default_shipping_tax_class_id` ?? default class.
- BR-F12-03 A tax class referenced by any product type, product, shipping method, `tax_configuration` or `tax_exemption.tax_class_ids` cannot be deleted (`DEPENDENCY` with counts) unless `reassign_to_tax_class_id` is supplied, which atomically repoints references (F06/F07/F17 internal ops) then deletes.
- BR-F12-04 `rate_category = not_taxable` forces rate 0 and scheme `not_taxable`; rate rows for it are rejected (`RATE_NOT_ALLOWED`).
- BR-F12-05 Rate lookup is date-effective on the **tax point date** = checkout calculation date (store-local) for checkouts; order creation date for orders; for order edits/refunds the original order's tax point unless the edit adds new lines (new lines use edit date).
- BR-F12-06 EU reference prefill (`tax_rate.prefill_eu`) writes `source = eu_reference` rows for every EU member state for classes whose `rate_category` maps to a reference rate; for categories a country lacks (e.g. no super-reduced in DE) it falls back to the next higher category present and reports it in the response (`details.fallbacks`). Existing manual rows are kept unless `overwrite=true`.
- BR-F12-07 Overlapping validity windows for the same (class, country, subdivision) are rejected (`RATE_PERIOD_OVERLAP`).

**Channel tax configuration**
- BR-F12-10 One `channel_tax_config` per channel, created by the F05 channel wizard via `ChannelSettingsProvider` (§8.9 defaults) and deleted with the channel.
- BR-F12-11 `strategy = tax_app` requires exactly one active provider (app with both sync events subscribed and `is_active`, or `integration_connection` category tax with status `connected`) — `TAX_PROVIDER_REQUIRED` / `TAX_PROVIDER_INVALID`.
- BR-F12-12 Changing `prices_entered_with_tax` on a channel with listings requires `price_conversion ∈ {keep_amounts, convert_at_default_country_rate}`; `convert_at_default_country_rate` recomputes every listing price (and compare-at, price-list entries in that channel's currency bound to the channel) from gross to net (or vice versa) using the rate for `channel.default_country` and the variant's class, rounded to currency decimals, via F07 bulk update (`source = tax_mode_change`). Open checkouts get `prices_expire_at = now()`.
- BR-F12-13 Configuration changes never alter existing orders (snapshots). Open checkouts recompute on next mutation (price hash includes tax config version).

**EU VAT**
- BR-F12-20 EU logic applies when `origin_country` is an EU member and the destination is in the EU VAT territory (`country.is_eu_vat_territory` and subdivision ∉ `vat_excluded_subdivisions`).
- BR-F12-21 Reverse charge applies iff: reverse charge enabled (channel ?? env); destination country ≠ origin country; buyer VAT ID present (checkout VAT ID, else billing address `vat_id`, else customer `vat_id`); buyer VAT ID prefix maps to the destination country (EL↔GR, XI↔GB-NIR); VAT ID validation status `valid` (per `vat_validation_mode`; `format_only` treats format-valid as valid); OR an active `tax_exemption.kind = reverse_charge` for the customer covering the destination. Domestic B2B (same country) is taxed normally.
- BR-F12-22 When VIES is unavailable: `charge_tax` ⇒ VAT charged (merchant may refund later after validation); `accept_format_valid` ⇒ reverse charge applied, validation retried asynchronously up to 24 h; if it then returns invalid, staff alert `tax.calculation_failed` with reason `VAT_ID_INVALID_AFTER_ORDER` and order flagged; `block_checkout` ⇒ `checkout.complete` fails with `VAT_VALIDATION_UNAVAILABLE`.
- BR-F12-23 With `eu_rate_basis = origin`, cross-border EU B2C sales use the origin country rates; the EUR 10 000 threshold monitor (`eu_distance_sales_threshold_alert`) sums net cross-border EU B2C sales (converted to EUR at F05 rates) per calendar year and raises staff alerts at 80 % and 100 %. Switching basis is a manual decision.
- BR-F12-24 Sales from an EU origin to destinations outside the EU VAT territory are scheme `export` (0 %) unless `vat_registrations` contains the destination country, in which case the destination's configured rates apply (scheme `domestic` for that registration, e.g. UK VAT for a UK-registered EU seller).
- BR-F12-25 Digital services/products (product_type.kind = digital) follow destination rules identically (B2C destination taxation is mandatory for e-services regardless of threshold since 2021 — implemented by forcing destination basis for `digital` lines when `eu_rate_basis = origin` and the threshold has been exceeded; below threshold origin is allowed). [Simplification documented; tax apps handle exceptions.]

**Exemptions**
- BR-F12-30 An exemption applies to a line iff status `active`, `valid_from ≤ tax point ≤ valid_until`, destination country ∈ `countries` (or empty), subdivision ∈ `subdivisions` (or empty), line class ∈ `tax_class_ids` (or empty), and the subject matches (customer, or customer ∈ group via materialized membership).
- BR-F12-31 A checkout/order may also be exempted ad hoc by staff with `taxes:exempt` (F15 `checkout.tax_exempt`, F18 `sales_order.tax_exempt` flags owned by those modules); scheme `exempt`, `exemption.reason = "manual"`, audit logged.
- BR-F12-32 Customer-submitted exemptions (storefront `tax_exemption.submit`) start `pending_review` when `exemption_requires_review`; they never apply until `active`.
- BR-F12-33 Nightly job expires exemptions past `valid_until` (`tax_exemption.expired`) and emits `tax_exemption.expiring` 30 and 7 days before.

**Tax calculation**
- BR-F12-40 Tax is computed per line on the **post-discount line total** (after steps 2–4) and on post-discount shipping, rounded per line/shipping (01 §6.1); totals are sums of rounded components.
- BR-F12-41 Gift cards and store credit are tenders and never reduce the tax base; loyalty redemptions are discounts and do (01 §6.3).
- BR-F12-42 `charge_taxes = false` ⇒ scheme `no_tax`, tax 0, net = gross = entered amount (both modes).
- BR-F12-43 Tax address = shipping address if the checkout has ≥ 1 shippable line and a shipping address; else billing address; else pickup warehouse address (click & collect: tax at pickup location); else estimate with `channel.default_country` (flag `is_estimate = true`; checkout completion requires a real address — F15).
- BR-F12-44 Tax app responses are validated (§8.5.3); invalid responses are treated as failures.
- BR-F12-45 Tax calculation is deterministic for flat rates: same input hash ⇒ same output (01 §6.3). Tax app results are cached by input hash for the checkout's `prices_expire_at` window.
- BR-F12-46 Draft orders and order edits use `order.calculate_taxes` with the same strategy/policy as the channel; order *creation* from a checkout copies checkout tax results (no recalculation) unless the checkout's tax result is older than `prices_expire_at`.

**Price lists**
- BR-F12-50 Price list currency is fixed after creation (`PRICE_LIST_CURRENCY_IMMUTABLE`); `channel_id` change allowed only to a channel with the same currency.
- BR-F12-51 Entries: exactly one of `variant_id`/`product_id`; exactly one of `price_amount`/`adjust_percent`; `price_amount` ≥ 0 with ≤ currency decimals; duplicates on `(list, target, min_quantity)` rejected; a tier with higher `min_quantity` must not have a **higher** unit price than a lower tier (`TIER_PRICE_NOT_DESCENDING`, warning-level in bulk import with `strict=false`).
- BR-F12-52 Price list is **effective** at instant t iff `status = active` and `(valid_from IS NULL OR valid_from ≤ t)` and `(valid_until IS NULL OR t < valid_until)`. A scheduler emits `price_list.activated` / `price_list.expired` at the boundaries (≤ 1 min delay) and invalidates price caches.
- BR-F12-53 Price lists apply only in channels with matching currency; a list without channel applies to every channel in its currency.
- BR-F12-54 Assignments: a customer matches a list iff (direct `customer` assignment) or (member of an assigned group, using F14 materialized membership at calculation time) or (`channel_audience` with `everyone`, or `logged_in` and customer authenticated). Guests match only `channel_audience/everyone`.
- BR-F12-55 Price lists never apply to gift-card kind products (`GIFT_CARD_NOT_PRICEABLE` when adding entries) — gift card denominations are fixed.
- BR-F12-56 Archived lists are kept for history (orders reference them in AppliedDiscount/price source); hard delete allowed only for lists never used in an order (`DEPENDENCY` otherwise; F18 provides `is_price_list_used`).
- BR-F12-57 Max 500 price lists per environment; max 50 effective lists matching a single customer (resolution considers the top 50 by priority).

**Channel price rules**
- BR-F12-60 One non-draft rule per target channel; no cycles (BR in §5.10).
- BR-F12-61 A rule never writes a variant with an active `channel_price_lock` for the target channel (counted `skipped_locked`).
- BR-F12-62 When `lock_on_manual_edit = true` and a user/API (not the rule itself, not imports with `respect_rule=true`) changes a target listing's `price_amount` for a variant within the rule scope, F12 (consuming `variant.price_changed` with `data.source ≠ price_rule`) creates a lock with `reason = manual_edit`.
- BR-F12-63 Auto-sync triggers: source `variant.price_changed` (incremental, debounced 60 s, batched ≤ 1 000 variants), `exchange_rate.updated` for the rule's pair (full run), `daily` (full run at 03:00 store time). Runs are serialized per rule (queue).
  F12.10: triggers are queued in `channel_price_rule_signal` (§5.12a) and drained by `price_rules.tick`; a run holds a `FOR UPDATE NOWAIT` lock on its rule, so a second run meanwhile answers `PRICE_RULE_RUN_IN_PROGRESS`. Runs execute inline in batches of 500 (F23 `bulk_operation` offload is not wired yet, `bulk_operation_id` stays NULL). `daily` runs from 03:00 UTC until store time zones reach F12.
- BR-F12-64 FX guard: if `|rate_now / rate_last_run − 1| > max_rate_change_guard_percent` or the F05 rate is flagged anomalous, an auto run is not executed; rule → `paused` with `paused_reason = RATE_GUARD`; staff alert `price_rule.run_finished` (warning). User resumes with `channel_price_rule.resume(confirm_rate=true)`.
- BR-F12-65 Margin floor uses **net** prices: in gross-mode target channels the net is derived with the target default country rate for the variant's class.
- BR-F12-66 Rule writes go through F07 `variant_channel_listing.bulk_update` with `source = price_rule` and `source_ref = run id`, so F07 records `variant_price_history` (Omnibus) and emits `variant.price_changed`.
- BR-F12-67 A rule run never deletes listings; `create_missing_listings` creates product listings unpublished unless `publish_created_listings`.

---

## 7. State machines

### 7.1 Tax exemption

```mermaid
stateDiagram-v2
    [*] --> pending_review : submitted by customer (review required)
    [*] --> active : created by staff
    pending_review --> active : approve (taxes:exempt)
    pending_review --> rejected : reject (reason)
    active --> revoked : revoke
    active --> expired : valid_until passed (nightly)
    expired --> active : extend valid_until (taxes:exempt)
    rejected --> pending_review : customer resubmits (new certificate)
```

### 7.2 Price list (stored `status` × time ⇒ effective state)

```mermaid
stateDiagram-v2
    [*] --> draft : create
    draft --> active : activate
    active --> draft : deactivate
    active --> archived : archive
    draft --> archived : archive
    archived --> draft : unarchive
    state active {
        [*] --> scheduled : now < valid_from
        scheduled --> live : valid_from reached
        [*] --> live : valid_from null or past
        live --> ended : valid_until reached
    }
```
Effective state shown in UI: Draft / Scheduled / Live / Ended / Archived.

Resolution evaluates the window at request time, so no job is needed for a list to start or stop applying. The scheduler job `price_lists.tick` (every minute) only announces the boundaries: `price_list.activated` when an active list becomes live, `price_list.expired` when it ends, each once (`announced_state`), and drops the cached effective lists of the environment.

### 7.3 Channel price rule

```mermaid
stateDiagram-v2
    [*] --> draft : create
    draft --> active : activate (runs full sync if mode=auto_sync, or one run if one_time)
    active --> paused : pause / RATE_GUARD / 3 consecutive failed runs
    paused --> active : resume (confirm_rate if RATE_GUARD)
    active --> draft : deactivate (locks kept)
    draft --> [*] : delete
    paused --> [*] : delete
    note right of active : one_time rules return to draft after their run completes
```

### 7.4 Rule run

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> running
    running --> completed
    running --> completed_with_warnings : margin flags / skipped no source price / some item errors
    running --> failed : rate missing / source channel deleted
    queued --> cancelled
    running --> cancelled : cancel (already-written batches remain)
```

---

## 8. Algorithms & computations

Notation: `round_c(x)` = ROUND_HALF_UP to `currency.decimals` (01 §6.1). All intermediate math in numeric with ≥ 10 decimals.

### 8.1 Effective configuration & tax address

```
function effective_tax_config(channel, tax_address_country):
  ctc = channel_tax_config(channel); env = tax_configuration
  cfg = {
    charge_taxes: ctc.charge_taxes, strategy: ctc.strategy,
    provider: ctc.tax_app_id ?? ctc.tax_integration_connection_id,
    display_gross: ctc.display_gross_prices,
    shipping_mode: ctc.shipping_tax_mode ?? env.shipping_tax_mode,
    failure_policy: ctc.tax_app_failure_policy ?? env.tax_app_failure_policy,
    reverse_charge: ctc.reverse_charge_enabled ?? env.reverse_charge_enabled,
    entered_gross: ctc.prices_entered_with_tax, gross_basis: ctc.gross_price_basis,
    zero_rated_gross: ctc.zero_rated_gross_handling }
  ex = ctc.country_exceptions.find(country == tax_address_country)
  if ex: overlay non-null keys of ex onto cfg
  return cfg

function tax_address(ctx):
  if ctx.has_shippable_lines and ctx.shipping_address: return (ctx.shipping_address, false)
  if ctx.pickup_warehouse:                            return (warehouse.address, false)
  if ctx.billing_address:                             return (ctx.billing_address, false)
  return ({country: channel.default_country}, true)    # is_estimate
```

### 8.2 Scheme & rate determination (flat rates)

```
function determine_scheme(line, addr, cfg, ctx):
  if not cfg.charge_taxes:                     return ("no_tax", 0, addr.country)
  if class(line).rate_category == not_taxable: return ("not_taxable", 0, addr.country)
  ex = matching_exemption(ctx.customer, ctx.group_ids, addr, class(line), ctx.tax_point)   # BR-F12-30
  if ctx.manual_exempt or ex?.kind == exempt:  return ("exempt", 0, addr.country, ex)
  O = env.origin_country; D = addr.country; S = addr.country_area
  if is_eu(O):
     if in_eu_vat_territory(D, S):
        if D != O and cfg.reverse_charge and (buyer_vat_valid_for(ctx, D) or ex?.kind == reverse_charge):
             return ("reverse_charge", 0, D)
        if D != O:
             if env.eu_rate_basis == destination or forced_destination(line):
                  return ("oss", rate(class(line), D, S), D)       # "oss" label even if not registered (warn in readiness)
             return ("origin_distance", rate(class(line), O, env.origin_subdivision), O)
        return ("domestic", rate(class(line), O, S), O)
     # outside EU VAT territory
     if D in env.vat_registrations.countries: return ("domestic", rate(class(line), D, S), D)
     return ("export", 0, D)
  # non-EU origin (US, UK, CH, …): plain destination lookup of merchant-configured rates
  r = rate_or_null(class(line), D, S)
  if r is not null: return ("domestic", r, D)          # merchant configured rates ⇒ registered/collecting there
  if D != O and env.missing_rate_policy == zero: return ("export", 0, D)
  return ("domestic", rate(class(line), D, S), D)      # applies missing_rate_policy

function rate(class, country, subdivision, date = ctx.tax_point):
  rows = tax_class_country_rate where valid at date
  for (c, sub) in [(class, subdivision), (class, null), (null, subdivision), (null, null)]:
      r = rows.find(tax_class_id == c and country_code == country and subdivision_code == sub)
      if r: return r.rate
  switch env.missing_rate_policy:
      zero:                return 0   (warning MISSING_TAX_RATE {class, country})
      use_country_default: return rate(null, env.origin_country, null)
      error:               raise TAX_RATE_MISSING
```
`rate_or_null` = the same lookup returning null instead of applying `missing_rate_policy`. Lookup order precisely: (class, country, subdivision) → (class, country) → (default-row, country, subdivision) → (default-row, country) → policy.

### 8.3 Line tax (flat rates), gross & net modes

```
function line_tax(line, scheme, r, cfg, ctx):
  # line.total = post-discount line total in entered basis, already rounded (steps 2–4)
  T = line.total
  if scheme in {no_tax}:              return {net: T, gross: T, tax: 0, rate: 0}
  ref_r = rate(class(line), channel.default_country, null)       # reference rate embedded in gross prices
  if cfg.entered_gross:
     if r == 0 (scheme in reverse_charge, export, exempt, not_taxable):
         if cfg.zero_rated_gross == remove_reference_tax and scheme != not_taxable:
              net = round_c(T × 100 / (100 + ref_r));  return {net, gross: net, tax: 0, rate: 0}
         return {net: T, gross: T, tax: 0, rate: 0}
     if cfg.gross_basis == stable_net and r != ref_r:
         net = round_c(T × 100 / (100 + ref_r))
         tax = round_c(net × r / 100);  return {net, gross: net + tax, tax, rate: r}
     tax = round_c(T × r / (100 + r));  return {net: T − tax, gross: T, tax, rate: r}
  else:   # net entry
     tax = round_c(T × r / 100);        return {net: T, gross: T + tax, tax, rate: r}

unit prices (display only): unit_net = round_c(net / qty), unit_gross = round_c(gross / qty);
line totals are authoritative (never qty × rounded unit).
```

Worked example (gross mode, PL origin, OSS destination DE, stable_gross): line total 123.00 EUR, class Standard (PL 23 %, DE 19 %) → tax = round(123 × 19/119) = 19.64, net = 103.36. Same line with `stable_net`: net = round(123 × 100/123) = 100.00, tax = 19.00, gross = 119.00 (customer in DE pays 119.00).

Discount interplay: discounts (catalogue, line offers, order promotions, vouchers, loyalty) are applied in the entered basis **before** tax (01 §6.3 steps 2–4) and order-level discounts are already allocated to lines (01 §6.1) — so lines in different tax classes carry their share and tax is computed per class correctly. Example: cart = book 50.00 (5 %) + shirt 150.00 (23 %), voucher −20.00 gross → allocation 5.00/15.00 → book 45.00 (tax 2.14), shirt 135.00 (tax 25.24).

### 8.4 Shipping tax

```
function shipping_tax(shipping_total, lines_results, cfg, addr, ctx):
  # shipping_total = post-discount shipping price in entered basis (step 5)
  if shipping_total == 0: return zero result
  if exemption applies to shipping (ex.applies_to_shipping) → exempt
  if cfg.shipping_mode == tax_class:
     cls = shipping_method.tax_class_id ?? env.default_shipping_tax_class_id ?? default
     (scheme, r, country) = determine_scheme(pseudo_line(cls), addr, cfg, ctx)
     return line_tax(pseudo_line(cls, total=shipping_total), scheme, r, cfg, ctx)
  # weighted_by_lines
  groups = group shippable lines by (scheme, rate, class) with weight = line.net (use entered total if net unknown yet)
  if Σ weight == 0: fall back to tax_class mode
  portions = allocate(shipping_total, weights)          # proportional, ROUND_HALF_UP, remainder to largest weight (01 §6.1)
  components = [ line_tax(pseudo_line(g.class, total=p), g.scheme, g.rate, cfg, ctx) for (g, p) ]
  tax = Σ components.tax; net = Σ components.net; gross = Σ components.gross
  effective_rate = net > 0 ? round(tax / net × 100, 4) : 0
  return {net, gross, tax, rate: effective_rate, components}
```

### 8.5 Tax calculation orchestration & tax app extension point

```
function tax.calculate(ctx):            # ctx: kind (checkout|order), channel, lines, shipping, addresses, customer, vat_id, tax_point, input_hash
  (addr, is_estimate) = tax_address(ctx)
  cfg = effective_tax_config(ctx.channel, addr.country)
  if cfg.charge_taxes and cfg.strategy == tax_app and not is_estimate:
     cached = cache.get(ctx.input_hash); if cached: return cached
     try:
        resp = sync_call(cfg.provider, event = ctx.kind == checkout ? "checkout.calculate_taxes" : "order.calculate_taxes",
                         payload = build_request(ctx, cfg, addr), timeout = env.tax_app_timeout_ms)
        validate(resp, ctx)                                             # §8.5.3
        result = map_response(resp, source = tax_app)
     except (timeout, http_error, invalid_response, circuit_open) as e:
        emit tax.calculation_failed {channel, subject, provider, error_code, policy: cfg.failure_policy}
        if ctx.purpose == estimate or cfg.failure_policy == fallback_flat_rates:
            result = flat_rates(ctx, addr, cfg, source = fallback_flat_rates)
            result.needs_recalculation = (cfg.failure_policy == block)   # estimates only
        else:
            result = {status: failed, error: TAX_CALCULATION_FAILED}      # F15 blocks completion
  else:
     result = flat_rates(ctx, addr, cfg, source = flat_rates)
  result.is_estimate = is_estimate
  cache.put(ctx.input_hash, result, ttl = until prices_expire_at)
  return result

function flat_rates(ctx, addr, cfg, source):
  out.lines = for line in ctx.lines: (scheme, r, country, ex) = determine_scheme(line, addr, cfg, ctx);
                                    lt = line_tax(line, scheme, r, cfg, ctx); breakdown(lt, scheme, country, ex, source)
  out.shipping = shipping_tax(ctx.shipping_total, out.lines, cfg, addr, ctx)
  out.totals = { net: Σ lines.net + shipping.net, tax: Σ lines.tax + shipping.tax, gross: Σ lines.gross + shipping.gross }
  out.summary = group (scheme, country, rate) → {taxable: Σ net, tax: Σ tax}
  return out
```
`ctx.purpose ∈ {estimate, calculation}`: storefront listing/PDP price display and cart estimates are `estimate`; checkout totals for payment and order creation are `calculation`.

#### 8.5.1 `checkout.calculate_taxes` request (also `order.calculate_taxes` with `order` instead of `checkout`)

```json
{
  "event": "checkout.calculate_taxes",
  "schema_version": 1,
  "request_id": "tcr_01J…",
  "environment_id": "env_…", "channel": { "id": "chn_us", "slug": "us", "currency": "USD" },
  "checkout": { "id": "chk_…", "customer_id": "cus_…", "email_hash": "sha256:…", "language": "en-US" },
  "tax_point_date": "2026-12-02",
  "prices_entered_with_tax": false,
  "origin_address": { "street_address_1": "1 Main St", "city": "Austin", "postal_code": "78701", "country": "US", "country_area": "TX" },
  "ship_from": [ { "warehouse_id": "wh_…", "address": { "…": "…" } } ],
  "tax_address": { "street_address_1": "500 Market St", "city": "San Francisco", "postal_code": "94105", "country": "US", "country_area": "CA" },
  "billing_address": { "…": "…" },
  "customer_tax_info": {
     "vat_id": null, "vat_id_status": null,
     "exemption": { "id": "txe_…", "reason": "resale", "certificate_number": "TX-123", "tax_app_exemption_code": "G", "countries": ["US"], "subdivisions": ["US-TX"] }
  },
  "lines": [
    {
      "id": "chl_1", "variant_id": "var_…", "sku": "TSHIRT-M", "product_name": "Tee", "variant_name": "M",
      "quantity": 2, "is_shipping_required": true,
      "tax_class": { "id": "txc_std", "code": "standard", "name": "Standard", "rate_category": "standard",
                     "tax_app_codes": { "avalara": "PC040100" } },
      "unit_price": "25.00", "undiscounted_total": "50.00", "discount_total": "5.00", "total": "45.00",
      "discounts": [ { "source": "voucher", "code": "WELCOME10", "amount": "5.00" } ],
      "metadata": {}
    }
  ],
  "shipping": { "method_id": "shm_…", "name": "UPS Ground", "total": "8.00",
                "tax_class": { "code": "shipping", "tax_app_codes": { "avalara": "FR020100" } } },
  "totals": { "subtotal": "45.00", "shipping": "8.00" },
  "ioss": false
}
```
PII minimization: customer email is hashed; names/phones are not sent; addresses are sent (needed for rooftop accuracy).

#### 8.5.2 Response

```json
{
  "lines": [
    { "id": "chl_1", "total_net": "45.00", "total_gross": "48.94", "tax_amount": "3.94", "tax_rate": "8.7500",
      "jurisdictions": [
        { "name": "CALIFORNIA", "type": "state", "rate": "6.0000", "amount": "2.70" },
        { "name": "SAN FRANCISCO", "type": "county", "rate": "0.2500", "amount": "0.11" },
        { "name": "SAN FRANCISCO COUNTY DISTRICT TAX SP", "type": "special", "rate": "2.5000", "amount": "1.13" }
      ],
      "scheme": "tax_app", "tax_class_code": "standard" }
  ],
  "shipping": { "total_net": "8.00", "total_gross": "8.00", "tax_amount": "0.00", "tax_rate": "0.0000", "jurisdictions": [] },
  "provider_reference": "avalara:doc:abc123",
  "messages": [ { "level": "info", "text": "Address resolved to rooftop" } ]
}
```

#### 8.5.3 Response validation (any failure ⇒ invalid response)
- Every request line id appears exactly once; no extra ids.
- Amount strings parse as decimals with ≤ currency decimals; non-negative.
- `|total_gross − total_net − tax_amount| = 0` per line and shipping.
- Net mode: `total_net` equals request `total` (provider must not change prices); gross mode: `total_gross` equals request `total`. Tolerance 0.
- `tax_rate` 0–100; Σ jurisdiction amounts = `tax_amount` (if jurisdictions given).
- Response size ≤ 1 MB; HTTP 200; JSON schema-valid.

Timeout & retries: single attempt within `tax_app_timeout_ms` (default 10 s, max 20 s per 01 §9.2); no automatic retry inside a request (latency); circuit breaker (F04) opens after 5 consecutive failures for 60 s → treated as failure immediately.

Committing: apps that need to commit transactions (e.g. Avalara "commit document") subscribe to async `order.created` / `order.paid` / `order.refunded` events (F18) and use `provider_reference` stored in `tax_breakdown`.

### 8.6 Price resolution (pipeline step 1)

```
function price.resolve(variant, channel, customer?, quantity, cart_ctx?, at = now()):
  listing = variant_channel_listing(variant, channel)            # F07
  if listing is null or listing.price_amount is null: return {available: false, reason: NO_CHANNEL_PRICE}
  base = listing.price_amount
  if kind(variant) == gift_card: return {base_unit_price: base, source: channel_listing}
  ctx = customer ? F14.resolve_pricing_context(customer) : {group_ids: [], authenticated: false}
  lists = effective_price_lists(channel, at)                      # cached per (env, channel, minute)
          .filter(l -> matches_assignment(l, customer, ctx))       # BR-F12-54
          .sort_by(priority DESC, id ASC).take(50)
  candidates = []
  for l in lists:
     q = (l.tier_quantity_basis == product and cart_ctx) ? cart_ctx.qty_of_product(variant.product_id) : quantity
     p = list_price(l, variant, listing, q)
     if p is not null:
        if l.cap_at_base_price and p.amount > base: p.amount = base; p.capped = true
        candidates.append((l, p))
  if candidates empty: return {base_unit_price: base, source: channel_listing, compare_at: listing.compare_at_amount}
  top_priority = candidates[0].l.priority
  winners = candidates.filter(l.priority == top_priority)
  (l, p) = winners.min_by(p.amount, then l.id)                  # tie on priority ⇒ lowest price
  return {
     base_unit_price: l.report_as_discount ? base : p.amount,
     list_unit_price: p.amount,
     source: price_list, price_list_id: l.id, entry_id: p.entry_id, tier_min_quantity: p.min_quantity,
     report_as_discount: l.report_as_discount,
     compare_at: compare_at_for(l, p, listing),
     promotion_policy: l.promotion_policy, allow_catalogue_promotions: l.allow_catalogue_promotions,
     allow_order_discounts: l.allow_order_discounts,
     next_tier: next_tier_info(l, variant, q)                     # for "buy 10 more to save" UX
  }

function list_price(l, variant, listing, q):
  e = best_entry(l, target = variant, q) ?? best_entry(l, target = variant.product, q)
       # best_entry = entry with max(min_quantity) where min_quantity ≤ q
  if e:
     amount = e.price_amount ?? round_list(apply_pct(basis(l, listing), e.adjust_percent), l)
     return {amount, entry_id: e.id, min_quantity: e.min_quantity}
  if l.type == percent_adjust and in_scope(variant, l.adjust_scope):
     b = basis(l, listing); if b is null: return null              # e.g. no cost
     return {amount: round_list(apply_pct(b, l.adjust_percent), l), entry_id: null, min_quantity: 1}
  return null

basis(l, listing) = { price: listing.price_amount, compare_at: listing.compare_at_amount ?? listing.price_amount,
                      cost: listing.cost_amount (converted into entered basis: in gross channels cost (net) × (1 + ref_rate)) }
apply_pct(b, pct) = b × (1 + pct/100)
round_list(x, l) = l.rounding == none ? round_c(x) : psychological_round(x, l.rounding, currency)   # §8.7.3
compare_at_for(l, p, listing) = switch l.compare_at_mode: none → null; base_price → (p.amount < listing.price_amount ? listing.price_amount : listing.compare_at_amount); entry → e.compare_at_amount
```

#### 8.6.1 Tier table (storefront)
`price.tiers(variant, channel, customer)` returns, for the winning list at qty = 1 (and every list of equal top priority), all entry tiers for the variant (falling back to product tiers) sorted by `min_quantity`, each with `unit_price`, display gross/net per §8.10, `savings_percent` vs base. If the winning list changes with quantity (because another list has a better tier at higher qty but the same priority) the table merges tiers across equal-priority lists taking the minimum per threshold.

#### 8.6.2 Determinism & caching
`price_hash` (F15) MUST include: effective list ids + versions, customer group ids, quantity (or product qty for product-basis lists), listing version. Cache key `(env, channel, variant, customer_ctx_hash, q)` TTL 60 s, invalidated on `price_list.*`, `variant.price_changed`, `customer.group_membership_changed`.

#### 8.6.3 Interplay with F13 promotions (pipeline step 2)
| `promotion_policy` | Catalogue promotions (step 2) | Result |
|---|---|---|
| `exclusive` (default) | Not applied to list-priced units | unit = list price |
| `stack` | Applied on top of `base_unit_price` if F13 rule eligible (`exclude_price_list_items = false`) | unit = promo(list price) |
| `best_of` | F15 computes `a = list price` and `b = F13 best catalogue price of the listing price (as for a customer without list)`; unit = min(a, b); provenance = whichever won | if b wins, source = channel_listing (+promotion), so price-list flags no longer restrict later steps |

Line offers / order promotions / vouchers (steps 3–4): units with `source = price_list` are eligible iff `allow_order_discounts = true` **and** the F13 promotion/voucher has `exclude_price_list_items = false` (F13 BR-F13-24). Loyalty redemptions (F20) follow order-level rules.

**Contract with the F13 engine (F12.9).** F12 hands each list-priced line to F13 as `price_list` provenance (`discountProvenance(resolution)` in the price-lists module; the same object on the line of `discount.evaluate`): `{price_list_id, name (storefront_label ?? name), promotion_policy, allow_order_discounts, report_as_discount, list_unit_price, listing_unit_price}`, with `price_source = price_list` and `base_unit_price` = the resolved list price. The F13 engine applies the table above itself, so F15 (and the storefront, §9.7) only pass the provenance:
- `exclusive`: catalogue rules are skipped for the line (exclusion `PRICE_LIST_EXCLUSIVE`).
- `stack`: catalogue rules apply to the list price under BR-F13-24 (`exclude_price_list_items`).
- `best_of`: the engine prices the line as if it had no list (on `listing_unit_price`, `price_source = listing`, so `exclude_price_list_items` does not apply); if the promoted price is strictly lower than the list price, the line continues as a listing-priced line (`price_source = listing`, `base_unit_price` = listing price) and the price-list flags no longer apply; otherwise the list stays and the promotions are reported as not applied with reason `LOST_TO_PRICE_LIST`. A tie keeps the list.
- `allow_order_discounts = false`: non-catalogue, non-shipping rules skip the line (exclusion `PRICE_LIST_NO_ORDER_DISCOUNTS`).
- Every result line carries `price_source` (`price_list`, `listing`, …), the provenance that won.

#### 8.6.4 `report_as_discount`
When true: `base_unit_price = listing price`; F15 inserts an AppliedDiscount `{scope: line, source: price_list, source_id: list id, name: list.storefront_label ?? list.name, value_type: fixed_price, value: list price, amount: (base − list price) × qty}` **before** step 2, so step 2 operates on the list price; the undiscounted price shown is the listing price ("List 100.00 · Your price 80.00"). Markups (list > base, only possible when `cap_at_base_price=false`) are never reported as discounts (base = list price).
In the F13 engine (F12.9) the line keeps `base_unit_price` = list price for rule evaluation; the reported AppliedDiscount has `source = price_list`, `reason = price_list`, `discount_class = catalogue`, and catalogue promotions under `stack` are measured from the listing price, so the line shows listing → list → promoted price.

### 8.7 Channel price derivation

#### 8.7.1 Run

```
function run_rule(rule, trigger, variant_ids?, dry_run=false):
  run = insert channel_price_rule_run(status=running, trigger, dry_run, variant_ids)
  S = rule.source_channel; T = rule.target_channel
  fx = S.currency == T.currency ? 1
       : rule.rate_source == fixed ? rule.fixed_rate
       : F05.rate(S.currency, T.currency, at=now())            # EXCHANGE_RATE_NOT_FOUND ⇒ run failed
  fx = fx × (1 + rule.rate_adjust_percent/100)
  if trigger is automatic and guard_tripped(rule, fx): pause(rule, RATE_GUARD); run.cancel; return
  targets = variants in scope(rule.scope) ∩ (variant_ids ?? all) having source listing with price
  for batch of 500 in targets:
     changes = []
     for v in batch:
        src = listing(v, S)
        if lock exists(T, v): count skipped_locked; continue
        tgt = listing(v, T)
        if tgt is null and not rule.create_missing_listings: count skipped_no_target; continue
        price = derive(src.price_amount, fx, rule, T.currency)
        cost  = rule.convert_cost and src.cost_amount ? round_c(src.cost_amount × fx) : tgt?.cost_amount
        (price, flag) = apply_margin(price, cost, rule, v, T)
        if flag == skip: count skipped_margin; continue
        cmp = rule.apply_to_compare_at and src.compare_at_amount ? derive(src.compare_at_amount, fx, rule, T.currency) : tgt?.compare_at_amount
        if cmp and cmp <= price: cmp = null                                     # never show invalid compare-at
        if tgt and tgt.price_amount == price and tgt.compare_at_amount == cmp and tgt.cost_amount == cost: count unchanged; continue
        changes.append({variant: v, price, compare_at: cmp, cost, create: tgt is null})
     diff_writer.write(changes)
     if not dry_run: F07.variant_channel_listing.bulk_update(T, changes, source=price_rule, source_ref=run.id)
  run.finish(status, counts); rule.last_run_* = run; emit channel_price_rule.run_completed
  if rule.mode == one_time: rule.status = draft
```

#### 8.7.2 Price derivation & margin

```
function derive(amount, fx, rule, ccy):
  x = amount × fx × (1 + rule.markup_percent/100)
  if x < rule.rounding_min_price: return max(round_c(x), minor_unit(ccy))
  return max(psychological_round(x, rule.rounding, ccy, rule.custom_ending), minor_unit(ccy))

function apply_margin(price, cost, rule, v, T):
  if rule.min_margin_percent is null or cost is null: return (price, ok)
  net = T.entered_gross ? price × 100 / (100 + ref_rate(v, T)) : price
  margin = (net − cost) / net × 100
  if margin >= rule.min_margin_percent: return (price, ok)
  switch rule.margin_policy:
     skip:            return (price, skip)
     apply_and_flag:  count flagged_margin; return (price, ok)
     raise_to_min_margin:
        min_net = cost / (1 − rule.min_margin_percent/100)
        min_price = T.entered_gross ? min_net × (100 + ref_rate) / 100 : min_net
        count raised_to_margin
        return (psychological_round_up(min_price, rule.rounding, ccy), ok)   # rounding never goes below the floor
```

#### 8.7.3 Psychological rounding (`psychological_round(x, mode, ccy, custom?)`)
Let `d = currency.decimals`, unit `U = 1` (major unit). For 0-decimal currencies (JPY, HUF* if 0) endings apply to the last two digits (`U = 100`).

| Mode | Rule | Examples (2-dec) |
|---|---|---|
| `none` | `round_c(x)` | 23.456 → 23.46 |
| `nearest_minor` | same as none | |
| `nearest_unit` | round half up to integer units | 23.49 → 23.00; 23.50 → 24.00 |
| `up_to_99` | smallest value ≥ x ending in .99 (`ceil(x + 0.01) − 0.01`) | 23.10 → 23.99; 23.99 → 23.99; 24.00 → 24.99 |
| `up_to_95` | smallest value ≥ x ending in .95 | 23.96 → 24.95; 23.10 → 23.95 |
| `up_to_90` | smallest value ≥ x ending in .90 | 23.10 → 23.90 |
| `up_to_00` | `ceil(x)` | 23.01 → 24.00 |
| `nearest_5` | round half up to multiple of 5 units | 23.10 → 25.00; 22.40 → 20.00 |
| `nearest_10` | round half up to multiple of 10 units | 24.99 → 20.00; 25.00 → 30.00 |
| `custom_ending` | smallest value ≥ x whose fractional part = `custom` | custom 0.49: 23.10 → 23.49; 23.60 → 24.49 |

0-decimal examples (JPY, `U = 100`): `up_to_99` 1234 → 1299; `up_to_00` 1234 → 1300; `nearest_10` → multiple of 1 000. `psychological_round_up` = same as mode but always ≥ x (for `nearest_*` uses ceiling to the next multiple).

### 8.8 VAT number validation

```
function vat.validate(vat_id_raw, context):
  v = normalize(vat_id_raw)                      # uppercase, strip [\s.\-], ensure 2-letter prefix
  if not regex_for(prefix(v)).match(v): store(status=format_invalid); return format_invalid
  if env.vat_validation_mode == format_only: store(status=valid, source=format_only); return valid
  c = latest vat_number_validation(v) where expires_at > now() and status in (valid, invalid)
  if c: return c
  try:
     r = VIES.checkVatApprox(country=prefix, number=rest, requester=store_settings.vat_id)  # timeout 5 s
     status = r.valid ? valid : invalid
  except unavailable/timeout: status = unavailable
  row = insert vat_number_validation(..., status, name, address, consultation_number, expires_at per status)
  emit vat_number.validated {vat_id (masked to last 4), status, context}
  if context.subject == customer: F14 updates customer.vat_id_status (via internal op)
  return row
```
Prefix → regex table (excerpt; full table in code, aligned with F03): `AT U\d{8}`, `BE [01]\d{9}`, `BG \d{9,10}`, `CY \d{8}[A-Z]`, `CZ \d{8,10}`, `DE \d{9}`, `DK \d{8}`, `EE \d{9}`, `EL \d{9}`, `ES [0-9A-Z]\d{7}[0-9A-Z]`, `FI \d{8}`, `FR [0-9A-Z]{2}\d{9}`, `HR \d{11}`, `HU \d{8}`, `IE \d{7}[A-W][A-I]?|\d[A-Z+*]\d{5}[A-W]`, `IT \d{11}`, `LT \d{9}|\d{12}`, `LU \d{8}`, `LV \d{11}`, `MT \d{8}`, `NL \d{9}B\d{2}`, `PL \d{10}`, `PT \d{9}`, `RO \d{2,10}`, `SE \d{12}`, `SI \d{8}`, `SK \d{10}`, `XI (\d{9}|\d{12}|GD\d{3}|HA\d{3})`. GB (`GB…`) validated via HMRC connector (F24) if configured, else `format_only`; CH (`CHE-…`) via UID register connector.

### 8.9 Channel defaults (`ChannelSettingsProvider` for `channel_tax_config`)

```
defaults_for(channel, type, default_country):
  eu = country(default_country).is_eu_member
  gross_countries = EU ∪ {GB, NO, CH, IS, AU, NZ, ZA, JP, BA, RS, ME, MK, AL, XK, …}   # VAT/GST-inclusive retail markets (Western Balkans incl. Bosnia and Herzegovina, 90 §K2)
  entered_gross = default_country in gross_countries and type not in {b2b}
  strategy = flat_rates      # until F04 apps exist; then (default_country in {US, CA} and an active tax app exists) ? tax_app : flat_rates
  return { charge_taxes: true, prices_entered_with_tax: entered_gross, display_gross_prices: entered_gross,
           gross_price_basis: stable_gross, zero_rated_gross_handling: remove_reference_tax,
           strategy, tax_app_id: (strategy == tax_app ? the single active tax app : null),
           country_exceptions: [] }
on_currency_changed: no-op (no money columns)
clone: copy row (tax_app_id kept if app exists in target env, else strategy→flat_rates + warning)
delete_blockers: none
```
Readiness checks contributed to F05 `channel.readiness`: (warning) `charge_taxes` true and some channel country has no rate for the default class and `missing_rate_policy = zero` — "No tax rates for: FR, IT"; (blocking) strategy tax_app with no active provider; (warning) EU origin, destination basis, but `oss_registered=false` and channel sells to other EU countries — "Register for OSS or switch to origin rates".

### 8.10 Display price for storefront (estimate)

```
function tax.estimate_display_price(amount, variant, channel, customer?, country?):
  cfg = effective_tax_config(channel, country ?? channel.default_country)
  r = rate per determine_scheme with address {country: country ?? channel.default_country}, customer exemptions & VAT status if logged in
  if cfg.entered_gross: gross = amount; net = amount − round_c(amount × r/(100+r))  (stable_gross)
  else:                 net = amount; gross = amount + round_c(amount × r/100)
  return { gross, net, display: cfg.display_gross ? gross : net, tax_rate: r, is_estimate: true }
```
Tax apps are never called for display prices (latency); flat rates (if configured for the country) or rate 0 are used, flagged `is_estimate`.

### 8.11 Omnibus contract (F07 owns `variant_price_history`)
| Price change origin | Who writes the listing | History record (F07) |
|---|---|---|
| Manual listing edit | F07 | `source = manual` |
| Channel price rule run | F12 → F07 bulk update | `source = price_rule`, `source_ref = run id` |
| Tax mode conversion (BR-F12-12) | F12 → F07 | `source = tax_mode_change` (not a price reduction; F07 excludes from "reduction announced" detection) |
| Catalogue promotion start/end | F13 (discounted price cache) | F07/F13 per their specs |
| **Consumer-facing price list** (`is_consumer_facing = true`, assignment `channel_audience/everyone` or group) | none (list prices are not listings) | F12 calls `F07.variant_price_history.record_effective(variant, channel, amount, source = price_list, source_ref = list id, audience = list id)` on list activation/expiry and entry change, so F07 can compute "lowest price in the previous 30 days" **per audience**. Storefront prior price for list-priced units = F07 prior price for that audience; for B2B lists (`is_consumer_facing = false`) no Omnibus prior price is shown |

**F12.9 status.** The hook is built (`omnibus.ts`: list activation and expiry from the scheduler and status changes, entry changes) and records through the `AudiencePriceHistory` port (`recordEffective`, `priorPrices(audience, channel, variants)`). F07's `variant_price_history` has no audience dimension yet (§17 Q3), so the default implementation is a stub that records nothing and returns no prior price; list-priced units then show no Omnibus prior price until F07 supports the audience. Channel-priced units use F07's prior price as before.

### 8.12 Tax report data contract (consumed by F22)

F12 defines report semantics; F22 builds them from F18 snapshots (ledger rows carry `tax_country`, `tax_subdivision`, `tax_rate`, `tax_scheme`, `tax_class_id`, net, tax).

| Report key (F22 standard report) | Grain | Columns | Rules |
|---|---|---|---|
| `vat_by_rate_country` | period × tax_country × tax_rate × scheme | taxable_net, tax_amount, gross, orders, currency (+ `_rc`) | Basis = tax point (order created; refunds/returns in their period as negatives); includes shipping |
| `oss_union_return` | quarter × member state of consumption × rate (scheme = `oss`, B2C, goods & services split by `product_type.kind` digital vs other) | taxable_net_eur, vat_eur, original currency amounts | Conversion to EUR at the ECB rate (F05 `exchange_rate` provider `ecb`) **published on the last day of the quarter** (or the next publication if none that day); corrections for earlier quarters (refunds of prior-quarter orders) reported in a separate "corrections" section keyed by original quarter and member state |
| `reverse_charge_sales` (EC Sales List) | month or quarter × buyer VAT ID | buyer_vat_id, buyer country, taxable_net, consultation_number | scheme = `reverse_charge` |
| `exempt_and_export_sales` | period × scheme × country | taxable_net, exemption reason | schemes `exempt`, `export`, `not_taxable` |
| `tax_app_reconciliation` | period × provider | orders taxed by app, fallback count, failures | from `tax_calculation_source` |
| `eu_distance_sales_threshold` | calendar year | cross-border EU B2C net in EUR vs 10 000 | drives BR-F12-23 alert |

---

## 9. API

Conventions per 01 §11 (cursor lists, `expected_version`, `Idempotency-Key`, standard errors). Module error codes listed per op.

### 9.1 Tax classes & rates (Admin)

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `tax_class.list` | filter `{rate_category[], ids[]}`, search name/code | TaxClass[] (+ usage counts: product_types, products, shipping_methods) | `taxes:read` | — | |
| `tax_class.get` | `id` \| `code` | TaxClass + rates | `taxes:read` | — | |
| `tax_class.create` | name, code?, description?, rate_category, tax_app_codes?, sort_order?, external_reference?, metadata | TaxClass | `taxes:write` | `tax_class.created` | `UNIQUE` |
| `tax_class.update` | id, fields, `expected_version` | TaxClass | `taxes:write` | `tax_class.updated` | `RATE_NOT_ALLOWED` (category → not_taxable with existing rates: requires `delete_rates=true`) |
| `tax_class.set_default` | id | TaxClass | `taxes:write` | `tax_class.updated`, `tax_configuration.updated` | |
| `tax_class.delete` | id, `reassign_to_tax_class_id?` | `{ok, reassigned: {product_types, products, shipping_methods}}` | `taxes:write` | `tax_class.deleted` | `DEPENDENCY`, `TAX_CLASS_IS_DEFAULT` |
| `tax_rate.list` | filter `{tax_class_id (or "default"), country_codes[], subdivision?, valid_at?, source[]}` | TaxRate[] | `taxes:read` | — | |
| `tax_rate.upsert` | `items[≤500]: {tax_class_id\|null, country_code, subdivision_code?, rate, label?, jurisdiction_name?, valid_from?, valid_until?}` | results | `taxes:write` | `tax_rate.changed` (one per request: `{changes: [...]}`) | `RATE_PERIOD_OVERLAP`, `RATE_NOT_ALLOWED`, `INVALID` (rate range), `COUNTRY_INACTIVE` |
| `tax_rate.delete` | `items[≤500]` natural keys | results | `taxes:write` | `tax_rate.changed` | |
| `tax_rate.prefill_eu` | `tax_class_ids[]` (default all mapped), `countries[]` (default EU-27), `overwrite?`, `valid_from?` | `{written, skipped, fallbacks: [{country, category, used_category}]}` | `taxes:write` | `tax_rate.changed` | |
| `tax_rate.eu_reference` | `country?` | Reference table (version, rates per category) | `taxes:read` | — | |
| `tax_rate.import` / `tax_rate.export` | CSV `tax_class_code,country,subdivision,rate,label,valid_from,valid_until` via F23 | job id | `taxes:write` + `imports:run` / `taxes:read` + `exports:run` | F23 events | |

### 9.2 Tax configuration (Admin)

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `tax_configuration.get` | — | TaxConfiguration + derived `eu_distance_sales_ytd` | `taxes:read` | — | |
| `tax_configuration.update` | fields, `expected_version` | TaxConfiguration | `taxes:write` | `tax_configuration.updated` | `OSS_MEMBER_STATE_REQUIRED`, `ORIGIN_NOT_EU` (oss on non-EU origin) |
| `channel_tax_config.get` | `channel_id` | ChannelTaxConfig + `effective_by_country` preview for channel countries | `taxes:read` (+ channel access) | — | |
| `channel_tax_config.update` | `channel_id`, fields, `price_conversion?` (when toggling prices_entered_with_tax), `expected_version` | ChannelTaxConfig (+ `bulk_operation_id` if conversion) | `taxes:write` | `channel_tax_config.updated` | `TAX_PROVIDER_REQUIRED`, `TAX_PROVIDER_INVALID`, `PRICE_CONVERSION_REQUIRED`, `COUNTRY_EXCEPTION_DUPLICATE` |
| `tax_app.list_available` | — | Apps & connections capable of tax calculation (`id, name, kind: app\|connection, status, providers_keys`) | `taxes:read` | — | |
| `tax.simulate` | `channel_id`, `address`, `customer_id?`, `vat_id?`, `lines[≤100]: {variant_id\|tax_class_id, quantity, total}`, `shipping?: {method_id\|tax_class_id, total}`, `tax_point_date?`, `use_tax_app?` (default false) | Full TaxResult with trace (`steps`: config overlay, scheme decision per line, rate rows used) | `taxes:read` | — | `TAX_CALCULATION_FAILED` (when use_tax_app) |

### 9.3 Exemptions & VAT validation (Admin)

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `tax_exemption.list` | filter `{status[], subject_type, customer_id, customer_group_id, reason[], expiring_within_days}` | TaxExemption[] | `taxes:read` (or `customers:read` for customer-scoped reads) | — | |
| `tax_exemption.create` | subject, kind, reason, certificate fields, countries, subdivisions, tax_class_ids, applies_to_shipping, valid_from/until, tax_app_exemption_code | TaxExemption (active) | `taxes:exempt` | `tax_exemption.created` | `INVALID` (subject), `ASSET_NOT_FOUND` |
| `tax_exemption.update` | id, fields | TaxExemption | `taxes:exempt` | `tax_exemption.updated` | `STATE_TRANSITION` (editing rejected/revoked) |
| `tax_exemption.approve` / `.reject` / `.revoke` | id, `reason?` | TaxExemption | `taxes:exempt` | `tax_exemption.approved` / `.rejected` / `.revoked` | `STATE_TRANSITION` |
| `vat.validate` | `vat_id`, `context?` | VatValidation (status, name, address, consultation_number, checked_at, cached: bool) | `taxes:read` or `customers:write` | `vat_number.validated` | `VAT_ID_FORMAT_INVALID`, `VAT_VALIDATION_UNAVAILABLE` |
| `vat.override` | `vat_id`, `status: valid\|invalid`, `note` (required) | VatValidation (source manual) | `taxes:exempt` | `vat_number.validated` | |
| `vat.validation_history` | `vat_id` | VatValidation[] | `taxes:read` | — | |

**Build notes (implementation, F12.4)**

- Operations: `vat.validate` (`POST /vat/validate`, `taxes:read`), `vat.override` (`POST /vat/override`, `taxes:exempt`, note required), `vat.validation_history` (`POST /vat/history`), and the storefront check `vat.check_number` (`POST /storefront/api/vat/validate`: status and, when valid, the registered name; named apart from the admin op). `tax.calculate` accepts `vat_id`.
- Reuse window: any check other than `format_invalid`/`error` is reused until its `expires_at` (valid: `vat_validation_cache_days`, invalid: 7 days, unavailable: 1 hour), so a VIES outage is not asked again on every recalculation. `checked_by` is `checked_by_type` + `checked_by_id`. Public id prefix `vnv`.
- Requester: the store's `vat_registrations` entry of the origin country (else any EU one) — F12 data, no F05 read. VIES is the `VatRegistry` port; the default client calls the VIES REST service (`check-vat-number`) and treats anything but a clear valid/invalid answer as `unavailable`. It is not exercised against the live service by tests (they inject a fake).
- Calculation: the buyer VAT ID is checked only when reverse charge could apply (enabled, EU origin, destination ≠ origin). F15 passes the billing address `vat_id`. `vat_validation_mode = off` ignores buyer VAT IDs in calculations; `format_only` (and GB/CH numbers) count a well-formed ID as valid. `accept_format_valid` applies reverse charge while VIES is unavailable. The reverse-charge breakdown carries `{vat_id, validation_id, status, source, consultation_number, checked_at}`.
- Not yet: the customer `vat_id` fallback and the `customer.updated` trigger (F14 port), `block_checkout` (`VAT_VALIDATION_UNAVAILABLE` at completion, F15), the 24 h async revalidation with `VAT_ID_INVALID_AFTER_ORDER`, HMRC/UID connectors (F24), and the 10-year retention purge. The dashboard tab is built (§12.6).

**Build notes (implementation, F12.5)**

- Also built: `tax_exemption.get` (admin, `GET /tax-exemption/{id}`) and storefront `tax_exemption.list_mine` (`GET /customer/me/tax-exemptions`, the shopper's certificates and their review state); `tax_exemption.submit` is `POST /customer/me/tax-exemptions`. `tax_exemption.list` is `POST /tax-exemption/list`.
- `reviewed_by` is stored as `reviewed_by_type` + `reviewed_by_id`. Rejecting requires `reason` (stored as `rejection_reason`); `update` also accepts `expected_version`.
- Matching (BR-F12-30): the customer's own active exemptions come before its groups' (F14 membership through `CustomerGroupPricingContext`), oldest first. A line matches when `tax_class_ids` is empty or holds its class; the shipping (tax-class mode) matches on `applies_to_shipping`. In `weighted_by_lines` mode the shipping follows the line decisions. The engine takes the match through `exemptionFor(tax_class_id, shipping)`; `tax.calculate` accepts `customer_id` for this (debugging surface), and the F15 tax step passes the checkout's customer and records the applied exemption in `checkout.tax_exemption_id`. The checkout pricing hash includes the newest exemption change of the customer and of all groups.
- Expiry (BR-F12-33): job `taxes.exemption_expiry` once a day (cross-env reason `tax_exemption_expiry`); `tax_exemption.expiring` carries `days_left` (30 or 7) and is emitted on the day the exemption is exactly that far from `valid_until`.
- `tax_exemption.list` also filters by `kind`. `certificate_asset_id` must be a file of the media library (`ASSET_NOT_FOUND`); the exemption is recorded as its usage (F09 §8.9.1, entity `tax_exemption`, private, not detachable), so a certificate in use cannot be deleted.
- Not yet: passing exemption codes to tax apps (F12.6), F18 `order` exemptions, and a screen in the shop where a customer sends a certificate (the storefront operations exist).

### 9.4 Internal service ops (module-to-module; also exposed read-only to Admin for debugging)

| Op | Caller | Input | Output |
|---|---|---|---|
| `tax.calculate` | F15, F18 | ctx (§8.5) | TaxResult (lines/shipping TaxBreakdown, totals, summary, status, is_estimate, source) |
| `tax.estimate_display_price` | F07, F11, F22 storefront resolvers | amount(s), variant(s), channel, customer?, country? | `{gross, net, display, tax_rate, is_estimate}` (batch ≤ 500) |
| `price.resolve` | F15, F18, F07 storefront | variant(s) (batch ≤ 500), channel, customer?, quantity, cart_ctx? | PriceResolution (§8.6) |
| `price.provenance_for_promotions` | F13 | line ids → `{source, price_list_id, allow_catalogue_promotions, allow_order_discounts, promotion_policy}` | |
| `tax_class.resolve_for_variants` | F15/F18/F17 | variant ids | `{variant_id: tax_class}` |
| `vat.status_for` | F15/F18 | vat_id | cached validation or triggers validation (≤ 5 s) |

### 9.5 Price lists (Admin)

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `price_list.list` | filter `{status[], effective_state[], channel_id, currency, type, customer_group_id, customer_id, has_variant_id}`, sort `priority\|name\|updated_at\|valid_from`, search name/code | PriceList[] (+ entry_count, assignment summary, effective_state) | `price_lists:read` | — | |
| `price_list.get` | id \| code | PriceList + assignments | `price_lists:read` | — | |
| `price_list.create` | all writable fields (§5.7), `assignments?` | PriceList (draft unless `activate=true`) | `price_lists:write` | `price_list.created` | `CURRENCY_MISMATCH`, `UNIQUE`, `INVALID` (adjust_percent required), `PLAN_LIMIT_EXCEEDED` |
| `price_list.update` | id, fields, `expected_version` | PriceList | `price_lists:write` | `price_list.updated` | `PRICE_LIST_CURRENCY_IMMUTABLE`, `CURRENCY_MISMATCH` |
| `price_list.activate` / `.deactivate` / `.archive` / `.unarchive` | id | PriceList | `price_lists:write` | `price_list.updated` (+ `price_list.activated` when it becomes live) | `STATE_TRANSITION` |
| `price_list.duplicate` | id, name, code, `copy_entries`, `copy_assignments`, `adjust_entries_percent?` | PriceList | `price_lists:write` | `price_list.created` | |
| `price_list.delete` | id | `{ok}` | `price_lists:delete` | `price_list.deleted` | `DEPENDENCY` (used in orders → archive instead) |
| `price_list.set_assignments` | id, `add[]`, `remove[]` (assignee refs) | assignments | `price_lists:write` (+ `customers:read`) | `price_list.assignment_changed` | `NOT_FOUND`, `UNIQUE` |
| `price_list_entry.list` | list id, `channel_id?` (reference channel for base/effective price; default the list channel), filter `{variant_id, product_id, min_quantity, price_amount}`, `has_tiers`, search (product name/SKU), sort `created_at\|min_quantity\|price_amount` | Entry[] with variant/product summary, base price, effective price preview | `price_lists:read` | — | |
| `price_list_entry.upsert` | list id, `items[≤500]: {variant_id\|sku\|product_id, min_quantity, price_amount\|adjust_percent, compare_at_amount?}`, `strict?` | results per item | `price_lists:write` | `price_list.entries_changed` (one per request: counts + first 100 ids) | `ENTRY_TARGET_REQUIRED`, `ENTRY_VALUE_REQUIRED`, `TIER_PRICE_NOT_DESCENDING`, `GIFT_CARD_NOT_PRICEABLE`, `VARIANT_NOT_IN_CURRENCY_CHANNEL` (warning when variant not listed in any channel of the currency) |
| `price_list_entry.delete` | list id, items (natural keys) or `all_for_variants[]` | counts | `price_lists:write` | `price_list.entries_changed` | |
| `price_list.import_entries` | list id, `content` (CSV text ≤ 1 MB, ≤ 50 000 rows), `mode: upsert\|replace`, `strict?`, `dry_run?` | `{rows, created, updated, unchanged, deleted, failed, dry_run, errors[≤1000], warnings[≤1000]}` (row = file line) | `price_lists:write` + `imports:run` | `price_list.entries_changed` | `INVALID` (`content`: unknown/missing column, too many rows), row errors; `replace` with any row error ⇒ `IMPORT_FAILED`, nothing written |
| `price_list.export_entries` | list id, `format: csv` | `{filename, content_type, rows, content}` | `price_lists:read` + `exports:run` | — | |
| `price_list.bulk_adjust` | list id, `percent`, `variant_ids?`, `product_ids?` (incl. their variants' entries), `rounding?`, `dry_run` (default true) | `{affected, skipped (percent entries), applied, items[≤500]: {variant_id, product_id, min_quantity, price_amount, new_price_amount}}` | `price_lists:write` | `price_list.entries_changed` | |
| `price.explain` | `variant_id`, `channel_id`, `customer_id?`, `quantity`, `at?`, `cart_ctx?` | `{ result: PriceResolution, considered: [{price_list, matched_by, entry, computed, capped, excluded_reason}], promotion_interplay }` | `price_lists:read` | — | |

Routes (F12.7): `price.resolve` is `POST /price/resolve`, `price.explain` `POST /price/explain`, entries live under `/price-list/{price_list_id}/entries` (`GET` list, `POST` upsert, `POST …/delete`). `price.explain` returns, per non-archived list in the currency, `excluded_reason` ∈ `not_active`, `out_of_validity`, `different_currency`, `other_channel`, `not_assigned`, `no_entry`, `no_basis` (percent list without a basis price/cost), `beyond_limit` (outside the top 50 by priority), `lower_priority`, `higher_price` (tie lost on price); `promotion_interplay` is `{policy, catalogue_promotions: not_applied|stacked|best_of|applied, order_discounts}`.

Module boundaries (F12.7): catalogue facts (variants, SKUs, product type/brand, gift-card flag, channel listings, category/collection membership for `adjust_scope`) are read through the `PriceListCatalog` port whose implementation is owned by F07 (`apps/api/src/products/price-list-catalog.ts`). A shopper's customer groups come from the `CustomerPricingContext` port (stub: no groups until F14.7). `DEPENDENCY` on delete (list used in orders) comes from the `PriceListUsage` port (stub: never used until F18).

CSV format (import/export): `price_list_code,sku,product_external_reference,min_quantity,price,adjust_percent,compare_at`. One of `sku` / `product_external_reference` required; `price` xor `adjust_percent`. `mode=replace` deletes entries not present in the file (after successful validation of all rows). An empty `price_list_code` means the target list; another code fails the row. Export neutralises spreadsheet formula prefixes (`=`, `+`, `@`).

F12.8 runs import and export synchronously with the CSV inline (`content`) because F23 (jobs, assets) is not built yet: 20 000 rows import in a few seconds, inside the 1 MB request body. When F23 lands, `asset_id` input and `{import_job_id}` / `{export_job_id}` outputs are added for files beyond that, and these inline forms stay for small files. `price_list.duplicate` is `POST /price-list/{id}/duplicate`; it creates a draft through `price_list.create` (same validation and events) and copies entries, moving fixed prices by `adjust_entries_percent` rounded to the currency; a compare-at below the new price is cleared. `price_list.bulk_adjust` is the API form of the MCP composite `price_list_bulk_adjust` (§9.8): preview by default, apply with `dry_run: false`.

### 9.6 Channel price rules (Admin)

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `channel_price_rule.list` | filter `{status[], source_channel_id, target_channel_id}` | Rule[] + last run summary | `price_lists:read` | — | |
| `channel_price_rule.get` | id | Rule | `price_lists:read` | — | |
| `channel_price_rule.create` | §5.10 fields | Rule (draft) | `price_lists:write` + `products:write` | `channel_price_rule.created` | `PRICE_RULE_TARGET_TAKEN`, `PRICE_RULE_CYCLE`, `EXCHANGE_RATE_NOT_FOUND` (warning) |
| `channel_price_rule.update` | id, fields | Rule | same | `channel_price_rule.updated` | same |
| `channel_price_rule.activate` | id, `run_now=true` | Rule + run | same | `channel_price_rule.updated`, run events | |
| `channel_price_rule.deactivate` | id | Rule (draft) | same | `channel_price_rule.updated` | |
| `channel_price_rule.pause` / `.resume` | id, `confirm_rate?` | `{rule, run}` (resume of an active auto-sync rule runs it) | same | `channel_price_rule.updated` | `RATE_CONFIRMATION_REQUIRED` |
| `channel_price_rule.delete` | id, `delete_locks?` | `{ok}` | same | `channel_price_rule.deleted` | |
| `channel_price_rule.run` | id, `dry_run`, `variant_ids?` | Run (queued) | same | `channel_price_rule.run_completed` (async) | `PRICE_RULE_RUN_IN_PROGRESS` |
| `channel_price_rule.preview` | rule fields (unsaved) + `sample_size ≤ 50` or `variant_ids` | `[{variant, source_price, fx, raw, rounded, cost, margin, result, flags}]` | `price_lists:read` | — | |
| `channel_price_rule_run.list/get` | rule id / run id | Run (`has_diff`) | `price_lists:read` | — | |
| `channel_price_rule_run.diff` | run id | `{filename, content_type: text/csv, content}` | `price_lists:read` | — | `NOT_FOUND` |
| `channel_price_lock.list` | channel_id, filter variant/sku/reason | Lock[] | `price_lists:read` | — | |
| `channel_price_lock.set` / `.remove` | channel_id, `variant_ids[≤500]`, reason?, note? | counts | `price_lists:write` | `channel_price_lock.changed` | |

Registry routes (F12.10): `GET/POST /admin/api/channel-price-rule`, `GET/PATCH/DELETE /channel-price-rule/{id}`, `POST /channel-price-rule/{id}/{activate|deactivate|pause|resume|run}`, `POST /channel-price-rule/preview`, `GET /channel-price-rule/{rule_id}/runs`, `GET /channel-price-rule-run/{id}` and `/{id}/diff`, `GET /channel-price-lock`, `POST /channel-price-lock/set` and `/remove`. A run is synchronous: `run` returns the finished Run. `channel_price_rule.delete` of an active rule answers `PRICE_RULE_ACTIVE` (deactivate first); changing the channels of a non-draft rule answers `PRICE_RULE_CHANNELS_FIXED`; a missing F05 rate answers `PRICE_RULE_RATE_NOT_FOUND` on activate/run. The F05 `ExchangeRateUsage` port is not implemented by F12 yet (rate deletion is not blocked by rules).

### 9.7 Storefront API

| Op | Input | Output | Auth | Notes |
|---|---|---|---|---|
| `price.for_variants` | `channel`, `variant_ids[≤100]`, `quantity?` (default 1), `country?` | per variant `{variant_id, price {gross, net, display, currency}, base_price, compare_at, prior_price (Omnibus via F07), source: list\|channel, label (storefront_label), promotion_name, tiers_available: bool, next_tier {min_quantity, unit_price}?, tax_rate, is_estimate}` | publishable key (+ customer token for list prices) | Used by PDP/listing re-pricing for B2B (F22 BR-F22-019) |
| `price.tiers` | `channel`, `variant_id`, `country?` | `[{min_quantity, unit_price {gross, net, display}, savings_percent}]` | publishable + customer token | Empty for guests unless `channel_audience/everyone` list |

Registry names and routes (F12.9): `storefront_price.for_variants` (`POST /storefront/api/price/for-variants`) and `storefront_price.tiers` (`GET /storefront/api/price/tiers/{variant_id}`); operation names are unique across surfaces, so the storefront ops take their own prefix. Both are private (not shared-cacheable) responses. `price` is the price after step 2 (F12 `price.resolve` and then F13 catalogue promotions, §8.6.3), so `promotion_name` names the winning catalogue promotion. Variants the channel does not show (product inactive or deleted, not visible, unpublished, no listing price) are left out of `for_variants`; `tiers` answers `NOT_FOUND` for them. `compare_at` is at least `base_price` when the unit price is below it and is shown only when higher than the unit price. `savings_percent` is against `base_price`, two decimals, rounded half up.
| `tax.display_settings` | `channel`, `country?` | `{display_gross_prices, prices_entered_with_tax, country_rate_hint}` | publishable | For storefront labels "incl. VAT" / "excl. tax" |
| `vat.validate` | `vat_id` | `{status, registered_name?}` (no address) | publishable; rate-limited 10/min/IP, 100/h/customer | Used during checkout VAT entry; F15 also validates on `checkout.update` |
| `tax_exemption.submit` | `certificate_asset_id` (via storefront upload), `reason`, `certificate_number`, `issuing_country`, `issuing_subdivision`, `countries[]`, `subdivisions[]` | TaxExemption (pending_review) | customer token | Only if env setting allows (`tax_configuration.exemption_requires_review` true) |
| `tax_exemption.my_list` | — | customer's exemptions (status, validity) | customer token | |

Storefront never exposes other price lists, priorities, entries for other customers, cost, margins, or price list names (only `storefront_label`).

### 9.8 MCP specifics
- All Admin ops are tools. `destructiveHint`: `tax_class_delete`, `tax_rate_delete`, `price_list_delete`, `price_list_entry_delete`, `channel_price_rule_delete`, `channel_price_rule_run` (when `dry_run=false`), `channel_tax_config_update` with `price_conversion`.
- Composite tools:
  - `taxes_setup_eu_oss` — input `{origin_country, oss_member_state, channels[]}`; creates/maps classes, prefills EU rates, sets `eu_rate_basis=destination`, `oss_registered=true`; `dry_run` default true returns the plan.
  - `price_list_bulk_adjust` — `{price_list_id, percent, filter}` → computes new entries (preview), applies on confirm.
  - `price_explain` and `tax_simulate` are `readOnlyHint` and recommended for support agents.

### 9.9 Sync extension points (registered in F04)

| Name | Direction | Payload | Timeout | Failure behaviour |
|---|---|---|---|---|
| `checkout.calculate_taxes` | Platform → tax app/connector | §8.5.1 / §8.5.2 | `tax_app_timeout_ms` (10 s default, max 20 s) | Per `tax_app_failure_policy`: `block` (fail-closed for completion; estimates fall back to flat rates flagged) or `fallback_flat_rates` (fail-open) |
| `order.calculate_taxes` | Platform → tax app/connector | Same shape with `order` object (`id`, `number`, `status`, `origin`) | same | Draft orders: `block` ⇒ draft cannot be completed (`TAX_CALCULATION_FAILED`) but can be saved; order edits: edit cannot be confirmed |

---

## 10. Events

### 10.1 Emitted

| Event | Trigger | Payload (`data`) | Consumers |
|---|---|---|---|
| `tax_class.created` / `.updated` / `.deleted` | CRUD | TaxClass snapshot (+ `reassigned_to`) | W, S (F22 facets), F15 (price hash invalidation) |
| `tax_rate.changed` | upsert/delete/prefill/import | `{changes: [{tax_class_id, country, subdivision, old_rate, new_rate, valid_from}]}` | W, F15 (invalidate open checkout prices) |
| `tax_configuration.updated` | update | snapshot + `changes` | W |
| `channel_tax_config.updated` | update | snapshot + `changes`, `channel_id` | W, F07/F22 (display gross/net), F15 |
| `tax.calculation_failed` | tax app failure or invalid response; VAT invalid after order | `{channel_id, subject {type: checkout\|order, id}, provider {type, id}, error_code (TIMEOUT\|HTTP_ERROR\|INVALID_RESPONSE\|CIRCUIT_OPEN\|VAT_ID_INVALID_AFTER_ORDER), policy_applied}` | W, F25 staff alert `tax.calculation_failed` (debounced: 1 per provider per 10 min) |
| `vat_number.validated` | validation | `{vat_id_last4, country_prefix, status, source, context}` | F14 (customer status), W |
| `tax_exemption.created` / `.updated` / `.approved` / `.rejected` / `.revoked` / `.expired` / `.expiring` | lifecycle | TaxExemption (certificate asset id, no file) | W, A (notify customer), F14 (pricing context cache) |
| `price_list.created` / `.updated` / `.deleted` | CRUD | PriceList snapshot (+ `changes`) | W, F15/F07 caches |
| `price_list.activated` / `.expired` | scheduler at validity boundaries or manual activation | `{price_list_id, effective_state}` | W, A, F07 (Omnibus for consumer-facing lists), caches |
| `price_list.entries_changed` | entry writes | `{price_list_id, upserted, deleted, variant_ids (≤100), truncated}` | W, F07 (Omnibus consumer lists), caches |
| `price_list.assignment_changed` | set_assignments | `{price_list_id, added[], removed[]}` | W, caches |
| `channel_price_rule.created` / `.updated` / `.deleted` | CRUD | Rule | W |
| `channel_price_rule.run_completed` | run end | Run (counts, status, dry_run, diff asset) | W, F25 staff alert `price_rule.run_finished` |
| `channel_price_lock.changed` | lock set/remove (incl. auto) | `{channel_id, variant_ids, action, reason}` | — (audit) |

### 10.2 Consumed

| Event | From | Reaction |
|---|---|---|
| `channel.created` (via provider hook, synchronous) | F05 | Create `channel_tax_config` (§8.9) |
| `channel.deleted` / `channel.currency_changed` | F05 | Cascade (FK) for channel-bound lists, rules, locks; currency change blocked if channel-bound price lists exist (F05 BR-F05-11 blocker provided by F12 `delete_blockers`/currency check) |
| `variant.price_changed` | F07 | (a) source channel of an active auto-sync rule ⇒ enqueue incremental run; (b) target channel with `source ≠ price_rule` & `lock_on_manual_edit` ⇒ create lock; (c) invalidate price caches |
| `exchange_rate.updated` | F05 | Auto-sync rules on that pair ⇒ full run (respecting guard; anomaly flag ⇒ pause) |
| `customer.group_membership_changed`, `customer_group.deleted` | F14 | Invalidate pricing caches; (group deletion is blocked by F12 references unless forced) |
| `customer.updated` (`vat_id` changed) | F14 | Trigger `vat.validate` if `vat_validation_mode = vies` |
| `product.deleted` / `variant.deleted` | F07 | Entries & locks removed by FK cascade; `entry_count` recomputed |
| `app.deleted` / `app.deactivated`, `integration_connection.disconnected` | F04/F24 | Channels using it as tax provider: keep strategy but readiness → blocking; staff alert `integration.unhealthy`; checkouts follow failure policy |
| `order.created` / `order.refunded` | F18 | Update EU distance-sales YTD counter (BR-F12-23) |

---

## 11. Permissions

| Code | Grants | Default roles |
|---|---|---|
| `taxes:read` | View tax classes, rates, configuration, exemptions, simulator, VAT validation history | Store admin, Catalog manager, Order manager, Customer support, Read-only |
| `taxes:write` | Manage tax classes, rates, environment & channel tax configuration | Store admin |
| `taxes:exempt` | Create/approve/reject/revoke exemptions, VAT manual override, ad-hoc checkout/order tax exemption (F15/F18 check this code) | Store admin, Order manager |
| `price_lists:read` | View price lists, entries, assignments, rules, runs, locks, `price.explain` | Store admin, Catalog manager, Marketing manager, Customer support, Read-only |
| `price_lists:write` | Create/update/activate price lists, entries, assignments, locks; channel price rules (rules additionally require `products:write`) | Store admin, Catalog manager |
| `price_lists:delete` | Delete price lists | Store admin |

Channel restriction: users restricted to channels (F02) see price lists with `channel_id` in their set or `channel_id = NULL` whose currency matches one of their channels (read-only for null-channel lists unless unrestricted); channel tax config only for allowed channels; rules only when both source and target are allowed.

---

## 12. Dashboard UI

Navigation (F25): **Configuration › Taxes** (`/settings/taxes/…`), **Products › Price lists** (`/price-lists/…`) with a sibling tab **Channel pricing** (`/price-lists/channel-pricing`). Channel detail (F05 §12.10) mounts the **Taxes** tab component defined here. Standard list/detail patterns, save bar, conflict dialog, metadata editor, history panel come from F25.

### 12.1 Taxes — layout

Tabs: **Channels** · **Countries & rates** · **Tax classes** · **Exemptions** · **EU VAT & OSS** · **Simulator**. Header actions: "Tax reports" (deep link to F22 Analytics › Reports › Taxes), "Prefill EU rates".

### 12.2 Channels tab

Two-pane: left list of channels (name, currency, strategy badge "Flat rates" / "Avalara", warning icon if readiness issue); right form for the selected channel (`channel_tax_config`):

| Field | Editor | Notes / validation |
|---|---|---|
| Charge taxes | toggle | Off shows info "Prices are final; no tax is calculated or shown." |
| Prices entered with tax | radio "Gross (incl. tax)" / "Net (excl. tax)" | Changing with existing listings opens **Price conversion modal**: radio "Keep amounts (prices change meaning)" / "Convert prices at {default country} rates" + count of listings affected + example row; confirm creates bulk op |
| Display prices to customers | radio "Including tax" / "Excluding tax" | |
| Gross price basis | radio "Same gross price in every country" / "Same net price (gross varies by country)" | Visible only when gross; inline example using channel's two first countries |
| Zero-rated sales (B2B reverse charge, exports) | radio "Remove included tax" / "Charge the gross price" | Visible only when gross |
| Tax calculation | radio "Flat rates" / "Tax app" | Tax app → select from `tax_app.list_available` (name, type App/Connector, status chip); empty state "No tax app installed — Browse integrations" |
| If the tax app fails | radio "Block checkout completion" / "Use flat rates and flag order" | Inherit from environment shown as placeholder "(Environment default: Block)" |
| Shipping tax | select "Inherit (Tax class)" / "Shipping tax class" / "Proportional to basket" | |
| Reverse charge | select "Inherit (On)" / On / Off | |
| Country exceptions | table: Country (select from channel countries), Charge taxes, Strategy, Tax app, Display gross, Shipping tax, Failure policy; "Add exception" | Duplicate country error "This country already has an exception." |
| Effective configuration preview | read-only table per channel country: strategy, scheme for B2C, rate of Standard class, display | Updates live with unsaved changes |

### 12.3 Countries & rates tab

- Matrix editor: rows = countries (filter: channel countries only / EU / all / with rates), columns = tax classes (Default row + each class); cells = rate % inline-editable (numeric input 0–100, 4 dp, blank = inherit default row). Cell badges: "EU ref" (source eu_reference), "Scheduled change" (future `valid_from`), subdivision count ("+3 regions").
- Row expand → subdivision overrides table (subdivision select, rate per class) and **rate history** (validity windows; "Schedule rate change" modal: class, new rate, valid from date → creates new row and closes previous window).
- Toolbar: "Prefill EU rates" modal (choose classes → shows mapping class→category, countries, overwrite toggle, preview of changes count, warnings for fallbacks), Import CSV, Export CSV, Search country.
- Validation: "Rate must be between 0 and 100", "Overlaps with an existing period (2026-01-01 – open)".
- Empty state (no rates): "Add tax rates for the countries you sell to, or prefill all EU VAT rates." CTA buttons.

### 12.4 Tax classes tab

List columns: Name, Code, Rate category, Default (star), Used by (product types · products · shipping methods counts, links), Tax app codes (chips). Row actions: Edit, Set as default, Delete. Create/edit drawer: Name, Code, Description, Rate category (select with explanations), Tax app codes (key/value rows: provider select [avalara, taxjar, stripe_tax, custom] + code input). Delete modal when in use: "Reassign 214 products, 3 product types and 1 shipping method to:" class select → Delete.

**Implementation note (2026-12-24).** Rates and classes are full-size tables. A country is added from a searchable list in the bar above the rates.

### 12.5 Exemptions tab

List: Customer/Group (link), Kind, Reason, Certificate #, Countries/Subdivisions (chips), Valid (from–until with "expires in 12 days" warning), Status (Pending review amber, Active green, Expired grey, Revoked/Rejected red). Filters: status, reason, kind, expiring within (7/30/90 days), subject type. Bulk: Approve, Revoke, Export. Detail drawer: certificate preview (image/PDF viewer from F09 private asset), all fields editable when active/pending, actions Approve / Reject (reason textarea) / Revoke / Extend. Create from here or from customer detail (F14 embeds "Tax exemptions" card using these ops).

**Implementation note (2026-12-26).** The list shows up to 500 exemptions, read in one call. A row opens a sheet (`?item=<id>`); adding, editing and extending use the same dialog over it, so an expired exemption is extended by a new end date. Bulk approve and revoke leave out those in another state and say how many. The certificate opens in a new window from a signed URL instead of a viewer in the page. Names of customers need `customers:read`; without it a row says "Customer". The exemption code of a tax app is not shown until tax apps exist (F12.6). The customer page has the card "Tax exemptions" (`taxes:read`; changes need `taxes:exempt`).

### 12.6 EU VAT & OSS tab

Form (`tax_configuration`): Origin country & subdivision; EU rate basis radio ("Destination country rates — OSS / registered" vs "Origin country rates — below €10 000 threshold") with YTD meter (progress bar "€6 420 of €10 000 cross-border EU B2C sales in 2026"); OSS registered toggle + member state; IOSS toggle; VAT registrations table (country, VAT ID, since); Reverse charge toggle; VAT validation mode select; When VIES is unavailable select; Validation cache days; Missing rate behaviour select; Default tax classes (product, shipping, gift card) selects; Tax app timeout (ms, 1 000–20 000) and default failure policy; Exemptions require review toggle.
Right rail: "VAT ID checker" (input → validate → result card with consultation number, copy button).

**Implementation note (2026-12-26).** The checker is a section under the form, not a right rail: it also lists earlier checks of the same VAT ID and lets staff with `taxes:exempt` set the result by hand with a note (`vat.override`). "Refuse to finish the checkout" (`block_checkout`) is offered only where it is already set, because the checkout does not enforce it yet (F15). Not shown until they have an effect: the yearly EU sales meter and its alert (F12.12), IOSS, and the timeout and failure policy of tax apps (F12.6). The default product class is set in the Tax classes tab.

### 12.7 Simulator tab

Inputs: channel select, address form (F25 address component), optional customer picker (shows groups, VAT status, exemptions), VAT ID input, tax point date, lines editor (variant picker or "custom line" with class select, quantity, total), shipping (method select or class + amount), "Use tax app" toggle (warning: calls the live app). Output: totals card (net / tax / gross), per-line table (class, scheme badge, country, rate, tax, net, gross), shipping breakdown (components for proportional), trace accordion (config overlay, scheme decisions, rate rows with links). "Copy as JSON" for support tickets.

### 12.8 Price lists list (`/price-lists`)

Columns: Name (+ storefront label subtitle), Code, Channel (or "All {currency} channels"), Currency, Type (Override / ±% adjust with value), Priority, Assigned to (chips: groups, "+3 customers", "Everyone in channel"), Entries (count), Validity (dates), State (Draft / Scheduled / Live / Ended / Archived), Promotions (Exclusive / Stack / Best of), Updated. Filters: state, channel, currency, type, assigned group, contains SKU. Sort: priority (default desc), name, updated, valid from. Bulk actions: Activate, Deactivate, Archive, Export entries, Delete (only unused). Primary: "Create price list". Saved views (F25). Empty state: "Offer customer-specific prices: wholesale, VIP or tiered volume pricing." CTA + link "Price lists vs promotions vs channels" (explainer sheet: price list = who pays which base price; promotion = temporary campaign; channel = market/currency).

### 12.9 Price list detail (`/price-lists/{id}`)

Header: name, state pill, actions (Activate/Deactivate, Duplicate, Archive, Delete via kebab), "Check a price" button (opens price explain drawer).

Tabs:
- **General** — Name, Code, Description, Storefront label, Channel (select incl. "All channels in currency"), Currency (locked after create), Type (radio Override / Percent adjustment; percent → Adjustment % input with sign helper "−30 = 30 % off", Basis select (Price / Compare-at / Cost), Scope builder (All products toggle; include lists: categories with subcategories toggle, collections, product types, brands, products, variants via pickers; exclude section), Rounding select with live example), Priority (number with helper "Higher wins; ties → lowest price"), Validity (date-time range pickers in store tz), Tier quantity counts (Per variant / Per product (mix & match)), Never above channel price (toggle), Promotions (radio Exclusive / Stack / Best of, help text with example), Allow order discounts & vouchers (toggle), Show as discount on order (toggle), Struck-through price (None / Channel price / Entry compare-at), Consumer-facing (toggle with Omnibus note), External reference, Metadata.
- **Assignments** — three sections: Customer groups (multi-select picker + list with member counts, remove), Customers (search picker + table: name, email, remove; paging), Everyone in channel (toggle + "Everyone / Logged-in only"). Warning when no assignments: "Nobody receives this price list."
- **Prices** — datagrid (F25 datagrid): columns Product, Variant, SKU, Base price (channel; for null-channel lists a channel selector picks the reference channel), Tier (min qty), Price (editable money), or Adjust % (editable), Effective price (computed), Discount vs base %, Compare-at (when mode entry), Margin % (if user has `products:read_cost`). Row grouping by product; "+ Add tier" per variant row; product-level entries shown as "All variants" row. Toolbar: Add products (picker: products/variants/categories → creates rows with blank prices), Bulk edit (set price / set % / multiply by % / round to ending for selection), Import CSV, Export, Filter (SKU search, has tiers, price below base, missing price). Inline validation: "Higher tiers must not cost more than lower tiers", "Price must have at most 2 decimals". Unsaved edits are batched and saved via `price_list_entry.upsert` (≤ 500/request) with progress.
- **Preview** — customer picker + channel + quantity selector → table of sample products with their resolved price and source; links to `price.explain`.
- **History** — audit entries.

**Price explain drawer** — inputs: customer (or "Guest"), channel, variant, quantity, date; output: final base price, winning list, list of considered lists with reason badges ("Not assigned", "Different currency", "Out of validity", "Lower priority", "Capped at base", "No entry"), and promotion interplay note.

**F12.8 status.** Built: the list (§12.8: columns, state tabs, filters, bulk activate/deactivate/archive/delete), create, and the detail with General, Assignments, Prices and Preview tabs, Duplicate, CSV import (upsert/replace, dry run, per-line report) and export, and Bulk adjust (preview, apply). Deferred until their dependencies exist: the F25 datagrid for Prices (a table plus a new-row editor by SKU stands in), the scope builder (`adjust_scope` is edited through the API), customer and customer-group pickers (IDs are entered; group pickers need F14.7), the History tab (F02 audit viewer), saved views and the "contains SKU" / "assigned group" list filters.

### 12.10 Channel pricing (`/price-lists/channel-pricing`)

List of rules: Target channel ← Source channel, Rate (source + current value e.g. "ECB 1 PLN = 0.2326 EUR (+2 %)"), Markup, Rounding, Margin floor, Mode (Auto-sync / One-time), Status (Draft / Active / Paused + reason), Last run (time, status, counts "1 204 updated · 12 locked · 3 below margin"). Primary "Create rule".

Rule editor (page): Source channel, Target channel (only channels without a rule), Exchange rate (radio Fixed rate input / Exchange rate table with current value & link to F05 rates; FX buffer %), Markup %, Rounding (select with examples table rendered for 4 sample amounts), Custom ending (when chosen), Minimum price for rounding, Apply to compare-at (toggle), Convert cost (toggle), Minimum margin % + policy radio, Scope builder (same as price list), Create missing listings (+ publish), Mode, Sync triggers (checkboxes), Lock on manual edit (toggle), FX guard %. Live **Preview** panel: 20 sample variants (or chosen) with source price → raw → rounded → final, margin, flags (locked, raised to margin, skipped).
Actions: Save draft, "Dry run" (creates run, shows diff table & CSV download), "Activate & apply". Paused banner for RATE_GUARD: "Exchange rate moved 12.4 % since last sync (0.2326 → 0.2615). Review and resume." [Resume with new rate].
Locks sub-tab: table of locked variants (SKU, product, reason, locked by/at, note), bulk Unlock, "Lock selected" from product search. Product variant editor (F07) shows a lock icon next to the target channel price with tooltip "Price managed by rule PL → EU — locked manually" and Unlock action (F07 mounts this F12 component).
Runs sub-tab: run history with counts, trigger, duration, diff download, errors.

**F12.10 UI status.** Built: the rules list (`/price-lists/channel-pricing`, reached from the price lists page), the create page and the rule page (`/price-lists/channel-pricing/{id}`, sub-tab in the URL: Rule, Locks, Runs) with Save draft, Dry run (result and diff download), Activate & apply, Run now, Pause, Resume (with `confirm_rate` behind the RATE_GUARD banner), Deactivate and Delete; the preview panel (20 sample variants through `channel_price_rule.preview` with the unsaved fields); Locks (bulk unlock, lock by variant IDs); Runs. Rounding examples are shown in the rounding options rather than a 4-amount table. Deferred until their dependencies exist: the scope builder (scope stays as stored; edited through the API, as for price lists), "only channels without a rule" filtering of the target select (PRICE_RULE_TARGET_TAKEN answers on activation), the F05 rates link, "Lock selected" from a product search, and the F07 lock icon in the variant editor.

### 12.11 Storefront-relevant UI (dashboard previews only)
Customer detail (F14) embeds "Pricing" card (F12 component): price lists that apply (direct & via groups) with priority and validity; "Check a price" shortcut.

### 12.12 Keyboard & AI affordances
- In Prices datagrid: arrow navigation, `Enter` edit, `⌘C/⌘V` multi-cell paste from spreadsheets (validated), `⌘S` save.
- AI assistant suggestions: "Create a wholesale price list 25 % off for group Wholesale", "Why does customer X see 79.99?" (→ `price_explain`), "Set up OSS for my EU channel" (→ `taxes_setup_eu_oss` dry-run).

---

## 13. Edge cases & failure modes

| Case | Behaviour |
|---|---|
| Checkout address changes from PL to DE in EU channel (gross, stable_gross) | Gross unchanged, tax recomputed at 19 %; net increases; price hash changes ⇒ recalculation |
| Reverse-charge buyer changes VAT ID to invalid during checkout | Revalidated on update ⇒ scheme reverts to OSS/domestic; totals increase; storefront must show new totals before payment (F15 recalculates) |
| VIES down at completion, policy `accept_format_valid`, later invalid | Order stays reverse-charged; `tax.calculation_failed (VAT_ID_INVALID_AFTER_ORDER)`; staff alert to issue corrected invoice/charge (manual) |
| Tax app timeout during `checkout.complete`, policy block | `TAX_CALCULATION_FAILED`; checkout not completed; authorized payments untouched (F16 handles expiry); storefront shows retry |
| Tax app returns totals that change entered prices | Invalid response ⇒ failure path |
| Line with zero total (100 % discount / free gift) | Tax 0; still included with rate for reporting (taxable 0) |
| Negative totals (shouldn't happen) | Engine asserts ≥ 0; returns `INVALID` to caller (bug guard) |
| Rate missing for destination with `missing_rate_policy = error` | `TAX_RATE_MISSING` blocks checkout completion; readiness shows warning beforehand |
| Rate change at midnight (store tz) while checkout open | Tax point = calculation date; checkout recalculated after `prices_expire_at`; order uses the rate valid on its creation date |
| Shipping-only line (no shippable items but shipping > 0) weighted mode | Σ weights = 0 ⇒ fallback to tax_class mode |
| Price list entry for variant not listed in channel | Resolution requires a listing (`NO_CHANNEL_PRICE`); entry ignored (warning on save) |
| Two lists same priority, same price | Deterministic by id (oldest UUIDv7 wins) |
| Product-basis tiers & cart has 6 + 5 units of two variants of same product with threshold 10 | Both lines priced at the 10+ tier (q = 11) |
| Customer joins group mid-checkout | Next recalculation picks up list (membership is materialized; price hash includes group ids) |
| Price list expires while checkout open | Next recalculation after expiry uses base price; F15 shows "prices updated" notice |
| Channel price rule writes while a user edits the same listing | F07 optimistic locking; rule batch retries the row once; if a manual edit wins it creates a lock (BR-F12-62) |
| Rule with source = target currency | fx = 1; rounding/markup still apply |
| Exchange rate missing for rule | Run `failed` (`EXCHANGE_RATE_NOT_FOUND`), rule stays active; staff alert |
| Cost missing with min margin set | Margin check skipped for that variant (counted `margin_unknown` in run counts) |
| Gift card product added to price list | `GIFT_CARD_NOT_PRICEABLE` |
| Tax class deleted while used by an open checkout | Prevented by DEPENDENCY or reassignment; checkouts recalc with new class |
| Channel's `prices_entered_with_tax` toggled while orders in flight | Orders unaffected; checkouts expire prices |
| Non-EU origin (US) with EU destinations | No EU logic; destination flat rates if configured (seller registered) else per missing policy |
| Northern Ireland (GB-NIR, `XI` VAT) | Treated as EU VAT territory for goods by subdivision override in `country` data (`GB` row with `vat_prefix` `GB`, subdivision `GB-NIR` flagged in F05 data as EU goods territory) — tax app recommended; documented limitation |

## 14. Non-functional

- **Performance**: `price.resolve` batch of 100 variants p95 < 30 ms (warm cache); `tax.calculate` flat rates for 100 lines p95 < 20 ms; tax app path bounded by timeout; `price.for_variants` storefront p95 < 120 ms.
- **Caching**: effective price lists per (env, channel) cached 60 s and event-invalidated; rate tables per env cached until `tax_rate.changed`; tax app results cached by input hash until `prices_expire_at`.
- **Limits**: tax classes ≤ 100/env; rate rows ≤ 20 000/env; price lists ≤ 500/env (plan may lower: entitlement `price_lists.max`); entries ≤ 200 000/list, ≤ 2 000 000/env; tiers ≤ 20 per target; assignments ≤ 10 000 customers/list (use groups beyond); channel price rules ≤ 1 per target channel; rule run ≤ 500 000 variants (batched 500/tx).
- **Precision**: all intermediate calculations with ≥ 10 decimal digits; rounding only at 01 §6.1 points; FX rates numeric(20,10).
- **Retention**: `vat_number_validation` 10 years; `channel_price_rule_run` 180 days (≥ last 20 per rule); diff assets 90 days.
- **Security / privacy**: tax app payload excludes names, emails (hashed), phones; certificate assets are private (F09 private ACL, signed URLs ≤ 5 min); cost and margin data visible only with `products:read_cost`; VAT IDs masked in events (last 4).
- **Auditability**: every tax result stores source/provider/calculated_at; every price resolution stored in line provenance (F15/F18 store `price_list_id`, `entry_id`, `source`).
- **Availability**: flat-rate engine is in-process and has no external dependency; VIES outage handled by policy; tax app outage handled by policy and circuit breaker.

## 15. Acceptance criteria

- AC-F12-01 Given gross channel PL with Standard 23 % and a line total 123.00 PLN to a PL address, when calculating, then tax = 23.00, net = 100.00, gross = 123.00, scheme `domestic`.
- AC-F12-02 Given net channel US flat rate 8.25 % for US-TX and line total 100.00, then tax = 8.25, gross = 108.25.
- AC-F12-03 Given EU channel (gross, stable_gross, PL origin, destination basis) and line 123.00 EUR to DE (19 %), then tax = 19.64, net = 103.36, scheme `oss`, `tax_country = DE`.
- AC-F12-04 Same as AC-03 with `gross_price_basis = stable_net`, then net = 100.00, tax = 19.00, gross = 119.00.
- AC-F12-05 Given a FR buyer with VAT ID validated `valid` and reverse charge enabled, PL origin, gross channel with `remove_reference_tax`, line 123.00, then tax = 0, net = gross = 100.00, scheme `reverse_charge`, breakdown contains the consultation number.
- AC-F12-06 Given a PL buyer with a valid PL VAT ID (domestic B2B), then VAT is charged at 23 % (no reverse charge).
- AC-F12-07 Given VIES unavailable and policy `charge_tax`, then VAT is charged and `vat_number_validation.status = unavailable` with expiry 1 h.
- AC-F12-08 Given a cart: book 50.00 (5 %) + shirt 150.00 (23 %), gross, voucher −20.00 allocated 5.00/15.00, then book tax = 2.14, shirt tax = 25.24, total tax = 27.38.
- AC-F12-09 Given shipping 10.00 gross with `weighted_by_lines` and the cart of AC-08 (post-discount nets 42.86 and 109.76), then shipping portions = 2.81 / 7.19 and shipping tax = 0.13 + 1.34 = 1.47.
- AC-F12-10 Given strategy tax_app with policy block and the app times out, when `checkout.complete`, then `TAX_CALCULATION_FAILED` and `tax.calculation_failed` emitted with `error_code = TIMEOUT`.
- AC-F12-11 Given policy `fallback_flat_rates`, when the app returns an invalid response, then the result source is `fallback_flat_rates` and the order created from it has `tax_calculation_source = fallback_flat_rates`.
- AC-F12-12 Given an active exemption (resale, US, US-TX) for customer C, when C checks out to TX, then every line has scheme `exempt` and tax 0; to CA, tax is charged.
- AC-F12-13 Given gift card product kind, then the line uses the gift card class, scheme `not_taxable`, tax 0; and paying with a gift card does not change the tax of other lines.
- AC-F12-14 Given price list A (priority 10, override 80.00) and B (priority 5, 70.00) both assigned to C, then C's base price = 80.00 (priority wins).
- AC-F12-15 Given lists A and B both priority 10 with 80.00 and 70.00, then 70.00.
- AC-F12-16 Given tiers 1+: 10.00, 10+: 8.50, 50+: 7.90, when quantity 12, then 8.50; quantity 50 ⇒ 7.90.
- AC-F12-17 Given `tier_quantity_basis = product` with threshold 10 and cart 6 × variant M + 5 × variant L, then both lines priced at the 10+ tier.
- AC-F12-18 Given percent_adjust −30 % on basis price, rounding `up_to_99`, base 49.00, then list price = 34.99 (34.30 → 34.99).
- AC-F12-19 Given `cap_at_base_price = true` and an entry 120.00 with base 100.00, then price 100.00.
- AC-F12-20 Given list with `promotion_policy = exclusive` and an active catalogue promotion −20 %, then a list-priced unit gets no catalogue promotion; with `best_of`, list 80.00 vs promoted base 100 × 0.8 = 80.00 → 80.00 with source price_list (tie keeps list); promoted 75.00 → 75.00 source channel_listing.
- AC-F12-21 Given a guest and a list assigned to `channel_audience/logged_in`, then the guest gets the channel price.
- AC-F12-22 Given rule PL→EU, fx 0.2326, markup 5 %, rounding up_to_99, source 100.00 PLN, then target = 24.99 EUR (100 × 0.2326 × 1.05 = 24.423 → 24.99).
- AC-F12-23 Given min margin 30 % with converted cost 20.00 EUR (net target channel), net-mode target, derived price 24.99, margin 19.97 % < 30 %, policy raise, then price = 28.99 (min 28.5714 → up_to_99 → 28.99).
- AC-F12-24 Given a user edits the EU price of variant V while rule PL→EU is active with `lock_on_manual_edit`, then a lock (manual_edit) exists and the next run counts V as `skipped_locked`.
- AC-F12-25 Given the ECB rate moves 12 % and guard 10 %, when `exchange_rate.updated`, then the rule is paused with `RATE_GUARD` and no prices change.
- AC-F12-26 Given a dry run, then no `variant_channel_listing` changes and a diff CSV asset exists.
- AC-F12-27 Given `tax_rate.prefill_eu` for class Reduced on DE, then DE reduced rate 7 % is written with `source = eu_reference`.
- AC-F12-28 Given a tax class used by 3 products, when deleting without reassignment, then `DEPENDENCY` with counts; with reassignment, products point to the new class and the class is gone.
- AC-F12-29 Given orders in Q3 with OSS scheme to DE (net 1 000.00 PLN, VAT 190.00 PLN) and the ECB rate PLN→EUR on 2026-09-30 = 0.2340, then `oss_union_return` reports DE 19 %: taxable 234.00 EUR, VAT 44.46 EUR.
- AC-F12-30 Given `channel_tax_config.update` toggling gross→net with `price_conversion = convert_at_default_country_rate` (23 %), a listing 123.00 becomes 100.00.

## 16. Build slices

| Slice | Scope | Depends on | Done when |
|---|---|---|---|
| **F12.1 Tax data model & admin** | `tax_class`, `tax_class_country_rate`, `tax_configuration` (seed), CRUD ops, EU reference dataset + prefill (plus non-EU countries of first merchants: Bosnia and Herzegovina, standard 17 %, 90 §K2), Tax classes & Countries/rates tabs, CSV import/export of rates (F23 hook) | F05.1–F05.3, F06 (product_type.tax_class_id FK) | AC-F12-27, 28 |
| **F12.2 Channel tax config** | `channel_tax_config`, ChannelSettingsProvider impl (defaults/clone/readiness), country exceptions, Channels tab, F05 channel-detail Taxes tab | F12.1, F05.4 | Channel create produces config; readiness checks |
| **F12.3 Flat-rate engine** | `tax.calculate` flat path, scheme determination (EU incl. OSS/origin/export), gross/net modes, stable_gross/stable_net, zero-rated handling, shipping modes, TaxBreakdown contract, `tax.estimate_display_price`, Simulator tab | F12.2, F07 (tax class resolution) | AC-F12-01..04, 08, 09, 13 |
| **F12.4 VAT validation & reverse charge** | `vat_number_validation`, VIES client (+ HMRC/UID via F24 optional), policies, storefront `vat.validate`, reverse-charge scheme, EU VAT & OSS tab | F12.3, F14 (customer vat fields) | AC-F12-05..07 |
| **F12.5 Exemptions** | `tax_exemption`, lifecycle, scheduler (expiry), storefront submit, Exemptions tab, F14 card | F12.3, F09 private assets | AC-F12-12 |
| **F12.6 Tax app extension point** | `checkout.calculate_taxes` / `order.calculate_taxes` registration (F04), request/response mapping, validation, timeout/circuit breaker, failure policies, caching, `tax.calculation_failed` | F12.3, F04 sync webhooks | AC-F12-10, 11 |
| **F12.7 Price lists core** | `price_list`, `price_list_entry`, `price_list_assignment`, CRUD, scheduler (activated/expired), `price.resolve` with tiers/priority/cap/percent/rounding, `price.explain`, caching & invalidation | F07, F14 (groups), F05 | AC-F12-14..19, 21 |
| **F12.8 Price lists UI & import/export** | List, detail (General, Assignments, Prices datagrid, Preview), CSV import/export via F23, duplicate, bulk adjust | F12.7, F23, F25 datagrid | 20 000-row import < 2 min |
| **F12.9 Promotion interplay & storefront pricing** | `promotion_policy` handling contract with F13/F15, `report_as_discount`, storefront `price.for_variants`, `price.tiers`, Omnibus hooks for consumer-facing lists | F12.7, F13, F15, F07 Omnibus | AC-F12-20 |
| **F12.10 Channel price rules** | `channel_price_rule`, `channel_price_rule_run`, `channel_price_lock`, derivation & rounding & margin, dry run/diff, auto-sync triggers, FX guard, locks on manual edit, UI | F12.7 (shared scope evaluator), F05.8 (exchange rates), F07 bulk listing update, F23 bulk ops | AC-F12-22..26 |
| **F12.11 Tax-mode price conversion** | BR-F12-12 conversion bulk op | F12.3, F07, F23 | AC-F12-30 |
| **F12.12 Tax reports contract** | Report definitions & semantics handed to F22 (datasets), OSS EUR conversion rule, EU distance-sales counter & alerts | F12.3, F18 snapshots, F22 | AC-F12-29 |

## 17. Open questions

1. **NEW tables**: `vat_number_validation`, `channel_price_lock`, `channel_price_rule_run` (prefix `cpx` proposed) need registry entries.
2. **F18/F15 columns**: TaxBreakdown fields (§5.13) — `tax_class_name`, `tax_country`, `tax_subdivision`, `tax_scheme`, `tax_breakdown jsonb` on `order_line`/`checkout_line` and shipping equivalents, plus `sales_order.tax_summary`, `tax_calculation_source`, `tax_exempt` flag. F18/F15 must add them (F22 A-8 already expects `tax_rate`, `tax_amount`, `tax_country`).
3. **F07 Omnibus per audience**: consumer-facing price lists require `variant_price_history` to support an `audience` (price list id) dimension — F07 to confirm or we restrict Omnibus to channel prices only. *(F12.9: F12 records through the `AudiencePriceHistory` port; the default is a no-op stub until F07 answers, see §8.11.)*
4. **Price list storefront label translation**: `storefront_label` is customer-facing; add `price_list_translation` (F05 registry) or keep untranslated in v1?
5. **F13 coupling**: F13 has `exclude_price_list_items` (default true) on promotions/vouchers; combined with F12's `allow_catalogue_promotions`/`allow_order_discounts` the stricter wins. Confirm the double gate is desired (merchant UX may prefer a single setting).
6. **Northern Ireland / special territories**: correct EU goods treatment for `GB-NIR` (XI) and VAT-excluded territories relies on F05 country data flags; tax app recommended. Confirm acceptable for v1.
7. **US flat rates**: we allow subdivision flat rates but recommend tax apps; economic-nexus tracking per state is out of scope v1.
8. **Duties/landed cost (DDP)** for cross-border non-EU shipments — out of scope; confirm.
9. **Single-purpose vouchers** (gift cards taxed at issuance) are not supported; confirm all gift cards are treated as multi-purpose vouchers.
