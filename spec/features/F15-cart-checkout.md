| `checkout.delivery_options` (F17 contract name; was `delivery_methods`) | `id`, `locale?` | `{requires_shipping, needs_address, currency, options: F17 DeliveryOption[] + is_selected, free_shipping}` (available options only) | |
| `checkout.collection_points` | `id` | F10 `PickupPoint[]` (click & collect warehouses) | |
| `checkout.pickup_points_search` | `id`, `method_id`, `near`, `radius_km`, `limit` | F17 pickup points | METHOD_NOT_PICKUP |
| `checkout.set_delivery` (F17 contract name; was `delivery_method_update`) | `id`, `option_id` (`shm_…` method, `wh_…` collection point, `app:…` app method), `pickup_point_id?`, `phone?` | Checkout | SHIPPING_NOT_REQUIRED, OPTION_NO_LONGER_AVAILABLE, PICKUP_POINT_REQUIRED, PICKUP_POINT_INCOMPATIBLE, PHONE_REQUIRED (F17 codes) |
| `checkout.delivery_clear` (was `delivery_method_clear`) | `id` | Checkout | |
# F15 — Cart & Checkout

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **C-01, C-02, C-17, R-04, R-05, C-26**. Where they conflict with this doc, 03 wins.

> **Status:** Draft v0.1 · **Owner module:** F15 · **Layer:** 4 Transactions · **Normative references:** `01-conventions.md` (§6 pricing pipeline — F15 is its owner, §7 inventory contract, §9 events), `02-entity-registry.md`
> Tables owned (registry): `checkout`, `checkout_line`, `checkout_discount`, `checkout_delivery`, `checkout_gift_card`, `channel_checkout_settings`. No NEW tables.
> **Deviation from registry wording:** the registry lists `abandoned` as a `checkout.status` value. This spec models abandonment as a **flag** (`abandoned_at`) orthogonal to status, because an abandoned cart is still active (it can be resumed, recovered and completed). `status ∈ {active, completing, completed, expired}`.

---

## 1. Summary

### 1.1 Purpose

F15 owns the shopper's **cart and checkout** — one object (`checkout`, `chk_…`) that lives from the first "add to cart" until it becomes an order (F18) or expires — and the **canonical price-calculation pipeline** (01 §6.3) used by checkouts and reused by F18 for draft orders and order edits.

### 1.2 In scope

- Checkout lifecycle & state machine, multiple checkouts per customer, cart merge on login.
- Storefront operations: create, lines (add/update/remove, gift lines, bundles, add-ons, gift wrap), email, customer attach/detach, shipping & billing addresses with validation, delivery method (shipping method incl. external/app methods, click & collect warehouse, pickup point / parcel locker), promo codes, gift cards, store credit, loyalty redemption (delegated to F20 ops), customer note, gift message, B2B PO number, terms acceptance, metadata.
- Price recalculation pipeline (full pseudo-code), caching (`price_hash`, `prices_expire_at`), all totals fields.
- Checkout **problems** model and storefront reaction guide.
- Inventory reservation interplay with F10.
- Sync extension points: `checkout.calculate_taxes`, `checkout.filter_shipping_methods`, `checkout.filter_payment_methods`, `checkout.validate`, `pricing.price_override` (as registered in F04 §9.6).
- Completion algorithm (idempotent, locked), zero-total completion, automatic completion of paid checkouts.
- Express checkout (Apple Pay, Google Pay, PayPal) address/method callbacks.
- Abandonment detection, recovery tokens/URLs, recovery on any device.
- Expiry & cleanup jobs; rate limiting & bot-protection hooks.
- `channel_checkout_settings`.
- Admin API, Storefront API, MCP tools; dashboard (checkouts list, detail, actions, channel checkout settings).

### 1.3 Out of scope (v1)

| Item | Where |
|---|---|
| Payment sessions, transactions, gateways | F16 (F15 consumes payment summary & statuses) |
| Order creation internals, draft orders | F18 (F15 calls `order.create_from_checkout`; F18 reuses F15 pipeline) |
| Discount rules evaluation | F13 engine (F15 orchestrates) |
| Tax computation | F12 (F15 orchestrates, stores results) |
| Delivery method rates | F17 |
| Messages (recovery emails/SMS) | F19 journeys consume `checkout.abandoned` / `checkout.recovery_requested` |
| Saved carts / named carts ("save for later" lists) | Use F14 wishlists; multiple named carts are v2 |
| Delivery date/time slot booking | v2 (F17) |
| Quotes / B2B approval flows | v2 |
| Fractional quantities | 01 §5 (v1 integer units) |
| Subscriptions / recurring checkouts | v2 (F16 saved methods are the building block) |
| Hosted checkout page for merchants without their own checkout | **F30** (v1.1): a client of the operations in §9.2, unchanged; `channel_checkout_settings` apply to it. Recovery URLs may point at it (F30 §8.10, 03 C-26 g) |

---

## 2. Dependencies

### 2.1 Requires (internal service contracts called in-process)

