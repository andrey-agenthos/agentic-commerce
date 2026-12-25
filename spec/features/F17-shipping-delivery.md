# F17 — Shipping & Delivery

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **R-10**. Where they conflict with this doc, 03 wins.

> **Status:** Draft v0.1 · **Layer:** 3 (Commerce) · **Owner tables:** see §5 · **Normative inputs:** `01-conventions.md` (§5 units: grams & mm, §6.3 step 5 shipping price, §9 events & sync webhooks, §11 API), `02-entity-registry.md` (F17 tables & prefixes `shz`, `shm`, `pkg`, `cra`, `lbl`; fixed FK `shipment_label.fulfillment_id → order_fulfillment.id`; `checkout_delivery.shipping_method_id / pickup_warehouse_id` owned by F15), `F10-inventory-warehouses.md` (warehouse calendar, fulfillable warehouses, click & collect points), `F05-store-settings-channels.md` (`channel_country`, country address rules, `ChannelSettingsProvider` subset for channel-scoped rows).

---

## 1. Summary

### 1.1 Purpose
F17 answers three questions for every checkout, draft order and order edit: **"Which delivery options can this cart use to reach this destination, what do they cost, and when will the parcel arrive?"** — and, after the order is placed, **"How does the parcel get a label, and where is it now?"** It owns shipping zones, shipping methods with all rate types, per-channel method pricing, postal rules and product exclusions, delivery estimates and promised dates, packaging and dimensional weight, carrier accounts and the carrier adapter contract, pickup point (parcel locker) search, local delivery, shipping labels (incl. return labels) and normalized tracking.

### 1.2 In scope
- Shipping zones: countries, optional subdivisions and postal code patterns, default ("rest of world") zone, warehouses (ship-from), channels; overlap & specificity rules.
- Shipping methods with `fulfillment_type` (`ship_to_address`, `pickup_point`, `local_delivery`) and `rate_type` (`flat`, `price_based`, `weight_based`, `per_item`, `table`, `free`, `carrier_calculated`, `external_app`).
- Per-channel listings: price, additional item price, min/max order value, free-above threshold, handling fee, fallback price.
- Weight limits, parcel size limits, postal include/exclude rules, excluded products, tax class, phone requirement, COD flag.
- Delivery estimates: processing days, cutoff, business days, holidays (warehouse calendar from F10), carrier transit min/max and delivery weekdays → promised delivery date range in checkout and on the order.
- Shipping requirements of products (`is_shipping_required`), weight & dimensions, dimensional (volumetric) weight with divisor, box templates (`shipping_package`) and a simple box-packing algorithm.
- Carrier-calculated live rates via F24 carrier adapters (markup, rounding, caching, fallback).
- External methods via sync webhook `shipping.list_methods_for_checkout`; filtering via `checkout.filter_shipping_methods` / `order.filter_shipping_methods`.
- Click & collect delivery options (warehouses from F10).
- Pickup points & parcel lockers: cached directory (`pickup_point`), search by address/postal code/geo, providers InPost Paczkomaty, DHL POP, DPD Pickup, Orlen Paczka (+ extensible), selection stored in F15 `checkout_delivery`.
- Local delivery by radius or postal list (no time slots in v1 — see 1.3).
- Free-shipping threshold exposure ("Add 23 zł more for free shipping") for F11/F15 nudges.
- Shipping labels (`shipment_label`): purchase via carrier adapter, multi-parcel, label formats PDF/ZPL/PNG, void, return labels, cost recorded.
- Tracking (`shipment_tracking_event`): carrier webhooks or polling, normalized statuses, drives F18 fulfillment `shipped`/`delivered`.
- Carrier account setup (credentials via F24 connection, services, defaults, health).
- Dashboard: zones (map/country picker), methods per rate type, packages, carriers, label purchase dialog, tracking timeline.

### 1.3 Out of scope (v1) → `90-gaps`
- Local delivery **time slots** / scheduled delivery windows and slot capacity (planned F17 v1.1; data hooks reserved: `shipping_method.local_delivery_config.slots` ignored in v1).
- Courier pickup scheduling (book a courier to collect parcels) — adapter capability declared but no UI in v1.
- Customs documents beyond a basic commercial-invoice pass-through (HS codes, CN22/CN23 generation) — carriers that require them receive line data; full customs/duties (DDP/landed cost) out of scope.
- Shipping profiles / product shipping classes (rate per product group) — v1 has product exclusions only.
- Cash-on-delivery surcharge (pricing pipeline has no fee step); COD availability flag is in scope.
- Multi-origin split shipments priced per origin (v1 prices one shipment per checkout delivery; F18 may still fulfill from several warehouses).
- Address validation/geocoding implementation (F24 connectors; F17 consumes results).

---

## 2. Dependencies

### 2.1 Requires

| Module | What F17 uses |
|---|---|
| F02 | Permissions, channel-restricted roles |
| F04 | Events/outbox, webhooks, **sync webhooks** registry (`shipping.list_methods_for_checkout`, `checkout.filter_shipping_methods`, `order.filter_shipping_methods`), apps (`app.id`), MCP |
| F05 | `channel` (currency, `channel_country`), `country` (postal regex, subdivisions), `country_subdivision`, `store_settings.timezone`, units (`weight_unit`, `dimension_unit` for display), `currency.decimals`, `ChannelSettingsProvider` subset (clone / on_currency_changed / delete_blockers / delete) |
| F06 | `product_type.is_shipping_required`, `product_type.default_weight_grams` |
| F07 | `product_variant` effective weight (`weight_grams` → product → type), `length_mm`, `width_mm`, `height_mm`, `is_shipping_required`; `product.id` for exclusions; snapshot op `product.snapshot_for_order_line` |
| F09 | `asset` for label files (PDF/ZPL/PNG) |
| F10 | `warehouse` (address, geo, `timezone`, `fulfillment_cutoff_time`, `processing_days`, `business_days`, `holidays`, click & collect option, `pickup_ready_minutes`), `inventory.fulfillable_warehouses`, `inventory.pickup_points` |
| F12 | `tax_class.id` on methods; F12 computes shipping tax |
| F13 | Shipping discounts are applied **after** F17 pricing (01 §6.3 step 5) — F17 never applies discounts |
| F24 | `integration_connection` (carrier credentials), carrier adapters implementing the **Carrier Adapter Contract** (§9.8), geocoder (address → lat/lng), connector logs |

### 2.2 Consumed by

| Module | What it uses from F17 |
|---|---|
| F15 | `delivery.list_options(checkout)`, `delivery.quote(option)`, `delivery.validate_selection`, pickup point search, free-shipping progress, promised delivery estimate snapshot into `checkout_delivery` |
| F18 | Draft order / order edit delivery options (same algorithm with `order.filter_shipping_methods`), label purchase from fulfillment, return labels, tracking → `fulfillment.mark_shipped/mark_delivered`, estimated delivery on order |
| F10 | `F17.zones_covering(channel_id, address)`; `F17.estimate_transfer_arrival(from_wh, to_wh)` |
| F11 / F13 | `shipping.free_shipping_threshold` for nudges & promotion hints |
| F16 | `shipping_method.allows_cash_on_delivery` (COD payment method availability) |
| F19 | Tracking events (`shipment.*`) for "out for delivery", "ready for pickup", "delivered" notifications |
| F22 | Shipping cost vs. charged reports, carrier performance (transit time) |
| F25 | Home widget "Delivery exceptions" |

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Shipping zone** | Named geographic area (countries, optionally narrowed to subdivisions and/or postal patterns) assigned to channels and warehouses. Contains shipping methods. |
| **Default zone** | `is_default = true`: covers every country of an assigned channel that is **not** covered by any other zone of that channel ("Rest of world"). At most one default zone per channel. |
| **Coverage specificity** | 3 = postal patterns, 2 = subdivision list, 1 = whole country, 0 = default zone. Used to resolve overlapping zones (§8.1). |
| **Shipping method** | Delivery option inside a zone: how it is fulfilled (`fulfillment_type`), how it is priced (`rate_type`), limits, estimates, carrier service. |
| **Channel listing** | Per-channel price & thresholds of a method (`shipping_method_channel_listing`); a method is offered in a channel only if a listing exists. |
| **Rate tier** | Row of a tier table: range on weight / order value / item count (and destination for table rates) → price. |
| **Postal rule** | Include/exclude pattern on the destination postal code, per method. |
| **Excluded product** | Product whose presence in the cart hides the method. |
| **Shippable lines** | Cart lines with `is_shipping_required = true` (physical goods). If none, the checkout needs no delivery. |
| **Actual weight** | Σ effective variant weight × quantity of shippable lines (+ package tare when packing is computed). |
| **Volumetric (dimensional) weight** | `L × W × H (cm) / divisor` kg (divisor default 5 000 cm³/kg; carrier-specific). |
| **Billable weight** | `max(actual, volumetric)` when the method/carrier uses dimensional weight, else actual. |
| **Package / box template** | `shipping_package`: inner/outer dimensions, tare weight, max weight; used for packing estimates and labels. |
| **Carrier account** | Merchant's account with a carrier/aggregator (credentials in F24 connection) + enabled services. |
| **Carrier service** | Product of a carrier (e.g. `inpost_locker_standard`, `dhl_parcel_connect`, `ups_ground`). |
| **Carrier adapter** | F24 connector implementing the Carrier Adapter Contract (§9.8): rates, labels, void, returns, tracking, pickup points. |
| **Delivery option** | One selectable result returned to F15: a shipping method (ship-to-address / local delivery / pickup point network), a click & collect warehouse, or an external app method. |
| **Pickup point** | Third-party parcel locker / shop / post office where the shopper collects the parcel (InPost Paczkomat, DHL POP, DPD Pickup, Orlen Paczka). Distinct from **collection point** (merchant warehouse, F10 click & collect). |
| **Promised delivery date** | Range `[min_date, max_date]` computed from processing + transit business days; snapshotted to checkout delivery and order. |
| **Label** | Purchased shipping document for one shipment (1..n parcels) with tracking number(s). |
| **Normalized tracking status** | `label_created`, `in_transit`, `out_for_delivery`, `available_for_pickup`, `delivered`, `exception`, `returned`, `cancelled`. |

---

## 4. User stories

### 4.1 Merchant admin / ops
- US-F17-01 I create a zone "Poland" (PL) and "EU" (DE, AT, FR, …) and a default "Rest of world" zone, assign them to channels, and link the warehouses that ship there.
- US-F17-02 I add "InPost Paczkomat 24/7" (pickup point method) at 13.99 zł, free above 199 zł, max parcel size C, phone required.
- US-F17-03 I add "DHL Kurier" weight-based: 0–5 kg 16.99 zł, 5–10 kg 21.99 zł, 10–31.5 kg 29.99 zł.
- US-F17-04 I add "UPS Standard" carrier-calculated with +10 % markup rounded up to .99 and fallback 49 zł if the UPS API fails.
- US-F17-05 I exclude islands' postal codes (e.g. `84-150..84-150` Hel) from "Kurier 24h" and exclude oversized products from parcel lockers.
- US-F17-06 I set local delivery for Warsaw within 15 km from Warsaw DC at 19 zł.
- US-F17-07 I define box templates and see estimated package count & billable weight for a cart.
- US-F17-08 From an order's fulfillment I buy a DHL label for 2 parcels, print ZPL on my thermal printer, and the tracking number is attached automatically.
- US-F17-09 I void a mistakenly purchased label and see the cost refunded status.
- US-F17-10 I see a tracking timeline and an "exceptions" list (failed delivery, returned to sender).

### 4.2 Marketer
- US-F17-11 I show "You're 23 zł away from free shipping" in cart using the threshold API.

### 4.3 Support agent
- US-F17-12 I look up where a parcel is and when it was delivered, including the locker it was delivered to.
- US-F17-13 I create a return label (InPost return code) for a customer's approved return.

### 4.4 Developer / integrator
- US-F17-14 My app returns custom delivery methods (e.g., same-day courier) via the `shipping.list_methods_for_checkout` sync webhook.
- US-F17-15 I implement a carrier adapter for a new regional carrier using the Carrier Adapter Contract.
- US-F17-16 I receive `shipment.delivered` webhooks to trigger review requests in my CRM.

### 4.5 Shopper
- US-F17-17 After entering my address I see delivery options with prices and "Delivered Thu, 5 Dec – Fri, 6 Dec".
- US-F17-18 I choose "InPost Paczkomat", search lockers near my address or on a map, and pick one.
- US-F17-19 I choose "Collect in store" and see which stores are available and ready time.
- US-F17-20 On my order page I see live tracking status.

### 4.6 AI agent via MCP
- US-F17-21 "Why is DHL not offered for this checkout?" → `delivery_explain_options` lists each method and the rule that excluded it.
- US-F17-22 "Raise all InPost prices in PL by 1 zł" → `shipping_method_bulk_update_listings`.
- US-F17-23 "Buy labels for all unfulfilled-but-packed orders shipping with InPost" → `shipment_label_bulk_purchase` (dry-run cost first).

---

## 5. Data model

All tables environment-scoped (01 T-1). "＋ standard columns" per 01 §4.

### 5.1 `shipping_zone` (prefix `shz`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| name | text | N | | 1–200; unique `(environment_id, lower(name))` | e.g. "Poland", "EU", "Rest of world" |
| description | text | Y | | ≤ 1 000 | Internal |
| is_default | boolean | N | false | | Catch-all zone (§3); has no `shipping_zone_country` rows |
| is_active | boolean | N | true | | Inactive zones are ignored everywhere |
| external_reference | text | Y | | unique per env when not null | |
| ＋ standard columns | | | | | |

Indexes: `ux_shz_name (environment_id, lower(name))`; `ux_shz_extref`; `ix_shz_default (environment_id) WHERE is_default`.

### 5.2 `shipping_zone_country`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| shipping_zone_id | uuid | N | | FK → shipping_zone.id ON DELETE CASCADE | |
| country | char(2) | N | | FK → country.code; unique `(shipping_zone_id, country)` | |
| subdivision_codes | text[] | N | `{}` | each ∈ `country_subdivision` of `country`; ≤ 200 | Empty = whole country |
| postal_include | text[] | N | `{}` | each a valid postal pattern (§8.2); ≤ 500 | Non-empty = zone covers only matching postal codes |
| postal_exclude | text[] | N | `{}` | ≤ 500 | Matching postal codes are not covered |
| created_at / updated_at | timestamptz | N | now() | | |

Derived `specificity` = `postal_include ≠ {}` ? 3 : `subdivision_codes ≠ {}` ? 2 : 1. Index `(environment_id, country)`.

### 5.3 `shipping_zone_warehouse`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| environment_id | uuid | N | | | |
| shipping_zone_id | uuid | N | | PK part; FK → shipping_zone.id ON DELETE CASCADE | |
| warehouse_id | uuid | N | | PK part; FK → warehouse.id ON DELETE CASCADE | Warehouses that can ship to this zone |
| created_at | timestamptz | N | now() | | |

Index `(environment_id, warehouse_id)`.

### 5.4 `shipping_zone_channel`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| environment_id | uuid | N | | | |
| shipping_zone_id | uuid | N | | PK part; FK → shipping_zone.id ON DELETE CASCADE | |
| channel_id | uuid | N | | PK part; FK → channel.id ON DELETE CASCADE | |
| created_at | timestamptz | N | now() | | |

Index `(environment_id, channel_id)`. Constraint (service-level): at most one `is_default` zone per channel (`DEFAULT_ZONE_CONFLICT`).

### 5.5 `shipping_method` (prefix `shm`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| shipping_zone_id | uuid | N | | FK → shipping_zone.id ON DELETE CASCADE | |
| name | text [T] | N | | 1–200 | Shopper-facing name |
| internal_name | text | Y | | ≤ 200 | Dashboard name if different |
| description | jsonb [T] | Y | | rich text (01 §5), ≤ 20 blocks | Shopper-facing details |
| fulfillment_type | text enum(`ship_to_address`,`pickup_point`,`local_delivery`) | N | `ship_to_address` | | |
| rate_type | text enum(`flat`,`price_based`,`weight_based`,`per_item`,`table`,`free`,`carrier_calculated`,`external_app`) | N | `flat` | | §8.5 |
| carrier_account_id | uuid | Y | | FK → carrier_account.id ON DELETE SET NULL | Required for `carrier_calculated` and for `pickup_point` (provider) |
| carrier_service_code | text | Y | | ≤ 100; must exist in carrier_account.services when set | Used for rates and default label service |
| pickup_point_provider | text enum(`inpost`,`dhl_pop`,`dpd_pickup`,`orlen_paczka`,`poczta_polska`,`ups_access_point`,`gls_parcelshop`,`other`) | Y | | required iff fulfillment_type = `pickup_point` | |
| pickup_point_types | text[] | N | `{}` | ⊆ {locker, shop, post_office, depot}; empty = all | |
| external_app_id | uuid | Y | | FK → app.id; required iff rate_type = `external_app` | App providing dynamic methods |
| min_weight_grams | numeric(12,3) | Y | | ≥ 0 | Billable weight lower bound (inclusive) |
| max_weight_grams | numeric(12,3) | Y | | > min | Upper bound (inclusive) |
| max_parcel_length_mm | numeric(10,2) | Y | | > 0 | Largest single-parcel dimension limits (lockers) — longest side |
| max_parcel_width_mm | numeric(10,2) | Y | | > 0 | Middle side |
| max_parcel_height_mm | numeric(10,2) | Y | | > 0 | Shortest side |
| max_parcels | smallint | Y | | 1–50 | Max parcels per shipment (lockers: 1 per selection in v1) |
| use_dimensional_weight | boolean | N | false | | Billable weight = max(actual, volumetric) |
| dim_divisor | integer | Y | | 1 000–10 000 | cm³/kg; NULL ⇒ carrier_account.dim_divisor ⇒ 5 000 |
| processing_days_override | smallint | Y | | 0–30 | Overrides warehouse processing days |
| cutoff_time_override | time | Y | | | Overrides warehouse cutoff (warehouse tz) |
| transit_days_min | smallint | Y | | 0–60 | Business days |
| transit_days_max | smallint | Y | | ≥ min, ≤ 90 | |
| delivery_weekdays | smallint[] | N | `{1,2,3,4,5}` | ISO weekdays, non-empty | Days the carrier delivers |
| use_carrier_estimate | boolean | N | false | | For carrier_calculated: prefer adapter's transit estimate |
| tax_class_id | uuid | Y | | FK → tax_class.id (registry §3) | NULL ⇒ F12 default shipping tax behaviour |
| requires_phone | boolean | N | false | | Checkout must have phone in shipping address (InPost SMS) |
| allows_cash_on_delivery | boolean | N | false | | F16 offers COD only when selected method allows it |
| is_active | boolean | N | true | | |
| sort | integer | N | 0 | | Order within zone (tie-breaker after price) |
| rate_config | jsonb | N | `'{}'` | schema §5.5.1 | Rate-type-specific settings |
| local_delivery_config | jsonb | Y | | schema §5.5.2; required iff fulfillment_type = `local_delivery` | |
| label_defaults | jsonb | N | `'{}'` | `{package_id?, label_format?, insurance: bool, signature_required: bool}` | Prefill for label purchase |
| external_reference | text | Y | | unique per env when not null | |
| ＋ standard columns | | | | | |

Indexes: `ix_shm_zone (environment_id, shipping_zone_id, sort)`; `ix_shm_carrier (environment_id, carrier_account_id)`; `ix_shm_app (environment_id, external_app_id) WHERE rate_type = 'external_app'`.

#### 5.5.1 `rate_config` JSON schema (per rate type)

```json
// carrier_calculated
{
  "markup_percent": "10.00",            // 0–500, applied to carrier amount
  "markup_fixed": "0.00",               // in channel currency, added per shipment (from listing.handling_fee if set)
  "rounding": "up_to_99",               // none | up_to_whole | up_to_99 | up_to_49_99 | nearest_whole | nearest_0_10
  "cache_ttl_seconds": 600,             // 0–86400; quote cache keyed by request hash
  "timeout_ms": 4000,                   // ≤ 8000 (checkout latency budget)
  "on_failure": "fallback_price",       // fallback_price | hide_method
  "rate_currency_mismatch": "convert",  // convert (F05 exchange_rate) | hide_method
  "package_strategy": "pack"            // pack (§8.7) | single_default_package | per_item
}
// table
{ "dimension": "weight", "destination_granularity": "postal" }     // weight | price | quantity ; country | subdivision | postal
// per_item
{ "count_mode": "units" }              // units (Σ qty) | lines (distinct lines)
// price_based / weight_based / free / flat
{}
// external_app
{ "cache_ttl_seconds": 300 }            // fallback cache of last successful response per checkout hash
```

#### 5.5.2 `local_delivery_config` JSON schema

