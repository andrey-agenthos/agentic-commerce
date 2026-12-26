# F10 — Inventory & Warehouses

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **C-04, C-16, R-06**. Where they conflict with this doc, 03 wins.

> **Status:** Draft v0.1 · **Layer:** 2 (Catalog) · **Owner tables:** see §5 · **Normative inputs:** `01-conventions.md` (§4 standard columns, §7 inventory contract, §9 events, §11 API), `02-entity-registry.md` (F10 tables, `wh`/`stk`/`smv`/`stt`/`snr` prefixes, events `stock.updated`, `variant.out_of_stock`, `variant.back_in_stock`, `stock.low`).
>
> **Clarifications of 01 §7 made by this spec (binding for F15/F18):**
> 1. **Deduction timing:** `on_hand` is decremented when a fulfillment enters status `fulfilled` (F18). A fulfillment created directly as `fulfilled` (no approval/WMS step) therefore deducts at creation, which is the 01 §7 default. Fulfillments in `waiting_for_approval` / `pending` keep their allocation.
> 2. **Ledger scope (Deviation from 01 §7 "every quantity change writes a stock_movement"):** changes to `quantity_on_hand`, `quantity_allocated` and `quantity_incoming` are ledgered in `stock_movement`. `quantity_reserved` is **not** ledgered (reservations are short-lived, high-volume and fully described by `stock_reservation` rows); justification: a 20-minute TTL reservation per cart interaction would multiply ledger volume ~50× with no audit value.

---

## 1. Summary

### 1.1 Purpose
F10 is the single source of truth for **where stock physically is, how much of it is promised, and how much can still be sold** in each channel and to each destination. It owns warehouses (incl. click & collect points), per-channel inventory policies, stock quantities, checkout reservations, order allocations, deductions and restocks, an immutable movement ledger, transfers between warehouses, adjustments with reason codes, stocktakes (cycle counts), backorders, preorders, availability computation and the back-in-stock ("notify me") request list.

### 1.2 In scope
- Warehouses: full CRUD, Address VO, contact, privacy flag, shipping flag, click & collect option, pickup instructions [T], opening hours, processing calendar (cutoff, processing days, business days, holidays — consumed by F17 delivery estimates), external reference, activation, soft delete.
- Channel ↔ warehouse assignment with priority order; per-channel inventory settings.
- Stock rows (variant × warehouse): on hand, allocated, reserved, incoming, available, safety stock, reorder point/quantity, low-stock threshold, bin location, backorder override, weighted-average unit cost.
- Reservation lifecycle for checkouts (create, refresh, convert, release, expire) with oversell-safe concurrency control.
- Allocation lifecycle for orders (strategies, split, conversion from reservations, backorders, preorders), deallocation on cancel/edit, deduction on fulfillment, restock on fulfillment cancel / return.
- `stock_movement` ledger with all reason types, references and actor.
- Stock transfers (draft → in_transit → partially_received → received | cancelled), partial receive, damage/loss handling.
- Adjustments with configurable `inventory_adjustment_reason`.
- Stocktake (cycle count) sessions: full/partial scope, blind count, recount, review, movement-aware variance posting.
- Backorder policy (channel default + stock override + limits), preorders (variant `preorder_end_at`, global & per-channel thresholds, preorder reservations/allocations, conversion when preorder ends).
- `track_inventory = false` behaviour.
- Availability computation per channel and per destination (warehouse ∈ channel ∩ warehouse ∈ shipping zone covering the address); click & collect availability; bundle availability = min over components.
- Storefront stock display policy (exact / low-stock hint / in-out only).
- Low-stock, out-of-stock and back-in-stock event emission with debounce.
- Notify-me requests: capture, consent pointer to F19, FIFO-limited batch dispatch when stock returns, expiry.
- External stock sync semantics (absolute vs delta) for ERP/WMS connectors (F24).
- Inventory valuation data (unit cost × on hand) exposed to F22.
- Dashboard: warehouses, inventory grid with inline edit, movement history, transfers, stocktakes, adjustments, reason codes, notify-me list.

### 1.3 Out of scope (v1) — listed in `90-gaps`
- Purchase orders, suppliers, inbound receiving against PO (v1 uses adjustment reason `received` with optional unit cost; PO module planned post-v1).
- Lot / batch / serial number / expiry-date tracking (FEFO).
- Fractional quantities (weight-sold goods) — 01 §5.
- Multi-level bin hierarchy, pick-path optimisation, wave picking (WMS concerns; we export picking lists via F18).
- Demand forecasting / automatic replenishment suggestions beyond reorder point alerts.
- Landed-cost allocation, FIFO/LIFO costing (only weighted average cost in v1).
- Kitting/assembly work orders (bundles are virtual: availability derived from components, components allocated individually).

---

## 2. Dependencies

### 2.1 Requires

| Module | What F10 uses |
|---|---|
| F02 | Permissions, role channel restrictions, audit log |
| F04 | Event outbox (`domain_event`), webhooks, API skeleton, idempotency, MCP exposure |
| F05 | `channel` (currency, status), `store_settings.timezone` (default warehouse timezone), `store_settings.catalog_settings.track_inventory_default`, `ChannelSettingsProvider` contract (§8.3 of F05) implemented by F10, `country`, `country_subdivision`, `staff_notification_preference` (low-stock alert recipients) |
| F06 | `product_type.kind` (`bundle`, `digital`, `gift_card`, `service`), `product_type.is_shipping_required` |
| F07 | `product_variant` (`track_inventory`, `is_preorder`, `preorder_end_at`, `preorder_global_threshold`, `sku`), `variant_channel_listing` (`preorder_quantity_threshold`, `cost_amount`) — see §5.16 assumed columns |
| F09 | none directly (stocktake export files go through F23) |
| F11 | `bundle_component` (bundle variant → component variants & qty) for bundle availability/allocation expansion |
| F17 | `shipping_zone`, `shipping_zone_country`, `shipping_zone_warehouse`, `shipping_zone_channel` and the zone-matching function `F17.zones_covering(channel_id, address)` for destination availability |
| F19 | `messaging_consent` capture for notify-me (op `consent.record`), transactional send `message.send_transactional` with template key `back_in_stock` |
| F24 | Connectors (ERP/WMS) calling F10 sync operations; `integration_connection` id stored on movements |

### 2.2 Consumed by

| Module | What it uses from F10 |
|---|---|
| F15 | `inventory.check_lines`, `inventory.reserve_checkout`, `inventory.release_checkout`, availability per destination, click & collect points, line "problems" (insufficient stock) |
| F18 | `inventory.allocate_order`, `inventory.deallocate`, `inventory.deduct_for_fulfillment`, `inventory.restock`, picking data (bin location), backorder flags |
| F17 | `warehouse` address/geo, processing calendar, click & collect warehouses, fulfillable warehouse set |
| F07 | Variant page "Inventory" panel (embedded F10 UI), `product_channel_listing` "in stock" facets |
| F11 | Availability for recommendations (exclude OOS), bundle availability |
| F19 | `variant.back_in_stock`, `variant.out_of_stock`, `stock.low` triggers; notify-me sends |
| F22 | In-stock facet indexing (`stock.updated`, availability events), valuation and movement reports |
| F23 | Stock import/export, movement export |
| F25 | Home widgets: low stock, out of stock, pending transfers, open stocktakes |

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Warehouse** | Physical or logical stock location (DC, store, 3PL, dropship vendor). Holds stock rows. May act as a pickup point (click & collect). |
| **Stock row** | `stock` record for one variant in one warehouse. Created lazily (first adjustment/import) or explicitly. |
| **On hand** (`quantity_on_hand`) | Units physically present (cached sum of ledger `on_hand_delta`). |
| **Allocated** (`quantity_allocated`) | Units promised to placed orders but not yet deducted (cached sum of `stock_allocation.quantity` for this stock). |
| **Reserved** (`quantity_reserved`) | Units temporarily held for active checkouts (cached sum of non-expired `stock_reservation.quantity`). |
| **Incoming** (`quantity_incoming`) | Units in transit to this warehouse on `in_transit`/`partially_received` transfers. Informational; never sellable. |
| **Available** | `on_hand − allocated − reserved` (01 §7). May be negative only when backorders produced an over-allocation. |
| **Safety stock** | Per stock row units withheld from storefront availability (buffer for shrinkage / store floor). Staff can allocate into it manually. |
| **Sellable** | `max(0, available − safety_stock)` — what the storefront may promise from this row (before backorders). |
| **Backorder** | Accepting an order beyond sellable stock for a tracked variant. Units allocated beyond sellable are flagged `quantity_backordered`. |
| **Preorder** | Selling a variant before it is stocked (`product_variant.is_preorder = true` until `preorder_end_at`). Preorder units are reserved/allocated without a stock row (`kind = preorder`) and limited by global/per-channel thresholds. |
| **Reservation** | Temporary hold for a checkout line; TTL-based; converts into an allocation on order creation. |
| **Allocation** | Firm hold for an order line on a specific stock row (or preorder bucket). Released on cancel; consumed on fulfillment (deduction). |
| **Deduction** | Decrement of `on_hand` and `allocated` when goods leave (fulfillment `fulfilled`). |
| **Restock** | Increment of `on_hand` on fulfillment cancellation or accepted return. |
| **Movement** | Immutable ledger line (`stock_movement`) describing one quantity change with reason, reference and actor. |
| **Transfer** | Moving stock between two warehouses with an in-transit phase. |
| **Stocktake** | Counting session for a warehouse (full or partial); variances are posted as `stocktake` movements. |
| **Adjustment** | Manual on-hand change with a reason code (`inventory_adjustment_reason`). |
| **Allocation strategy** | Channel policy choosing warehouses: `prioritize_sorting_order` (channel_warehouse.sort) or `prioritize_high_stock` (most sellable first). |
| **Fulfillable warehouse set** | Warehouses that can ship an order line for (channel, destination): active, shipping-enabled, assigned to the channel, and attached to a shipping zone that is assigned to the channel and covers the destination. |
| **Availability state** | Per variant × channel: `in_stock`, `low_stock`, `out_of_stock`, `backorder`, `preorder`, `not_tracked`. Transitions emit events. |
| **Click & collect** | Pickup at a warehouse; `local_stock` = only that warehouse's sellable stock counts; `all_warehouses` = any channel warehouse stock counts (goods are transferred to the pickup point before pickup). |
| **Private warehouse** | `is_private = true`: participates in availability and allocation, but its identity, address and per-warehouse quantities are never returned by the Storefront API and it cannot be a pickup point. |

---

## 4. User stories

### 4.1 Merchant admin / operations manager
- US-F10-01 As an ops manager I create warehouses with address, contact, opening hours and processing calendar so that delivery estimates and pickup information are correct.
- US-F10-02 I assign warehouses to channels in priority order so that orders in channel `PL` are allocated from Warsaw first, then Poznań.
- US-F10-03 I choose per channel whether stock is allocated when the order is created or when it is paid, and whether a line may be split across warehouses.
- US-F10-04 I enable checkout reservations with a 15-minute TTL for my flash-sale channel.
- US-F10-05 I allow backorders up to 50 units for a specific variant in my main DC while the channel default disallows backorders.
- US-F10-06 I see a full history of every stock change for a variant in a warehouse, with who/what caused it.
- US-F10-07 I transfer 200 units from DC to a retail store, mark it shipped, and receive 195 with 5 damaged.
- US-F10-08 I run a blind cycle count for aisle `A-` in my DC; counters enter counts on a phone; I review variances and post them.
- US-F10-09 I am alerted when a variant falls below its reorder point, once, not on every order.
- US-F10-10 I see inventory valuation (cost × on hand) per warehouse (requires `products:read_cost`).

### 4.2 Catalog manager
- US-F10-11 I mark a variant as preorder until 2027-03-01 with a channel limit of 300 units; when the date passes, preorder orders become normal allocations.
- US-F10-12 I set `track_inventory = false` for a print-on-demand variant so it is always available.

### 4.3 Support agent
- US-F10-13 When cancelling an order I see that its allocations are released and stock becomes available.
- US-F10-14 I register a customer's "notify me" request by phone/email for an out-of-stock variant.

### 4.4 Marketer
- US-F10-15 I trigger a back-in-stock journey (F19) when a wishlisted variant returns in a channel.
- US-F10-16 I see how many customers wait for each out-of-stock variant (demand signal).

### 4.5 Developer / integrator
- US-F10-17 My ERP pushes absolute stock levels every 15 minutes; the platform must not lose units sold between the ERP snapshot and the import.
- US-F10-18 My WMS confirms fulfillments and receipts via API with idempotency keys.
- US-F10-19 I subscribe to `stock.updated` webhooks filtered by warehouse.

### 4.6 Shopper
- US-F10-20 On a PDP I see "Only 3 left" (low-stock hint) or "In stock"/"Out of stock" depending on channel policy, computed for my country.
- US-F10-21 I pick "Collect in store" and see which stores have my items and when they are ready.
- US-F10-22 I subscribe to "notify me when back in stock" with my email and receive one message when it returns.
- US-F10-23 Items in my cart are held for 20 minutes once I enter my email.

### 4.7 AI agent via MCP
- US-F10-24 "Move 30 units of SKU TSHIRT-BLK-M from Warsaw to Krakow" → `stock_transfer_create` + `stock_transfer_ship`.
- US-F10-25 "Which variants will run out within the reorder point in channel PL?" → `inventory_low_stock_report`.
- US-F10-26 "Set stock for these 40 SKUs from this CSV" → `inventory_bulk_set` (≤100) or F23 import job.

---

## 5. Data model

All tables carry `environment_id` (01 T-1). "＋ standard columns" = 01 §4 (`id`, `environment_id`, `created_at`, `updated_at`, `created_by_*`, `updated_by_*`, `version`, `metadata`, `private_metadata`).

### 5.1 `warehouse` (prefix `wh`)

Purpose: stock location; optionally a click & collect pickup point; source of processing calendar for delivery estimates (F17).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | FK → environment.id | |
| name | text | N | | 1–250 chars; unique `(environment_id, lower(name)) WHERE deleted_at IS NULL` | Internal & storefront name (storefront only if not private) |
| slug | text | N | slugify(name) | slug rule (01 §3); unique per env (partial, not deleted) | |
| description | text | Y | | ≤ 2 000 chars | Internal notes |
| address | jsonb | N | | Address VO (01 §5.1); `street_address_1`, `city`, `country` required; `postal_code` per country rule | Warehouse address (ship-from, pickup address) |
| country | char(2) | N | | generated: `address->>'country'`; FK → country.code | Indexed copy |
| country_area | text | Y | | generated: `address->>'country_area'` | |
| postal_code | text | Y | | generated: normalized `address->>'postal_code'` | |
| latitude | numeric(9,6) | Y | | −90..90 | Geocoded (F24 geocoder) or entered; required for local-delivery radius (F17) and "nearest store" |
| longitude | numeric(9,6) | Y | | −180..180 | |
| email | citext | Y | | RFC 5322, ≤ 254 | Contact for pickup / ops notifications |
| phone | text | Y | | E.164 | |
| is_active | boolean | N | true | | Inactive ⇒ excluded from availability, allocation, reservations, pickup; existing allocations remain until fulfilled/released |
| is_private | boolean | N | false | | Hidden from Storefront API (no per-warehouse data); cannot have click & collect ≠ `disabled` |
| is_shipping_enabled | boolean | N | true | | Can be ship-from for ship-to-address deliveries. `false` = pickup-only store |
| click_and_collect_option | text enum(`disabled`,`local_stock`,`all_warehouses`) | N | `disabled` | CHECK `is_private = false OR click_and_collect_option = 'disabled'` | |
| pickup_instructions | text [T] | Y | | ≤ 2 000 chars, plain text with line breaks | Shown in checkout & pickup notification |
| pickup_ready_minutes | integer | Y | 120 | 0–20 160 | Prep time after order allocation before pickup is possible (`local_stock`) |
| pickup_hold_days | smallint | Y | 7 | 1–60 | How long a ready pickup is held before auto-cancel suggestion (F18) |
| opening_hours | jsonb | N | `'{}'` | JSON schema §5.1.1 | Pickup/visit opening hours |
| timezone | text | N | store tz | IANA tz name, validated | All local times of this warehouse |
| fulfillment_cutoff_time | time | Y | | 00:00–23:59 | Orders allocated after this local time start processing next business day |
| processing_days | smallint | N | 1 | 0–30 | Business days from allocation to hand-over to carrier (F17 may override per method) |
| business_days | smallint[] | N | `{1,2,3,4,5}` | each 1–7 (ISO, 1 = Monday), non-empty, unique | Days the warehouse ships |
| holidays | jsonb | N | `'[]'` | JSON schema §5.1.2, ≤ 400 entries | Non-shipping days |
| external_reference | text | Y | | ≤ 255; unique per env when not null | ERP/WMS location code |
| deleted_at | timestamptz | Y | | | Soft delete (see BR-F10-06) |
| ＋ standard columns | | | | | |

Indexes:
- `ux_warehouse_slug (environment_id, slug) WHERE deleted_at IS NULL`
- `ux_warehouse_name (environment_id, lower(name)) WHERE deleted_at IS NULL`
- `ux_warehouse_extref (environment_id, external_reference) WHERE external_reference IS NOT NULL AND deleted_at IS NULL` (a soft-deleted warehouse frees its code)
- `ix_warehouse_cc (environment_id, click_and_collect_option) WHERE is_active AND deleted_at IS NULL`
- `ix_warehouse_geo (environment_id, latitude, longitude) WHERE latitude IS NOT NULL`

#### 5.1.1 `opening_hours` JSON schema

```json
{
  "regular": {
    "mon": [{ "open": "09:00", "close": "13:00" }, { "open": "14:00", "close": "18:00" }],
    "tue": [{ "open": "09:00", "close": "18:00" }],
    "wed": [{ "open": "09:00", "close": "18:00" }],
    "thu": [{ "open": "09:00", "close": "18:00" }],
    "fri": [{ "open": "09:00", "close": "18:00" }],
    "sat": [{ "open": "10:00", "close": "14:00" }],
    "sun": []
  },
  "exceptions": [
    { "date": "2026-12-24", "intervals": [{ "open": "09:00", "close": "12:00" }], "note": "Christmas Eve" },
    { "date": "2026-12-25", "intervals": [], "note": "Closed" }
  ],
  "note": "Entrance from the courtyard."
}
```

Validation: keys `mon..sun` only; ≤ 4 intervals per day; `HH:MM` 24h; `open < close` (overnight intervals are expressed by `close` = `"24:00"` and next-day `"00:00"` open); intervals per day non-overlapping; `exceptions` ≤ 366 entries, unique `date`; `note` ≤ 500 chars [T via `warehouse_translation.opening_hours_note`]. Empty `regular` = "by appointment / not published".

#### 5.1.2 `holidays` JSON schema

```json
[
  { "date": "2026-12-25", "name": "Christmas Day" },
  { "date": "2026-12-26", "name": "Second Day of Christmas" },
  { "recurring": "MM-DD", "month_day": "01-01", "name": "New Year" }
]
```

Each entry is either a fixed `date` (`YYYY-MM-DD`) or a recurring `month_day` (`MM-DD`). A holiday is a non-shipping and non-pickup day (it overrides `opening_hours.regular`, but an explicit `opening_hours.exceptions` entry for the same date wins for pickup). Holiday import from a country template (`warehouse.apply_holiday_template(country, year)`) is a convenience op producing fixed-date entries.

### 5.2 `warehouse_translation` — **NEW — not in registry**

Purpose: translations for warehouse [T] fields (01 §12). Required because `pickup_instructions` and opening-hours note are shopper-facing.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| environment_id | uuid | N | | | |
| warehouse_id | uuid | N | | PK part; FK → warehouse.id ON DELETE CASCADE | |
| locale | text | N | | PK part; BCP-47; must be enabled in `environment_locale` | |
| name | text | Y | | ≤ 250 | Public display name override (e.g. "Sklep Kraków") |
| pickup_instructions | text | Y | | ≤ 2 000 | |
| opening_hours_note | text | Y | | ≤ 500 | |
| translated_by | text enum(`human`,`machine`) | N | `human` | | |
| status | text enum(`draft`,`published`) | N | `published` | | |
| source_hash | text | N | | sha256 of default-locale values | Outdated detection |
| updated_at | timestamptz | N | now() | | |

PK `(warehouse_id, locale)`; index `(environment_id, locale)`.

### 5.3 `channel_warehouse`

Purpose: which warehouses serve a channel and in which allocation priority.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| environment_id | uuid | N | | | |
| channel_id | uuid | N | | PK part; FK → channel.id ON DELETE CASCADE | |
| warehouse_id | uuid | N | | PK part; FK → warehouse.id ON DELETE CASCADE | |
| sort | integer | N | | ≥ 0; unique `(environment_id, channel_id, sort)` DEFERRABLE INITIALLY DEFERRED | Lower = higher priority |
| created_at | timestamptz | N | now() | | |
| created_by | actor_ref | Y | | | |

Indexes: PK `(channel_id, warehouse_id)`; `ix_chw_wh (environment_id, warehouse_id)`.
Notes: join row, hard-deleted. Reordering is a single op that rewrites all `sort` values for the channel in one transaction (`0..n-1`).

### 5.4 `channel_inventory_settings`

Purpose: 1:1 per channel inventory policy. Row is created with defaults by F05 `channel.create` through the `ChannelSettingsProvider` contract (F05 §8.3) that F10 implements: `defaults_for` (by channel_type: `online_store` → reservations on 20 min; `pos` → reservations off, allocate on order; `marketplace` → reservations off), `create`, `clone` (copies settings and `channel_warehouse` rows), `on_currency_changed` (no-op: no money columns), `delete_blockers` (none), `delete` (removes settings, channel_warehouse, availability rows, cancels pending notify-me requests of the channel).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| environment_id | uuid | N | | | |
| channel_id | uuid | N | | PK; FK → channel.id ON DELETE CASCADE | |
| allocation_strategy | text enum(`prioritize_sorting_order`,`prioritize_high_stock`) | N | `prioritize_sorting_order` | | 01 §7 |
| allocate_on | text enum(`order_created`,`payment`) | N | `order_created` | | `payment` = allocate when `sales_order.charge_status` becomes `full` or `authorize_status` becomes `full` (see BR-F10-31) |
| split_allocation_allowed | boolean | N | true | | Whether one order line may be allocated across several warehouses |
| prefer_single_warehouse_per_order | boolean | N | true | | Try to source the whole order from one warehouse before splitting by line (§8.5) |
| reservation_enabled | boolean | N | false | | Checkout reservations (01 §7) for **guest** checkouts with an email |
| reservation_ttl_minutes | integer | N | 20 | 1–1 440 | TTL for guest checkouts with email |
| reservation_authenticated_enabled | boolean | N | false | | Checkout reservations for signed-in customers (independent toggle; Saleor parity) |
| reservation_ttl_authenticated_minutes | integer | Y | | 1–1 440 | TTL for authenticated customers; NULL = same as `reservation_ttl_minutes` |
| reserve_preorders | boolean | N | true | | Reserve preorder units in checkout (counts against preorder thresholds) |
| backorder_policy | text enum(`disallow`,`allow`,`allow_with_limit`) | N | `disallow` | | Channel default; overridable per stock row |
| backorder_limit_default | integer | Y | | ≥ 1; required when policy = `allow_with_limit` | Max backordered units per stock row |
| stock_display_mode | text enum(`exact`,`low_stock_hint`,`in_out_only`) | N | `in_out_only` | | What Storefront API reveals (§8.18) |
| low_stock_threshold_default | integer | N | 5 | 0–100 000 | Channel-level threshold for `low_stock` state & storefront hint (overridable per stock row `low_stock_threshold`) |
| availability_scope | text enum(`channel`,`channel_and_destination`) | N | `channel_and_destination` | | `channel` = ignore destination (all channel warehouses count); `channel_and_destination` = only warehouses whose zones cover the address (§8.2) |
| availability_event_debounce_seconds | integer | N | 300 | 0–86 400 | Minimum time a new availability state must persist before OOS/back-in-stock events fire (§8.12) |
| stock_notifications_enabled | boolean | N | true | | Notify-me capture enabled for this channel |
| stock_notification_batch_ratio | numeric(6,2) | N | 3.00 | 0.1–1 000 | When stock is scarce, notify `ceil(sellable × ratio)` requests per dispatch |
| stock_notification_max_batch | integer | N | 500 | 1–10 000 | Hard cap per dispatch run per variant |
| stock_notification_expiry_days | integer | N | 90 | 1–365 | Pending requests expire after N days |
| stock_notification_cooldown_minutes | integer | N | 60 | 0–10 080 | Minimum time between dispatch waves for the same variant × channel |
| updated_at | timestamptz | N | now() | | |
| updated_by | actor_ref | Y | | | |
| version | integer | N | 1 | | Optimistic locking |

### 5.5 `stock` (prefix `stk`)