| Module | Contract | Used for |
|---|---|---|
| F05 | `channel` (currency, default country, status, URL templates), `channel_country`, `country` address formats | Context, address validation, recovery URLs |
| F07 | `product_variant`, `variant_channel_listing` (price, availability for purchase), `product_channel_listing` (published/available_for_purchase_at), variant quantity limits | Line validation, base price |
| F10 | `inventory.check_lines`, `inventory.reserve_checkout`, `inventory.refresh_reservations`, `inventory.release_checkout`, `inventory.pickup_points`, `checkout.available_collection_points` resolver | Stock problems, reservations, click & collect |
| F11 | Bundle expansion (`bundle_component`, `bundle_choice_group`), add-on validation, `recommendation_event` attribution | Bundle parent/child lines |
| F12 | `price_lists.resolve_unit_price(variant, channel, customer_ctx, quantity)`, `tax.calculate(document)` (flat rates or `checkout.calculate_taxes` app), `channel_tax_config` | Steps 1 and 6 |
| F13 | `evaluate_items_and_order(ctx)`, `evaluate_shipping(ctx, r1, shipping_price)`, `apply_tenders(ctx, total)`, `validate_code(raw, ctx)`, `reserve(checkout, result)`, `release(checkout, reason)`, `commit_discounts(checkout, order, result, tenders)`, `validate_gift_card_line(line)`, gift card lookup | Steps 2–5, 8; codes; tenders |
| F14 | `customer.resolve_pricing_context`, `customer.resolve_for_order`, address book, `customer_account_settings` | Customer context, guest profiles, address saving |
| F16 | `payment.checkout_summary(checkout_id)` → `{authorized, charged, pending, statuses, transactions[]}`, `payment.available_methods(checkout)`, `payment.transactions_reassign_to_order`, `payment.release_checkout_funds` | Payment sufficiency, method listing, completion |
| F17 | `shipping.list_methods_for_checkout(ctx)` (incl. `shipping.list_methods_for_checkout` sync ext.), `shipping.quote(method, ctx)`, pickup point search | Step 5, delivery options |
| F18 | `order.create_from_checkout(snapshot)` (in caller's transaction; calls F10 allocation), `channel_order_settings` | Completion |
| F20 | `loyalty.checkout_quote`, `loyalty.checkout_hold/release`, `loyalty.checkout_requote`, `loyalty.checkout_commit`, `loyalty.early_access_check`; storefront ops `checkout.loyalty_*` (defined by F20) | Loyalty redemption as discount |
| F04 | Outbox, webhooks, sync extension registry, idempotency, rate limiting, bot-protection (captcha) provider config | |
| F19 | `visitor` (attribution), consumes abandonment/recovery events | |

### 2.2 Consumed by

| Module | Uses |
|---|---|
| F16 | `checkout` as payment target (amount due, currency, status), completion trigger after async payments |
| F18 | Pricing pipeline (draft orders, edits), completion snapshot, `checkout_id` on orders |
| F19 | `checkout.*` events (abandoned-cart journeys), recovery URL, line snapshots for templates |
| F10 | Reservation ownership (`stock_reservation.checkout_line_id`) |
| F11 | Cart-based recommendations (`checkout` lines), upsell placements |
| F14 | Wishlist "move to cart" (`checkout.lines_add`) |
| F22 | Funnel analytics, abandoned value |

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Checkout** | Cart + checkout state for one channel & currency. Created anonymously, attachable to a customer. |
| **Line** | A variant × quantity in a checkout. Kinds: `standard`, `gift` (reward from promotion, price 0 via discount), `gift_wrap` (add-on service line), `bundle_parent`, `bundle_component` (children of a bundle, F11), `custom` (admin/app line with price override). |
| **Pricing pipeline** | Deterministic function (01 §6.3) from a checkout snapshot to prices, discounts, delivery price, taxes, totals, tenders and amount due. |
| **Price hash** | SHA-256 of the canonical pipeline input + external config versions; equal hash ⇒ outputs reusable. |
| **Prices expire at** | Timestamp after which cached prices must be recomputed lazily on next read/mutation (default 60 min). |
| **Problem** | Machine-readable issue (`code`, `severity`, refs) explaining why the checkout cannot be completed yet or what changed. |
| **Tender** | Gift card / store credit amount applied against the total (does not reduce tax base). |
| **Amount due** | `total_gross − tenders` — what must be covered by payment transactions (F16). |
| **Completion** | Conversion of a checkout into an order (F18). Idempotent. |
| **Abandoned** | Active checkout with lines and a reachable identity (email/customer) inactive longer than the channel threshold. Flag, not a status. |
| **Recovery token** | Signed, expiring token embedded in recovery URLs; restores the cart on any device. |
| **Express checkout** | Wallet-driven checkout (Apple Pay, Google Pay, PayPal) where address and delivery are selected inside the wallet sheet via callbacks. |
| **Persistent cart** | The most recently active `active` checkout of a customer in a channel; returned on login on any device. |

---

## 4. User stories

### 4.1 Shopper
- US-F15-01 I add products to my cart without an account; my cart survives page reloads and comes back if I sign in on another device.
- US-F15-02 I see accurate totals (items, discounts, delivery, taxes) and clear messages when something changes (price, stock, delivery).
- US-F15-03 I enter my address once; invalid postal codes are flagged immediately in my country's format.
- US-F15-04 I choose courier delivery, collection from a store, or a parcel locker near me.
- US-F15-05 I apply a promo code, a gift card and my loyalty points; my store credit is used automatically if I opt in.
- US-F15-06 I add a gift message and gift wrap; as a business I enter a PO number.
- US-F15-07 I pay with Apple Pay directly from the product page; shipping options update as I change the address in the Apple Pay sheet.
- US-F15-08 I receive a "you left something in your cart" email and the link restores the cart on my phone.
- US-F15-09 I pay with BLIK / bank redirect; even if I close the browser after paying, my order is created.

### 4.2 Merchant admin / support
- US-F15-20 I configure per channel: guest checkout allowed, phone required, terms required, abandonment threshold, cart lifetime, auto-completion of paid checkouts, captcha.
- US-F15-21 I see active and abandoned checkouts with value, email, last activity, whether recovery was sent and whether they were recovered.
- US-F15-22 I open a checkout and see lines, totals breakdown, applied discounts, problems, payment attempts and events.
- US-F15-23 I send a recovery email manually or convert a checkout into a draft order to finish a phone order.

### 4.3 Developer
- US-F15-30 I call one `checkout.get` and receive totals, problems, available delivery & payment methods, so my UI is driven by the API.
- US-F15-31 I plug a tax app (`checkout.calculate_taxes`), a shipping-method filter and a custom validation hook (`checkout.validate`).
- US-F15-32 I complete checkouts idempotently; retries never create duplicate orders.

### 4.4 Marketer
- US-F15-40 Abandoned-cart journeys trigger once per abandonment, stop when the cart is completed, and recovered revenue is attributed.

### 4.5 AI agent via MCP
- US-F15-50 "List high-value abandoned carts from yesterday in channel PL and send recovery to those with consent" — `checkout_list` + `checkout_send_recovery` (F19 checks consent).
- US-F15-51 "Why can't checkout chk_… be completed?" — `checkout_get` returns `problems[]` with explanations.

---

## 5. Data model

Standard columns per 01 §4 ("＋ standard columns"). All tables environment-scoped.

### 5.1 `checkout` (`chk`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | `metadata` public (storefront writable, ≤ 20 keys), `private_metadata` admin/app |
| `status` | text | N | 'active' | enum(active\|completing\|completed\|expired) | §7.1 |
| `channel_id` | uuid | N | | FK → `channel.id` | Immutable |
| `currency` | char(3) | N | | = channel currency at creation; FK → currency | Immutable |
| `origin` | text | N | 'storefront' | enum(storefront\|admin\|api\|app\|express\|reorder\|recovery_copy\|wishlist\|merge) | Creation path |
| `customer_id` | uuid | Y | | FK → `customer.id` ON DELETE SET NULL | Attached account |
| `email` | citext | Y | | normalized (F14 §8.1) | Contact email |
| `email_captured_at` | timestamptz | Y | | | First time an email was set (drives `checkout.email_captured`) |
| `phone` | text | Y | | E.164 | Contact phone (falls back to billing phone) |
| `locale` | text | Y | | ∈ `channel_locale` | Language for messages & translated names |
| `shipping_address` | jsonb | Y | | Address VO (01 §5.1) + `is_partial` | Snapshot |
| `billing_address` | jsonb | Y | | Address VO | Snapshot |
| `billing_same_as_shipping` | boolean | N | false | | Storefront convenience; when true billing is kept equal to shipping on every shipping update |
| `save_shipping_address` | boolean | N | true | | Save to address book on completion (customer only) |
| `save_billing_address` | boolean | N | true | | |
| `requires_shipping` | boolean | N | false | | Cache: any line with `is_shipping_required` |
| `total_weight_grams` | numeric(12,3) | N | 0 | | Cache |
| `line_count` | integer | N | 0 | ≤ 500 (01 §15) | Cache |
| `quantity_total` | integer | N | 0 | | Cache |
| `customer_note` | text | Y | | ≤ 2 000 | Note for the merchant |
| `gift_message` | text | Y | | ≤ `gift_message_max_length` (default 500); plain text | Printed on packing slip |
| `is_gift_wrapped` | boolean | N | false | | Cache: has `gift_wrap` line |
| `purchase_order_number` | text | Y | | ≤ 64; `[A-Za-z0-9 _/.-]` | B2B PO number |
| `terms_accepted_at` | timestamptz | Y | | | |
| `terms_version` | text | Y | | ≤ 64 | Version of terms accepted (from settings) |
| `promo_codes` | jsonb | N | '[]' | schema §5.1.1; ≤ `max_promo_codes` | Attached voucher codes and their state (F13 §8.8.3) |
| `store_credit_requested` | boolean | N | false | | Shopper opted to use store credit |
| `store_credit_requested_amount` | numeric(19,4) | Y | | ≥ 0; NULL = as much as possible | |
| `declined_gift_rule_ids` | uuid[] | N | '{}' | | Gift rewards declined by shopper (F13 ctx) |
| `selected_gift_variants` | jsonb | N | '{}' | `{ "prr_…": "var_…" }` | Shopper's gift choices (F13 ctx) |
| — **Totals (all amounts in `currency`, numeric(19,4), N, default 0)** — | | | | | |
| `subtotal_undiscounted_net_amount` | numeric(19,4) | N | 0 | | Σ lines at base price (step 1), net |
| `subtotal_undiscounted_gross_amount` | numeric(19,4) | N | 0 | | idem gross |
| `subtotal_net_amount` | numeric(19,4) | N | 0 | | Σ line totals after steps 2–4, net |
| `subtotal_gross_amount` | numeric(19,4) | N | 0 | | idem gross |
| `line_discount_amount` | numeric(19,4) | N | 0 | | Σ catalogue + line-offer discounts (entered basis) |
| `order_discount_amount` | numeric(19,4) | N | 0 | | Σ order-level discounts incl. vouchers & loyalty (entered basis) |
| `shipping_undiscounted_net_amount` | numeric(19,4) | N | 0 | | F17 quote, net |
| `shipping_undiscounted_gross_amount` | numeric(19,4) | N | 0 | | |
| `shipping_discount_amount` | numeric(19,4) | N | 0 | | Step 5 discount (entered basis) |
| `shipping_net_amount` | numeric(19,4) | N | 0 | | After discount |
| `shipping_gross_amount` | numeric(19,4) | N | 0 | | |
| `shipping_tax_amount` | numeric(19,4) | N | 0 | | |
| `shipping_tax_rate` | numeric(7,4) | N | 0 | percent | |
| `discount_total_amount` | numeric(19,4) | N | 0 | | line + order + shipping discounts (entered basis) |
| `tax_total_amount` | numeric(19,4) | N | 0 | | Σ line taxes + shipping tax |
| `total_net_amount` | numeric(19,4) | N | 0 | | subtotal_net + shipping_net |
| `total_gross_amount` | numeric(19,4) | N | 0 | | subtotal_gross + shipping_gross |
| `undiscounted_total_net_amount` | numeric(19,4) | N | 0 | | |
| `undiscounted_total_gross_amount` | numeric(19,4) | N | 0 | | |
| `gift_card_applied_amount` | numeric(19,4) | N | 0 | | Σ gift card tenders |
| `store_credit_applied_amount` | numeric(19,4) | N | 0 | | |
| `amount_due_amount` | numeric(19,4) | N | 0 | ≥ 0 | total_gross − tenders (to be paid via F16) |
| `authorized_amount` | numeric(19,4) | N | 0 | | Cache from F16: Σ `payment_transaction.authorized_amount` |
| `charged_amount` | numeric(19,4) | N | 0 | | Cache from F16: Σ `charged_amount` |
| `authorize_status` | text | N | 'none' | enum(none\|partial\|full) | F16 §8 algorithm vs `amount_due_amount` |
| `charge_status` | text | N | 'none' | enum(none\|partial\|full\|overcharged) | idem |
| — **Pricing cache** — | | | | | |
| `price_hash` | text | Y | | sha256 hex | Input hash of last calculation (§8.2) |
| `prices_calculated_at` | timestamptz | Y | | | |
| `prices_expire_at` | timestamptz | Y | | | Lazy refresh deadline |
| `pricing_version` | integer | N | 0 | | Incremented on every recalculation that changes outputs |
| `tax_status` | text | N | 'not_calculated' | enum(not_calculated\|calculated\|estimated\|error) | `estimated` = default-country estimate before address; `error` = tax app failure |
| `tax_error` | jsonb | Y | | `{ code, message, app_id?, at }` | |
| `tax_exemption_id` | uuid | Y | | FK → `tax_exemption.id` (F12) | Exemption applied in last calculation |
| `problems` | jsonb | N | '[]' | §8.6 | Cached problem list from last calculation/validation |
| `has_blocking_problems` | boolean | N | false | | Cache |
| — **Activity / abandonment / recovery** — | | | | | |
| `last_activity_at` | timestamptz | N | now() | | Last storefront mutation or `checkout.touch` |
| `abandoned_at` | timestamptz | Y | | | Set when `checkout.abandoned` emitted; cleared on reactivation |
| `abandoned_count` | smallint | N | 0 | ≤ 10 | Number of abandonment episodes emitted |
| `last_abandoned_at` | timestamptz | Y | | | Start of the most recent episode (kept after reactivation; cooldown basis) |
| `reactivated_at` | timestamptz | Y | | | |
| `recovery_token` | text | Y | | 22 chars base62 random | Nonce embedded in signed recovery tokens; rotating it revokes outstanding links |
| `recovery_sent_count` | smallint | N | 0 | | Incremented by F19 `message.sent` for recovery templates and by staff sends |
| `last_recovery_sent_at` | timestamptz | Y | | | |
| `recovered_at` | timestamptz | Y | | | First recovery-link use |
| `recovery_source` | text | Y | | enum(email\|sms\|push\|staff_link\|other) | From the token's `src` claim |
| `recovered_from_checkout_id` | uuid | Y | | FK → `checkout.id` ON DELETE SET NULL | For privacy-preserving copies (§8.11) |
| `merged_into_checkout_id` | uuid | Y | | FK → `checkout.id` ON DELETE SET NULL | Set when expired by cart merge |
| `expires_at` | timestamptz | N | | | Inactivity expiry (§8.12), recomputed on activity |
| — **Completion** — | | | | | |
| `completing_started_at` | timestamptz | Y | | | Lock timestamp |
| `completion_attempt_id` | uuid | Y | | | Lock owner token |
| `completion_attempts` | smallint | N | 0 | | |
| `last_completion_error` | jsonb | Y | | `{ code, message, at, problems? }` | |
| `auto_complete_at` | timestamptz | Y | | | Scheduled automatic completion (§8.9) |
| `completed_at` | timestamptz | Y | | | |
| `order_id` | uuid | Y | | FK → `sales_order.id`; UNIQUE when not null | Resulting order |
| — **Attribution & risk** — | | | | | |
| `visitor_id` | uuid | Y | | FK → `visitor.id` (F19) ON DELETE SET NULL | Anonymous identity |
| `attribution` | jsonb | N | '{}' | ≤ 4 KB: `utm_source, utm_medium, utm_campaign, utm_term, utm_content, referrer, landing_url, gclid, fbclid, affiliate_id` | Storefront-provided |
| `tracking_consent` | jsonb | Y | | `{ analytics: bool, marketing: bool, captured_at }` | 03 C-02: shopper consent for server-side analytics/ads forwarding; snapshotted to `sales_order.tracking_consent` (F22) |
| `ip_address` | inet | Y | | | Last storefront IP (purged after 90 days) |
| `user_agent` | text | Y | | ≤ 512 | |
| `captcha_verified_at` | timestamptz | Y | | | Last successful captcha |
| `failed_payment_attempts` | smallint | N | 0 | | From F16 failure events (risk-based captcha) |
| `deleted_at` | timestamptz | Y | | | Hard purge happens later (§8.12); soft marker for admin delete |

#### 5.1.1 `promo_codes` JSON

```json
[
  { "code": "WELCOME10", "voucher_code_id": "vcc_…", "voucher_id": "vch_…", "status": "applied",
    "error_code": null, "message": null, "hint_id": null, "attached_at": "2026-12-02T10:01:00Z", "discount_amount": "25.00" },
  { "code": "FREESHIP", "voucher_code_id": "vcc_…", "voucher_id": "vch_…", "status": "inactive",
    "error_code": "VOUCHER_SHIPPING_PENDING", "message": "Free delivery will apply once you choose a delivery method.",
    "hint_id": "hint_3a1", "attached_at": "2026-12-02T10:03:00Z", "discount_amount": "0.00" }
]
```
`status ∈ {applied, inactive}`; order = attach order (F13 ctx `voucher_codes`). Rejected codes are never stored.

**Indexes**
- `ix_checkout_customer (environment_id, customer_id, channel_id, status, last_activity_at DESC)`.
- `ix_checkout_email (environment_id, email, status)`.
- `ix_checkout_status_activity (environment_id, status, last_activity_at)` — abandonment & expiry jobs.
- `ix_checkout_abandoned (environment_id, channel_id, abandoned_at DESC) WHERE abandoned_at IS NOT NULL`.
- `ix_checkout_expires (environment_id, expires_at) WHERE status = 'active'`.
- `ix_checkout_completing (environment_id, completing_started_at) WHERE status = 'completing'`.
- `ix_checkout_auto_complete (auto_complete_at) WHERE auto_complete_at IS NOT NULL AND status = 'active'`.
- `ux_checkout_order (environment_id, order_id) WHERE order_id IS NOT NULL`.
- `ix_checkout_total (environment_id, channel_id, total_gross_amount)` for value filters.

### 5.2 `checkout_line` (`chl`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | `metadata` = line properties (e.g. engraving text, gift-card recipient per F13 §8.11.5); ≤ 4 KB |
| `checkout_id` | uuid | N | | FK → `checkout.id` ON DELETE CASCADE | |
| `variant_id` | uuid | Y | | FK → `product_variant.id` ON DELETE SET NULL | NULL only after variant hard-delete (problem `VARIANT_DELETED`) |
| `product_id` | uuid | Y | | FK → `product.id` ON DELETE SET NULL | Denormalized for filters/events |
| `line_kind` | text | N | 'standard' | enum(standard\|gift\|gift_wrap\|bundle_parent\|bundle_component\|custom) | |
| `is_gift` | boolean | N | false | = (line_kind = gift) | Registry field; reward line created by F13 result |
| `gift_promotion_rule_id` | uuid | Y | | FK → `promotion_rule.id`; a gift line has exactly one of `gift_promotion_rule_id`, `gift_voucher_id` | Source rule of the gift |
| `gift_voucher_id` | uuid | Y | | FK → `voucher.id`; set for the gift of a `free_gift` voucher (F13 §8.8) | Source voucher of the gift |
| `bundle_parent_line_id` | uuid | Y | | FK → `checkout_line.id` ON DELETE CASCADE; required iff line_kind = bundle_component | |
| `bundle_component_ref` | jsonb | Y | | `{ bundle_component_id?, bundle_choice_group_id?, allocation_weight }` | F11 component reference & discount allocation weight |
| `quantity` | integer | N | | 1 ≤ q ≤ min(variant max per checkout, settings.max_quantity_per_line) | For components: parent qty × component qty |
| `sort_index` | integer | N | 0 | | Display & deterministic ordering |
| `added_from` | text | N | 'storefront' | enum(storefront\|recommendation\|wishlist\|reorder\|admin\|upsell\|recovery\|express\|app\|merge) | Attribution |
| `recommendation_placement_id` | uuid | Y | | FK → `recommendation_placement.id` (F11) | |
| `price_override_amount` | numeric(19,4) | Y | | ≥ 0; entered basis | Custom unit price (admin/app with `checkouts:write`) |
| `price_override_reason` | text | Y | | ≤ 255; required with override | |
| `price_override_by_type` / `price_override_by_id` | actor_ref | Y | | | |
| `price_source` | text | N | 'listing' | enum(listing\|price_list\|override\|app_override) | Step-1 source |
| `price_list_id` | uuid | Y | | FK → `price_list.id` | When price_source = price_list |
| `base_unit_price_amount` | numeric(19,4) | N | 0 | | Step 1 (entered basis) |
| `compare_at_unit_price_amount` | numeric(19,4) | Y | | | Display only (F07 listing) |
| `catalogue_unit_price_amount` | numeric(19,4) | N | 0 | | After step 2 |
| `prior_unit_price_amount` | numeric(19,4) | Y | | | Effective unit price last acknowledged by the shopper (set at add, updated on acknowledge) — basis for `PRICE_CHANGED` |
| `undiscounted_unit_price_net_amount` | numeric(19,4) | N | 0 | | Base price, net |
| `undiscounted_unit_price_gross_amount` | numeric(19,4) | N | 0 | | Base price, gross |
| `unit_price_net_amount` | numeric(19,4) | N | 0 | | `total_net / quantity` rounded (display; totals authoritative) |
| `unit_price_gross_amount` | numeric(19,4) | N | 0 | | |
| `undiscounted_total_net_amount` | numeric(19,4) | N | 0 | | |
| `undiscounted_total_gross_amount` | numeric(19,4) | N | 0 | | |
| `line_discount_amount` | numeric(19,4) | N | 0 | | Catalogue + line offers (entered basis) |
| `order_discount_allocated_amount` | numeric(19,4) | N | 0 | | Allocation of order-level discounts (01 §6.1) |
| `total_net_amount` | numeric(19,4) | N | 0 | | |
| `total_gross_amount` | numeric(19,4) | N | 0 | | |
| `tax_amount` | numeric(19,4) | N | 0 | | |
| `tax_rate` | numeric(7,4) | N | 0 | percent | |
| `tax_class_id` | uuid | Y | | FK → `tax_class.id` | Effective class (product ?? type) |
| `is_shipping_required` | boolean | N | true | | Snapshot from product type |
| `unit_weight_grams` | numeric(12,3) | Y | | | Snapshot |
| `product_name` | text | Y | | ≤ 512 | Snapshot in checkout locale (refreshed on recalculation; used by F19 templates) |
| `variant_name` | text | Y | | ≤ 512 | |
| `sku` | text | Y | | | |
| `thumbnail_asset_id` | uuid | Y | | FK → `asset.id` ON DELETE SET NULL | |
| `added_at` | timestamptz | N | now() | | |

**Indexes**: `ix_checkout_line_checkout (environment_id, checkout_id, sort_index)`; `ix_checkout_line_variant (environment_id, variant_id)` (re-pricing on price change / availability); `ux_checkout_gift_line UNIQUE (environment_id, checkout_id, gift_promotion_rule_id, variant_id) WHERE is_gift AND gift_promotion_rule_id IS NOT NULL`; `ux_checkout_voucher_gift_line UNIQUE (environment_id, checkout_id, gift_voucher_id, variant_id) WHERE is_gift AND gift_voucher_id IS NOT NULL`.

**Line identity (merge key)** for `lines_add`: same `variant_id`, same `line_kind = standard`, equal `metadata` (canonical JSON), no price override, no bundle parent ⇒ quantities are summed unless `force_new_line = true`.

### 5.3 `checkout_discount`

One row per AppliedDiscount (F13 §8.1.3), replaced atomically on every recalculation that changes outputs.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | | |
| `checkout_id` | uuid | N | | FK → `checkout.id` ON DELETE CASCADE | |
| `engine_ref` | text | N | | `ad_<n>` from F13 result | Stable within a calculation |
| `sort` | smallint | N | | | Application order |
| `scope` | text | N | | enum(line\|order\|shipping) | |
| `line_id` | uuid | Y | | FK → `checkout_line.id` ON DELETE CASCADE; required iff scope = line | |
| `source` | text | N | | enum(promotion\|voucher\|bundle_offer\|loyalty\|manual\|price_list) | |
| `source_id` | uuid | Y | | prm/vch/lrd/prl id | |
| `promotion_rule_id` | uuid | Y | | FK → `promotion_rule.id` | |
| `voucher_code` | text | Y | | | |
| `voucher_code_id` | uuid | Y | | FK → `voucher_code.id` | |
| `discount_class` | text | Y | | enum(catalogue\|line\|order\|shipping) | |
| `promotion_type` | text | Y | | F13 promotion.type | |
| `name` | text | N | | ≤ 255 | Localized at checkout locale |
| `reason` | text | Y | | ≤ 500 | |
| `value_type` | text | N | | enum(fixed\|percentage\|fixed_price) | |
| `value` | numeric(19,4) | N | | | |
| `amount` | numeric(19,4) | N | | ≥ 0 | |
| `currency` | char(3) | N | | = checkout.currency | |
| `allocations` | jsonb | N | '[]' | `[{line_id, amount}]` Σ = amount | |
| `quantity_affected` | integer | Y | | | |
| `application_count` | integer | Y | | | |
| `is_gift_reward` | boolean | N | false | | |
| `unit_amounts` | jsonb | Y | | `[{line_id, units, unit_discount}]` | |
| `created_at` | timestamptz | N | now() | | |

Index: `ix_checkout_discount (environment_id, checkout_id, sort)`.

### 5.4 `checkout_delivery`

1:1 with checkout when a delivery method is selected (row deleted when cleared).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `checkout_id` | uuid | N | | PK; FK → `checkout.id` ON DELETE CASCADE | |
| `environment_id` | uuid | N | | | |
| `kind` | text | N | | enum(shipping\|click_and_collect\|pickup_point) | |
| `shipping_method_id` | uuid | Y | | FK → `shipping_method.id`; required iff kind ∈ (shipping, pickup_point) and not external | Internal method |
| `external_method_id` | text | Y | | ≤ 255 | App-provided method id (`shipping.list_methods_for_checkout`) |
| `external_app_id` | uuid | Y | | FK → `app.id` | Provider app |
| `pickup_warehouse_id` | uuid | Y | | FK → `warehouse.id`; required iff click_and_collect | |
| `pickup_point_id` | uuid | Y | | FK → `pickup_point.id` (F17) ON DELETE SET NULL | Parcel locker |
| `pickup_point_snapshot` | jsonb | Y | | `{ provider, external_id, name, address (VO), opening_hours, type: locker\|pudo\|post_office, lat, lng }`; required iff pickup_point | Immutable snapshot (provider data changes) |
| `method_name` | text | N | | ≤ 255 | Snapshot (localized) |
| `method_description` | text | Y | | ≤ 1 000 | |
| `carrier_key` | text | Y | | e.g. `inpost`, `dpd` | |
| `carrier_service` | text | Y | | ≤ 128 | |
| `quoted_price_amount` | numeric(19,4) | N | 0 | entered basis | Undiscounted price from F17 at last quote |
| `currency` | char(3) | N | | | |
| `tax_class_id` | uuid | Y | | FK → `tax_class.id` | |
| `min_delivery_days` | smallint | Y | | | |
| `max_delivery_days` | smallint | Y | | | |
| `estimated_delivery_from` | date | Y | | | F17 estimate |
| `estimated_delivery_to` | date | Y | | | |
| `external_metadata` | jsonb | N | '{}' | ≤ 4 KB | App method payload (passed to F18/F17) |
| `quoted_at` | timestamptz | N | now() | | |
| `is_valid` | boolean | N | true | | Last validation result |
| `invalid_reason` | text | Y | | enum(method_unavailable\|address_changed\|weight_exceeded\|value_out_of_range\|external_unavailable\|warehouse_cannot_fulfill\|pickup_point_unavailable\|filtered_by_app\|channel_mismatch) | |
| `selected_at` | timestamptz | N | now() | | |
| `updated_at` | timestamptz | N | now() | | |

Check: exactly one of (`shipping_method_id`, `external_method_id`) when kind = shipping; `pickup_warehouse_id` when click_and_collect; `pickup_point_snapshot` + (`shipping_method_id` or `external_method_id`) when pickup_point.

As built (F15.6, F17 open question 1): the row also keeps the F17 option it came from — `delivery_type` (F17 `DeliveryOption.type`), `option_id` (`shm_…`, `wh_…`, `app:<app>:<method>`), `phone` (BR-F17-18) and `snapshot` (the full F17 `DeliverySnapshot`, jsonb, handed to F18 at completion: quote reference and expiry, original price, estimate, ready time). `external_method_id`/`external_app_id`/`pickup_point_id` are text (F17 ids, no FK: the selection is re-validated through F17 on every recalculation and outlives a deleted method); `shipping_method_id` and `pickup_warehouse_id` are plain uuids for the same reason. `method_description` is the F17 rich-text JSON. For click & collect `pickup_point_snapshot` holds the F10 pickup warehouse (address, hours), the tax address fallback of BR-F12-43. `invalid_reason` is the F17 reason code. `min_delivery_days`/`max_delivery_days` are not stored (the snapshot's estimate has them).

### 5.5 `checkout_gift_card`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `checkout_id` | uuid | N | | PK part; FK → `checkout.id` ON DELETE CASCADE | |
| `gift_card_id` | uuid | N | | PK part; FK → `gift_card.id` ON DELETE CASCADE | |
| `sort` | smallint | N | | | Attach order (tender order, BR-F13-36) |
| `last4` | text | N | | 4 chars | Display |
| `status` | text | N | 'applied' | enum(applied\|inactive) | |
| `inactive_reason` | text | Y | | enum(expired\|deactivated\|zero_balance\|currency_mismatch\|channel_not_allowed\|cannot_pay_for_gift_card\|not_needed) | |
| `applied_amount` | numeric(19,4) | N | 0 | | Last calculation |
| `balance_snapshot_amount` | numeric(19,4) | N | 0 | | Balance at last calculation (display) |
| `attached_at` | timestamptz | N | now() | | |

Max 5 gift cards per checkout (`max_gift_cards`).

### 5.6 `channel_checkout_settings`

1:1 channel (row created with channel by F05 hook; defaults below).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `channel_id` | uuid | N | | PK; FK → `channel.id` ON DELETE CASCADE | |
| `environment_id` | uuid | N | | | |
| **Access** | | | | | |
| `allow_guest_checkout` | boolean | N | true | | false ⇒ completion requires `customer_id` (`LOGIN_REQUIRED`) |
| `block_disabled_customer_emails` | boolean | N | false | | Guest checkout with email of a disabled customer → problem `CUSTOMER_DISABLED` |
| `cart_merge_strategy` | text | N | 'merge' | enum(merge\|keep_both) | On customer attach (§8.10) |
| `prefill_addresses_from_account` | boolean | N | true | | Default addresses on attach |
| `use_account_email` | boolean | N | true | | On attach, checkout email := customer email |
| **Fields** | | | | | |
| `require_phone` | text | N | 'optional' | enum(hidden\|optional\|required) | Applies to shipping address phone (or contact phone for digital) |
| `company_field` | text | N | 'optional' | enum(hidden\|optional\|required) | |
| `vat_id_field` | text | N | 'optional' | enum(hidden\|optional\|required_for_company) | |
| `require_billing_address` | text | N | 'always' | enum(always\|when_payment_requires\|never) | `when_payment_requires` = F16 method flag `requires_billing_address` |
| `address_validation_mode` | text | N | 'strict' | enum(strict\|lenient\|external) | strict = format rules block; lenient = warnings; external = F24 address-validation connector (fail-open to strict) |
| `customer_note_enabled` | boolean | N | true | | |
| `gift_message_enabled` | boolean | N | false | | |
| `gift_message_max_length` | smallint | N | 500 | 50–1 000 | |
| `gift_wrap_enabled` | boolean | N | false | | |
| `gift_wrap_variant_id` | uuid | Y | | FK → `product_variant.id`; required iff gift_wrap_enabled; product kind `service` and listed in channel | Priced via normal pipeline |
| `po_number_mode` | text | N | 'hidden' | enum(hidden\|optional\|required\|required_for_groups) | |
| `po_number_group_ids` | uuid[] | N | '{}' | FK → `customer_group.id` | For `required_for_groups` |
| `terms_mode` | text | N | 'none' | enum(none\|implicit\|checkbox_required) | |
| `terms_url` | text | Y | | https | |
| `terms_version` | text | Y | | ≤ 64 | Bump to require re-acceptance |
| **Limits** | | | | | |
| `max_lines` | smallint | N | 500 | 1–500 | |
| `max_quantity_per_line` | integer | Y | 999 | 1–100 000 | Per-channel checkout line limit; NULL = no limit beyond the platform maximum 100 000. Variant limits (F07) are stricter. Edited on the Orders & fulfillment overview (F18 §12.9a) |
| `max_promo_codes` | smallint | N | 1 | 0–5 | Must be ≤ F13 `max_codes_per_checkout` |
| `max_gift_cards` | smallint | N | 5 | 0–10 | |
| `allow_store_credit` | boolean | N | true | | |
| `minimum_order_amount` | numeric(19,4) | Y | | ≥ 0 | Compared against subtotal_gross (or net per `minimum_order_basis`) |
| `minimum_order_basis` | text | N | 'subtotal_after_discounts' | enum(subtotal_before_discounts\|subtotal_after_discounts) | |
| `maximum_order_amount` | numeric(19,4) | Y | | > minimum | Fraud/compliance cap |
| **Pricing** | | | | | |
| `price_ttl_minutes` | smallint | N | 60 | 5–1 440 | `prices_expire_at` |
| `price_change_policy` | text | N | 'warn' | enum(silent\|warn\|require_acknowledgement) | §8.6 `PRICE_CHANGED` severity |
| `price_change_threshold_percent` | numeric(7,4) | N | 0 | 0–100 | Ignore changes below |
| **Lifecycle** | | | | | |
| `expire_empty_after_hours` | smallint | N | 24 | 1–720 | Checkouts with 0 lines |
| `expire_anonymous_after_days` | smallint | N | 30 | 1–365 | No email & no customer |
| `expire_with_email_after_days` | smallint | N | 60 | 1–365 | Guest with email |
| `expire_customer_after_days` | smallint | N | 90 | 1–730 | Attached to customer |
| `purge_expired_after_days` | smallint | N | 30 | 1–365 | Hard delete of expired checkouts (§8.12) |
| `purge_completed_after_days` | smallint | N | 30 | 1–365 | Hard delete of completed checkouts |
| **Abandonment & recovery** | | | | | |
| `abandonment_enabled` | boolean | N | true | | |
| `abandonment_threshold_minutes` | integer | N | 60 | 15–10 080 | Inactivity before `checkout.abandoned` |
| `abandonment_min_value_amount` | numeric(19,4) | N | 0 | | Only checkouts with `total_gross_amount` ≥ this |
| `abandonment_reemit_cooldown_hours` | smallint | N | 24 | 1–720 | Minimum gap between episodes |
| `abandonment_max_episodes` | smallint | N | 3 | 1–10 | |
| `recovery_token_ttl_days` | smallint | N | 30 | 1–90 | |
| `recovery_restores_customer_checkout` | text | N | 'copy_lines' | enum(copy_lines\|require_sign_in) | §8.11 for customer-owned checkouts on other devices |
| **Completion** | | | | | |
| `completion_payment_requirement` | text | N | 'full_authorization' | enum(full_authorization\|full_charge\|none) | `none` = allow unpaid orders (F18 `channel_order_settings` must also allow unpaid; see §17) |
| `auto_complete_enabled` | boolean | N | true | | Complete automatically when F16 reports sufficient payment (§8.9) |
| `auto_complete_delay_minutes` | smallint | N | 0 | 0–1 440 | Grace for the storefront to complete itself |
| `auto_complete_cutoff_at` | timestamptz | Y | | | Only checkouts created after this |
| **Abuse** | | | | | |
| `captcha_mode` | text | N | 'off' | enum(off\|risk_based\|on_complete\|always) | Provider from F04 bot-protection config |
| `captcha_risk_failed_payments` | smallint | N | 3 | 1–20 | risk_based trigger |
| `captcha_risk_promo_attempts` | smallint | N | 5 | 1–50 | risk_based trigger |
| `version` | integer | N | 1 | | |
| `updated_at` | timestamptz | N | now() | | |
| `updated_by_type` / `updated_by_id` | actor_ref | Y | | | |

### 5.7 ER diagram

```mermaid
erDiagram
    channel ||--|| channel_checkout_settings : "configures"
    channel ||--o{ checkout : "sells in"
    customer |o--o{ checkout : "owns"
    visitor |o--o{ checkout : "anonymous"
    checkout ||--o{ checkout_line : "contains"
    checkout_line |o--o{ checkout_line : "bundle children"
    product_variant |o--o{ checkout_line : "purchased"
    checkout ||--o{ checkout_discount : "applied discounts"
    checkout_line |o--o{ checkout_discount : "line discounts"
    checkout ||--o| checkout_delivery : "delivery method"
    shipping_method |o--o{ checkout_delivery : ""
    warehouse |o--o{ checkout_delivery : "click & collect"
    pickup_point |o--o{ checkout_delivery : "locker"
    checkout ||--o{ checkout_gift_card : "tenders"
    gift_card ||--o{ checkout_gift_card : ""
    checkout_line ||--o{ stock_reservation : "reserved by F10"
    checkout ||--o{ payment_transaction : "paid by F16"
    checkout |o--o| sales_order : "completes into"
    checkout |o--o| checkout : "recovered_from / merged_into"
```

---

## 6. Business rules & invariants

### 6.1 Structure
- **BR-F15-01** A checkout belongs to exactly one channel; its `currency` is the channel's currency at creation and never changes. Channel `status = inactive` ⇒ storefront mutations fail with `CHANNEL_INACTIVE` (reads allowed).
- **BR-F15-02** Max `max_lines` lines (≤ 500, 01 §15); gift, gift-wrap and bundle-component lines count.
- **BR-F15-03** Quantity per line: 1 ≤ q ≤ min(`max_quantity_per_line`, F07 variant `max_quantity_per_checkout`, F07 per-customer limit remaining); minimum F07 `min_quantity`/step when defined. Violations on input ⇒ `QUANTITY_INVALID` (mutation rejected); violations caused later (e.g. limit lowered) ⇒ problem `QUANTITY_LIMIT_EXCEEDED`.
- **BR-F15-04** A line may be added only if the variant is visible & purchasable in the channel: product listing published, `available_for_purchase_at ≤ now` (or early access per F20), variant listing exists with price. Otherwise `VARIANT_NOT_AVAILABLE` (mutation) / problem (later).
- **BR-F15-05** Gift lines (`is_gift`) are created/removed exclusively by the pricing pipeline from F13 `gift_lines`; storefront may only decline (`checkout.gift_decline`) or choose variant (`checkout.gift_select`). Shoppers cannot change their quantity.
- **BR-F15-06** Bundle lines: adding a bundle variant creates a `bundle_parent` line and `bundle_component` children per F11 composition (choice groups require `bundle_choices` input). Quantity changes on the parent cascade to children; children cannot be edited directly. F10 reserves only children; F13 evaluates only parents (BR-F13-12); parent discounts are allocated to children by `allocation_weight`.
- **BR-F15-07** Gift wrap: at most one `gift_wrap` line (quantity 1) when `gift_wrap_enabled`; added/removed via `checkout.gift_options_update`.
- **BR-F15-08** Price overrides (`price_override_amount`) can be set only by Admin API principals with `checkouts:write` (staff/apps); storefront input is ignored. Overridden lines are excluded from catalogue promotions (base = override) but still eligible for order-level discounts unless `metadata.exclude_from_discounts = true`.
- **BR-F15-09** `metadata` on lines/checkout from storefront: ≤ 20 keys, keys not starting with `_` or `app.`.

### 6.2 Identity & addresses
- **BR-F15-10** `email` is normalized (F14 §8.1). The first time a valid email is set, `email_captured_at` is stamped and `checkout.email_captured` emitted (once per checkout).
- **BR-F15-11** Attaching a customer requires the customer's access token (storefront) or `checkouts:write` (admin). A checkout attached to customer A can never be attached to B (`CHECKOUT_OWNED_BY_OTHER_CUSTOMER`); detach is allowed only to the owner and clears `customer_id` (email kept).
- **BR-F15-12** Storefront access to a checkout attached to a customer requires that customer's token; otherwise the API answers `NOT_FOUND` (no existence leak). Guest checkouts are accessible with the checkout id (UUIDv7: 74 random bits) + publishable key of the same environment and channel.
- **BR-F15-13** Shipping address country must be in `channel_country`; otherwise problem `COUNTRY_NOT_SERVED` and delivery methods empty. Address validation per `address_validation_mode` (F14 §8.2 rules; field-scoped errors on mutation in strict mode).
- **BR-F15-14** Billing address required per `require_billing_address`; when `billing_same_as_shipping` the billing snapshot mirrors shipping (phone/VAT id included).
- **BR-F15-15** `is_partial` addresses (express checkout callbacks) may lack street/name; they allow pricing (taxes, delivery quotes) but block completion (`SHIPPING_ADDRESS_INCOMPLETE`).

### 6.3 Pricing
- **BR-F15-20** Prices are recomputed at most once per mutation and only when `price_hash` changes or `prices_expire_at` passed (01 §6.3). Reads after expiry trigger a lazy recalculation (bounded by a per-checkout lock; concurrent readers get the last stored values flagged `prices_stale: true`).
- **BR-F15-21** Completion always forces a full recalculation (cache bypass) inside the completion lock.
- **BR-F15-22** Rounding per 01 §6.1; `total_gross = subtotal_gross + shipping_gross` and `total_net = subtotal_net + shipping_net` hold exactly; `tax_total = total_gross − total_net`.
- **BR-F15-23** Tenders never exceed amount payable; `amount_due ≥ 0`. Tenders don't change tax.
- **BR-F15-24** Loyalty discounts are discounts (reduce tax base) and come from F20 holds (`source = loyalty`).
- **BR-F15-25** A tax-app failure marks `tax_status = error` and adds blocking problem `TAX_CALCULATION_FAILED` unless F12 config falls back to flat rates (then `tax_status = estimated`, warning).
- **BR-F15-26** `PRICE_CHANGED` problem appears when a line's effective unit price differs from `prior_unit_price_amount` by more than `price_change_threshold_percent`; `checkout.acknowledge_price_changes` sets prior = current.

### 6.4 Delivery
- **BR-F15-30** Delivery method required iff `requires_shipping`; digital-only checkouts have no delivery row (any existing one is removed).
- **BR-F15-31** Selected method must be in the current available list (F17 list ∩ filter hook) for the current address, weight and subtotal; otherwise `checkout_delivery.is_valid = false` + problem `DELIVERY_METHOD_INVALID` (not auto-replaced; storefront must re-select). Exception: when exactly one method is available and `metadata._auto_select_single_method=true` was set by storefront, it is auto-selected.
- **BR-F15-32** Click & collect requires a warehouse with click-and-collect enabled for the channel (F10) that can fulfill all lines (local stock) or `all_warehouses` mode; pickup point requires a method of kind pickup_point and a pickup point from F17 search for that method's carrier.
- **BR-F15-33** For click & collect, shipping address is not required; tax origin/destination = warehouse address (F12); billing address required per settings.

### 6.5 Codes, gift cards, store credit, loyalty
- **BR-F15-35** Promo codes go through F13 `validate_code`; static failures reject the mutation; cart-dependent failures attach as `inactive` (F13 §8.8.3). Codes matching a gift card (legacy path) are attached as gift card tenders.
- **BR-F15-36** Gift cards: ≤ `max_gift_cards`, usable per BR-F13-35; storefront failures return uniform `GIFT_CARD_INVALID` with constant-time response (F13 §8.11.2).
- **BR-F15-37** Store credit requires an authenticated customer with an active account in the checkout currency; otherwise `STORE_CREDIT_UNAVAILABLE`.
- **BR-F15-38** Loyalty ops (F20) require an authenticated customer; impersonation sessions may not redeem points.

### 6.6 Completion & payment
- **BR-F15-40** At most one order per checkout (`ux_checkout_order`); `checkout.complete` is idempotent (repeat returns the same order).
- **BR-F15-41** Completion requires: status active, ≥ 1 non-gift line, no blocking problems after forced recalculation, email (or customer) present, required addresses complete, delivery valid (if shipping required), terms accepted (if `checkbox_required`), PO number (if required), guest allowed or customer attached, captcha (if required), `checkout.validate` hooks pass, payment requirement met (§8.8 step 5).
- **BR-F15-42** Zero amount due (fully discounted or covered by tenders) completes without payment transactions.
- **BR-F15-43** Overpayment (charged > amount_due) never blocks completion; the order is created and F18/F16 show `overcharged` for refund.
- **BR-F15-44** Paid checkouts never fail on stock at completion: allocation falls back to backorder + `stock.oversold` (F10 BR). Unpaid checkouts fail with `INSUFFICIENT_STOCK`.
- **BR-F15-45** After completion the checkout is read-only (except `private_metadata` by apps) and kept for `purge_completed_after_days`.

### 6.7 Abandonment & recovery
- **BR-F15-50** `checkout.abandoned` is emitted at most once per abandonment episode, only when `abandonment_enabled`, status active, ≥ 1 non-gift line, email or customer present, `total_gross_amount ≥ abandonment_min_value_amount`, and `abandoned_count < abandonment_max_episodes`.
- **BR-F15-51** Any storefront activity after `abandoned_at` clears it, sets `reactivated_at` and emits `checkout.reactivated`; a new episode requires `abandonment_reemit_cooldown_hours` since the previous `abandoned_at`.
- **BR-F15-52** Recovery tokens are signed, expire after `recovery_token_ttl_days`, and become invalid when `recovery_token` (nonce) rotates (rotation on completion, on staff "revoke links", and on customer detach).
- **BR-F15-53** Recovering a customer-owned checkout from an unauthenticated device never reveals PII (addresses, email, payment details) — see §8.11.

---

## 7. State machines

### 7.1 Checkout status

```mermaid
stateDiagram-v2
    [*] --> active : checkout.create / recovery copy / reorder / express start
    active --> completing : checkout.complete (lock acquired) · auto-complete job
    completing --> completed : order created & committed
    completing --> active : validation/payment/stock/discount failure (error returned) · stale lock recovery without order
    completing --> completed : stale lock recovery finds order with checkout_id
    active --> expired : inactivity expiry job · merged into another checkout · admin delete
    completed --> [*] : purge after purge_completed_after_days
    expired --> [*] : purge after purge_expired_after_days (when no unreleased payments)
```

Orthogonal flags on `active`: `abandoned_at` (abandonment episode), `has_blocking_problems`, `charge_status/authorize_status`.

### 7.2 Abandonment flag

```mermaid
stateDiagram-v2
    [*] --> fresh
    fresh --> abandoned : inactivity > threshold ∧ eligibility (BR-F15-50) / emit checkout.abandoned
    abandoned --> reactivated : storefront activity / emit checkout.reactivated
    reactivated --> abandoned : inactivity > threshold ∧ cooldown passed ∧ episodes < max
    abandoned --> [*] : completed / expired (journeys exit on checkout.completed)
    reactivated --> [*] : completed / expired
```

### 7.3 Promo code state (inside `promo_codes`)

```mermaid
stateDiagram-v2
    [*] --> applied : validate_code ok & cart conditions met
    [*] --> inactive : validate_code ok but cart condition fails (min spend, shipping pending…)
    applied --> inactive : recalculation: conditions no longer met → problem VOUCHER_INVALIDATED (warning)
    inactive --> applied : recalculation: conditions met
    applied --> [*] : promo_code_remove · completion (redeemed) · DISCOUNT_NO_LONGER_AVAILABLE at commit (removed)
    inactive --> [*] : promo_code_remove · static invalidation (expired/usage limit) on recalculation → removed with warning
```

### 7.4 Delivery selection validity

```mermaid
stateDiagram-v2
    [*] --> none
    none --> valid : delivery_method_update (method in available list)
    valid --> invalid : recalculation: not in list / address changed / weight or value out of range / app filtered
    invalid --> valid : recalculation finds it available again · new selection
    valid --> none : all lines digital · address cleared (shipping kind) · delivery_method_clear
    invalid --> none : delivery_method_clear
```

---

## 8. Algorithms & computations

### 8.1 Pricing pipeline — inputs, outputs, orchestration

**Inputs (the `PricingSnapshot`)**

| Group | Fields | Source |
|---|---|---|
| Environment/channel | env id, channel id, currency + decimals, `prices_entered_with_tax`, `charge_taxes`, tax strategy & app, timezone, channel_checkout_settings.version | F05, F12 |
| Time | `now` (truncated to minute for hashing when any F13 boundary falls within the minute; else hour) | |
| Customer | customer id, email (normalized), authenticated flag, group ids (active, F14), loyalty tier, prior orders count, tax exemption (F12), VAT id + status | F14, F12, F20 |
| Lines | per line: id, kind, variant id, product id, quantity, metadata hash, price override, bundle parent & weights, sort index, gift rule id | checkout_line |
| Addresses | shipping (country, area, postal code, city, is_partial), billing (country, VAT id) | checkout |
| Delivery | kind, method id / external id / warehouse / pickup point, external quote payload | checkout_delivery |
| Codes & rewards | promo codes (ordered), declined gift rule ids, selected gift variants, loyalty holds (F20), gift cards (ordered), store credit request | checkout, F20 |
| External config versions | F13 `config_version`, F12 price list version for (channel, groups), F12 tax config version, F17 shipping config version, F07 listing `updated_at` max for line variants, F10 availability version for line variants (problems only) | modules |

**Outputs**: per-line prices & taxes; `checkout_discount` rows; gift line set; delivery quote & validity; totals (§5.1); tenders & amount due; payment statuses; problems; `price_hash`, `prices_expire_at`.

```
recalculate(checkout, force=false, reason):
  lock checkout row (SELECT … FOR UPDATE NOWAIT; if locked by another recalculation → wait ≤ 2 s, then return stored values flagged stale)
  snap = build_snapshot(checkout)
  h = price_hash(snap)                                         # §8.2
  if !force and h == checkout.price_hash and now < checkout.prices_expire_at:
       problems = recompute_volatile_problems(checkout)          # stock & payment (cheap; §8.6) — prices untouched
       persist problems if changed; return

  # ---- Step 1: base unit prices ---------------------------------------------------------
  for line in snap.lines where line.kind != bundle_component:
      if line.price_override: base = override; source = override
      else:
          pl = F12.price_lists.resolve_unit_price(variant, channel, customer_ctx, quantity = aggregated qty of variant in checkout)
          if pl: base = pl.price; source = price_list; price_list_id = pl.id
          else: base = F07.variant_channel_listing(variant, channel).price_amount; source = listing
          if F04 extension 'pricing.price_override' subscribed (exclusive):
              resp = call(timeout 3 s, cache 60 s) → if resp.price: base = resp.price; source = app_override
              on failure: per F12 price_override_failure_mode (fail-open: keep base | fail-closed: problem PRICE_UNAVAILABLE)
      line.base_unit_price = round_minor(base)
  bundle children: base_unit_price = 0 for display; parent carries price (F11 composition)

  # ---- Steps 2-4: discounts (F13) with loyalty two-pass -------------------------------
  ctx = DiscountContext(snap, lines with base prices, voucher_codes = promo codes order, loyalty_discounts = current F20 holds)
  r1 = F13.evaluate_items_and_order(ctx)
  q  = F20.loyalty.checkout_requote(checkout, discountable_subtotal = r1.discounted_subtotal + Σ loyalty amounts in r1)
  if q.discounts != ctx.loyalty_discounts:                       # never increases (F20 BR); at most one extra pass
      ctx.loyalty_discounts = q.discounts ; r1 = F13.evaluate_items_and_order(ctx)
      add warnings from q (LOYALTY_POINTS_REDUCED)
  sync_gift_lines(checkout, r1.gift_lines)                        # create/update/delete is_gift lines; map engine line refs → real ids
  update promo_codes states from r1.voucher_code_states (remove statically invalid codes → warning VOUCHER_INVALIDATED{code, reason})

  # ---- Step 5: delivery ----------------------------------------------------------------
  if requires_shipping and delivery selected:
      avail = available_delivery_methods(checkout, r1)            # §8.4 (F17 list ∪ apps, ∩ filters), memoized per request
      if selected ∉ avail: delivery.is_valid = false; invalid_reason = …; shipping_price = 0 (excluded from totals)
      else: shipping_price = F17.shipping.quote(selected, subtotal = r1.discounted_subtotal, weight, destination).price
  else: shipping_price = 0
  r2 = F13.evaluate_shipping(ctx, r1, shipping_price)             # free-shipping promos/vouchers
  shipping_after_discount = shipping_price − r2.shipping_discount.amount (≥ 0)

  # ---- Step 5b: bundle allocation (contract with F11/F12/F18) -------------------------
  # F13 priced and discounted the bundle_parent as one unit. Before tax, the parent's
  # final (post-discount) total is allocated to its bundle_component children:
  for parent in lines where kind == bundle_parent:
      children = parent.children
      weights  = child.bundle_component_ref.allocation_weight   # computed by F11 §8.10.4 per bundle_definition.allocation_method
      alloc    = allocate(parent.total_after_steps_2_4, weights)      # 01 §6.1 rounding: remainder to largest child
      for child, amount in zip(children, alloc):
          child.amount_for_tax = amount ; child.undiscounted_amount = allocate(parent.undiscounted_total, weights)[child]
  # tax_doc.lines contains standard/gift/gift_wrap/custom lines AND bundle_component children,
  # but NOT bundle_parent lines (avoids double taxation; tax classes may differ per component).
  # After Step 6, parent totals (net/gross/tax) = Σ children totals; checkout subtotals sum leaf lines only.

  # ---- Step 6: taxes (F12) -----------------------------------------------------------
  tax_doc = {
     prices_entered_with_tax, charge_taxes, currency,
     customer: {id, vat_id, vat_id_status, tax_exemption},
     ship_from: (click_and_collect ? warehouse.address : F10 primary fulfillment warehouse for channel),
     ship_to: shipping_address ?? (pickup ? pickup address) ?? {country: channel.default_country} (estimated),
     bill_to: billing_address,
     lines: [{line_id, variant_id, sku, tax_class_id, quantity, amount = line total after steps 2–4 (entered basis),
              undiscounted_amount, discounts}],
     shipping: {amount = shipping_after_discount, undiscounted = shipping_price, tax_class_id = method.tax_class_id}
  }
  tax = F12.tax.calculate(tax_doc)     # flat rates or 'checkout.calculate_taxes' app (exclusive, 10 s, cache 5 min by input hash)
     → {status: calculated|estimated|error, lines: [{line_id, total_net, total_gross, tax_amount, tax_rate,
         undiscounted_total_net, undiscounted_total_gross}], shipping: {net, gross, tax_amount, tax_rate,
         undiscounted_net, undiscounted_gross}, exemption_id?, error?}
  if tax.status == error: tax_status = error; problem TAX_CALCULATION_FAILED (blocking);
                         use zero tax, net = gross = entered amounts (display only)

  # ---- Step 7: totals -----------------------------------------------------------------
  for each line: copy tax.lines[line] → total_net/gross, tax_amount, tax_rate, undiscounted totals
                 unit_price_net = round_minor(total_net / qty); unit_price_gross = round_minor(total_gross / qty)
                 line_discount_amount = Σ line-scope AppliedDiscount amounts for line
                 order_discount_allocated_amount = Σ allocations of order-scope discounts to line
  subtotal_net   = Σ line.total_net ; subtotal_gross = Σ line.total_gross
  subtotal_undiscounted_* = Σ line.undiscounted_total_*
  shipping_* from tax.shipping ; shipping_discount_amount = r2.shipping_discount.amount
  total_net = subtotal_net + shipping_net ; total_gross = subtotal_gross + shipping_gross
  tax_total = Σ line.tax_amount + shipping_tax_amount       # equals total_gross − total_net (assert; mismatch → log & trust components)
  undiscounted_total_* = subtotal_undiscounted_* + shipping_undiscounted_*
  discount_total = line_discount_amount_total + order_discount_amount + shipping_discount_amount

  # ---- Step 8: tenders (F13) ------------------------------------------------------------
  t = F13.apply_tenders(ctx + {gift_cards (attach order), store_credit_requested, store_credit_requested_amount}, total_gross)
  gift_card_applied = Σ gift card tenders ; store_credit_applied = store credit tender
  checkout_gift_card rows: applied_amount/status/inactive_reason from t
  amount_due = t.amount_due

  # ---- Payment status (F16) -------------------------------------------------------------
  ps = F16.payment.checkout_summary(checkout_id)                 # sums over non-voided transactions in checkout currency
  authorized_amount = ps.authorized ; charged_amount = ps.charged
  (authorize_status, charge_status) = F16.compute_statuses(amount_due, ps)    # F16 §8.3

  # ---- Problems & reservations ------------------------------------------------------------
  problems = collect_problems(checkout, r1, r2, tax, t, ps)      # §8.6 (incl. F10 reserve/check)

  # ---- Persist ---------------------------------------------------------------------------
  write lines, replace checkout_discount rows (r1 + r2 applied discounts with resolved line ids), delivery quote,
        totals, tenders, statuses, problems, has_blocking_problems,
        price_hash = h, prices_calculated_at = now, prices_expire_at = now + price_ttl_minutes, pricing_version += (outputs changed ? 1 : 0)
  if outputs changed: outbox checkout.updated (throttled for A consumers ≤ 1/30 s per checkout, 02 §4)
  if payment status crossed into full: outbox checkout.fully_authorized / checkout.fully_paid; maybe schedule auto-complete (§8.9)
```

Performance budget (01 §15): < 500 ms p95 excluding sync webhooks; F13 engine ≤ 100 ms for 50 lines; F12 flat rates ≤ 20 ms; F17 quotes ≤ 100 ms (internal methods).

### 8.2 Price hash

```
price_hash(snap) = sha256( canonical_json({
  v: 3,                                                 # pipeline version (bump on algorithm change)
  channel: [snap.channel.id, snap.channel_settings_version, snap.tax_config_version],
  now_bucket: snap.now_bucket,                          # hour, or minute when a F13 boundary is within the next 60 min
  customer: [customer_id, email_identity_key, authenticated, sorted(group_ids), loyalty_tier_id, prior_orders_count,
             tax_exemption_id, vat_id, vat_id_status],
  lines: sorted_by(sort_index, id)[ [id, kind, variant_id, quantity, sha1(metadata), price_override, bundle_parent_line_id, gift_rule_id] ],
  addresses: [ship.country, ship.country_area, ship.postal_code, ship.city, ship.is_partial, bill.country, bill.vat_id],
  delivery: [kind, method_id, external_method_id, pickup_warehouse_id, pickup_point_id, sha1(external_metadata)],
  codes: promo_codes[].code, declined_gift_rule_ids (sorted), selected_gift_variants (sorted),
  loyalty: F20 hold ids+points, gift_cards: [[id, sort]], store_credit: [requested, requested_amount],
  versions: [F13.config_version, F12.price_list_version(channel, groups), F17.config_version(channel),
             max(F07 variant_channel_listing.updated_at for line variants)]
}))
```
Payments and stock are **not** in the hash (they change independently); their problems/statuses are refreshed on every read via `recompute_volatile_problems` (stock problems re-checked at most once per 30 s per checkout, payment statuses from F16 cache).

Invalidation triggers that set `prices_expire_at = now()` for affected checkouts (async, batched by variant/channel): `variant.price_changed`, `promotion.started/ended`, F13 config change for channel, F12 price-list change, `customer.group_membership_changed` (for that customer's active checkouts), F17 method change in channel, `product.unpublished`.

### 8.3 Line operations

```
lines_add(checkout, inputs[{variant_id, quantity, metadata?, force_new_line?, bundle_choices?, added_from?, placement_id?}]):
  assert status == active; assert len ≤ 100 per call
  for in inputs:
     v = variant(in.variant_id); validate visible/purchasable in channel (BR-F15-04); F20 early access if needed
     if product kind == gift_card: F13.validate_gift_card_line(in.metadata)
     if product kind == bundle: build parent + children (F11); validate choices
     existing = line with same merge key (§5.2) unless force_new_line
     q = (existing?.quantity ?? 0) + in.quantity ; validate BR-F15-03 (reject QUANTITY_INVALID with max allowed in details)
     upsert line; prior_unit_price_amount (new lines) := null → set after recalculation to effective unit price
  touch(checkout); recalculate(checkout); reserve (inside recalc via F10)
  emit (via recalculation) checkout.updated; storefront also gets per-line results
lines_update(checkout, [{line_id, quantity (0 = delete), metadata?, variant_id? (swap variant of same product)}])
lines_delete(checkout, line_ids[])
  gift lines: delete → recorded as declined (declined_gift_rule_ids += rule) unless force
```
After first recalculation of a new line, `prior_unit_price_amount = catalogue/effective unit price` (so the shopper "saw" that price).

### 8.4 Available delivery methods

```
available_delivery_methods(checkout, r1):
  if !requires_shipping: return []
  ctx = {channel, destination = shipping_address (partial ok), lines (variant, qty, weight, dims, shipping_required), subtotal = r1.discounted_subtotal,
         weight = total_weight_grams, customer groups, loyalty tier benefits (F20 free shipping)}
  M = F17.shipping.list_methods_for_checkout(ctx)                     # internal zones/methods + 'shipping.list_methods_for_checkout' apps (chain, fail-open)
  M += click & collect points: F10 checkout.available_collection_points(checkout)  (kind click_and_collect)
  excluded = F04 chain 'checkout.filter_shipping_methods' (union of exclusions; 5 s; fail-open)
  M = M − excluded
  each method: {id, kind, name, description, price (undiscounted quote), min/max days, estimated dates, carrier, requires_pickup_point, metadata}
  sort: F17 sort, then price asc, then name
  return M
```
`checkout.filter_shipping_methods` request: `{ checkout: {id, channel, currency, lines[{variant_id, sku, quantity, product_type, metadata}], shipping_address, totals: {subtotal_gross, weight_grams}, customer: {id, group_slugs}}, methods: [{id, kind, name, price, carrier}] }` → response `{ excluded_methods: [{id, reason}] }`.

Pickup points: `checkout.pickup_points_search(method_id, near {postal_code, country} | {lat, lng}, radius_km ≤ 50, limit ≤ 50)` → F17 pickup point search (cached `pickup_point`).

### 8.5 Reservations interplay (F10)

| Trigger | F15 action |
|---|---|
| Line added/updated/removed, address or delivery changed (destination changes fulfillable warehouses) | `inventory.reserve_checkout(checkout, all lines incl. children)` inside recalculation — idempotent re-sync; F10 only reserves when channel reservations enabled **and** checkout has email or customer; returns problems |
| Read / `checkout.touch` with prices fresh | `inventory.refresh_reservations(checkout_id)` at most once per 60 s (extends TTL) |
| Payment initialization (F16 `transaction_initialize`) | F16 calls `checkout.prepare_for_payment` (§9.3 internal) → force recalculation + `reserve_checkout` with TTL ≥ payment session TTL (F10 E2) + F13 `reserve` |
| Completion | F18 `order.create_from_checkout` → F10 `allocate_order(line_map)` converts reservations, or `hold_for_payment` when `allocate_on = payment` |
| Expiry / delete / merge-expire | `inventory.release_checkout` |
| Completion failure | reservations kept (shopper may retry) |

Reservations are never created for anonymous checkouts without email (01 §7). Problems from F10 (`INSUFFICIENT_STOCK`, `PREORDER_LIMIT_REACHED`, `NOT_DELIVERABLE`) are mapped 1:1 into checkout problems.

### 8.6 Problems

**Shape**

```json
{
  "code": "INSUFFICIENT_STOCK",
  "severity": "blocking",
  "scope": "line",
  "line_id": "chl_8sd…",
  "variant_id": "var_…",
  "details": { "required_quantity": 3, "available_quantity": 1 },
  "message": "Only 1 left in stock.",
  "since": "2026-12-02T10:04:00Z"
}
```
`severity`: `blocking` (completion fails), `warning` (informational; shopper should be told), `info`. `message` is a default English (or checkout locale via platform message catalog) text; storefronts should render by `code`.

| Code | Scope | Severity | Detected by | Storefront should |
|---|---|---|---|---|
| `EMPTY_CHECKOUT` | checkout | blocking | lines = 0 (non-gift) | Show empty cart |
| `INSUFFICIENT_STOCK` | line | blocking | F10 | Show "only N left"; offer "update to N" (`lines_update` quantity = available) or remove |
| `PREORDER_LIMIT_REACHED` | line | blocking | F10 | Same as above for preorders |
| `NOT_DELIVERABLE` | line | blocking | F10 (no warehouse serves destination) | "Can't be shipped to this address"; suggest other address / pickup / remove |
| `VARIANT_NOT_AVAILABLE` | line | blocking | F07 listing unpublished, not yet available, product archived, channel listing removed, no price | "No longer available"; remove line |
| `VARIANT_DELETED` | line | blocking | variant_id null | Remove line |
| `EARLY_ACCESS_REQUIRED` | line | blocking | F20 early access denied | "Available for Gold members from …" |
| `QUANTITY_LIMIT_EXCEEDED` | line | blocking | BR-F15-03 (details.max_quantity, reason: per_checkout\|per_customer\|global) | Reduce quantity |
| `PRICE_UNAVAILABLE` | line | blocking | price override app fail-closed / missing listing price | Retry later / remove |
| `PRICE_CHANGED` | line | warning or blocking (`require_acknowledgement`) | BR-F15-26 (details.old_unit_price, new_unit_price) | Highlight new price; call `checkout.acknowledge_price_changes` |
| `GIFT_UNAVAILABLE` | line/checkout | warning | F13 `VOUCHER_GIFT_UNAVAILABLE` / gift variant out of stock | Inform; gift removed |
| `BUNDLE_INCOMPLETE` | line | blocking | F11 component missing/unavailable | Reselect choices |
| `EMAIL_REQUIRED` | checkout | blocking | no email & no customer | Ask for email |
| `LOGIN_REQUIRED` | checkout | blocking | guest checkout disabled | Prompt sign-in |
| `CUSTOMER_DISABLED` | checkout | blocking | F14 disabled account (attached, or email when `block_disabled_customer_emails`) | Generic "can't complete, contact support" |
| `SHIPPING_ADDRESS_REQUIRED` | checkout | blocking | requires_shipping & kind ≠ click_and_collect & none | Ask address |
| `SHIPPING_ADDRESS_INCOMPLETE` | checkout | blocking | partial address | Complete fields |
| `BILLING_ADDRESS_REQUIRED` | checkout | blocking | per settings | Ask address |
| `ADDRESS_INVALID` | checkout | blocking (strict) / warning (lenient) | validation (details.field_errors[]) | Show field errors |
| `PHONE_REQUIRED` | checkout | blocking | require_phone = required | Ask phone |
| `COUNTRY_NOT_SERVED` | checkout | blocking | BR-F15-13 | "We don't ship to X" |
| `DELIVERY_METHOD_REQUIRED` | checkout | blocking | requires_shipping & none | Show methods |
| `DELIVERY_METHOD_INVALID` | checkout | blocking | BR-F15-31 (details.reason) | Re-select method; list refreshed |
| `PICKUP_POINT_REQUIRED` | checkout | blocking | pickup method without point | Show locker map |
| `EXTERNAL_SHIPPING_UNAVAILABLE` | checkout | warning | F17 app fail-open | Methods may be incomplete |
| `VOUCHER_INVALIDATED` | checkout | warning | code became inactive/removed (details.code, error_code) | Show reason/hint |
| `GIFT_CARD_INVALIDATED` | checkout | warning | gift card inactive (details.last4, reason) | Inform; amount due increased |
| `STORE_CREDIT_UNAVAILABLE` | checkout | warning | account frozen / currency | Inform |
| `LOYALTY_POINTS_REDUCED` | checkout | warning | F20 requote | Inform |
| `TAX_CALCULATION_FAILED` | checkout | blocking | F12 app error without fallback | "Temporarily unable to calculate taxes" + retry |
| `TAX_ESTIMATED` | checkout | info | no address yet / fallback rates | Show "estimated" label |
| `MINIMUM_ORDER_AMOUNT_NOT_REACHED` | checkout | blocking | settings (details.minimum, missing) | "Add X more" |
| `MAXIMUM_ORDER_AMOUNT_EXCEEDED` | checkout | blocking | settings | Reduce cart |
| `TERMS_NOT_ACCEPTED` | checkout | blocking | terms_mode = checkbox_required & (not accepted or version changed) | Show checkbox |
| `PO_NUMBER_REQUIRED` | checkout | blocking | po_number_mode | Ask PO |
| `PAYMENT_PENDING` | checkout | info | F16 pending amounts > 0 | Show "payment processing" |
| `PAYMENT_EXCEEDS_TOTAL` | checkout | warning | charged + authorized > amount_due (cart reduced after payment) | Inform; surplus refunded after order (or released) |
| `PAYMENT_INSUFFICIENT` | checkout | info | amount_due > authorized + charged (normal pre-payment) | Continue to payment |
| `CAPTCHA_REQUIRED` | checkout | blocking | captcha mode/risk | Render captcha; send token with complete |

Volatile problems (`INSUFFICIENT_STOCK`, `PREORDER_LIMIT_REACHED`, `NOT_DELIVERABLE`, `PAYMENT_*`, `CAPTCHA_REQUIRED`, `CUSTOMER_DISABLED`) are refreshed on every read (stock throttled to 30 s); others only on recalculation.

### 8.7 Store credit, gift cards and codes

```
promo_code_add(checkout, raw):
  rate limits (F13); r = F13.validate_code(raw, ctx(checkout))
  if r == GIFT_CARD: return gift_card_add(checkout, raw)               # legacy single input box
  if r.rejected: error r.error_code (mutation fails; nothing stored); increment promo attempt counter (captcha risk)
  append {code, voucher_code_id, voucher_id, status: pending} ; recalculate → status applied/inactive from result
gift_card_add(checkout, code, pin?):
  gc = F13 lookup (constant-time, rate limits); usable checks → else GIFT_CARD_INVALID (storefront) / precise code (admin)
  insert checkout_gift_card(sort = max+1, last4) ; recalculate
store_credit_set(checkout, use: bool, amount?): BR-F15-37; set fields; recalculate
```

### 8.8 Completion

```
checkout.complete(checkout_id, input{ expected_total_gross?, accept_terms?, captcha_token?, payment_requirement_override? (admin only),
                                       redirect_url?, metadata? }, actor, idempotency_key?):
  # 0. Idempotency
  c = load(checkout_id)
  if c.status == completed: return { order: order(c.order_id), already_completed: true }
  if c.status == expired: error CHECKOUT_EXPIRED
  if idempotency_key and F04.idempotency_record exists → return stored response

  # 1. Acquire completion lock (atomic compare-and-set; no long DB lock held across external calls)
  attempt = uuidv7()
  rows = UPDATE checkout SET status='completing', completion_attempt_id=:attempt, completing_started_at=now(),
                             completion_attempts = completion_attempts + 1
         WHERE id=:id AND status='active' RETURNING *
  if rows == 0:
      c = reload
      if c.status == completed: return order
      if c.status == completing and now − c.completing_started_at < 120 s: error COMPLETION_IN_PROGRESS (retry_after 2 s)
      if c.status == completing (stale): recover_stale(c) (§8.8.1) and retry once
      error STATE_TRANSITION
  try:
    # 2. Static validation
    apply input (terms acceptance, metadata) ; captcha verify if required (F04 provider) → CAPTCHA_FAILED
    # 3. Forced recalculation (BR-F15-21) — uses current F13/F12/F17 state
    recalculate(c, force=true, reason='complete')
    if input.expected_total_gross and c.total_gross_amount != expected → error CHECKOUT_PRICE_CHANGED {old, new}
    if c.has_blocking_problems → error CHECKOUT_HAS_PROBLEMS {problems}
    # 4. Custom validation hooks
    res = F04 chain 'checkout.validate'(checkout snapshot) (5 s; per-subscription failure_mode)
    if any res.errors → error CHECKOUT_VALIDATION_FAILED {errors: [{code, message, field?}] }
    # 5. Payment sufficiency
    ps = F16.payment.checkout_summary(c.id)         # fresh, not cached
    due = c.amount_due_amount
    req = input.payment_requirement_override (staff with checkouts:write + orders:write) ?? settings.completion_payment_requirement
    ok = due == 0
      or (req == full_authorization and ps.authorized + ps.charged ≥ due)
      or (req == full_charge and ps.charged ≥ due)
      or (ps.has_offline_transaction_covering(due))       # F16: method allows_unpaid_completion (bank transfer, COD, invoice)
      or (req == none)
    if !ok: error CHECKOUT_NOT_FULLY_PAID { amount_due: due, authorized: ps.authorized, charged: ps.charged, pending: ps.pending }
    if ps.pending > 0 and !ok_without_pending: error PAYMENT_PENDING (storefront polls / waits for webhook; auto-complete will finish)
    # 6. Discount reservations (soft check) — F13.reserve(c, result)  → DISCOUNT_NO_LONGER_AVAILABLE → re-price, error CHECKOUT_PRICE_CHANGED

    # 7. Single DB transaction (serializable on affected rows via explicit locks)
    BEGIN
      lock checkout row FOR UPDATE; assert completion_attempt_id == attempt (else abort: lost lock)
      customer_id = F14.customer.resolve_for_order(c.email, c.customer_id, c.channel_id, billing, shipping)
      snapshot = build_order_snapshot(c)              # §8.8.2
      order = F18.order.create_from_checkout(snapshot, customer_id, payment_summary = ps)
               # F18: creates sales_order (status per channel_order_settings), order_line (with checkout_line_id),
               #      order_discount (copied), delivery snapshot, addresses, tenders; calls F10.allocate_order or hold_for_payment
               #      (BR-F15-44: paid ⇒ backorder fallback, unpaid ⇒ INSUFFICIENT_STOCK)
      F13.commit_discounts(c, order, result, tenders)  # redemptions, budgets, gift card & store credit debits
               # may raise DISCOUNT_NO_LONGER_AVAILABLE | GIFT_CARD_INSUFFICIENT_BALANCE | STORE_CREDIT_INSUFFICIENT → ROLLBACK
      F20.loyalty.checkout_commit(c.id, order.id)      # idempotent; shortfall handled by F20 (debt)
      F16.payment.transactions_reassign_to_order(c.id, order.id)   # sets payment_transaction.order_id; keeps checkout_id
      if customer authenticated and save flags: F14 address book upsert (dedupe by hash; set defaults if none)
      UPDATE checkout SET status='completed', completed_at=now(), order_id=order.id, completion_attempt_id=null,
                          recovery_token = new nonce (invalidates links), auto_complete_at = null
      outbox: checkout.completed {checkout, order_id, recovered: recovered_at != null, recovery_source, completed_by: actor/auto}
      store idempotency response
    COMMIT
    # 8. After commit (async, idempotent)
    F10 availability recompute (enqueued by F10); F16 capture policy (F16 may auto-capture on order creation); cache invalidation
    return { order: F18 storefront order (number, token, status, payment status), checkout }
  catch e:
    ROLLBACK (if open)
    UPDATE checkout SET status='active', completion_attempt_id=null, last_completion_error={code, message, at, problems?}
           WHERE id=:id AND completion_attempt_id=:attempt
    if e in (DISCOUNT_NO_LONGER_AVAILABLE, GIFT_CARD_INSUFFICIENT_BALANCE, STORE_CREDIT_INSUFFICIENT):
        recalculate(c, force=true); return error CHECKOUT_PRICE_CHANGED {new totals}
    emit checkout.completion_failed {code} (internal, for auto-complete monitoring)
    raise e
```

#### 8.8.1 Stale lock recovery (job every 60 s + inline)

```
for c in checkouts where status='completing' and completing_started_at < now − 120 s:
   o = F18 order where checkout_id = c.id
   if o: UPDATE checkout SET status='completed', order_id=o.id, completed_at=o.created_at ; (emit checkout.completed if not emitted — outbox dedupe key checkout:<id>:completed)
   else: UPDATE checkout SET status='active', completion_attempt_id=null, last_completion_error={code:'COMPLETION_INTERRUPTED'}
```

#### 8.8.2 Order snapshot handed to F18

`product_kind` is the variant's F06 product type kind at completion; with `metadata` (the line properties) F18 stores `product_type_kind`, `is_gift_card` and the line metadata, which F13.13 gift card issuance and F18 digital fulfilment read.

```json
{
  "checkout_id": "chk_…", "channel_id": "chn_PL", "currency": "PLN", "locale": "pl-PL",
  "origin": "checkout", "customer_id": "cus_…", "email": "anna@example.com", "phone": "+48601234567",
  "shipping_address": { "...": "Address VO" }, "billing_address": { "...": "Address VO" },
  "customer_note": "Please ring twice", "gift_message": "Happy birthday!", "purchase_order_number": null,
  "terms": { "accepted_at": "…", "version": "2026-06" },
  "lines": [
    { "checkout_line_id": "chl_1", "line_kind": "standard", "variant_id": "var_…", "product_id": "prd_…",
      "product_name": "Classic Tee", "variant_name": "Navy / M", "product_kind": "standard", "sku": "TEE-NV-M", "quantity": 2,
      "is_gift": false, "bundle_parent_line_id": null, "is_shipping_required": true, "unit_weight_grams": "180.000",
      "price_source": "listing", "price_list_id": null, "price_override": null,
      "base_unit_price": "99.00", "catalogue_unit_price": "79.20",
      "undiscounted_unit_price_net": "80.49", "undiscounted_unit_price_gross": "99.00",
      "unit_price_net": "64.39", "unit_price_gross": "79.20",
      "total_net": "128.78", "total_gross": "158.40", "tax_amount": "29.62", "tax_rate": "23.0000", "tax_class_id": "txc_…",
      "line_discount_amount": "39.60", "order_discount_allocated_amount": "0.00", "metadata": {} }
  ],
  "discounts": [ { "...": "AppliedDiscount rows from checkout_discount" } ],
  "delivery": { "kind": "pickup_point", "shipping_method_id": "shm_…", "method_name": "InPost Paczkomat 24/7",
                "pickup_point_snapshot": { "provider": "inpost", "external_id": "KRA01M", "name": "KRA01M", "address": {}, "type": "locker" },
                "price_net": "12.19", "price_gross": "14.99", "tax_rate": "23.0000", "tax_amount": "2.80",
                "undiscounted_price_gross": "14.99", "estimated_delivery_from": "2026-12-04", "estimated_delivery_to": "2026-12-05" },
  "totals": { "subtotal_net": "…", "subtotal_gross": "…", "shipping_net": "…", "shipping_gross": "…", "tax_total": "…",
              "total_net": "…", "total_gross": "…", "undiscounted_total_gross": "…", "discount_total": "…" },
  "tenders": [ { "type": "gift_card", "gift_card_id": "gc_…", "last4": "4HTR", "amount": "50.00" },
               { "type": "store_credit", "store_credit_account_id": "sca_…", "amount": "20.00" } ],
  "amount_due": "102.39",
  "tax": { "status": "calculated", "exemption_id": null, "prices_entered_with_tax": true },
  "attribution": { "utm_source": "newsletter", "recovered": true, "recovery_source": "email" },
  "metadata": {}, "private_metadata": {}
}
```

### 8.9 Automatic completion

```
on F16 notification payment_status_changed(checkout) [after any transaction event]:
   recalc payment statuses (cheap) ; if status active and settings.auto_complete_enabled
      and (created_at ≥ auto_complete_cutoff_at or cutoff null)
      and payment requirement satisfied (same rule as §8.8 step 5, pending excluded):
         auto_complete_at = now + auto_complete_delay_minutes ; emit checkout.fully_paid / fully_authorized (once per crossing)
job every 30 s: for c where auto_complete_at ≤ now and status active:
   try checkout.complete(c, {}, actor = system:auto_complete) ; on success done
   on failure: auto_complete_at = null; record last_completion_error; emit checkout.completion_failed {auto: true, code}
             → F16 funds-release policy: if checkout not completed within channel_payment_settings.checkout_ttl_before_releasing_funds_hours,
               F16 voids authorizations / refunds charges (F16 §8.x) and emits payment events; staff alert (F25) for paid-but-not-completed
```
This covers redirect methods (BLIK, Przelewy24, PayU, 3DS) where the shopper closes the browser before returning.

### 8.10 Customer attach & cart merge

```
customer_attach(G, c, actor):       # on login (token_create with checkout_id) or explicit op
  if G.customer_id == c.id: return G
  if G.customer_id not null: error CHECKOUT_OWNED_BY_OTHER_CUSTOMER
  if c.status != active: error ACCOUNT_DISABLED
  G.customer_id = c.id ; if settings.use_account_email or G.email null: G.email = c.email (email_captured_at stamped if first)
  if settings.prefill_addresses_from_account: fill missing shipping/billing from c defaults
  P = most recent checkout of c where channel = G.channel, status active, id != G, line_count > 0
  if P and settings.cart_merge_strategy == merge:
      for line l in P (non-gift, by sort_index):
          if merge key matches a line m in G: m.quantity = min(m.quantity + l.quantity, max allowed)
          elif G.line_count < max_lines: copy l into G (added_from = 'merge')
          else: skip (count reported)
      for code in P.promo_codes not in G and len(G.promo_codes) < max: re-validate via F13 and attach
      gift cards of P: not copied (tender ownership is per checkout; shopper re-enters)   # avoids surprise spending
      P.status = expired; P.merged_into_checkout_id = G.id ; release P reservations/holds (F10, F13, F20)
      F16: transactions on P remain on P (rare); if any authorized → release per F16 policy
  recalculate(G) ; emit checkout.customer_attached {checkout_id, customer_id, merged_checkout_id?, lines_merged, lines_skipped}
```
`keep_both`: no merge; P stays active and is listed in `customer.checkouts_list` (storefront may offer "restore previous cart").

### 8.11 Recovery tokens & recovery

**Token format** (`rcv1.` + base64url(payload) + `.` + base64url(HMAC-SHA256(env_recovery_key, payload))):

```json
{ "c": "chk-uuid", "n": "<checkout.recovery_token nonce>", "src": "email", "iat": 1764670000, "exp": 1767262000 }
```
`env_recovery_key` is a per-environment secret (KMS), rotated yearly with 1 previous key accepted.

URL: render F05 `channel.url_templates.cart_recovery` with `{recovery_token}` = token, `{locale}` = checkout locale.

```
checkout.recovery_url(checkout_id, source)    # internal (F19 Liquid `checkout.recovery_url`) and Admin op
   ensure checkout.recovery_token nonce exists (generate on first use)
   return render(template, token = sign({c, n, src: source, iat: now, exp: now + recovery_token_ttl_days}))

checkout.recover(token, voucher_code?, request_principal):
   verify signature, exp → INVALID_TOKEN / TOKEN_EXPIRED
   c = checkout(payload.c); if !c or c.recovery_token != payload.n → INVALID_TOKEN
   if c.status == completed: error ALREADY_COMPLETED { order_status_url? only when principal is the order's customer }
   if c.status in (expired) or c.deleted_at: new = copy_lines(c, origin='recovery_copy'); mark; return new
   if c.customer_id is null:                                  # guest checkout: token holder had the email
        mark_recovered(c, payload.src); touch; return c
   if principal is customer c.customer_id: mark_recovered(c, src); return c
   # customer-owned checkout, other/unauthenticated device
   if settings.recovery_restores_customer_checkout == require_sign_in:
        return { requires_sign_in: true, email_hint: mask(c.email) }   # after sign-in storefront calls recover again
   new = copy_lines(c)  → new guest checkout: lines (non-gift), promo codes (re-validated), no email/addresses/gift cards/notes
   new.recovered_from_checkout_id = c.id ; mark_recovered(c, src) ; return { checkout: new, requires_sign_in_for_full_restore: true }

mark_recovered(c, src): if c.recovered_at null: c.recovered_at = now; c.recovery_source = src; emit checkout.recovered
```
Attribution: `checkout.completed` carries `recovered` and `recovery_source`; for copies, `recovered_from_checkout_id` is followed so F19 attributes revenue to the original journey.

**Code in the recovery link** (03 C-02, built with F19.15 part 1): the URL may carry `voucher=<code>`, which the storefront passes as `voucher_code` to `checkout.recover`. The code is applied like a normal promo code after the cart is restored or copied. A rejected code is reported in the response and never blocks the cart. A code assigned to an email or customer the checkout does not have yet is kept as pending (`checkout.pending_voucher_code`) and tried again when the email is set or the customer signs in. The response carries `voucher: {code, status: applied | pending | rejected, error_code} | null`; nothing is applied while `requires_sign_in` asks the shopper to sign in first, so the storefront passes `voucher_code` again afterwards.

### 8.12 Abandonment, expiry & cleanup jobs

```
abandonment_job (every 5 min, per env, batches of 1 000):
  for c where status='active' and abandonment_enabled(channel) and abandoned_at is null
          and last_activity_at < now − threshold(channel)
          and line_count_non_gift > 0 and (email not null or customer_id not null)
          and total_gross_amount ≥ min_value(channel) and abandoned_count < max_episodes
          and (c.last_abandoned_at is null or now − c.last_abandoned_at ≥ cooldown):
      if prices_expire_at < now: recalculate(c) (so payload values are fresh)
      c.abandoned_at = c.last_abandoned_at = now; c.abandoned_count += 1; ensure recovery nonce
      emit checkout.abandoned {checkout snapshot incl. lines (name, variant, sku, image, qty, unit_price, total),
                               totals, customer_id, email, locale, channel_id, recovery_url (src=email),
                               episode: c.abandoned_count, inactive_minutes}

touch (any storefront mutation or checkout.touch):
  last_activity_at = now ; expires_at = now + ttl(c)
  if abandoned_at not null: reactivated_at = now; abandoned_at = null; emit checkout.reactivated

ttl(c) = line_count == 0 ? expire_empty_after_hours
       : customer_id ? expire_customer_after_days : email ? expire_with_email_after_days : expire_anonymous_after_days

expiry_job (every 10 min):
  for c where status='active' and expires_at < now:
     F10.release_checkout(c); F13.release(c, 'checkout_expired'); F20.loyalty.checkout_release(c)
     F16.payment.release_checkout_funds(c) if transactions with authorized/charged amounts (per channel_payment_settings)
     c.status = expired ; emit checkout.expired
purge_job (daily):
  delete checkouts where (status='expired' and updated_at < now − purge_expired_after_days and F16 reports no unreleased funds)
                      or (status='completed' and completed_at < now − purge_completed_after_days
                          and no F10 reservations reference its lines (hold_for_payment)  )
  payment_transaction.checkout_id is SET NULL by FK on purge (transactions keep order_id)
```

### 8.13 Express checkout (Apple Pay / Google Pay / PayPal)

```
checkout.express_start(input{ checkout_id? | lines[], channel, gateway_config_id, method: apple_pay|google_pay|paypal, locale }):
   c = checkout_id ? load : create(origin='express', lines)
   recalculate(c)
   return { checkout_id, currency, country_code: channel.default_country,
            total: {label: store_name, amount: c.amount_due_amount},
            display_items: [ {label:"Subtotal", amount}, {label:"Discount", amount: −…}, {label:"Shipping", amount}, {label:"Tax", amount (net mode)} ],
            shipping_options: c.shipping_address ? available methods : [],
            requires_shipping: c.requires_shipping,
            gateway_data: F16.gateway_initialize_session(...) (merchant ids, PayPal order shell) }

checkout.express_update(checkout_id, { shipping_address_partial?: {country, country_area, postal_code, city},
                                       shipping_option_id?, promo_code? }):   # wallet callbacks; p95 < 1.5 s (Apple Pay 30 s hard limit)
   set shipping_address = partial (is_partial = true) — never overwrites a full address with less data unless changed by wallet
   if shipping_option_id: delivery_method_update(id) (pickup points/collect not offered in express v1)
   else if current delivery invalid or none: auto-select cheapest available method
   recalculate(c)
   errors: COUNTRY_NOT_SERVED → wallet error `shippingContactInvalid` (country); no methods → `addressUnserviceable`
   return { shipping_options:[{id, label: name, detail: ETA text, amount}], selected_option_id, display_items, total, errors[] }

checkout.express_finalize(checkout_id, { email, phone?, shipping_address (full, from wallet), billing_address?, customer_note? }):
   set fields (full address replaces partial; validation lenient for wallet-provided fields, still blocks unsupported country)
   recalculate ; if total changed vs last express_update total → return { total_changed: true } (wallet must re-show)
   return checkout (storefront then calls F16 transaction_initialize with wallet token, then checkout.complete)
```
PayPal server-side callbacks (PayPal calls merchant URLs for shipping changes): handled by the F16/F24 PayPal connector which invokes `checkout.express_update` internally and maps responses to PayPal's callback schema.

### 8.14 Rate limiting & bot protection

| Op | Limit (default) | Key |
|---|---|---|
| `checkout.create` | 30/min, 300/h | IP |
| line & address mutations | 120/min | checkout |
| `checkout.promo_code_add` | F13 limits (10/10 min per checkout, 30/10 min per IP) | |
| `checkout.gift_card_add` | F13 limits | |
| `checkout.complete` | 10/min per checkout, 60/h per IP | |
| `checkout.recover` | 30/min per IP | |
| express update | 60/min per checkout | |

```
captcha_required(c, op):
  mode = settings.captcha_mode
  off → false ; always → op in (create, complete) ; on_complete → op == complete
  risk_based → op == complete and (c.failed_payment_attempts ≥ captcha_risk_failed_payments
                                   or promo attempts (F13 counter) ≥ captcha_risk_promo_attempts
                                   or F04 IP reputation score ≥ high)
  if required and (c.captcha_verified_at is null or older than 30 min): problem CAPTCHA_REQUIRED; op requires captcha_token
verify(token): F04 bot-protection provider (e.g. Turnstile/reCAPTCHA/hCaptcha) server-side verify; success → captcha_verified_at = now
```
Provider config (site key, secret) lives in F04 environment bot-protection settings (shared with F10/F14).

---

## 9. API

### 9.1 Checkout representation (Storefront & Admin)

```json
{
  "id": "chk_5Fh2…",
  "status": "active",
  "channel": { "id": "chn_PL", "slug": "pl" },
  "currency": "PLN",
  "email": "anna@example.com",
  "customer": { "id": "cus_…", "first_name": "Anna" },
  "locale": "pl-PL",
  "lines": [
    { "id": "chl_1", "line_kind": "standard", "quantity": 2,
      "variant": { "id": "var_…", "sku": "TEE-NV-M", "name": "Navy / M", "product": { "id": "prd_…", "name": "Classic Tee", "slug": "classic-tee", "thumbnail": { "url": "…", "alt": "…" } } },
      "is_gift": false, "gift_promotion_rule_id": null, "bundle_parent_line_id": null,
      "unit_price": { "net": "64.39", "gross": "79.20", "tax": "14.81", "currency": "PLN" },
      "undiscounted_unit_price": { "net": "80.49", "gross": "99.00" },
      "compare_at_unit_price": "129.00",
      "total": { "net": "128.78", "gross": "158.40", "tax": "29.62", "tax_rate": "23.0000" },
      "undiscounted_total": { "net": "160.98", "gross": "198.00" },
      "discounts": [ { "name": "Winter sale −20%", "amount": "39.60", "source": "promotion" } ],
      "prior_unit_price": "79.20", "metadata": {}, "problems": []
    }
  ],
  "shipping_address": { "...": "Address VO", "is_partial": false },
  "billing_address": { "...": "Address VO" },
  "billing_same_as_shipping": true,
  "requires_shipping": true,
  "delivery": { "kind": "shipping", "method": { "id": "shm_…", "name": "DPD Courier", "carrier": "dpd" }, "price": { "net": "12.19", "gross": "14.99" }, "estimated_delivery": { "from": "2026-12-04", "to": "2026-12-05" }, "is_valid": true },
  "promo_codes": [ { "code": "WELCOME10", "status": "applied", "discount_amount": "25.00", "message": null } ],
  "gift_cards": [ { "last4": "4HTR", "applied_amount": "50.00", "status": "applied" } ],
  "store_credit": { "requested": true, "available": "20.00", "applied": "20.00" },
  "loyalty": { "applied_points": 500, "discount_amount": "25.00" },
  "discounts": [ { "scope": "order", "source": "voucher", "name": "Welcome −10%", "amount": "25.00", "voucher_code": "WELCOME10" } ],
  "totals": {
    "subtotal": { "net": "…", "gross": "…" }, "subtotal_undiscounted": { "net": "…", "gross": "…" },
    "line_discount": "…", "order_discount": "…",
    "shipping": { "net": "12.19", "gross": "14.99", "tax": "2.80", "tax_rate": "23.0000" }, "shipping_undiscounted": { "net": "…", "gross": "…" }, "shipping_discount": "0.00",
    "discount_total": "…", "tax_total": "…",
    "total": { "net": "…", "gross": "…" }, "total_undiscounted": { "net": "…", "gross": "…" },
    "gift_card_applied": "50.00", "store_credit_applied": "20.00", "amount_due": "102.39",
    "display_gross_prices": true, "tax_status": "calculated"
  },
  "payment": { "authorize_status": "none", "charge_status": "none", "authorized": "0.00", "charged": "0.00", "pending": "0.00" },
  "customer_note": null, "gift_message": null, "is_gift_wrapped": false, "purchase_order_number": null,
  "terms": { "mode": "checkbox_required", "url": "https://…/terms", "version": "2026-06", "accepted": false },
  "problems": [ { "code": "TERMS_NOT_ACCEPTED", "severity": "blocking", "scope": "checkout", "message": "…" } ],
  "can_complete": false,
  "prices_stale": false, "prices_expire_at": "2026-12-02T11:05:00Z",
  "reservation_expires_at": "2026-12-02T10:25:00Z",
  "metadata": {},
  "created_at": "…", "updated_at": "…", "last_activity_at": "…", "version": 17
}
```
Admin representation adds: `private_metadata`, `origin`, `price_hash`, `pricing_version`, `abandoned_at`, `abandoned_count`, `recovery` `{sent_count, last_sent_at, recovered_at, source, recovered_from_checkout_id}`, `attribution`, `ip_address` (masked unless `checkouts:read` + PII opt-in), `completion` `{attempts, last_error, auto_complete_at}`, `order_id`, `tax_error`, `transactions[]` (F16 summary), per-line `price_source`, `price_list`, `price_override`.

Storefront clients may request optional expansions: `available_delivery_methods`, `available_payment_methods` (F16), `available_collection_points`, `hints` (F13 near-miss hints), `recommendations(placement)` (F11).

### 9.2 Storefront operations

All require a publishable key for the checkout's environment & channel; customer token required when the checkout is attached to a customer (BR-F15-12). Every mutation accepts `expected_version` (optional) and returns the full Checkout (with `problems`) plus `errors[]`. Mutations touch activity (§8.12).

| Operation | Input | Output / notes | Errors |
|---|---|---|---|
| `checkout.create` | `channel`*, `lines[]` (optional, ≤ 100), `email`, `locale`, `shipping_address`, `billing_address`, `billing_same_as_shipping`, `customer_note`, `metadata`, `attribution`, `visitor_id`, `captcha_token`; with customer token: attaches customer (and merge rules) | Checkout | CHANNEL_INACTIVE, VARIANT_NOT_AVAILABLE, QUANTITY_INVALID, INVALID_EMAIL, CAPTCHA_REQUIRED, RATE_LIMITED |
| `checkout.create_from_order` | `order_id` (own, F18), `channel?` | Checkout with lines of the order that are still available (+ `skipped_lines[]` with reasons) | NOT_FOUND |
| `checkout.get` | `id`, `locale?`, expansions | Checkout (lazy recalculation if expired) | NOT_FOUND |
| `checkout.touch` | `id` | `{ last_activity_at, reservation_expires_at }` — keeps cart alive & reservations fresh (call on cart/checkout page view, ≤ 1/min) | |
| `checkout.lines_add` | `id`, `lines[{variant_id, quantity, metadata?, force_new_line?, bundle_choices?: [{choice_group_id, variant_ids[]}], added_from?, recommendation_placement_id?}]` | Checkout + `line_results[{input_index, line_id, quantity_added, error?}]` | VARIANT_NOT_AVAILABLE, QUANTITY_INVALID (details.max), MAX_LINES_REACHED, EARLY_ACCESS_REQUIRED, GIFT_CARD_LINE_INVALID, BUNDLE_CHOICES_INVALID |
| `checkout.lines_update` | `id`, `lines[{line_id, quantity, metadata?, variant_id?}]` | Checkout | LINE_NOT_EDITABLE (gift/component), QUANTITY_INVALID |
| `checkout.lines_delete` | `id`, `line_ids[]` | Checkout (a deleted rule gift line declines its rule) | LINE_NOT_FOUND, LINE_NOT_EDITABLE (component; the gift of a voucher goes with its code) |
| `checkout.gift_select` | `id`, `promotion_rule_id`, `variant_id` | Checkout | GIFT_NOT_SELECTABLE |
| `checkout.gift_decline` / `checkout.gift_restore` | `id`, `promotion_rule_id` | Checkout | |
| `checkout.email_update` | `id`, `email` | Checkout (emits `checkout.email_captured` first time) | INVALID_EMAIL, CHECKOUT_OWNED_BY_CUSTOMER (cannot change email of customer checkout when `use_account_email`) |
| `checkout.customer_attach` | `id` (customer token required) | Checkout + `merge_result {merged_checkout_id, lines_merged, lines_skipped}` | CUSTOMER_TOKEN_INVALID (no token), CHECKOUT_OWNED_BY_OTHER_CUSTOMER (admin path; on the Storefront another customer's checkout is NOT_FOUND per BR-F15-12), ACCOUNT_DISABLED |
| `checkout.customer_detach` | `id` | Checkout (customer cleared, email kept, store credit & loyalty removed, recovery nonce rotated) | |
| `checkout.shipping_address_update` | `id`, `address` (VO), `save_to_account?`, `validation: strict\|lenient` (lenient only if settings allow), `billing_same_as_shipping?` | Checkout (+ delivery revalidated) | ADDRESS_INVALID (field errors), COUNTRY_NOT_SERVED (as problem, mutation still succeeds) |
| `checkout.billing_address_update` | `id`, `address`, `save_to_account?`, `validation?` (as shipping); clears `billing_same_as_shipping` | Checkout | ADDRESS_INVALID |
| `checkout.address_from_account` | `id`, `address_id` (customer's), `type` shipping\|billing; checkout attached to the token's customer | Checkout | CUSTOMER_TOKEN_INVALID, NOT_FOUND (`address_id`), ADDRESS_INVALID |
| `checkout.delivery_methods` | `id` | `[{id, kind, name, description, price{net,gross}, estimated_delivery, carrier, requires_pickup_point, is_selected, metadata}]` | |
| `checkout.collection_points` | `id` | F10 `PickupPoint[]` (click & collect warehouses) | |
| `checkout.pickup_points_search` | `id`, `method_id`, `near`, `radius_km`, `limit` | F17 pickup points | METHOD_NOT_PICKUP |
| `checkout.delivery_method_update` | `id`, one of: `shipping_method_id` \| `external_method_id` \| `collection_point_warehouse_id` \| (`shipping_method_id` + `pickup_point_id`) | Checkout | DELIVERY_METHOD_NOT_AVAILABLE, PICKUP_POINT_INVALID, SHIPPING_NOT_REQUIRED |
| `checkout.delivery_method_clear` | `id` | Checkout | |
| `checkout.promo_code_add` | `id`, `code` | Checkout (code `applied`/`inactive` with message & hint) | F13 static voucher codes (§8.8.2 of F13), GIFT_CARD_INVALID (legacy path), VOUCHER_RATE_LIMITED |
| `checkout.promo_code_remove` | `id`, `code` | Checkout | NOT_FOUND |
| `checkout.gift_card_add` | `id`, `code`, `pin?` | Checkout | GIFT_CARD_INVALID, GIFT_CARD_RATE_LIMITED, MAX_GIFT_CARDS_REACHED, GIFT_CARD_CANNOT_PAY_FOR_GIFT_CARD |
| `checkout.gift_card_remove` | `id`, `last4` or `gift_card_id` (admin) | Checkout | |
| `checkout.store_credit_set` | `id`, `use`, `amount?` | Checkout | STORE_CREDIT_UNAVAILABLE, UNAUTHENTICATED |
| `checkout.loyalty_quote` / `_points_apply` / `_points_remove` / `_reward_apply` / `_reward_remove` | defined by **F20** §9 | Checkout | F20 codes |
| `checkout.details_update` | `id`, `customer_note`, `phone`, `locale`, `purchase_order_number`, `gift_message` | Checkout | TOO_LONG, PO_NUMBER_INVALID |
| `checkout.gift_options_update` | `id`, `gift_wrap: bool`, `gift_message` | Checkout (adds/removes gift_wrap line) | GIFT_WRAP_DISABLED |
| `checkout.terms_accept` | `id`, `version` | Checkout | TERMS_VERSION_MISMATCH |
| `checkout.acknowledge_price_changes` | `id`, `line_ids?` (all if omitted) | Checkout | LINE_NOT_FOUND |
| `checkout.gift_options` _(F30.6)_ | `id` | `{ gifts: [{promotion_rule_id, selected_variant_id, options: [{variant_id, product_name, variant_name}]}], message: {enabled, max_length} }` | NOT_FOUND |
| `checkout.discount_hints` _(F13.11; the §9.1 `discount_hints` field as its own read)_ | `id`, `locale?` | `{ hints: NearMissHint[] }` (F13 §8.13) | NOT_FOUND |
| `checkout.metadata_update` | `id`, `metadata` patch (public), `line_id?` | Checkout | METADATA_LIMIT |
| `checkout.payment_methods` | `id` | F16 `payment.available_methods(checkout)` (after `checkout.filter_payment_methods`) | |
| `checkout.complete` | `id`, `expected_total_gross?`, `accept_terms?`, `captcha_token?`, `metadata?`; `Idempotency-Key` header recommended | `{ order: {id, number, token, status, charge_status, authorize_status, status_url}, checkout }` | CHECKOUT_HAS_PROBLEMS {problems}, CHECKOUT_PRICE_CHANGED {old, new}, CHECKOUT_NOT_FULLY_PAID {amount_due, authorized, charged, pending}, PAYMENT_PENDING, COMPLETION_IN_PROGRESS, CHECKOUT_VALIDATION_FAILED, CHECKOUT_EXPIRED, INSUFFICIENT_STOCK, CAPTCHA_FAILED, EXTENSION_FAILED (tax), LOGIN_REQUIRED, IMPERSONATION_FORBIDDEN |
| `checkout.recover` | `token` | `{ checkout, requires_sign_in?, requires_sign_in_for_full_restore?, email_hint? }` | INVALID_TOKEN, TOKEN_EXPIRED, ALREADY_COMPLETED |
| `checkout.express_start` / `checkout.express_update` / `checkout.express_finalize` | §8.13 | §8.13 | COUNTRY_NOT_SERVED, DELIVERY_METHOD_NOT_AVAILABLE, ADDRESS_INVALID |
| `customer.checkouts_list` (F14 namespace, F15 resolver) 🔒 | `channel` | Active checkouts of the customer (persistent cart first) | |

**Storefront reaction to `checkout.complete` errors** (normative guidance for SDKs):

| Error | Recommended UX |
|---|---|
| CHECKOUT_HAS_PROBLEMS | Render problems per table §8.6; do not retry automatically |
| CHECKOUT_PRICE_CHANGED | Show new totals, require explicit confirmation, retry with new `expected_total_gross`; if payment already authorized and amount_due increased, initialize an additional transaction for the difference (F16) |
| CHECKOUT_NOT_FULLY_PAID | Continue payment flow for `amount_due − authorized − charged` |
| PAYMENT_PENDING | Show "processing" and poll `checkout.get` every 2–5 s up to 60 s; auto-completion finishes the order; then fetch order via `order.get_by_checkout` (F18) |
| COMPLETION_IN_PROGRESS | Retry after `retry_after` |
| INSUFFICIENT_STOCK | Show affected lines; payment remains authorized (released by policy if abandoned) |

### 9.3 Internal operations (in-process; also Admin ops flagged `internal` for apps building custom checkouts)

| Op | Caller | Input | Output |
|---|---|---|---|
| `checkout.prepare_for_payment` | F16 (transaction initialize) | checkout_id, amount requested | `{ amount_due, currency, problems, reservation_expires_at }` — forced recalc, reservations with payment TTL, F13 reserve; error if blocking problems (except payment ones) |
| `checkout.on_payment_status_changed` | F16 | checkout_id | recompute statuses, maybe schedule auto-complete (§8.9) |
| `pricing.calculate_document` | F18 (draft orders, order edits) | PricingSnapshot (order-shaped) with `surface = draft_order\|order_edit`, manual discounts | Same outputs as §8.1 (no persistence) — F18 persists into its own tables |
| `checkout.recovery_url` | F19 (Liquid), Admin | checkout_id, source | URL |
| `checkout.snapshot_for_message` | F19 | checkout_id, locale | lines/totals/recovery URL for templates |

### 9.4 Admin operations

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `checkout.list` | filter: `status[]`, `abandoned` (bool), `channel_ids`, `customer_id`, `email` (contains), `has_email`, `total_gross` range (requires channel/currency), `line_count` range, `last_activity_at` range, `created_at` range, `abandoned_at` range, `recovery_sent` (bool), `recovered` (bool), `has_problems`, `problem_codes[]`, `has_payments` (bool), `charge_status[]`, `origin[]`, `variant_id`, `product_id`, `promo_code`; sort: `last_activity_at`, `created_at`, `total_gross`, `abandoned_at`, `line_count`; search: email, id, customer name | page of Checkout (summary) | `checkouts:read` | — | — |
| `checkout.get` | id | Checkout (admin shape) | `checkouts:read` | — | NOT_FOUND |
| `checkout.events` | id | Timeline from `domain_event` (subject = checkout) + F16 transaction events + F19 messages for this checkout | `checkouts:read` | — | — |
| `checkout.create` (admin) | same as storefront + `customer_id` | Checkout (`origin = admin`) | `checkouts:write` | `checkout.created` | — |
| `checkout.update` (admin) | any storefront mutation fields (lines, addresses, delivery, codes, notes) | Checkout | `checkouts:write` | `checkout.updated` | as storefront |
| `checkout.line_price_override` | id, line_id, `unit_price` (entered basis) or null, `reason` | Checkout | `checkouts:write` (+ app) | `checkout.updated` | PRICE_OVERRIDE_NOT_ALLOWED (gift/component) |
| `checkout.recalculate` | id, `force` | Checkout | `checkouts:write` | `checkout.updated` (if changed) | — |
| `checkout.complete` (admin) | id, `payment_requirement_override: none` (requires also `orders:write`), `expected_total_gross` | Order summary | `checkouts:write` | as storefront | as storefront |
| `checkout.send_recovery` | ids (≤ 100), `channel: email\|sms`, `template_id?`, `note?` | `{ queued: n, skipped: [{id, reason: no_email\|no_consent\|completed\|cooldown}] }` | `checkouts:recover` | `checkout.recovery_requested` (F19 sends; transactional-vs-marketing classification per F19 settings) | — |
| `checkout.recovery_link` | id, source=`staff_link` | `{ url, expires_at }` (copy to clipboard for support chats) | `checkouts:recover` | — | — |
| `checkout.recovery_links_revoke` | id | Checkout (nonce rotated) | `checkouts:recover` | — | — |
| `checkout.convert_to_draft_order` | id, `keep_checkout` (default false → checkout expired) | F18 draft order `{id, number}` | `checkouts:write` + `draft_orders:write` | `checkout.converted_to_draft` (+ F18 draft events) | STATE_TRANSITION (completed) |
| `checkout.expire` | id(s) ≤ 100, reason | `{expired}` | `checkouts:delete` | `checkout.expired` | — |
| `checkout.metadata_update` | id, metadata / private_metadata | Checkout | `checkouts:write` | `checkout.metadata_updated` | — |
| `checkout.stats` | channel, period | `{ active_count, active_value, abandoned_count, abandoned_value, recovered_count, recovered_value, recovery_rate, conversion_rate }` | `checkouts:read` | — | — |
| `channel_checkout_settings.get` / `.update` | channel_id, fields (§5.6) | Settings | `checkouts:read` / `checkouts:configure` | `channel_checkout_settings.updated` | INVALID (ranges), DEPENDENCY (gift wrap variant not listed in channel), PLAN_LIMIT_EXCEEDED |

### 9.5 MCP specifics

- Tools mirror Admin ops: `checkout_list`, `checkout_get`, `checkout_events`, `checkout_send_recovery`, `checkout_convert_to_draft_order`, `checkout_expire`, `channel_checkout_settings_update`, …
- `readOnlyHint`: list/get/events/stats/recovery_link (no state change except none). `destructiveHint`: `checkout_expire`, `checkout_recovery_links_revoke`, `checkout_convert_to_draft_order` (expires checkout).
- `checkout_send_recovery` in MCP requires `confirm: true` when > 10 checkouts (agents must preview first).
- Composite tool `checkout_diagnose(id)` (read-only): returns problems with human explanations, last completion error, payment attempts (F16), price-change history (last 5 recalculation deltas from domain events), and suggested fixes.
- Composite tool `abandoned_carts_summary(channel, period)`: counts, value, top products left in carts, recovery performance.

### 9.6 Sync extension points (keys registered in F04 §9.6)

| Key | F15 role | Request `data` | Response | Failure |
|---|---|---|---|---|
| `checkout.calculate_taxes` | Invoked via F12 when `strategy = tax_app` | F04 schema: `document {type: checkout, id, channel, currency, prices_entered_with_tax, customer, ship_from, ship_to, bill_to, lines[{line_id, sku, variant_id, product_type, tax_class {id, code}, quantity, amount, undiscounted_amount, discounts[]}], shipping {amount, tax_class}, discounts (order-level, already allocated)}` | `{ lines: [{line_id, total_net, total_gross, tax_rate, tax_amount}], shipping: {net, gross, tax_rate, tax_amount}, exemption_applied?: bool }` | fail-closed for completion (BR-F15-25); flat-rate fallback per F12 |
| `checkout.filter_shipping_methods` | §8.4 | §8.4 | `{ excluded_methods: [{id, reason}] }` | fail-open |
| `checkout.filter_payment_methods` | F16 list for checkout | `{ checkout: {id, channel, currency, amount_due, lines summary, shipping/billing country, customer {id, group_slugs, orders_count}}, payment_methods: [{id, gateway, type, name}] }` | `{ excluded: [{id, reason}] }` | fail-open |
| `checkout.validate` | §8.8 step 4 | Full checkout snapshot (§8.8.2 shape) + `{ ip_address, user_agent, attribution }` | `{ valid: bool, errors: [{code (≤ 64, UPPER_SNAKE), message, field?}] }` | per subscription `failure_mode` (default fail-open) |
| `pricing.price_override` | §8.1 step 1 | `{ channel, currency, customer: {id, group_slugs}, lines: [{line_id, variant_id, sku, quantity, base_price}] }` | `{ lines: [{line_id, unit_price, reason?}] }` (omit line = keep base) | F12 `price_override_failure_mode` |

---

## 10. Events

### 10.1 Emitted

Payload = Checkout admin snapshot (lines, totals, problems summary) unless noted; PII per 01 §9.

| Event | Trigger | Notes | Consumers |
|---|---|---|---|
| `checkout.created` | create (any origin) | `origin`, `channel_id`, `customer_id`, `visitor_id` | W A N |
| `checkout.updated` | recalculation changed outputs, or lines/addresses/delivery/codes changed | `changes` (top-level scalars + `lines_changed: {added[], removed[], quantity_changed[]}`); throttled for A to ≤ 1 per 30 s per checkout (coalesced, last state) | W A |
| `checkout.email_captured` | first valid email | `{ checkout_id, email, customer_id?, channel_id, line_count, total_gross }` | A |
| `checkout.customer_attached` | attach | `{ checkout_id, customer_id, merged_checkout_id?, lines_merged }` | W A |
| `checkout.problems_changed` | blocking problem set changed | `{ checkout_id, added: [codes], removed: [codes] }` | W (opt-in) |
| `checkout.fully_authorized` | authorize_status → full (F16 recompute) | `{ checkout_id, amount_due, authorized }` | W |
| `checkout.fully_paid` | charge_status → full | `{ checkout_id, amount_due, charged }` | W |
| `checkout.abandoned` | §8.12 | lines with names, images (asset URLs), unit prices; `recovery_url`; `episode`; `inactive_minutes` | A W N |
| `checkout.reactivated` | activity after abandonment | `{ checkout_id, abandoned_at, reactivated_at }` | A |
| `checkout.recovery_requested` | staff/agent send | `{ checkout_id, channel: email\|sms, requested_by, recovery_url }` | A (F19 sends message) |
| `checkout.recovered` | first recovery-link use | `{ checkout_id, source, copy_checkout_id? }` | A N |
| `checkout.completed` | completion committed | `{ checkout, order_id, recovered, recovery_source, completed_by: shopper\|auto\|staff, payment_summary }` | W N A |
| `checkout.completion_failed` | completion error (auto or repeated ≥ 3 shopper attempts) | `{ checkout_id, code, auto, attempts }` | W (staff alert via F25) |
| `checkout.expired` | expiry/merge/admin | `{ checkout_id, reason: inactivity\|merged\|admin, merged_into? }` | W A |
| `checkout.converted_to_draft` | admin convert | `{ checkout_id, draft_order_id }` | W |
| `checkout.metadata_updated` | metadata-only change | | W |
| `channel_checkout_settings.updated` | settings change | changes | W |

### 10.2 Consumed

| Event | Source | Handling |
|---|---|---|
| `variant.price_changed`, `promotion.started/ended`, `voucher.*` (config), `price_list.*`, `shipping_method.*` | F07/F13/F12/F17 | Mark affected active checkouts `prices_expire_at = now` (batched) |
| `product.unpublished`, `variant.deleted`, `product.deleted` | F07 | Expire prices for affected checkouts (problems surface on next read) |
| `variant.out_of_stock` | F10 | Refresh stock problems lazily (no action) |
| `customer.group_membership_changed`, `customer.disabled`, `customer.merged` | F14 | Expire prices / re-validate / re-point & merge carts (§8.10 rules) |
| `customer.erased` | F14 | Delete active checkouts of the customer/email |
| `payment.transaction.*` | F16 | `checkout.on_payment_status_changed`; increment `failed_payment_attempts` on failure |
| `message.sent` (recovery templates) | F19 | `recovery_sent_count += 1`, `last_recovery_sent_at` |
| `order.created` (origin checkout) | F18 | Safety: if checkout not completed (crash), mark completed (§8.8.1) |
| `channel.deactivated` | F05 | No action (mutations blocked by BR-F15-01) |

---

## 11. Permissions

| Code | Grants |
|---|---|
| `checkouts:read` | List/get checkouts, events, stats, diagnose |
| `checkouts:write` | Admin create/update checkouts, line price overrides, recalculate, admin complete, convert to draft (with `draft_orders:write`), metadata |
| `checkouts:delete` | Expire checkouts |
| `checkouts:recover` | Send recovery messages, generate/revoke recovery links |
| `checkouts:configure` | Update `channel_checkout_settings` |

Channel-restricted roles (01 §10) see only checkouts of their channels. Apps that build custom checkouts typically need `checkouts:read`, `checkouts:write`. System role defaults: Store admin all; Order manager `checkouts:read/write/recover`; Customer support `checkouts:read/recover`; Marketing manager `checkouts:read/recover`; Read-only `checkouts:read`.

Storefront: anonymous (publishable key) for guest checkouts; customer token for customer-owned checkouts. Impersonation tokens: all ops except `checkout.complete` (unless F14 `impersonation_allow_checkout_completion`), loyalty redemption, store credit.

---

## 12. Dashboard UI

Navigation (F25): **Orders → Checkouts** (tabs: Active, Abandoned, Completed, Expired). Settings: **Channels → [channel] → Checkout** (channel settings page section). App extension mounts: `checkout.list.more_actions`, `checkout.detail.more_actions`, `checkout.detail.widgets`.

### 12.1 Checkouts list (`/orders/checkouts`)

**Header**: title "Checkouts", channel picker (required for value columns; "All channels" shows values in each channel currency), KPI strip for the selected period (default last 7 days): Active carts (count, value), Abandoned (count, value), Recovered (count, value, rate %), Checkout conversion %.

**Tabs / saved views**: Active · Abandoned · Recovered · Completed · Expired · With problems.

**Columns**

| Column | Default | Sortable | Notes |
|---|---|---|---|
| Checkout | ✔ | | Short id + origin icon (storefront/express/admin) |
| Customer / Email | ✔ | ✔ (email) | Name if customer, else email; "Anonymous" when none; guest badge |
| Channel | ✔ (all-channels view) | | badge |
| Items | ✔ | ✔ | line count (quantity in tooltip) + 3 product thumbnails |
| Value | ✔ | ✔ | `total_gross` (channel currency) |
| Status | ✔ | | Active / Abandoned (since …) / Completed (→ order #) / Expired |
| Last activity | ✔ | ✔ | relative |
| Recovery sent | ✔ (Abandoned tab) | | count + last sent date |
| Recovered | ✔ (Abandoned tab) | | ✓ with source icon |
| Payment | | | charge/authorize status pill (e.g. "Authorized – not completed" in red) |
| Problems | | | count of blocking problems with tooltip of codes |
| Created | | ✔ | |
| Promo codes | | | |

**Filters**: channel, status, abandoned (yes/no), value range, items range, last activity (presets), created date, abandoned date, has email, customer (picker), recovery sent (yes/no), recovered (yes/no), has problems / problem code multi-select, payment status (none / partial / authorized-not-completed / paid-not-completed), origin, product/variant contained, promo code.

**Bulk actions**: Send recovery email/SMS (modal: channel, template (F19 transactional or marketing recovery template), preview count of skipped with reasons), Expire (confirm), Export (F23).

**Row click** → detail. **Empty states**: Active: "No active carts right now." Abandoned: "No abandoned checkouts in this period. Abandonment is detected after {threshold} minutes of inactivity — [Change in channel settings]." Special alert banner when any checkout is **paid but not completed** for > 15 min: "2 checkouts have payments but no order — [Review]" (filter applied).

### 12.2 Checkout detail (`/orders/checkouts/:id`)

**Header**: "Checkout chk_…" + status pill (+ Abandoned badge with episode count), channel, created/last activity, customer link (or email), actions: **Send recovery** (modal), **Copy recovery link**, **Convert to draft order** (confirm: "The checkout will be closed and a draft order created with the same lines, addresses and discounts."), **Recalculate**, **More** ▾ (Revoke recovery links, Expire, View in API explorer, View customer, app actions). Completed checkouts show a banner "Completed → Order #1042" and read-only content.

**Left column**
1. **Lines table**: thumbnail, product/variant (link), SKU, kind badge (Gift, Gift wrap, Bundle ▸ expandable children), quantity, unit price (undiscounted struck-through when discounted), discounts (chips), total, problems icons per line; price source tooltip ("Price list: Wholesale 2026"); override indicator with reason; admin inline actions (when `checkouts:write` and active): edit quantity, override price (modal: amount, reason), remove.
2. **Totals breakdown** card: Subtotal (undiscounted) · Line discounts (expand to per-discount list) · Order discounts (expand) · Subtotal · Shipping (method, undiscounted, discount) · Taxes (per rate summary; "estimated" label; error banner if tax app failed) · Total · Gift cards (per card last4) · Store credit · **Amount due** · Authorized · Charged · Balance. Hash & calculation timestamp in footer (dev mode).
3. **Applied discounts** table: name, source (promotion/voucher/bundle/loyalty/price list/manual), scope, value, amount, code, link to source.
4. **Problems** panel: each problem with severity icon, message, scope reference, "since" time; info text on how the shopper sees it.
5. **Payments** (F16 widget): transactions with gateway, method (brand/last4), amounts, status, events timeline; actions per F16 permissions (void/refund for orphan payments).
6. **Events timeline**: domain events (created, lines changed, email captured, codes added/removed, delivery selected, problems changed, abandoned/reactivated, recovery sent (F19 message link with open/click status), recovered, completion attempts with errors, payment events).

**Right column**
- Customer card (name/email, guest/registered, orders count, link), contact phone.
- Shipping address (validation status), Billing address.
- Delivery: method/kind, carrier, pickup point (map thumbnail + address) or collection warehouse, ETA, validity.
- Promo codes with states & messages; gift cards; store credit; loyalty points.
- Notes: customer note, gift message, gift wrap, PO number, terms acceptance (version, time).
- Attribution: UTM, referrer, landing URL, visitor id (link to F19 profile).
- Metadata editor (public/private).
- Technical: origin, reservation expiry (F10), prices expire at, pricing version, IP (masked; reveal with PII permission), user agent.

**Send recovery modal**: channel (email/SMS, disabled if no phone/consent per F19 check result), template select, preview (rendered via F19 with this checkout), warning when a recovery was sent < 24 h ago, button **Send** → toast "Recovery email queued".

### 12.3 Channel checkout settings (`/settings/channels/:id/checkout`)

Sections & editors:

| Section | Fields (editor) | Validation messages |
|---|---|---|
| Customer access | Allow guest checkout (toggle); Block emails of disabled accounts (toggle); Cart merge on sign-in (radio: Merge carts / Keep both); Prefill addresses from account (toggle); Use account email (toggle) | — |
| Checkout fields | Phone (segmented: Hidden/Optional/Required); Company (segmented); VAT ID (Hidden/Optional/Required for companies); Billing address (Always/Only when payment method requires/Never); Address validation (Strict/Lenient/External service — disabled unless F24 connector installed); Customer note (toggle); Gift message (toggle + max length number); Gift wrap (toggle + variant picker filtered to service products listed in channel); PO number (Hidden/Optional/Required/Required for groups + group multi-select); Terms (None/Implicit/Checkbox required + URL + version) | "Gift wrap product must be available in this channel"; "Terms URL must start with https://"; "Changing the terms version requires all open checkouts to re-accept" (warning) |
| Limits | Max lines (number), Max quantity per line, Max promo codes (≤ F13 limit), Max gift cards, Allow store credit, Minimum order amount (money) + basis, Maximum order amount | "Maximum must be greater than minimum"; "Max promo codes cannot exceed the discount settings limit (N)" |
| Prices | Price refresh interval (minutes), Price change handling (Silent/Warn/Require acknowledgement) + threshold % | |
| Cart lifetime | Empty carts (hours), Anonymous (days), Guest with email (days), Signed-in (days), Purge expired after (days), Purge completed after (days) | ranges |
| Abandonment & recovery | Detect abandonment (toggle), Inactivity threshold (minutes; presets 30/60/120/1 440), Minimum value, Re-trigger cooldown (hours), Max episodes, Recovery link validity (days), Restore on other devices (Copy items only / Require sign-in) + link to F19 "Abandoned cart" journey template | "Threshold must be at least 15 minutes" |
| Completion | Payment required to place order (Full authorization / Full charge / Not required — shows warning "Orders can be created unpaid") ; Auto-complete paid checkouts (toggle) + delay minutes + cut-off date | Not required + F18 disallows unpaid → error "Enable unpaid orders in Order settings first" |
| Bot protection | Captcha (Off / Risk-based / On completion / Always) + risk thresholds; link to F04 bot-protection provider config | "Configure a captcha provider first" |

Save bar with diff summary; changes audited.

### 12.4 Customer detail integration (F14)

"Checkouts" tab uses the list component filtered by customer (Active & Abandoned), with Send recovery / Convert to draft actions.

---

## 13. Edge cases & failure modes

| # | Case | Handling |
|---|---|---|
| E1 | Two tabs add the same variant concurrently | Row lock on checkout during mutation; second request sums quantity; `expected_version` optional for clients wanting strictness |
| E2 | Price changes between add and completion | `PRICE_CHANGED` problem; completion recalculation uses new price; `expected_total_gross` mismatch → `CHECKOUT_PRICE_CHANGED` |
| E3 | Promotion ends during payment | Forced recalculation at completion; if total increases and payment authorized lower → `CHECKOUT_NOT_FULLY_PAID`; storefront collects difference via extra transaction (or voids & re-authorizes) |
| E4 | Voucher usage limit reached between reserve and commit | F13 `DISCOUNT_NO_LONGER_AVAILABLE` → rollback → re-price → `CHECKOUT_PRICE_CHANGED` |
| E5 | Gift card spent elsewhere meanwhile | `GIFT_CARD_INSUFFICIENT_BALANCE` at commit → re-price (tender reduced) → amount due increases → `CHECKOUT_NOT_FULLY_PAID` |
| E6 | Shopper pays (BLIK) and closes the browser | F16 webhook → payment status full → auto-complete (§8.9) |
| E7 | Auto-complete fails (stock gone, unpaid flow) | For paid checkouts stock never blocks (backorder); other failures (e.g. tax app down) retried by job every 5 min for 1 h, then alert + funds release policy |
| E8 | Process crash after order commit, before response | Retry `checkout.complete` returns existing order (status completed) |
| E9 | Process crash inside transaction | Rollback; stale `completing` lock recovered after 120 s (§8.8.1) |
| E10 | Tax app timeout during browsing | `TAX_CALCULATION_FAILED` (blocking) or estimated with fallback; browsing continues; completion blocked |
| E11 | Shipping address changed after payment authorization | Recalc may change totals; delivery invalid → problem; amount due changes handled as E3 |
| E12 | Delivery method disabled by merchant while selected | `DELIVERY_METHOD_INVALID`; shopper re-selects |
| E13 | Customer logs in on device B where an anonymous cart exists while device A has the customer cart | Merge into B's cart (current device), A's cart expires with `merged_into` (§8.10) |
| E14 | Customer attached checkout opened from recovery link on shared computer | Copy without PII (§8.11) |
| E15 | Checkout with only digital products | No delivery; `requires_shipping = false`; billing per settings; F10 not reserving untracked variants |
| E16 | Zero-total checkout (100 % voucher + free shipping) | Completes without transactions; F18 marks paid (charge_status full) |
| E17 | Gift card covers total partially; rest paid by card | amount_due = remainder; F16 transaction for remainder only |
| E18 | Currency of gift card differs | Gift card inactive (`currency_mismatch`) |
| E19 | Line variant deleted | `VARIANT_DELETED` blocking; storefront removes line |
| E20 | Channel deactivated with open checkouts | Mutations fail `CHANNEL_INACTIVE`; completion blocked; expiry proceeds |
| E21 | Max lines reached via merge | Extra lines skipped, reported in `merge_result.lines_skipped` |
| E22 | Bot creating thousands of checkouts | Rate limits per IP; captcha `always` mode; empty checkouts expire in 24 h; anonymous checkouts never reserve stock |
| E23 | Express callback slow due to external shipping app | Express update uses cached method list (≤ 2 min) when app latency > 1 s; returns within budget |
| E24 | Admin overrides price, then shopper edits quantity | Override kept (per unit); reason retained |
| E25 | Recovery link used after order completed | `ALREADY_COMPLETED`; storefront shows "Your order was already placed" |
| E26 | Customer erased with active checkout | Checkout deleted (F14 erasure section) |
| E27 | Partial address from Apple Pay lacks postal code (some countries) | Pricing uses country-level rates; completion requires full address from `express_finalize` |
| E28 | Payment transaction authorized on a checkout that then expires | F16 release funds after `checkout_ttl_before_releasing_funds_hours`; checkout purge waits for release |
| E29 | `allocate_on = payment` and checkout purge | Purge waits until F10 holds released (BR) |
| E30 | Bundle component out of stock | Parent line problem `INSUFFICIENT_STOCK` reported on parent with component details |

---

## 14. Non-functional

| Area | Requirement |
|---|---|
| Latency | `checkout.get` (fresh prices) p95 < 120 ms; mutations with recalculation p95 < 500 ms excluding sync webhooks (01 §15); `checkout.complete` p95 < 1.5 s excluding PSP/app calls; express update p95 < 1.5 s |
| Throughput | 200 checkout mutations/s per environment sustained; 50 completions/s with no oversell (F10 guarantees) |
| Consistency | Completion atomic (single DB transaction for order, discounts, tenders, checkout status) |
| Idempotency | `checkout.complete` naturally idempotent; all mutations accept `Idempotency-Key` (24 h) |
| Caching | `price_hash` skip; storefront CDN must not cache checkout responses (`Cache-Control: no-store`) |
| Retention | Active per lifetime settings; expired purged after 30 d; completed purged after 30 d (order snapshot remains); `ip_address`/`user_agent` cleared after 90 d |
| Security | Checkout ids unguessable; customer checkouts require token; recovery tokens signed (HMAC-SHA256, per-env key); no card data ever touches F15 (F16 hosted fields); PII in events per F04 rules |
| Observability | Metrics: recalculation latency per step, cache hit ratio, problems by code, completion success/failure by code, auto-complete backlog, paid-not-completed count, abandonment & recovery rates; traces per pipeline step |
| Limits | 500 lines, 100 lines per add call, 5 promo codes, 10 gift cards (setting caps), metadata 01 §4 |

---

## 15. Acceptance criteria

- **AC-F15-01** Given an empty anonymous checkout, When a published variant (price 99.00 PLN gross, 23 % VAT, gross channel) is added with quantity 2, Then `subtotal_gross = 198.00`, `subtotal_net = 160.98`, `tax_total = 37.02`, `amount_due = 198.00`, and no stock reservation exists (no email).
- **AC-F15-02** Given the same checkout, When an email is set, Then `checkout.email_captured` is emitted once and F10 reservations are created (channel reservations enabled).
- **AC-F15-03** Given an unchanged checkout read twice within `price_ttl_minutes`, Then the pipeline runs once (second read uses `price_hash`) and `prices_calculated_at` is unchanged.
- **AC-F15-04** Given a catalogue promotion that starts, When the checkout is next read, Then prices are recalculated, the line shows the discount, and `PRICE_CHANGED` (warning) appears with old/new unit price.
- **AC-F15-05** Given voucher WELCOME10 with min spend 150 and subtotal 100, When added, Then it is stored `inactive` with `VOUCHER_MIN_SPEND_NOT_REACHED` and becomes `applied` automatically when subtotal reaches 150.
- **AC-F15-06** Given a 50.00 gift card and total 120.00, Then `gift_card_applied = 50.00`, `amount_due = 70.00`, and `tax_total` equals the tax without the gift card.
- **AC-F15-07** Given a line with available 1 and quantity 3, Then problem `INSUFFICIENT_STOCK {available_quantity:1}` (blocking) is returned and `checkout.complete` fails with `CHECKOUT_HAS_PROBLEMS`.
- **AC-F15-08** Given a selected shipping method that the merchant disables, When the checkout is recalculated, Then `delivery.is_valid = false` and problem `DELIVERY_METHOD_INVALID`; selecting another method clears it.
- **AC-F15-09** Given amount due 200.00 and requirement full_authorization, When F16 shows authorized 200.00, Then `checkout.complete` creates exactly one order and returns it; a second call returns the same order with `already_completed: true`.
- **AC-F15-10** Given two concurrent `checkout.complete` calls, Then one creates the order and the other returns `COMPLETION_IN_PROGRESS` or the same order — never two orders.
- **AC-F15-11** Given amount due 0.00 (fully covered by gift card), When completed without transactions, Then the order is created and F18 shows charge_status `full`.
- **AC-F15-12** Given a BLIK payment charged via webhook while the shopper is gone and auto-complete enabled with delay 0, Then within 60 s the order exists and `checkout.completed {completed_by: auto}` is emitted.
- **AC-F15-13** Given an email-bearing checkout inactive for 61 minutes (threshold 60, value above minimum), Then `checkout.abandoned` is emitted exactly once with a recovery URL; activity afterwards emits `checkout.reactivated`; a new abandonment within 24 h is not emitted.
- **AC-F15-14** Given a recovery URL for a guest checkout opened on another device, Then `checkout.recover` returns the same checkout with lines, addresses and email, and `checkout.recovered` is emitted.
- **AC-F15-15** Given a recovery URL for a customer-owned checkout opened while signed out (setting copy_lines), Then a new checkout with the same lines and no email/address is returned with `requires_sign_in_for_full_restore = true`.
- **AC-F15-16** Given a customer with a persisted cart (2 lines) logging in on a device with an anonymous cart (1 overlapping line), When attached with strategy merge, Then the current checkout contains the union with summed overlapping quantity, the old cart is `expired` with `merged_into_checkout_id`.
- **AC-F15-17** Given a voucher whose usage limit is consumed by another order between reserve and commit, Then completion returns `CHECKOUT_PRICE_CHANGED`, no order is created, and the voucher is shown `inactive`.
- **AC-F15-18** Given express checkout with a partial Apple Pay address (country DE, postal code 10115) in a channel serving DE, Then `express_update` returns shipping options and totals within 1.5 s; a partial address in an unserved country returns `COUNTRY_NOT_SERVED`.
- **AC-F15-19** Given a checkout inactive beyond `expire_with_email_after_days`, Then it becomes `expired`, reservations and discount reservations are released, and `checkout.expired` is emitted; after `purge_expired_after_days` it is deleted.
- **AC-F15-20** Given `terms_mode = checkbox_required` and terms version bumped after acceptance, Then `TERMS_NOT_ACCEPTED` reappears.
- **AC-F15-21** Given a tax app timeout and no fallback, Then `tax_status = error`, problem `TAX_CALCULATION_FAILED`, and completion fails; browsing mutations still succeed.
- **AC-F15-22** Given the `checkout.validate` hook returns `{valid: false, errors:[{code:"PO_BLOCKED"}]}`, Then completion fails with `CHECKOUT_VALIDATION_FAILED` containing that error.
- **AC-F15-23** Given captcha mode risk_based and 3 failed payment attempts, Then `CAPTCHA_REQUIRED` problem appears and completion without a valid token fails.
- **AC-F15-24** Given staff converts an abandoned checkout to a draft order, Then F18 draft has identical lines/addresses/discounts, and the checkout is `expired` with `checkout.converted_to_draft` emitted.
- **AC-F15-25** Totals invariant: for any calculated checkout, `total_gross = subtotal_gross + shipping_gross`, `total_net = subtotal_net + shipping_net`, `tax_total = total_gross − total_net`, `amount_due = total_gross − gift_card_applied − store_credit_applied`, and Σ allocations of each order-scope discount = its amount.

---

## 16. Build slices

| Slice | Scope | Depends on | Done when |
|---|---|---|---|
| **F15.1** Checkout core schema & lines | `checkout`, `checkout_line`, `channel_checkout_settings` (defaults), create/get/lines add/update/delete, email, metadata, line validation (F07), activity/expiry fields; base prices (listing) only; no taxes/discounts (totals = base) | F05, F07, F04 core | Storefront ops for lines; AC-F15-01 (without tax) |
| **F15.2** Pricing pipeline skeleton | §8.1 orchestration with pluggable steps, price hash & expiry, totals fields, rounding invariants, `checkout_discount` persistence; stub adapters for F12/F13/F17 (identity) | F15.1 | AC-F15-03, AC-F15-25 with stubs |
| **F15.3** Addresses & customer | shipping/billing addresses with validation, customer attach/detach, cart merge, access model (BR-F15-12), address from account | F15.1, F14.3 | AC-F15-16 |
| **F15.4** Taxes & price lists integration | F12 price lists (step 1), tax calculation incl. `checkout.calculate_taxes` app path, tax status & problems | F15.2, F12 | AC-F15-01 (full), AC-F15-21 |
| **F15.5** Discounts, codes, gift lines, tenders | F13 engine integration (steps 2–5, 8), promo codes, gift lines, gift cards, store credit, F20 loyalty two-pass | F15.2, F13, F20 (optional; loyalty step disabled until available) | AC-F15-04, 05, 06 |
| **F15.6** Delivery | available methods (F17 + filter hook + click & collect + pickup points), selection, validation, quote in pipeline | F15.2, F17, F10 | AC-F15-08 |
| **F15.7** Inventory & problems | F10 reservation interplay, full problems catalog, volatile problem refresh, acknowledge price changes | F15.5, F15.6, F10 | AC-F15-02, 07 |
| **F15.8** Completion | completion algorithm, lock & stale recovery, payment sufficiency (F16 summary contract; stub "always paid" until F16), F18 order creation contract, F13 commit, F20 commit, address saving, idempotency | F15.7, F18 (create_from_checkout), F16 summary | AC-F15-09, 10, 11, 17, 22 |
| **F15.9** Payments coupling & auto-complete | `prepare_for_payment`, `on_payment_status_changed`, statuses, `checkout.fully_*` events, auto-complete job, paid-not-completed alerts | F15.8, F16 | AC-F15-12 |
| **F15.10** Abandonment, recovery, expiry | abandonment job, reactivation, recovery tokens/URLs, recover op (guest/customer/copy), expiry & purge jobs, `checkout.*` events for F19 | F15.8, F05 URL templates | AC-F15-13, 14, 15, 19 |
| **F15.11** Express checkout | express start/update/finalize, partial addresses, wallet error mapping | F15.6, F16 (wallet gateways) | AC-F15-18 |
| **F15.12** Extras & abuse | gift message/wrap, PO number, terms, min/max order amounts, `checkout.validate` hook, captcha modes, rate limits, `pricing.price_override` hook | F15.8, F04 bot protection | AC-F15-20, 22, 23 |
| **F15.13** Admin API & MCP | list/get/events/stats/send recovery/links/convert to draft/expire/settings; MCP composite tools | F15.10, F18 drafts | AC-F15-24 |
| **F15.14** Dashboard | checkouts list, detail, channel checkout settings UI | F15.13, F25 | UI per §12 |
| **F15.15** F18 reuse | `pricing.calculate_document` for draft orders / order edits (no persistence, manual discounts) | F15.5, F15.6 | F18 draft pricing parity tests |

Parallelization: after F15.2, slices F15.3/4/5/6 in parallel; F15.10, 11, 12 in parallel after F15.8/9.

**F15.15 as built (2026-12-18).** `pricing.calculate_document` is an in-process function (`calculateDocument`, `apps/api/src/checkout/pricing/document.ts`), not a registry operation. It runs on the checkout's `PricingSteps` (`resolveCheckoutDependencies()`: catalog, base prices, F13 discounts, delivery, taxes) with an order-shaped document `{surface: draft_order|order_edit, channel, currency, customer, lines [{line_id, variant_id, quantity, price_override?, frozen_unit_price?, snapshot_unit_price?, snapshot?}], voucher_codes, manual_discounts, shipping/billing address, delivery {option_id, method_id?, price_override?}}` and returns the §8.1 step 1–7 result: per line the product facts, `price_source` (`override` › `frozen` › `price_list` › `listing`), base/catalogue/undiscounted/total amounts and tax, `purchasable` with the reason, the totals, the AppliedDiscounts, the code states, the delivery state (`not_required`, `missing`, `invalid {reason}`, `valid {option, snapshot, price, overridden}`; the option is checked with F17 `delivery.validate`) and the tax status. `PricingContext` gained `surface` and `manualDiscounts` (passed to F13 `discount.evaluate`). No checkout row, no reservations (F18 allocates at completion), no tenders and no persistence. Pickup-point options are not offered to documents (they need the shopper's point). Step 6 is the same F12 step as a checkout, so F12.5 exemptions (from the document's customer) and F12.4 reverse charge (the billing address `vat_id`; the validation is recorded with subject `order`, `ord_…`) apply to documents too; the F15.12 checkout limits, terms and PO-number rules do not (staff documents). A document with `promotions = false` (F18.12 exchange orders) skips F13 entirely: no promotions, codes, staff discounts or shipping discounts. The document may carry `noShipping` (F18 BR-F18-23): then nothing requires shipping, no delivery is priced and `totals.requiresShipping` is false.

**Build notes (implementation, F15.1–F15.4)**

- **Operation names.** The operation registry names an operation once for both surfaces, so the Admin operations own the `checkout.*` names that exist on both (`checkout.get`, `checkout.create`, `checkout.metadata_update`, `checkout.complete`; MCP tools `checkout_get`, …). Their Storefront twins in §9.2 are `storefront_checkout.create`, `storefront_checkout.get` and `storefront_checkout.metadata_update` (the F07 `storefront_product.*` / F14 `storefront_customer.*` convention); Storefront-only operations keep the §9.2 names (`checkout.lines_add`, `checkout.touch`, …). Paths are unchanged (`POST /storefront/api/checkout`, `GET /storefront/api/checkout/{id}`). The Admin `checkout.get` arrives with F15.1 (read only, no recalculation); the rest of §9.4 stays with F15.13.
- **Ports.** F15 reads F07 through `CheckoutCatalog` (`apps/api/src/checkout/ports.ts`, implemented by F07 in `products/checkout-catalog.ts`). The §8.1 steps are pluggable ports (`checkout/pricing/steps.ts`: `BasePrices`, `DiscountEngine`, `DeliveryQuotes`, `TaxCalculator`, `Tenders`) with identity adapters (listing price, no discount, no delivery, no tax, no tender) until F15.4–F15.6 bind F12/F13/F17.
- **Audit.** Storefront checkout mutations are shopper actions, not admin mutations (F02 §3 "Audit log entry"), and are not audited; their trail is the `checkout.*` events. Admin mutations (F15.13) are audited.
- **`checkout_discount`** has no public prefix (02): the representation's discount `id` is its `engine_ref` (`ad_<n>`), stable within one calculation. Rows are replaced when a recalculation changes outputs (totals, line prices, problems or the applied discounts); `pricing_version` increments only then. An unchanged `price_hash` before `prices_expire_at` skips the pipeline (mutations and reads alike), so `prices_calculated_at` stays.
- **Not yet in F15.1:** `checkout.reactivated` on touch (F15.10), F10 reservations on line changes (F15.7).
- **F15.3 customers port.** F15 reads F14 through `CheckoutCustomers` (`checkout/ports.ts`, implemented by F14 in `customers/checkout-customers.ts`): customer status, email and default address ids, and one address of a customer's book. Address validation reuses F14 §8.2 (`cleanAddress`); field errors are re-raised as `ADDRESS_INVALID` with the input path (`address.postal_code`, `shipping_address.city`). `validation_mode = external` validates strictly until an F24 address-validation connector exists (fail-open to strict). Hidden fields (`require_phone`/`company_field`/`vat_id_field = hidden`) are dropped; `company_field = required` and `vat_id_field = required_for_company` are field errors in strict mode.
- **F15.3 local phone numbers.** Address phones go through F14 `normalize_phone` with the address country as `default_country` (F14 §8.1 as built: `061 123 456` in BA is stored `+38761123456`). The delivery phone of `checkout.set_delivery` is read in the shipping address country, else the channel's `default_country`; a number that does not normalize is kept as given (F17 only checks that it is present).
- **F15.3 address problems** are collected by the pipeline from the stored checkout (`checkout/addresses.ts`): `SHIPPING_ADDRESS_REQUIRED`, `SHIPPING_ADDRESS_INCOMPLETE`, `COUNTRY_NOT_SERVED` (F05 `channel_country`), `BILLING_ADDRESS_REQUIRED` (`always`), `PHONE_REQUIRED`, `ADDRESS_INVALID` (warning, lenient) and `CUSTOMER_DISABLED`. `channel_country` and the customer's status are not price-hash inputs; their problems refresh with the next recalculation (at the latest at `prices_expire_at`).
- **F15.3 attach.** `storefront_checkout.create` with an `X-Customer-Token` attaches at once (§8.10, merge included). A default address that fails the channel's validation is not prefilled. Merge copies only standard, non-gift, non-override lines with a variant (others are counted in `lines_skipped`); the expired cart keeps its lines.
- **F15.3 stubs / later slices:** promo codes of the merged cart are not carried over until F15.5 (F13 re-validation), nor are loyalty holds removed on detach (F15.5/F20); reservations of the merged cart are released with F15.7 (F10); `require_billing_address = when_payment_requires` raises no problem until F15.9 binds the F16 method flag; click & collect without shipping address (BR-F15-33) arrives with F15.6. F14 `customer.token_create` accepts `checkout_id` but does not attach yet: until F14 calls `checkout.customer_attach` in-process, storefronts call it after sign-in. Address saving on completion is F15.8.

- **F15.4 step 1 (F12).** `PriceListCheckoutPrices` (`price-lists/checkout-prices.ts`, F12's adapter of the `BasePrices` port) runs F12 `price.resolve` per aggregated variant quantity with the cart's lines (product-basis tiers) and the customer's groups; else the F07 listing. A list with `report_as_discount` prices the line at its list price; the `source = price_list` AppliedDiscount (listing − list price) is added with the F13 step in F15.5. Hash input: the customer's group ids and the last change of the channel's active lists, entries and assignments.
- **F15.4 step 6 (F12).** `CheckoutTaxes` (`taxes/checkout-taxes.ts`) runs F12 §8.5: tax address = shipping for shippable carts, else billing, else the channel default country (`tax_status = estimated`, info problem `TAX_ESTIMATED`). For a `tax_app` channel with an address it calls the `CheckoutTaxApp` port (the `checkout.calculate_taxes` sync call); a rejection with `tax_app_failure_policy = block` gives `tax_status = error`, `tax_error.code = TAX_APP_FAILED` and the blocking `TAX_CALCULATION_FAILED` (BR-F15-25, AC-F15-21); `fallback_flat_rates` uses flat rates flagged `estimated`. An engine error (e.g. `missing_rate_policy = error`) is a tax error too. Undiscounted net/gross are scaled from the discounted result (equal until F15.5 discounts). Hash input: `channel_tax_config.version`, `tax_configuration.version`, last rate change.
- **F15.4 stubs:** F12.6 has not built the tax app extension point, so `NoCheckoutTaxApp` answers "no app connected" and a `tax_app` channel falls back to flat rates (as `tax.calculate` does) until F12.6 binds `CheckoutTaxApp`; the 5-minute result cache, `tax.calculation_failed` and the request shape of §8.5.1 (customer, VAT id, exemptions) come with it. Tax exemptions (F12.5) and the pickup tax address (click & collect, F15.6) are not passed yet. Completion failing on `TAX_CALCULATION_FAILED` is enforced by F15.8 (problems are blocking now; `can_complete = false`). The F15.1 `checkout-core.test.ts` keeps AC-F15-01 without tax by injecting the identity tax step; `checkout-taxes.test.ts` covers AC-F15-01 with tax.

**Build notes (implementation, F15.5)**

- **F13 adapters** (`apps/api/src/discounts/checkout-discounts.ts`, bound in `checkout/ports.ts`): `EngineCheckoutDiscounts` runs steps 2–4 (`evaluate_items_and_order`) and step 5 (`evaluate_shipping`, which also refreshes the code states: a shipping code applies only there) on the engine context of the checkout (`discount.evaluate` input built from the stored checkout: lines at their step-1 price, customer, shipping country and method, attached codes, declined and selected gifts, metadata); `StoreCreditTenders` is step 8 (`applyStoreCreditTender`); `F13CheckoutDiscountServices` gives code entry (`discount.validate_code` in-process, attempt limits included) and the redemption services (`releaseCheckout` on code removal; `reserveDiscounts` and `commitDiscounts` for F15.8/F15.9, built from the stored `checkout_discount` rows and the applied codes). Hash input of the discount step: the last change and count of `promotion`, `voucher`, `voucher_code` and `discount_settings`; usage by other checkouts is not a hash input (the price TTL and the forced recalculation at completion catch it).
- **Operations:** `checkout.promo_code_add` (`POST /checkout/{id}/promo-codes`), `checkout.promo_code_remove` (`POST /checkout/{id}/promo-codes/remove`, NOT_FOUND when not attached), `checkout.store_credit_set` (`POST /checkout/{id}/store-credit`, `use`, `amount?`). The channel's `max_promo_codes` is checked before F13 (VOUCHER_MAX_CODES_REACHED `{max}`); a static failure answers the F13 code (an engine-only code becomes VOUCHER_NOT_FOUND). Store credit needs the X-Customer-Token of the checkout's customer (UNAUTHENTICATED) and `allow_store_credit` (STORE_CREDIT_UNAVAILABLE).
- **Representation:** `promo_codes[] {code, status, error_code, discount_amount}` (no `message`/hint until F13 hints and the F26 renderer) and `store_credit {requested, requested_amount, applied}` (no `available` yet).
- **Code states (§7.3):** `promo_codes` stores raw `voucher_code_id`/`voucher_id`. Each recalculation takes the engine's code states: `invalid` (expired, used up, voucher paused) removes the code, `applied → inactive` keeps it; both raise `VOUCHER_INVALIDATED` (warning, `details {code, error_code, removed}`). Requested store credit that pays nothing for another reason than no balance raises `STORE_CREDIT_UNAVAILABLE` (warning, `details.reason` = the F13 inactive reason).
- **Gift card tenders (port of our F15.5 work onto F13.12):** `checkout.gift_card_add` (`POST /checkout/{id}/gift-cards`, `code`, `pin?`) and `checkout.gift_card_remove` (`POST /checkout/{id}/gift-cards/remove`, `last4`) over `checkout_gift_card` (§5.5). The lookup is F13's (`discounts/checkout-gift-cards.ts` `findAttachableGiftCard`, through `CheckoutDiscountServices.findGiftCard`): the §8.11.2 failure layers (IP, checkout, customer), the PIN check shared with `gift_card.check_balance` (`verifyCardPin`), the constant-time floor, and one answer, GIFT_CARD_INVALID, for unknown codes, wrong or missing PINs and cards that cannot pay in the checkout's currency and channel (BR-F15-36); attaching an attached card again is a no-op; `max_gift_cards` → MAX_GIFT_CARDS_REACHED (`details.max`). The promo code box attaches a code F13 recognises as a gift card (§8.7 legacy path). Step 8 (`CheckoutTenders`, replacing `StoreCreditTenders`) runs F13 `applyGiftCardTenders` in attach order with Σ gift-card product lines (BR-F13-38), then store credit on what is left; each row stores `applied_amount`, `status`, `inactive_reason` (F13 reasons mapped: `no_balance → zero_balance`, `not_active`/`locked`/`pin_required → deactivated`; a card with nothing left to pay is `not_needed`) and `balance_snapshot_amount`. A card that paid and now pays nothing (other than `not_needed`) raises GIFT_CARD_INVALIDATED (warning, `details {last4, reason}`). Hash input: the attached card ids in order (pipeline version 6). Representation: `gift_cards[] {last4, status, inactive_reason, applied_amount}`. Completion debits the applied cards in F13 `commitDiscounts` (GIFT_CARD_INSUFFICIENT_BALANCE re-prices, §13 E5) and hands `giftCardApplied` to F18, which stores `gift_card_tender_amount` and lowers the charge basis. Cancelling the order credits the cards back through F18's existing `OrderDiscountReleases` → F13 `releaseOrder`. Admin precise refusal codes and `gift_card_id` removal (§9.2) are not built.
- **Gift lines (port of our F15.5 work):** the engine now gets `is_gift` per line and returns `gift_lines`; after steps 2–4 the pipeline syncs the gift lines (one per rule or voucher and variant, quantity from the reward; a gift variant the channel does not list gets none) and, when the set changed, runs once more (pipeline version 7). The gift reward is a line discount of its gift line (100 %, total 0); a gift line never counts toward `minimum_order_amount`, also not under `subtotal_before_discounts` (F15.12). `free_gift` voucher gifts name the voucher (`checkout_line.gift_voucher_id` and the `checkout_line_gift_source` check) and cannot be deleted as lines (LINE_NOT_EDITABLE; removing the code removes them). `checkout.gift_decline` / `gift_restore` edit `declined_gift_rule_ids` (no-op when already so), `checkout.gift_select` stores the choice in `selected_gift_variants` and takes back a decline; GIFT_NOT_SELECTABLE when the engine then gives no gift line of that rule with that variant (the mutation rolls back). The line representation carries `gift_promotion_rule_id` (public `prr_` id) so a storefront can decline or choose. NOT_FOUND for a `promotion_rule_id` that is not a promotion rule id (the rule itself is not looked up in F13's tables).
- **Stubs / later:** the F12 `report_as_discount` price-list AppliedDiscount (the price list provenance is not passed to the engine yet); F20 loyalty (points and rewards added by F20.9, see below); F13 near-miss hints; the promo attempt counter for risk-based captcha; carrying the merged cart's codes over (F15.3 note).

**Build notes (F20.9 loyalty points in the checkout, added by the loyalty track)**

- **Port:** `CheckoutLoyalty` (`checkout/ports.ts`), late-bound to F20's `LoyaltyCheckoutService` (Nest token `CHECKOUT_LOYALTY`) like F16; without the loyalty module there are no points (`NoCheckoutLoyalty`). It is also the pipeline's optional step `loyalty` (`PricingSteps.loyalty`).
- **Step 4b:** after the F13 discounts the pipeline calls `loyalty.requote(ctx, discountable)` (discountable = what F13 left of the lines it priced, without gift lines and gift card products) and turns the hold into one order-scope AppliedDiscount `source = loyalty`, `source_id` = the held `loyalty_redemption` (`lrd_`), `value_type = fixed`, `application_count` = points, allocated over those lines by their amounts (01 §6.1). Requote may lower or release the hold, never raise it. The F13 second pass of §8.1 (loyalty fed back into F13 thresholds) is not done: loyalty is applied after the engine and reduces only the tax base. §8.2 hash: `loyalty:{hold id}:{points}`.
- **Operations (defined by F20 §9, served by the checkout):** `checkout.loyalty_quote` (GET `/checkout/{id}/loyalty`), `checkout.loyalty_points_apply` (POST `/checkout/{id}/loyalty/points`, `points`; a request over the cap is refused with LOYALTY_REDEMPTION_LIMIT and nothing changes) and `checkout.loyalty_points_remove` (POST `/checkout/{id}/loyalty/points/remove`); signed-in shopper of the checkout only. The `Checkout` resource has no `loyalty` block yet: the discount is in `discounts` and the points in the quote.
- **Lifecycle:** completion commits the hold in the order transaction after the F16 reassignment (§8.8 step 7); expiry releases it (§8.12); a hold of another customer (detach, attach) is released by the next requote.
- **Rewards (F20 BR-F20-32, pipeline version 8):** `checkout.loyalty_reward_apply` and `checkout.loyalty_reward_remove`; step 4b takes the held rewards before the points. An order reward is an order-scope AppliedDiscount like the points without `application_count`; `free_shipping` is a shipping-scope one after F13's; a free product is a gift line with `gift_loyalty_redemption_id` (`checkout_line_gift_source`: exactly one source per gift), not priced by F13, removed only with its reward. The quote answers `rewards`. Problems `LOYALTY_REWARD_REMOVED` and `LOYALTY_POINTS_REDUCED` (warnings). Rules: F20 "F20.9 as built (part 2)".
- **Early access (F20 BR-F20-47):** `CheckoutCatalog.variants` takes the customer of the checkout; a product a loyalty tier may buy before it goes on sale is purchasable for its members, and EARLY_ACCESS_REQUIRED (error and blocking line problem, `details.tier`, `details.opens_at`) for the others while that window is open.

**Build notes (implementation, F15.6)**

- **Operations** use the F17 contract names (F17 §16 "Contract names for F15"): `checkout.delivery_options` (`GET /checkout/{id}/delivery-options`), `checkout.set_delivery` (`POST /checkout/{id}/delivery`), `checkout.delivery_clear` (`POST /checkout/{id}/delivery/clear`). `checkout.collection_points` and `checkout.pickup_points_search` are not built (collection points are options of `delivery_options`; F17 `pickup_point.search` serves the map).
- **F17 adapter** `apps/api/src/shipping/checkout-delivery.ts` (`F17CheckoutDelivery`, bound in `checkout/ports.ts` as `deps.delivery` and as pipeline step 5): §8.4 context from the checkout (shipping address as destination, shippable lines, subtotal after discounts); `list`, `validate` (`validateSelection` + `snapshot`) and `quote`. Step 5 re-quotes the selection on every recalculation; an option F17 no longer offers keeps its last price, is stored `is_valid = false` with F17's reason and raises `DELIVERY_METHOD_INVALID` (blocking). No selection on a cart that ships raises `DELIVERY_METHOD_REQUIRED` (blocking); a selection on a cart with nothing to ship is deleted (§7.4 valid → none). Hash input: the selection (option, pickup point) and the last change of zones, methods and listings.
- **Click & collect (BR-F15-33):** with a `click_and_collect` selection a missing shipping address is not a problem; the pickup warehouse address is the tax address when there is no billing address (BR-F12-43, one-line change in `taxes/checkout-taxes.ts`).
- **Representation:** `delivery {kind, option_id, name, carrier, price, estimated_delivery, pickup_point, is_valid, invalid_reason}`; the taxed price stays in `totals.shipping`.
- **Later:** F17 app filter webhooks and app methods flow through `list`/`quote` unchanged (F17.6); `available_delivery_methods` expansion; the shipping address clearing a `shipping` selection (§7.4) is covered by re-quote invalidation instead of deletion.

**Build notes (implementation, F15.7)**

- **F10 port** `CheckoutStock` (`checkout/ports.ts`; implemented by F10 in `inventory/checkout-stock.ts` over `reservationService`): `reserve` (`reserve_checkout`, idempotent re-sync), `refresh` (`refresh_reservations`), `release` (`release_checkout`). The pipeline re-syncs on every run (lines with a variant, bundle components with their parent, the shipping destination or the click & collect warehouse, `authenticated` = customer attached, `has_email`); F10 decides per channel whether guests and signed-in shoppers reserve and only checks otherwise. Its problems become line problems 1:1 (`INSUFFICIENT_STOCK`, `PREORDER_LIMIT_REACHED`, `NOT_DELIVERABLE`, blocking, `details {required_quantity, available_quantity}`).
- `checkout.touch` (outside its 60 s throttle) extends the reservations and returns `reservation_expires_at`; the merged cart of §8.10 gives its units back. There is no `reservation_expires_at` column: the expiry is F10's.
- **Not built yet:** volatile problem refresh on reads with fresh prices (stock problems change only on recalculation: mutations, the hourly hash bucket and the price TTL), release on expiry (F15.10 job). `PRICE_CHANGED` and `checkout.acknowledge_price_changes` came later (next notes). Tests of other slices inject `NoCheckoutStock`.

**Build notes (implementation, `PRICE_CHANGED` — added after F15.7)**

- **BR-F15-26 as built.** Pipeline step 1–4 compares each line's catalogue unit price (step 1 with catalogue promotions, in the channel's entered basis; before order-level discounts, so an order promotion or code is never a price change) with `prior_unit_price_amount`, which the first calculation of a line sets to that price. A move above `price_change_threshold_percent` (|Δ| / prior × 100 > threshold) raises the line problem `PRICE_CHANGED` `{old_unit_price, new_unit_price}` (currency decimals): `warning` under `warn`, `blocking` under `require_acknowledgement`, nothing under `silent`. Gift, bundle component and price-override lines are left out. The problem is computed on recalculation only; a catalogue or promotion change is a hash input (listing `updated_at`, F13 config version), so the next read past the price TTL shows it (AC-F15-04, `checkout-price-changes.test.ts`).
- **`checkout.acknowledge_price_changes`** (`POST /checkout/{id}/acknowledge-price-changes`, `line_ids?` = all; LINE_NOT_FOUND) clears the lines' prior price and forces a recalculation, which sets it to the current price and drops the problem. `prior_unit_price_amount` is not a hash input, hence the forced run (`MutationResult.force`).
- **Not built:** the volatile problem refresh on reads with fresh prices (stock and `CUSTOMER_DISABLED` every 30 s, `problems_refreshed_at`) stays deferred: it needs an F10 `check_lines` on the `CheckoutStock` port and a new column.

**Build notes (implementation, F15.8)**

- **Operation:** `storefront_checkout.complete` (`POST /checkout/{id}/complete`) and the Admin `checkout.complete` (same path on the Admin surface, `checkouts:write`; `payment_requirement_override: none` also needs `orders:write`, else PERMISSION_DENIED; output carries the admin checkout view; `completed_by: staff`). Output `{order {id, number, token, status}, checkout, already_completed}`. New errors CHECKOUT_HAS_PROBLEMS `{problems}`, CHECKOUT_PRICE_CHANGED `{old, new}` (also for F13 `DISCOUNT_NO_LONGER_AVAILABLE`/`STORE_CREDIT_INSUFFICIENT` between reserve and commit, `{reason}`), CHECKOUT_NOT_FULLY_PAID `{amount_due, authorized, charged, pending}`, PAYMENT_PENDING, CHECKOUT_EXPIRED. Event `checkout.completed {checkout_id, order_id, channel_id, customer_id, email, total_gross, currency, completed_by}`.
- **Lock (deviation from §8.8 step 1):** the operation runs in the request's transaction with the checkout row locked `FOR UPDATE` instead of the `completing` compare-and-set: a concurrent completion waits and then returns the same order (`already_completed`), and every failure rolls back order, redemptions and reassignment together. Consequently `last_completion_error` and `completion_attempts` of failed attempts are not persisted, and the §8.8.1 stale-lock job is not needed yet; the `completing` state is reserved for the async variant (auto-complete, F15.9+).
- **Ports:** `CheckoutOrders` (F18, `orders/from-checkout.ts`, bound in `app.module.ts`; fails closed with SERVICE_UNAVAILABLE when absent), `CheckoutPayments` (F16 `payments/checkout-payments.ts` `CheckoutPaymentService`, bound by `CheckoutModule` through `ModuleRef`): `summary` (authorized, charged, pending, offline pending — an offline transaction covering the due amount allows completion) and `reassignToOrder`. Requirement `none` and `amount_due = 0` skip the check.
- **Order snapshot** (`CheckoutOrderSnapshot` in `checkout/ports.ts`): raw ids, lines with their final unit prices and totals, delivery (kind, method name, warehouse, shipping net/gross, F17 snapshot), totals, metadata. `prices_entered_with_tax` is inferred from the lines (base = undiscounted gross) until F12 exposes the channel basis to F15.
- **Address saving (§8.8 step 7):** for a customer checkout, after the order and the payment reassignment, `CheckoutCustomers.saveAddresses` (F14, `customers/checkout-customers.ts`) adds the shipping and billing addresses whose `save_*_address` flag is set (`save_to_account` of the address operations; default true) through F14's `insertAddress` (deduplicated by address hash), and makes each the customer's default of its kind when there is none. A partial address, or a full book (ADDRESS_LIMIT_REACHED), is skipped without failing the completion.
- **Not built yet:** `checkout.validate` hook, captcha, terms, F14 `resolve_for_order`, F20 loyalty commit, gift card tenders, idempotency records (the repeat call returns the order instead), recovery fields.

**Build notes (implementation, F15.9 — partial)**

- **Built:** F15's side of the F16 contracts in `apps/api/src/checkout/payment-bridge.ts`, composed with F18's order side in `app.module.ts` (`CheckoutAndOrderTargets`, `CheckoutAndOrderStatuses`); `CheckoutModule` binds it to its dependencies at start-up. `PaymentTargets.checkout` = the checkout row (`entitled` = `amount_due`, status, countries, delivery kind). `checkout.prepare_for_payment` locks the checkout, forces a recalculation (which re-syncs the F10 reservations), returns `amount_due` and the blocking problems except the payment ones (F16 maps them to CHECKOUT_NOT_READY_FOR_PAYMENT) and, when there are none, F13 `reserve`s the discounts. `checkout.on_payment_status_changed` caches `authorized`/`charged`/`authorize_status`/`charge_status` on the checkout.
- **Automatic completion (§8.9, `checkout/auto-complete.ts`):** `on_payment_status_changed` compares the cached statuses before and after and emits `checkout.fully_authorized` / `checkout.fully_paid` once per crossing; when the channel has `auto_complete_enabled`, the checkout was created after `auto_complete_cutoff_at` and the cached payment meets `completion_payment_requirement` (pending excluded; with `none` the amount due must still be covered, since only a payment triggers it) it sets `auto_complete_at = now + auto_complete_delay_minutes`. The worker schedules `checkout.auto_complete` every 30 s (processed by `CheckoutModule` in the API, cross-env reason `checkout_auto_complete`); each due checkout is locked `FOR UPDATE SKIP LOCKED` and completed through the same §8.8 path as `completed_by: auto`. A failure rolls the completion back, clears `auto_complete_at`, increments `completion_attempts`, stores `last_completion_error {code, message, at, auto}` and emits `checkout.completion_failed {auto: true, code}`: that event is the paid-but-not-completed signal for staff (F25 alert) and F16's funds release.
- **Not yet:** reservation TTL extended to the payment session TTL (F10 `hold_for_payment` is only used at completion), the `amount` argument, `reservation_expires_at` in the result, the F25 dashboard alert itself (it consumes `checkout.completion_failed`), and F16's funds release after `checkout_ttl_before_releasing_funds_hours`.
---

**Build notes (implementation, F15.10 — expiry, purge, abandonment)**

- **Jobs** (`checkout/lifecycle.ts`, processed by `CheckoutModule`; the worker schedules them): `checkout.expire` every 10 minutes (cross-env reason `checkout_expiry`) and `checkout.purge` daily (`checkout_purge`). Tests call `CheckoutModule.expireTick(at)` / `purgeTick(at)`.
- **Expiry:** each active checkout past `expires_at` is locked (`SKIP LOCKED`), its F10 reservations released (`CheckoutStock.release`), its F13 reservations released with reason `checkout_expired` (`CheckoutDiscountServices.releaseExpired`), then it becomes `expired` (auto-complete schedule cleared) and emits `checkout.expired {reason: inactivity, merged_into: null}`. Storefront mutations then answer CHECKOUT_NOT_ACTIVE.
- **Purge:** per channel, expired checkouts whose last change (the expiry) is older than `purge_expired_after_days` and that F16 reports without authorized or charged amounts, and completed checkouts older than `purge_completed_after_days` for which F10 holds no stock (`CheckoutStock.holdsStock`, `hold_for_payment`), are deleted with their lines and discounts (cascade). `payment_transaction.checkout_id` and `order.checkout_id` carry no foreign key, so they keep the old id.
- **Abandonment:** `checkout.abandon` every 5 minutes (cross-env reason `checkout_abandonment`): per channel with `abandonment_enabled`, active checkouts not yet abandoned, inactive longer than `abandonment_threshold_minutes`, with email or customer, a non-gift line, `total_gross ≥ abandonment_min_value_amount`, fewer than `abandonment_max_episodes` episodes and outside `abandonment_reemit_cooldown_hours` since the last one, get `abandoned_at`/`last_abandoned_at`, `abandoned_count + 1` and `checkout.abandoned {checkout_id, channel_id, customer_id, email, locale, currency, lines[{line_id, variant_id, product_name, variant_name, sku, quantity, unit_price, total}], subtotal, total_gross, recovery_url, episode, inactive_minutes}` (non-gift lines, gross amounts). The stored prices are used: the job does not recalculate a checkout whose prices expired (deviation from §8.12, which would need a pricing run per candidate in the job; noted for F15.13). Image URLs are not in the payload yet.
- **Reactivation:** any storefront mutation and `checkout.touch` on an abandoned checkout clear `abandoned_at`, set `reactivated_at` and emit `checkout.reactivated {checkout_id, abandoned_at, reactivated_at}`.
- **Recovery links** (`checkout/recovery.ts`): `rcv1.` tokens as §8.11, HMAC key derived per environment from `CHECKOUT_RECOVERY_KEY` (development default; the KMS-held key and yearly rotation with one previous key are not built). The nonce `checkout.recovery_token` is created on first use. The URL is the channel's `cart_recovery` template (`channels/links.ts`, F05) with `{recovery_token}`; `recovery_url` is null when no template is configured.
- **`checkout.recover`** (Storefront, `POST /checkout/recover {token}`): a bad signature, an unknown checkout, a replaced nonce or a channel the key may not use answer INVALID_TOKEN; a past `exp` TOKEN_EXPIRED (both F14's codes); a completed checkout ALREADY_COMPLETED (409). An expired checkout is copied (`copy_lines`: non-gift, non-component lines into a new cart created as `create` does, `origin = recovery_copy`, `recovered_from_checkout_id`). A guest checkout, or one of the signed-in owner, is touched (ending an abandonment) and returned. Another customer's checkout follows `recovery_restores_customer_checkout`: `require_sign_in` answers `{checkout: null, requires_sign_in: true, email_hint: "a***@example.com"}`, `copy_lines` returns a new guest cart (no email, addresses or customer) with `requires_sign_in_for_full_restore: true`. The first use sets `recovered_at`/`recovery_source` and emits `checkout.recovered {checkout_id, source, copy_checkout_id}`. Promo codes are not carried into a copy yet.
- **Not yet:** F16 `release_checkout_funds` on expiry (a paid expired checkout is kept instead of purged), F20 loyalty release, the `checkout.recovery_url` operation (F15.13 Admin / F19 Liquid), (`recovered`/`recovery_source` on `checkout.completed` and promo codes in recovery copies were added afterwards: a copied code goes through `checkout.promo_code_add` and is left out when it no longer applies).

**Build notes (implementation, F15.12 — partial: limits, terms, PO number, details)**

- **Problems** (pricing pipeline, so they follow every recalculation; the price hash now includes `terms_accepted_at`, `terms_version` and `purchase_order_number`, pipeline version 5): MINIMUM_ORDER_AMOUNT_NOT_REACHED `{minimum, missing}` against the subtotal gross after or before discounts per `minimum_order_basis` (only with a non-gift line), MAXIMUM_ORDER_AMOUNT_EXCEEDED `{maximum}` against the subtotal gross, TERMS_NOT_ACCEPTED `{terms_url, terms_version}` when `terms_mode = checkbox_required` and the checkout has no acceptance or accepted another version, PO_NUMBER_REQUIRED when `po_number_mode = required`. A settings change shows on the next recalculation (a mutation, completion, or a read once prices are stale).
- **`checkout.details_update`** (`POST /checkout/{id}/details`): `customer_note`, `purchase_order_number` (trimmed; PO_NUMBER_INVALID when the channel hides the field or it exceeds 64 characters), `gift_message` (GIFT_MESSAGE_DISABLED, TOO_LONG `{max_length}`), and `accept_terms: true` (deviation: §9.2 accepts terms only on completion, but completion rolls back on any error, so a storefront could not record acceptance before paying; both are supported). The checkout representation gains `purchase_order_number`, `gift_message`, `terms_accepted_at`, `terms_version`.
- **Completion:** `accept_terms: true` on the storefront and Admin `checkout.complete` records acceptance of the channel's current terms version before the forced recalculation.
- **Not yet:** `required_for_groups` PO mode (needs the customer's groups; treated as not required), gift wrap lines and `checkout.gift_options_update`, `checkout.validate` hook (AC-F15-22), captcha modes, rate limits, `pricing.price_override` hook, the settings fields in the Admin settings operation (F15.13).

**Build notes (implementation, F15.13 — partial: channel checkout settings)**

- **Operations:** `channel_checkout_settings.get` (`GET /channel-checkout-settings/{channel_id}`, `checkouts:read`) and `.update` (`PATCH`, `checkouts:configure`, `expected_version`): every §5.6 field except `gift_wrap_enabled`/`gift_wrap_variant_id` (gift wrap lines are not built) and `po_number_group_ids` (needs F14 groups in checkout). Amounts are decimal strings (2 places in the output), `price_change_threshold_percent` a decimal string, `auto_complete_cutoff_at` ISO. Ranges as §5.6; cross-field rules: `maximum_order_amount` > `minimum_order_amount` (INVALID `not_above_minimum`), `terms_mode = checkbox_required` needs a `terms_version`. A missing row is created with the defaults on first read. Each update bumps `version` (a price-hash input, so checkouts recalculate with the new settings), is audited and emits `channel_checkout_settings.updated {channel_id, version}` with `changes`.
- **Staff operations:** `checkout.recovery_link` (`POST /checkout/{id}/recovery-link`, active checkouts only) returns `{url, token, expires_at}` — `token` added to §9.4's output because `url` is null when the channel has no `cart_recovery` template. `checkout.recovery_links_revoke` clears the recovery nonce, so every earlier link answers INVALID_TOKEN and the next link gets a new nonce. `checkout.expire` (`POST /checkout/expire`, ≤ 100 ids, `reason` kept in the audit entry) expires active checkouts like the job (reservations released, `checkout.expired {reason: admin}`) and returns `{expired, skipped: [{id, reason: not_found|not_active}]}` (`skipped` added to §9.4's `{expired}`).
- **`checkout.list`** (`GET /checkout`, `checkouts:read`, channel-scoped): summary rows `{id, status, origin, channel_id, currency, email, customer_id, line_count, quantity_total, total_gross, authorize_status, charge_status, has_blocking_problems, abandoned_at, recovery_sent_count, recovered_at, order_id, last_activity_at, created_at}`. The §9.4 filters map to the F04 predicate over this table's columns: `status`, `origin`, `channel_id`, `customer_id`, `email`, `currency`, `charge_status`, `authorize_status`, `has_blocking_problems` (for `has_problems`), `total_gross`, `line_count`, `recovery_sent_count` (for `recovery_sent`), `last_activity_at`, `created_at`, `abandoned_at` (`is_null` for `abandoned`), `recovered_at` (for `recovered`); `status[]` and `channel_ids` are also arguments. Search: email, `chk_…` id, the name on either address (the customer's account name lives in F14 and is not searched). Sort: `last_activity_at` (default, newest first), `created_at`, `total_gross`, `abandoned_at`, `line_count`. Not yet: `problem_codes`, `has_payments`, `variant_id`, `product_id`, `promo_code`.
- **`checkout.recalculate`** (`POST /checkout/{id}/recalculate`): the pipeline under the row lock for active checkouts (CHECKOUT_NOT_ACTIVE otherwise); `force` bypasses the price hash; `checkout.updated` only when the outputs changed. **`checkout.metadata_update`** (`POST /checkout/{id}/metadata`): merge patches for `metadata` and `private_metadata` (checkout) or `metadata` of one line (`private_metadata` with `line_id` is INVALID), any key allowed for staff, any status, no recalculation, `expected_version`, `checkout.metadata_updated`.
- **`checkout.stats`** (`GET /checkout/stats?channel_id&from&to`, default the last 30 days, values in the channel currency): `active_*` = checkouts active now; `abandoned_*` = `abandoned_at` in the period; `recovered_*` = completed in the period with `recovered_at` set; `recovery_rate` = recovered ÷ abandoned; `conversion_rate` = checkouts created in the period and completed ÷ checkouts created in the period; rates are null when the divisor is 0. Output adds `channel_id`, `currency`, `from`, `to`.
- **`checkout.completed`** now carries `recovered` (`recovered_at` set, or the checkout is a recovery copy), `recovery_source` (the checkout's, else the original's for a copy) and `recovered_from_checkout_id`. `payment_summary` is not in the payload yet.
- **Not yet:** events, send recovery, convert to draft, admin create/update, line price override, MCP composite tools, PLAN_LIMIT_EXCEEDED.

**Build notes (implementation, discount hints — F13.11)**

- **`checkout.gift_options`** (F30.6; `GET /checkout/{id}/gift-options`, Storefront): for each `customer_choice` gift rule the cart meets, the gifts that can be given now (sold in the channel, in stock) and the one the cart gets, plus whether the channel offers a gift message and its length. An operation of its own, like `discount_hints`: it runs the discount engine on the stored lines (port `DiscountEngine.giftChoices`) and writes nothing. A declined gift is not listed; a checkout that is not `active` lists none.
- **Shopper details reach the order (F30.6):** the §8.8.2 snapshot carries `gift_message` and `purchase_order_number` next to `customer_note`, and F18 stores all three and `customer_phone` (billing phone, else shipping).
- **`checkout.discount_hints`** (`GET /checkout/{id}/discount-hints`, Storefront, optional `locale`; output `{hints: NearMissHint[]}`, the shape of F13 `DiscountResult.hints`) is the §9.1 `discount_hints` field as an operation of its own: the representation does not carry it, so the cart is not re-priced with hints on every change. The handler reads the stored lines (step-1 base prices, no gift or bundle component lines), codes, customer and the selected delivery's quoted price, and asks the `DiscountEngine` port's optional `hints()` (F13 adapter `discounts/checkout-discounts.ts` → `presentHints`, capped by `near_miss_max_gap_percent` / `near_miss_max_hints`). A checkout that is not `active` answers no hints. Nothing is written (AC-F13-09, `discount-simulator.test.ts`).
- **Simulator port:** F13's `discount.simulate_checkout` / `discount.explain_checkout` read a checkout through `CheckoutSnapshots`; F15's adapter is `checkout/discount-snapshot.ts` (read-only).

**Build notes (implementation, bundle lines — F11.14, BR-F15-06)**

- **Adding a bundle:** `checkout.lines_add` with the variant of a product of kind `bundle` creates a `bundle_parent` line and one `bundle_component` child per component of the F11 composition, through the port `CheckoutBundles` (`checkout/ports.ts`, implemented by F11 in `merchandising/checkout-bundles.ts`). A child's `quantity` = component quantity per bundle × parent quantity; its `bundle_component_ref` is `{bundle_component_id, bundle_choice_group_id, allocation_weight, quantity_per_bundle}` (weight from F11 §8.10.4, taken when the line is added). An input equal to an existing parent (same variant and metadata, no override) adds to its quantity and the children follow. Parent and children count against `max_lines`.
- **Errors:** a component that cannot be bought in the channel answers `BUNDLE_COMPONENT_UNAVAILABLE` (`details.component_variant_id`), a bundle without components the same with `reason: no_components`, and a bundle with a choice group answers `BUNDLE_CHOICES_REQUIRED`: `bundle_choices` is not accepted by `lines_add` yet, so only fixed components (and optional ones by `default_selected`) can be bought.
- **Changes:** `lines_update` quantity on a parent sets the children's quantities; a variant change on a parent is `LINE_NOT_EDITABLE`; deleting a parent deletes its children (FK cascade). Children stay `LINE_NOT_EDITABLE`.
- **Pricing (§8.1 step 5b):** the parent is priced (listing price, which F11 manages for computed strategies, BR-F11-20) and discounted as one unit; after delivery the parent's final and undiscounted totals are allocated to its children by `allocation_weight` (01 §6.1, remainder to the largest weight). Taxes and the subtotals use the children; the parent's net, gross and tax are the sums of its children (display). Parents are left out of the delivery weight and the delivery lines; F10 reserves the children only (BR-F10-54).
- **Cart merge on sign-in (§8.10):** a bundle parent is mergeable like a standard line. Its merge key adds the line kind and the parent's `bundle_component_ref` (the stored choices) to variant + metadata. A matching parent in the current cart adds the quantity and cascades it to its components; otherwise the parent is copied with its components under the new parent, when the cart has room for all of them (`max_lines`). Component lines are never merged on their own.
- **Choices (`bundle_choices`, F11 §8.10.1):** a line input of `lines_add` and `checkout.create` may carry `bundle_choices`, F11's `BundleSelection` list: `{choice_group_id: bcg_…, variant_ids: [var_…]}` (an id repeated = chosen twice) or `{optional_component_id: bco_…, selected}`. It is accepted only for a bundle variant (INVALID otherwise). F11 resolves it: a group without a choice is `BUNDLE_CHOICES_REQUIRED`, a wrong count, a duplicate where none is allowed or an option outside the group is `BUNDLE_CHOICES_INVALID` (422, `details.choice_group_id`, `min_choices`, `max_choices`); an option of a `product_variants` group must be a variant of that product.
  - The parent keeps the normalized choices in its `bundle_component_ref` as `{bundle_choices: [...]}` (no new column; null when the input has none). They are part of the merge key in `lines_add` and in the sign-in merge, so the same bundle with other choices is another line.
  - The chosen options become components like fixed ones, with `bundle_choice_group_id` set in their `bundle_component_ref`.
  - Price (step 1): a parent with stored choices takes its base from F11 (`CheckoutBundles.unitPrice`, §8.10.2) over the listing prices of its component lines and, for `fixed_price`, its own step-1 base plus option surcharges and optional-component deltas of the channel. A parent without stored choices is priced as before (the managed price follows the default selection, BR-F11-20). F12 price lists do not apply to the components of a bundle with choices yet.
- **Not yet:** the `BUNDLE_CHOICES_INVALID` / `BUNDLE_INCOMPLETE` line problems when a composition changes after the line was added (the children are kept as added).

**Build notes (implementation, open-amount gift cards — F13.13)**

- **Lines:** `lines_add` and `lines_update` pass the line's variant (with the checkout's environment and currency) to F13 `validate_gift_card_line`, which requires `metadata.gift_card.amount` for an open-amount variant (F07 `is_open_amount`, now on `CheckoutVariant` with the listing's `open_amount_min`/`open_amount_max`) and refuses it elsewhere (F13 §28). `lines_update` runs the check on a metadata change, as before, and also on a variant change when the old or the new variant is open-amount. The line's `base_unit_price_amount` snapshot is that amount.
- **Pricing (§8.1 step 1):** a `standard` line of an open-amount variant takes its base from `metadata.gift_card.amount` (`price_source = listing`, no price list) instead of the listing or price-list price; without an amount it is priced 0 with `PRICE_UNAVAILABLE`. The amount is in the price hash through the line metadata. All other lines are priced as before.
- **Reason:** the `CheckoutCatalog` reason `custom_amount_bounds_missing` (F07 AC-F07-34) joins the `VARIANT_NOT_AVAILABLE` reasons.

## 17. Open questions

1. **Registry deviation**: `abandoned` modelled as flag (`abandoned_at`) rather than status; `completing` status added. Registry text for `checkout.status` should be updated.
2. **Unpaid orders setting overlap**: F15 `completion_payment_requirement = none` vs F18 `channel_order_settings` "allow unpaid". Proposal: F18 owns `allow_unpaid_orders` (order-side policy) and F15 setting cannot be `none` unless F18 allows it (validated on save).
3. **F18 contract**: `order.create_from_checkout(snapshot, customer_id, payment_summary)` must run in F15's DB transaction and store `order_line.checkout_line_id` (also needed by F10 BR-F10-31).
4. **F16 contract names** (`payment.checkout_summary`, `payment.compute_statuses`, `payment.transactions_reassign_to_order`, `payment.release_checkout_funds`, `payment.available_methods`, method flags `allows_unpaid_completion` / `requires_billing_address`) are defined in F16 §9.7 / §5.2; F16 storefront ops are `payment.methods_list`, `payment.gateway_initialize`, `payment.transaction_initialize`, `payment.transaction_process`.
5. **F13 contract**: F15 relies on `evaluate_items_and_order` exposing per-line `subtotal_before_order` and loyalty amounts so `discountable_subtotal` for F20 can be derived; confirm.
6. **F17 contracts**: `shipping.list_methods_for_checkout(ctx)`, `shipping.quote(method, ctx)`, pickup point search op name.
7. **Delivery slots** (date/time windows for grocery/furniture) — v2.
8. **Multiple named carts / saved carts** for B2B — v2.
9. Should anonymous checkouts (no email) ever reserve stock for high-contention drops ("queue" mode)? Out of scope v1.
10. **Bot protection config** location — proposed F04 environment-level provider config shared with F10/F14.
11. Recovery messages for guests without marketing consent: F19 must classify `checkout.abandoned` journeys as marketing (consent required) by default, with jurisdiction overrides — confirm with F19.