```json
{
  "origin_warehouse_id": "wh_…",          // required; must have latitude/longitude when mode = radius
  "mode": "radius",                       // radius | postal_list
  "radius_km": "15.0",                    // 0.5–200 (mode = radius)
  "postal_codes": ["00-*", "01-*", "02-0*"],  // patterns (mode = postal_list)
  "same_day_cutoff_time": "12:00",        // optional, warehouse tz; before cutoff → deliver same business day
  "delivery_days_offset": 1,              // business days when after cutoff
  "instructions_note": "Courier calls 30 min before arrival",
  "slots": null                           // reserved for v1.1 (ignored)
}
```

### 5.6 `shipping_method_translation`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| environment_id | uuid | N | | | |
| shipping_method_id | uuid | N | | PK part; FK → shipping_method.id ON DELETE CASCADE | |
| locale | text | N | | PK part; BCP-47 enabled | |
| name | text | Y | | ≤ 200 | |
| description | jsonb | Y | | rich text | |
| translated_by | text enum(`human`,`machine`) | N | `human` | | |
| status | text enum(`draft`,`published`) | N | `published` | | |
| source_hash | text | N | | | |
| updated_at | timestamptz | N | now() | | |

### 5.7 `shipping_method_channel_listing`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| shipping_method_id | uuid | N | | FK → shipping_method.id ON DELETE CASCADE; unique `(shipping_method_id, channel_id)` | |
| channel_id | uuid | N | | FK → channel.id ON DELETE CASCADE; zone must be assigned to channel (`ZONE_NOT_IN_CHANNEL`) | |
| currency | char(3) | N | | = channel.currency_code | |
| price_amount | numeric(19,4) | Y | | ≥ 0; required for `flat`, `per_item` (first item); unused for tiered/carrier/free/external | Entered basis per channel tax config (gross or net, 01 §6.2) |
| additional_item_amount | numeric(19,4) | Y | | ≥ 0; `per_item` only | Price for each additional unit/line |
| min_order_value_amount | numeric(19,4) | Y | | ≥ 0 | Method shown only if subtotal ≥ min (inclusive) |
| max_order_value_amount | numeric(19,4) | Y | | > min | Shown only if subtotal ≤ max (inclusive) |
| free_above_amount | numeric(19,4) | Y | | ≥ 0 | If subtotal ≥ this ⇒ price 0 (any rate type) |
| handling_fee_amount | numeric(19,4) | Y | | ≥ 0 | Added to computed rate (all types except `free`) before free-above check |
| fallback_price_amount | numeric(19,4) | Y | | ≥ 0; required when `on_failure = fallback_price` for carrier_calculated | Used when live rate unavailable |
| is_enabled | boolean | N | true | | Temporarily disable in this channel without deleting prices |
| created_at / updated_at | timestamptz | N | now() | | |
| updated_by | actor_ref | Y | | | |

Indexes: `ux_smcl (shipping_method_id, channel_id)`; `ix_smcl_channel (environment_id, channel_id)`.
Money columns share `currency`. On channel currency change (F05 `on_currency_changed`): strategy `clear_prices` sets all amounts NULL and `is_enabled = false`; `keep_amounts` keeps numbers; `convert_with_rate` converts and rounds to currency decimals.

### 5.8 `shipping_method_rate_tier`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| shipping_method_id | uuid | N | | FK → shipping_method.id ON DELETE CASCADE | |
| channel_id | uuid | N | | FK → channel.id ON DELETE CASCADE | Tiers are priced per channel |
| basis | text enum(`weight`,`price`,`quantity`) | N | | weight_based ⇒ weight; price_based ⇒ price; table ⇒ rate_config.dimension | |
| min_value | numeric(19,4) | N | 0 | ≥ 0; inclusive | grams / currency amount / units |
| max_value | numeric(19,4) | Y | | > min_value; **exclusive**; NULL = ∞ | |
| destination_country | char(2) | Y | | table only | NULL = any country of zone |
| destination_subdivision | text | Y | | table only; ISO 3166-2 | |
| destination_postal_pattern | text | Y | | table only; postal pattern (§8.2) | |
| price_amount | numeric(19,4) | N | | ≥ 0 | Base price of the tier |
| per_unit_amount | numeric(19,4) | Y | | ≥ 0 | Optional incremental price per `per_unit_size` above `min_value` |
| per_unit_size | numeric(19,4) | Y | | > 0; required with per_unit_amount | e.g. 1000 (g) ⇒ "+2 zł per kg above 10 kg" |
| currency | char(3) | N | | = channel currency | |
| sort | integer | N | 0 | | Evaluation order for equal specificity |
| created_at / updated_at | timestamptz | N | now() | | |

Validation (`TIER_OVERLAP`): within `(method, channel, basis, destination_country, destination_subdivision, destination_postal_pattern)` ranges must not overlap; gaps allowed (values in a gap ⇒ method unavailable). Index `(shipping_method_id, channel_id, basis, min_value)`.

### 5.9 `shipping_method_postal_rule`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| shipping_method_id | uuid | N | | FK → shipping_method.id ON DELETE CASCADE | |
| country | char(2) | Y | | must be covered by zone; NULL = all zone countries | |
| inclusion | text enum(`include`,`exclude`) | N | | | |
| pattern | text | N | | postal pattern (§8.2), ≤ 200 | |
| note | text | Y | | ≤ 200 | e.g. "Hel peninsula" |
| created_at | timestamptz | N | now() | | |

Limit 2 000 rules per method. Index `(shipping_method_id, country)`.

### 5.10 `shipping_method_excluded_product`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| environment_id | uuid | N | | | |
| shipping_method_id | uuid | N | | PK part; FK → shipping_method.id ON DELETE CASCADE | |
| product_id | uuid | N | | PK part; FK → product.id ON DELETE CASCADE | |
| created_at | timestamptz | N | now() | | |
| created_by | actor_ref | Y | | | |

Limit 10 000 per method. Index `(environment_id, product_id)`.

### 5.11 `shipping_package` (prefix `pkg`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| name | text | N | | 1–100; unique per env | "Box S 30×20×10" |
| type | text enum(`box`,`envelope`,`soft_pack`,`tube`,`pallet`) | N | `box` | | |
| inner_length_mm | numeric(10,2) | N | | > 0 | Usable inner dimensions (L ≥ W ≥ H normalized on save) |
| inner_width_mm | numeric(10,2) | N | | > 0 | |
| inner_height_mm | numeric(10,2) | N | | > 0 | |
| outer_length_mm | numeric(10,2) | Y | | ≥ inner | NULL ⇒ inner + 2× wall (5 mm) |
| outer_width_mm | numeric(10,2) | Y | | | |
| outer_height_mm | numeric(10,2) | Y | | | |
| tare_weight_grams | numeric(12,3) | N | 0 | ≥ 0 | Empty package weight |
| max_weight_grams | numeric(12,3) | Y | | > tare | Max gross weight |
| carrier_package_codes | jsonb | N | `'{}'` | `{ "inpost": "B", "dpd": "PACKAGE" }` | Carrier-specific predefined package type |
| is_default | boolean | N | false | | One default per env (used when packing disabled) |
| is_active | boolean | N | true | | |
| sort | integer | N | 0 | | Packing order hint |
| ＋ standard columns | | | | | |

### 5.12 `carrier_account` (prefix `cra`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| name | text | N | | 1–100; unique per env | "InPost – main account" |
| carrier | text | N | | `^[a-z0-9_]{2,40}$`; known keys: `inpost`, `dhl_parcel_pl`, `dhl_express`, `dpd_pl`, `gls`, `ups`, `fedex`, `poczta_polska`, `orlen_paczka`, `usps`, `royal_mail`, `shippo`, `easypost`, `sendcloud`, `furgonetka`, `custom_app` | Adapter key (F24 integration_definition key `carrier.<carrier>`) |
| integration_connection_id | uuid | Y | | FK → integration_connection.id; required unless carrier = `custom_app` | Credentials & connector instance |
| app_id | uuid | Y | | FK → app.id; required iff carrier = `custom_app` | App implementing the adapter via webhooks |
| mode | text enum(`test`,`live`) | N | `test` | Non-production envs forced `test` (01 T-3) | |
| account_number | text | Y | | ≤ 64 | Non-secret customer/account id shown on labels |
| is_active | boolean | N | true | | |
| services | jsonb | N | `'[]'` | schema §5.12.1, ≤ 100 | Enabled services |
| capabilities | jsonb | N | from adapter | `{rates, labels, multi_parcel, void, return_labels, tracking_webhook, tracking_poll, pickup_points, pickup_points_sync, cod, insurance, label_formats: ["pdf","zpl"]}` | Reported by adapter `describe()`; read-only |
| default_label_format | text enum(`pdf`,`zpl`,`png`) | N | `pdf` | ∈ capabilities.label_formats | |
| default_label_size | text enum(`a4`,`a6`,`4x6`) | N | `a6` | | |
| sender_address_source | text enum(`warehouse`,`custom`) | N | `warehouse` | | Ship-from = fulfillment warehouse address, or custom |
| custom_sender_address | jsonb | Y | | Address VO; required iff source = custom | |
| dim_divisor | integer | N | 5000 | 1 000–10 000 | |
| tracking_poll_interval_minutes | integer | N | 120 | 15–1 440 | When webhooks unavailable |
| rate_cache_ttl_seconds | integer | N | 600 | 0–86 400 | Default for methods |
| health_status | text enum(`unknown`,`ok`,`degraded`,`failing`) | N | `unknown` | | |
| last_health_check_at | timestamptz | Y | | | |
| last_error | text | Y | | ≤ 1 000 | Redacted |
| ＋ standard columns | | | | | |

#### 5.12.1 `services` JSON schema

```json
[
  {
    "code": "inpost_locker_standard",
    "name": "Paczkomat 24/7",
    "enabled": true,
    "fulfillment_type": "pickup_point",
    "supports_cod": true,
    "supports_insurance": true,
    "supports_return": true,
    "max_parcel": { "length_mm": 640, "width_mm": 380, "height_mm": 410, "weight_grams": 25000 },
    "package_sizes": [ { "code": "A", "length_mm": 640, "width_mm": 380, "height_mm": 80 },
                       { "code": "B", "length_mm": 640, "width_mm": 380, "height_mm": 190 },
                       { "code": "C", "length_mm": 640, "width_mm": 380, "height_mm": 410 } ],
    "default_package_id": "pkg_…"
  },
  { "code": "inpost_courier_standard", "name": "Kurier InPost", "enabled": true, "fulfillment_type": "ship_to_address",
    "supports_cod": true, "supports_insurance": true, "supports_return": false }
]
```

### 5.13 `shipment_label` (prefix `lbl`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| fulfillment_id | uuid | Y | | FK → order_fulfillment.id (registry fixed FK); NULL only for return labels | |
| order_id | uuid | N | | FK → sales_order.id | |
| return_id | uuid | Y | | FK → order_return.id; required iff is_return | |
| is_return | boolean | N | false | | |
| carrier_account_id | uuid | N | | FK → carrier_account.id | |
| carrier | text | N | | snapshot of carrier key | |
| service_code | text | N | | | |
| service_name | text | N | | snapshot | |
| status | text enum(`pending`,`purchased`,`failed`,`void_requested`,`voided`,`void_failed`) | N | `pending` | | §7.2 |
| tracking_number | text | Y | | ≤ 100 | Master tracking number |
| tracking_url | text | Y | | ≤ 2 000 | Public tracking page |
| parcels | jsonb | N | `'[]'` | schema §5.13.1, 1–50 entries | Per-parcel data |
| label_asset_id | uuid | Y | | FK → asset.id (F09, `kind=document`, private) | Merged label file |
| label_format | text enum(`pdf`,`zpl`,`png`) | N | | | |
| label_size | text enum(`a4`,`a6`,`4x6`) | N | | | |
| additional_document_asset_ids | uuid[] | N | `{}` | | Commercial invoice, return instructions |
| return_code | text | Y | | ≤ 64 | Drop-off code (e.g. InPost return code / QR payload) for paperless returns |
| pickup_point_provider | text | Y | | | When shipped to locker |
| pickup_point_external_id | text | Y | | | Target locker/point id |
| sender_address | jsonb | N | | Address VO snapshot | |
| recipient_address | jsonb | N | | Address VO snapshot (or pickup point address) | |
| recipient_email | citext | Y | | | Required by some carriers (lockers) |
| recipient_phone | text | Y | | E.164 | |
| declared_value_amount | numeric(19,4) | Y | | ≥ 0 | |
| insurance_amount | numeric(19,4) | Y | | ≥ 0 | |
| cod_amount | numeric(19,4) | Y | | ≥ 0 | Cash to collect |
| cost_amount | numeric(19,4) | Y | | ≥ 0 | What the carrier charges the merchant (incl. surcharges) |
| cost_currency | char(3) | Y | | | Carrier billing currency |
| cost_breakdown | jsonb | N | `'[]'` | `[{code, label, amount}]` | Base, fuel, insurance, COD fee… |
| rate_reference | text | Y | | | Carrier quote id used |
| external_shipment_id | text | Y | | ≤ 200; unique `(environment_id, carrier_account_id, external_shipment_id)` | Carrier-side id |
| idempotency_key | text | N | | ≤ 255; unique per env | Prevents double purchase |
| purchased_at | timestamptz | Y | | | |
| voided_at | timestamptz | Y | | | |
| void_refund_status | text enum(`not_applicable`,`pending`,`refunded`,`rejected`) | N | `not_applicable` | | Carrier credit for voided label |
| error_code | text | Y | | | Normalized adapter error |
| error_message | text | Y | | ≤ 2 000 | |
| tracking_status | text enum (normalized, §8.11) | Y | | | Latest normalized status |
| tracking_status_at | timestamptz | Y | | | |
| estimated_delivery_on | date | Y | | | From carrier tracking |
| delivered_at | timestamptz | Y | | | |
| tracking_stopped_at | timestamptz | Y | | | Polling stopped (terminal or 60 days) |
| next_poll_at | timestamptz | Y | | | Poll scheduler |
| ＋ standard columns | | | | | |

Indexes: `ix_lbl_fulfillment (environment_id, fulfillment_id)`; `ix_lbl_order (environment_id, order_id)`; `ix_lbl_return (environment_id, return_id) WHERE return_id IS NOT NULL`; `ux_lbl_tracking (environment_id, carrier, tracking_number) WHERE tracking_number IS NOT NULL AND status IN ('purchased','void_requested','void_failed')`; `ix_lbl_poll (next_poll_at) WHERE tracking_stopped_at IS NULL AND status = 'purchased'`; `ix_lbl_status (environment_id, status, created_at DESC)`.

#### 5.13.1 `parcels` JSON schema

```json
[
  {
    "index": 1,
    "tracking_number": "6200123456789012345678",
    "package_id": "pkg_…",
    "carrier_package_code": "B",
    "length_mm": 380, "width_mm": 300, "height_mm": 150,
    "weight_grams": 2350,
    "billable_weight_grams": 3420,
    "reference": "#1042-1/1",
    "items": [ { "order_line_id": "orl_…", "quantity": 2 } ],
    "label_page": 1
  }
]
```

### 5.14 `shipment_tracking_event`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| shipment_label_id | uuid | Y | | FK → shipment_label.id | NULL for manual tracking numbers without label |
| fulfillment_id | uuid | Y | | FK → order_fulfillment.id | |
| return_id | uuid | Y | | FK → order_return.id | |
| order_id | uuid | N | | FK → sales_order.id | |
| carrier | text | N | | | |
| tracking_number | text | N | | | Parcel tracking number the event refers to |
| status | text enum(`label_created`,`in_transit`,`out_for_delivery`,`available_for_pickup`,`delivered`,`exception`,`returned`,`cancelled`) | N | | | Normalized |
| exception_reason | text enum(`address_issue`,`recipient_unavailable`,`refused`,`damaged`,`lost`,`customs_hold`,`weather_delay`,`pickup_expired`,`other`) | Y | | only when status = exception | |
| raw_status_code | text | Y | | ≤ 100 | Carrier code |
| raw_status_text | text | Y | | ≤ 500 | |
| description | text | Y | | ≤ 1 000 | Human text (carrier language) |
| location | jsonb | Y | | `{city, postal_code, country, facility, latitude, longitude}` | |
| occurred_at | timestamptz | N | | | Carrier event time |
| received_at | timestamptz | N | now() | | |
| source | text enum(`webhook`,`poll`,`manual`,`app`) | N | | | |
| dedupe_hash | text | N | | unique `(environment_id, dedupe_hash)` | sha256(carrier, tracking_number, raw_status_code, occurred_at) |
| is_latest | boolean | N | false | | Maintained flag for quick reads |
| created_by | actor_ref | Y | | | Manual events |

Indexes: `(environment_id, shipment_label_id, occurred_at)`, `(environment_id, fulfillment_id, occurred_at)`, `(environment_id, carrier, tracking_number)`, `(environment_id, status, occurred_at DESC) WHERE status = 'exception'`. Retention 2 years (then summarized on label).

### 5.15 `pickup_point`

Purpose: cached directory of third-party pickup points for search & validation. Natural API key: `"<provider>:<external_id>"` (e.g. `inpost:WAW23M`).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| provider | text enum (same as `shipping_method.pickup_point_provider`) | N | | | |
| carrier_account_id | uuid | Y | | FK → carrier_account.id ON DELETE SET NULL | Account used to sync |
| external_id | text | N | | ≤ 64; unique `(environment_id, provider, external_id)` | |
| name | text | N | | ≤ 200 | |
| type | text enum(`locker`,`shop`,`post_office`,`depot`) | N | | | |
| address | jsonb | N | | Address VO | |
| country | char(2) | N | | generated | |
| postal_code | text | Y | | generated, normalized | |
| city | text | Y | | generated | |
| latitude | numeric(9,6) | N | | | |
| longitude | numeric(9,6) | N | | | |
| location_description | text | Y | | ≤ 500 | "Next to Biedronka entrance" |
| opening_hours | jsonb | Y | | same schema as F10 warehouse opening_hours | |
| is_24_7 | boolean | N | false | | |
| services | jsonb | N | `'{}'` | `{cod: bool, parcel_send: bool, parcel_collect: bool, returns: bool, accessible: bool}` | |
| max_parcel | jsonb | Y | | `{length_mm, width_mm, height_mm, weight_grams}` | |
| status | text enum(`active`,`temporarily_unavailable`,`removed`) | N | `active` | | |
| last_seen_at | timestamptz | N | now() | | Last sync that contained it |
| updated_at | timestamptz | N | now() | | |

Indexes: `ux_pp (environment_id, provider, external_id)`; `ix_pp_geo (environment_id, provider, country, latitude, longitude) WHERE status = 'active'` (plus optional GiST/geohash index `geohash6` generated column for bounding-box search); `ix_pp_postal (environment_id, provider, country, postal_code)`.

### 5.16 Columns owned by other modules that F17 relies on (assumptions — owners must honor)

| Table.column | Owner | Expectation |
|---|---|---|
| `checkout_delivery.delivery_type` | F15 | enum(`shipping`,`collection_point`,`pickup_point`,`local_delivery`,`external`) |
| `checkout_delivery.shipping_method_id`, `pickup_warehouse_id` | F15 | registry fixed FKs |
| `checkout_delivery.external_method_id` (text), `external_app_id` | F15 | for `external_app` options (`app:<app_id>:<external_id>`) |
| `checkout_delivery.pickup_point_provider`, `pickup_point_external_id`, `pickup_point_snapshot jsonb` | F15 | selected locker (name, address, lat/lng, hours) |
| `checkout_delivery.price_amount`, `currency`, `tax_class_id`, `estimate jsonb {min_date, max_date, processing_days, transit_days_min, transit_days_max, ship_by_date, source_warehouse_id}`, `quote_reference`, `quote_expires_at` | F15 | snapshot of F17 option |
| `sales_order.delivery` snapshot (same structure) | F18 | promised delivery shown on order |
| `order_fulfillment.tracking_number`, `tracking_url`, `carrier`, `status`, `shipped_at`, `delivered_at` + ops `fulfillment.mark_shipped`, `fulfillment.mark_delivered`, `fulfillment.set_tracking` | F18 | F17 calls these |
| `product_variant.weight_grams/length_mm/width_mm/height_mm/is_shipping_required` | F07 | effective values via F07 helpers |
| `warehouse` calendar columns | F10 | as defined in F10 §5.1 |

### 5.17 Entity-relationship diagram

```mermaid
erDiagram
    shipping_zone ||--o{ shipping_zone_country : "covers"
    shipping_zone ||--o{ shipping_zone_warehouse : "ships from"
    warehouse ||--o{ shipping_zone_warehouse : "serves"
    shipping_zone ||--o{ shipping_zone_channel : "available in"
    channel ||--o{ shipping_zone_channel : "uses"
    shipping_zone ||--o{ shipping_method : "contains"
    shipping_method ||--o{ shipping_method_translation : "translations"
    shipping_method ||--o{ shipping_method_channel_listing : "priced per channel"
    channel ||--o{ shipping_method_channel_listing : ""
    shipping_method ||--o{ shipping_method_rate_tier : "tiers"
    shipping_method ||--o{ shipping_method_postal_rule : "postal rules"
    shipping_method ||--o{ shipping_method_excluded_product : "excludes"
    product ||--o{ shipping_method_excluded_product : ""
    carrier_account ||--o{ shipping_method : "rates/service"
    integration_connection ||--o| carrier_account : "credentials (F24)"
    tax_class ||--o{ shipping_method : "tax"
    order_fulfillment ||--o{ shipment_label : "labels"
    order_return ||--o{ shipment_label : "return labels"
    carrier_account ||--o{ shipment_label : "purchased via"
    shipment_label ||--o{ shipment_tracking_event : "tracking"
    order_fulfillment ||--o{ shipment_tracking_event : ""
    carrier_account ||--o{ pickup_point : "synced by"
    shipping_package ||--o{ shipment_label : "parcels (json)"
```


