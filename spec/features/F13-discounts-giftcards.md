# F13 — Discounts: Promotions, Vouchers/Coupons, Gift Cards, Store Credit

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **C-06, R-21, C-25**. Where they conflict with this doc, 03 wins.

**Status:** Draft v0.1 · **Owner module:** F13 · **Layer:** 3 Commerce · **Dashboard:** Store
**Normative references:** `01-conventions.md` §4–§6 (money, rounding, pricing pipeline, AppliedDiscount), §9 (events), §10 (RBAC), §11 (API); `02-entity-registry.md` (F13 tables, prefixes, core events `voucher.code_redeemed`, `gift_card.*`, `promotion.started/ended`, permission resources `discounts`, `gift_cards`, `store_credit`).

---

## 1. Summary

### 1.1 Purpose

F13 owns **every price reduction that is not a list price** and **every non-payment tender**:

1. **Promotions** — automatic, code-less discounts evaluated by the pricing pipeline (01 §6.3 steps 2–5): catalogue sales, order discounts, free/discounted shipping, free gifts, buy-X-get-Y, spend tiers, quantity tiers, bundle offers ("suit + tie ⇒ 5 % off both"), first-order offers, customer-group / segment / loyalty-tier-only offers.
2. **Vouchers / coupons** — code-based discounts with shared codes, bulk-generated unique codes, imported codes, and per-customer personal codes issued by automations (F19) and loyalty (F20).
3. **The discount evaluation engine** — a deterministic, idempotent function used by F15 (checkout), F18 (draft orders, order edits) and storefront price displays (F07 caches), including combinability/stacking, budgets, per-customer limits, allocation, explanation traces and near-miss hints.
4. **Gift cards** — issuance (purchase, manual, bulk, automation, refund), secure codes, balance ledger, partial use as tender, expiry, recipient delivery, balance check, liability reporting.
5. **Store credit** — per-customer per-currency balance with an immutable lot-based ledger, used as tender.

### 1.2 In scope

- Data model for all F13 tables in the registry + 5 new tables (§5).
- Predicate grammar (catalogue + order predicates) with JSON schema, limits and SQL compilation strategy.
- Evaluation engine pseudo-code for 01 §6.3 steps 2, 3, 4, 5 and tenders of step 8 (gift card, store credit).
- Storefront precomputation of catalogue discounted prices into F07 caches and invalidation.
- Redemption accounting (reserve → redeem → release) for vouchers and promotions with limits/budgets.
- Admin, Storefront and MCP operations; events; permissions; full dashboard UI.

### 1.3 Out of scope (owned elsewhere)

| Topic                                                                                                                                                    | Owner                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Base prices, compare-at prices, price history (Omnibus)                                                                                                  | F07                            |
| Price lists, customer/group negotiated prices, tiered price-list prices                                                                                  | F12                            |
| Storing applied discounts on checkouts/orders (`checkout_discount`, `order_discount`), gift lines on carts                                               | F15 / F18 (shape owned by F13) |
| Loyalty points & reward catalog (F13 only executes loyalty rewards as discounts `source=loyalty` and issues codes)                                       | F20                            |
| Cross-sell merchandising UX that creates bundle offers from relations; fixed bundle products                                                             | F11                            |
| Sending gift-card / code emails (F13 emits events + provides template variables)                                                                         | F19                            |
| Shipping price computation and free-shipping thresholds defined on shipping methods                                                                      | F17                            |
| Payment capture of the remaining amount due                                                                                                              | F16                            |
| Manual staff discounts on draft orders / order edits (recorded as `source=manual` AppliedDiscount by F18, but computed by the F13 engine for allocation) | F18 (+ F13 engine)             |

---

## 2. Dependencies

| Direction   | Module    | What                                                                                                                                                      |
| ----------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Requires    | F05       | `channel` (currency, timezone via store settings), `currency.decimals`                                                                                    |
| Requires    | F06       | `product_type` (kind = gift_card / bundle / service), `attribute`, `attribute_value`, `product_attribute_value`, `variant_attribute_value` for predicates |
| Requires    | F07       | `product`, `product_variant`, `product_channel_listing`, `variant_channel_listing` (price, compare_at), price-cache columns (proposed §17)                |
| Requires    | F08       | `category` (tree path), `collection_product`, `brand`, `product_tag`, `product_category`                                                                  |
| Requires    | F14       | `customer`, `customer_group`, `customer_group_member`, customer order stats                                                                               |
| Requires    | F04       | event outbox, scheduler, rate limiter, KMS secrets                                                                                                        |
| Optional    | F19       | `segment` / `segment_membership` (segment-only offers); sends gift-card & code messages                                                                   |
| Optional    | F20       | `loyalty_tier`, `loyalty_member` (tier-only offers); calls voucher personal-code issuance; loyalty → store credit conversion                              |
| Consumed by | F15       | evaluation engine, code validation, reservations, tenders                                                                                                 |
| Consumed by | F18       | redemption conversion/release, refund to gift card / store credit, order edit re-evaluation                                                               |
| Consumed by | F11       | bundle offers (`promotion.type = bundle`), near-miss hints, `promotion.offers_for_product`                                                                |
| Consumed by | F07 / F22 | discounted price caches, discount analytics                                                                                                               |
| Consumed by | F20       | personal codes, discount source `loyalty`                                                                                                                 |

---

## 3. Concepts & glossary

| Term                                   | Definition                                                                                                                                                                                      |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Promotion**                          | Automatic discount definition (no code unless `is_code_gated`). Has 1..N **rules**.                                                                                                             |
| **Promotion rule**                     | Condition(s) + reward. A promotion of type `catalogue` may have many rules (e.g. "20 % off Suits", "10 % off Ties"); other types normally have exactly one rule.                                |
| **Catalogue predicate**                | JSON boolean expression over product/variant attributes deciding whether a variant (a unit) is _eligible_.                                                                                      |
| **Order predicate**                    | JSON boolean expression over the cart/customer/context deciding whether the rule _applies_.                                                                                                     |
| **Bundle group**                       | `promotion_bundle_group`: a selector (catalogue predicate) + quantity, with a role `qualifier`, `reward` or `both`. Used by `bundle` and `buy_x_get_y`.                                         |
| **Instance** (bundle/BXGY application) | One disjoint set of units that satisfies every group of a rule once. A cart may contain several instances.                                                                                      |
| **Unit**                               | One piece of quantity on a line (`line_id`, `unit_index`). Line offers work on units so "each unit used once" is enforceable.                                                                   |
| **Discount class**                     | Stage at which a discount acts: `catalogue` (step 2), `line` (step 3), `order` (step 4), `shipping` (step 5). Vouchers and loyalty also have a class. Combinability is defined between classes. |
| **Voucher**                            | Code-based discount definition. Has 1..N **voucher codes**.                                                                                                                                     |
| **Voucher code**                       | A concrete redeemable string. _Shared_ (one code, many users) or _unique_ (single-use, bulk generated, imported, or personal/assigned to a customer).                                           |
| **Redemption**                         | A recorded use of a promotion or voucher code by a checkout/order; statuses `reserved`, `redeemed`, `released`. Limits and budgets count `reserved` (not expired) + `redeemed`.                 |
| **Budget**                             | Promotion/voucher cap on total redemptions and/or total discount amount per channel.                                                                                                            |
| **Near-miss hint**                     | Storefront-safe message "Add 30 PLN more to get 10 % off" computed when a threshold is close but not reached.                                                                                   |
| **Trace**                              | Admin-only explanation of why each candidate discount did or did not apply.                                                                                                                     |
| **Tender**                             | Something that reduces _amount due_ but not the tax base: gift cards, store credit (01 §6.3 step 8).                                                                                            |
| **Gift card**                          | Prepaid stored-value instrument identified by a secret code; balance ledger in `gift_card_event`.                                                                                               |
| **Store credit**                       | Customer-bound balance (no code) per currency, ledger in `store_credit_transaction` with expiring lots.                                                                                         |
| **Liability**                          | Outstanding (unredeemed, unexpired) gift card and store credit balances the merchant owes.                                                                                                      |
| **Breakage**                           | Balance expected never to be redeemed (reported, not booked).                                                                                                                                   |

### 3.1 Promotion types (registry enum `promotion.type`)

| `type`        | Pipeline step                                              | Typical uses                                                                                                            | Reward kinds allowed                                                                       |
| ------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `catalogue`   | 2 (per unit, before cart)                                  | "20 % off all Suits", "Ties now 99 PLN", "-30 PLN on brand X", VIP-only sale                                            | `item_discount` (percentage, fixed, fixed_price)                                           |
| `buy_x_get_y` | 3                                                          | BOGO, "buy 2 get 1 free" (3 for 2), "buy a suit, get a tie 50 % off", "buy 2 shirts get socks free"                     | `item_discount` on `reward` group units (percentage, fixed, fixed_price; 100 % = free)     |
| `tiered`      | 3 (`tier_basis = quantity`) or 4 (`tier_basis = subtotal`) | "buy 3 get 10 %, buy 5 get 15 %", volume price "3+ for 89 PLN each", "spend 200 get 20, spend 400 get 50"               | quantity: `item_discount`; subtotal: `subtotal_discount`, `gift`, `shipping_discount`      |
| `bundle`      | 3                                                          | "Suit + tie ⇒ 5 % off both", "Suit + shirt + tie for 1 499 PLN", "any 3 shirts for 199 PLN", "% off the cheapest group" | `item_discount` on units of `reward`/`both` groups or bundle-level fixed price / fixed off |
| `order`       | 4                                                          | "10 % off orders over 300 PLN", "-50 PLN first order", "free gift with orders over 500 PLN"                             | `subtotal_discount`, `gift`                                                                |
| `shipping`    | 5                                                          | "Free shipping over 199 PLN", "Free standard shipping for VIPs", "Ship for 5 PLN"                                       | `shipping_discount`                                                                        |

Cross-cutting **eligibility** (any type): customer groups (include/exclude), segments (F19), loyalty tiers (F20), first order only, logged-in only, channels; and **code gating** (`is_code_gated` + voucher of type `promotion`).

### 3.2 Template catalogue (dashboard "New promotion" picker → type + defaults)

| Template key            | Label                   | Resulting configuration                                                     |
| ----------------------- | ----------------------- | --------------------------------------------------------------------------- |
| `catalogue_percent`     | Percentage off products | `catalogue`, reward `percentage`                                            |
| `catalogue_fixed`       | Amount off products     | `catalogue`, reward `fixed` per channel                                     |
| `catalogue_fixed_price` | Set sale price          | `catalogue`, reward `fixed_price` per channel                               |
| `order_percent`         | % off order             | `order`, `subtotal_discount` percentage, predicate `subtotal ≥ X`           |
| `order_fixed`           | Amount off order        | `order`, `subtotal_discount` fixed                                          |
| `free_gift`             | Free gift with purchase | `order`, reward `gift`                                                      |
| `free_shipping`         | Free shipping           | `shipping`, `shipping_discount` percentage 100                              |
| `bogo`                  | Buy one get one free    | `buy_x_get_y`, qualifier 1 + reward 1 same selector, 100 %                  |
| `bxgy_percent`          | Buy X get Y at % off    | `buy_x_get_y`                                                               |
| `cheapest_free`         | 3 for 2 (cheapest free) | `buy_x_get_y`, qualifier 2 + reward 1 same selector, 100 %, `repeat = true` |
| `spend_tiers`           | Spend more, save more   | `tiered`, `tier_basis = subtotal`                                           |
| `quantity_tiers`        | Volume discount         | `tiered`, `tier_basis = quantity`                                           |
| `bundle_percent`        | Buy together & save %   | `bundle`, all groups role `both`, percentage                                |
| `bundle_fixed_price`    | Bundle for fixed price  | `bundle`, `fixed_bundle_price` per channel                                  |
| `mix_and_match`         | Any N from X for price  | `bundle`, 1 group min N, `fixed_bundle_price`                               |
| `first_order`           | First-order discount    | `order`, `first_order_only = true`                                          |
| `vip_sale`              | Members-only sale       | `catalogue`, `eligible_customer_group_ids`                                  |

---

## 4. User stories

| #         | Persona          | Story                                                                                                                                                                                             |
| --------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| US-F13-01 | Marketer         | I create "Black Friday: 20 % off all Suits and 10 % off Ties" in PL and DE channels, scheduled 28 Nov 00:00–1 Dec 23:59 store time, and see the sale price on product pages the moment it starts. |
| US-F13-02 | Marketer         | I create "Buy a suit + a tie ⇒ 5 % off both" so the storefront shows "Buy together and save 5 %" on the suit PDP and the cart applies it automatically.                                           |
| US-F13-03 | Marketer         | I create "Spend 200 PLN get 20 PLN, spend 400 PLN get 50 PLN" with EUR thresholds in the DE channel, and the cart shows "Add 30 PLN more to get 20 PLN off".                                      |
| US-F13-04 | Marketer         | I generate 10 000 unique single-use codes `BF-XXXX-XXXX` for an influencer campaign, export them as CSV, and see per-code usage.                                                                  |
| US-F13-05 | Marketer         | I cap a promotion at 5 000 PLN total discount and 1 use per customer; when the budget is spent it ends automatically and I'm notified.                                                            |
| US-F13-06 | Marketer         | I mark a clearance promotion as exclusive so it never stacks with coupons.                                                                                                                        |
| US-F13-07 | Marketer         | I paste a test cart into the simulator and see exactly which discounts apply, which don't and why.                                                                                                |
| US-F13-08 | Marketer         | I see per-promotion performance: redemptions, revenue, discount cost, AOV vs non-promo orders.                                                                                                    |
| US-F13-09 | Merchant admin   | I sell gift cards (50/100/200 PLN and custom amount) that are emailed to the recipient on a chosen date with a personal message.                                                                  |
| US-F13-10 | Support agent    | I look up a gift card by last 4 digits / customer email, see its ledger, resend it, extend expiry, or deactivate it (fraud).                                                                      |
| US-F13-11 | Support agent    | I give a customer 50 PLN goodwill store credit with reason "late delivery"; it appears on their account and is usable at checkout.                                                                |
| US-F13-12 | Finance          | I export the gift card & store credit liability report per currency at month end.                                                                                                                 |
| US-F13-13 | Developer        | I call `voucher.issue_personal_code` from my app to give a customer a unique 15 % code valid 14 days.                                                                                             |
| US-F13-14 | Automation (F19) | A "win-back" journey issues a personal code and inserts it into the email via Liquid.                                                                                                             |
| US-F13-15 | Loyalty (F20)    | A member redeems 500 points for a 25 PLN reward that becomes a personal code / checkout discount `source=loyalty`.                                                                                |
| US-F13-16 | Shopper          | I enter a code; if it isn't valid I get a clear reason ("Minimum spend 200 PLN — add 30 PLN"); if valid I see the discount line.                                                                  |
| US-F13-17 | Shopper          | I check my gift card balance on the storefront.                                                                                                                                                   |
| US-F13-18 | Shopper          | I pay part of my order with a gift card and store credit and the rest by card.                                                                                                                    |
| US-F13-19 | AI agent (MCP)   | "Create a 15 % off promotion for the Winter collection for VIPs next weekend" → agent calls `promotion_create` with predicate & schedule, then `discount_simulate` to verify.                     |
| US-F13-20 | Catalog manager  | When I move a product into the "Suits" category, it automatically gets the running Suits sale price.                                                                                              |

---

## 5. Data model

All tables are environment-scoped (**E**), carry `environment_id uuid NOT NULL` as first column of every index (01 T-1), and FKs are same-environment (01 T-2). "＋ standard columns" = `id, environment_id, created_at, updated_at, created_by, updated_by, version, metadata, private_metadata` (01 §4). Money columns are `numeric(19,4)` with a sibling `currency char(3)`; percentages `numeric(7,4)`.

**Table inventory**

| Table                      | Prefix | Registry                  | Purpose                                                          |
| -------------------------- | ------ | ------------------------- | ---------------------------------------------------------------- |
| `promotion`                | `prm`  | ✔                         | Automatic discount definition                                    |
| `promotion_translation`    | —      | ✔                         | [T] fields of promotion (+ bundle group labels)                  |
| `promotion_rule`           | `prr`  | ✔                         | Conditions + reward                                              |
| `promotion_rule_channel`   | —      | ✔                         | Rule × channel: channel-currency reward values, caps, tiers      |
| `promotion_bundle_group`   | —      | ✔                         | Groups for `bundle` / `buy_x_get_y` / quantity `tiered` rules    |
| `promotion_rule_variant`   | —      | **NEW — not in registry** | Materialized variant matches of rule/group selectors             |
| `promotion_redemption`     | —      | **NEW — not in registry** | Usage records for promotions (limits, budgets, stats)            |
| `voucher`                  | `vch`  | ✔                         | Code-based discount definition                                   |
| `voucher_code`             | `vcc`  | ✔                         | Redeemable codes                                                 |
| `voucher_channel_listing`  | —      | ✔                         | Voucher × channel: value, cap, min spend                         |
| `voucher_applicability`    | —      | ✔                         | Include/exclude catalogue entities                               |
| `voucher_redemption`       | —      | ✔                         | Usage records for codes                                          |
| `discount_code_batch`      | `dcb`  | **NEW — not in registry** | Bulk code generation / import / bulk gift-card issuance jobs     |
| `gift_card`                | `gc`   | ✔                         | Stored-value card                                                |
| `gift_card_event`          | —      | ✔                         | Timeline + balance ledger                                        |
| `gift_card_tag`            | —      | ✔                         | Tags on gift cards                                               |
| `store_credit_account`     | `sca`  | ✔                         | Customer × currency balance                                      |
| `store_credit_transaction` | —      | ✔                         | Lot-based ledger                                                 |
| `discount_settings`        | —      | **NEW — not in registry** | 1:1 environment settings for discounts, gift cards, store credit |
| `discount_daily_stat`      | —      | **NEW — not in registry** | Daily performance rollup per promotion/voucher/channel           |

### 5.1 `promotion`

Automatic discount definition. One row per promotion; conditions and rewards live in rules.

| Column                         | Type                                                               | Null | Default | Constraints / FK                                                                           | Description                                                                                          |
| ------------------------------ | ------------------------------------------------------------------ | ---- | ------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| ＋ standard columns            |                                                                    |      |         |                                                                                            | 01 §4 (`version` used for optimistic locking)                                                        |
| `name` [T]                     | text                                                               | N    |         | 1–250 chars                                                                                | Internal + storefront name ("Black Friday – Suits")                                                  |
| `description` [T]              | jsonb                                                              | Y    |         | rich text, ≤ 20 KB                                                                         | Storefront terms & conditions                                                                        |
| `storefront_label` [T]         | text                                                               | Y    |         | ≤ 60                                                                                       | Badge text ("-20 %", "Bundle deal"); default generated from reward                                   |
| `near_miss_template` [T]       | text                                                               | Y    |         | ≤ 200, Liquid-lite placeholders `{{missing_amount}}`, `{{missing_quantity}}`, `{{reward}}` | Overrides default near-miss copy                                                                     |
| `type`                         | enum(catalogue, order, shipping, buy_x_get_y, tiered, bundle)      | N    |         | immutable after first activation                                                           | §3.1                                                                                                 |
| `template_key`                 | text                                                               | Y    |         | §3.2 keys                                                                                  | UI template used to create it                                                                        |
| `status`                       | enum(draft, scheduled, active, paused, ended, archived)            | N    | `draft` | §7.1                                                                                       | Lifecycle state                                                                                      |
| `end_reason`                   | enum(schedule, manual, budget_exhausted, redemption_limit_reached) | Y    |         | set when `status = ended`                                                                  | Why it ended                                                                                         |
| `starts_at`                    | timestamptz                                                        | Y    |         |                                                                                            | Start of validity; NULL ⇒ starts on activation                                                       |
| `ends_at`                      | timestamptz                                                        | Y    |         | `> starts_at`                                                                              | End of validity; NULL ⇒ open-ended                                                                   |
| `started_at`                   | timestamptz                                                        | Y    |         |                                                                                            | Actual first transition to `active`                                                                  |
| `ended_at`                     | timestamptz                                                        | Y    |         |                                                                                            | Actual transition to `ended`                                                                         |
| `archived_at`                  | timestamptz                                                        | Y    |         |                                                                                            |                                                                                                      |
| `priority`                     | integer                                                            | N    | 0       | 0–1000                                                                                     | Higher evaluated first within its class; tie-break §8.1                                              |
| `is_code_gated`                | boolean                                                            | N    | false   |                                                                                            | When true the promotion only applies while a code of a linked `voucher.type = promotion` is attached |
| `is_exclusive`                 | boolean                                                            | N    | false   |                                                                                            | Combines with nothing (§8.7)                                                                         |
| `combines_with_catalogue`      | boolean                                                            | N    | true    | ignored when `type = catalogue`                                                            | May apply on units already discounted by a catalogue promotion                                       |
| `combines_with_line`           | boolean                                                            | N    | true    |                                                                                            | May coexist with line offers (bundle/BXGY/qty tiers) on the same checkout                            |
| `combines_with_order`          | boolean                                                            | N    | true    |                                                                                            | May coexist with other order-class promotions                                                        |
| `combines_with_voucher`        | boolean                                                            | N    | true    |                                                                                            | May coexist with voucher codes                                                                       |
| `combines_with_shipping`       | boolean                                                            | N    | true    |                                                                                            | May coexist with shipping discounts                                                                  |
| `eligible_customer_group_ids`  | uuid[]                                                             | N    | `'{}'`  | each → `customer_group.id`; ≤ 50                                                           | Empty = no group restriction; else customer must be in ≥ 1                                           |
| `excluded_customer_group_ids`  | uuid[]                                                             | N    | `'{}'`  | each → `customer_group.id`; ≤ 50                                                           | Customer in any ⇒ ineligible (e.g. Wholesale)                                                        |
| `eligible_segment_ids`         | uuid[]                                                             | N    | `'{}'`  | each → `segment.id` (F19); ≤ 20                                                            | Customer must be a current member of ≥ 1                                                             |
| `eligible_loyalty_tier_ids`    | uuid[]                                                             | N    | `'{}'`  | each → `loyalty_tier.id` (F20); ≤ 20                                                       | Customer's current tier must be in list                                                              |
| `first_order_only`             | boolean                                                            | N    | false   |                                                                                            | Customer/email has no prior non-cancelled order in environment                                       |
| `requires_login`               | boolean                                                            | N    | false   | forced true when segments/tiers set                                                        | Guest checkouts ineligible                                                                           |
| `max_redemptions`              | integer                                                            | Y    |         | ≥ 1                                                                                        | Total orders that may use it (all channels)                                                          |
| `max_redemptions_per_customer` | integer                                                            | Y    |         | ≥ 1                                                                                        | Per customer (customer_id, else normalized email)                                                    |
| `max_applications_per_order`   | integer                                                            | Y    |         | ≥ 1; line-offer types only                                                                 | Max bundle/BXGY instances or tier applications per order                                             |
| `budget_amounts`               | jsonb                                                              | N    | `'{}'`  | schema §5.1.1                                                                              | Max total discount per channel                                                                       |
| `budget_overflow`              | enum(cap, skip)                                                    | N    | `cap`   |                                                                                            | When remaining budget < computed discount: cap discount at remaining, or skip promotion              |
| `redemption_count`             | integer                                                            | N    | 0       | ≥ 0                                                                                        | Cache: redeemed (live reservations are read from the rows, §8.6.6)                                   |
| `discount_totals`              | jsonb                                                              | N    | `'{}'`  | `{ "<channel_id>": "1234.5600" }`                                                          | Cache: discount granted per channel (redeemed; live reserved read from rows)                         |
| `exclude_discounted_items`     | boolean                                                            | N    | false   |                                                                                            | Skip units on compare-at sale or with catalogue discount                                             |
| `exclude_price_list_items`     | boolean                                                            | N    | true    |                                                                                            | Skip units whose base price came from an F12 price list                                              |
| `exclude_predicate`            | jsonb                                                              | Y    |         | catalogue predicate §8.2                                                                   | Units matching are never eligible                                                                    |
| `show_on_storefront`           | boolean                                                            | N    | true    |                                                                                            | Listed by Storefront `promotion.list_active`, shown in badges & offers                               |
| `near_miss_enabled`            | boolean                                                            | N    | true    |                                                                                            | Produce near-miss hints                                                                              |
| `external_reference`           | text                                                               | Y    |         | unique per env when not null                                                               |                                                                                                      |

Indexes: `(environment_id, status, starts_at)`; `(environment_id, status, ends_at)`; `(environment_id, type, status)`; `(environment_id, external_reference) UNIQUE WHERE external_reference IS NOT NULL`; GIN `(environment_id, eligible_customer_group_ids)`; trigram on `name` for search.

Notes:

- **No soft delete.** `promotion.delete` is allowed only when `redemption_count = 0` and no `order_discount` references it; otherwise archive.
- `type` cannot change after the first activation (`STATE_TRANSITION`). Before that it can change only if rules are compatible.

#### 5.1.1 `budget_amounts` JSON schema

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "propertyNames": { "pattern": "^[0-9a-f-]{36}$" },
  "additionalProperties": { "type": "string", "pattern": "^\\d{1,15}(\\.\\d{1,4})?$" },
  "maxProperties": 100
}
```

Example (API, prefixed ids): `{ "chn_PL": "5000.00", "chn_DE": "1200.00" }`. A channel absent from the map has no amount budget.

### 5.2 `promotion_translation`

| Column               | Type                   | Null | Default     | Constraints / FK                               | Description                                                                          |
| -------------------- | ---------------------- | ---- | ----------- | ---------------------------------------------- | ------------------------------------------------------------------------------------ |
| `environment_id`     | uuid                   | N    |             |                                                |                                                                                      |
| `promotion_id`       | uuid                   | N    |             | PK part, FK → `promotion.id` ON DELETE CASCADE |                                                                                      |
| `locale`             | text                   | N    |             | PK part, BCP-47, enabled in env                |                                                                                      |
| `name`               | text                   | Y    |             | ≤ 250                                          |                                                                                      |
| `description`        | jsonb                  | Y    |             | rich text                                      |                                                                                      |
| `storefront_label`   | text                   | Y    |             | ≤ 60                                           |                                                                                      |
| `near_miss_template` | text                   | Y    |             | ≤ 200                                          |                                                                                      |
| `group_labels`       | jsonb                  | N    | `'{}'`      | `{ "<bundle_group_id>": "Tie" }`, values ≤ 80  | Translations of `promotion_bundle_group.label` (avoids a separate translation table) |
| `translated_by`      | enum(human, machine)   | N    | `human`     |                                                | 01 §12                                                                               |
| `status`             | enum(draft, published) | N    | `published` |                                                |                                                                                      |
| `source_hash`        | text                   | N    |             |                                                | Outdated detection                                                                   |
| `updated_at`         | timestamptz            | N    | now()       |                                                |                                                                                      |

PK `(promotion_id, locale)`; index `(environment_id, locale)`.

### 5.3 `promotion_rule`

| Column                   | Type                                                            | Null | Default                | Constraints / FK                                                                                                                                         | Description                                                                                                                                          |
| ------------------------ | --------------------------------------------------------------- | ---- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| ＋ standard columns      |                                                                 |      |                        |                                                                                                                                                          |                                                                                                                                                      |
| `promotion_id`           | uuid                                                            | N    |                        | FK → `promotion.id` ON DELETE CASCADE                                                                                                                    |                                                                                                                                                      |
| `name`                   | text                                                            | Y    |                        | ≤ 120                                                                                                                                                    | Internal label ("Suits 20 %")                                                                                                                        |
| `sort_order`             | integer                                                         | N    | 0                      |                                                                                                                                                          | Display & tie-break order within promotion                                                                                                           |
| `catalogue_predicate`    | jsonb                                                           | Y    |                        | §8.2; required for `catalogue`; optional "eligible items" filter for `order`/`tiered(subtotal)`/`shipping`; for `tiered(quantity)` selects counted units | Unit eligibility                                                                                                                                     |
| `order_predicate`        | jsonb                                                           | Y    |                        | §8.2; not allowed for `catalogue`                                                                                                                        | Cart/customer/context condition                                                                                                                      |
| `reward_type`            | enum(item_discount, subtotal_discount, shipping_discount, gift) | N    |                        | compatibility matrix §6 BR-F13-05                                                                                                                        | What is reduced                                                                                                                                      |
| `reward_value_type`      | enum(percentage, fixed, fixed_price)                            | Y    |                        | NULL iff `reward_type = gift`                                                                                                                            |                                                                                                                                                      |
| `reward_value`           | numeric(19,4)                                                   | Y    |                        | percentage: 0 < v ≤ 100; must be NULL for fixed/fixed_price (they are per channel)                                                                       | Default percentage for all channels                                                                                                                  |
| `tier_basis`             | enum(quantity, subtotal)                                        | Y    |                        | required iff promotion `type = tiered`                                                                                                                   |                                                                                                                                                      |
| `tier_mode`              | enum(all_units, incremental)                                    | Y    | `all_units`            | `tiered` + `quantity` only                                                                                                                               | `all_units`: reached tier applies to every eligible unit; `incremental`: each unit priced by the tier its ordinal falls into                         |
| `bundle_reward_mode`     | enum(per_item, fixed_off_instance, fixed_instance_price)        | Y    |                        | `bundle`/`buy_x_get_y` only                                                                                                                              | §8.5                                                                                                                                                 |
| `repeat`                 | boolean                                                         | N    | true                   | line offers                                                                                                                                              | Apply as many instances as the cart allows (bounded by `promotion.max_applications_per_order`)                                                       |
| `unit_selection`         | enum(most_expensive_first, cheapest_first)                      | N    | `most_expensive_first` | line offers                                                                                                                                              | Order in which qualifier units are consumed; reward units are always taken from the opposite end (cheapest first) unless `reward_unit_selection` set |
| `reward_unit_selection`  | enum(cheapest_first, most_expensive_first)                      | N    | `cheapest_first`       | line offers                                                                                                                                              | Which eligible units receive the reward                                                                                                              |
| `gift_variant_ids`       | uuid[]                                                          | N    | `'{}'`                 | each → `product_variant.id`; 1–10 when `reward_type = gift`                                                                                              | Candidate gift variants                                                                                                                              |
| `gift_quantity`          | integer                                                         | N    | 1                      | 1–10                                                                                                                                                     | Units per gift                                                                                                                                       |
| `gift_selection`         | enum(first_available, customer_choice)                          | N    | `first_available`      |                                                                                                                                                          | `customer_choice`: storefront lets shopper pick among `gift_variant_ids` (F15 `checkout.gift_select`)                                                |
| `shipping_method_ids`    | uuid[]                                                          | N    | `'{}'`                 | each → `shipping_method.id` (F17)                                                                                                                        | `shipping_discount`: restrict to methods; empty = all                                                                                                |
| `shipping_country_codes` | char(2)[]                                                       | N    | `'{}'`                 |                                                                                                                                                          | `shipping_discount`: restrict to destination countries                                                                                               |

Indexes: `(environment_id, promotion_id, sort_order)`.

Validation (on write; error `INVALID` with `field`):

- `catalogue` type: `reward_type = item_discount`, `catalogue_predicate` required, `order_predicate` NULL.
- `order` type: `reward_type ∈ {subtotal_discount, gift}`.
- `shipping` type: `reward_type = shipping_discount`.
- `buy_x_get_y`: ≥ 1 group with role `qualifier` and ≥ 1 with role `reward`; `reward_type = item_discount`.
- `bundle`: ≥ 1 group (single group allowed: mix-and-match "any 3 for 199"); at most 10 groups.
- `tiered` + `quantity`: exactly 1 group (role `both`) _or_ `catalogue_predicate`; `reward_type = item_discount`.
- `tiered` + `subtotal`: `reward_type ∈ {subtotal_discount, gift, shipping_discount}`.
- Max rules per promotion: 50 (`catalogue`), 1 (all other types).

### 5.4 `promotion_rule_channel`

Channel participation and channel-currency values for a rule. A rule applies in a channel **iff** a row exists.

| Column                      | Type          | Null | Default | Constraints / FK                                                                     | Description                                            |
| --------------------------- | ------------- | ---- | ------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| `environment_id`            | uuid          | N    |         |                                                                                      |                                                        |
| `promotion_rule_id`         | uuid          | N    |         | PK part, FK → `promotion_rule.id` ON DELETE CASCADE                                  |                                                        |
| `channel_id`                | uuid          | N    |         | PK part, FK → `channel.id`                                                           |                                                        |
| `currency`                  | char(3)       | N    |         | = `channel.currency` (denormalized, validated)                                       |                                                        |
| `reward_value`              | numeric(19,4) | Y    |         | percentage override (0<v≤100) or amount (≥ 0.01) for fixed/fixed_price               | Required when rule is fixed/fixed_price and not tiered |
| `max_discount_amount`       | numeric(19,4) | Y    |         | > 0                                                                                  | Cap per order per rule ("20 % up to 100 PLN")          |
| `tiers`                     | jsonb         | Y    |         | schema §5.4.1; required for `tiered`                                                 | Thresholds & values in channel currency                |
| `bundle_price_amount`       | numeric(19,4) | Y    |         | > 0; required when `bundle_reward_mode ∈ {fixed_off_instance, fixed_instance_price}` | Fixed off per instance or fixed instance price         |
| `created_at` / `updated_at` | timestamptz   | N    | now()   |                                                                                      |                                                        |

PK `(promotion_rule_id, channel_id)`; index `(environment_id, channel_id)`.

#### 5.4.1 `tiers` JSON schema

```json
{
  "type": "array",
  "minItems": 1,
  "maxItems": 10,
  "items": {
    "type": "object",
    "required": ["threshold", "value"],
    "properties": {
      "threshold": {
        "type": "string",
        "description": "quantity (integer string) when tier_basis=quantity; money decimal string when subtotal"
      },
      "value_type": {
        "enum": ["percentage", "fixed", "fixed_price"],
        "description": "defaults to rule.reward_value_type"
      },
      "value": { "type": "string", "pattern": "^\\d{1,15}(\\.\\d{1,4})?$" },
      "gift_variant_ids": { "type": "array", "items": { "type": "string" }, "maxItems": 10 },
      "label": { "type": "string", "maxLength": 60 }
    },
    "additionalProperties": false
  }
}
```

Thresholds must be strictly increasing; values must be non-decreasing in customer benefit (validation warning, not error). Examples:

```json
// Spend tiers in PLN channel (tier_basis = subtotal, value_type fixed)
[ { "threshold": "200.00", "value": "20.00", "label": "-20 zł" },
  { "threshold": "400.00", "value": "50.00", "label": "-50 zł" } ]
// Quantity tiers (tier_basis = quantity, percentage)
[ { "threshold": "3", "value": "10" }, { "threshold": "5", "value": "15" } ]
// Volume price per unit (tier_basis = quantity, fixed_price)
[ { "threshold": "3", "value_type": "fixed_price", "value": "89.00" },
  { "threshold": "10", "value_type": "fixed_price", "value": "79.00" } ]
```

### 5.5 `promotion_bundle_group`

| Column                      | Type                          | Null | Default | Constraints / FK                                                  | Description                                                                                                    |
| --------------------------- | ----------------------------- | ---- | ------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `id`                        | uuid                          | N    |         | PK                                                                | (exposed as `bgr_…` nested id; see §17)                                                                        |
| `environment_id`            | uuid                          | N    |         |                                                                   |                                                                                                                |
| `promotion_rule_id`         | uuid                          | N    |         | FK → `promotion_rule.id` ON DELETE CASCADE                        |                                                                                                                |
| `label`                     | text                          | N    |         | 1–80; translations in `promotion_translation.group_labels`        | "Suit", "Tie"                                                                                                  |
| `role`                      | enum(qualifier, reward, both) | N    | `both`  |                                                                   | `qualifier`: must be present, not discounted; `reward`: present and discounted; `both`: present and discounted |
| `selector`                  | jsonb                         | N    |         | catalogue predicate §8.2                                          | Which units can fill the group                                                                                 |
| `quantity`                  | integer                       | N    | 1       | 1–100                                                             | Units consumed per instance                                                                                    |
| `reward_value_override`     | numeric(7,4)                  | Y    |         | 0 < v ≤ 100; only `bundle_reward_mode = per_item` with percentage | Group-specific % (e.g. suit 0 %… tie 50 %)                                                                     |
| `sort_order`                | integer                       | N    | 0       |                                                                   | Display order; tie-break in matching                                                                           |
| `created_at` / `updated_at` | timestamptz                   | N    | now()   |                                                                   |                                                                                                                |

Index `(environment_id, promotion_rule_id, sort_order)`.

### 5.6 `promotion_rule_variant` — **NEW — not in registry**

Materialized set of variants matching a rule's `catalogue_predicate` or a bundle group's `selector`. Makes catalogue lookups O(1) per variant and powers "matches N products" and `offers_for_product`.

| Column              | Type        | Null | Default | Constraints / FK                                   | Description                                                  |
| ------------------- | ----------- | ---- | ------- | -------------------------------------------------- | ------------------------------------------------------------ |
| `environment_id`    | uuid        | N    |         |                                                    |                                                              |
| `promotion_rule_id` | uuid        | N    |         | FK → `promotion_rule.id` ON DELETE CASCADE         |                                                              |
| `bundle_group_id`   | uuid        | Y    |         | FK → `promotion_bundle_group.id` ON DELETE CASCADE | NULL = rule-level predicate                                  |
| `variant_id`        | uuid        | N    |         | FK → `product_variant.id` ON DELETE CASCADE        |                                                              |
| `product_id`        | uuid        | N    |         | FK → `product.id` ON DELETE CASCADE                | Denormalized                                                 |
| `promotion_id`      | uuid        | N    |         | FK → `promotion.id` ON DELETE CASCADE              | Denormalized                                                 |
| `is_excluded`       | boolean     | N    | false   |                                                    | Matches `promotion.exclude_predicate` (kept for diagnostics) |
| `matched_at`        | timestamptz | N    | now()   |                                                    |                                                              |

Unique `(environment_id, promotion_rule_id, coalesce(bundle_group_id, '00000000-0000-0000-0000-000000000000'), variant_id)`; index `(environment_id, variant_id)`; `(environment_id, product_id)`; `(environment_id, promotion_id)`.

Notes: price-range leaves (`price` field) are **not** materialized (they depend on channel and change often); rules containing them are materialized with the price leaf treated as `true` and re-checked at evaluation (`needs_runtime_check = true` in rule cache).

### 5.7 `promotion_redemption` — **NEW — not in registry**

| Column              | Type                                                                                                            | Null | Default    | Constraints / FK                            | Description                                   |
| ------------------- | --------------------------------------------------------------------------------------------------------------- | ---- | ---------- | ------------------------------------------- | --------------------------------------------- |
| `id`                | uuid                                                                                                            | N    |            | PK                                          |                                               |
| `environment_id`    | uuid                                                                                                            | N    |            |                                             |                                               |
| `promotion_id`      | uuid                                                                                                            | N    |            | FK → `promotion.id`                         |                                               |
| `promotion_rule_id` | uuid                                                                                                            | Y    |            | FK → `promotion_rule.id` ON DELETE SET NULL |                                               |
| `channel_id`        | uuid                                                                                                            | N    |            | FK → `channel.id`                           |                                               |
| `currency`          | char(3)                                                                                                         | N    |            |                                             |                                               |
| `checkout_id`       | uuid                                                                                                            | Y    |            | FK → `checkout.id` ON DELETE SET NULL       |                                               |
| `order_id`          | uuid                                                                                                            | Y    |            | FK → `sales_order.id`                       |                                               |
| `customer_id`       | uuid                                                                                                            | Y    |            | FK → `customer.id` ON DELETE SET NULL       |                                               |
| `customer_email`    | citext                                                                                                          | Y    |            | normalized §8.10                            | For guest per-customer limits                 |
| `discount_amount`   | numeric(19,4)                                                                                                   | N    |            | ≥ 0                                         | Total granted by this promotion in this order |
| `application_count` | integer                                                                                                         | N    | 1          | ≥ 1                                         | Bundle/BXGY instances or tiers applied        |
| `status`            | enum(reserved, redeemed, released)                                                                              | N    | `reserved` | §7.3                                        |                                               |
| `reserved_until`    | timestamptz                                                                                                     | Y    |            |                                             | Reservation expiry                            |
| `redeemed_at`       | timestamptz                                                                                                     | Y    |            |                                             |                                               |
| `released_at`       | timestamptz                                                                                                     | Y    |            |                                             |                                               |
| `release_reason`    | enum(checkout_expired, discount_removed, order_cancelled, order_expired, payment_failed, manual, draft_deleted) | Y    |            |                                             |                                               |
| `created_at`        | timestamptz                                                                                                     | N    | now()      |                                             |                                               |

Indexes: `(environment_id, promotion_id, status)`; `(environment_id, promotion_id, customer_id) WHERE status <> 'released'`; `(environment_id, promotion_id, customer_email) WHERE status <> 'released'`; `(environment_id, checkout_id)`; `(environment_id, order_id)`; unique `(environment_id, promotion_id, checkout_id) WHERE status = 'reserved'`.

Only promotions with `max_redemptions`, `max_redemptions_per_customer`, `budget_amounts` set, or `first_order_only` are reserved at checkout; **every** promotion gets a `redeemed` row at order creation (stats).

### 5.8 `voucher`

| Column                                    | Type                                                               | Null | Default             | Constraints / FK                                                                              | Description                                                                                                                                                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------ | ---- | ------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ＋ standard columns                       |                                                                    |      |                     |                                                                                               |                                                                                                                                                                                                                               |
| `name` [T]                                | text                                                               | N    |                     | 1–250                                                                                         | Shown on checkout discount line ("Welcome 10 %")                                                                                                                                                                              |
| `description` [T]                         | jsonb                                                              | Y    |                     | rich text                                                                                     | Terms                                                                                                                                                                                                                         |
| `type`                                    | enum(entire_order, specific_items, shipping, free_gift, promotion) | N    |                     | immutable after first redemption                                                              | §8.8                                                                                                                                                                                                                          |
| `status`                                  | enum(draft, scheduled, active, paused, ended, archived)            | N    | `draft`             | §7.1 (same machine as promotion)                                                              |                                                                                                                                                                                                                               |
| `end_reason`                              | enum(schedule, manual, budget_exhausted, redemption_limit_reached) | Y    |                     |                                                                                               |                                                                                                                                                                                                                               |
| `starts_at` / `ends_at`                   | timestamptz                                                        | Y    |                     | `ends_at > starts_at`                                                                         | Validity window                                                                                                                                                                                                               |
| `started_at` / `ended_at` / `archived_at` | timestamptz                                                        | Y    |                     |                                                                                               |                                                                                                                                                                                                                               |
| `source`                                  | enum(manual, automation, loyalty, referral, api, import)           | N    | `manual`            |                                                                                               | Who created the definition (F20 rewards create `loyalty` vouchers)                                                                                                                                                            |
| `code_mode`                               | enum(shared, unique)                                               | N    | `shared`            |                                                                                               | UI hint: shared = 1 public code; unique = many single-use/personal codes                                                                                                                                                      |
| `reward_value_type`                       | enum(percentage, fixed, fixed_price)                               | Y    |                     | NULL for `free_gift`/`promotion`; `fixed_price` only for `shipping`                           |                                                                                                                                                                                                                               |
| `reward_value`                            | numeric(19,4)                                                      | Y    |                     | percentage default (0 < v ≤ 100)                                                              | Per-channel overrides/amounts in `voucher_channel_listing`                                                                                                                                                                    |
| `item_application`                        | enum(each_unit, eligible_subtotal, cheapest_unit)                  | N    | `eligible_subtotal` | `specific_items` only                                                                         | `each_unit`: value applied per eligible unit; `eligible_subtotal`: value applied once to the sum of eligible items and allocated; `cheapest_unit`: applied once to the single cheapest eligible unit ("apply once per order") |
| `max_discounted_units`                    | integer                                                            | Y    |                     | ≥ 1; `each_unit` only                                                                         | Cap of units discounted                                                                                                                                                                                                       |
| `applicability_predicate`                 | jsonb                                                              | Y    |                     | catalogue predicate §8.2                                                                      | Advanced eligibility (attributes, price range) combined with `voucher_applicability`                                                                                                                                          |
| `gift_variant_ids`                        | uuid[]                                                             | N    | `'{}'`              | 1–10 when `free_gift`                                                                         |                                                                                                                                                                                                                               |
| `gift_quantity`                           | integer                                                            | N    | 1                   | 1–10                                                                                          |                                                                                                                                                                                                                               |
| `promotion_id`                            | uuid                                                               | Y    |                     | FK → `promotion.id`; required iff `type = promotion`; target must have `is_code_gated = true` | Code unlocks this promotion                                                                                                                                                                                                   |
| `shipping_country_codes`                  | char(2)[]                                                          | N    | `'{}'`              | `shipping` only                                                                               | Empty = all                                                                                                                                                                                                                   |
| `shipping_method_ids`                     | uuid[]                                                             | N    | `'{}'`              | `shipping` only                                                                               | Empty = all                                                                                                                                                                                                                   |
| `usage_limit`                             | integer                                                            | Y    |                     | ≥ 1                                                                                           | Total redemptions across all codes                                                                                                                                                                                            |
| `usage_count`                             | integer                                                            | N    | 0                   |                                                                                               | Cache: reserved(live)+redeemed                                                                                                                                                                                                |
| `default_code_max_uses`                   | integer                                                            | Y    |                     | ≥ 1                                                                                           | Default `voucher_code.max_uses` for new codes (1 = single-use)                                                                                                                                                                |
| `max_uses_per_customer`                   | integer                                                            | Y    |                     | ≥ 1 (1 = "once per customer")                                                                 | Counted across all codes of the voucher                                                                                                                                                                                       |
| `new_customers_only`                      | boolean                                                            | N    | false               |                                                                                               | No prior non-cancelled order by customer/email                                                                                                                                                                                |
| `staff_only`                              | boolean                                                            | N    | false               |                                                                                               | Only draft orders / order edits by staff (F18) or checkouts created via Admin API with staff actor                                                                                                                            |
| `requires_login`                          | boolean                                                            | N    | false               | forced true when segment/tier eligibility set                                                 |                                                                                                                                                                                                                               |
| `min_quantity`                            | integer                                                            | Y    |                     | ≥ 1                                                                                           | Min eligible units in cart                                                                                                                                                                                                    |
| `eligible_customer_group_ids`             | uuid[]                                                             | N    | `'{}'`              |                                                                                               | as promotion                                                                                                                                                                                                                  |
| `excluded_customer_group_ids`             | uuid[]                                                             | N    | `'{}'`              |                                                                                               |                                                                                                                                                                                                                               |
| `eligible_segment_ids`                    | uuid[]                                                             | N    | `'{}'`              |                                                                                               |                                                                                                                                                                                                                               |
| `eligible_loyalty_tier_ids`               | uuid[]                                                             | N    | `'{}'`              |                                                                                               |                                                                                                                                                                                                                               |
| `combines_with_catalogue`                 | boolean                                                            | N    | true                |                                                                                               | Applies to units already discounted by catalogue promotions (else those units are not eligible)                                                                                                                               |
| `combines_with_line`                      | boolean                                                            | N    | true                |                                                                                               | Applies alongside line offers (else units consumed by line offers not eligible)                                                                                                                                               |
| `combines_with_order_promotions`          | boolean                                                            | N    | true                |                                                                                               | Else: if any order promotion applied, voucher is rejected (`VOUCHER_NOT_COMBINABLE`) unless voucher gives more (see §8.7 step "voucher vs order")                                                                             |
| `combines_with_other_vouchers`            | boolean                                                            | N    | false               |                                                                                               | Needed for multi-code checkouts                                                                                                                                                                                               |
| `combines_with_shipping`                  | boolean                                                            | N    | true                |                                                                                               |                                                                                                                                                                                                                               |
| `exclude_discounted_items`                | boolean                                                            | N    | false               |                                                                                               |                                                                                                                                                                                                                               |
| `exclude_price_list_items`                | boolean                                                            | N    | true                |                                                                                               |                                                                                                                                                                                                                               |
| `budget_amounts`                          | jsonb                                                              | N    | `'{}'`              | as §5.1.1                                                                                     |                                                                                                                                                                                                                               |
| `budget_overflow`                         | enum(cap, skip)                                                    | N    | `cap`               |                                                                                               |                                                                                                                                                                                                                               |
| `discount_totals`                         | jsonb                                                              | N    | `'{}'`              | cache                                                                                         |                                                                                                                                                                                                                               |
| `priority`                                | integer                                                            | N    | 0                   | 0–1000                                                                                        | Ordering among multiple vouchers on one checkout                                                                                                                                                                              |
| `personal_code_settings`                  | jsonb                                                              | Y    |                     | schema §5.8.1                                                                                 | Defaults for `voucher.issue_personal_code`                                                                                                                                                                                    |
| `show_in_customer_wallet`                 | boolean                                                            | N    | true                |                                                                                               | Assigned codes visible in storefront `customer.vouchers`                                                                                                                                                                      |
| `external_reference`                      | text                                                               | Y    |                     | unique per env                                                                                |                                                                                                                                                                                                                               |

Indexes: `(environment_id, status, ends_at)`; `(environment_id, type)`; `(environment_id, promotion_id)`; `(environment_id, external_reference) UNIQUE WHERE NOT NULL`; trigram on `name`.

#### 5.8.1 `personal_code_settings`

```json
{
  "prefix": "WB-", // ≤ 10, [A-Z0-9-]
  "length": 10, // random part, 6–32
  "charset": "crockford32", // crockford32 | alnum_upper | digits
  "validity_days": 14, // per-code expires_at = issue time + days (1–730), null = voucher ends_at
  "max_uses": 1,
  "max_codes_per_customer": 1, // 1–100; issuing beyond returns the existing active code (idempotent) when "reuse_existing": true
  "reuse_existing": true
}
```

### 5.9 `voucher_code`

| Column                            | Type                                                                  | Null | Default  | Constraints / FK                                                                              | Description                                             |
| --------------------------------- | --------------------------------------------------------------------- | ---- | -------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `id`                              | uuid                                                                  | N    |          | PK (`vcc_`)                                                                                   |                                                         |
| `environment_id`                  | uuid                                                                  | N    |          |                                                                                               |                                                         |
| `voucher_id`                      | uuid                                                                  | N    |          | FK → `voucher.id` ON DELETE CASCADE                                                           |                                                         |
| `code`                            | citext                                                                | N    |          | 4–64 chars `[A-Za-z0-9_-]`, stored upper-case; **unique per environment across all vouchers** |                                                         |
| `is_active`                       | boolean                                                               | N    | true     |                                                                                               | Individually deactivatable                              |
| `max_uses`                        | integer                                                               | Y    |          | ≥ 1                                                                                           | NULL = unlimited (bounded by voucher limits)            |
| `use_count`                       | integer                                                               | N    | 0        |                                                                                               | Cache: reserved(live)+redeemed                          |
| `assigned_customer_id`            | uuid                                                                  | Y    |          | FK → `customer.id` ON DELETE SET NULL                                                         | Personal code: only this customer may use it            |
| `assigned_email`                  | citext                                                                | Y    |          | normalized                                                                                    | Personal code for guest/known email                     |
| `issued_source`                   | enum(manual, generated, imported, api, automation, loyalty, referral) | N    | `manual` |                                                                                               |                                                         |
| `issued_by_type` / `issued_by_id` | actor_ref                                                             | Y    |          |                                                                                               | e.g. automation `jrn_…`, loyalty `lrd_…`                |
| `issue_reference`                 | text                                                                  | Y    |          | ≤ 128; unique `(environment_id, voucher_id, issue_reference)` when not null                   | Idempotency for issuance (e.g. `journey_enrollment_id`) |
| `batch_id`                        | uuid                                                                  | Y    |          | FK → `discount_code_batch.id` ON DELETE SET NULL                                              |                                                         |
| `starts_at`                       | timestamptz                                                           | Y    |          |                                                                                               | Per-code start (else voucher)                           |
| `expires_at`                      | timestamptz                                                           | Y    |          |                                                                                               | Per-code expiry (else voucher `ends_at`)                |
| `first_used_at` / `last_used_at`  | timestamptz                                                           | Y    |          |                                                                                               |                                                         |
| `deactivated_at`                  | timestamptz                                                           | Y    |          |                                                                                               |                                                         |
| `created_at` / `updated_at`       | timestamptz                                                           | N    | now()    |                                                                                               |                                                         |
| `metadata`                        | jsonb                                                                 | N    | `'{}'`   | 01 §4                                                                                         |                                                         |

Indexes: `UNIQUE (environment_id, upper(code))`; `(environment_id, voucher_id, is_active)`; `(environment_id, assigned_customer_id)`; `(environment_id, assigned_email)`; `(environment_id, batch_id)`.

### 5.10 `voucher_channel_listing`

| Column                      | Type          | Null | Default | Constraints / FK                                              | Description                                                                   |
| --------------------------- | ------------- | ---- | ------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `environment_id`            | uuid          | N    |         |                                                               |                                                                               |
| `voucher_id`                | uuid          | N    |         | PK part, FK → `voucher.id` ON DELETE CASCADE                  |                                                                               |
| `channel_id`                | uuid          | N    |         | PK part, FK → `channel.id`                                    |                                                                               |
| `currency`                  | char(3)       | N    |         | = channel currency                                            |                                                                               |
| `reward_value`              | numeric(19,4) | Y    |         | percentage override or amount; required for fixed/fixed_price |                                                                               |
| `max_discount_amount`       | numeric(19,4) | Y    |         | > 0                                                           | Cap for percentage vouchers                                                   |
| `min_spent_amount`          | numeric(19,4) | Y    |         | ≥ 0                                                           | Min eligible subtotal (after catalogue & line offers, before order discounts) |
| `created_at` / `updated_at` | timestamptz   | N    | now()   |                                                               |                                                                               |

PK `(voucher_id, channel_id)`. A voucher is usable in a channel **iff** a listing row exists.

### 5.11 `voucher_applicability`

| Column                | Type                                                                   | Null | Default   | Constraints / FK                                                                                                              | Description |
| --------------------- | ---------------------------------------------------------------------- | ---- | --------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `id`                  | uuid                                                                   | N    |           | PK                                                                                                                            |             |
| `environment_id`      | uuid                                                                   | N    |           |                                                                                                                               |             |
| `voucher_id`          | uuid                                                                   | N    |           | FK → `voucher.id` ON DELETE CASCADE                                                                                           |             |
| `mode`                | enum(include, exclude)                                                 | N    | `include` |                                                                                                                               |             |
| `entity_type`         | enum(product, variant, category, collection, brand, product_type, tag) | N    |           |                                                                                                                               |             |
| `entity_id`           | uuid                                                                   | N    |           | FK to the table named by `entity_type` (service-enforced; ON DELETE of target ⇒ row deleted by consumer of `*.deleted` event) |             |
| `include_descendants` | boolean                                                                | N    | true      | category only                                                                                                                 |             |
| `created_at`          | timestamptz                                                            | N    | now()     |                                                                                                                               |             |

Unique `(environment_id, voucher_id, mode, entity_type, entity_id)`; index `(environment_id, entity_type, entity_id)`. Max 5 000 rows per voucher.

Eligibility of a unit for `specific_items` / `free_gift` (qualifying items) / `entire_order`:
`eligible = (no include rows AND applicability_predicate IS NULL) OR matches_any_include_row OR predicate_true` **AND NOT** `matches_any_exclude_row` **AND NOT** global exclusions (§8.3).

### 5.12 `voucher_redemption`

| Column                        | Type                                                                                                            | Null | Default    | Constraints / FK                          | Description                                                                                                            |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------- | ---- | ---------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `id`                          | uuid                                                                                                            | N    |            | PK                                        |                                                                                                                        |
| `environment_id`              | uuid                                                                                                            | N    |            |                                           |                                                                                                                        |
| `voucher_id`                  | uuid                                                                                                            | N    |            | FK → `voucher.id`                         |                                                                                                                        |
| `voucher_code_id`             | uuid                                                                                                            | N    |            | FK → `voucher_code.id`                    |                                                                                                                        |
| `code`                        | text                                                                                                            | N    |            | snapshot                                  |                                                                                                                        |
| `channel_id`                  | uuid                                                                                                            | N    |            | FK → `channel.id`                         |                                                                                                                        |
| `currency`                    | char(3)                                                                                                         | N    |            |                                           |                                                                                                                        |
| `checkout_id`                 | uuid                                                                                                            | Y    |            | FK → `checkout.id` ON DELETE SET NULL     |                                                                                                                        |
| `order_id`                    | uuid                                                                                                            | Y    |            | FK → `sales_order.id` (registry fixed FK) |                                                                                                                        |
| `customer_id`                 | uuid                                                                                                            | Y    |            | FK → `customer.id` ON DELETE SET NULL     |                                                                                                                        |
| `customer_email`              | citext                                                                                                          | Y    |            | normalized                                |                                                                                                                        |
| `discount_amount`             | numeric(19,4)                                                                                                   | N    | 0          | ≥ 0                                       | Total discount attributable to the code (incl. shipping, gift value)                                                   |
| `status`                      | enum(reserved, redeemed, released)                                                                              | N    | `reserved` | §7.3                                      |                                                                                                                        |
| `reserved_until`              | timestamptz                                                                                                     | Y    |            |                                           |                                                                                                                        |
| `redeemed_at` / `released_at` | timestamptz                                                                                                     | Y    |            |                                           |                                                                                                                        |
| `release_reason`              | enum(checkout_expired, discount_removed, order_cancelled, order_expired, payment_failed, manual, draft_deleted) | Y    |            |                                           |                                                                                                                        |
| `is_draft_order`              | boolean                                                                                                         | N    | false      |                                           | Redemption came from a draft order (counted only if F18 `channel_order_settings.include_draft_order_in_voucher_usage`) |
| `created_at`                  | timestamptz                                                                                                     | N    | now()      |                                           |                                                                                                                        |

Indexes: `(environment_id, voucher_id, status)`; `(environment_id, voucher_code_id, status)`; `(environment_id, voucher_id, customer_id) WHERE status <> 'released'`; `(environment_id, voucher_id, customer_email) WHERE status <> 'released'`; `(environment_id, order_id)`; unique `(environment_id, voucher_code_id, checkout_id) WHERE status = 'reserved'`.

### 5.13 `discount_code_batch` — **NEW — not in registry** (prefix `dcb`)

| Column                        | Type                                                 | Null | Default   | Constraints / FK                                                        | Description                                               |
| ----------------------------- | ---------------------------------------------------- | ---- | --------- | ----------------------------------------------------------------------- | --------------------------------------------------------- |
| ＋ standard columns           |                                                      |      |           |                                                                         |                                                           |
| `target`                      | enum(voucher_code, gift_card)                        | N    |           |                                                                         |                                                           |
| `kind`                        | enum(generate, import)                               | N    |           |                                                                         |                                                           |
| `voucher_id`                  | uuid                                                 | Y    |           | FK → `voucher.id` ON DELETE CASCADE; required iff target = voucher_code |                                                           |
| `status`                      | enum(pending, running, completed, failed, cancelled) | N    | `pending` |                                                                         |                                                           |
| `params`                      | jsonb                                                | N    |           | schema §8.9 (`generate`) / gift card params §8.11                       | Pattern, quantity, gift card balance/currency/expiry/tags |
| `source_asset_id`             | uuid                                                 | Y    |           | FK → `asset.id` (F09)                                                   | Uploaded CSV for imports                                  |
| `requested_count`             | integer                                              | N    |           | 1–1 000 000                                                             |                                                           |
| `created_count`               | integer                                              | N    | 0         |                                                                         |                                                           |
| `skipped_count`               | integer                                              | N    | 0         |                                                                         | Duplicates / invalid rows                                 |
| `error_report_asset_id`       | uuid                                                 | Y    |           | FK → `asset.id`                                                         | CSV of rejected rows                                      |
| `started_at` / `completed_at` | timestamptz                                          | Y    |           |                                                                         |                                                           |
| `error`                       | text                                                 | Y    |           |                                                                         |                                                           |

Index `(environment_id, voucher_id, created_at DESC)`; `(environment_id, target, status)`.

### 5.14 `gift_card`

| Column                            | Type                                                                                                   | Null | Default        | Constraints / FK                                          | Description                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------ | ---- | -------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| ＋ standard columns               |                                                                                                        |      |                |                                                           |                                                                                    |
| `code_hash`                       | bytea                                                                                                  | N    |                | UNIQUE `(environment_id, code_hash)`                      | HMAC-SHA256(env pepper, normalized code) — lookup key                              |
| `code_ciphertext`                 | bytea                                                                                                  | N    |                | KMS envelope-encrypted                                    | Allows reveal/resend; never returned without `gift_cards:reveal_code`              |
| `code_last4`                      | char(4)                                                                                                | N    |                |                                                           | Displayed as `•••• •••• •••• K7QX`                                                 |
| `code_prefix`                     | text                                                                                                   | Y    |                | ≤ 10                                                      | Non-secret prefix, displayed                                                       |
| `pin_hash`                        | text                                                                                                   | Y    |                | argon2id                                                  | Optional PIN (physical cards)                                                      |
| `currency`                        | char(3)                                                                                                | N    |                |                                                           |                                                                                    |
| `initial_balance_amount`          | numeric(19,4)                                                                                          | N    |                | > 0, ≤ 100 000 (configurable cap)                         |                                                                                    |
| `current_balance_amount`          | numeric(19,4)                                                                                          | N    |                | 0 ≤ x; cache of ledger                                    |                                                                                    |
| `status`                          | enum(pending, active, deactivated, expired)                                                            | N    | `active`       | §7.4                                                      | `pending` = bought, awaiting activation (payment/fulfillment/scheduled activation) |
| `is_promotional`                  | boolean                                                                                                | N    | false          |                                                           | Free/marketing card (not purchased); separate liability line & expiry rules        |
| `expires_at`                      | timestamptz                                                                                            | Y    |                |                                                           | NULL = never                                                                       |
| `source`                          | enum(purchase, manual, bulk, automation, refund, return_resolution, loyalty, import, api, replacement) | N    |                |                                                           |                                                                                    |
| `source_order_id`                 | uuid                                                                                                   | Y    |                | FK → `sales_order.id`                                     |                                                                                    |
| `source_order_line_id`            | uuid                                                                                                   | Y    |                | FK → `order_line.id` (registry fixed FK)                  |                                                                                    |
| `source_variant_id`               | uuid                                                                                                   | Y    |                | FK → `product_variant.id` ON DELETE SET NULL              | Gift-card product variant bought                                                   |
| `bought_in_channel_id`            | uuid                                                                                                   | Y    |                | FK → `channel.id`                                         |                                                                                    |
| `usable_channel_ids`              | uuid[]                                                                                                 | N    | `'{}'`         |                                                           | Empty = every channel whose currency equals `currency`                             |
| `issued_to_customer_id`           | uuid                                                                                                   | Y    |                | FK → `customer.id` ON DELETE SET NULL (registry fixed FK) | Owner/assignee (appears in customer's wallet)                                      |
| `issued_to_email`                 | citext                                                                                                 | Y    |                |                                                           |                                                                                    |
| `recipient_name`                  | text                                                                                                   | Y    |                | ≤ 120                                                     |                                                                                    |
| `recipient_email`                 | citext                                                                                                 | Y    |                | valid email                                               | Delivery target (may differ from buyer)                                            |
| `sender_name`                     | text                                                                                                   | Y    |                | ≤ 120                                                     |                                                                                    |
| `personal_message`                | text                                                                                                   | Y    |                | ≤ 500, plaintext, sanitized                               |                                                                                    |
| `send_at`                         | timestamptz                                                                                            | Y    |                | ≤ now + 365 d                                             | Scheduled delivery                                                                 |
| `delivery_status`                 | enum(not_required, pending, scheduled, sent, failed, bounced)                                          | N    | `not_required` | §7.5                                                      |                                                                                    |
| `last_sent_at`                    | timestamptz                                                                                            | Y    |                |                                                           |                                                                                    |
| `send_count`                      | integer                                                                                                | N    | 0              |                                                           |                                                                                    |
| `batch_id`                        | uuid                                                                                                   | Y    |                | FK → `discount_code_batch.id` ON DELETE SET NULL          |                                                                                    |
| `activated_at` / `deactivated_at` | timestamptz                                                                                            | Y    |                |                                                           |                                                                                    |
| `deactivation_reason`             | text                                                                                                   | Y    |                | ≤ 500                                                     |                                                                                    |
| `last_used_at`                    | timestamptz                                                                                            | Y    |                |                                                           |                                                                                    |
| `failed_attempts`                 | integer                                                                                                | N    | 0              |                                                           | Failed PIN attempts (lock at 5)                                                    |
| `locked_until`                    | timestamptz                                                                                            | Y    |                |                                                           | PIN brute-force lock                                                               |
| `external_reference`              | text                                                                                                   | Y    |                | unique per env                                            |                                                                                    |

Indexes: `UNIQUE (environment_id, code_hash)`; `(environment_id, code_last4)`; `(environment_id, status, expires_at)`; `(environment_id, issued_to_customer_id)`; `(environment_id, issued_to_email)`; `(environment_id, recipient_email)`; `(environment_id, source_order_id)`; `(environment_id, delivery_status, send_at) WHERE delivery_status = 'scheduled'`; `(environment_id, currency, status)` (liability).

No soft delete. `gift_card.delete` allowed only if no `used_in_order` events and balance untouched; otherwise deactivate.

### 5.15 `gift_card_event` (timeline + ledger, immutable)

| Column                    | Type                                                                                                                                                                                                                                                                             | Null | Default | Constraints / FK                                         | Description                                                           |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ------- | -------------------------------------------------------- | --------------------------------------------------------------------- |
| `id`                      | uuid                                                                                                                                                                                                                                                                             | N    |         | PK                                                       |                                                                       |
| `environment_id`          | uuid                                                                                                                                                                                                                                                                             | N    |         |                                                          |                                                                       |
| `gift_card_id`            | uuid                                                                                                                                                                                                                                                                             | N    |         | FK → `gift_card.id` ON DELETE CASCADE                    |                                                                       |
| `type`                    | enum(issued, bought, activated, deactivated, balance_adjusted, used_in_order, refunded_in_order, reversed, expiry_updated, expired, tags_updated, sent_to_customer, resent, delivery_failed, note_added, assigned_to_customer, unassigned_from_customer, code_revealed, updated) | N    |         |                                                          |                                                                       |
| `balance_delta_amount`    | numeric(19,4)                                                                                                                                                                                                                                                                    | Y    |         | signed; non-null for balance-affecting types             |                                                                       |
| `balance_after_amount`    | numeric(19,4)                                                                                                                                                                                                                                                                    | Y    |         | ≥ 0                                                      |                                                                       |
| `currency`                | char(3)                                                                                                                                                                                                                                                                          | N    |         |                                                          |                                                                       |
| `order_id`                | uuid                                                                                                                                                                                                                                                                             | Y    |         | FK → `sales_order.id`                                    |                                                                       |
| `checkout_id`             | uuid                                                                                                                                                                                                                                                                             | Y    |         | FK → `checkout.id` ON DELETE SET NULL                    |                                                                       |
| `order_refund_id`         | uuid                                                                                                                                                                                                                                                                             | Y    |         | FK → `order_refund.id`                                   |                                                                       |
| `actor_type` / `actor_id` | actor_ref                                                                                                                                                                                                                                                                        | Y    |         |                                                          |                                                                       |
| `reason`                  | text                                                                                                                                                                                                                                                                             | Y    |         | ≤ 500                                                    | Mandatory for `balance_adjusted`, `deactivated`                       |
| `note`                    | text                                                                                                                                                                                                                                                                             | Y    |         | ≤ 2 000                                                  | `note_added`                                                          |
| `data`                    | jsonb                                                                                                                                                                                                                                                                            | N    | `'{}'`  |                                                          | e.g. `{ "old_expires_at": …, "new_expires_at": … }`, `{ "email": … }` |
| `idempotency_key`         | text                                                                                                                                                                                                                                                                             | Y    |         | UNIQUE `(environment_id, gift_card_id, idempotency_key)` | e.g. `order:<id>:debit`                                               |
| `occurred_at`             | timestamptz                                                                                                                                                                                                                                                                      | N    | now()   |                                                          |                                                                       |

Index `(environment_id, gift_card_id, occurred_at)`; `(environment_id, order_id)`.
Balance-affecting types: `issued`/`bought` (delta = +initial), `balance_adjusted` (±), `used_in_order` (−), `refunded_in_order` (+), `reversed` (±), `expired` (− remaining). Invariant BR-F13-40.

### 5.16 `gift_card_tag`

| Column           | Type        | Null | Default | Constraints / FK                               | Description |
| ---------------- | ----------- | ---- | ------- | ---------------------------------------------- | ----------- |
| `environment_id` | uuid        | N    |         |                                                |             |
| `gift_card_id`   | uuid        | N    |         | PK part, FK → `gift_card.id` ON DELETE CASCADE |             |
| `name`           | citext      | N    |         | PK part, 1–50 chars                            |             |
| `created_at`     | timestamptz | N    | now()   |                                                |             |

Index `(environment_id, name)`. Max 20 tags per card.

### 5.17 `store_credit_account`

| Column                     | Type                         | Null | Default  | Constraints / FK     | Description                                                             |
| -------------------------- | ---------------------------- | ---- | -------- | -------------------- | ----------------------------------------------------------------------- |
| ＋ standard columns        |                              |      |          |                      |                                                                         |
| `customer_id`              | uuid                         | N    |          | FK → `customer.id`   |                                                                         |
| `currency`                 | char(3)                      | N    |          |                      |                                                                         |
| `balance_amount`           | numeric(19,4)                | N    | 0        | ≥ 0; cache of ledger |                                                                         |
| `status`                   | enum(active, frozen, closed) | N    | `active` | §7.6                 | `frozen`: cannot spend (fraud review); `closed`: customer erased/closed |
| `lifetime_credited_amount` | numeric(19,4)                | N    | 0        |                      |                                                                         |
| `lifetime_debited_amount`  | numeric(19,4)                | N    | 0        |                      |                                                                         |
| `next_expiry_at`           | timestamptz                  | Y    |          |                      | Earliest expiring open lot (for reminders)                              |
| `last_activity_at`         | timestamptz                  | Y    |          |                      |                                                                         |

Unique `(environment_id, customer_id, currency)`; index `(environment_id, status)`; `(environment_id, next_expiry_at) WHERE balance_amount > 0`.

### 5.18 `store_credit_transaction` (immutable ledger)

| Column                    | Type                                                                                                                                                                                     | Null | Default | Constraints / FK                                                                      | Description                                                                                                     |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `id`                      | uuid                                                                                                                                                                                     | N    |         | PK                                                                                    |                                                                                                                 |
| `environment_id`          | uuid                                                                                                                                                                                     | N    |         |                                                                                       |                                                                                                                 |
| `account_id`              | uuid                                                                                                                                                                                     | N    |         | FK → `store_credit_account.id`                                                        |                                                                                                                 |
| `customer_id`             | uuid                                                                                                                                                                                     | N    |         | FK → `customer.id`                                                                    | Denormalized                                                                                                    |
| `type`                    | enum(credit, debit, expiry, reversal, adjustment)                                                                                                                                        | N    |         |                                                                                       |                                                                                                                 |
| `source`                  | enum(refund, return_resolution, goodwill, loyalty_conversion, gift_card_conversion, promotion, order_payment, order_cancellation, refund_of_spend, expiry, manual_adjustment, migration) | N    |         |                                                                                       |                                                                                                                 |
| `amount`                  | numeric(19,4)                                                                                                                                                                            | N    |         | signed: credits/positive adjustments > 0; debits/expiry/negative adjustments < 0; ≠ 0 |                                                                                                                 |
| `currency`                | char(3)                                                                                                                                                                                  | N    |         | = account currency                                                                    |                                                                                                                 |
| `balance_after_amount`    | numeric(19,4)                                                                                                                                                                            | N    |         | ≥ 0                                                                                   |                                                                                                                 |
| `lot_expires_at`          | timestamptz                                                                                                                                                                              | Y    |         | credits only                                                                          | Lot expiry                                                                                                      |
| `lot_remaining_amount`    | numeric(19,4)                                                                                                                                                                            | Y    |         | credits only; 0 ≤ x ≤ amount                                                          | Mutable **only** by consumption (the single exception to immutability; updated in same tx as the consuming row) |
| `lot_allocations`         | jsonb                                                                                                                                                                                    | Y    |         | debits/expiry: `[{ "credit_transaction_id": "…", "amount": "10.00" }]`                | FIFO-by-expiry consumption record                                                                               |
| `reverses_transaction_id` | uuid                                                                                                                                                                                     | Y    |         | FK → `store_credit_transaction.id`                                                    | For `reversal`                                                                                                  |
| `order_id`                | uuid                                                                                                                                                                                     | Y    |         | FK → `sales_order.id`                                                                 |                                                                                                                 |
| `checkout_id`             | uuid                                                                                                                                                                                     | Y    |         | FK → `checkout.id` ON DELETE SET NULL                                                 |                                                                                                                 |
| `order_refund_id`         | uuid                                                                                                                                                                                     | Y    |         | FK → `order_refund.id`                                                                |                                                                                                                 |
| `order_return_id`         | uuid                                                                                                                                                                                     | Y    |         | FK → `order_return.id`                                                                |                                                                                                                 |
| `loyalty_redemption_id`   | uuid                                                                                                                                                                                     | Y    |         | FK → `loyalty_redemption.id`                                                          |                                                                                                                 |
| `gift_card_id`            | uuid                                                                                                                                                                                     | Y    |         | FK → `gift_card.id`                                                                   | gift card → store credit conversion                                                                             |
| `reason_code`             | text                                                                                                                                                                                     | Y    |         | ≤ 64, from `discount_settings.store_credit_reason_codes`                              | Required for `goodwill`, `manual_adjustment`                                                                    |
| `note`                    | text                                                                                                                                                                                     | Y    |         | ≤ 1 000                                                                               | Internal; `customer_visible_note` separate                                                                      |
| `customer_visible_note`   | text                                                                                                                                                                                     | Y    |         | ≤ 200 [plaintext]                                                                     | Shown in customer account history                                                                               |
| `actor_type` / `actor_id` | actor_ref                                                                                                                                                                                | Y    |         |                                                                                       |                                                                                                                 |
| `idempotency_key`         | text                                                                                                                                                                                     | Y    |         | UNIQUE `(environment_id, account_id, idempotency_key)`                                |                                                                                                                 |
| `occurred_at`             | timestamptz                                                                                                                                                                              | N    | now()   |                                                                                       |                                                                                                                 |

Indexes: `(environment_id, account_id, occurred_at)`; `(environment_id, account_id, lot_expires_at) WHERE type = 'credit' AND lot_remaining_amount > 0`; `(environment_id, order_id)`.

### 5.19 `discount_settings` — **NEW — not in registry** (1:1 environment)

| Column                                     | Type                            | Null | Default      | Constraints / FK                                                | Description                                                                                                                                                                                       |
| ------------------------------------------ | ------------------------------- | ---- | ------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `environment_id`                           | uuid                            | N    |              | PK                                                              |                                                                                                                                                                                                   |
| `max_codes_per_checkout`                   | smallint                        | N    | 1            | 1–5                                                             | Multiple codes per checkout                                                                                                                                                                       |
| `voucher_reservation_ttl_minutes`          | smallint                        | N    | 30           | 5–1440                                                          | Reserve window for codes/limited promotions during checkout payment                                                                                                                               |
| `release_redemption_on_order_cancel`       | boolean                         | N    | true         |                                                                 | Cancelled orders give back usage & budget                                                                                                                                                         |
| `keep_inactive_codes_attached`             | boolean                         | N    | true         |                                                                 | Cart-dependent failures keep code attached with reason (§8.8.3)                                                                                                                                   |
| `near_miss_max_gap_percent`                | smallint                        | N    | 50           | 1–100                                                           | Hint only when missing ≤ X % of threshold                                                                                                                                                         |
| `near_miss_max_hints`                      | smallint                        | N    | 3            | 0–10                                                            |                                                                                                                                                                                                   |
| `exclusive_scenario_limit`                 | smallint                        | N    | 5            | 1–10                                                            | Max exclusive candidates evaluated (§8.7)                                                                                                                                                         |
| `catalogue_price_cache_enabled`            | boolean                         | N    | true         |                                                                 | Write discounted prices to F07 caches                                                                                                                                                             |
| `gift_cards_discountable`                  | boolean                         | N    | false        |                                                                 | When false, gift-card products are excluded from all promotions/vouchers                                                                                                                          |
| `gift_card_code_length`                    | smallint                        | N    | 16           | 12–32                                                           | Random characters (excl. prefix, separators)                                                                                                                                                      |
| `gift_card_code_prefix`                    | text                            | Y    |              | ≤ 6, `[A-Z0-9]`                                                 |                                                                                                                                                                                                   |
| `gift_card_code_group_size`                | smallint                        | N    | 4            | 0 (no grouping), 4, 5                                           | Display grouping with `-`                                                                                                                                                                         |
| `gift_card_require_pin`                    | boolean                         | N    | false        |                                                                 |                                                                                                                                                                                                   |
| `gift_card_expiry_type`                    | enum(never, period, fixed_date) | N    | `never`      |                                                                 | Default for new cards                                                                                                                                                                             |
| `gift_card_expiry_period_value`            | smallint                        | Y    |              | 1–3650; required when `gift_card_expiry_type = period`          | "Expires N … after issue"                                                                                                                                                                         |
| `gift_card_expiry_period_unit`             | enum(day\|week\|month\|year)    | Y    | `month`      | total ≤ 10 years                                                | Dashboard: number + unit select (days / weeks / months / years after issue); note "Some countries prohibit gift-card expiry or require a minimum term" (guarded by `gift_card_min_expiry_months`) |
| `gift_card_expiry_fixed_date`              | date                            | Y    |              |                                                                 |                                                                                                                                                                                                   |
| `gift_card_min_expiry_months`              | smallint                        | Y    |              | 0–120                                                           | Legal guard: refuses shorter expiry for purchased cards (§8.11.4)                                                                                                                                 |
| `promotional_gift_card_expiry_months`      | smallint                        | Y    |              | 1–120                                                           | Default for `is_promotional` cards                                                                                                                                                                |
| `gift_card_issue_on`                       | enum(payment, fulfillment)      | N    | `payment`    |                                                                 | When purchased cards are activated                                                                                                                                                                |
| `gift_card_open_amount_limits`             | jsonb                           | N    | `'{}'`       | `{ "PLN": { "min": "20.00", "max": "2000.00" } }`               | Custom-amount gift card purchase bounds                                                                                                                                                           |
| `gift_card_max_balance`                    | jsonb                           | N    | `'{}'`       | `{ "PLN": "10000.00" }`                                         | Max initial/adjusted balance per currency                                                                                                                                                         |
| `gift_card_expiry_reminder_days`           | smallint[]                      | N    | `'{30,7}'`   |                                                                 | Emit `gift_card.expiring`                                                                                                                                                                         |
| `balance_check_rate_limit_per_ip_per_hour` | smallint                        | N    | 20           | 5–200                                                           |                                                                                                                                                                                                   |
| `store_credit_enabled`                     | boolean                         | N    | true         |                                                                 |                                                                                                                                                                                                   |
| `store_credit_default_expiry_months`       | smallint                        | Y    |              | 1–120                                                           | Default lot expiry for goodwill/promotion credits                                                                                                                                                 |
| `store_credit_refund_expiry_months`        | smallint                        | Y    |              |                                                                 | Expiry for refund-sourced credit (NULL recommended: never)                                                                                                                                        |
| `store_credit_reason_codes`                | jsonb                           | N    | default list | `[{ "code": "late_delivery", "label": "Late delivery" }]`, ≤ 50 |                                                                                                                                                                                                   |
| `store_credit_adjust_approval_threshold`   | jsonb                           | N    | `'{}'`       | `{ "PLN": "500.00" }`                                           | Adjustments above need `store_credit:approve`                                                                                                                                                     |
| `updated_at` / `updated_by` / `version`    |                                 |      |              |                                                                 |                                                                                                                                                                                                   |

Default `store_credit_reason_codes`: `late_delivery, damaged_item, service_recovery, price_match, return_resolution, loyalty_conversion, migration, other`.

### 5.20 `discount_daily_stat` — **NEW — not in registry**

| Column                 | Type                     | Null | Default | Constraints / FK        | Description                           |
| ---------------------- | ------------------------ | ---- | ------- | ----------------------- | ------------------------------------- |
| `environment_id`       | uuid                     | N    |         | PK part                 |                                       |
| `stat_date`            | date                     | N    |         | PK part, store timezone |                                       |
| `channel_id`           | uuid                     | N    |         | PK part                 |                                       |
| `source_type`          | enum(promotion, voucher) | N    |         | PK part                 |                                       |
| `source_id`            | uuid                     | N    |         | PK part                 | promotion or voucher id               |
| `currency`             | char(3)                  | N    |         |                         |                                       |
| `orders_count`         | integer                  | N    | 0       |                         | Orders with ≥ 1 application           |
| `redemptions_count`    | integer                  | N    | 0       |                         |                                       |
| `cancelled_count`      | integer                  | N    | 0       |                         |                                       |
| `units_discounted`     | integer                  | N    | 0       |                         |                                       |
| `discount_amount`      | numeric(19,4)            | N    | 0       |                         |                                       |
| `gross_revenue_amount` | numeric(19,4)            | N    | 0       |                         | Σ order total (gross) of those orders |
| `net_revenue_amount`   | numeric(19,4)            | N    | 0       |                         | Σ order total net of tax and refunds  |
| `new_customers_count`  | integer                  | N    | 0       |                         | First-ever orders                     |
| `refunded_amount`      | numeric(19,4)            | N    | 0       |                         |                                       |
| `updated_at`           | timestamptz              | N    | now()   |                         |                                       |

PK `(environment_id, stat_date, channel_id, source_type, source_id)`. Built from `order.created`, `order.cancelled`, `order.refunded`. Retention 25 months.

### 5.21 ER diagram

```mermaid
erDiagram
    promotion ||--o{ promotion_translation : "translated"
    promotion ||--|{ promotion_rule : "has"
    promotion_rule ||--o{ promotion_rule_channel : "per channel"
    promotion_rule ||--o{ promotion_bundle_group : "groups"
    promotion_rule ||--o{ promotion_rule_variant : "materialized"
    promotion_bundle_group ||--o{ promotion_rule_variant : "materialized"
    promotion ||--o{ promotion_redemption : "used by"
    promotion ||--o{ voucher : "unlocked by (type=promotion)"
    voucher ||--|{ voucher_code : "codes"
    voucher ||--o{ voucher_channel_listing : "per channel"
    voucher ||--o{ voucher_applicability : "scope"
    voucher ||--o{ voucher_redemption : "used"
    voucher_code ||--o{ voucher_redemption : "used"
    voucher ||--o{ discount_code_batch : "batches"
    discount_code_batch ||--o{ voucher_code : "created"
    discount_code_batch ||--o{ gift_card : "created"
    gift_card ||--o{ gift_card_event : "ledger"
    gift_card ||--o{ gift_card_tag : "tags"
    store_credit_account ||--o{ store_credit_transaction : "ledger"
    customer ||--o{ store_credit_account : "owns"
    customer ||--o{ gift_card : "issued_to"
    sales_order ||--o{ voucher_redemption : "redeems"
    sales_order ||--o{ promotion_redemption : "redeems"
    order_line ||--o{ gift_card : "purchased as"
    product_variant ||--o{ promotion_rule_variant : "matches"
    channel ||--o{ promotion_rule_channel : ""
    channel ||--o{ voucher_channel_listing : ""

    promotion {
        uuid id PK "prm_"
        text type
        text status
        int priority
        bool is_exclusive
        timestamptz starts_at
        timestamptz ends_at
    }
    promotion_rule {
        uuid id PK "prr_"
        uuid promotion_id FK
        jsonb catalogue_predicate
        jsonb order_predicate
        text reward_type
        text reward_value_type
    }
    promotion_rule_channel {
        uuid promotion_rule_id PK
        uuid channel_id PK
        numeric reward_value
        jsonb tiers
    }
    promotion_bundle_group {
        uuid id PK
        uuid promotion_rule_id FK
        text role
        jsonb selector
        int quantity
    }
    promotion_rule_variant {
        uuid promotion_rule_id FK
        uuid bundle_group_id FK
        uuid variant_id FK
    }
    promotion_redemption {
        uuid id PK
        uuid promotion_id FK
        uuid order_id FK
        text status
    }
    voucher {
        uuid id PK "vch_"
        text type
        text status
        int usage_limit
    }
    voucher_code {
        uuid id PK "vcc_"
        citext code
        int max_uses
        uuid assigned_customer_id
    }
    voucher_channel_listing {
        uuid voucher_id PK
        uuid channel_id PK
        numeric reward_value
        numeric min_spent_amount
    }
    voucher_applicability {
        uuid id PK
        text mode
        text entity_type
        uuid entity_id
    }
    voucher_redemption {
        uuid id PK
        uuid voucher_code_id FK
        uuid order_id FK
        text status
    }
    discount_code_batch {
        uuid id PK "dcb_"
        text target
        text kind
        text status
    }
    gift_card {
        uuid id PK "gc_"
        bytea code_hash
        char code_last4
        numeric current_balance_amount
        text status
    }
    gift_card_event {
        uuid id PK
        uuid gift_card_id FK
        text type
        numeric balance_delta_amount
    }
    gift_card_tag {
        uuid gift_card_id PK
        citext name PK
    }
    store_credit_account {
        uuid id PK "sca_"
        uuid customer_id FK
        char currency
        numeric balance_amount
    }
    store_credit_transaction {
        uuid id PK
        uuid account_id FK
        text type
        numeric amount
        numeric lot_remaining_amount
    }
```

---

## 6. Business rules & invariants

### 6.1 Definitions & validity

- **BR-F13-01** A promotion/voucher is _live_ at instant `t` iff `status = active` AND (`starts_at` IS NULL OR `starts_at ≤ t`) AND (`ends_at` IS NULL OR `t < ends_at`). The scheduler (§8.12) keeps `status` aligned within 60 s; the engine always re-checks the window at evaluation time (status alone is never trusted at boundaries).
- **BR-F13-02** A rule participates in channel C iff a `promotion_rule_channel` row exists for C. A voucher is usable in C iff a `voucher_channel_listing` row exists for C.
- **BR-F13-03** Fixed and fixed_price rewards are always channel-currency values (`promotion_rule_channel.reward_value`, `voucher_channel_listing.reward_value`). Activation fails with `INVALID` (`field: rules[i].channels[j].reward_value`) if missing.
- **BR-F13-04** Money literals inside predicates use `by_currency` maps (§8.2.4). A leaf whose map lacks the evaluation currency evaluates to `false` and validation emits warning `PREDICATE_CURRENCY_MISSING` for every rule channel whose currency is missing.
- **BR-F13-05** Allowed `type` × `reward_type`: catalogue → item_discount; buy_x_get_y → item_discount; bundle → item_discount; tiered(quantity) → item_discount; tiered(subtotal) → subtotal_discount | gift | shipping_discount; order → subtotal_discount | gift; shipping → shipping_discount.
- **BR-F13-06** Percentage values: `0 < v ≤ 100`. Fixed values ≥ one minor unit. `fixed_price` ≥ 0 (0 = free).
- **BR-F13-07** Activation (`draft → scheduled|active`) requires: ≥ 1 rule; every rule has ≥ 1 channel; all channel values present; predicates valid; gift variants exist and are published in each rule channel (warning if not in stock); `ends_at` in the future if set.
- **BR-F13-08** Editing an `active` promotion is allowed (name, schedule, values, predicates, limits). Each save bumps `version`, re-materializes matches, invalidates caches and emits `promotion.updated`. Checkouts re-price lazily (their `price_hash` includes `discount_config_version`, §8.1). `type` is immutable after first activation.
- **BR-F13-09** Catalogue promotions **never stack with each other**: per unit, the single best catalogue price wins (§8.4). A catalogue discount never raises a price (`fixed_price` above base ⇒ not applied).
- **BR-F13-10** Gift-card products (`product_type.kind = gift_card`) are excluded from every promotion and voucher unless `discount_settings.gift_cards_discountable = true`; they never count toward order predicates' `subtotal` (they do count toward `total_quantity` only if the flag is true).
- **BR-F13-11** Gift lines (`checkout_line.is_gift = true`) are excluded from all predicates, subtotal bases, line offers, vouchers and allocation of order discounts.
- **BR-F13-12** Bundle-component child lines (`bundle_parent_line_id IS NOT NULL`, F11) are never evaluated as units; the parent bundle line is the unit and its discounts are allocated to children by F15 using F11's allocation weights.

### 6.2 Stacking & limits

- **BR-F13-13** Every unit can be consumed by **at most one line offer** (bundle, BXGY or quantity tier), either as qualifier or reward.
- **BR-F13-14** Discounts can never make a line total negative nor make order discounts exceed the discountable subtotal; shipping discount ≤ shipping price.
- **BR-F13-15** Combinability is pairwise and symmetric: discount A and B may coexist on a checkout only if A permits B's class _and_ B permits A's class (§8.7). An `is_exclusive` promotion permits nothing.
- **BR-F13-16** Only one shipping discount applies per delivery: the one with the greatest discount (ties: priority, then oldest).
- **BR-F13-17** Max voucher codes per checkout = `discount_settings.max_codes_per_checkout`. With > 1 code, every pair must have `combines_with_other_vouchers = true`.
- **BR-F13-18** Limits count **live reservations + redemptions**: `count = Σ status='redeemed' + Σ status='reserved' AND reserved_until > now()`.
- **BR-F13-19** Per-customer identity key: `customer_id` when present, else normalized email (§8.10). A logged-in customer's past guest orders with the same email also count.
- **BR-F13-20** Budgets: remaining(channel) = `budget_amounts[channel] − discount_totals[channel]`. When remaining ≤ 0 the promotion transitions to `ended` (`end_reason = budget_exhausted`); when `max_redemptions` is reached → `ended` (`redemption_limit_reached`). Cancelled orders that release redemptions may return a promotion to `active` only via explicit staff action (`promotion.resume`), never automatically.
- **BR-F13-21** Budget enforcement is **hard at order creation** (row lock on promotion) and **soft at checkout display** (§8.6.6).
- **BR-F13-22** `first_order_only` / `new_customers_only`: ineligible if any `sales_order` with status not in (`draft`, `cancelled`, `expired`) exists for the same customer id or normalized email in the environment.
- **BR-F13-23** Segment/tier eligibility requires an identified customer (`requires_login` auto-true); membership is evaluated live (F19 `segment_membership.exited_at IS NULL`, F20 `loyalty_member.tier_id`).
- **BR-F13-24** `exclude_price_list_items = true` ⇒ units whose base price came from an F12 price list are ineligible for that promotion/voucher.
- **BR-F13-25** `exclude_discounted_items = true` ⇒ units with `compare_at_amount > base_unit_price` or with an applied catalogue discount are ineligible.

### 6.3 Vouchers

- **BR-F13-26** Codes are unique per environment across all vouchers, case-insensitive; stored upper-case; leading/trailing whitespace and inner spaces stripped on input; `O/0`, `I/1` are **not** auto-corrected (except gift cards, §8.11).
- **BR-F13-27** Static failures (code unknown, inactive, expired, not started, usage limit, customer limit, not in channel, eligibility) **reject** the code (not attached). Cart-dependent failures (min spend, min quantity, no eligible items, shipping country/method mismatch, not combinable with a better discount) **attach the code as inactive** with reason + hint when `keep_inactive_codes_attached = true` (§8.8.3).
- **BR-F13-28** A code's usage is reserved when the checkout enters payment (`checkout.payment_initialize` / `checkout.complete`) and converted to `redeemed` atomically with order creation. Removal of the code, checkout expiry, or payment failure followed by code removal releases it.
- **BR-F13-29** Personal codes (`assigned_customer_id`/`assigned_email`) are usable only by that customer/email; others get `VOUCHER_ASSIGNED_TO_OTHER_CUSTOMER` (message does not reveal the owner).
- **BR-F13-30** `staff_only` vouchers can only be applied by actors of type `user`, `app`, `api_key` with `draft_orders:write` or `orders:edit`, never via Storefront API.
- **BR-F13-31** A voucher of `type = promotion` attaches code-gated promotion P; P applies only while that code is attached and valid; P's own limits and the voucher's limits both apply.
- **BR-F13-32** Deleting a voucher with redemptions is forbidden (`DEPENDENCY`); archive instead. Deleting individual unused codes is allowed; used codes can only be deactivated.

### 6.4 Gift cards

- **BR-F13-33** Codes are generated from a CSPRNG with ≥ 80 bits of entropy (default 16 Crockford-base32 chars = 80 bits). Custom codes require ≥ 10 chars and `gift_cards:write`; a weak-code warning is shown below 16.
- **BR-F13-34** The plaintext code is shown exactly once in API responses (on creation, to the creator) and in the delivery email; afterwards only `code_last4` unless the actor has `gift_cards:reveal_code` (each reveal writes `code_revealed` event + audit entry).
- **BR-F13-35** A gift card can be used as tender only if `status = active`, not expired, balance > 0, currency = checkout currency, channel ∈ `usable_channel_ids` (or empty), PIN verified (if set).
- **BR-F13-36** Tender order (01 §6.3 step 8): gift cards in the order they were attached, then store credit, then payments. Each tender amount = min(balance, remaining amount due). Tenders never reduce tax base.
- **BR-F13-37** Debit happens atomically at order creation (`SELECT … FOR UPDATE` on the card); insufficient balance at that moment aborts order creation with `GIFT_CARD_INSUFFICIENT_BALANCE` and F15 re-prices.
- **BR-F13-38** Gift cards cannot be used to buy gift cards (configurable later; v1 fixed) — `GIFT_CARD_CANNOT_PAY_FOR_GIFT_CARD` when every remaining line is a gift-card product; when mixed, the gift-card amount applied is capped at the non-gift-card portion of the total.
- **BR-F13-39** Purchased gift cards are activated per `discount_settings.gift_card_issue_on`; a card bought in an order that is fully refunded before use is deactivated (`reason = order_refunded`); if partially used, only the remaining balance can be refunded (F18 obtains `gift_card.refundable_amount`).
- **BR-F13-40** Ledger invariant: `current_balance_amount = Σ gift_card_event.balance_delta_amount` and every balance-affecting event stores `balance_after_amount`; balance never negative.
- **BR-F13-41** Expiry of a purchased card cannot be set earlier than `issued_at + gift_card_min_expiry_months` (when configured); promotional cards exempt.

### 6.5 Store credit

- **BR-F13-42** One account per (customer, currency), created lazily on first credit.
- **BR-F13-43** Store credit is usable only by the authenticated owner, in channels with the same currency, when `store_credit_enabled` and account `status = active`.
- **BR-F13-44** Debits consume open credit lots FIFO by `lot_expires_at` (NULL last), then by `occurred_at`; recorded in `lot_allocations`.
- **BR-F13-45** `balance_amount = Σ amount` over the account's transactions; never negative. A refund of an order paid with store credit returns the store-credit portion as a `credit` (`source = refund_of_spend`) restoring the original lot expiry when not passed, else with `store_credit_refund_expiry_months`.
- **BR-F13-46** Manual adjustments require `reason_code`; adjustments above `store_credit_adjust_approval_threshold` require `store_credit:approve` (else `PERMISSION_DENIED` with `details.required = "store_credit:approve"`).
- **BR-F13-47** GDPR erasure (F14) of a customer with positive store credit: account moves to `closed`, a final `expiry` transaction (`source = manual_adjustment`, reason `customer_erased`) zeroes it after F14's confirmation step warns staff of the forfeited balance.

---

## 7. State machines

### 7.1 Promotion & voucher lifecycle (shared)

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> scheduled : activate [starts_at > now]
    draft --> active : activate [starts_at ≤ now or null]
    scheduled --> active : scheduler [starts_at ≤ now] / emit *.started
    scheduled --> draft : unschedule
    active --> paused : pause
    paused --> active : resume [ends_at null or > now]
    active --> ended : scheduler [ends_at ≤ now] / budget or limit reached / end
    paused --> ended : end / scheduler [ends_at ≤ now]
    ended --> active : resume [ends_at extended & limits not reached] (manual)
    ended --> archived : archive
    draft --> archived : archive
    paused --> archived : archive
    archived --> draft : unarchive (copy-safe: keeps id)
    draft --> [*] : delete [no redemptions]
```

| From               | Op                         | To                 | Guard                                        | Events                                                 |
| ------------------ | -------------------------- | ------------------ | -------------------------------------------- | ------------------------------------------------------ |
| draft              | `activate`                 | scheduled / active | BR-F13-07                                    | `promotion.activated`; + `promotion.started` if active |
| scheduled          | scheduler                  | active             | `starts_at ≤ now`                            | `promotion.started`                                    |
| scheduled          | `unschedule`               | draft              | —                                            | `promotion.updated`                                    |
| active             | `pause`                    | paused             | —                                            | `promotion.paused` (caches invalidated)                |
| paused             | `resume`                   | active             | window open                                  | `promotion.resumed`                                    |
| active/paused      | scheduler / `end` / budget | ended              | —                                            | `promotion.ended` (+ `promotion.budget_exhausted`)     |
| ended              | `resume`                   | active             | `ends_at` null or future; limits not reached | `promotion.resumed`, `promotion.started`               |
| ended/draft/paused | `archive`                  | archived           | —                                            | `promotion.archived`                                   |
| archived           | `unarchive`                | draft              | —                                            | `promotion.updated`                                    |

Illegal transitions return `STATE_TRANSITION`. Voucher events use the `voucher.` prefix with identical semantics.

### 7.2 Voucher code (derived state, not stored)

`code_state` computed for UI/API: `inactive` (is_active=false) → `not_started` (starts_at > now) → `expired` (expires_at ≤ now or voucher ended) → `used_up` (use_count ≥ max_uses) → `available`.

### 7.3 Redemption (voucher_redemption & promotion_redemption)

```mermaid
stateDiagram-v2
    [*] --> reserved : checkout enters payment / complete
    reserved --> redeemed : order created (same tx)
    reserved --> released : code removed / checkout expired / reservation TTL elapsed (lazy) / payment failed & checkout abandoned
    redeemed --> released : order cancelled or expired [release_redemption_on_order_cancel] / draft deleted
    released --> [*]
    redeemed --> [*]
```

- Reservation refresh: each `checkout.complete` attempt or payment session re-init extends `reserved_until = now + ttl`.
- Expired reservations are ignored by counts (BR-F13-18) and physically flipped to `released` by a sweeper every 5 min.

### 7.4 Gift card

```mermaid
stateDiagram-v2
    [*] --> pending : bought (issue_on not yet reached) / scheduled activation
    [*] --> active : issued manual/bulk/api/refund
    pending --> active : order paid / fulfilled per settings
    pending --> deactivated : order cancelled/refunded before activation
    active --> deactivated : deactivate (reason)
    deactivated --> active : activate [not expired]
    active --> expired : scheduler [expires_at ≤ now] / emit gift_card.expired (+expired ledger event)
    deactivated --> expired : scheduler
    expired --> active : expiry extended (expiry_updated) [balance restored by reversal of expired event]
```

`exhausted` is not a state: `current_balance_amount = 0` is shown as badge "Used".

### 7.5 Gift card delivery

```mermaid
stateDiagram-v2
    [*] --> not_required : no recipient email
    [*] --> scheduled : recipient + send_at > now
    [*] --> pending : recipient + send now
    scheduled --> pending : scheduler [send_at ≤ now and card active]
    pending --> sent : F19 message.delivered/sent
    pending --> failed : provider error
    sent --> bounced : message.bounced
    failed --> pending : resend
    bounced --> pending : resend (possibly new email)
    sent --> pending : resend
```

### 7.6 Store credit account

`active ⇄ frozen` (`store_credit.freeze` / `unfreeze`, reason required); `active|frozen → closed` (customer erased or explicit close with zero balance). `closed` is terminal.

---

## 8. Algorithms & computations

### 8.1 Engine contract

The **discount engine** is a pure function library inside F13, invoked in-process by F15 (checkout pricing), F18 (draft orders, order edits), F07 cache jobs and F13's own simulator. It never writes except through the explicit `commit_*` / `reserve_*` operations (§8.16).

F15 orchestrates 01 §6.3:

```
r1 = F13.evaluate_items_and_order(ctx)        # steps 2, 3, 4 (catalogue, line offers, order promos, vouchers, loyalty)
shipping_price = F17.price(method, r1.discounted_subtotal, weight, …)
r2 = F13.evaluate_shipping(ctx, r1, shipping_price)   # step 5
taxes = F12(…r1 lines, r2 shipping)            # step 6
total  = …                                     # step 7
t  = F13.apply_tenders(ctx, total)             # step 8: gift cards, store credit
```

#### 8.1.1 Input: `DiscountContext`

```json
{
  "environment_id": "env_…",
  "now": "2026-11-28T09:12:00Z",
  "surface": "storefront", // storefront | admin_checkout | draft_order | order_edit | simulator | price_cache
  "actor": { "type": "customer", "id": "cus_…", "is_staff": false },
  "channel": {
    "id": "chn_PL",
    "currency": "PLN",
    "decimals": 2,
    "prices_entered_with_tax": true,
    "timezone": "Europe/Warsaw"
  },
  "customer": {
    "id": "cus_…",
    "email": "Jan.Kowalski+promo@gmail.com",
    "identity_key": "email:jankowalski@gmail.com",
    "is_authenticated": true,
    "group_ids": ["cgr_VIP"],
    "loyalty_tier_id": "ltr_GOLD",
    "prior_orders_count": 3 // non-cancelled, non-draft, by id OR normalized email
  },
  "lines": [
    {
      "line_id": "chl_1",
      "variant_id": "var_SUIT_50",
      "product_id": "prd_SUIT",
      "quantity": 1,
      "base_unit_price": "1299.00",
      "price_source": "listing",
      "compare_at_unit_price": null,
      "is_gift": false,
      "bundle_parent_line_id": null,
      "sort_index": 0
    },
    {
      "line_id": "chl_2",
      "variant_id": "var_TIE_NAVY",
      "product_id": "prd_TIE",
      "quantity": 2,
      "base_unit_price": "149.00",
      "price_source": "listing",
      "compare_at_unit_price": "199.00",
      "is_gift": false,
      "bundle_parent_line_id": null,
      "sort_index": 1
    }
  ],
  "shipping": {
    "country": "PL",
    "country_area": null,
    "postal_code": "00-001",
    "method_id": "shm_INPOST",
    "method_kind": "pickup_point"
  },
  "voucher_codes": ["WELCOME10"], // ordered as attached
  "loyalty_discounts": [
    {
      "loyalty_redemption_id": "lrd_…",
      "value_type": "fixed",
      "value": "25.00",
      "name": "500 points reward"
    }
  ],
  "manual_discounts": [], // F18 only: { scope, line_id?, value_type, value, reason }
  "declined_gift_rule_ids": [],
  "selected_gift_variants": { "prr_GIFT": "var_SOCKS_BLACK" },
  "checkout_id": "chk_…",
  "order_id": null,
  "options": { "trace": false, "hints": true, "ignore_reservations": false, "only_public": false }
}
```

Catalogue facts per variant (category ancestor ids, collection ids, brand, tags, product type & kind, attribute value ids/numeric values, sku) are loaded by the engine from a per-request **fact cache** (batched query; ≤ 500 lines).

#### 8.1.2 Output: `DiscountResult`

```json
{
  "config_version": "dcv_9f2c…", // hash of live discount configuration for env+channel (rules cache version)
  "input_hash": "sha256:…",
  "lines": [
    {
      "line_id": "chl_1",
      "base_unit_price": "1299.00",
      "catalogue_unit_price": "1039.20",
      "catalogue_discount_id": "ad_1",
      "line_offer_amount": "51.96",
      "order_discount_amount": "0.00",
      "subtotal_before_order": "987.24",
      "total": "987.24",
      "units_consumed_by": [{ "discount_id": "ad_2", "units": 1, "role": "both" }]
    }
  ],
  "applied_discounts": [/* AppliedDiscount, §8.1.3 */],
  "gift_lines": [
    {
      "discount_id": "ad_5",
      "source": "promotion",
      "source_id": "prm_…",
      "promotion_rule_id": "prr_GIFT",
      "variant_id": "var_SOCKS_BLACK",
      "quantity": 1
    }
  ],
  "discounted_subtotal": "1285.24",
  "shipping_discount": null, // filled by evaluate_shipping
  "voucher_code_states": [
    {
      "code": "WELCOME10",
      "status": "inactive",
      "error_code": "VOUCHER_MIN_SPEND_NOT_REACHED",
      "message": "Minimum spend 1500,00 zł not reached",
      "hint_id": "hint_3a1"
    }
  ],
  "hints": [/* NearMissHint, §8.13 */],
  "reservations_required": [
    { "kind": "promotion", "id": "prm_…", "amount": "51.96" },
    { "kind": "voucher_code", "id": "vcc_…", "amount": "0.00" }
  ],
  "scenarios": null, // §8.7 rule 4 when exclusive promotions were candidates: [{ promotion_id (null = S0), benefit, chosen }]
  "trace": null // §8.14 when options.trace
}
```

#### 8.1.3 AppliedDiscount (owned by F13; persisted by F15 `checkout_discount`, F18 `order_discount`)

01 §6.3 fields **plus** optional fields marked ⊕ (additive, backward compatible):

| Field                 | Type                                                                | Notes                                                                          |
| --------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `id`                  | string                                                              | `ad_<n>` stable within a result (deterministic numbering in application order) |
| `scope`               | enum(line, order, shipping)                                         |                                                                                |
| `line_id`             | id?                                                                 | For `scope = line`                                                             |
| `source`              | enum(promotion, voucher, bundle_offer, loyalty, manual, price_list) | `bundle_offer` for `promotion.type ∈ {bundle}`; BXGY/tiers use `promotion`     |
| `source_id`           | id                                                                  | `prm_…`, `vch_…`, `lrd_…`, `prl_…`, null for manual                            |
| `promotion_rule_id`   | id?                                                                 |                                                                                |
| `voucher_code`        | string?                                                             |                                                                                |
| `name`                | string                                                              | Localized promotion/voucher name at evaluation locale                          |
| `reason`              | string                                                              | Human explanation, e.g. "Buy together: Suit + Tie (5 %)"                       |
| `value_type`          | enum(fixed, percentage, fixed_price)                                |                                                                                |
| `value`               | decimal string                                                      | Configured value (percentage or channel amount)                                |
| `amount`              | decimal string                                                      | Total discount granted by this record                                          |
| `currency`            | char(3)                                                             |                                                                                |
| `allocations`         | [{line_id, amount}]                                                 | Required for `scope = order` (01 §6.1); for line scope = single entry          |
| ⊕ `discount_class`    | enum(catalogue, line, order, shipping)                              |                                                                                |
| ⊕ `promotion_type`    | promotion.type?                                                     |                                                                                |
| ⊕ `voucher_code_id`   | id?                                                                 |                                                                                |
| ⊕ `quantity_affected` | int?                                                                | Units discounted (line scope)                                                  |
| ⊕ `application_count` | int?                                                                | Bundle/BXGY instances, tier index (1-based)                                    |
| ⊕ `is_gift_reward`    | bool                                                                | Record discounting a gift line to zero                                         |
| ⊕ `unit_amounts`      | [{line_id, units, unit_discount}]                                   | Per-unit breakdown for returns (which units got what)                          |

Persistence rules for consumers: F15/F18 store one row per AppliedDiscount (allocations jsonb); catalogue discounts are stored per line (`scope=line`, `discount_class=catalogue`) so order snapshots and refunds can show "was 1 299,00, sale 1 039,20".

#### 8.1.4 Determinism & caching

- `input_hash = sha256(canonical_json(ctx minus options) + config_version)`; F15 stores it in `checkout.price_hash` to skip recalculation.
- `config_version` = hash of (env, channel, max(`updated_at`, `version`) of all live/scheduled-in-window promotions & vouchers relevant to channel, `discount_settings.version`, minute-floor(now) when any boundary falls within the next minute). Changing any promotion bumps it.
- **Rule cache**: per (env, channel) an in-memory/redis snapshot of live and _upcoming within 24 h_ promotions with compiled predicates, invalidated by `promotion.*`/`voucher.*` events (≤ 5 s staleness, but boundaries are evaluated against `now`).
- Every ordering in the engine uses total orders with explicit tie-breaks: `(priority DESC, starts_at ASC NULLS FIRST, created_at ASC, id ASC)` for promotions; `(line sort_index ASC, line_id ASC)` for lines.

### 8.2 Predicate grammar

#### 8.2.1 Shape

```
Predicate  := Node
Node       := { "and": [Node, …] }          (1–20 children)
            | { "or":  [Node, …] }          (1–20 children)
            | { "not": Node }
            | Leaf
Leaf       := { "field": FieldName, "op": Operator, "value": Value, …field-specific options }
```

Limits: depth ≤ 6; total nodes ≤ 100; each `in`/`not_in` list ≤ 1 000 ids (catalogue) / 200 (order); serialized ≤ 32 KB. Violations → `INVALID` with `field: "rules[0].catalogue_predicate.and[2].value"` and `details.limit`.

Ids in API payloads are prefixed (`cat_…`); stored as raw uuids.

#### 8.2.2 Catalogue predicate fields (evaluated per variant in a channel)

| Field              | Operators                                                         | Value                                                                                           | Semantics                                                                                                                           |
| ------------------ | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `product`          | in, not_in                                                        | product ids                                                                                     |                                                                                                                                     |
| `variant`          | in, not_in                                                        | variant ids                                                                                     |                                                                                                                                     |
| `category`         | in, not_in, in_tree, not_in_tree                                  | category ids                                                                                    | `in`: primary or secondary category equals; `in_tree`: any of product's categories is the id or a descendant (uses `category.path`) |
| `primary_category` | in, in_tree                                                       | category ids                                                                                    | Only `product.primary_category_id`                                                                                                  |
| `collection`       | in, not_in                                                        | collection ids                                                                                  | Membership via `collection_product` (manual or smart materialized)                                                                  |
| `brand`            | in, not_in                                                        | brand ids                                                                                       |                                                                                                                                     |
| `tag`              | any_of, all_of, none_of                                           | tag ids                                                                                         |                                                                                                                                     |
| `product_type`     | in, not_in                                                        | product type ids                                                                                |                                                                                                                                     |
| `product_kind`     | in, not_in                                                        | `standard, gift_card, bundle, digital, service`                                                 |                                                                                                                                     |
| `attribute`        | in, not_in, any_of, all_of, eq, gt, gte, lt, lte, between, exists | depends on attribute input type                                                                 | Requires `"attribute": "<atr_id or slug>"`; option `"level": "product"                                                              | "variant" | "any"`(default any). Dropdown/multiselect/swatch: value ids/slugs; numeric: numbers; boolean:`eq true/false`; date: ISO dates |
| `price`            | gt, gte, lt, lte, between                                         | `{ "by_currency": { "PLN": "100.00" } }` or `{ "by_currency": { "PLN": ["100.00","500.00"] } }` | Base unit price (before catalogue discounts) in evaluation channel; **runtime-checked**, not materialized                           |
| `on_sale`          | eq                                                                | true/false                                                                                      | `compare_at_amount > price_amount` in channel                                                                                       |
| `sku`              | in, starts_with                                                   | strings (≤ 100)                                                                                 |                                                                                                                                     |
| `is_published`     | eq                                                                | true                                                                                            | Product published in evaluation channel (default implicit)                                                                          |

#### 8.2.3 Order predicate fields (evaluated per checkout/order)

| Field                    | Operators                     | Value                                                                                | Semantics                                                                                                                                                                                                             |
| ------------------------ | ----------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `subtotal`               | gt, gte, lt, lte, between     | `by_currency` money                                                                  | **Eligible subtotal** = Σ line totals after steps 2–3 of lines eligible for the rule (rule `catalogue_predicate` if present, else all), excluding gift lines, gift-card products (BR-F13-10) and promotion exclusions |
| `total_quantity`         | gt, gte, lt, lte, between, eq | integer                                                                              | Σ quantities of eligible lines                                                                                                                                                                                        |
| `distinct_products`      | gte, lte, eq                  | integer                                                                              | Count of distinct products among eligible lines                                                                                                                                                                       |
| `lines`                  | any, all, none, count_gte     | `{ "where": CataloguePredicate, "min_quantity": int, "min_subtotal": by_currency? }` | `any`: Σ qty of lines matching `where` ≥ min_quantity (default 1); `all`: every non-gift line matches; `none`: no line matches; `count_gte`: number of matching distinct lines ≥ value                                |
| `customer_group`         | in, not_in                    | customer group ids                                                                   |                                                                                                                                                                                                                       |
| `segment`                | in, not_in                    | segment ids                                                                          | F19 live membership                                                                                                                                                                                                   |
| `loyalty_tier`           | in, not_in                    | tier ids                                                                             |                                                                                                                                                                                                                       |
| `first_order`            | eq                            | true/false                                                                           | BR-F13-22                                                                                                                                                                                                             |
| `customer_orders_count`  | eq, gte, lte, between         | integer                                                                              | Prior orders                                                                                                                                                                                                          |
| `customer_authenticated` | eq                            | true/false                                                                           |                                                                                                                                                                                                                       |
| `customer_email_domain`  | in, not_in                    | domains (`company.com`)                                                              | For employee/partner offers                                                                                                                                                                                           |
| `shipping_country`       | in, not_in                    | ISO alpha-2                                                                          | Unknown until address set (§8.2.5)                                                                                                                                                                                    |
| `shipping_country_area`  | in, not_in                    | ISO 3166-2                                                                           |                                                                                                                                                                                                                       |
| `shipping_method`        | in, not_in                    | shipping method ids                                                                  |                                                                                                                                                                                                                       |
| `channel`                | in, not_in                    | channel ids                                                                          | Redundant with rule channels; allowed for readability                                                                                                                                                                 |
| `day_of_week`            | in                            | `mon…sun`                                                                            | In store timezone                                                                                                                                                                                                     |
| `local_time`             | between                       | `["17:00","20:00"]`                                                                  | Happy hour (store timezone; wraps midnight if start > end)                                                                                                                                                            |
| `checkout_metadata`      | eq, in, exists                | `{ "key": "utm_campaign", "value": "spring" }`                                       | Public metadata on checkout set by storefront/app                                                                                                                                                                     |
| `sales_surface`          | in                            | `storefront, draft_order, order_edit, admin_checkout`                                | e.g. exclude staff orders                                                                                                                                                                                             |

#### 8.2.4 Money literal

```json
{ "by_currency": { "PLN": "200.00", "EUR": "50.00", "USD": "55.00" } }
```

Ranges: `{ "by_currency": { "PLN": ["200.00", "399.99"] } }`. Decimal strings with ≤ currency decimals.

#### 8.2.5 Three-valued logic

Leaves evaluate to `true`, `false` or `unknown` (required fact absent: e.g. `shipping_country` before address entry, `segment` for guests is `false` not unknown). `and`: false if any false, else unknown if any unknown, else true. `or`: true if any true, else unknown if any unknown, else false. `not unknown = unknown`. **A rule applies only when the predicate is `true`.** `unknown` is surfaced in traces as `PREDICATE_PENDING` and can produce hints ("Free shipping to Poland" shown as conditional).

#### 8.2.6 JSON Schema (normative, abbreviated for leaves)

```json
{
  "$id": "https://schemas.platform/discounts/predicate.json",
  "$defs": {
    "node": {
      "oneOf": [
        {
          "type": "object",
          "required": ["and"],
          "properties": {
            "and": {
              "type": "array",
              "minItems": 1,
              "maxItems": 20,
              "items": { "$ref": "#/$defs/node" }
            }
          },
          "additionalProperties": false
        },
        {
          "type": "object",
          "required": ["or"],
          "properties": {
            "or": {
              "type": "array",
              "minItems": 1,
              "maxItems": 20,
              "items": { "$ref": "#/$defs/node" }
            }
          },
          "additionalProperties": false
        },
        {
          "type": "object",
          "required": ["not"],
          "properties": { "not": { "$ref": "#/$defs/node" } },
          "additionalProperties": false
        },
        { "$ref": "#/$defs/leaf" }
      ]
    },
    "leaf": {
      "type": "object",
      "required": ["field", "op"],
      "properties": {
        "field": { "type": "string" },
        "op": {
          "enum": [
            "eq",
            "neq",
            "in",
            "not_in",
            "in_tree",
            "not_in_tree",
            "any_of",
            "all_of",
            "none_of",
            "gt",
            "gte",
            "lt",
            "lte",
            "between",
            "starts_with",
            "exists",
            "any",
            "all",
            "none",
            "count_gte"
          ]
        },
        "value": {},
        "attribute": { "type": "string" },
        "level": { "enum": ["product", "variant", "any"] },
        "where": { "$ref": "#/$defs/node" },
        "min_quantity": { "type": "integer", "minimum": 1, "maximum": 1000 },
        "min_subtotal": { "$ref": "#/$defs/money" }
      },
      "additionalProperties": false
    },
    "money": {
      "type": "object",
      "required": ["by_currency"],
      "properties": {
        "by_currency": {
          "type": "object",
          "propertyNames": { "pattern": "^[A-Z]{3}$" },
          "additionalProperties": {
            "oneOf": [
              { "type": "string" },
              { "type": "array", "items": { "type": "string" }, "minItems": 2, "maxItems": 2 }
            ]
          }
        }
      }
    }
  },
  "$ref": "#/$defs/node"
}
```

Per-field validation (operator allowed for field, value types, ids exist in env) is done by the service after schema validation; unknown ids → `INVALID` `details.missing_ids`.

#### 8.2.7 Examples

Suits incl. all subcategories, except brand "Outlet":

```json
{
  "and": [
    { "field": "category", "op": "in_tree", "value": ["cat_SUITS"] },
    { "not": { "field": "brand", "op": "in", "value": ["brd_OUTLET"] } }
  ]
}
```

Navy or black ties made of silk, priced ≥ 100 PLN / 25 EUR:

```json
{
  "and": [
    { "field": "category", "op": "in_tree", "value": ["cat_TIES"] },
    { "field": "attribute", "attribute": "color", "op": "in", "value": ["navy", "black"] },
    {
      "field": "attribute",
      "attribute": "material",
      "level": "product",
      "op": "in",
      "value": ["silk"]
    },
    {
      "field": "price",
      "op": "gte",
      "value": { "by_currency": { "PLN": "100.00", "EUR": "25.00" } }
    }
  ]
}
```

Order predicate — VIP or Gold tier, subtotal ≥ 300 PLN, cart contains ≥ 2 shirts, shipped to PL:

```json
{
  "and": [
    {
      "or": [
        { "field": "customer_group", "op": "in", "value": ["cgr_VIP"] },
        { "field": "loyalty_tier", "op": "in", "value": ["ltr_GOLD"] }
      ]
    },
    { "field": "subtotal", "op": "gte", "value": { "by_currency": { "PLN": "300.00" } } },
    {
      "field": "lines",
      "op": "any",
      "value": true,
      "where": { "field": "category", "op": "in_tree", "value": ["cat_SHIRTS"] },
      "min_quantity": 2
    },
    { "field": "shipping_country", "op": "in", "value": ["PL"] }
  ]
}
```

#### 8.2.8 Evaluation & SQL compilation

```
eval_catalogue(node, facts, channel) -> TRUE|FALSE|UNKNOWN
  case and/or/not: three-valued combination (§8.2.5), short-circuit on FALSE (and) / TRUE (or)
  case leaf(field=category, op=in_tree, value=ids): any(c in facts.category_ancestor_ids for c in ids)
  case leaf(field=attribute): v = facts.attributes[attr][level]; compare per input type
  case leaf(field=price): p = facts.base_price[channel]; m = value.by_currency[channel.currency] ?? return FALSE
  …

compile_to_sql(node) -> SQL boolean over alias p (product), v (product_variant)   # used for materialization & preview counts
  and/or/not  -> (a AND b), (a OR b), NOT (a)
  product in  -> p.id = ANY(:ids)
  category in_tree -> EXISTS (SELECT 1 FROM category c WHERE c.id IN (p.primary_category_id, <secondary via product_category>)
                              AND c.path <@ ANY(:paths))        -- materialized path prefix match
  collection in -> EXISTS (SELECT 1 FROM collection_product cp WHERE cp.product_id = p.id AND cp.collection_id = ANY(:ids))
  attribute in  -> EXISTS (SELECT 1 FROM product_attribute_value pav WHERE pav.product_id = p.id AND pav.attribute_id=:a AND pav.attribute_value_id = ANY(:vals))
                   OR EXISTS (… variant_attribute_value …)        -- per level
  price         -> TRUE (runtime-checked; rule flagged needs_runtime_check)
  on_sale       -> EXISTS (SELECT 1 FROM variant_channel_listing l WHERE l.variant_id=v.id AND l.compare_at_amount > l.price_amount)  -- channel-specific ⇒ also runtime-checked
```

### 8.3 Unit eligibility for a discount D

```
unit_eligible(line, D, state):
  if line.is_gift or line.bundle_parent_line_id != null: return NO(GIFT_OR_CHILD_LINE)
  if line.product_kind == gift_card and not settings.gift_cards_discountable: return NO(GIFT_CARD_PRODUCT)
  if D.exclude_price_list_items and line.price_source == price_list: return NO(PRICE_LIST_ITEM)
  if D.class == catalogue and line.price_list.promotion_policy == exclusive: return NO(PRICE_LIST_EXCLUSIVE)        # F12 §8.6.3
  if D.class not in (catalogue, shipping) and line.price_source == price_list
       and not line.price_list.allow_order_discounts: return NO(PRICE_LIST_NO_ORDER_DISCOUNTS)                 # F12 §8.6.3
  if D.exclude_discounted_items and (line.compare_at_unit_price > line.base_unit_price or state.catalogue[line] != null):
       return NO(DISCOUNTED_ITEM)
  if D.exclude_predicate and eval_catalogue(D.exclude_predicate, line) == TRUE: return NO(EXCLUDED_BY_PREDICATE)
  if D.class in (line, order, voucher) and state.catalogue[line] != null and not D.combines_with_catalogue:
       return NO(NOT_COMBINABLE_WITH_CATALOGUE)
  if D.class in (order, voucher) and state.units_consumed(line) > 0 and not D.combines_with_line:
       return PARTIAL(only unconsumed units)          # consumed units excluded from basis
  return YES
```

A line priced by an F12 list carries `price_list` provenance (F12 §8.6.3, `{price_list_id, name, promotion_policy, allow_order_discounts, report_as_discount, list_unit_price, listing_unit_price}`). Under `best_of` the catalogue stage weighs catalogue promotions on the listing price and keeps whichever is cheaper: if the list wins (ties included), the promotions are traced `LOST_TO_PRICE_LIST`; if a promotion wins, the line continues with `price_source = listing`. Under `report_as_discount` the list's reduction is reported as an AppliedDiscount with `source = price_list` (F12 §8.6.4). Every result line carries `price_source`.

### 8.4 Step 2 — catalogue promotions (best price per unit)

```
catalogue_stage(ctx, rules):
  for line in ctx.lines (non-gift, non-child):
     cands = []
     for (promo, rule) in rules.catalogue_live_for(variant=line.variant_id, channel=ctx.channel):   # via promotion_rule_variant index
         if not eligible_customer(promo, ctx.customer): trace(promo, CUSTOMER_NOT_ELIGIBLE); continue
         if promo.is_code_gated and not code_attached_for(promo): trace(CODE_REQUIRED); continue
         if rule.needs_runtime_check and eval_catalogue(rule.catalogue_predicate, facts(line)) != TRUE: continue
         if unit_eligible(line, promo, state) is NO: trace(...); continue
         rc = rule.channel[ctx.channel]
         p  = line.base_unit_price
         new = case rule.reward_value_type
                 percentage : round_minor(p * (1 - pct(rc.reward_value ?? rule.reward_value)/100))
                 fixed      : max(0, p - rc.reward_value)
                 fixed_price: min(p, rc.reward_value)
         if new >= p: trace(NO_PRICE_IMPROVEMENT); continue
         if budget_remaining(promo, ctx.channel) is exhausted: trace(BUDGET_EXHAUSTED); continue
         cands.append((new, promo, rule))
     best = min(cands, key = (new ASC, promo.priority DESC, promo.starts_at ASC, promo.created_at ASC, promo.id ASC))
     if best:
         line.catalogue_unit_price = best.new
         emit AppliedDiscount(scope=line, class=catalogue, source=promotion, value_type, value,
                              amount = (p - best.new) * line.quantity, quantity_affected = line.quantity)
         trace others: LOST_TO_BETTER_CATALOGUE(best.promo)
     else line.catalogue_unit_price = p
```

- **Budget cap for catalogue promotions** applies at commit (§8.16); at display, an exhausted budget simply removes the candidate.
- `max_discount_amount` is ignored for catalogue rules (per-unit semantics); use `fixed`/`fixed_price` instead (validation error if set).

### 8.5 Step 3 — line offers (BXGY, quantity tiers, bundles)

#### 8.5.1 Unit pool

```
pool[line] = { remaining: line.quantity, price: line.catalogue_unit_price, sort_index }
offers = live promotions with type in (buy_x_get_y, bundle) or (type = tiered and tier_basis = quantity)
order offers by (priority DESC, starts_at ASC, created_at ASC, id ASC)
for offer in offers:
   if not eligible_customer(offer) or not order_predicate_true(offer.rule.order_predicate): trace; continue
   if conflicts_with_applied(offer, applied): trace(NOT_COMBINABLE, with=…); continue     # §8.7 (line vs line is allowed; units are disjoint)
   case offer.type:
       buy_x_get_y, bundle -> apply_group_offer(offer)
       tiered(quantity)    -> apply_quantity_tiers(offer)
```

#### 8.5.2 Group matching (`apply_group_offer`)

Inputs: groups `G1..Gk` with `quantity q_i`, `role_i`; eligible lines `E_i = { line | variant ∈ match(G_i) ∧ unit_eligible(line, offer) ∧ pool[line].remaining > 0 }`.

```
apply_group_offer(offer):
   for each g: E[g] = eligible lines; A[g] = Σ pool[l].remaining for l in E[g]
   n_max = min_g floor(A[g] / q_g)
   if not rule.repeat: n_max = min(n_max, 1)
   if promo.max_applications_per_order: n_max = min(n_max, promo.max_applications_per_order)
   if n_max == 0: record_bundle_near_miss(offer, E); return
   shape = classify(E):
       DISJOINT    if no line appears in two E[g]
       IDENTICAL   if all E[g] are the same set (BOGO, 3-for-2, single-group mix&match)
       OVERLAPPING otherwise
   case shape:
     DISJOINT:   n = n_max; assignment[g] = take_units(E[g], n * q_g, order = selection_order(g))
     IDENTICAL:  (n, assignment) = chunk_assign(E[g1], groups, n_max)
     OVERLAPPING:
        if Σ_g |E[g]| ≤ 200 and k ≤ 10: (n, assignment) = flow_assign(E, groups, n_max)      # optimal
        else:                           (n, assignment) = greedy_assign(E, groups, n_max)    # scarcest group first
   instances = build_instances(assignment, n)        # §8.5.3
   amount = reward(offer, instances)                 # §8.5.4
   apply budget cap (§8.6.6); if amount == 0: trace(ZERO_DISCOUNT); return
   consume units in pool; emit AppliedDiscount per affected line (scope=line, class=line,
        source = bundle_offer if type=bundle else promotion, application_count = n)

selection_order(g):
   role qualifier          -> rule.unit_selection            (default most_expensive_first)
   role reward             -> rule.reward_unit_selection     (default cheapest_first)
   role both               -> rule.unit_selection
   ties in price           -> sort_index ASC, line_id ASC

chunk_assign(E, groups, n_max):          # standard "for every k units, cheapest r get the reward"
   units = expand(E) sorted by price according to rule.unit_selection (DESC for most_expensive_first), tie sort_index
   k = Σ_g q_g ; r = Σ_{g: role=reward} q_g
   n = min(n_max, floor(len(units)/k))
   for i in 0..n-1:
       chunk = units[i*k : (i+1)*k]
       chunk sorted by price per rule.reward_unit_selection; reward units = first r of that order; others = qualifiers
       (role both: all k units are reward units)
   return n, assignment

flow_assign(E, groups, n_max):            # feasibility by max-flow, choice by min-cost flow
   binary search largest n in [1, n_max] such that maxflow(network(n)) == n * Σ q_g
       network(n): S -> g (cap n*q_g); g -> l for l in E[g] (cap ∞); l -> T (cap pool[l].remaining)
   solve min-cost flow on network(n) with edge cost(g -> l) =
       role reward/both-with-cheapest_first   :  +price(l) * 1e6 + sort_index(l)
       role qualifier/both-with-most_expensive:  -price(l) * 1e6 + sort_index(l)
   assignment[g] = flow on g -> l edges (units per line)
   return n, assignment

greedy_assign(E, groups, n_max):
   order groups by (A[g]/q_g ASC, sort_order ASC)        # scarcest first
   n = 0
   while n < n_max:
       tentative = copy(pool)
       for g in ordered groups: take q_g units from E[g] with tentative.remaining>0 in selection_order(g); if impossible: stop
       if all groups filled: commit tentative; n += 1 else break
   return n, assignment
```

Complexity bound: ≤ 500 lines, ≤ 10 groups, ≤ 20 line offers per channel evaluated per request (more live line offers ⇒ only the top 20 by priority are evaluated; trace `EVALUATION_LIMIT`). Target ≤ 20 ms for typical carts.

#### 8.5.3 Instances

```
build_instances(assignment, n):
   for each g: U_g = assigned units of g sorted by price DESC, then sort_index
   instance i (0..n-1) = ⋃_g U_g[i*q_g : (i+1)*q_g]
```

Instances only matter for `fixed_off_instance` and `fixed_instance_price`; deterministic by construction.

#### 8.5.4 Reward computation

```
reward(offer, instances):
  rc = rule.channel[ctx.channel]
  case rule.bundle_reward_mode:
    per_item:
       for unit u in instances where role(u) in (reward, both):
          pct = group(u).reward_value_override ?? rc.reward_value ?? rule.reward_value
          d(u) = case rule.reward_value_type
                    percentage : round_minor(price(u) * pct/100)
                    fixed      : min(price(u), rc.reward_value)
                    fixed_price: max(0, price(u) - rc.reward_value)
    fixed_off_instance:
       for inst: target = units of inst with role reward|both (all units if none flagged)
                 A = min(rc.bundle_price_amount, Σ price(target)); allocate A over target ∝ price (01 §6.1, remainder → most expensive unit)
    fixed_instance_price:
       for inst: S = Σ price(all units in inst); if S <= rc.bundle_price_amount: d = 0 (trace NO_PRICE_IMPROVEMENT for that instance)
                 else allocate (S - rc.bundle_price_amount) over all units ∝ price
  per line: amount_line = Σ d(u) for its units; quantity_affected = count units with d>0
  if rc.max_discount_amount: scale down proportionally to cap (allocation rule, remainder to largest)
  return Σ amounts
```

**Worked example — "Suit + Tie ⇒ 5 % off both"** (bundle, groups A=Suits min 1 role both, B=Ties min 1 role both, per_item 5 %, repeat true): cart Suit 1 299 × 1, Tie 149 × 2. DISJOINT; n_max = min(1, 2) = 1; A takes suit; B takes one tie (most_expensive_first, tie on price ⇒ sort_index). Discounts: suit 64.95, tie 7.45 → AppliedDiscount `bundle_offer` amount 72.40, application_count 1. The second tie remains full price and a hint `bundle_incomplete` ("Add another suit to save 5 % on your 2nd tie") is produced only if `near_miss_enabled`.

**Worked example — "3 for 2" on Shirts** (BXGY, qualifier q=2, reward q=1, same selector ⇒ IDENTICAL, 100 %): shirts 199, 179, 149, 129, 99 (5 units): units DESC = 199,179,149,129,99; k=3 ⇒ n=1; chunk [199,179,149] → cheapest 149 free. Remaining 129, 99 untouched (hint: "Add 1 more shirt to get another one free").

#### 8.5.5 Quantity tiers

```
apply_quantity_tiers(offer):
   E = eligible lines (group selector or rule.catalogue_predicate), units not consumed
   N = Σ pool[l].remaining
   tiers = rc.tiers sorted by threshold ASC; t = last tier with threshold ≤ N
   if t is None: hint(quantity_threshold, missing = tiers[0].threshold - N); return
   case rule.tier_mode:
     all_units:   every eligible unit gets tier t's value
     incremental: units ordered by rule.unit_selection; unit #k (1-based) gets the tier with largest threshold ≤ k (none ⇒ no discount)
   unit discount per value_type (percentage / fixed per unit / fixed_price per unit)
   consume all N units (they are now bound to this offer even if some got 0 in incremental mode)
   hint for next tier when exists (missing = next.threshold − N)
```

### 8.6 Step 4 — order promotions, vouchers, loyalty; allocation

#### 8.6.1 Basis

```
line.remaining_total = line.catalogue_unit_price * qty − line_offer_amount(line)       # after steps 2–3
eligible_subtotal(D) = Σ remaining_total over lines with unit_eligible(line, D) (partial lines: only unconsumed units' share)
threshold_basis(D) = eligible_subtotal(D) computed BEFORE any order-level discount (stable tier reachability)
```

#### 8.6.2 Order promotions (`order`, `tiered` with `tier_basis = subtotal` and reward ≠ shipping)

```
order_stage(ctx):
   cands = live order-class promotions ordered (priority DESC, starts_at, created_at, id)
   for P in cands:
      if not eligible_customer(P) : trace; continue
      if eval_order(P.rule.order_predicate, ctx, basis=threshold_basis(P)) != TRUE: trace(PREDICATE_FALSE|PREDICATE_PENDING, path); hints; continue
      if conflicts_with_applied(P): trace(NOT_COMBINABLE); continue
      rc = P.rule.channel[ctx.channel]
      case P.rule.reward_type:
        subtotal_discount:
           if P.type == tiered: t = highest tier with threshold ≤ threshold_basis(P); if none: hint; continue
                               value_type, value = t.value_type ?? rule.reward_value_type, t.value
           else value_type, value = rule.reward_value_type, rc.reward_value ?? rule.reward_value
           base = current eligible remaining total for P (after previously applied order discounts)
           amount = percentage ? round_minor(base * value/100) : min(value, base)
           if rc.max_discount_amount: amount = min(amount, rc.max_discount_amount)
           amount = budget_cap(P, amount)
           if amount == 0: trace(ZERO_DISCOUNT); continue
           allocations = allocate(amount, eligible lines, weights = remaining_total)          # 01 §6.1
           apply allocations (remaining_total −= alloc); emit AppliedDiscount(scope=order, class=order)
        gift:
           if P.id/rule in ctx.declined_gift_rule_ids: trace(GIFT_DECLINED); continue
           variant = ctx.selected_gift_variants[rule] if gift_selection = customer_choice and valid
                     else first of gift_variant_ids (or tier.gift_variant_ids) that is published, purchasable in channel and available ≥ gift_quantity (F10)
           if none: trace(GIFT_UNAVAILABLE); continue
           gift_lines.append({rule, variant, quantity}); AppliedDiscount(scope=line, class=order, is_gift_reward=true,
               value_type=percentage, value=100, amount = listing_price(variant) * qty)  # line_id resolved by F15 after it creates the gift line
```

Multiple order promotions stack **sequentially** (each on the remaining total), which is what makes cumulative percentages compound (10 % then 5 % = 14.5 % total), never additive.

#### 8.6.3 Vouchers

After order promotions, vouchers in order `(voucher.priority DESC, attach order ASC)`; each validated by §8.8, then:

| Voucher type     | Computation                                                                                                                                                                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `entire_order`   | as `subtotal_discount` on eligible lines (applicability rows/predicate; empty = all)                                                                                                                                                                                      |
| `specific_items` | `each_unit`: per eligible unit d = pct×price or min(value, price), up to `max_discounted_units` (most expensive first); `eligible_subtotal`: like entire_order restricted to eligible lines; `cheapest_unit`: single cheapest eligible unit gets pct or min(value, price) |
| `shipping`       | deferred to step 5 (recorded as pending shipping candidate)                                                                                                                                                                                                               |
| `free_gift`      | adds gift line like §8.6.2 gift (qualification = voucher conditions)                                                                                                                                                                                                      |
| `promotion`      | the code-gated promotion is evaluated in its normal stage (catalogue/line/order/shipping) — this stage only validates the code                                                                                                                                            |

`min_spent_amount` is compared with `threshold_basis(voucher)` (eligible subtotal after steps 2–3, before order discounts). `min_quantity` with Σ eligible units.

#### 8.6.4 Loyalty rewards (F20) and manual discounts (F18)

- Loyalty discounts (`source = loyalty`) run after vouchers, as `entire_order` fixed/percentage on all eligible lines (loyalty rewards of kind free shipping go to step 5, free product → gift line). Combinability: loyalty is treated as class `voucher` (promotions with `combines_with_voucher=false` block it; vouchers with `combines_with_other_vouchers=false` block it unless F20 reward option `combines_with_vouchers=true` — passed in context).
- Manual discounts (F18 draft orders/order edits) are applied **last** in step 3 (manual line discounts, after line offers) and step 4 (manual order discount, after loyalty), ignore combinability (staff override), and still respect BR-F13-14. As built (F15.15, 2026-12-18): `discount.evaluate` input `manual_discounts[{scope: line|order, line_id?, value_type: fixed|percentage, value, reason}]` (optional, ≤ 50); the AppliedDiscount has `source = manual`, `discount_class` line/order and the staff `reason` as name and reason; a line id not in the cart is ignored.

#### 8.6.5 Allocation (01 §6.1)

```
allocate(amount, lines, weights):
   W = Σ weights; if W == 0: error
   for l in lines: a[l] = round_half_up_minor(amount * weights[l] / W)
   diff = amount − Σ a[l]
   largest = argmax(weights, tie → sort_index ASC)
   a[largest] += diff                     # may be ±1..n minor units
   assert all a[l] ≤ weights[l]  (else redistribute overflow to next largest, deterministic)
   return a
```

#### 8.6.6 Budget capping

```
budget_cap(D, amount):
   rem = D.budget_amounts[channel] − D.discount_totals[channel] − live_reserved_amount(D, channel, excluding this checkout)
   if budget not set: return amount
   if rem ≤ 0: trace(BUDGET_EXHAUSTED); return 0
   if amount ≤ rem: return amount
   return D.budget_overflow == cap ? rem : 0      # skip ⇒ trace(BUDGET_INSUFFICIENT)
```

Per-customer & total redemption limits are checked in `eligible_customer`/`limits_ok` using BR-F13-18 counts; the evaluation is **soft** (no locks). Hard re-check at commit (§8.16).

### 8.7 Combinability & exclusive scenarios

Classes of each candidate: promotion `catalogue` → `catalogue`; `buy_x_get_y`/`bundle`/`tiered(quantity)` → `line`; `order`/`tiered(subtotal, non-shipping)` → `order`; `shipping`/`tiered(subtotal, shipping)` → `shipping`; voucher → `voucher` (its _effect_ class is recorded separately for UI); loyalty → `voucher`.

```
permits(X, cls):
   if X.is_exclusive: return false
   if X is promotion: return { catalogue: X.combines_with_catalogue, line: X.combines_with_line, order: X.combines_with_order,
                               voucher: X.combines_with_voucher, shipping: X.combines_with_shipping }[cls]
   if X is voucher:   return { catalogue: X.combines_with_catalogue, line: X.combines_with_line,
                               order: X.combines_with_order_promotions, voucher: X.combines_with_other_vouchers,
                               shipping: X.combines_with_shipping }[cls]

compatible(A, B) = permits(A, class(B)) and permits(B, class(A))
```

Resolution rules:

1. **Unit-scoped classes (catalogue, line)**: incompatibility with an earlier catalogue/line discount makes the _affected units_ ineligible for the later discount (§8.3) rather than blocking it entirely.
2. **Cart-scoped classes (order, voucher, shipping)**: a later candidate incompatible with any already-applied cart-scoped discount is skipped (`NOT_COMBINABLE`, `with = <id>`). Order is: order promotions (priority), vouchers, loyalty, shipping.
3. **Voucher vs automatic order promotion ("best for customer")**: if a voucher V is incompatible with already-applied order promotions `O*`, compute scenario S' = pipeline with `O*` removed and V applied. If total discount(S') > total discount(current) → use S' (trace `REPLACED_BY_VOUCHER` on `O*`); else V is attached **inactive** with `VOUCHER_NOT_COMBINABLE` and message "A better offer is already applied to your cart".
4. **Exclusive promotions**: let `X = {E | E.is_exclusive and E live, eligible, predicate TRUE}` ordered by priority, truncated to `exclusive_scenario_limit`.
   - Scenario `S0`: full pipeline with every exclusive removed.
   - Scenario `S_E` for each E ∈ X: pipeline containing only E (base prices, no other promotions, codes inactive `VOUCHER_NOT_COMBINABLE`, except vouchers of type `promotion` that unlock E itself).
   - Benefit(S) = Σ discount amounts (lines + order + shipping) + Σ gift line base values.
   - Choose max benefit; ties → scenario containing the higher-priority promotion; then `S0`.
5. **Shipping**: single best shipping discount among compatible candidates (BR-F13-16).

### 8.8 Vouchers

#### 8.8.1 Code entry (`checkout.promo_code_add` in F15 → `F13.validate_code`)

```
validate_code(raw, ctx):
   code = normalize(raw)                         # trim, remove internal spaces, upper-case; reject chars outside [A-Z0-9_-]
   rate_limit("code_attempt", key = checkout_id, 10/10min; key = ip, 30/10min)          → VOUCHER_RATE_LIMITED
   vc = voucher_code by (env, code); if none:
        if gift_card lookup matches (legacy path, §8.11.3) → return GIFT_CARD (F15 attaches as tender)
        return reject(VOUCHER_NOT_FOUND)
   v = vc.voucher
   static checks in this order (first failure wins → reject):
     v.status in (draft, archived)            → VOUCHER_NOT_FOUND           (do not leak existence)
     v.status == paused or not vc.is_active   → VOUCHER_INACTIVE
     window not started (vc.starts_at ?? v.starts_at) > now → VOUCHER_NOT_STARTED
     ended or (vc.expires_at ?? v.ends_at) ≤ now          → VOUCHER_EXPIRED
     no listing for ctx.channel                → VOUCHER_NOT_AVAILABLE_IN_CHANNEL
     already attached                          → VOUCHER_ALREADY_APPLIED
     attached_count ≥ max_codes_per_checkout   → VOUCHER_MAX_CODES_REACHED
     v.staff_only and actor not staff          → VOUCHER_NOT_FOUND (storefront) / VOUCHER_STAFF_ONLY (admin)
     v.usage_limit and live_count(v) ≥ limit   → VOUCHER_USAGE_LIMIT_REACHED
     vc.max_uses and live_count(vc) ≥ max      → VOUCHER_CODE_ALREADY_USED
     assigned and identity ≠ assignee          → VOUCHER_ASSIGNED_TO_OTHER_CUSTOMER  (needs email: else VOUCHER_REQUIRES_EMAIL)
     v.requires_login and not authenticated    → VOUCHER_REQUIRES_LOGIN
     per-customer limit needs identity and none → VOUCHER_REQUIRES_EMAIL
     v.max_uses_per_customer reached           → VOUCHER_CUSTOMER_LIMIT_REACHED
     v.new_customers_only and prior orders > 0 → VOUCHER_NEW_CUSTOMERS_ONLY
     group/segment/tier eligibility fails      → VOUCHER_CUSTOMER_NOT_ELIGIBLE  (details.reason: group|segment|tier)
     budget exhausted (channel)                → VOUCHER_BUDGET_EXHAUSTED
     other attached codes incompatible (combines_with_other_vouchers) → VOUCHER_NOT_COMBINABLE_WITH_CODE
   attach code; run pricing; cart-dependent outcome → §8.8.3
```

#### 8.8.2 Voucher error codes (complete)

| Code                                 | Kind           | Storefront message (default, [T] via platform message catalog)        | Attach behaviour                           |
| ------------------------------------ | -------------- | --------------------------------------------------------------------- | ------------------------------------------ |
| `VOUCHER_NOT_FOUND`                  | static         | "This code is not valid."                                             | reject                                     |
| `VOUCHER_INACTIVE`                   | static         | "This code is currently not active."                                  | reject                                     |
| `VOUCHER_NOT_STARTED`                | static         | "This code is valid from {{starts_at}}."                              | reject                                     |
| `VOUCHER_EXPIRED`                    | static         | "This code has expired."                                              | reject                                     |
| `VOUCHER_NOT_AVAILABLE_IN_CHANNEL`   | static         | "This code can't be used in this store."                              | reject                                     |
| `VOUCHER_ALREADY_APPLIED`            | static         | "This code is already applied."                                       | no-op                                      |
| `VOUCHER_MAX_CODES_REACHED`          | static         | "Only {{max}} code(s) can be used per order."                         | reject                                     |
| `VOUCHER_USAGE_LIMIT_REACHED`        | static         | "This code has reached its usage limit."                              | reject                                     |
| `VOUCHER_CODE_ALREADY_USED`          | static         | "This code has already been used."                                    | reject                                     |
| `VOUCHER_CUSTOMER_LIMIT_REACHED`     | static         | "You've already used this code."                                      | reject                                     |
| `VOUCHER_NEW_CUSTOMERS_ONLY`         | static         | "This code is for first orders only."                                 | reject                                     |
| `VOUCHER_STAFF_ONLY`                 | static (admin) | "Staff-only voucher."                                                 | reject                                     |
| `VOUCHER_REQUIRES_LOGIN`             | static         | "Sign in to use this code."                                           | reject                                     |
| `VOUCHER_REQUIRES_EMAIL`             | static         | "Enter your email to use this code."                                  | reject (F15 may retry after email capture) |
| `VOUCHER_ASSIGNED_TO_OTHER_CUSTOMER` | static         | "This code is not valid for your account."                            | reject                                     |
| `VOUCHER_CUSTOMER_NOT_ELIGIBLE`      | static         | "Your account isn't eligible for this code."                          | reject                                     |
| `VOUCHER_BUDGET_EXHAUSTED`           | static         | "This offer is no longer available."                                  | reject                                     |
| `VOUCHER_NOT_COMBINABLE_WITH_CODE`   | static         | "This code can't be combined with {{other_code}}."                    | reject                                     |
| `VOUCHER_RATE_LIMITED`               | static         | "Too many attempts. Try again later."                                 | reject (HTTP 429 semantics)                |
| `VOUCHER_MIN_SPEND_NOT_REACHED`      | cart           | "Spend {{min}} on eligible items to use this code (add {{missing}})." | attach inactive + hint                     |
| `VOUCHER_MIN_QUANTITY_NOT_REACHED`   | cart           | "Add {{missing_quantity}} more eligible item(s) to use this code."    | attach inactive + hint                     |
| `VOUCHER_NO_ELIGIBLE_ITEMS`          | cart           | "Your cart has no items eligible for this code."                      | attach inactive                            |
| `VOUCHER_SHIPPING_NOT_ELIGIBLE`      | cart           | "This code doesn't apply to the selected delivery."                   | attach inactive                            |
| `VOUCHER_SHIPPING_PENDING`           | cart (info)    | "Free delivery will apply once you choose a delivery method."         | attach inactive (pending)                  |
| `VOUCHER_NOT_COMBINABLE`             | cart           | "A better offer is already applied to your cart."                     | attach inactive                            |
| `VOUCHER_GIFT_UNAVAILABLE`           | cart           | "The free gift is currently unavailable."                             | attach inactive                            |
| `VOUCHER_PROMOTION_NOT_APPLICABLE`   | cart           | "Your cart doesn't meet this offer's conditions."                     | attach inactive (+ hint from promotion)    |
| `VOUCHER_CURRENCY_MISMATCH`          | static         | "This code can't be used with this currency."                         | reject                                     |
| `VOUCHER_NO_LONGER_AVAILABLE`        | commit         | "An offer in your cart is no longer available; prices were updated."  | removed at commit (§8.16)                  |

#### 8.8.3 Inactive attached codes

F15 keeps the code in the checkout's code list with `status = inactive`, `error_code`, `message`, `hint_id`. On every repricing the code is re-evaluated; it becomes `applied` automatically when conditions are met (no re-entry needed). Inactive codes do **not** reserve usage. Reservations are created only for `applied` codes.

### 8.9 Code generation & import

Generation params (`discount_code_batch.params` for `voucher_code`):

```json
{
  "quantity": 10000, // 1–1,000,000 (> 100,000 requires plan entitlement discounts.bulk_codes_xl)
  "pattern": "BF-####-####", // '#' = random char from charset; literal chars [A-Z0-9-_]; alternative to prefix/length
  "prefix": null,
  "suffix": null,
  "length": null, // used when pattern is null: prefix + random(length) + suffix
  "charset": "crockford32", // crockford32 (0-9A-Z minus I L O U) | alnum_upper (A-Z0-9 minus 0 O 1 I) | digits
  "max_uses": 1,
  "starts_at": null,
  "expires_at": null,
  "assign_to_customer_ids": null // optional list ≤ 10,000: one code per customer (personal codes)
}
```

```
generate(batch):
   space = |charset| ^ count('#')
   if space < 100 * quantity: fail CODE_SPACE_TOO_SMALL (details.min_random_chars)
   created = 0
   while created < quantity:
       chunk = min(5000, quantity - created)
       candidates = { render(pattern, csprng) for i in 1..chunk }
       inserted = INSERT … ON CONFLICT (environment_id, upper(code)) DO NOTHING RETURNING id
       created += |inserted|; batch.skipped_count += chunk - |inserted|
       update progress; if skipped_count > quantity: fail TOO_MANY_COLLISIONS
   emit voucher.codes_created { voucher_id, batch_id, count }
```

Import (CSV UTF-8, header row, ≤ 1,000,000 rows, ≤ 50 MB): columns `code` (required), `max_uses`, `starts_at`, `expires_at`, `assigned_email`, `assigned_customer` (id or `ext:`), `metadata.<key>`. Rows failing validation or duplicates are written to `error_report_asset_id` (columns: row, code, error). Mode `skip_duplicates` (default) or `fail_on_duplicate`.

Export: async F23 export (`export_job` entity `voucher_code`) with columns code, state, uses, max_uses, assigned email/customer, first/last used, created_at, batch. Requires `discounts:export_codes`.

Personal code issuance (`voucher.issue_personal_code`, used by F19/F20/apps):

```
issue_personal_code(voucher, customer_id | email, issue_reference?, overrides?):
   require voucher.status in (active, scheduled)
   if issue_reference exists for voucher: return existing code (idempotent)
   s = voucher.personal_code_settings ⊕ overrides
   if s.reuse_existing: return newest available code assigned to same identity if any
   if count(active assigned codes for identity) ≥ s.max_codes_per_customer: error VOUCHER_PERSONAL_CODE_LIMIT
   code = render(prefix + random(length)); expires_at = min(now + validity_days, voucher.ends_at)
   insert voucher_code(assigned_customer_id/email, issued_source, issued_by actor, max_uses = s.max_uses)
   emit voucher.code_issued { voucher_id, code_id, code, customer_id, email, expires_at }   # F19 renders into messages
```

### 8.10 Customer identity for limits

```
identity_key(ctx):
   if ctx.customer.id: return "cus:" + id      (plus email key for lookups of past guest usage)
   if email: return "email:" + normalize_email(email)
   return null
normalize_email(e):
   e = lower(trim(e)); local, domain = split('@')
   local = local.split('+')[0]
   if domain in (gmail.com, googlemail.com): local = local.replace('.', ''); domain = 'gmail.com'
   return local + '@' + domain
```

Counts for a logged-in customer = redemptions with `customer_id = id` ∪ redemptions with `customer_email = normalize(customer.email)`.

### 8.11 Gift cards

#### 8.11.1 Code generation & normalization

```
generate_gift_card_code(settings):
   raw = csprng_string(alphabet = crockford32, length = settings.gift_card_code_length)   # 16 → 80 bits
   display = (prefix ?? "") + group(raw, settings.gift_card_code_group_size, sep='-')    # e.g. GC-7K2M-Q9XP-4HTR-K7QX
normalize_gift_card_code(input):
   s = upper(input) with spaces, '-' removed; strip known prefix
   map O→0, I→1, L→1, U→V  (Crockford decoding)
   return s
code_hash = HMAC_SHA256(env_pepper_secret, normalized)      # env_pepper in KMS; rotation keeps old pepper for lookups (dual-hash) until re-hash job finishes
```

#### 8.11.2 Brute-force protection

| Layer                                                      | Limit (defaults)                                           | Action                                                                                                            |
| ---------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Per IP (storefront balance check + checkout gift card add) | `balance_check_rate_limit_per_ip_per_hour` = 20 failed / h | `GIFT_CARD_RATE_LIMITED` until window passes                                                                      |
| Per checkout                                               | 5 failed gift-card attempts / 1 h                          | Gift-card entry disabled on that checkout for 1 h                                                                 |
| Per customer                                               | 10 failed / 24 h                                           | Same; staff alert                                                                                                 |
| Per publishable key (global)                               | 500 failed / h                                             | Alert `security.gift_card_bruteforce_suspected` (F04 staff notification), auto-raise per-IP strictness ×4 for 1 h |
| PIN                                                        | 5 failed per card                                          | `locked_until = now + 1 h`, `gift_card.locked` audit                                                              |

All failures return the same `GIFT_CARD_INVALID` (no distinction between unknown, inactive, expired, wrong PIN) on the Storefront API; Admin API returns precise codes. Responses for success/failure take constant time (≥ 150 ms floor) to prevent timing oracles.

#### 8.11.3 Tender application (01 §6.3 step 8)

```
apply_tenders(ctx, total):
   due = total
   for gc in checkout.gift_cards in attach order:
       if not usable(gc, ctx) (BR-F13-35): mark tender inactive with reason; continue
       cap = due
       if every non-gift-card line … BR-F13-38: cap = min(cap, total − Σ totals of gift-card product lines)
       amt = min(gc.current_balance_amount, cap); if amt == 0: continue
       tenders.append({ type: gift_card, id: gc.id, last4, amount: amt }); due −= amt
   if ctx.store_credit_requested and customer authenticated:
       acct = store_credit_account(customer, currency); if active:
          amt = min(acct.balance_amount, due, ctx.store_credit_requested_amount ?? ∞)
          tenders.append({ type: store_credit, id: acct.id, amount: amt }); due −= amt
   return { tenders, amount_due: due }
```

No holds are placed at checkout; balances are debited at order creation (BR-F13-37).

#### 8.11.4 Expiry policy & legal guard

```
default_expiry(card):
   if card.is_promotional and settings.promotional_gift_card_expiry_months: return issued_at + that
   case settings.gift_card_expiry_type: never → null; period → issued_at + months; fixed_date → end of that date (store tz)
validate_expiry(card, expires_at):
   if not card.is_promotional and settings.gift_card_min_expiry_months
      and expires_at < issued_at + min_months: error GIFT_CARD_EXPIRY_TOO_SHORT
```

Legal reference (informational; merchant is responsible, dashboard shows this when editing expiry settings):

| Jurisdiction                 | Constraint (summary, not legal advice)                                                                                           | Suggested setting                                               |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| US federal (CARD Act, Reg E) | Purchased gift cards: expiry ≥ 5 years from issuance / last load; dormancy fees restricted; expiry must be disclosed             | `gift_card_min_expiry_months = 60`                              |
| US states (e.g. CA, others)  | Many prohibit expiry entirely for purchased cards; unclaimed-property (escheat) reporting may apply                              | `never` + liability report for escheatment                      |
| EU member states             | No single EU rule; national laws vary (several require minimum validity, e.g. multi-year; some apply general limitation periods) | Configure per legal advice; default `never`                     |
| Promotional / free cards     | Usually may expire sooner if clearly disclosed                                                                                   | `is_promotional = true` + `promotional_gift_card_expiry_months` |

#### 8.11.5 Purchase issuance

```
on order.paid (issue_on = payment) or order.fulfillment.created for gift-card lines (issue_on = fulfillment):
  for each order_line with product_kind = gift_card, units not yet issued:
     for u in 1..qty (idempotency key = order_line_id:u):
        amount = line.unit_price_gross (open amount: line metadata gift_card.amount validated at checkout)
        meta = line.metadata["gift_card"] = { recipient_name, recipient_email, sender_name, message, send_at }
        card = create gift_card(source=purchase, source_order_id, source_order_line_id, source_variant_id,
                    currency=order.currency, initial=current=amount, status=active, issued_to_customer_id=order.customer_id,
                    issued_to_email=order.email, recipient…, delivery_status = recipient? (send_at>now? scheduled : pending) : pending→buyer,
                    expires_at = default_expiry, bought_in_channel_id = order.channel_id)
        event bought (+amount)
        emit gift_card.issued { …, code (plaintext, only in event data for message rendering, flagged secret) }
  F18 auto-fulfills non-shippable gift card lines if channel setting says so; physical cards: card created as pending at order.paid and activated on fulfillment.
```

Event payloads that carry plaintext codes are delivered **only** to F19 internal consumers and webhook subscriptions of apps holding `gift_cards:reveal_code`; for all others `code` is omitted.

Checkout line metadata schema for gift-card purchase (validated by `F13.validate_gift_card_line` hook called by F15 on line add/update):

```json
{
  "gift_card": {
    "amount": "150.00",
    "recipient_name": "Anna",
    "recipient_email": "anna@example.com",
    "sender_name": "Jan",
    "message": "Happy birthday!",
    "send_at": "2026-12-24T08:00:00+01:00"
  }
}
```

Rules: `amount` only for open-amount variants (F07 `product_variant.is_open_amount`), required for them, within the listing's `open_amount_min`/`open_amount_max` and `gift_card_open_amount_limits[currency]`; `send_at` ≤ 365 days ahead; message ≤ 500 chars, stripped of HTML.

#### 8.11.6 Debit / credit

```
debit(card_id, amount, order_id, idempotency_key):              # in order-creation tx
   lock gift_card FOR UPDATE
   if event with idempotency_key exists: return it
   require usable(card) and card.current_balance_amount ≥ amount  else GIFT_CARD_INSUFFICIENT_BALANCE / GIFT_CARD_NOT_USABLE
   card.current_balance_amount −= amount; last_used_at = now
   insert gift_card_event(used_in_order, −amount, balance_after, order_id)
   emit gift_card.used, gift_card.balance_changed
credit(card_id, amount, order_id, order_refund_id?, reason):      # cancellation / refund to original gift card
   lock; card.current_balance_amount += amount (≤ initial + Σ positive adjustments; no cap otherwise)
   if card.status == expired and refund_policy = reactivate: status stays expired unless staff extends; F18 may instead credit store credit
   insert gift_card_event(refunded_in_order, +amount); emit gift_card.balance_changed
refundable_amount(card) = card.status != deactivated ? card.current_balance_amount : 0   # used by F18 for refunds of purchased cards
```

#### 8.11.7 Liability report

```
liability(as_of, currency?, group_by = [currency, is_promotional, source, issue_month]):
   for each card issued ≤ as_of:
       balance_as_of = Σ balance_delta_amount of events with occurred_at ≤ as_of
       state_as_of   = reconstructed from status events
   output rows: currency, is_promotional, source, issue_month, cards_count, issued_amount, redeemed_amount (Σ used − refunded),
                expired_amount (breakage realized), outstanding_amount (balance_as_of where state ∈ {active, pending, deactivated}),
                estimated_breakage = outstanding of cards with no activity in 24 months
```

Store credit liability analogously from `store_credit_transaction` (outstanding = Σ amount ≤ as_of per account). Export CSV/XLSX via F23.

### 8.12 Scheduler & storefront price precomputation

#### 8.12.1 Boundary scheduler (every 60 s, per region; idempotent)

```
for p in promotions/vouchers where status = scheduled and starts_at ≤ now: transition → active; emit *.started
for p where status in (active, paused) and ends_at ≤ now: transition → ended (schedule); emit *.ended
for vouchers/promotions with exhausted budget/limits (flag set at commit): → ended; emit *.budget_exhausted + *.ended
for gift cards status active and expires_at ≤ now: expire (ledger event expired −balance); emit gift_card.expired
for gift cards delivery_status = scheduled and send_at ≤ now and status = active: delivery_status = pending; email the code through F19 (notification gift_card.delivery, §27)
daily 03:00 store tz: gift_card.expiring for cards expiring in each of gift_card_expiry_reminder_days; store credit lots expiring (store_credit.expiring); expire store credit lots (§8.15)
every 5 min: release expired reservations (§7.3)
```

#### 8.12.2 Materialization of `promotion_rule_variant`

```
materialize(rule):                          # on rule create/update, promotion activate, nightly full re-sync
   for selector in [rule.catalogue_predicate] + [g.selector for g in groups]:
       ids = SELECT v.id, p.id FROM product_variant v JOIN product p … WHERE compile_to_sql(selector)
       excl = promotion.exclude_predicate ? SELECT … WHERE compile_to_sql(excl) : ∅
       diff against existing rows (insert new, delete missing, update is_excluded)
   bump rule cache version; enqueue price_cache_refresh(variants added ∪ removed) if type = catalogue
incremental(product_id):                    # on product.updated, variant.created/updated/deleted, collection membership change, attribute change
   facts = load_facts(product)
   for rule in env.rules where promotion.status in (draft? no; scheduled, active, paused):   # ≤ 2,000 rules per env
       for selector of rule: m = eval_catalogue(selector, facts) == TRUE (price leaf treated TRUE)
       upsert/delete rows for the product's variants
   enqueue price_cache_refresh(product variants) if any catalogue rule changed membership
```

#### 8.12.3 Discounted price cache (F07 `variant_channel_listing.discounted_price_amount`, `discount_promotion_id`, `discounted_price_updated_at`)

```
price_cache_refresh(variant_ids, channel_ids = all listed):
   rows = []
   for (v, c):
      base = vcl.price_amount
      public_rules = catalogue rules matching v, rule in channel c, promotion with:
                       no customer eligibility restrictions (groups/segments/tiers/first_order/requires_login empty/false)
                       and not is_code_gated
      live = rules live at now (BR-F13-01)
      best = min price per §8.4 over live (budget-exhausted excluded)
      next_boundary = min over public_rules of {starts_at > now, ends_at > now}
      rows.append({ variant_id: v, channel_id: c,
                    discounted_price: best ? best.price : NULL,        # F07 semantics: NULL ⇒ no promotion
                    promotion_id: best?.promotion_id })
      boundary_index[(v, c)] = next_boundary                          # F13-internal (rule cache), drives the read guard
   F07.variant_channel_listing.set_discounted_prices(rows)            # F07 BR-F07-36: writes vcl, recomputes product_channel_listing
                                                                      # discounted_price_min/max, appends variant_price_history
                                                                      # (price_kind = discounted_price, promotion_id) for Omnibus
```

**Read path guard (storefront):** when serving a variant price, if a promotion boundary for that variant/channel (`boundary_index`, kept in the F13 rule cache) lies between `discounted_price_updated_at` and now, the API computes the catalogue price live from the rule cache for that variant (≤ 1 ms) and enqueues a refresh; this guarantees exact switching at boundaries even if the job lags. Personalized prices (customer-specific catalogue promotions) are computed live when the Storefront request carries a customer token (`pricing.personalized = true`), never cached cross-customer.

Invalidation triggers → `price_cache_refresh` scope:

| Trigger                                                                                    | Scope                                                     |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| `promotion.started/ended/paused/resumed/archived` (catalogue)                              | all variants in `promotion_rule_variant` of the promotion |
| rule update / channel values change                                                        | rule's variants (old ∪ new)                               |
| `variant.price_changed`                                                                    | that variant/channel                                      |
| `product.updated` (category, brand, tags, attributes, type) / collection membership change | product's variants (after incremental materialization)    |
| `product.published`, listing created                                                       | product variants in that channel                          |
| `discount_settings` change of `catalogue_price_cache_enabled`                              | full rebuild (bulk job, F23 `bulk_operation`)             |

Bulk refresh runs in chunks of 1,000 variants; a promotion matching 200 k variants refreshes in ≤ 5 min (target throughput 1,000 variants/s per worker).

### 8.13 Near-miss hints

```
hints(ctx, result):
   if not ctx.options.hints: return []
   H = []
   for D in candidates with near_miss_enabled (promotions) or attached inactive codes:
      g = extract_gap(D, ctx)         # returns kind, threshold, current, missing or None
      # extract_gap only handles predicates of the form AND(all other leaves TRUE, exactly one gap leaf):
      #   subtotal gte/gt X          → subtotal_threshold, missing = X − threshold_basis(D) (+1 minor unit for gt)
      #   total_quantity gte N       → quantity_threshold
      #   lines any where W min_quantity N → quantity_threshold with selector W
      #   tiered: next tier above current basis → *_threshold for next tier (even when a lower tier applies)
      #   bundle/BXGY with ≥ 1 group satisfied and others missing → bundle_incomplete with missing groups' selectors
      #   voucher min_spent / min_quantity → as above
      if g is None: continue
      if kind is *_threshold and missing / threshold > settings.near_miss_max_gap_percent / 100: continue
      H.append(hint(D, g))
   F15 merges F17 free-shipping thresholds (kind free_shipping_threshold) into the same list
   sort H by (kind priority: bundle_incomplete, subtotal_threshold, quantity_threshold, free_shipping_threshold), then missing/threshold ASC
   return first settings.near_miss_max_hints
```

NearMissHint schema:

```json
{
  "id": "hint_5b1e",
  "kind": "subtotal_threshold", // subtotal_threshold | quantity_threshold | bundle_incomplete | free_shipping_threshold
  "source": { "type": "promotion", "id": "prm_SPEND", "rule_id": "prr_…", "voucher_code": null },
  "threshold": { "amount": "200.00", "currency": "PLN" },
  "current": { "amount": "170.00", "currency": "PLN" },
  "missing_amount": { "amount": "30.00", "currency": "PLN" },
  "missing_quantity": null,
  "progress": 0.85,
  "reward_preview": {
    "value_type": "fixed",
    "value": "20.00",
    "label": "-20 zł",
    "estimated_discount": { "amount": "20.00", "currency": "PLN" }
  },
  "missing_groups": [], // bundle_incomplete: [{ "group_id": "bgr_…", "label": "Tie", "quantity": 1, "selector_ref": "prr_…/bgr_…" }]
  "message": "Add 30,00 zł more to get 20 zł off",
  "terms_url": null
}
```

Message rendering: `promotion.near_miss_template` (translated) or default per kind and locale; money formatted per locale. F11 resolves `missing_groups[].selector_ref` to product suggestions ("Complete the bundle").

### 8.14 Explanation trace (Admin/simulator only)

```json
{
  "evaluated_at": "2026-11-28T09:12:00Z",
  "config_version": "dcv_…",
  "scenario": "S0",
  "scenarios": [
    { "id": "S0", "benefit": "123.40" },
    { "id": "S_prm_CLEAR", "benefit": "90.00" }
  ],
  "candidates": [
    {
      "source": {
        "type": "promotion",
        "id": "prm_BF",
        "name": "Black Friday Suits",
        "type": "catalogue"
      },
      "status": "applied",
      "amount": "259.80",
      "lines": [
        {
          "line_id": "chl_1",
          "result": "applied",
          "unit_price_before": "1299.00",
          "unit_price_after": "1039.20"
        }
      ]
    },
    {
      "source": { "type": "promotion", "id": "prm_SPEND400" },
      "status": "not_applied",
      "reasons": [
        { "code": "PREDICATE_FALSE", "path": "and[0]", "detail": "subtotal 285.00 < 400.00 PLN" }
      ]
    },
    {
      "source": { "type": "voucher", "id": "vch_WELCOME", "code": "WELCOME10" },
      "status": "not_applied",
      "reasons": [
        {
          "code": "NOT_COMBINABLE",
          "with": "prm_FIRST",
          "detail": "voucher.combines_with_order_promotions = false; automatic offer was better (50.00 > 28.50)"
        }
      ]
    }
  ]
}
```

Reason codes: `NOT_LIVE` (with status/window detail), `NOT_IN_CHANNEL`, `CUSTOMER_NOT_ELIGIBLE` (`group`, `excluded_group`, `segment`, `tier`, `first_order`, `login`), `CODE_REQUIRED`, `PREDICATE_FALSE` (path), `PREDICATE_PENDING` (unknown facts), `NO_ELIGIBLE_ITEMS`, `EXCLUDED_ITEM` (per line: `PRICE_LIST_ITEM`, `DISCOUNTED_ITEM`, `GIFT_CARD_PRODUCT`, `EXCLUDED_BY_PREDICATE`), `LOST_TO_BETTER_CATALOGUE`, `UNITS_ALREADY_CONSUMED`, `NOT_COMBINABLE` (with), `REPLACED_BY_VOUCHER`, `EXCLUSIVE_SCENARIO_NOT_CHOSEN`, `BUDGET_EXHAUSTED`, `BUDGET_INSUFFICIENT`, `REDEMPTION_LIMIT_REACHED`, `CUSTOMER_LIMIT_REACHED`, `NO_PRICE_IMPROVEMENT`, `ZERO_DISCOUNT`, `GIFT_UNAVAILABLE`, `GIFT_DECLINED`, `EVALUATION_LIMIT`, `CAPPED` (max_discount_amount / budget).

### 8.15 Store credit

```
credit(customer, currency, amount, source, reason_code?, expires_at?, refs, idempotency_key):
   acct = upsert store_credit_account(customer, currency)       # lazily created
   lock acct; require acct.status != closed
   if idempotent hit: return
   if source in (goodwill, manual_adjustment) and above approval threshold and actor lacks store_credit:approve: PERMISSION_DENIED
   expires_at = expires_at ?? (source == refund|refund_of_spend|return_resolution ? settings.store_credit_refund_expiry_months
                                : settings.store_credit_default_expiry_months) → absolute
   insert tx(type=credit, amount=+a, lot_expires_at, lot_remaining_amount=a, balance_after = bal + a)
   acct.balance += a; lifetime_credited += a; next_expiry_at = min(open lots)
   emit store_credit.credited

debit(account, amount, order_id, idempotency_key):              # at order creation
   lock acct; require active and balance ≥ amount  else STORE_CREDIT_INSUFFICIENT / STORE_CREDIT_ACCOUNT_FROZEN
   lots = open credit lots ORDER BY lot_expires_at ASC NULLS LAST, occurred_at ASC FOR UPDATE
   take FIFO until amount covered → lot_allocations; decrement lot_remaining_amount
   insert tx(type=debit, source=order_payment, amount=−a, lot_allocations, balance_after)
   emit store_credit.debited

reverse_debit(order_id):                                         # order cancelled / refund of store-credit portion
   for each debit tx of order (minus already reversed): re-credit to the same lots if not expired (restore lot_remaining_amount)
       else new credit lot with refund expiry policy; insert tx(type=reversal, reverses_transaction_id)
expire_lots(): for lots with lot_expires_at ≤ now and remaining > 0: insert tx(type=expiry, amount=−remaining, lot_allocations=[lot]); lot_remaining=0
```

### 8.16 Commit at order creation & release

```
commit_discounts(checkout, order, result, tenders):      # called by F15 inside the order-creation DB transaction
   P = promotions in result needing limits/budgets; V = vouchers & codes applied
   lock rows in deterministic order: promotion (by id), voucher (by id), voucher_code (by id)   # avoids deadlocks
   for each D in P ∪ V:
       counts = live counts excluding this checkout's own reservations
       if limits violated or budget_cap(D, amount) < amount (skip mode) or < amount and policy cap changes amount:
           raise DISCOUNT_NO_LONGER_AVAILABLE { source_type, source_id, code? }     # F15 aborts tx, re-prices, returns CHECKOUT_PRICE_CHANGED
   upsert redemptions: existing reserved row for checkout → redeemed (order_id, redeemed_at, discount_amount); else insert redeemed
   increment promotion.redemption_count / voucher.usage_count / voucher_code.use_count (first_used_at, last_used_at)
   discount_totals[channel] += amount
   for gc in tenders.gift_cards: gift_card.debit(...)
   if tenders.store_credit: store_credit.debit(...)
   after commit: emit voucher.code_redeemed (per code), promotion.redeemed (per limited promotion, internal), and
                 if counts/budget reached: schedule transition → ended (budget_exhausted | redemption_limit_reached)

reserve(checkout, result):                     # F15 calls at payment initialization / checkout.complete start
   for D in result.reservations_required: upsert reserved row (reserved_until = now + ttl); soft-check limits with lock-free counts;
       if exceeded → DISCOUNT_NO_LONGER_AVAILABLE (re-price)

release(order | checkout, reason):
   order.cancelled / order.expired (if settings.release_redemption_on_order_cancel): redeemed → released; decrement caches; discount_totals −= amount
   checkout expired / code removed / discount no longer applied after repricing: reserved → released
   gift cards: credit back amounts debited for the order (idempotency key order:<id>:cancel); store credit: reverse_debit
   emit voucher.code_released
```

Order edits (F18): re-evaluation produces a new result; `commit_discounts` runs with `mode = edit` which adjusts `discount_amount` and counters by delta and never re-checks limits for discounts already redeemed by this order.

### 8.17 Performance statistics

```
on order.created: for each AppliedDiscount source promotion/voucher: upsert discount_daily_stat(day(order.created_at, store tz), channel, source)
     += orders_count 1, redemptions_count, units_discounted, discount_amount, gross_revenue_amount = order.total_gross,
        new_customers_count += (customer first order ? 1 : 0)
on order.cancelled: cancelled_count += 1; subtract amounts on the original stat day
on order.refunded: refunded_amount += refund attributable (∝ order total share)

stats(source, period, channel?) =
  redemptions, orders, discount_cost, revenue (gross/net), AOV_promo = revenue/orders,
  AOV_baseline = F22 analytics_daily_sales AOV for same channel/period over orders WITHOUT any discount,
  aov_uplift_pct = (AOV_promo / AOV_baseline − 1) × 100, discount_rate = discount_cost / (revenue + discount_cost),
  new_customer_share, ROI_proxy = (revenue − discount_cost) / discount_cost
```

---

## 9. API

Conventions per 01 §11: prefixed ids, cursor pagination (`first ≤ 100`, `after`), `expected_version`, `Idempotency-Key`, error shape `{code, field, message, details}`. MCP tool name = op name with `_` (`promotion_create`). Read ops are `readOnlyHint`; `*.delete`, `gift_card.deactivate`, `*.end`, `store_credit.adjust` (negative) are `destructiveHint`.

### 9.1 Admin API — promotions

| Operation                                                            | Input                                                                                                                                                            | Output                                                                                                                | Permission                                                          | Events                                                                                | Errors                                                                                           |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `promotion.list`                                                     | filter `{ status[], type[], channel_id, search, starts_after, ends_before, has_budget, customer_group_id, segment_id, template_key, is_code_gated }`, sort `name | priority                                                                                                              | starts_at                                                           | ends_at                                                                               | created_at                                                                                       | redemption_count`, `first`, `after`, `include_stats: bool` | page of Promotion (+ `stats_30d` when requested) | `discounts:read` | —   | —   |
| `promotion.get`                                                      | `id`, `locale?`                                                                                                                                                  | Promotion with rules, channels, groups, translations, `live_status`, `match_counts`                                   | `discounts:read`                                                    | —                                                                                     | `NOT_FOUND`                                                                                      |
| `promotion.create`                                                   | Promotion fields + `rules[]` (with `channels[]`, `groups[]`) + `translations[]`; `activate: bool`                                                                | Promotion                                                                                                             | `discounts:write` (+ `discounts:publish` if `activate`)             | `promotion.created` (+ `promotion.activated`)                                         | `INVALID`, `REQUIRED`, `UNIQUE`(external_reference), `PLAN_LIMIT_EXCEEDED` (max live promotions) |
| `promotion.update`                                                   | `id`, `expected_version`, patch (rules replace-by-id: `rules[].id` present = update, absent = create, omitted existing = delete when `rules_mode = replace`)     | Promotion                                                                                                             | `discounts:write`                                                   | `promotion.updated` (+ `promotion.rule.created/updated/deleted`)                      | `CONFLICT`, `INVALID`, `STATE_TRANSITION` (type change after activation)                         |
| `promotion.delete`                                                   | `id`                                                                                                                                                             | `{ deleted: true }`                                                                                                   | `discounts:delete`                                                  | `promotion.deleted`                                                                   | `DEPENDENCY` (has redemptions/order_discounts)                                                   |
| `promotion.activate`                                                 | `id`, `expected_version`                                                                                                                                         | Promotion                                                                                                             | `discounts:publish`                                                 | `promotion.activated`, `promotion.started`                                            | `STATE_TRANSITION`, `INVALID` (BR-F13-07 with list of issues in `details.issues[]`)              |
| `promotion.unschedule`                                               | `id`                                                                                                                                                             | Promotion                                                                                                             | `discounts:publish`                                                 | `promotion.updated`                                                                   | `STATE_TRANSITION`                                                                               |
| `promotion.pause` / `promotion.resume`                               | `id`, `reason?`                                                                                                                                                  | Promotion                                                                                                             | `discounts:publish`                                                 | `promotion.paused` / `promotion.resumed`                                              | `STATE_TRANSITION`                                                                               |
| `promotion.end`                                                      | `id`, `reason?`                                                                                                                                                  | Promotion                                                                                                             | `discounts:publish`                                                 | `promotion.ended`                                                                     | `STATE_TRANSITION`                                                                               |
| `promotion.archive` / `promotion.unarchive`                          | `id`                                                                                                                                                             | Promotion                                                                                                             | `discounts:write`                                                   | `promotion.archived` / `promotion.updated`                                            | `STATE_TRANSITION`                                                                               |
| `promotion.duplicate`                                                | `id`, `name?`                                                                                                                                                    | new draft Promotion (rules, channels, groups, translations copied; counters reset)                                    | `discounts:write`                                                   | `promotion.created`                                                                   | `NOT_FOUND`                                                                                      |
| `promotion.bulk_pause` / `bulk_end` / `bulk_archive` / `bulk_delete` | `ids[] ≤ 100`                                                                                                                                                    | per-item results                                                                                                      | as single                                                           | per item                                                                              | per item                                                                                         |
| `promotion.preview_matches`                                          | `predicate` (catalogue), `channel_id?`, `exclude_predicate?`, `sample_size ≤ 50`                                                                                 | `{ product_count, variant_count, sample: [{product_id, name, thumbnail, variant_count, price_range}], warnings: [] }` | `discounts:read`                                                    | —                                                                                     | `INVALID`                                                                                        |
| `promotion.validate_predicate`                                       | `predicate`, `kind: catalogue                                                                                                                                    | order`, `channel_ids[]`                                                                                               | `{ valid, errors[], warnings[] (e.g. PREDICATE_CURRENCY_MISSING) }` | `discounts:read`                                                                      | —                                                                                                | —                                                          |
| `promotion.matched_variants`                                         | `id`, `rule_id?`, `group_id?`, pagination                                                                                                                        | variants matched (+ excluded flag)                                                                                    | `discounts:read`                                                    | —                                                                                     | —                                                                                                |
| `promotion.redemptions`                                              | `id`, filter `{status, channel_id, customer_id, from, to}`                                                                                                       | page of PromotionRedemption                                                                                           | `discounts:read` + `orders:read` for order details                  | —                                                                                     | —                                                                                                |
| `promotion.stats`                                                    | `id`, `from`, `to`, `channel_id?`, `granularity: day                                                                                                             | week                                                                                                                  | month`                                                              | `{ totals, series[], aov_baseline, budget: {per_channel: {limit, used, remaining}} }` | `discounts:read` (+ `analytics:read`)                                                            | —                                                          | —                                                |
| `promotion.translation.upsert`                                       | `id`, `locale`, fields                                                                                                                                           | Translation                                                                                                           | `translations:write` or `discounts:write`                           | `promotion.updated`                                                                   | `INVALID`                                                                                        |

**Promotion input example** — "Suit + Tie ⇒ 5 % off both" in PL & DE:

```json
{
  "name": "Complete the look: Suit + Tie −5 %",
  "type": "bundle",
  "template_key": "bundle_percent",
  "storefront_label": "Buy together & save 5 %",
  "priority": 100,
  "starts_at": "2026-12-01T00:00:00+01:00",
  "combines_with_catalogue": true,
  "combines_with_order": true,
  "combines_with_voucher": true,
  "max_applications_per_order": null,
  "rules": [
    {
      "reward_type": "item_discount",
      "reward_value_type": "percentage",
      "reward_value": "5",
      "bundle_reward_mode": "per_item",
      "repeat": true,
      "groups": [
        {
          "label": "Suit",
          "role": "both",
          "quantity": 1,
          "selector": { "field": "category", "op": "in_tree", "value": ["cat_SUITS"] }
        },
        {
          "label": "Tie",
          "role": "both",
          "quantity": 1,
          "selector": { "field": "category", "op": "in_tree", "value": ["cat_TIES"] }
        }
      ],
      "channels": [{ "channel_id": "chn_PL" }, { "channel_id": "chn_DE" }]
    }
  ],
  "translations": [
    {
      "locale": "pl",
      "name": "Garnitur + krawat −5 %",
      "storefront_label": "Kup razem, oszczędź 5 %",
      "group_labels": { "$0": "Garnitur", "$1": "Krawat" }
    }
  ]
}
```

(`$n` references groups by index on create; ids are returned.)

**Spend tiers example**:

```json
{
  "name": "Spend more save more",
  "type": "tiered",
  "rules": [
    {
      "reward_type": "subtotal_discount",
      "reward_value_type": "fixed",
      "tier_basis": "subtotal",
      "channels": [
        {
          "channel_id": "chn_PL",
          "tiers": [
            { "threshold": "200.00", "value": "20.00" },
            { "threshold": "400.00", "value": "50.00" }
          ]
        },
        {
          "channel_id": "chn_DE",
          "tiers": [
            { "threshold": "50.00", "value": "5.00" },
            { "threshold": "100.00", "value": "12.00" }
          ]
        }
      ]
    }
  ]
}
```

**BXGY example** — buy a suit, get a shirt 50 % off (max 2 per order):

```json
{
  "name": "Suit + shirt half price",
  "type": "buy_x_get_y",
  "max_applications_per_order": 2,
  "rules": [
    {
      "reward_type": "item_discount",
      "reward_value_type": "percentage",
      "reward_value": "50",
      "bundle_reward_mode": "per_item",
      "groups": [
        {
          "label": "Suit",
          "role": "qualifier",
          "quantity": 1,
          "selector": { "field": "category", "op": "in_tree", "value": ["cat_SUITS"] }
        },
        {
          "label": "Shirt",
          "role": "reward",
          "quantity": 1,
          "selector": { "field": "category", "op": "in_tree", "value": ["cat_SHIRTS"] }
        }
      ],
      "channels": [{ "channel_id": "chn_PL" }]
    }
  ]
}
```

### 9.2 Admin API — simulator & engine

| Operation                                                                                | Input                                   | Output                                                                                        | Permission                                                                                                                                                                                                                                                                                                                                                           | Events                                                                                                                  | Errors           |
| ---------------------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `discount.simulate`                                                                      | `channel_id`, `customer_id?             | customer_email?                                                                               | customer_group_ids[]? (hypothetical)`, `lines[] {variant_id, quantity, base_unit_price_override?}`, `shipping {country, method_id, price_override?}`, `voucher_codes[]`, `at: timestamptz?`(evaluate in the future/past; uses then-live config incl. scheduled/draft when`include_drafts`), `include_drafts: bool`, `promotion_ids_only?: []`, `ignore_limits: bool` | `DiscountResult` with `trace` and `hints`; plus `totals` (subtotal, discounts, shipping, discounted total — before tax) | `discounts:read` | —   | `INVALID` |
| `discount.simulate_checkout`                                                             | `checkout_id`, `at?`, `include_drafts?` | same as above for a real checkout (read-only)                                                 | `discounts:read` + `checkouts:read`                                                                                                                                                                                                                                                                                                                                  | —                                                                                                                       | `NOT_FOUND`      |
| `discount.simulate_order`                                                                | `order_id`                              | trace of the original evaluation (re-run on order snapshot with config at `order.created_at`) | `discounts:read` + `orders:read`                                                                                                                                                                                                                                                                                                                                     | —                                                                                                                       |                  |
| `discount.explain_checkout` _(F13.11, the `discount_explain_checkout` composite as an operation)_ | `checkout_id` | `{ explanation: string[] (F26 `errors.discount_explain.*` sentences), simulation }` (the `discount.simulate_checkout` output) | `discounts:read` + `checkouts:read` | — | `NOT_FOUND` |
| `discount.evaluate` _(internal service op, also exposed to apps with `checkouts:write`)_ | `DiscountContext`                       | `DiscountResult`                                                                              | internal                                                                                                                                                                                                                                                                                                                                                             | —                                                                                                                       |                  |

### 9.3 Admin API — vouchers & codes

| Operation                                                                                | Input                                                                                                                              | Output                                                                    | Permission                                            | Events                                                              | Errors                                                        |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------- |
| `voucher.list`                                                                           | filter `{status[], type[], channel_id, search (name or code), code_mode, source, has_assigned_codes, expires_before}`, sort `name  | created_at                                                                | ends_at                                               | usage_count`                                                        | page of Voucher (with `codes_count`, `used_codes_count`)      | `discounts:read`                                                                 | —   | —   |
| `voucher.get`                                                                            | `id`                                                                                                                               | Voucher + listings + applicability + stats summary                        | `discounts:read`                                      | —                                                                   | `NOT_FOUND`                                                   |
| `voucher.create`                                                                         | Voucher fields + `channel_listings[]` + `applicability[]` + `codes[]?` (≤ 100 inline) or `code` (single shared code) + `activate?` | Voucher                                                                   | `discounts:write` (+ `discounts:publish`)             | `voucher.created`, `voucher.codes_created`                          | `INVALID`, `UNIQUE` (code exists: `details.code`)             |
| `voucher.update`                                                                         | `id`, `expected_version`, patch                                                                                                    | Voucher                                                                   | `discounts:write`                                     | `voucher.updated`                                                   | `CONFLICT`, `STATE_TRANSITION` (type change after redemption) |
| `voucher.delete`                                                                         | `id`                                                                                                                               |                                                                           | `discounts:delete`                                    | `voucher.deleted`                                                   | `DEPENDENCY`                                                  |
| `voucher.activate` / `pause` / `resume` / `end` / `archive` / `unarchive` / `unschedule` | `id`                                                                                                                               | Voucher                                                                   | `discounts:publish` (archive: `discounts:write`)      | `voucher.*`                                                         | `STATE_TRANSITION`                                            |
| `voucher.duplicate`                                                                      | `id`, `copy_codes: false`                                                                                                          | Voucher                                                                   | `discounts:write`                                     | `voucher.created`                                                   |                                                               |
| `voucher.code.list`                                                                      | `voucher_id`, filter `{state[], search, assigned_customer_id, assigned_email, batch_id, issued_source}`                            | page of VoucherCode (+ derived `state`)                                   | `discounts:read`                                      | —                                                                   |                                                               |
| `voucher.code.add`                                                                       | `voucher_id`, `codes[] ≤ 100 {code, max_uses?, starts_at?, expires_at?, assigned_customer_id?, assigned_email?}`                   | codes                                                                     | `discounts:write`                                     | `voucher.codes_created`                                             | `UNIQUE` per code, `INVALID`                                  |
| `voucher.code.generate`                                                                  | `voucher_id`, params §8.9                                                                                                          | `DiscountCodeBatch` (sync when quantity ≤ 1 000, else async)              | `discounts:write`                                     | `voucher.codes_created` (on completion)                             | `CODE_SPACE_TOO_SMALL`, `PLAN_LIMIT_EXCEEDED`                 |
| `voucher.code.import`                                                                    | `voucher_id`, `asset_id` (uploaded CSV, F09 `upload_session`), `mode`                                                              | `DiscountCodeBatch` (async)                                               | `discounts:write` + `imports:run`                     | `voucher.codes_created`                                             | `INVALID` (header)                                            |
| `voucher.code.export`                                                                    | `voucher_id`, filter, `format: csv                                                                                                 | xlsx`                                                                     | F23 `export_job`                                      | `discounts:export_codes`                                            | —                                                             |                                                                                  |
| `voucher.code.update`                                                                    | `id`, `{ is_active, max_uses, expires_at, assigned_* }`                                                                            | code                                                                      | `discounts:write`                                     | `voucher.updated`                                                   |                                                               |
| `voucher.code.bulk_deactivate` / `bulk_delete`                                           | `ids[] ≤ 100` or `batch_id` (async)                                                                                                | results                                                                   | `discounts:write` / `discounts:delete`                | `voucher.codes_deleted`                                             | `DEPENDENCY` (used codes cannot be deleted)                   |
| `voucher.issue_personal_code`                                                            | `voucher_id`, `customer_id                                                                                                         | email`, `issue_reference?`, overrides `{validity_days, max_uses, prefix}` | `{ code, voucher_code_id, expires_at, reused: bool }` | `discounts:issue_codes` (granted to F19/F20 system actors and apps) | `voucher.code_issued`                                         | `VOUCHER_PERSONAL_CODE_LIMIT`, `STATE_TRANSITION` (voucher not active/scheduled) |
| `voucher.redemptions`                                                                    | `voucher_id`, `code_id?`, filters                                                                                                  | page of VoucherRedemption                                                 | `discounts:read`                                      | —                                                                   |                                                               |
| `voucher.redemption.release`                                                             | `id`, `reason`                                                                                                                     | redemption                                                                | `discounts:write`                                     | `voucher.code_released`                                             | `STATE_TRANSITION` (already released)                         |
| `voucher.stats`                                                                          | as promotion.stats                                                                                                                 |                                                                           | `discounts:read`                                      | —                                                                   |                                                               |
| `discount_code_batch.get` / `list` / `cancel`                                            | `id`                                                                                                                               | batch with progress                                                       | `discounts:read` / `discounts:write`                  | —                                                                   |                                                               |

### 9.4 Admin API — gift cards

| Operation                                                    | Input                                                                                                                                                                                                                                                               | Output                                                           | Permission                                                                                  | Events                                            | Errors                                                                                |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `gift_card.list`                                             | filter `{status[], currency, tags[], source[], is_promotional, balance_min/max, has_balance, issued_to_customer_id, email (issued_to/recipient), last4, expires_before, created_from/to, batch_id, used: bool}`, sort `created_at                                   | current_balance                                                  | expires_at                                                                                  | last_used_at`                                     | page of GiftCard (masked code)                                                        | `gift_cards:read`     | —   |     |
| `gift_card.get`                                              | `id`                                                                                                                                                                                                                                                                | GiftCard + recent events                                         | `gift_cards:read`                                                                           | —                                                 | `NOT_FOUND`                                                                           |
| `gift_card.find_by_code`                                     | `code`                                                                                                                                                                                                                                                              | GiftCard                                                         | `gift_cards:read`                                                                           | —                                                 | `NOT_FOUND` (rate-limited per staff user 60/min)                                      |
| `gift_card.create`                                           | `{ currency, initial_balance, code? (custom), expires_at?, is_promotional, issued_to_customer_id?, issued_to_email?, recipient_* , sender_name, personal_message, send_at?, send_now: bool, usable_channel_ids[], tags[], note, require_pin?, external_reference }` | GiftCard **with plaintext `code` (once)** and `pin` if generated | `gift_cards:write`                                                                          | `gift_card.issued` (+ F19 `gift_card.delivery` email) | `UNIQUE` (custom code), `INVALID` (balance cap, expiry), `GIFT_CARD_EXPIRY_TOO_SHORT` |
| `gift_card.bulk_create`                                      | `{ count ≤ 10 000, currency, balance, expires_at?, is_promotional, tags[], usable_channel_ids[], status: active                                                                                                                                                     | deactivated }`                                                   | `DiscountCodeBatch` (async > 100) → results downloadable CSV of codes (one-time link, 24 h) | `gift_cards:write` + `gift_cards:export`          | `gift_card.issued` per card (batched webhook)                                         | `PLAN_LIMIT_EXCEEDED` |
| `gift_card.update`                                           | `id`, `{ expires_at, tags, issued_to_*, recipient_*, usable_channel_ids, metadata }`                                                                                                                                                                                | GiftCard                                                         | `gift_cards:write`                                                                          | `gift_card.updated` (+ expiry_updated event)      | `GIFT_CARD_EXPIRY_TOO_SHORT`                                                          |
| `gift_card.activate` / `deactivate`                          | `id`, `reason` (required for deactivate)                                                                                                                                                                                                                            | GiftCard                                                         | `gift_cards:write`                                                                          | `gift_card.activated` / `gift_card.deactivated`   | `STATE_TRANSITION`                                                                    |
| `gift_card.bulk_activate` / `bulk_deactivate`                | `ids[] ≤ 100`, reason                                                                                                                                                                                                                                               | results                                                          | `gift_cards:write`                                                                          | per card                                          |                                                                                       |
| `gift_card.adjust_balance`                                   | `id`, `delta` (signed) or `new_balance`, `reason` (required), `expected_version`                                                                                                                                                                                    | GiftCard                                                         | `gift_cards:adjust_balance`                                                                 | `gift_card.balance_changed`                       | `INVALID` (negative result, above cap)                                                |
| `gift_card.resend`                                           | `id`, `email?` (override recipient), `channel_id` (for template/locale)                                                                                                                                                                                             | `{ queued, outcome, gift_card }` (§27)                           | `gift_cards:write`                                                                          | (F19 `gift_card.delivery` email, §27)             | `STATE_TRANSITION` (not active)                                                       |
| `gift_card.reveal_code`                                      | `id`, `reason`                                                                                                                                                                                                                                                      | `{ code }`                                                       | `gift_cards:reveal_code`                                                                    | audit + `code_revealed` ledger event              |                                                                                       |
| `gift_card.reset_pin`                                        | `id`                                                                                                                                                                                                                                                                | `{ pin }` (once)                                                 | `gift_cards:write`                                                                          | `gift_card.updated`                               |                                                                                       |
| `gift_card.add_note`                                         | `id`, `note`                                                                                                                                                                                                                                                        | event                                                            | `gift_cards:write`                                                                          | —                                                 |                                                                                       |
| `gift_card.events`                                           | `id`, pagination                                                                                                                                                                                                                                                    | ledger/timeline                                                  | `gift_cards:read`                                                                           | —                                                 |                                                                                       |
| `gift_card.delete` / `bulk_delete`                           | `id(s)`                                                                                                                                                                                                                                                             |                                                                  | `gift_cards:delete`                                                                         | `gift_card.deleted`                               | `DEPENDENCY` (used)                                                                   |
| `gift_card.tags.list`                                        | `search`                                                                                                                                                                                                                                                            | `[ {name, count} ]`                                              | `gift_cards:read`                                                                           | —                                                 |                                                                                       |
| `gift_card.currencies.list`                                  | —                                                                                                                                                                                                                                                                   | currencies used                                                  | `gift_cards:read`                                                                           | —                                                 |                                                                                       |
| `gift_card.export`                                           | filter, `include_codes: false` (true requires `gift_cards:reveal_code`)                                                                                                                                                                                             | F23 `export_job`                                                 | `gift_cards:export`                                                                         | —                                                 |                                                                                       |
| `gift_card.liability_report`                                 | `as_of`, `currency?`, `group_by[]`, `format: json                                                                                                                                                                                                                   | csv                                                              | xlsx`                                                                                       | rows §8.11.7 (json) or export job                 | `gift_cards:read` + `analytics:read`                                                  | —                     |     |
| `gift_card.refundable_amount` _(internal, F18)_              | `id`                                                                                                                                                                                                                                                                | `{ amount }`                                                     | internal                                                                                    | —                                                 |                                                                                       |
| `gift_card.debit` / `gift_card.credit` _(internal, F15/F18)_ | §8.11.6                                                                                                                                                                                                                                                             | event                                                            | internal                                                                                    | `gift_card.used` / `gift_card.balance_changed`    | `GIFT_CARD_INSUFFICIENT_BALANCE`, `GIFT_CARD_NOT_USABLE`                              |
| `gift_card.issue_for_refund` _(F18 refund-to-gift-card)_     | `order_id`, `order_refund_id`, `amount`, `currency`, `customer_id/email`, `send_to_customer`                                                                                                                                                                        | GiftCard                                                         | `orders:refund` (via F18)                                                                   | `gift_card.issued`                                |                                                                                       |

### 9.5 Admin API — store credit

| Operation                                                   | Input                                                                                                                                                                                                                                 | Output                                                                    | Permission                                                      | Events                                           | Errors                                                       |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------ |
| `store_credit.account.list`                                 | filter `{customer_id, currency, status, balance_min, has_expiring_before}`                                                                                                                                                            | page of StoreCreditAccount                                                | `store_credit:read`                                             | —                                                |                                                              |
| `store_credit.account.get`                                  | `id` or `{customer_id, currency}`                                                                                                                                                                                                     | account + open lots                                                       | `store_credit:read`                                             | —                                                | `NOT_FOUND`                                                  |
| `store_credit.transactions.list`                            | `account_id` or `customer_id`, filters `{type[], source[], from, to}`                                                                                                                                                                 | page                                                                      | `store_credit:read`                                             | —                                                |                                                              |
| `store_credit.credit`                                       | `customer_id`, `currency`, `amount > 0`, `source ∈ {goodwill, promotion, migration, loyalty_conversion, gift_card_conversion}`, `reason_code`, `note?`, `customer_visible_note?`, `expires_at?`, `notify_customer: bool`, idempotency | transaction                                                               | `store_credit:write` (+ `store_credit:approve` above threshold) | `store_credit.credited`                          | `INVALID` (currency not in any channel), `PERMISSION_DENIED` |
| `store_credit.adjust`                                       | `account_id`, `amount` (signed, ≠ 0), `reason_code`, `note`                                                                                                                                                                           | transaction                                                               | `store_credit:write` (+ approve)                                | `store_credit.adjusted`                          | `STORE_CREDIT_NEGATIVE_BALANCE`                              |
| `store_credit.freeze` / `unfreeze` / `close`                | `account_id`, `reason`                                                                                                                                                                                                                | account                                                                   | `store_credit:write`                                            | `store_credit.account_updated`                   | `STATE_TRANSITION`, `STORE_CREDIT_NONZERO_BALANCE` (close)   |
| `store_credit.convert_gift_card`                            | `gift_card_id`, `customer_id`                                                                                                                                                                                                         | `{ transaction, gift_card }` (card balance → 0, event `balance_adjusted`) | `store_credit:write` + `gift_cards:adjust_balance`              | both                                             | `CURRENCY_MISMATCH`                                          |
| `store_credit.credit_for_refund` _(F18)_                    | `order_id`, `order_refund_id                                                                                                                                                                                                          | order_return_id`, `amount`, `source ∈ {refund, return_resolution}`        | transaction                                                     | via `orders:refund`                              | `store_credit.credited`                                      |     |
| `store_credit.debit` / `reverse_debit` _(internal F15/F18)_ | §8.15                                                                                                                                                                                                                                 | transaction                                                               | internal                                                        | `store_credit.debited` / `store_credit.credited` | `STORE_CREDIT_INSUFFICIENT`, `STORE_CREDIT_ACCOUNT_FROZEN`   |
| `store_credit.liability_report`                             | `as_of`, `currency?`                                                                                                                                                                                                                  | rows                                                                      | `store_credit:read` + `analytics:read`                          | —                                                |                                                              |

### 9.6 Admin API — settings

| Operation                  | Input                     | Output           | Permission                                                                                                             |
| -------------------------- | ------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `discount_settings.get`    | —                         | DiscountSettings | `discounts:read`                                                                                                       |
| `discount_settings.update` | patch, `expected_version` | DiscountSettings | `settings:write` + `discounts:write` (gift card fields: `gift_cards:write`; store credit fields: `store_credit:write`) |

### 9.7 Storefront API

All storefront ops require a publishable key; customer-bound ops require a customer access token. Never expose: budgets, limits, redemption counts, private metadata, other customers' data, internal names when `storefront_label` set.

| Operation                                                             | Input                                                                       | Output                                                                                                                                                                                                                                                                                                                                                                                   | Notes / errors                                                                                                                            |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `promotion.list_active`                                               | `channel`, `locale`, `types[]?`, `product_id?`, `category_id?`              | `[ { id, name, description, storefront_label, type, starts_at, ends_at, badge, terms } ]` — only `show_on_storefront`, live, not code-gated, no customer restrictions **unless** the authenticated customer is eligible                                                                                                                                                                  | cached 60 s per channel/locale                                                                                                            |
| `promotion.offers_for_product`                                        | `product_id`, `variant_id?`, `channel`, `locale`                            | `[ { promotion_id, type, storefront_label, reward_summary {value_type, value}, role_of_product: qualifier                                                                                                                                                                                                                                                                                | reward                                                                                                                                    | both, groups: [ { group_id, label, quantity, is_this_product, product_preview: [{product_id, name, price, discounted_price, thumbnail}] (≤ 6, F11-ranked) } ], example: { items_total, discount, total } , ends_at } ]` | Powers "Buy together and save" (F11). Uses `promotion_rule_variant`; only bundle / BXGY / quantity-tier offers |
| `promotion.preview_bundle`                                            | `promotion_id`, `selections: [{group_id, variant_id, quantity}]`, `channel` | `{ items: [{variant_id, unit_price, discounted_unit_price}], items_total, discount, total, applicable: bool, reason? }`                                                                                                                                                                                                                                                                  | Price preview before adding to cart; runs §8.5 on a virtual cart of these items only (plus customer context)                              |
| `pricing.variant_prices` _(field-level on F07 product reads)_         | `variant_ids[]`, `channel`                                                  | `{ price, discounted_price, discount: {promotion_id, label, ends_at}                                                                                                                                                                                                                                                                                                                     | null, prior_price (Omnibus) }`                                                                                                            | From F07 caches; personalized when customer token present                                                                                                                                                               |
| `checkout.promo_code_add` _(F15 op, F13 semantics)_                   | `checkout_id`, `code`                                                       | Checkout with `promo_codes[] {code, status, message, hint}`                                                                                                                                                                                                                                                                                                                              | Errors §8.8.2 returned as checkout problems                                                                                               |
| `checkout.promo_code_remove` _(F15)_                                  | `checkout_id`, `code`                                                       | Checkout                                                                                                                                                                                                                                                                                                                                                                                 | releases reservation                                                                                                                      |
| `checkout.discount_hints` _(F15 field)_                               | —                                                                           | NearMissHint[]                                                                                                                                                                                                                                                                                                                                                                           |                                                                                                                                           |
| `checkout.available_offers` _(F15 field, F13 semantics; 03 C-25)_     | `include_ineligible? (true)`                                                | `[ { kind: promotion\|voucher, code? (public codes and the customer's wallet codes only), storefront_label, reward_summary, applicable: bool, estimated_savings?, reason_code? (§8.8.2), hint? (NearMissHint), ends_at? } ]`: active promotions and vouchers with `show_on_storefront = true` (public codes) plus `customer.vouchers` codes, each evaluated against the current checkout | Never lists private (non-listed) codes; reasons use the same codes as `checkout.promo_code_add`                                           |
| `checkout.gift_select` / `checkout.gift_decline` _(F15)_              | `rule_id`, `variant_id`                                                     | Checkout                                                                                                                                                                                                                                                                                                                                                                                 | gift choice                                                                                                                               |
| `checkout.gift_card_add` / `gift_card_remove` _(F15, F13 validation)_ | `code`, `pin?`                                                              | Checkout with tenders                                                                                                                                                                                                                                                                                                                                                                    | `GIFT_CARD_INVALID`, `GIFT_CARD_RATE_LIMITED`, `GIFT_CARD_CURRENCY_MISMATCH`, `GIFT_CARD_NOT_USABLE_IN_CHANNEL`, `GIFT_CARD_PIN_REQUIRED` |
| `checkout.store_credit_set` _(F15)_                                   | `amount? (null = max)`                                                      | Checkout                                                                                                                                                                                                                                                                                                                                                                                 | `STORE_CREDIT_UNAVAILABLE`                                                                                                                |
| `gift_card.check_balance`                                             | `code`, `pin?`                                                              | `{ balance: {amount, currency}, expires_at, status: active                                                                                                                                                                                                                                                                                                                               | inactive }` (inactive covers deactivated/expired without detail)                                                                          | `GIFT_CARD_INVALID`, `GIFT_CARD_RATE_LIMITED`; constant-time; optional bot-protection token header passthrough (F04)                                                                                                    |
| `customer.gift_cards`                                                 | pagination                                                                  | cards assigned to/bought by me (masked + last4, balance, expiry)                                                                                                                                                                                                                                                                                                                         | customer token                                                                                                                            |
| `customer.store_credit`                                               | —                                                                           | `[ {currency, balance, next_expiry {amount, at}} ]` + `transactions` (customer_visible_note only)                                                                                                                                                                                                                                                                                        |                                                                                                                                           |
| `customer.vouchers`                                                   | `status: available                                                          | used                                                                                                                                                                                                                                                                                                                                                                                     | expired`                                                                                                                                  | personal codes with `show_in_customer_wallet`: `{ code, name, description, value_summary, expires_at, min_spend }`                                                                                                      |                                                                                                                |

### 9.8 MCP specifics

- All Admin ops are tools. Composite agentic tools:
  - `promotion_create_from_brief` — input: `{ brief: "15 % off Winter collection for VIP next weekend", channel_ids[] }` → returns a **draft** promotion proposal (not saved) with resolved predicate, schedule in store timezone, and a `discount_simulate` result on 3 sample carts; saving requires a follow-up `promotion_create` call (human-in-the-loop by default).
  - `discount_explain_checkout` — `{ checkout_id }` → natural-language + structured trace ("why didn't my code work?") for support agents.
  - `voucher_generate_campaign_codes` — create voucher + generate codes + export link in one call (`destructiveHint: false`, requires `discounts:write`, `discounts:export_codes`).
- `gift_card_reveal_code` is excluded from MCP unless the API key/session explicitly includes `gift_cards:reveal_code` **and** the environment setting `mcp_allow_secret_reveal = true` (F04).

### 9.9 Sync extension points (registered in F04)

| Name                         | When                                                                                                | Request                                                  | Response                                                                                                                | Timeout / fallback                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `discount.evaluate_external` | After step 4, before step 5, if an app subscribes (e.g. external promotion engine, Talon.One-style) | `DiscountContext` (sanitized) + current `DiscountResult` | `{ add: AppliedDiscount[] (source=promotion with external ids in metadata), remove_ids[] }` validated against BR-F13-14 | 3 s; **fail-open** (ignore app result, trace `EXTERNAL_ENGINE_UNAVAILABLE`) |
| `voucher.validate_external`  | Code not found locally and an app subscribes (external coupon systems)                              | `{ code, checkout snapshot }`                            | `{ valid, voucher_template_id, value… }` → materialized as voucher_code `issued_source = api`                           | 3 s; fail-closed (`VOUCHER_NOT_FOUND`)                                      |
| `gift_card.external_balance` | Gift card code matches an app-registered prefix (third-party gift card providers)                   | `{ code, pin? }`                                         | `{ balance, currency, reference }`; debit/credit via subsequent `gift_card.external_debit` call                         | 5 s; fail-closed (`GIFT_CARD_PROVIDER_UNAVAILABLE`)                         |

---

## 10. Events

### 10.1 Emitted

| Event                                                                                                             | Trigger                                    | Payload (`data`) notes                                                                                                                                      | Core?                                     |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `promotion.created` / `updated` / `deleted`                                                                       | CRUD                                       | full Promotion; `changes` for updated                                                                                                                       |                                           |
| `promotion.activated`                                                                                             | draft → scheduled/active                   | promotion                                                                                                                                                   |                                           |
| `promotion.started`                                                                                               | becomes live (activation or schedule)      | `{ promotion, channel_ids[], type }` — drives F07 cache refresh, F22 search reindex, F19 journeys ("sale started")                                          | ✔                                         |
| `promotion.ended`                                                                                                 | ended (any reason)                         | `{ promotion, end_reason }`                                                                                                                                 | ✔                                         |
| `promotion.paused` / `resumed` / `archived`                                                                       |                                            | promotion                                                                                                                                                   |                                           |
| `promotion.rule.created` / `updated` / `deleted`                                                                  | rule CRUD                                  | `{ promotion_id, rule }`                                                                                                                                    |                                           |
| `promotion.budget_exhausted`                                                                                      | budget or redemption cap reached           | `{ promotion_id, channel_id?, limit_kind: amount                                                                                                            | redemptions, used }` — staff notification |     |
| `promotion.matches_changed`                                                                                       | materialization changed membership         | `{ promotion_id, rule_id, added_count, removed_count }` (internal; F11, F22)                                                                                |                                           |
| `voucher.created` / `updated` / `deleted` / `activated` / `started` / `ended` / `paused` / `resumed` / `archived` | as promotion                               | Voucher                                                                                                                                                     |                                           |
| `voucher.codes_created`                                                                                           | add/generate/import completed              | `{ voucher_id, batch_id?, count }`                                                                                                                          |                                           |
| `voucher.codes_deleted`                                                                                           |                                            | `{ voucher_id, count, code_ids[] (≤ 100) }`                                                                                                                 |                                           |
| `voucher.code_issued`                                                                                             | personal code issued                       | `{ voucher_id, voucher_code_id, code, customer_id, email, expires_at, issue_reference, issued_by }`                                                         |                                           |
| `voucher.code_redeemed`                                                                                           | redemption → redeemed                      | `{ voucher_id, voucher_code_id, code, order_id, customer_id, email, channel_id, discount_amount, currency }`                                                | ✔                                         |
| `voucher.code_released`                                                                                           | redeemed/reserved → released               | `{ …, release_reason }`                                                                                                                                     |                                           |
| `gift_card.issued`                                                                                                | any creation                               | GiftCard (masked) + `code` only for privileged consumers (§8.11.5), `source`, `recipient_*`, `send_at`                                                      | ✔                                         |
| `gift_card.used`                                                                                                  | debit in order                             | `{ gift_card_id, order_id, amount, balance_after }`                                                                                                         | ✔                                         |
| `gift_card.balance_changed`                                                                                       | any balance delta                          | `{ gift_card_id, delta, balance_after, event_type }`                                                                                                        | ✔                                         |
| `gift_card.expiring`                                                                                              | reminder days                              | `{ gift_card_id, expires_at, balance, days_left }`                                                                                                          | ✔                                         |
| `gift_card.expired`                                                                                               | expiry                                     | `{ gift_card_id, forfeited_balance }`                                                                                                                       |                                           |
| `gift_card.activated` / `deactivated` / `updated` / `deleted`                                                     |                                            |                                                                                                                                                             |                                           |
| `store_credit.credited` / `debited` / `adjusted`                                                                  | ledger writes                              | `{ account_id, customer_id, currency, amount, balance_after, source, reason_code, customer_visible_note }`                                                  |                                           |
| `store_credit.expiring`                                                                                           | daily, lots expiring in 30/7 days          | `{ account_id, customer_id, amount, expires_at }`                                                                                                           |                                           |
| `store_credit.expired`                                                                                            | lot expiry                                 |                                                                                                                                                             |                                           |
| `store_credit.account_updated`                                                                                    | freeze/unfreeze/close                      |                                                                                                                                                             |                                           |

### 10.2 Consumed

| Event                                                                                            | Action                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `product.updated`, `product.created`, `product.deleted`, `variant.created/updated/deleted` (F07) | incremental materialization (§8.12.2) + price cache refresh                                                                                                        |
| `variant.price_changed` (F07)                                                                    | price cache refresh                                                                                                                                                |
| `product.published/unpublished` (F07)                                                            | cache refresh for channel                                                                                                                                          |
| `collection.updated`, collection membership changes (F08), `category.updated` (tree move)        | re-materialize rules referencing them (reverse index: rule references by entity id)                                                                                |
| `customer_group`/`segment`/`loyalty_tier` deleted (F14/F19/F20)                                  | remove id from eligibility arrays; if array becomes empty on an active promotion → **pause** promotion + staff notification (avoid accidental "everyone eligible") |
| `order.created` (F18)                                                                            | stats (redemption rows are written in-tx by `commit_discounts`)                                                                                                    |
| `order.paid` / `order.fulfillment.created` (F18)                                                 | gift card purchase issuance/activation (§8.11.5)                                                                                                                   |
| `order.cancelled` / order expired (F18)                                                          | release redemptions, credit back gift cards & store credit                                                                                                         |
| `order.refunded` (F18)                                                                           | stats; gift-card product refunds → deactivate/limit (BR-F13-39)                                                                                                    |
| `message.delivered` / `message.bounced` / failed (F19) for gift-card deliveries                  | update `delivery_status`                                                                                                                                           |
| `customer.deleted` / GDPR erase (F14)                                                            | anonymize `issued_to_email`, `recipient_*`, `personal_message`, redemption emails (hash); close store credit (BR-F13-47)                                           |

---

## 11. Permissions

| Code                        | Description                                                     | Default roles                                                              |
| --------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `discounts:read`            | View promotions, vouchers, codes, redemptions, stats, simulator | Store admin, Marketing manager, Customer support, Read-only, Order manager |
| `discounts:write`           | Create/edit drafts, rules, codes, duplicate, archive            | Store admin, Marketing manager                                             |
| `discounts:publish`         | Activate, schedule, pause, resume, end promotions/vouchers      | Store admin, Marketing manager                                             |
| `discounts:delete`          | Delete promotions/vouchers/codes                                | Store admin                                                                |
| `discounts:export_codes`    | Export voucher codes                                            | Store admin, Marketing manager                                             |
| `discounts:issue_codes`     | Issue personal codes via API (system actors F19/F20, apps)      | Store admin, Marketing manager; automation & loyalty system actors         |
| `gift_cards:read`           | View gift cards (masked), ledger, liability                     | Store admin, Customer support, Order manager, Read-only                    |
| `gift_cards:write`          | Issue, edit, activate/deactivate, resend, notes, tags           | Store admin, Customer support                                              |
| `gift_cards:adjust_balance` | Change balances manually                                        | Store admin                                                                |
| `gift_cards:reveal_code`    | Reveal full code                                                | Store admin (explicit grant recommended)                                   |
| `gift_cards:delete`         | Delete unused cards                                             | Store admin                                                                |
| `gift_cards:export`         | Export cards / bulk-issue code files                            | Store admin                                                                |
| `store_credit:read`         | View accounts & ledger                                          | Store admin, Customer support, Order manager, Read-only                    |
| `store_credit:write`        | Credit (goodwill), adjust, freeze                               | Store admin, Customer support                                              |
| `store_credit:approve`      | Adjustments above approval threshold                            | Store admin                                                                |

Channel-restricted staff (01 §10) see promotions/vouchers whose rules/listings include at least one of their channels, and can edit only channel rows within their channels; promotion-level fields require access to **all** channels of the promotion.

---

## 12. Dashboard UI

Navigation (F25 store sidebar): **Marketing › Discounts**, one link whose page header has the tabs _Promotions_ and _Vouchers_ (_Simulator_ and _Performance_ join them when built); **Gift cards** → _All gift cards_, _Issue_, _Liability report_, _Settings_; **Customers → customer detail** → _Store credit_ card; **Settings → Discounts & gift cards**. All lists support F25 saved views (`saved_view`), column chooser, density, CSV export of the current view (where permitted), keyboard shortcuts (`/` search, `n` new, `j/k` row navigation, `e` edit), and the AI command bar ("Create a 20 % sale on ties next weekend" → opens a pre-filled builder via `promotion_create_from_brief`).

### 12.1 Promotions list

| Column          | Content                                                                                                                                                   | Sortable      |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Name            | name + storefront label chip + template icon                                                                                                              | ✔             |
| Type            | Catalogue / Order / Shipping / Buy X get Y / Tiered / Bundle                                                                                              |               |
| Status          | badge: Draft (grey), Scheduled (blue, "starts in 2 d"), Active (green, pulsing dot when live now), Paused (amber), Ended (grey, reason tooltip), Archived | ✔             |
| Schedule        | `28 Nov 00:00 → 1 Dec 23:59` (store tz)                                                                                                                   | ✔ (starts_at) |
| Channels        | channel chips (max 3 + "+2")                                                                                                                              |               |
| Eligibility     | icons: group, segment, tier, first order, code-gated                                                                                                      |               |
| Priority        | number                                                                                                                                                    | ✔             |
| Redemptions     | count / max (progress bar when limited)                                                                                                                   | ✔             |
| Budget          | used / budget per channel (progress)                                                                                                                      |               |
| Discount (30 d) | sum per currency                                                                                                                                          |               |
| Revenue (30 d)  |                                                                                                                                                           |               |
| Updated         | relative time + avatar                                                                                                                                    | ✔             |

Filters: status (multi), type (multi), channel, eligibility kind, has budget, code-gated, template, date range overlapping, created by. Search: name, external reference, rule names.
Bulk actions: Pause, Resume, End, Archive, Duplicate (single), Delete (drafts only), Export (CSV of definitions).
Row actions: Edit, Duplicate, Simulate with this promotion, View performance, Pause/Resume/End, Archive.
Empty state: illustration + "Run your first promotion" + template cards (top 6 of §3.2) + link "Import from CSV" (F23).
Calendar toggle: Gantt-style timeline view of promotions per channel (week/month), overlapping promotions highlighted with a combinability conflict icon.

### 12.2 Promotion builder (create / edit page)

Layout: two-column. Left = form sections (accordion, with validation state per section); right = sticky **Summary & preview** panel (natural-language summary, live status, "Matches 312 products / 1 204 variants", per-channel reward table, warnings list, **Test** button opening the simulator pre-loaded with this promotion including draft state).

**Step 0 — Type picker modal** (on "New promotion"): grid of templates (§3.2) grouped _Product discounts_, _Order discounts_, _Shipping_, _Gifts_, _Multi-buy & bundles_; each card with an example sentence and mini-illustration; "Start from scratch" option; search box.

**Section A — Basics**

| Field               | Editor                                                                                           | Validation      |
| ------------------- | ------------------------------------------------------------------------------------------------ | --------------- |
| Name                | text input + translate icon (opens translations drawer)                                          | required, ≤ 250 |
| Storefront label    | text (placeholder auto-generated, e.g. "−20 %")                                                  | ≤ 60            |
| Description / terms | rich-text editor (F25 component)                                                                 | ≤ 20 KB         |
| Type                | read-only chip (changeable while never activated: "Change type" link with compatibility warning) |                 |
| Priority            | number stepper 0–1000 + help "higher applies first"                                              |                 |
| External reference  | text                                                                                             | unique          |

**Section B — What's discounted / conditions** (content depends on type)

- _Catalogue_: one card per rule; each rule card has **Condition builder** + **Reward**. Condition builder UI:
  - Rows of `[Field ▾] [Operator ▾] [Value picker]`, grouped by `All of these (AND)` / `Any of these (OR)` toggle at each group; "Add condition", "Add group" (max depth 6), "Exclude…" (wraps in NOT).
  - Value pickers per field: product/variant → searchable multi-select with thumbnails (async, 25 per page) and "paste SKUs" option; category → tree picker with "include subcategories" checkbox (sets `in_tree`); collection/brand/tag/product type → multi-select; attribute → attribute select then value multi-select (swatches rendered), numeric range for numeric attributes; price → per-currency inputs table; on sale → toggle.
  - **Live match counter** under the builder: "Matches **312 products** (1 204 variants) in PL, DE" refreshed 500 ms after edits via `promotion.preview_matches`; "View" opens drawer with sample products (thumbnail, name, price, sale price preview).
  - "Advanced: edit as JSON" toggle (code editor with schema validation & autocompletion).
- _Order / Tiered (subtotal) / Shipping_: **Eligible items** (optional catalogue builder; default "All products") + **Cart conditions** builder (order predicate fields: subtotal per currency table, total quantity, contains products…, customer conditions, shipping country/method, day/time).
- _Buy X get Y_: two panels side by side: **Customer buys** (selector builder + quantity) and **Customer gets** (selector builder or "Same items" checkbox + quantity); reward percentage / "Free" toggle / fixed; "Repeat" toggle with "max per order"; unit selection advanced options ("Discount the cheapest items (recommended)").
- _Bundle_: **Groups editor** — list of group cards (label, selector builder, quantity, role select: _Required & discounted_ (both) / _Required only_ (qualifier) / _Discounted item_ (reward)); "Add group" (max 10); reorder via drag; mini visual "Suit ＋ Tie ＝ −5 %". Reward mode radio: _% off each item_, _Amount off the bundle_, _Fixed bundle price_; per-group % override (advanced). Live **bundle preview**: pick a sample product per group (defaults to bestseller matches) → shows items total, discount, bundle price per channel. Button "Create from product relations" (opens F11 wizard).
- _Tiered (quantity)_: selector + tier table (threshold qty, value) + mode radio (all units / incremental).

**Section C — Reward (per channel)**: table rows = channels selected (multi-select channel chips above); columns depend on reward type: value (percentage shared toggle "Same % in all channels"), fixed amount (currency suffix), max discount cap, tiers editor (inline table per channel with "Copy from PL converted at rate…" helper using F05 exchange rates; result editable), gift variants picker (variant search with stock badge per channel), gift quantity, customer choice toggle, shipping method/country restrictions (shipping type).
Validation messages: "Enter an amount for DE (EUR)", "Tier thresholds must increase", "Gift 'Socks Black' is not published in DE", "Percentage must be between 0 and 100".

**Section D — Customer eligibility**: radio _Everyone_ / _Specific customers_; when specific: customer groups multi-select (include), excluded groups, segments (F19, shows member count), loyalty tiers (F20), checkboxes _First order only_, _Signed-in customers only_. Code-gating toggle "Require a code" with link to create a `promotion`-type voucher.

**Section E — Schedule**: start (date-time picker in store timezone, "Start immediately on activation" checkbox), end (optional; "No end date"), timezone hint; recurrence not supported (open question) — "Duplicate for next period" action instead.

**Section F — Limits & budget**: max total redemptions, max per customer, max applications per order (line offers), budget per channel (amount inputs), overflow behaviour radio (_Cap the last discount_ / _Skip the promotion_); live usage meters on edit.

**Section G — Combinations**: matrix of toggles: "Can combine with: ☐ Product sales (catalogue) ☐ Multi-buy & bundles ☐ Other order discounts ☐ Discount codes ☐ Shipping discounts"; "Exclusive (never combine)" switch disabling all; **conflict hints**: list of currently active/scheduled promotions overlapping in channels/time that cannot combine with this one, with links. Exclusions: ☐ Exclude items already on sale, ☐ Exclude price-list (B2B) prices, "Exclude products…" (catalogue builder for `exclude_predicate`).

**Section H — Storefront display**: show on storefront toggle, near-miss hints toggle + template field with placeholder chips, preview of hint text ("Add 30,00 zł more to get 20 zł off").

**Header actions**: Save draft, Activate / Schedule (primary; opens confirmation modal summarizing: channels, schedule, budget, combinability, matches count, and validation issues blocking activation), Pause/Resume/End (when applicable), ⋯ (Duplicate, Archive, Delete, View history (audit), API/MCP JSON view).
Unsaved-changes guard; optimistic-locking conflict banner ("Edited by Anna 2 min ago — Reload / Overwrite").
Edit of active promotion: banner "Changes apply immediately to live prices and carts".

### 12.3 Vouchers list

Columns: Name, Type, Code(s) (single code shown; "1 204 codes" for multi), Value (per channel summary "10 % · min 200 zł"), Status, Usage (`used / limit`), Validity, Channels, Source (manual/loyalty/automation…), Updated.
Filters: status, type, channel, source, code mode, expiring within, has assigned codes. Search by name or **exact code** (jumps to voucher and highlights code).
Bulk: Pause, Resume, End, Archive, Delete (unused), Export codes (multi-select vouchers ⇒ one export job).
Empty state: "Create a discount code" + quick presets: _10 % welcome code_, _Free shipping code_, _Influencer unique codes_.

### 12.4 Voucher detail / editor

Sections: **Basics** (name [T], description [T], type select (locked after first redemption), code mode radio _One shared code_ / _Many unique codes_), **Code** (shared: code input with "Generate" button and availability check on blur; unique: "Manage codes" card), **Value** (value type, per-channel table: value / max discount / min spend, `item_application` radio for specific items with explanatory diagrams, max discounted units), **Applies to** (include list with entity tabs Products/Variants/Categories/Collections/Brands/Product types/Tags + exclude list + advanced predicate builder; live match counter), **Free gift** (type free_gift), **Promotion to unlock** (type promotion: searchable select of code-gated promotions), **Shipping** (countries multi-select, methods multi-select), **Requirements** (min quantity), **Customer eligibility** (as promotion + _New customers only_, _Staff only_), **Usage limits** (total, per customer (with "Once per customer" shortcut), default uses per code), **Validity** (start/end), **Combinations** (toggles incl. _other codes_), **Personal codes** (settings §5.8.1 form), **Budget**.
Right panel: usage summary (used/reserved/limit, discount given, revenue), recent redemptions (5), "Test this code" (opens simulator with code).

### 12.5 Code manager (voucher → Codes tab)

- Toolbar: **Generate codes** (modal: quantity, pattern builder with live sample "BF-7K2M-Q9XP", charset select, prefix/suffix, max uses per code, validity override, "estimated collision-safe" indicator; > 1 000 runs async with progress toast), **Import CSV** (upload → column mapping preview of first 20 rows → validation summary → import; error report download), **Add codes manually** (textarea, one per line), **Export** (filters applied), **Deactivate selected**, **Delete unused selected**.
- Table: Code (monospace, copy button), State badge (Available / Used up / Expired / Inactive / Not started), Uses (`2 / 5`), Assigned to (customer link or email), Source (generated/imported/automation/loyalty…), Batch, Expires, First used, Last used.
- Filters: state, source, batch, assigned (yes/no), search code prefix.
- Batches sub-tab: list of `discount_code_batch` (kind, params summary, status, counts, created by, error report link).
- Usage table (Redemptions tab): Code, Order (#number link), Customer, Channel, Discount amount, Status (reserved/redeemed/released + reason), Date. Row action "Release" (with reason) for stuck reservations.

### 12.6 Test-cart simulator

Page **Discounts → Simulator** (also as a drawer from builders/checkouts/orders).

- Left: **Cart builder** — channel select; customer (search existing / "Guest with email" / "Hypothetical": choose groups, segments, tier, first order toggle); lines (variant search, qty, optional price override); shipping (country, method, price override); codes (chips input); "Evaluate at" date-time (defaults now; future enables "include scheduled & drafts" toggle); "Load from checkout #/order #" import.
- Right: **Result** — line table (base, catalogue price, line offers, order allocation, final), discounts list grouped by class with amounts and sources (links), gift lines, shipping discount, code states with messages, **Hints** exactly as storefront would show, and **Why not?** tab: every candidate with status and reason codes in plain language ("Spend tiers: subtotal 285,00 zł is below the 400,00 zł threshold — 115,00 zł missing"), scenario comparison when exclusive promotions are involved.
- Actions: Copy as JSON (DiscountContext), Save scenario (stored in user preferences, F25 `user_preference`), Share link.

**Implementation note (2026-12-25, F13.18 part 1).** The simulator is the page `/promotions/simulator` (permission `discounts:read`), opened from the **Simulator** link beside *Create promotion* on the promotions list and from the **Test** button of a promotion (`?promotion=prm_…`: only that promotion is a candidate, `promotion_ids_only`, with *Include draft and scheduled promotions* on, so a draft is tested as if live). `?code=` pre-fills a code. The cart builder has the channel, products (variant search, quantity, optional base price), a customer account (`customer.list`, only with `customers:read`) or a guest email, hypothetical customer groups, shipping country and price, up to 5 codes (normalized as §8.8.1), *Evaluate at* in the store time zone and the switches *Include draft and scheduled promotions* and *Ignore redemption limits and budgets*; it runs `discount.simulate`. Result: before-tax totals, the line table (base, catalogue price, line offers, order discounts, total), the applied discounts with their class (shipping discount included), free gifts, the code states with the F26 `errors.<CODE>` message, and the near-miss hints as the storefront words them. **Why not?** lists every trace candidate with its status, a *Draft* / *Scheduled* mark for `simulated_status`, each reason code as a plain-language sentence (`discounts.simulator.reason.*`, the raw `detail` under it) and the compared exclusive scenarios with the chosen one. *Copy as JSON* copies the `discount.simulate` input. Not built yet: the drawer form in builders, checkouts and orders, *Load from checkout / order*, hypothetical segments, tier and first order, the shipping method pick (F17 quote), *Save scenario* and *Share link*, gift line product names, and the Performance pages (§12.7, with F13.15).

### 12.7 Performance

Page **Discounts → Performance** and a _Performance_ tab on each promotion/voucher.

- KPI tiles (period selector, channel filter, currency switch): Redemptions, Orders, Revenue (gross/net), Discount cost, Discount rate, AOV with promo vs baseline (uplift %), New customers %, Budget used.
- Charts: daily redemptions & discount cost (bar+line), revenue vs discount (area), top products discounted (table), code leaderboard (for vouchers with many codes, by source/batch/prefix — e.g. per influencer prefix).
- Comparison table across promotions (sortable): name, type, redemptions, revenue, discount cost, ROI proxy, AOV uplift.
- Export CSV (F23).

### 12.8 Gift cards list

Columns: Code (masked `•••• K7QX`, prefix), Status, Balance (`current / initial` with bar), Currency, Customer / recipient, Source (purchase with order link, manual, bulk, refund…), Tags, Expires, Last used, Created.
Filters: status, currency, balance range, has balance, tags, source, promotional, expiring within, customer, batch, created date. Search: last 4, full code (exact; rate-limited), email, order number.
Bulk: Activate, Deactivate (reason modal), Add/remove tags, Extend expiry, Export (codes only with reveal permission), Delete (unused).
Header buttons: **Issue gift card**, **Bulk issue**, **Liability report**, **Settings**.
Empty state: "Sell or issue gift cards" with steps: create a gift-card product (link to F07 with type kind gift_card), configure delivery email (F19 template link), issue manually.

### 12.9 Gift card detail

- Header: masked code + Reveal (permission; modal requires reason; code shown 30 s with copy), status badge, balance big number, actions: Resend, Adjust balance, Extend expiry, Deactivate/Activate, Reset PIN, Delete, ⋯ Convert to store credit.
- Cards: **Details** (currency, initial, current, promotional flag, usable channels, expiry with legal hint, source with links (order/line/refund), batch), **Recipient & delivery** (recipient name/email, sender, message, scheduled send date, delivery status + timeline, edit before sent), **Customer** (assigned customer link / email; assign/unassign), **Tags** (chips editor), **Ledger/Timeline** (all `gift_card_event` rows: date, type, delta (+/−, colored), balance after, order link, actor, reason/note), **Notes** (add note), **Metadata** (public/private editors).
- Adjust balance modal: radio _Add / Subtract / Set to_, amount, reason (required, ≤ 500), preview new balance; validation "Balance cannot be negative", "Exceeds max balance 10 000,00 zł".

### 12.10 Issue gift card (form) & bulk issue

Issue: currency select (channels' currencies), amount (quick chips 50/100/200), code: _Generate_ (default) / _Custom_ (input with strength meter), PIN toggle, promotional toggle (explains expiry difference), expiry (default per settings; date picker; legal min enforced), customer (search) or email, recipient section (name, email, sender, message with 500-char counter, send now / schedule date-time), usable channels, tags, note. On success: modal showing full code once with copy + "Send now" status.
Bulk issue: count (≤ 10 000), currency, amount, expiry, promotional, tags, channels, initial status → progress → download CSV of codes (one-time link valid 24 h; warning "Codes are shown only once").

### 12.11 Liability report

Filters: as-of date, currency, source, promotional. Table grouped by currency → source → issue month with: cards, issued, redeemed, expired (breakage realized), outstanding, estimated breakage; totals row; aging chart (outstanding by issuance year). Toggle for store credit liability (same layout). Export CSV/XLSX.

### 12.12 Store credit (customer detail page card + drawer)

- Card on customer page: balance per currency (big numbers), next expiry ("50,00 zł expires 12 Jan"), status badge (Frozen), buttons **Add credit**, **Adjust**, **History**.
- Add credit modal: currency (customer's channel currencies), amount, reason code select (from settings), customer-visible note (≤ 200), internal note, expiry (default per settings; "No expiry" option), notify customer toggle (F19 template `store_credit_added`); approval note when above threshold ("Requires approval permission").
- History drawer: transactions table (date, type, source, amount ±, balance after, order/refund link, reason, actor, lot expiry, remaining), filter by type, export.
- Freeze/unfreeze with reason.
- Store credit overview page (Customers → Store credit): accounts list (customer, currency, balance, next expiry, last activity, status), filters, liability link.

### 12.13 Settings → Discounts & gift cards

Form sections mirroring `discount_settings`: _Codes_ (max codes per checkout, reservation TTL, keep inactive codes attached, release on cancel), _Storefront hints_ (gap %, max hints), _Exclusive promotions_ (scenario limit), _Price display_ (precompute sale prices), _Gift cards_ (discountable, code length/prefix/grouping with sample, PIN, expiry defaults + legal guidance panel §8.11.4, promotional expiry, issue on payment/fulfillment, open amount limits per currency table, max balance per currency, reminder days chips, balance check rate limit), _Store credit_ (enabled, default expiries, reason codes editable list, approval thresholds per currency).

**Implementation note (2026-12-24).** The sections are Codes, Hints in the cart, and Prices and gift cards, in the settings layout of the design README §4a.

### 12.14 Embedded surfaces in other modules

- F15 checkout detail / F18 order detail: **Discounts** card listing AppliedDiscounts with source links and "Explain" (simulator trace) button; F18 draft order: "Add discount code", "Add manual discount".
- F07 product page: **Active promotions** card ("This product is in: Black Friday −20 % (until 1 Dec), Suit + Tie −5 %") with links and current sale price per channel.
- F14 customer page: Store credit card, Gift cards (assigned/bought), Personal codes (issued codes with state).
- F11 relation UI: "Create bundle offer" → F13 builder pre-filled (`template_key = bundle_percent`).

---

## 13. Edge cases & failure modes

| #   | Case                                                              | Behaviour                                                                                                                                                                                                                                                   |
| --- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E1  | Promotion starts while a customer is in checkout                  | `config_version` changes ⇒ next mutation re-prices; on `complete`, if totals differ from what the client confirmed (`expected_total` provided), F15 returns `CHECKOUT_PRICE_CHANGED`                                                                        |
| E2  | Promotion ends between payment authorization and order creation   | Commit (§8.16) does not re-check the time window for discounts reserved before `ends_at` if reservation is live (grace = reservation TTL); otherwise `DISCOUNT_NO_LONGER_AVAILABLE`                                                                         |
| E3  | Two checkouts race for the last single-use code                   | Row lock on `voucher_code` at commit; loser gets `VOUCHER_CODE_ALREADY_USED` via `DISCOUNT_NO_LONGER_AVAILABLE`, its payment is voided by F16 (or kept with re-priced total if the customer confirms)                                                       |
| E4  | Budget would be exceeded by concurrent orders                     | Promotion row lock serializes commits; `cap` mode grants remaining amount; next orders get no discount (re-price)                                                                                                                                           |
| E5  | Cart quantity changes so a bundle instance breaks                 | Re-evaluation removes the bundle discount; a hint `bundle_incomplete` appears                                                                                                                                                                               |
| E6  | Gift variant goes out of stock                                    | Gift not added (`GIFT_UNAVAILABLE`), next gift variant tried; existing gift line removed by F15 when no longer granted                                                                                                                                      |
| E7  | Customer removes gift line                                        | F15 records `declined_gift_rule_ids`; gift not re-added for that checkout                                                                                                                                                                                   |
| E8  | Catalogue fixed amount larger than price                          | Price floors at 0; `fixed_price` above base ignored                                                                                                                                                                                                         |
| E9  | Rounding: 3 units × 33.33 %                                       | Unit price rounded per unit (01 §6.1); line total = 3 × rounded unit price                                                                                                                                                                                  |
| E10 | Percentage order discount on lines with mixed tax classes         | Allocation proportional; F12 computes tax per line on discounted totals                                                                                                                                                                                     |
| E11 | Order discount larger than eligible subtotal                      | Capped (BR-F13-14)                                                                                                                                                                                                                                          |
| E12 | Voucher for currency not present in channel listing               | Not in channel ⇒ `VOUCHER_NOT_AVAILABLE_IN_CHANNEL`                                                                                                                                                                                                         |
| E13 | Code typed with lowercase/spaces                                  | Normalized; `welcome 10` → `WELCOME10`                                                                                                                                                                                                                      |
| E14 | Customer logs in after entering a once-per-customer code as guest | Re-validated on identity change; may become `VOUCHER_CUSTOMER_LIMIT_REACHED` (code removed with checkout problem)                                                                                                                                           |
| E15 | Segment membership changes mid-checkout                           | Evaluated at each repricing; at commit, membership re-checked (soft: if lost within reservation TTL, honoured)                                                                                                                                              |
| E16 | Product moved out of a promoted category during an active sale    | Incremental materialization removes it; cache refresh; carts re-price on next mutation                                                                                                                                                                      |
| E17 | Deleted customer group referenced by an active promotion          | Promotion paused + staff notification (§10.2)                                                                                                                                                                                                               |
| E18 | Order partially refunded/returned (F18)                           | Refund amounts use persisted allocations & `unit_amounts`; returning one item of a bundle instance: F18 refunds that unit's paid amount (price − its discount share). Clawback of the other item's bundle discount is **not** applied in v1 (open question) |
| E19 | Order cancelled after gift card debit                             | Credit back to the same card (even if expired: card balance restored but remains expired; staff may extend). If card deleted (impossible when used)                                                                                                         |
| E20 | Gift card bought & used before its purchasing order is refunded   | Only remaining balance refundable (BR-F13-39)                                                                                                                                                                                                               |
| E21 | Gift card currency ≠ checkout currency                            | `GIFT_CARD_CURRENCY_MISMATCH`; no FX conversion in v1                                                                                                                                                                                                       |
| E22 | Gift card covers the whole total                                  | Amount due 0 ⇒ F15 completes without payment (if channel allows zero-payment completion)                                                                                                                                                                    |
| E23 | Gift card code collision on custom code                           | `UNIQUE`                                                                                                                                                                                                                                                    |
| E24 | Pepper rotation                                                   | Lookup tries new pepper then old; background re-hash job; no downtime                                                                                                                                                                                       |
| E25 | Store credit account frozen while in checkout                     | Tender becomes inactive with `STORE_CREDIT_ACCOUNT_FROZEN`; amount due recalculated                                                                                                                                                                         |
| E26 | Store credit lot expires while in checkout                        | Debit at commit uses current balance; insufficient ⇒ `STORE_CREDIT_INSUFFICIENT` → re-price tenders                                                                                                                                                         |
| E27 | Exclusive promotion + attached code                               | Scenario selection; code inactive with clear message if exclusive wins                                                                                                                                                                                      |
| E28 | 500-line B2B cart with 20 line offers                             | Bounded evaluation (§8.5.2 limits); p95 ≤ 150 ms engine time                                                                                                                                                                                                |
| E29 | Promotion with 200 k matched variants activated                   | Async cache refresh (≤ 5 min); storefront read-path guard ensures correct prices immediately via live computation for requested variants                                                                                                                    |
| E30 | Environment clone (F02)                                           | Promotions/vouchers copied as `draft` (counters reset, codes optional, gift cards & store credit **never** cloned)                                                                                                                                          |
| E31 | Sandbox/staging environments                                      | Gift card emails only to allow-listed recipients (F19 T-3); everything else identical                                                                                                                                                                       |
| E32 | Personal code issuance retried by automation                      | `issue_reference` idempotency returns same code                                                                                                                                                                                                             |
| E33 | Voucher deleted while codes attached to open checkouts            | Delete blocked if reservations exist; archive ⇒ codes become `VOUCHER_EXPIRED` on next repricing                                                                                                                                                            |
| E34 | External discount app timeout                                     | Fail-open; trace `EXTERNAL_ENGINE_UNAVAILABLE`; staff alert after 5 consecutive failures                                                                                                                                                                    |

---

## 14. Non-functional requirements

| Area                                  | Requirement                                                                                                                                                                                                                                   |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Engine latency                        | p95 ≤ 40 ms for ≤ 50 lines and ≤ 100 live promotions (excluding I/O for facts); p95 ≤ 150 ms for 500 lines; contributes to F15 ≤ 500 ms budget                                                                                                |
| Storefront price reads                | From F07 caches; personalized live computation ≤ 5 ms per variant                                                                                                                                                                             |
| Limits (defaults, plan-dependent F03) | Live promotions per env 500 (Scale: 2 000); rules per catalogue promotion 50; groups per rule 10; predicate nodes 100; vouchers 10 000; codes per voucher 1 000 000 (10 M per env); gift cards unlimited; store credit transactions unlimited |
| Throughput                            | Code generation ≥ 20 000 codes/s per worker; import ≥ 10 000 rows/s; cache refresh ≥ 1 000 variants/s per worker                                                                                                                              |
| Consistency                           | Redemption/budget/gift card/store credit writes are strongly consistent (row locks within order tx). Caches eventually consistent ≤ 60 s, boundary-exact via read guard                                                                       |
| Security                              | Gift card codes: HMAC-hashed + KMS-encrypted; PIN argon2id; reveal audited; brute-force limits §8.11.2; constant-time responses; codes never logged (log redaction rule `gc_code`), never in URLs                                             |
| Privacy                               | Redemption emails stored normalized; erased on GDPR erasure (replaced by hash for limit continuity)                                                                                                                                           |
| Retention                             | Redemptions: life of environment; `discount_daily_stat` 25 months; gift card events & store credit transactions: life of card/account + 10 years (financial records)                                                                          |
| Audit                                 | All admin mutations to F02 audit log; reveal/adjust/credit actions flagged `sensitive = true`                                                                                                                                                 |
| Idempotency                           | All ledger writes keyed (`idempotency_key`); Admin mutations honour `Idempotency-Key`                                                                                                                                                         |
| Observability                         | Metrics: engine latency histogram, evaluations/s, cache staleness, reservation conflicts, `DISCOUNT_NO_LONGER_AVAILABLE` rate, gift card failed attempts; traces sampled 1 % (100 % for simulator)                                            |
| Availability                          | Engine is in-process (no network hop); rule cache rebuild on cold start ≤ 2 s per environment                                                                                                                                                 |
| i18n                                  | All storefront-visible strings [T]; money formatting by locale; messages from platform message catalog keyed by error code                                                                                                                    |

---

## 15. Acceptance criteria

- **AC-F13-01** Given a catalogue promotion "20 % off" on category Suits (incl. subcategories) live in PL, when a storefront product read requests a suit variant priced 1 299,00 zł, then `discounted_price = 1 039,20 zł` and `discount.promotion_id` is set.
- **AC-F13-02** Given two live catalogue promotions matching a tie (15 % and fixed price 119,00 on 149,00), when the cart is priced, then only the better (119,00) applies and the trace marks the other `LOST_TO_BETTER_CATALOGUE`.
- **AC-F13-03** Given a scheduled promotion with `starts_at = T`, when time reaches T, then within 60 s status is `active`, `promotion.started` is emitted, and storefront reads at T+1 s already return the discounted price (read guard).
- **AC-F13-04** Given bundle "Suit + Tie ⇒ 5 % off both", when the cart contains 1 suit (1 299) and 2 ties (149), then exactly one instance applies: discounts 64,95 + 7,45 with `source = bundle_offer`, `application_count = 1`, and the second tie is undiscounted.
- **AC-F13-05** Given BXGY "3 for 2" on shirts with units 199,179,149,129,99, then exactly one unit (149) is free and a `quantity_threshold`/BXGY hint states 1 more shirt is needed for another free item.
- **AC-F13-06** Given a unit consumed by a bundle offer, when a BXGY offer of lower priority also matches it, then the unit is not reused (`UNITS_ALREADY_CONSUMED`).
- **AC-F13-07** Given overlapping bundle groups (group A = Shirts, group B = Shirts or Ties), when the cart has 2 shirts and 0 ties and groups need 1 each, then the optimal matcher forms 1 instance (shirt in A, other shirt in B).
- **AC-F13-08** Given spend tiers 200→20 / 400→50 PLN, when eligible subtotal is 410, then 50,00 discount applies, allocated proportionally to lines with remainder on the largest line, and Σ allocations = 50,00 exactly.
- **AC-F13-09** Given subtotal 170 with tier 200→20 and gap setting 50 %, then a hint "Add 30,00 zł more to get 20 zł off" is returned; with subtotal 90 (gap 55 %) no hint is returned.
- **AC-F13-10** Given an order promotion 10 % then a voucher 5 % both combinable, then the voucher applies to the remaining total (compounded 14,5 % overall), never additive.
- **AC-F13-11** Given an automatic order promotion of 50 zł not combinable with vouchers and a code worth 28,50 zł, then the code is attached inactive with `VOUCHER_NOT_COMBINABLE`; with a code worth 80 zł, the code applies and the promotion is traced `REPLACED_BY_VOUCHER`.
- **AC-F13-12** Given an exclusive clearance promotion (30 % on 2 items) and normal stacking worth more, then the normal scenario wins and the trace shows both scenario benefits.
- **AC-F13-13** Given voucher `WELCOME10` with min spend 200 zł and cart 150 zł, when added, then it is attached `inactive` with `VOUCHER_MIN_SPEND_NOT_REACHED` and hint missing 50,00; when the cart reaches 200, it becomes `applied` without re-entry.
- **AC-F13-14** Given an expired code, when entered, then `VOUCHER_EXPIRED` and it is not attached.
- **AC-F13-15** Given a single-use code reserved by checkout A, when checkout B enters it, then `VOUCHER_CODE_ALREADY_USED`; when A's reservation expires (TTL) and A never completed, then B can use it.
- **AC-F13-16** Given two concurrent `complete` calls using the last unit of a promotion's `max_redemptions`, then exactly one order gets the discount; the other receives `CHECKOUT_PRICE_CHANGED` with re-priced totals.
- **AC-F13-17** Given a promotion with budget 1 000 zł and 980 zł used, `budget_overflow = cap`, when an order would get 50 zł, then it gets 20 zł and the promotion ends with `end_reason = budget_exhausted`, `promotion.budget_exhausted` emitted.
- **AC-F13-18** Given `max_redemptions_per_customer = 1` and a guest order with `jan.kowalski+x@gmail.com`, when the same person checks out as `jankowalski@gmail.com`, then the promotion does not apply (`CUSTOMER_LIMIT_REACHED`).
- **AC-F13-19** Given a cancelled order that used a once-per-customer code and `release_redemption_on_order_cancel = true`, then the redemption becomes `released` and the customer can use the code again.
- **AC-F13-20** Given a `first_order_only` promotion, when a customer with 1 prior non-cancelled order checks out, then it doesn't apply; with only cancelled prior orders, it applies.
- **AC-F13-21** Given a segment-only promotion, when a guest checks out, then it doesn't apply (`CUSTOMER_NOT_ELIGIBLE: login`).
- **AC-F13-22** Given an order promotion with reward gift (socks), when conditions are met, then F15 receives a gift line request; the gift line total is 0 via a 100 % `is_gift_reward` discount; gift lines don't count toward subtotal.
- **AC-F13-23** Given a free-shipping promotion over 199 zł restricted to method InPost, when subtotal is 250 and method DPD selected, then no shipping discount; with InPost, shipping discount = shipping price.
- **AC-F13-24** Given `exclude_price_list_items = true`, when a B2B customer's line is priced from a price list, then the promotion doesn't discount that line.
- **AC-F13-25** Given 10 000 codes requested with pattern `BF-####-####` (crockford32), then 10 000 unique codes are created, `voucher.codes_created` emitted once with count 10 000, and export returns 10 000 rows.
- **AC-F13-26** Given pattern with 3 random chars and quantity 10 000, then `CODE_SPACE_TOO_SMALL`.
- **AC-F13-27** Given `voucher.issue_personal_code` called twice with the same `issue_reference`, then the same code is returned and only one `voucher.code_issued` event exists.
- **AC-F13-28** Given a personal code assigned to customer A, when customer B enters it, then `VOUCHER_ASSIGNED_TO_OTHER_CUSTOMER`.
- **AC-F13-29** Given an order with a gift-card product line (qty 2, 100 zł) paid and `issue_on = payment`, then two gift cards of 100 zł are created (idempotent on re-delivery of `order.paid`), each with `bought` event, and delivery emails are requested for the recipient on `send_at`.
- **AC-F13-30** Given a gift card created via Admin API, then the response contains the plaintext code once; subsequent `gift_card.get` returns only `code_last4`; `reveal_code` without permission returns `PERMISSION_DENIED`, with permission returns the code and writes `code_revealed` + audit.
- **AC-F13-31** Given a gift card with 80 zł and an order total 120 zł, then tender = 80, amount due = 40; at order creation the card balance is 0 and a `used_in_order` event (−80) exists; tax base is unchanged.
- **AC-F13-32** Given 21 failed balance checks from one IP within an hour, then the 21st returns `GIFT_CARD_RATE_LIMITED` regardless of code validity.
- **AC-F13-33** Given `gift_card_min_expiry_months = 60`, when staff sets expiry 12 months after issuance on a purchased card, then `GIFT_CARD_EXPIRY_TOO_SHORT`; on a promotional card it succeeds.
- **AC-F13-34** Given a cancelled order paid partly by gift card (50) and store credit (30), then the card is credited 50 (`refunded_in_order`) and store credit reversed 30 to the original lots.
- **AC-F13-35** Given store credit lots 20 (expires Jan) and 50 (no expiry), when 30 is spent, then the January lot is fully consumed and 10 from the other; `lot_allocations` records both.
- **AC-F13-36** Given a goodwill credit of 600 zł with approval threshold 500 zł and actor lacking `store_credit:approve`, then `PERMISSION_DENIED` with `details.required = "store_credit:approve"`.
- **AC-F13-37** Given the simulator with a cart and `at` = next Friday including drafts, then the trace includes scheduled/draft promotions evaluated as if live and labels them `draft`/`scheduled`.
- **AC-F13-38** Given `promotion.preview_matches` for "Ties in navy or black", then counts equal the number of matching published-or-not products/variants and sample ≤ 50.
- **AC-F13-39** Given an active promotion whose only eligible customer group is deleted, then the promotion becomes `paused` and a staff notification is created.
- **AC-F13-40** Given the liability report as of month end, then outstanding = Σ gift card balances reconstructed from ledger at that instant, grouped by currency and promotional flag, and equals Σ `current_balance_amount` when as_of = now.
- **AC-F13-41** Given `promotion.offers_for_product(suit)`, then the bundle offer is returned with role `both`, the Tie group with up to 6 product previews and an example price calculation.
- **AC-F13-42** Given a deterministic input, when evaluated twice (even across processes), then results including AppliedDiscount ids and allocations are byte-identical and `input_hash` equal.

---

## 16. Build slices

| Slice                                                            | Scope                                                                                                                                                                                                                                                 | Depends on                                   | Deliverables / done when                                             |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------------------------- |
| **F13.1** Data model & settings                                  | All F13 tables (§5) migrations, `discount_settings` defaults per env, prefixes, repositories                                                                                                                                                          | F05, F07, F08, F14 tables                    | Migrations + seed; CRUD repo tests                                   |
| **F13.2** Predicate library                                      | Parser, JSON-schema + semantic validation, three-valued evaluator, SQL compiler, `promotion.validate_predicate`, `promotion.preview_matches`                                                                                                          | F13.1, F06/F07/F08                           | Unit tests covering every field/operator; preview counts on fixtures |
| **F13.3** Promotion CRUD & lifecycle                             | Admin ops §9.1 (without stats), state machine §7.1, scheduler §8.12.1 (promotions/vouchers), events, permissions                                                                                                                                      | F13.1, F04 events/scheduler                  | ACs on transitions; events emitted                                   |
| **F13.4** Materialization & price caches                         | `promotion_rule_variant` full/incremental, consumers of product/collection events, `price_cache_refresh` via F07 `set_discounted_prices`, read-path guard, `promotion.offers_for_product`                                                             | F13.2, F13.3, F07 cache columns              | AC-F13-01, 03, 41                                                    |
| **F13.5** Engine core: catalogue + order + allocation            | `evaluate_items_and_order` steps 2 & 4 (order promotions, tiers by subtotal), allocation, AppliedDiscount, determinism/hash, rule cache                                                                                                               | F13.2, F13.3                                 | AC-F13-02, 08, 10, 42                                                |
| **F13.6** Line offers                                            | Unit pool, BXGY, bundles (disjoint/identical/flow/greedy), quantity tiers, instance rewards                                                                                                                                                           | F13.5                                        | AC-F13-04–07                                                         |
| **F13.7** Shipping & gifts                                       | `evaluate_shipping`, shipping promotions/vouchers, gift rewards (variants, availability F10, declined/selected gifts)                                                                                                                                 | F13.5, F17 (method data), F10                | AC-F13-22, 23                                                        |
| **F13.8** Eligibility, limits, budgets, combinability            | Customer eligibility (groups, segments, tiers, first order), redemption counting, budgets/cap, combinability matrix, exclusive scenarios, voucher-vs-promotion best-of                                                                                | F13.5–F13.7, F19 segment read, F20 tier read | AC-F13-11, 12, 17, 18, 20, 21, 24                                    |
| **F13.9** Vouchers & codes                                       | Voucher CRUD/lifecycle, codes add/generate/import/export, batches, personal code issuance                                                                                                                                                             | F13.3, F23 (import/export), F09 uploads      | AC-F13-25–28                                                         |
| **F13.10** Voucher validation & redemption accounting            | `validate_code`, error catalog, inactive-attached codes, reservations, `commit_discounts`, release flows, sweeper                                                                                                                                     | F13.8, F13.9, F15 hooks, F18 events          | AC-F13-13–16, 19                                                     |
| **F13.11** Hints, trace & simulator API                          | Near-miss hints, trace, `discount.simulate*`, MCP `discount_explain_checkout`                                                                                                                                                                         | F13.8                                        | AC-F13-09, 37                                                        |
| **F13.12** Gift cards core                                       | Code gen/hash/encrypt, CRUD, activate/deactivate, adjust, ledger, reveal, rate limits, balance check, tender application, debit/credit                                                                                                                | F13.1, F04 KMS/rate limiter, F15 hooks       | AC-F13-30–32                                                         |
| **F13.13** Gift card purchase, delivery, expiry, bulk, liability | Issuance on paid/fulfilled, open amount validation hook, delivery scheduling + F19 events, expiry job & reminders, bulk issue, export, liability report; expiry period as value + unit (day/week/month/year) with `gift_card_min_expiry_months` guard | F13.12, F18, F19                             | AC-F13-29, 33, 40                                                    |
| **F13.14** Store credit                                          | Accounts, lots, credit/debit/reverse/expire, approval threshold, storefront reads, F18 refund integration ops                                                                                                                                         | F13.1, F14, F18                              | AC-F13-34–36                                                         |
| **F13.15** Stats                                                 | `discount_daily_stat` consumers, `promotion.stats`, `voucher.stats`                                                                                                                                                                                   | F13.10, F22 baseline                         | stats match fixtures                                                 |
| **F13.16** UI: promotions                                        | List, calendar, type picker, builder (all types), condition builder, live match counter, combinations, translations drawer                                                                                                                            | F13.3, F13.4, F13.2; F25 components          | UI e2e: create each template                                         |
| **F13.17** UI: vouchers & code manager                           | Voucher list/detail, code manager, batches, redemptions, export                                                                                                                                                                                       | F13.9, F13.10                                | UI e2e                                                               |
| **F13.18** UI: simulator & performance                           | Simulator page/drawer, Why-not tab, performance pages                                                                                                                                                                                                 | F13.11, F13.15                               | UI e2e                                                               |
| **F13.19** UI: gift cards & store credit                         | Gift card list/detail/issue/bulk/liability/settings; customer store credit card & drawer; settings expiry editor (number + unit select, legal-term note)                                                                                              | F13.12–F13.14                                | UI e2e                                                               |
| **F13.20** Sync extension points & MCP composites                | `discount.evaluate_external`, `voucher.validate_external`, `gift_card.external_balance`; `promotion_create_from_brief`, `voucher_generate_campaign_codes`                                                                                             | F13.8, F13.10, F04                           | contract tests                                                       |

Parallelization: after F13.1–F13.3, the tracks {F13.4}, {F13.5→F13.6→F13.7→F13.8}, {F13.9}, {F13.12→F13.13}, {F13.14} can proceed in parallel; UI slices follow their backend slices.

---

## 17. Open questions

1. **NEW tables** (added to the registry in F13.1; `bgr` is the nested id of `promotion_bundle_group`): `promotion_rule_variant`, `promotion_redemption`, `discount_code_batch` (prefix `dcb`), `discount_settings`, `discount_daily_stat`. Nested id prefix proposal `bgr` for `promotion_bundle_group` (API-addressable in previews/hints).
2. **F07 alignment**: F13 writes the existing F07 cache (`discounted_price_amount`, `discount_promotion_id`, `discounted_price_updated_at`) only via `variant_channel_listing.set_discounted_prices` (F07 BR-F07-36), and F07 records `variant_price_history` rows of kind `discounted_price`. Requested additions: F07 event `variant.discounted_price_changed` (or reuse `variant.price_changed` with `price_kind`), and a variant flag `is_open_amount_gift_card` (until then variant metadata `gift_card.open_amount`).
3. **F15 must persist**: ordered `promo_codes` list with per-code status/error/hint; `declined_gift_rule_ids`; `selected_gift_variants`; `store_credit_requested_amount`; `discount_config_version` inside `price_hash`; call `reserve`/`commit_discounts`/`release` at the points in §8.16. Confirm F15 schema owner agrees.
4. **F18 must**: call `release` on cancel/expire; use persisted `allocations`/`unit_amounts` for refunds; expose refund-to-gift-card / store-credit resolutions calling `gift_card.issue_for_refund` / `store_credit.credit_for_refund`; honor `include_draft_order_in_voucher_usage`.
5. Bundle return clawback (E18): should returning one item of a bundle instance reduce the refund by the other items' bundle discount ("you no longer qualify")? v1: no clawback. Merchant demand?
6. Recurring promotions (every weekend, happy hour daily) — v1 supports `day_of_week`/`local_time` predicates within a long window; true recurrence schedules deferred.
7. Gift card FX / multi-currency redemption (use a PLN card in EUR channel) — out of scope v1.
8. Should loyalty rewards (F20) be modelled as vouchers with personal codes only, or also as direct checkout discounts without code (`loyalty_discounts` in context)? This spec supports both; F20 to confirm the primary path.
9. Per-promotion explicit combination allow-list ("combines only with promotion X") — deferred; class-level flags only in v1.
10. Should gift cards be purchasable with gift cards (BR-F13-38 forbids in v1)?
11. Legal defaults for gift card expiry per store region (`gift_card_min_expiry_months` auto-suggested from store country) — needs legal review per market.

## 18. Implementation notes (F13.1 – F13.3)

Recorded when the first three slices were built; they refine, never contradict, the sections above.

- **Slices built:** F13.1 (all §5 tables, migration `0054_discounts_core`, `discount_settings` lazily created with its defaults on first read or write), F13.2 without the SQL compiler and `promotion.preview_matches` (grammar, limits, field × operator matrix, money literals, three-valued evaluator, `promotion.validate_predicate`), F13.3 without stats (§9.1 operations, §7.1 state machine, scheduler, events, permissions, audit). The discount settings and promotion screens of the dashboard ship with it.
- **Settings routes:** `discount_settings.get` / `.update` are served at `/discount-settings` (a singleton has no id). Defaults: `max_codes_per_checkout = 1` (1–5), `store_credit_enabled = true`. Gift card fields need `gift_cards:write`, store credit fields `store_credit:write` in addition to `settings:write` + `discounts:write`.
- **Rules are written whole:** a rule input carries its `channels` (per-channel `reward_value`, `tiers`, `bundle_price_amount`) and its bundle `groups`. `promotion.update` takes `rules_mode: merge` (default; rules with an id are updated, rules without are created) or `replace` (omitted rules are deleted). Percentages may be left empty on write and are required at activation (BR-F13-07); `promotion_rule_channel.reward_value` allows `0` so a `fixed_price` of 0 means free.
- **Names are not unique;** only `external_reference` is (`409 CONFLICT` on `external_reference`).
- **Lifecycle events:** `promotion.activated` is emitted on every activation; `promotion.started` additionally when the promotion is live at that moment, and by the scheduler when a scheduled one reaches `starts_at`. `unschedule` and `unarchive` emit `promotion.updated`. `live_status` of a `scheduled` promotion is `not_started`.
- **Scheduler:** job `discounts.tick` (every minute, worker) runs `runCrossEnv('discount_schedule')` and then per environment `runInScope`; it starts due scheduled promotions and ends active or paused promotions whose `ends_at` has passed (`end_reason = schedule`).
- **Ports for unbuilt modules (91 rule 3):** customer groups, segments, loyalty tiers and shipping methods are decoded as public ids but not checked for existence until F14/F19/F20/F17 exist; `DiscountReferences.hasOrderDiscounts` is `false` until F15/F18 exist (the delete blocker then also covers `order_discount`); `PLAN_LIMIT_EXCEEDED` waits for the entitlement service.
- **Deferred to later slices:** F13.2 SQL compiler and `promotion.preview_matches`, `promotion.matched_variants`; F13.4 materialization and price caches; F13.5 – F13.8 engine; F13.9 – F13.10 vouchers and codes; F13.11 hints and simulator; F13.12 – F13.13 gift cards; F13.14 store credit; F13.15 reports and statistics; Storefront operations. The corresponding dashboard screens come with their slices.

## 19. Implementation notes (F13.4 – F13.7)

Recorded when the materialization, price cache and engine slices were built; they refine, never contradict, the sections above.

### F13.4 Materialization and price caches

- **F13.2 `promotion.preview_matches` (built later):** `POST /promotion/preview-matches`. It evaluates the normalized predicate (and `exclude_predicate`) with the same three-valued evaluator and `catalogue_facts` as materialization, over every live product (published or not), in pages of 200 and at most 20 000 products (`PREVIEW_TRUNCATED` with `scanned_products` beyond). A variant matches only on `true`; price, on_sale and is_published leaves are unknown without `channel_id` (warning `CHANNEL_REQUIRED_FOR_PRICE`). `sample` follows product id order; `thumbnail` is the asset id of the `thumbnail` media role, else the first gallery item; `price_range` comes from the channel listing prices and is null without a channel. `sample_size` defaults to 10. The SQL compiler of F13.2 stays unbuilt: nothing needs it while matching runs on catalogue facts.
- **One evaluator:** materialization does not compile predicates to SQL; it evaluates them with the three-valued evaluator of F13.2 over the catalogue facts of each variant (`facts.ts`: type, kind, brand, tags, categories with their ancestors, collections, attributes, per-channel listing). The engine reads the same facts, so materialization and pricing cannot disagree. A variant matches when the result is not `false`: channel-dependent leaves (`price`, `on_sale`, `is_published`) are unknown without a channel, so such variants are kept as candidates and the price cache and the engine check the predicate again per channel. The SQL compiler and `promotion.preview_matches` stay with their own slice.
- **What is materialized:** the catalogue predicate of every rule that has one (catalogue rules always; `null` means every variant) and the selector of every bundle group (`bundle_group_id` set), for promotions in `scheduled`, `active` or `paused`. Draft, ended and archived promotions have no rows. `is_excluded` is set when the promotion's `exclude_predicate` is `true`.
- **Refresh queue (`discount_refresh_queue`, migration `0065_discount_price_cache`):** rows of kind `promotion`, `product` or `variant`. Every promotion write (create, update, rules, lifecycle, scheduler transitions) queues the promotion; deleting a promotion queues its matched variants; switching `catalogue_price_cache_enabled` queues every cached or matched variant. The worker consumer `discount_catalog` (F04 §9.9.3) queues products for `product.*`, `variant.created/updated/deleted` and `collection.products_changed`, variants for `variant.price_changed`, `variant.channel_listing.updated` and `catalog.pricing_dirty`, and every candidate promotion for `category.moved/deleted`. The job `discounts.refresh` (every 5 s, worker schedules, API runs; `runCrossEnv('discount_refresh_claim')` then `runInScope`) drains promotions, then products (incremental re-match), then variant price refreshes, in chunks of 1 000.
- **Boundary index (`discount_price_state`):** one row per variant × channel the cache computed, with `refreshed_at` and `next_boundary_at` (the next `starts_at`/`ends_at` of a public scheduled or active catalogue promotion matching the variant in the channel; paused promotions set no boundary). The refresh job also re-queues every variant whose boundary passed.
- **Price cache:** best price per §8.4 over live, public (no code, no customer restriction), not budget-exhausted catalogue promotions; a price not below the base is no promotion price. Written only via F07 `setDiscountedPrices` (≤ 1 000 rows per call); `product.discounted_prices_recalculated` is emitted per channel with the variants whose price changed. With `catalogue_price_cache_enabled = false` the cache is written empty.
- **Live check:** a promotion counts as live at `t` when it is `active`, or `scheduled` with `starts_at ≤ t`, and `t < ends_at`, so the read guard and the engine switch exactly at the boundary before the scheduler has moved the status.
- **Read path guard:** F07 gets an optional port `PromotionPriceGuard` (`products/ports.ts`), wired in `app.module.ts`. On a storefront product read, variants whose `next_boundary_at` has passed get their promotion price computed live and a refresh is queued. Product lists and the product-level price range use the cache (eventually consistent ≤ 60 s).
- **`promotion.matched_variants`:** `GET /promotion/{id}/matched-variants`, filters `rule_id` (`prr_…`) and `group_id` (`bgr_…`), ordered by id (keyset).
- **`promotion.offers_for_product`:** storefront `GET /promotion-offers/{product_id}`; live public `bundle`, `buy_x_get_y` and quantity-`tiered` promotions with `show_on_storefront` whose rule has values in the channel. `role_of_product` combines the roles of the groups the product belongs to (a rule without groups: `both`). Previews are up to 6 products visible in the channel, this product first in its own group, then in match order (F11 ranking replaces the order when it exists); `thumbnail` is `null` until media previews are added. The example prices one unit per group quantity at the cached (promotion) price; since F13.6 it is the engine's own instance reward (`instanceRewards`), for `bundle` and `buy_x_get_y`, and `null` for quantity tiers. Group labels and the storefront label are not translated yet.
- **Events:** `promotion.matches_changed` (internal, not webhook-subscribable) per rule whose membership changed; `product.discounted_prices_recalculated` (03 C-06).

### F13.5 Engine core

- **Pure engine:** `apps/api/src/discounts/engine/engine.ts` computes from a `DiscountContext` and a loaded configuration only (no I/O, no clock); `engine/config.ts` loads the configuration (rule cache, catalogue facts of the cart's variants, attached codes, gift candidates). Amounts are 4-decimal integers (`bigint`); every money step rounds half up to the currency's minor unit and allocations follow 01 §6.1 (proportional, remainder to the largest line, ties to the first line in `sort_index, line_id` order, Σ allocations = amount exactly).
- **Rule cache:** read per evaluation from the discount tables for the channel (promotions in `scheduled`, `active`, `paused`, so the trace can explain why one does not apply). The Redis snapshot of §8.1.4 is an optimization left for later; `config_version` (`dcv_…`) hashes id, version, `updated_at` and status of those promotions, the attached codes' vouchers and the settings the engine reads.
- **`input_hash`** = `sha256(canonical_json(ctx without options) + config_version)`; canonical JSON sorts keys at every level. The determinism test runs the same scenario in a second Node process and compares the bytes (AC-F13-42).
- **`reason`** of an AppliedDiscount is a code (`catalogue_promotion`, `bundle_offer`, `buy_x_get_y`, `quantity_tier`, `order_promotion`, `spend_tier`, `voucher`, `loyalty_reward`, `gift_reward`, `shipping_promotion`, `shipping_voucher`), not text (01 §17: no user-facing strings on the server); UIs render it with the name. `voucher_code_states` carry `error_code` and `params` only; the message and `hint_id` come with F13.11.
- **`discount.evaluate`:** admin `POST /discount/evaluate`, permission `checkouts:write`, input §8.1.1 with public ids (`channel` id or slug, `lines[].base_unit_price` defaulting to the variant's listing price, optional `now`, `trace`), output §8.1.2 with money strings in the currency's decimals. With `shipping.price` the result includes step 5 (F13.7). Customer group, segment, loyalty tier and shipping method ids are passed through until F14/F19/F20/F17 exist.
- **Vouchers in the engine:** a code resolves to its voucher when the voucher is live, the code is active and in its window and the voucher has a listing in the channel (`VOUCHER_NOT_FOUND`, `VOUCHER_INACTIVE`, `VOUCHER_NOT_AVAILABLE_IN_CHANNEL` otherwise; since F13.10 the full static checks of §8.8.1); applicability rows fold into one catalogue predicate. Usage limits, assignment and reservations are F13.10.
- **Not yet at F13.5:** line offers (F13.6), limits, exclusive scenarios and best-of voucher (F13.8), hints (F13.11). All of them were built later; see the notes of those slices.

### F13.6 Line offers as built

- **Where:** step 3 is `lineOfferStage` in `engine/engine.ts`; the matching, instances and rewards are pure functions in `engine/line-offers.ts` (`classify`, `disjointAssign`, `chunkAssign`, `flowAssign`, `greedyAssign`, `buildInstances`, `instanceRewards`). No migration: `tier_mode`, `bundle_reward_mode`, `repeat`, `unit_selection`, `reward_unit_selection` and `max_applications_per_order` were already stored (F13.1) and are now read by the rule cache.
- **Order of the pipeline:** catalogue (step 2), line offers, then the manual line discounts of §8.6.4 (after line offers, as specified), then step 4. Line offers run in promotion order (§8.1.4); at most 20 live line offers in the channel are evaluated, the rest are traced `EVALUATION_LIMIT`. Each passes the same live, channel, customer, code, limit and order-predicate checks as order promotions (the order predicate sees the totals after step 2), and a used-up budget skips it.
- **Unit pool:** every active line starts with its quantity; an offer takes units only from what is left. A matching line whose units an earlier offer took is traced `UNITS_ALREADY_CONSUMED` with `line_id` and `with` (AC-F13-06). Line offers never block each other otherwise (§8.5.1). Catalogue combinability is per unit (§8.7 rule 1): an offer with `combines_with_catalogue = false` does not see catalogue-discounted lines (`EXCLUDED_ITEM`, `NOT_COMBINABLE_WITH_CATALOGUE`).
- **Matching (§8.5.2):** a single group counts as IDENTICAL (mix and match). IDENTICAL uses `chunk_assign`, where `both` groups count as reward groups. OVERLAPPING uses min-cost max flow (binary search on n, then successive shortest paths with Bellman–Ford, `bigint` costs `±price·10⁶ + sort_index`) while Σ|E[g]| ≤ 200 lines and k ≤ 10, else the scarcest-first greedy matcher. `repeat = false` caps n at 1 and `max_applications_per_order` caps it further.
- **Rewards (§8.5.4):** per unit in 4-decimal units. Each unit is rounded half up to the minor unit and never exceeds its price (BR-F13-14). `per_item` uses the group's `reward_value_override` for percentages. The bundle-price modes allocate per instance in proportion to the unit prices (01 §6.1, remainder to the most expensive unit). The channel `max_discount_amount` and the budget (§8.6.6, `cap`/`skip`) scale the per-line amounts by the same allocation; `CAPPED`, `BUDGET_*` and `ZERO_DISCOUNT` are traced. A `fixed_instance_price` instance that is already at or below the price is traced `NO_PRICE_IMPROVEMENT` with `detail: instances:<n>`.
- **AppliedDiscount:** one record per line with a discount: `scope = line`, `discount_class = line`, `source = bundle_offer` for bundles and `promotion` for BXGY and quantity tiers, `allocations = [{line_id, amount}]`, `quantity_affected` = units with a discount, `application_count` = instances (the reached tier's 1-based index for quantity tiers), and `unit_amounts` grouped by equal unit discount (after a cap, spread evenly at the minor unit). `value_type`/`value` are the rule's (`fixed` + `bundle_price_amount` for `fixed_off_instance`, `fixed_price` + `bundle_price_amount` for `fixed_instance_price`). `reason` codes: `bundle_offer`, `buy_x_get_y`, `quantity_tier`. Promotions with limits or budgets are reserved like order promotions (`reservations_required`, `source = bundle_offer` included).
- **Result lines:** `line_offer_amount` is the sum of the line's line-offer records (plus manual line discounts, as before). `units_consumed_by` has one entry per offer and role on the line. Every assigned unit is bound, qualifiers and zero-discount incremental-tier units included. A line with no record of its own (only qualifier units) points at the offer's first record.
- **Step 4 and line offers (§8.3 PARTIAL):** an order promotion, voucher or loyalty discount that is not compatible with an offer that consumed units of a line uses only the other units of that line. Their share of the line is `subtotal_before_order` minus the blocked units' value after the offer. `remaining` is scaled by the same ratio. The threshold basis, the allocation weights, `min_quantity` and the unit list of `specific_items` vouchers use the share. A line with no unit left is not eligible.
- **Quantity tiers (§8.5.5):** the group selector (or the rule's catalogue predicate) chooses the counted units; `all_units` gives every unit the reached tier, `incremental` gives unit k (in `unit_selection` order) the tier with the largest threshold ≤ k. All counted units are bound once a tier is reached. Below the first tier nothing is bound (`PREDICATE_FALSE`, `detail: tier`).
- **Hints (§8.13):** with `options.hints` and `near_miss_enabled`, a BXGY or bundle offer that may apply again (or did not apply) fills the groups of one more instance from the units left in the pool, qualifier groups first. When at least one group is filled and another is not, it records a `bundle_incomplete` gap. That gap has `missing_quantity` (units), `missing_groups[{group_id, label, quantity, selector_ref: "prr_…/bgr_…"}]`, `threshold`/`current` as null money, and a reward preview without an estimate. The gap-percent filter does not apply to it. The default message is the F26 message `storefront.discount_hint.bundle_incomplete`. A promotion template may also use `{missing_groups}` (the group labels). Quantity tiers give `quantity_threshold` gaps for the first tier (when none is reached) and for the next tier.
- **Validation:** `reward_value_override` on a group now also needs a percentage reward (`only_for_percentage`); the other §5.3 checks for `buy_x_get_y`, `bundle` and `tiered(quantity)` were already in place.
- **`promotion.offers_for_product` example:** priced with the engine's `instanceRewards` on one instance (each group's quantity at its first preview's cached price). The example therefore follows roles, group overrides, per-unit rounding and the three reward modes exactly as checkout does. It is now also given for `buy_x_get_y`.
- **F15:** checkout already takes `line_offer_amount` per line and persists the `scope = line` records (`checkout/pricing/pipeline.ts`, `document.ts`), so no F15 change was needed. AC-F11-15's checkout half is a real test. `units_consumed_by` is not persisted by F15; F18 returns can read `unit_amounts` from the persisted records.
- **Not built:** the Redis rule cache (all line offers are read per evaluation, as for other types), and the "instances" breakdown in the admin simulator UI (F13.18).

### F13.7 Shipping and gifts

- **Gift rewards (BR-F13-11, AC-F13-22):** a `gift` rule (order or subtotal tier) or a `free_gift` voucher whose conditions hold yields one `gift_lines` entry (`variant_id`, `quantity` = `gift_quantity`) and an AppliedDiscount with `is_gift_reward = true`, 100 % of the gift line. When the context already has an `is_gift` line of that variant, the discount binds to it (`line_id`, allocation and unit amounts on that line), so its total is 0. Gift lines never count toward predicates or subtotals, and they are not in `discounted_subtotal`. Without a gift line in the context, the discount has `line_id = null`, and F15 adds the line from `gift_lines`.
- **Gift variant choice:** `first_available` takes the first listed variant that is purchasable in the channel with enough stock. `customer_choice` takes the variant in `selected_gift_variants[rule_id]` when it is one of the rule's variants and available, and otherwise falls back to the first available one. A rule in `declined_gift_rule_ids` gives no gift (`GIFT_DECLINED`); no available variant gives `GIFT_UNAVAILABLE`.
- **Gift catalogue port (`GiftCatalog`, `engine/config.ts`):** the price and purchasable flag come from the F07 channel listing (read-only), and the available units come from the F10 stock port (`EngineStockAvailability`). `available = null` means stock is not tracked.
- **Shipping (step 5, BR-F13-16, AC-F13-23):** `evaluateShipping(ctx, config, r1, shipping_price)` runs after F17 prices the method on `r1.discounted_subtotal`. It considers shipping promotions, subtotal tiers with a shipping reward and attached `shipping` vouchers that are compatible with what step 4 applied, and keeps the single best one, capped at the shipping price (BR-F13-14). Method and country restrictions are checked against `ctx.shipping` (`SHIPPING_METHOD_MISMATCH`, `SHIPPING_COUNTRY_MISMATCH`; a missing method or country counts as a mismatch), and losers are traced as `LOST_TO_BETTER_SHIPPING`. Subtotal thresholds use the eligible subtotal after steps 2–3 and before order discounts (§8.6.1). Shipping method ids are passed through unchecked until F17 exists.

## 20. Implementation notes (F13.8 – F13.10)

Recorded when eligibility, limits, vouchers and redemption accounting were built; they refine, never contradict, the sections above.

### F13.8 Eligibility, limits, budgets, combinability

- **Usage is read from the rows:** `promotion.redemption_count`, `discount_totals` (and the voucher/code counters) count **redeemed** usage only; §8.16 step 4 increments them at commit and release decrements them. Live usage (BR-F13-18) = redeemed rows + `reserved` rows whose `reserved_until > now`, without the reserved rows of the evaluated checkout (`checkout_id`). The loader (`apps/api/src/discounts/usage.ts`) reads it for promotions with a total limit, a per-customer limit or a budget, and for attached vouchers with a budget; it is part of `config_version`, so a cached result is never reused across a change in usage.
- **Identity (§8.10):** `customer_id`, or the email normalized by `identity.ts` (trim, lower case, `+tag` removed, Gmail dots removed, `googlemail.com` → `gmail.com`). Redemption rows store the normalized email; a row matches the identity by customer id **or** normalized email.
- **Limits in the engine:** `REDEMPTION_LIMIT_REACHED` (total) and `CUSTOMER_LIMIT_REACHED` (per customer) skip a promotion in every stage (catalogue, order, shipping). Budgets cap at `budget − discount_totals − live reserved of other checkouts` (§8.6.6), `CAPPED` / `BUDGET_INSUFFICIENT` / `BUDGET_EXHAUSTED`; vouchers with a budget are capped the same way. The hard checks and the transition to `ended` happen at commit (F13.10).
- **Customer facts:** `discount.evaluate` takes `customer.group_ids`, `segment_ids`, `loyalty_tier_id`, `prior_orders_count` when given; when left out they are resolved through the `DiscountCustomers` port: F14 `customer.resolve_pricing_context` groups (built), F19 segments, F20 tier and F18 prior orders (stubs returning none / 0 until those modules exist). `checkout_id` (`chk_…`) is accepted and excludes the checkout's own reservations.
- **Best for customer (§8.7 rule 3):** when a code is blocked only by applied order-class promotions, the pipeline runs again without them; the alternative wins when the code then applies and the total discount is strictly greater. The replaced promotions are traced `REPLACED_BY_VOUCHER`; otherwise the code stays `inactive` / `VOUCHER_NOT_COMBINABLE`.
- **Exclusive scenarios (§8.7 rule 4):** candidates are exclusive catalogue/line/order promotions that are live, in the channel, customer-eligible and (when code-gated) unlocked, in priority order, at most `exclusive_scenario_limit`. `S0` runs with every exclusive promotion left out (and rule 3 applied); `S_E` runs with only E, every code inactive except a `promotion` voucher unlocking E, and counts only when E applies. Benefit = Σ applied amounts (a gift reward's amount is its gift's value). Ties go to the higher-priority promotion, then to `S0`. The result carries `scenarios` (benefit per scenario); the losing exclusive promotions are traced `EXCLUSIVE_SCENARIO_LOST` and `S0`'s promotions `REPLACED_BY_EXCLUSIVE` when an exclusive one wins. Exclusive shipping promotions take no scenario of their own: they apply in step 5 only when nothing else (catalogue included) applied; when an exclusive promotion won step 4, step 5 adds no shipping discount.


### F13.9 Vouchers & codes

- **Operation names:** the registry takes two-part names, so the code operations of §9.3 are `voucher_code.list|add|generate|import|export|update|bulk_deactivate|bulk_delete` (paths `/voucher/{voucher_id}/codes…` and `/voucher-code/…`) and the batches `discount_code_batch.get|list|cancel`. Public ids: `vch_` voucher, `vcc_` code, `dcb_` batch.
- **Generation (§8.9):** up to 1 000 codes run in the request (batch `completed`); more create a `pending` batch run by the `discounts.codes` job (worker, every 5 s; cross-env name `discount_code_batch_claim`), one scoped transaction per batch, a failing batch rolled back and marked `failed` in a second one. Codes are inserted in chunks of 5 000 with `ON CONFLICT DO NOTHING`; collisions are regenerated, `TOO_MANY_COLLISIONS` when they exceed the quantity. `CODE_SPACE_TOO_SMALL` (`details.random_chars`, `min_random_chars`) is checked in the request. `voucher.codes_created` is emitted once per request or batch.
- **Import:** inline `csv` (≤ 1 MB) or `asset_id`; always a batch. Rejected rows (`invalid_code_format`, `invalid_max_uses`, `invalid_date`, `expires_before_start`, `invalid_email`, `invalid_customer`, `duplicate_in_file`, `duplicate_code`) are kept in `discount_code_batch.error_rows` (first 1 000, shown as `errors`) until the F23 error file exists. `fail_on_duplicate` fails the batch with `duplicate_code` and creates nothing. `assigned_customer` takes `cus_` ids. Reading an uploaded asset goes through the `CodeImportFiles` port, a stub until F09/F23 (the batch fails with `asset_unavailable`).
- **Export:** returns the CSV in the response (`content`) until the F23 export jobs exist; permission `discounts:export_codes`.
- **Personal codes (§8.9.1):** `issue_reference` is idempotent per voucher (unique index; the same code is returned, no second `voucher.code_issued`). With `reuse_existing` the newest available code of the identity is returned (`reused: true`); `VOUCHER_PERSONAL_CODE_LIMIT` past `max_codes_per_customer`. `expires_at = min(now + validity_days, voucher.ends_at)`. Assigned emails are stored normalized (§8.10).
- **Assignment in evaluation (AC-F13-28):** `discount.evaluate` resolves an assigned code only for its customer (id or normalized email): `VOUCHER_ASSIGNED_TO_OTHER_CUSTOMER`, or `VOUCHER_REQUIRES_EMAIL` without an identity (§8.8.1; changed in F13.10).
- **Bulk delete** keeps codes that were used or have any redemption row (`DEPENDENCY` per item). The scheduler (`discounts.tick`) starts and ends vouchers like promotions (`voucher.started`, `voucher.ended` with `end_reason: schedule`).

### F13.10 Voucher validation & redemption accounting

- **One set of static checks:** `validate.ts` runs §8.8.1 in spec order (status, window, channel and currency, attach checks, staff only, usage limit, single-use code, assignment, login, per-customer limit, new customers, eligibility, budget). The engine runs the same checks for every attached code on each evaluation (without the attach checks), so a code whose limit another order consumed, or whose voucher was paused, is refused on the next repricing. The old engine codes `VOUCHER_NOT_ACTIVE` / `VOUCHER_NOT_IN_CHANNEL` / `VOUCHER_SHIPPING_NOT_APPLICABLE` are now `VOUCHER_INACTIVE` / `VOUCHER_NOT_AVAILABLE_IN_CHANNEL` / `VOUCHER_SHIPPING_NOT_ELIGIBLE`. `VOUCHER_NO_DISCOUNT` (cart: the code would give 0, e.g. budget capped to nothing or a free shipping code with a free method) stays as an engine-only cart code. A `staff_only` voucher is refused (as `VOUCHER_NOT_FOUND`) only on the `storefront` surface; the BR-F13-30 permission check (`draft_orders:write` / `orders:edit`) joins when F18 drafts call it. A segment- or tier-only voucher without an authenticated customer gives `VOUCHER_REQUIRES_LOGIN`.
- **`discount.validate_code`:** admin `POST /discount/validate-code`, permission `checkouts:write`, input = the `discount.evaluate` context plus `code` (`voucher_codes` = the codes already attached). Output `{ code, outcome: applied | inactive | rejected, error_code, params, voucher_id, voucher_code_id }` rather than an error, so F15 can map it to checkout problems. Attempt limits (10 per checkout, 30 per IP, 10 minutes) use the shared abuse counter store (Redis in the API) and throw `VOUCHER_RATE_LIMITED` (429). With `keep_inactive_codes_attached = false` a cart-dependent failure is `rejected`. The gift card legacy path (§8.11.3) joins with F13.12. Params: `VOUCHER_NOT_STARTED {starts_at}`, `VOUCHER_MAX_CODES_REACHED {max}`, `VOUCHER_NOT_COMBINABLE_WITH_CODE {other_code}`, `VOUCHER_CUSTOMER_NOT_ELIGIBLE {reason: group|segment|tier}`.
- **Reserve / commit / release are service calls**, not operations (`apps/api/src/discounts/redemptions.ts`, run in the caller's scoped transaction): `reserveDiscounts(target)` (F15 at payment initialization / `complete`), `commitDiscounts({ …target, orderId, isDraftOrder })` (F15/F18 inside order creation), `releaseCheckout(checkoutId, reason, { codeIds })` (code removed, checkout expired), `releaseOrder(orderId, reason)` (F18 cancel/expire, honouring `release_redemption_on_order_cancel`; `draft_deleted` always releases). `targetOf(ctx, result)` builds the target from an engine result; the internal code state carries `voucher_code_id` (not in the API output). Every applied promotion gets a `redeemed` row at commit; only limited ones (§5.7) are reserved.
- **Hard check at commit:** promotion, voucher and code rows are locked `FOR UPDATE` in id order (promotions, vouchers, codes), then live usage (without the checkout's own reservations) is counted: total limit, per-customer limit, single-use code, channel budget (an amount above the remaining budget fails in either overflow mode) and liveness. Failure throws `DISCOUNT_NO_LONGER_AVAILABLE` with `details { source_type, source_id, code? }`; F15 maps it to `CHECKOUT_PRICE_CHANGED`. Counters (`redemption_count`, `usage_count`, `use_count`, `first_used_at`, `last_used_at`) and `discount_totals[channel]` change in the same transaction; reaching `max_redemptions` / `usage_limit` or the channel budget ends the promotion or voucher (`redemption_limit_reached` / `budget_exhausted`, `promotion.budget_exhausted` + `promotion.ended`, `voucher.ended`) immediately rather than through the scheduler. `promotion.redeemed` (internal) is not emitted; statistics (F13.15) read the rows. A release gives the use and amount back but never reopens an ended discount (BR-F13-20).
- **Sweeper:** job `discounts.sweep` (worker, every 5 minutes; cross-env name `discount_reservation_sweep`) marks expired reservations `released` / `checkout_expired`; counts already ignored them (BR-F13-18).
- **Operations:** `voucher.redemptions` (`GET /voucher/{voucher_id}/redemptions`, filters `voucher_code_id`, `status`, `order_id`, `customer_id`, `created_at`) and `voucher_redemption.release` (`POST /voucher-redemption/{id}/release`, reason default `manual`, `STATE_TRANSITION` when already released). Public id prefix `vrd` for `voucher_redemption`. Events `voucher.code_redeemed` and `voucher.code_released` (with `previous_status`, `release_reason`) carry PII.
- **Not yet:** F15 calls these at promo code add/remove, payment and completion (F15.5, F15.8), F18 calls `releaseOrder` (no `order.cancelled` event exists yet); `mode = edit` commits (F18 order edits) (store credit debits: §23, gift card debits: §22).

## 21. Implementation notes (F13.16 – F13.17)

Recorded when the promotion and voucher screens were built; they refine, never contradict, the sections above.

### F13.16 Promotions UI

- **Type picker:** "New promotion" shows the template cards of §3.2 as the first step of the create page (`/promotions/new`, search `template` or `type` for "Start from scratch"), not a modal, so the choice is a shareable URL. The stored `template_key` is the contract enum (`PROMOTION_TEMPLATE_KEYS`); the cards _Members-only sale_, _Buy one get one free_ and _3 for 2_ store `percent_off_products` / `buy_x_get_y` with their own defaults.
- **Builder:** one page for create and edit; channels are chosen once for the promotion and every rule carries a value row per selected channel. Rules are saved whole (`rules_mode: "replace"`). The summary panel lists the readiness issues activation would report (BR-F13-06/-07, computed client-side) and Activate opens a confirmation with the summary.
- **Condition builder:** a visual editor for the catalogue and order fields with a fixed value kind (ids, enums, strings, money per currency, integers, booleans, time range, channels); `attribute`, `lines`, `checkout_metadata`, `segment`, `loyalty_tier` and `shipping_method` leaves are edited in the "Edit as JSON" mode, which a predicate containing them opens by default. Edits are validated live through `promotion.validate_predicate` (500 ms debounce).
- **Live match counter:** `promotion.preview_matches` is built (see the F13.2 note below); the dashboard counter for unsaved drafts can call it. Until the builder is wired to it, a scheduled, active or paused promotion shows the `promotion.matched_variants` total.
- **Eligibility:** customer groups (include/exclude), first order, signed-in only and code gating are edited; segments and loyalty tiers wait for F19/F20 pickers and are kept as saved.
- **Calendar:** `/promotions/calendar` (week/month) draws the first 100 promotions by start in the store time zone; the conflict mark covers overlapping promotions in a shared channel where one is exclusive (the full combinability matrix check joins with F13.18's simulator).
- **Not yet:** performance columns (F13.15; the simulator **Test** button is built, §12.6 note), AI brief (F13.20), list columns for channels, budget and 30-day stats.

### F13.17 Vouchers UI

- **Routes:** `/vouchers` (list on the F25.4 framework; saved-view resource `vouchers` added to `SAVED_VIEW_RESOURCES`), `/vouchers/new` (the §12.3 quick presets as the first step, search `preset`, plus _Blank discount code_), `/vouchers/{id}` with tabs Details, Codes, Batches, Redemptions in the `tab` search param (`batch` pre-filters the Codes tab from a batch).
- **List:** columns Name, Code(s), Type, Status, Usage (`used / limit`), Ends, Source, Updated; filters status, type, code mode, source; bulk Pause, Resume, End, Archive run one transition per selected voucher (no bulk voucher operations exist). Not yet: Value and Channels columns, the channel / expiring / assigned filters, bulk Delete and the multi-voucher export job (F23).
- **Editor:** sections follow §12.4. Percentage vouchers keep the percentage on the voucher and the cap per channel; fixed vouchers take the amount per channel listing. Applies to = include/exclude rows by entity plus the advanced predicate builder of F13.16. Code mode is fixed after creation; the type is locked once `usage_count > 0`. Saves send `expected_version`; a `CONFLICT` shows the reload banner. Activation errors list `details.issues`. Not yet: description [T] and translations, the shared-code availability check on blur, the live match counter (same `preview_matches` gap), "Test this code" (F13.18), reserved counts and revenue in the usage panel (F13.15 stats), recent redemptions in the side panel (they are on the Redemptions tab), shipping method picker (F12 pickers).
- **Code manager:** search, state filter, 50 codes per page with "Load more", select up to 100 for _Deactivate selected_ / _Delete unused selected_ (`ids`), Generate (pattern or prefix + length + suffix, charset, uses per code, live sample and the 100 × quantity code-space check of §8.9 client-side), Add codes (≤ 100 lines), Import CSV (pasted text as inline `csv`, preview of the first rows, duplicate mode), Export (state and batch filters, the CSV from the response downloaded client-side). Not yet: file upload with column mapping (F09/F23 assets), source / assigned filters, copy button.
- **Batches:** kind, status, counts, rejected rows (`errors`), Cancel for pending batches; the list polls every 3 s while a batch is pending or running.
- **Redemptions:** status filter, release with confirmation (reason `manual`); the order column shows the id until F18 order links exist.

## 22. Implementation notes (F13.12)

Recorded when the gift card core was built; they refine, never contradict, the sections above.

- **Operation names (§9.4):** two-part registry names, so `gift_card.tags.list` is `gift_card_tag.list` (`GET /gift-card-tag`) and `gift_card.currencies.list` is `gift_card.currencies` (`GET /gift-card-currencies`); `gift_card.events` is `GET /gift-card/{gift_card_id}/events`; `find_by_code` and the storefront `gift_card.check_balance` take the code in the POST body. Public ids: `gc_` card, `gce_` ledger entry. `gift_card.reveal_code` is excluded from MCP until the F04 `mcp_allow_secret_reveal` setting exists.
- **Codes and keys:** codes are stored as `HMAC-SHA256(pepper, normalized)` and AES-256-GCM ciphertext; pepper and key are derived per environment (HKDF) from `GIFT_CARD_SECRET_KEY` (required in production; a development key otherwise) behind the `GiftCardKeys` port that a KMS adapter replaces. The normalized form excludes the store prefix; lookups try the code with and without the current `gift_card_code_prefix`. Custom codes need 10 characters after normalization (`INVALID reason too_short`). PINs are 4 digits, hashed with argon2id.
- **Create:** the currency must be used by a channel (`INVALID reason no_channel_with_currency`); the balance cap is `gift_card_max_balance[currency]`, default 100 000. Without `expires_at` the store default applies (§8.11.4; a fixed date ends at 23:59:59 UTC until store time zones are read here). The minimum-term guard (BR-F13-41) applies to non-promotional cards on create and update. The `issued` ledger entry carries `+initial`. `gift_card.issued` carries no code; the code reaches only the F19 delivery email (F13.13 part 2, §27), which came with `send_now` and `gift_card.resend`; `delivery_status` is already set (`pending` / `scheduled` with a recipient).
- **Update:** extending the expiry of an `expired` card reactivates it and reverses the forfeited balance (`reversed`, reason `expiry_extended`); ledger entries `expiry_updated`, `assigned_to_customer` / `unassigned_from_customer`, `tags_updated`, else `updated`.
- **Delete:** refused (`DEPENDENCY`) once any balance-affecting entry other than `issued`/`bought` exists.
- **Brute force (§8.11.2):** failed storefront checks count per IP (store setting, 1 h) and per signed-in customer (10 / 24 h); reaching the limit closes the layer for its window (`GIFT_CARD_RATE_LIMITED` regardless of the code). The per-checkout layer (5 / h) is in the shared helpers for F15.5. Five wrong PINs lock the card for an hour (`locked_until`, audit `gift_card.locked`); the counter write survives the failed request. Every storefront failure is `GIFT_CARD_INVALID`; answers take at least 150 ms. The per-publishable-key alert waits for F04 staff alerts. `find_by_code` is limited to 60 per minute per actor.
- **Services (not operations):** `applyGiftCardTenders` (§8.11.3, BR-F13-35/36/38; inactive reasons `not_active`, `expired`, `locked`, `no_balance`, `currency_mismatch`, `channel_not_allowed`, `pin_required`, `cannot_pay_for_gift_card`), `debitGiftCard`, `creditGiftCard` (ceiling = initial + positive adjustments), `refundableAmount`, `creditBackOrder` in `apps/api/src/discounts/gift-cards.ts`. `commitDiscounts` takes `giftCards: [{ giftCardId, amount }]` and debits them after the discounts (cards locked in id order, idempotency `order:<id>:debit`); `releaseOrder` credits them back first, whatever `release_redemption_on_order_cancel` says (`order:<id>:cancel`). F18 cancellation therefore credits gift card tenders through its existing `releaseOrder` port.
- **`discount.validate_code` legacy path (§8.8.1):** a code no voucher has but a gift card usable in the checkout currency and channel answers `outcome: gift_card` with `gift_card_id` (`params.requires_pin` when it has a PIN); other gift cards answer `VOUCHER_NOT_FOUND`.
- **Not yet:** F15.5 `checkout_gift_card` and its adapter of the pricing `Tenders` step, `gift_card.issue_for_refund`, bulk issue, export and liability (F13.13), the gift card UI (F13.19).

## 23. Implementation notes (F13.14)

Recorded when store credit was built; they refine, never contradict, the sections above.

- **Operation names (§9.5):** two-part registry names, so the account operations are `store_credit_account.list|get|adjust|freeze|unfreeze|close` (`/store-credit-account…`), the ledger is `store_credit_transaction.list` (`GET /store-credit-transaction`), and `store_credit.credit`, `store_credit.convert_gift_card`, `store_credit.liability_report` stay on `/store-credit/…`. `store_credit_account.get` takes `sca_…` or `cus_…:<currency>` (the `{customer_id, currency}` form). The storefront `customer.store_credit` is `GET /customer/store-credit` (X-Customer-Token). Public ids: `sca_` account, `sct_` ledger entry.
- **Lots:** a lot is any ledger row with `lot_remaining_amount` set: credits, positive adjustments (no expiry) and the part of a reversal whose original lot has expired (refund expiry). Debits, expiry and negative adjustments consume lots FIFO (BR-F13-44) and record them in `lot_allocations`; a reversal records there the lots it restored. Expired lots are expired lazily before every debit and negative adjustment (§13 E26), and hourly by the job `discounts.store_credit` (cross-env name `store_credit_expiry_scan`), one `expiry` entry per lot (`store_credit.expired`). `lifetime_debited` counts debits minus their reversals.
- **Credit:** `store_credit.credit` sources are §9.5's; `reason_code` must be one of `store_credit_reason_codes` and is required for `goodwill` (default source). The approval threshold (BR-F13-46) applies to every staff credit and to adjustments (absolute amount), `PERMISSION_DENIED` with `details.required = "store_credit:approve"`. `idempotency_key` returns the same entry on retry. The customer must exist and be editable (F14 `findCustomer`). A closed account refuses credits (`STATE_TRANSITION`). `notify_customer` is carried on `store_credit.credited` for F19.
- **Errors:** `STORE_CREDIT_INSUFFICIENT`, `STORE_CREDIT_ACCOUNT_FROZEN`, `STORE_CREDIT_UNAVAILABLE` (store credit off, account closed), `STORE_CREDIT_NEGATIVE_BALANCE`, `STORE_CREDIT_NONZERO_BALANCE`.
- **Conversion:** `store_credit.convert_gift_card` needs a usable card (otherwise `STATE_TRANSITION` with the unusable reason); the account currency is the card's, so `CURRENCY_MISMATCH` cannot arise.
- **Services (not operations)** in `apps/api/src/discounts/store-credit.ts`: `creditStoreCredit`, `debitStoreCredit`, `reverseOrderStoreCredit`, `adjustStoreCredit`, `expireDueLots`, `applyStoreCreditTender` (§8.11.3 after gift cards; inactive reasons `disabled`, `not_signed_in`, `frozen`, `closed`, `no_balance`). `commitDiscounts` takes `storeCredit: { customerId, amount }` and debits it after the gift cards (`order:<id>:debit`); `releaseOrder` reverses it whatever `release_redemption_on_order_cancel` says (`order:<id>:cancel:<debit>`, source `order_cancellation`); a closed account (erased customer) is skipped.
- **F18 refunds:** `DiscountRefundCredits` (`apps/api/src/discounts/refund-credits.ts`) is bound as F18's `OrderRefundCredits` in `app.module.ts`: store credit refunds are `store_credit.credit_for_refund` (source `refund` / `return_resolution`, refund expiry, key `refund:<order_refund_id>`); gift card refunds to the `original` card(s) credit back what each card paid and was not credited back yet (cards in id order). A `new` card (`gift_card.issue_for_refund`) is F13.13 and answers `SERVICE_UNAVAILABLE` until then. BR-F13-45's `refund_of_spend` with restored lot expiry is not used: F18 refunds come as `refund` credits.
- **Not yet:** `store_credit.expiring` reminders, GDPR close on erasure (BR-F13-47, F14 hook), F15's `checkout.store_credit_set` and Tenders adapter (F15.5), the UI (F13.19).

## 24. Implementation notes (F13.11)

Recorded when the near-miss hints and the simulator were built on the F13.8 engine; they refine, never contradict, the sections above.

- **Gaps in the engine, hints in the presentation.** With `options.hints` the engine records gaps (kind, threshold, current, missing, reward) at the places §8.13 names: an order or shipping promotion whose order predicate is `AND(all other leaves true, exactly one false leaf)` with the leaf `subtotal gte|gt` (per currency, `gt` + one minor unit) or `total_quantity gte|gt`; the next tier above the basis of a subtotal-tiered promotion, also when a lower tier applies; an attached code below `min_spent_amount` / `min_quantity`. Only promotions with `near_miss_enabled` that passed the channel, eligibility, limit and code checks. `discount.evaluate` turns them into `NearMissHint`s: the gap filter (`near_miss_max_gap_percent`), one hint per source, the §8.13 order, the `near_miss_max_hints` cap, the reward preview and the message.
- **Messages.** The promotion's own `near_miss_template` (published translation for the evaluation locale, else the base field) or the default F26 message of the kind (`storefront.discount_hint.*`), with `{missing_amount}` / `{{missing_amount}}`, `{missing_quantity}` and `{reward}`; money and numbers are formatted with the F26 formatting library in the evaluation locale. The reward keeps the currency's places ("20,00 zł off"). `message_key` names the default message so a client can render it itself; it is null for a promotion's own template.
- **Contract.** `DiscountContext.hints` defaults to **false** (the §8.1 example shows `true`): F15 re-prices on every change and needs no hints there; hints are computed on request. F15 exposes them as `checkout.discount_hints` (`GET /checkout/{id}/discount-hints`), the §9 `checkout.discount_hints` field as an operation of its own (like `delivery_methods`). `DiscountResult.hints` is always present (empty unless asked for). `promo_codes[].hint_id` stays null.
- **Not yet.** `lines any … min_quantity` gaps with a selector and F17 free-shipping thresholds merged by F15 (`free_shipping_threshold`): the schema carries the kinds; nothing produces them yet. Quantity-tiered promotions and `bundle_incomplete` come from F13.6 (see its note).
- **Simulator.** `discount.simulate`, `discount.simulate_checkout` (a checkout read through the F15 `CheckoutSnapshots` adapter, `checkout/discount-snapshot.ts`) and the composite `discount.explain_checkout` (`discount_explain_checkout` in the `marketing` toolset; sentences in the `errors.discount_explain.*` messages plus the structured simulation) run `discount.evaluate` with the trace and hints. `include_drafts` evaluates draft promotions as live within their own window and marks draft and scheduled ones with `simulated_status` in the trace; `at` sets the evaluation time; `ignore_limits` skips promotion redemption limits and budgets (voucher limits still apply); `promotion_ids_only` limits the candidates. Shipping is evaluated only with `shipping.price_override` (no F17 quote in the simulator yet). Totals are before tax: Σ base price × quantity, discounts (line, order and shipping), shipping after its discount, discounted total.
- **Deferred.** `discount.simulate_order` (needs the F18 order snapshot and configuration as of `order.created_at`).

## 25. Implementation notes (F13.19 part 1, F13.13 liability and refund cards)

Recorded when the gift card screens and the liability report were built; they refine, never contradict, the sections above.

- **`gift_card.liability_report`** (`GET /gift-card-liability`, `gift_cards:read` + `analytics:read`): input `as_of?` (default now), `currency?`, `is_promotional?`, `source?`; JSON rows grouped by currency, promotional flag, source and issue month (`YYYY-MM`, UTC), as §8.11.7: `cards_count`, `issued_amount` (Σ `issued`/`bought`), `redeemed_amount` (−Σ `used_in_order` + `refunded_in_order`), `expired_amount` (−Σ `expired` less `reversed` entries with reason `expiry_extended`), `outstanding_amount` (Σ every entry up to `as_of`; an expired card's ledger is already zero) and `estimated_breakage` (outstanding of cards without any entry in the 24 months before `as_of`). The fixed group order replaces `group_by[]`; `format: csv | xlsx` and the store credit toggle come with F23 exports.
- **Gift cards list (§12.8)** on the F25.4 framework: masked code with the promotional marker, status tabs, balance `current of initial` with a bar, customer or recipient email, source, tags, expiry, last used, created. Filters: status, currency, source, promotional, balance range, expiry and creation dates. Bulk: Activate, Deactivate (one reason for all, refusals counted), Delete unused. Header: Issue gift card, Liability report. Not yet: full-code search (rate-limited `find_by_code`), tag add/remove and extend expiry in bulk, export (F23).
- **Gift card detail (§12.9):** big balance, the PIN lock while it holds, Details and Recipient & delivery panels, the whole ledger (signed and coloured change, balance after, reason or note) paged by 50, Add note. Actions by permission: Reveal code (reason required, shown 30 s with Copy), Adjust balance (Add / Subtract / Set to, preview, negative refused client-side, `expected_version`), Activate, Deactivate (reason), Reset PIN (new PIN shown once), Delete. Not yet: Resend (built with F13.13 part 2, §27), editing recipient, tags, expiry, channels and metadata, assign/unassign a customer, Convert to store credit.
- **Issue (§12.10):** currency of the channels, amount with 50/100/200 chips, generated or custom code (≥ 10 characters after normalization, checked client-side), PIN, promotional flag, expiry date (23:59:59 UTC of the chosen day; empty = store default), customer email, recipient, sender, message (≤ 500), tags, note. The created code (and PIN) is shown once in a dialog that only leads to the card. Not yet: customer search, usable channels, scheduled send, bulk issue.
- **Liability report (§12.11):** as-of date and currency, one table per currency with a totals row. Not yet: aging chart, source/promotional filters in the screen, export.
- **`gift_card.bulk_create`** (`POST /gift-card/bulk-create`, `gift_cards:write` + `gift_cards:export`) runs **in the request** for at most 500 cards (the async job above 100 and up to 10 000 comes with the F23 job runner): one `discount_code_batch` (target `gift_card`, kind `generate`, `completed`), cards with source `bulk`, `batch_id`, no PIN, `active` or `deactivated` (no `pending`), `gift_card.issued` per card. Instead of a one-time download link the response carries the CSV (`code,balance,currency,expires_at`) once: `{ batch_id, created_count, file_name, content }`.
- **`gift_card.issue_for_refund`** is the `new` destination of the F18 refund port (`DiscountRefundCredits.refundToGiftCard`, no HTTP operation: F18 calls it inside the refund): a new active, non-promotional card of the refund amount, source `refund`, `source_order_id` the order, issued to the order's customer and email (also the recipient, `delivery_status: pending` until F13.13 delivery sends it), the store's default expiry; its `issued` entry carries `order_refund_id` and `refund:<order_refund_id>`, and a repeat for the same refund answers that card. The §13 note that it answers `SERVICE_UNAVAILABLE` no longer holds.
- **Store credit on the customer page (§12.12, §12.14; F13.19 part 2):** a **Store credit** tab on the F14 customer page for a registered customer (`store_credit:read`; none on a guest profile). One card per currency from `store_credit_account.list` (filter `customer_id`): the balance, the earliest expiry (`next_expiry_at`), credited and spent to date, a Frozen or Closed badge. **History** opens a side sheet with the 50 newest ledger entries of the account (`store_credit_transaction.list`: date, type, source, signed change, balance after, reason or note, lot expiry). With `store_credit:write` on a customer that is not deleted, merged or erased: **Add credit** (`store_credit.credit`, source goodwill: currency of the store's channels, amount, reason code, customer note ≤ 200, internal note, *No expiry* which sends `expires_at: null`, else the store default applies and its months are shown, notify toggle; the approval-threshold note is shown and the API answers PERMISSION_DENIED above it), **Adjust** (`store_credit_account.adjust`, signed amount, reason code, notes, `expected_version`) and **Freeze/Unfreeze** with a reason. Reason codes come from `discount_settings.store_credit_reason_codes` when the user has `discounts:read`, else the code is typed. Not yet: the Customers → Store credit accounts page, filter by type and export in the History sheet, Close account, Convert a gift card, the expiry editor in Settings (§12.13 Store credit section).

## 26. Implementation notes (F13.13 purchase issuance, part 1)

Recorded when issuance of purchased gift cards was built; they refine, never contradict, the sections above.

- **Trigger (§8.11.5):** the worker consumer `gift_card_purchase` (F04 §9.9.3) queues `order.paid` (kind `paid`) and `order.fulfillment.created` (kind `fulfilled`) in `gift_card_order_work` (one row per order and kind). The API job `gift_cards.issue` (every 15 s) reads each queued order through `order.get` and issues at the kind `gift_card_issue_on` asks for (`payment` → `paid`, `fulfillment` → `fulfilled`); the other kind is marked done. Failures retry up to 5 times (`attempts`, `last_error`).
- **Lines:** a line buys cards when `is_gift_card` or `product_type_kind = gift_card`. Due units: `quantity − quantity_cancelled` at payment; at fulfillment at most `quantity_fulfilled + quantity_in_pending_fulfillments`. Idempotency per line and unit: the cards already issued for `source_order_line_id` are counted under a transaction advisory lock on the line, so the key `order_line_id:u` of §8.11.5 is the unit index.
- **Card:** `source = purchase`, `source_order_id`, `source_order_line_id`, `source_variant_id`, `bought_in_channel_id`, amount = the line's gross unit price, `issued_to_customer_id` (registered buyer), `issued_to_email` (order email), and from `metadata.gift_card` `recipient_name`, `recipient_email`, `sender_name`, `message` (→ `personal_message`), `send_at`. Delivery status, expiry, PIN and events (`gift_card.issued`, balance changed) are those of `gift_card.create`.
- **Contract (resolved):** the F15 order snapshot (§8.8.2 of F15, `CheckoutOrderSnapshot`) carries each line's `productKind` (the variant's product type kind, read through the checkout catalog port at completion) and its `metadata`; F18 `insertOrder` stores `product_type_kind`, `is_gift_card` and `metadata` from them, so a gift card bought in the storefront is issued from the order (tested end to end through `checkout.complete`).
- **Line validation:** `validate_gift_card_line` (`discounts/gift-card-line.ts`) runs on F15 line add and update when the line metadata has `gift_card`: only the keys of the schema above except `amount`, lengths as on the card, a valid `recipient_email`, `send_at` a date at most a year ahead; otherwise `INVALID` with the field. Fixed-denomination gift card variants are purchasable in the checkout (the F07 checkout catalog no longer refuses them); open amounts were `kind_not_supported` until §28.
- **Not yet:** open amounts (`amount` per line), built in §28. Physical cards, delivery, expiry, reminders and export came with part 2 (§27).

## 27. Implementation notes (F13.13 delivery, expiry, physical cards, export, part 2)

Recorded when delivery, expiry, physical cards and export were built; they refine, never contradict, the sections above.

- **Delivery (§7.5, §10.1):** the code never travels in an event (the §10.1 `gift_card.send_requested` event was dropped). F13 emails it in-process through F19, the way F10 back-in-stock does: the port `GiftCardMailer` (`discounts/ports.ts`; without F19 wired in, `NoGiftCardMailer` answers `not_configured`) and its adapter `F19GiftCardMailer` (`discounts/gift-card-mailer.ts`) call F19 `dispatchNotification` with the transactional notification `gift_card.delivery` (F19 §8.16, no event trigger), recipient the email, render object `gift_card { code, last4, balance, initial_balance, currency, expires_on, recipient_name, sender_name, message, redeem_url }`, the sales channel (the one `gift_card.resend` names, else the channel it was bought in, else its first usable channel) and its default locale. The F19 event id is `{card id}:{send number}` (`send_count + 1`), so a retry of one send queues no second message. Outcomes: `queued` writes `sent_to_customer` (first send) or `resent` (data `email`, `message_id`), adds 1 to `send_count`, sets `last_sent_at` and the new column `delivery_message_id`, and leaves `delivery_status = pending` until F19 reports; `not_configured` (notification off, superseded or without template) keeps the card `pending` without a message and the job tries again after an hour (`delivery_retry_at`); `retry` (an error) does the same with backoff 2, 4, 8 … minutes (`delivery_attempts`), and after 5 attempts counts as `failed`; `failed` sets `delivery_status = failed` with a `delivery_failed` entry. The new columns `delivery_message_id`, `delivery_attempts`, `delivery_retry_at` are in migration 0120 with the reminder columns.
- **Delivery status (§10.2):** the worker consumer `gift_card_delivery` (F04 §9.9.3) reads F19 `message.sent` / `message.delivered` (→ `sent`, from `pending`), `message.bounced` (→ `bounced`) and `message.failed` / `message.dropped` (→ `failed`, from `pending` or `sent`) of the notification `gift_card.delivery`, matched by `message_id` = the card's `delivery_message_id`; bounce and failure add a `delivery_failed` entry (reason the bounce type or drop reason; once per message and status). A message that is no longer the card's latest send changes nothing.
- **When:** `gift_card.create` sends at once when the card is active, has a target and no future `send_at`; `send_now: false` (new input, default true) leaves it `not_required`. A future `send_at` is `scheduled`. The job `gift_cards.delivery` (every 15 s, cross-env reason `gift_card_delivery_scan`) sends active cards whose `send_at` is reached and active `pending` cards without a message whose retry time has come (`delivery_message_id` and `delivery_retry_at` null or due: refund cards of `gift_card.issue_for_refund`, cards whose send F19 did not take yet); each card is locked and checked again, so reruns send nothing twice. A card without any email becomes `not_required`.
- **Target:** the recipient; a purchased e-card without recipient goes to the buyer (`issued_to_email`, §8.11.5 "pending→buyer"), so its `delivery_status` is `pending` (part 1 had `not_required`).
- **`gift_card.resend`** (`POST /gift-card/{id}/resend`, `gift_cards:write`): input `email?` (becomes the recipient; `gift_card.updated` when it changes), `channel_id?`; output `{ queued, outcome, gift_card }` (`outcome` as above; the dashboard says when the email is not set up yet). `STATE_TRANSITION` unless the card is active and not expired; `INVALID email no_recipient` without any address. Audited.
- **Physical cards (§8.11.5, §7.4):** a gift-card order line that requires shipping (`is_shipping_required`, F07 `is_gift_card_physical`) gets its cards at payment as `pending` (no `activated_at`, `delivery_status: not_required`: the card is shipped), whatever `gift_card_issue_on` says. The `order.fulfillment.created` work activates as many of the line's pending cards as it has fulfilled units (`quantity_fulfilled + quantity_in_pending_fulfillments`, oldest first, through `gift_card.activate` with reason `order_fulfilled`, so `activated` entry, audit and `gift_card.activated`); cards already active or deactivated count as released. The `gift_cards.issue` job now reads the order for both kinds of work. Cancelled units (§7.4 `pending → deactivated`): the worker queues `order.cancelled` and `order.edited` as `paid` work too, and the job keeps at most as many live cards per physical line as units not cancelled: the newest pending cards beyond that are deactivated through `gift_card.deactivate` (reason `order_cancelled`, or `order_line_cancelled` for an edit), so `deactivated` entry, audit and `gift_card.deactivated`. Active cards are never deactivated by this. `paid` work issues cards only while the order is fully paid (`paid_at` set, `charge_status` `full` or `overcharged`, `amount_due` ≤ 0): a gift card line an edit adds to a paid order waits until the difference is paid, and an `order.updated` whose `charge_status` becomes `full` or `overcharged` queues the order again. Cards deactivated for cancelled units no longer hold a unit, so a unit added back gets a new card. A later event of a kind already queued (another fulfillment, a cancellation after payment) queues the order again (`processed_at`, `attempts` and `last_error` reset; the job locks its work row first, so a re-queue during a run is not lost); the job is idempotent per line and unit. Not yet: a refund before fulfillment without cancelling units leaves the pending cards; staff deactivate them.
- **Expiry (§7.4, §8.12.1):** the job `gift_cards.expiry` (every 15 min, cross-env reason `gift_card_expiry_scan`) moves `active` and `deactivated` cards with `expires_at ≤ now` to `expired`: an `expired` entry with `−balance` (no delta for an empty card), `gift_card.expired { gift_card_id, forfeited_balance, currency, expires_at }` and `gift_card.balance_changed`. Extending the expiry gives the balance back (§22 Update). Locked per card; a rerun finds nothing.
- **Reminders:** the same job emits `gift_card.expiring { gift_card_id, expires_at, balance, currency, days_left, reminder_days, code_last4, issued_to_customer_id, issued_to_email, recipient_email }` for active cards with a balance, once per reminder day of `gift_card_expiry_reminder_days`: the smallest day the expiry falls within, unless that day or a smaller one was already sent for the same expiry. Two new `gift_card` columns remember it: `expiry_reminder_days` and `expiry_reminder_for` (the expiry it was for; a new expiry starts again). A card that comes into the window late gets only the smallest day reached. The job runs every 15 minutes rather than daily at 03:00 store time (§8.12.1); the columns keep it to one reminder per day.
- **`gift_card.export`** (`POST /gift-card/export`, `gift_cards:export`): the `gift_card.list` filter and search, or `ids` (≤ 100); CSV columns `id, code, currency, initial_balance, current_balance, status, is_promotional, expires_at, source, source_order_id, issued_to_email, recipient_email, delivery_status, batch_id, tags, last_used_at, created_at`. `code` is masked unless `include_codes`, which needs `gift_cards:reveal_code` (`PERMISSION_DENIED` with `details.required`), is refused over MCP, and writes a `code_revealed` entry (reason `export`) per card. At most 10 000 rows (`INVALID filter too_many_rows`); like `voucher_code.export`, the file comes in the response (`format, file_name, row_count, content`) until the F23 export jobs exist. Audited (`gift_card.export`).
- **Dashboard:** gift card detail has **Resend** (email pre-filled with the recipient, another address becomes the recipient); the list has the bulk action **Export** (selected or all matching cards, optional full codes, CSV downloaded client-side); the issue form offers _Email the code now_ / _Email it on a date_ (08:00 browser time of the chosen day) / _Do not email it_ once a recipient email is entered.
- **Not yet:** bulk issue above 500 cards as an F23 job, liability export (CSV/XLSX, F23), `gift_card.purchased` confirmation to the buyer (F19 trigger).

## 28. Implementation notes (F13.13 open-amount gift cards)

Recorded when open amounts were built (with a small open-amount branch in the F07 checkout catalog and F15 pricing, F07 and F15 build notes); they refine, never contradict, the sections above.

- **Line metadata:** an open-amount variant (F07 `is_open_amount`) is bought with `metadata.gift_card.amount` (§8.11.5 schema), a decimal string such as `"150.00"`. `validate_gift_card_line` now takes the line's variant (from the F07 checkout catalog) with the checkout's environment and currency. For an open-amount variant `amount` is required (`INVALID`, field `….metadata.gift_card.amount`, `reason: required`, also when the line has no `gift_card` object), must be a positive decimal (`invalid_amount`) with no more places than the currency (`too_many_decimals`), and must lie within the tighter of the channel listing's `open_amount_min`/`open_amount_max` (F07 BR-F07-55) and `gift_card_open_amount_limits[currency]` (§5.19, either may be missing): `below_minimum` / `above_maximum` with `details { min, max, currency }`. On any other variant `amount` is refused (`reason: not_open_amount`; before it was `unknown_field`). The check runs on line add, on a metadata update, and on a variant change of the same product when the old or the new variant is open-amount.
- **Price:** the line's base unit price is that amount (F15 §8.1 step 1, `price_source = listing`), whatever the listing price; discounts, taxes and tenders follow as for any line. Different amounts are different lines (the metadata is part of the merge key, F15 §5.2).
- **Issuance (§8.11.5):** a purchased card's `initial_balance` is the line's `metadata.gift_card.amount` when it has one, else the gross unit price as before.
- **Not yet:** a dashboard or storefront input for the amount (the storefront sends it in the line metadata).