Purpose: quantities per variant × warehouse. Hot table; every reservation/allocation touches it.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| variant_id | uuid | N | | FK → product_variant.id ON DELETE RESTRICT (variant soft-delete keeps row) | |
| warehouse_id | uuid | N | | FK → warehouse.id | |
| quantity_on_hand | integer | N | 0 | −1 000 000 000..1 000 000 000; negative only via forced deduction (BR-F10-40) | Cached Σ ledger `on_hand_delta` |
| quantity_allocated | integer | N | 0 | ≥ 0 | Cached Σ `stock_allocation.quantity` |
| quantity_reserved | integer | N | 0 | ≥ 0 | Cached Σ active `stock_reservation.quantity` |
| quantity_incoming | integer | N | 0 | ≥ 0 | Cached Σ un-received transfer quantities toward this warehouse |
| quantity_available | integer | N | | GENERATED ALWAYS AS (`quantity_on_hand − quantity_allocated − quantity_reserved`) STORED | |
| safety_stock | integer | N | 0 | ≥ 0 | Withheld from storefront availability |
| low_stock_threshold | integer | Y | | ≥ 0 | Overrides channel default for this row's contribution (§8.13) |
| reorder_point | integer | Y | | ≥ 0 | Staff alert threshold (`stock.low`) on `sellable` |
| reorder_quantity | integer | Y | | ≥ 1 | Suggested replenishment qty (reports, PO later) |
| allow_backorder | boolean | Y | | | NULL = inherit channel policy; `true`/`false` override |
| backorder_limit | integer | Y | | ≥ 1 | Override of `backorder_limit_default`; NULL with `allow_backorder = true` = unlimited |
| bin_location | text | Y | | ≤ 64, `[A-Za-z0-9._/-]+` | e.g. `A-12-03` |
| unit_cost_amount | numeric(19,4) | Y | | ≥ 0 | Weighted-average unit cost (§8.16) |
| cost_currency | char(3) | Y | | = F22 `analytics_settings.reporting_currency` (valuation currency) | |
| low_stock_alert_state | text enum(`ok`,`alerted`) | N | `ok` | | Debounce for `stock.low` (§8.13) |
| low_stock_alerted_at | timestamptz | Y | | | |
| last_counted_at | timestamptz | Y | | | Last completed stocktake line |
| last_movement_at | timestamptz | Y | | | |
| last_synced_at | timestamptz | Y | | | Last external sync applied |
| ＋ standard columns | | | | | (`metadata`, `private_metadata` included) |

Indexes:
- `ux_stock_variant_wh (environment_id, variant_id, warehouse_id)` UNIQUE
- `ix_stock_wh (environment_id, warehouse_id, variant_id)`
- `ix_stock_low (environment_id, warehouse_id) WHERE reorder_point IS NOT NULL AND quantity_available - safety_stock <= reorder_point`
- `ix_stock_bin (environment_id, warehouse_id, bin_location) WHERE bin_location IS NOT NULL`
- `ix_stock_negative (environment_id) WHERE quantity_available < 0`

Notes: a stock row is created implicitly by any adjustment/import/transfer receipt for a (variant, warehouse) pair that has none; explicitly by `stock.create`. Deleting a stock row requires all quantities = 0 and no open references (BR-F10-14).

### 5.6 `stock_reservation`

Purpose: checkout holds (01 §7).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| reference_type | text enum(`checkout_line`,`post_purchase_offer`,`draft_order_line`) | N | `checkout_line` | | What holds the units (03 C-04) |
| reference_id | uuid | N | | | The holding line; = `checkout_line_id` when `reference_type = checkout_line` |
| checkout_id | uuid | Y | | FK → checkout.id ON DELETE CASCADE | Denormalized for bulk release |
| checkout_line_id | uuid | Y | | FK → checkout_line.id ON DELETE CASCADE; NOT NULL iff `reference_type = checkout_line` | Fixed FK (registry §3) |
| variant_id | uuid | N | | FK → product_variant.id | |
| channel_id | uuid | N | | FK → channel.id | |
| kind | text enum(`stock`,`preorder`) | N | `stock` | | |
| stock_id | uuid | Y | | FK → stock.id; NOT NULL iff kind = `stock` | |
| warehouse_id | uuid | Y | | FK → warehouse.id; = stock.warehouse_id | |
| quantity | integer | N | | > 0 | |
| quantity_backordered | integer | N | 0 | 0..quantity | Units reserved beyond sellable under backorder policy |
| expires_at | timestamptz | N | | | |
| created_at | timestamptz | N | now() | | |
| updated_at | timestamptz | N | now() | | |

Indexes: `ux_res_line_stock (environment_id, reference_type, reference_id, stock_id) WHERE stock_id IS NOT NULL`; `ux_res_line_pre (environment_id, reference_type, reference_id) WHERE kind = 'preorder'`; `ix_res_expiry (environment_id, expires_at)`; `ix_res_stock (stock_id)`; `ix_res_checkout (environment_id, checkout_id)`; `ix_res_preorder (environment_id, variant_id, channel_id) WHERE kind = 'preorder'`.
Hard-deleted on release/expiry/conversion. No standard columns besides those listed (ephemeral).

### 5.7 `stock_allocation`

Purpose: firm holds for order lines (01 §7).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| order_id | uuid | N | | FK → sales_order.id | Denormalized |
| order_line_id | uuid | N | | FK → order_line.id ON DELETE CASCADE | Fixed FK (registry §3) |
| variant_id | uuid | N | | FK → product_variant.id | |
| channel_id | uuid | N | | FK → channel.id | |
| kind | text enum(`stock`,`preorder`) | N | `stock` | | |
| stock_id | uuid | Y | | FK → stock.id; NOT NULL iff kind = `stock` | |
| warehouse_id | uuid | Y | | FK → warehouse.id | |
| quantity | integer | N | | ≥ 0 | Currently allocated (not yet deducted) |
| quantity_backordered | integer | N | 0 | 0..quantity | Portion not covered by sellable stock at allocation time; decreases as stock arrives (§8.5.4) |
| source | text enum(`order_created`,`payment`,`reservation`,`edit`,`manual`,`reallocation`,`preorder_conversion`,`import`) | N | | | How it was created |
| created_at | timestamptz | N | now() | | |
| updated_at | timestamptz | N | now() | | |
| created_by | actor_ref | Y | | | |

Indexes: `ux_alloc_line_stock (order_line_id, stock_id) WHERE stock_id IS NOT NULL`; `ux_alloc_line_pre (order_line_id) WHERE kind = 'preorder'`; `ix_alloc_stock (stock_id) WHERE quantity > 0`; `ix_alloc_order (environment_id, order_id)`; `ix_alloc_backorder (environment_id, variant_id) WHERE quantity_backordered > 0`; `ix_alloc_preorder (environment_id, variant_id, channel_id) WHERE kind = 'preorder'`.
Rows reaching `quantity = 0` are deleted in the same transaction (history is in `stock_movement`).

### 5.8 `stock_movement` (prefix `smv`) — partitioned monthly on `occurred_at`

Purpose: immutable ledger. Append-only: no UPDATE/DELETE grants for the application role.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK part `(id, occurred_at)` | |
| environment_id | uuid | N | | | |
| occurred_at | timestamptz | N | now() | partition key | |
| stock_id | uuid | N | | FK → stock.id (not enforced across partitions; service-validated) | |
| variant_id | uuid | N | | | Denormalized |
| warehouse_id | uuid | N | | | Denormalized |
| reason | text enum (see §5.8.1) | N | | | |
| on_hand_delta | integer | N | 0 | | |
| allocated_delta | integer | N | 0 | | |
| incoming_delta | integer | N | 0 | | |
| on_hand_after | integer | N | | | Snapshot after applying |
| allocated_after | integer | N | | | |
| reference_type | text enum(`order`,`order_line`,`fulfillment`,`return`,`transfer`,`stocktake`,`import_job`,`bulk_operation`,`integration_sync`,`adjustment`,`system`) | Y | | | |
| reference_id | uuid | Y | | | Id of referenced entity |
| reference_number | text | Y | | ≤ 64 | Human number (`#1042`, `TR-0007`, `ST-0003`) for display without joins |
| order_id | uuid | Y | | | Set for order-related reasons (fast order history) |
| adjustment_reason_id | uuid | Y | | FK → inventory_adjustment_reason.id | Required for `adjustment` |
| unit_cost_amount | numeric(19,4) | Y | | ≥ 0 | Cost of units moved in (receipts, transfer_in, return_restock) |
| cost_currency | char(3) | Y | | | |
| note | text | Y | | ≤ 1 000 | |
| batch_id | uuid | Y | | | Groups rows produced by one operation (bulk adjust, stocktake post, sync run) |
| integration_connection_id | uuid | Y | | FK → integration_connection.id | For `external_sync` |
| idempotency_key | text | Y | | ≤ 255; unique `(environment_id, idempotency_key, stock_id)` within retention (enforced in `idempotency_record` + partial index on current partition) | External event dedupe |
| actor_type | text enum(`user`,`app`,`api_key`,`customer`,`system`,`automation`) | N | | | 01 §8 |
| actor_id | uuid | Y | | | |

Indexes (per partition): `(environment_id, stock_id, occurred_at DESC)`, `(environment_id, variant_id, occurred_at DESC)`, `(environment_id, warehouse_id, occurred_at DESC)`, `(environment_id, reference_type, reference_id)`, `(environment_id, order_id) WHERE order_id IS NOT NULL`, `(environment_id, batch_id) WHERE batch_id IS NOT NULL`.

Retention: 7 years default (inventory records are accounting-relevant); partitions older than 25 months are moved to cold storage but stay queryable via export (F23).

#### 5.8.1 Movement reasons

| Reason | on_hand_delta | allocated_delta | incoming_delta | Reference | Produced by |
|---|---|---|---|---|---|
| `initial_stock` | +q | 0 | 0 | — | `stock.create` with initial quantity |
| `adjustment` | ±q | 0 | 0 | adjustment / bulk_operation | `inventory.adjust` (reason code mandatory) |
| `stocktake` | ±variance | 0 | 0 | stocktake | `stocktake.complete` |
| `import` | ±q | 0 | 0 | import_job | F23 import (set or delta) |
| `external_sync` | ±q | 0 | 0 | integration_sync | F24 connector via `inventory.sync_levels` |
| `allocation` | 0 | +q | 0 | order_line | §8.5 |
| `allocation_release` | 0 | −q | 0 | order_line | cancel, edit, reallocation, expiry |
| `fulfillment` | −q | −q (allocated part) | 0 | fulfillment | §8.7 deduction |
| `fulfillment_cancel` | +q (if restock) | +q (if re-allocated) | 0 | fulfillment | §8.8 |
| `return_restock` | +q | 0 | 0 | return | §8.8 |
| `transfer_out` | −q | 0 | 0 | transfer | transfer shipped (source) |
| `transfer_in_transit` | 0 | 0 | +q | transfer | transfer shipped (destination) |
| `transfer_in` | +q | 0 | −q | transfer | transfer received (destination) |
| `transfer_loss` | 0 | 0 | −q | transfer | transfer closed with shortfall / damaged units |
| `transfer_cancel` | +q (source) / 0 | 0 | −q (destination) | transfer | cancel of in-transit transfer |
| `preorder_conversion` | 0 | +q | 0 | order_line | §8.11 |
| `order_import` | −q / 0 | 0 | 0 | order | F23 order import with stock policy `deduct` |
| `correction` | ±q | ±q | ±q | system | Reconciliation job fixing cache drift (§8.19), always with note |

### 5.9 `stock_transfer` (prefix `stt`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| number | text | N | | unique per env; from `order_number_sequence` key `stock_transfer` (F18), default format `TR-{seq:5}` | Human number |
| status | text enum(`draft`,`in_transit`,`partially_received`,`received`,`cancelled`) | N | `draft` | | §7.1 |
| source_warehouse_id | uuid | N | | FK → warehouse.id | |
| destination_warehouse_id | uuid | N | | FK → warehouse.id; ≠ source | |
| expected_arrival_on | date | Y | | ≥ created date | |
| shipped_at | timestamptz | Y | | | |
| received_at | timestamptz | Y | | | Set when status → `received` |
| cancelled_at | timestamptz | Y | | | |
| carrier | text | Y | | ≤ 100 | Free text or carrier code |
| tracking_number | text | Y | | ≤ 100 | |
| tracking_url | text | Y | | https URL ≤ 2 000 | |
| note | text | Y | | ≤ 2 000 | |
| total_quantity | integer | N | 0 | ≥ 0 | Cache Σ lines.quantity |
| total_received | integer | N | 0 | ≥ 0 | Cache Σ lines.quantity_received |
| total_damaged | integer | N | 0 | | |
| total_lost | integer | N | 0 | | |
| external_reference | text | Y | | unique per env when not null | |
| ＋ standard columns | | | | | |

Indexes: `ux_transfer_number (environment_id, number)`; `ix_transfer_status (environment_id, status, created_at DESC)`; `ix_transfer_src (environment_id, source_warehouse_id, status)`; `ix_transfer_dst (environment_id, destination_warehouse_id, status)`.

### 5.10 `stock_transfer_line`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| transfer_id | uuid | N | | FK → stock_transfer.id ON DELETE CASCADE | |
| variant_id | uuid | N | | FK → product_variant.id; unique `(transfer_id, variant_id)` | |
| quantity | integer | N | | 1–1 000 000 | Quantity shipped (editable only in `draft`) |
| quantity_received | integer | N | 0 | 0..quantity | Added to destination on hand |
| quantity_damaged | integer | N | 0 | 0..quantity − received | Arrived unusable; written off (`transfer_loss`) |
| quantity_lost | integer | N | 0 | | Set on close: `quantity − received − damaged` |
| unit_cost_amount | numeric(19,4) | Y | | | Source `stock.unit_cost_amount` captured at ship |
| sort | integer | N | 0 | | |
| note | text | Y | | ≤ 500 | |
| created_at / updated_at | timestamptz | N | now() | | |

### 5.11 `inventory_adjustment_reason`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| code | text | N | | `^[a-z0-9_]{2,64}$`; unique per env | Stable API code |
| name | text | N | | 1–100 | Display name |
| description | text | Y | | ≤ 500 | |
| kind | text enum(`receipt`,`damage`,`loss`,`found`,`correction`,`return_to_supplier`,`internal_use`,`sample`,`expired`,`other`) | N | `other` | | Reporting category (shrinkage reports in F22) |
| direction | text enum(`increase`,`decrease`,`both`) | N | `both` | | Allowed sign of `on_hand_delta` |
| requires_note | boolean | N | false | | |
| captures_unit_cost | boolean | N | false | | UI asks for unit cost (receipts); updates WAC |
| is_system | boolean | N | false | | Seeded; code/kind/direction immutable; can be deactivated but not deleted |
| is_active | boolean | N | true | | |
| sort | integer | N | 0 | | |
| ＋ standard columns | | | | | |

Seed rows (per environment):

| code | name | kind | direction | requires_note | captures_unit_cost |
|---|---|---|---|---|---|
| `received` | Received / restocked from supplier | receipt | increase | false | true |
| `damaged` | Damaged | damage | decrease | false | false |
| `lost_stolen` | Lost or stolen | loss | decrease | false | false |
| `found` | Found | found | increase | false | false |
| `count_correction` | Count correction | correction | both | false | false |
| `returned_to_supplier` | Returned to supplier | return_to_supplier | decrease | false | false |
| `internal_use` | Internal use | internal_use | decrease | true | false |
| `promotional_sample` | Promotional / sample | sample | decrease | false | false |
| `expired` | Expired | expired | decrease | false | false |
| `other` | Other | other | both | true | false |

### 5.12 `stocktake` (prefix `stc`) — **NEW — not in registry**

Purpose: cycle count / full inventory session header.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| number | text | N | | unique per env; sequence key `stocktake`, default `ST-{seq:5}` | |
| name | text | N | | 1–200 | e.g. "Aisle A weekly count" |
| warehouse_id | uuid | N | | FK → warehouse.id | |
| status | text enum(`draft`,`counting`,`review`,`completed`,`cancelled`) | N | `draft` | | §7.2 |
| scope | jsonb | N | `{"type":"full"}` | JSON schema §5.12.1 | Which stock rows are included |
| is_blind | boolean | N | true | | Counters do not see expected quantities |
| include_zero_stock | boolean | N | false | | Include rows with on_hand = 0 |
| snapshot_at | timestamptz | Y | | | Set on `start` |
| started_at | timestamptz | Y | | | |
| submitted_at | timestamptz | Y | | | → review |
| completed_at | timestamptz | Y | | | |
| cancelled_at | timestamptz | Y | | | |
| assigned_user_ids | uuid[] | N | `{}` | each FK → user_account.id (members of org) | Counters |
| note | text | Y | | ≤ 2 000 | |
| line_count | integer | N | 0 | | Cache |
| counted_line_count | integer | N | 0 | | Cache |
| variance_units_net | integer | Y | | | Set at completion: Σ adjustment |
| variance_units_abs | integer | Y | | | Σ |adjustment| |
| variance_value_amount | numeric(19,4) | Y | | | Σ adjustment × unit_cost |
| cost_currency | char(3) | Y | | | |
| ＋ standard columns | | | | | |

Indexes: `ux_stocktake_number (environment_id, number)`; `ix_stocktake_wh_status (environment_id, warehouse_id, status)`.

#### 5.12.1 `scope` JSON schema

```json
{
  "type": "partial",
  "bin_prefixes": ["A-", "B-01"],
  "category_ids": ["cat_8Hk2..."],
  "product_type_ids": [],
  "brand_ids": [],
  "variant_ids": [],
  "only_with_movements_since": "2026-11-01T00:00:00Z",
  "abc_class": null
}
```

`type`: `full` (all stock rows of the warehouse, honoring `include_zero_stock`) or `partial` (union of non-empty selectors). Limits: ≤ 50 bin prefixes, ≤ 100 ids per selector, resulting lines ≤ 50 000 per stocktake (else `STOCKTAKE_TOO_LARGE`).

### 5.13 `stocktake_line` — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| stocktake_id | uuid | N | | FK → stocktake.id ON DELETE CASCADE | |
| variant_id | uuid | N | | FK → product_variant.id; unique `(stocktake_id, variant_id)` | |
| stock_id | uuid | Y | | FK → stock.id | NULL for "found" variants without a stock row in this warehouse |
| bin_location | text | Y | | | Snapshot at start (sorting for count sheets) |
| expected_quantity | integer | N | 0 | | `on_hand` at `snapshot_at` |
| counted_quantity | integer | Y | | 0–1 000 000 000 | |
| counted_at | timestamptz | Y | | | |
| counted_by_type / counted_by_id | actor_ref | Y | | | |
| count_history | jsonb | N | `'[]'` | ≤ 20 entries | Previous counts on recount: `[{qty, at, by}]` |
| system_quantity_at_count | integer | Y | | | Computed at completion (§8.10) |
| adjustment_quantity | integer | Y | | | `counted − system_quantity_at_count` |
| status | text enum(`pending`,`counted`,`recount_requested`,`accepted`,`skipped`) | N | `pending` | | |
| is_added | boolean | N | false | | Line added during counting (not in initial scope) |
| note | text | Y | | ≤ 500 | |
| updated_at | timestamptz | N | now() | | |

Indexes: `(stocktake_id, bin_location, variant_id)`; `(stocktake_id, status)`.

### 5.14 `stock_notification_request` (prefix `snr`)

Purpose: "Notify me when back in stock".

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| variant_id | uuid | N | | FK → product_variant.id | |
| product_id | uuid | N | | FK → product.id | Denormalized for reporting |
| channel_id | uuid | N | | FK → channel.id | |
| customer_id | uuid | Y | | FK → customer.id ON DELETE SET NULL | Linked when known/identified |
| email | citext | Y | | RFC 5322 ≤ 254; required when `delivery_channel = email` | |
| phone | text | Y | | E.164; required when `delivery_channel = sms` | |
| delivery_channel | text enum(`email`,`sms`,`push`) | N | `email` | `push` requires customer_id | |
| locale | text | N | channel default locale | BCP-47 enabled for channel | Message language |
| status | text enum(`pending`,`queued`,`notified`,`cancelled`,`expired`,`failed`) | N | `pending` | | §7.3 |
| source | text enum(`storefront`,`admin`,`api`,`import`,`automation`) | N | | | |
| marketing_opt_in | boolean | N | false | | Shopper also ticked marketing consent (recorded in F19 `messaging_consent`, topic `marketing`) |
| consent_reference | text | Y | | | Id of the F19 consent record for topic `back_in_stock` (transactional-like, explicit request) |
| expires_at | timestamptz | N | created + channel expiry days | | |
| queued_at | timestamptz | Y | | | Selected in a dispatch wave |
| notified_at | timestamptz | Y | | | F19 accepted the message |
| message_id | uuid | Y | | FK → message.id (F19) | |
| dispatch_wave_id | uuid | Y | | | Groups requests notified together |
| attempts | smallint | N | 0 | ≤ 5 | |
| last_error | text | Y | | ≤ 1 000 | |
| cancel_token_hash | text | N | | sha256 of a 32-byte random token | For one-click unsubscribe link |
| request_ip_hash | text | Y | | sha256(ip + env salt) | Abuse control without storing raw IP |
| ＋ standard columns | | | | | |

Indexes:
- `ux_snr_active_email (environment_id, variant_id, channel_id, email) WHERE status IN ('pending','queued') AND email IS NOT NULL`
- `ux_snr_active_phone (environment_id, variant_id, channel_id, phone) WHERE status IN ('pending','queued') AND phone IS NOT NULL`
- `ix_snr_fifo (environment_id, variant_id, channel_id, created_at) WHERE status = 'pending'`
- `ix_snr_customer (environment_id, customer_id)`; `ix_snr_expiry (environment_id, expires_at) WHERE status = 'pending'`

GDPR: F14 erasure → F10 hook deletes requests of the customer/email (hard delete).

### 5.15 `variant_channel_availability` — **NEW — not in registry**

Purpose: materialized per variant × channel availability state and destination-agnostic sellable quantity; enables fast storefront reads, search facets and debounced transition events.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| environment_id | uuid | N | | | |
| variant_id | uuid | N | | PK part; FK → product_variant.id ON DELETE CASCADE | |
| channel_id | uuid | N | | PK part; FK → channel.id ON DELETE CASCADE | |
| quantity_sellable | integer | N | 0 | ≥ 0 | Σ sellable over channel warehouses (destination-agnostic, private warehouses included) |
| quantity_backorderable | integer | Y | | | Remaining backorder headroom; NULL = unlimited |
| quantity_preorderable | integer | Y | | | Remaining preorder headroom; NULL = unlimited |
| click_and_collect_quantity | integer | N | 0 | | Max sellable at any single `local_stock` pickup warehouse, or channel total if any `all_warehouses` pickup exists |
| state | text enum(`in_stock`,`low_stock`,`out_of_stock`,`backorder`,`preorder`,`not_tracked`) | N | | | Current effective state (§8.12) |
| state_changed_at | timestamptz | N | now() | | |
| published_state | text enum (same) | N | | | Last state for which events were emitted (debounced) |
| published_state_at | timestamptz | N | now() | | |
| pending_state_since | timestamptz | Y | | | When `state ≠ published_state` began |
| low_stock_threshold | integer | N | | | Effective channel threshold used |
| computed_at | timestamptz | N | now() | | |

Indexes: PK `(variant_id, channel_id)`; `ix_vca_state (environment_id, channel_id, state)`; `ix_vca_pending (environment_id, pending_state_since) WHERE pending_state_since IS NOT NULL`.

### 5.16 Columns owned by other modules that F10 relies on (assumptions — owners must honor)

| Table.column | Owner | Type / semantics F10 expects |
|---|---|---|
| `product_variant.track_inventory` | F07 | boolean NOT NULL default true |
| `product_variant.is_preorder` | F07 | boolean NOT NULL default false |
| `product_variant.preorder_end_at` | F07 | timestamptz NULL; when passed, scheduler calls `inventory.convert_preorders(variant)` (§8.11) |
| `product_variant.preorder_global_threshold` | F07 | integer NULL (NULL = unlimited) |
| `product_variant.sku` | F07 | text, unique per env when not null |
| `variant_channel_listing.preorder_quantity_threshold` | F07 | integer NULL |
| `variant_channel_listing.cost_amount` | F07 | fallback unit cost when `stock.unit_cost_amount` is NULL |
| `product_type.kind`, `product_type.is_shipping_required` | F06 | `kind = bundle` ⇒ availability derived from components |
| `bundle_component(bundle_variant_id, component_variant_id, quantity, is_optional, choice_group_id)` | F11 | quantity ≥ 1 |
| `checkout_line(id, checkout_id, variant_id, quantity, bundle_parent_line_id)` | F15 | |
| `checkout(channel_id, email, customer_id, shipping_address, delivery)` | F15 | reservation trigger |
| `order_line(id, order_id, variant_id, quantity, quantity_fulfilled, quantity_cancelled, bundle_parent_line_id)` | F18 | |
| `sales_order.number`, `sales_order.channel_id`, `sales_order.shipping_address` | F18 | |
| `order_number_sequence` keys `stock_transfer`, `stocktake` | F18 | generic document sequence (F18 §5) |
| `shipping_zone_*` + `F17.zones_covering(channel_id, address)` | F17 | |

### 5.17 Entity-relationship diagram