---

## 6. Business rules & invariants

### 6.1 Zones
- **BR-F17-01** Zone name unique per environment. A zone has ≥ 1 country row unless `is_default`. A default zone has **no** country rows.
- **BR-F17-02** At most one default zone per channel (`DEFAULT_ZONE_CONFLICT`); the default zone covers every country in `channel_country` of that channel not covered by any other active zone of that channel.
- **BR-F17-03** Countries in a zone should be within the channel's countries; assigning a zone to a channel where none of its countries are in `channel_country` returns warning `ZONE_COUNTRIES_NOT_IN_CHANNEL` (not an error — channel countries may be added later); methods for such countries are never offered (checkout addresses are restricted to channel countries by F15).
- **BR-F17-04** **Overlap rule:** within one channel, two active non-default zones may both cover a country only if their coverage **specificity differs** (e.g. "Poland" whole country (1) + "Warsaw postal" (3)). Same-specificity overlap is rejected at assignment/save time with `ZONE_OVERLAP {country, other_zone_id, specificity}` when: both specificity 1; or both specificity 2 with intersecting subdivision lists; or both specificity 3 with any identical pattern string (pattern intersection beyond identity is not computed — documented limitation; runtime resolution below still deterministic).
- **BR-F17-05** **Runtime resolution:** for a destination the matching zones of the channel are those whose country row matches (§8.1); only zones with the **highest matching specificity** are used; if several remain (possible for specificity 3 non-identical overlapping patterns), the union of their methods is offered (dedupe by method id). The default zone is used only if no other zone matches.
- **BR-F17-06** `postal_exclude` on a zone country removes coverage for matching codes; a destination excluded from all zones and with no default zone ⇒ no delivery options ⇒ F15 problem `NOT_DELIVERABLE`.
- **BR-F17-07** Postal matching requires the destination postal code (for countries with postal codes per F05 `country.postal_code_regex`); if missing, zones/methods with postal rules are **not** matched (specificity-3 zones skipped, method include-rules fail, exclude-rules pass).
- **BR-F17-08** Zone warehouses: a zone with no warehouses can still offer methods, but F10 availability for destinations in that zone is 0 for tracked items (no warehouse can ship) — dashboard warning "No warehouse ships to this zone".
- **BR-F17-09** Deleting a zone deletes its methods (cascade) — blocked (`DEPENDENCY`) if any **active** checkout (F15) has a selected method of the zone; orders keep snapshots so they never block.

### 6.2 Methods & listings
- **BR-F17-10** A method is offered in a channel only if: method `is_active`, zone active and assigned to channel, listing exists with `is_enabled = true`, and rate type prerequisites are met (`flat`/`per_item` listing price present; tiers exist for the channel for tiered types; carrier account active for carrier-calculated; app installed & active for external).
- **BR-F17-11** `fulfillment_type = pickup_point` requires `pickup_point_provider`, `requires_phone` defaults true for `inpost`/`orlen_paczka`, and `max_parcels = 1` (v1).
- **BR-F17-12** `fulfillment_type = local_delivery` requires `local_delivery_config.origin_warehouse_id` referencing a warehouse attached to the zone; mode `radius` requires warehouse lat/lng (`WAREHOUSE_NOT_GEOCODED`).
- **BR-F17-13** `rate_type = free` ignores price columns; `min_order_value_amount` acts as the free threshold. `free_above_amount` on any rate type sets price to 0 when subtotal ≥ threshold. Free shipping from F13 promotions/vouchers is applied by F15 after F17 (01 §6.3 step 5) and is **not** reflected in F17 option prices (F15 shows both original and discounted).
- **BR-F17-14** `min/max_order_value` and `free_above` compare against the **subtotal after line and order discounts, before shipping, before tenders, in the channel's entered price basis** (gross if `prices_entered_with_tax`, else net) — 01 §6.3. Gift-card lines (`product_type.kind = gift_card`) are excluded from the subtotal for threshold purposes (configurable later; v1 fixed).
- **BR-F17-15** Weight limits compare against **billable weight** of shippable lines (incl. packaging tare when the method uses packing).
- **BR-F17-16** Excluded products: method hidden if **any** shippable line's product is excluded. Bundle parent lines are evaluated via their component lines.
- **BR-F17-17** Postal rules: if the method has ≥ 1 `include` rule for the destination country (or country NULL), the postal code must match at least one include; if it matches any `exclude`, the method is hidden. Excludes win.
- **BR-F17-18** `requires_phone`: method still listed without phone but selection validation fails with `PHONE_REQUIRED` (F15 asks for phone).
- **BR-F17-19** Parcel size limits (lockers): the packing result (§8.7) must yield ≤ `max_parcels` parcels each fitting `max_parcel_*` (dimension check on sorted sides) and weight ≤ `max_weight_grams`; unknown dimensions on any line ⇒ check by weight only and mark `dimensions_unknown = true` in the explanation (method allowed).
- **BR-F17-20** Price rounding: final method price rounded to currency minor unit ROUND_HALF_UP (01 §6.1) after markup/handling; carrier `rounding` policies applied before free-above check.
- **BR-F17-21** Tax: F17 returns price in the channel's entered basis + `tax_class_id`; F12 extracts/adds tax. F17 never computes tax.
- **BR-F17-22** Changing method prices never changes existing orders; active checkouts re-quote on next recalculation (F15 `prices_expire_at`).

### 6.3 Carrier-calculated & external
- **BR-F17-23** Live rate calls happen at most once per (method, request hash) within `cache_ttl_seconds`; request hash covers destination (country, postal, city), origin warehouse, parcels (dims/weights), declared value, service code, currency.
- **BR-F17-24** Timeout/failure: `on_failure = fallback_price` ⇒ option offered with `fallback_price_amount` (+ handling) and flag `is_estimated_price = true`; `hide_method` ⇒ omitted with explanation `CARRIER_UNAVAILABLE`. Circuit breaker per carrier_account: 5 consecutive failures ⇒ open 60 s (skip calls, use fallback) and `carrier_account.health_status = degraded`.
- **BR-F17-25** Rate currency ≠ channel currency ⇒ convert using F05 `exchange_rate` at quote time (`rate_currency_mismatch = convert`) else hide.
- **BR-F17-26** External app methods: app returns options via sync webhook; F17 validates each (id ≤ 100 chars, name ≤ 200, amount ≥ 0 in channel currency, optional `maximum_delivery_days`, `minimum_delivery_days`, `metadata`, `tax_class_id` must exist). Invalid entries dropped with log. Timeout default 5 s (max 10 s, inside the 01 §9.2 20 s cap); fail-open: on error use cached response for the same checkout hash ≤ `cache_ttl_seconds`, else omit app methods.
- **BR-F17-27** Filter webhook `checkout.filter_shipping_methods` may only **remove** options (returns `excluded_methods: [{id, reason}]`); failure ⇒ fail-open (no filtering) with log + `developer_logs` entry.

### 6.4 Pickup points & click & collect
- **BR-F17-28** Pickup point selection is mandatory for `pickup_point` methods before checkout completion (`PICKUP_POINT_REQUIRED`); the point must be `active`, belong to the method's provider and allowed types, be in a country covered by the method's zone, and accept the packed parcel size (`PICKUP_POINT_INCOMPATIBLE`).
- **BR-F17-29** Pickup-point search uses the cache; providers with `pickup_points_sync` are synced nightly (full) + every 2 h (delta if supported); providers without sync capability use live search through the adapter with results upserted into the cache (TTL 24 h).
- **BR-F17-30** Click & collect options come from F10 `inventory.pickup_points` (warehouses); they are offered when the channel has ≥ 1 C&C warehouse and the cart has shippable lines; price 0 (v1; a "pickup fee" can be modelled by a method in a future version), `delivery_type = collection_point`. Collection points do not depend on shipping zones; they are restricted to the channel's countries.
- **BR-F17-31** Local delivery availability: destination must geocode within `radius_km` of origin warehouse (haversine) — geocoding via F24 geocoder with 30-day cache per normalized address; if geocoding fails ⇒ method hidden (`GEOCODE_FAILED`). `postal_list` mode needs no geocoding.

### 6.5 Estimates
- **BR-F17-32** Promised delivery range computed per §8.9; `processing` uses the **source warehouse** calendar (the first warehouse in F10 fulfillable set able to ship all lines; if split, the slowest source). Transit counts carrier delivery weekdays, skipping holidays of the source warehouse's calendar for v1 (destination-country holidays deferred — Open question).
- **BR-F17-33** Methods without transit data return `estimate = null` (shopper sees no date).
- **BR-F17-34** The estimate is snapshotted at checkout completion into the order (F18) and never recalculated automatically; carrier `estimated_delivery_on` from tracking is stored separately on the label.

### 6.6 Labels
- **BR-F17-35** Labels can be purchased for fulfillments in F18 status `pending`, `fulfilled` (not yet shipped) or `shipped` (additional parcel); not for `cancelled`. Requires carrier account active with `labels` capability, `shipping:labels` permission.
- **BR-F17-36** Purchase is idempotent by `idempotency_key` (client-supplied or `fulfillment_id + attempt`); a second purchase for the same fulfillment while one is `purchased` requires `allow_additional = true` (multi-label case) — otherwise `LABEL_ALREADY_EXISTS`.
- **BR-F17-37** On success: label asset stored (F09 private asset), tracking number(s) written to F18 fulfillment via `fulfillment.set_tracking` (master number, url, carrier), order event `label_purchased` (F18), `shipment.label.purchased`. If F18 setting `mark_shipped_on_label_purchase` (channel_order_settings) is true, fulfillment → `shipped`.
- **BR-F17-38** Void: allowed while label `purchased` and tracking status ∈ {null, `label_created`} and carrier supports void; within carrier void window (adapter-reported); result `voided` (+ `void_refund_status`) or `void_failed`. Voiding clears tracking from the fulfillment if it was set from this label.
- **BR-F17-39** Return labels: created from F18 approved returns (`return_id`), sender = customer (order shipping address or return form address), recipient = return warehouse address (F18 `order_return.return_warehouse_id`). Paperless returns store `return_code` (QR payload). Cost recorded; F18 may deduct from refund per return policy.
- **BR-F17-40** Label files are private assets; download via signed URL (15 min) requiring `orders:read`; never exposed to storefront except return labels for the customer's own return (`return.get_label` storefront op).

### 6.7 Tracking
- **BR-F17-41** Tracking events are deduped by `dedupe_hash`; out-of-order events are stored but the label's `tracking_status` is updated only if `occurred_at ≥ tracking_status_at` **or** the new status has higher precedence among terminal statuses (`delivered` > `returned` > `exception`).
- **BR-F17-42** Normalized transitions drive F18: first `in_transit` (or `out_for_delivery`/`available_for_pickup`/`delivered`) on a fulfillment in `fulfilled` ⇒ `fulfillment.mark_shipped(source=carrier)`; `delivered` ⇒ `fulfillment.mark_delivered(delivered_at = occurred_at)`; `returned` ⇒ order event `shipment_returned_to_sender` (F18 decides return processing). For return labels: `in_transit` ⇒ F18 `return.mark_in_transit`; `delivered` ⇒ `return.mark_arrived` (awaiting receiving).
- **BR-F17-43** Polling stops when status is terminal (`delivered`, `returned`, `cancelled`) or 60 days after `purchased_at`; exceptions keep polling.
- **BR-F17-44** Manual tracking numbers entered in F18 (without label) are tracked by polling if the fulfillment's `carrier` matches an active carrier account with `tracking_poll` capability (`track_manual_numbers` account setting default true).

---

## 7. State machines

### 7.1 Delivery option selection (in F15 checkout; F17 validation view)

```mermaid
stateDiagram-v2
    [*] --> no_address
    no_address --> options_listed : shipping address set (or C&C chosen)
    options_listed --> selected : select option (+ pickup point if required)
    selected --> options_listed : address/cart change invalidates option
    selected --> selected : re-quote (price/estimate refreshed)
    selected --> [*] : checkout completed (snapshot)
```

### 7.2 Shipment label

```mermaid
stateDiagram-v2
    [*] --> pending : purchase requested
    pending --> purchased : adapter success
    pending --> failed : adapter error
    failed --> pending : retry (same idempotency key + attempt)
    purchased --> void_requested : void
    void_requested --> voided : carrier confirms
    void_requested --> void_failed : carrier rejects / window passed
    void_failed --> void_requested : retry void
    voided --> [*]
    purchased --> [*]
```

| Transition | Trigger | Guards | Effects / events |
|---|---|---|---|
| → pending | `shipment_label.purchase` | BR-F17-35/36 | row inserted, adapter call (async job if `async = true`) |
| pending → purchased | adapter success | — | asset stored, tracking set on fulfillment, `shipment.label.purchased` |
| pending → failed | adapter error | — | `error_code/message`, `shipment.label.failed` |
| purchased → void_requested | `shipment_label.void` | BR-F17-38 | adapter void call |
| void_requested → voided | adapter ack | — | `shipment.label.voided`; fulfillment tracking cleared |
| void_requested → void_failed | adapter reject | — | error stored |

### 7.3 Tracking status (per parcel/label, normalized)

```mermaid
stateDiagram-v2
    [*] --> label_created
    label_created --> in_transit
    label_created --> cancelled
    in_transit --> out_for_delivery
    in_transit --> available_for_pickup
    in_transit --> exception
    out_for_delivery --> delivered
    out_for_delivery --> exception
    available_for_pickup --> delivered : collected
    available_for_pickup --> exception : pickup_expired
    exception --> in_transit : resolved
    exception --> returned
    in_transit --> returned
    delivered --> [*]
    returned --> [*]
    cancelled --> [*]
```

Precedence for "latest status" with equal timestamps: `delivered` > `returned` > `cancelled` > `available_for_pickup` > `out_for_delivery` > `exception` > `in_transit` > `label_created`.

### 7.4 Carrier account health

```mermaid
stateDiagram-v2
    [*] --> unknown
    unknown --> ok : credentials validated
    unknown --> failing : validation failed
    ok --> degraded : >= 5 consecutive call failures (breaker open)
    degraded --> ok : successful call after breaker half-open
    degraded --> failing : auth error / 30 min continuous failures
    failing --> ok : revalidate success
```

---

## 8. Algorithms & computations

### 8.1 Zone matching

```
function zone_country_matches(zc, dest):          -- zc = shipping_zone_country row
    if zc.country != dest.country: return (false, 0)
    pc = normalize_postal(dest.postal_code, dest.country)        -- §8.2
    if zc.subdivision_codes != {} and dest.country_area not in zc.subdivision_codes: return (false, 0)
    if zc.postal_include != {}:
        if pc is null or not any(match(p, pc) for p in zc.postal_include): return (false, 0)
    if pc is not null and any(match(p, pc) for p in zc.postal_exclude): return (false, 0)
    return (true, specificity(zc))

function zones_covering(channel_id, dest):        -- also used by F10 (any covering zone qualifies)
    Z = active zones assigned to channel
    matches = []
    for z in Z where not z.is_default:
        for zc in z.countries: (ok, s) = zone_country_matches(zc, dest); if ok: matches.append((z, s))
    if matches is empty:
        d = default zone of channel; if d and dest.country in channel_country(channel_id): return [d]
        return []
    return [z for (z, s) in matches]               -- F10: all covering zones

function zones_for_methods(channel_id, dest):     -- F17 method resolution (BR-F17-05)
    m = zones_covering(channel_id, dest) with specificity
    if m is [default]: return m
    top = max(s for (_, s) in m)
    return unique(z for (z, s) in m if s == top)
```

### 8.2 Postal patterns

Normalization: `normalize_postal(code, country)` = uppercase, trim, remove spaces and hyphens (`"02-495"` → `"02495"`, `"SW1A 1AA"` → `"SW1A1AA"`).

| Pattern syntax | Example | Matches |
|---|---|---|
| Exact | `00-950` | `00950` only |
| Prefix wildcard | `84-1*`, `SW1*` | normalized code starts with `841` / `SW1` |
| Range (inclusive) | `80-000..84-999` | normalized codes of **equal length** with `start ≤ code ≤ end` (lexicographic; numeric strings of equal length compare numerically) |
| Regex | `re:^9[0-6]\d{3}$` | applied to normalized code; ≤ 200 chars; RE2 semantics (linear time) |

Validation: pattern must be non-empty; range ends normalized to same length (`INVALID_POSTAL_PATTERN`); regex compiles under RE2; wildcard only at the end.

### 8.3 Shipping requirements of a cart

```
function shipment_profile(lines, channel):
    shippable = [l for l in lines if effective_is_shipping_required(l.variant)]   -- F07/F06
    -- bundle parents: use component child lines; gift-card digital: not shippable
    if shippable is empty: return { requires_shipping: false }
    items = []
    for l in shippable:
        w = effective_weight_grams(l.variant)            -- F07 coalesce chain, 0 if unknown
        d = dims(l.variant)                              -- may be null
        items.append({line_id, product_id, variant_id, quantity: l.quantity, weight_g: w, dims_mm: sorted_desc(d) or null})
    actual_weight = Σ i.weight_g × i.quantity
    subtotal = F15-provided discounted subtotal in entered basis, excluding gift-card lines (BR-F17-14)
    return { requires_shipping: true, items, actual_weight, subtotal, unit_count: Σ qty, line_count: |shippable|,
             dimensions_unknown: any(i.dims_mm is null) }
```

### 8.4 Delivery options (method availability) — main algorithm

Input: `context = {channel_id, currency, destination (Address VO) | null, lines, subtotal, customer_id?, checkout_id? | order_id?, purpose: checkout|draft_order|order_edit, locale}`.

```
function list_delivery_options(ctx):
    profile = shipment_profile(ctx.lines, ctx.channel_id)
    if not profile.requires_shipping: return { requires_shipping: false, options: [] }
    options = []; explanations = []

    -- A. Collection points (click & collect, F10)
    for p in F10.inventory.pickup_points(ctx):            -- warehouses with C&C, stock check (§F10 8.20)
        options.append(option(type='collection_point', id=p.warehouse_id, name=p.name, price=0,
                              is_available=p.is_available, ready_at=p.ready_at, address=p.address))

    if ctx.destination is null:                            -- no address yet: only collection points + "estimates for channel default country" mode
        return { requires_shipping: true, options, needs_address: true }

    -- B. Zone methods
    zones = zones_for_methods(ctx.channel_id, ctx.destination)
    if zones empty: explanations.append({code:'NO_ZONE'}) 
    W = F10.inventory.fulfillable_warehouses(ctx.channel_id, ctx.destination, ctx.lines)   -- [{warehouse_id, can_fulfill_all, missing}]
    source = first w in W with can_fulfill_all  ?? first w in W ?? null                     -- for estimates & local delivery & rates origin
    for z in zones:
        for m in z.methods where m.is_active ordered by sort:
            reason = eligibility(m, ctx, profile, source)      -- §8.4.1 ; null = eligible
            if reason: explanations.append({method_id: m.id, code: reason}); continue
            if m.rate_type == 'external_app': continue          -- handled in C
            q = compute_price(m, listing(m, ctx.channel_id), ctx, profile, source)   -- §8.5
            if q.unavailable: explanations.append({method_id: m.id, code: q.reason}); continue
            est = estimate(m, source, ctx.now)                  -- §8.9
            options.append(option(type = m.fulfillment_type == 'pickup_point' ? 'pickup_point'
                                       : m.fulfillment_type == 'local_delivery' ? 'local_delivery' : 'shipping',
                                  id = m.id, name = tr(m.name, ctx.locale), description = tr(m.description),
                                  price = q.amount, original_price = q.amount_before_free, is_free_by_threshold = q.free_applied,
                                  is_estimated_price = q.estimated, tax_class_id = m.tax_class_id,
                                  carrier = m.carrier_account?.carrier, service_code = m.carrier_service_code,
                                  pickup_point_provider = m.pickup_point_provider, requires_pickup_point = (m.fulfillment_type=='pickup_point'),
                                  requires_phone = m.requires_phone, allows_cash_on_delivery = m.allows_cash_on_delivery,
                                  estimate = est, quote_reference = q.reference, quote_expires_at = q.expires_at,
                                  packing = q.packing_summary))

    -- C. External app methods
    for app in apps with sync webhook shipping.list_methods_for_checkout active for channel (from external_app methods in matched zones, or app subscribed globally):
        resp = call_sync('shipping.list_methods_for_checkout', payload(ctx, profile, zones), timeout=5s)   -- BR-F17-26
        for e in validate(resp.methods):
            options.append(option(type='external', id='app:'+app.id+':'+e.id, name=e.name, price=e.amount,
                                  tax_class_id=e.tax_class_id, estimate=days_to_dates(e.minimum_delivery_days, e.maximum_delivery_days, source),
                                  metadata=e.metadata, description=e.description))

    -- D. Filter webhook
    hook = ctx.purpose == 'checkout' ? 'checkout.filter_shipping_methods' : 'order.filter_shipping_methods'
    excluded = call_sync_if_subscribed(hook, payload(ctx, options), timeout=5s, fail_open=true)
    for x in excluded: mark option x.id unavailable (explanation 'FILTERED_BY_APP', x.reason)

    -- E. Order
    sort options: available first; then type order [shipping|local_delivery|pickup_point|external] by price asc, then method.sort, then name;
                  collection points last (or first if channel setting prefers pickup — F15 presentation decision)
    return { requires_shipping: true, options, explanations (admin/MCP only), free_shipping: free_shipping_progress(ctx, options) }
```

#### 8.4.1 Eligibility checks (first failing code is reported)

| # | Check | Code |
|---|---|---|
| 1 | Listing exists for channel, `is_enabled` | `NOT_IN_CHANNEL` |
| 2 | Rate prerequisites (BR-F17-10) | `MISCONFIGURED` |
| 3 | Postal rules (BR-F17-17) | `POSTAL_EXCLUDED` / `POSTAL_NOT_INCLUDED` |
| 4 | Excluded product present | `PRODUCT_EXCLUDED` (details: product ids) |
| 5 | `min_order_value` / `max_order_value` | `ORDER_VALUE_TOO_LOW` / `ORDER_VALUE_TOO_HIGH` |
| 6 | Billable weight within min/max (packing-aware, §8.6–8.7) | `WEIGHT_OUT_OF_RANGE` |
| 7 | Parcel size limits / max parcels (BR-F17-19) | `PARCEL_TOO_LARGE` / `TOO_MANY_PARCELS` |
| 8 | Fulfillability: `source` exists (some warehouse in a covering zone can ship) — unless all lines untracked/preorder | `NO_WAREHOUSE_CAN_SHIP` |
| 9 | Local delivery radius / postal list | `OUTSIDE_DELIVERY_AREA` / `GEOCODE_FAILED` |
| 10 | Carrier account active & breaker state allows / fallback present | `CARRIER_UNAVAILABLE` |

### 8.5 Price computation per rate type

```
function compute_price(m, L, ctx, profile, source):   -- L = channel listing
    bw = billable_weight(m, profile)                    -- §8.6
    subtotal = profile.subtotal
    switch m.rate_type:
      'flat':          base = L.price_amount
      'free':          return {amount: 0, free_applied: false}
      'per_item':      n = m.rate_config.count_mode == 'lines' ? profile.line_count : profile.unit_count
                       base = L.price_amount + max(0, n - 1) * (L.additional_item_amount ?? L.price_amount)
      'weight_based':  t = tier(m, ctx.channel, 'weight', bw); if !t: return unavailable('NO_TIER')
                       base = tier_price(t, bw)
      'price_based':   t = tier(m, ctx.channel, 'price', subtotal); if !t: return unavailable('NO_TIER')
                       base = tier_price(t, subtotal)
      'table':         dim = m.rate_config.dimension; v = (dim == 'weight' ? bw : dim == 'price' ? subtotal : profile.unit_count)
                       t = table_tier(m, ctx.channel, ctx.destination, dim, v); if !t: return unavailable('NO_TIER')
                       base = tier_price(t, v)
      'carrier_calculated':
                       r = live_rate(m, ctx, profile, source)       -- §8.8
                       if r.ok: base = apply_markup_rounding(r.amount_in_channel_ccy, m.rate_config)
                       elif m.rate_config.on_failure == 'fallback_price' and L.fallback_price_amount != null:
                            base = L.fallback_price_amount; estimated = true
                       else: return unavailable('CARRIER_UNAVAILABLE')
    amount = base + (L.handling_fee_amount ?? 0)
    amount_before_free = round_currency(amount)
    if L.free_above_amount != null and subtotal >= L.free_above_amount: amount = 0; free_applied = true
    return {amount: round_currency(amount), amount_before_free, free_applied, estimated, reference: r?.reference, expires_at: r?.expires_at}

function tier(m, channel, basis, v):
    return first t in tiers(m, channel, basis) ordered by min_value where t.min_value <= v and (t.max_value is null or v < t.max_value)

function table_tier(m, channel, dest, basis, v):
    -- most specific destination first: postal pattern > subdivision > country > any
    candidates = tiers(m, channel, basis) where range contains v and destination matches dest
    return candidates ordered by (has_postal desc, has_subdivision desc, has_country desc, sort asc) first

function tier_price(t, v):
    if t.per_unit_amount is null: return t.price_amount
    units = ceil((v - t.min_value) / t.per_unit_size)
    return t.price_amount + units * t.per_unit_amount

function apply_markup_rounding(a, cfg):
    a = a * (1 + cfg.markup_percent/100) + cfg.markup_fixed
    switch cfg.rounding:
      'none': a
      'up_to_whole': ceil(a)
      'up_to_99': ceil(a + 0.01) - 0.01   -- see exact rule below
      'up_to_49_99': smallest x ∈ {n.49, n.99} with x ≥ a
      'nearest_whole': round_half_up(a, 0)
      'nearest_0_10': round_half_up(a, 1)
```

Exact rule for `up_to_99`: `x = ceil(a + 0.01) − 0.01` (12.10 → 12.99; 12.00 → 12.99; 12.99 → 12.99; 13.00 → 13.99). Currencies with 0 decimals (JPY, HUF if configured 0): `up_to_99` behaves as `up_to_whole`.

Examples (PLN, gross channel):

| Method | Config | Cart | Result |
|---|---|---|---|
| InPost locker | flat 13.99, free_above 199 | subtotal 150 | 13.99 |
| InPost locker | same | subtotal 210 | 0.00 (`is_free_by_threshold`, original 13.99) |
| DHL weight-based | tiers 0–5000 g: 16.99; 5000–10000: 21.99; 10000–31500: 29.99 | bw 6 200 g | 21.99 |
| Per item | first 9.99, additional 4.00, units | 3 units | 17.99 |
| Table (weight × destination) | PL any: 0–10 kg 19.99; PL postal `84-1*`: 0–10 kg 39.99 | bw 2 kg, postal 84-150 | 39.99 |
| Weight tier with increment | 10 000–∞: 29.99 + 2.00 per 1 000 g | bw 13 400 g | 29.99 + ceil(3400/1000)=4 × 2 = 37.99 |
| UPS carrier-calculated | +10 %, up_to_99, handling 2.00 | carrier 31.20 PLN | 31.20×1.1 = 34.32 → 34.99 + 2.00 = 36.99 |

### 8.6 Billable & dimensional weight

```
function billable_weight(m, profile):
    if not m.use_dimensional_weight:
        packing = m.needs_packing ? pack(profile) : null
        return profile.actual_weight + (packing ? Σ p.tare : 0)
    divisor = m.dim_divisor ?? m.carrier_account?.dim_divisor ?? 5000
    packing = pack(profile, m)                                    -- §8.7
    total = 0
    for p in packing.parcels:
        vol_kg = (p.outer_l_cm * p.outer_w_cm * p.outer_h_cm) / divisor
        total += max(p.gross_weight_g, ceil_to(vol_kg * 1000, 1))   -- carriers round volumetric up (per adapter: often to 0.5 kg; adapter may override)
    return total
```
`m.needs_packing` = true when method has parcel limits, uses dimensional weight, or rate type is carrier_calculated with `package_strategy = pack`.

### 8.7 Simple box packing (estimate)

Goal: deterministic, fast (≤ 5 ms for 100 units) estimate of parcel count, dimensions and weights. Not a physical optimizer; F18 label dialog lets staff override.

```
function pack(profile, m?):
    boxes = active shipping_package where (m is null or fits_limits(box, m)) ordered by inner volume asc, sort asc
    if boxes empty: boxes = [virtual box from m.max_parcel_* or "unbounded"]
    units = expand items to units (quantity times), each with dims (sorted desc L≥W≥H) and weight
    units_unknown = [u for u in units if u.dims is null]
    units_known   = sort units with dims by volume desc, then longest side desc
    parcels = []
    for u in units_known:                         -- first-fit decreasing on volume with dimension check
        placed = false
        for p in parcels:
            if fits_dims(u.dims, p.box.inner) and p.used_volume + vol(u) <= p.box.inner_volume * FILL_FACTOR (0.85)
               and p.weight + u.weight <= (p.box.max_weight - p.box.tare or ∞):
                p.add(u); placed = true; break
        if not placed:
            b = smallest box in boxes such that fits_dims(u.dims, b.inner) and vol(u) <= b.inner_volume*0.85 and u.weight <= b.max_payload
            if b is null: return { error: 'ITEM_TOO_LARGE', unit: u }       -- method ineligible (PARCEL_TOO_LARGE)
            parcels.append(new parcel(b, u))
    for u in units_unknown:                       -- weight-only placement into existing parcels, else default box
        p = first parcel with remaining payload ≥ u.weight ?? new parcel(default_box ?? smallest box)
        p.add(u); p.dimensions_unknown = true
    -- try to downsize each parcel to the smallest box that still fits its contents (volume & longest dims)
    for p in parcels: p.box = smallest box b with b.inner sides ≥ max sides of contents and volume rule and payload
    return { parcels: [{box_id, outer dims, gross_weight_g = Σ weights + tare, items}], parcel_count, dimensions_unknown }

fits_dims(item(L,W,H), box(L,W,H)) = item.L <= box.L and item.W <= box.W and item.H <= box.H   -- both sorted desc (rotation allowed)
```

### 8.8 Live carrier rates

```
function live_rate(m, ctx, profile, source):
    acct = m.carrier_account; if breaker_open(acct): return fail('BREAKER_OPEN')
    origin = acct.sender_address_source == 'custom' ? acct.custom_sender_address : source.address
    parcels = pack(profile, m).parcels          -- or single default package / per item per rate_config.package_strategy
    req = { service_code: m.carrier_service_code, origin, destination: ctx.destination, parcels,
            declared_value: {amount: profile.subtotal, currency: ctx.currency}, cod: false, ship_date: estimate(m, source).ship_by_date }
    key = hash(acct.id, req, ctx.currency)
    if cached(key) and not expired: return cached
    r = F24.adapter(acct).quote_rates(req, timeout = m.rate_config.timeout_ms)
    pick quote for service_code (or cheapest if adapter returns several and method lists none)
    amt = convert(quote.amount, quote.currency → ctx.currency) per BR-F17-25
    cache(key, {amount: amt, reference: quote.rate_reference, expires_at: min(quote.expires_at, now + ttl),
                transit: quote.transit_days_min/max, estimated_delivery_on: quote.estimated_delivery_on})
    record success/failure for breaker
```

### 8.9 Delivery estimate (promised delivery date)

```
function estimate(m, source_wh, now):
    if source_wh is null or (m.transit_days_min is null and not (m.use_carrier_estimate and quote has transit)): return null
    tz = source_wh.timezone; local = to_tz(now, tz)
    cutoff = m.cutoff_time_override ?? source_wh.fulfillment_cutoff_time        -- null = no cutoff (orders processed same day if business day)
    processing = m.processing_days_override ?? source_wh.processing_days
    wh_business = (date) -> weekday(date) ∈ source_wh.business_days and date ∉ holidays(source_wh)
    -- order date: if today is not a business day or past cutoff → start next business day
    start = local.date
    if not wh_business(start) or (cutoff and local.time > cutoff): start = next_business_day(start, wh_business)
    ship_by = add_business_days(start, processing, wh_business)        -- processing 0 ⇒ ships on 'start'
    if local_delivery: (see §8.10) return
    tmin = m.use_carrier_estimate and quote.transit ? quote.transit_days_min : m.transit_days_min
    tmax = m.use_carrier_estimate and quote.transit ? quote.transit_days_max : (m.transit_days_max ?? tmin)
    carrier_day = (date) -> weekday(date) ∈ m.delivery_weekdays and date ∉ holidays(source_wh)   -- v1 uses origin holidays
    min_date = add_business_days(ship_by, tmin, carrier_day)
    max_date = add_business_days(ship_by, tmax, carrier_day)
    return { ship_by_date: ship_by, min_date, max_date, processing_days: processing, transit_days_min: tmin,
             transit_days_max: tmax, source_warehouse_id: source_wh.id, cutoff_applied: (local.time > cutoff), timezone: tz }

add_business_days(d, n, is_bd): while n > 0: d = d + 1 day; if is_bd(d): n -= 1; return d   -- n = 0 returns d
next_business_day(d, is_bd): d = d + 1; while not is_bd(d): d = d + 1; return d
```

Example: Warsaw DC, cutoff 14:00, processing 1, business Mon–Fri, transit 1–2, carrier delivers Mon–Sat. Order Thu 2026-12-03 15:10 → start Fri 12-04 → ship_by Mon 12-07 (1 business day after Fri) → min Tue 12-08, max Wed 12-09. Order Thu 10:00 → start Thu → ship_by Fri 12-04 → min Sat 12-05, max Mon 12-07.

Pickup points: same as shipping (transit to locker). Collection points: `ready_at` from F10 (§F10 8.20).
`estimate_transfer_arrival(from_wh, to_wh)` (for F10 `all_warehouses` pickup): `ship_by` with from_wh calendar + fixed `inter_warehouse_transit_days` (store setting in F10? v1 constant 2 business days, see Open questions).

### 8.10 Local delivery

```
eligible(m local_delivery, dest):
    cfg = m.local_delivery_config; origin = warehouse(cfg.origin_warehouse_id)
    if cfg.mode == 'postal_list': return any(match(p, normalize_postal(dest.postal_code)) for p in cfg.postal_codes)
    geo = F24.geocode(dest) (cached by normalized address hash, 30 days)
    if geo is null: return 'GEOCODE_FAILED'
    return haversine_km(origin, geo) <= cfg.radius_km
estimate: if local time (origin tz) < same_day_cutoff_time and business day: min=max=today
          else min=max=add_business_days(today, delivery_days_offset)
```

### 8.11 Tracking normalization

Each adapter maps raw codes to normalized statuses through a mapping table shipped with the adapter (`describe().tracking_map`). Unknown raw codes map to `in_transit` if after `label_created`, logged for adapter maintenance. Examples:

| Carrier | Raw status | Normalized | exception_reason |
|---|---|---|---|
| InPost | `created`, `confirmed`, `offers_prepared` | label_created | |
| InPost | `dispatched_by_sender`, `collected_from_sender`, `taken_by_courier`, `adopted_at_source_branch`, `sent_from_source_branch`, `adopted_at_sorting_center`, `sent_from_sorting_center` | in_transit | |
| InPost | `out_for_delivery`, `out_for_delivery_to_address` | out_for_delivery | |
| InPost | `ready_to_pickup`, `ready_to_pickup_from_branch` | available_for_pickup | |
| InPost | `delivered` (collected from locker) | delivered | |
| InPost | `pickup_time_expired`, `avizo` | exception | pickup_expired / recipient_unavailable |
| InPost | `returned_to_sender` | returned | |
| InPost | `canceled` | cancelled | |
| DHL (unified) | `pre-transit` | label_created | |
| DHL | `transit` | in_transit | |
| DHL | `delivered` | delivered | |
| DHL | `failure` (code `RD`/`NH`) | exception | refused / recipient_unavailable |
| DPD | `READY_TO_SEND` → label_created; `PICKUP`, `IN_TRANSPORT` → in_transit; `OUT_FOR_DELIVERY` → out_for_delivery; `PICKUP_POINT` → available_for_pickup; `DELIVERED` → delivered; `UNDELIVERED` → exception; `RETURNED` → returned | | |

Processing:

```
ingest(events from webhook | poll | manual):
    for e in events:
        label = find label by (carrier, tracking_number) among purchased (or fulfillment by manual tracking number)
        insert shipment_tracking_event ON CONFLICT (dedupe_hash) DO NOTHING; if conflict: continue
        if newer_or_higher_precedence(e, label): label.tracking_status = e.status; tracking_status_at = e.occurred_at
            if e.status == delivered: label.delivered_at = e.occurred_at
            if e.estimated_delivery_on: label.estimated_delivery_on = …
            mark is_latest
            emit shipment.tracking.updated + specific event (shipment.in_transit | out_for_delivery | available_for_pickup | delivered | exception | returned)
            drive F18 per BR-F17-42
        if terminal: label.tracking_stopped_at = now()
```

Multi-parcel: the label's `tracking_status` is the **least advanced** status across parcels for `delivered` (delivered only when all parcels delivered) and the **most recent** otherwise; F18 delivered transition only when all parcels delivered.

Polling scheduler: every minute select labels with `next_poll_at ≤ now()` (batch per carrier account, ≤ adapter batch size e.g. 50 numbers per call), call `track`, set `next_poll_at = now + interval × backoff` (backoff ×2 after 3 unchanged polls, max 24 h; reset on change).

Webhooks: F24 exposes per-connection inbound URL `/{env}/integrations/{connection_id}/webhooks/carrier`; adapter `parse_webhook` verifies signature (HMAC/basic token per carrier) and returns events → `ingest`.

### 8.12 Free shipping progress

```
function free_shipping_progress(ctx, options?):
    dest = ctx.destination ?? {country: channel.default_country}
    cands = methods available for dest ignoring order-value checks (eligibility checks 1–4, 6–10)
            having listing.free_above_amount != null or rate_type = free (threshold = min_order_value_amount ?? 0)
    if cands empty: return null
    best = argmin threshold over cands where threshold > subtotal, tie → cheapest current price
    already = any cand with threshold ≤ subtotal
    return { threshold: {amount, currency}, remaining: max(0, threshold - subtotal), method_id, method_name,
             is_qualified: already, basis: 'subtotal_after_discounts' }
```
F13 order promotions of reward type free shipping are reported separately by F13 near-miss hints; F15 merges both into a single nudge (lowest remaining wins).

### 8.13 Pickup point search

```
search_pickup_points(provider(s), query: {near: {lat,lng} | {address} | {postal_code, country, city?}}, radius_km = 5 (≤ 50), limit = 20 (≤ 100), filters {types[], cod, open_now, max_parcel_fits: parcel dims}):
    center = near.lat/lng ?? F24.geocode(address|postal_code) (cache) ?? postal centroid table (F24 geocoder fallback)
    if center null: return error GEOCODE_FAILED
    bbox = bounding box(center, radius)
    rows = SELECT * FROM pickup_point WHERE provider = ANY(...) AND status='active' AND lat/lng within bbox (geohash prefix index)
    rows = filter by haversine ≤ radius, types, services, parcel fit, open_now (opening_hours in point tz/country tz)
    if rows < limit and provider has live search and cache older than 24 h for this area: live search via adapter → upsert → recompute
    return rows sorted by distance asc, limit
```

### 8.14 Label purchase

```
purchase_label(fulfillment, input{carrier_account_id, service_code, parcels[] | use_packing, label_format, label_size,
                                  insurance_amount?, cod_amount?, signature_required?, pickup_point?, reference?, idempotency_key, async?}):
    require permissions & BR-F17-35/36
    order = fulfillment.order; dest = order.delivery is pickup_point ? pickup point address : order.shipping_address
    sender = account.sender_address_source == warehouse ? fulfillment.warehouse.address : custom
    parcels = input.parcels ?? pack(items of fulfillment lines, method).parcels
    label = insert shipment_label(status=pending, snapshots, idempotency_key)
    resp = adapter.purchase_label({service_code, sender, recipient: {address, email, phone}, pickup_point_id, parcels,
                                   reference: order.number + '/' + fulfillment.number, declared_value, insurance, cod,
                                   label_format, label_size, customs: lines if international non-EU})
    on success:
        asset = F09.store_private(resp.label_bytes | download(resp.label_url), mime by format, folder 'labels/YYYY/MM')
        label ← purchased, tracking_number = resp.tracking_number, parcels[i].tracking_number, cost, external_shipment_id, purchased_at
        F18.fulfillment.set_tracking(fulfillment, tracking_number, tracking_url, carrier, source='label')
        if channel_order_settings.mark_shipped_on_label_purchase: F18.fulfillment.mark_shipped(fulfillment, source='label')
        schedule first poll (if no webhook capability) at now + 2 h
        emit shipment.label.purchased
    on failure: label ← failed (error_code/message); emit shipment.label.failed; return error LABEL_PURCHASE_FAILED {carrier_errors[]}
```

Bulk purchase (`shipment_label.bulk_purchase`, ≤ 100 fulfillments): runs as F23 bulk operation; each item independent; a merged PDF/ZPL of all successful labels is produced as one asset for printing.

---

## 9. API