```mermaid
erDiagram
    warehouse ||--o{ warehouse_translation : "translations"
    warehouse ||--o{ channel_warehouse : "assigned to"
    channel ||--o{ channel_warehouse : "uses"
    channel ||--|| channel_inventory_settings : "policy"
    product_variant ||--o{ stock : "stocked as"
    warehouse ||--o{ stock : "holds"
    stock ||--o{ stock_reservation : "held by"
    checkout_line ||--o{ stock_reservation : "reserves"
    stock ||--o{ stock_allocation : "allocated by"
    order_line ||--o{ stock_allocation : "allocates"
    stock ||--o{ stock_movement : "ledger"
    inventory_adjustment_reason ||--o{ stock_movement : "explains"
    warehouse ||--o{ stock_transfer : "source"
    warehouse ||--o{ stock_transfer : "destination"
    stock_transfer ||--|{ stock_transfer_line : "lines"
    product_variant ||--o{ stock_transfer_line : "moved"
    warehouse ||--o{ stocktake : "counted in"
    stocktake ||--|{ stocktake_line : "lines"
    stock ||--o{ stocktake_line : "counted"
    product_variant ||--o{ stock_notification_request : "awaited"
    channel ||--o{ stock_notification_request : "in"
    customer ||--o{ stock_notification_request : "requests"
    product_variant ||--o{ variant_channel_availability : "availability"
    channel ||--o{ variant_channel_availability : "per channel"
    shipping_zone_warehouse }o--|| warehouse : "zone coverage (F17)"
```


---

## 6. Business rules & invariants

### 6.1 Warehouses
- **BR-F10-01** `warehouse.name` and `slug` are unique per environment among non-deleted warehouses. Slug auto-generated from name on create; editable; changing it does not create redirects (warehouses have no storefront URLs).
- **BR-F10-02** `is_private = true` ⇒ `click_and_collect_option = 'disabled'` (DB CHECK). Setting `is_private` on a warehouse with C&C enabled returns `INVALID` (`field: is_private`, message "Disable click & collect first").
- **BR-F10-03** A warehouse with `click_and_collect_option ≠ disabled` must have a valid address with `latitude/longitude` OR at least `postal_code`, `city`, `country`; and non-empty `opening_hours.regular` (else `INVALID`, code `PICKUP_HOURS_REQUIRED`).
- **BR-F10-04** Deactivating a warehouse (`is_active = false`): (a) excluded immediately from availability, reservations, new allocations and pickup lists; (b) existing reservations on its stock are released; (c) existing allocations remain and can still be fulfilled from it or reallocated by staff; (d) triggers availability recompute for all its variants (async job, §8.12).
- **BR-F10-05** `business_days` must contain ≥ 1 day; `processing_days` 0–30; `fulfillment_cutoff_time` interpreted in `warehouse.timezone`.
- **BR-F10-06** Delete = soft delete. Allowed only when: all its stock rows have `on_hand = allocated = reserved = incoming = 0`; no transfers in `draft|in_transit|partially_received`; no stocktake in `draft|counting|review`; no open fulfillment (F18 status `waiting_for_approval|pending`) referencing it. Otherwise `DEPENDENCY` with `details.blockers[]`. On delete: channel_warehouse rows and shipping_zone_warehouse rows (F17 hook) are removed; stock rows remain for history but are hidden.
- **BR-F10-07** `external_reference` unique per environment; API accepts `ext:<value>` wherever a warehouse id is accepted (01 §3).
- **BR-F10-07a** *Unreachable warehouse* (warning, never blocking): an active, non-private warehouse assigned to ≥ 1 channel that belongs to **no shipping zone** serving any of those channels (F17) cannot ship anything except click & collect. It is flagged `readiness.warnings[] = {code: "WAREHOUSE_NO_SHIPPING_ZONE", channel_ids[]}` on `warehouse.get/list`, shown as a list badge and detail banner, and counted in F05 channel readiness. Recomputed on `shipping_zone.*` and `channel.warehouses_changed` events.

### 6.2 Channel assignment & settings
- **BR-F10-08** A warehouse may be assigned to any number of channels; a channel may have 0..200 warehouses. A channel with 0 active warehouses has every tracked variant `out_of_stock` (unless preorder/not_tracked).
- **BR-F10-09** `channel_warehouse.sort` is contiguous `0..n−1` after every reorder; insert appends at the end unless `sort` is given (then subsequent rows shift).
- **BR-F10-10** Removing a warehouse from a channel releases all reservations of that channel on the warehouse's stock; allocations of existing orders are unaffected.
- **BR-F10-11** Changing `allocation_strategy`, `allocate_on`, `split_allocation_allowed` affects only future allocations.
- **BR-F10-12** Turning `reservation_enabled` (guests) or `reservation_authenticated_enabled` (signed-in) off deletes all active reservations of the channel (job, batches of 1 000) and recomputes `quantity_reserved` for affected stocks.
- **BR-F10-13** `backorder_policy = allow_with_limit` requires `backorder_limit_default ≥ 1`.

### 6.3 Stock
- **BR-F10-14** One stock row per (variant, warehouse). A stock row can be deleted only when `on_hand = allocated = reserved = incoming = 0` and no `stock_allocation`/`stock_reservation`/open stocktake line references it; else `DEPENDENCY`.
- **BR-F10-15** `quantity_on_hand`, `quantity_allocated`, `quantity_reserved`, `quantity_incoming` are **never written directly** by API clients; they change only through the operations in §8 that also write movements (or reservation rows). The API "set quantity" operation is translated to an `adjustment`/`import`/`external_sync` movement with `on_hand_delta = target − current`.
- **BR-F10-16** Cache invariant (checked by reconciliation §8.19): `on_hand = Σ movement.on_hand_delta`, `allocated = Σ allocation.quantity (kind=stock)`, `reserved = Σ reservation.quantity WHERE expires_at > now()` (expired-but-not-swept rows are tolerated up to one sweep interval), `incoming = Σ open transfer lines remaining`.
- **BR-F10-17** `quantity_allocated ≥ 0` and `quantity_reserved ≥ 0` always (DB CHECK). `quantity_on_hand < 0` only as result of a forced deduction (BR-F10-40) or an external absolute sync below allocated-and-shipped; such rows appear in the "Negative stock" filter and emit `stock.negative`.
- **BR-F10-18** Variants with `track_inventory = false`: stock rows may exist (informational on_hand), but reservations/allocations are **not** created; availability state is `not_tracked`; storefront shows "in stock"; fulfillment deduction still decrements `on_hand` if a stock row exists in the fulfilling warehouse **only if** `on_hand > 0` (never drives negative), otherwise no movement. Rationale: merchants often track "approximate" stock for untracked items.
- **BR-F10-19** Digital (`product_type.kind ∈ {digital, gift_card}` with `is_shipping_required = false`) and `service` variants are treated as `track_inventory = false` regardless of the flag unless the flag is explicitly true (limited digital editions, event tickets).
- **BR-F10-20** `safety_stock` reduces storefront-sellable quantity; staff allocations (draft orders, manual reallocation) may consume safety stock with explicit `allow_safety_stock = true`.
- **BR-F10-21** `unit_cost_amount` is readable only with `products:read_cost` (field omitted otherwise, never in Storefront API).

### 6.4 Reservations (checkout)
- **BR-F10-22** Reservations are created only if the channel's toggle for the checkout's kind is on (`reservation_authenticated_enabled` when `customer_id` is set, else `reservation_enabled`) and the checkout has an email or a customer (01 §7). Created/refreshed on: line add, line quantity change, email capture, shipping address change (destination may change warehouse set), checkout activity refresh (any mutation). Refresh extends `expires_at = now() + ttl` for all reservations of the checkout.
- **BR-F10-23** Reservation never makes a stock row's `available` negative unless backorders are allowed for that row; with backorders it may consume backorder headroom (tracked in `quantity_backordered`).
- **BR-F10-24** Reservation failure is **non-blocking for the cart**: lines that cannot be (fully) reserved get a checkout line problem `INSUFFICIENT_STOCK` (F15) with `available_quantity`; checkout completion re-checks and fails with `INSUFFICIENT_STOCK` if still not satisfiable.
- **BR-F10-25** Another shopper's reservation counts against availability; a shopper's own reservations do **not** count against their own availability checks (`exclude_checkout_id`).
- **BR-F10-26** Expired reservations are ignored in availability immediately (query filters `expires_at > now()`) and physically deleted by the sweeper (§8.17) every 60 s, which also decrements `quantity_reserved`.
- **BR-F10-27** Reservation TTL: `reservation_ttl_authenticated_minutes` for checkouts with `customer_id`, else `reservation_ttl_minutes`. Max total lifetime of a reservation chain is not capped (refreshed by activity) but F15 checkout expiry deletes them.
- **BR-F10-28** Bundles: reservations are created for component variants (expanded via `bundle_component` × line quantity); the bundle variant itself is never reserved unless it is tracked itself (kit pre-assembled, `track_inventory = true` and no components → treated as normal variant).

### 6.5 Allocations (orders)
- **BR-F10-29** Allocation occurs for every order line of a tracked variant (or bundle components) when the order is created (`allocate_on = order_created`) or when it becomes paid (`allocate_on = payment`). Draft orders never allocate. Unconfirmed orders allocate (stock is promised while staff confirms).
- **BR-F10-30** Existing reservations of the source checkout are converted into allocations on the **same stock rows** first (source `reservation`), inside the order-creation transaction; any remainder is allocated by strategy.
- **BR-F10-31** `allocate_on = payment`: at order creation, reservations are kept and their `expires_at` extended to `order.payment_due_at` (F18; default checkout-origin expiry, max 7 days) so stock is still held; when F18 signals `order.paid` (or `authorize_status = full`), reservations convert to allocations. If the order expires/cancels, reservations are released. If reservations were disabled, nothing is held until payment (oversell risk accepted, BR-F10-32).
- **BR-F10-32** Insufficient stock at allocation time:
  - channel/row allows backorder (within limit) → allocate with `quantity_backordered`;
  - else for `origin = checkout`: F15 already validated; a race may still happen (reservations disabled) → allocation succeeds with `quantity_backordered` > 0 **and** event `stock.oversold` + order event `oversold_items` (F18) — order is never rejected after payment;
  - for staff/API order creation (`origin ≠ checkout`): error `INSUFFICIENT_STOCK` unless input `allow_oversell = true` (permission `inventory:oversell`... implemented as `orders:write` + `inventory:adjust`).
- **BR-F10-33** `split_allocation_allowed = false`: each line must be satisfied from a single warehouse; if no single warehouse has enough, allocate the line entirely to the best warehouse with backorder (if allowed) or fail per BR-F10-32.
- **BR-F10-34** Allocation is restricted to the **fulfillable warehouse set** for the order's channel and shipping address (§8.2). For click & collect orders: `local_stock` ⇒ only the pickup warehouse; `all_warehouses` ⇒ any channel warehouse (pickup warehouse first), F18 creates transfer suggestion when the source ≠ pickup warehouse.
- **BR-F10-35** Order line quantity decrease / line removal / partial cancel releases allocations in reverse priority order (last-priority warehouse first; backordered units first).
- **BR-F10-36** Staff can **reallocate** (move allocation between warehouses) for unfulfilled quantities: `inventory.reallocate(order_line, from_stock, to_stock, qty)` writes `allocation_release` + `allocation` movements in one batch.
- **BR-F10-37** Allocation and reservation never cross environments or channels (channel_id on rows must equal checkout/order channel).