Conventions per 01 §11. IDs: `shz_`, `shm_`, `pkg_`, `cra_`, `lbl_`; pickup points addressed as `"<provider>:<external_id>"`; tracking events as nested objects.

### 9.1 Common output shapes

```json
// DeliveryOption (returned to F15 / storefront)
{
  "id": "shm_5Kp…",                       // or "wh_…" (collection point) or "app:app_…:sameday-express"
  "type": "pickup_point",                 // shipping | local_delivery | pickup_point | collection_point | external
  "name": "InPost Paczkomat 24/7",
  "description": { "blocks": [ … ] },
  "price": { "amount": "0.00", "currency": "PLN" },
  "original_price": { "amount": "13.99", "currency": "PLN" },
  "is_free_by_threshold": true,
  "is_estimated_price": false,
  "tax_class_id": "txc_…",
  "carrier": "inpost", "service_code": "inpost_locker_standard",
  "requires_pickup_point": true, "pickup_point_provider": "inpost", "pickup_point_types": ["locker"],
  "requires_phone": true, "allows_cash_on_delivery": true,
  "estimate": { "min_date": "2026-12-04", "max_date": "2026-12-05", "ship_by_date": "2026-12-03",
                "processing_days": 1, "transit_days_min": 1, "transit_days_max": 2, "source_warehouse_id": "wh_…" },
  "quote_reference": null, "quote_expires_at": "2026-12-02T11:15:00Z",
  "is_available": true, "unavailable_reason": null,
  "metadata": {}
}

// ShippingMethodOutput (admin)
{
  "id": "shm_5Kp…", "shipping_zone_id": "shz_…", "name": "InPost Paczkomat 24/7", "internal_name": null,
  "fulfillment_type": "pickup_point", "rate_type": "flat",
  "carrier_account_id": "cra_…", "carrier_service_code": "inpost_locker_standard",
  "pickup_point_provider": "inpost", "pickup_point_types": ["locker"],
  "min_weight_grams": null, "max_weight_grams": "25000.000",
  "max_parcel": { "length_mm": "640.00", "width_mm": "380.00", "height_mm": "410.00" }, "max_parcels": 1,
  "use_dimensional_weight": false, "dim_divisor": null,
  "processing_days_override": null, "cutoff_time_override": null,
  "transit_days_min": 1, "transit_days_max": 2, "delivery_weekdays": [1,2,3,4,5,6],
  "tax_class_id": "txc_…", "requires_phone": true, "allows_cash_on_delivery": true,
  "is_active": true, "sort": 0, "rate_config": {}, "local_delivery_config": null,
  "channel_listings": [ { "channel_id": "chn_PL…", "currency": "PLN", "price": "13.99", "additional_item": null,
                          "min_order_value": null, "max_order_value": null, "free_above": "199.00",
                          "handling_fee": null, "fallback_price": null, "is_enabled": true } ],
  "tiers": [], "postal_rules": [], "excluded_product_count": 3,
  "translations": [ { "locale": "en", "name": "InPost Parcel Locker 24/7" } ],
  "metadata": {}, "version": 4
}
```

### 9.2 Admin — Zones

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `shipping_zone.list` | filter `{search, channel_id, country, warehouse_id, is_default, is_active}`, sort `name|created_at` | zones (+ counts methods/warehouses) | `shipping:read` | | |
| `shipping_zone.get` | `id` | zone + countries + warehouses + channels + methods summary | `shipping:read` | | `NOT_FOUND` |
| `shipping_zone.create` | `name`, `description?`, `is_default?`, `countries[{country, subdivision_codes?, postal_include?, postal_exclude?}] ≤ 250`, `warehouse_ids?`, `channel_ids?` | zone | `shipping:write` | `shipping.zone.created` | `UNIQUE`, `ZONE_OVERLAP`, `DEFAULT_ZONE_CONFLICT`, `INVALID_POSTAL_PATTERN`, `INVALID` (subdivision not in country) |
| `shipping_zone.update` | `id`, fields, `countries` (full replace) or `countries_add/remove` | zone | `shipping:write` | `shipping.zone.updated` (+changes, countries diff) | as create, `CONFLICT` |
| `shipping_zone.assign_warehouses` / `unassign_warehouses` | `id`, `warehouse_ids[]` | zone | `shipping:write` | `shipping.zone.warehouses_changed` | `NOT_FOUND` |
| `shipping_zone.assign_channels` / `unassign_channels` | `id`, `channel_ids[]` | zone (+ `warnings[]` ZONE_COUNTRIES_NOT_IN_CHANNEL) | `shipping:write` + `channels:write` | `shipping.zone.channels_changed` | `ZONE_OVERLAP`, `DEFAULT_ZONE_CONFLICT` |
| `shipping_zone.delete` | `id` | `{deleted}` | `shipping:delete` | `shipping.zone.deleted` | `DEPENDENCY` (active checkouts) |
| `shipping_zone.duplicate` | `id`, `name` | zone (methods, listings, tiers, rules copied; channels not) | `shipping:write` | `shipping.zone.created` | |
| `shipping_zone.coverage_check` | `channel_id` | `{countries: [{country, zone_ids, default_used, warnings}]}` (gaps & overlaps report) | `shipping:read` | | |

### 9.3 Admin — Methods

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `shipping_method.list` | filter `{zone_id, channel_id, rate_type[], fulfillment_type[], carrier_account_id, is_active, search}` | methods | `shipping:read` | | |
| `shipping_method.get` | `id` | ShippingMethodOutput (+ tiers, rules, excluded products page) | `shipping:read` | | |
| `shipping_method.create` | all §5.5 fields + `channel_listings[]`, `tiers[]`, `postal_rules[]`, `excluded_product_ids[]` | method | `shipping:write` | `shipping.method.created` | `REQUIRED`, `INVALID` (rate-type prerequisites, BR-F17-11/12), `ZONE_NOT_IN_CHANNEL`, `TIER_OVERLAP`, `INVALID_POSTAL_PATTERN`, `CARRIER_SERVICE_UNKNOWN`, `WAREHOUSE_NOT_GEOCODED`, `CURRENCY_MISMATCH` |
| `shipping_method.update` | `id`, partial fields, `expected_version` | method | `shipping:write` | `shipping.method.updated` | as create |
| `shipping_method.delete` | `id` | | `shipping:delete` | `shipping.method.deleted` | `DEPENDENCY` (active checkouts selecting it → use deactivate) |
| `shipping_method.set_channel_listings` | `id`, `upsert[{channel_id, price, additional_item, min_order_value, max_order_value, free_above, handling_fee, fallback_price, is_enabled}]`, `remove_channel_ids[]` | method | `shipping:write` | `shipping.method.updated` | `ZONE_NOT_IN_CHANNEL`, `INVALID` |
| `shipping_method.set_tiers` | `id`, `channel_id`, `tiers[]` (full replace for channel) | tiers | `shipping:write` | `shipping.method.updated` | `TIER_OVERLAP`, `INVALID` |
| `shipping_method.set_postal_rules` | `id`, `rules[]` (full replace) or `add/remove` | rules | `shipping:write` | `shipping.method.updated` | `INVALID_POSTAL_PATTERN` |
| `shipping_method.exclude_products` / `include_products` | `id`, `product_ids[] ≤ 1000` | count | `shipping:write` | `shipping.method.updated` | |
| `shipping_method.translate` | `id`, `locale`, `{name, description}` | | `translations:write` | `translation.updated` | |
| `shipping_method.reorder` | `zone_id`, `method_ids[]` | | `shipping:write` | | |
| `shipping_method.bulk_update_listings` | `items[≤100]{method_id, channel_id, price?, free_above?, …}` or `{filter, adjust: {field, mode: set|add|percent, value}}` (F23 if > 100) | results | `shipping:write` | `shipping.method.updated` ×n | |
| `shipping_method.import_tiers_csv` | `id`, `channel_id`, file (asset id) with columns `min,max,country,subdivision,postal,price,per_unit_amount,per_unit_size` | preview/apply | `shipping:write` | | `INVALID` rows |

### 9.4 Admin — Packages & carriers

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `shipping_package.list/get/create/update/delete` | §5.11 fields | package | read: `shipping:read`; write/delete: `shipping:write` | `shipping.package.*` | `UNIQUE`, `INVALID` (outer < inner) |
| `shipping_package.set_default` | `id` | | `shipping:write` | | |
| `carrier_account.list/get` | filter `{carrier, is_active, health_status}` | accounts (no secrets) | `shipping:read` | | |
| `carrier_account.create` | `name`, `carrier`, `integration_connection_id` (create connection first via F24 `integration_connection.create` with credentials) or `app_id`, `mode`, settings | account (+ `describe()` capabilities & available services) | `shipping:carriers` (+ `integrations:write` for connection) | `carrier_account.created` | `CARRIER_AUTH_FAILED`, `INVALID` |
| `carrier_account.update` | `id`, fields (services enable/disable, defaults) | account | `shipping:carriers` | `carrier_account.updated` | |
| `carrier_account.test` | `id` | `{ok, latency_ms, error?}` (validates credentials, lists services) | `shipping:carriers` | `carrier_account.health_changed` if changed | |
| `carrier_account.delete` | `id` | | `shipping:carriers` | `carrier_account.deleted` | `DEPENDENCY` (methods referencing → detach first; labels keep snapshot) |
| `carrier_account.sync_pickup_points` | `id`, `countries[]?`, `full?` | job id | `shipping:carriers` | `pickup_point.sync_completed` | `CAPABILITY_NOT_SUPPORTED` |

### 9.5 Admin — Delivery computation & diagnostics

| Op | Input | Output | Permission | Notes |
|---|---|---|---|---|
| `delivery.list_options` | `checkout_id` | `{requires_shipping, options[], free_shipping}` | `checkouts:read` | Same as storefront but includes unavailable options with reasons |
| `delivery.list_options_for_order` | `order_id` (draft or edit session) | as above | `draft_orders:read` / `orders:edit` | Uses `order.filter_shipping_methods` |
| `delivery.simulate` | `{channel_id, destination, lines[{variant_id, quantity}], subtotal?, at?}` | options + explanations + packing + estimate | `shipping:read` | Dashboard "Test shipping" tool, MCP `delivery_explain_options` |
| `delivery.pack_preview` | `lines[]`, `method_id?` | packing result | `shipping:read` | |

### 9.6 Admin — Labels & tracking

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `shipment_label.quote` | `fulfillment_id`, `carrier_account_id?`, `service_codes?`, `parcels?` | `[{carrier_account, service_code, service_name, amount, currency, transit, estimated_delivery_on, rate_reference}]` | `shipping:labels` | | `CARRIER_UNAVAILABLE` |
| `shipment_label.purchase` | §8.14 input | label (status purchased/pending if async) | `shipping:labels` + `orders:fulfill` | `shipment.label.purchased` / `shipment.label.failed` | `LABEL_ALREADY_EXISTS`, `FULFILLMENT_STATE_INVALID`, `CARRIER_VALIDATION {field_errors[]}`, `LABEL_PURCHASE_FAILED`, `PICKUP_POINT_REQUIRED`, `CAPABILITY_NOT_SUPPORTED` |
| `shipment_label.purchase_return` | `return_id`, `carrier_account_id`, `service_code`, `parcels?`, `paperless?` | label | `shipping:labels` + `returns:write` | `shipment.label.purchased` (`is_return`) | as above |
| `shipment_label.bulk_purchase` | `items[≤100]{fulfillment_id, carrier_account_id?, service_code?, use_method_defaults}`, `dry_run` | F23 bulk operation id (or cost preview for dry run) | `shipping:labels` + `orders:fulfill` | per label | |
| `shipment_label.void` | `id`, `reason?` | label | `shipping:labels` | `shipment.label.voided` | `VOID_NOT_ALLOWED` (already in transit / window), `CAPABILITY_NOT_SUPPORTED` |
| `shipment_label.get` | `id` | label + parcels + tracking events | `orders:read` | | |
| `shipment_label.list` | filter `{order_id, fulfillment_id, return_id, carrier_account_id, status[], tracking_status[], is_return, created_from/to}` | labels | `orders:read` | | |
| `shipment_label.download` | `id`, `format?` (if adapter supports re-render) | signed URL (15 min) | `orders:read` | | |
| `shipment_label.merge_print` | `ids[≤200]` | signed URL of merged PDF/ZPL | `orders:read` | | `MIXED_FORMATS` |
| `shipment.list` | filter `{kind, order_id, fulfillment_id, carrier, carrier_account_id, service_code, channel_id, label_status[], tracking_status[], is_return, is_stuck, created_at, delivered_at}`, `search` (tracking or order number), sort `created_at`, `last_update_at`, `estimated_delivery_on` | shipments (§12.10): labels, and fulfillments with a tracking number or tracking events but no live label (`kind: manual`) | `orders:read` | | Channel-restricted callers see only their channels |
| `shipment_tracking.list_events` | `label_id` or `fulfillment_id` or `order_id` | events | `orders:read` | | |
| `shipment_tracking.add_event` | `fulfillment_id`/`label_id`, `status`, `occurred_at`, `description?`, `location?` | event | `orders:fulfill` | `shipment.tracking.updated` | Manual status (e.g. own-fleet delivery) |
| `shipment_tracking.refresh` | `label_id` | events (forces poll) | `orders:read` | | Rate-limited 1/min per label |
| `shipment_tracking.ingest` | `carrier_account_id`, `events[≤500]` normalized | `{ingested, duplicates}` | `shipping:tracking_ingest` (apps) | as ingest | For app-based carriers |

### 9.7 Storefront API

| Op | Input | Output | Auth | Notes |
|---|---|---|---|---|
| `checkout.delivery_options` (F15 op; F17 resolver) | `checkout_id` | `DeliveryOption[]` (available only) + `free_shipping` + `requires_shipping` | checkout token | Unavailable options are omitted; `explanations` never exposed |
| `shipping.estimate` | `channel`, `destination {country, postal_code?}`, `lines[{variant_id, quantity}]` ≤ 50 (PDP: single variant qty 1) | options with price & estimate (no app methods unless app opts in) | publishable | For PDP "Delivery by Thu" / cart estimator; cached 5 min per input hash |
| `shipping.free_shipping_threshold` | `channel`, `country?`, `subtotal?` or `checkout_id` | `{threshold, remaining, is_qualified, method_name}` | publishable | §8.12 |
| `pickup_points.search` | `provider` or `shipping_method_id`, `near {lat,lng} | {postal_code, country, city?} | {address}`, `radius_km ≤ 50`, `limit ≤ 100`, `filters {types, cod, open_now}`, `checkout_id?` (parcel fit) | `[{id: "inpost:WAW23M", name, type, address, latitude, longitude, distance_km, location_description, opening_hours, is_24_7, services}]` | publishable | |
| `pickup_points.get` | `id` | point | publishable | |
| `checkout.set_delivery` (F15 op) | `checkout_id`, `option_id`, `pickup_point_id?` | checkout | checkout token | F17 `delivery.validate_selection` checks BR-F17-18/28 |
| `order.tracking` (F18 op; F17 resolver) | `order token` or customer token + `order_id` | `[{fulfillment_number, carrier, tracking_number, tracking_url, status, status_at, estimated_delivery_on, delivered_at, pickup_point?, events: [{status, description, location.city, occurred_at}]}]` | customer/order token | Events limited to last 50 per label |
| `return.get_label` (F18 op) | return token | signed URL / return_code / QR | customer/return token | Only own return |

### 9.8 Carrier Adapter Contract (implemented by F24 connectors or apps)

All calls carry `{environment_id, carrier_account_id, mode: test|live, idempotency_key}`; adapters must be stateless and idempotent for `purchase_label` per idempotency key.

| Function | Input | Output | Notes |
|---|---|---|---|
| `describe()` | — | `{carrier, display_name, capabilities{…}, services[{code, name, fulfillment_type, supports_cod, supports_insurance, supports_return, max_parcel, package_sizes}], label_formats[], tracking_map{raw→normalized}, void_window_hours, dim_divisor_default}` | Cached per connection |
| `validate_credentials()` | — | `{ok, account_info?, error?}` | `carrier_account.test` |
| `quote_rates(req)` | `{service_codes?, origin, destination, parcels[{l,w,h mm, weight g}], declared_value, cod?, ship_date, currency_hint}` | `[{service_code, amount, currency, transit_days_min?, transit_days_max?, estimated_delivery_on?, rate_reference?, expires_at?, surcharges[]}]` | ≤ 8 s; F17 timeout per method |
| `purchase_label(req)` | `{service_code, sender, recipient{address, email, phone, name, company}, pickup_point_id?, parcels[], reference, declared_value?, insurance_amount?, cod_amount?, signature_required?, label_format, label_size, customs?{contents_type, items[{description, hs_code?, origin_country, quantity, value, weight_g}]}, rate_reference?}` | `{external_shipment_id, tracking_number, tracking_url, parcels[{tracking_number}], label: {format, content_base64 | url}, cost{amount, currency, breakdown[]}, additional_documents[]}` | Must be idempotent by key |
| `create_return_label(req)` | as purchase + `{return_reason?, paperless: bool}` | as purchase + `return_code?` | |
| `void_label(shipment)` | `{external_shipment_id, tracking_number}` | `{status: voided|rejected|pending, refund_status?}` | |
| `track(numbers[])` | ≤ 50 tracking numbers | `[{tracking_number, events[{raw_code, raw_text, description, occurred_at, location}], estimated_delivery_on?}]` | |
| `parse_webhook(headers, body)` | raw | `{verified: bool, events[]}` | Signature verification mandatory |
| `search_pickup_points(query)` | `{country, lat?, lng?, postal_code?, city?, radius_km, types[], limit}` | points[] | live search |
| `sync_pickup_points(country, cursor?)` | | `{points[], next_cursor?}` | full/delta sync |
| `schedule_pickup(req)` (v1.1) | | | declared only |

Normalized adapter errors: `CARRIER_AUTH_FAILED`, `CARRIER_UNAVAILABLE` (timeout/5xx), `CARRIER_RATE_LIMITED`, `CARRIER_VALIDATION` (with `field_errors[{field, message}]` e.g. `recipient.phone`), `CARRIER_SERVICE_UNAVAILABLE` (route not served), `CARRIER_RATE_EXPIRED`, `CARRIER_VOID_REJECTED`.

App-based carriers (`carrier = custom_app`): the same functions are invoked as sync webhooks `carrier.quote_rates`, `carrier.purchase_label`, `carrier.void_label`, `carrier.track`, `carrier.search_pickup_points` registered by the app (F04), payloads identical to the table above.

### 9.9 Sync extension points (owned by F17, registered in F04)

| Name | When | Request payload | Response | Timeout | Failure policy |
|---|---|---|---|---|---|
| `shipping.list_methods_for_checkout` | During `list_delivery_options` for each subscribed app (and for `external_app` methods in matched zones) | `{checkout: {id, channel, currency, destination, lines[{variant_id, sku, quantity, unit_price, weight_g, dims}], subtotal, total_weight_g, customer?{id, email, groups}}, zones[{id, name}], purpose}` | `{methods: [{id, name, description?, amount, currency, minimum_delivery_days?, maximum_delivery_days?, tax_class_id?, requires_pickup_point?, metadata?}]}` (≤ 50) | 5 s (max 10) | Fail-open: cached response ≤ TTL else omit |
| `checkout.filter_shipping_methods` | After options computed (checkout) | `{checkout{…}, options[{id, type, name, price}]}` | `{excluded_methods: [{id, reason}]}` | 5 s | Fail-open (no filtering) |
| `order.filter_shipping_methods` | Draft orders / order edits | `{order{…}, options[]}` | same | 5 s | Fail-open |

Example `shipping.list_methods_for_checkout` response:

```json
{
  "methods": [
    { "id": "sameday-wro", "name": "Same-day courier (Wrocław)", "amount": "24.90", "currency": "PLN",
      "minimum_delivery_days": 0, "maximum_delivery_days": 0, "tax_class_id": "txc_standard",
      "metadata": { "zone": "WRO-1" } }
  ]
}
```

### 9.10 Internal contracts (in-process)

| Function | Caller | Purpose |
|---|---|---|
| `F17.zones_covering(channel_id, address)` | F10 | §8.1 |
| `F17.estimate_transfer_arrival(from_wh, to_wh, now)` | F10 | Pickup ready date for `all_warehouses` C&C |
| `F17.list_delivery_options(ctx)` | F15, F18 | §8.4 |
| `F17.quote(option_id, ctx)` | F15 (price recalculation step 5) | Returns current price + estimate for the selected option; `OPTION_NO_LONGER_AVAILABLE` if ineligible |
| `F17.validate_selection(option_id, pickup_point_id?, ctx)` | F15 checkout complete | BR-F17-18/28 |
| `F17.snapshot(option, pickup_point)` | F15/F18 | Delivery snapshot JSON for checkout_delivery / sales_order.delivery |
| `F17.free_shipping_progress(ctx)` | F15, F11, F13 | §8.12 |

### 9.11 MCP specifics
- All admin ops are tools; destructive: `shipping_zone_delete`, `shipping_method_delete`, `carrier_account_delete`, `shipment_label_void`, `shipment_label_purchase`/`bulk_purchase` (cost-incurring, flagged `destructiveHint: true` and `costHint: true`), read-only: list/get/simulate/quote.
- Composite tools:
  - `delivery_explain_options` — wraps `delivery.simulate`; returns a table "method → offered? → reason → price → estimate".
  - `shipping_set_free_shipping_threshold` — `{channel, amount, method_ids? | all}` sets `free_above` on listings (dry run diff first).
  - `shipment_label_bulk_purchase` — requires `dry_run` first in the same session (tool refuses with `DRY_RUN_REQUIRED` unless a preview for the same input hash was produced < 10 min ago) to avoid accidental spend.

---

## 10. Events

### 10.1 Emitted

| Event | Trigger | Payload notes | Consumers |
|---|---|---|---|
| `shipping.zone.created` / `updated` / `deleted` | zone ops | zone snapshot (countries, warehouse_ids, channel_ids) + `changes` | W, F10 (cache), F15 (re-quote active checkouts lazily) |
| `shipping.zone.warehouses_changed` | assign/unassign warehouses | `{zone_id, warehouse_ids}` | W, F10 |
| `shipping.zone.channels_changed` | assign/unassign channels | `{zone_id, channel_ids}` | W, F10 |
| `shipping.method.created` / `updated` / `deleted` | method ops | method snapshot incl. listings | W, F15 (invalidate quotes) |
| `shipping.package.created/updated/deleted` | | package | W |
| `carrier_account.created/updated/deleted` | | account (no secrets) | W |
| `carrier_account.health_changed` | health transition | `{id, from, to, last_error}` | W, A (staff alert) |
| `pickup_point.sync_completed` | sync job | `{carrier_account_id, provider, countries, upserted, removed}` | W |
| `shipment.label.purchased` | §8.14 | `{label_id, order_id, fulfillment_id?, return_id?, is_return, carrier, service_code, tracking_number, tracking_url, parcels_count, cost{amount,currency}}` | W, N |
| `shipment.label.failed` | | `{label_id, order_id, fulfillment_id, error_code, error_message}` | W, A |
| `shipment.label.voided` | | `{label_id, order_id, void_refund_status}` | W |
| `shipment.tracking.updated` | every normalized status change on a label/fulfillment | `{label_id?, fulfillment_id?, return_id?, order_id, carrier, tracking_number, status, previous_status, exception_reason?, occurred_at, location?, estimated_delivery_on?}` | W |
| `shipment.in_transit` | first in_transit | as above | A (shipping confirmation journeys) |
| `shipment.out_for_delivery` | | as above | A |
| `shipment.available_for_pickup` | | as above + `pickup_point {name, address, pickup_code?}` (pickup code only if adapter provides; flagged secret for webhooks without `orders:read`) | A |
| `shipment.delivered` | all parcels delivered | as above + `delivered_at` | A, N, F18 |
| `shipment.exception` | | as above + `exception_reason` | A, W |
| `shipment.returned` | | as above | A, W, F18 |

`order.fulfillment.shipped` / `order.fulfillment.delivered` (core catalog) are emitted by **F18** as a result of F17 calling `fulfillment.mark_shipped/mark_delivered` — F17 does not emit them.

Example `shipment.delivered`:

```json
{
  "type": "shipment.delivered", "subject": { "type": "shipment_label", "id": "lbl_8Hq…" },
  "data": {
    "label_id": "lbl_8Hq…", "fulfillment_id": "ful_…", "order_id": "ord_…", "is_return": false,
    "carrier": "inpost", "tracking_number": "6200123456789012345678",
    "status": "delivered", "previous_status": "available_for_pickup",
    "occurred_at": "2026-12-05T17:42:10+01:00", "delivered_at": "2026-12-05T16:42:10Z",
    "location": { "city": "Warszawa", "facility": "WAW23M" }
  }
}
```

### 10.2 Consumed

| Event | From | Reaction |
|---|---|---|
| `warehouse.updated` (address/calendar/geo) / `warehouse.deleted` | F10 | invalidate estimate cache; delete `shipping_zone_warehouse` rows on delete; local-delivery methods with deleted origin → `is_active = false` + warning |
| `channel.updated` (countries) | F05 | recompute coverage warnings; default zone coverage changes |
| `channel.currency_changed` (via provider hook) | F05 | listings & tiers per strategy (§5.7) |
| `product.deleted` | F07 | cascade exclusion rows (FK) |
| `order.fulfillment.cancelled` | F18 | if labels `purchased` and not in transit → staff prompt "Void label?" (no auto-void); tracking polling continues until void/terminal |
| `order.return.approved` | F18 | if return policy auto-generates labels (F18 `channel_order_settings.return_label_mode = auto`) → `purchase_return` |
| `app.deleted` / `app.deactivated` | F04 | external_app methods → `is_active = false`; custom_app carrier accounts → `failing` |
| `integration_connection.updated` (credentials) | F24 | re-run `validate_credentials`, update health |

---

## 11. Permissions

| Code | Description | Default roles |
|---|---|---|
| `shipping:read` | View zones, methods, packages, carrier accounts (no secrets), simulate | All store roles |
| `shipping:write` | Create/update zones, methods, listings, tiers, rules, packages | Store admin, Order manager |
| `shipping:delete` | Delete zones & methods | Store admin |
| `shipping:carriers` | Manage carrier accounts, sync pickup points (credentials additionally need `integrations:write`) | Store admin |
| `shipping:labels` | Quote, purchase, void labels (incurs cost) | Store admin, Order manager |
| `shipping:tracking_ingest` | Push tracking events (apps) | Apps only |

Label download and tracking read rely on `orders:read`; return labels on `returns:write` (F18). Channel-restricted staff see methods' listings only for their channels and labels only for orders of their channels.

---

## 12. Dashboard UI

Navigation: **Settings → Shipping** with tabs *Zones* (default), *Carriers*, *Packages*, *Test shipping*. Labels and tracking are surfaced inside **Orders** (F18 order detail, fulfill dialog) and **Orders → Shipments** list (F17-provided screen under F18 nav).

### 12.1 Zones list — `Settings › Shipping › Zones`

- Header: "Shipping zones", primary **Create zone**, secondary **Coverage report** (opens §12.3 panel for a selected channel).
- Optional map overview (toggle "Map"): world choropleth coloring countries by zone (hover tooltip: zone names, specificity); countries in channel without coverage hatched red.
- Table columns: Name (link; badges *Default*, *Inactive*), Countries (flags, first 6 + "+n"; tooltip full list; icon if postal/subdivision restricted), Channels (chips), Warehouses (count, tooltip names; red "0" with warning icon), Methods (count; tooltip names + rate types), Price range (min–max per channel currency, e.g. "0–29.99 PLN"), Updated.
- Filters: search (name, country name/code), Channel, Country, Warehouse, Has default, Active.
- Sort: Name, Updated.
- Bulk actions: Activate, Deactivate, Assign to channel, Delete.
- Empty state: "Set up where you ship. Create zones for groups of countries, then add delivery methods and prices." CTA **Create zone**, link "Use a template" → templates: *Poland domestic*, *EU*, *Rest of world* (prefilled countries).

### 12.2 Zone detail — `Settings › Shipping › Zones › {zone}`

Layout: left main column, right sidebar.

**Card "General"**: Name (text, required: "Zone name is required"; unique: "A zone with this name already exists"), Description (textarea), switch *Default zone (rest of world)* — when on, the Countries card is replaced by an info box "Covers all countries of the assigned channels not covered by other zones"; switch *Active*.

**Card "Countries"**
- Country picker: searchable multi-select grouped by continent with "Select all EU" / "Select all Europe" quick actions; selected countries show as rows.
- Map preview (selected countries highlighted; click a country on map to toggle).
- Each country row (expandable): flag + name; "Entire country" (default) or **Restrict** menu:
  - *Regions* — multi-select of `country_subdivision` (e.g. Polish voivodeships, US states).
  - *Postal codes* — two tag inputs "Include only" and "Exclude", each accepting patterns (exact, `prefix*`, `start..end`, `re:`) with inline validation ("Invalid range: both ends must have the same length"); helper text with examples per country format (from F05 `postal_code_examples`); **Paste list** (one per line, ≤ 500).
  - Row shows a specificity badge (*Country*, *Regions*, *Postal codes*).
- Inline overlap validation on save: error banner listing conflicts "Germany is already covered by zone 'EU' in channel 'EU – EUR'. Restrict by postal codes or remove it from one zone."

**Card "Shipping methods"** (list within zone)
- Columns: drag handle (sort), Name, Type (fulfillment icon: truck / locker / store / scooter), Rate (badge: Flat, By weight, By price, Per item, Table, Free, Carrier, App), Price per channel (e.g. "PL 13.99 · free > 199"), Weight limits, Estimate ("1–2 days"), Active switch.
- Row actions: Edit, Duplicate, Deactivate, Delete.
- **Add method** button → method type chooser modal (cards): *Courier / ship to address*, *Parcel locker / pickup point*, *Local delivery*; then rate type chooser: *Flat rate*, *By weight*, *By order value*, *Per item*, *Rate table (weight × destination)*, *Free shipping*, *Live carrier rates*, *From app* — each card shows a one-line explanation; continue → method editor (§12.4).

**Right sidebar**
- Card "Channels": checkbox list of channels; warning badge on channels whose countries don't intersect the zone ("No zone country is sold in this channel").
- Card "Warehouses": multi-select warehouses that ship to this zone; warning if empty ("Customers in this zone can't receive tracked products").
- Card "Metadata".

Footer: Save bar; Delete zone (confirm modal: "Delete zone 'EU' and its 6 shipping methods? Active checkouts using these methods will need to choose again." — blocked variant lists `DEPENDENCY` details).

### 12.3 Coverage report panel
Select channel → table: Country, Covered by (zone chips with specificity), Default used (✓), Methods available (count), Warehouses able to ship (count), Warnings (gaps, same-specificity overlaps, zones with no warehouses). Export CSV.

**Implementation note (2026-12-24).** Coverage is a page (`/settings/shipping/coverage`), one of the tabs of Shipping (Zones · Carriers · Packages · Coverage · Test shipping), with a full-size table. Test shipping is the page `/settings/shipping/test`.

### 12.4 Method editor (drawer full-height, or page `…/methods/{id}`)

Sections rendered according to `fulfillment_type` and `rate_type`.

**Section "Basics"**
| Field | Editor | Validation |
|---|---|---|
| Name | text + translation icon | required, ≤ 200 |
| Internal name | text | ≤ 200 |
| Description | rich text editor (F25 component; limited blocks: paragraph, list, link) | ≤ 20 blocks |
| Fulfillment type | segmented (Ship to address / Pickup point / Local delivery) — changeable only before first save | |
| Active | switch | |
| Tax class | select (F12 tax classes) with "Default shipping tax" option | |

**Section "Pricing"** — per channel tabs (one tab per channel the zone is assigned to; tab shows currency). Toggle "Offer in this channel" (creates/removes listing). Content by rate type:
- *Flat*: Price (money input, currency suffix; help "Enter gross price" or "net price" from F12 channel tax config).
- *Per item*: First item price, Each additional (money), Count by (units/lines radio).
- *By weight* / *By order value*: tier table editor: columns From (inclusive), To (exclusive; empty = and above), Price, + optional "per additional" (amount + per size, e.g. "+2.00 per 1 kg"); add tier button; auto-sorted; validation inline "Ranges overlap with row 2", "‘To’ must be greater than ‘From’"; weight inputs use store weight unit (converted to grams); a chart preview (price vs weight) under the table. Actions: Copy tiers from another channel (with currency conversion option), Import CSV.
- *Table*: dimension select (weight / order value / items), destination granularity select; grid editor with columns Destination (country select / region select / postal pattern), From, To, Price, Per additional; grouping by destination; Import/Export CSV (columns per §9.3).
- *Free*: info text; "Minimum order value" field acts as threshold.
- *Live carrier rates*: Carrier account select (only accounts with `rates` capability) → Service select (from account services) → Markup % / fixed, Rounding select (with live examples "31.20 → 34.99"), Fallback price (required when "If carrier is unavailable" = *Use fallback price*), radio "If carrier is unavailable: Use fallback price / Hide method", Cache duration, "Use carrier delivery estimate" switch.
- *From app*: App select (apps declaring `shipping.list_methods_for_checkout`), info "Methods and prices are provided by the app at checkout", cache TTL.
- Common for all (per channel): Minimum order value, Maximum order value, Free shipping above (money; help "Based on subtotal after discounts"), Handling fee, Enabled switch.

**Section "Conditions"**
- Weight range: min/max (unit-aware inputs).
- Use dimensional weight: switch + divisor (number, placeholder from carrier "5000").
- Parcel limits (shown for pickup point methods or when toggled "Limit parcel size"): max L/W/H, max parcels; quick presets for InPost A/B/C, DHL POP, Orlen.
- Postal code rules: table (Country select (zone countries or All), Include/Exclude select, Pattern, Note), **Paste list**, validation per row.
- Excluded products: product picker (search, filter by category/type/collection), list with remove; count badge; "Exclude all products in category…" helper that bulk-adds current products (static snapshot; tooltip explains future products are not auto-excluded).
- Requires phone (switch), Allows cash on delivery (switch).

**Section "Delivery time"**
- Processing time: "Use warehouse settings" (default) or override days.
- Cutoff: "Use warehouse cutoff" or override time.
- Transit: min/max business days.
- Delivery days: weekday chips (Mon–Sun).
- Live preview: "Order now (Wed 15:10, Warsaw DC) → arrives Fri 4 Dec – Mon 7 Dec".

**Section "Carrier & labels"** (ship_to_address & pickup_point): Carrier account, Service (for labels; can differ from rate service), Pickup point provider + types (pickup methods), Default package (select from packages), Default label format, Insurance by default, Signature required.

**Section "Local delivery area"** (local_delivery only): Origin warehouse select (must have coordinates, else inline error with link "Add coordinates"), Mode radio Radius / Postal codes; radius slider/number with map preview drawing the circle around the warehouse; postal list tag input; Same-day cutoff time; Days offset; Courier instructions note. Info: "Time slots are coming soon."

Validation on save: highlights section with errors; top error summary; `ZONE_NOT_IN_CHANNEL` → "This zone isn't assigned to channel X — assign it in the zone sidebar first".

### 12.5 Carriers — `Settings › Shipping › Carriers`

- List: Name, Carrier (logo), Mode (Test/Live badge), Services enabled (count), Capabilities icons (rates, labels, tracking, pickup points, returns), Health (dot: ok/degraded/failing/unknown + last check), Methods using (count).
- **Connect carrier** → catalog modal (F24 integration_definitions with category `shipping`): logos grid (InPost, DHL, DPD, GLS, UPS, FedEx, Poczta Polska, Orlen Paczka, Sendcloud, Furgonetka, Shippo, EasyPost, "Custom app"); choosing one opens connection form generated from the integration config schema (API key/token fields as secret inputs shown masked "••••1234" after save, account number, sandbox toggle) → **Test connection** → success shows services list.
- Account detail page: General (name, mode, account number), Services table (enable switch, name, type, COD, insurance, return support, default package select), Label defaults (format, size), Sender address (Warehouse of fulfillment / Custom address form), Dimensional weight divisor, Tracking (poll interval, "Track manually entered numbers" switch; webhook URL to copy with instructions when carrier supports webhooks), Pickup points (sync status, last sync, counts per country, **Sync now**), Health (last error, recent call log link → F24 `integration_log`).
- Delete: confirm; blocked if methods reference it (list with links).

### 12.6 Packages — `Settings › Shipping › Packages`

- Table: Name, Type, Inner dimensions (L×W×H in store unit), Outer, Tare weight, Max weight, Carrier codes (chips), Default (radio), Active.
- Create/Edit modal fields per §5.11 with unit-aware numeric inputs; validation "Outer dimensions must be greater than or equal to inner dimensions".
- Empty state: "Add the boxes you ship in to get accurate parcel counts and carrier rates." CTA **Add package**, quick-add presets (InPost A/B/C, Small/Medium/Large box).

### 12.7 Test shipping — `Settings › Shipping › Test shipping`

Simulator form: Channel, Destination (country, region, postal code, city, street — or "Pick customer address"), Cart builder (variant picker with quantities; or "Load checkout by id"), Subtotal override, Date/time override. Result table: Method, Zone, Offered (✓/✗), Reason (human message for code, e.g. "Order value 150 PLN is below minimum 200 PLN"), Price (and original), Estimate, Packing summary (parcels × box, billable weight). Expand row → full explanation JSON. Same data as MCP `delivery_explain_options`.

### 12.8 Label purchase dialog (from F18 fulfillment card or fulfill dialog)

Trigger: button **Buy shipping label** on a fulfillment (or checkbox "Buy label" in the fulfill dialog).

Layout (modal, 2 steps):
1. **Shipment details**
   - Ship from (read-only warehouse address, or custom per account).
   - Ship to (order shipping address or selected pickup point with name/address/ID; "Change pickup point" opens the pickup-point search map, §12.9).
   - Recipient phone & email (prefilled; required markers per carrier).
   - Parcels editor: rows prefilled from packing (§8.7): package select (or custom dims), L/W/H, weight (prefilled with items weight + tare), items assignment (drag items between parcels or quantity steppers per line), add/remove parcel (max per service).
   - Options: insurance (switch + amount, default order subtotal), COD amount (prefilled when order paid by COD; read-only from F16 transaction), signature, reference (default `#1042-1`), label format & size.
   - Customs section (non-EU destinations): contents type, per-line description/HS code/origin country (prefilled from product metadata keys `hs_code`, `country_of_origin` if present).