### 6.6 Deduction & restock
- **BR-F10-38** Deduction (§8.7) happens when an F18 fulfillment enters `fulfilled`. For each fulfillment line: consume allocations of the order line on the fulfillment's warehouse; `on_hand −= qty`, `allocated −= allocated_part`.
- **BR-F10-39** Fulfilling from a warehouse **without** a matching allocation (staff chooses another warehouse) first releases allocations elsewhere for that quantity, then deducts from the chosen warehouse (`allocated_delta = 0`, `on_hand_delta = −qty`).
- **BR-F10-40** Deduction that would make `available` (excluding this order's allocation) negative requires `allow_stock_to_be_exceeded = true` (F18 fulfill input; permission `orders:fulfill`). Without it → `INSUFFICIENT_STOCK` (details per line: `required`, `on_hand`, `allocated_other`).
- **BR-F10-41** Fulfillment cancellation (F18) with `restock = true` and `restock_warehouse_id` → `fulfillment_cancel` movement `on_hand +qty` in that warehouse; lines become unfulfilled again and are **re-allocated** (source `reallocation`) to that warehouse when it is in the order's fulfillable set, else by strategy. With `restock = false` lines become unfulfilled and are re-allocated by strategy without on_hand increase (goods considered lost; staff typically adjusts later).
- **BR-F10-42** Return restock (§8.8): only units with return-line `restock_decision = restock` are added to `on_hand` of the chosen warehouse (`return_restock`, unit cost = current WAC of the target row or the order line's snapshot cost if available). `no_restock` units produce no movement; `write_off` units produce no movement (they were already deducted at fulfillment).
- **BR-F10-43** Order cancellation releases all allocations (`allocation_release`) and reservations; preorder allocations are deleted (they hold no stock but count against thresholds).

### 6.7 Backorders
- **BR-F10-44** Effective backorder rule for a stock row: `allow_backorder` (row) ?? (channel `backorder_policy ≠ disallow`); limit: `backorder_limit` (row) ?? (`backorder_limit_default` when policy = `allow_with_limit`) ?? unlimited. A row's **backorder headroom** = `limit − Σ quantity_backordered of its allocations and reservations` (unlimited ⇒ ∞).
- **BR-F10-45** Backorder applies per channel: if a warehouse is shared by channels with different policies, the channel of the checkout/order decides; the row override applies to all channels.
- **BR-F10-46** When stock is received (positive on_hand movement) on a row with backordered allocations, `quantity_backordered` is reduced FIFO by allocation `created_at` (§8.5.4) and F18 is notified (`stock.backorder_covered` internal event → order event `backorder_covered`).
- **BR-F10-47** Storefront availability with backorder: `is_available = true`, `state = backorder` when sellable = 0 and headroom > 0; PDP may show "Ships in X days" using `metadata` or F17 estimates (not computed by F10).

### 6.8 Preorders
- **BR-F10-48** A variant is in preorder iff `product_variant.is_preorder = true` and (`preorder_end_at IS NULL OR preorder_end_at > now()`).
- **BR-F10-49** Preorder units do not touch stock rows. They are reserved/allocated with `kind = preorder`, limited by: per channel `variant_channel_listing.preorder_quantity_threshold` (Σ preorder allocations + active preorder reservations in that channel ≤ threshold) and global `product_variant.preorder_global_threshold` (Σ across channels ≤ threshold). NULL threshold = unlimited.
- **BR-F10-50** Preorder variants cannot be added to a transfer as "source stock" but may hold on_hand (merchant receiving goods ahead of `preorder_end_at`); such on_hand is not sellable while in preorder (all sales are preorder allocations) — avoids double counting.
- **BR-F10-51** Ending preorder (time passes, or staff runs `variant.end_preorder` which sets `is_preorder = false`): conversion job (§8.11) converts preorder allocations to stock allocations by strategy (FIFO by order `created_at`); shortages become backordered allocations regardless of backorder policy (the customer already bought) and staff is alerted (`stock.preorder_shortage`). Preorder reservations in active checkouts are deleted and re-reserved as stock reservations on next checkout activity.
- **BR-F10-52** A variant cannot be both bundle-derived and preorder at the bundle level; a bundle is in preorder iff any required component is in preorder (state `preorder`, quantity = min rule).

### 6.9 Bundles
- **BR-F10-53** Bundle variant availability = `min over required components c of floor(avail(c) / c.quantity)`; optional components are ignored for availability; choice-group components use the selected variant (checkout line children) when computing line-level availability, and `max over group options` for PDP-level availability.
- **BR-F10-54** Bundle lines are represented in F15/F18 as a parent line + component child lines (`bundle_parent_line_id`); F10 reserves/allocates/deducts **child lines only**.

### 6.10 Transfers
- **BR-F10-55** Source ≠ destination; both active; lines unique per variant; ≤ 1 000 lines per transfer.
- **BR-F10-56** Ship (`draft → in_transit`) requires for each line `sellable_for_transfer(source row) ≥ quantity`, where `sellable_for_transfer = on_hand − allocated − reserved` (safety stock may be transferred). Option `allow_negative = false` always (no forced transfers).
- **BR-F10-57** Receive is incremental; each receive call specifies per-line `received` and `damaged` deltas; Σ received + damaged ≤ quantity. Destination stock row is created if missing.
- **BR-F10-58** `close` on `partially_received` sets remaining as lost (`transfer_loss`) and status `received`. `cancel` allowed in `draft` (no movements) or `in_transit` with nothing received (full `transfer_cancel` back to source); not allowed after any receipt (use close).
- **BR-F10-59** Units in transit are not sellable anywhere; they appear as `quantity_incoming` on the destination.

### 6.11 Adjustments & stocktake
- **BR-F10-60** Each adjustment requires an active `inventory_adjustment_reason`; sign must match `direction`; `note` required if `requires_note`; `unit_cost` required if `captures_unit_cost` and delta > 0 (else WAC unchanged).
- **BR-F10-61** Adjustment cannot drive `on_hand` below `allocated` unless `force = true` (then emits `stock.oversold` for affected allocations as `quantity_backordered` increases — see §8.5.5 re-evaluation).
- **BR-F10-62** One active (`counting|review`) stocktake per warehouse may overlap scopes only if they share no stock rows (checked at start: `STOCKTAKE_SCOPE_CONFLICT`).
- **BR-F10-63** Stocktake does not freeze stock; variance is computed movement-aware (§8.10) so sales during counting are not double-counted.
- **BR-F10-64** Posting a stocktake requires all lines `counted|accepted|skipped`; `pending` lines must be explicitly skipped (`skip_uncounted = true`) or counted as zero (`uncounted_as_zero = true`).

### 6.12 Events & notifications
- **BR-F10-65** `stock.updated` is emitted at most once per stock row per transaction (coalesced), carrying final quantities.
- **BR-F10-66** `variant.out_of_stock` / `variant.back_in_stock` are emitted per **channel** on debounced transitions of `variant_channel_availability.published_state` across the "purchasable" boundary (`in_stock|low_stock|backorder|preorder|not_tracked` ↔ `out_of_stock`) (§8.12).
  - Build note (fix, 2026-12-18): the debounce is measured on the application clock, the same clock that stamps `pending_state_since` in the recompute job; comparing it with the database clock (`clock_timestamp()`) left a crossing with debounce 0 unpublished whenever the two drifted.
- **BR-F10-67** `stock.low` is emitted per stock row once when `sellable ≤ reorder_point` (state `ok → alerted`) and re-armed only after `sellable > reorder_point` again (§8.13). Additionally `variant.low_stock` (per channel) when channel state enters `low_stock`.
- **BR-F10-68** Notify-me: one active request per (variant, channel, email|phone); a variant in `in_stock|low_stock|backorder|preorder|not_tracked` state rejects new requests with `ALREADY_AVAILABLE` (storefront should show add-to-cart instead); requests require consent capture (F19) and are rate-limited (5 per IP-hash per hour, 50 per email per day).
- **BR-F10-69** Dispatch when the channel's published state becomes purchasable: FIFO by `created_at`, wave size per §8.14; each request notified at most once; after notification, status `notified` (re-subscription allowed afterwards).

### 6.13 External sync
- **BR-F10-70** Sync writes go through `inventory.sync_levels` with mode `absolute` or `delta` per connection (F24 setting `stock_sync_mode`), each item idempotent by `(connection, external_event_id|snapshot_id, sku, warehouse)`.
- **BR-F10-71** Absolute mode is movement-aware: target on_hand = `external_qty − Σ unsynced outbound deductions since external snapshot time` (§8.15); items with `as_of` older than the last applied sync for that stock are ignored (`STALE_SNAPSHOT`, counted as skipped).
- **BR-F10-72** Sync never changes allocations/reservations; if the new on_hand < allocated, the row becomes over-allocated → backorder flags + `stock.oversold`.

---

## 7. State machines

### 7.1 Stock transfer

```mermaid
stateDiagram-v2
    [*] --> draft : stock_transfer.create
    draft --> draft : update lines / header
    draft --> in_transit : ship (source on_hand -= q, dest incoming += q)
    draft --> cancelled : cancel (no movements)
    in_transit --> partially_received : receive (some lines/qty)
    in_transit --> received : receive (all qty received/damaged)
    in_transit --> cancelled : cancel (nothing received: return to source)
    partially_received --> partially_received : receive
    partially_received --> received : receive remaining / close (remaining = lost)
    received --> [*]
    cancelled --> [*]
```

| Transition | Op | Guards | Side effects | Event |
|---|---|---|---|---|
| → draft | `stock_transfer.create` | warehouses active & distinct | number assigned | `inventory.transfer.created` |
| draft → in_transit | `stock_transfer.ship` | ≥ 1 line; source sellable_for_transfer ≥ qty per line (row lock) | `transfer_out` (source), `transfer_in_transit` (dest), capture unit cost, `shipped_at` | `inventory.transfer.shipped`, `stock.updated` ×n |
| in_transit/partially_received → partially_received/received | `stock_transfer.receive` | Σ deltas within remaining | `transfer_in` (+on_hand, −incoming) for received; `transfer_loss` (−incoming) for damaged; WAC update at destination | `inventory.transfer.received` (with `is_complete`) |
| partially_received → received | `stock_transfer.close` | — | `transfer_loss` for remaining; `quantity_lost` set | `inventory.transfer.closed` |
| draft → cancelled | `stock_transfer.cancel` | — | none | `inventory.transfer.cancelled` |
| in_transit → cancelled | `stock_transfer.cancel` | total_received = 0 and total_damaged = 0 | `transfer_cancel`: source +qty, dest −incoming | `inventory.transfer.cancelled` |

### 7.2 Stocktake

```mermaid
stateDiagram-v2
    [*] --> draft : stocktake.create
    draft --> counting : start (snapshot lines, snapshot_at)
    draft --> cancelled : cancel
    counting --> counting : record counts / add lines / request recount
    counting --> review : submit
    review --> counting : reopen (recount requested)
    review --> completed : complete (post variances)
    counting --> cancelled : cancel
    review --> cancelled : cancel
    completed --> [*]
    cancelled --> [*]
```

Guards: `start` requires no scope conflict (BR-F10-62) and ≥ 1 line; `submit` requires ≥ 1 counted line; `complete` requires BR-F10-64 and permission `inventory:stocktake_approve`.

### 7.3 Stock notification request

```mermaid
stateDiagram-v2
    [*] --> pending : request (consent recorded)
    pending --> queued : dispatch wave selects request
    queued --> notified : F19 accepted message
    queued --> pending : send failed (attempts < 5), back to queue head
    queued --> failed : attempts >= 5 or recipient suppressed
    pending --> cancelled : unsubscribe link / customer / staff / GDPR
    pending --> expired : expires_at passed
    notified --> [*]
    cancelled --> [*]
    expired --> [*]
    failed --> [*]
```

### 7.4 Variant × channel availability state

```mermaid
stateDiagram-v2
    [*] --> out_of_stock
    out_of_stock --> in_stock : sellable > threshold
    out_of_stock --> low_stock : 0 < sellable <= threshold
    out_of_stock --> backorder : sellable = 0 and backorder headroom > 0
    out_of_stock --> preorder : variant enters preorder with headroom
    in_stock --> low_stock : sellable <= threshold
    low_stock --> in_stock : sellable > threshold
    low_stock --> out_of_stock : sellable = 0, no backorder
    in_stock --> out_of_stock : sellable = 0, no backorder
    low_stock --> backorder : sellable = 0, headroom > 0
    backorder --> out_of_stock : headroom exhausted
    backorder --> low_stock : stock received
    backorder --> in_stock : stock received
    preorder --> out_of_stock : preorder threshold reached
    preorder --> in_stock : preorder ended, stock present
    preorder --> out_of_stock : preorder ended, no stock
    in_stock --> not_tracked : track_inventory = false
    not_tracked --> in_stock : track_inventory = true (recompute)
```

"Purchasable" states: `in_stock`, `low_stock`, `backorder`, `preorder`, `not_tracked`. Events fire only on debounced crossings between purchasable and `out_of_stock` (OOS/BIS) and on entering `low_stock` (`variant.low_stock`).

### 7.5 Reservation & allocation lifecycle (per unit)

```mermaid
stateDiagram-v2
    [*] --> available
    available --> reserved : checkout reserve
    reserved --> available : expire / release / line removed
    reserved --> allocated : order created (convert)
    available --> allocated : order allocation (no reservation)
    allocated --> available : cancel / edit / reallocate away
    allocated --> deducted : fulfillment fulfilled
    deducted --> available : fulfillment cancelled with restock / return restock
    deducted --> [*] : shipped & kept
```

---

## 8. Algorithms & computations

### 8.1 Row quantities

```
available(row)            = row.on_hand - row.allocated - row.reserved
sellable(row)             = max(0, available(row) - row.safety_stock)
sellable_for_staff(row)   = max(0, available(row))                       -- may consume safety stock
backorder_limit(row, ch)  = row.allow_backorder == false ? 0
                          : row.allow_backorder == true  ? (row.backorder_limit ?? INF)
                          : ch.backorder_policy == 'disallow' ? 0
                          : ch.backorder_policy == 'allow'    ? (row.backorder_limit ?? INF)
                          : /* allow_with_limit */            (row.backorder_limit ?? ch.backorder_limit_default)
backordered(row)          = Σ alloc.quantity_backordered (row) + Σ active res.quantity_backordered (row)
backorder_headroom(row,ch)= backorder_limit(row,ch) == INF ? INF : max(0, backorder_limit(row,ch) - backordered(row))
```

### 8.2 Fulfillable warehouse set

```
function fulfillable_warehouses(channel_id, destination?, purpose = 'ship'):
    settings = channel_inventory_settings[channel_id]
    W = SELECT w FROM channel_warehouse cw JOIN warehouse w
        WHERE cw.channel_id = channel_id AND w.is_active AND w.deleted_at IS NULL
        ORDER BY cw.sort
    if purpose == 'ship':
        W = [w in W where w.is_shipping_enabled]
        if destination is not null and settings.availability_scope == 'channel_and_destination':
            Z = F17.zones_covering(channel_id, destination)      -- zones assigned to channel whose
                                                                 -- countries/subdivisions/postal rules match
            if Z is empty: return []                             -- cannot ship there at all
            W = [w in W where exists shipping_zone_warehouse(zone in Z, w)]
    elif purpose == ('pickup', pickup_warehouse):
        p = pickup_warehouse
        require p in channel warehouses, p.is_active, p.click_and_collect_option != 'disabled'
        if p.click_and_collect_option == 'local_stock': W = [p]
        else: W = [p] + [w in W where w != p]                    -- pickup warehouse first, then channel order
    return W   -- ordered by channel sort
```

`F17.zones_covering` matching rules are defined in F17 §8 (country → subdivision → postal patterns; most-specific-wins is irrelevant here: **any** covering zone's warehouses qualify).

### 8.3 Availability (channel and destination)

```
function availability(variant, channel_id, destination? = null, purpose='ship',
                      exclude_checkout_id? = null, for_staff = false):
    if variant.product_type.kind == 'bundle' and has_components(variant):
        return bundle_availability(variant, channel_id, destination, purpose, exclude_checkout_id)

    if not tracked(variant):                     -- track_inventory=false or BR-F10-19
        return { state: 'not_tracked', quantity: null, is_available: true, max_purchasable: INF }

    if in_preorder(variant):
        ch_used   = Σ preorder allocations(variant, channel) + Σ active preorder reservations(variant, channel, excl checkout)
        glob_used = Σ preorder allocations(variant, *) + Σ active preorder reservations(variant, *, excl checkout)
        ch_room   = listing.preorder_quantity_threshold == null ? INF : listing.threshold - ch_used
        gl_room   = variant.preorder_global_threshold == null ? INF : variant.preorder_global_threshold - glob_used
        room = max(0, min(ch_room, gl_room))
        return { state: room > 0 ? 'preorder' : 'out_of_stock', quantity: room == INF ? null : room,
                 is_available: room > 0, max_purchasable: room }

    W = fulfillable_warehouses(channel_id, destination, purpose)
    rows = stock rows for (variant, W)
    own = exclude_checkout_id ? reservations of that checkout per row : 0
    sell = Σ over rows r: (for_staff ? sellable_for_staff(r) : sellable(r)) + own(r)
    bo   = Σ over rows r: backorder_headroom(r, channel)       -- INF if any INF
    if sell > 0:
        state = sell <= threshold(variant, channel) ? 'low_stock' : 'in_stock'
    elif bo > 0:   state = 'backorder'
    else:          state = 'out_of_stock'
    return { state, quantity: sell, backorder_quantity: bo, is_available: sell + bo > 0,
             max_purchasable: sell + bo }

function threshold(variant, channel):
    -- effective low-stock threshold for the channel = channel default unless every contributing
    -- row has an explicit override, in which case Σ of overrides
    rows = channel rows of variant
    return all(r.low_stock_threshold != null for r in rows) ? Σ r.low_stock_threshold
                                                           : channel.low_stock_threshold_default

function bundle_availability(bundle, channel_id, destination, purpose, exclude):
    comps = required components of bundle (is_optional = false); choice groups handled by F11 resolution
    q = INF; states = []
    for c in comps:
        a = availability(c.variant, channel_id, destination, purpose, exclude)
        units = a.max_purchasable == INF ? INF : floor(a.max_purchasable / c.quantity)
        q = min(q, units); states.append(a.state)
    if q == 0: state = 'out_of_stock'
    elif 'preorder' in states: state = 'preorder'
    elif 'backorder' in states and all sellable floor = 0 for some comp: state = 'backorder'
    elif q <= channel.low_stock_threshold_default: state = 'low_stock'
    elif all(s == 'not_tracked' for s in states): state = 'not_tracked'
    else: state = 'in_stock'
    return { state, quantity: q == INF ? null : q, is_available: q > 0, max_purchasable: q }
```

Important: when the same component appears in multiple bundle lines of one checkout (or as a standalone line), F15 calls `inventory.check_lines` with all lines so that demand is aggregated per component variant before comparison (§8.4 step 1).

### 8.4 Checkout line check & reservation

Input: `checkout_id`, `channel_id`, `destination` (shipping address or pickup warehouse), `lines[{line_id, variant_id, quantity, children?}]`.

```
function check_lines(checkout, lines):
    demand = {}                           -- variant_id -> total qty (bundle children expanded)
    for l in lines: for (v, q) in expand(l): demand[v] += q
    problems = []
    for v, q in demand:
        a = availability(v, channel, destination, purpose, exclude_checkout_id = checkout.id)
        if a.max_purchasable < q:
            problems.append({variant_id: v, required: q, available: a.max_purchasable,
                             code: a.state == 'preorder' ? 'PREORDER_LIMIT_REACHED' : 'INSUFFICIENT_STOCK',
                             line_ids: lines containing v})
    return problems

function reserve_checkout(checkout, lines):        -- idempotent full re-sync of the checkout's reservations
    enabled = settings.reservation_authenticated_enabled if checkout.customer_id else settings.reservation_enabled
    if not enabled or (checkout.email is null and checkout.customer_id is null):
        return check_lines(checkout, lines)
    BEGIN TRANSACTION (READ COMMITTED)
      existing = SELECT * FROM stock_reservation WHERE checkout_id = :id FOR UPDATE
      target   = plan_reservations(checkout, lines, existing)   -- see below
      rows_to_lock = sorted(unique stock_ids in existing ∪ target)   -- deterministic lock order (deadlock-free)
      SELECT * FROM stock WHERE id = ANY(rows_to_lock) ORDER BY id FOR UPDATE
      recompute plan with locked quantities (plan is advisory until locked)
      apply diff: delete/update/insert reservation rows; adjust stock.quantity_reserved per row
      problems = lines whose target < demand
    COMMIT
    after commit: enqueue availability recompute for touched (variant, channel)  -- §8.12
    return problems

function plan_reservations(checkout, lines, existing):
    ttl = checkout.customer_id ? (s.ttl_auth ?? s.ttl) : s.ttl
    for (v, q) in aggregated demand:
        if preorder(v): plan preorder reservation (kind=preorder, qty=min(q, room)); continue
        if not tracked(v): continue
        W = fulfillable_warehouses(channel, destination)    -- if destination unknown → all ship-enabled channel warehouses
        -- keep existing placements first (stability: avoid moving holds between warehouses)
        placements = existing placements for v restricted to W, capped at q
        remaining = q - Σ placements
        for r in order_rows(v, W, s.allocation_strategy):   -- same ordering as allocation §8.5
            take = min(remaining, sellable(r) + own_existing(r))
            if take > 0: placements[r] += take; remaining -= take
            if remaining == 0: break
        if remaining > 0:                                   -- backorder headroom, first row that allows it
            for r in order_rows(...):
                b = min(remaining, backorder_headroom(r, channel))
                if b > 0: placements[r] += b; backordered[r] += b; remaining -= b
                if remaining == 0: break
        -- remaining > 0 ⇒ partial reservation + problem
    all rows get expires_at = now() + ttl
```

Atomic decrement alternative (used when a single row satisfies the demand, the common case — avoids explicit locks):

```sql
UPDATE stock
   SET quantity_reserved = quantity_reserved + :q, updated_at = now(), version = version + 1
 WHERE id = :stock_id
   AND quantity_on_hand - quantity_allocated - quantity_reserved - safety_stock >= :q
RETURNING quantity_on_hand, quantity_allocated, quantity_reserved;
-- 0 rows ⇒ fall back to the locking multi-row path
```

Concurrency guarantees: every path that increases `allocated`/`reserved` either (a) uses the guarded `UPDATE … WHERE available − safety ≥ q` or (b) holds `FOR UPDATE` locks on all rows in ascending `id` order. Hence two concurrent checkouts can never jointly exceed `sellable` (oversell prevention), except through explicitly allowed backorder headroom which is likewise checked under lock.

### 8.5 Order allocation

```
function allocate_order(order, reservations_of_checkout?):
    s = channel_inventory_settings[order.channel_id]
    dest = order.delivery.pickup_warehouse_id ? ('pickup', that) : ('ship', order.shipping_address)
    BEGIN (same transaction as order creation when allocate_on = order_created)
    lines = tracked, non-bundle-parent lines of order with qty_to_allocate = quantity - cancelled - fulfilled - Σ existing allocations
    -- 1. convert reservations
    for res in reservations_of_checkout (locked):
        line = order line created from res.checkout_line_id (F15→F18 mapping line_map)
        q = min(res.quantity, line.qty_to_allocate)
        insert/merge stock_allocation(line, res.stock_id or preorder, q, quantity_backordered = min(res.quantity_backordered, q), source='reservation')
        stock.quantity_reserved -= res.quantity; stock.quantity_allocated += q
        movement(allocation, allocated_delta=+q, ref order_line)
        delete res
    -- 2. preorder lines
    for line in lines where preorder(line.variant):
        room = preorder room (§8.3) for channel; q = line.qty_to_allocate
        if q > room and origin != checkout and not allow_oversell: raise PREORDER_LIMIT_REACHED
        insert stock_allocation(kind='preorder', quantity=q)      -- no stock row, no movement
    -- 3. stock lines by strategy
    W = fulfillable_warehouses(order.channel_id, dest)
    if W is empty and lines non-empty: raise NO_FULFILLABLE_WAREHOUSE (origin=checkout: allocate to first channel warehouse as backorder + oversold)
    if s.prefer_single_warehouse_per_order:
        w* = first w in order_warehouses(W, strategy) such that ∀ line: sellable(row(line.variant, w)) >= qty
        if w* exists: allocate all lines to w*; goto done
    for line in lines (ordered by line sort):
        remaining = line.qty_to_allocate
        rows = order_rows(line.variant, W, s.allocation_strategy)   -- locked FOR UPDATE in id order beforehand
        if not s.split_allocation_allowed:
            r = first r in rows with sellable(r) >= remaining
            if r: alloc(r, remaining); continue
            r = first r in rows with sellable(r) + backorder_headroom(r) >= remaining
            if r: alloc(r, remaining, backordered = remaining - sellable(r)); continue
            handle_shortage(line, remaining, rows[0])
            continue
        for r in rows:
            t = min(remaining, sellable(r)); if t>0: alloc(r, t); remaining -= t
            if remaining == 0: break
        for r in rows while remaining > 0:
            b = min(remaining, backorder_headroom(r)); if b>0: alloc(r, b, backordered=b); remaining -= b
        if remaining > 0: handle_shortage(line, remaining, rows[0] ?? first channel warehouse row)
    done:
    COMMIT; emit stock.updated (coalesced), enqueue availability recompute

function order_rows(variant, W, strategy):
    rows = [row(variant, w) for w in W]   -- create missing rows lazily only for backorder targets
    if strategy == 'prioritize_sorting_order': return rows ordered by channel_warehouse.sort
    if strategy == 'prioritize_high_stock':    return rows ordered by sellable desc, then sort asc

function handle_shortage(line, q, row):
    if order.origin == 'checkout' or allow_oversell:
        alloc(row, q, backordered = q)                      -- never reject a placed/paid order
        emit stock.oversold {order_id, line_id, variant_id, warehouse_id, quantity: q}
        F18 order_event 'oversold_items'
    else: raise INSUFFICIENT_STOCK {line_id, variant_id, required, available}

function alloc(row, q, backordered = 0):
    upsert stock_allocation(order_line, row) += q (quantity_backordered += backordered, source)
    row.quantity_allocated += q
    movement(reason='allocation', allocated_delta=+q, reference=order_line, order_id)
```

#### 8.5.1 Allocation on payment
`allocate_on = payment`: order creation calls `inventory.hold_for_payment(order, checkout)` which extends the checkout's reservations to `order.payment_due_at` and re-keys them to order lines (reservation rows keep `checkout_line_id`; a mapping table is unnecessary because F18 stores `order_line.checkout_line_id` — assumption, see Open questions). On `order.paid` / `authorize_status = full`: `allocate_order(order, reservations)`. On `order.expired`/`order.cancelled` before payment: `release_checkout(checkout_id)`.

#### 8.5.2 Deallocation
```
function deallocate(order_line, q, reason_ref):     -- q ≤ allocated quantity of line
    allocs = allocations of line ordered by: quantity_backordered desc, channel sort desc (last priority first)
    for a in allocs while q > 0:
        t = min(q, a.quantity)
        bo_release = min(t, a.quantity_backordered)
        a.quantity -= t; a.quantity_backordered -= bo_release
        if a.kind == 'stock': row.quantity_allocated -= t; movement(allocation_release, allocated_delta=-t)
        if a.quantity == 0: delete a
        q -= t
```

#### 8.5.3 Reallocation (staff)
`inventory.reallocate(order_line, from_warehouse, to_warehouse, quantity, allow_safety_stock?)` = `deallocate` on from-row (exact row) + `alloc` on to-row under lock; fails with `INSUFFICIENT_STOCK` if target lacks sellable (or staff-sellable) quantity and backorder not allowed.

#### 8.5.4 Backorder coverage on receipt
```
on positive on_hand movement on row r (adjustment, receipt, transfer_in, return_restock, stocktake, sync):
    free = available(r) - r.safety_stock + Σ backordered on r   -- units that can now cover backorders
    for a in allocations on r with quantity_backordered > 0 ORDER BY a.created_at:
        c = min(a.quantity_backordered, max(0, free_cover))
        a.quantity_backordered -= c; free_cover -= c
        if c > 0: emit internal stock.backorder_covered {order_id, order_line_id, quantity: c}
```
(`free_cover` is computed as `max(0, on_hand − safety_stock − (allocated − Σ backordered) − reserved)` before the loop.)

#### 8.5.5 Over-allocation after negative changes
When on_hand decreases (adjustment with force, sync, stocktake) so that `on_hand − safety < allocated_non_backordered`, the most recent allocations on that row get `quantity_backordered` increased (LIFO by `created_at`) by the deficit; emits `stock.oversold` per affected order line.

### 8.6 Release of checkout reservations
`release_checkout(checkout_id)`: delete all reservations, decrement `quantity_reserved` per stock row (grouped UPDATE), enqueue availability recompute. Called by F15 on checkout delete/expiry/completion-failure and by F10 sweeper.

### 8.7 Deduction on fulfillment

```
function deduct_for_fulfillment(fulfillment, allow_stock_to_be_exceeded = false):
    -- called by F18 inside the transaction moving the fulfillment to 'fulfilled'
    w = fulfillment.warehouse_id
    for fl in fulfillment.lines (variant tracked, not bundle parent):
        row = stock(fl.variant_id, w) FOR UPDATE (create if missing with 0)
        q = fl.quantity
        own = allocation(fl.order_line_id, row)            -- may be null
        from_alloc = min(q, own?.quantity ?? 0)
        extra = q - from_alloc
        if extra > 0:
            -- need units not allocated here: release allocations elsewhere for this line
            deallocate_other_rows(fl.order_line_id, extra, exclude=row)
            if available(row) < extra and not allow_stock_to_be_exceeded:
                raise INSUFFICIENT_STOCK {line, warehouse, required: extra, available: available(row)}
        own.quantity -= from_alloc; own.quantity_backordered = min(own.quantity_backordered, own.quantity)
        row.on_hand -= q; row.allocated -= from_alloc
        movement('fulfillment', on_hand_delta=-q, allocated_delta=-from_alloc, ref fulfillment, order_id, unit_cost=row.unit_cost)
        if row.on_hand < 0: emit stock.negative
    preorder allocations: a line still in preorder cannot be fulfilled → F18 error PREORDER_NOT_RELEASED
```

Untracked variants: per BR-F10-18.

### 8.8 Restock

```
function restock(items[{variant_id, warehouse_id, quantity, reason: 'fulfillment_cancel'|'return_restock', reference, unit_cost?}]):
    for it in items sorted by stock id:
        row = stock(it.variant, it.warehouse) FOR UPDATE (create if missing)
        cost = it.unit_cost ?? row.unit_cost_amount
        update WAC(row, it.quantity, cost)                 -- §8.16
        row.on_hand += it.quantity
        movement(it.reason, on_hand_delta=+q, unit_cost=cost, ref)
        cover_backorders(row)                              -- §8.5.4
```

### 8.9 Transfer operations
```
ship(transfer):
    lock source rows and destination rows (create missing destination rows) in id order
    for line: require on_hand - allocated - reserved >= line.quantity (source) else TRANSFER_INSUFFICIENT_STOCK {line}
    for line:
        src.on_hand -= q; movement(transfer_out, -q, ref transfer, unit_cost=src.WAC); line.unit_cost = src.WAC
        dst.incoming += q; movement(transfer_in_transit, incoming_delta=+q)
    status = in_transit; shipped_at = now()

receive(transfer, items[{line_id, received, damaged}]):
    for item:
        require item.received + item.damaged <= line.quantity - line.received - line.damaged
        dst.on_hand += received; dst.incoming -= received; WAC(dst, received, line.unit_cost)
        movement(transfer_in, on_hand_delta=+received, incoming_delta=-received)
        if damaged: dst.incoming -= damaged; movement(transfer_loss, incoming_delta=-damaged, note 'damaged in transit')
        line.received += received; line.damaged += damaged
        cover_backorders(dst)
    status = all lines complete ? received : partially_received

close(transfer): for each line remaining = q - received - damaged > 0:
        dst.incoming -= remaining; movement(transfer_loss, incoming_delta=-remaining); line.lost = remaining
    status = received

cancel(in_transit, nothing received): for line: src.on_hand += q (transfer_cancel), dst.incoming -= q (transfer_cancel)
```

### 8.10 Stocktake

```
start(st):
    rows = resolve scope over stock rows of st.warehouse (and include_zero_stock)
    st.snapshot_at = now()
    insert stocktake_line for each row: expected_quantity = row.on_hand (read at snapshot_at, single SELECT)
    status = counting

record_count(line, qty, actor):        -- idempotent; previous value pushed to count_history
    line.counted_quantity = qty; counted_at = now(); status = 'counted'

add_line(st, variant):                 -- found item not in scope
    row = stock(variant, st.warehouse) or null; expected = row?.on_hand at snapshot_at reconstructed (§ below) else 0
    insert line (is_added = true)

complete(st, uncounted_as_zero|skip_uncounted):
    batch = new uuid
    for line in st.lines where status in (counted, accepted) or (pending and uncounted_as_zero):
        row = stock(line.variant, st.warehouse) FOR UPDATE (create if missing)
        moves_since = Σ on_hand_delta of movements on row WHERE occurred_at > st.snapshot_at
                                                           AND occurred_at <= line.counted_at
                                                           AND reason != 'stocktake'
        system_at_count = line.expected_quantity + moves_since
        adj = (line.counted_quantity ?? 0) - system_at_count
        line.system_quantity_at_count = system_at_count; line.adjustment_quantity = adj
        if adj != 0:
            row.on_hand += adj
            movement('stocktake', on_hand_delta=adj, adjustment_reason=count_correction, ref stocktake, batch)
            if adj > 0: cover_backorders(row) else over_allocation_check(row)   -- §8.5.5
        row.last_counted_at = line.counted_at
    st.variance_* = Σ; status = completed; completed_at = now()
```

Rationale: if 3 units were sold (deducted) after the snapshot but before the shelf was counted, the count already reflects them; `moves_since` (−3) prevents a false −3 variance. Units sold after `counted_at` are already deducted from current on_hand and do not affect variance.

### 8.11 Preorder conversion

```
job convert_preorders(variant):               -- triggered by scheduler at preorder_end_at or variant.end_preorder
    lock variant (advisory lock key = variant_id)
    allocs = preorder allocations of variant ORDER BY order.created_at, allocation.created_at
    for a in allocs:
        order = a.order; W = fulfillable_warehouses(order.channel, order.destination)
        remaining = a.quantity
        for r in order_rows(variant, W, channel.strategy):
            t = min(remaining, sellable_for_staff(r)); if t>0: alloc(r, t, source='preorder_conversion'); remaining -= t
        if remaining > 0:
            alloc(first row of W (create), remaining, backordered=remaining, source='preorder_conversion')
            emit stock.preorder_shortage {variant_id, order_id, quantity: remaining}
        delete a
    delete preorder reservations of variant; affected checkouts get line problem on next recalculation
    recompute availability for (variant, all channels)
    emit inventory.preorder.converted {variant_id, orders: n, units: u, shortage_units: s}
```
Runs in batches of 500 allocations per transaction; restartable (processed allocations are deleted).

### 8.12 Availability recompute & debounced transition events

```
on change of any input for (variant, channel):   -- stock quantities, channel_warehouse, warehouse active,
                                                  -- settings, variant flags, preorder, bundle components
    enqueue recompute(variant, channel) (dedupe within 1 s; bundles containing variant are enqueued too)

recompute(variant, channel):
    a = availability(variant, channel, destination = null, purpose='ship')
    sellable = a.quantity ?? 0
    vca = upsert variant_channel_availability(...)
    vca.quantity_sellable = sellable; vca.quantity_backorderable/preorderable; vca.click_and_collect_quantity = cc(variant, channel)
    if a.state != vca.state: vca.state = a.state; vca.state_changed_at = now()
    if purchasable(vca.state) != purchasable(vca.published_state)
       or (vca.state == 'low_stock' and vca.published_state in ('in_stock')):
        if vca.pending_state_since is null: vca.pending_state_since = now()
        schedule check at pending_state_since + debounce
    else:
        vca.pending_state_since = null                 -- flapped back: nothing published
        if vca.state != vca.published_state: vca.published_state = vca.state (silent, same purchasability)

debounce_check(variant, channel):                      -- scheduled_wakeup-style timer (F10 internal queue)
    vca = load
    if vca.pending_state_since is null: return
    if now() - vca.pending_state_since < debounce: reschedule; return
    old = vca.published_state; new = vca.state
    vca.published_state = new; vca.published_state_at = now(); vca.pending_state_since = null
    if purchasable(old) and not purchasable(new): emit variant.out_of_stock {variant, channel, ...}
    if not purchasable(old) and purchasable(new):
        emit variant.back_in_stock {variant, channel, quantity: vca.quantity_sellable, state: new}
        enqueue notify_dispatch(variant, channel)        -- §8.14
    if new == 'low_stock' and old == 'in_stock': emit variant.low_stock {variant, channel, quantity}
```

Debounce = `channel_inventory_settings.availability_event_debounce_seconds` (0 = immediate). Out-of-stock caused by a **single checkout completion** is typical flapping (cancellation returns stock); the 5-minute default suppresses OOS/BIS pairs within that window.

Click & collect variant: `variant.back_in_stock` carries `data.scope ∈ {channel, click_and_collect}`; C&C-scope events are emitted when `click_and_collect_quantity` crosses 0 (same debounce).

### 8.13 Low-stock alert (staff)

```
after any movement on row r with r.reorder_point not null:
    s = sellable(r)
    if r.low_stock_alert_state == 'ok' and s <= r.reorder_point:
        r.low_stock_alert_state = 'alerted'; r.low_stock_alerted_at = now()
        emit stock.low {stock_id, variant_id, warehouse_id, sellable: s, reorder_point, reorder_quantity}
    elif r.low_stock_alert_state == 'alerted' and s > r.reorder_point:
        r.low_stock_alert_state = 'ok'                 -- re-arm; emits nothing
```
F25 staff notifications and F19 internal journeys consume `stock.low`; F05 `staff_notification_preference` decides recipients. A daily digest job (`inventory.low_stock_digest`, 07:00 store time) lists all rows in `alerted` state.

### 8.14 Back-in-stock notification dispatch

```
notify_dispatch(variant, channel):
    s = channel settings; if not s.stock_notifications_enabled: return
    if last wave for (variant, channel) < s.cooldown_minutes ago: reschedule at cooldown end; return
    vca = availability row; if not purchasable(vca.published_state): return
    if vca.state in ('not_tracked','preorder') or vca.quantity_backorderable == INF and vca.quantity_sellable == 0:
        n = s.max_batch                                 -- effectively unlimited supply
    else:
        n = min(s.max_batch, ceil((vca.quantity_sellable + (vca.quantity_backorderable ?? 0)) * s.batch_ratio))
    reqs = SELECT ... FROM stock_notification_request
           WHERE variant_id, channel_id, status='pending' AND expires_at > now()
           ORDER BY created_at LIMIT n FOR UPDATE SKIP LOCKED
    wave = uuid
    for r in reqs:
        r.status = 'queued'; r.queued_at = now(); r.dispatch_wave_id = wave
        F19.notification.dispatch('stock.back_in_stock', channel=r.delivery_channel, event_id=r.id,
              recipient = customer when r.email is empty or the customer's own, else the email / phone,
              sales_channel=channel, locale=r.locale,
              data={product: {id, name, url, image_url}, variant: {id, name, sku}})   -- name and url in r.locale
        on accept: r.status='notified', r.notified_at, r.message_id
        on suppressed/invalid: r.status='failed', last_error
        on transient error: r.attempts += 1; r.status = attempts >= 5 ? 'failed' : 'pending'
    emit inventory.stock_notification.dispatched {variant_id, channel_id, wave_id, count}
    if remaining pending > 0 and still purchasable: schedule next wave after cooldown (re-evaluates n)
```

Also emits per request `inventory.stock_notification.triggered` (consumed by F19 for journeys/analytics). If the notification is off, superseded by an automation or without a template or sender, requests stay `pending` and the dashboard shows a warning banner. The message has no unsubscribe link: a request is answered once and then done; shoppers cancel waiting requests in their account (`stock_notification.list_mine` / `unsubscribe`).

### 8.15 External stock sync

Input item: `{ sku | variant_id, warehouse: id | ext:<code>, quantity, mode?: absolute|delta, as_of?: timestamp, external_event_id?: string, unit_cost?: decimal }`.

```
sync_levels(connection, items, mode):
    batch = uuid
    for it in items (≤ 1 000 per call; F23/F24 job for more):
        row = resolve stock (create if missing; unknown sku → item error UNKNOWN_SKU; unknown warehouse → UNKNOWN_WAREHOUSE)
        key = it.external_event_id ?? hash(connection, it.sku, it.warehouse, it.as_of, it.quantity)
        if idempotency seen(key): skipped++; continue
        lock row
        if mode == 'delta':
            delta = it.quantity
        else: -- absolute
            as_of = it.as_of ?? now()
            if row.last_synced_at and as_of < row.last_synced_at: skipped(STALE_SNAPSHOT); continue
            -- outbound/inbound effects the ERP does not yet know about (platform-originated since as_of)
            unsynced = Σ on_hand_delta of movements on row
                       WHERE occurred_at > as_of
                         AND reason IN ('fulfillment','fulfillment_cancel','return_restock','order_import')
                         AND (connection.erp_handles_platform_orders == true)   -- see note
            delta = (it.quantity + unsynced) - row.on_hand
                    -- when erp_handles_platform_orders = false: delta = it.quantity - row.on_hand
        if delta == 0: row.last_synced_at = as_of; continue
        row.on_hand += delta; if it.unit_cost and delta > 0: WAC(row, delta, it.unit_cost)
        movement('external_sync', delta, connection, batch, idempotency_key=key, note=as_of)
        row.last_synced_at = as_of
        if delta > 0: cover_backorders(row) else over_allocation_check(row)
    return {applied, skipped, errors[]}
```

Conflict policy table (connection setting, F24 `integration_connection.settings.inventory`):

| Setting | Values | Meaning |
|---|---|---|
| `stock_sync_mode` | `absolute` (default) / `delta` | absolute: ERP is master of on_hand; delta: ERP sends increments (receipts, corrections) |
| `erp_handles_platform_orders` | true / false | true: ERP also receives our orders and will deduct them → compensate unsynced platform deductions (formula above). false: ERP doesn't know our sales → absolute value is taken literally minus nothing (rarely correct; dashboard warns) |
| `allow_platform_adjustments` | true / false | false: manual adjustments in dashboard are blocked for warehouses mastered by this connection (`WAREHOUSE_EXTERNALLY_MANAGED`) |
| `mastered_warehouse_ids` | uuid[] | Warehouses whose on_hand is mastered by the ERP |

### 8.16 Weighted-average cost (valuation input)

```
WAC(row, q_in, cost_in):            -- q_in > 0
    if cost_in is null: return
    base_qty = max(row.on_hand, 0)
    old = row.unit_cost_amount ?? cost_in
    row.unit_cost_amount = round4((base_qty * old + q_in * cost_in) / (base_qty + q_in))
    row.cost_currency = F22 analytics_settings.reporting_currency
valuation(warehouse?) = Σ max(on_hand,0) × coalesce(row.unit_cost_amount, listing.cost_amount converted to the reporting currency via F05 exchange_rate)
```
Outbound movements record `unit_cost_amount = row.unit_cost_amount` at the time (COGS input for F22). F22 owns valuation reports; F10 exposes `inventory.valuation_summary` (per warehouse totals) for the dashboard.

### 8.17 Reservation sweeper
Every 60 s per region: `DELETE FROM stock_reservation WHERE expires_at <= now() RETURNING stock_id, quantity, variant_id, channel_id` in batches of 5 000; aggregate `UPDATE stock SET quantity_reserved = quantity_reserved − Σ` (guarded ≥ 0); enqueue availability recompute per (variant, channel). Emits no per-row events (stock.updated only if `available` crossed the low-stock/zero boundary to keep webhook volume low — consumers needing exact reserved numbers poll).

### 8.18 Storefront stock display

| `stock_display_mode` | `quantity_available` field returned | `stock_status` | Low-stock hint |
|---|---|---|---|
| `exact` | exact `quantity` (capped at 9 999; `null` for not_tracked/unlimited) | state | `is_low_stock = state == low_stock` |
| `low_stock_hint` | exact quantity **only** when state = `low_stock`, else `null` | state | yes |
| `in_out_only` | always `null` | `in_stock`/`out_of_stock`/`backorder`/`preorder` (low_stock mapped to in_stock) | no |

Per-warehouse quantities (click & collect store list) obey the same mode and never include private warehouses.

### 8.19 Reconciliation job
Nightly (02:00 store tz) + on demand (`inventory.reconcile`): for each stock row changed in the last 48 h (or all with `full = true`) recompute on_hand from ledger, allocated from allocations, reserved from active reservations, incoming from open transfers; on mismatch write a `correction` movement (on_hand/allocated/incoming) with note `reconciliation drift` and emit `inventory.reconciliation.drift_detected` (ops alert). Reserved drift is fixed silently (not ledgered).

### 8.20 Click & collect points for a checkout

```
pickup_points(checkout):
    P = channel warehouses where click_and_collect_option != 'disabled', is_active, not private
    for p in P:
        if p.option == 'local_stock':
            ok = ∀ (v,q) in demand: sellable(row(v,p)) + own_res(v,p) >= q   (tracked only; preorder/untracked always ok)
            ready_at = now + p.pickup_ready_minutes, aligned to opening_hours
        else: -- all_warehouses
            ok = ∀ (v,q): availability(v, channel, purpose=('pickup', p)).max_purchasable >= q
            ready_at = if all demand satisfiable from p itself: as local_stock
                       else F17.estimate_transfer_arrival(source_wh, p) (business days) aligned to opening_hours
        result.append({warehouse: public fields, is_available: ok, ready_at, distance_km if geo})
    sort by is_available desc, distance asc, sort
```

---

## 9. API

Conventions per 01 §11: cursor lists (`first ≤ 100`, `after`), `filter`, `sort`, `search`; writes accept `expected_version` and `Idempotency-Key`; IDs are prefixed (`wh_…`, `stk_…`, `stt_…`, `stc_…`, `snr_…`, `smv_…`); MCP tool name = op name with `_`.

### 9.1 Common types

```json
// WarehouseOutput
{
  "id": "wh_2R8x…", "name": "Warsaw DC", "slug": "warsaw-dc",
  "address": { "street_address_1": "ul. Magazynowa 5", "city": "Warszawa", "postal_code": "02-495", "country": "PL", "phone": "+48221234567" },
  "latitude": "52.191200", "longitude": "20.912300",
  "email": "dc@example.com", "phone": "+48221234567",
  "is_active": true, "is_private": false, "is_shipping_enabled": true,
  "click_and_collect_option": "disabled", "pickup_instructions": null, "pickup_ready_minutes": 120, "pickup_hold_days": 7,
  "opening_hours": { "regular": { "mon": [{ "open": "08:00", "close": "16:00" }] }, "exceptions": [] },
  "timezone": "Europe/Warsaw", "fulfillment_cutoff_time": "14:00", "processing_days": 1,
  "business_days": [1,2,3,4,5], "holidays": [{ "date": "2026-12-25", "name": "Christmas" }],
  "channels": [{ "id": "chn_PL…", "sort": 0 }], "shipping_zone_ids": ["shz_…"],
  "external_reference": "WH-01", "metadata": {}, "private_metadata": {}, "version": 3,
  "created_at": "2026-11-02T09:00:00Z", "updated_at": "2026-12-01T10:00:00Z"
}

// StockOutput
{
  "id": "stk_7Fh…", "variant": { "id": "var_…", "sku": "TSHIRT-BLK-M", "name": "Black / M", "product_id": "prd_…", "product_name": "Basic Tee" },
  "warehouse": { "id": "wh_…", "name": "Warsaw DC" },
  "quantity_on_hand": 120, "quantity_allocated": 14, "quantity_reserved": 3, "quantity_incoming": 50,
  "quantity_available": 103, "quantity_sellable": 98, "safety_stock": 5,
  "low_stock_threshold": null, "reorder_point": 20, "reorder_quantity": 100,
  "allow_backorder": null, "backorder_limit": null, "quantity_backordered": 0,
  "bin_location": "A-12-03", "unit_cost": { "amount": "21.4000", "currency": "PLN" },
  "low_stock_alert_state": "ok", "last_counted_at": "2026-11-28T15:12:00Z", "last_movement_at": "2026-12-02T08:01:12Z",
  "version": 41
}

// MovementOutput
{
  "id": "smv_…", "occurred_at": "2026-12-02T08:01:12Z", "stock_id": "stk_…", "variant_id": "var_…", "warehouse_id": "wh_…",
  "reason": "fulfillment", "on_hand_delta": -2, "allocated_delta": -2, "incoming_delta": 0,
  "on_hand_after": 120, "allocated_after": 14,
  "reference": { "type": "fulfillment", "id": "ful_…", "number": "#1042-1" }, "order_id": "ord_…",
  "adjustment_reason": null, "unit_cost": { "amount": "21.4000", "currency": "PLN" },
  "note": null, "batch_id": null, "actor": { "type": "user", "id": "usr_…", "display": "Anna Nowak" }
}

// AvailabilityOutput
{ "variant_id": "var_…", "channel_id": "chn_…", "state": "low_stock", "quantity": 3, "backorder_quantity": 0,
  "is_available": true, "max_purchasable": 3, "click_and_collect_quantity": 1 }
```

### 9.2 Admin — Warehouses

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `warehouse.list` | filter `{ search, is_active, is_private, click_and_collect_option[], channel_id, country[], shipping_zone_id, has_stock_of_variant_id }`, sort `name|created_at|updated_at` | `WarehouseOutput[]` connection | `warehouses:read` | — | — |
| `warehouse.get` | `id` | `WarehouseOutput` + `stock_summary {sku_count, units_on_hand, units_allocated, valuation?}` | `warehouses:read` (valuation needs `products:read_cost`) | — | `NOT_FOUND` |
| `warehouse.create` | all writable fields; `channel_ids[]` optional (appended last), `shipping_zone_ids[]` optional (delegates to F17 `shipping_zone.assign_warehouse`) | `WarehouseOutput` | `warehouses:write` (+`shipping:write` when zones given) | `warehouse.created` | `REQUIRED`, `INVALID` (address/hours/holidays), `UNIQUE` (name/slug/external_reference), `PICKUP_HOURS_REQUIRED` |
| `warehouse.update` | `id`, partial fields, `expected_version` | `WarehouseOutput` | `warehouses:write` | `warehouse.updated` (+ changes) | as create, `CONFLICT` |
| `warehouse.set_active` | `id`, `is_active` | `WarehouseOutput` | `warehouses:write` | `warehouse.updated` | — |
| `warehouse.delete` | `id` | `{deleted: true}` | `warehouses:delete` | `warehouse.deleted` | `DEPENDENCY` with `details.blockers: [{type:"stock", count}, {type:"transfer", ids}, …]` |
| `warehouse.translate` | `id`, `locale`, `{name?, pickup_instructions?, opening_hours_note?}` | translation | `translations:write` | `translation.updated` (F05) | `INVALID` (locale) |
| `warehouse.apply_holiday_template` | `id`, `country`, `year` | `WarehouseOutput` | `warehouses:write` | `warehouse.updated` | `NOT_FOUND` (no template for country) |
| `warehouse.geocode` | `id` | `{latitude, longitude, precision}` | `warehouses:write` | `warehouse.updated` | `INTEGRATION_UNAVAILABLE` |
| `warehouse.bulk_delete` | `ids[] ≤ 100` | per-item results | `warehouses:delete` | per item | per item |

### 9.3 Admin — Channel assignment & settings

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `channel_warehouse.list` | `channel_id` | `[{warehouse, sort}]` | `warehouses:read` | — | |
| `channel_warehouse.assign` | `channel_id`, `warehouse_ids[]`, `position?` | list | `channels:write` + `warehouses:write` | `channel.warehouses_changed` | `NOT_FOUND`, `INVALID` (inactive warehouse allowed but warned in `details.warnings`) |
| `channel_warehouse.unassign` | `channel_id`, `warehouse_ids[]` | list | `channels:write` | `channel.warehouses_changed` | — |
| `channel_warehouse.reorder` | `channel_id`, `warehouse_ids[]` (full ordered list) | list | `channels:write` | `channel.warehouses_changed` | `INVALID` (list must equal assigned set) |
| `channel_inventory_settings.get` | `channel_id` | settings | `channels:read` | — | |
| `channel_inventory_settings.update` | `channel_id`, partial settings, `expected_version` | settings | `inventory:settings` | `channel.inventory_settings_updated` | `INVALID` (ranges, BR-F10-13), `CONFLICT` |

### 9.4 Admin — Stock

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `stock.list` | filter `{ warehouse_ids[], variant_ids[], product_ids[], sku, search (sku/name/gtin), channel_id (warehouses of channel), category_ids[], brand_ids[], product_type_ids[], stock_status: in_stock|low|out|negative|backordered|over_reorder, has_bin, bin_prefix, updated_since }`, sort `sku|product_name|quantity_on_hand|quantity_available|updated_at|last_movement_at` | `StockOutput[]` | `inventory:read` | — | |
| `stock.get` | `id` or `(variant_id, warehouse_id)` | `StockOutput` + allocations summary + reservations count | `inventory:read` | | `NOT_FOUND` |
| `stock.create` | `variant_id`, `warehouse_id`, `quantity_on_hand?` (≥ 0, → `initial_stock`), settings fields | `StockOutput` | `inventory:adjust` | `stock.updated` | `UNIQUE`, `NOT_FOUND` |
| `stock.update_settings` | `id`, `{safety_stock, low_stock_threshold, reorder_point, reorder_quantity, allow_backorder, backorder_limit, bin_location, metadata}` | `StockOutput` | `inventory:adjust` | `stock.updated` (if sellable changed) | `INVALID` |
| `stock.delete` | `id` | `{deleted}` | `inventory:adjust` | `stock.deleted` | `DEPENDENCY` |
| `inventory.adjust` | `items[≤100]: {stock_id | (variant_id, warehouse_id), delta? | set_quantity?, reason_code, note?, unit_cost?}`, `force?`, `batch_note?` | `{batch_id, results[{stock, movement_id, error?}]}` | `inventory:adjust` | `inventory.adjusted` (one per batch), `stock.updated` per row | `INVALID` (both/neither delta & set), `REASON_DIRECTION_MISMATCH`, `NOTE_REQUIRED`, `UNIT_COST_REQUIRED`, `BELOW_ALLOCATED` (without force), `WAREHOUSE_EXTERNALLY_MANAGED` |
| `inventory.bulk_set` | `items[≤100]: {sku | variant_id, warehouse, quantity}`, `reason_code` (default `count_correction`) | as adjust | `inventory:adjust` | as adjust | as adjust + `UNKNOWN_SKU` |
| `inventory.sync_levels` | `connection_id`, `mode`, `items[≤1000]` (§8.15) | `{applied, skipped, errors[]}` | `inventory:sync` (apps/connectors) | `inventory.synced` (summary), `stock.updated` | `STALE_SNAPSHOT` (item), `UNKNOWN_SKU`, `UNKNOWN_WAREHOUSE` |
| `stock_movement.list` | filter `{stock_id, variant_ids[], warehouse_ids[], reasons[], reference_type, reference_id, order_id, batch_id, adjustment_reason_ids[], actor_type, actor_id, occurred_from, occurred_to}`, sort `occurred_at` (desc default) | `MovementOutput[]` | `inventory:read` (unit cost needs `products:read_cost`) | | |
| `stock_movement.export` | same filter, `format csv|xlsx` | F23 `export_job` | `inventory:read` + `exports:run` | `export.*` (F23) | |
| `inventory.availability` | `variant_ids[≤100]`, `channel_id`, `destination? {country, country_area?, postal_code?, city?}`, `pickup_warehouse_id?`, `for_staff?` | `AvailabilityOutput[]` | `inventory:read` | | |
| `inventory.allocations` | `order_id` or `variant_id` + `warehouse_id` | `[{order_line_id, order_number, warehouse, quantity, quantity_backordered, kind, source, created_at}]` | `inventory:read` + `orders:read` | | |
| `inventory.reallocate` | `order_line_id`, `from_warehouse_id`, `to_warehouse_id`, `quantity`, `allow_safety_stock?` | allocations of line | `orders:fulfill` | `stock.updated` ×2, F18 `order_event allocation_changed` | `INSUFFICIENT_STOCK`, `NOT_FULFILLABLE_FROM_WAREHOUSE` |
| `inventory.reconcile` | `warehouse_id?`, `full?` | job id | `inventory:settings` | `inventory.reconciliation.completed` | |
| `inventory.valuation_summary` | `warehouse_ids?`, `as_of?` (current only in v1) | `[{warehouse, units, value, currency, sku_count, missing_cost_count}]` | `inventory:read` + `products:read_cost` | | |
| `inventory.low_stock_report` | `channel_id?`, `warehouse_ids?`, `include_backordered?` | rows `{variant, warehouse, sellable, reorder_point, reorder_quantity, days_of_cover?}` | `inventory:read` | | |

`days_of_cover` = sellable ÷ average daily units fulfilled over the last 28 days (from movements, reason `fulfillment`), null when no sales.

### 9.5 Admin — Transfers

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `stock_transfer.list` | `filter` predicate on `status`, `source_warehouse_id`, `destination_warehouse_id`, `is_overdue`, `expected_arrival_on`, `shipped_at`, `created_at`; `search` (number, tracking, reference, SKU) | transfers | `inventory:read` | | |
| `stock_transfer.get` | `id` | transfer + lines (+ source availability per line in draft) | `inventory:read` | | |
| `stock_transfer.create` | `source_warehouse_id`, `destination_warehouse_id`, `lines[{variant_id|sku, quantity, note?}] ≤ 1000`, `expected_arrival_on?`, `carrier?`, `tracking_number?`, `tracking_url?`, `note?`, `external_reference?`, `ship_now?` | transfer | `inventory:transfer` | `inventory.transfer.created` (+ shipped) | `SAME_WAREHOUSE`, `INACTIVE_WAREHOUSE`, `DUPLICATE_LINE`, `TRANSFER_INSUFFICIENT_STOCK` (ship_now) |
| `stock_transfer.update` | `id`, header fields; `lines_upsert[]`, `lines_delete[]` (draft only for lines) | transfer | `inventory:transfer` | `inventory.transfer.updated` | `STATE_TRANSITION` |
| `stock_transfer.ship` | `id`, `carrier?`, `tracking_number?` | transfer | `inventory:transfer` | `inventory.transfer.shipped` | `TRANSFER_INSUFFICIENT_STOCK {lines[]}`, `STATE_TRANSITION` |
| `stock_transfer.receive` | `id`, `items[{line_id, received ≥0, damaged ≥0, note?}]`, `idempotency key` | transfer | `inventory:transfer` | `inventory.transfer.received` | `RECEIVE_EXCEEDS_REMAINING`, `STATE_TRANSITION` |
| `stock_transfer.receive_all` | `id` | transfer | `inventory:transfer` | `inventory.transfer.received` | |
| `stock_transfer.close` | `id`, `note?` | transfer | `inventory:transfer` | `inventory.transfer.closed` | `STATE_TRANSITION` |
| `stock_transfer.cancel` | `id`, `reason?` | transfer | `inventory:transfer` | `inventory.transfer.cancelled` | `STATE_TRANSITION`, `TRANSFER_PARTIALLY_RECEIVED` |
| `stock_transfer.packing_slip` | `id`, `format pdf` | asset url (F09, 15-min signed URL) | `inventory:read` | | |

### 9.6 Admin — Adjustment reasons

| Op | Input | Output | Permission | Errors |
|---|---|---|---|---|
| `inventory_adjustment_reason.list` | `is_active?` | reasons | `inventory:read` | |
| `inventory_adjustment_reason.create` | code, name, description, kind, direction, requires_note, captures_unit_cost, sort | reason | `inventory:settings` | `UNIQUE`, `INVALID` |
| `inventory_adjustment_reason.update` | id, fields (system rows: name/description/sort/is_active/requires_note only) | reason | `inventory:settings` | `SYSTEM_REASON_IMMUTABLE` |
| `inventory_adjustment_reason.delete` | id | | `inventory:settings` | `DEPENDENCY` (used by movements → deactivate instead), `SYSTEM_REASON_IMMUTABLE` |

### 9.7 Admin — Stocktakes

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `stocktake.list` | `filter` predicate on `status`, `warehouse_id`, `created_at`, `started_at`, `completed_at`; `search` (number, name) | stocktakes | `inventory:read` | | |
| `stocktake.get` | `id`, lines paging & filter `{status[], bin_prefix, search, has_variance}` | stocktake + lines (expected hidden if blind and caller lacks `inventory:stocktake_approve`) | `inventory:read` | | |
| `stocktake.create` | `warehouse_id`, `name`, `scope`, `is_blind`, `include_zero_stock`, `assigned_user_ids`, `note` | stocktake (draft) + `estimated_line_count` | `inventory:stocktake` | `inventory.stocktake.created` | `STOCKTAKE_TOO_LARGE` |
| `stocktake.update` | draft fields | stocktake | `inventory:stocktake` | | `STATE_TRANSITION` |
| `stocktake.start` | `id` | stocktake | `inventory:stocktake` | `inventory.stocktake.started` | `STOCKTAKE_SCOPE_CONFLICT {other_stocktake_id}`, `STOCKTAKE_EMPTY` |
| `stocktake.record_counts` | `id`, `counts[≤500]: {variant_id | sku | barcode, counted_quantity, mode: set|add, note?}` | updated lines | `inventory:stocktake` | — | `NOT_IN_SCOPE` (unless `add_if_missing`), `UNKNOWN_SKU`, `STATE_TRANSITION` |
| `stocktake.request_recount` | `id`, `line_ids[]` | lines | `inventory:stocktake_approve` | | |
| `stocktake.submit` | `id` | stocktake (review) | `inventory:stocktake` | `inventory.stocktake.submitted` | `NOTHING_COUNTED` |
| `stocktake.reopen` | `id` | stocktake (counting) | `inventory:stocktake_approve` | | |
| `stocktake.preview_variances` | `id` | lines with `system_quantity_at_count`, `adjustment_quantity`, `value` (cost perm) | `inventory:stocktake_approve` | | |
| `stocktake.complete` | `id`, `uncounted_policy: skip|zero` | stocktake (completed) + `batch_id` | `inventory:stocktake_approve` | `inventory.stocktake.completed`, `stock.updated` ×n | `PENDING_LINES` |
| `stocktake.cancel` | `id` | stocktake | `inventory:stocktake` | `inventory.stocktake.cancelled` | `STATE_TRANSITION` |
| `stocktake.export_count_sheet` | `id`, `format: pdf|csv`, `group_by: bin|category` | file url | `inventory:read` | | |

`barcode` lookup matches `product_variant.gtin` or `sku` (F07).

### 9.8 Admin — Notify-me requests

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `stock_notification_request.list` | filter `{variant_ids, product_ids, channel_id, status[], customer_id, email, created_from/to}` | requests with product and variant name, SKU, customer name and `message_id` | `inventory:read`; without `customers:read` email and phone are masked, the customer name is null and the `customer_id` and `email` filters are refused (`PERMISSION_DENIED`) | | |
| `stock_notification_request.summary` | `channel_id?`, `status=pending` | `[{variant, product name, thumbnail, channel, pending_count, oldest_at, state, quantity_sellable}]` sorted by count desc, and `email_delivery`: `ready`, `off` (notification disabled), `superseded` (an automation sends it), `not_configured` (no template, provider or verified sender) | `inventory:read` | | |
| `stock_notification_request.create` | `variant_id`, `channel_id`, `email|phone|customer_id`, `delivery_channel`, `locale?`, `consent: {source: 'admin_phone'|'admin_email'|..., proof?}` | request | `inventory:write_notifications` (granted to support role) | `inventory.stock_notification.requested` | `ALREADY_AVAILABLE`, `DUPLICATE_REQUEST`, `INVALID` |
| `stock_notification_request.cancel` | `ids[≤100]` | results | `inventory:write_notifications` | `inventory.stock_notification.cancelled` | |
| `stock_notification_request.dispatch_now` | `variant_id`, `channel_id`, `max?` | `{queued}` | `inventory:write_notifications` | `inventory.stock_notification.dispatched` | `NOT_AVAILABLE` |

### 9.9 Internal service contract (in-process; used by F15/F18; also exposed as Admin ops with `internal` flag for apps implementing custom checkouts)

| Op | Caller | Input | Output | Notes |
|---|---|---|---|---|
| `inventory.check_lines` | F15 | `checkout_id?`, `channel_id`, `destination?`, `pickup_warehouse_id?`, `authenticated?`, `has_email?`, `lines[{line_id, variant_id, quantity, parent_line_id?}]` | `problems[{code, variant_id, required, available, line_ids[]}]` | Read-only; excludes own reservations |
| `inventory.reserve_checkout` | F15 | as above, `checkout_id` required | `{problems[], reservation_expires_at, reservations[]}` | Idempotent re-sync (§8.4); `authenticated`/`has_email` decide BR-F10-22 until F15 passes the checkout itself |
| `inventory.refresh_reservations` | F15 | `checkout_id` | `{expires_at}` | Extends TTL only; `null` when nothing is held |
| `inventory.release_checkout` | F15 | `checkout_id` | `{released}` | |
| `inventory.hold_for_payment` | F18 | `order_id`, `checkout_id`, `until` (≤ 7 days ahead) | `{held, expires_at}` | §8.5.1 |
| `inventory.allocate_order` | F18 | `order {id, number?, channel_id, origin, checkout_id?, destination?, pickup_warehouse_id?, lines[{id, variant_id, quantity, checkout_line_id?, parent_line_id?}]}`, `source?`, `allow_oversell?`, `allow_safety_stock?` | `{allocations[], oversold[]}` | Must run in caller's transaction. Each order line names its `checkout_line_id` (03 C-05) instead of a separate `line_map`; `quantity` is what the line still needs, so a repeated call only tops lines up |
| `inventory.allocate_lines` | F18 (edits) | `order` (as above), `lines[{order_line_id, quantity}]`, `prefer_warehouse_id?`, `source?` | as above | `quantity` is extra units per line; `prefer_warehouse_id` for BR-F10-41 |
| `inventory.deallocate` | F18 | `order_line_id`, `quantity` or `all` | `{released, allocations[]}` | |
| `inventory.reallocate` | F18 / staff | `order_line_id`, `from_warehouse_id`, `to_warehouse_id`, `quantity`, `allow_safety_stock?` | `{allocations[]}` | §8.5.3 |
| `inventory.deduct_for_fulfillment` | F18 | `fulfillment {id, number?, order_id, warehouse_id, lines[{order_line_id, variant_id, quantity}]}`, `allow_stock_to_be_exceeded` | `{movements[]}` | |
| `inventory.restock` | F18 | `items[]` (§8.8) | `{movements[]}` | |
| `inventory.allocations` | F18 / staff | `order_id` or `variant_id` + `warehouse_id` | `{items[]}` | Read |
| `inventory.pickup_points` | F15/F17 | `checkout_id` or `{channel_id, lines, near?: {lat,lng}|{postal_code,country}}` | `PickupPoint[]` | §8.20 |
| `inventory.fulfillable_warehouses` | F17/F18 | `channel_id`, `destination`, `lines?` | `[{warehouse_id, can_fulfill_all: bool, missing[]}]` | F17 method availability & ETA source warehouse |

### 9.10 Storefront API

| Op | Input | Output | Auth | Notes |
|---|---|---|---|---|
| `product.get` / `variant.get` (F07) fields `availability` | `channel`, `destination? {country, postal_code?}` (or derived from checkout/customer default address) | `{ stock_status, is_available, quantity_available?, is_low_stock, max_quantity_per_checkout?, preorder: {end_at, remaining?} | null, backorder: bool }` | publishable key | Display per §8.18; `quantity_available` follows mode; never includes private warehouses' identity |
| `variant.availability_by_store` | `variant_id` / `variant_ids[≤50]`, `channel`, `near? {lat,lng | postal_code,country}`, `radius_km ≤ 200` | `[{warehouse: {id, name [T], address, opening_hours, pickup_instructions [T], latitude, longitude, distance_km}, stock_status, quantity_available? (per mode), ready_in_minutes}]` | publishable | Only C&C warehouses (`local_stock` shows own stock; `all_warehouses` shows channel availability) |
| `checkout.available_collection_points` (F15 op, F10 resolver) | `checkout_id` | `PickupPoint[]` (§8.20) | checkout token | |
| `stock_notification.subscribe` | `variant_id`, `channel`, `email?` (required if no customer token), `phone?`, `delivery_channel`, `locale?`, `marketing_opt_in?`, `consent_text_version` | `{id, status: "pending"}` | publishable (+ optional customer token) | Captcha/abuse token supported (F04 bot protection); `ALREADY_AVAILABLE`, `DUPLICATE_REQUEST` (returns existing id, 200), `RATE_LIMITED`, `NOTIFICATIONS_DISABLED` |
| `stock_notification.unsubscribe` | `id`, `token` (from email link) or customer token | `{status: "cancelled"}` | token | Idempotent |
| `stock_notification.list_mine` | — | requests of the authenticated customer with the product's name, slug and image (`image_url`) and the variant name, in the locale of the request | customer token | |

Storefront consent handling: `stock_notification.subscribe` calls F19 `consent.record({subject, channel: delivery_channel, topic: 'back_in_stock', status: 'granted', source: 'notify_me_form', proof: {ip_hash, user_agent_hash, consent_text_version}})` and, if `marketing_opt_in`, a second record for topic `marketing` (F19 decides double-opt-in requirement per channel/country; until confirmed, only the back-in-stock message is sent).

### 9.11 MCP specifics
- All Admin ops are tools (`warehouse_create`, `inventory_adjust`, `stock_transfer_ship`, …). `warehouse_delete`, `stock_delete`, `stocktake_complete`, `inventory_sync_levels`, `stock_transfer_cancel` are annotated `destructiveHint: true`; list/get/availability/report ops `readOnlyHint: true`.
- Composite agentic tools:
  - `inventory_set_by_sku` — input `{warehouse, items[{sku, quantity}] ≤ 500, reason_code, dry_run}`; returns a diff table (current, target, delta) when `dry_run`, executes as batches of 100 otherwise.
  - `inventory_move` — `{sku|variant_id, from_warehouse, to_warehouse, quantity, ship_now: true}` → creates + ships a single-line transfer.
  - `inventory_low_stock_report` — wraps §9.4 with natural ordering by days of cover.
  - `inventory_explain_availability` — `{variant, channel, destination}` → step-by-step explanation (warehouses considered, zones matched, per-row sellable, reservations, backorder headroom) for support/debugging.

### 9.12 Sync extension points
None owned by F10 in v1. (Allocation customization via apps is deferred; see Open questions Q4.)

---

## 10. Events

### 10.1 Emitted

| Event | Trigger | Payload (`data`) notes | Consumers |
|---|---|---|---|
| `warehouse.created` | create | WarehouseOutput | W |
| `warehouse.updated` | update / set_active / translate | WarehouseOutput + `changes` | W, F17 (ETA cache invalidation) |
| `warehouse.deleted` | delete | `{id, name, external_reference}` | W, F17 |
| `channel.warehouses_changed` | assign/unassign/reorder | `{channel_id, warehouses: [{id, sort}]}` | W, F17 |
| `channel.inventory_settings_updated` | settings update | settings + `changes` | W |
| `stock.updated` | any committed change of on_hand/allocated/incoming/settings affecting sellable (coalesced per row per tx); reservation sweeper only on boundary crossings | `{stock_id, variant_id, sku, warehouse_id, quantity_on_hand, quantity_allocated, quantity_reserved, quantity_incoming, quantity_available, quantity_sellable, reasons: ["fulfillment"], batch_id?}` | W, S (F22 facets) |
| `stock.deleted` | stock delete | `{stock_id, variant_id, warehouse_id}` | W |
| `stock.low` | §8.13 | `{stock_id, variant_id, sku, warehouse_id, sellable, reorder_point, reorder_quantity}` | W, A (staff alerts) |
| `stock.negative` | on_hand < 0 after a change | `{stock_id, variant_id, warehouse_id, quantity_on_hand, cause_reason}` | W, A |
| `stock.oversold` | allocation shortage handled by backorder flag (BR-F10-32, 8.5.5) | `{order_id, order_line_id, variant_id, warehouse_id, quantity}` | W, A, F18 (order event) |
| `stock.backorder_covered` | received units covered backordered allocations (BR-F10-46, 8.5.4) | `{order_id, order_line_id, variant_id, warehouse_id, quantity}` | W, A, F18 (order event) |
| `stock.preorder_shortage` | §8.11 | `{variant_id, order_id, quantity}` | W, A |
| `variant.out_of_stock` | §8.12 (per channel; `scope` channel|click_and_collect) | `{variant_id, product_id, sku, channel_id, scope, previous_state, state, occurred_at}` | W, A, S |
| `variant.back_in_stock` | §8.12 | `{variant_id, product_id, sku, channel_id, scope, previous_state, state, quantity_sellable?, pending_notification_requests}` | W, A, S |
| `variant.low_stock` | channel state enters low_stock | `{variant_id, channel_id, quantity_sellable, threshold}` | W, A |
| `inventory.adjusted` | adjust/bulk_set batch | `{batch_id, items: [{stock_id, variant_id, warehouse_id, delta, reason_code, on_hand_after}], note}` | W |
| `inventory.synced` | sync_levels call | `{connection_id, batch_id, applied, skipped, errors_count}` | W |
| `inventory.transfer.created/updated/shipped/received/closed/cancelled` | transfer ops | transfer snapshot (+ `is_complete` for received, + `received_items` delta) | W |
| `inventory.stocktake.created/started/submitted/completed/cancelled` | stocktake ops | header + (completed) `variance_units_net/abs`, `variance_value` (only to subscribers with cost permission — webhooks require `products:read_cost` on endpoint app) | W |
| `inventory.preorder.converted` | §8.11 | `{variant_id, orders, units, shortage_units}` | W, A |
| `inventory.stock_notification.requested` | subscribe/create | `{id, variant_id, product_id, channel_id, customer_id?, email?, delivery_channel, locale}` | A (journeys may react), N |
| `inventory.stock_notification.triggered` | request queued for send | `{id, variant_id, channel_id, customer_id?, email?, wave_id}` | A, N |
| `inventory.stock_notification.dispatched` | wave completed | `{variant_id, channel_id, wave_id, count}` | W, N |
| `inventory.stock_notification.cancelled` | cancel/unsubscribe/expiry (`reason`) | `{id, reason}` | A |
| `inventory.reconciliation.drift_detected` | §8.19 | `{stock_id, field, cached, computed}` | W (ops) |

Payload example (`variant.back_in_stock`):

```json
{
  "id": "evt_01JE…", "type": "variant.back_in_stock", "schema_version": 1,
  "occurred_at": "2026-12-02T10:20:00Z", "environment_id": "env_…",
  "actor": { "type": "system", "id": null },
  "subject": { "type": "variant", "id": "var_9Qp…" },
  "data": {
    "variant_id": "var_9Qp…", "product_id": "prd_3x9K…", "sku": "SNEAK-WHT-42",
    "channel_id": "chn_PL…", "scope": "channel",
    "previous_state": "out_of_stock", "state": "in_stock",
    "quantity_sellable": 24, "pending_notification_requests": 57
  },
  "correlation_id": "req_…", "causation_id": "evt_01JD… (inventory.transfer.received)"
}
```

### 10.2 Consumed

| Event | From | F10 reaction |
|---|---|---|
| (provider call, not an event) | F05 | `ChannelSettingsProvider.create` inserts default `channel_inventory_settings` in the channel-create transaction |
| `channel.deleted` | F05 | cascade (FK) + delete availability rows |
| `variant.created` | F07 | create `variant_channel_availability` rows lazily on first listing; nothing else |
| `variant.updated` (`track_inventory`, `is_preorder`, `preorder_*`) | F07 | recompute availability; if preorder ended early → §8.11; if `track_inventory` → false: release reservations of variant (allocations kept until fulfilled) |
| `variant.deleted` | F07 | release reservations; keep stock rows hidden; delete notify-me pending requests (status `cancelled`, reason `variant_deleted`) |
| `product.published/unpublished` | F07 | recompute availability rows for channel (unpublished ⇒ notify-me dispatch paused) |
| `shipping.zone.updated` / `shipping.zone.warehouses_changed` / `shipping.zone.channels_changed` | F17 | invalidate fulfillable-warehouse cache (zone→warehouse map, TTL 60 s otherwise) |
| `bundle.components_changed` | F11 | recompute bundle availability |
| `order.paid` | F18 | `allocate_on = payment` conversion (§8.5.1) — invoked synchronously by F18; the event is a safety net (idempotent) |
| `checkout.expired` / `checkout.deleted` | F15 | `release_checkout` (safety net) |
| F14 erasure (section `back_in_stock`, F14 §8.17) | F14 | delete notify-me requests of customer/email |
| `message.bounced` (hard) / `message.unsubscribed` with topic `back_in_stock` | F19 | cancel pending requests for that recipient |

---

## 11. Permissions

| Code | Description | Default roles |
|---|---|---|
| `warehouses:read` | View warehouses, channel assignments | All store roles |
| `warehouses:write` | Create/update/activate warehouses, translations, holidays | Store admin, Order manager |
| `warehouses:delete` | Delete warehouses | Store admin |
| `inventory:read` | View stock, movements, transfers, stocktakes, availability, notify-me summary | Store admin, Catalog manager, Order manager, Customer support, Read-only |
| `inventory:adjust` | Adjust stock, create/delete stock rows, change stock settings, bulk set | Store admin, Order manager |
| `inventory:transfer` | Create/ship/receive/close/cancel transfers | Store admin, Order manager |
| `inventory:stocktake` | Create/start/count/submit stocktakes | Store admin, Order manager |
| `inventory:stocktake_approve` | See expected quantities in blind counts, request recount, complete stocktakes | Store admin |
| `inventory:settings` | Channel inventory settings, adjustment reasons, reconciliation | Store admin |
| `inventory:sync` | External level sync (`inventory.sync_levels`) — intended for apps/connectors | none (apps only; grantable) |
| `inventory:write_notifications` | Create/cancel/dispatch notify-me requests | Store admin, Customer support, Marketing manager |
| `products:read_cost` (F07) | Required to see unit cost, valuation, variance value | Store admin |

Channel-restricted roles (F02 `role_assignment.channel_ids`): warehouses are not channel-scoped objects; a channel-restricted user sees all warehouses but availability/notify-me data only for permitted channels and allocations only for orders of permitted channels.

---

## 12. Dashboard UI

Navigation (F25 store shell): **Inventory** top-level section with sub-items: *Stock* (default), *Movements*, *Transfers*, *Stocktakes*, *Notify-me requests*; **Settings → Warehouses**, **Settings → Inventory reasons**; **Settings → Channels → {channel} → Inventory** tab. Variant page (F07) embeds an *Inventory* card.

### 12.1 Warehouses list — `Settings › Warehouses`

- Header: title "Warehouses", primary button **Create warehouse**, secondary **Import** (F23 warehouse import).
- Table columns: Name (link; badges *Private*, *Inactive*, *Pickup*, amber *No shipping zone* per BR-F10-07a with tooltip "Customers can't get deliveries from this warehouse. Add it to a shipping zone." + link), Address (city, country flag), Channels (chips, max 3 + "+n"), Shipping zones (count, tooltip list), Click & collect (Disabled / Local stock / All warehouses), SKUs stocked (count), Units on hand, Updated.
- Filters: search (name, slug, city, external reference); Status (active/inactive); Channel (multi); Country (multi); Click & collect option; Private (yes/no).
- Sort: Name (default asc), Units on hand, Updated.
- Bulk actions: Activate, Deactivate, Delete (confirmation dialog listing blockers per warehouse when the API returns `DEPENDENCY`).
- Empty state: illustration + "No warehouses yet. Warehouses hold your stock and can serve as pickup points." CTA **Create warehouse**; secondary link "Import from CSV".
- Row kebab: Edit, Duplicate (prefills form without name/slug/external ref), Deactivate/Activate, Delete.

### 12.2 Warehouse create/edit — `Settings › Warehouses › {name}`

Two-column layout; right column = status & channel summary. Sticky save bar (Save / Discard) appears on dirty form; unsaved-changes guard on navigation.

**Card "General"**
| Field | Editor | Validation / help |
|---|---|---|
| Name | text input, required | 1–250; "A warehouse with this name already exists" (`UNIQUE`) |
| Slug | text with "auto" lock toggle | slug regex: "Use lowercase letters, numbers and hyphens" |
| Description (internal) | textarea | ≤ 2 000 |
| External reference | text | ≤ 255; unique |
| Email | email input | "Enter a valid email address" |
| Phone | phone input with country prefix picker | E.164 |

**Card "Address"** — shared Address VO form component (F05): Company name, Street 1*, Street 2, City*, City area, Postal code (format hint per country), Country* (searchable select), Country area (select when country has subdivisions), Phone. Button **Locate on map** (geocode) fills latitude/longitude; small map preview with draggable pin (manual correction); read-only lat/lng display with "Edit coordinates" link opening two numeric inputs.

**Card "Fulfillment"**
| Field | Editor | Notes |
|---|---|---|
| Ships orders | switch (`is_shipping_enabled`) | Help: "Turn off for stores that only offer pickup." |
| Processing time | number stepper (business days) 0–30 | "Days from order to hand-over to carrier" |
| Order cutoff time | time picker (local) + timezone label | "Orders after this time are processed next business day" |
| Timezone | searchable IANA select, default store timezone | |
| Shipping days | 7 weekday toggle chips (Mon–Sun) | at least one required: "Select at least one shipping day" |
| Holidays | list editor: date picker + name; "Add from country calendar" (opens modal: country, year → preview list → Apply) ; recurring toggle per row | ≤ 400 |

**Card "Click & collect"**
| Field | Editor | Notes |
|---|---|---|
| Pickup option | radio group: Disabled / Local stock only / Stock from all warehouses | Each option has explanatory text; disabled (with tooltip) when Private is on |
| Pickup instructions | textarea with translation icon (opens translation drawer) | ≤ 2 000 |
| Ready for pickup after | duration input (minutes/hours) | 0–20 160 min |
| Hold collected orders for | number (days) | 1–60 |
| Opening hours | weekly grid editor: per day toggle "Open", up to 4 time ranges (+ add range), "Copy Monday to weekdays" action; Exceptions table (date, closed toggle or ranges, note); note textarea | Validation messages: "Closing time must be after opening time", "Time ranges overlap", "Opening hours are required for pickup locations" |

**Card "Visibility"** — switch **Private warehouse** (help: "Stock is sold but this location is never shown to shoppers"); switch **Active**.

**Right column**
- Card "Channels": list of channels with priority position ("#2 of 3 in PL"), button **Manage** → modal with channel checkboxes; for each checked channel, position select. Saving calls `channel_warehouse.assign/unassign`.
- Card "Shipping zones" (F17): chips; **Manage** opens F17 zone picker.
- Card "Stock summary": SKUs, units on hand, allocated, incoming, valuation (cost permission), link "View stock in this warehouse" → Stock list filtered.
- Card "Metadata" (standard F25 metadata editor, public/private).

Delete button (bottom, destructive): confirmation modal "Delete Warsaw DC?" with blockers list when API returns `DEPENDENCY` (e.g., "120 units on hand in 34 SKUs — transfer or adjust to zero first", "2 open transfers").

### 12.3 Channel inventory settings — `Settings › Channels › {channel} › Inventory` (F10 panel inside F05 page)

Sections:
1. **Warehouses** — sortable list (drag handle) of assigned warehouses with columns: Priority #, Name, Ships (✓/–), Pickup option, Active; **Add warehouses** (multi-select modal), remove (×). Help: "Orders are allocated from the top warehouse first when the strategy is 'Warehouse priority'."
2. **Allocation**
   - Strategy: radio *Warehouse priority (sorting order)* / *Highest stock first*.
   - Allocate stock: radio *When the order is created* / *When the order is paid*.
   - Switch *Allow splitting a line across warehouses*.
   - Switch *Prefer shipping the whole order from one warehouse*.
3. **Reservations** — switch *Reserve stock in checkout*; when on: number "Reservation time (guests with email)" minutes; number "Reservation time (signed-in customers)" (placeholder "Same as guests"); switch *Reserve preorder units*.
4. **Backorders** — radio *Don't allow* / *Allow* / *Allow up to a limit* + number "Default limit per warehouse".
5. **Storefront stock display** — radio with preview text: *Exact quantity* ("12 in stock"), *Only when low* ("Only 3 left"), *In stock / out of stock only*; number "Low stock threshold"; select *Availability scope*: "Only warehouses that ship to the shopper's address" (default) / "All channel warehouses".
6. **Stock alerts** — number "Wait before announcing out-of-stock/back-in-stock" (minutes, 0–1 440).
7. **Back-in-stock notifications** — switch enabled; numbers: "Requests notified per available unit" (ratio), "Max notifications per wave", "Minimum time between waves" (minutes), "Requests expire after" (days); info box linking to F19 template `back_in_stock` ("Template: Back in stock — Edit in Messaging").

Validation: inline per field; save bar; `CONFLICT` → banner "Settings were changed by someone else. Reload".

### 12.4 Stock list — `Inventory › Stock`

One view, the list; there is no list/grid switch. The variant × warehouse grid was built and then removed on 2026-12-24 (the `stock.grid` operation stays in the API).

**List** — one row per stock row.
- Columns (configurable, saved views F25): Product/variant (thumb, name, SKU), Warehouse, On hand, Allocated, Reserved, Available, Sellable, Incoming, Safety stock, Reorder point, Bin, Backorder (Inherit/Allowed/Off), Unit cost (perm), Value (perm), Last movement, Last counted.
- Inline edit for: On hand (popover: set to or adjust by, reason, note), Safety stock, Reorder point, Bin location (text, saves on blur).

**Filters:** search (SKU, name, GTIN, bin); Warehouses (multi; default all active); Channel (limits warehouses to channel's); Category; Collection; Brand; Product type; Stock status chips: *All*, *In stock*, *Low* (sellable ≤ reorder point or channel threshold), *Out of stock* (available ≤ 0), *Negative*, *Backordered*, *Has incoming*; Track inventory (yes/no); Preorder (yes/no); Updated since.
**Sort:** Product name, SKU, On hand, Available, Last movement.
**Bulk actions (selected rows):** Adjust (modal: delta or set, reason, note), Set reorder point/safety stock/bin, Set backorder override, Transfer selected (prefills transfer draft with source = warehouse of selection; disabled if mixed warehouses), Start stocktake for selection (partial scope variant ids), Export selection (F23).
**Header actions:** **Adjust stock** (multi-line modal), **Import** (F23 stock import template), **Export**, **New transfer**, **New stocktake**.
**Empty states:** no warehouses → "Create a warehouse to start tracking stock" (CTA); no results for filters → "No stock matches these filters" + Clear filters.
**Row drawer** (click on row): tabs *Overview* (quantities with explanations, settings form), *Allocations* (order number, line, qty, backordered, since, link), *Reservations* (checkout id (link to F15), qty, expires in), *Movements* (last 50, link to full history), *Incoming* (transfers).

### 12.5 Adjust stock modal

- Title "Adjust stock"; warehouse select (required); lines table: variant picker (search by SKU/name/barcode scan input that auto-adds), Current on hand (read-only), Mode (Adjust by / Set to), Quantity, New on hand (computed live), per-line reason override.
- Footer: Reason (select, required; grouped by kind), Note (required when reason requires), Unit cost (when reason captures cost; per-line override), checkbox "Allow on hand below allocated" (only with warning text "Orders will become backordered").
- Validation: "Reason 'Damaged' only allows decreases", "Note is required for this reason", "Quantity must be a whole number".
- Submit → toast "Stock adjusted (12 items)" with link "View movements" (filtered by `batch_id`).

### 12.6 Movement history — `Inventory › Movements`

- Columns: Date/time (store tz, relative tooltip), Product/variant (SKU), Warehouse, Reason (badge with icon), Change (on hand delta, +green/−red), Allocated Δ, On hand after, Reference (link: order #, fulfillment, return, transfer TR-…, stocktake ST-…, import job, sync batch), Adjustment reason, Unit cost (perm), Actor (avatar + name / app name / "System"), Note (truncated, tooltip).
- Filters: date range (presets: today, 7d, 30d, custom), warehouses, reasons (multi), adjustment reasons, actor type, actor (user picker), reference search (order number, transfer number), SKU/variant, batch id.
- Sort: date desc (fixed default), date asc.
- Actions: Export (CSV/XLSX via F23). No edits (immutable).
- Empty: "No stock movements in this period."
- Also embedded (pre-filtered) in: variant page Inventory card ("History" link), stock drawer, order page (F18 "Inventory" tab), transfer and stocktake detail.

### 12.7 Transfers list — `Inventory › Transfers`

- Columns: Number, Status (badge: Draft gray, In transit blue, Partially received amber, Received green, Cancelled gray-strike), From → To, Lines, Units (received/total), Expected arrival (red if overdue & not received), Shipped, Tracking (link), Created by, Updated.
- Filters: status chips, source warehouse, destination warehouse, overdue toggle, date ranges, search (number, tracking, SKU).
- Bulk: Cancel (drafts only), Export.
- Empty: "Move stock between warehouses. Units in transit show as incoming at the destination." CTA **New transfer**.

### 12.8 Transfer create/detail

**Create (draft) page**
- Header card: From warehouse (select), To warehouse (select; must differ: "Choose a different destination warehouse"), Expected arrival (date), Carrier (combobox from F17 carriers + free text), Tracking number, Tracking URL, Note, External reference.
- Lines card: add by search/scan; table columns: Product/variant, SKU, Available at source (live), Quantity (input), Incoming at destination, Note, remove. Bulk add via "Paste SKUs and quantities" textarea (`SKU,qty` per line) with parse preview & errors ("Unknown SKU: X").
- Validation: quantity > available at source → inline warning "Only 12 available at Warsaw DC" (blocking on Ship, not on Save draft).
- Actions: **Save draft**, **Ship transfer** (confirmation: "Units will be removed from Warsaw DC and shown as incoming at Kraków Store").
- Print: **Packing slip** (PDF).

**Detail (in transit / received)**
- Timeline (created, shipped, receipts with actors, closed/cancelled).
- Lines table: Variant, Shipped, Received, Damaged, Lost, Remaining, progress bar.
- **Receive** button → Receive mode: per line inputs "Received now" and "Damaged now" (default 0; "Receive all remaining" shortcut per line and global), scan-to-receive input (each scan increments received for matched line; unmatched scan error toast "SKU not in this transfer"). Submit → `stock_transfer.receive`.
- **Close transfer** (when partially received): modal showing remaining units to be marked lost; required note.
- **Cancel** (draft or in transit with nothing received).

### 12.9 Stocktakes — `Inventory › Stocktakes`

**List** columns: Number, Name, Warehouse, Status, Scope (Full / Partial: n selectors), Lines (counted/total, progress bar), Variance (units net; value if perm) — shown when completed, Assigned to (avatars), Started, Completed. Filters: warehouse, status, date. Empty: "Count your stock regularly to keep inventory accurate." CTA **New stocktake**.

**Create wizard** (modal, 3 steps):
1. Warehouse & name; Blind count switch (default on, help "Counters won't see expected quantities"); Include zero-stock items switch.
2. Scope: Full warehouse / Partial → selectors: bin prefixes (tag input), categories, product types, brands, specific variants (picker), "Only items moved since" date. Live estimate "≈ 1 240 items".
3. Assign counters (user multi-select of members with `inventory:stocktake`), note → **Create draft** / **Create & start**.

**Detail — counting view** (optimized for tablet/phone; responsive):
- Top bar: progress (counted/total), filters (Pending / Counted / Recount / All), group by bin, search, **scan field** (camera barcode scanning on mobile via browser API; hardware scanner input focus); mode toggle *Set count* / *Add to count* (for scanning each unit).
- Lines: Bin, Variant (image, name, SKU), Expected (hidden if blind and user lacks approve permission), Count (numeric input with ± buttons), status icon, note icon. Autosave per line (debounced 600 ms, `stocktake.record_counts`); offline-tolerant queue with "3 counts not yet synced" indicator.
- "Add item not on list" → variant picker → adds `is_added` line.
- Footer: **Submit for review**.

**Review view** (approver): table columns Variant, Bin, Expected @snapshot, Movements during count, System @count, Counted, Variance (±, colored), Value (perm), Status; filters "Only variances", "Over/Under"; per-line actions: Accept, Request recount (returns line to counting, notifies assignees via F25 notification), Edit count (with history tooltip). Summary panel: lines with variance, net units, absolute units, net value. Uncounted lines policy radio: *Skip uncounted* / *Count as zero*. **Complete stocktake** (confirmation lists number of adjustments that will be posted). After completion: read-only with link "View posted movements" (batch filter) and **Export variance report**.

### 12.10 Inventory reasons — `Settings › Inventory reasons`

Table: Name, Code, Kind, Direction (Increase/Decrease/Both), Note required, Captures cost, System (lock icon), Active (switch). Create/Edit drawer with fields matching §5.11 (code immutable after creation; system rows only allow name/description/sort/active/note). Drag to reorder (sort). Delete only for unused custom reasons; otherwise "Deactivate instead — this reason is used in 312 movements."

**Implementation note (2026-12-24).** A full-size table; *Add reason* opens a dialog. Editing and sorting are not built yet.

### 12.11 Variant page — Inventory card (embedded in F07)

- Switch **Track inventory** (F07 field) with help.
- Preorder block (F07 fields rendered by F07; F10 shows counters): "Preorders: 124 sold (PL: 80/300, DE: 44/∞), global 124/500".
- Table per warehouse: Warehouse, On hand (inline edit popover as §12.4), Allocated, Available, Incoming, Bin, Reorder point, Backorder override (select Inherit/Allow/Don't allow + limit). Row "Assign warehouse" (creates stock row). Link "History" → movements filtered.
- Per-channel availability chips: "PL: In stock (98)", "DE: Out of stock — 57 waiting for notification" (link to notify-me list filtered).

### 12.12 Notify-me requests — `Inventory › Notify-me requests`

- Default view **Summary** (by variant × channel): Variant (image, name, SKU), Channel, Pending requests, Oldest request, Current state (badge), Sellable now, Actions: **Notify now** (if purchasable; confirm with count preview), View requests.
- **Requests** view: Email/phone (masked unless `customers:read`), Customer (link), Variant, Channel, Status, Created, Notified at, Message (link to F19 message log), Source. Filters: status, channel, variant/product, date. Bulk: Cancel. Create request (support): modal with variant, channel, email/phone, delivery channel, locale, consent source select (required: "Customer asked by phone", "Customer asked by email", "In store") — "Consent source is required".
- A viewer without `customers:read` sees the requests with masked contact details and no customer.
- Empty: "No one is waiting for out-of-stock items yet. Shoppers can subscribe on product pages using the Storefront API."
- Warning banner when `email_delivery` is not `ready`: "Back-in-stock emails can't be sent", with the reason and a link to the notification settings (off, superseded) or the messaging settings (not configured).

### 12.13 Home widgets (provided to F25)
- *Low stock* (top 10 rows in `alerted` state: SKU, warehouse, sellable, reorder point; "View all").
- *Out of stock in channel* (count per channel with link to filtered Stock list).
- *Incoming transfers* (in transit to each warehouse, overdue highlighted).
- *Stocktakes in progress* (progress bars).

### 12.14 AI / keyboard affordances
- Command palette (F25) actions: "Adjust stock for SKU…", "New transfer from … to …", "Find SKU in warehouses".
- "Explain availability" button on the variant inventory card opens a side panel rendering `inventory_explain_availability` output (warehouses considered, zones matched, reservations, backorder room).
- Grid keyboard: arrows move focus, Enter edits, Esc cancels, Ctrl/Cmd+S saves batch.

---

## 13. Edge cases & failure modes

| # | Case | Behaviour |
|---|---|---|
| E1 | Two shoppers race for the last unit, reservations disabled | Both pass `check_lines`; first `checkout.complete` allocates; second finds availability 0 in the completion re-check (inside its transaction, rows locked) → `INSUFFICIENT_STOCK`; if payment was already captured by the time allocation runs (async payment flows), order is still created with backordered allocation + `stock.oversold` (never lose a paid order). |
| E2 | Reservation expires while shopper is paying | Payment completion → F15 re-reserves/allocates; if stock gone → same as E1 (paid ⇒ backordered + oversold alert). Recommendation in F15: refresh reservations when payment session starts with TTL ≥ payment session TTL. |
| E3 | Shipping address changes after reservation to a country served only by another warehouse | `reserve_checkout` re-sync moves placements to warehouses in the new fulfillable set; if none → problem `NOT_DELIVERABLE` (F15 maps to "Item can't be shipped to this address"). |
| E4 | Warehouse removed from a shipping zone while orders are allocated there | Existing allocations stay; F18 fulfillment allowed (staff decision). New availability excludes it. |
| E5 | Variant deleted with stock & open allocations | F07 soft-deletes variant; F10 keeps stock rows; allocations remain fulfillable (order lines keep snapshot); stock rows hidden from lists unless filter "Deleted variants". |
| E6 | `track_inventory` switched off while reservations/allocations exist | Reservations released; allocations remain until fulfilled/cancelled (deduction still applies to those since they reference stock rows). |
| E7 | `track_inventory` switched on for a variant with existing unfulfilled orders | No retroactive allocation; dashboard warning "n unfulfilled order lines have no allocation" with action "Allocate now" (`inventory.allocate_lines` per order). |
| E8 | Bundle component shared by two bundles in one cart | Aggregated demand per component (§8.3 note) prevents double counting. |
| E9 | Preorder end time passes during checkout | Preorder reservation deleted by conversion; next checkout mutation re-reserves as stock (or reports `INSUFFICIENT_STOCK`). |
| E10 | ERP absolute import older than last sync | Item skipped `STALE_SNAPSHOT`; reported in sync job. |
| E11 | ERP pushes 0 while orders are allocated | on_hand 0 < allocated → over-allocation → backordered flags (§8.5.5) + `stock.oversold`; fulfillment of those lines requires `allow_stock_to_be_exceeded`. |
| E12 | Stocktake running while transfers/fulfillments happen | Movement-aware variance (§8.10) handles it; transfer receipts after `counted_at` are excluded. |
| E13 | Counter scans an item twice in "add" mode | Count doubles; approver sees variance; recount mechanism. |
| E14 | Sweeper lag (DB outage) | Availability queries filter by `expires_at > now()` so expired holds never block sales; cached `quantity_reserved` corrected when sweeper resumes; storefront shows slightly pessimistic stock only if it reads the cached column (storefront reads `variant_channel_availability`, recomputed by sweeper). |
| E15 | Debounce: OOS then BIS within window | No events emitted (published state unchanged). |
| E16 | Notify-me for variant that is out of stock only for the shopper's destination | Requests are per channel (destination-agnostic); if channel-level state is purchasable, `ALREADY_AVAILABLE` is returned with `details.reason = "not_deliverable_to_destination"` hint; storefront should show "Not available for delivery to your country". |
| E17 | Huge notify-me backlog (10 000 requests) and 20 units arrive | Wave size = min(500, ceil(20 × 3)) = 60; next wave after cooldown only if still purchasable. |
| E18 | Negative on_hand from forced fulfillment | Row flagged; `stock.negative`; available negative; storefront unaffected beyond 0; staff resolves via adjustment/stocktake. |
| E19 | Transfer to a warehouse not in the same channel | Allowed (inventory is channel-agnostic). |
| E20 | Deleting a channel with open reservations | FK cascade deletes reservations; reconciliation job recomputes reserved cache (deletion hook updates caches in same tx where feasible). |
| E21 | Concurrent `stock_transfer.receive` calls with same idempotency key | Second returns the first result (F04 idempotency). Without key, row lock on transfer serializes; Σ checks prevent over-receipt. |
| E22 | Clock skew for `as_of` from ERP in the future | `as_of > now() + 5 min` → item error `INVALID_AS_OF`. |
| E23 | Currency of unit cost differs from store default | Rejected `INVALID` ("Unit cost must be in PLN") — must equal the reporting currency; conversion is the caller's responsibility. |

---

## 14. Non-functional

| Area | Requirement |
|---|---|
| Throughput | Reservation re-sync p95 < 60 ms for ≤ 20 lines (single-row atomic path); allocation for ≤ 50 lines p95 < 150 ms inside order creation; sustain 200 allocations/s per environment on hot SKUs (flash sale) without deadlocks (ordered locking). |
| Hot rows | For flash-sale SKUs, contention is bounded by row lock duration; transactions holding stock locks must not call external services. |
| Storefront reads | Availability from `variant_channel_availability` (destination-agnostic) p95 < 20 ms; destination-specific availability p95 < 80 ms (zone→warehouse map cached 60 s, invalidated by events). |
| Recompute lag | `variant_channel_availability` updated ≤ 2 s after commit (p95). |
| Limits | Warehouses per environment: 500 (plan-dependent, F03 `limits.warehouses`); channel warehouses: 200; transfer lines: 1 000; stocktake lines: 50 000; adjust batch: 100 sync (F23 for more); sync_levels: 1 000 items/call, 20 calls/s per connection. |
| Retention | `stock_movement` 7 years (partitioned monthly; > 25 months cold); `stock_reservation` ephemeral; notify-me `notified/expired/cancelled/failed` rows purged after 400 days; stocktake lines kept with stocktake (7 years). |
| Consistency | All quantity changes and their movements are in one DB transaction; events via outbox. Reconciliation nightly. |
| Security | Cost data gated by `products:read_cost`; storefront never exposes private warehouses or per-warehouse quantities beyond display mode; notify-me endpoints rate-limited and bot-protected; email/phone in notify-me are PII (included in GDPR export/erasure via F14 hooks). |
| Observability | Metrics: reservation conflicts/s, oversold count, availability recompute queue depth, sweeper lag, sync item errors; alerts on reconciliation drift. |
| Idempotency | All mutating ops accept `Idempotency-Key`; `sync_levels` additionally dedupes per item key for 30 days. |

---

## 15. Acceptance criteria

- **AC-F10-01** Given a warehouse with `is_private = true`, when updating `click_and_collect_option` to `local_stock`, then the API returns `INVALID` on field `click_and_collect_option`.
- **AC-F10-02** Given channel PL with warehouses [A(sort 0), B(sort 1)], strategy `prioritize_sorting_order`, A sellable 2, B sellable 10, split allowed, prefer single warehouse = false, when an order for 5 units is created, then allocations are A:2, B:3 and two `allocation` movements are written.
- **AC-F10-03** Same as AC-02 but `prefer_single_warehouse_per_order = true`, then the 5 units are allocated entirely from B.
- **AC-F10-04** Given strategy `prioritize_high_stock` and A=4, B=10, when allocating 3 units, then B is used.
- **AC-F10-05** Given `split_allocation_allowed = false`, A=3, B=3, backorders disallowed, staff creates order for 5 units without `allow_oversell`, then `INSUFFICIENT_STOCK` is returned and nothing is allocated.
- **AC-F10-06** Given reservations enabled TTL 20 min and a checkout with email reserving 2 of 2 available units, when another checkout requests 1 unit, then it receives problem `INSUFFICIENT_STOCK` with `available = 0`; after 20 minutes without activity the first reservation is ignored and the second checkout can reserve.
- **AC-F10-07** Given 100 concurrent checkouts each reserving 1 unit of a variant with sellable 10, then exactly 10 reservations exist and `quantity_reserved = 10` (no oversell).
- **AC-F10-08** Given an order created from a checkout with reservations, then reservation rows are deleted, `quantity_reserved` decremented and `quantity_allocated` incremented on the same stock rows within the same transaction.
- **AC-F10-09** Given `allocate_on = payment`, when the order is created unpaid, then no `stock_allocation` exists and reservations are extended to `payment_due_at`; when `order.paid`, then allocations exist and reservations are gone.
- **AC-F10-10** Given a fulfillment of 2 units from warehouse A where the line has 2 allocated at A, when the fulfillment becomes `fulfilled`, then on_hand −2, allocated −2 and one `fulfillment` movement with both deltas exists.
- **AC-F10-11** Given a fulfillment from warehouse C where the line is allocated at A and C has 1 available for 2 required, without `allow_stock_to_be_exceeded`, then `INSUFFICIENT_STOCK` is returned and no quantities change.
- **AC-F10-12** Given a cancelled fulfillment with `restock = true` into A, then on_hand at A +q (`fulfillment_cancel`) and the order line is re-allocated.
- **AC-F10-13** Given a return line with `restock_decision = restock` into B, when the return is received, then on_hand at B increases and a `return_restock` movement references the return.
- **AC-F10-14** Given backorder policy `allow_with_limit` 5 and sellable 0, when a checkout requests 6, then the problem reports `available = 5`; requesting 5 succeeds with `quantity_backordered = 5`.
- **AC-F10-15** Given backordered allocations of 5 and a `received` adjustment of +3, then the oldest allocation's `quantity_backordered` decreases by 3 and F18 receives `stock.backorder_covered`.
- **AC-F10-16** Given a preorder variant with channel threshold 10 and 10 preorder units allocated, then availability state is `out_of_stock` and `stock_notification.subscribe` is accepted.
- **AC-F10-17** Given preorder allocations of 30 units and 20 on hand when `preorder_end_at` passes, then 20 units become stock allocations FIFO by order date, 10 become backordered, and `stock.preorder_shortage` is emitted.
- **AC-F10-18** Given `track_inventory = false`, then no reservations or allocations are created and availability state is `not_tracked` with `is_available = true`.
- **AC-F10-19** Given a bundle of 2× component X (available 5) and 1× Y (available 10), then bundle availability is 2.
- **AC-F10-20** Given channel availability scope `channel_and_destination`, warehouse A in zone "Poland" only and B in zone "Germany" only, both in channel EU, when availability is requested for destination DE, then only B's stock counts.
- **AC-F10-21** Given a transfer of 10 units shipped from A to B, then A on_hand −10 and B incoming +10; when 7 received and 1 damaged, then B on_hand +7, incoming −8, status `partially_received`; when closed, then incoming at B is 0 and line `quantity_lost = 2`.
- **AC-F10-22** Given a transfer in `partially_received`, when cancel is requested, then `TRANSFER_PARTIALLY_RECEIVED` is returned.
- **AC-F10-23** Given a stocktake snapshot with expected 50 and 3 units fulfilled after snapshot but before the count, when counted 47 and completed, then no adjustment is posted.
- **AC-F10-24** Given counted 45 in the same scenario, then a `stocktake` movement of −2 is posted with reason `count_correction`.
- **AC-F10-25** Given two stocktakes in the same warehouse with overlapping scope, when starting the second, then `STOCKTAKE_SCOPE_CONFLICT` is returned.
- **AC-F10-26** Given an adjustment with reason `damaged` and delta +5, then `REASON_DIRECTION_MISMATCH` is returned.
- **AC-F10-27** Given debounce 300 s and a variant going out of stock and back in stock within 2 minutes, then neither `variant.out_of_stock` nor `variant.back_in_stock` is emitted.
- **AC-F10-28** Given a variant out of stock for > 300 s, then exactly one `variant.out_of_stock` per channel is emitted.
- **AC-F10-29** Given reorder point 10 and sellable dropping 12 → 9 → 8 → 11 → 9, then `stock.low` is emitted twice (at 9 and again at the second 9 after re-arming at 11).
- **AC-F10-30** Given 100 pending notify-me requests, ratio 3, sellable 5 when back in stock, then 15 oldest requests are notified, others stay pending; after cooldown if still purchasable another wave is computed.
- **AC-F10-31** Given an existing pending request for (variant, channel, email), when subscribing again, then the existing id is returned (no duplicate).
- **AC-F10-32** Given ERP absolute sync of 100 with `as_of` T and 4 units fulfilled on the platform after T with `erp_handles_platform_orders = true`, then on_hand becomes 96.
- **AC-F10-33** Given a sync item with `as_of` older than `last_synced_at`, then it is skipped with `STALE_SNAPSHOT`.
- **AC-F10-34** Given a user without `products:read_cost`, when listing stock, then `unit_cost` fields are absent.
- **AC-F10-35** Given `stock_display_mode = low_stock_hint`, threshold 5, sellable 12, then Storefront returns `quantity_available = null`, `stock_status = in_stock`; sellable 3 → `quantity_available = 3`, `is_low_stock = true`.
- **AC-F10-36** Given a private warehouse, then `variant.availability_by_store` never lists it while its stock still counts in `is_available`.
- **AC-F10-37** Given a warehouse with on_hand > 0, when deleting it, then `DEPENDENCY` lists the stock blocker.
- **AC-F10-38** Given the reconciliation job detects `quantity_allocated` ≠ Σ allocations, then a `correction` movement fixes the cache and `inventory.reconciliation.drift_detected` is emitted.
- **AC-F10-39** Given click & collect warehouse P with `local_stock` holding 1 unit and the cart needs 2, then `available_collection_points` lists P with `is_available = false`.
- **AC-F10-40** Given an `all_warehouses` pickup warehouse P with 0 units and channel warehouse A with 5, then P is available with `ready_at` computed from A→P transfer estimate.

---

## 16. Build slices

| Slice | Scope | Depends on | Deliverables / done when |
|---|---|---|---|
| **F10.1** Warehouses core | `warehouse`, `warehouse_translation`, CRUD ops, soft delete with blockers, opening hours/holidays validation, geocode stub, events `warehouse.*`, permissions, Warehouses list & edit UI (without channels/zones cards) | F02, F04, F05 | AC-01, AC-37 pass; MCP tools exposed |
| **F10.2** Channel assignment & settings | `channel_warehouse`, `channel_inventory_settings` (+ F05 ChannelSettingsProvider implementation), assign/reorder ops, settings ops, Channel Inventory tab UI, warehouse Channels card; BR-F10-07a *No shipping zone* readiness warning (list badge, detail banner, recomputed on `shipping_zone.*` / `channel.warehouses_changed`; stub until F17 zones land) | F10.1, F05 channel | Settings persisted; reorder contiguous |
| **F10.3** Stock rows, ledger & adjustments | `stock`, `stock_movement` (partitioned), `inventory_adjustment_reason` (+ seeds), stock CRUD, `inventory.adjust`, `bulk_set`, movement list/export, WAC, low-stock alerts (`stock.low`), `stock.updated` coalescing, Stock list (list mode) + Adjust modal + Movements page + Reasons settings UI | F10.1, F07 variants | AC-26, AC-29, AC-34 |
| **F10.4** Inventory grid & variant card | Grid mode with inline/batch edit, variant page Inventory card (F07 embed), row drawer | F10.3 | Batch edit of 100 cells round-trips |
| **F10.5** Availability engine | §8.1–8.3 (incl. bundles via F11 contract stub, preorder thresholds, backorder headroom), fulfillable warehouses (F17 `zones_covering` contract — stub returning all channel warehouses until F17.2 lands), `variant_channel_availability` + recompute queue, storefront availability fields & display modes, `inventory.availability` op, explain tool | F10.2, F10.3; F17.1 for zone matching (stub ok) | AC-18–20, AC-35, AC-36 |
| **F10.6** Reservations | `stock_reservation`, check/reserve/refresh/release ops, atomic & locked paths, sweeper, settings integration | F10.5, F15 checkout_line (FK; can be built against F15.1 schema) | AC-06, AC-07 (load test) |
| **F10.7** Allocation, deallocation, deduction, restock | `stock_allocation`, §8.5–8.8 incl. strategies, split, prefer-single, backorders & coverage, over-allocation, reallocate, allocate_on=payment hold, internal contract for F18 | F10.6, F18 order_line schema (F18.1) | AC-02–05, 08–15 |
| **F10.8** Preorders | Preorder reservations/allocations, thresholds, conversion job, `stock.preorder_shortage`, variant card counters | F10.7, F07 preorder fields | AC-16, AC-17 |
| **F10.9** Transfers | `stock_transfer(_line)`, state machine, ops, packing slip, UI list/create/detail/receive (scan), events | F10.3, F18 `order_number_sequence` (or temporary local counter) | AC-21, AC-22 |
| **F10.10** Stocktakes | `stocktake(_line)`, scope resolution, counting (mobile UI + scan + offline queue), review, movement-aware completion, exports | F10.3 | AC-23–25 |
| **F10.11** Availability events | Debounced OOS/BIS/low_stock events, C&C scope events, reconciliation job, drift alerts, home widgets | F10.5, F10.7 | AC-27, AC-28, AC-38 |
| **F10.12** Notify-me | `stock_notification_request`, storefront subscribe/unsubscribe/list, admin list/summary/create/cancel/dispatch, FIFO wave dispatcher, F19 consent & transactional send contract, GDPR hooks, UI | F10.11, F19 messaging (send contract; can stub with log-only sender) | AC-30, AC-31 |
| **F10.13** Click & collect | Pickup points resolver (§8.20), storefront `availability_by_store`, transfer ETA helper with F17 | F10.5, F10.6 | AC-39, AC-40 |
| **F10.14** External sync | `inventory.sync_levels` absolute/delta, staleness, idempotency, mastered warehouses guard, connector settings schema for F24 | F10.3, F24 framework | AC-32, AC-33 |
| **F10.15** Valuation & reports | Valuation summary, low-stock report with days of cover, MCP composite tools | F10.3, F10.7 | Values match Σ on_hand × WAC |

**Build status of F10.1 (as built):** `warehouse` and `warehouse_translation` (migration 0047); operations `warehouse.list/get/create/update/set_active/delete/bulk_delete/translate/apply_holiday_template/geocode`; events `warehouse.created/updated/deleted`; Warehouses list, create and edit screens under *Settings → Warehouses*. Differences from §9.2 as written: `warehouse.list` takes the generic `filter` predicate (fields `is_active`, `is_private`, `is_shipping_enabled`, `click_and_collect_option`, `country`, `name`, `slug`) and `search`; the `shipping_zone_id` filter, `shipping_zone_ids[]` on create and `readiness.warnings` arrive with F17 (F10.2 and F10.3 added `channel_id`, `has_stock_of_variant_id`, `channel_ids[]` and `stock_summary`). Delete blockers come from a port (`WarehouseBlockers`); F10.3 counts stock rows, and F10.9, F10.10 and F18 add transfers, stocktakes and orders. `warehouse.geocode` answers `INTEGRATION_UNAVAILABLE` until F24 supplies a geocoder. Holiday templates (BA, HR, RS, DE) hold fixed-date holidays only.

**Build status of F10.2 and F10.3 (as built):** migration 0048 adds `channel_warehouse` (the `ux_chw_sort` unique on `(environment_id, channel_id, sort)` is `DEFERRABLE INITIALLY DEFERRED`, so a reorder rewrites rows one by one), `channel_inventory_settings` (created by an F05 `ChannelSettingsProvider`, cloned with the channel, defaults `reservation_enabled = true` for the online store and `false` for POS and marketplace channels), `inventory_adjustment_reason` (prefix `iar`; the ten §5.11 rows are seeded by an environment provider and lazily by `ensureReasons` for environments created earlier), `stock`, and `stock_movement`, range-partitioned by month on `occurred_at` like `variant_price_history` (partition function `create_stock_movement_partition`, RLS per partition, `UPDATE`, `DELETE` and `TRUNCATE` revoked from the application role so the ledger is append-only; the worker keeps partitions 12 months ahead). Operations: `channel_warehouse.list/assign/unassign/reorder`, `channel_inventory_settings.get/update`, `inventory_adjustment_reason.list/create/update/delete`, `stock.list/get/create/update_settings/delete`, `inventory.adjust`, `inventory.bulk_set`, `stock_movement.list`; events `channel.warehouses_changed`, `channel.inventory_settings_updated`, `stock.updated` (coalesced to one per row per operation), `stock.deleted`, `stock.low`, `stock.negative`, `inventory.adjusted`. The `warehouse` operations now return `channels` and `stock_summary`, `warehouse.list` accepts `channel_id` and `has_stock_of_variant_id`, `warehouse.create` accepts `channel_ids[]` (needs `channels:write`), and the default delete blocker counts stock rows with a non-zero quantity (`{type: "stock"}`).
Differences from the sections above: `stock.get` takes the stock `id` only (use `stock.list` with the `variant_id` and `warehouse_id` filters for the pair); `inventory.adjust` and `inventory.bulk_set` write one audit entry and one `inventory.adjusted` event per call, and reject the whole call on the first invalid item unless `on_error` is `reject_failed_rows`; on hand never goes below zero, not even with `force`; `unit_cost` is stored per stock row as a weighted average to four decimals in the reporting currency (until F22 exists: the currency of the default channel; other currencies are `INVALID`); `batch_id` is the adjustment call id and is exposed as a plain uuid; the wizard hook `assignments.warehouses` assigns without emitting `channel.warehouses_changed`.
Stubs until the owning slice lands: `stock_movement.export` (F23), the `backordered` stock status and `quantity_backordered` (always 0, F10.7), releasing reservations when a warehouse is unassigned (BR-F10-10, F10.6), the `shipping_zone_id` warehouse filter, `readiness.warnings` and the BR-F10-07a warning (F17), `low_stock` badge counts in the navigation (F10.11). UI: *Inventory* (stock list), *Inventory → Stock movements*, an *Adjust stock* page (a page, not a modal, because the list framework has no custom toolbar action), *Settings → Inventory reasons*, and the *Inventory* tab on the channel detail (warehouse priority and settings); the warehouse detail *Channels* card shows through the `channels` field of the warehouse and has no screen of its own.

**Build status of F10.4 and F10.5 (as built):** migration 0056 adds `variant_channel_availability` (primary key `variant_id, channel_id`; `published_state` and `pending_state_since` carry the §8.12 debounce) and `availability_recompute` (the recompute queue, one row per `variant_id, channel_id`, written by upsert inside the business transaction that changed the stock, a channel assignment or a setting, and drained by the job `inventory.availability_recompute` every 5 s). Operations: `stock.grid` (`GET /stock/grid`, variants × warehouses, at most 24 warehouses, cells null where there is no stock row; batch edit uses `inventory.adjust` with `set_quantity`, at most 100 per call, so the dashboard sends one request per 100 cells), `inventory.availability` (`POST /inventory/availability`, up to 100 variants) and `inventory.explain_availability` (the explain tool; MCP-exposed through the registry). `stock.get` also returns `allocations` and `reservations` summaries for the row drawer. The storefront variant gets `availability` (§8.18 display modes) and `storefront_product.availability` returns it per variant.
Differences from the sections above: the grid is its own operation (`stock.grid`) rather than a mode of `stock.list`; with no destination the channel's `default_country` decides the fulfillable warehouses (open question 5 applied); BR-F10-19 is read as "service, digital and gift_card variants without shipping count as untracked unless they have stock rows".
Stubs until the owning slice lands: F17 `zones_covering` (every channel warehouse counts, `zones.source = 'stub'` in the explain output), the F11 bundle component contract (no bundles), reservations, allocations and preorder usage (`StockCommitments`, zero until F10.6–F10.8). The debounced events `variant.out_of_stock`, `variant.back_in_stock` and `variant.low_stock` and the `variant.availability_by_store` operation belong to F10.11 and F10.13; the materialised state and its debounce columns are already maintained.

**Build status of F10.6 (as built):** migration 0061 adds `stock_reservation` (with the 03 C-04 `reference_type`/`reference_id` columns; `checkout_id` and `checkout_line_id` nullable) and `stock_allocation` (used by F10.7; created here because the commitment port reads both). Neither table has foreign keys to `checkout`, `checkout_line`, `sales_order` or `order_line` yet: F15.1 and F18.1 add them when those tables exist. Operations `inventory.check_lines` (`POST /inventory/check-lines`, `inventory:read`), `inventory.reserve_checkout`, `inventory.refresh_reservations` and `inventory.release_checkout` (`checkouts:write`, one audit entry per mutation, resource type `checkout`); the sweeper is the job `inventory.reservation_sweep` (every minute, `FOR UPDATE SKIP LOCKED`, one environment scope per run, `stock.updated` with reason `reservation_expired` when a row's sellable crosses zero). Lock order everywhere: own reservation rows (by id) → `stock` rows (ascending id) → allocations; the atomic path (one guarded `UPDATE`) runs only when the checkout holds nothing yet and each line fits on its first stock row; everything else takes the locked path. `quantity_backordered` and the `backordered` status are now real (Σ of allocations and active reservations), and the availability engine ignores anyone's expired-but-unswept reservations (BR-F10-26). Unassigning a warehouse from a channel (BR-F10-10), deactivating a warehouse (BR-F10-04) and turning a reservation toggle off (BR-F10-12) release the affected reservations inline, in the same transaction.
Differences from the sections above: until F15 exists the checkout facts come in the input (`authenticated`, `has_email`, `destination`, `pickup_warehouse_id`); either reservation toggle turning off releases every reservation of the channel, because who owns a checkout is not known yet; refreshing keeps each row's own TTL (`expires_at - updated_at`); a re-sync does not emit `stock.updated` (reservations do not change on hand). Not built yet: preorder reservations (preorder lines are checked against the threshold but not held; F10.8) and the `checkout.expired`/`order.paid` safety-net consumers (F15/F18 events do not exist yet).

**Build status of F10.7 (as built):** operations `inventory.allocate_order` (`orders:write`), `inventory.allocate_lines` and `inventory.deallocate` (`orders:edit`), `inventory.hold_for_payment` (`orders:write`), `inventory.reallocate`, `inventory.deduct_for_fulfillment` and `inventory.restock` (`orders:fulfill`) and `inventory.allocations` (`inventory:read` + `orders:read`); events `stock.oversold` and `stock.backorder_covered`; every mutation writes one audit entry and its movements (`allocation`, `allocation_release`, `fulfillment`, `fulfillment_cancel`, `return_restock`). The ledger (`StockChangeSet`) now covers backorders on every positive on-hand movement (§8.5.4) and flags over-allocation on every negative one (§8.5.5), whatever the cause (adjustment, sync, stocktake, transfer). `allow_oversell` on a staff or API order needs `inventory:adjust` as well (BR-F10-32). A refused allocation or deduction changes nothing: the plan is made on locked rows before anything is written.
Differences from the sections above: until F18 exists the caller passes the order in the input (lines with what they still need, origin, destination, pickup warehouse); `allocation_strategy = prioritize_high_stock` with `prefer_single_warehouse_per_order` tries the warehouse with the most sellable units of the order's lines first; §8.5.5 compares on hand with the non-backordered allocations without subtracting safety stock (staff may allocate into safety stock, BR-F10-20, and those units are not missing); reservations of the checkout that do not convert are deleted with the conversion; a fully fulfilled allocation row is deleted (the ledger keeps the history). Stubs and gaps: no foreign keys to `sales_order`/`order_line` (F18.1); the F18 order events `oversold_items` and `backorder_covered` come from F18 consuming the two events; preorder allocations are created (kind `preorder`, PREORDER_LIMIT_REACHED for staff orders past the threshold) but their conversion is F10.8.

**Build status of F10.11 (as built):** events `variant.out_of_stock`, `variant.back_in_stock`, `variant.low_stock` (channel-scoped, subject the variant), `inventory.reconciliation.drift_detected` and `inventory.reconciliation.completed`; operation `inventory.reconcile` (`POST /inventory/reconcile`, `inventory:settings`); job `inventory.reconcile` (every 24 h). Each drain of the recompute job also publishes the crossings whose `pending_state_since` is older than the channel's `availability_event_debounce_seconds` (0 publishes on the next drain); a flap back inside the window clears the mark and publishes nothing (AC-F10-27, AC-F10-28).
Differences from the sections above: §8.19 reconciliation takes on hand from Σ `on_hand_delta` of the ledger, allocated from Σ stock allocations and reserved from Σ reservation rows (expired ones included until the sweeper removes them); on-hand drift sets the cache to the ledger value and the `correction` movement records it with `on_hand_after` and a zero delta (a delta would make the ledger disagree again), allocated drift is corrected by the movement's `allocated_delta`; the movement carries reference type `system` and no note (no user-facing literal). The job runs every 24 h from the worker clock rather than at 02:00 store time. Not built yet: `quantity_incoming` reconciliation (no source before transfers, F10.9), the `click_and_collect` scope events (the scope value exists; needs a published pickup quantity), `pending_notification_requests` (always 0 until F10.12) and the out of stock home card (the low stock, transfer and stocktake cards came with F25.10).

**Build status of F10.13 (as built):** operations `inventory.pickup_points` (`POST /inventory/pickup-points`, `inventory:read`), `inventory.fulfillable_warehouses` (`POST /inventory/fulfillable-warehouses`, `inventory:read`, output `{items, needs_stock}`) and the storefront `variant.availability_by_store` (`GET /variant/availability-by-store`, `variant_ids` comma-separated ≤ 50, cached 60 s with the channel tag). One availability computation (pickup purpose) serves every point: a `local_stock` point is available when its own sellable stock covers every line, an `all_warehouses` point when the channel can supply the cart; `ready_at` is `now + pickup_ready_minutes` when the point holds the stock, otherwise the slowest source's F17 `estimate_transfer_arrival` (sources in channel order) plus the preparation time, both aligned to the point's opening hours (exceptions win, holidays close; a point without published hours is not aligned). Sort: available first, then distance when `near` is given, then channel order. F17 `zones_covering` replaces the F10.4 stub (`zones.source = 'f17'`); a channel without zones still counts every channel warehouse.
Differences from the sections above: until F15 exists `inventory.pickup_points` takes `{channel_id, lines, checkout_id?, near?, locale?, at?}` (the checkout's own reservations are excluded when `checkout_id` is given; `at` fixes the clock for tests and simulations); `near` is `{latitude, longitude}` only, because postal-code lookup needs the F24 geocoder; `estimate_transfer_arrival` uses the v1 constant of 2 business days on the source calendar (F17 OQ).

**Build status of F10.9 (as built):** migration 0090 adds `stock_transfer` and `stock_transfer_line` (with standard columns, `cost_currency` beside the captured unit cost). Operations `stock_transfer.list/get/create/update/ship/receive/receive_all/close/cancel` (`inventory:read` / `inventory:transfer`) and the events `inventory.transfer.created/updated/shipped/received/closed/cancelled`; every quantity change goes through the ledger with `reference_type = transfer`. New error codes `SAME_WAREHOUSE`, `INACTIVE_WAREHOUSE`, `DUPLICATE_LINE`, `TRANSFER_INSUFFICIENT_STOCK` (409, `details.lines`), `RECEIVE_EXCEEDS_REMAINING`, `TRANSFER_PARTIALLY_RECEIVED` (409).
Differences from the sections above: the number comes from a counter local to F10 (`TR-{seq:5}`, max + 1 under an advisory lock) rather than F18's `order_number_sequence`, which F10 may not write; the list has no `variant_id` filter (its search finds the SKUs of the lines); lines carry the `name` of the variant; line unit costs are kept but not shown in the output. Stub until the owning slice lands: `stock_transfer.packing_slip` (F09 PDF rendering).
Dashboard (§12.7, §12.8): *Inventory → Transfers*. Create and edit are a dialog and the detail a sheet over the list, not pages (05 FE-48b); receiving, closing, shipping and cancelling are dialogs over the sheet. The stock list opens the same dialog from its header (*New transfer*) and from the bulk action *Transfer selected* (rows of one warehouse). A scan matches the SKU of a line. Differences: the carrier is free text (no F17 list), the detail shows the dates of each step without the person, the list has no *Lines* and *Created by* columns, and *Cancel* and *Export* are not bulk actions.

**Build status of F10.10 (as built):** migration 0091 adds `stocktake` and `stocktake_line` (line prefix `scl`, both with standard columns). Operations `stocktake.list/get/create/update/start/record_counts/request_recount/submit/reopen/preview_variances/complete/cancel` (`inventory:read`, `inventory:stocktake`, `inventory:stocktake_approve` as in §9.4) and the events `inventory.stocktake.created/started/submitted/completed/cancelled`. Completion follows §8.10: system quantity at count = snapshot + the non-stocktake movements between `snapshot_at` and the line's `counted_at`; variances post as `stocktake` movements with the reason `count_correction` in one batch, and `stock.last_counted_at` is set. New error codes `STOCKTAKE_SCOPE_CONFLICT` (409, `details.other_stocktake_id`), `STOCKTAKE_EMPTY`, `STOCKTAKE_TOO_LARGE`, `NOT_IN_SCOPE`, `NOTHING_COUNTED`, `PENDING_LINES` (409).
Differences from the sections above: the number comes from a counter local to F10 (`ST-{seq:5}`); `scope` supports `bin_prefixes`, `variant_ids`, `product_type_ids` and `only_with_movements_since` (category, brand and ABC selectors wait for their owners); counts find lines by variant id or SKU (barcode lookup waits for F07 GTIN search); `assigned_user_ids` is stored but not taken as input yet; `stocktake.get` returns every line (no line paging) with the `name` of its variant, and the public ids in `scope`. Stub until the owning slice lands: `stocktake.export_count_sheet` (F09/F23 files).
Dashboard (§12.9): *Inventory → Stocktakes*, one page per stocktake that shows the counting, the review or the result by its status. The stock list starts one from its header and from the bulk action *Start stocktake* (rows of one warehouse, a partial count of those products). Counts save by themselves 600 ms after the last change; without a connection they wait in memory and are sent again when it returns, submitting waits for them, and leaving the page asks first (closing the tab loses them). The scan field takes a SKU or a GTIN from a hardware scanner or the keyboard; a product outside the list is offered to be added. Differences: creating is one dialog instead of three steps, with the item count shown once the draft exists instead of a live estimate; no assigned counters and so no notices to them; no category, brand or ABC scope; no camera scanning; no note per line; no value of the differences; the review has *Count selected again* (`stocktake.request_recount`, then `stocktake.reopen`) instead of *Accept* and *Edit count* per line. The variance report is a CSV made in the browser from the loaded lines.

**Build status of F10.15 (as built):** operations `inventory.valuation_summary` (`inventory:read` + `products:read_cost`; per warehouse units, value = Σ max(on_hand, 0) × weighted-average cost, SKU count, `missing_cost_count`, and a total), `inventory.low_stock_report` (rows at or below the reorder point, plus backordered rows on request; days of cover from the last 28 days of `fulfillment` movements; ordered by days of cover), and the §9.11 composites `inventory.set_by_sku` (dry-run diff; applies through `inventory.bulk_set` in batches of 100; any unknown SKU turns the call into a dry run that lists it) and `inventory.move` (one-line transfer, shipped unless `ship_now = false`). `stock_transfer.cancel` and `stocktake.complete` are now annotated destructive. `inventory_explain_availability` is `inventory.explain_availability` from F10.4.
Differences from the sections above: rows without a unit cost count in `missing_cost_count` and add no value (the listing-cost fallback converted through F05 exchange rates waits for F22's reporting currency); valuation is current only (`as_of` is not taken).

**Build status of F10.14 (as built):** operation `inventory.sync_levels` (`inventory:sync`, destructive) and the event `inventory.synced`, following §8.15: `absolute` (connection default) compensates the platform order movements since `as_of` when `erp_handles_platform_orders` (default true) and skips items older than `stock.last_synced_at` (`STALE_SNAPSHOT`); `delta` adds the quantity. Each applied item is an `external_sync` movement with `integration_connection_id`, `batch_id` and `idempotency_key` (the `external_event_id`, else a hash of the item), so a repeat within 30 days is reported as `duplicate` and not applied; per-item outcomes are `applied`, `unchanged`, `duplicate`, `skipped` or `error` (`UNKNOWN_SKU`, `UNKNOWN_WAREHOUSE`). `inventory.adjust` and `inventory.bulk_set` refuse warehouses listed in `mastered_warehouse_ids` of an active connection without `allow_platform_adjustments` (`WAREHOUSE_EXTERNALLY_MANAGED`, 409). The connection settings schema is `InventorySyncSettingsSchema` (`settings.inventory` of an F24 connection); F10 reads it through the `InventoryConnections` port.
Differences from the sections above: the response lists every item's outcome rather than only `errors[]`; the per-connection rate limit (20 calls/s) is left to the gateway's general limits.

**Build status of F10.8 (as built):** preorder thresholds, preorder reservations and allocations came with F10.5–F10.6; F10.8 adds the §8.11 conversion. A variant leaves preorder when `is_preorder` is switched off or `preorder_end_at` passes (BR-F10-48); the scheduled job `inventory.preorder_convert` (every minute, cross-env reason `preorder_conversion_scan`) then deletes each preorder allocation and allocates the line again through the §8.5 allocator (`source = preorder_conversion`, staff sellable, oversell allowed), oldest order first (F18 `placed_at`, read through the `PreorderOrders` port). Units without stock become backordered and raise `stock.preorder_shortage` (`{variant_id, order_id, order_line_id, quantity}`); preorder reservations of the variant are deleted, availability is queued for recompute, and `inventory.preorder.converted` summarizes each batch of 500. `inventory.convert_preorders` (`inventory:adjust` + `orders:write`) runs the same now and is refused with `PREORDER_ACTIVE` (409) while the variant is still in preorder.
Differences from the sections above: F10 does not set `is_preorder = false` when `preorder_end_at` passes (that write belongs to F07, BR-F07-27); BR-F10-48 already treats the variant as out of preorder. `variant.end_preorder` is F07's operation to build; until then staff switch `is_preorder` off with `variant.update`, and the job converts within a minute.

**Build status of F10.12 (as built):** table `stock_notification_request` (§5.14, migration 0092; also keeps `consent_text_version`), the Storefront operations `stock_notification.subscribe` / `unsubscribe` / `list_mine`, the Admin operations `stock_notification_request.list` / `summary` / `create` / `cancel` / `dispatch_now`, and the events `inventory.stock_notification.requested` / `triggered` / `dispatched` / `cancelled`. Requests are refused with `ALREADY_AVAILABLE` while the variant is purchasable in the channel and with `NOTIFICATIONS_DISABLED` when the channel does not take them; a pending request for the same address is answered again (AC-F10-31); 5 requests per IP hash and hour, 50 per email and day (`RATE_LIMITED`). The scheduled job `inventory.stock_notification_dispatch` (every minute, cross-env reason `stock_notification_scan`) expires old requests and runs the §8.14 waves per (variant, channel) from the live availability engine, FIFO, `ceil((sellable + finite backorder headroom) × ratio)` capped by `stock_notification_max_batch`, one wave per cooldown; `dispatch_now` ignores the cooldown and answers `NOT_AVAILABLE` while the variant is not purchasable. F19 comes in through the `BackInStockSender` port (`F19BackInStockSender`): each request dispatches the transactional notification `stock.back_in_stock` once (its system templates exist in every environment; on/off, template and sender per channel in the notification settings), which F19's dispatch job sends. Queuing counts as accepted (`notified`); an invalid address fails the request, other errors retry up to 5 attempts. Consent of signed-in shoppers is recorded in F19 for topic `back_in_stock` (and channel-level when `marketing_opt_in`).

**F10.12 dashboard (as built):** *Catalog › Inventory › Notify-me requests* (a tab of Inventory, F25 §12.2; `/inventory/notify-me`, `inventory:read`) as §12.12 with a channel filter. **Summary** from `stock_notification_request.summary`: SKU, channel, pending requests, oldest request, *View requests* and, with `inventory:write_notifications`, *Notify now* (confirmation with the count; NOT_AVAILABLE is explained). **Requests** from `stock_notification_request.list` (only with `customers:read`; without it a notice says so): email or phone, channel, status, created, notified at, source; status filter, the variant from *View requests*, 50 per page with *Load more*; with `inventory:write_notifications` row selection and *Cancel* (confirmation, refusals counted). *Create request* (support): variant ID, channel, email, consent source (required: phone, email, in store). The summary shows the product's image and name, the variant, SKU, current state and sellable quantity; *Notify now* is offered only while the variant can be bought. Requests show product and variant, a link to the customer and to the message in the F19 log, and filter by status, channel, variant and creation date. *Create request* searches variants and takes email or SMS with an optional language. The warning banner follows `email_delivery`.
Differences from the sections above: guests' consent proof stays on the request (`consent_text_version`, `request_ip_hash`) because F19 records consent only for customers; with the notification off (or with `push`) requests stay `pending`.
**Privacy (as built):** the section `back_in_stock` of a data request (F14 §8.16, §8.17) exports the requests of a person, by customer and by email, and hard-deletes them when the person is erased; a deletion that is still in its grace period keeps them.

Parallelization: F10.1 → (F10.2 ∥ F10.3) → (F10.4 ∥ F10.5 ∥ F10.9 ∥ F10.10 ∥ F10.14) → F10.6 → F10.7 → (F10.8 ∥ F10.11 ∥ F10.13 ∥ F10.15) → F10.12.

---

## 17. Open questions

1. **NEW tables** `warehouse_translation`, `stocktake` (prefix `stc`), `stocktake_line`, `variant_channel_availability` must be added to the registry (F10 owner).
2. **F07 columns assumed:** `product_variant.is_preorder`, `preorder_end_at`, `preorder_global_threshold`, `track_inventory`; `variant_channel_listing.preorder_quantity_threshold`, `cost_amount`. Confirm names with F07.
3. **F18 contract (provided in F18 §5.2/§5.15):** `order_line.checkout_line_id` (reservation→allocation mapping when `allocate_on = payment`) and generic `order_number_sequence` kinds `stock_transfer`, `stocktake`; F05 `number_formats` still needs formats for these kinds (defaults `TR-{seq:5}`, `ST-{seq:5}` used until then).
4. Should apps be able to override allocation via a sync webhook (`inventory.allocate_order` extension point, e.g. distance-based sourcing)? Proposed for v2.
5. Should storefront availability be destination-specific by default for anonymous visitors (requires a country hint from the storefront) — current default uses `channel.default_country` when no destination is supplied. Confirm.
6. Purchase orders / supplier receiving: v1 uses adjustment reason `received`; confirm deferral.
7. Should `safety_stock` also apply to click & collect `local_stock` availability (store floor stock)? Current: yes (same `sellable` function).
8. Multi-currency valuation: v1 stores unit cost only in the reporting currency (F22 `analytics_settings.reporting_currency`); costs entered in other currencies are rejected. Confirm with F22.
9. Notify-me via `push` requires F19 push channel; v1 may restrict to email/SMS.