2. **Choose service** — table of quotes (`shipment_label.quote`) across eligible carrier accounts: Carrier logo, Service, Price (cost to merchant), Delivery estimate, badges (Cheapest, Fastest, Matches customer's choice). Preselected: the service mapped from the order's shipping method. Footer shows "Customer paid 13.99 PLN for shipping".
   - **Buy label** → spinner → success: label preview thumbnail, tracking number, buttons **Print** (opens PDF / sends ZPL to configured printer via F25 print helper or downloads `.zpl`), **Download**, **Done**. Checkbox "Mark as shipped" (default per `mark_shipped_on_label_purchase`), "Notify customer" (default on → F18 sends shipping confirmation).
   - Error state: carrier field errors mapped to inputs ("Recipient phone: invalid format for InPost"), generic error banner with "Retry".

Bulk label purchase (Orders list bulk action): modal summarizing N fulfillments, grouping by carrier/service (from method defaults), total estimated cost (dry run), list of items needing attention (missing phone, oversize) → **Buy N labels** → progress → **Print all** (merged file).

Label actions on fulfillment card: View/Print, Void (confirm "Void label 6200…? The carrier may refund the cost."), Track (opens tracking timeline drawer), Buy additional label.

### 12.9 Pickup point picker (dashboard & reference for storefront)

Map (OSM tiles via F25 map component) + list; search box (address/postal code); filters: type (locker/shop/post office), open now, COD, 24/7; list shows name, ID, address, distance, hours summary; selecting a point shows details and **Select**. Used in: label dialog, draft order delivery selection, order delivery change.

### 12.10 Shipments list — `Orders › Shipments`

The page is a tab of the Orders area (`/shipments`), not a sidebar link of its own. It works without a carrier account: a tracking number typed on a fulfillment, or a status added by hand, makes a shipment. The status of such a manual shipment is its latest tracking event; without one it follows the fulfillment (shipped = in transit, delivered = delivered).

- Columns: Created, Order # (link), Fulfillment #, Carrier/Service, Tracking number (copy + external link), Parcels, Status (label status), Tracking status (badge colors: label created gray, in transit blue, out for delivery indigo, ready for pickup purple, delivered green, exception red, returned orange), Last update, Est. delivery, Cost (perm `orders:read`), Return (badge).
- Filters: tracking status (chips incl. *Exceptions*, *Stuck — no update in 3+ days*), carrier account, service, is return, created range, delivered range, channel.
- Tabs: All, On the way, Exceptions, Stuck, Delivered.
- Bulk actions: Print labels, Refresh tracking, Export.
- Row click → drawer: label details, parcels, tracking timeline (vertical: status icon, description, location, time), raw events toggle, actions (Void, Download, Add manual event).
- Empty: "Labels you buy and tracking numbers you add appear here."

### 12.11 Home widget (F25)
"Delivery exceptions" — count of labels with latest status `exception` or stuck > 3 days, link to filtered Shipments list.

---

## 13. Edge cases & failure modes

| # | Case | Behaviour |
|---|---|---|
| E1 | Address without postal code in a country that uses them | Specificity-3 zones and include-postal methods skipped; F15 should require postal per F05 rules — options still computed with country-level zones. |
| E2 | Two zones for PL, both whole-country, same channel | Rejected `ZONE_OVERLAP` at save/assignment. |
| E3 | PL whole-country zone + "Warsaw" postal zone in same channel | Warsaw addresses get only Warsaw zone methods (specificity 3 wins). Merchants wanting both must duplicate general methods into the Warsaw zone — documented in UI help. |
| E4 | Destination country not in any zone and no default zone | No options; F15 problem `NOT_DELIVERABLE`. |
| E5 | Cart with only digital items | `requires_shipping = false`; F15 skips delivery step. |
| E6 | Mixed cart (digital + physical) | Only physical lines count for weight/size; subtotal threshold uses all non-gift-card lines (BR-F17-14). |
| E7 | Variant without weight | Weight 0 (F07 fallback chain); weight-tiered methods use 0 → first tier; dashboard data-quality report (F07) highlights missing weights. |
| E8 | Item larger than every package | Methods with parcel limits ineligible (`PARCEL_TOO_LARGE`); methods without limits: packing uses a virtual box with the item's own dimensions. |
| E9 | Carrier API down at checkout | Fallback price (estimated flag) or hidden; breaker prevents latency pile-up; checkout p95 respected. |
| E10 | Quote expires between selection and payment | F15 re-quotes at completion; price change ⇒ `CHECKOUT_PRICE_CHANGED` (F15) unless within tolerance 0 (strict). |
| E11 | Customer selects locker that was removed after selection | `validate_selection` fails `PICKUP_POINT_INCOMPATIBLE` (status ≠ active) → shopper must pick again. |
| E12 | App returns method in wrong currency | Dropped, logged in developer logs. |
| E13 | Label purchase succeeded at carrier but response timed out | Retry with same idempotency key → adapter returns the existing shipment (contract requirement); if adapter can't, label stays `failed` with `error_code = CARRIER_UNAVAILABLE` and the dashboard shows "Check carrier portal before retrying"; reconciliation via `external_shipment_id` lookup when adapter supports `find_by_reference` (optional). |
| E14 | Webhook events for unknown tracking number | Stored in integration_log only (not in tracking table), counted as `unmatched`. |
| E15 | Tracking says delivered, customer claims not received | Staff can add manual `exception` event; F18 can reopen (support case); F17 never reverts delivered automatically. |
| E16 | Fulfillment cancelled after label purchase | Label not auto-voided (BR consumed event); prompt to void; if parcel later scanned in transit, tracking still ingested and order event logged. |
| E17 | Holiday list empty, Sunday-only carrier days misconfigured (empty array) | Validation prevents empty `delivery_weekdays`/`business_days`. |
| E18 | Channel currency changed with `clear_prices` | Listings disabled; methods disappear until prices re-entered; dashboard banner on zone pages. |
| E19 | Multi-parcel with one parcel delivered and one lost | Label status remains latest non-delivered (exception); F18 not marked delivered; staff resolves. |
| E20 | Same tracking number used by two orders (manual entry mistake) | Tracking events attach to all matching fulfillments; warning on second entry (`DUPLICATE_TRACKING_NUMBER` warning from F18). |
| E21 | Local delivery geocoder returns low-precision result (postal centroid) | Accepted if precision ≥ postal; distance computed from centroid; explanation includes `geocode_precision`. |
| E22 | Daylight-saving change on cutoff day | All calendar math in warehouse tz with date arithmetic on local dates (no fixed 24 h offsets). |

---

## 14. Non-functional

| Area | Requirement |
|---|---|
| Latency | `list_delivery_options` without live rates/app calls p95 < 60 ms for ≤ 50 lines, ≤ 30 methods; with live rates: bounded by `timeout_ms` (default 4 s) executed **in parallel** across methods/apps; overall budget 8 s hard cap (01 §15 excludes sync webhooks from the 500 ms target). |
| Caching | Zone/method configuration cached per environment (invalidated by events, TTL 60 s); live rate cache per request hash; external app response cache per checkout hash; geocode cache 30 days; pickup-point search results 5 min per query. |
| Limits | Zones per env 500; countries per zone 250; methods per zone 100; tiers per method×channel 500; postal rules per method 2 000; excluded products per method 10 000; packages 200; carrier accounts 50; labels per fulfillment 20; parcels per label 50. |
| Pickup points | Directory up to 100 000 points per provider per env (InPost PL ≈ 25 000); search p95 < 100 ms. |
| Retention | Labels: 10 years (accounting) — label files 2 years then purged (asset deleted; metadata retained); tracking events 2 years; pickup points: removed points purged after 90 days. |
| Security | Carrier credentials only in F24 secret store (`secret_ref`); label assets private; webhook signature verification mandatory; PII in labels (addresses/phones) follows order PII anonymization (F14/F18): anonymization job redacts `recipient_address`, `recipient_phone`, `recipient_email` on labels and purges label assets for anonymized orders. |
| Reliability | Label purchase executed outside DB transactions holding locks; idempotent; async mode for bulk. Tracking ingestion at-least-once with dedupe. |
| Observability | Metrics per carrier account: rate latency/error rate, breaker state, label failures, tracking lag (event occurred_at → received_at), stuck shipments. |

---

## 15. Acceptance criteria

- **AC-F17-01** Given zones "Poland" (PL, whole) and "EU" (DE, AT) both assigned to channel EU, when adding PL to "EU", then `ZONE_OVERLAP` is returned.
- **AC-F17-02** Given zone "Poland" (PL whole) and zone "Tricity" (PL, postal include `80-*`, `81-*`) in channel PL, when listing options for postal `81-300`, then only Tricity zone methods are returned; for `00-950` only Poland zone methods.
- **AC-F17-03** Given a default zone in channel EU and no zone covering FR, when the destination is FR (a channel country), then default-zone methods are returned.
- **AC-F17-04** Given flat 13.99 with `free_above` 199 and subtotal after discounts 199.00, then price is 0.00 with `is_free_by_threshold = true` and `original_price` 13.99.
- **AC-F17-05** Given weight tiers 0–5000 g 16.99 and 5000–10000 g 21.99, when billable weight is exactly 5000 g, then price is 21.99 (max exclusive, min inclusive).
- **AC-F17-06** Given per-item first 9.99, additional 4.00, when cart has 3 units, then price is 17.99.
- **AC-F17-07** Given table rate with PL any 19.99 and PL `84-1*` 39.99 for the same weight range, when postal is `84-150`, then 39.99.
- **AC-F17-08** Given method postal rule exclude `84-150`, then the method is not offered for `84-150` with explanation `POSTAL_EXCLUDED`.
- **AC-F17-09** Given an excluded product in the cart, then the method is not offered with `PRODUCT_EXCLUDED`.
- **AC-F17-10** Given `min_order_value` 100 and subtotal 99.99, then `ORDER_VALUE_TOO_LOW`.
- **AC-F17-11** Given dimensional weight with divisor 5000 and a single 40×30×20 cm parcel weighing 3 kg, then billable weight is 4.8 kg.
- **AC-F17-12** Given a locker method with max parcel 640×380×410 mm and an item 700×100×100 mm, then the method is not offered (`PARCEL_TOO_LARGE`).
- **AC-F17-13** Given carrier-calculated with +10 % and `up_to_99`, carrier quote 31.20 PLN, handling 2.00, then price is 36.99.
- **AC-F17-14** Given carrier API timeout and `on_failure = fallback_price` 25.00, then the option is returned with price 25.00 and `is_estimated_price = true`.
- **AC-F17-15** Given 5 consecutive carrier failures, then subsequent requests within 60 s do not call the carrier and the account health becomes `degraded`.
- **AC-F17-16** Given an app subscribed to `shipping.list_methods_for_checkout` returning one method, then the option id is `app:<app_id>:<method id>`; when the app times out and a cached response < TTL exists, cached methods are returned; otherwise omitted.
- **AC-F17-17** Given `checkout.filter_shipping_methods` excludes `shm_X`, then `shm_X` is not offered to the storefront.
- **AC-F17-18** Given warehouse cutoff 14:00 Europe/Warsaw, processing 1, Mon–Fri, transit 1–2, carrier Mon–Sat, when an order is placed Thu 2026-12-03 15:10 local, then estimate is min 2026-12-08, max 2026-12-09.
- **AC-F17-19** Given a holiday on the computed ship-by date, then ship-by moves to the next business day.
- **AC-F17-20** Given a pickup-point method and no point selected, when completing checkout, then `PICKUP_POINT_REQUIRED`.
- **AC-F17-21** Given a pickup point search near Warsaw center radius 2 km, then results are sorted by distance and only `active` points of the provider are returned.
- **AC-F17-22** Given local delivery radius 15 km and a destination geocoded 16 km away, then `OUTSIDE_DELIVERY_AREA`.
- **AC-F17-23** Given free-shipping thresholds 199 (InPost) and 299 (DHL) and subtotal 150, then `free_shipping_threshold` returns threshold 199, remaining 49.
- **AC-F17-24** Given a fulfillment in `fulfilled`, when a label is purchased successfully, then label status `purchased`, the fulfillment receives the tracking number and `shipment.label.purchased` is emitted.
- **AC-F17-25** Given a repeated purchase call with the same idempotency key, then the same label is returned and the carrier is not called twice.
- **AC-F17-26** Given a label whose tracking status is `in_transit`, when void is requested, then `VOID_NOT_ALLOWED`.
- **AC-F17-27** Given a tracking webhook with status `delivered` for all parcels, then label `delivered_at` is set, F18 `fulfillment.mark_delivered` is invoked and `shipment.delivered` emitted once even if the webhook is delivered twice.
- **AC-F17-28** Given an older `in_transit` event arriving after `delivered`, then the label status stays `delivered`.
- **AC-F17-29** Given a return label purchased for return R and tracking `delivered`, then F18 `return.mark_arrived` is invoked.
- **AC-F17-30** Given a user without `shipping:labels`, when calling `shipment_label.purchase`, then `PERMISSION_DENIED`.
- **AC-F17-31** Given channel currency change with `clear_prices`, then all listings of that channel have NULL amounts and `is_enabled = false`.
- **AC-F17-32** Given a cart with only digital products, then `requires_shipping = false` and no options.

---

## 16. Build slices

| Slice | Scope | Depends on | Done when |
|---|---|---|---|
| **F17.1** Zones | `shipping_zone`, `shipping_zone_country`, `_warehouse`, `_channel`; postal pattern engine; overlap validation; `zones_covering` (for F10); zone ops & events; Zones list/detail UI (country picker, map, coverage report) | F05, F10.1 | AC-01–03 |
| **F17.2** Methods & simple rates | `shipping_method` (+translation), listings, tiers, postal rules, exclusions; rate types flat/per_item/weight/price/table/free; eligibility checks 1–7; `delivery.simulate`; method editor UI; Test shipping UI; F05 provider subset (currency change, clone) | F17.1, F07 (weights), F12 tax_class | AC-04–10, AC-31 |
| **F17.3** Delivery options for checkout | `list_delivery_options`, `quote`, `validate_selection`, `snapshot`, storefront `checkout.delivery_options`, `shipping.estimate`, free-shipping progress; collection points via F10 | F17.2, F10.5/F10.13, F15 contract | AC-23, AC-32 |
| **F17.4** Estimates | Warehouse-calendar based promised dates, method overrides, previews | F17.3, F10.1 calendar | AC-18, AC-19 |
| **F17.5** Packages & packing | `shipping_package`, packing algorithm, dimensional weight, parcel limits | F17.2 | AC-11, AC-12 |
| **F17.6** External methods | Sync webhooks `shipping.list_methods_for_checkout`, `checkout.filter_shipping_methods`, `order.filter_shipping_methods`, caching/fail-open | F17.3, F04 sync webhooks | AC-16, AC-17 |
| **F17.7** Carrier accounts & adapter contract | `carrier_account`, adapter contract, F24 connection binding, `describe/validate`, carriers UI, health & breaker | F24 framework | carrier connect/test works with a mock adapter |
| **F17.8** Live rates | carrier_calculated rate type, cache, markup/rounding, fallback | F17.7, F17.5 | AC-13–15 |
| **F17.9** Pickup points | `pickup_point` cache, sync & live search, storefront search/get, selection validation, picker UI | F17.7, F17.3 | AC-20, AC-21 |
| **F17.10** Labels | `shipment_label`, quote/purchase/void/download/merge, return labels, label dialog & bulk purchase UI, F09 assets, F18 tracking hooks | F17.7, F18 fulfillment (F18.6), F09 | AC-24–26, AC-30 |
| **F17.11** Tracking | `shipment_tracking_event`, webhook ingestion, polling scheduler, normalization maps, F18 shipped/delivered/return hooks, Shipments list, timeline UI, events | F17.10 | AC-27–29 |
| **F17.12** Local delivery | radius/postal list, geocoding via F24, estimates | F17.3, F24 geocoder | AC-22 |
| **F17.13** Reference adapters | InPost (rates n/a → flat, labels, lockers, tracking webhooks), DHL Parcel PL, DPD PL, Orlen Paczka — each as an F24 connector slice implementing §9.8 | F17.7–F17.11 | E2E label + tracking in sandbox |

**Build status of F17.3 (as built):** the in-process resolver `deliveryOptionsService` (`apps/api/src/shipping/delivery-options.ts`) with `list` (§8.4 A, B and E; eligibility checks 1–8), `quote`, `validateSelection`, `snapshot` and `freeShippingProgress`; F15 and F18 call it with a `DeliveryContext` (raw uuids, subtotal after discounts in 4-decimal units, `now`). Operations: Admin `delivery.list_options` (`POST /delivery/options`), `delivery.quote` (`POST /delivery/quote`) and `delivery.validate_selection` (`POST /delivery/validate-selection`), all `checkouts:read`; Storefront `shipping.estimate` (`GET /shipping/estimate`, cached 5 min) and `shipping.free_shipping_threshold` (`GET /shipping/free-shipping-threshold`). Errors `OPTION_NO_LONGER_AVAILABLE` (409), `PICKUP_POINT_REQUIRED`, `PICKUP_POINT_INCOMPATIBLE`, `PHONE_REQUIRED` (422). Reason codes `NO_WAREHOUSE_CAN_SHIP`, `OUTSIDE_DELIVERY_AREA`, `GEOCODE_FAILED`, `CARRIER_UNAVAILABLE` join §8.4.1; explanations add `NO_ZONE`. F10 facts come through the `ShippingInventory` port (F10 `inventory.pickup_points`, `inventory.fulfillable_warehouses`, warehouse calendars); F10 reads `zones_covering` and `estimate_transfer_arrival` from F17 (F10.13).
Contract names for F15 (F15 open question 6): `checkout.delivery_options` resolves through `list` (drop unavailable options and `explanations`), price recalculation through `quote`, `checkout.set_delivery` and completion through `validateSelection`, whose `snapshot` (§5.16 columns plus `option_id`, `name`, `original_price_amount`, `ready_at`) is what `checkout_delivery` and `sales_order.delivery` store; the free-shipping nudge through `freeShippingProgress`.
Differences from the sections above: until F15 exists the Admin operations take the §8.4 context (`channel_id`, `destination`, `lines`, `subtotal`, `checkout_id?`, `locale?`, `at?`) instead of `checkout_id`; `shipping.free_shipping_threshold` answers `{free_shipping}` (null when no method offers free shipping); `shipping.estimate` takes `lines` as `variant_id:quantity` comma-separated and `country`/`postal_code` flat (GET). A collection point that cannot serve the cart is listed unavailable with `unavailable_reason = NOT_IN_STOCK_AT_POINT`, and collection points are restricted to warehouses in the channel's countries. A fallback-priced option is `is_estimated_price = true`. Until F17.9 a pickup point id is `<provider>:<external id>` and only its provider is checked (`PICKUP_POINT_INCOMPATIBLE`). Not built yet: local-delivery checks (9, F17.12), `delivery.list_options_for_order` (F18).

**Build status of F17.4 (as built):** §8.9 lives in `apps/api/src/shipping/calendar.ts` (pure, in the warehouse's time zone): ship-by = the cutoff decides whether today counts, then `processing_days` business days (method overrides `processing_days_override` and `cutoff_time_override` win); transit counts the method's `delivery_weekdays` minus the source warehouse's holidays (fixed `date` or yearly `month_day`); a ship-by date on a holiday moves to the next business day. The source is the first fulfillable warehouse that holds every line, else the slowest of the warehouses that hold part of the cart (BR-F17-32). `estimate` (with `source_warehouse_id`, `cutoff_applied` and `timezone` added to §9.1) is filled in the delivery options and in `delivery.simulate` (evaluated at `at`); methods without `transit_days_min` return `null` (BR-F17-33). `delivery.simulate` does not apply eligibility check 8 (it explains method rules only). Not built yet: carrier estimates (`use_carrier_estimate`, F17.8) and the dashboard estimate preview (the Test shipping panel shows the dates once it renders `estimate`).

**Build status of F17.7 (as built):** `carrier_account` (§5.12, `packages/db/src/schema/shipping-carriers.ts`; `shipping_method.carrier_account_id` now references it, `ON DELETE SET NULL`) and Admin operations `carrier_account.list/get/create/update/test/delete` (reads `shipping:read`, writes `shipping:carriers`); `update` takes `services` as patches by code (`enabled`, `default_package_id`) and `refresh: true` to describe again (new services merge in, existing settings kept). `carrier` is the F24 definition key of the bound connection (or `custom_app`); create needs an `active` connection of category `shipping` whose key and mode match, otherwise `CARRIER_CONNECTION_INVALID` (422). Outside production the mode is always `test` (an explicit `live` is `INVALID`). The §9.8 functions map onto F24 §9.6.3: `validate_credentials` = `test_connection`, `describe` = `get_capabilities` (optional) + `list_services` (origin country = the custom sender country, else the definition's first supported country); capabilities map `rates.quote→rates`, `labels.purchase→labels`, `labels.multi_parcel→multi_parcel`, `labels.void→void`, `labels.return→return_labels`, `tracking.webhook/poll`, `pickup_points.search→pickup_points`, `pickup_points.sync→pickup_points_sync`, `cod`, `insurance`; label formats come from `get_capabilities.limits.label_formats` (default `pdf`). `custom_app` carriers call the exclusive extension points `carrier.describe` and `carrier.validate_credentials` (10 s, fail-closed; no app bound = `CARRIER_UNAVAILABLE`). Adapter errors normalize to `CARRIER_AUTH_FAILED` (422), `CARRIER_RATE_LIMITED`, `CARRIER_VALIDATION`, `CAPABILITY_NOT_SUPPORTED` (422) and `CARRIER_UNAVAILABLE` (503). The breaker is per account and in-process (5 consecutive outage failures open it for 60 s, then one half-open probe); health follows §7.4 and every change emits `carrier_account.health_changed`. F24 sees carrier accounts as references of a connection (`used_by`), and disabling a connection deactivates its accounts (health `failing`). A shipping method may only bind an enabled service of its account (`CARRIER_SERVICE_UNKNOWN`); delete is `DEPENDENCY` with `details.methods` while methods use the account. UI: Settings › Shipping › Carriers (list, Connect carrier dialog that picks an existing F24 shipping connection, account page with services, label defaults, test, delete). Not built yet: consuming `integration_connection.updated` (credential changes re-validate on the next `test`), the custom sender address editor, `carrier_account.sync_pickup_points` (F17.9).

**Build status of F17.9 (as built):** the `pickup_point` cache (§5.15, `packages/db/src/schema/shipping-carriers.ts`; `postal_code` is generated upper-case without spaces) and `apps/api/src/shipping/pickup-points`. Operations: Storefront `pickup_points.search` (`GET /pickup-points`) and `pickup_points.get` (`GET /pickup-points/{provider:external_id}`, removed points are not found), Admin `pickup_point.search` (`GET /pickup-point/search`, `shipping:read`, the same search for the dashboard picker) and `carrier_account.sync_pickup_points`. Search input is flat for query strings: `provider` or `shipping_method_id` (its provider and allowed types; its carrier account is preferred for live search), `lat`/`lng`, `country`, `postal_code`, `city`, `radius_km` (default 5, ≤ 50), `limit` (default 20, ≤ 100), `types` (comma-separated), `cod`, `open_now`, `is_24_7`; the output is `{center, points}`. Without coordinates the center is the centroid of the cached active points of the postal code or city (no F24 geocoder yet), else the carrier's live search for that place; otherwise `GEOCODE_FAILED` (422, new error code). Live search runs when the cache returns fewer than `limit` points and no point of the area was seen in the last 24 h, through an active account of the provider with `pickup_points` (F24 `search_pickup_points`, apps `carrier.search_pickup_points`); it is fail-open and its points are cached. `open_now` reads F10 opening hours in the country's time zone (points have none of their own). The sync is synchronous, page by page (`sync_pickup_points {country, full, cursor?}`, apps `carrier.sync_pickup_points`, at most 500 pages a country) and returns `{carrier_account_id, provider, countries, upserted, removed}` instead of a job id; countries default to the definition's supported countries; `full: true` marks the account's points it did not see as `removed`. The provider of an account is mapped from its carrier (`inpost→inpost`, `dpd_pl→dpd_pickup`, `dhl_pl→dhl_pop`, `gls_pl→gls_parcelshop`, `poczta_polska`, `orlen_paczka`, `ups→ups_access_point`, else `other`; an adapter point may name its own `provider`) and shown as `pickup_point_provider` on the carrier account. BR-F17-28 is checked against the cache (`CachedPickupPoints` replaces the `<provider>:<id>` stub): active, provider, allowed types, destination country and parcel fit (since F17.5 the packed parcels of §8.7 for the method: total gross weight, outer sides of the largest parcel). UI: the picker of §12.9 as a list (search by postal code or city, type, open now, COD, 24/7, **Select**), opened from the carrier account page next to **Sync pickup points**; the map waits for an F25 map component. Not built yet: the scheduled nightly/2-hourly sync of BR-F17-29 (the operation is ready for a scheduler), parcel fit from `checkout_id`, geocoding of a free-form `address`.

**Build status of F17.5 (as built):** `shipping_package` (§5.11, `packages/db/src/schema/shipping-packages.ts`; inner sides stored longest first, outer sides all three or none, partial unique index for the one default) and Admin operations `shipping_package.list/get/create/update/delete/set_default` (reads `shipping:read`, writes `shipping:write`; events `shipping.package.created/updated/deleted`, the previous default gets `updated` with `changes.is_default`) plus `delivery.pack_preview` (`POST /delivery/pack-preview`, `{lines, method_id?}` → the packing). Sides and weights are decimal strings (mm, grams) in `inner`/`outer` objects; `create` also checks ≤ 200 packages (`INVALID`), `outer` ≥ `inner` per sorted side and `max_weight_grams` > tare (`INVALID`). `delete` is `DEPENDENCY` (`details.carrier_accounts`, `details.methods`) while a carrier service's `default_package_id` or a method's `label_defaults.package_id` names the package. §8.7 lives in `apps/api/src/shipping/packing.ts` (pure, 4-decimal units) with these precisions: packages are the active ones whose outer sides fit the method's `max_parcel_*`; a unit no package holds goes into a virtual box of the method's limits (no fill factor, no tare) and is `ITEM_TOO_LARGE` → `PARCEL_TOO_LARGE` only when it exceeds the limits; without limits it ships as its own parcel (E8); with no packages and no limits the cart is one unbounded parcel. Units of unknown size go by weight into open parcels, else the default package (else the smallest), and those parcels are not downsized. Dimensional weight (§8.6) uses the package's outer volume, for a virtual parcel the summed volume of its units; the divisor is the method's, else the carrier account's, else 5000. `needs_packing` follows §8.6 (`package_strategy` defaults to `pack`); a method that does not pack bills the actual weight. Check 7 now reports `TOO_MANY_PARCELS` (`details.parcel_count`, `max_parcels`), added to the reason codes. `delivery.simulate` returns `packing` per method (parcels with package, outer sides, gross and volumetric weight, items; `error`); the delivery option itself carries no packing yet. UI: Settings › Shipping › Packages (table with Default radio and Active switch, add/edit dialog with the §5.11 checks, quick-add presets InPost A/B/C and S/M/L boxes, delete), opened from the Zones header; Test shipping shows each method's parcels. Not built yet: unit-aware inputs (the dialog takes mm and grams, not the store's dimension/weight unit), validating `default_package_id` against existing packages on `carrier_account.update`, the label dialog's parcel override (F17.10).

**Build status of F17.8 (as built):** rate type `carrier_calculated` (create/update accept it). Live rates live in `apps/api/src/shipping/carriers/rates.ts` (`LiveRates`): parcels per `package_strategy` (`pack` = the §8.7 packing of the method, `single_default_package` = the service's `default_package_id`, else the default package, with the total weight plus tare, `per_item` = one parcel per unit; sides only when known), origin = the custom sender address or the source warehouse's address (§8.9 source), destination, declared value = the cart subtotal in the channel currency, `ship_date` = the method's ship-by date. Connector carriers answer through F24 `get_rates` (§9.6.3 shape, output now validated); app carriers through the new extension point `carrier.quote_rates` (§9.8 quote array, 8 s, fail-open; F04 §9.6 registry row added). The call goes through the account's breaker and health (F17.7) with `deadlineMs = rate_config.timeout_ms` (default 4000, 100–8000); a timeout, a 5xx, an inactive connection or an open breaker is a failed quote. Quotes are cached in-process per sha256(account, request, currency) for `rate_config.cache_ttl_seconds` (else the account's `rate_cache_ttl_seconds`), capped by the earliest quote `expires_at`; failures are not cached. The method's `carrier_service_code` picks the quote, else the cheapest. A quote in another currency converts with the F05 exchange rate at `now` (`StoreExchangeRates`; a missing rate is a failed quote) or, with `rate_currency_mismatch = hide_method`, hides the method without fallback. Price = `apply_markup_rounding(rate)` (+ `markup_fixed`, rounding policies of §8.5; `up_to_99`/`up_to_49_99` round up to whole for 0-decimal currencies) + handling fee, then `free_above`; a failed quote with `on_failure = fallback_price` (default) answers `fallback_price + handling` with `is_estimated_price = true`, otherwise `CARRIER_UNAVAILABLE` (`details.reason`: `circuit_open`, `carrier_error`, `no_rate`, `no_origin`, `no_exchange_rate`, `currency_mismatch`, `account_unavailable`, `invalid_rates`). Eligibility check 2 reports `MISCONFIGURED {missing: carrier_account}` when the method has no account; an inactive account or one without `rates` is check 10. `use_carrier_estimate` replaces the method's transit days with the quote's in §8.9. The option carries `carrier`, `service_code`, `quote_reference` (the carrier's reference) and `quote_expires_at` (quote expiry, else cache expiry, null without cache). `delivery.simulate` prices live too and adds `is_estimated_price` to its methods. Validation: `carrier_calculated` needs `carrier_account_id` of an account with `rates` (`INVALID` `required_for_carrier_calculated` / `rates_not_supported`); `rate_config` is checked strictly (`markup_percent` 0–500 with ≤ 2 places, `markup_fixed`, `rounding`, `cache_ttl_seconds` 0–86 400, `timeout_ms`, `on_failure`, `rate_currency_mismatch`, `package_strategy`; unknown keys `INVALID`); an enabled listing needs `fallback_price` while `on_failure = fallback_price` (`INVALID` `fallback_price_required`); switching a method to `carrier_calculated` without a `rate_config` starts from `{}`. Live calls run sequentially within one request (they share its transaction), not in parallel as §14 asks; the per-call timeout bounds each. UI: the method editor offers *Live carrier rates* (rate type), with a card for the carrier account (accounts with `rates`), service (or cheapest), markup %/fixed, rounding with examples, failure policy, cache, timeout and the carrier estimate switch; fallback price is required in each channel when falling back; Test shipping marks fallback prices. Not built yet: parallel quoting, `markup_fixed` defaulting from the handling fee, the live rounding preview of §12.4, a shared (cross-process) quote cache, invalidating cached quotes when the account changes.

**Build status of F17.6 (as built):** rate type `external_app` with `external_app_id` (`app_…`; required iff the rate type is `external_app`, else `INVALID` `required_for_external_app` / `only_for_external_app`; F04 apps have no table yet, so any well-formed app id is accepted; leaving `external_app` clears it; `rate_config` takes only `cache_ttl_seconds` 0–86 400). Such a method is a gate: it runs eligibility (checks 1–8) and is never an option itself; the app's methods are offered when at least one of its gate methods in the matched zones is eligible, and always when the app has none (subscribed globally). §8.4 C calls every active sync endpoint subscribed to `shipping.list_methods_for_checkout` through the F04.11 client (`apps/api/src/extensions/shipping-methods.ts`, port `ShippingAppExtensions`); payload `{checkout {id, channel, currency, destination, lines[{variant_id, quantity, weight_g, dims}], subtotal, total_weight_g}, zones[{id, name}], purpose}` (no `sku`, `unit_price` or `customer` until F15). The answer follows the declared contract (an array of `{id, name, amount, currency, min_delivery_days?, max_delivery_days?, requires_pickup_point?, description?, tax_class_id?, metadata?}`, not `{methods}` with `minimum_/maximum_delivery_days` as §9.9 says; `tax_class_id` added to the declaration). BR-F17-26: entries in another currency, with a negative amount or an unknown tax class are dropped; duplicate ids keep the first. An option is `type = external`, id `app:<app_…>:<method id>`, estimate from the delivery days over the source warehouse calendars (weekday delivery). Fail-open cache: the last good answer per app, channel and checkout (else the payload hash) for the gate's `cache_ttl_seconds` (default 300), in process; endpoints without an app are ignored here. §8.4 D asks `checkout.filter_shipping_methods` (purpose `checkout`) or `order.filter_shipping_methods` (other purposes) with the available options `{id, type, name, price}`; each exclusion marks the option unavailable with `FILTERED_BY_APP` (new reason code, details `{reason, app_id}`) and an explanation; unknown ids are ignored; a failing app filters nothing. `shipping.estimate` (Storefront, cached) skips both C and D. `quote` / `validate_selection` accept external option ids and the snapshot stores `external_method_id` and `external_app_id`. UI: rate type *App* in the method editor with a card for the app id and the cache; Test shipping names `FILTERED_BY_APP`. Not built yet: the `app.deleted` / `app.deactivated` consumer (§11, needs F04 apps), the per-endpoint 10 s timeout cap of BR-F17-26 (the point's default applies), `developer_logs` entries for dropped entries beyond the sync call log, `delivery.simulate` listing app methods.

**Build status of F17.10 (as built):** `shipment_label` (§5.13, `packages/db/src/schema/shipping-labels.ts`, tracking columns included for F17.11) and `apps/api/src/shipping/labels`. Admin operations `shipment_label.quote` (`POST /shipment-label/quote`, `shipping:labels`), `.purchase`, `.bulk_purchase` (both `shipping:labels` + `orders:fulfill`), `.void` (`shipping:labels`), `.get`, `.list`, `.download` (`GET /shipment-label/{id}/download`; all `orders:read`); events `shipment.label.purchased`, `shipment.label.failed`, `shipment.label.voided`. `quote` returns an object, not a bare array: `{quotes, failures[{carrier_account_id, code, message}], parcels, suggested{carrier_account_id, service_code} (from the order's shipping method), customer_paid}`; quotes come from every active account with `labels` and `rates` (or the one given) through F24 `get_rates`. Purchase follows §8.14: fulfillment `pending`/`fulfilled`/`shipped` (else `FULFILLMENT_STATE_INVALID` 409), account active with `labels` (`INVALID` `account_inactive` / `CAPABILITY_NOT_SUPPORTED`), enabled service (`CARRIER_SERVICE_UNKNOWN`), at most 20 labels per fulfillment, `LABEL_ALREADY_EXISTS` (409) without `allow_additional`, format, `multi_parcel`, `cod` and `insurance` checked against the account and service, `PICKUP_POINT_REQUIRED` for a pickup-point delivery without one. Parcels default to the §8.7 packing of the fulfillment's units with the order's method (items mapped back to order lines; reference `#<order>-<n>/<count>`); the recipient is the order's shipping address (or the pickup point snapshot's address), the sender the account's custom sender, else the fulfillment warehouse's address (`INVALID` `no_sender_address`). The idempotency key defaults to `<fulfillment uuid>:<label number>`; a known key returns its label without calling the carrier, a `failed` one is retried in place. The carrier call is synchronous (`async` adapters are not modelled; no `pending` answer), through the F17.7 breaker with the new F24 output shapes (`purchase_label` → `{carrier_shipment_id, tracking_numbers[], tracking_url, labels[{package_index, document}], documents?, cost?}`, `void_label` → `{voided, status?, refund_expected?}`) and for `custom_app` carriers the new exclusive extension points `carrier.purchase_label` (20 s, the F04 maximum, not 30 s) and `carrier.void_label` (15 s), fail-closed (F04 §9.6 row added). A refused purchase commits the label as `failed` with `error`, emits `shipment.label.failed` and answers `CARRIER_VALIDATION` (422) or `LABEL_PURCHASE_FAILED` (502). On success the tracking number is set on the fulfillment through F18 `fulfillment.set_tracking` (carrier key, tracking URL) and the fulfillment is marked shipped through `fulfillment.mark_shipped` when `mark_as_shipped` (default: the channel's `mark_shipped_on_label_purchase` from `channel_order_settings.get`) and it is `fulfilled`; tracking starts at `label_created`, with `next_poll_at` +2 h for poll-only carriers. F18 is reached only through its operations plus one additive lookup (`apps/api/src/orders/fulfillment-lookup.ts`: the order of a fulfillment); `fulfillment.set_tracking` now accepts `tracking_number: null` to clear it (F18 §9 row updated). Void (BR-F17-38): `purchased`/`void_failed` labels whose tracking status is none or `label_created`, carrier `void` capability; the label becomes `voided` (refund `pending`, or `not_applicable` without a refund) or `void_failed` (committed, `VOID_NOT_ALLOWED`); a voided label's tracking number on the fulfillment is replaced by another live label's or cleared. Bulk purchase runs inline (each item in its own savepoint, ≤ 100), not as an F23 bulk operation, and returns `{dry_run, items[{fulfillment_id, carrier_account_id, service_code, label?, quote?, error?}], totals[{amount, currency}], succeeded, failed}`; `use_method_defaults` (or no account given) takes the order method's carrier account and service; `dry_run` quotes only. `carrier_account.delete` is now `DEPENDENCY` with `details.labels` while labels reference the account. Label files go through the `LabelFiles` port (store a private F09 asset, sign through `asset.signed_url`, 15 min); F09 has no in-process contract to store generated bytes yet, so the default port stores nothing (`has_label_file = false`, `download` answers `LABEL_FILE_UNAVAILABLE`) and the tests bind a memory port. UI: on each shipping fulfillment card of the order page, the labels (service, status, tracking, cost, error, **Print label**, **Void label** with confirmation) and **Buy shipping label** / **Buy another label** (quotes as a radio list with transit days, the suggested service preselected, *Mark the fulfillment as shipped*). Not built yet: `shipment_label.purchase_return` and return labels (F18 returns are not built), `merge_print` and the merged bulk PDF (no PDF library in 04 §9), storing label files in F09, MCP `DRY_RUN_REQUIRED` for purchases, the bulk purchase UI and the parcel override in the dialog, the F18 timeline entry `label_purchased` (F18.8); `notify_customer` is passed on to `set_tracking` and `mark_shipped`.

**Build status of F17.11 (as built):** `shipment_tracking_event` (§5.14, `packages/db/src/schema/shipping-labels.ts`; no public id, as the registry has no prefix for it; `return_id` a plain uuid until F18.11) and `apps/api/src/shipping/tracking`. Admin operations `shipment_tracking.list_events` (`GET /shipment-tracking/events`, exactly one of `label_id`/`fulfillment_id`/`order_id`, newest first), `.add_event` (`orders:fulfill`; a label, or a fulfillment without a label whose events use the tracking number `manual:<ful_…>` and the fulfillment's carrier), `.refresh` (`orders:read`, polls one label now; `RATE_LIMITED` within a minute per label, in-process; `CAPABILITY_NOT_SUPPORTED` without `tracking_poll`) and `.ingest` (`shipping:tracking_ingest`, MCP-excluded; matches labels of the account by master or parcel number and answers `{ingested, duplicates, unmatched}`; events of unknown numbers are not stored). Events `shipment.tracking.updated`, `shipment.in_transit` (first only), `.out_for_delivery`, `.available_for_pickup` (with the label's pickup point), `.delivered` (with `delivered_at`), `.exception`, `.returned`, subject the label. Normalization (§8.11) takes the adapter's status when it is an F17 or F24 status (synonyms `pre_transit`, `transit`, `failure`, `return_to_sender`, …), else the built-in raw-code maps of InPost, DHL and DPD from the §8.11 table (adapters do not ship `tracking_map` yet), else `in_transit` after `label_created` (logged). Dedupe hash = sha256(carrier, tracking number, raw code or status, occurred_at). BR-F17-41 as written, plus: `label_created` (set at purchase time) is moved by any later-stage event whatever its time, and a later non-delivered scan does not move a `delivered` label; a same-status scan only refreshes `tracking_status_at`. Multi-parcel: `delivered` only when every parcel number has a delivered event, until then the label stays `in_transit`. BR-F17-42 through F18 operations: a moving status on a `fulfilled` fulfillment → `fulfillment.mark_shipped` with `source: carrier`; delivered → `fulfillment.mark_delivered` (`source: carrier`, `delivered_at` = event time; F18 accepts it from `fulfilled`); `exception` / `returned` → order timeline entries `shipment_exception` / `shipment_returned_to_sender` through the additive `recordShipmentEvent` in `apps/api/src/orders/fulfillment-lookup.ts` (F18 has no operation that only appends a timeline entry). `mark_shipped` and `mark_delivered` gained the optional input `source` (`manual` default, `carrier`). Polling: the worker's `shipping.tracking_poll` every minute, processed by the API (`ShippingModule`, cross-env reason `shipment_tracking_poll`): due purchased labels per environment (≤ 500), per account in batches of 50 through F24 `poll_tracking` (output now validated: `{results[{tracking_number, status?, events[], estimated_delivery?}]}`) or, for app carriers, the new exclusive extension point `carrier.track` (20 s, fail-open; F04 §9.6 row added); next poll = now + the account's `tracking_poll_interval_minutes`; polling stops at a terminal status or 60 days after purchase (BR-F17-43). Not built yet: the carrier webhook endpoint `/{env}/integrations/{connection_id}/webhooks/carrier` (waits for F24.5 inbound webhooks; app carriers push through `ingest`), the ×2 backoff after 3 unchanged polls, tracking of manual tracking numbers by polling (BR-F17-44), return-label effects (`return.mark_in_transit`/`mark_arrived`, AC-F17-29; F18 returns are not built), the storefront tracking status (US-F17-20), retention and summarizing after 2 years.

**F17.11, dashboard part (as built):** `shipment.list` (`GET /shipment`, `apps/api/src/shipping/tracking/shipments.ts`) pages over labels and manual shipments as one relation; F18 lends it the two relations it reads (`shipmentOrders`, `shipmentFulfillments` in `apps/api/src/orders/fulfillment-lookup.ts`). A shipment is stuck when it is not delivered, returned or cancelled, its label (if any) is purchased, and the last update is more than 3 days old. UI (`apps/admin/src/features/shipping`): the list of §12.10 with its tabs, filters, Refresh tracking (labels of the selection, one by one) and Export (CSV made in the browser, up to 5 000 rows); the sheet of a shipment (`?item=`) with its facts, label actions, parcels and timeline (carrier codes behind a switch, **Refresh tracking**, **Add status** for `orders:fulfill`). On the order's fulfillment card: **Track** on a bought label; without a label **Add / Change tracking number** (`fulfillment.set_tracking`) and **Track**. Not built: Print labels in bulk (waits for `merge_print` and stored label files, F17.10), the home widget (§12.11, with F25.10).

Parallelization: F17.1 → F17.2 → (F17.3 ∥ F17.5 ∥ F17.7) → (F17.4 ∥ F17.6 ∥ F17.8 ∥ F17.9 ∥ F17.12) → F17.10 → F17.11 → F17.13 (per carrier in parallel).

---

## 17. Open questions

1. **F15 columns assumed** on `checkout_delivery`: `delivery_type`, `external_method_id`, `external_app_id`, `pickup_point_provider`, `pickup_point_external_id`, `pickup_point_snapshot`, `estimate`, `quote_reference`, `quote_expires_at` (§5.16). Confirm with F15.
2. **F18 columns/ops (provided in F18 §5.5, §5.7, §5.14, §9.5–9.6)**: `order_fulfillment.carrier`, `tracking_number`, `tracking_url`; ops `fulfillment.set_tracking`, `mark_shipped`, `mark_delivered`, `return.mark_in_transit`, `return.mark_arrived`; `channel_order_settings.mark_shipped_on_label_purchase`, `return_label_mode`; `order_return.return_warehouse_id` (defined in F18).
3. Destination-country public holidays for transit estimates (v1 uses origin warehouse holidays only). Add a holiday calendar reference dataset (F05) later?
4. Inter-warehouse transit days for `all_warehouses` click & collect estimates: v1 constant 2 business days; should it be a per-warehouse-pair setting (F10)?
5. Should the overlap rule allow same-specificity overlaps with explicit priority instead of rejecting? (Saleor allows arbitrary overlap; we chose deterministic resolution.)
6. COD surcharge as a line in the pricing pipeline (needs 01 §6.3 change) — deferred.
7. Shipping profiles (per product-group rates, e.g. bulky items) — v1 uses exclusions; confirm demand.
8. Local delivery time slots (v1.1): need `delivery_slot` + capacity tables (NEW) and F15 selection fields.
9. `pickup_point` is environment-scoped per registry; directory data is identical across environments — consider a platform-level (G) cache to save sync volume.
10. Gift-card lines excluded from free-shipping threshold subtotal (BR-F17-14) — confirm merchant expectation; could become a channel setting.
